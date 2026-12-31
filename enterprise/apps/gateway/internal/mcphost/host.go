package mcphost

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/connectorstore"
	"github.com/agenticx/enterprise/gateway/internal/database"
	"github.com/agenticx/enterprise/gateway/internal/edge"
	"github.com/agenticx/enterprise/gateway/internal/egress"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	policyengine "github.com/agenticx/enterprise/policy-engine"
)

// PolicyEvaluator evaluates content policy for MCP tool inputs.
type PolicyEvaluator func(text string, ctx policyengine.EvalContext) policyengine.EvaluateResult

// Host orchestrates MCP server resolution, protocol handling, quota, audit, and backends.
type Host struct {
	registry      *Registry
	entitlement   *EntitlementChecker
	logger        *slog.Logger
	quota         *quota.Tracker
	audit         audit.EventWriter
	policy        PolicyEvaluator
	backends      map[string]Backend
	accessGuard   AccessGuard
	vault         *VaultResolver
	edge          *edge.Manager
	userOAuth     UserOAuthStore
	userOAuthHTTP *http.Client
	mu            sync.RWMutex
	taskCalls     map[string]string
	tickets       TicketStore
	idempotency   map[string]string
}

// SetEdgeManager installs the desktop edge session manager used by the edge backend.
func (h *Host) SetEdgeManager(manager *edge.Manager) {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.edge = manager
	h.backends[BackendEdge] = NewEdgeBackend(manager)
	h.mu.Unlock()
}

// AccessGuard decides whether a tool call may proceed. A nil guard skips the check.
type AccessGuard func(ctx context.Context, identity Identity, serverName, toolName string) error

// SetAuditWriter replaces the audit writer. Tests use it.
func (h *Host) SetAuditWriter(w audit.EventWriter) {
	if h == nil {
		return
	}
	h.audit = w
}

// WriteToolAuditForTest writes one tool audit event.
func (h *Host) WriteToolAuditForTest(identity Identity, serverName, toolName string) {
	h.writeToolAudit(identity, &ServerRecord{Name: serverName}, toolName, map[string]any{}, CallResult{}, "ok", time.Now())
}

// SetAccessGuard installs the access-rule check used before quota and policy.
func (h *Host) SetAccessGuard(guard AccessGuard) {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.accessGuard = guard
	h.mu.Unlock()
}

// AssignmentKeys returns the caller's assignment keys using the entitlement checker.
func (h *Host) AssignmentKeys(ctx context.Context, identity Identity) ([]string, error) {
	if h == nil || h.entitlement == nil || h.entitlement.database == nil {
		return BaseAssignmentKeys(identity), nil
	}
	return h.entitlement.assignmentKeys(ctx, identity.TenantID, identity)
}

func NewHost(handle *database.Handle, logger *slog.Logger, quotaTracker *quota.Tracker, auditWriter audit.EventWriter, policy PolicyEvaluator) *Host {
	if logger == nil {
		logger = slog.Default()
	}
	openapi := NewOpenAPIBackend()
	openapi.SetAuditWriter(auditWriter)
	h := &Host{
		registry:    NewRegistry(handle, logger),
		entitlement: NewEntitlementChecker(handle, logger),
		logger:      logger,
		quota:       quotaTracker,
		audit:       auditWriter,
		policy:      policy,
		backends: map[string]Backend{
			BackendEcho:    &EchoBackend{},
			BackendOpenAPI: openapi,
		},
	}
	h.backends[BackendCatalog] = NewCatalogBackend(NewDirectory(handle, h.entitlement))
	toolsetBackend := NewToolsetBackend(h.registry.toolsets, h.registry, h.entitlement)
	toolsetBackend.SetHost(h)
	h.backends[BackendToolset] = toolsetBackend
	h.vault = vaultResolverFromEnv(handle)
	if handle != nil {
		h.userOAuth = &dbUserOAuthStore{db: handle}
		h.userOAuthHTTP = &http.Client{Timeout: 10 * time.Second}
	}
	// 连接器 backend 依赖数据库存储（定义/连接入 PG）；无数据库时不注册。
	if handle != nil {
		h.backends[BackendConnector] = NewConnectorBackend(
			connectorstore.New(handle, logger), logger, connectorAllowPrivateNetwork())
		h.backends[BackendRemoteMCP] = NewRemoteMCPBackend(
			connectorstore.New(handle, logger),
			egress.NewHTTPClient(&http.Client{Timeout: 30 * time.Second}, egress.ModeFromEnv(), egress.AllowlistFromEnv(), nil),
			logger)
	}
	return h
}

