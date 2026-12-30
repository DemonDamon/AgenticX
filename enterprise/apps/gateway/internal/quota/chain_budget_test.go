package quota

import (
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func chainBudgetTracker(t *testing.T) *Tracker {
	t.Helper()
	dir := t.TempDir()
	usagePath := filepath.Join(dir, "budget-usage.json")
	cfgPath := writeBudgetConfig(t, dir, BudgetConfig{Version: 2})
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
	tracker.budgetCfgPath = cfgPath
	tracker.budgetUsagePath = usagePath
	return tracker
}

func chainBudgetContext(id string, limit float64) RequestContext {
	return RequestContext{
		TenantID:          "t-chain",
		UserID:            "u-chain",
		ChainBudgetID:     id,
		ChainBudgetUnit:   BudgetUnitTokens,
		ChainBudgetLimit:  limit,
		ChainBudgetHopKey: "tok-root",
	}
}

func chainUsed(t *testing.T, tracker *Tracker, id string) float64 {
	t.Helper()
	used, err := tracker.readBudgetUsedValue("t-chain", "chain", id, BudgetPeriodTask, BudgetUnitTokens)
	if err != nil {
		t.Fatalf("read chain used: %v", err)
	}
	return used
}

func TestChainBudgetSharedCapBlocksWhenUsedPlusReservedExceeds(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	tracker := chainBudgetTracker(t)
	ctx := chainBudgetContext("cb-shared", 100)
	if d := tracker.CheckBudget(ctx, 60, 0); !d.Allowed {
		t.Fatalf("first reserve should pass: %+v", d)
	}
	d := tracker.CheckBudget(ctx, 50, 0)
	if d.Allowed || !d.Blocked || d.Dimension != "chain" {
		t.Fatalf("second reserve must be blocked on chain: %+v", d)
	}
	if !strings.Contains(d.Description, "policy:budget:chain_exceeded") {
		t.Fatalf("description=%q", d.Description)
	}
}

func TestChainBudgetConcurrentReserveDoesNotExceed(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	tracker := chainBudgetTracker(t)
	ctx := chainBudgetContext("cb-concurrent", 100)
	const workers = 8
	const each = 30
	var wg sync.WaitGroup
	var allowed atomic.Int64
	var reserved atomic.Int64
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer wg.Done()
			d := tracker.CheckBudget(ctx, each, 0)
			if d.Allowed {
				allowed.Add(1)
				reserved.Add(each)
			}
		}()
	}
	wg.Wait()
	if reserved.Load() > 100 {
		t.Fatalf("concurrent reserved %d exceeds cap 100; allowed=%d", reserved.Load(), allowed.Load())
	}
	if allowed.Load() > 3 {
		t.Fatalf("allowed=%d want <=3", allowed.Load())
	}
	if got := chainUsed(t, tracker, "cb-concurrent"); got > 100 {
		t.Fatalf("ledger used=%v exceeds 100", got)
	}
}

func TestChainBudgetExhaustionReturnsUsedDetails(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	tracker := chainBudgetTracker(t)
	ctx := chainBudgetContext("cb-exhaust", 50)
	first := tracker.CheckBudget(ctx, 50, 0)
	if !first.Allowed || first.Receipt == nil {
		t.Fatalf("fill cap: %+v", first)
	}
	if err := tracker.SettleBudgetReceipt(first.Receipt, 50, 0); err != nil {
		t.Fatal(err)
	}
	d := tracker.CheckBudget(ctx, 1, 0)
	if d.Allowed {
		t.Fatalf("exhausted budget must deny: %+v", d)
	}
	if !strings.Contains(d.Description, "used=") || !strings.Contains(d.Description, "limit=50") {
		t.Fatalf("missing used details: %q", d.Description)
	}
}

func TestChainBudgetKeepsSettledUsageAfterExhaustion(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	tracker := chainBudgetTracker(t)
	ctx := chainBudgetContext("cb-keep", 50)
	first := tracker.CheckBudget(ctx, 50, 0)
	if err := tracker.SettleBudgetReceipt(first.Receipt, 50, 0); err != nil {
		t.Fatal(err)
	}
	_ = tracker.CheckBudget(ctx, 1, 0)
	if got := chainUsed(t, tracker, "cb-keep"); got != 50 {
		t.Fatalf("settled usage changed: %v", got)
	}
}

