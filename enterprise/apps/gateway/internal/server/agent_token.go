package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	gatewayauth "github.com/agenticx/enterprise/gateway/internal/auth"
	"github.com/agenticx/enterprise/gateway/internal/identity"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"log/slog"
)

func loadAgentTokenKeys(logger *slog.Logger) *identity.KeySet {
	keys, err := identity.LoadKeysFromEnv()
	if err != nil {
		if logger != nil {
			logger.Warn("agent token signing key invalid; feature disabled", "error", err)
		}
		return &identity.KeySet{}
	}
	return keys
}

type agentTokenExchangeBody struct {
	SessionID           string  `json:"session_id"`
	AgentID             string  `json:"agent_id"`
	Audience            string  `json:"audience"`
	ThreadID            string  `json:"thread_id"`
	TraceID             string  `json:"trace_id"`
	ParentToken         string  `json:"parent_token"`
	ChainBudgetUnit     string  `json:"chain_budget_unit"`
	ChainBudgetLimit    float64 `json:"chain_budget_limit"`
	ChainBudgetHopLimit float64 `json:"chain_budget_hop_limit"`
}

func (s *Server) handleAgentTokenExchange(w http.ResponseWriter, r *http.Request) {
	if s == nil || s.agentKeys == nil || !s.agentKeys.Enabled() {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "agent_token_disabled"})
		return
	}
	pat, err := s.verifyAgentTokenPAT(r)
	if err != nil {
		writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		return
	}
	if allow := ServicePATIDsFromEnv(); len(allow) > 0 && !allow[pat.APITokenID] {
		writeAPIError(w, openai.Forbidden("service credential required"))
		return
	}
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		writeAPIError(w, openai.BadRequest("invalid body"))
		return
	}
	var body agentTokenExchangeBody
	if err := json.Unmarshal(raw, &body); err != nil {
		writeAPIError(w, openai.BadRequest("invalid body"))
		return
	}
	budgetID, budgetUnit, budgetLimit, hopLimit, budgetErr := s.resolveChainBudget(pat.TenantID, body)
	if budgetErr != nil {
		writeAgentTokenError(w, budgetErr)
		return
	}
	token, claims, err := identity.Exchange(r.Context(), s.agentKeys, s.agentLookup, pat.TenantID, pat.UserID, identity.ExchangeRequest{
		SessionID:           body.SessionID,
		AgentID:             body.AgentID,
		Audience:            body.Audience,
		ThreadID:            body.ThreadID,
		TraceID:             body.TraceID,
		ParentToken:         body.ParentToken,
		ChainBudgetID:       budgetID,
		ChainBudgetUnit:     budgetUnit,
		ChainBudgetLimit:    budgetLimit,
		ChainBudgetHopLimit: hopLimit,
	}, time.Now().UTC())
	if err != nil {
		writeAgentTokenError(w, err)
		return
	}
	taskID := strings.TrimSpace(claims.SessionID)
	if taskID == "" {
		taskID = ""
	}
	_ = s.writeAuditEvent(audit.Event{
		ID:               makeID("audit"),
		TenantID:         pat.TenantID,
		EventTime:        time.Now().UTC().Format(time.RFC3339),
		EventType:        "delegation",
		UserID:           pat.UserID,
		SessionID:        claims.SessionID,
		TaskID:           taskID,
		Route:            "local",
		ClientType:       "api-token",
		AgentID:          claims.BillingAgentID,
		ExecutionAgentID: claims.ExecutingAgentID,
		BusinessUserID:   claims.UserID,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"token":      token,
		"token_type": "Bearer",
		"expires_in": identity.DefaultTTL,
		"audience":   identity.NormalizeAudience(body.Audience),
		"token_id":   claims.TokenID,
	})
}

