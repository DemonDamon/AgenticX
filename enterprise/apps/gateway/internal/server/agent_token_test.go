package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	gatewayauth "github.com/agenticx/enterprise/gateway/internal/auth"
	"github.com/agenticx/enterprise/gateway/internal/identity"
)

type fakeAgentLookup struct {
	sessions map[string]identity.SessionRecord
	users    map[string]identity.UserRecord
	agents   map[string]bool
	members  map[string][]string
	err      error
}

func (f *fakeAgentLookup) Session(_ context.Context, tenantID, sessionID string) (identity.SessionRecord, bool, error) {
	if f.err != nil {
		return identity.SessionRecord{}, false, f.err
	}
	row, ok := f.sessions[tenantID+"|"+sessionID]
	return row, ok, nil
}

func (f *fakeAgentLookup) User(_ context.Context, tenantID, userID string) (identity.UserRecord, bool, error) {
	if f.err != nil {
		return identity.UserRecord{}, false, f.err
	}
	row, ok := f.users[tenantID+"|"+userID]
	return row, ok, nil
}

func (f *fakeAgentLookup) AgentActive(_ context.Context, tenantID, agentID string) (bool, error) {
	if f.err != nil {
		return false, f.err
	}
	return f.agents[tenantID+"|"+agentID], nil
}

func (f *fakeAgentLookup) SessionMembers(_ context.Context, tenantID, sessionID string) ([]string, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.members[tenantID+"|"+sessionID], nil
}

func testAgentPEM(t *testing.T) string {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}))
}

func testAgentKeys(t *testing.T) *identity.KeySet {
	t.Helper()
	keys, err := identity.LoadKeysFromPEM(testAgentPEM(t), "kid-now", "", "")
	if err != nil {
		t.Fatal(err)
	}
	return keys
}

func defaultLookup() *fakeAgentLookup {
	return &fakeAgentLookup{
		sessions: map[string]identity.SessionRecord{
			"T1|S1": {BillingAgentID: "MAIN", CreatorUserID: "U1", Status: "idle"},
			"T2|S9": {BillingAgentID: "MAIN", CreatorUserID: "U9", Status: "idle"},
			"T1|SA": {BillingAgentID: "MAIN", CreatorUserID: "U1", Status: "archived", Archived: true},
		},
		users: map[string]identity.UserRecord{
			"T1|U1": {Status: "active", AuthzVersion: 3, DeptID: "D1"},
			"T1|UD": {Status: "disabled", AuthzVersion: 1},
			"T2|U9": {Status: "active", AuthzVersion: 1},
		},
		agents: map[string]bool{"T1|MAIN": true, "T1|MEM": true, "T2|MAIN": true},
		members: map[string][]string{
			"T1|S1": {"MEM"},
		},
	}
}

func testAgentServer(t *testing.T, lookup identity.Lookup) *Server {
	t.Helper()
	return &Server{
		agentKeys:   testAgentKeys(t),
		agentLookup: lookup,
		agentTokenPAT: func(_ context.Context, token string) (gatewayauth.PATIdentity, error) {
			if token != "agx-pat-runtime" {
				return gatewayauth.PATIdentity{}, errString("auth:pat:invalid")
			}
			return gatewayauth.PATIdentity{APITokenID: 9001, TenantID: "T1", UserID: "SVC", Scopes: []string{"workspace:chat"}}, nil
		},
	}
}

type errString string

func (e errString) Error() string { return string(e) }

func exchangeRequest(t *testing.T, srv *Server, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/internal/agent-token", bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer agx-pat-runtime")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.handleAgentTokenExchange(rec, req)
	return rec
}

func decodeExchange(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v", rec.Body.String(), err)
	}
	return out
}

