package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/adaptor"
	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/cache"
	"github.com/agenticx/enterprise/gateway/internal/channel"
	"github.com/agenticx/enterprise/gateway/internal/inbound"
	"github.com/agenticx/enterprise/gateway/internal/observability"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/outbound"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/agenticx/enterprise/gateway/internal/relay"
	"github.com/agenticx/enterprise/gateway/internal/routing"
	"github.com/agenticx/enterprise/gateway/internal/transform"
	policyengine "github.com/agenticx/enterprise/policy-engine"
)

type protocolSession struct {
	inbound  string
	outbound string
}

func (s *Server) handleClaudeMessages(w http.ResponseWriter, r *http.Request) {
	if !claudeInboundEnabled() {
		writeAPIError(w, openai.BadRequest("claude inbound disabled"))
		return
	}
	req, identity, err := s.parseProtocolRequest(r, func(body *http.Request) (openai.ChatCompletionRequest, error) {
		return inbound.ParseClaudeMessages(body.Body)
	})
	if err != nil {
		if writeConsumerAttributionError(w, err) {
			return
		}
		if strings.Contains(err.Error(), "bearer") || strings.Contains(err.Error(), "auth:") {
			writeAPIError(w, openai.Unauthorized(err.Error()))
			return
		}
		if strings.Contains(err.Error(), "scope") {
			writeAPIError(w, openai.Forbidden(err.Error()))
			return
		}
		writeAPIError(w, openai.BadRequest(err.Error()))
		return
	}
	s.dispatchProtocol(w, r, req, identity, protocolSession{inbound: inbound.ProtocolClaude, outbound: outbound.ProtocolClaude})
}

func (s *Server) handleGeminiGenerate(w http.ResponseWriter, r *http.Request, model string, stream bool) {
	if !geminiInboundEnabled() {
		writeAPIError(w, openai.BadRequest("gemini inbound disabled"))
		return
	}
	req, identity, err := s.parseProtocolRequest(r, func(body *http.Request) (openai.ChatCompletionRequest, error) {
		return inbound.ParseGeminiGenerate(body.Body, model, stream)
	})
	if err != nil {
		if writeConsumerAttributionError(w, err) {
			return
		}
		writeAPIError(w, openai.BadRequest(err.Error()))
		return
	}
	s.dispatchProtocol(w, r, req, identity, protocolSession{inbound: inbound.ProtocolGemini, outbound: outbound.ProtocolGemini})
}

func (s *Server) handleResponses(w http.ResponseWriter, r *http.Request) {
	if !responsesInboundEnabled() {
		writeAPIError(w, openai.BadRequest("responses inbound disabled"))
		return
	}
	req, identity, err := s.parseProtocolRequest(r, func(body *http.Request) (openai.ChatCompletionRequest, error) {
		return inbound.ParseResponses(body.Body)
	})
	if err != nil {
		if writeConsumerAttributionError(w, err) {
			return
		}
		writeAPIError(w, openai.BadRequest(err.Error()))
		return
	}
	s.dispatchProtocol(w, r, req, identity, protocolSession{inbound: inbound.ProtocolResponses, outbound: outbound.ProtocolResponses})
}

func (s *Server) parseProtocolRequest(
	r *http.Request,
	parse func(*http.Request) (openai.ChatCompletionRequest, error),
) (openai.ChatCompletionRequest, requestIdentity, error) {
	identity, err := s.identityFromRequest(r)
	if err != nil {
		return openai.ChatCompletionRequest{}, requestIdentity{}, err
	}
	identity, err = s.applyConsumerAttribution(r.Context(), identity)
	if err != nil {
		return openai.ChatCompletionRequest{}, requestIdentity{}, err
	}
	s.ensureTaskID(&identity)
	if !s.hasEffectiveScope(r, identity, "workspace:chat") {
		return openai.ChatCompletionRequest{}, requestIdentity{}, fmt.Errorf("missing workspace:chat scope")
	}
	if identity.AuthViaPAT && identity.APITokenID > 0 && s.patVerifier != nil {
		s.patVerifier.NoteUsed(identity.APITokenID)
	}
	req, err := parse(r)
	if err != nil {
		return openai.ChatCompletionRequest{}, requestIdentity{}, err
	}
	req, _ = applyDerivedModel(req)
	if req.System != "" {
		req.Messages = prependSystemMessage(req.Messages, req.System)
		req.System = ""
	}
	return req, identity, nil
}

