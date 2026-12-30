package identity

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func rsaJWKS(t *testing.T, kid string, key *rsa.PrivateKey) []byte {
	t.Helper()
	n := base64.RawURLEncoding.EncodeToString(key.N.Bytes())
	e := base64.RawURLEncoding.EncodeToString([]byte{1, 0, 1})
	raw, err := json.Marshal(map[string]any{
		"keys": []map[string]string{{
			"kty": "RSA", "kid": kid, "use": "sig", "alg": "RS256", "n": n, "e": e,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func signExternal(t *testing.T, key *rsa.PrivateKey, kid, issuer, audience string) string {
	t.Helper()
	claims := jwt.MapClaims{
		"iss":                issuer,
		"aud":                audience,
		"sub":                "ext-sub",
		"exp":                time.Now().Add(time.Hour).Unix(),
		"iat":                time.Now().Unix(),
		"tenant_id":          "T1",
		"user_id":            "U1",
		"billing_agent_id":   "MAIN",
		"executing_agent_id": "MAIN",
		"session_id":         "S1",
		"jti":                "ext-1",
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	tok.Header["kid"] = kid
	signed, err := tok.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

func TestExternalRejectsAlgNone(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(rsaJWKS(t, "k1", key))
	}))
	defer srv.Close()
	trust := NewExternalTrust([]ExternalIssuer{{
		Issuer: "https://idp.example.test", JWKSURL: srv.URL, Audience: "agx-gateway", Algorithms: []string{"RS256"},
	}}, srv.Client())
	none := "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJpc3MiOiJodHRwczovL2lkcC5leGFtcGxlLnRlc3QiLCJhdWQiOiJhZ3gtZ2F0ZXdheSIsInN1YiI6IngiLCJ0ZW5hbnRfaWQiOiJUMSIsInVzZXJfaWQiOiJVMSJ9."
	if _, err := trust.Verify(none, time.Now().UTC()); err == nil {
		t.Fatal("alg none must be rejected")
	}
}

func TestExternalRejectsHMACConfusion(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(rsaJWKS(t, "k1", key))
	}))
	defer srv.Close()
	trust := NewExternalTrust([]ExternalIssuer{{
		Issuer: "https://idp.example.test", JWKSURL: srv.URL, Audience: "agx-gateway", Algorithms: []string{"RS256"},
	}}, srv.Client())
	mac := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"iss": "https://idp.example.test", "aud": "agx-gateway", "sub": "x",
		"tenant_id": "T1", "user_id": "U1", "exp": time.Now().Add(time.Hour).Unix(),
	})
	mac.Header["kid"] = "k1"
	signed, err := mac.SignedString(key.N.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := trust.Verify(signed, time.Now().UTC()); err == nil {
		t.Fatal("HMAC confusion must be rejected")
	}
}

func TestExternalAcceptsRotatedJWKSKid(t *testing.T) {
	key1, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	key2, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	kid := "k1"
	current := key1
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(rsaJWKS(t, kid, current))
	}))
	defer srv.Close()
	trust := NewExternalTrust([]ExternalIssuer{{
		Issuer: "https://idp.example.test", JWKSURL: srv.URL, Audience: "agx-gateway", Algorithms: []string{"RS256"},
	}}, srv.Client())
	first := signExternal(t, key1, "k1", "https://idp.example.test", "agx-gateway")
	if _, err := trust.Verify(first, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	kid = "k2"
	current = key2
	second := signExternal(t, key2, "k2", "https://idp.example.test", "agx-gateway")
	got, err := trust.Verify(second, time.Now().UTC())
	if err != nil {
		t.Fatalf("rotated kid must verify: %v", err)
	}
	if got.UserID != "U1" || got.TenantID != "T1" {
		t.Fatalf("mapped=%+v", got)
	}
}

func TestExternalJWKSFetchHonorsEgressGuard(t *testing.T) {
	t.Setenv("GATEWAY_EGRESS_GUARD_MODE", "enforce")
	trust := NewExternalTrust([]ExternalIssuer{{
		Issuer: "https://idp.example.test", JWKSURL: "http://169.254.169.254/jwks.json", Audience: "agx-gateway", Algorithms: []string{"RS256"},
	}}, nil)
	token := signExternal(t, mustRSA(t), "k1", "https://idp.example.test", "agx-gateway")
	if _, err := trust.Verify(token, time.Now().UTC()); err == nil {
		t.Fatal("metadata JWKS URL must fail under egress enforce")
	}
}

func mustRSA(t *testing.T) *rsa.PrivateKey {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return key
}
