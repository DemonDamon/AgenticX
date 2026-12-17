package quota

import (
	"path/filepath"
	"testing"
)

func TestBudgetAgentTargetBlocks(t *testing.T) {
	dir := t.TempDir()
	usagePath := filepath.Join(dir, "budget-usage.json")
	cfgPath := writeBudgetConfig(t, dir, BudgetConfig{
		Version: 2,
		Agents: map[string]BudgetRule{
			"AGT1": {Unit: BudgetUnitTokens, Period: BudgetPeriodMonth, Limit: 100, WarnThresholdPct: 80, Action: ActionBlock},
		},
	})
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
	tracker.budgetCfgPath = cfgPath
	tracker.budgetUsagePath = usagePath

	ctx := RequestContext{
		TenantID: "t1",
		UserID:   "u1",
		Consumer: &ConsumerContext{BusinessUserID: "u1", BillingAgentID: "AGT1"},
	}
	if d := tracker.CheckBudget(ctx, 60, 0); !d.Allowed {
		t.Fatalf("first agent budget charge should pass: %+v", d)
	}
	d := tracker.CheckBudget(ctx, 60, 0)
	if d.Allowed || !d.Blocked || d.Dimension != "agent" || d.DimensionKey != "AGT1" {
		t.Fatalf("expected agent-dimension block, got %+v", d)
	}

	// Without confirmed consumer attribution the agent target does not apply.
	plain := RequestContext{TenantID: "t1", UserID: "u1"}
	if d := tracker.CheckBudget(plain, 60, 0); !d.Allowed {
		t.Fatalf("request without consumer attribution must not hit agent budget: %+v", d)
	}
}

func TestBudgetAgentFallbackBeatsCompanyWarn(t *testing.T) {
	dir := t.TempDir()
	usagePath := filepath.Join(dir, "budget-usage.json")
	cfgPath := writeBudgetConfig(t, dir, BudgetConfig{
		Version:       2,
		CompanyLimits: CompanyMonthlyLimits{Tokens: 100},
		Agents: map[string]BudgetRule{
			"AGT1": {Unit: BudgetUnitTokens, Period: BudgetPeriodMonth, Limit: 50, WarnThresholdPct: 80, Action: ActionFallback, FallbackModel: "mini"},
		},
	})
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
	tracker.budgetCfgPath = cfgPath
	tracker.budgetUsagePath = usagePath

	ctx := RequestContext{
		TenantID: "t1",
		UserID:   "u1",
		Consumer: &ConsumerContext{BusinessUserID: "u1", BillingAgentID: "AGT1"},
	}
	d := tracker.CheckBudget(ctx, 90, 0)
	if !d.Allowed || d.FallbackModel != "mini" {
		t.Fatalf("agent fallback must outrank the company warn, got %+v", d)
	}
}

func TestBudgetFallbackPriorityOnlyWithConsumer(t *testing.T) {
	dir := t.TempDir()
	usagePath := filepath.Join(dir, "budget-usage.json")
	cfgPath := writeBudgetConfig(t, dir, BudgetConfig{
		Version:       2,
		CompanyLimits: CompanyMonthlyLimits{Tokens: 100},
		Users: map[string]BudgetRule{
			"u1": {Unit: BudgetUnitTokens, Period: BudgetPeriodMonth, Limit: 50, WarnThresholdPct: 80, Action: ActionFallback, FallbackModel: "mini"},
		},
	})
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
	tracker.budgetCfgPath = cfgPath
	tracker.budgetUsagePath = usagePath

	plain := RequestContext{TenantID: "t1", UserID: "u1"}
	d := tracker.CheckBudget(plain, 90, 0)
	if !d.Allowed || !d.Warn || d.FallbackModel != "" {
		t.Fatalf("legacy order must keep the company warn first without consumer: %+v", d)
	}
	// Refund the plain reservation usage by using a fresh tracker would be
	// required to re-measure; instead assert via a fresh usage file.
	tracker2 := NewTracker(filepath.Join(dir, "quotas.json"), filepath.Join(dir, "budget-usage2.json"), nil)
	tracker2.budgetCfgPath = cfgPath
	tracker2.budgetUsagePath = filepath.Join(dir, "budget-usage2.json")
	consumer := RequestContext{
		TenantID: "t1",
		UserID:   "u1",
		Consumer: &ConsumerContext{BusinessUserID: "u1", BillingAgentID: "AGT-UNCONFIGURED"},
	}
	d = tracker2.CheckBudget(consumer, 90, 0)
	if !d.Allowed || d.FallbackModel != "mini" {
		t.Fatalf("consumer requests must prefer the fallback decision: %+v", d)
	}
}

func TestBudgetAgentTargetWarns(t *testing.T) {
	dir := t.TempDir()
	usagePath := filepath.Join(dir, "budget-usage.json")
	cfgPath := writeBudgetConfig(t, dir, BudgetConfig{
		Version: 2,
		Agents: map[string]BudgetRule{
			"AGT1": {Unit: BudgetUnitTokens, Period: BudgetPeriodMonth, Limit: 100, WarnThresholdPct: 80, Action: ActionWarn},
		},
	})
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
	tracker.budgetCfgPath = cfgPath
	tracker.budgetUsagePath = usagePath

	ctx := RequestContext{
		TenantID: "t1",
		UserID:   "u1",
		Consumer: &ConsumerContext{BusinessUserID: "u1", BillingAgentID: "AGT1"},
	}
	d := tracker.CheckBudget(ctx, 90, 0)
	if !d.Allowed || !d.Warn || d.Dimension != "agent" {
		t.Fatalf("expected agent warn pass-through, got %+v", d)
	}
	// Warn-mode rules still record usage; exceeding the limit warns again
	// instead of blocking.
	d = tracker.CheckBudget(ctx, 90, 0)
	if !d.Allowed || !d.Warn {
		t.Fatalf("warn action must never block, got %+v", d)
	}
}
