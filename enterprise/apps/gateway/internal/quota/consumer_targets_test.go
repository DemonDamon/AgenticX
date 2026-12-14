package quota

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func consumerTestTracker(t *testing.T, tenantID, consumerV1 string, poolOn bool) *Tracker {
	t.Helper()
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	if poolOn {
		t.Setenv("GATEWAY_QUOTA_POOL", "on")
	} else {
		t.Setenv("GATEWAY_QUOTA_POOL", "off")
	}
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	raw := `{"defaults": {"role": {"staff": {"monthlyTokens": 0, "action": "warn"}}, "model": {}}, "users": {}, "departments": {}}`
	if consumerV1 != "" {
		raw = `{"defaults": {"role": {"staff": {"monthlyTokens": 0, "action": "warn"}}, "model": {}}, "users": {}, "departments": {}, "consumerV1": ` + consumerV1 + `}`
	}
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	tracker := NewTrackerWithRateLimiter(cfgPath, filepath.Join(dir, "usage.json"), nil, NewRateLimiter())
	if poolOn {
		// Isolate pool state per test instead of the shared default file.
		tracker.poolCounter = &LocalPoolCounter{
			usagePath:  filepath.Join(dir, "pool-usage.json"),
			usageCache: map[string]int64{},
		}
	}
	return tracker
}

func consumerCharge(t *testing.T, tracker *Tracker, ctx RequestContext, tokens int64) CheckResult {
	t.Helper()
	res := tracker.CheckRequest(ctx, tokens, 0)
	if res.Allowed {
		if err := tracker.FinishReservation(res.Reservation, tokens, 0); err != nil {
			t.Fatalf("finish reservation: %v", err)
		}
		tracker.ReleaseReservation(res.Reservation)
	}
	return res
}

func consumerCtx(tenantID, businessUser string) RequestContext {
	return RequestContext{
		TenantID:   tenantID,
		UserID:     "SVC-OWNER",
		APITokenID: "9001",
		Role:       "staff",
		Model:      "m",
		Consumer: &ConsumerContext{
			BusinessUserID: businessUser,
			BillingAgentID: "AGT1",
		},
	}
}

