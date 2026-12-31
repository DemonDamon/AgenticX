package mcphost

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	connectorapi "github.com/agenticx/connector-runtime/api"
)

// RemoteMCPBackend 远程 MCP 客户端代理（streamable HTTP）：作为 MCP 客户端连接
// 上游远程 MCP 服务器，负责 initialize 握手、Mcp-Session-Id 会话、OAuth 令牌
// 与 tools/list / tools/call 映射。工具面来自上游实时发现，不读定义 actions。
type RemoteMCPBackend struct {
	store  ConnectorStore
	client *http.Client
	logger *slog.Logger

	mu       sync.Mutex
	sessions map[string]*remoteMCPSession
	tokens   map[string]remoteMCPToken
	locks    map[string]*sync.Mutex
	nextID   atomic.Int64
}

type remoteMCPSession struct {
	id    string // Mcp-Session-Id；无状态服务器时为空
	ready bool   // 已完成 initialize 握手
}

type remoteMCPToken struct {
	access string
	expiry time.Time
}

type remoteMCPConfig struct {
	url          string
	transport    string
	connectionID string
	connectorID  string
	authMode     string
}

type remoteMCPResolved struct {
	cfg    remoteMCPConfig
	def    *connectorapi.Connector
	proj   connectorapi.ConnectionProjection
	secret connectorapi.ConnectionSecret
}

var _ Backend = (*RemoteMCPBackend)(nil)

// NewRemoteMCPBackend 构造远程 MCP 代理 backend。client 为 nil 时用默认
// 30s 超时客户端；生产装配传入 egress 守护客户端。
func NewRemoteMCPBackend(store ConnectorStore, client *http.Client, logger *slog.Logger) *RemoteMCPBackend {
	if logger == nil {
		logger = slog.Default()
	}
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	return &RemoteMCPBackend{
		store:    store,
		client:   client,
		logger:   logger,
		sessions: map[string]*remoteMCPSession{},
		tokens:   map[string]remoteMCPToken{},
		locks:    map[string]*sync.Mutex{},
	}
}

func (b *RemoteMCPBackend) Name() string { return BackendRemoteMCP }

func upstreamBearer(ctx context.Context, fallback string) string {
	if injected := injectedBearerFrom(ctx); injected != "" {
		return injected
	}
	return fallback
}

func remoteMCPUnavailable() error {
	return fmt.Errorf("remote-mcp backend: 连接凭据不可用")
}

// remoteConfig 解析 backend_config 四键（url/transport/connection_id/connector_id）。
func remoteConfig(rec *ServerRecord) (remoteMCPConfig, error) {
	if rec == nil {
		return remoteMCPConfig{}, fmt.Errorf("remote-mcp backend: nil server")
	}
	cfg := remoteMCPConfig{connectorID: "qichacha", transport: "streamable-http"}
	cfg.url = remoteConfigString(rec.BackendConfig, "url")
	cfg.connectionID = remoteConfigString(rec.BackendConfig, "connection_id")
	if v := remoteConfigString(rec.BackendConfig, "connector_id"); v != "" {
		cfg.connectorID = v
	}
	if v := remoteConfigString(rec.BackendConfig, "transport"); v != "" {
		cfg.transport = v
	}
	cfg.authMode = remoteConfigString(rec.BackendConfig, "auth_mode")
	u, err := url.Parse(cfg.url)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return remoteMCPConfig{}, fmt.Errorf("remote-mcp backend: invalid url")
	}
	if cfg.transport != "streamable-http" {
		return remoteMCPConfig{}, fmt.Errorf("remote-mcp backend: unsupported transport %q", cfg.transport)
	}
	if cfg.authMode == "internal" {
		if !runnerURLAllowed(cfg.url) {
			return remoteMCPConfig{}, fmt.Errorf("remote-mcp backend: invalid url")
		}
		return cfg, nil
	}
	if cfg.connectionID == "" {
		return remoteMCPConfig{}, fmt.Errorf("remote-mcp backend: connection_id missing")
	}
	return cfg, nil
}

