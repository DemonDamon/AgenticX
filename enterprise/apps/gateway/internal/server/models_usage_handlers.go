package server

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/metering"
	"github.com/agenticx/enterprise/gateway/internal/modelaccess"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
)

type listedModel struct {
	ID                     string   `json:"id"`
	Object                 string   `json:"object"`
	Created                int64    `json:"created"`
	OwnedBy                string   `json:"owned_by"`
	InputModalities        []string `json:"inputModalities,omitempty"`
	OutputModalities       []string `json:"outputModalities,omitempty"`
	ContextWindow          *int     `json:"contextWindow,omitempty"`
	MaxOutputTokens        *int     `json:"maxOutputTokens,omitempty"`
	ToolCalling            *bool    `json:"toolCalling,omitempty"`
	Thinking               *bool    `json:"thinking,omitempty"`
	StructuredOutput       *bool    `json:"structuredOutput,omitempty"`
	Region                 string   `json:"region,omitempty"`
	AllowedClassifications []string `json:"allowedClassifications,omitempty"`
	BillingMultiplier      *float64 `json:"billingMultiplier,omitempty"`
}

func (s *Server) handleListModels(w http.ResponseWriter, r *http.Request) {
	identity, err := s.identityFromRequest(r)
	if err != nil {
		writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		return
	}
	if !s.hasEffectiveScope(r, identity, "workspace:chat") {
		writeAPIError(w, openai.Forbidden("missing workspace:chat scope"))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"object": "list",
		"data":   s.modelsForIdentity(identity),
	})
}

func (s *Server) modelsForIdentity(identity requestIdentity) []listedModel {
	out := make([]listedModel, 0)
	if s.adminLoader != nil {
		for _, provider := range s.adminLoader.Providers() {
			if !provider.Enabled {
				continue
			}
			for _, model := range provider.Models {
				if !model.Enabled {
					continue
				}
				id := provider.ID + "/" + model.Name
				if !modelVisibleToIdentity(identity, id, model.Name) {
					continue
				}
				out = append(out, listedModelFromProvider(id, provider.ID, model))
			}
		}
	}
	if s.virtualLoader != nil {
		for _, vm := range s.virtualLoader.ListEnabled(identity.TenantID) {
			if !modelVisibleToIdentity(identity, vm.Name, vm.Name) {
				continue
			}
			out = append(out, listedModel{
				ID:      vm.Name,
				Object:  "model",
				OwnedBy: "virtual",
			})
		}
	}
	return out
}

func listedModelFromProvider(id, ownedBy string, model runtimeconfig.ProviderModel) listedModel {
	return listedModel{
		ID:                     id,
		Object:                 "model",
		OwnedBy:                ownedBy,
		InputModalities:        model.InputModalities,
		OutputModalities:       model.OutputModalities,
		ContextWindow:          model.ContextWindow,
		MaxOutputTokens:        model.MaxOutputTokens,
		ToolCalling:            model.ToolCalling,
		Thinking:               model.Thinking,
		StructuredOutput:       model.StructuredOutput,
		Region:                 model.Region,
		AllowedClassifications: model.AllowedClassifications,
		BillingMultiplier:      model.BillingMultiplier,
	}
}

func modelVisibleToIdentity(identity requestIdentity, ids ...string) bool {
	if !identity.AuthViaPAT || len(identity.TokenAllowedModels) == 0 {
		return true
	}
	for _, id := range ids {
		if modelaccess.Allowed(identity.TokenAllowedModels, id) {
			return true
		}
	}
	return false
}

func (s *Server) handleUsage(w http.ResponseWriter, r *http.Request) {
	identity, err := s.identityFromRequest(r)
	if err != nil {
		writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		return
	}
	if !s.hasEffectiveScope(r, identity, "workspace:chat") {
		writeAPIError(w, openai.Forbidden("missing workspace:chat scope"))
		return
	}
	if other := strings.TrimSpace(r.URL.Query().Get("user_id")); other != "" && other != identity.UserID {
		writeAPIError(w, openai.Forbidden("usage is limited to the calling credential"))
		return
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("api_token_id")); raw != "" {
		if !identity.AuthViaPAT || raw != strconv.FormatInt(identity.APITokenID, 10) {
			writeAPIError(w, openai.Forbidden("usage is limited to the calling credential"))
			return
		}
	}
	summary, err := metering.QueryUsage(r.Context(), metering.UsageStore{
		DB:       s.database,
		FilePath: s.usageLogPath,
	}, metering.UsageFilter{
		TenantID:   identity.TenantID,
		UserID:     identity.UserID,
		APITokenID: identity.APITokenID,
		AuthViaPAT: identity.AuthViaPAT,
	})
	if err != nil {
		writeAPIError(w, openai.APIError{Code: "50301", Message: "usage store unavailable", HTTPStatus: http.StatusServiceUnavailable})
		return
	}
	writeJSON(w, http.StatusOK, summary)
}
