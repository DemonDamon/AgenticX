package mcphost

// ED-029 企查查腿离线测试：会话型假 MCP 服务器（httptest 环回）驱动 remote-mcp backend
// 的发现/调用/会话过期/401 刷新/门控/租户隔离。业务驱动一律用改写后的假地址，
// agent.qcc.com 字面量只允许出现在定义原文断言（FR-1）。

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"

	connectorapi "github.com/agenticx/connector-runtime/api"
)

const (
	qccTenantA    = "tenant-a"
	qccTenantB    = "tenant-b"
	qccConnA      = "conn-qcc-a"
	qccConnB      = "conn-qcc-b"
	qccClientID   = "cli_fake_qcc"
	qccSecretA    = "fake-qcc-secret-a"
	qccSecretB    = "fake-qcc-secret-b"
	qccTokenPath  = "/oauth/token"
	qccMCPPath    = "/mcp/company/stream"
	qccFakeResult = "QCC-FAKE-RESULT keyword=Acme tool=company_search"
)

// ---- 租户感知替身存储（复用同包 fakeAPIConnections，不重定义） ----

type qichachaFakeStore struct {
	defs     []*connectorapi.Connector
	byTenant map[string]*fakeAPIConnections
}

func (s *qichachaFakeStore) ListDefinitions(context.Context, string) ([]*connectorapi.Connector, error) {
	return s.defs, nil
}

func (s *qichachaFakeStore) ConnectionsFor(tenant string) connectorapi.Connections {
	if c, ok := s.byTenant[tenant]; ok && c != nil {
		return c
	}
	return &fakeAPIConnections{}
}

func qichachaConns(id, connectorID string, scopes []string, secret string) *fakeAPIConnections {
	return &fakeAPIConnections{
		items: []connectorapi.ConnectionProjection{{
			ID: id, ConnectorID: connectorID, Name: "企查查假连接", AuthType: "oauth2",
			GrantedScopes: scopes,
		}},
		secret: connectorapi.ConnectionSecret{ClientID: qccClientID, ClientSecret: secret},
	}
}

func qichachaGoodConns(id, secret string) *fakeAPIConnections {
	return qichachaConns(id, "qichacha", []string{"qichacha.mcp.read"}, secret)
}

// ---- 定义装载 ----

func loadQichachaDefinitionRaw(t *testing.T) []byte {
	t.Helper()
	raw, err := os.ReadFile("../connectorstore/definitions/qichacha.json")
	if err != nil {
		t.Fatalf("读取 qichacha.json 定义失败: %v", err)
	}
	return raw
}

func qichachaDefForFake(t *testing.T, tokenURL string) *connectorapi.Connector {
	t.Helper()
	def, err := connectorapi.ParseConnector(loadQichachaDefinitionRaw(t))
	if err != nil {
		t.Fatalf("ParseConnector(qichacha.json) 失败: %v", err)
	}
	if def.Auth.OAuth2 == nil {
		t.Fatal("qichacha 定义缺少 oauth2 规格")
	}
	def.Auth.OAuth2.TokenURL = tokenURL
	return def
}

func qichachaRecord(tenantID, mcpURL, connID string) *ServerRecord {
	return &ServerRecord{
		Name: "qichacha", TenantID: tenantID, Transport: "streamable-http",
		BackendType: BackendRemoteMCP, Status: "active",
		BackendConfig: map[string]any{
			"url": mcpURL, "transport": "streamable-http",
			"connection_id": connID, "connector_id": "qichacha",
		},
	}
}

func qichachaBackend(def *connectorapi.Connector, byTenant map[string]*fakeAPIConnections) *RemoteMCPBackend {
	store := &qichachaFakeStore{defs: []*connectorapi.Connector{def}, byTenant: byTenant}
	return NewRemoteMCPBackend(store, nil, nil)
}

// ---- 会话型假 MCP 服务器 ----

type qichachaFakeOpts struct {
	expireFirstSession     bool
	failFirstToolsCall401  bool
	sseToolsCall           bool
	structured             bool
	inputRequiredToolsCall bool
}

type qichachaFakeCall struct {
	Method        string
	Path          string
	Authorization string
	SessionID     string
	ContentType   string
	Body          []byte
	RPCMethod     string
}

