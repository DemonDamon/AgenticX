package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"time"

	"github.com/agenticx/enterprise/gateway/internal/observability"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/agenticx/enterprise/gateway/internal/relay"
	"github.com/agenticx/enterprise/gateway/internal/routing"
	"github.com/agenticx/enterprise/gateway/internal/transform"
)

func consumerAuditServer(t *testing.T, quotaRaw, budgetRaw string) (*Server, *fakeAuditWriter) {
	t.Helper()
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	t.Setenv("GATEWAY_QUOTA_POOL", "off")
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "off")
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	if err := os.WriteFile(cfgPath, []byte(quotaRaw), 0o600); err != nil {
		t.Fatal(err)
	}
	budgetPath := filepath.Join(dir, "budgets.json")
	if budgetRaw == "" {
		budgetRaw = `{"version":2,"users":{}}`
	}
	if err := os.WriteFile(budgetPath, []byte(budgetRaw), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GATEWAY_BUDGET_CONFIG_FILE", budgetPath)
	t.Setenv("GATEWAY_BUDGET_USAGE_FILE", filepath.Join(dir, "budget-usage.json"))
	fake := &fakeAuditWriter{}
	srv := &Server{
		quotaTracker: quota.NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil),
		audit:        fake,
	}
	return srv, fake
}

func consumerAuditIdentity() requestIdentity {
	return requestIdentity{
		TenantID:         "t1",
		UserID:           "cred-user",
		APITokenID:       9001,
		BusinessUserID:   "U9",
		BillingAgentID:   "AGT1",
		ExecutionAgentID: "AGT2",
		SessionID:        "S1",
		ClientType:       "api-token",
	}
}

func TestBudgetWarnAuditCarriesConsumerFields(t *testing.T) {
	srv, fake := consumerAuditServer(t, `{"defaults":{"role":{},"model":{}},"users":{},"departments":{}}`, "")
	identity := consumerAuditIdentity()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	srv.emitBudgetAuditIfNeeded(identity, quota.CheckResult{Allowed: true, Warn: true, Kind: "budget", Description: "policy:budget:warn"}, req)
	if len(fake.events) != 1 || fake.events[0].EventType != "budget.warn" ||
		fake.events[0].AgentID != "AGT1" || fake.events[0].ExecutionAgentID != "AGT2" || fake.events[0].BusinessUserID != "U9" || fake.events[0].APITokenID != 9001 {
		t.Fatalf("budget warn event missing consumer fields: %+v", fake.events)
	}
}

func TestProtocolAuditEventCarriesConsumerFields(t *testing.T) {
	srv := &Server{}
	identity := consumerAuditIdentity()
	req := httptest.NewRequest(http.MethodPost, "/v1/messages", nil)
	ev := srv.protocolAuditEvent(identity, req, routing.Decision{}, "m", "claude", "openai-chat", transform.DerivedModel{}, "", time.Now(), relay.CompleteResult{}, relay.StreamResult{}, 0, 0, 0, 0, "", nil)
	if ev.AgentID != "AGT1" || ev.ExecutionAgentID != "AGT2" || ev.BusinessUserID != "U9" {
		t.Fatalf("protocol audit event missing consumer fields: %+v", ev)
	}
}

func TestWriteQuotaErrorConsumerStorageIs503(t *testing.T) {
	rec := httptest.NewRecorder()
	srv := &Server{}
	srv.writeQuotaError(rec, quota.CheckResult{Allowed: false, StorageError: true, Kind: "consumer", Description: "consumer quota storage unavailable"})
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("consumer storage error status = %d, want 503; body=%s", rec.Code, rec.Body.String())
	}
}

func TestQuotaDenialWritesSingleBlockEvent(t *testing.T) {
	srv, fake := consumerAuditServer(t,
		`{"defaults":{"role":{},"model":{}},"users":{"cred-user":{"monthlyTokens":10,"action":"block"}},"departments":{}}`,
		"",
	)
	identity := consumerAuditIdentity()
	ctx, _ := observability.NewPhaseSampler(1, nil, nil).Start(context.Background())
	request := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil).WithContext(ctx)
	decision := routing.Decision{}
	_, _, allowed := srv.runChatQuotaGate(httptest.NewRecorder(), request, srv.quotaContext(identity, "m"), identity, &openai.ChatCompletionRequest{Model: "m"}, &decision, 100, 100)
	if allowed {
		t.Fatal("monthly quota denial expected")
	}
	if len(fake.events) != 1 {
		t.Fatalf("expected exactly one audit event, got %d: %+v", len(fake.events), fake.events)
	}
	ev := fake.events[0]
	if ev.EventType != "quota.block" || ev.AgentID != "AGT1" || ev.ExecutionAgentID != "AGT2" || ev.BusinessUserID != "U9" || ev.UserID != "cred-user" {
		t.Fatalf("unexpected block event: %+v", ev)
	}
}

func TestBudgetDenialWritesSingleBlockEvent(t *testing.T) {
	srv, fake := consumerAuditServer(t,
		`{"defaults":{"role":{},"model":{}},"users":{},"departments":{}}`,
		`{"version":2,"users":{"cred-user":{"unit":"tokens","period":"month","limit":10,"action":"block"}}}`,
	)
	identity := consumerAuditIdentity()
	ctx, _ := observability.NewPhaseSampler(1, nil, nil).Start(context.Background())
	request := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil).WithContext(ctx)
	decision := routing.Decision{}
	_, _, allowed := srv.runChatQuotaGate(httptest.NewRecorder(), request, srv.quotaContext(identity, "m"), identity, &openai.ChatCompletionRequest{Model: "m"}, &decision, 100, 100)
	if allowed {
		t.Fatal("budget denial expected")
	}
	if len(fake.events) != 1 || fake.events[0].EventType != "budget.block" {
		t.Fatalf("expected exactly one budget.block event, got %+v", fake.events)
	}
	if fake.events[0].AgentID != "AGT1" || fake.events[0].BusinessUserID != "U9" {
		t.Fatalf("budget block missing consumer fields: %+v", fake.events[0])
	}
}