func TestConsumerDefaultWindowIsPerUser(t *testing.T) {
	snap := `{"tenantId": "tenant-cu1", "timeZone": "Asia/Shanghai", "agentLimits": {}, "agentUserDefaults": {"AGT1": {"dailyTokens": 0, "weeklyTokens": 0, "monthlyTokens": 100}}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu1", snap, true)

	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu1", "U1"), 60); !res.Allowed {
		t.Fatalf("U1 first charge denied: %+v", res)
	}
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu1", "U2"), 60); !res.Allowed {
		t.Fatalf("U2 charge must use its own default bucket: %+v", res)
	}
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu1", "U1"), 41); res.Allowed {
		t.Fatalf("U1 over personal default must be blocked")
	}
}

func TestConsumerOverrideAndAgentTotalStack(t *testing.T) {
	snap := `{"tenantId": "tenant-cu2", "timeZone": "Asia/Shanghai", "agentLimits": {"AGT1": {"monthlyTokens": 180, "action": "block"}}, "agentUserDefaults": {"AGT1": {"monthlyTokens": 100}}, "agentUsers": {"AGT1": {"U1": {"monthlyTokens": 150}}}}`
	tracker := consumerTestTracker(t, "tenant-cu2", snap, true)

	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu2", "U1"), 120); !res.Allowed {
		t.Fatalf("U1 override 150 should admit 120: %+v", res)
	}
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu2", "U2"), 60); !res.Allowed {
		t.Fatalf("U2 default 100 should admit 60: %+v", res)
	}
	// Agent total is now 180/180: U2 still has personal headroom but total blocks.
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu2", "U2"), 1); res.Allowed {
		t.Fatalf("agent total must block after 180 consumed")
	}
}

func TestConsumerRequiresPoolCounter(t *testing.T) {
	snap := `{"tenantId": "tenant-cu3", "timeZone": "Asia/Shanghai", "agentLimits": {}, "agentUserDefaults": {"AGT1": {"monthlyTokens": 100}}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu3", snap, false)

	res := tracker.CheckRequest(consumerCtx("tenant-cu3", "U1"), 10, 0)
	if res.Allowed || !res.StorageError {
		t.Fatalf("configured consumer limit without pool must fail closed, got %+v", res)
	}
}

func TestConsumerTPMAndConcurrencyTotals(t *testing.T) {
	snap := `{"tenantId": "tenant-cu4", "timeZone": "Asia/Shanghai", "agentLimits": {"AGT1": {"monthlyTokens": 0, "tpm": 100, "maxConcurrency": 1, "action": "block"}}, "agentUserDefaults": {}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu4", snap, true)
	ctx := consumerCtx("tenant-cu4", "U1")

	if res := consumerCharge(t, tracker, ctx, 60); !res.Allowed {
		t.Fatalf("first TPM charge denied: %+v", res)
	}
	if res := consumerCharge(t, tracker, ctx, 60); res.Allowed {
		t.Fatalf("second TPM charge should exceed agent TPM 100")
	}

	// Hold one concurrency slot without finishing: the next call must block.
	first := tracker.CheckRequest(ctx, 1, 0)
	if !first.Allowed {
		t.Fatalf("concurrency holder denied: %+v", first)
	}
	second := tracker.CheckRequest(ctx, 1, 0)
	if second.Allowed {
		t.Fatalf("second concurrent call should exceed agent concurrency 1")
	}
	if err := tracker.FinishReservation(first.Reservation, 1, 0); err != nil {
		t.Fatalf("finish holder: %v", err)
	}
	tracker.ReleaseReservation(first.Reservation)
	third := tracker.CheckRequest(ctx, 1, 0)
	if !third.Allowed {
		t.Fatalf("call after release should be admitted: %+v", third)
	}
	tracker.ReleaseReservation(third.Reservation)
}

func TestConsumerWindowUsesSnapshotTimeZone(t *testing.T) {
	snap := `{"tenantId": "tenant-cu5", "timeZone": "Asia/Shanghai", "agentLimits": {}, "agentUserDefaults": {"AGT1": {"monthlyTokens": 10}}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu5", snap, true)

	prev := consumerNow
	defer func() { consumerNow = prev }()
	// 2026-10-31T16:30Z is 2026-11-01 in Asia/Shanghai.
	consumerNow = func() time.Time { return time.Date(2026, 10, 31, 16, 30, 0, 0, time.UTC) }
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu5", "U1"), 10); !res.Allowed {
		t.Fatalf("november bucket charge denied: %+v", res)
	}
	// 2026-10-31T15:30Z is still October in Asia/Shanghai: a fresh bucket.
	consumerNow = func() time.Time { return time.Date(2026, 10, 31, 15, 30, 0, 0, time.UTC) }
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu5", "U1"), 10); !res.Allowed {
		t.Fatalf("october bucket charge denied: %+v", res)
	}
	consumerNow = func() time.Time { return time.Date(2026, 10, 31, 16, 30, 0, 0, time.UTC) }
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu5", "U1"), 1); res.Allowed {
		t.Fatalf("november bucket must stay exhausted")
	}
}