type qichachaFakeUpstream struct {
	server *httptest.Server
	opts   qichachaFakeOpts

	mu                sync.Mutex
	calls             []qichachaFakeCall
	seq               []string
	tokenSecrets      []string
	initCount         int
	toolsCallAttempts int
	toolsCallSuccess  int
	tokenSeq          int
	validSessions     map[string]bool
}

func newQichachaFakeUpstream(t *testing.T, opts qichachaFakeOpts) *qichachaFakeUpstream {
	t.Helper()
	f := &qichachaFakeUpstream{opts: opts, validSessions: map[string]bool{}}
	f.server = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.server.Close)
	return f
}

func (f *qichachaFakeUpstream) mcpURL() string   { return f.server.URL + qccMCPPath }
func (f *qichachaFakeUpstream) tokenURL() string { return f.server.URL + qccTokenPath }

func (f *qichachaFakeUpstream) record(call qichachaFakeCall, label string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call)
	f.seq = append(f.seq, label)
}

func (f *qichachaFakeUpstream) seqSnapshot() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.seq...)
}

func (f *qichachaFakeUpstream) totalCalls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func (f *qichachaFakeUpstream) tokenCallCount() int {
	n := 0
	for _, s := range f.seqSnapshot() {
		if s == "token" {
			n++
		}
	}
	return n
}

func (f *qichachaFakeUpstream) tokenSecretsSnapshot() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.tokenSecrets...)
}

func (f *qichachaFakeUpstream) counts() (initCount, attempts, success int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.initCount, f.toolsCallAttempts, f.toolsCallSuccess
}

func (f *qichachaFakeUpstream) callsWithMethod(method string) []qichachaFakeCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []qichachaFakeCall
	for _, c := range f.calls {
		if c.RPCMethod == method {
			out = append(out, c)
		}
	}
	return out
}