func (h *Host) ResolveServer(ctx context.Context, tenantID, name string) (*ServerRecord, error) {
	if rec, ok := builtinServer(name); ok {
		if tenantID != "" && rec.TenantID != "" && rec.TenantID != tenantID {
			return nil, fmt.Errorf("mcp:server_not_found")
		}
		return rec, nil
	}
	if h != nil && h.edge != nil && strings.HasPrefix(strings.TrimSpace(name), "edg-") {
		if share, ok := h.edge.LookupShare(tenantID, name); ok {
			return edgeRecordFromShare(share), nil
		}
		return nil, fmt.Errorf("mcp:server_not_found")
	}
	return h.registry.GetByName(ctx, tenantID, name)
}

// EffectiveScopes resolves what the caller may do with this server, taking the
// capability pack into account, and rejects a caller whose entitlement has been
// revoked. Servers no pack references keep their previous behaviour.
func (h *Host) EffectiveScopes(ctx context.Context, identity Identity, rec *ServerRecord) ([]string, error) {
	if h.entitlement == nil {
		return identity.Scopes, nil
	}
	decision, err := h.entitlement.Check(ctx, identity, rec)
	if err != nil {
		h.logger.Warn("mcp entitlement check failed; denying",
			"server", rec.Name, "user", identity.UserID, "error", err)
		return nil, ErrCapabilityRevoked
	}
	if revoked(decision) {
		return nil, ErrCapabilityRevoked
	}
	if !decision.Governed {
		return identity.Scopes, nil
	}
	return grantServerScopes(identity.Scopes, rec.Name), nil
}

func (h *Host) ListRegistry(ctx context.Context, identity Identity) ([]RegistryEntry, error) {
	entries, err := h.registry.ListActive(ctx, identity.TenantID)
	if err != nil {
		return nil, err
	}
	out := make([]RegistryEntry, 0)
	hasDemo := false
	for _, rec := range entries {
		if rec.Name == "demo" {
			hasDemo = true
		}
		scopes, err := h.EffectiveScopes(ctx, identity, rec)
		if err != nil {
			continue
		}
		if !CanListTools(scopes, rec.Name, rec.RequiredScopes) {
			continue
		}
		out = append(out, registryEntryFromRecord(rec))
	}
	if !hasDemo && CanListTools(identity.Scopes, "demo", nil) {
		if demo, ok := builtinServer("demo"); ok {
			out = append([]RegistryEntry{registryEntryFromRecord(demo)}, out...)
		}
	}
	hasCatalog := false
	for _, entry := range out {
		if entry.Name == "catalog" {
			hasCatalog = true
			break
		}
	}
	if !hasCatalog && CanListTools(identity.Scopes, "catalog", nil) {
		if catalog, ok := builtinServer("catalog"); ok {
			out = append(out, registryEntryFromRecord(catalog))
		}
	}
	if h.edge != nil {
		caller := strings.TrimSpace(identity.BusinessUserID)
		if caller == "" {
			caller = identity.UserID
		}
		for _, share := range h.edge.ListVisible(identity.TenantID, identity.UserID, caller, identity.DepartmentID) {
			rec := edgeRecordFromShare(share)
			if rec == nil {
				continue
			}
			if !CanListTools(identity.Scopes, rec.Name, rec.RequiredScopes) {
				continue
			}
			out = append(out, registryEntryFromRecord(rec))
		}
	}
	return out, nil
}