func TestChainBudgetStacksWithCompanyWithoutDoubleCount(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	dir := t.TempDir()
	usagePath := filepath.Join(dir, "budget-usage.json")
	cfgPath := writeBudgetConfig(t, dir, BudgetConfig{
		Version:       2,
		CompanyLimits: CompanyMonthlyLimits{Tokens: 100},
	})
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
	tracker.budgetCfgPath = cfgPath
	tracker.budgetUsagePath = usagePath
	ctx := chainBudgetContext("cb-stack", 80)
	d := tracker.CheckBudget(ctx, 30, 0)
	if !d.Allowed {
		t.Fatalf("stack reserve: %+v", d)
	}
	if got := chainUsed(t, tracker, "cb-stack"); got != 30 {
		t.Fatalf("chain used=%v", got)
	}
	company, err := tracker.readBudgetUsedValue("t-chain", "company", "t-chain", budgetPeriodKey(BudgetPeriodMonth, budgetUsageNow().UTC()), BudgetUnitTokens)
	if err != nil {
		t.Fatal(err)
	}
	if company != 30 {
		t.Fatalf("company used=%v want 30 (same delta once per bucket)", company)
	}
}

func TestChainBudgetDenyDoesNotChargeCompany(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	dir := t.TempDir()
	usagePath := filepath.Join(dir, "budget-usage.json")
	cfgPath := writeBudgetConfig(t, dir, BudgetConfig{
		Version:       2,
		CompanyLimits: CompanyMonthlyLimits{Tokens: 100},
	})
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
	tracker.budgetCfgPath = cfgPath
	tracker.budgetUsagePath = usagePath
	ctx := chainBudgetContext("cb-atomic", 20)
	d := tracker.CheckBudget(ctx, 30, 0)
	if d.Allowed {
		t.Fatalf("chain cap 20 must deny 30: %+v", d)
	}
	company, err := tracker.readBudgetUsedValue("t-chain", "company", "t-chain", budgetPeriodKey(BudgetPeriodMonth, budgetUsageNow().UTC()), BudgetUnitTokens)
	if err != nil {
		t.Fatal(err)
	}
	if company != 0 {
		t.Fatalf("company charged despite chain deny: %v", company)
	}
}

func TestChainBudgetModeOffIgnoresChainFields(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "off")
	tracker := chainBudgetTracker(t)
	ctx := chainBudgetContext("cb-off", 1)
	if d := tracker.CheckBudget(ctx, 50, 0); !d.Allowed {
		t.Fatalf("mode off must ignore chain cap: %+v", d)
	}
}

func TestChainBudgetRollbackReleasesReservation(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	tracker := chainBudgetTracker(t)
	ctx := chainBudgetContext("cb-rollback", 100)
	d := tracker.CheckBudget(ctx, 40, 0)
	if !d.Allowed || d.Receipt == nil {
		t.Fatalf("reserve: %+v", d)
	}
	if err := tracker.RollbackBudgetReceipt(d.Receipt); err != nil {
		t.Fatal(err)
	}
	if got := chainUsed(t, tracker, "cb-rollback"); got != 0 {
		t.Fatalf("used after rollback=%v", got)
	}
}

func TestChainBudgetMCPReserveBlocksWhenExhausted(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	tracker := chainBudgetTracker(t)
	ctx := chainBudgetContext("cb-mcp", 1)
	first := tracker.CheckChainBudget(ctx)
	if !first.Allowed || first.Receipt == nil {
		t.Fatalf("first tool reserve: %+v", first)
	}
	if err := tracker.SettleBudgetReceipt(first.Receipt, 1, 0); err != nil {
		t.Fatal(err)
	}
	second := tracker.CheckChainBudget(ctx)
	if second.Allowed {
		t.Fatalf("exhausted chain must block tool reserve: %+v", second)
	}
}
