package mcphost

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestResolveBearerMatchesNormalizedURL(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/internal/ma/vault-resolve" {
			t.Fatalf("path %s", r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-internal" {
			t.Fatalf("auth %q", got)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"credentials": []map[string]any{
				{
					"type":           "static_bearer",
					"token":          "tok-first",
					"mcp_server_url": "https://MCP.Example/mcp/",
					"vault_index":    0,
				},
				{
					"type":           "static_bearer",
					"token":          "tok-second",
					"mcp_server_url": "https://mcp.example/mcp",
					"vault_index":    1,
				},
			},
		})
	}))
	defer srv.Close()

	internalAuth := "test-internal"
	resolver := &VaultResolver{
		BaseURL:       srv.URL,
		InternalToken: internalAuth,
		Client:        srv.Client(),
		Sessions: fakeVaultSessions{
			ids: []string{"vault-a"},
		},
	}
	got, err := resolver.ResolveBearer(context.Background(), "tenant-a", "sess-1", "https://mcp.example/mcp")
	if err != nil {
		t.Fatal(err)
	}
	if got != "tok-first" {
		t.Fatalf("bearer = %q", got)
	}
}

func TestResolveBearerFailureDoesNotLeakSecret(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"token":"leaked-secret"}`, http.StatusInternalServerError)
	}))
	defer srv.Close()
	internalAuth := "test-internal"
	resolver := &VaultResolver{
		BaseURL:       srv.URL,
		InternalToken: internalAuth,
		Client:        srv.Client(),
		Sessions:      fakeVaultSessions{ids: []string{"vault-a"}},
	}
	_, err := resolver.ResolveBearer(context.Background(), "tenant-a", "sess-1", "https://mcp.example/mcp")
	if err == nil {
		t.Fatal("expected error")
	}
	if containsSecret(err.Error(), "leaked-secret") {
		t.Fatalf("error leaked secret: %v", err)
	}
}

type fakeVaultSessions struct {
	ids []string
	err error
}

func (f fakeVaultSessions) VaultIDs(ctx context.Context, tenantID, sessionID string) ([]string, error) {
	return f.ids, f.err
}

func containsSecret(text, secret string) bool {
	return secret != "" && (len(text) >= len(secret)) && (stringIndex(text, secret) >= 0)
}

func stringIndex(text, sub string) int {
	for i := 0; i+len(sub) <= len(text); i++ {
		if text[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