func registryEntryFromRecord(rec *ServerRecord) RegistryEntry {
	return RegistryEntry{
		Name:        rec.Name,
		DisplayName: rec.DisplayName,
		Transport:   rec.Transport,
		BackendType: rec.BackendType,
		Endpoints: map[string]string{
			"streamable-http": "/mcp/" + rec.Name + "/streamable-http",
			"sse":             "/mcp/" + rec.Name + "/sse",
			"messages":        "/mcp/" + rec.Name + "/messages",
		},
		UpstreamURL: upstreamURLOf(rec),
	}
}

type RegistryEntry struct {
	Name        string            `json:"name"`
	DisplayName string            `json:"display_name,omitempty"`
	Transport   string            `json:"transport"`
	BackendType string            `json:"backend_type"`
	Endpoints   map[string]string `json:"endpoints"`
	UpstreamURL string            `json:"upstream_url"`
}

func (h *Host) listTools(ctx context.Context, rec *ServerRecord, identity Identity) ([]Tool, error) {
	backend, err := h.backendFor(rec)
	if err != nil {
		return nil, err
	}
	ctx, err = h.attachSessionCredential(ctx, rec, identity)
	if err != nil {
		return nil, err
	}
	return backend.ListTools(WithIdentity(ctx, identity), rec)
}

func (h *Host) toolMetadata(rec *ServerRecord, toolName string) map[string]any {
	for _, t := range rec.Tools {
		if t.Name == toolName {
			return t.Metadata
		}
	}
	return nil
}

