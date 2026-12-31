package mcphost

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestUserDelegationDoesNotUseOtherUserToken(t *testing.T) {
	store := newMemoryUserOAuthStore()
	store.putClient(UserOAuthClient{TenantID: "t1", ServerID: "srv1", Status: "active", TokenEndpoint: "http://unused"})
	cipher, err := encryptSecretEnvelope(`{"access_token":"tok-user-a","refresh_token":"","token_type":"Bearer"}`)
	if err != nil {
		t.Fatal(err)
	}
	store.putGrant(UserOAuthGrant{
		TenantID: "t1", UserID: "user-a", ServerID: "srv1", TokenCipher: cipher, Status: "active",
	})
	h := &Host{userOAuth: store}
	rec := &ServerRecord{ID: "srv1", TenantID: "t1", Name: "docs"}
	_, err = h.attachSessionCredential(context.Background(), rec, Identity{
		TenantID: "t1", UserID: "user-b", BusinessUserID: "user-b",
	})
	var need *AuthorizationRequiredError
	if !errors.As(err, &need) {
		t.Fatalf("err = %v", err)
	}
	if injectedBearerFrom(context.Background()) != "" {
		t.Fatal("unexpected injected bearer on empty context")
	}
}

func TestNonDelegationStillUsesVaultBearer(t *testing.T) {
	vaultHits := 0
	internalAuth := "test-internal"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		vaultHits++
		_ = json.NewEncoder(w).Encode(map[string]any{
			"credentials": []map[string]any{{
				"type": "static_bearer", "token": "vault-tok", "mcp_server_url": "https://mcp.example/mcp",
			}},
		})
	}))
	defer srv.Close()
	h := &Host{
		userOAuth: newMemoryUserOAuthStore(),
		vault: &VaultResolver{
			BaseURL: srv.URL, InternalToken: internalAuth, Client: srv.Client(),
			Sessions: fakeVaultSessions{ids: []string{"vault-a"}},
		},
	}
	rec := &ServerRecord{
		ID: "srv1", TenantID: "t1", Name: "docs", BackendType: BackendRemoteMCP,
		BackendConfig: map[string]any{"url": "https://mcp.example/mcp"},
	}
	ctx, err := h.attachSessionCredential(context.Background(), rec, Identity{
		TenantID: "t1", SessionID: "sess-1", UserID: "user-a",
	})
	if err != nil {
		t.Fatal(err)
	}
	if vaultHits != 1 {
		t.Fatalf("vault hits = %d", vaultHits)
	}
	if got := injectedBearerFrom(ctx); got != "vault-tok" {
		t.Fatalf("bearer = %q", got)
	}
}

func TestUserDelegationWithoutBusinessUserDoesNotBorrowToken(t *testing.T) {
	store := newMemoryUserOAuthStore()
	store.putClient(UserOAuthClient{TenantID: "t1", ServerID: "srv1", Status: "active"})
	cipher, err := encryptSecretEnvelope(`{"access_token":"tok-user-a","refresh_token":"","token_type":"Bearer"}`)
	if err != nil {
		t.Fatal(err)
	}
	store.putGrant(UserOAuthGrant{
		TenantID: "t1", UserID: "user-a", ServerID: "srv1", TokenCipher: cipher, Status: "active",
	})
	h := &Host{userOAuth: store}
	rec := &ServerRecord{ID: "srv1", TenantID: "t1", Name: "docs"}
	ctx, err := h.attachSessionCredential(context.Background(), rec, Identity{
		TenantID: "t1", UserID: "pat-owner", AuthViaPAT: true,
	})
	var need *AuthorizationRequiredError
	if !errors.As(err, &need) {
		t.Fatalf("err = %v", err)
	}
	if need.Reason != "no_business_user" {
		t.Fatalf("reason = %q", need.Reason)
	}
	if injectedBearerFrom(ctx) == "tok-user-a" {
		t.Fatal("borrowed another user's token")
	}
}