func (f *qichachaFakeUpstream) handle(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	switch r.URL.Path {
	case qccTokenPath:
		f.record(qichachaFakeCall{
			Method: r.Method, Path: r.URL.Path,
			ContentType: r.Header.Get("Content-Type"), Body: body,
		}, "token")
		f.handleToken(w, body)
	case qccMCPPath:
		var env struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.Unmarshal(body, &env)
		f.record(qichachaFakeCall{
			Method: r.Method, Path: r.URL.Path,
			Authorization: r.Header.Get("Authorization"),
			SessionID:     r.Header.Get("Mcp-Session-Id"),
			ContentType:   r.Header.Get("Content-Type"), Body: body,
			RPCMethod: env.Method,
		}, env.Method)
		f.handleMCP(w, r, env.ID, env.Method, body)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func (f *qichachaFakeUpstream) handleToken(w http.ResponseWriter, body []byte) {
	form, _ := url.ParseQuery(string(body))
	secret := form.Get("client_secret")
	f.mu.Lock()
	f.tokenSecrets = append(f.tokenSecrets, secret)
	f.mu.Unlock()
	suffix := ""
	switch secret {
	case qccSecretA:
		suffix = "a"
	case qccSecretB:
		suffix = "b"
	}
	w.Header().Set("Content-Type", "application/json")
	if form.Get("grant_type") != "client_credentials" || form.Get("client_id") != qccClientID || suffix == "" {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"invalid_client","error_description":"bad fake credentials"}`))
		return
	}
	f.mu.Lock()
	f.tokenSeq++
	seq := f.tokenSeq
	f.mu.Unlock()
	token := fmt.Sprintf("fake-token-%d-%s", seq, suffix)
	_, _ = w.Write([]byte(fmt.Sprintf(`{"access_token":%q,"token_type":"Bearer","expires_in":3600}`, token)))
}

func writeQichachaRPC(w http.ResponseWriter, id json.RawMessage, result any) {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func writeQichachaRPCError(w http.ResponseWriter, status int, id json.RawMessage, message string) {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	raw, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": id,
		"error": map[string]any{"code": -32000, "message": message},
	})
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(raw)
}

func (f *qichachaFakeUpstream) handleMCP(w http.ResponseWriter, r *http.Request, id json.RawMessage, method string, body []byte) {
	auth := r.Header.Get("Authorization")
	validToken := strings.HasPrefix(auth, "Bearer fake-token-")
	switch method {
	case "initialize":
		if !validToken {
			writeQichachaRPCError(w, http.StatusUnauthorized, id, "invalid token")
			return
		}
		f.mu.Lock()
		f.initCount++
		sid := fmt.Sprintf("session-%d", f.initCount)
		f.validSessions[sid] = true
		if f.opts.expireFirstSession && f.initCount == 1 {
			delete(f.validSessions, sid)
		}
		f.mu.Unlock()
		w.Header().Set("Mcp-Session-Id", sid)
		writeQichachaRPC(w, id, map[string]any{
			"protocolVersion": "2024-11-05",
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "fake-qichacha", "version": "1.0.0"},
		})
	case "notifications/initialized":
		w.WriteHeader(http.StatusAccepted)
	case "tools/list":
		if !validToken {
			writeQichachaRPCError(w, http.StatusUnauthorized, id, "invalid token")
			return
		}
		f.mu.Lock()
		valid := f.validSessions[r.Header.Get("Mcp-Session-Id")]
		f.mu.Unlock()
		if !valid {
			writeQichachaRPCError(w, http.StatusNotFound, id, "session not found")
			return
		}
		writeQichachaRPC(w, id, map[string]any{
			"tools": []any{
				map[string]any{
					"name":        "company_search",
					"description": "按关键词搜索企业（假企查查）",
					"inputSchema": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"keyword": map[string]any{"type": "string", "description": "搜索关键词"},
						},
						"required": []string{"keyword"},
					},
				},
			},
		})
	case "tools/call":
		f.mu.Lock()
		f.toolsCallAttempts++
		attempt := f.toolsCallAttempts
		f.mu.Unlock()
		if f.opts.failFirstToolsCall401 && attempt == 1 {
			writeQichachaRPCError(w, http.StatusUnauthorized, id, "token expired")
			return
		}
		if !validToken {
			writeQichachaRPCError(w, http.StatusUnauthorized, id, "invalid token")
			return
		}
		f.mu.Lock()
		valid := f.validSessions[r.Header.Get("Mcp-Session-Id")]
		f.mu.Unlock()
		if !valid {
			writeQichachaRPCError(w, http.StatusNotFound, id, "session not found")
			return
		}
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		var env struct {
			Params json.RawMessage `json:"params"`
		}
		_ = json.Unmarshal(body, &env)
		_ = json.Unmarshal(env.Params, &params)
		keyword, _ := params.Arguments["keyword"].(string)
		text := fmt.Sprintf("QCC-FAKE-RESULT keyword=%s tool=%s", keyword, params.Name)
		result := map[string]any{
			"content": []any{map[string]any{"type": "text", "text": text}},
			"isError": false,
		}
		if f.opts.inputRequiredToolsCall {
			result = map[string]any{
				"resultType": "input_required",
				"inputRequests": map[string]any{
					"confirm": map[string]any{"method": "elicitation/create"},
				},
			}
		}
		if f.opts.structured {
			result["structuredContent"] = map[string]any{"keyword": keyword, "hits": 1}
		}
		f.mu.Lock()
		f.toolsCallSuccess++
		f.mu.Unlock()
		if f.opts.sseToolsCall {
			if len(id) == 0 {
				id = json.RawMessage("null")
			}
			raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\",\"params\":{}}\n\n")
			_, _ = io.WriteString(w, "data: "+string(raw)+"\n\n")
			return
		}
		writeQichachaRPC(w, id, result)
	default:
		writeQichachaRPCError(w, http.StatusNotFound, id, "method not found")
	}
}

// ---- 断言助手 ----

func qichachaResultText(res CallResult) string {
	var parts []string
	for _, c := range res.Content {
		parts = append(parts, c.Text)
	}
	return strings.Join(parts, "\n")
}

func qichachaAssertSecretsHidden(t *testing.T, res CallResult) {
	t.Helper()
	text := qichachaResultText(res)
	for _, banned := range []string{qccSecretA, qccSecretB, "fake-token-"} {
		if strings.Contains(text, banned) {
			t.Fatalf("结果文本泄漏凭据/令牌 %q: %s", banned, text)
		}
	}
}

func qichachaCall(t *testing.T, b *RemoteMCPBackend, rec *ServerRecord) CallResult {
	t.Helper()
	res, err := b.CallTool(context.Background(), rec, "company_search", map[string]any{"keyword": "Acme"})
	if err != nil {
		t.Fatalf("CallTool 不应返回 err: %v", err)
	}
	return res
}

// ---- FR-1 定义形状与载体 ----

func TestQichachaDefinitionShape(t *testing.T) {
	raw := loadQichachaDefinitionRaw(t)
	if !strings.Contains(string(raw), "待真实段确认") {
		t.Fatal("定义原文须含「待真实段确认」占位标注")
	}
	def, err := connectorapi.ParseConnector(raw)
	if err != nil {
		t.Fatalf("ParseConnector(qichacha.json) 失败: %v", err)
	}
	if def.ID != "qichacha" {
		t.Errorf("id = %q, want qichacha", def.ID)
	}
	if def.BaseURL != "https://agent.qcc.com" {
		t.Errorf("baseUrl = %q, want https://agent.qcc.com", def.BaseURL)
	}
	if string(def.Auth.Type) != "oauth2" {
		t.Fatalf("auth.type = %q, want oauth2", string(def.Auth.Type))
	}
	if def.Auth.OAuth2 == nil {
		t.Fatal("auth.oauth2 缺失")
	}
	if def.Auth.OAuth2.Grant != "client_credentials" {
		t.Errorf("grant = %q, want client_credentials", def.Auth.OAuth2.Grant)
	}
	if def.Auth.OAuth2.TokenURL != "https://agent.qcc.com/oauth/token" {
		t.Errorf("tokenUrl = %q, want 同域占位字面量", def.Auth.OAuth2.TokenURL)
	}
	if len(def.Actions) != 1 {
		t.Fatalf("动作数 = %d, want 1", len(def.Actions))
	}
	a := def.Actions[0]
	if a.ID != "qichacha.mcp_stream" {
		t.Errorf("action id = %q, want qichacha.mcp_stream", a.ID)
	}
	if a.HTTP.Method != "POST" {
		t.Errorf("http.method = %q, want POST", a.HTTP.Method)
	}
	if a.HTTP.Path != "/mcp/company/stream" {
		t.Errorf("http.path = %q, want /mcp/company/stream", a.HTTP.Path)
	}
	if len(a.RequiredScopes) != 1 || a.RequiredScopes[0] != "qichacha.mcp.read" {
		t.Errorf("requiredScopes = %v, want [qichacha.mcp.read]", a.RequiredScopes)
	}

	// 与目录行 mcp_url 路径段同源断言（只读模板比对）。
	tmpl, err := os.ReadFile("../../../../../agenticx/runtime/connector_templates.json")
	if err != nil {
		t.Fatalf("读取 connector_templates.json 失败: %v", err)
	}
	idx := strings.Index(string(tmpl), `"stub:qichacha"`)
	if idx < 0 {
		t.Fatal("模板中未找到 stub:qichacha")
	}
	m := regexp.MustCompile(`"mcp_url"\s*:\s*"([^"]+)"`).FindStringSubmatch(string(tmpl)[idx:])
	if m == nil {
		t.Fatal("stub:qichacha 行未找到 mcp_url")
	}
	u, err := url.Parse(m[1])
	if err != nil {
		t.Fatalf("mcp_url 解析失败: %v", err)
	}
	if u.Path != a.HTTP.Path {
		t.Errorf("mcp_url 路径段 = %q, want 与定义 http.path %q 一致", u.Path, a.HTTP.Path)
	}
}

