package server

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/a2a"
	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/egress"
	"github.com/agenticx/enterprise/gateway/internal/metering"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/go-chi/chi/v5"
)

func a2aProxyEnabled() bool {
	return !strings.EqualFold(strings.TrimSpace(os.Getenv("GATEWAY_A2A_PROXY")), "off")
}

func (s *Server) registerA2ARoutes(r chi.Router) {
	r.Get("/.well-known/agent-card.json", s.handleA2AGatewayCard)
	r.Get("/a2a/{slug}/.well-known/agent-card.json", s.handleA2AAgentCard)
	r.Post("/a2a", s.handleA2AGatewayRPC)
	r.Post("/a2a/{slug}", s.handleA2AAgentRPC)
}

func (s *Server) a2aRegistryOrDefault() a2a.Registry {
	if s != nil && s.a2aRegistry != nil {
		return s.a2aRegistry
	}
	if s != nil && s.database != nil {
		return a2a.SQLRegistry{DB: s.database}
	}
	return a2a.MemoryRegistry{}
}

func (s *Server) a2aStoreOrDefault() *a2a.FileStore {
	if s != nil && s.a2aStore != nil {
		return s.a2aStore
	}
	path := strings.TrimSpace(os.Getenv("GATEWAY_A2A_TASK_STORE"))
	if path == "" {
		path = "./.runtime/a2a-tasks.jsonl"
	}
	store := a2a.NewFileStore(path)
	if s != nil {
		s.a2aStore = store
	}
	return store
}

func (s *Server) a2aPublicBase(r *http.Request) string {
	return externalGatewayBase(r)
}

func a2aTenantID(r *http.Request, identity requestIdentity) string {
	if strings.TrimSpace(identity.TenantID) != "" {
		return identity.TenantID
	}
	if q := strings.TrimSpace(r.URL.Query().Get("tenant_id")); q != "" {
		return q
	}
	return strings.TrimSpace(os.Getenv("GATEWAY_A2A_DEFAULT_TENANT"))
}

func writeA2ARPC(w http.ResponseWriter, resp a2a.Response) {
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleA2AGatewayCard(w http.ResponseWriter, r *http.Request) {
	if !a2aProxyEnabled() {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "a2a_proxy_disabled"})
		return
	}
	writeJSON(w, http.StatusOK, a2a.SanitizeCard(a2a.BuildGatewayCard(s.a2aPublicBase(r))))
}

func (s *Server) handleA2AAgentCard(w http.ResponseWriter, r *http.Request) {
	if !a2aProxyEnabled() {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "a2a_proxy_disabled"})
		return
	}
	slug := chi.URLParam(r, "slug")
	tenantID := a2aTenantID(r, requestIdentity{})
	agent, ok := s.lookupPublishedAgent(r, tenantID, slug)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	writeJSON(w, http.StatusOK, a2a.SanitizeCard(a2a.BuildPublicCard(s.a2aPublicBase(r), agent)))
}

func (s *Server) lookupPublishedAgent(r *http.Request, tenantID, slug string) (a2a.AgentRecord, bool) {
	if tenantID == "" || slug == "" {
		return a2a.AgentRecord{}, false
	}
	agent, found, err := s.a2aRegistryOrDefault().LookupBySlug(r.Context(), tenantID, slug)
	if err != nil || !found {
		return a2a.AgentRecord{}, false
	}
	if agent.Status != "active" || agent.Lifecycle != "published" {
		return a2a.AgentRecord{}, false
	}
	return agent, true
}

func (s *Server) handleA2AGatewayRPC(w http.ResponseWriter, r *http.Request) {
	s.handleA2ARPC(w, r, "")
}

func (s *Server) handleA2AAgentRPC(w http.ResponseWriter, r *http.Request) {
	s.handleA2ARPC(w, r, chi.URLParam(r, "slug"))
}

