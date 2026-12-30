package server

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/identity"
	"github.com/golang-jwt/jwt/v5"
)

func TestExternalIssuerMapsInvocationContext(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := base64.RawURLEncoding.EncodeToString(key.N.Bytes())
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]string{{"kty": "RSA", "kid": "ext", "n": n, "e": "AQAB", "alg": "RS256"}},
		})
	}))
	defer jwks.Close()
	srv := &Server{
		externalIssuers: identity.NewExternalTrust([]identity.ExternalIssuer{{
			Issuer: "https://idp.example.test", JWKSURL: jwks.URL, Audience: "agx-gateway", Algorithms: []string{"RS256"},
		}}, jwks.Client()),
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": "https://idp.example.test", "aud": "agx-gateway", "sub": "ext-sub",
		"tenant_id": "T1", "user_id": "U1", "billing_agent_id": "MAIN", "executing_agent_id": "MAIN",
		"session_id": "S1", "jti": "ext-1", "exp": time.Now().Add(time.Hour).Unix(),
	})
	tok.Header["kid"] = "ext"
	signed, err := tok.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req.Header.Set("Authorization", "Bearer "+signed)
	req.Header.Set("X-AgenticX-Session-Id", "SPOOF")
	got, err := srv.identityFromRequest(req)
	if err != nil {
		t.Fatal(err)
	}
	if got.BusinessUserID != "U1" || got.BillingAgentID != "MAIN" || got.SessionID != "S1" {
		t.Fatalf("identity=%+v", got)
	}
}

func TestExternalIssuerMismatchDoesNotFallBackToPortalJWT(t *testing.T) {
	portalKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := x509.MarshalPKIXPublicKey(&portalKey.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("AUTH_JWT_PUBLIC_KEY", string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pub})))
	extKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := base64.RawURLEncoding.EncodeToString(extKey.N.Bytes())
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]string{{"kty": "RSA", "kid": "ext", "n": n, "e": "AQAB"}},
		})
	}))
	defer jwks.Close()
	srv := &Server{
		externalIssuers: identity.NewExternalTrust([]identity.ExternalIssuer{{
			Issuer: "https://idp.example.test", JWKSURL: jwks.URL, Audience: "agx-gateway", Algorithms: []string{"RS256"},
		}}, jwks.Client()),
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": "https://idp.example.test", "aud": "agx-gateway", "sub": "x",
		"tenant_id": "T1", "user_id": "U1", "exp": time.Now().Add(time.Hour).Unix(),
	})
	signed, err := tok.SignedString(portalKey)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req.Header.Set("Authorization", "Bearer "+signed)
	_, err = srv.identityFromRequest(req)
	if err == nil {
		t.Fatal("issuer mismatch must not be accepted by portal JWT path")
	}
	if !strings.Contains(strings.ToLower(err.Error()), "external") {
		t.Fatalf("mismatch must fail on the external issuer path, got %v", err)
	}
}

func TestInternalAgentTokenKeepsPriorityOverExternal(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	srv.externalIssuers = identity.NewExternalTrust([]identity.ExternalIssuer{{
		Issuer: "https://idp.example.test", JWKSURL: "http://127.0.0.1:1/jwks", Audience: "agx-gateway", Algorithms: []string{"RS256"},
	}}, nil)
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	token, _ := decodeExchange(t, rec)["token"].(string)
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	got, err := srv.identityFromRequest(req)
	if err != nil {
		t.Fatal(err)
	}
	if !got.AuthViaAgentToken || len(got.AgentChain) != 1 || got.AgentChain[0] != "MAIN" {
		t.Fatalf("identity=%+v", got)
	}
}

func TestPortalJWTStillUsesStaticKeyWhenNoExternalIssuer(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	publicKeyOnce = sync.Once{}
	publicKey = nil
	publicKeyErr = nil
	t.Setenv("AUTH_JWT_PUBLIC_KEY", string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pub})))
	claims := accessClaims{
		UserID: "portal-user", TenantID: "portal-tenant", Type: "access", Scopes: []string{"workspace:chat"},
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer: "agenticx-enterprise-web-portal", Audience: jwt.ClaimStrings{"agenticx-web-users"},
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodRS256, claims).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req.Header.Set("Authorization", "Bearer "+signed)
	got, err := (&Server{}).identityFromRequest(req)
	if err != nil {
		t.Fatal(err)
	}
	if got.UserID != "portal-user" || got.TenantID != "portal-tenant" {
		t.Fatalf("identity=%+v", got)
	}
}