func (h *Host) invokeTool(ctx context.Context, rec *ServerRecord, identity Identity, name string, args map[string]any) (result CallResult, status string, err error) {
	started := time.Now()
	if args == nil {
		args = map[string]any{}
	}
	h.mu.RLock()
	guard := h.accessGuard
	h.mu.RUnlock()
	if guard != nil {
		if err := guard(ctx, identity, rec.Name, name); err != nil {
			status := "access_denied"
			if err.Error() == "mcp:access_unavailable" {
				status = "access_unavailable"
			}
			if err.Error() == "mcp:approval_required" {
				status = "approval_required"
				if gateErr := h.enforceApproval(ctx, identity, rec, name, args); gateErr != nil {
					h.writeToolAudit(identity, rec, name, args, CallResult{}, status, started)
					return CallResult{}, status, gateErr
				}
			} else {
				h.writeToolAudit(identity, rec, name, args, CallResult{}, status, started)
				return CallResult{}, status, err
			}
		}
	}
	if h.quota != nil {
		check := h.quota.CheckMCPToolCall(quota.RequestContext{
			TenantID:   identity.TenantID,
			UserID:     identity.UserID,
			DeptID:     identity.DepartmentID,
			APITokenID: apiTokenIDStr(identity.APITokenID),
			AgentID:    identity.BillingAgentID,
		}, rec.Name, rec.ToolCallsPerMin)
		if !check.Allowed {
			h.writeToolAudit(identity, rec, name, args, CallResult{}, "rate_limited", started)
			return CallResult{}, "rate_limited", fmt.Errorf("mcp:rate_limited")
		}
		budget := h.quota.CheckChainBudget(chainBudgetRequest(identity))
		if !budget.Allowed {
			h.writeToolAudit(identity, rec, name, args, CallResult{}, "budget_exceeded", started)
			return CallResult{}, "budget_exceeded", fmt.Errorf("%s", budget.Description)
		}
		if budget.Receipt != nil {
			defer func() {
				if err != nil {
					_ = h.quota.RollbackBudgetReceipt(budget.Receipt)
					return
				}
				tokens := int64(1)
				cost := 0.0
				if identity.ChainBudgetUnit == quota.BudgetUnitCostUSD {
					tokens = 0
					cost = 0.000001
				}
				_ = h.quota.SettleBudgetReceipt(budget.Receipt, tokens, cost)
			}()
		}
	}
	if h.policy != nil {
		raw, _ := json.Marshal(args)
		pol := h.policy(string(raw), policyengine.EvalContext{
			TenantID:   identity.TenantID,
			UserID:     policyUserID(identity),
			DeptIDs:    []string{identity.DepartmentID},
			ClientType: "mcp",
			Stage:      "mcp_tool",
		})
		if pol.Blocked {
			h.writeToolAudit(identity, rec, name, args, textResult("policy blocked", true), "blocked", started)
			return CallResult{}, "blocked", fmt.Errorf("policy:blocked")
		}
	}
	// connector 阶段：动作级 allow/block（以 execute_action 的 actionId 为评估文本，
	// 规则以 applies_to.stages 含 "connector" 生效），执行前拦截。
	if rec.BackendType == BackendConnector && name == "execute_action" && h.policy != nil {
		if actionID, _ := args["actionId"].(string); actionID != "" {
			pol := h.policy(actionID, policyengine.EvalContext{
				TenantID:   identity.TenantID,
				UserID:     policyUserID(identity),
				DeptIDs:    []string{identity.DepartmentID},
				ClientType: "mcp",
				Stage:      "connector",
			})
			if pol.Blocked {
				h.writeToolAudit(identity, rec, name, args, textResult("policy blocked", true), "blocked", started)
				return CallResult{}, "blocked", fmt.Errorf("policy:blocked")
			}
		}
	}
	if isWriteTool(name, h.toolMetadata(rec, name)) {
		key := IdempotencyKeyFrom(ctx)
		if key == "" && h.tickets != nil {
			h.writeToolAudit(identity, rec, name, args, CallResult{}, "idempotency_required", started)
			return CallResult{}, "idempotency_required", errIdempotencyRequired
		}
		if key != "" {
			if prev := h.idempotencyState(identity.TenantID, rec.Name, name, key); prev == "unknown" {
				h.writeToolAudit(identity, rec, name, args, CallResult{}, "idempotency_unknown", started)
				return CallResult{}, "idempotency_unknown", errIdempotencyUnknown
			}
		}
	}
	backend, backendErr := h.backendFor(rec)
	if backendErr != nil {
		return CallResult{}, "error", backendErr
	}
	ctx, err = h.attachSessionCredential(ctx, rec, identity)
	if err != nil {
		h.writeToolAudit(identity, rec, name, args, CallResult{}, "error", started)
		return CallResult{}, "error", err
	}
	result, err = backend.CallTool(WithIdentity(ctx, identity), rec, name, args)
	status = "ok"
	if err != nil {
		status = "error"
		if key := IdempotencyKeyFrom(ctx); key != "" {
			h.setIdempotency(identity.TenantID, rec.Name, name, key, "unknown")
		}
		h.writeToolAudit(identity, rec, name, args, result, status, started)
		return result, status, err
	}
	if rec.BackendType == BackendEdge && h.policy != nil {
		outText := ""
		if len(result.Content) > 0 {
			outText = result.Content[0].Text
		}
		pol := h.policy(outText, policyengine.EvalContext{
			TenantID:   identity.TenantID,
			UserID:     policyUserID(identity),
			DeptIDs:    []string{identity.DepartmentID},
			ClientType: "mcp",
			Stage:      "mcp_tool",
		})
		if pol.Blocked {
			h.writeToolAudit(identity, rec, name, args, textResult("policy blocked", true), "blocked", started)
			return CallResult{}, "blocked", fmt.Errorf("policy:blocked")
		}
	}
	if key := IdempotencyKeyFrom(ctx); key != "" {
		h.setIdempotency(identity.TenantID, rec.Name, name, key, "ok")
	}

	if result.IsError {
		status = "error"
	}
	h.writeToolAudit(identity, rec, name, args, result, status, started)
	return result, status, nil
}

