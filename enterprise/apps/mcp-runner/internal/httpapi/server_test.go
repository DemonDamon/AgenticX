package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/agenticx/enterprise/mcp-runner/internal/instance"
	"github.com/agenticx/enterprise/mcp-runner/internal/runtime"
)

const testAuth = "fixture-auth"
const testPackValue = "fixture-pack-value"

func newTestServer(t *testing.T, prefixes []string) (*Server, *runtime.FakeExecutor) {
	t.Helper()
	fake := runtime.NewFakeExecutor()
	mgr := instance.NewManager(fake, prefixes, runtime.DefaultLimits())
	return NewServer(mgr, testAuth), fake
}

func doJSON(t *testing.T, h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		rdr = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, rdr)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestDeployImageAccepted(t *testing.T) {
	srv, _ := newTestServer(t, []string{"registry.internal/"})
	w := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name":  "echo-pack",
		"image": "registry.internal/mcp/echo:1",
		"env":   map[string]string{"PACK_VALUE": testPackValue},
	})
	if w.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), testPackValue) || strings.Contains(w.Body.String(), `"env"`) {
		t.Fatalf("response leaked secret or env: %s", w.Body.String())
	}
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out["id"] == nil || out["id"] == "" {
		t.Fatalf("missing id: %v", out)
	}
}

func TestDeployLaunchJSONAccepted(t *testing.T) {
	srv, fake := newTestServer(t, []string{"registry.internal/"})
	w := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name": "echo-pack",
		"launch": map[string]any{
			"image":   "registry.internal/mcp/echo:1",
			"command": "mcp-echo",
			"args":    []string{"--stdio"},
		},
	})
	if w.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	spec := fake.LastSpec()
	if spec.Command != "mcp-echo" || len(spec.Args) != 1 || spec.Args[0] != "--stdio" {
		t.Fatalf("launch not applied: %+v", spec)
	}
}

func TestDeployRejectsForeignImage(t *testing.T) {
	srv, fake := newTestServer(t, []string{"registry.internal/"})
	w := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name":  "bad",
		"image": "evil.example/malware:latest",
	})
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "mcp-runner:source_denied") {
		t.Fatalf("body=%s", w.Body.String())
	}
	if fake.Creates() != 0 {
		t.Fatalf("Create should not run, creates=%d", fake.Creates())
	}
}

func TestDeployResponseOmitsSecret(t *testing.T) {
	srv, _ := newTestServer(t, []string{"registry.internal/"})
	w := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name":  "echo-pack",
		"image": "registry.internal/mcp/echo:1",
		"env":   map[string]string{"PACK_VALUE": testPackValue},
	})
	if strings.Contains(w.Body.String(), testPackValue) {
		t.Fatalf("secret leaked in response: %s", w.Body.String())
	}
}

func TestLogsRedactSecret(t *testing.T) {
	srv, fake := newTestServer(t, []string{"registry.internal/"})
	created := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name":  "echo-pack",
		"image": "registry.internal/mcp/echo:1",
		"env":   map[string]string{"PACK_VALUE": testPackValue},
	})
	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	fake.SetLogs(out.ID, []string{"boot PACK_VALUE=" + testPackValue})
	w := doJSON(t, srv.Handler(), http.MethodGet, "/v1/instances/"+out.ID+"/logs", testAuth, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), testPackValue) {
		t.Fatalf("secret leaked in logs: %s", w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "***") {
		t.Fatalf("expected redaction marker, body=%s", w.Body.String())
	}
}

func TestStartStopStatusHealth(t *testing.T) {
	srv, _ := newTestServer(t, []string{"registry.internal/"})
	created := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name":  "echo-pack",
		"image": "registry.internal/mcp/echo:1",
	})
	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	start := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/start", testAuth, nil)
	if start.Code != http.StatusOK || !strings.Contains(start.Body.String(), `"running"`) {
		t.Fatalf("start status=%d body=%s", start.Code, start.Body.String())
	}
	health := doJSON(t, srv.Handler(), http.MethodGet, "/v1/instances/"+out.ID+"/health", testAuth, nil)
	if health.Code != http.StatusOK || !strings.Contains(health.Body.String(), `"healthy":true`) {
		t.Fatalf("health status=%d body=%s", health.Code, health.Body.String())
	}
	stop := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/stop", testAuth, nil)
	if stop.Code != http.StatusOK || !strings.Contains(stop.Body.String(), `"stopped"`) {
		t.Fatalf("stop status=%d body=%s", stop.Code, stop.Body.String())
	}
}

func TestMCPSequentialListAndCall(t *testing.T) {
	srv, _ := newTestServer(t, []string{"registry.internal/"})
	created := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name":  "echo-pack",
		"image": "registry.internal/mcp/echo:1",
	})
	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	start := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/start", testAuth, nil)
	if start.Code != http.StatusOK {
		t.Fatalf("start status=%d body=%s", start.Code, start.Body.String())
	}
	init := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/mcp", testAuth, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{},
	})
	if init.Code != http.StatusOK || !strings.Contains(init.Body.String(), "fake-pack") {
		t.Fatalf("initialize status=%d body=%s", init.Code, init.Body.String())
	}
	listed := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/mcp", testAuth, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
	})
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), "pack_echo") {
		t.Fatalf("tools/list status=%d body=%s", listed.Code, listed.Body.String())
	}
	called := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/mcp", testAuth, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params":  map[string]any{"name": "pack_echo"},
	})
	if called.Code != http.StatusOK || !strings.Contains(called.Body.String(), "pack-echo") {
		t.Fatalf("tools/call status=%d body=%s", called.Code, called.Body.String())
	}
}

func TestMCPRejectedWhenStopped(t *testing.T) {
	srv, _ := newTestServer(t, []string{"registry.internal/"})
	created := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances", testAuth, map[string]any{
		"name":  "echo-pack",
		"image": "registry.internal/mcp/echo:1",
	})
	var out struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	_ = doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/start", testAuth, nil)
	_ = doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/stop", testAuth, nil)
	w := doJSON(t, srv.Handler(), http.MethodPost, "/v1/instances/"+out.ID+"/mcp", testAuth, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/list",
	})
	if w.Code != http.StatusConflict {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}