func (s *Server) handleA2ARPC(w http.ResponseWriter, r *http.Request, slug string) {
	if !a2aProxyEnabled() {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "a2a_proxy_disabled"})
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		writeA2ARPC(w, a2a.ErrorResponse(nil, a2a.CodeParseError, "Invalid JSON payload", "JSON_PARSE"))
		return
	}
	var rpc a2a.Request
	_ = json.Unmarshal(body, &rpc)

	if _, ok := a2a.CheckVersion(r.Header.Get("A2A-Version"), r.URL.Query().Get("A2A-Version")); !ok {
		writeA2ARPC(w, a2a.VersionError(rpc.ID))
		return
	}

	identity, err := s.identityFromRequest(r)
	if err != nil {
		writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		return
	}
	identity, err = s.applyConsumerAttribution(r.Context(), identity)
	if err != nil {
		if writeConsumerAttributionError(w, err) {
			return
		}
		writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		return
	}
	if !identity.AuthViaPAT {
		writeAPIError(w, openai.Forbidden("a2a requires api token"))
		return
	}

	needWrite := rpc.Method == "SendMessage" || rpc.Method == "SendStreamingMessage" || rpc.Method == "CancelTask"
	scope := "ma:sessions:read"
	if needWrite {
		scope = "ma:sessions:write"
	}
	if !s.hasEffectiveScope(r, identity, "ma:admin") && !s.hasEffectiveScope(r, identity, scope) {
		writeAPIError(w, openai.Forbidden("missing "+scope+" scope"))
		return
	}

	if slug == "" {
		if rpc.Method != "GetExtendedAgentCard" {
			writeA2ARPC(w, a2a.ErrorResponse(rpc.ID, a2a.CodeMethodNotFound, "Method not found", "METHOD_NOT_FOUND"))
			return
		}
		writeA2ARPC(w, a2a.ResultResponse(rpc.ID, a2a.SanitizeCard(a2a.BuildGatewayCard(s.a2aPublicBase(r)))))
		return
	}

	agent, ok := s.lookupPublishedAgent(r, identity.TenantID, slug)
	if !ok {
		writeA2ARPC(w, a2a.TaskNotFound(rpc.ID))
		return
	}
	if !s.enforceAccessRules(w, r, identity, "agent", agent.ID) {
		return
	}

	if rpc.Method == "GetExtendedAgentCard" {
		writeA2ARPC(w, a2a.ResultResponse(rpc.ID, a2a.BuildExtendedCard(s.a2aPublicBase(r), agent)))
		s.auditA2A(identity, agent, rpc.Method, "")
		return
	}

	if inbound := a2aInboundText(rpc); inbound != "" && s.policy != nil {
		result := s.evaluatePolicy(inbound, makeEvalContext(identity, "request"))
		if result.Blocked {
			writeA2ARPC(w, a2a.ErrorResponse(rpc.ID, a2a.CodeUnsupportedOperation, "content blocked", "UNSUPPORTED_OPERATION"))
			return
		}
	}

	if s.quotaTracker != nil {
		check := s.quotaTracker.CheckMAProxyLimits(r.Context(), identity.TenantID, identity.UserID, identity.DepartmentID, agent.ID)
		if !check.Allowed {
			s.writeQuotaError(w, check)
			return
		}
		defer func() {
			_ = s.quotaTracker.FinishReservation(check.Reservation, 0, 0)
			s.quotaTracker.ReleaseReservation(check.Reservation)
		}()
	}

	if rpc.Method == "ListTasks" {
		s.handleA2AListTasks(w, identity, agent, rpc)
		return
	}

	if taskID := a2aTaskID(rpc); taskID != "" && rpc.Method != "SendMessage" && rpc.Method != "SendStreamingMessage" {
		if !s.a2aOwnsTask(identity, agent.ID, taskID) {
			writeA2ARPC(w, a2a.TaskNotFound(rpc.ID))
			return
		}
	}

	stream := rpc.Method == "SendStreamingMessage" || rpc.Method == "SubscribeToTask"
	if agent.Origin == "external" {
		s.forwardA2AExternal(w, r, identity, agent, body, rpc, stream)
		return
	}
	s.forwardA2AHosted(w, r, identity, agent, body, rpc, stream)
}

func (s *Server) handleA2AListTasks(w http.ResponseWriter, identity requestIdentity, agent a2a.AgentRecord, rpc a2a.Request) {
	bindings := s.a2aStoreOrDefault().List(identity.TenantID, a2aUserID(identity), agent.ID)
	tasks := make([]map[string]any, 0, len(bindings))
	for _, b := range bindings {
		tasks = append(tasks, map[string]any{
			"id":        b.TaskID,
			"contextId": b.TaskID,
			"status":    map[string]any{"state": "TASK_STATE_WORKING"},
		})
	}
	writeA2ARPC(w, a2a.ResultResponse(rpc.ID, map[string]any{"tasks": tasks, "nextPageToken": ""}))
}

func a2aUserID(identity requestIdentity) string {
	if strings.TrimSpace(identity.BusinessUserID) != "" {
		return identity.BusinessUserID
	}
	return identity.UserID
}

