package mcphost

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/audit"
)

func TestModernInboundListsToolsFromLegacyUpstream(t *testing.T) {
	host, rec, identity, up := remoteMCPHostFixture(t, qichachaFakeOpts{})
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
	if !bytes.Contains(raw, []byte("company_search")) {
		t.Fatalf("tools missing company_search: %s", raw)
	}
	initCount, _, _ := up.counts()
	if initCount < 1 {
		t.Fatalf("upstream initialize count=%d, want >=1", initCount)
	}
}

func TestModernInboundCallsToolFromLegacyUpstream(t *testing.T) {
	host, rec, identity, _ := remoteMCPHostFixture(t, qichachaFakeOpts{})
	w := postModern(t, host, rec, identity, "tools/call", "company_search", map[string]any{
		"name":      "company_search",
		"arguments": map[string]any{"keyword": "Acme"},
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
	if !bytes.Contains(raw, []byte("QCC-FAKE-RESULT")) {
		t.Fatalf("missing upstream text: %s", raw)
	}
}

func TestUnconvertibleInputRequired(t *testing.T) {
	host, rec, identity, _ := remoteMCPHostFixture(t, qichachaFakeOpts{inputRequiredToolsCall: true})
	w := postModern(t, host, rec, identity, "tools/call", "company_search", map[string]any{
		"name":      "company_search",
		"arguments": map[string]any{"keyword": "Acme"},
		"_meta":     modernMeta(),
	})
	resp := decodeRPC(t, w)
	if resp.Error == nil {
		t.Fatalf("want unconvertible error, got success %#v", resp.Result)
	}
	if !strings.Contains(resp.Error.Message, "mcp:unconvertible_input_required") {
		t.Fatalf("error message=%q, want mcp:unconvertible_input_required", resp.Error.Message)
	}
	if resp.Result != nil {
		t.Fatalf("must not return success result: %#v", resp.Result)
	}

	backend := host.backends[BackendRemoteMCP].(*RemoteMCPBackend)
	_, err := backend.CallTool(context.Background(), rec, "company_search", map[string]any{"keyword": "Acme"})
	if err == nil || !strings.Contains(err.Error(), "mcp:unconvertible_input_required") {
		t.Fatalf("CallTool error=%v, want mcp:unconvertible_input_required", err)
	}
}

func remoteMCPHostFixture(t *testing.T, opts qichachaFakeOpts) (*Host, *ServerRecord, Identity, *qichachaFakeUpstream) {
	t.Helper()
	up := newQichachaFakeUpstream(t, opts)
	def := qichachaDefForFake(t, up.tokenURL())
	backend := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: qichachaGoodConns(qccConnA, qccSecretA)})
	host := NewHost(nil, nil, nil, audit.NewFileWriter(t.TempDir()), nil)
	host.backends[BackendRemoteMCP] = backend
	rec := qichachaRecord(qccTenantA, up.mcpURL(), qccConnA)
	identity := Identity{TenantID: qccTenantA, UserID: "user-a", Scopes: []string{"mcp:*"}}
	return host, rec, identity, up
}