func TestAuthorizationRequiredRPCShape(t *testing.T) {
	t.Setenv("GATEWAY_PORTAL_PUBLIC_BASE_URL", "https://portal.example")
	store := newMemoryUserOAuthStore()
	store.putClient(UserOAuthClient{TenantID: "t1", ServerID: "srv1", Status: "active"})
	h := &Host{userOAuth: store, backends: map[string]Backend{BackendEcho: &EchoBackend{}}}
	rec := &ServerRecord{ID: "srv1", TenantID: "t1", Name: "docs", BackendType: BackendEcho, RequiredScopes: nil}
	resp := h.dispatchRPC(context.Background(), rec, Identity{
		TenantID: "t1", UserID: "user-a", BusinessUserID: "user-a", Scopes: []string{"mcp:*"},
	}, jsonRPCRequest{JSONRPC: "2.0", ID: 7, Method: "tools/call", Params: json.RawMessage(`{"name":"echo","arguments":{"message":"hi"}}`)})
	if resp.Error == nil {
		t.Fatal("expected rpc error")
	}
	if resp.Error.Code != -32041 || resp.Error.Message != "mcp:authorization_required" {
		t.Fatalf("error = %+v", resp.Error)
	}
	raw, _ := json.Marshal(resp.Error.Data)
	if !containsSecret(string(raw), "/api/me/oauth/start?server=") {
		t.Fatalf("data = %s", raw)
	}
}

func TestRevokedGrantRequiresAuthorization(t *testing.T) {
	store := newMemoryUserOAuthStore()
	store.putClient(UserOAuthClient{TenantID: "t1", ServerID: "srv1", Status: "active"})
	cipher, err := encryptSecretEnvelope(`{"access_token":"tok-user-a","refresh_token":"","token_type":"Bearer"}`)
	if err != nil {
		t.Fatal(err)
	}
	store.putGrant(UserOAuthGrant{
		TenantID: "t1", UserID: "user-a", ServerID: "srv1", TokenCipher: cipher, Status: "active",
	})
	h := &Host{userOAuth: store}
	rec := &ServerRecord{ID: "srv1", TenantID: "t1", Name: "docs"}
	ctx, err := h.attachSessionCredential(context.Background(), rec, Identity{
		TenantID: "t1", BusinessUserID: "user-a",
	})
	if err != nil {
		t.Fatal(err)
	}
	if injectedBearerFrom(ctx) != "tok-user-a" {
		t.Fatalf("bearer = %q", injectedBearerFrom(ctx))
	}
	store.revoke("t1", "user-a", "srv1")
	_, err = h.attachSessionCredential(context.Background(), rec, Identity{
		TenantID: "t1", BusinessUserID: "user-a",
	})
	var need *AuthorizationRequiredError
	if !errors.As(err, &need) {
		t.Fatalf("after revoke err = %v", err)
	}
}

func TestRefreshFailureClearsGrantAndRequiresAuthorization(t *testing.T) {
	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
	}))
	defer tokenSrv.Close()
	store := newMemoryUserOAuthStore()
	store.putClient(UserOAuthClient{
		TenantID: "t1", ServerID: "srv1", Status: "active", ClientID: "cid", TokenEndpoint: tokenSrv.URL,
	})
	cipher, err := encryptSecretEnvelope(`{"access_token":"tok-old","refresh_token":"ref-old","token_type":"Bearer"}`)
	if err != nil {
		t.Fatal(err)
	}
	store.putGrant(UserOAuthGrant{
		TenantID: "t1", UserID: "user-a", ServerID: "srv1", TokenCipher: cipher, Status: "active",
		ExpiresAt: time.Now().Add(-time.Minute), HasExpiry: true,
	})
	h := &Host{userOAuth: store, userOAuthHTTP: tokenSrv.Client()}
	rec := &ServerRecord{ID: "srv1", TenantID: "t1", Name: "docs"}
	_, err = h.attachSessionCredential(context.Background(), rec, Identity{
		TenantID: "t1", BusinessUserID: "user-a",
	})
	var need *AuthorizationRequiredError
	if !errors.As(err, &need) {
		t.Fatalf("err = %v", err)
	}
	if need.Reason != "refresh_failed" {
		t.Fatalf("reason = %q", need.Reason)
	}
	got := store.grant("t1", "user-a", "srv1")
	if got == nil || got.Status != "revoked" || got.TokenCipher != "" {
		t.Fatalf("grant after refresh fail = %+v", got)
	}
}
