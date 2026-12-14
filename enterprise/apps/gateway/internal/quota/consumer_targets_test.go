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
