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
	"github.com/agenticx/enterprise/gateway/internal/quota"
)

func TestVirtualSettleRecordsConsumerUsageOnModelSwitch(t *testing.T) {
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
	identity := requestIdentity{TenantID: tenantID, UserID: "svc"}
	qctx := quota.RequestContext{
		TenantID:   tenantID,
		UserID:     "svc",
		APITokenID: "9001",
		Model:      "model-a",
		Consumer:   &quota.ConsumerContext{BusinessUserID: "U1", BillingAgentID: agentID},
	}
	check := tracker.CheckRequest(qctx, 50, 0)
	if !check.Allowed {
		t.Fatalf("admission denied: %+v", check)
	}
	qctx.Reservation = check.Reservation

	ctx := context.WithValue(context.Background(), relayQuotaKey{}, relayQuotaState{Virtual: true})
	srv.settleRelayQuota(ctx, identity, qctx, 50, 80, "model-b")

	// Personal bucket must hold the actual 80 tokens: 30 more exceeds 100.
	probe := tracker.CheckRequest(qctx, 30, 0)
	if probe.Allowed {
		t.Fatalf("virtual settle lost consumer token usage (probe allowed)")
	}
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
