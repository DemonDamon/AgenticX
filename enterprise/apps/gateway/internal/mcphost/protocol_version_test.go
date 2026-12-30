package mcphost

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/audit"
)

func TestInitializeEchoes20251125(t *testing.T) {
	assertInitializeVersion(t, "2025-11-25")
}

func TestInitializeEchoes20250618(t *testing.T) {
	assertInitializeVersion(t, "2025-06-18")
}

func TestInitializeEchoes20250326(t *testing.T) {
	assertInitializeVersion(t, "2025-03-26")
}

func TestLegacyInitializeDefault20241105(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	resp := host.dispatchRPC(context.Background(), rec, identity, jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  "initialize",
	})
	if resp.Error != nil {
		t.Fatalf("initialize error: %+v", resp.Error)
	}
	got := resultMap(t, resp)["protocolVersion"]
	if got != "2024-11-05" {
		t.Fatalf("protocolVersion=%v, want 2024-11-05", got)
	}
}

func TestServerDiscoverModern(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	w := postModern(t, host, rec, identity, "server/discover", "", map[string]any{
		"_meta": modernMeta(),
	})
	if w.Code != http.StatusOK {
		t.Fatalf("status %d body %s", w.Code, w.Body.String())
	}
	resp := decodeRPC(t, w)
	if resp.Error != nil {
		t.Fatalf("discover error: %+v", resp.Error)
	}
	result := resultMap(t, resp)
	if result["resultType"] != "complete" {
		t.Fatalf("resultType=%v, want complete", result["resultType"])
	}
	versions := stringSlice(t, result["supportedVersions"])
	for _, want := range []string{"2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"} {
		if !containsString(versions, want) {
			t.Fatalf("supportedVersions=%v missing %s", versions, want)
		}
	}
	if _, ok := result["capabilities"].(map[string]any); !ok {
		t.Fatalf("capabilities missing: %#v", result["capabilities"])
	}
	meta, _ := result["_meta"].(map[string]any)
	info, _ := meta["io.modelcontextprotocol/serverInfo"].(map[string]any)
	if info["name"] != "agenticx-gateway-mcp" {
		t.Fatalf("serverInfo=%#v", info)
	}
}

func TestModernToolsListHasResultType(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	w := postModern(t, host, rec, identity, "tools/list", "", map[string]any{
		"_meta": modernMeta(),
	})
	resp := decodeRPC(t, w)
	if resp.Error != nil {
		t.Fatalf("tools/list error: %+v body %s", resp.Error, w.Body.String())
	}
	result := resultMap(t, resp)
	if result["resultType"] != "complete" {
		t.Fatalf("resultType=%v, want complete", result["resultType"])
	}
	raw, _ := json.Marshal(result["tools"])
	if !bytes.Contains(raw, []byte(`"echo"`)) {
		t.Fatalf("tools missing echo: %s", raw)
	}
}

func TestModernToolsCallHasResultType(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	w := postModern(t, host, rec, identity, "tools/call", "echo", map[string]any{
		"name":      "echo",
		"arguments": map[string]any{"message": "hello-mcp"},
		"_meta":     modernMeta(),
	})
	resp := decodeRPC(t, w)
	if resp.Error != nil {
		t.Fatalf("tools/call error: %+v body %s", resp.Error, w.Body.String())
	}
	result := resultMap(t, resp)
	if result["resultType"] != "complete" {
		t.Fatalf("resultType=%v, want complete", result["resultType"])
	}
	raw, _ := json.Marshal(result)
	if !bytes.Contains(raw, []byte("hello-mcp")) {
		t.Fatalf("echo text missing: %s", raw)
	}
}

func TestModernRejectsMcpMethodMismatch(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/list",
		"params":  map[string]any{"_meta": modernMeta()},
	})
	req := httptest.NewRequest(http.MethodPost, "/mcp/demo/streamable-http", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("MCP-Protocol-Version", "2026-07-28")
	req.Header.Set("Mcp-Method", "tools/call")
	w := httptest.NewRecorder()
	_ = (StreamableHTTPTransport{}).Handle(w, req, host, rec, identity)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status %d body %s, want 400", w.Code, w.Body.String())
	}
	resp := decodeRPC(t, w)
	if resp.Error == nil || resp.Error.Code != -32020 {
		t.Fatalf("want -32020, got %+v", resp.Error)
	}
}

