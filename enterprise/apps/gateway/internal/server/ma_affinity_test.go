package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type replicaProbe struct {
	name        string
	sessionHits atomic.Int32
	createHits  atomic.Int32
	streamHits  atomic.Int32
	healthHits  atomic.Int32
}

func startReplicaProbe(t *testing.T, name, sessionID string) (*httptest.Server, *replicaProbe) {
	t.Helper()
	probe := &replicaProbe{name: name}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			probe.healthHits.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/ma/v1/sessions" {
			probe.createHits.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"` + sessionID + `","replica":"` + name + `"}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/events/stream") {
			probe.streamHits.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("id: 1\ndata: " + name + "\n\n"))
			return
		}
		probe.sessionHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"replica":"` + name + `"}`))
	}))
	t.Cleanup(server.Close)
	return server, probe
}

func newAffinityMAProxyServer(t *testing.T, replicaURLs []string, ttlSeconds string) *Server {
	t.Helper()
	admin := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(admin.Close)
	s := newMAProxyServer(t, "", admin.URL)
	t.Setenv("GATEWAY_MA_RUNTIME_URL", "")
	t.Setenv("GATEWAY_MA_RUNTIME_URLS", strings.Join(replicaURLs, ","))
	if ttlSeconds != "" {
		t.Setenv("GATEWAY_MA_AFFINITY_TTL_SECONDS", ttlSeconds)
	}
	t.Setenv("GATEWAY_MA_RUNTIME_HEALTH_CACHE_MS", "20")
	t.Setenv("GATEWAY_MA_RUNTIME_HEALTH_TIMEOUT_MS", "200")
	s.maRuntimePicker = newMARuntimePickerFromEnv()
	return s
}

func TestMAAffinityLegacySingleURL(t *testing.T) {
	runtime, probe := startReplicaProbe(t, "only", "SID-LEGACY")
	admin := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(admin.Close)
	s := newMAProxyServer(t, runtime.URL, admin.URL)
	t.Setenv("GATEWAY_MA_RUNTIME_URLS", "")
	s.maRuntimePicker = newMARuntimePickerFromEnv()
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if probe.sessionHits.Load() != 1 {
		t.Fatalf("legacy hits=%d", probe.sessionHits.Load())
	}
}

func TestMAAffinityCreateBindsAndFollows(t *testing.T) {
	a, probeA := startReplicaProbe(t, "A", "SID-BIND")
	b, probeB := startReplicaProbe(t, "B", "SID-BIND")
	s := newAffinityMAProxyServer(t, []string{a.URL, b.URL}, "3600")
	created := maProxyDo(s, http.MethodPost, "/ma/v1/sessions", "agx-pat-ma-sessions", strings.NewReader(`{"agent_id":"AGT1"}`), map[string]string{
		"Content-Type": "application/json",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(created.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["id"] != "SID-BIND" {
		t.Fatalf("create body=%s", created.Body.String())
	}
	got := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-BIND", "agx-pat-ma-sessions", nil, nil)
	if got.Code != http.StatusOK {
		t.Fatalf("get status=%d body=%s", got.Code, got.Body.String())
	}
	createA, createB := probeA.createHits.Load(), probeB.createHits.Load()
	if createA+createB != 1 {
		t.Fatalf("create hits A=%d B=%d", createA, createB)
	}
	if createA == 1 {
		if probeA.sessionHits.Load() != 1 || probeB.sessionHits.Load() != 0 {
			t.Fatalf("follow A=%d B=%d", probeA.sessionHits.Load(), probeB.sessionHits.Load())
		}
		if !strings.Contains(got.Body.String(), `"replica":"A"`) {
			t.Fatalf("body=%s", got.Body.String())
		}
		return
	}
	if probeB.sessionHits.Load() != 1 || probeA.sessionHits.Load() != 0 {
		t.Fatalf("follow A=%d B=%d", probeA.sessionHits.Load(), probeB.sessionHits.Load())
	}
	if !strings.Contains(got.Body.String(), `"replica":"B"`) {
		t.Fatalf("body=%s", got.Body.String())
	}
}

func TestMAAffinitySSEStaysOnBoundReplica(t *testing.T) {
	a, probeA := startReplicaProbe(t, "A", "SID-SSE")
	b, probeB := startReplicaProbe(t, "B", "SID-SSE")
	s := newAffinityMAProxyServer(t, []string{a.URL, b.URL}, "3600")
	created := maProxyDo(s, http.MethodPost, "/ma/v1/sessions", "agx-pat-ma-sessions", strings.NewReader(`{"agent_id":"AGT1"}`), map[string]string{
		"Content-Type": "application/json",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	stream := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-SSE/events/stream", "agx-pat-ma-sessions", nil, map[string]string{
		"Accept": "text/event-stream",
	})
	if stream.Code != http.StatusOK {
		t.Fatalf("stream status=%d body=%s", stream.Code, stream.Body.String())
	}
	if probeA.createHits.Load() == 1 {
		if probeA.streamHits.Load() != 1 || probeB.streamHits.Load() != 0 {
			t.Fatalf("stream A=%d B=%d", probeA.streamHits.Load(), probeB.streamHits.Load())
		}
		if !strings.Contains(stream.Body.String(), "data: A") {
			t.Fatalf("body=%s", stream.Body.String())
		}
		return
	}
	if probeB.streamHits.Load() != 1 || probeA.streamHits.Load() != 0 {
		t.Fatalf("stream A=%d B=%d", probeB.streamHits.Load(), probeA.streamHits.Load())
	}
	if !strings.Contains(stream.Body.String(), "data: B") {
		t.Fatalf("body=%s", stream.Body.String())
	}
}

func TestMAAffinityNoSessionRoundRobin(t *testing.T) {
	a, probeA := startReplicaProbe(t, "A", "SID-RR")
	b, probeB := startReplicaProbe(t, "B", "SID-RR")
	s := newAffinityMAProxyServer(t, []string{a.URL, b.URL}, "3600")
	first := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	second := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	if first.Code != http.StatusOK || second.Code != http.StatusOK {
		t.Fatalf("status first=%d second=%d", first.Code, second.Code)
	}
	if probeA.sessionHits.Load() != 1 || probeB.sessionHits.Load() != 1 {
		t.Fatalf("rr A=%d B=%d", probeA.sessionHits.Load(), probeB.sessionHits.Load())
	}
}

func TestMAAffinityTTLExpiryRebinds(t *testing.T) {
	a, _ := startReplicaProbe(t, "A", "SID-TTL")
	b, _ := startReplicaProbe(t, "B", "SID-TTL")
	s := newAffinityMAProxyServer(t, []string{a.URL, b.URL}, "1")
	created := maProxyDo(s, http.MethodPost, "/ma/v1/sessions", "agx-pat-ma-sessions", strings.NewReader(`{"agent_id":"AGT1"}`), map[string]string{
		"Content-Type": "application/json",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	first := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-TTL", "agx-pat-ma-sessions", nil, nil)
	if first.Code != http.StatusOK {
		t.Fatalf("first status=%d", first.Code)
	}
	time.Sleep(1100 * time.Millisecond)
	second := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-TTL", "agx-pat-ma-sessions", nil, nil)
	if second.Code != http.StatusOK {
		t.Fatalf("second status=%d body=%s", second.Code, second.Body.String())
	}
	third := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-TTL", "agx-pat-ma-sessions", nil, nil)
	if third.Code != http.StatusOK {
		t.Fatalf("third status=%d", third.Code)
	}
	if second.Body.String() != third.Body.String() {
		t.Fatalf("rebind not sticky second=%s third=%s", second.Body.String(), third.Body.String())
	}
}

func TestMAAffinityUnhealthyReplicaReroutes(t *testing.T) {
	a, probeA := startReplicaProbe(t, "A", "SID-HLTH")
	b, _ := startReplicaProbe(t, "B", "SID-HLTH")
	s := newAffinityMAProxyServer(t, []string{a.URL, b.URL}, "3600")
	created := maProxyDo(s, http.MethodPost, "/ma/v1/sessions", "agx-pat-ma-sessions", strings.NewReader(`{"agent_id":"AGT1"}`), map[string]string{
		"Content-Type": "application/json",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	follow := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-HLTH", "agx-pat-ma-sessions", nil, nil)
	if follow.Code != http.StatusOK {
		t.Fatalf("follow status=%d", follow.Code)
	}
	boundA := probeA.createHits.Load() == 1
	if boundA {
		a.Close()
	} else {
		b.Close()
	}
	time.Sleep(40 * time.Millisecond)
	rerouted := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-HLTH", "agx-pat-ma-sessions", nil, nil)
	if rerouted.Code != http.StatusOK {
		t.Fatalf("reroute status=%d body=%s", rerouted.Code, rerouted.Body.String())
	}
	if boundA {
		if !strings.Contains(rerouted.Body.String(), `"replica":"B"`) {
			t.Fatalf("body=%s", rerouted.Body.String())
		}
		return
	}
	if !strings.Contains(rerouted.Body.String(), `"replica":"A"`) {
		t.Fatalf("body=%s", rerouted.Body.String())
	}
}

func startHoldingReplica(t *testing.T, name string, started chan struct{}) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/ma/v1/sessions" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":"SID-DROP"}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/events/stream") {
			flusher := w.(http.Flusher)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("id: 1\ndata: " + name + "\n\n"))
			flusher.Flush()
			select {
			case <-started:
			default:
				close(started)
			}
			<-r.Context().Done()
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"replica":"` + name + `"}`))
	}))
	t.Cleanup(server.Close)
	return server
}

