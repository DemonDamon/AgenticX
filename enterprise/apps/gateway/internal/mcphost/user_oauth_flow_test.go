package mcphost

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestUserOAuthPKCERejectedWhenVerifierMismatches(t *testing.T) {
	var expectedChallenge string
	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		form, _ := url.ParseQuery(string(body))
		sum := sha256.Sum256([]byte(form.Get("code_verifier")))
		challenge := base64.RawURLEncoding.EncodeToString(sum[:])
		if challenge != expectedChallenge {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "tok-exchanged", "expires_in": 3600})
	}))
	defer tokenSrv.Close()

	store := newMemoryUserOAuthStore()
	flow := &UserOAuthFlow{Store: store, Client: tokenSrv.Client(), Now: func() time.Time { return time.Unix(1_700_000_000, 0) }}
	client := UserOAuthClient{
		TenantID: "t1", ServerID: "srv1", ClientID: "cid",
		AuthorizationEndpoint: "https://auth.example/authorize",
		TokenEndpoint:         tokenSrv.URL,
		Status:                "active",
	}
	started, err := flow.Start(context.Background(), client, "user-a", "https://portal.example/api/me/oauth/callback")
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(started.AuthorizeURL)
	if err != nil {
		t.Fatal(err)
	}
	expectedChallenge = parsed.Query().Get("code_challenge")
	if parsed.Query().Get("code_challenge_method") != "S256" {
		t.Fatalf("method = %q", parsed.Query().Get("code_challenge_method"))
	}
	_, err = flow.Complete(context.Background(), client, CompleteInput{
		State:        started.State,
		Code:         "code-1",
		UserID:       "user-a",
		TenantID:     "t1",
		RedirectURI:  "https://portal.example/api/me/oauth/callback",
		CodeVerifier: "wrong-verifier",
	})
	if err == nil {
		t.Fatal("expected PKCE mismatch to fail")
	}
	if store.grantCount() != 0 {
		t.Fatalf("grant written after PKCE failure: %d", store.grantCount())
	}
}

func TestUserOAuthStateReplayRejected(t *testing.T) {
	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token":  "tok-once",
			"refresh_token": "ref-once",
			"expires_in":    3600,
			"scope":         "tools.read",
		})
	}))
	defer tokenSrv.Close()

	store := newMemoryUserOAuthStore()
	now := time.Unix(1_700_000_000, 0)
	flow := &UserOAuthFlow{Store: store, Client: tokenSrv.Client(), Now: func() time.Time { return now }}
	client := UserOAuthClient{
		TenantID: "t1", ServerID: "srv1", ClientID: "cid",
		AuthorizationEndpoint: "https://auth.example/authorize",
		TokenEndpoint:         tokenSrv.URL,
		Status:                "active",
	}
	started, err := flow.Start(context.Background(), client, "user-a", "https://portal.example/api/me/oauth/callback")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(started.AuthorizeURL, "code_challenge_method=S256") {
		t.Fatalf("authorize url missing S256: %s", started.AuthorizeURL)
	}
	_, err = flow.Complete(context.Background(), client, CompleteInput{
		State: started.State, Code: "code-1", UserID: "user-a", TenantID: "t1",
		RedirectURI: "https://portal.example/api/me/oauth/callback",
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = flow.Complete(context.Background(), client, CompleteInput{
		State: started.State, Code: "code-1", UserID: "user-a", TenantID: "t1",
		RedirectURI: "https://portal.example/api/me/oauth/callback",
	})
	if err == nil {
		t.Fatal("expected state replay to fail")
	}
	if store.grantCount() != 1 {
		t.Fatalf("grant count = %d", store.grantCount())
	}
}
