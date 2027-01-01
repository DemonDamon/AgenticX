package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/quota"
)

type quotaResetRequest struct {
	TenantID    string `json:"tenant_id"`
	SubjectKind string `json:"subject_kind"`
	SubjectID   string `json:"subject_id"`
	ActorUserID string `json:"actor_user_id"`
}

func (s *Server) handleQuotaReset(w http.ResponseWriter, r *http.Request) {
	if !gatewayInternalAuthorized(r) {
		writeAPIError(w, openai.Unauthorized("unauthorized"))
		return
	}
	var body quotaResetRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_body"})
		return
	}
	body.TenantID = strings.TrimSpace(body.TenantID)
	body.SubjectKind = strings.TrimSpace(body.SubjectKind)
	body.SubjectID = strings.TrimSpace(body.SubjectID)
	body.ActorUserID = strings.TrimSpace(body.ActorUserID)
	if body.TenantID == "" || body.SubjectKind == "" || body.SubjectID == "" || body.ActorUserID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "missing_fields"})
		return
	}
	switch body.SubjectKind {
	case "user", "dept", "tenant", "pat", "agent":
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "unsupported_subject"})
		return
	}
	if s.quotaTracker == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "quota_unavailable"})
		return
	}
	subj := quota.ResetSubject{TenantID: body.TenantID, Kind: body.SubjectKind, ID: body.SubjectID}
	preview := quota.ResetBefore{MonthlyTokens: s.quotaTracker.Remaining(quota.RequestContext{
		TenantID: body.TenantID,
		UserID:   body.SubjectID,
	}).Used}
	payload, _ := json.Marshal(map[string]any{
		"actor_user_id": body.ActorUserID,
		"subject_kind":  body.SubjectKind,
		"subject_id":    body.SubjectID,
		"before":        preview,
	})
	if err := s.writeAuditEvent(audit.Event{
		ID:        makeID("quota_period_reset"),
		TenantID:  body.TenantID,
		EventType: "quota_period_reset",
		UserID:    body.ActorUserID,
		Route:     "/internal/quota/reset",
		Attempts:  payload,
	}); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "audit_failed"})
		return
	}
	before, err := s.quotaTracker.ResetPeriodUsage(subj)
	if err != nil {
		if errors.Is(err, quota.ErrUnsupportedSubject) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "unsupported_subject"})
			return
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "reset_failed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"tenant_id":    body.TenantID,
		"subject_kind": body.SubjectKind,
		"subject_id":   body.SubjectID,
		"before":       before,
	})
}
