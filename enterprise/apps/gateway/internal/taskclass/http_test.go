package taskclass

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestHTTPUnconfiguredNeverRequests(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(srv.Close)

	t.Setenv("GATEWAY_TASKCLASS_ENDPOINT", srv.URL)
	t.Setenv("GATEWAY_TASKCLASS_API_KEY", "")
	t.Setenv("GATEWAY_TASKCLASS_MODEL", "tiny-classifier")

	got := NewFromEnv().Classify(userReq("帮我订一张明天去上海的票"))
	if hits.Load() != 0 {
		t.Fatalf("HTTP hits = %d, want 0 when env is incomplete", hits.Load())
	}
	if got.Source != SourceRule {
		t.Fatalf("source = %q, want rule", got.Source)
	}
}

func TestHybridSkipsHTTPWhenConfident(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(srv.Close)

	t.Setenv("GATEWAY_TASKCLASS_ENDPOINT", srv.URL)
	t.Setenv("GATEWAY_TASKCLASS_API_KEY", "dummy-key")
	t.Setenv("GATEWAY_TASKCLASS_MODEL", "tiny-classifier")

	got := NewFromEnv().Classify(userReq("Please inspect this snippet:\n```go\nfmt.Println(1)\n```"))
	if hits.Load() != 0 {
		t.Fatalf("HTTP hits = %d, want 0 when rule confidence is high", hits.Load())
	}
	if got.Category != CategoryCoding {
		t.Fatalf("category = %q, want coding", got.Category)
	}
	if got.Source != SourceRule {
		t.Fatalf("source = %q, want rule", got.Source)
	}
}

func TestHybridCallsHTTPWhenLowConfidence(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Header.Get("Authorization") != "Bearer dummy-key" {
			t.Errorf("missing bearer token")
		}
		body, _ := io.ReadAll(r.Body)
		var payload map[string]any
		if err := json.Unmarshal(body, &payload); err != nil {
			t.Errorf("request json: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"{\"category\":\"other\",\"complexity\":\"simple\",\"confidence\":0.77}"}}]}`))
	}))
	t.Cleanup(srv.Close)

	t.Setenv("GATEWAY_TASKCLASS_ENDPOINT", srv.URL)
	t.Setenv("GATEWAY_TASKCLASS_API_KEY", "dummy-key")
	t.Setenv("GATEWAY_TASKCLASS_MODEL", "tiny-classifier")

	got := NewFromEnv().Classify(userReq("帮我订一张明天去上海的票"))
	if hits.Load() != 1 {
		t.Fatalf("HTTP hits = %d, want 1", hits.Load())
	}
	if got.Source != SourceModel {
		t.Fatalf("source = %q, want model", got.Source)
	}
	if got.Category != CategoryOther {
		t.Fatalf("category = %q, want other", got.Category)
	}
	if got.Complexity != ComplexitySimple {
		t.Fatalf("complexity = %q, want simple", got.Complexity)
	}
}

func TestHybridTimeoutFallsBackToRules(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(200 * time.Millisecond)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"{\"category\":\"chat\",\"complexity\":\"simple\",\"confidence\":0.9}"}}]}`))
	}))
	t.Cleanup(srv.Close)

	t.Setenv("GATEWAY_TASKCLASS_ENDPOINT", srv.URL)
	t.Setenv("GATEWAY_TASKCLASS_API_KEY", "dummy-key")
	t.Setenv("GATEWAY_TASKCLASS_MODEL", "tiny-classifier")
	t.Setenv("GATEWAY_TASKCLASS_TIMEOUT_MS", "50")

	req := userReq("帮我订一张明天去上海的票")
	want := RulesClassifier{}.Classify(req)
	got := NewFromEnv().Classify(req)
	if got != want {
		t.Fatalf("timeout fallback = %+v, want rule result %+v", got, want)
	}
	if got.Source != SourceRule {
		t.Fatalf("source = %q, want rule", got.Source)
	}
}

func TestHybridFailureFallsBackToRules(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)

	t.Setenv("GATEWAY_TASKCLASS_ENDPOINT", srv.URL)
	t.Setenv("GATEWAY_TASKCLASS_API_KEY", "dummy-key")
	t.Setenv("GATEWAY_TASKCLASS_MODEL", "tiny-classifier")

	req := userReq("帮我订一张明天去上海的票")
	want := RulesClassifier{}.Classify(req)
	got := NewFromEnv().Classify(req)
	if got != want {
		t.Fatalf("failure fallback = %+v, want rule result %+v", got, want)
	}
	if got.Source != SourceRule {
		t.Fatalf("source = %q, want rule", got.Source)
	}
}
