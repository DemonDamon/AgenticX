package quota

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func resetFileTracker(t *testing.T, rule Rule) (*Tracker, RequestContext) {
	t.Helper()
	t.Setenv("GATEWAY_QUOTA_POOL", "on")
	t.Setenv("GATEWAY_QUOTA_POOL_BACKEND", "local")
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "on")
	t.Setenv("GATEWAY_REQUEST_COUNT_QUOTA", "off")
	t.Setenv("GATEWAY_BUDGET_BACKEND", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	dir := t.TempDir()
	cfg := filepath.Join(dir, "quotas.json")
	t.Setenv("GATEWAY_QUOTA_POOL_USAGE_FILE", filepath.Join(dir, "pool.json"))
	t.Setenv("GATEWAY_BUDGET_USAGE_FILE", filepath.Join(dir, "budget-usage.json"))
	bp := filepath.Join(dir, "budgets.json")
	t.Setenv("GATEWAY_BUDGET_CONFIG_FILE", bp)
	if err := os.WriteFile(bp, []byte(`{"version":2,"users":{"reset-user":{"unit":"tokens","period":"month","limit":1000,"action":"block"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	receiptWriteRule(t, cfg, rule)
	cfgBody := []byte(`{"users":{"reset-user":{"monthlyTokens":100,"dailyTokens":100,"weeklyTokens":100,"action":"block"}}}`)
	if err := os.WriteFile(cfg, cfgBody, 0o600); err != nil {
		t.Fatal(err)
	}
	tr := NewTracker(cfg, filepath.Join(dir, "usage.json"), nil)
	tr.SetBudgetUsagePath(filepath.Join(dir, "budget-usage.json"))
	return tr, RequestContext{TenantID: "reset-tenant", UserID: "reset-user", Role: "staff", Model: "m"}
}

func TestResetUserFileLedgerClearsCurrentMonth(t *testing.T) {
	tr, ctx := resetFileTracker(t, Rule{MonthlyTokens: 100, DailyTokens: 100, WeeklyTokens: 100, Action: ActionBlock})
	check := tr.CheckRequest(ctx, 40, 0)
	if !check.Allowed {
		t.Fatalf("admission=%+v", check)
	}
	if err := tr.FinishReservationTokens(check.Reservation, 40); err != nil {
		t.Fatal(err)
	}
	before, err := tr.ResetPeriodUsage(ResetSubject{TenantID: ctx.TenantID, Kind: "user", ID: ctx.UserID})
	if err != nil {
		t.Fatal(err)
	}
	if before.MonthlyTokens != 40 {
		t.Fatalf("before.monthly=%d want 40", before.MonthlyTokens)
	}
	remain := tr.Remaining(ctx)
	if remain.Used != 0 {
		t.Fatalf("used after reset=%d want 0", remain.Used)
	}
	day := tr.RemainingForWindow(ctx, QuotaWindowDay)
	if day.Used != 0 {
		t.Fatalf("day used after reset=%d want 0", day.Used)
	}
}

func TestResetDuringReservationDoesNotSkew(t *testing.T) {
	tr, ctx := resetFileTracker(t, Rule{MonthlyTokens: 100, Action: ActionBlock})
	first := tr.CheckRequest(ctx, 60, 0)
	if !first.Allowed {
		t.Fatalf("first=%+v", first)
	}
	if _, err := tr.ResetPeriodUsage(ResetSubject{TenantID: ctx.TenantID, Kind: "user", ID: ctx.UserID}); err != nil {
		t.Fatal(err)
	}
	second := tr.CheckRequest(ctx, 60, 0)
	if !second.Allowed {
		t.Fatalf("second after reset=%+v", second)
	}
	if err := tr.FinishReservationTokens(first.Reservation, 40); err != nil {
		t.Fatal(err)
	}
	remain := tr.Remaining(ctx)
	if remain.Used != 60 {
		t.Fatalf("used=%d want 60 (second reservation only)", remain.Used)
	}
	if err := tr.FinishReservationTokens(second.Reservation, 60); err != nil {
		t.Fatal(err)
	}
	remain = tr.Remaining(ctx)
	if remain.Used != 60 {
		t.Fatalf("settled used=%d want 60", remain.Used)
	}
}

func TestResetRejectsUnsupportedSubject(t *testing.T) {
	tr, ctx := resetFileTracker(t, Rule{MonthlyTokens: 100, Action: ActionBlock})
	_, err := tr.ResetPeriodUsage(ResetSubject{TenantID: ctx.TenantID, Kind: "role", ID: "staff"})
	if err == nil {
		t.Fatal("expected unsupported subject error")
	}
}

func TestResetKeepsPreviousMonthRow(t *testing.T) {
	tr, ctx := resetFileTracker(t, Rule{MonthlyTokens: 100, Action: ActionBlock})
	prev := time.Now().UTC().AddDate(0, -1, 0).Format("2006-01")
	rows := []usageRow{{UserID: ctx.UserID, Month: prev, UsedTotal: 77}}
	if !tr.writeUsage(rows) {
		t.Fatal("seed previous month")
	}
	if _, err := tr.ResetPeriodUsage(ResetSubject{TenantID: ctx.TenantID, Kind: "user", ID: ctx.UserID}); err != nil {
		t.Fatal(err)
	}
	got := tr.readUsage()
	found := false
	for _, row := range got {
		if row.UserID == ctx.UserID && row.Month == prev && row.UsedTotal == 77 {
			found = true
		}
	}
	if !found {
		t.Fatalf("previous month row missing: %+v", got)
	}
}
