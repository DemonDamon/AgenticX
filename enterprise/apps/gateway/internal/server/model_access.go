package server

import (
	"net/http"

	"github.com/agenticx/enterprise/gateway/internal/modelaccess"
	"github.com/agenticx/enterprise/gateway/internal/openai"
)

// enforceModelAccess applies the PAT model allowlist for one request.
// It returns false when the request must stop (enforce mode denied it).
// JWT identities and unrestricted PATs always pass; off mode passes.
func (s *Server) enforceModelAccess(w http.ResponseWriter, identity requestIdentity, model string) bool {
	mode := modelaccess.ModeFromEnv()
	if mode == modelaccess.ModeOff {
		return true
	}
	if !identity.AuthViaPAT || len(identity.TokenAllowedModels) == 0 {
		return true
	}
	if modelaccess.Allowed(identity.TokenAllowedModels, model) {
		return true
	}
	if s.logger != nil {
		s.logger.Warn("model_access_denied", "token_id", identity.APITokenID, "model", model, "mode", string(mode))
	}
	if mode == modelaccess.ModeObserve {
		return true
	}
	writeAPIError(w, openai.Forbidden("model not allowed for this token"))
	return false
}