func (s *Server) a2aOwnsTask(identity requestIdentity, agentID, taskID string) bool {
	b, ok := s.a2aStoreOrDefault().Get(taskID)
	if !ok {
		return false
	}
	return b.TenantID == identity.TenantID && b.UserID == a2aUserID(identity) && b.AgentID == agentID
}

func a2aTaskID(rpc a2a.Request) string {
	if len(rpc.Params) == 0 {
		return ""
	}
	var params map[string]any
	if json.Unmarshal(rpc.Params, &params) != nil {
		return ""
	}
	if id, _ := params["id"].(string); id != "" {
		return id
	}
	if msg, _ := params["message"].(map[string]any); msg != nil {
		if id, _ := msg["taskId"].(string); id != "" {
			return id
		}
	}
	return ""
}

func a2aInboundText(rpc a2a.Request) string {
	if rpc.Method != "SendMessage" && rpc.Method != "SendStreamingMessage" {
		return ""
	}
	var params map[string]any
	if json.Unmarshal(rpc.Params, &params) != nil {
		return ""
	}
	msg, _ := params["message"].(map[string]any)
	if msg == nil {
		return ""
	}
	parts, _ := msg["parts"].([]any)
	var b strings.Builder
	for _, part := range parts {
		item, _ := part.(map[string]any)
		if item == nil {
			continue
		}
		if text, _ := item["text"].(string); text != "" {
			b.WriteString(text)
		}
	}
	return b.String()
}

func (s *Server) forwardA2AHosted(w http.ResponseWriter, r *http.Request, identity requestIdentity, agent a2a.AgentRecord, body []byte, rpc a2a.Request, stream bool) {
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("GATEWAY_MA_RUNTIME_URL")), "/")
	if base == "" {
		writeA2ARPC(w, a2a.ErrorResponse(rpc.ID, a2a.CodeInternal, "runtime unavailable", "INTERNAL"))
		return
	}
	token := bearerToken(r.Header.Get("authorization"))
	fwd := a2a.ForwardRequest{
		URL:            base + "/internal/a2a/v1",
		Body:           body,
		InjectedBearer: token,
		Version:        "1.0",
		LastEventID:    r.Header.Get("Last-Event-ID"),
	}
	client := &http.Client{Timeout: 0}
	s.forwardA2AUpstream(w, r, identity, agent, rpc, stream, client, fwd, true)
}

func (s *Server) forwardA2AExternal(w http.ResponseWriter, r *http.Request, identity requestIdentity, agent a2a.AgentRecord, body []byte, rpc a2a.Request, stream bool) {
	url := a2a.JSONRPCURL(agent)
	if url == "" {
		writeA2ARPC(w, a2a.ErrorResponse(rpc.ID, a2a.CodeUnsupportedOperation, "no JSON-RPC interface", "UNSUPPORTED_OPERATION"))
		return
	}
	injected := ""
	if agent.Metadata != nil {
		if v, _ := agent.Metadata["credentialBearer"].(string); strings.TrimSpace(v) != "" {
			injected = strings.TrimSpace(v)
		}
	}
	fwd := a2a.ForwardRequest{
		URL:            url,
		Body:           rewriteExternalTaskID(s, body, rpc),
		InjectedBearer: injected,
		Version:        "1.0",
		LastEventID:    r.Header.Get("Last-Event-ID"),
	}
	client := egress.NewHTTPClient(&http.Client{Timeout: 0}, egress.ModeFromEnv(), egress.AllowlistFromEnv(), nil)
	s.forwardA2AUpstream(w, r, identity, agent, rpc, stream, client, fwd, false)
}

func rewriteExternalTaskID(s *Server, body []byte, rpc a2a.Request) []byte {
	taskID := a2aTaskID(rpc)
	if taskID == "" {
		return body
	}
	b, ok := s.a2aStoreOrDefault().Get(taskID)
	if !ok || b.UpstreamTaskID == "" {
		return body
	}
	var payload map[string]any
	if json.Unmarshal(body, &payload) != nil {
		return body
	}
	params, _ := payload["params"].(map[string]any)
	if params == nil {
		return body
	}
	if _, has := params["id"]; has {
		params["id"] = b.UpstreamTaskID
	}
	if msg, _ := params["message"].(map[string]any); msg != nil {
		if _, has := msg["taskId"]; has {
			msg["taskId"] = b.UpstreamTaskID
		}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return body
	}
	return raw
}

