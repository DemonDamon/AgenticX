package server

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/adaptor"
	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/billing"
	"github.com/agenticx/enterprise/gateway/internal/channel"
	"github.com/agenticx/enterprise/gateway/internal/keypool"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/relay"
	"github.com/agenticx/enterprise/gateway/internal/routing"
	"github.com/agenticx/enterprise/gateway/internal/virtualmodel"
)

func (s *Server) useChannelRelay() bool {
	if s == nil || s.channelRegistry == nil {
		return false
	}
	if !s.channelRegistry.Enabled() {
		return false
	}
	return s.channelRegistry.HasChannels()
}

func channelIdentity(identity requestIdentity) channel.Identity {
	return channel.Identity{
		TenantID:  identity.TenantID,
		UserID:    identity.UserID,
		SessionID: identity.SessionID,
	}
}

func decisionFromChannel(ch channel.Channel, model string) routing.Decision {
	route := strings.TrimSpace(ch.Route)
	if route == "" {
		route = "third-party"
	}
	provider := strings.TrimSpace(ch.ProviderLabel)
	if provider == "" {
		provider = ch.Name
	}
	return routing.Decision{
		Route:     route,
		Provider:  provider,
		Endpoint:  ch.BaseURL,
		APIKey:    ch.APIKey,
		Model:     model,
		ChannelID: ch.ID,
	}
}

func estimateTokensWithMax(inputTokens, maxTokens int) int64 {
	out := int64(inputTokens)
	if maxTokens > 0 {
		out += int64(maxTokens)
	}
	if out <= 0 {
		return 1
	}
	return out
}

func maxTokensFromRequest(req openai.ChatCompletionRequest) int {
	if req.MaxCompletionTokens > 0 {
		return req.MaxCompletionTokens
	}
	return req.MaxTokens
}

func enrichAuditFromAttempts(event *audit.Event, attempts []channel.Attempt) {
	if event == nil || len(attempts) == 0 {
		return
	}
	event.Attempts = channel.AttemptsJSON(attempts)
	last := attempts[len(attempts)-1]
	event.ChannelID = last.ChannelID
	event.AttemptIndex = len(attempts) - 1
	if !last.Success {
		event.RetryReason = last.RetryReason
	}
}

func enrichAuditRoutingPolicy(event *audit.Event, decision channel.PickDecision) {
	if event == nil || decision.ChannelID == "" {
		return
	}
	raw, err := json.Marshal(decision)
	if err != nil {
		return
	}
	event.RoutingPolicy = raw
}

func relayModel(requested, resolved string) string {
	if strings.TrimSpace(resolved) != "" {
		return resolved
	}
	return requested
}

// annotateVirtualModelAudit records the real model on the event and keeps the
// requested virtual name inside the existing routing_policy JSON.
func annotateVirtualModelAudit(event *audit.Event, virtualName, resolved string) {
	if event == nil {
		return
	}
	virtualName = strings.TrimSpace(virtualName)
	resolved = strings.TrimSpace(resolved)
	if resolved != "" {
		event.Model = resolved
	}
	if virtualName == "" {
		return
	}
	payload := map[string]any{}
	if len(event.RoutingPolicy) > 0 {
		if err := json.Unmarshal(event.RoutingPolicy, &payload); err != nil {
			payload = map[string]any{}
		}
	}
	payload["requested_model"] = virtualName
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	event.RoutingPolicy = raw
}

func applyVirtualAudit(ctx context.Context, event *audit.Event, virtualName, resolved string, attempts []channel.Attempt) {
	annotateVirtualModelAudit(event, virtualName, resolved)
	if decision, ok := virtualmodel.DecisionFromContext(ctx); ok {
		switches := 0
		if len(attempts) > 1 {
			switches = len(attempts) - 1
		}
		annotateVirtualDecision(event, decision, switches)
	}
}

func annotateVirtualDecision(event *audit.Event, decision virtualmodel.Decision, switchCount int) {
	if event == nil || decision.Rule == "" {
		return
	}
	payload := map[string]any{}
	if len(event.RoutingPolicy) > 0 {
		if err := json.Unmarshal(event.RoutingPolicy, &payload); err != nil {
			payload = map[string]any{}
		}
	}
	payload["route_rule"] = decision.Rule
	payload["candidate_count"] = decision.CandidateCount
	payload["filtered"] = decision.Filtered
	payload["source"] = decision.Source
	payload["switch_count"] = switchCount
	payload["points_estimate"] = decision.PointsEstimate
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	event.RoutingPolicy = raw
}

func (s *Server) initChannelRelay() {
	openaiAdaptor := adaptor.NewOpenAIAdaptor()
	s.adaptorFactory = adaptor.NewFactory(openaiAdaptor)
	s.keyPool = keypool.NewPool()
	s.channelStats = channel.NewStatsStore()
	if backend := channel.NewRedisCircuitBackendFromEnv(); backend != nil {
		s.channelStats.SetCircuitBackend(backend)
	}
	s.channelAffinity = channel.NewAffinityStore(0)
	s.channelRegistry = channel.NewRegistry(s.logger, s.adminLoader)
	s.channelRegistry.SetConfigStatus(s.configStatus)
	s.channelRegistry.Start(context.Background())
	s.channelPicker = channel.NewPicker(s.channelRegistry, s.channelStats, s.channelAffinity)
	channel.StartProbeLoop(
		context.Background(),
		s.logger,
		s.channelRegistry,
		s.channelProber,
		s.channelStats,
		channel.NewProbeLeaseFromEnv(),
		s.channelKeysForProbe,
		"gateway",
	)
	s.relayExecutor = relay.NewExecutor(s.channelPicker, s.adaptorFactory, s.keyPool)
	s.relayExecutor.SetVirtualPlanner(s.virtualLoader)
	s.billingService = billing.NewService(s.quotaTracker)
}

func (s *Server) channelStatsJSON() map[string]any {
	if s.channelStats == nil {
		return map[string]any{}
	}
	raw := s.channelStats.Snapshot()
	out := make(map[string]any, len(raw))
	for id, st := range raw {
		stat := st
		out[id] = map[string]any{
			"success_count":  stat.SuccessCount,
			"failure_count":  stat.FailureCount,
			"success_rate":   stat.SuccessRate(),
			"p50_latency_ms": stat.P50LatencyMS(),
			"last_error":     stat.LastError,
			"cooldown_until": func() any {
				if stat.CooldownUntil.IsZero() {
					return nil
				}
				return stat.CooldownUntil.UTC().Format("2006-01-02T15:04:05Z")
			}(),
		}
	}
	return out
}

func decodeAttempts(raw json.RawMessage) []channel.Attempt {
	if len(raw) == 0 {
		return nil
	}
	var attempts []channel.Attempt
	_ = json.Unmarshal(raw, &attempts)
	return attempts
}