func (s *Server) resolveChainBudget(tenantID string, body agentTokenExchangeBody) (string, string, float64, float64, error) {
	if quota.ChainBudgetMode() == "off" {
		return "", "", 0, 0, nil
	}
	unit := strings.ToLower(strings.TrimSpace(body.ChainBudgetUnit))
	if unit == "" {
		unit = quota.BudgetUnitTokens
	}
	if unit != quota.BudgetUnitTokens && unit != quota.BudgetUnitCostUSD {
		return "", "", 0, 0, identity.ErrInvalid
	}
	parentToken := strings.TrimSpace(body.ParentToken)
	if parentToken == "" {
		if body.ChainBudgetLimit <= 0 {
			return "", "", 0, 0, nil
		}
		id, err := quota.NewChainBudgetID()
		if err != nil {
			return "", "", 0, 0, identity.ErrUnavailable
		}
		return id, unit, body.ChainBudgetLimit, body.ChainBudgetHopLimit, nil
	}
	parent, _, err := identity.VerifyAny(s.agentKeys, parentToken, time.Now().UTC())
	if err != nil {
		return "", "", 0, 0, identity.ErrInvalid
	}
	if parent.ChainBudgetID == "" {
		if body.ChainBudgetLimit > 0 || body.ChainBudgetHopLimit > 0 {
			return "", "", 0, 0, identity.ErrInvalid
		}
		return "", "", 0, 0, nil
	}
	if body.ChainBudgetLimit > 0 && body.ChainBudgetLimit > parent.ChainBudgetLimit {
		return "", "", 0, 0, identity.ErrInvalid
	}
	if s.quotaTracker == nil {
		return "", "", 0, 0, identity.ErrUnavailable
	}
	remainCtx := quota.RequestContext{
		TenantID:            tenantID,
		ChainBudgetID:       parent.ChainBudgetID,
		ChainBudgetUnit:     parent.ChainBudgetUnit,
		ChainBudgetLimit:    parent.ChainBudgetLimit,
		ChainBudgetHopLimit: parent.ChainBudgetHopLimit,
		ChainBudgetHopKey:   parent.TokenID,
	}
	remaining, _, _, remErr := s.quotaTracker.ChainBudgetRemaining(tenantID, remainCtx)
	if remErr != nil {
		return "", "", 0, 0, identity.ErrUnavailable
	}
	if body.ChainBudgetHopLimit > 0 && body.ChainBudgetHopLimit > remaining {
		return "", "", 0, 0, identity.ErrInvalid
	}
	return parent.ChainBudgetID, parent.ChainBudgetUnit, parent.ChainBudgetLimit, body.ChainBudgetHopLimit, nil
}

func (s *Server) verifyAgentTokenPAT(r *http.Request) (gatewayauth.PATIdentity, error) {
	token := bearerToken(r.Header.Get("authorization"))
	if token == "" || !strings.HasPrefix(token, "agx-pat-") {
		return gatewayauth.PATIdentity{}, errors.New("missing pat")
	}
	if s.agentTokenPAT != nil {
		return s.agentTokenPAT(r.Context(), token)
	}
	if s.patVerifier == nil {
		return gatewayauth.PATIdentity{}, errors.New("auth:pat:database_unavailable")
	}
	return s.patVerifier.Verify(r.Context(), token)
}

func writeAgentTokenError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, identity.ErrDisabled):
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "agent_token_disabled"})
	case errors.Is(err, identity.ErrUnavailable):
		writeAPIError(w, openai.APIError{Code: "50301", Message: "agent token unavailable", HTTPStatus: http.StatusServiceUnavailable})
	default:
		writeAPIError(w, openai.Forbidden("agent token exchange rejected"))
	}
}

func audienceForPath(path string) string {
	if strings.HasPrefix(path, "/mcp/") || strings.HasPrefix(path, "/v1/mcp/") {
		return identity.AudienceTool
	}
	return identity.AudienceModel
}

func (s *Server) identityFromAgentToken(r *http.Request, token string) (requestIdentity, error) {
	claims, aud, err := identity.VerifyAny(s.agentKeys, token, time.Now().UTC())
	if err != nil {
		return requestIdentity{}, err
	}
	if aud != audienceForPath(r.URL.Path) {
		return requestIdentity{}, errors.New("agent token audience mismatch")
	}
	if err := identity.RecheckLive(r.Context(), s.agentLookup, claims); err != nil {
		return requestIdentity{}, err
	}
	if s.authzEpochs != nil && claims.UserID != "" && s.authzEpochs.IsStale(claims.TenantID, claims.UserID, claims.AuthzVersion) {
		return requestIdentity{}, errors.New("auth:stale_authorization")
	}
	id := requestIdentity{
		TenantID:            claims.TenantID,
		UserID:              claims.AuthSubject,
		SessionID:           claims.SessionID,
		Scopes:              []string{"workspace:chat"},
		ClientType:          "agent-token",
		AgentID:             claims.ExecutingAgentID,
		BusinessUserID:      claims.UserID,
		BillingAgentID:      claims.BillingAgentID,
		ExecutionAgentID:    claims.ExecutingAgentID,
		AuthSubject:         claims.AuthSubject,
		AgentChain:          append([]string{}, claims.AgentChain...),
		TokenID:             claims.TokenID,
		ThreadID:            claims.ThreadID,
		TraceID:             claims.TraceID,
		AuthzVersion:        claims.AuthzVersion,
		AuthViaAgentToken:   true,
		SessionVerified:     strings.TrimSpace(claims.SessionID) != "",
		ChainBudgetID:       claims.ChainBudgetID,
		ChainBudgetUnit:     claims.ChainBudgetUnit,
		ChainBudgetLimit:    claims.ChainBudgetLimit,
		ChainBudgetHopLimit: claims.ChainBudgetHopLimit,
	}
	id = enrichTraceFromRequest(id, r)
	id.SessionID = claims.SessionID
	id.AgentID = claims.ExecutingAgentID
	if claims.TraceID != "" {
		id.TraceID = claims.TraceID
	}
	return id, nil
}