func applyDerivedModel(req openai.ChatCompletionRequest) (openai.ChatCompletionRequest, transform.DerivedModel) {
	derived := transform.ResolveModel(req.Model)
	req.Model = derived.UpstreamModel
	if derived.ReasoningEffort != "" {
		req.ReasoningEffort = derived.ReasoningEffort
	}
	if derived.ThinkingEnabled {
		req.ThinkingBudget = derived.ThinkingBudget
	}
	return req, derived
}

func prependSystemMessage(messages []openai.ChatMessage, system string) []openai.ChatMessage {
	if strings.TrimSpace(system) == "" {
		return messages
	}
	out := make([]openai.ChatMessage, 0, len(messages)+1)
	out = append(out, openai.ChatMessage{Role: "system", Content: openai.NewStringContent(system)})
	out = append(out, messages...)
	return out
}

func (s *Server) dispatchProtocol(
	w http.ResponseWriter,
	r *http.Request,
	req openai.ChatCompletionRequest,
	identity requestIdentity,
	session protocolSession,
) {
	startedAt := time.Now()
	if !s.enforceModelAccess(w, identity, req.Model) {
		return
	}
	if !s.enforceAccessRules(w, r, identity, "model", req.Model) {
		return
	}
	_, derived := applyDerivedModel(req)
	thinkingMode := transform.ThinkingModeFromEnv()

	requestedModel := req.Model
	latestUserText := latestUserMessageContent(req.Messages)
	reqPolicy := s.evaluatePolicy(latestUserText, makeEvalContext(identity, "request"))
	if reqPolicy.Blocked {
		writePolicyError(w, "90001", "请求触发合规拦截", reqPolicy.Hits)
		return
	}
	if reqPolicy.RedactedText != latestUserText {
		req.Messages = replaceLastUserMessageContent(req.Messages, reqPolicy.RedactedText)
	}
	// SP3 compliance-moderation：本地规则通过后再外呼第三方内容安全 provider。
	if modRes := s.enforceModeration(r.Context(), identity, "request", latestUserText, req.Model, routing.Decision{Model: req.Model}, r.RemoteAddr, startedAt); modRes.Blocked || modRes.AuditFailed {
		if modRes.AuditFailed {
			writeAPIError(w, openai.Internal("audit write failed"))
			return
		}
		writePolicyError(w, "90001", "请求触发合规拦截", []policyengine.HitEvent{modRes.Hit})
		return
	}

	admission := s.admitVirtualRequest(admitVirtualInput{
		TenantID:       identity.TenantID,
		Requested:      requestedModel,
		Identity:       identity,
		Request:        req,
		HTTP:           r,
		Classification: s.requestClassification(reqPolicy.Hits),
	})
	if admission.err != nil {
		msg := "no eligible model for required capabilities"
		for _, reason := range admission.decision.Filtered {
			if reason == "classification_denied" {
				msg = "no eligible model for required classification"
				break
			}
		}
		writeAPIError(w, openai.BadRequest(msg))
		return
	}
	qctx := s.quotaContext(identity, admission.quotaModel)
	defer s.billingService.ReleaseContext(qctx)

	estimatedInputTokens := estimateTextTokens(joinMessages(req.Messages))
	reserveTokens := estimateTokensWithMax(estimatedInputTokens, maxTokensFromRequest(req))
	probeDecision := routing.Decision{Model: req.Model}
	budgetCheck, _, ok := s.runChatQuotaGate(w, r, qctx, identity, &req, &probeDecision, estimatedInputTokens, reserveTokens)
	if !ok {
		return
	}
	r = s.withRelayContext(r, identity.TenantID, req.Model, admission)

	identity.quotaReservation = budgetCheck.Reservation
	qctx.Reservation = budgetCheck.Reservation
	defer s.finishChatReservation(budgetCheck.Reservation)
	r, cancelLease := s.bindChatLease(r, budgetCheck.Reservation)
	defer cancelLease()

	decision := s.decider.Decide(r, req.Model)
	if !req.Stream && s.tryServeProtocolCache(w, cacheServeContext{
		w: w, r: r, req: req, identity: identity, decision: decision, startedAt: startedAt,
		estimatedInputTokens: estimatedInputTokens, reservedTokens: reserveTokens,
		inboundProtocol: inboundProtocolLabel(session.inbound),
		budgetCheck:     &budgetCheck,
	}, session) {
		return
	}

	if req.Stream {
		s.protocolStream(w, r, req, identity, session, derived, thinkingMode, startedAt, estimatedInputTokens, reserveTokens, budgetCheck, qctx)
		return
	}
	s.protocolComplete(w, r, req, identity, session, derived, thinkingMode, startedAt, estimatedInputTokens, reserveTokens, budgetCheck, qctx)
}

