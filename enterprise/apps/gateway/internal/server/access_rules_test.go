package server

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/authz"
)

func accessRulesServer(rules []authz.Rule, loaded bool) *Server {
	loader := authz.NewLoader(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if loaded {
		loader.SetSnapshot(rules)
	}
	return &Server{
		logger:       slog.New(slog.NewTextHandler(io.Discard, nil)),
		accessLoader: loader,
		accessKeys: func(context.Context, requestIdentity) ([]string, error) {
			return []string{"all", "U1"}, nil
		},
	}
}

func denyAllModelRules() []authz.Rule {
	return []authz.Rule{{
		ID: "R-deny", TenantID: "T1", SubjectKind: "all", SubjectValue: "all",
		ResourceType: "model", ResourceValue: "gpt-x", Effect: "deny",
	}}
}

func TestAccessRulesObserveAllows(t *testing.T) {
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "observe")
	s := accessRulesServer(denyAllModelRules(), true)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	if !s.enforceAccessRules(rec, req, requestIdentity{TenantID: "T1", UserID: "U1"}, "model", "gpt-x") {
		t.Fatal("observe must allow")
	}
}

func TestAccessRulesEnforceDeniesModel(t *testing.T) {
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "enforce")
	s := accessRulesServer(denyAllModelRules(), true)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	if s.enforceAccessRules(rec, req, requestIdentity{TenantID: "T1", UserID: "U1"}, "model", "gpt-x") {
		t.Fatal("enforce must deny")
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestAccessRulesOffSkipsEval(t *testing.T) {
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "off")
	s := accessRulesServer(denyAllModelRules(), true)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	if !s.enforceAccessRules(rec, req, requestIdentity{TenantID: "T1", UserID: "U1"}, "model", "gpt-x") {
		t.Fatal("off must skip")
	}
}

func TestAccessRulesNeverLoadedEnforceDenies(t *testing.T) {
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "enforce")
	s := accessRulesServer(nil, false)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	if s.enforceAccessRules(rec, req, requestIdentity{TenantID: "T1", UserID: "U1"}, "model", "gpt-x") {
		t.Fatal("never loaded + enforce must deny")
	}
}

func TestAccessRulesCannotWidenPATAllowList(t *testing.T) {
	t.Setenv("GATEWAY_MODEL_ACCESS_MODE", "enforce")
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "enforce")
	s := accessRulesServer([]authz.Rule{{
		ID: "R-allow", TenantID: "T1", SubjectKind: "all", SubjectValue: "all",
		ResourceType: "model", ResourceValue: "other-model", Effect: "allow",
	}}, true)
	identity := requestIdentity{
		TenantID: "T1", UserID: "U1", AuthViaPAT: true, APITokenID: 7,
		TokenAllowedModels: []string{"allowed-model"},
	}
	rec := httptest.NewRecorder()
	if s.enforceModelAccess(rec, identity, "other-model") {
		t.Fatal("PAT allow list must still deny other-model")
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d", rec.Code)
	}
}
