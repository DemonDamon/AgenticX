package quota

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// ED-111 synthetic effect check through the real CheckRequest seam.
// The incremented config below is exactly what the admin plan mapping
// writes for a user-scope rule (applyPlanRuleToScope "user" path,
// proven in ED-110): users["ed111-user"] monthlyTokens 1000 -> 1500
// (base 1000 + approved increment 500). No gateway production code
// changes are involved; this pins that the existing selection path
// consumes the incremented user rule at the monthly boundary.

func ed111TrackerWithMonthly(t *testing.T, monthly int64) *Tracker {
	t.Helper()
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	t.Setenv("GATEWAY_QUOTA_POOL", "on")
	t.Setenv("GATEWAY_QUOTA_POOL_BACKEND", "local")
	dir := t.TempDir()
	t.Setenv("GATEWAY_QUOTA_POOL_USAGE_FILE", filepath.Join(dir, "pool-usage.json"))
	t.Setenv("GATEWAY_BUDGET_USAGE_FILE", filepath.Join(dir, "budget-usage.json"))

	cfg := Config{
		Users: map[string]Rule{
			"ed111-user": {MonthlyTokens: monthly, Action: ActionBlock},
		},
	}
	cfg.Defaults.Role = map[string]Rule{
		"staff": {MonthlyTokens: 600000, Action: ActionWarn},
	}
	cfg.Defaults.Model = map[string]Rule{}
	cfg.Departments = map[string]Rule{}
	cfg.APITokens = map[string]Rule{}
	cfg.Agents = map[string]Rule{}
	raw, err := json.Marshal(cfg)
	if err != nil {
		t.Fatalf("marshal config: %v", err)
	}
	cfgPath := filepath.Join(dir, "quota-config.json")
	if err := os.WriteFile(cfgPath, raw, 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}
	tracker := NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
	tracker.limiter = NewRateLimiter()
	return tracker
}

func TestQuotaRequestEffectCheckRequestIncrement(t *testing.T) {
	ctx := RequestContext{TenantID: "tenant-1", UserID: "ed111-user", Role: "staff", Model: "m"}

	// Before: base user rule 1000 allows exactly 1000, +1 denied monthly.
	before := ed111TrackerWithMonthly(t, 1000)
	if cfg := before.loadConfig(); cfg.Users["ed111-user"].MonthlyTokens != 1000 {
		t.Fatalf("before config monthly = %d, want 1000", cfg.Users["ed111-user"].MonthlyTokens)
	}
	if res := before.CheckRequest(ctx, 1000, 0); !res.Allowed {
		t.Fatalf("before: exactly-at-base request denied: %+v", res)
	}
	if over := before.CheckRequest(ctx, 1, 0); over.Allowed || over.Kind != "monthly" {
		t.Fatalf("before: expected monthly deny at base+1, got %+v", over)
	}

	// After: approved temporary increment writes 1000 + 500 = 1500 via
	// the existing user plan mapping; selection must consume it.
	after := ed111TrackerWithMonthly(t, 1500)
	rule := selectRule(after.loadConfig(), ctx.UserID, ctx.DeptID, ctx.Role, ctx.Model)
	if rule.MonthlyTokens != 1500 {
		t.Fatalf("after: selectRule monthly = %d, want 1500", rule.MonthlyTokens)
	}
	if res := after.CheckRequest(ctx, 1500, 0); !res.Allowed {
		t.Fatalf("after: exactly-at-incremented-limit request denied: %+v", res)
	}
	if over := after.CheckRequest(ctx, 1, 0); over.Allowed || over.Kind != "monthly" {
		t.Fatalf("after: expected monthly deny at incremented+1, got %+v", over)
	}
}