func runnerURLAllowed(raw string) bool {
	prefix := strings.TrimRight(strings.TrimSpace(os.Getenv("MCP_RUNNER_URL_PREFIX")), "/")
	if prefix == "" {
		return false
	}
	target := strings.TrimRight(strings.TrimSpace(raw), "/")
	return target == prefix || strings.HasPrefix(target, prefix+"/")
}

func remoteConfigString(cfg map[string]any, key string) string {
	if cfg == nil {
		return ""
	}
	if v, ok := cfg[key].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

// resolve 前置解析：定义（令牌规格事实源）→ 租户连接投影 → scope 子集 → Reveal 凭据。
// 任一环节失败在拨号前以凭据不可用拒绝（scope 子集失败带 scope_denied 口径）。
func (b *RemoteMCPBackend) resolve(ctx context.Context, rec *ServerRecord) (remoteMCPResolved, error) {
	cfg, err := remoteConfig(rec)
	if err != nil {
		return remoteMCPResolved{}, err
	}
	if cfg.authMode == "internal" {
		if strings.TrimSpace(os.Getenv("MCP_RUNNER_INTERNAL_TOKEN")) == "" {
			return remoteMCPResolved{}, remoteMCPUnavailable()
		}
		return remoteMCPResolved{cfg: cfg}, nil
	}
	if b.store == nil {
		return remoteMCPResolved{}, remoteMCPUnavailable()
	}
	defs, err := b.store.ListDefinitions(ctx, rec.TenantID)
	if err != nil {
		b.logger.Warn("remote-mcp definitions unavailable", "tenant", rec.TenantID, "error", err)
		return remoteMCPResolved{}, remoteMCPUnavailable()
	}
	var def *connectorapi.Connector
	for _, d := range defs {
		if d != nil && d.ID == cfg.connectorID {
			def = d
			break
		}
	}
	if def == nil || def.Auth.Type != connectorapi.AuthType("oauth2") || def.Auth.OAuth2 == nil {
		return remoteMCPResolved{}, remoteMCPUnavailable()
	}
	conns := b.store.ConnectionsFor(rec.TenantID)
	if conns == nil {
		return remoteMCPResolved{}, remoteMCPUnavailable()
	}
	proj, ok := conns.Get(ctx, cfg.connectionID)
	if !ok {
		return remoteMCPResolved{}, remoteMCPUnavailable()
	}
	if proj.ConnectorID != cfg.connectorID {
		return remoteMCPResolved{}, remoteMCPUnavailable()
	}
	// 连接级 scope 门控：定义声明动作的 requiredScopes 须为连接 grantedScopes 子集
	// （与连接器执行器 EvaluateConnection 同口径），未授予在调上游前拒绝。
	have := make(map[string]bool, len(proj.GrantedScopes))
	for _, s := range proj.GrantedScopes {
		have[strings.TrimSpace(s)] = true
	}
	for _, act := range def.Actions {
		for _, need := range act.RequiredScopes {
			if !have[strings.TrimSpace(need)] {
				return remoteMCPResolved{}, fmt.Errorf(
					"remote-mcp backend: 连接凭据不可用: scope_denied 动作 %s 需要 scope %q，连接未授予",
					act.ID, need)
			}
		}
	}
	secret, err := conns.Reveal(ctx, cfg.connectionID)
	if err != nil {
		return remoteMCPResolved{}, remoteMCPUnavailable()
	}
	return remoteMCPResolved{cfg: cfg, def: def, proj: proj, secret: secret}, nil
}

func (b *RemoteMCPBackend) sessionKey(rec *ServerRecord, res remoteMCPResolved) string {
	name := strings.TrimSpace(rec.Name)
	if name == "" {
		name = res.cfg.connectorID
	}
	if res.cfg.authMode == "internal" {
		return rec.TenantID + "|" + name + "|internal"
	}
	return rec.TenantID + "|" + name + "|" + res.cfg.connectionID
}

func remoteMCPTokenKey(base string, sec connectorapi.ConnectionSecret) string {
	sum := sha256.Sum256([]byte(sec.ClientID))
	return base + "|" + hex.EncodeToString(sum[:])
}

func (b *RemoteMCPBackend) lockFor(key string) *sync.Mutex {
	b.mu.Lock()
	defer b.mu.Unlock()
	m, ok := b.locks[key]
	if !ok {
		m = &sync.Mutex{}
		b.locks[key] = m
	}
	return m
}

func (b *RemoteMCPBackend) ListTools(ctx context.Context, rec *ServerRecord) ([]Tool, error) {
	res, err := b.resolve(ctx, rec)
	if err != nil {
		return nil, err
	}
	key := b.sessionKey(rec, res)
	keyLock := b.lockFor(key)
	keyLock.Lock()
	defer keyLock.Unlock()

	env, err := b.callRPC(ctx, rec, res, key, "tools/list", json.RawMessage(`{}`))
	if err != nil {
		return nil, err
	}
	if len(env.Result) == 0 || string(env.Result) == "null" {
		return []Tool{}, nil
	}
	if err := rejectUnconvertibleResult(env.Result); err != nil {
		return nil, err
	}
	var out struct {
		Tools []struct {
			Name         string          `json:"name"`
			Description  string          `json:"description"`
			InputSchema  json.RawMessage `json:"inputSchema"`
			OutputSchema json.RawMessage `json:"outputSchema"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(env.Result, &out); err != nil {
		return nil, fmt.Errorf("remote-mcp backend: tools/list result invalid: %v", err)
	}
	tools := make([]Tool, 0, len(out.Tools))
	for _, t := range out.Tools {
		if strings.TrimSpace(t.Name) == "" {
			continue
		}
		schema := t.InputSchema
		if len(bytes.TrimSpace(schema)) == 0 || string(schema) == "null" {
			schema = defaultInputSchema()
		}
		tools = append(tools, Tool{
			Name:         t.Name,
			Description:  t.Description,
			InputSchema:  append(json.RawMessage(nil), schema...),
			OutputSchema: t.OutputSchema,
			Enabled:      true,
		})
	}
	return tools, nil
}

func (b *RemoteMCPBackend) CallTool(ctx context.Context, rec *ServerRecord, name string, args map[string]any) (CallResult, error) {
	res, err := b.resolve(ctx, rec)
	if err != nil {
		return textResult(err.Error(), true), nil
	}
	key := b.sessionKey(rec, res)
	keyLock := b.lockFor(key)
	keyLock.Lock()
	defer keyLock.Unlock()

	if args == nil {
		args = map[string]any{}
	}
	params, err := json.Marshal(map[string]any{"name": name, "arguments": args})
	if err != nil {
		return textResult("remote-mcp backend: "+err.Error(), true), nil
	}
	env, err := b.callRPC(ctx, rec, res, key, "tools/call", params)
	if err != nil {
		return textResult(err.Error(), true), nil
	}
	if len(env.Result) == 0 || string(env.Result) == "null" {
		return textResult("remote-mcp backend: upstream returned empty result", true), nil
	}
	if err := rejectUnconvertibleResult(env.Result); err != nil {
		return CallResult{}, err
	}
	var result struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		StructuredContent json.RawMessage `json:"structuredContent"`
		IsError           bool            `json:"isError"`
	}
	if err := json.Unmarshal(env.Result, &result); err != nil {
		return textResult(fmt.Sprintf("remote-mcp backend: tools/call result invalid: %v", err), true), nil
	}
	if len(result.Content) == 0 && (len(bytes.TrimSpace(result.StructuredContent)) == 0 || string(result.StructuredContent) == "null") && !result.IsError {
		return CallResult{}, fmt.Errorf("mcp:unconvertible_result")
	}
	blocks := []ContentBlock{}
	for _, c := range result.Content {
		if c.Type == "text" {
			blocks = append(blocks, ContentBlock{Type: "text", Text: c.Text})
		}
	}
	if len(bytes.TrimSpace(result.StructuredContent)) > 0 && string(result.StructuredContent) != "null" {
		var buf bytes.Buffer
		if err := json.Compact(&buf, result.StructuredContent); err == nil {
			blocks = append(blocks, ContentBlock{Type: "text", Text: buf.String()})
		} else {
			blocks = append(blocks, ContentBlock{Type: "text", Text: string(result.StructuredContent)})
		}
	}
	return CallResult{Content: blocks, IsError: result.IsError}, nil
}

// ---- OAuth 令牌（规格取自定义 Auth.OAuth2，不写死端点） ----

type remoteMCPTokenResponse struct {
	AccessToken string          `json:"access_token"`
	ExpiresIn   json.RawMessage `json:"expires_in"`
	Error       string          `json:"error"`
	ErrorDesc   string          `json:"error_description"`
}

func (b *RemoteMCPBackend) accessToken(ctx context.Context, rec *ServerRecord, res remoteMCPResolved, force bool) (string, error) {
	if res.cfg.authMode == "internal" {
		token := strings.TrimSpace(os.Getenv("MCP_RUNNER_INTERNAL_TOKEN"))
		if token == "" {
			return "", remoteMCPUnavailable()
		}
		return token, nil
	}
	spec := res.def.Auth.OAuth2
	key := remoteMCPTokenKey(b.sessionKey(rec, res), res.secret)
	if force {
		b.mu.Lock()
		delete(b.tokens, key)
		b.mu.Unlock()
	} else {
		b.mu.Lock()
		if t, ok := b.tokens[key]; ok && t.access != "" &&
			(t.expiry.IsZero() || time.Now().Before(t.expiry.Add(-30*time.Second))) {
			access := t.access
			b.mu.Unlock()
			return access, nil
		}
		b.mu.Unlock()
	}

	form := url.Values{}
	switch spec.Grant {
	case "client_credentials":
		if strings.TrimSpace(res.secret.ClientID) == "" {
			return "", remoteMCPUnavailable()
		}
		form.Set("grant_type", "client_credentials")
		if len(spec.Scopes) > 0 {
			form.Set("scope", strings.Join(spec.Scopes, " "))
		}
	case "authorization_code":
		if strings.TrimSpace(res.secret.RefreshToken) == "" {
			return "", remoteMCPUnavailable()
		}
		form.Set("grant_type", "refresh_token")
		form.Set("refresh_token", res.secret.RefreshToken)
	default:
		return "", fmt.Errorf("remote-mcp backend: unsupported oauth2 grant %q", spec.Grant)
	}
	basic := spec.ClientAuth == "basic"
	if !basic {
		form.Set("client_id", res.secret.ClientID)
		if res.secret.ClientSecret != "" {
			form.Set("client_secret", res.secret.ClientSecret)
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, spec.TokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", fmt.Errorf("remote-mcp backend: token request invalid")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	if basic {
		req.SetBasicAuth(res.secret.ClientID, res.secret.ClientSecret)
	}
	resp, err := b.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("remote-mcp backend: upstream request failed: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var tr remoteMCPTokenResponse
	_ = json.Unmarshal(raw, &tr)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || tr.AccessToken == "" {
		code := tr.Error
		if code == "" {
			code = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		// 只回传 error 码与描述（截断），不回显响应体。
		return "", fmt.Errorf("remote-mcp backend: OAuth token 端点拒绝: %s %s", code, truncateRemoteMCP(tr.ErrorDesc, 200))
	}
	var expiry time.Time
	if n := remoteMCPExpiresIn(tr.ExpiresIn); n > 0 {
		expiry = time.Now().Add(time.Duration(n) * time.Second)
	}
	b.mu.Lock()
	b.tokens[key] = remoteMCPToken{access: tr.AccessToken, expiry: expiry}
	b.mu.Unlock()
	return tr.AccessToken, nil
}

func remoteMCPExpiresIn(raw json.RawMessage) int64 {
	s := strings.TrimSpace(strings.Trim(string(raw), `"`))
	n, _ := strconv.ParseInt(s, 10, 64)
	return n
}

func truncateRemoteMCP(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}

// ---- JSON-RPC over streamable HTTP ----

type remoteRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type remoteRPCEnvelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *remoteRPCError `json:"error"`
}

func isSessionLostMessage(msg string) bool {
	m := strings.ToLower(msg)
	return strings.Contains(m, "session not found") ||
		strings.Contains(m, "session expired") ||
		strings.Contains(m, "session lost")
}

func rpcErrorText(e *remoteRPCError) string {
	if e == nil {
		return "unknown error"
	}
	if strings.TrimSpace(e.Message) != "" {
		return truncateRemoteMCP(e.Message, 200)
	}
	return fmt.Sprintf("error code %d", e.Code)
}

// callRPC 执行一次带会话的 RPC，内含至多一次 401 刷新重试与至多一次
// 会话丢失重握手重试。调用方须已持有 per-key 锁。
func (b *RemoteMCPBackend) callRPC(ctx context.Context, rec *ServerRecord, res remoteMCPResolved, key, method string, params json.RawMessage) (*remoteRPCEnvelope, error) {
	refreshed := false
	rehandshaked := false
	forceToken := false
	for {
		token, err := b.accessToken(ctx, rec, res, forceToken)
		forceToken = false
		if err != nil {
			return nil, err
		}
		sessID, initStatus, initErr := b.ensureSession(ctx, res, key, token)
		if initStatus == http.StatusUnauthorized && !refreshed {
			refreshed = true
			forceToken = true
			continue
		}
		if initStatus == http.StatusUnauthorized {
			return nil, fmt.Errorf("remote-mcp backend: upstream HTTP 401")
		}
		if initErr != nil {
			return nil, initErr
		}
		out := b.doRPC(ctx, res, token, sessID, method, params, true)
		if out.status == http.StatusUnauthorized && !refreshed {
			refreshed = true
			forceToken = true
			continue
		}
		if out.status == http.StatusUnauthorized {
			return nil, fmt.Errorf("remote-mcp backend: upstream HTTP 401")
		}
		if out.status == http.StatusNotFound && sessID != "" && !rehandshaked {
			rehandshaked = true
			b.clearSession(key)
			continue
		}
		if out.err != nil {
			return nil, out.err
		}
		if out.env != nil && out.env.Error != nil {
			if sessID != "" && !rehandshaked && isSessionLostMessage(out.env.Error.Message) {
				rehandshaked = true
				b.clearSession(key)
				continue
			}
			return nil, fmt.Errorf("remote-mcp backend: %s", rpcErrorText(out.env.Error))
		}
		if out.env == nil {
			return nil, fmt.Errorf("remote-mcp backend: upstream returned empty response")
		}
		return out.env, nil
	}
}

type remoteRPCResult struct {
	env       *remoteRPCEnvelope
	status    int
	sessionID string
	err       error
}

func (b *RemoteMCPBackend) ensureSession(ctx context.Context, res remoteMCPResolved, key, token string) (string, int, error) {
	b.mu.Lock()
	if s, ok := b.sessions[key]; ok && s.ready {
		id := s.id
		b.mu.Unlock()
		return id, 0, nil
	}
	b.mu.Unlock()

	params, _ := json.Marshal(map[string]any{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "agenticx-gateway-mcp", "version": "1.0.0"},
	})
	out := b.doRPC(ctx, res, token, "", "initialize", params, true)
	if out.status == http.StatusUnauthorized {
		return "", out.status, nil
	}
	if out.err != nil {
		return "", out.status, out.err
	}
	if out.env != nil && out.env.Error != nil {
		return "", out.status, fmt.Errorf("remote-mcp backend: %s", rpcErrorText(out.env.Error))
	}
	sid := out.sessionID
	b.mu.Lock()
	b.sessions[key] = &remoteMCPSession{id: sid, ready: true}
	b.mu.Unlock()
	b.notifyInitialized(ctx, res, token, sid)
	return sid, 0, nil
}

func (b *RemoteMCPBackend) clearSession(key string) {
	b.mu.Lock()
	delete(b.sessions, key)
	b.mu.Unlock()
}

func (b *RemoteMCPBackend) notifyInitialized(ctx context.Context, res remoteMCPResolved, token, sessID string) {
	payload, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, res.cfg.url, bytes.NewReader(payload))
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+upstreamBearer(ctx, token))
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Content-Type", "application/json")
	if sessID != "" {
		req.Header.Set("Mcp-Session-Id", sessID)
	}
	resp, err := b.client.Do(req)
	if err != nil {
		return // 响应体与状态按计划忽略；失败由后续 RPC 错误面暴露
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
}

