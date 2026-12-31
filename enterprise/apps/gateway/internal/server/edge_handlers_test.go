package server

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/edge"
)

func newEdgeServer(t *testing.T) *Server {
	t.Helper()
	s := newPATServer(t, &fakeAuditWriter{})
	s.edgeManager = edge.NewManager(nil)
	return s
}

func TestEdgeConnectIssuesHelloNonce(t *testing.T) {
	t.Setenv("GATEWAY_EDGE_NODE", "enforce")
	s := newEdgeServer(t)
	ts := httptest.NewServer(http.HandlerFunc(s.handleEdgeConnect))
	t.Cleanup(ts.Close)

	req, err := http.NewRequest(http.MethodGet, ts.URL+"?device_id=near-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer agx-pat-managed")
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("status=%d body=%s", resp.StatusCode, body)
	}
	if !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("content-type = %q", resp.Header.Get("Content-Type"))
	}
	reader := bufio.NewReader(resp.Body)
	deadline := time.Now().Add(2 * time.Second)
	var payload string
	for time.Now().Before(deadline) {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(line, "data:") {
			payload = strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			break
		}
	}
	if payload == "" {
		t.Fatal("missing hello data")
	}
	var hello map[string]any
	if err := json.Unmarshal([]byte(payload), &hello); err != nil {
		t.Fatal(err)
	}
	if hello["type"] != "hello" {
		t.Fatalf("hello = %#v", hello)
	}
	nonce, _ := hello["session_nonce"].(string)
	if len(nonce) < 16 {
		t.Fatalf("nonce = %q", nonce)
	}
}

func TestEdgeConnectRejectsPATWithoutDesktopManaged(t *testing.T) {
	t.Setenv("GATEWAY_EDGE_NODE", "enforce")
	s := newEdgeServer(t)
	req := httptest.NewRequest(http.MethodGet, "/edge/v1/connect?device_id=near-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", nil)
	req.Header.Set("Authorization", "Bearer agx-pat-chat")
	rec := httptest.NewRecorder()
	s.handleEdgeConnect(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestEdgeRegisterRejectsCommandAndEnv(t *testing.T) {
	t.Setenv("GATEWAY_EDGE_NODE", "enforce")
	s := newEdgeServer(t)
	body := map[string]any{
		"device_id":     "near-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		"session_nonce": "abc",
		"shares": []map[string]any{{
			"kind":       "mcp",
			"local_name": "files",
			"command":    "/bin/secret-tool",
			"env":        map[string]string{"TOKEN": "x"},
			"tools":      []map[string]any{{"name": "read_file"}},
		}},
	}
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/edge/v1/register", bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer agx-pat-managed")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.handleEdgeRegister(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "edge:forbidden_field") {
		t.Fatalf("body=%s", rec.Body.String())
	}
}

func TestEdgeRegisterRejectsAgentKind(t *testing.T) {
	t.Setenv("GATEWAY_EDGE_NODE", "enforce")
	s := newEdgeServer(t)
	body := map[string]any{
		"device_id":     "near-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		"session_nonce": "abc",
		"shares": []map[string]any{{
			"kind":       "agent",
			"local_name": "local-agent",
			"tools":      []any{},
		}},
	}
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/edge/v1/register", bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer agx-pat-managed")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.handleEdgeRegister(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "edge:agent_unsupported") {
		t.Fatalf("body=%s", rec.Body.String())
	}
}

func TestEdgeRoutesOffReturns404(t *testing.T) {
	t.Setenv("GATEWAY_EDGE_NODE", "off")
	s := newEdgeServer(t)
	req := httptest.NewRequest(http.MethodGet, "/edge/v1/connect?device_id=near-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", nil)
	req.Header.Set("Authorization", "Bearer agx-pat-managed")
	rec := httptest.NewRecorder()
	s.handleEdgeConnect(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}
