package server

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"math/rand"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/billing"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/agenticx/enterprise/gateway/internal/routing"
)

func virtualConsumerSetup(t *testing.T) (*Server, *quota.Tracker, string, string) {
	t.Helper()
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	t.Setenv("GATEWAY_QUOTA_POOL", "on")
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "off")
	// Unique tenant/agent per run: the local pool counter persists to a
	// shared runtime file, so fixed identifiers would leak usage across runs.
	suffix := fmt.Sprintf("%d-%06d", time.Now().UnixNano(), rand.Intn(1000000))
	tenantID := "tenant-vq-" + suffix
	agentID := "AGTVQ-" + suffix

	dir := t.TempDir()
	t.Setenv("GATEWAY_QUOTA_POOL_USAGE_FILE", filepath.Join(dir, "pool-usage.json"))
	cfgPath := filepath.Join(dir, "quotas.json")
	raw := fmt.Sprintf(`{"defaults":{"role":{},"model":{}},"users":{},"departments":{},"consumerV1":{"tenantId":%q,"timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{%q:{"monthlyTokens":100}},"agentUsers":{}}}`,
		tenantID, agentID)
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	budgetPath := filepath.Join(dir, "budgets.json")
	budgetRaw := fmt.Sprintf(`{"version":2,"agents":{%q:{"unit":"tokens","period":"month","limit":100,"action":"block"}}}`, agentID)
	if err := os.WriteFile(budgetPath, []byte(budgetRaw), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GATEWAY_BUDGET_CONFIG_FILE", budgetPath)
	t.Setenv("GATEWAY_BUDGET_USAGE_FILE", filepath.Join(dir, "budget-usage.json"))

	tracker := quota.NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
	srv := &Server{
		quotaTracker:   tracker,
		billingService: billing.NewService(tracker),
		logger:         slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	return srv, tracker, tenantID, agentID
}

func virtualConsumerQctx(tenantID, agentID string) quota.RequestContext {
	return quota.RequestContext{
		TenantID:   tenantID,
		UserID:     "svc",
		APITokenID: "9001",
		Model:      "model-a",
		Consumer:   &quota.ConsumerContext{BusinessUserID: "U1", BillingAgentID: agentID},
	}
}

func TestVirtualSettleRecordsConsumerUsageOnModelSwitch(t *testing.T) {
	srv, tracker, tenantID, agentID := virtualConsumerSetup(t)
	identity := requestIdentity{TenantID: tenantID, UserID: "svc"}
	qctx := virtualConsumerQctx(tenantID, agentID)
	check := tracker.CheckRequest(qctx, 50, 0)
	if !check.Allowed {
		t.Fatalf("admission denied: %+v", check)
	}
	qctx.Reservation = check.Reservation

	ctx := context.WithValue(context.Background(), relayQuotaKey{}, relayQuotaState{Virtual: true})
	identity.quotaReservation = check.Reservation
	srv.metering = &capturingUsageSink{}
	srv.settleRelayQuota(ctx, identity, qctx, 50, 80, "model-b")
	// The relay handler then reports real usage, which settles the budget
	// receipt at the actual model cost.
	srv.reportUsageDetailed(identity, routing.Decision{Model: "model-b"}, openai.Usage{PromptTokens: 50, CompletionTokens: 30, TotalTokens: 80}, &check, spanMeta{})

	// Personal bucket must hold exactly the actual 80 tokens.
	probe := tracker.CheckRequest(qctx, 30, 0)
	if probe.Allowed {
		t.Fatalf("virtual settle lost consumer token usage (probe allowed)")
	}
	probe20 := tracker.CheckRequest(qctx, 20, 0)
	if !probe20.Allowed {
		t.Fatalf("expected exactly 80 recorded, 20 more should fit: %+v", probe20)
	}
	_ = tracker.FinishReservation(probe20.Reservation, 20, 0)
	tracker.ReleaseReservation(probe20.Reservation)

	// Agent budget must hold the actual 80 as well.
	budgetCtx := quota.RequestContext{
		TenantID: tenantID,
		UserID:   "U1",
		Consumer: &quota.ConsumerContext{BusinessUserID: "U1", BillingAgentID: agentID},
	}
	if d := tracker.CheckBudget(budgetCtx, 30, 0); d.Allowed || d.Dimension != "agent" {
		t.Fatalf("virtual settle lost agent budget usage: %+v", d)
	}
}

// The non-relay path settles the receipt in reportUsageDetailed before
// reconcileChatQuota runs. A virtual switch afterwards must not record the
// same actual usage a second time.
func TestVirtualReconcileAfterSettleDoesNotDoubleCount(t *testing.T) {
	srv, tracker, tenantID, agentID := virtualConsumerSetup(t)
	identity := requestIdentity{TenantID: tenantID, UserID: "svc"}
	qctx := virtualConsumerQctx(tenantID, agentID)
	check := tracker.CheckRequest(qctx, 50, 0)
	if !check.Allowed {
		t.Fatalf("admission denied: %+v", check)
	}
	qctx.Reservation = check.Reservation
	// Simulate reportUsageDetailed settling the receipt at actual usage.
	if err := tracker.FinishReservation(check.Reservation, 80, 0); err != nil {
		t.Fatal(err)
	}

	ctx := context.WithValue(context.Background(), relayQuotaKey{}, relayQuotaState{Virtual: true})
	srv.reconcileChatQuota(ctx, identity, qctx, 50, 80, "model-b")

	if probe := tracker.CheckRequest(qctx, 30, 0); probe.Allowed {
		t.Fatalf("expected 80 already recorded (double-count or loss), probe allowed")
	}
	probe20 := tracker.CheckRequest(qctx, 20, 0)
	if !probe20.Allowed {
		t.Fatalf("expected exactly 80 recorded, 20 more should fit: %+v", probe20)
	}
	_ = tracker.FinishReservation(probe20.Reservation, 20, 0)
	tracker.ReleaseReservation(probe20.Reservation)

	budgetCtx := quota.RequestContext{
		TenantID: tenantID,
		UserID:   "U1",
		Consumer: &quota.ConsumerContext{BusinessUserID: "U1", BillingAgentID: agentID},
	}
	if d := tracker.CheckBudget(budgetCtx, 30, 0); d.Allowed || d.Dimension != "agent" {
		t.Fatalf("budget must hold exactly 80 after reconcile: %+v", d)
	}
}
