package server

import (
	"net/http"

	"github.com/agenticx/enterprise/gateway/internal/modelaccess"
	"github.com/agenticx/enterprise/gateway/internal/modelvisibility"
	"github.com/agenticx/enterprise/gateway/internal/openai"
)

// enforceModelAccess applies the PAT model allowlist for one request.
// JWT identities use the visibility snapshot; PAT identities keep allowed_models.
func (s *Server) enforceModelAccess(w http.ResponseWriter, identity requestIdentity, model string) bool {
	if identity.AuthViaPAT {
		mode := modelaccess.ModeFromEnv()
		if mode == modelaccess.ModeOff {
			return true
		}
		if len(identity.TokenAllowedModels) == 0 {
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
	return s.enforceJWTModelVisibility(w, identity, model)
}

func (s *Server) enforceJWTModelVisibility(w http.ResponseWriter, identity requestIdentity, model string) bool {
	mode := modelvisibility.ModeFromEnv()
	if mode == modelvisibility.ModeOff {
		return true
	}
	if s.visibilityLoader == nil || !s.visibilityLoader.HasGood() {
		if s.logger != nil {
			s.logger.Warn("model_visibility_snapshot_missing", "mode", string(mode), "model", model)
		}
		if mode == modelvisibility.ModeEnforce {
			writeAPIError(w, openai.Forbidden("model not allowed"))
			return false
		}
		return true
	}
	allowed, restricted := s.visibilityLoader.AllowedModels(identity.TenantID, identity.UserID, identity.DepartmentID)
	if !restricted || modelvisibility.Visible(allowed, model) {
		return true
	}
	if s.logger != nil {
		s.logger.Warn("model_visibility_observe", "user_id", identity.UserID, "model", model, "mode", string(mode))
	}
	if mode == modelvisibility.ModeObserve {
		return true
	}
	writeAPIError(w, openai.Forbidden("model not allowed"))
	return false
}
