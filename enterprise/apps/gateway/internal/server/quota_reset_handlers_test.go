package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/quota"
)

func quotaResetServer(t *testing.T) (*Server, *fakeAuditWriter, *quota.Tracker, quota.RequestContext) {
	t.Helper()
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "reset-token")
	t.Setenv("GATEWAY_QUOTA_POOL", "")
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "")
	t.Setenv("GATEWAY_BUDGET_BACKEND", "")
	dir := t.TempDir()
	cfg := filepath.Join(dir, "quotas.json")
	if err := os.WriteFile(cfg, []byte(`{"users":{"U1":{"monthlyTokens":100,"action":"block"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	tr := quota.NewTracker(cfg, filepath.Join(dir, "usage.json"), nil)
	ctx := quota.RequestContext{TenantID: "T1", UserID: "U1", Role: "staff", Model: "m"}
	check := tr.CheckRequest(ctx, 40, 0)
	if !check.Allowed {
		t.Fatalf("seed admission=%+v", check)
	}
	if err := tr.FinishReservationTokens(check.Reservation, 40); err != nil {
		t.Fatal(err)
	}
	writer := &fakeAuditWriter{}
	return &Server{quotaTracker: tr, audit: writer}, writer, tr, ctx
}

func TestQuotaResetWritesAudit(t *testing.T) {
	s, writer, tr, ctx := quotaResetServer(t)
	body, _ := json.Marshal(map[string]string{
		"tenant_id": "T1", "subject_kind": "user", "subject_id": "U1", "actor_user_id": "admin-1",
	})
	req := httptest.NewRequest(http.MethodPost, "/internal/quota/reset", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer reset-token")
	rec := httptest.NewRecorder()
	s.handleQuotaReset(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if tr.Remaining(ctx).Used != 0 {
		t.Fatalf("used=%d", tr.Remaining(ctx).Used)
	}
	if len(writer.events) != 1 {
		t.Fatalf("audit events=%d", len(writer.events))
	}
	ev := writer.events[0]
	if ev.EventType != "quota_period_reset" || ev.UserID != "admin-1" {
		t.Fatalf("event=%+v", ev)
	}
	if !bytes.Contains(ev.Attempts, []byte(`"monthly_tokens":40`)) && !bytes.Contains(ev.Attempts, []byte(`"monthly_tokens": 40`)) {
		t.Fatalf("audit missing before usage: %s", ev.Attempts)
	}
}

func TestQuotaResetRejectsRole(t *testing.T) {
	s, _, tr, ctx := quotaResetServer(t)
	body, _ := json.Marshal(map[string]string{
		"tenant_id": "T1", "subject_kind": "role", "subject_id": "staff", "actor_user_id": "admin-1",
	})
	req := httptest.NewRequest(http.MethodPost, "/internal/quota/reset", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer reset-token")
	rec := httptest.NewRecorder()
	s.handleQuotaReset(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["error"] != "unsupported_subject" {
		t.Fatalf("payload=%v", payload)
	}
	if tr.Remaining(ctx).Used != 40 {
		t.Fatalf("used changed to %d", tr.Remaining(ctx).Used)
	}
}

func TestQuotaResetRequiresInternalToken(t *testing.T) {
	s, _, _, _ := quotaResetServer(t)
	req := httptest.NewRequest(http.MethodPost, "/internal/quota/reset", bytes.NewReader([]byte(`{}`)))
	rec := httptest.NewRecorder()
	s.handleQuotaReset(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d", rec.Code)
	}
}

var _ audit.EventWriter = (*fakeAuditWriter)(nil)
