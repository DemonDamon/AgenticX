package channel

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	miniredis "github.com/alicebob/miniredis/v2"
)

func TestPeriodicProbeDisabledByDefault(t *testing.T) {
	t.Setenv("GATEWAY_CHANNEL_PROBE_ENABLED", "")
	if ProbeLoopEnabled() {
		t.Fatal("periodic probe must be off by default")
	}
}

func TestProbeDoesNotWriteUsage(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":"m1"}]}`))
	}))
	t.Cleanup(upstream.Close)

	usageWrites := 0
	prober := NewProber()
	stats := NewStatsStore()
	result := ProbeChannel(context.Background(), prober, stats, Channel{
		ID: "ch1", BaseURL: upstream.URL, APIKey: "sk", ProviderType: "openai",
	}, map[string]string{"default": "sk"}, func() { usageWrites++ })
	if result.LastProbeError != "" {
		t.Fatalf("probe error: %s", result.LastProbeError)
	}
	if usageWrites != 0 {
		t.Fatalf("probe wrote usage %d times", usageWrites)
	}
}

func TestProbeLeaseSingleOwner(t *testing.T) {
	mr, err := miniredis.Run()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(mr.Close)
	a, err := NewRedisProbeLease("redis://" + mr.Addr())
	if err != nil {
		t.Fatal(err)
	}
	b, err := NewRedisProbeLease("redis://" + mr.Addr())
	if err != nil {
		t.Fatal(err)
	}
	okA, err := a.TryAcquire(context.Background(), "ch1", "replica-a")
	if err != nil || !okA {
		t.Fatalf("first acquire ok=%v err=%v", okA, err)
	}
	okB, err := b.TryAcquire(context.Background(), "ch1", "replica-b")
	if err != nil {
		t.Fatal(err)
	}
	if okB {
		t.Fatal("second replica must not acquire the same channel lease")
	}
}
