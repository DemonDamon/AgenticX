package server

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/billing"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
	"github.com/agenticx/enterprise/gateway/internal/taskclass"
	"github.com/agenticx/enterprise/gateway/internal/virtualmodel"
)

type relayQuotaKey struct{}

type relayQuotaState struct {
	Virtual bool
}

type virtualAdmission struct {
	requested     string
	quotaModel    string
	order         []string
	virtualName   string
	fallbackOrder []string
	fallbackName  string
	decision      virtualmodel.Decision
	err           error
}

type admitVirtualInput struct {
	TenantID       string
	Requested      string
	Identity       requestIdentity
	Request        openai.ChatCompletionRequest
	HTTP           *http.Request
	Classification string
}

// admitVirtual resolves a virtual name once. The first planned model is the
// quota and budget pre-check model. Non-virtual names come back unchanged.
func (s *Server) admitVirtual(tenantID, requested string) virtualAdmission {
	return s.admitVirtualRequest(admitVirtualInput{TenantID: tenantID, Requested: requested})
}

func (s *Server) admitVirtualRequest(in admitVirtualInput) virtualAdmission {
	out := virtualAdmission{requested: strings.TrimSpace(in.Requested), quotaModel: strings.TrimSpace(in.Requested)}
	if s == nil || s.virtualLoader == nil || out.requested == "" {
		return out
	}
	vm, found := s.virtualLoader.Lookup(in.TenantID, out.requested)
	if !found {
		return out
	}
	subject := credentialSubject(in.Identity)
	sessionToken := virtualmodel.ResolveSessionToken(in.HTTP, in.Request, vm.SessionHeaders)
	classify := s.classifyForRoute(in.HTTP)
	classification := s.raiseSessionClassification(in.Identity, sessionToken, in.Classification, vm.SessionIdleSeconds)
	srcRegion, crossAction := s.routeRegionPolicy(in)
	decision, _, err := s.virtualLoader.Select(in.TenantID, out.requested, virtualmodel.SelectInput{
		TenantID:          in.TenantID,
		Subject:           subject,
		SessionToken:      sessionToken,
		Request:           in.Request,
		Meta:              s.modelMeta,
		Available:         s.virtualAvailable(in.TenantID),
		Sticky:            s.virtualSticky,
		Latency:           s.modelLatency(in.TenantID),
		Classify:          classify,
		Classification:    classification,
		SrcRegion:         srcRegion,
		CrossBorderAction: crossAction,
		Now:               time.Now(),
	})
	if err != nil {
		out.err = err
		out.virtualName = vm.Name
		out.decision = decision
		return out
	}
	if len(decision.Order) == 0 {
		return out
	}
	out.order = decision.Order
	out.virtualName = vm.Name
	out.quotaModel = decision.Order[0]
	out.decision = decision
	if fb := strings.TrimSpace(vm.FallbackVirtualName); fb != "" && !strings.EqualFold(fb, vm.Name) {
		fbDecision, fbModel, fbErr := s.virtualLoader.Select(in.TenantID, fb, virtualmodel.SelectInput{
			TenantID:          in.TenantID,
			Subject:           subject,
			SessionToken:      sessionToken,
			Request:           in.Request,
			Meta:              s.modelMeta,
			Available:         s.virtualAvailable(in.TenantID),
			Sticky:            s.virtualSticky,
			Latency:           s.modelLatency(in.TenantID),
			Classify:          classify,
			Classification:    classification,
			SrcRegion:         srcRegion,
			CrossBorderAction: crossAction,
			Now:               time.Now(),
		})
		if fbErr == nil && len(fbDecision.Order) > 0 {
			out.fallbackOrder = fbDecision.Order
			out.fallbackName = fbModel.Name
		}
	}
	return out
}

func credentialSubject(identity requestIdentity) string {
	if identity.AuthViaPAT && identity.APITokenID > 0 {
		return fmt.Sprintf("pat:%d", identity.APITokenID)
	}
	if strings.TrimSpace(identity.UserID) != "" {
		return "user:" + strings.TrimSpace(identity.UserID)
	}
	return "anon"
}

func (s *Server) routeRegionPolicy(in admitVirtualInput) (string, string) {
	if s == nil || s.compliance == nil {
		return "", ""
	}
	ctx := context.Background()
	if in.HTTP != nil {
		ctx = in.HTTP.Context()
	}
	policy := s.compliance.PolicyFor(ctx, in.Identity.TenantID)
	return s.resolveSrcRegion(in.Identity, policy), policy.CrossBorderAction
}

func (s *Server) modelMeta(model string) (runtimeconfig.ProviderModel, bool) {
	if s == nil || s.adminLoader == nil {
		return runtimeconfig.ProviderModel{}, false
	}
	return s.adminLoader.ModelMeta(model)
}

func (s *Server) modelLatency(tenantID string) func(string) virtualmodel.LatencySample {
	return func(model string) virtualmodel.LatencySample {
		if s == nil || s.channelPicker == nil {
			return virtualmodel.LatencySample{}
		}
		ttft, perChar, rate, samples := s.channelPicker.ModelLatencySample(tenantID, model)
		return virtualmodel.LatencySample{TTFTMs: ttft, PerCharMs: perChar, SuccessRate: rate, Samples: samples}
	}
}