func TestConsumerConcurrentLastQuota(t *testing.T) {
	snap := `{"tenantId": "tenant-cu8", "timeZone": "Asia/Shanghai", "agentLimits": {}, "agentUserDefaults": {"AGT1": {"monthlyTokens": 100}}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu8", snap, true)
	ctx := consumerCtx("tenant-cu8", "U1")
	if res := consumerCharge(t, tracker, ctx, 90); !res.Allowed {
		t.Fatalf("seed charge denied: %+v", res)
	}

	const workers = 8
	start := make(chan struct{})
	results := make(chan bool, workers)
	for i := 0; i < workers; i++ {
		go func() {
			<-start
			res := tracker.CheckRequest(ctx, 10, 0)
			if res.Allowed {
				_ = tracker.FinishReservation(res.Reservation, 10, 0)
				tracker.ReleaseReservation(res.Reservation)
			}
			results <- res.Allowed
		}()
	}
	close(start)
	allowed := 0
	for i := 0; i < workers; i++ {
		if <-results {
			allowed++
		}
	}
	if allowed != 1 {
		t.Fatalf("exactly one of %d concurrent charges may pass the last 10 tokens, got %d", workers, allowed)
	}
}

func TestConsumerBaseContextDoesNotInheritServiceDepartment(t *testing.T) {
	ctx := RequestContext{
		TenantID: "tenant-cu9", UserID: "SVC-OWNER", DeptID: "D-SVC", APITokenID: "9001", AgentID: "AGT1",
		Consumer: &ConsumerContext{BusinessUserID: "U1", BusinessDeptID: "", BillingAgentID: "AGT1"},
	}
	effective := consumerBaseContext(ctx)
	if effective.UserID != "U1" || effective.DeptID != "" || effective.APITokenID != "" || effective.AgentID != "" {
		t.Fatalf("business context must not inherit credential dept/PAT/agent: %+v", effective)
	}
	ctx.Consumer.BusinessDeptID = "D2"
	if effective := consumerBaseContext(ctx); effective.DeptID != "D2" {
		t.Fatalf("business dept = %q, want D2", effective.DeptID)
	}
	// System tasks (no business user) must not fall into the service
	// account's personal buckets: business identity is cleared wholesale.
	ctx.Consumer = &ConsumerContext{BillingAgentID: "AGT1"}
	if effective := consumerBaseContext(ctx); effective.UserID != "" || effective.DeptID != "" || effective.APITokenID != "" {
		t.Fatalf("system context must clear personal identity: %+v", effective)
	}
}

func TestConsumerPATAndBusinessRulesStackIndependently(t *testing.T) {
	// Business users have independent RPM buckets even under one service PAT.
	snap := `{"tenantId": "tenant-cu10", "timeZone": "Asia/Shanghai", "agentLimits": {}, "agentUserDefaults": {}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu10", snap, true)
	// consumerTestTracker writes a staff-only config; rewrite with user rules.
	// (Rebuild tracker against a custom config file in the same temp spirit.)
	_ = tracker
	tracker = consumerStackingTracker(t, `{"rpm": 100, "action": "block"}`, map[string]string{"U1": `{"rpm": 1, "action": "block"}`, "U2": `{"rpm": 1, "action": "block"}`})

	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu10", "U1"), 10); !res.Allowed {
		t.Fatalf("U1 first charge denied: %+v", res)
	}
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu10", "U1"), 10); res.Allowed {
		t.Fatalf("U1 second charge must exceed its own RPM 1")
	}
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu10", "U2"), 10); !res.Allowed {
		t.Fatalf("U2 must have an independent RPM bucket under the shared PAT: %+v", res)
	}

	// A PAT-wide RPM still caps the two business users combined.
	patTracker := consumerStackingTracker(t, `{"rpm": 1, "action": "block"}`, map[string]string{"U1": `{"rpm": 100, "action": "block"}`, "U2": `{"rpm": 100, "action": "block"}`})
	if res := consumerCharge(t, patTracker, consumerCtx("tenant-cu10", "U1"), 10); !res.Allowed {
		t.Fatalf("U1 under PAT cap denied: %+v", res)
	}
	if res := consumerCharge(t, patTracker, consumerCtx("tenant-cu10", "U2"), 10); res.Allowed {
		t.Fatalf("PAT-wide RPM 1 must cap both business users combined")
	}

	// Without an explicit PAT rule, the service account's own user rule must
	// never be applied to business traffic.
	noPatRuleTracker := consumerStackingTracker(t, "", map[string]string{
		"SVC-OWNER": `{"rpm": 1, "action": "block"}`,
		"U1":        `{"rpm": 100, "action": "block"}`,
		"U2":        `{"rpm": 100, "action": "block"}`,
	})
	if res := consumerCharge(t, noPatRuleTracker, consumerCtx("tenant-cu10", "U1"), 10); !res.Allowed {
		t.Fatalf("U1 under no-PAT-rule setup denied: %+v", res)
	}
	if res := consumerCharge(t, noPatRuleTracker, consumerCtx("tenant-cu10", "U2"), 10); !res.Allowed {
		t.Fatalf("service account rule leaked into business traffic: %+v", res)
	}
	if res := consumerCharge(t, noPatRuleTracker, consumerCtx("tenant-cu10", "U1"), 10); !res.Allowed {
		t.Fatalf("U1 second charge must not hit the service account RPM: %+v", res)
	}
}

func consumerStackingTracker(t *testing.T, patRule string, userRules map[string]string) *Tracker {
	t.Helper()
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	t.Setenv("GATEWAY_QUOTA_POOL", "off")
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "off")
	dir := t.TempDir()
	users := ""
	for id, rule := range userRules {
		if users != "" {
			users += ","
		}
		users += `"` + id + `":` + rule
	}
	apiTokensField := ""
	if patRule != "" {
		apiTokensField = `"apiTokens":{"9001":` + patRule + `},`
	}
	raw := `{"defaults":{"role":{"staff":{"monthlyTokens":0,"action":"warn"}},"model":{}},` +
		`"users":{` + users + `},"departments":{},` +
		apiTokensField +
		`"consumerV1":{"tenantId":"tenant-cu10","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	cfgPath := filepath.Join(dir, "quotas.json")
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	return NewTrackerWithRateLimiter(cfgPath, filepath.Join(dir, "usage.json"), nil, NewRateLimiter())
}

func TestConsumerDayWindowRequiresTokenWindowFlag(t *testing.T) {
	snap := `{"tenantId": "tenant-cu11", "timeZone": "Asia/Shanghai", "agentLimits": {}, "agentUserDefaults": {"AGT1": {"dailyTokens": 10, "weeklyTokens": 0, "monthlyTokens": 0}}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu11", snap, true)
	ctx := consumerCtx("tenant-cu11", "U1")

	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "off")
	offRes := tracker.CheckRequest(ctx, 15, 0)
	if offRes.Allowed || !offRes.StorageError {
		t.Fatalf("configured day limit with the flag off must fail closed: %+v", offRes)
	}
	t.Setenv("GATEWAY_TOKEN_WINDOW_QUOTA", "on")
	if res := consumerCharge(t, tracker, ctx, 15); res.Allowed {
		t.Fatalf("day window must enforce once the flag is on")
	}
}

