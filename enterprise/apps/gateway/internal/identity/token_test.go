package identity

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"testing"
	"time"
)

func testKeyPEM(t *testing.T) (string, *rsa.PrivateKey) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	return string(pemBytes), key
}

func sampleContext() Context {
	return Context{
		TenantID:         "T1",
		AuthSubject:      "SVC",
		UserID:           "U1",
		BillingAgentID:   "MAIN",
		ExecutingAgentID: "MAIN",
		AgentChain:       []string{"MAIN"},
		SessionID:        "S1",
		ThreadID:         "TH1",
		TraceID:          "TR1",
		TokenID:          "tok-1",
		AuthzVersion:     3,
	}
}

func TestVerifyRejectsExpiredToken(t *testing.T) {
	pemKey, _ := testKeyPEM(t)
	keys, err := LoadKeysFromPEM(pemKey, "kid-now", "", "")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	token, err := Issue(keys, sampleContext(), AudienceModel, time.Minute, now.Add(-2*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Verify(keys, token, AudienceModel, now); err == nil {
		t.Fatal("expired token must be rejected")
	}
}

func TestVerifyAcceptsPreviousKidDuringRotation(t *testing.T) {
	prevPEM, _ := testKeyPEM(t)
	currPEM, _ := testKeyPEM(t)
	prevKeys, err := LoadKeysFromPEM(prevPEM, "kid-prev", "", "")
	if err != nil {
		t.Fatal(err)
	}
	rotated, err := LoadKeysFromPEM(currPEM, "kid-now", prevPEM, "kid-prev")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	token, err := Issue(prevKeys, sampleContext(), AudienceModel, 5*time.Minute, now)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Verify(rotated, token, AudienceModel, now)
	if err != nil {
		t.Fatalf("previous kid token must verify during overlap: %v", err)
	}
	if got.SessionID != "S1" || got.ExecutingAgentID != "MAIN" {
		t.Fatalf("claims = %+v", got)
	}
}

func TestIssueAndVerifyRoundTrip(t *testing.T) {
	pemKey, _ := testKeyPEM(t)
	keys, err := LoadKeysFromPEM(pemKey, "kid-now", "", "")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	token, err := Issue(keys, sampleContext(), AudienceTool, 5*time.Minute, now)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Verify(keys, token, AudienceTool, now)
	if err != nil {
		t.Fatal(err)
	}
	if got.TenantID != "T1" || got.UserID != "U1" || got.AuthzVersion != 3 {
		t.Fatalf("got %+v", got)
	}
	if _, err := Verify(keys, token, AudienceModel, now); err == nil {
		t.Fatal("tool token must not verify as model audience")
	}
}

func TestVerifyAcceptsTokenWithoutChainBudgetClaims(t *testing.T) {
	pemKey, _ := testKeyPEM(t)
	keys, err := LoadKeysFromPEM(pemKey, "kid-now", "", "")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	token, err := Issue(keys, sampleContext(), AudienceModel, 5*time.Minute, now)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Verify(keys, token, AudienceModel, now)
	if err != nil {
		t.Fatal(err)
	}
	if got.ChainBudgetID != "" || got.ChainBudgetLimit != 0 {
		t.Fatalf("legacy token carried chain budget: %+v", got)
	}
}
