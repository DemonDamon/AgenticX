package server

import (
	"net/http"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/mcphost"
	"github.com/agenticx/enterprise/gateway/internal/openai"
)

func (s *Server) directoryOrDefault() *mcphost.Directory {
	if s.directory != nil {
		return s.directory
	}
	return mcphost.NewDirectory(s.database, mcphost.NewEntitlementChecker(s.database, s.logger))
}

func directoryIdentityFromRequest(r *http.Request) (mcphost.Identity, bool) {
	q := r.URL.Query()
	tenantID := strings.TrimSpace(q.Get("tenant_id"))
	userID := strings.TrimSpace(q.Get("user_id"))
	if tenantID == "" || userID == "" {
		return mcphost.Identity{}, false
	}
	return mcphost.Identity{
		TenantID:     tenantID,
		UserID:       userID,
		UserEmail:    strings.TrimSpace(q.Get("user_email")),
		DepartmentID: strings.TrimSpace(q.Get("department_id")),
		Scopes:       []string{"mcp:*"},
	}, true
}

func (s *Server) handleInternalDirectorySearch(w http.ResponseWriter, r *http.Request) {
	if !gatewayInternalAuthorized(r) {
		writeAPIError(w, openai.Unauthorized("unauthorized"))
		return
	}
	identity, ok := directoryIdentityFromRequest(r)
	if !ok {
		writeAPIError(w, openai.BadRequest("tenant_id and user_id required"))
		return
	}
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	items, err := s.directoryOrDefault().Search(r.Context(), identity, kind, query)
	if err != nil {
		writeAPIError(w, openai.BadRequest("invalid kind"))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"code": "00000", "message": "ok", "data": map[string]any{"items": items}})
}

func (s *Server) handleInternalDirectoryDetail(w http.ResponseWriter, r *http.Request) {
	if !gatewayInternalAuthorized(r) {
		writeAPIError(w, openai.Unauthorized("unauthorized"))
		return
	}
	identity, ok := directoryIdentityFromRequest(r)
	if !ok {
		writeAPIError(w, openai.BadRequest("tenant_id and user_id required"))
		return
	}
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	hit, err := s.directoryOrDefault().Detail(r.Context(), identity, kind, id)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"code": "40400", "message": "not found"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"code": "00000", "message": "ok", "data": map[string]any{"item": hit}})
}