func (h *Host) backendFor(rec *ServerRecord) (Backend, error) {
	h.mu.RLock()
	b, ok := h.backends[rec.BackendType]
	h.mu.RUnlock()
	if ok {
		return b, nil
	}
	return NewBackend(rec.BackendType)
}

func (h *Host) writeToolAudit(identity Identity, rec *ServerRecord, toolName string, args map[string]any, result CallResult, status string, started time.Time) {
	if h.audit == nil {
		return
	}
	inRaw, _ := json.Marshal(args)
	outText := ""
	if len(result.Content) > 0 {
		outText = result.Content[0].Text
	}
	ev := audit.Event{
		ID:               fmt.Sprintf("audit_%d", time.Now().UnixNano()),
		TenantID:         identity.TenantID,
		EventTime:        time.Now().UTC().Format(time.RFC3339),
		EventType:        "mcp_tool_call",
		UserID:           identity.UserID,
		UserEmail:        identity.UserEmail,
		DepartmentID:     identity.DepartmentID,
		SessionID:        identity.SessionID,
		TraceID:          identity.TraceID,
		AgentID:          identity.BillingAgentID,
		ExecutionAgentID: identity.ExecutingAgentID,
		BusinessUserID:   identity.BusinessUserID,
		DeviceID:         edgeDeviceID(rec),
		ClientType:       clientTypeLabel(identity),
		ClientIP:         identity.ClientIP,
		Route:            "mcp",
		APITokenID:       identity.APITokenID,
		LatencyMS:        time.Since(started).Milliseconds(),
		MCPServer:        rec.Name,
		MCPToolName:      toolName,
		ToolsCalled:      []string{toolName},
		MCPInputHash:     hashText(string(inRaw)),
		MCPOutputHash:    hashText(outText),
		MCPStatus:        status,
		TaskID:           identity.TaskID,
		ParentCallID:     identity.ParentCallID,
		RuleVersion:      identity.RuleVersion,
		Digest: &audit.Digest{
			PromptHash:      hashText(string(inRaw)),
			ResponseHash:    hashText(outText),
			PromptSummary:   summarize(string(inRaw), 120),
			ResponseSummary: summarize(outText, 120),
		},
	}
	// 连接器执行维度：动作/连接取自调用参数，executionId 与解析后的连接
	// 取自 backend 回填的 Metadata（含策略拦截路径的兜底）。
	if rec.BackendType == BackendEdge {
		if owner, _ := rec.BackendConfig["owner_user_id"].(string); owner != "" && ev.Digest != nil {
			ev.Digest.PromptSummary = summarize("owner="+owner+" "+ev.Digest.PromptSummary, 120)
		}
	}
	if rec.BackendType == BackendConnector && toolName == "execute_action" {
		if actionID, _ := args["actionId"].(string); actionID != "" {
			ev.ConnectorActionID = actionID
		}
		if connID, _ := args["connectionId"].(string); connID != "" {
			ev.ConnectorConnectionID = connID
		}
		if m := result.Metadata; m != nil {
			if v, ok := m["connector_execution_id"].(string); ok && v != "" {
				ev.ConnectorExecutionID = v
			}
			if v, ok := m["connector_action_id"].(string); ok && v != "" {
				ev.ConnectorActionID = v
			}
			if v, ok := m["connector_connection_id"].(string); ok && v != "" {
				ev.ConnectorConnectionID = v
			}
		}
	}
	if strings.TrimSpace(ev.TaskID) == "" {
		ev.TaskID = audit.NewTaskID()
	}
	h.mu.Lock()
	if h.taskCalls == nil {
		h.taskCalls = map[string]string{}
	}
	parent := h.taskCalls[ev.TaskID]
	h.mu.Unlock()
	audit.StampCall(&ev, ev.TaskID, parent, ev.RuleVersion, "")
	h.mu.Lock()
	h.taskCalls[ev.TaskID] = ev.CallID
	h.mu.Unlock()
	_ = h.audit.Write(&ev)
}