// ---- FR-2 工具发现 ----

func TestRemoteMCPListToolsDiscovery(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{})
	def := qichachaDefForFake(t, up.tokenURL())
	b := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: qichachaGoodConns(qccConnA, qccSecretA)})

	tools, err := b.ListTools(context.Background(), qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if err != nil {
		t.Fatalf("ListTools 失败: %v", err)
	}
	if len(tools) != 1 {
		t.Fatalf("工具数 = %d, want 恰 1 (%v)", len(tools), tools)
	}
	if tools[0].Name != "company_search" {
		t.Errorf("工具名 = %q, want company_search", tools[0].Name)
	}
	var schema struct {
		Type       string                       `json:"type"`
		Properties map[string]map[string]string `json:"properties"`
		Required   []string                     `json:"required"`
	}
	if err := json.Unmarshal(tools[0].InputSchema, &schema); err != nil {
		t.Fatalf("inputSchema 非 JSON: %v (%s)", err, tools[0].InputSchema)
	}
	if got := schema.Properties["keyword"]["type"]; got != "string" {
		t.Errorf("keyword 类型 = %q, want string", got)
	}
	if len(schema.Required) != 1 || schema.Required[0] != "keyword" {
		t.Errorf("required = %v, want [keyword]", schema.Required)
	}

	wantSeq := []string{"token", "initialize", "notifications/initialized", "tools/list"}
	gotSeq := up.seqSnapshot()
	if strings.Join(gotSeq, ",") != strings.Join(wantSeq, ",") {
		t.Fatalf("假服务器调用序 = %v, want %v", gotSeq, wantSeq)
	}
	listCalls := up.callsWithMethod("tools/list")
	if len(listCalls) != 1 {
		t.Fatalf("tools/list 应恰 1 次, got %d", len(listCalls))
	}
	if !strings.HasPrefix(listCalls[0].Authorization, "Bearer fake-token-") {
		t.Errorf("tools/list Authorization = %q, 未带假令牌", listCalls[0].Authorization)
	}
	if listCalls[0].SessionID != "session-1" {
		t.Errorf("tools/list Mcp-Session-Id = %q, want session-1", listCalls[0].SessionID)
	}
}