func TestModernRejectsMcpNameMismatch(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "echo",
			"arguments": map[string]any{"message": "hello-mcp"},
			"_meta":     modernMeta(),
		},
	})
	req := httptest.NewRequest(http.MethodPost, "/mcp/demo/streamable-http", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("MCP-Protocol-Version", "2026-07-28")
	req.Header.Set("Mcp-Method", "tools/call")
	req.Header.Set("Mcp-Name", "ping")
	w := httptest.NewRecorder()
	_ = (StreamableHTTPTransport{}).Handle(w, req, host, rec, identity)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status %d body %s, want 400", w.Code, w.Body.String())
	}
	resp := decodeRPC(t, w)
	if resp.Error == nil || resp.Error.Code != -32020 {
		t.Fatalf("want -32020, got %+v", resp.Error)
	}
}

func TestModernRejectsMissingClientCapabilities(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	w := postModern(t, host, rec, identity, "tools/list", "", map[string]any{
		"_meta": map[string]any{
			"io.modelcontextprotocol/protocolVersion": "2026-07-28",
		},
	})
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status %d body %s, want 400", w.Code, w.Body.String())
	}
	resp := decodeRPC(t, w)
	if resp.Error == nil || resp.Error.Code != -32602 {
		t.Fatalf("want -32602, got %+v", resp.Error)
	}
}

func TestNoMetaUsesLegacyPath(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/list",
	})
	req := httptest.NewRequest(http.MethodPost, "/mcp/demo/streamable-http", bytes.NewReader(body))
	w := httptest.NewRecorder()
	_ = (StreamableHTTPTransport{}).Handle(w, req, host, rec, identity)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d body %s", w.Code, w.Body.String())
	}
	resp := decodeRPC(t, w)
	if resp.Error != nil {
		t.Fatalf("legacy tools/list error: %+v", resp.Error)
	}
	result := resultMap(t, resp)
	if _, ok := result["resultType"]; ok {
		t.Fatalf("legacy result must omit resultType, got %#v", result["resultType"])
	}
}

func TestLegacyPingStillWorks(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	resp := host.dispatchRPC(context.Background(), rec, identity, jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  "ping",
	})
	if resp.Error != nil {
		t.Fatalf("ping error: %+v", resp.Error)
	}
}

func TestUnsupportedMetaVersionRejected(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	params, _ := json.Marshal(map[string]any{
		"_meta": map[string]any{
			"io.modelcontextprotocol/protocolVersion":    "1999-01-01",
			"io.modelcontextprotocol/clientCapabilities": map[string]any{},
		},
	})
	resp := host.dispatchRPC(context.Background(), rec, identity, jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  "tools/list",
		Params:  params,
	})
	if resp.Error == nil || resp.Error.Code != -32022 {
		t.Fatalf("want -32022, got %+v result=%#v", resp.Error, resp.Result)
	}
	data, _ := resp.Error.Data.(map[string]any)
	versions := stringSlice(t, data["supported"])
	if !containsString(versions, "2026-07-28") {
		t.Fatalf("supported=%v missing 2026-07-28", versions)
	}
}

func TestUnsupportedInitializeVersionRejected(t *testing.T) {
	host, rec, identity := demoRPCFixture(t)
	params, _ := json.Marshal(map[string]any{"protocolVersion": "1999-01-01"})
	resp := host.dispatchRPC(context.Background(), rec, identity, jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  "initialize",
		Params:  params,
	})
	if resp.Error == nil || resp.Error.Code != -32022 {
		t.Fatalf("want -32022, got error=%+v result=%#v", resp.Error, resp.Result)
	}
	if resp.Result != nil {
		t.Fatalf("unsupported initialize must not return result: %#v", resp.Result)
	}
}

