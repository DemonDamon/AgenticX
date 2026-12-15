package quota

import (
	"path/filepath"
	"testing"
)

// ED-110 synthetic chain verification against the single shared
// fixture (testdata/ed110-plan-config.json), also consumed by the
// admin-console dual-store pure-function tests. All state is
// in-process / temp-file: no network, no storage connections.

func fixtureTracker(t *testing.T) *Tracker {
	t.Helper()
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	t.Setenv("GATEWAY_QUOTA_POOL", "on")
	t.Setenv("GATEWAY_QUOTA_POOL_BACKEND", "local")
	dir := t.TempDir()
	t.Setenv("GATEWAY_QUOTA_POOL_USAGE_FILE", filepath.Join(dir, "pool-usage.json"))
	t.Setenv("GATEWAY_BUDGET_USAGE_FILE", filepath.Join(dir, "budget-usage.json"))
	tracker := NewTracker("testdata/ed110-plan-config.json", filepath.Join(dir, "usage.json"), nil)
	// Each fixture needs its own rate window, including repeated runs in one process.
	tracker.limiter = NewRateLimiter()
	return tracker
}

func usageTotalForUser(tracker *Tracker, userID string) int64 {
	month := requestCountNow().UTC().Format("2006-01")
	for _, row := range tracker.readUsage() {
		if row.UserID == userID && row.Month == month {
			return row.UsedTotal
		}
	}
	return 0
}

func TestQuotaChainSelectionBothFunctions(t *testing.T) {
	tracker := fixtureTracker(t)
	cfg := tracker.loadConfig()

	userRule := selectRule(cfg, "user-1", "", "staff", "m")
	if userRule.MonthlyTokens != 111000 || userRule.Action != ActionBlock {
		t.Fatalf("selectRule user hit = %+v", userRule)
	}
	deptRule := selectRule(cfg, "user-x", "dept-1", "staff", "m")
	if deptRule.MonthlyTokens != 222000 || deptRule.PoolScope != PoolScopeDept {
		t.Fatalf("selectRule dept hit = %+v", deptRule)
	}
	extendedUser := selectRuleExtended(cfg, RequestContext{UserID: "user-1", Role: "staff", Model: "m"})
	if extendedUser.MonthlyTokens != 111000 {
		t.Fatalf("selectRuleExtended user hit = %+v", extendedUser)
	}
	extendedDept := selectRuleExtended(cfg, RequestContext{UserID: "user-x", DeptID: "dept-1", Role: "staff", Model: "m"})
	if extendedDept.MonthlyTokens != 222000 {
		t.Fatalf("selectRuleExtended dept hit = %+v", extendedDept)
	}
	adminRule := selectRule(cfg, "user-x", "", "admin", "m")
	if adminRule.MonthlyTokens != 1500000 {
		t.Fatalf("selectRule role hit = %+v", adminRule)
	}
}

// Blocked B-1: the tenant plan written by applyPlanRuleToScope under
// defaults.role["_plan_tenant"] (555000) is never selected by the
// production selection functions; ordinary roles fall back to staff
// (600000). This pins the breakpoint; it does not claim consumption.
func TestQuotaChainBlockedTenantPlanNotConsumed(t *testing.T) {
	tracker := fixtureTracker(t)
	cfg := tracker.loadConfig()
	if got := cfg.Defaults.Role["_plan_tenant"].MonthlyTokens; got != 555000 {
		t.Fatalf("fixture tenant plan = %d, want 555000", got)
	}
	rule := selectRule(cfg, "user-x", "dept-x", "staff", "m")
	if rule.MonthlyTokens != 600000 {
		t.Fatalf("tenant plan leaked into selectRule: %+v", rule)
	}
	extended := selectRuleExtended(cfg, RequestContext{UserID: "user-x", DeptID: "dept-x", Role: "staff", Model: "m"})
	if extended.MonthlyTokens != 600000 {
		t.Fatalf("tenant plan leaked into selectRuleExtended: %+v", extended)
	}
}

func TestQuotaChainDeptPoolFirstDenyTotalZero(t *testing.T) {
	tracker := fixtureTracker(t)
	ctx := RequestContext{TenantID: "tenant-1", UserID: "user-a", DeptID: "dept-1", Role: "staff", Model: "m"}
	res := tracker.CheckRequest(ctx, 300000, 0)
	if res.Allowed {
		t.Fatalf("expected monthly pool deny, got %+v", res)
	}
	cfg := tracker.loadConfig()
	rule := selectRule(cfg, ctx.UserID, ctx.DeptID, ctx.Role, ctx.Model)
	key, ok := poolKeyFor(rule, ctx, requestCountNow().UTC().Format("2006-01"))
	if !ok {
		t.Fatalf("expected dept pool key for rule %+v", rule)
	}
	used, err := tracker.poolCounter.Current(key)
	if err != nil {
		t.Fatalf("pool current: %v", err)
	}
	if used != 0 {
		t.Fatalf("fresh pool total after first deny = %d, want 0", used)
	}
}