// ---- FR-3 调用往返与映射（JSON 帧 + structuredContent） ----

func TestRemoteMCPCallToolRoundTrip(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{structured: true})
	def := qichachaDefForFake(t, up.tokenURL())
	b := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: qichachaGoodConns(qccConnA, qccSecretA)})

	res := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if res.IsError {
		t.Fatalf("调用应成功: %s", qichachaResultText(res))
	}
	if len(res.Content) < 1 || res.Content[0].Type != "text" || res.Content[0].Text != qccFakeResult {
		t.Fatalf("首文本块不符: %+v", res.Content)
	}
	if len(res.Content) != 2 {
		t.Fatalf("structuredContent 应追加独立文本块, 共 %d 块 (%+v)", len(res.Content), res.Content)
	}
	var structured struct {
		Keyword string `json:"keyword"`
		Hits    int    `json:"hits"`
	}
	if err := json.Unmarshal([]byte(res.Content[1].Text), &structured); err != nil {
		t.Fatalf("structuredContent 块非 JSON: %v (%s)", err, res.Content[1].Text)
	}
	if structured.Keyword != "Acme" || structured.Hits != 1 {
		t.Fatalf("structuredContent 不符: %+v", structured)
	}
	qichachaAssertSecretsHidden(t, res)

	calls := up.callsWithMethod("tools/call")
	if len(calls) != 1 {
		t.Fatalf("tools/call 应恰 1 次, got %d", len(calls))
	}
	var env struct {
		Params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		} `json:"params"`
	}
	if err := json.Unmarshal(calls[0].Body, &env); err != nil {
		t.Fatalf("tools/call 请求体非 JSON: %v", err)
	}
	if env.Params.Name != "company_search" || env.Params.Arguments["keyword"] != "Acme" {
		t.Fatalf("tools/call 参数不符: %s", calls[0].Body)
	}
	if calls[0].SessionID != "session-1" {
		t.Errorf("tools/call Mcp-Session-Id = %q, want session-1", calls[0].SessionID)
	}
}

func TestRemoteMCPCallToolEventStreamFrame(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{sseToolsCall: true})
	def := qichachaDefForFake(t, up.tokenURL())
	b := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: qichachaGoodConns(qccConnA, qccSecretA)})

	res := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if res.IsError {
		t.Fatalf("SSE 帧调用应成功: %s", qichachaResultText(res))
	}
	if len(res.Content) != 1 || res.Content[0].Text != qccFakeResult {
		t.Fatalf("SSE 帧结果不符: %+v", res.Content)
	}
	qichachaAssertSecretsHidden(t, res)
}

// ---- FR-4 会话过期自愈 ----

func TestRemoteMCPSessionExpiryReinitializes(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{expireFirstSession: true})
	def := qichachaDefForFake(t, up.tokenURL())
	b := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: qichachaGoodConns(qccConnA, qccSecretA)})

	res := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if res.IsError {
		t.Fatalf("会话过期自愈后应成功: %s", qichachaResultText(res))
	}
	if len(res.Content) != 1 || res.Content[0].Text != qccFakeResult {
		t.Fatalf("自愈结果不符: %+v", res.Content)
	}
	initCount, attempts, success := up.counts()
	if initCount != 2 {
		t.Errorf("initialize 命中 = %d, want 2（恰一次重握手）", initCount)
	}
	if attempts != 2 || success != 1 {
		t.Errorf("tools/call attempts=%d success=%d, want 2/1", attempts, success)
	}
}