func TestStreamableHTTPCancelPropagates(t *testing.T) {
	host := NewHost(nil, nil, nil, audit.NewFileWriter(t.TempDir()), nil)
	started := make(chan struct{})
	cancelled := make(chan struct{})
	host.backends["block"] = &blockBackend{started: started, cancelled: cancelled}
	rec := &ServerRecord{
		Name:        "block",
		BackendType: "block",
		Status:      "active",
	}
	identity := Identity{TenantID: "t", UserID: "u", Scopes: []string{"mcp:*"}}
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params":  map[string]any{"name": "wait", "arguments": map[string]any{}},
	})
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodPost, "/mcp/block/streamable-http", bytes.NewReader(body)).WithContext(ctx)
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		_ = (StreamableHTTPTransport{}).Handle(w, req, host, rec, identity)
		close(done)
	}()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("backend did not start")
	}
	cancel()
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		t.Fatal("backend did not observe cancel")
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("handler did not return")
	}
}

type blockBackend struct {
	started   chan struct{}
	cancelled chan struct{}
}

func (b *blockBackend) Name() string { return "block" }

func (b *blockBackend) ListTools(context.Context, *ServerRecord) ([]Tool, error) {
	return []Tool{{Name: "wait", InputSchema: defaultInputSchema(), Enabled: true}}, nil
}

func (b *blockBackend) CallTool(ctx context.Context, _ *ServerRecord, _ string, _ map[string]any) (CallResult, error) {
	close(b.started)
	<-ctx.Done()
	close(b.cancelled)
	return textResult(ctx.Err().Error(), true), ctx.Err()
}

func assertInitializeVersion(t *testing.T, version string) {
	t.Helper()
	host, rec, identity := demoRPCFixture(t)
	params, _ := json.Marshal(map[string]any{"protocolVersion": version})
	resp := host.dispatchRPC(context.Background(), rec, identity, jsonRPCRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  "initialize",
		Params:  params,
	})
	if resp.Error != nil {
		t.Fatalf("initialize error: %+v", resp.Error)
	}
	got := resultMap(t, resp)["protocolVersion"]
	if got != version {
		t.Fatalf("protocolVersion=%v, want %s", got, version)
	}
}

func demoRPCFixture(t *testing.T) (*Host, *ServerRecord, Identity) {
	t.Helper()
	host := NewHost(nil, nil, nil, audit.NewFileWriter(t.TempDir()), nil)
	rec, ok := builtinServer("demo")
	if !ok {
		t.Fatal("demo server missing")
	}
	return host, rec, Identity{TenantID: "tenant-a", UserID: "user-a", Scopes: []string{"mcp:*"}}
}

func modernMeta() map[string]any {
	return map[string]any{
		"io.modelcontextprotocol/protocolVersion":    "2026-07-28",
		"io.modelcontextprotocol/clientCapabilities": map[string]any{},
	}
}

func postModern(t *testing.T, host *Host, rec *ServerRecord, identity Identity, method, name string, params map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  method,
		"params":  params,
	})
	req := httptest.NewRequest(http.MethodPost, "/mcp/demo/streamable-http", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("MCP-Protocol-Version", "2026-07-28")
	req.Header.Set("Mcp-Method", method)
	if name != "" {
		req.Header.Set("Mcp-Name", name)
	}
	w := httptest.NewRecorder()
	if err := (StreamableHTTPTransport{}).Handle(w, req, host, rec, identity); err != nil {
		t.Fatal(err)
	}
	return w
}

func decodeRPC(t *testing.T, w *httptest.ResponseRecorder) jsonRPCResponse {
	t.Helper()
	var resp jsonRPCResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode rpc: %v body %s", err, w.Body.String())
	}
	return resp
}

func resultMap(t *testing.T, resp jsonRPCResponse) map[string]any {
	t.Helper()
	raw, err := json.Marshal(resp.Result)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("result not object: %v (%s)", err, raw)
	}
	return out
}

func stringSlice(t *testing.T, v any) []string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("not string slice: %v (%s)", err, raw)
	}
	return out
}

func containsString(items []string, want string) bool {
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}
