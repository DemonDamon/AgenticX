package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestCheckMAProxyLimitsAgentAndDept(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	body := `{
		"defaults":{"role":{},"model":{}},
		"users":{},
		"departments":{"dept-1":{"maxConcurrency":1,"action":"block"}},
		"agents":{"AGT1":{"rpm":1,"action":"block"}}
	}`
	if err := os.WriteFile(cfgPath, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	tracker := NewTrackerWithRateLimiter(cfgPath, filepath.Join(dir, "usage.json"), nil, NewRateLimiter())

	first := tracker.CheckMAProxyLimits(context.Background(), "tenant-1", "user-a", "dept-1", "AGT1")
	if !first.Allowed {
		t.Fatalf("first agent request denied: %+v", first)
	}
	second := tracker.CheckMAProxyLimits(context.Background(), "tenant-1", "user-b", "", "AGT1")
	if second.Allowed || second.Kind != "rpm" {
		t.Fatalf("second agent rpm = %+v, want rpm deny", second)
	}
	tracker.ReleaseReservation(first.Reservation)
	_ = tracker.FinishReservation(first.Reservation, 0, 0)

	held := tracker.CheckMAProxyLimits(context.Background(), "tenant-1", "user-c", "dept-1", "")
	if !held.Allowed {
		t.Fatalf("dept concurrency first = %+v", held)
	}
	blocked := tracker.CheckMAProxyLimits(context.Background(), "tenant-1", "user-d", "dept-1", "")
	if blocked.Allowed || blocked.Kind != "concurrency" {
		t.Fatalf("dept concurrency second = %+v, want concurrency deny", blocked)
	}
	tracker.ReleaseReservation(held.Reservation)
	_ = tracker.FinishReservation(held.Reservation, 0, 0)
}