func clientTypeLabel(id Identity) string {
	if id.AuthViaPAT {
		return "api-token"
	}
	return "web-portal"
}

func policyUserID(identity Identity) string {
	if strings.TrimSpace(identity.BusinessUserID) != "" {
		return identity.BusinessUserID
	}
	return identity.UserID
}

func (h *Host) attachSessionCredential(ctx context.Context, rec *ServerRecord, identity Identity) (context.Context, error) {
	if h != nil && h.userOAuth != nil && rec != nil {
		client, err := h.userOAuth.Client(ctx, rec.TenantID, rec.ID)
		if err != nil {
			return ctx, fmt.Errorf("mcp:credential_unavailable")
		}
		if client != nil {
			return h.attachUserGrant(ctx, rec, identity, client)
		}
	}
	if h == nil || h.vault == nil {
		return ctx, nil
	}
	bearer, err := h.vault.ResolveBearer(ctx, identity.TenantID, identity.SessionID, upstreamURLOf(rec))
	if err != nil {
		return ctx, err
	}
	return withInjectedBearer(ctx, bearer), nil
}

func apiTokenIDStr(id int64) string {
	if id <= 0 {
		return ""
	}
	return strconv.FormatInt(id, 10)
}

func chainBudgetRequest(identity Identity) quota.RequestContext {
	return quota.RequestContext{
		TenantID:            identity.TenantID,
		UserID:              identity.UserID,
		DeptID:              identity.DepartmentID,
		APITokenID:          apiTokenIDStr(identity.APITokenID),
		ChainBudgetID:       identity.ChainBudgetID,
		ChainBudgetUnit:     identity.ChainBudgetUnit,
		ChainBudgetLimit:    identity.ChainBudgetLimit,
		ChainBudgetHopLimit: identity.ChainBudgetHopLimit,
		ChainBudgetHopKey:   identity.ChainBudgetHopKey,
	}
}

func hashText(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
}

func summarize(s string, max int) string {
	s = strings.TrimSpace(s)
	if len(s) <= max {
		return s
	}
	return s[:max] + "…"
}

func builtinServer(name string) (*ServerRecord, bool) {
	switch strings.TrimSpace(name) {
	case "demo":
		return &ServerRecord{
			Name:            "demo",
			DisplayName:     "Demo Echo Server",
			Transport:       "streamable-http",
			BackendType:     BackendEcho,
			Status:          "active",
			ToolCallsPerMin: defaultToolCallsPerMinute(),
			Builtin:         true,
		}, true
	case "catalog":
		return &ServerRecord{
			Name:            "catalog",
			DisplayName:     "目录",
			Transport:       "streamable-http",
			BackendType:     BackendCatalog,
			Status:          "active",
			ToolCallsPerMin: defaultToolCallsPerMinute(),
			Builtin:         true,
		}, true
	default:
		return nil, false
	}
}

func defaultToolCallsPerMinute() int {
	raw := strings.TrimSpace(os.Getenv("GATEWAY_MCP_TOOL_CALLS_PER_MINUTE"))
	if raw == "" {
		return 60
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return 60
	}
	return n
}

func HostingEnabled() bool {
	v := strings.TrimSpace(os.Getenv("GATEWAY_MCP_HOSTING"))
	return strings.EqualFold(v, "on") || strings.EqualFold(v, "1") || strings.EqualFold(v, "true")
}

func edgeDeviceID(rec *ServerRecord) string {
	if rec == nil || rec.BackendType != BackendEdge || rec.BackendConfig == nil {
		return ""
	}
	id, _ := rec.BackendConfig["device_id"].(string)
	return strings.TrimSpace(id)
}