func TestConsumerEmptyTimeZoneFailsWhenRequired(t *testing.T) {
	snap := `{"tenantId": "tenant-cu12", "timeZone": "", "agentLimits": {}, "agentUserDefaults": {"AGT1": {"monthlyTokens": 100}}, "agentUsers": {}}`
	tracker := consumerTestTracker(t, "tenant-cu12", snap, true)
	ctx := consumerCtx("tenant-cu12", "U1")
	ctx.Consumer.SnapshotRequired = true
	res := tracker.CheckRequest(ctx, 10, 0)
	if res.Allowed || !res.StorageError {
		t.Fatalf("empty snapshot timezone must fail closed when required: %+v", res)
	}
	// Without the required flag the UTC fallback keeps legacy behavior.
	ctx.Consumer.SnapshotRequired = false
	if res := consumerCharge(t, tracker, ctx, 10); !res.Allowed {
		t.Fatalf("empty timezone without required flag should fall back to UTC: %+v", res)
	}
}

func TestConsumerSystemTaskSkipsPersonalMonthlyBucket(t *testing.T) {
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	t.Setenv("GATEWAY_REMOTE_BUDGET_CONFIG_URL", "")
	t.Setenv("GATEWAY_QUOTA_POOL", "off")
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	raw := `{"defaults":{"role":{"staff":{"monthlyTokens":100,"action":"block"}},"model":{}},"users":{},"departments":{},` +
		`"consumerV1":{"tenantId":"tenant-cu13","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{"AGT1":{"monthlyTokens":1000}},"agentUsers":{}}}`
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	tracker := NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
	ctx := consumerCtx("tenant-cu13", "")
	// Two system charges of 80 each exceed the staff monthly 100 if they
	// shared a personal ("") bucket; system tasks must skip it entirely.
	for i := 0; i < 2; i++ {
		res := tracker.CheckRequest(ctx, 80, 0)
		if !res.Allowed {
			t.Fatalf("system charge %d must skip the personal monthly bucket: %+v", i, res)
		}
		_ = tracker.FinishReservation(res.Reservation, 80, 0)
		tracker.ReleaseReservation(res.Reservation)
	}
}

func TestConsumerUnavailablePoolFailsClosed(t *testing.T) {
	t.Setenv("GATEWAY_QUOTA_POOL_BACKEND", "pg")
	snap := `{"tenantId": "tenant-cu14", "timeZone": "Asia/Shanghai", "agentLimits": {}, "agentUserDefaults": {"AGT1": {"monthlyTokens": 100}}, "agentUsers": {}}`
	// poolOn=true constructs the tracker with a nil DB handle, which yields
	// the unavailable pool counter under the pg backend.
	tracker := consumerTestTracker(t, "tenant-cu14", snap, true)
	tracker.poolCounter = unavailablePoolCounter{}
	ctx := consumerCtx("tenant-cu14", "U1")
	res := tracker.CheckRequest(ctx, 10, 0)
	if res.Allowed || !res.StorageError || res.Kind != "consumer" {
		t.Fatalf("unavailable pool must fail closed as consumer storage error: %+v", res)
	}
}

func TestConsumerSnapshotRequiredFailsClosed(t *testing.T) {
	tracker := consumerTestTracker(t, "tenant-cu7", "", true)
	ctx := consumerCtx("tenant-cu7", "U1")
	ctx.Consumer.SnapshotRequired = true
	res := tracker.CheckRequest(ctx, 10, 0)
	if res.Allowed || !res.StorageError {
		t.Fatalf("enforced consumer without snapshot must fail closed, got %+v", res)
	}
}

func TestConsumerWithoutSnapshotKeepsBaseAdmission(t *testing.T) {
	tracker := consumerTestTracker(t, "tenant-cu6", "", true)
	if res := consumerCharge(t, tracker, consumerCtx("tenant-cu6", "U1"), 999999); !res.Allowed {
		t.Fatalf("no snapshot must not block base admission: %+v", res)
	}
}
