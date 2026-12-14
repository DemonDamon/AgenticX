package server

import (
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/billing"
	"github.com/agenticx/enterprise/gateway/internal/observability"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/agenticx/enterprise/gateway/internal/routing"
)

func (s *Server) estimateRequestCostUSD(model string, inputTokens int) float64 {
	if inputTokens <= 0 {
		return 0
	}
	outEstimate := inputTokens / 4
	if outEstimate <= 0 {
		outEstimate = 1
	}
	usage := openai.Usage{
		PromptTokens:     inputTokens,
		CompletionTokens: outEstimate,
		TotalTokens:      inputTokens + outEstimate,
	}
	table := s.activePricingTable()
	if table == nil {
		return float64(usage.TotalTokens) * 0.000001
	}
	return table.ComputeCostUSD(model, usage)
}

func (s *Server) applyBudgetFallback(req *openai.ChatCompletionRequest, decision *routing.Decision, check quota.CheckResult) {
	if check.FallbackModel == "" {
		return
	}
	req.Model = check.FallbackModel
	decision.Model = check.FallbackModel
}

func (s *Server) rollbackBudgetReservation(identity requestIdentity, model string, check quota.CheckResult) {
	if s.quotaTracker == nil {
		return
	}
	if check.Reservation != nil {
		if err := s.quotaTracker.FinishReservation(check.Reservation, 0, 0); err != nil {
			s.logger.Error("quota reservation rollback failed", "error", err)
		}
		return
	}
	if check.BudgetReceipt != nil {
		var lastErr error
		// One attempt plus up to two retries. The receipt refund is idempotent.
		for attempt := 0; attempt < 3; attempt++ {
			if err := s.quotaTracker.RollbackBudgetReceipt(check.BudgetReceipt); err == nil {
				return
			} else {
				lastErr = err
			}
		}
		if s.logger != nil {
			s.logger.Error("budget reservation rollback failed", "error", lastErr)
		} else {
			log.Printf("[budget] reservation rollback failed: %v", lastErr)
		}
		return
	}
	if check.BudgetReservedTokens == 0 && check.BudgetReservedCost == 0 {
		return
	}
	s.quotaTracker.RollbackBudget(s.quotaContext(identity, model), check.BudgetReservedTokens, check.BudgetReservedCost)
}

func (s *Server) emitBudgetAuditIfNeeded(identity requestIdentity, check quota.CheckResult, r *http.Request) {
	if s.audit == nil || check.Kind != "budget" {
		return
	}
	eventType := ""
	if !check.Allowed {
		eventType = "budget.block"
	} else if check.Warn {
		eventType = "budget.warn"
	}
	if eventType == "" {
		return
	}
	ev := audit.Event{
		ID:               makeID("audit"),
		TenantID:         identity.TenantID,
		EventTime:        time.Now().UTC().Format(time.RFC3339),
		EventType:        eventType,
		UserID:           identity.UserID,
		UserEmail:        identity.UserEmail,
		DepartmentID:     identity.DepartmentID,
		SessionID:        identity.SessionID,
		TraceID:          identity.TraceID,
		DeploymentID:     identity.DeploymentID,
		AgentID:          identity.BillingAgentID,
		ExecutionAgentID: identity.ExecutionAgentID,
		BusinessUserID:   identity.BusinessUserID,
		APITokenID:       identity.APITokenID,
		ClientType:       "web-portal",
		ClientIP:         r.RemoteAddr,
		Route:            check.Description,
	}
	_ = s.writeAuditEvent(ev)
}