func (s *Server) forwardA2AUpstream(w http.ResponseWriter, r *http.Request, identity requestIdentity, agent a2a.AgentRecord, rpc a2a.Request, stream bool, client *http.Client, fwd a2a.ForwardRequest, hosted bool) {
	if stream {
		if err := a2a.StreamJSONRPC(r.Context(), client, fwd, w); err != nil && r.Context().Err() == nil {
			return
		}
		s.auditA2A(identity, agent, rpc.Method, a2aTaskID(rpc))
		s.meterA2A(identity, agent)
		return
	}
	result, err := a2a.ForwardJSONRPC(r.Context(), client, fwd)
	if err != nil {
		writeA2ARPC(w, a2a.ErrorResponse(rpc.ID, a2a.CodeInternal, "upstream unavailable", "INTERNAL"))
		return
	}
	if hosted {
		s.rememberHostedTask(identity, agent, result.Body)
	} else {
		result.Body = s.rememberExternalTask(identity, agent, fwd.URL, result.Body)
	}
	if s.policy != nil {
		text := string(result.Body)
		out := s.evaluatePolicy(text, makeEvalContext(identity, "response"))
		if out.Blocked {
			writeA2ARPC(w, a2a.ErrorResponse(rpc.ID, a2a.CodeUnsupportedOperation, "content blocked", "UNSUPPORTED_OPERATION"))
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(result.Body)
	s.auditA2A(identity, agent, rpc.Method, a2aTaskID(rpc))
	s.meterA2A(identity, agent)
}

func (s *Server) rememberHostedTask(identity requestIdentity, agent a2a.AgentRecord, raw []byte) {
	id := extractTaskID(raw)
	if id == "" {
		return
	}
	_ = s.a2aStoreOrDefault().Put(a2a.TaskBinding{
		TaskID: id, TenantID: identity.TenantID, UserID: a2aUserID(identity),
		AgentID: agent.ID, Kind: "hosted", UpstreamTaskID: id,
	})
}

func (s *Server) rememberExternalTask(identity requestIdentity, agent a2a.AgentRecord, upstreamURL string, raw []byte) []byte {
	upID := extractTaskID(raw)
	if upID == "" {
		return raw
	}
	localID := "ext_" + strings.ReplaceAll(time.Now().UTC().Format("20060102150405.000000000"), ".", "")
	if len(localID) > 30 {
		localID = localID[:30]
	}
	_ = s.a2aStoreOrDefault().Put(a2a.TaskBinding{
		TaskID: localID, TenantID: identity.TenantID, UserID: a2aUserID(identity),
		AgentID: agent.ID, Kind: "external", UpstreamTaskID: upID, UpstreamURL: upstreamURL,
	})
	return []byte(strings.ReplaceAll(string(raw), `"id":"`+upID+`"`, `"id":"`+localID+`"`))
}

func extractTaskID(raw []byte) string {
	var payload map[string]any
	if json.Unmarshal(raw, &payload) != nil {
		return ""
	}
	result, _ := payload["result"].(map[string]any)
	if result == nil {
		return ""
	}
	if task, _ := result["task"].(map[string]any); task != nil {
		if id, _ := task["id"].(string); id != "" {
			return id
		}
	}
	if id, _ := result["id"].(string); id != "" {
		return id
	}
	return ""
}

func (s *Server) auditA2A(identity requestIdentity, agent a2a.AgentRecord, method, taskID string) {
	if s == nil || s.audit == nil {
		return
	}
	_ = s.writeAuditEvent(audit.Event{
		ID:        makeID("audit"),
		TenantID:  identity.TenantID,
		EventTime: time.Now().UTC().Format(time.RFC3339),
		EventType: "a2a_call",
		UserID:    identity.UserID,
		AgentID:   agent.ID,
		SessionID: taskID,
		Route:     "/a2a/" + agent.Slug,
		Model:     method,
	})
}

func (s *Server) meterA2A(identity requestIdentity, agent a2a.AgentRecord) {
	if s == nil || s.metering == nil {
		return
	}
	s.metering.ReportAsync(metering.UsageRecord{
		ID:             makeID("usage"),
		TenantID:       identity.TenantID,
		UserID:         identity.UserID,
		DeptID:         identity.DepartmentID,
		APITokenID:     identity.APITokenID,
		Model:          "a2a",
		Route:          "/a2a/" + agent.Slug,
		TimeBucket:     time.Now().UTC(),
		BillingAgentID: agent.ID,
	})
}
