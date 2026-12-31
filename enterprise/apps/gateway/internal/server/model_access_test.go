package server

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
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
	s := modelAccessServer()
	jwtIdentity := requestIdentity{TokenAllowedModels: []string{"allowed-model"}}
	if !s.enforceModelAccess(httptest.NewRecorder(), jwtIdentity, "other-model") {
		t.Fatal("JWT identity must pass (no PAT allowlist)")
	}
	unrestricted := requestIdentity{AuthViaPAT: true, APITokenID: 7}
	if !s.enforceModelAccess(httptest.NewRecorder(), unrestricted, "other-model") {
		t.Fatal("PAT without allowlist must pass")
	}
}