// ---- 401 恰一次令牌刷新重试 ----

func TestRemoteMCPTokenRefreshOn401(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{failFirstToolsCall401: true})
	def := qichachaDefForFake(t, up.tokenURL())
	b := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: qichachaGoodConns(qccConnA, qccSecretA)})

	res := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if res.IsError {
		t.Fatalf("401 刷新后应成功: %s", qichachaResultText(res))
	}
	if len(res.Content) != 1 || res.Content[0].Text != qccFakeResult {
		t.Fatalf("刷新重试结果不符: %+v", res.Content)
	}
	if n := up.tokenCallCount(); n != 2 {
		t.Errorf("令牌交换 = %d, want 2（初次 + 恰一次刷新）", n)
	}
	initCount, attempts, success := up.counts()
	if initCount != 1 {
		t.Errorf("initialize = %d, want 1（401 不重握手）", initCount)
	}
	if attempts != 2 || success != 1 {
		t.Errorf("tools/call attempts=%d success=%d, want 2/1", attempts, success)
	}
	calls := up.callsWithMethod("tools/call")
	if len(calls) == 2 {
		if !strings.Contains(calls[0].Authorization, "fake-token-1-") {
			t.Errorf("首次 tools/call Authorization = %q, want 含 fake-token-1-", calls[0].Authorization)
		}
		if !strings.Contains(calls[1].Authorization, "fake-token-2-") {
			t.Errorf("重试 tools/call Authorization = %q, want 刷新后的 fake-token-2-", calls[1].Authorization)
		}
	}
}

// ---- FR-5 凭据/定义/连接器/scope 门控（零上游调用） ----

func TestRemoteMCPMissingConnectionRefused(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{})
	def := qichachaDefForFake(t, up.tokenURL())
	b := qichachaBackend(def, map[string]*fakeAPIConnections{})

	res := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if !res.IsError || !strings.Contains(qichachaResultText(res), "连接凭据不可用") {
		t.Fatalf("缺连接应拒绝: %+v", res)
	}
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("缺连接时假上游总调用应为 0, got %d", n)
	}
}

func TestRemoteMCPConnectorMismatchRefused(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{})
	def := qichachaDefForFake(t, up.tokenURL())
	conns := qichachaConns(qccConnA, "feishu", []string{"qichacha.mcp.read"}, qccSecretA)
	b := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: conns})

	res := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if !res.IsError || !strings.Contains(qichachaResultText(res), "连接凭据不可用") {
		t.Fatalf("连接器错配应拒绝: %+v", res)
	}
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("连接器错配时假上游总调用应为 0, got %d", n)
	}
}

func TestRemoteMCPMissingDefinitionRefused(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{})
	store := &qichachaFakeStore{
		defs:     nil,
		byTenant: map[string]*fakeAPIConnections{qccTenantA: qichachaGoodConns(qccConnA, qccSecretA)},
	}
	b := NewRemoteMCPBackend(store, nil, nil)

	res := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if !res.IsError || !strings.Contains(qichachaResultText(res), "连接凭据不可用") {
		t.Fatalf("缺定义应拒绝: %+v", res)
	}
	if n := up.tokenCallCount(); n != 0 {
		t.Fatalf("缺定义时令牌端点应零命中, got %d", n)
	}
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("缺定义时假上游总调用应为 0, got %d", n)
	}
}

func TestRemoteMCPScopeDeniedBeforeUpstream(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{})
	def := qichachaDefForFake(t, up.tokenURL())
	conns := qichachaConns(qccConnA, "qichacha", []string{"other.read"}, qccSecretA)
	b := qichachaBackend(def, map[string]*fakeAPIConnections{qccTenantA: conns})
	rec := qichachaRecord(qccTenantA, up.mcpURL(), qccConnA)

	res := qichachaCall(t, b, rec)
	text := qichachaResultText(res)
	if !res.IsError || !strings.Contains(text, "连接凭据不可用") || !strings.Contains(text, "scope_denied") {
		t.Fatalf("未授予 scope 应以 scope_denied 拒绝: %+v", res)
	}
	if _, err := b.ListTools(context.Background(), rec); err == nil || !strings.Contains(err.Error(), "scope_denied") {
		t.Fatalf("ListTools 未授予 scope 应报错 scope_denied, got %v", err)
	}
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("scope 拒绝须发生在上游拨号前, 假上游总调用 got %d", n)
	}
}