func TestAgentTokenExchangeIssuesK1Claims(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	out := decodeExchange(t, rec)
	token, _ := out["token"].(string)
	if token == "" {
		t.Fatalf("missing token: %v", out)
	}
	claims, err := identity.Verify(srv.agentKeys, token, identity.AudienceModel, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if claims.TenantID != "T1" || claims.UserID != "U1" || claims.BillingAgentID != "MAIN" || claims.ExecutingAgentID != "MAIN" {
		t.Fatalf("claims=%+v", claims)
	}
	if claims.SessionID != "S1" || claims.TokenID == "" || claims.AuthSubject != "SVC" {
		t.Fatalf("claims=%+v", claims)
	}
	if len(claims.AgentChain) != 1 || claims.AgentChain[0] != "MAIN" {
		t.Fatalf("chain=%v", claims.AgentChain)
	}
	if claims.AuthzVersion != 3 {
		t.Fatalf("azv=%d", claims.AuthzVersion)
	}
}

func TestAgentTokenIgnoresClientAttributionHeaders(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	token, _ := decodeExchange(t, rec)["token"].(string)
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-AgenticX-Session-Id", "SPOOF")
	req.Header.Set("X-Agenticx-Agent-Id", "SPOOF-AGENT")
	got, err := srv.identityFromRequest(req)
	if err != nil {
		t.Fatal(err)
	}
	if got.SessionID != "S1" || got.AgentID != "MAIN" || got.BusinessUserID != "U1" || got.BillingAgentID != "MAIN" {
		t.Fatalf("identity=%+v", got)
	}
	if !got.AuthViaAgentToken {
		t.Fatal("expected agent token identity")
	}
}

func TestAgentTokenRejectsCrossAudienceReplay(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	token, _ := decodeExchange(t, rec)["token"].(string)
	req := httptest.NewRequest(http.MethodGet, "/mcp/registry", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	if _, err := srv.identityFromRequest(req); err == nil {
		t.Fatal("model audience token must be rejected on tool entry")
	}
}

func TestAgentTokenDelegationAppendsChain(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	parentRec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	parent, _ := decodeExchange(t, parentRec)["token"].(string)
	rec := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "MEM", "audience": "model", "parent_token": parent,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	token, _ := decodeExchange(t, rec)["token"].(string)
	claims, err := identity.Verify(srv.agentKeys, token, identity.AudienceModel, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if len(claims.AgentChain) != 2 || claims.AgentChain[0] != "MAIN" || claims.AgentChain[1] != "MEM" {
		t.Fatalf("chain=%v", claims.AgentChain)
	}
	if claims.ExecutingAgentID != "MEM" || claims.BillingAgentID != "MAIN" {
		t.Fatalf("claims=%+v", claims)
	}
}

func TestAgentTokenRejectsForgedChain(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MEM", "audience": "model"})
	if rec.Code == http.StatusOK {
		t.Fatalf("forged first-hop member must be rejected: %s", rec.Body.String())
	}
}

func TestAgentTokenRejectsChainLongerThanFive(t *testing.T) {
	lookup := defaultLookup()
	lookup.members["T1|S1"] = []string{"A2", "A3", "A4", "A5", "A6"}
	for _, id := range []string{"A2", "A3", "A4", "A5", "A6"} {
		lookup.agents["T1|"+id] = true
	}
	srv := testAgentServer(t, lookup)
	token := ""
	chainAgents := []string{"MAIN", "A2", "A3", "A4", "A5"}
	for i, agentID := range chainAgents {
		body := map[string]any{"session_id": "S1", "agent_id": agentID, "audience": "model"}
		if i > 0 {
			body["parent_token"] = token
		}
		rec := exchangeRequest(t, srv, body)
		if rec.Code != http.StatusOK {
			t.Fatalf("hop %d status=%d body=%s", i+1, rec.Code, rec.Body.String())
		}
		token, _ = decodeExchange(t, rec)["token"].(string)
	}
	rec := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "A6", "audience": "model", "parent_token": token,
	})
	if rec.Code == http.StatusOK {
		t.Fatal("sixth hop must be rejected")
	}
}

func TestAgentTokenRejectsUnregisteredAgent(t *testing.T) {
	lookup := defaultLookup()
	lookup.members["T1|S1"] = []string{"GHOST"}
	srv := testAgentServer(t, lookup)
	parentRec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	parent, _ := decodeExchange(t, parentRec)["token"].(string)
	rec := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "GHOST", "audience": "model", "parent_token": parent,
	})
	if rec.Code == http.StatusOK {
		t.Fatal("unregistered agent must be rejected")
	}
}

func TestAgentTokenRejectsArchivedSession(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "SA", "agent_id": "MAIN", "audience": "model"})
	if rec.Code == http.StatusOK {
		t.Fatal("archived session must be rejected")
	}
}

func TestAgentTokenRejectsDisabledUser(t *testing.T) {
	lookup := defaultLookup()
	lookup.sessions["T1|SD"] = identity.SessionRecord{BillingAgentID: "MAIN", CreatorUserID: "UD", Status: "idle"}
	srv := testAgentServer(t, lookup)
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "SD", "agent_id": "MAIN", "audience": "model"})
	if rec.Code == http.StatusOK {
		t.Fatal("disabled user must be rejected")
	}
}

func TestAgentTokenRejectsStaleAuthzVersion(t *testing.T) {
	lookup := defaultLookup()
	srv := testAgentServer(t, lookup)
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	token, _ := decodeExchange(t, rec)["token"].(string)
	user := lookup.users["T1|U1"]
	user.AuthzVersion = 4
	lookup.users["T1|U1"] = user
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	if _, err := srv.identityFromRequest(req); err == nil {
		t.Fatal("stale authz version must be rejected")
	}
}

func TestAgentTokenDisabledKeepsPATPath(t *testing.T) {
	srv := &Server{
		agentTokenPAT: func(_ context.Context, token string) (gatewayauth.PATIdentity, error) {
			return gatewayauth.PATIdentity{APITokenID: 7, TenantID: "T1", UserID: "SVC", Scopes: []string{"workspace:chat"}}, nil
		},
		patVerifier: gatewayauth.NewPATVerifier(nil),
	}
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req.Header.Set("Authorization", "Bearer agx-pat-runtime")
	// Without signing keys the PAT branch still runs; nil DB yields the existing PAT error, not an agent-token error.
	_, err := srv.identityFromRequest(req)
	if err == nil {
		t.Fatal("expected PAT verifier path")
	}
	if got := err.Error(); got != "auth:pat:database_unavailable" {
		t.Fatalf("err=%v", err)
	}
}

func TestAgentTokenRejectsCrossTenantSession(t *testing.T) {
	srv := testAgentServer(t, defaultLookup())
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S9", "agent_id": "MAIN", "audience": "model"})
	if rec.Code == http.StatusOK {
		t.Fatal("cross-tenant session must be rejected")
	}
}