func (s *Server) protocolComplete(
	w http.ResponseWriter,
	r *http.Request,
	req openai.ChatCompletionRequest,
	identity requestIdentity,
	session protocolSession,
	derived transform.DerivedModel,
	thinkingMode transform.ThinkingMode,
	startedAt time.Time,
	estimatedInputTokens int,
	reservedTokens int64,
	budgetCheck quota.CheckResult,
	qctx quota.RequestContext,
) {
	if !s.useChannelRelay() {
		writeAPIError(w, openai.Internal("channel relay required for multi-protocol inbound"))
		return
	}
	result, err := s.relayExecutor.Complete(r.Context(), req, req.Model, channelIdentity(identity))
	if concurrencyLeaseLost(identity) {
		err = quota.ErrConcurrencyLeaseLost
	}
	decision := routingDecisionFromRelay(result, relayModel(req.Model, result.ResolvedModel), s.decider.Decide(r, req.Model))
	if err != nil {
		s.billingService.RollbackContext(qctx, reservedTokens)
		s.rollbackBudgetReservation(identity, req.Model, budgetCheck)
		s.reportUsageDetailed(identity, decision, openai.Usage{}, nil, spanMeta{
			DurationMS:   durationMSSince(startedAt),
			Status:       "error",
			ErrorMessage: sanitizeTraceError(err.Error()),
			PromptText:   joinMessages(req.Messages),
		})
		if up, ok := err.(*adaptor.UpstreamError); ok {
			writeAPIError(w, adaptor.MapUpstreamError(up.StatusCode, up.Body, session.inbound))
			return
		}
		writeAPIError(w, leaseAwareAPIError(err))
		return
	}
	resp := result.Response
	responseContent := ""
	if len(resp.Choices) > 0 {
		msg := &resp.Choices[0].Message
		if thinkingMode == transform.ThinkingSeparate {
			responseContent = openai.ComposeMessageContent(openai.ContentText(msg.Content), msg.ReasoningContent)
		} else {
			responseContent = openai.ComposeMessageContent(openai.ContentText(msg.Content), msg.ReasoningContent)
			msg.Content = openai.NewStringContent(responseContent)
			msg.ReasoningContent = ""
		}
	}
	providerInputTokens := resp.Usage.PromptTokens
	providerOutputTokens := resp.Usage.CompletionTokens
	if providerInputTokens == 0 {
		providerInputTokens = estimatedInputTokens
	}
	if providerOutputTokens == 0 {
		providerOutputTokens = estimateTextTokens(responseContent)
	}
	actualTotal := int64(resp.Usage.TotalTokens)
	if actualTotal <= 0 {
		actualTotal = int64(providerInputTokens + providerOutputTokens)
	}
	actualModel := result.ResolvedModel
	if strings.TrimSpace(actualModel) == "" {
		actualModel = req.Model
	}
	resp.Usage.PromptTokens = providerInputTokens
	resp.Usage.CompletionTokens = providerOutputTokens
	if resp.Usage.TotalTokens == 0 {
		resp.Usage.TotalTokens = providerInputTokens + providerOutputTokens
	}
	settle := s.settleRelayQuota(r.Context(), identity, qctx, reservedTokens, actualTotal, actualModel)
	s.reportUsageDetailed(identity, decision, resp.Usage, &budgetCheck, spanMeta{
		DurationMS:     durationMSSince(startedAt),
		PromptText:     joinMessages(req.Messages),
		CompletionText: responseContent,
	})
	s.writeChatCache(identity.TenantID, identity.UserID, req, cache.Entry{
		Stream: false, Response: resp, Usage: resp.Usage,
	})

	outboundProto := outboundProtocolForChannel(result.Channel, session.outbound)
	ev := s.protocolAuditEvent(identity, r, decision, req.Model, session.inbound, outboundProto, derived, thinkingMode, startedAt, result, streamResultFromComplete(result), estimatedInputTokens, providerInputTokens, providerOutputTokens, settle.Delta, responseContent, req.Messages)
	if err := s.writeAuditEvent(ev); err != nil {
		writeAPIError(w, openai.Internal("audit write failed"))
		return
	}

	// SP3 compliance-moderation：非流式在终态外呼第三方内容安全 provider。
	if modRes := s.enforceModeration(r.Context(), identity, "response", responseContent, req.Model, decision, r.RemoteAddr, startedAt); modRes.Blocked || modRes.AuditFailed {
		if modRes.AuditFailed {
			writeAPIError(w, openai.Internal("audit write failed"))
			return
		}
		writePolicyError(w, "90002", "响应触发合规拦截", []policyengine.HitEvent{modRes.Hit})
		return
	}

	if concurrencyLeaseLost(identity) {
		writeAPIError(w, leaseAwareAPIError(quota.ErrConcurrencyLeaseLost))
		return
	}
	switch session.outbound {
	case inbound.ProtocolClaude:
		enc := outbound.NewClaudeStreamEncoder(req.Model)
		writeJSON(w, http.StatusOK, enc.CompleteResponse(resp))
	case inbound.ProtocolGemini:
		enc := outbound.NewGeminiStreamEncoder(req.Model)
		writeJSON(w, http.StatusOK, enc.CompleteResponse(resp))
	case inbound.ProtocolResponses:
		enc := outbound.NewResponsesStreamEncoder(req.Model)
		writeJSON(w, http.StatusOK, enc.Completed(responseContent, resp.Usage))
	default:
		writeJSON(w, http.StatusOK, resp)
	}
}

