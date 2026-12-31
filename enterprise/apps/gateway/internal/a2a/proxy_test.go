package a2a

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestExternalForwardsJSONRPC(t *testing.T) {
	var gotAuth, gotMethod, gotVersion string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotVersion = r.Header.Get("A2A-Version")
		body, _ := io.ReadAll(r.Body)
		var payload map[string]any
		_ = json.Unmarshal(body, &payload)
		gotMethod, _ = payload["method"].(string)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"task":{"id":"up-1","contextId":"up-1","status":{"state":"TASK_STATE_WORKING"}}}}`))
	}))
	t.Cleanup(upstream.Close)

	client := &http.Client{Timeout: 5 * time.Second}
	result, err := ForwardJSONRPC(context.Background(), client, ForwardRequest{
		URL:            upstream.URL,
		Body:           []byte(`{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{}}`),
		CallerPAT:      "agx-pat-caller",
		InjectedBearer: "injected-secret",
		Version:        "1.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	if gotMethod != "SendMessage" {
		t.Fatalf("method = %q", gotMethod)
	}
	if gotAuth != "Bearer injected-secret" {
		t.Fatalf("Authorization = %q, want injected bearer", gotAuth)
	}
	if strings.Contains(gotAuth, "agx-pat-caller") {
		t.Fatal("caller PAT must not be forwarded")
	}
	if gotVersion != "1.0" {
		t.Fatalf("A2A-Version = %q", gotVersion)
	}
	if !strings.Contains(string(result.Body), "up-1") {
		t.Fatalf("body = %s", result.Body)
	}
}

func TestExternalCancelCancelsUpstream(t *testing.T) {
	started := make(chan struct{})
	canceled := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		close(started)
		<-r.Context().Done()
		close(canceled)
	}))
	t.Cleanup(func() {
		upstream.CloseClientConnections()
		upstream.Close()
	})

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = ForwardJSONRPC(ctx, http.DefaultClient, ForwardRequest{
			URL:     upstream.URL,
			Body:    []byte(`{"jsonrpc":"2.0","id":1,"method":"CancelTask","params":{"id":"t1"}}`),
			Version: "1.0",
		})
	}()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("upstream did not start")
	}
	cancel()
	select {
	case <-canceled:
	case <-time.After(2 * time.Second):
		t.Fatal("upstream context was not canceled")
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("forward did not return after cancel")
	}
}
