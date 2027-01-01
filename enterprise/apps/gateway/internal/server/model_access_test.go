package server

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/modelvisibility"
)

func modelAccessServer() *Server {
	return &Server{logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
}

func TestEnforceModelAccessRejectsOutsidePATScope(t *testing.T) {
	t.Setenv("GATEWAY_MODEL_ACCESS_MODE", "enforce")
	s := modelAccessServer()
	identity := requestIdentity{
		AuthViaPAT:         true,
		APITokenID:         7,
		TokenAllowedModels: []string{"allowed-model"},
	}
	rec := httptest.NewRecorder()
	if s.enforceModelAccess(rec, identity, "other-model") {
		t.Fatal("expected denial in enforce mode")
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
	rec2 := httptest.NewRecorder()
	if !s.enforceModelAccess(rec2, identity, "allowed-model") {
		t.Fatal("expected allowance for listed model")
	}
}

func TestEnforceModelAccessObserveAllows(t *testing.T) {
	t.Setenv("GATEWAY_MODEL_ACCESS_MODE", "observe")
	s := modelAccessServer()
	identity := requestIdentity{
		AuthViaPAT:         true,
		APITokenID:         7,
		TokenAllowedModels: []string{"allowed-model"},
	}
	rec := httptest.NewRecorder()
	if !s.enforceModelAccess(rec, identity, "other-model") {
		t.Fatal("expected allowance in observe mode")
	}
	if rec.Code == http.StatusForbidden {
		t.Fatal("observe mode must not reject")
	}
}

func TestEnforceModelAccessSkipsJWTAndUnrestricted(t *testing.T) {
	t.Setenv("GATEWAY_MODEL_ACCESS_MODE", "enforce")
	t.Setenv("GATEWAY_JWT_MODEL_VISIBILITY_MODE", "off")
	s := modelAccessServer()
	jwtIdentity := requestIdentity{TokenAllowedModels: []string{"allowed-model"}}
	if !s.enforceModelAccess(httptest.NewRecorder(), jwtIdentity, "other-model") {
		t.Fatal("JWT identity must pass when visibility mode is off")
	}
	unrestricted := requestIdentity{AuthViaPAT: true, APITokenID: 7}
	if !s.enforceModelAccess(httptest.NewRecorder(), unrestricted, "other-model") {
		t.Fatal("PAT without allowlist must pass")
	}
}

func visibilityServer(models []string) *Server {
	loader := modelvisibility.NewLoader(nil)
	loader.SetSnapshot(modelvisibility.Snapshot{
		Version:  "v1",
		TenantID: "T1",
		Users: map[string]modelvisibility.UserModels{
			"U1": {DeptID: "D1", Models: models},
		},
	})
	s := modelAccessServer()
	s.visibilityLoader = loader
	return s
}

func TestJWTVisibilityObserveAllowsHidden(t *testing.T) {
	t.Setenv("GATEWAY_JWT_MODEL_VISIBILITY_MODE", "observe")
	s := visibilityServer([]string{"acme/visible"})
	identity := requestIdentity{TenantID: "T1", UserID: "U1", DepartmentID: "D1"}
	if !s.enforceModelAccess(httptest.NewRecorder(), identity, "acme/hidden") {
		t.Fatal("observe must allow hidden JWT model")
	}
}

func TestJWTVisibilityEnforceDeniesHidden(t *testing.T) {
	t.Setenv("GATEWAY_JWT_MODEL_VISIBILITY_MODE", "enforce")
	s := visibilityServer([]string{"acme/visible"})
	identity := requestIdentity{TenantID: "T1", UserID: "U1", DepartmentID: "D1"}
	rec := httptest.NewRecorder()
	if s.enforceModelAccess(rec, identity, "acme/hidden") {
		t.Fatal("enforce must deny hidden JWT model")
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d", rec.Code)
	}
}

func TestJWTVisibilityNeverLoaded(t *testing.T) {
	identity := requestIdentity{TenantID: "T1", UserID: "U1"}
	t.Setenv("GATEWAY_JWT_MODEL_VISIBILITY_MODE", "enforce")
	s := modelAccessServer()
	s.visibilityLoader = modelvisibility.NewLoader(nil)
	rec := httptest.NewRecorder()
	if s.enforceModelAccess(rec, identity, "acme/hidden") {
		t.Fatal("never loaded + enforce must deny")
	}
	t.Setenv("GATEWAY_JWT_MODEL_VISIBILITY_MODE", "observe")
	if !s.enforceModelAccess(httptest.NewRecorder(), identity, "acme/hidden") {
		t.Fatal("never loaded + observe must allow")
	}
}