func streamResultFromComplete(result relay.CompleteResult) relay.StreamResult {
	return relay.StreamResult{
		Channel:       result.Channel,
		KeyRef:        result.KeyRef,
		Attempts:      result.Attempts,
		ResolvedModel: result.ResolvedModel,
		VirtualName:   result.VirtualName,
	}
}

func (s *Server) protocolStream(
	w http.ResponseWriter,
	r *http.Request,
	req openai.ChatCompletionRequest,
	identity requestIdentity,
	session protocolSession,
	derived transform.DerivedModel,
	thinkingMode transform.ThinkingMode,
	startedAt time.Time,
	estimatedInputTokens int,
	reservedTokens int64,
	budgetCheck quota.CheckResult,
	qctx quota.RequestContext,
) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeAPIError(w, openai.Internal("streaming unsupported"))
		return
	}

	var claudeEnc *outbound.ClaudeStreamEncoder
	var geminiEnc *outbound.GeminiStreamEncoder
	var responsesEnc *outbound.ResponsesStreamEncoder
	switch session.outbound {
	case inbound.ProtocolClaude:
		claudeEnc = outbound.NewClaudeStreamEncoder(req.Model)
		if line := claudeEnc.MessageStart(); len(line) > 0 {
			_, writeErr := w.Write(line)
			recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
			flusher.Flush()
		}
	case inbound.ProtocolResponses:
		responsesEnc = outbound.NewResponsesStreamEncoder(req.Model)
		if line := responsesEnc.Created(); len(line) > 0 {
			_, writeErr := w.Write(line)
			recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
			flusher.Flush()
		}
	case inbound.ProtocolGemini:
		geminiEnc = outbound.NewGeminiStreamEncoder(req.Model)
	}

	var responseBuilder strings.Builder
	var accounting streamAccounting
	var reasoningState openai.StreamReasoningState
	var blockedHits []policyengine.HitEvent

	push := func(chunk openai.StreamChunk) error {
		if concurrencyLeaseLost(identity) {
			return quota.ErrConcurrencyLeaseLost
		}
		accounting.observe(chunk)
		transform.ApplyStreamDelta(&chunk, thinkingMode)
		if len(chunk.Choices) > 0 {
			delta := &chunk.Choices[0].Delta
			delta.Content = openai.NormalizeThinkTags(delta.Content)
			delta.ReasoningContent = openai.NormalizeThinkTags(delta.ReasoningContent)
			if thinkingMode != transform.ThinkingSeparate {
				merged := reasoningState.MergeDelta(responseBuilder.String(), delta.ReasoningContent, delta.Content)
				if merged != "" {
					policyResult := s.evaluatePolicy(merged, makeEvalContext(identity, "response"))
					if policyResult.Blocked {
						blockedHits = append(blockedHits, policyResult.Hits...)
						return fmt.Errorf("policy blocked stream chunk")
					}
					delta.Content = policyResult.RedactedText
					responseBuilder.WriteString(delta.Content)
				}
				delta.ReasoningContent = ""
			} else if delta.Content != "" || delta.ReasoningContent != "" {
				responseBuilder.WriteString(delta.Content)
				if delta.ReasoningContent != "" {
					responseBuilder.WriteString(delta.ReasoningContent)
				}
			}
		}

		switch session.outbound {
		case inbound.ProtocolClaude:
			for _, line := range claudeEnc.EncodeChunk(chunk) {
				if _, err := w.Write(line); err != nil {
					recordDiagnosticFailure(r.Context(), err, observability.ReasonDownstreamError)
					return err
				}
			}
		case inbound.ProtocolGemini:
			for _, line := range geminiEnc.EncodeChunk(chunk) {
				if _, err := w.Write(line); err != nil {
					recordDiagnosticFailure(r.Context(), err, observability.ReasonDownstreamError)
					return err
				}
			}
		case inbound.ProtocolResponses:
			for _, line := range responsesEnc.EncodeChunk(chunk) {
				if _, err := w.Write(line); err != nil {
					recordDiagnosticFailure(r.Context(), err, observability.ReasonDownstreamError)
					return err
				}
			}
		default:
			payload, err := json.Marshal(chunk)
			if err != nil {
				return err
			}
			if _, err := w.Write([]byte("data: " + string(payload) + "\n\n")); err != nil {
				recordDiagnosticFailure(r.Context(), err, observability.ReasonDownstreamError)
				return err
			}
		}
		flusher.Flush()
		return nil
	}

	streamResult, streamErr := s.relayExecutor.Stream(r.Context(), req, req.Model, channelIdentity(identity), push)
	decision := routingDecisionFromStream(streamResult, relayModel(req.Model, streamResult.ResolvedModel), s.decider.Decide(r, req.Model))
	if concurrencyLeaseLost(identity) {
		streamErr = quota.ErrConcurrencyLeaseLost
	}
	requestTimedOut := errors.Is(r.Context().Err(), context.DeadlineExceeded)
	if requestTimedOut {
		streamErr = fmt.Errorf("stream:request_timeout: %w", r.Context().Err())
	}

	recordStreamDiagnostic(r.Context(), streamErr, len(blockedHits) > 0)

	if streamErr != nil {
		if requestTimedOut {
			defer func() {
				_, writeErr := w.Write([]byte("data: [DONE]\n\n"))
				recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
				flusher.Flush()
			}()
		}
		s.settleInterruptedStreamObservedUsage(accounting.usage(estimatedInputTokens, true), identity, decision, estimatedInputTokens, estimateTextTokens(responseBuilder.String()), reservedTokens, &budgetCheck, qctx, spanMeta{Status: "error", ErrorMessage: sanitizeTraceError(formatStreamError(streamErr)), PromptText: joinMessages(req.Messages), CompletionText: responseBuilder.String(), DurationMS: durationMSSince(startedAt)})
		if errors.Is(streamErr, quota.ErrConcurrencyLeaseLost) {
			writeStreamAPIError(w, flusher, leaseAwareAPIError(streamErr))
			return
		}
		if len(blockedHits) > 0 {
			writeStreamPolicyError(w, flusher, "90002", "响应触发合规拦截", blockedHits)
			return
		}
		if up, ok := streamErr.(*adaptor.UpstreamError); ok {
			apiErr := adaptor.MapUpstreamError(up.StatusCode, up.Body, session.inbound)
			if apiErr.Code == "42902" {
				writeStreamAPIError(w, flusher, apiErr)
				return
			}
			writeStreamError(w, flusher, apiErr.Message)
			return
		}
		writeStreamError(w, flusher, formatStreamError(streamErr))
		return
	}

	responseText := responseBuilder.String()
	if tail := reasoningState.CloseOpenReasoning(); tail != "" {
		responseText += tail
	}
	// SP3 compliance-moderation：流式在流尾外呼第三方内容安全 provider。
	if modRes := s.enforceModeration(r.Context(), identity, "response", responseText, req.Model, decision, r.RemoteAddr, startedAt); modRes.Blocked || modRes.AuditFailed {
		s.billingService.RollbackContext(qctx, reservedTokens)
		s.rollbackBudgetReservation(identity, req.Model, budgetCheck)
		if modRes.AuditFailed {
			writeStreamError(w, flusher, "audit write failed")
			return
		}
		writeStreamPolicyError(w, flusher, "90002", "响应触发合规拦截", []policyengine.HitEvent{modRes.Hit})
		return
	}
	streamUsage := accounting.usage(estimatedInputTokens, false)
	inputTokens := streamUsage.PromptTokens
	outputTokens := streamUsage.CompletionTokens
	actualModel := streamResult.ResolvedModel
	if strings.TrimSpace(actualModel) == "" {
		actualModel = req.Model
	}
	settle := s.settleRelayQuota(r.Context(), identity, qctx, reservedTokens, int64(streamUsage.TotalTokens), actualModel)
	s.reportUsageDetailed(identity, decision, streamUsage, &budgetCheck, spanMeta{
		DurationMS:     durationMSSince(startedAt),
		PromptText:     joinMessages(req.Messages),
		CompletionText: responseText,
	})

	if concurrencyLeaseLost(identity) {
		writeStreamPolicyError(w, flusher, "50302", formatStreamError(quota.ErrConcurrencyLeaseLost), nil)
		return
	}
	usage := streamUsage
	switch session.outbound {
	case inbound.ProtocolClaude:
		for _, line := range claudeEnc.Final(usage) {
			_, writeErr := w.Write(line)
			recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
		}
	case inbound.ProtocolGemini:
		_, writeErr := w.Write([]byte("data: [DONE]\n\n"))
		recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
	case inbound.ProtocolResponses:
		if line := responsesEnc.Done(usage); len(line) > 0 {
			_, writeErr := w.Write(line)
			recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
		}
	}
	flusher.Flush()

	outboundProto := outboundProtocolForChannel(streamResult.Channel, session.outbound)
	ev := s.protocolAuditEvent(identity, r, decision, req.Model, session.inbound, outboundProto, derived, thinkingMode, startedAt, relay.CompleteResult{Channel: streamResult.Channel, KeyRef: streamResult.KeyRef}, streamResult, estimatedInputTokens, inputTokens, outputTokens, settle.Delta, responseText, req.Messages)
	recordDiagnosticFailure(r.Context(), s.writeAuditEvent(ev), observability.ReasonInternalError)
}