func TestMAAffinitySSEDropsWhenReplicaDies(t *testing.T) {
	started := make(chan struct{})
	a := startHoldingReplica(t, "A", started)
	b := startHoldingReplica(t, "B", started)
	s := newAffinityMAProxyServer(t, []string{a.URL, b.URL}, "3600")
	created := maProxyDo(s, http.MethodPost, "/ma/v1/sessions", "agx-pat-ma-sessions", strings.NewReader(`{"agent_id":"AGT1"}`), map[string]string{
		"Content-Type": "application/json",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	follow := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID-DROP", "agx-pat-ma-sessions", nil, nil)
	if follow.Code != http.StatusOK {
		t.Fatalf("follow status=%d body=%s", follow.Code, follow.Body.String())
	}
	gw := httptest.NewServer(s.Router())
	t.Cleanup(gw.Close)
	req, err := http.NewRequest(http.MethodGet, gw.URL+"/ma/v1/sessions/SID-DROP/events/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer agx-pat-ma-sessions")
	req.Header.Set("Accept", "text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("sse did not start")
	}
	buf := make([]byte, 64)
	n, readErr := resp.Body.Read(buf)
	if readErr != nil && n == 0 {
		t.Fatalf("first sse read: %v", readErr)
	}
	if strings.Contains(follow.Body.String(), `"replica":"A"`) {
		a.CloseClientConnections()
	} else {
		b.CloseClientConnections()
	}
	done := make(chan struct{})
	go func() {
		_, _ = io.ReadAll(resp.Body)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("sse did not drop after replica close")
	}
}
