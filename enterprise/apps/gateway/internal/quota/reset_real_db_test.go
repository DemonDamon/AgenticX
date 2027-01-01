package quota

import (
	"context"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

func TestResetTenantPoolDatabaseLedger(t *testing.T) {
	raw := os.Getenv("GATEWAY_QUOTA_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("requires disposable quota test database")
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	if u.Path != "/agx_quota_test" && u.Path != "/agenticx" {
		t.Fatal("test requires agx_quota_test or agenticx database")
	}
	cfg, err := database.ParseConfig(os.Getenv("GATEWAY_QUOTA_TEST_DIALECT"), raw)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := database.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = handle.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err = handle.Ping(ctx); err != nil {
		t.Fatal(err)
	}
	for _, ddl := range []string{
		`CREATE TABLE IF NOT EXISTS gateway_quota_pool_usage (tenant_id varchar(26) NOT NULL,scope_type varchar(16) NOT NULL,scope_id varchar(128) NOT NULL,period varchar(16) NOT NULL,used_total bigint NOT NULL DEFAULT 0,updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(tenant_id,scope_type,scope_id,period))`,
		`CREATE TABLE IF NOT EXISTS gateway_quota_ledger (id varchar(64) NOT NULL PRIMARY KEY,tenant_id varchar(26) NOT NULL,scope_type varchar(16) NOT NULL,scope_id varchar(128) NOT NULL,period varchar(16) NOT NULL,event varchar(16) NOT NULL,delta_tokens bigint NOT NULL,request_id varchar(128),created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
		`CREATE TABLE IF NOT EXISTS gateway_budget_usage (tenant_id varchar(26) NOT NULL, dimension varchar(32) NOT NULL, dimension_key varchar(128) NOT NULL, period varchar(16) NOT NULL, unit varchar(16) NOT NULL, used_value double precision NOT NULL DEFAULT 0, updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (tenant_id, dimension, dimension_key, period, unit))`,
		`CREATE TABLE IF NOT EXISTS gateway_budget_reservations (receipt_id varchar(64) PRIMARY KEY, tenant_id varchar(26) NOT NULL, state varchar(16) NOT NULL, lines_json text NOT NULL, actual_tokens bigint, actual_cost_usd double precision, created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
	} {
		if _, err = handle.ExecContext(ctx, ddl); err != nil {
			t.Fatal(err)
		}
	}
	tr, qctx := receiptTracker(t, Rule{MonthlyTokens: 1000, PoolScope: PoolScopeTenant, Action: ActionBlock})
	t.Setenv("GATEWAY_QUOTA_POOL", "on")
	t.Setenv("GATEWAY_QUOTA_POOL_BACKEND", "pg")
	t.Setenv("GATEWAY_BUDGET_BACKEND", "database")
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "off")
	t.Setenv("GATEWAY_REQUEST_COUNT_QUOTA", "off")
	qctx.TenantID = "rst-" + newLedgerID()[5:18]
	if len(qctx.TenantID) > 26 {
		qctx.TenantID = qctx.TenantID[:26]
	}
	tr.poolCounter = &PGPoolCounter{database: handle}
	tr.budgetDatabase = handle
	tr.budgetDatabaseRequired = true
	t.Cleanup(func() {
		_, _ = handle.ExecContext(context.Background(), "DELETE FROM gateway_quota_ledger WHERE tenant_id=?", qctx.TenantID)
		_, _ = handle.ExecContext(context.Background(), "DELETE FROM gateway_quota_pool_usage WHERE tenant_id=?", qctx.TenantID)
		_, _ = handle.ExecContext(context.Background(), "DELETE FROM gateway_budget_usage WHERE tenant_id=?", qctx.TenantID)
		_, _ = handle.ExecContext(context.Background(), "DELETE FROM gateway_budget_reservations WHERE tenant_id=?", qctx.TenantID)
	})
	check := tr.CheckRequest(qctx, 40, 0)
	if !check.Allowed {
		t.Fatalf("admission=%+v", check)
	}
	if err := tr.FinishReservationTokens(check.Reservation, 40); err != nil {
		t.Fatal(err)
	}
	period := time.Now().UTC().Format("2006-01")
	key := PoolKey{TenantID: qctx.TenantID, ScopeType: PoolScopeTenant, ScopeID: qctx.TenantID, Period: period}
	used, err := tr.poolCounter.Current(key)
	if err != nil {
		t.Fatal(err)
	}
	if used != 40 {
		t.Fatalf("pool used=%d want 40", used)
	}
	before, err := tr.ResetPeriodUsage(ResetSubject{TenantID: qctx.TenantID, Kind: "tenant", ID: qctx.TenantID})
	if err != nil {
		t.Fatal(err)
	}
	if before.MonthlyTokens != 40 {
		t.Fatalf("before=%+v", before)
	}
	used, err = tr.poolCounter.Current(key)
	if err != nil {
		t.Fatal(err)
	}
	if used != 0 {
		t.Fatalf("pool used after reset=%d", used)
	}
	var resetRows int
	row, err := handle.QueryRowContext(ctx, `SELECT COUNT(*) FROM gateway_quota_ledger WHERE tenant_id=? AND event='reset'`, qctx.TenantID)
	if err != nil {
		t.Fatal(err)
	}
	if err = row.Scan(&resetRows); err != nil {
		t.Fatal(err)
	}
	if resetRows < 1 {
		t.Fatal("expected reset ledger row")
	}
}

func TestResetDuringDatabaseReservationDoesNotSkew(t *testing.T) {
	raw := os.Getenv("GATEWAY_QUOTA_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("requires disposable quota test database")
	}
	cfg, err := database.ParseConfig(os.Getenv("GATEWAY_QUOTA_TEST_DIALECT"), raw)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := database.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = handle.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for _, ddl := range []string{
		`CREATE TABLE IF NOT EXISTS gateway_quota_pool_usage (tenant_id varchar(26) NOT NULL,scope_type varchar(16) NOT NULL,scope_id varchar(128) NOT NULL,period varchar(16) NOT NULL,used_total bigint NOT NULL DEFAULT 0,updated_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(tenant_id,scope_type,scope_id,period))`,
		`CREATE TABLE IF NOT EXISTS gateway_quota_ledger (id varchar(64) NOT NULL PRIMARY KEY,tenant_id varchar(26) NOT NULL,scope_type varchar(16) NOT NULL,scope_id varchar(128) NOT NULL,period varchar(16) NOT NULL,event varchar(16) NOT NULL,delta_tokens bigint NOT NULL,request_id varchar(128),created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
	} {
		if _, err = handle.ExecContext(ctx, ddl); err != nil {
			t.Fatal(err)
		}
	}
	tr, qctx := receiptTracker(t, Rule{MonthlyTokens: 100, PoolScope: PoolScopeTenant, Action: ActionBlock})
	t.Setenv("GATEWAY_QUOTA_POOL", "on")
	t.Setenv("GATEWAY_QUOTA_POOL_BACKEND", "pg")
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "off")
	qctx.TenantID = "rsk-" + newLedgerID()[5:18]
	if len(qctx.TenantID) > 26 {
		qctx.TenantID = qctx.TenantID[:26]
	}
	tr.poolCounter = &PGPoolCounter{database: handle}
	t.Cleanup(func() {
		_, _ = handle.ExecContext(context.Background(), "DELETE FROM gateway_quota_ledger WHERE tenant_id=?", qctx.TenantID)
		_, _ = handle.ExecContext(context.Background(), "DELETE FROM gateway_quota_pool_usage WHERE tenant_id=?", qctx.TenantID)
	})
	first := tr.CheckRequest(qctx, 60, 0)
	if !first.Allowed {
		t.Fatalf("first=%+v", first)
	}
	if _, err := tr.ResetPeriodUsage(ResetSubject{TenantID: qctx.TenantID, Kind: "tenant", ID: qctx.TenantID}); err != nil {
		t.Fatal(err)
	}
	second := tr.CheckRequest(qctx, 60, 0)
	if !second.Allowed {
		t.Fatalf("second=%+v", second)
	}
	if err := tr.FinishReservationTokens(first.Reservation, 40); err != nil {
		t.Fatal(err)
	}
	period := time.Now().UTC().Format("2006-01")
	key := PoolKey{TenantID: qctx.TenantID, ScopeType: PoolScopeTenant, ScopeID: qctx.TenantID, Period: period}
	used, err := tr.poolCounter.Current(key)
	if err != nil {
		t.Fatal(err)
	}
	if used != 60 {
		t.Fatalf("used=%d want 60", used)
	}
}