func outboundProtocolForChannel(ch channel.Channel, clientProtocol string) string {
	if ch.ID == "" {
		return clientProtocol
	}
	switch strings.ToLower(strings.TrimSpace(ch.ProviderType)) {
	case "claude", "anthropic":
		return outbound.ProtocolClaude
	case "gemini", "google":
		return outbound.ProtocolGemini
	default:
		return "openai-compatible"
	}
}

func (s *Server) protocolAuditEvent(
	identity requestIdentity,
	r *http.Request,
	decision routing.Decision,
	model string,
	inboundProto string,
	outboundProto string,
	derived transform.DerivedModel,
	thinkingMode transform.ThinkingMode,
	startedAt time.Time,
	result relay.CompleteResult,
	streamResult relay.StreamResult,
	estimatedInput int,
	inputTokens int,
	outputTokens int,
	settleDelta int64,
	responseText string,
	messages []openai.ChatMessage,
) audit.Event {
	ev := audit.Event{
		ID:               makeID("audit"),
		TenantID:         identity.TenantID,
		EventTime:        time.Now().UTC().Format(time.RFC3339),
		EventType:        "chat_call",
		UserID:           identity.UserID,
		UserEmail:        identity.UserEmail,
		DepartmentID:     identity.DepartmentID,
		SessionID:        identity.SessionID,
		TraceID:          identity.TraceID,
		DeploymentID:     identity.DeploymentID,
		AgentID:          identity.BillingAgentID,
		ExecutionAgentID: identity.ExecutionAgentID,
		BusinessUserID:   identity.BusinessUserID,
		ClientType:       "multi-protocol",
		ClientIP:         r.RemoteAddr,
		Provider:         decision.Provider,
		Model:            model,
		Route:            decision.Route,
		ChannelID:        decision.ChannelID,
		ChannelKeyRef:    result.KeyRef,
		APITokenID:       identity.APITokenID,
		InboundProtocol:  inboundProto,
		OutboundProtocol: outboundProto,
		ReasoningEffort:  derived.ReasoningEffort,
		ThinkingMode:     string(thinkingMode),
		InputTokens:      inputTokens,
		OutputTokens:     outputTokens,
		TotalTokens:      inputTokens + outputTokens,
		LatencyMS:        time.Since(startedAt).Milliseconds(),
		EstimatedTokens:  estimatedInput,
		ActualTokens:     inputTokens + outputTokens,
		SettleDelta:      settleDelta,
		Digest: &audit.Digest{
			PromptHash:      hashText(joinMessages(messages)),
			ResponseHash:    hashText(responseText),
			PromptSummary:   summarize(joinMessages(messages), 120),
			ResponseSummary: summarize(responseText, 120),
		},
	}
	enrichAuditFromAttempts(&ev, streamResult.Attempts)
	enrichAuditRoutingPolicy(&ev, streamResult.PickDecision)
	ctx := context.Background()
	if r != nil {
		ctx = r.Context()
	}
	applyVirtualAudit(ctx, &ev, streamResult.VirtualName, streamResult.ResolvedModel, streamResult.Attempts)
	return ev
}