// doRPC 发出单次 JSON-RPC POST 并解析双帧响应（application/json 或 text/event-stream）。
// HTTP 401 以 status 信号返回（不回显响应体），由 callRPC 决定刷新重试。
func (b *RemoteMCPBackend) doRPC(ctx context.Context, res remoteMCPResolved, token, sessID, method string, params json.RawMessage, withID bool) remoteRPCResult {
	id := b.nextID.Add(1)
	reqObj := map[string]any{"jsonrpc": "2.0", "method": method}
	if withID {
		reqObj["id"] = id
	}
	if len(params) > 0 {
		var p any
		if err := json.Unmarshal(params, &p); err == nil {
			reqObj["params"] = p
		}
	}
	payload, err := json.Marshal(reqObj)
	if err != nil {
		return remoteRPCResult{err: fmt.Errorf("remote-mcp backend: %v", err)}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, res.cfg.url, bytes.NewReader(payload))
	if err != nil {
		return remoteRPCResult{err: fmt.Errorf("remote-mcp backend: upstream request invalid")}
	}
	req.Header.Set("Authorization", "Bearer "+upstreamBearer(ctx, token))
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Content-Type", "application/json")
	if sessID != "" {
		req.Header.Set("Mcp-Session-Id", sessID)
	}
	resp, err := b.client.Do(req)
	if err != nil {
		return remoteRPCResult{err: fmt.Errorf("remote-mcp backend: upstream request failed: %v", err)}
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	gotSession := strings.TrimSpace(resp.Header.Get("Mcp-Session-Id"))
	if resp.StatusCode == http.StatusUnauthorized {
		return remoteRPCResult{status: resp.StatusCode, sessionID: gotSession}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// 只带状态与可提取的错误消息，不回显完整响应体。
		msg := ""
		if env, perr := parseRemoteRPCEnvelope(raw, resp.Header.Get("Content-Type"), json.RawMessage(strconv.FormatInt(id, 10))); perr == nil && env != nil && env.Error != nil {
			msg = rpcErrorText(env.Error)
		}
		text := fmt.Sprintf("remote-mcp backend: upstream HTTP %d", resp.StatusCode)
		if msg != "" {
			text += ": " + msg
		}
		return remoteRPCResult{status: resp.StatusCode, sessionID: gotSession, err: fmt.Errorf("%s", text)}
	}
	env, perr := parseRemoteRPCEnvelope(raw, resp.Header.Get("Content-Type"), json.RawMessage(strconv.FormatInt(id, 10)))
	if perr != nil {
		return remoteRPCResult{status: resp.StatusCode, sessionID: gotSession, err: fmt.Errorf("remote-mcp backend: upstream response undecodable: %v", perr)}
	}
	return remoteRPCResult{env: env, status: resp.StatusCode, sessionID: gotSession}
}

func parseRemoteRPCEnvelope(raw []byte, contentType string, reqID json.RawMessage) (*remoteRPCEnvelope, error) {
	if strings.Contains(strings.ToLower(contentType), "text/event-stream") {
		var candidates []*remoteRPCEnvelope
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if payload == "" || payload == "[DONE]" {
				continue
			}
			var env remoteRPCEnvelope
			if err := json.Unmarshal([]byte(payload), &env); err != nil {
				continue
			}
			if env.Error != nil || len(env.Result) > 0 {
				candidates = append(candidates, &env)
			}
		}
		for _, env := range candidates {
			if string(bytes.TrimSpace(env.ID)) == string(bytes.TrimSpace(reqID)) {
				return env, nil
			}
		}
		if len(candidates) > 0 {
			return candidates[len(candidates)-1], nil
		}
		return nil, fmt.Errorf("remote-mcp backend: event-stream response has no result")
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("remote-mcp backend: empty response body")
	}
	var env remoteRPCEnvelope
	if err := json.Unmarshal(trimmed, &env); err != nil {
		return nil, err
	}
	return &env, nil
}