// Rate limits run before the monthly reservation: a TPM deny on a
// fresh user leaves the monthly total at exactly zero.
func TestQuotaChainTPMDenyBeforeMonthlyTotalZero(t *testing.T) {
	tracker := fixtureTracker(t)
	ctx := RequestContext{TenantID: "tenant-1", UserID: "user-2", Role: "staff", Model: "m"}
	res := tracker.CheckRequest(ctx, 999, 0)
	if res.Allowed || res.Kind != "tpm" {
		t.Fatalf("expected tpm deny, got %+v", res)
	}
	if got := usageTotalForUser(tracker, "user-2"); got != 0 {
		t.Fatalf("monthly total after tpm deny = %d, want 0", got)
	}
}

// RPM deny after one allowed request: net increment of the denied
// request is zero, while the pool/user total stays at 100 (not zero).
func TestQuotaChainRPMDenyNetZeroNotTotalZero(t *testing.T) {
	tracker := fixtureTracker(t)
	ctx := RequestContext{TenantID: "tenant-1", UserID: "user-1", Role: "staff", Model: "m"}
	first := tracker.CheckRequest(ctx, 100, 0)
	if !first.Allowed {
		t.Fatalf("first request denied: %+v", first)
	}
	if got := usageTotalForUser(tracker, "user-1"); got != 100 {
		t.Fatalf("monthly total after first = %d, want 100", got)
	}
	second := tracker.CheckRequest(ctx, 100, 0)
	if second.Allowed || second.Kind != "rpm" {
		t.Fatalf("expected rpm deny, got %+v", second)
	}
	if got := usageTotalForUser(tracker, "user-1"); got != 100 {
		t.Fatalf("monthly total after rpm deny = %d, want 100 (net zero increment)", got)
	}
}

func TestQuotaChainConcurrencyDenyNetZero(t *testing.T) {
	tracker := fixtureTracker(t)
	ctx := RequestContext{TenantID: "tenant-1", UserID: "user-3", Role: "staff", Model: "m"}
	first := tracker.CheckRequest(ctx, 100, 0)
	if !first.Allowed {
		t.Fatalf("first request denied: %+v", first)
	}
	defer func() {
		if first.Reservation != nil && first.Reservation.release != nil {
			first.Reservation.release()
		}
	}()
	second := tracker.CheckRequest(ctx, 100, 0)
	if second.Allowed || second.Kind != "concurrency" {
		t.Fatalf("expected concurrency deny, got %+v", second)
	}
	if got := usageTotalForUser(tracker, "user-3"); got != 100 {
		t.Fatalf("monthly total after concurrency deny = %d, want 100 (net zero increment)", got)
	}
}

// Budget runs after the monthly reservation inside CheckRequest; a
// budget deny must compensate the reservation (net increment zero,
// fresh monthly total zero).
func TestQuotaChainBudgetDenyAfterMonthlyNetZero(t *testing.T) {
	tracker := fixtureTracker(t)
	dir := t.TempDir()
	tracker.budgetCfgPath = writeBudgetConfig(t, dir, BudgetConfig{
		Users: map[string]BudgetRule{
			"user-2": {
				Unit:             BudgetUnitCostUSD,
				Period:           BudgetPeriodDay,
				Limit:            10,
				WarnThresholdPct: 80,
				Action:           ActionBlock,
			},
		},
	})
	ctx := RequestContext{TenantID: "tenant-1", UserID: "user-2", Role: "staff", Model: "m"}
	res := tracker.CheckRequest(ctx, 5, 999)
	if res.Allowed {
		t.Fatalf("expected budget deny, got %+v", res)
	}
	if got := usageTotalForUser(tracker, "user-2"); got != 0 {
		t.Fatalf("monthly total after budget deny = %d, want 0 (compensated)", got)
	}
}