func (s *Server) classifyForRoute(r *http.Request) func(openai.ChatCompletionRequest) taskclass.Result {
	return func(req openai.ChatCompletionRequest) taskclass.Result {
		if r != nil && strings.TrimSpace(r.Header.Get("X-Agx-Task-Classify")) == "1" {
			return taskclass.Result{Category: taskclass.CategoryOther, Complexity: taskclass.ComplexitySimple, Confidence: 1, Source: taskclass.SourceRule}
		}
		classifier := taskclass.Classifier(taskclass.RulesClassifier{})
		if s != nil && s.taskClassifier != nil {
			classifier = s.taskClassifier
		}
		if s != nil {
			s.classifyCalls++
		}
		result := classifier.Classify(req)
		if s != nil && result.Source == taskclass.SourceModel {
			s.meterTaskClassify(req, result)
		}
		return result
	}
}

func (s *Server) virtualAvailable(tenantID string) func(string) bool {
	return func(model string) bool {
		if s == nil || s.channelPicker == nil {
			return false
		}
		return s.channelPicker.HasRoutableChannel(tenantID, model)
	}
}

// relayContext carries the admission plan into Executor so it does not sample again.
// A budget fallback that replaces the request model with a non-virtual name drops the plan.
func (s *Server) relayContext(ctx context.Context, tenantID, currentModel string, admission virtualAdmission) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if admission.virtualName == "" {
		return ctx
	}
	ctx = context.WithValue(ctx, relayQuotaKey{}, relayQuotaState{Virtual: true})
	if strings.TrimSpace(currentModel) != admission.requested {
		if s == nil || s.virtualLoader == nil {
			return ctx
		}
		order, name, ok := s.virtualLoader.Plan(tenantID, currentModel, s.virtualAvailable(tenantID))
		if !ok || len(order) == 0 {
			return ctx
		}
		return virtualmodel.WithPlan(ctx, order, name)
	}
	return virtualmodel.WithPlanDecision(ctx, admission.order, admission.virtualName, admission.fallbackOrder, admission.fallbackName, admission.decision)
}

func (s *Server) withRelayContext(r *http.Request, tenantID, currentModel string, admission virtualAdmission) *http.Request {
	if r == nil {
		return r
	}
	return r.WithContext(s.relayContext(r.Context(), tenantID, currentModel, admission))
}

// settleRelayQuota applies the reservation delta.
// A virtual request whose actual model differs from the pre-check model rolls the
// estimate back on the pre-check model and records the actual tokens on the model
// that served the request. Ordinary requests keep the existing delta settlement.
func (s *Server) settleRelayQuota(
	ctx context.Context,
	identity requestIdentity,
	qctx quota.RequestContext,
	reserved int64,
	actual int64,
	actualModel string,
) billing.SettleResult {
	state, _ := ctx.Value(relayQuotaKey{}).(relayQuotaState)
	actualModel = strings.TrimSpace(actualModel)
	if !state.Virtual || actualModel == "" || actualModel == strings.TrimSpace(qctx.Model) {
		return s.billingService.SettleContext(qctx, reserved, actual)
	}
	if receipt := qctx.Reservation; receipt != nil && qctx.Consumer != nil {
		// Consumer requests settle the original receipt once at actual
		// tokens: every reserved line keeps its fixed key and period.
		// Cost is deliberately not selected here so reportUsageDetailed
		// settles the budget receipt at the real usage cost. A terminal
		// receipt was already settled there and must not be recorded again.
		if !receipt.IsTerminal() {
			if err := s.quotaTracker.FinishReservationTokens(receipt, actual); err != nil && s.logger != nil {
				s.logger.Error("virtual quota settlement failed", "error", err)
			}
		}
		return billing.SettleResult{Reserved: reserved, Actual: actual, Delta: actual - reserved}
	}
	s.billingService.RollbackContext(qctx, reserved)
	s.recordModelUsage(identity, actualModel, actual)
	return billing.SettleResult{Reserved: reserved, Actual: actual, Delta: actual - reserved}
}

// reconcileChatQuota is the non-relay counterpart. The baseline is the amount
// already reserved (estimated input tokens). Ordinary requests still reconcile
// against the model argument the caller passes, which is the request model
// after any budget fallback.
func (s *Server) reconcileChatQuota(
	ctx context.Context,
	identity requestIdentity,
	qctx quota.RequestContext,
	estimated int,
	finalTotal int,
	actualModel string,
) {
	state, _ := ctx.Value(relayQuotaKey{}).(relayQuotaState)
	actualModel = strings.TrimSpace(actualModel)
	if !state.Virtual {
		s.reconcileQuotaUsage(identity, actualModel, estimated, finalTotal)
		return
	}
	if actualModel == "" || actualModel == strings.TrimSpace(qctx.Model) {
		s.reconcileQuotaUsage(identity, qctx.Model, estimated, finalTotal)
		return
	}
	if receipt := qctx.Reservation; receipt != nil && qctx.Consumer != nil {
		if !receipt.IsTerminal() {
			if err := s.quotaTracker.FinishReservationTokens(receipt, int64(finalTotal)); err != nil && s.logger != nil {
				s.logger.Error("virtual quota settlement failed", "error", err)
			}
		}
		return
	}
	s.rollbackQuotaReservation(qctx, estimated)
	s.recordModelUsage(identity, actualModel, int64(finalTotal))
}

func (s *Server) recordModelUsage(identity requestIdentity, model string, tokens int64) {
	if s == nil || s.quotaTracker == nil || tokens <= 0 {
		return
	}
	decision := s.quotaTracker.CheckAndAddContext(s.quotaContext(identity, model), tokens, quota.LedgerEventSettle)
	if decision.Allowed && decision.Description != "no quota" {
		return
	}
	_, _ = s.quotaTracker.AddUsage(identity.UserID, tokens)
}
