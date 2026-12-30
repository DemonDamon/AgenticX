package channel

import (
	"testing"
	"time"

	miniredis "github.com/alicebob/miniredis/v2"
)

func TestSharedCircuitHidesChannelFromSecondRegistry(t *testing.T) {
	mr, err := miniredis.Run()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(mr.Close)

	backend1, err := NewRedisCircuitBackend("redis://" + mr.Addr())
	if err != nil {
		t.Fatal(err)
	}
	backend2, err := NewRedisCircuitBackend("redis://" + mr.Addr())
	if err != nil {
		t.Fatal(err)
	}

	stats1 := NewStatsStore()
	stats1.SetCircuitBackend(backend1)
	stats2 := NewStatsStore()
	stats2.SetCircuitBackend(backend2)

	reg := &Registry{}
	channels := []Channel{
		{ID: "hot", TenantID: "t1", Status: StatusActive, SupportedModels: []string{"m1"}, Weight: 1},
		{ID: "cold", TenantID: "t1", Status: StatusActive, SupportedModels: []string{"m1"}, Weight: 1},
	}
	reg.current.Store(&channels)

	for i := 0; i < 3; i++ {
		stats1.RecordFailure("hot", "upstream 503", 30*time.Second)
	}

	p2 := NewPicker(reg, stats2, NewAffinityStore(time.Minute))
	for i := 0; i < 20; i++ {
		ch, ok := p2.Pick("m1", Identity{TenantID: "t1"}, nil)
		if !ok {
			t.Fatal("expected a channel")
		}
		if ch.ID == "hot" {
			t.Fatal("second registry must not pick the open channel")
		}
	}
}

func TestHalfOpenAllowsSingleRequest(t *testing.T) {
	mr, err := miniredis.Run()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(mr.Close)
	backend, err := NewRedisCircuitBackend("redis://" + mr.Addr())
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 30, 4, 0, 0, 0, time.UTC)
	stats := NewStatsStore()
	stats.SetCircuitBackend(backend)
	stats.SetClock(func() time.Time { return now })

	for i := 0; i < 3; i++ {
		stats.RecordFailure("c1", "fail", 30*time.Second)
	}
	if !stats.InCooldown("c1", now) {
		t.Fatal("expected open circuit to cool down")
	}
	now = now.Add(31 * time.Second)
	if stats.InCooldown("c1", now) {
		t.Fatal("first half-open request must be allowed")
	}
	if !stats.InCooldown("c1", now) {
		t.Fatal("second half-open request must be blocked")
	}
}