// emitQuotaBlockAudit records an admission denial exactly once. Denials
// return before the allowed-path budget audit, so budget blocks are emitted
// here instead of through emitBudgetAuditIfNeeded.
func (s *Server) emitQuotaBlockAudit(identity requestIdentity, check quota.CheckResult, model string, r *http.Request) {
	if s.audit == nil {
		return
	}
	eventType := "quota.block"
	switch {
	case check.StorageError:
		eventType = "quota.error"
	case check.Kind == "budget":
		eventType = "budget.block"
	}
	clientType := identity.ClientType
	if clientType == "" {
		clientType = "web-portal"
	}
	ev := audit.Event{
		ID:               makeID("audit"),
		TenantID:         identity.TenantID,
		EventTime:        time.Now().UTC().Format(time.RFC3339),
		EventType:        eventType,
		UserID:           identity.UserID,
		UserEmail:        identity.UserEmail,
		DepartmentID:     identity.DepartmentID,
		SessionID:        identity.SessionID,
		TraceID:          identity.TraceID,
		DeploymentID:     identity.DeploymentID,
		AgentID:          identity.BillingAgentID,
		ExecutionAgentID: identity.ExecutionAgentID,
		BusinessUserID:   identity.BusinessUserID,
		ClientType:       clientType,
		ClientIP:         r.RemoteAddr,
		Model:            model,
		Route:            check.Description,
		APITokenID:       identity.APITokenID,
	}
	_ = s.writeAuditEvent(fillAuditCorrelation(ev, identity))
}

// runChatQuotaGate performs TPM/RPM/concurrency/monthly/budget checks for chat requests.
func (s *Server) runChatQuotaGate(
	w http.ResponseWriter,
	r *http.Request,
	qctx quota.RequestContext,
	identity requestIdentity,
	req *openai.ChatCompletionRequest,
	decision *routing.Decision,
	estimatedInputTokens int,
	reserveTokens int64,
) (quota.CheckResult, billing.Reservation, bool) {
	phases := observability.PhasesFromContext(r.Context())
	if phases != nil {
		started := time.Now()
		defer func() { phases.ObserveAdmission(time.Since(started)) }()
	}
	qctx.Context = r.Context()
	costModel := req.Model
	if strings.TrimSpace(qctx.Model) != "" {
		costModel = qctx.Model
	}
	estimatedCost := s.estimateRequestCostUSD(costModel, estimatedInputTokens)
	if s.useChannelRelay() {
		reservation := s.billingService.ReserveContext(qctx, reserveTokens, estimatedCost)
		if !reservation.Allowed {
			s.finishChatReservation(reservation.Check.Reservation)
			phases.SetReason(observability.ReasonQuotaDenied)
			s.emitQuotaBlockAudit(identity, reservation.Check, costModel, r)
			s.writeQuotaError(w, reservation.Check)
			return reservation.Check, reservation, false
		}
		s.applyQuotaHeaders(w, reservation.Check)
		s.applyBudgetFallback(req, decision, reservation.Check)
		s.emitBudgetAuditIfNeeded(identity, reservation.Check, r)
		return reservation.Check, reservation, true
	}
	check := s.quotaTracker.CheckRequest(qctx, int64(estimatedInputTokens), estimatedCost)
	if !check.Allowed {
		s.finishChatReservation(check.Reservation)
		phases.SetReason(observability.ReasonQuotaDenied)
		s.emitQuotaBlockAudit(identity, check, costModel, r)
		s.writeQuotaError(w, check)
		return check, billing.Reservation{}, false
	}
	s.applyQuotaHeaders(w, check)
	s.applyBudgetFallback(req, decision, check)
	s.emitBudgetAuditIfNeeded(identity, check, r)
	return check, billing.Reservation{}, true
}

func (s *Server) rollbackChatQuotaAndBudget(identity requestIdentity, model string, tokens int, check quota.CheckResult) {
	if check.Reservation != nil {
		s.rollbackBudgetReservation(identity, model, check)
		return
	}
	s.rollbackQuotaReservation(s.quotaContext(identity, model), tokens)
	s.rollbackBudgetReservation(identity, model, check)
}

// finishChatReservation catches every early return after admission. A selected
// successful/partial outcome is immutable, so it cannot refund consumed output.
func (s *Server) finishChatReservation(receipt *quota.ReservationReceipt) {
	if s.quotaTracker == nil || receipt == nil {
		return
	}
	if err := s.quotaTracker.FinishReservation(receipt, 0, 0); err != nil {
		s.logger.Error("quota reservation finalization failed", "error", err)
	}
	s.quotaTracker.ReleaseReservation(receipt)
}
