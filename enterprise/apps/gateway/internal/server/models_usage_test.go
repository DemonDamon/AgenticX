package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
	"github.com/agenticx/enterprise/gateway/internal/virtualmodel"
)

func TestListModelsRequiresAuth(t *testing.T) {
	s := modelsUsageTestServer(t, "")
	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	rec := httptest.NewRecorder()
	s.handleListModels(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestListModelsIncludesCapabilityFields(t *testing.T) {
	s := modelsUsageTestServer(t, `{
		"providers": [{
			"id": "acme",
			"displayName": "Acme",
			"baseUrl": "https://acme.example/v1",
			"apiKey": "sk",
			"enabled": true,
			"route": "third-party",
			"models": [{
				"name": "cap-model",
				"label": "Cap",
				"enabled": true,
				"contextWindow": 8192,
				"toolCalling": true
			}]
		}]
	}`)
	req := authorizedModelsRequest(t, "user-a", "tenant-1")
	rec := httptest.NewRecorder()
	s.handleListModels(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	item := findModelItem(t, rec.Body.Bytes(), "acme/cap-model")
	if item["contextWindow"] != float64(8192) {
		t.Fatalf("contextWindow=%v", item["contextWindow"])
	}
	if item["toolCalling"] != true {
		t.Fatalf("toolCalling=%v", item["toolCalling"])
	}
}

func TestListModelsPATAllowedModels(t *testing.T) {
	s := modelsUsageTestServer(t, `{
		"providers": [{
			"id": "acme",
			"displayName": "Acme",
			"baseUrl": "https://acme.example/v1",
			"apiKey": "sk",
			"enabled": true,
			"route": "third-party",
			"models": [
				{"name": "visible-a", "label": "A", "enabled": true},
				{"name": "hidden-b", "label": "B", "enabled": true}
			]
		}]
	}`)
	identity := requestIdentity{
		TenantID:           "tenant-1",
		UserID:             "user-a",
		AuthViaPAT:         true,
		APITokenID:         7,
		Scopes:             []string{"workspace:chat"},
		TokenAllowedModels: []string{"visible-a"},
	}
	items := s.modelsForIdentity(identity)
	ids := map[string]bool{}
	for _, item := range items {
		ids[item.ID] = true
	}
	if !ids["acme/visible-a"] {
		t.Fatalf("expected visible-a, got %v", ids)
	}
	if ids["acme/hidden-b"] {
		t.Fatalf("hidden-b must be filtered, got %v", ids)
	}
}

func TestListModelsIncludesVirtual(t *testing.T) {
	s := modelsUsageTestServer(t, `{
		"providers": [{
			"id": "acme",
			"displayName": "Acme",
			"baseUrl": "https://acme.example/v1",
			"apiKey": "sk",
			"enabled": true,
			"route": "third-party",
			"models": [{"name": "real-a", "label": "A", "enabled": true}]
		}]
	}`)
	s.virtualLoader.SetSnapshot([]virtualmodel.Model{{
		TenantID: "tenant-1", Name: "team-chat", DisplayName: "Team Chat", Enabled: true,
		Targets: []virtualmodel.Target{{Model: "real-a", Weight: 1}},
	}})
	req := authorizedModelsRequest(t, "user-a", "tenant-1")
	rec := httptest.NewRecorder()
	s.handleListModels(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	_ = findModelItem(t, rec.Body.Bytes(), "team-chat")
}

func TestUsagePATObserveAllowsWorkspaceChat(t *testing.T) {
	t.Setenv("GATEWAY_USAGE_SCOPE_MODE", "observe")
	s := modelsUsageTestServer(t, "")
	identity := requestIdentity{AuthViaPAT: true, APITokenID: 7, UserID: "user-a", TenantID: "tenant-1", Scopes: []string{"workspace:chat"}}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/v1/usage", nil)
	if !s.authorizeUsageRead(rec, req, identity) {
		t.Fatalf("observe must allow workspace:chat PAT, status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestUsagePATEnforceRequiresMeteringUsage(t *testing.T) {
	t.Setenv("GATEWAY_USAGE_SCOPE_MODE", "enforce")
	s := modelsUsageTestServer(t, "")
	req := httptest.NewRequest(http.MethodGet, "/v1/usage", nil)
	denied := requestIdentity{AuthViaPAT: true, APITokenID: 7, UserID: "user-a", TenantID: "tenant-1", Scopes: []string{"workspace:chat"}}
	rec := httptest.NewRecorder()
	if s.authorizeUsageRead(rec, req, denied) {
		t.Fatal("enforce must reject PAT without metering:usage")
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d", rec.Code)
	}
	allowed := requestIdentity{AuthViaPAT: true, APITokenID: 8, UserID: "user-a", TenantID: "tenant-1", Scopes: []string{"workspace:chat", "metering:usage"}}
	if !s.authorizeUsageRead(httptest.NewRecorder(), req, allowed) {
		t.Fatal("enforce must allow PAT with metering:usage")
	}
}

func TestUsageRejectsCrossSubject(t *testing.T) {
	s := modelsUsageTestServer(t, "")
	req := authorizedUsageRequest(t, "user-a", "tenant-1")
	q := req.URL.Query()
	q.Set("user_id", "user-b")
	req.URL.RawQuery = q.Encode()
	rec := httptest.NewRecorder()
	s.handleUsage(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestUsageAggregatesByModelAndAgent(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "usage.jsonl")
	lines := "" +
		`{"ID":"u1","TenantID":"tenant-1","UserID":"user-a","Model":"m1","TotalTokens":10,"InputTokens":6,"OutputTokens":4,"CostUSD":0.001,"BillingAgentID":"agent-1"}` + "\n" +
		`{"ID":"u2","TenantID":"tenant-1","UserID":"user-a","Model":"m2","TotalTokens":20,"InputTokens":12,"OutputTokens":8,"CostUSD":0.002,"BillingAgentID":"agent-2"}` + "\n" +
		`{"ID":"u3","TenantID":"tenant-1","UserID":"user-b","Model":"m1","TotalTokens":99,"InputTokens":99,"OutputTokens":0,"CostUSD":0.009,"BillingAgentID":"agent-9"}` + "\n"
	if err := os.WriteFile(logPath, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	s := modelsUsageTestServer(t, "")
	s.usageLogPath = logPath
	req := authorizedUsageRequest(t, "user-a", "tenant-1")
	rec := httptest.NewRecorder()
	s.handleUsage(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		ByModel []struct {
			Model       string  `json:"model"`
			TotalTokens int     `json:"total_tokens"`
			CostUSD     float64 `json:"cost_usd"`
		} `json:"by_model"`
		ByAgent []struct {
			AgentID     string `json:"agent_id"`
			TotalTokens int    `json:"total_tokens"`
		} `json:"by_agent"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.ByModel) != 2 {
		t.Fatalf("by_model=%+v", payload.ByModel)
	}
	if len(payload.ByAgent) != 2 {
		t.Fatalf("by_agent=%+v", payload.ByAgent)
	}
	for _, row := range payload.ByAgent {
		if row.AgentID == "agent-9" {
			t.Fatal("must not include another user's agent usage")
		}
	}
}

func modelsUsageTestServer(t *testing.T, providersJSON string) *Server {
	t.Helper()
	dir := t.TempDir()
	file := filepath.Join(dir, "providers.json")
	if providersJSON == "" {
		providersJSON = `{"providers":[]}`
	}
	if err := os.WriteFile(file, []byte(providersJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GATEWAY_ADMIN_PROVIDERS_FILE", file)
	t.Setenv("GATEWAY_REMOTE_PROVIDERS_URL", "")
	loader := runtimeconfig.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := loaderReload(loader); err != nil {
		t.Fatal(err)
	}
	return &Server{
		logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
		adminLoader:   loader,
		virtualLoader: virtualmodel.New(slog.New(slog.NewTextHandler(io.Discard, nil))),
		usageLogPath:  filepath.Join(dir, "usage.jsonl"),
	}
}

func loaderReload(loader *runtimeconfig.Loader) error {
	return loader.ReloadNow()
}

func authorizedModelsRequest(t *testing.T, userID, tenantID string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	req.Header.Set("Authorization", "Bearer "+signModelsJWT(t, userID, tenantID))
	return req
}

func authorizedUsageRequest(t *testing.T, userID, tenantID string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/v1/usage", nil)
	req.Header.Set("Authorization", "Bearer "+signModelsJWT(t, userID, tenantID))
	return req
}

func signModelsJWT(t *testing.T, userID, tenantID string) string {
	t.Helper()
	key := redTeamRSAKey(t)
	return signTestAccessJWT(t, key, accessClaims{
		UserID:   userID,
		TenantID: tenantID,
		Type:     "access",
		Scopes:   []string{"workspace:chat"},
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "agenticx-enterprise-web-portal",
			Audience:  jwt.ClaimStrings{"agenticx-web-users"},
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		},
	})
}

func findModelItem(t *testing.T, body []byte, id string) map[string]any {
	t.Helper()
	var payload struct {
		Object string           `json:"object"`
		Data   []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Object != "list" {
		t.Fatalf("object=%q", payload.Object)
	}
	for _, item := range payload.Data {
		if item["id"] == id {
			return item
		}
	}
	t.Fatalf("missing model %s in %s", id, string(body))
	return nil
}