// FR-2 personal boundary through the real CheckRequest entry:
// exactly MonthlyTokens is allowed, +1 is denied (monthly kind).
// user-4 has no rate fields, so no earlier window can preempt.
func TestQuotaChainMonthlyBoundaryPersonal(t *testing.T) {
	tracker := fixtureTracker(t)
	ctx := RequestContext{TenantID: "tenant-1", UserID: "user-4", Role: "staff", Model: "m"}
	exact := tracker.CheckRequest(ctx, 1000, 0)
	if !exact.Allowed {
		t.Fatalf("exactly-at-limit request denied: %+v", exact)
	}
	if got := usageTotalForUser(tracker, "user-4"); got != 1000 {
		t.Fatalf("monthly total at limit = %d, want 1000", got)
	}
	over := tracker.CheckRequest(ctx, 1, 0)
	if over.Allowed || over.Kind != "monthly" {
		t.Fatalf("expected monthly deny at +1, got %+v", over)
	}
	if got := usageTotalForUser(tracker, "user-4"); got != 1000 {
		t.Fatalf("monthly total after +1 deny = %d, want 1000 (net zero increment)", got)
	}
}

// FR-2 shared dept pool boundary: two members share one pool;
// exactly at the pool limit is allowed, +1 from either member denied.
func TestQuotaChainMonthlyBoundaryDeptShared(t *testing.T) {
	tracker := fixtureTracker(t)
	ctxA := RequestContext{TenantID: "tenant-1", UserID: "user-a", DeptID: "dept-1", Role: "staff", Model: "m"}
	ctxB := RequestContext{TenantID: "tenant-1", UserID: "user-b", DeptID: "dept-1", Role: "staff", Model: "m"}
	if res := tracker.CheckRequest(ctxA, 200000, 0); !res.Allowed {
		t.Fatalf("member A request denied: %+v", res)
	}
	if res := tracker.CheckRequest(ctxB, 22000, 0); !res.Allowed {
		t.Fatalf("member B exactly-at-pool-limit denied: %+v", res)
	}
	over := tracker.CheckRequest(ctxB, 1, 0)
	if over.Allowed || over.Kind != "monthly" {
		t.Fatalf("expected shared pool monthly deny at +1, got %+v", over)
	}
	cfg := tracker.loadConfig()
	rule := selectRule(cfg, ctxA.UserID, ctxA.DeptID, ctxA.Role, ctxA.Model)
	key, ok := poolKeyFor(rule, ctxA, requestCountNow().UTC().Format("2006-01"))
	if !ok {
		t.Fatalf("expected dept pool key for rule %+v", rule)
	}
	used, err := tracker.poolCounter.Current(key)
	if err != nil {
		t.Fatalf("pool current: %v", err)
	}
	if used != 222000 {
		t.Fatalf("shared pool total = %d, want 222000", used)
	}
}

// FR-4 budget warn threshold through CheckRequest: below threshold
// passes without warn header; reaching the threshold warns with
// receipt/header, and each request records monthly tokens exactly once.
func TestQuotaChainBudgetWarnThreshold(t *testing.T) {
	tracker := fixtureTracker(t)
	dir := t.TempDir()
	tracker.budgetCfgPath = writeBudgetConfig(t, dir, BudgetConfig{
		Users: map[string]BudgetRule{
			"user-4": {
				Unit:             BudgetUnitCostUSD,
				Period:           BudgetPeriodDay,
				Limit:            10,
				WarnThresholdPct: 80,
				Action:           ActionWarn,
			},
		},
	})
	ctx := RequestContext{TenantID: "tenant-1", UserID: "user-4", Role: "staff", Model: "m"}

	below := tracker.CheckRequest(ctx, 100, 7)
	if !below.Allowed {
		t.Fatalf("below-threshold request denied: %+v", below)
	}
	if below.Warn {
		t.Fatalf("below-threshold request warned: %+v", below)
	}
	if _, ok := below.Headers["X-AgenticX-Budget-Warn"]; ok {
		t.Fatalf("below-threshold request has budget warn header: %+v", below.Headers)
	}
	if got := usageTotalForUser(tracker, "user-4"); got != 100 {
		t.Fatalf("monthly total after below-threshold = %d, want 100 (recorded once)", got)
	}

	at := tracker.CheckRequest(ctx, 100, 1)
	if !at.Allowed {
		t.Fatalf("at-threshold request denied: %+v", at)
	}
	if !at.Warn || at.Kind != "budget" {
		t.Fatalf("expected budget warn at threshold, got warn=%v kind=%q", at.Warn, at.Kind)
	}
	if _, ok := at.Headers["X-AgenticX-Budget-Warn"]; !ok {
		t.Fatalf("at-threshold request missing budget warn header: %+v", at.Headers)
	}
	if at.BudgetReceipt == nil {
		t.Fatalf("at-threshold request missing budget receipt: %+v", at)
	}
	if got := usageTotalForUser(tracker, "user-4"); got != 200 {
		t.Fatalf("monthly total after at-threshold = %d, want 200 (recorded once per request)", got)
	}
}