// ---- 租户隔离：租户 A 的连接永不被租户 B 使用 ----

func TestRemoteMCPTenantIsolation(t *testing.T) {
	up := newQichachaFakeUpstream(t, qichachaFakeOpts{})
	def := qichachaDefForFake(t, up.tokenURL())
	b := qichachaBackend(def, map[string]*fakeAPIConnections{
		qccTenantA: qichachaGoodConns(qccConnA, qccSecretA),
		qccTenantB: qichachaGoodConns(qccConnB, qccSecretB),
	})

	// 以租户 B 记录引用租户 A 的连接 id：解析层拒绝，零调用。
	resB := qichachaCall(t, b, qichachaRecord(qccTenantB, up.mcpURL(), qccConnA))
	if !resB.IsError || !strings.Contains(qichachaResultText(resB), "连接凭据不可用") {
		t.Fatalf("跨租户引用连接应拒绝: %+v", resB)
	}
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("跨租户拒绝时假上游总调用应为 0, got %d", n)
	}

	// 租户 A 用自身连接成功（密钥 A），租户 B 用自身连接成功（密钥 B）。
	resA := qichachaCall(t, b, qichachaRecord(qccTenantA, up.mcpURL(), qccConnA))
	if resA.IsError {
		t.Fatalf("租户 A 调用应成功: %s", qichachaResultText(resA))
	}
	resB2 := qichachaCall(t, b, qichachaRecord(qccTenantB, up.mcpURL(), qccConnB))
	if resB2.IsError {
		t.Fatalf("租户 B 调用应成功: %s", qichachaResultText(resB2))
	}
	secrets := up.tokenSecretsSnapshot()
	if len(secrets) != 2 || secrets[0] != qccSecretA || secrets[1] != qccSecretB {
		t.Fatalf("令牌交换密钥序 = %v, want [A B]（各租户只用自身凭据）", secrets)
	}
	initCount, _, _ := up.counts()
	if initCount != 2 {
		t.Errorf("initialize = %d, want 2（租户隔离会话）", initCount)
	}
	calls := up.callsWithMethod("tools/call")
	if len(calls) == 2 {
		if calls[0].SessionID == calls[1].SessionID {
			t.Errorf("两租户不应共享会话 id: %q", calls[0].SessionID)
		}
		if !strings.Contains(calls[0].Authorization, "-a") || !strings.Contains(calls[1].Authorization, "-b") {
			t.Errorf("两租户令牌应分属 a/b: %q / %q", calls[0].Authorization, calls[1].Authorization)
		}
	}
}

// ---- FR-6 后端注册接线 ----

func TestRemoteMCPBackendTypeRegistered(t *testing.T) {
	b, err := NewBackend(BackendRemoteMCP)
	if err != nil {
		t.Fatalf("NewBackend(remote-mcp) 不应报错: %v", err)
	}
	if b.Name() != BackendRemoteMCP {
		t.Fatalf("Name() = %q, want %q", b.Name(), BackendRemoteMCP)
	}
	rec := qichachaRecord(qccTenantA, "https://example.invalid/mcp/company/stream", qccConnA)
	host := NewHost(nil, nil, nil, nil, nil)
	hb, err := host.backendFor(rec)
	if err != nil {
		t.Fatalf("backendFor(remote-mcp) 不应报错: %v", err)
	}
	res, err := hb.CallTool(context.Background(), rec, "company_search", map[string]any{"keyword": "Acme"})
	if err != nil {
		t.Fatalf("回落 backend CallTool 不应返回 err: %v", err)
	}
	if !res.IsError || !strings.Contains(qichachaResultText(res), "连接凭据不可用") {
		t.Fatalf("回落 backend 应返回凭据不可用工具级错误, got %+v", res)
	}
	if _, err := hb.ListTools(context.Background(), rec); err == nil || !strings.Contains(err.Error(), "连接凭据不可用") {
		t.Fatalf("回落 backend ListTools 应报错凭据不可用, got %v", err)
	}
}
