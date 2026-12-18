package mcphost

// ED-028 飞书企业连接器定义离线测试：复用同包 fakeConnectorStore/fakeAPIConnections/
// connectorRecord 替身（不重定义），以 httptest 假飞书上游驱动五类操作与门控。
// 全程只打环回假上游与内存替身，不连 open.feishu.cn、不读真实连接行。
// 反向隔离（企业连接永不被个人面消费）由代码分界成立：本 backend 只经
// ConnectorStore.ListDefinitions/ConnectionsFor 取企业定义与连接，从不读取
// ~/.agenticx/feishu_binding.json 或 lark-cli 子进程面，故不加运行期反向测试。

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	connectorapi "github.com/agenticx/connector-runtime/api"
)

const (
	feishuFakeTenantID    = "tenant-a"
	feishuOtherTenantID   = "tenant-b"
	feishuReadConnID      = "conn-feishu-read"
	feishuFullConnID      = "conn-feishu-full"
	feishuFakeClientID    = "cli_fake_app_id"
	syntheticAppValue     = "fake-app-secret"
	syntheticTenantValue  = "fake-tenant-token"
	feishuTokenPathSuffix = "/auth/v3/tenant_access_token/internal"
)

// ---- 租户感知的替身存储（在既有替身之上按租户分发连接视图） ----

type feishuFakeStore struct {
	defs     []*connectorapi.Connector
	byTenant map[string]*fakeAPIConnections
}

func (s *feishuFakeStore) ListDefinitions(context.Context, string) ([]*connectorapi.Connector, error) {
	return s.defs, nil
}

func (s *feishuFakeStore) ConnectionsFor(tenant string) connectorapi.Connections {
	if c, ok := s.byTenant[tenant]; ok && c != nil {
		return c
	}
	return &fakeAPIConnections{}
}

func feishuFakeConnectionSecret() connectorapi.ConnectionSecret {
	return connectorapi.ConnectionSecret{ClientID: feishuFakeClientID, ClientSecret: syntheticAppValue}
}

func feishuReadConns() *fakeAPIConnections {
	return &fakeAPIConnections{
		items: []connectorapi.ConnectionProjection{{
			ID: feishuReadConnID, ConnectorID: "feishu", Name: "飞书只读连接", AuthType: "oauth2",
			GrantedScopes: []string{"feishu.wiki.read", "feishu.docs.read", "feishu.mail.read", "feishu.calendar.read"},
		}},
		secret: feishuFakeConnectionSecret(),
	}
}

func feishuFullConns() *fakeAPIConnections {
	return &fakeAPIConnections{
		items: []connectorapi.ConnectionProjection{{
			ID: feishuFullConnID, ConnectorID: "feishu", Name: "飞书全权连接", AuthType: "oauth2",
			GrantedScopes: []string{"feishu.wiki.read", "feishu.docs.read", "feishu.mail.read", "feishu.calendar.read", "feishu.im.send", "feishu.im.history.read"},
		}},
		secret: feishuFakeConnectionSecret(),
	}
}

func feishuTenantRecord(tenantID string) *ServerRecord {
	rec := connectorRecord()
	rec.TenantID = tenantID
	return rec
}

// ---- 定义装载 ----

func loadFeishuDefinitionRaw(t *testing.T) []byte {
	t.Helper()
	raw, err := os.ReadFile("../connectorstore/definitions/feishu.json")
	if err != nil {
		t.Fatalf("读取 feishu.json 定义失败: %v", err)
	}
	return raw
}

func loadFeishuDefinitionForFake(t *testing.T, baseURL string) *connectorapi.Connector {
	t.Helper()
	def, err := connectorapi.ParseConnector(loadFeishuDefinitionRaw(t))
	if err != nil {
		t.Fatalf("ParseConnector(feishu.json) 失败: %v", err)
	}
	if def.Auth.OAuth2 == nil {
		t.Fatal("feishu 定义缺少 oauth2 规格")
	}
	def.BaseURL = baseURL
	def.Auth.OAuth2.TokenURL = baseURL + feishuTokenPathSuffix
	return def
}

func feishuBackend(def *connectorapi.Connector, connsByTenant map[string]*fakeAPIConnections) *ConnectorBackend {
	store := &feishuFakeStore{
		defs:     []*connectorapi.Connector{def},
		byTenant: connsByTenant,
	}
	return NewConnectorBackend(store, nil, true)
}

// ---- 假飞书上游 ----

type feishuFakeCall struct {
	Method        string
	Path          string
	Query         url.Values
	Authorization string
	ContentType   string
	Body          []byte
}

type feishuFakeUpstream struct {
	server *httptest.Server

	mu         sync.Mutex
	calls      []feishuFakeCall
	tokenCalls []feishuFakeCall
}

func newFeishuFakeUpstream(t *testing.T) *feishuFakeUpstream {
	t.Helper()
	f := &feishuFakeUpstream{}
	f.server = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.server.Close)
	return f
}

func (f *feishuFakeUpstream) url() string { return f.server.URL }

func (f *feishuFakeUpstream) snapshot() []feishuFakeCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]feishuFakeCall, len(f.calls))
	copy(out, f.calls)
	return out
}

func (f *feishuFakeUpstream) totalCalls() int { return len(f.snapshot()) }

func (f *feishuFakeUpstream) tokenCallCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.tokenCalls)
}

func (f *feishuFakeUpstream) businessCalls() []feishuFakeCall {
	var out []feishuFakeCall
	for _, c := range f.snapshot() {
		if !strings.HasSuffix(c.Path, feishuTokenPathSuffix) {
			out = append(out, c)
		}
	}
	return out
}

func (f *feishuFakeUpstream) lastTokenCall(t *testing.T) feishuFakeCall {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.tokenCalls) == 0 {
		t.Fatal("假上游未收到令牌交换请求")
	}
	return f.tokenCalls[len(f.tokenCalls)-1]
}

func (f *feishuFakeUpstream) handle(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	call := feishuFakeCall{
		Method:        r.Method,
		Path:          r.URL.EscapedPath(),
		Query:         r.URL.Query(),
		Authorization: r.Header.Get("Authorization"),
		ContentType:   r.Header.Get("Content-Type"),
		Body:          body,
	}
	f.mu.Lock()
	f.calls = append(f.calls, call)
	if strings.HasSuffix(call.Path, feishuTokenPathSuffix) {
		f.tokenCalls = append(f.tokenCalls, call)
	}
	f.mu.Unlock()

	writeJSON := func(status int, payload string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, payload)
	}

	if strings.HasSuffix(call.Path, feishuTokenPathSuffix) {
		var reqBody map[string]any
		if err := json.Unmarshal(body, &reqBody); err != nil {
			writeJSON(http.StatusBadRequest, `{"code":40001,"msg":"bad json"}`)
			return
		}
		if reqBody["app_id"] != feishuFakeClientID || reqBody["app_secret"] != syntheticAppValue {
			writeJSON(http.StatusOK, `{"code":10014,"msg":"invalid app credentials"}`)
			return
		}
		writeJSON(http.StatusOK, `{"code":0,"tenant_access_token":"`+syntheticTenantValue+`","expire":7200}`)
		return
	}

	if call.Authorization != "Bearer "+syntheticTenantValue {
		writeJSON(http.StatusUnauthorized, `{"code":99991661,"msg":"invalid token"}`)
		return
	}

	path := call.Path
	switch {
	case call.Method == http.MethodPost && strings.HasPrefix(path, "/wiki/v2/spaces/") && strings.HasSuffix(path, "/nodes/search"):
		writeJSON(http.StatusOK, `{"code":0,"data":{"items":[{"node_token":"node_fake_1","title":"Fake Node","obj_token":"obj_fake_1","obj_type":"docx"}],"page_token":"wiki-page-2"}}`)
	case call.Method == http.MethodGet && strings.HasPrefix(path, "/docx/v1/documents/") && strings.HasSuffix(path, "/raw_content"):
		writeJSON(http.StatusOK, `{"code":0,"data":{"content":"FEISHU-DOC-TEXT"}}`)
	case call.Method == http.MethodGet && strings.HasPrefix(path, "/docx/v1/documents/"):
		writeJSON(http.StatusOK, `{"code":0,"data":{"document_id":"doc_fake_1","title":"Fake Doc","revision_id":7}}`)
	case call.Method == http.MethodGet && strings.HasPrefix(path, "/im/v1/chats/") && strings.HasSuffix(path, "/messages"):
		writeJSON(http.StatusOK, `{"code":0,"data":{"items":[{"message_id":"om_hist_1","chat_id":"oc_fake_1","msg_type":"text","content":"历史结论消息","create_time":"1700000000"}],"has_more":false,"page_token":""}}`)
	case call.Method == http.MethodGet && strings.HasPrefix(path, "/mail/v1/user_mailboxes/") && strings.HasSuffix(path, "/messages"):
		if call.Query.Get("page_token") == "mail-page-2" {
			writeJSON(http.StatusOK, `{"code":0,"data":{"messages":[{"id":"mail_fake_2","subject":"Second"}],"has_more":false,"page_token":""}}`)
		} else if call.Query.Get("page_token") == "" {
			writeJSON(http.StatusOK, `{"code":0,"data":{"messages":[{"id":"mail_fake_1","subject":"First"}],"has_more":true,"page_token":"mail-page-2"}}`)
		} else {
			writeJSON(http.StatusBadRequest, `{"code":40001,"msg":"unknown page_token"}`)
		}
	case call.Method == http.MethodGet && strings.HasPrefix(path, "/calendar/v4/calendars/") && strings.HasSuffix(path, "/events"):
		writeJSON(http.StatusOK, `{"code":0,"data":{"items":[{"event_id":"evt_fake_1","summary":"Fake Event","start_time":{"timestamp":"1700000000"},"end_time":{"timestamp":"1700003600"}}]}}`)
	case call.Method == http.MethodPost && path == "/im/v1/messages":
		writeJSON(http.StatusOK, `{"code":0,"data":{"message_id":"om_fake_1"}}`)
	default:
		writeJSON(http.StatusNotFound, `{"code":40404,"msg":"not found"}`)
	}
}

// ---- 调用与断言助手 ----

func feishuExecute(t *testing.T, b *ConnectorBackend, rec *ServerRecord, actionID, connID string, input map[string]any) CallResult {
	t.Helper()
	args := map[string]any{"actionId": actionID, "input": input}
	if connID != "" {
		args["connectionId"] = connID
	}
	res, err := b.CallTool(context.Background(), rec, "execute_action", args)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

type feishuEnvelope struct {
	ExecutionID string          `json:"executionId"`
	StatusCode  int             `json:"statusCode"`
	Body        json.RawMessage `json:"body"`
}

func feishuDecodeBody[T any](t *testing.T, res CallResult) T {
	t.Helper()
	var out T
	if res.IsError {
		t.Fatalf("执行应成功，却返回错误: %s (metadata=%v)", res.Content[0].Text, res.Metadata)
	}
	var env feishuEnvelope
	if err := json.Unmarshal([]byte(res.Content[0].Text), &env); err != nil {
		t.Fatalf("结果文本非预期 envelope JSON: %v text=%s", err, res.Content[0].Text)
	}
	if len(env.Body) == 0 {
		t.Fatalf("结果 envelope 缺 body: %s", res.Content[0].Text)
	}
	if err := json.Unmarshal(env.Body, &out); err != nil {
		t.Fatalf("body 解码失败: %v body=%s", err, string(env.Body))
	}
	return out
}

func feishuAssertOKMetadata(t *testing.T, res CallResult, actionID string) {
	t.Helper()
	if res.IsError {
		t.Fatalf("执行应成功: %s", res.Content[0].Text)
	}
	m := res.Metadata
	if m["connector_action_id"] != actionID {
		t.Errorf("connector_action_id = %v, want %q (metadata=%v)", m["connector_action_id"], actionID, m)
	}
	if m["connector_status"] != connectorapi.AuditStatusOK {
		t.Errorf("connector_status = %v, want ok (metadata=%v)", m["connector_status"], m)
	}
	if m["connector_id"] != "feishu" {
		t.Errorf("connector_id = %v, want feishu (metadata=%v)", m["connector_id"], m)
	}
}

func feishuAssertDenied(t *testing.T, res CallResult, actionID, wantCode string) {
	t.Helper()
	if !res.IsError {
		t.Fatalf("应返回工具级错误: %s", res.Content[0].Text)
	}
	m := res.Metadata
	if m["connector_error_code"] != wantCode {
		t.Errorf("connector_error_code = %v, want %q (metadata=%v)", m["connector_error_code"], wantCode, m)
	}
	if m["connector_status"] != connectorapi.AuditStatusDenied {
		t.Errorf("connector_status = %v, want denied (metadata=%v)", m["connector_status"], m)
	}
	if m["connector_action_id"] != actionID {
		t.Errorf("connector_action_id = %v, want %q (metadata=%v)", m["connector_action_id"], actionID, m)
	}
}

func feishuAssertTokenExchange(t *testing.T, up *feishuFakeUpstream) {
	t.Helper()
	call := up.lastTokenCall(t)
	if call.Method != http.MethodPost {
		t.Errorf("令牌交换方法 = %s, want POST", call.Method)
	}
	if !strings.HasSuffix(call.Path, feishuTokenPathSuffix) {
		t.Errorf("令牌交换路径 = %s, want 后缀 %s", call.Path, feishuTokenPathSuffix)
	}
	if !strings.Contains(call.ContentType, "application/json") {
		t.Errorf("令牌交换 Content-Type = %q, want 含 application/json", call.ContentType)
	}
	var reqBody map[string]any
	if err := json.Unmarshal(call.Body, &reqBody); err != nil {
		t.Fatalf("令牌交换请求体非 JSON: %v body=%s", err, string(call.Body))
	}
	if len(reqBody) != 2 {
		t.Fatalf("令牌交换请求体应恰有两字段 {app_id, app_secret}，实际 %v", reqBody)
	}
	if reqBody["app_id"] != feishuFakeClientID {
		t.Errorf("app_id = %v, want %q", reqBody["app_id"], feishuFakeClientID)
	}
	if reqBody["app_secret"] != syntheticAppValue {
		t.Errorf("app_secret 与替身连接密钥不符")
	}
}

func feishuAssertSecretsHidden(t *testing.T, res CallResult) {
	t.Helper()
	text := res.Content[0].Text
	if strings.Contains(text, syntheticAppValue) {
		t.Fatal("结果文本泄漏 app_secret")
	}
	if strings.Contains(text, syntheticTenantValue) {
		t.Fatal("结果文本泄漏 tenant_access_token")
	}
}

// ---- FR-1 定义形状与目录接线 ----

func TestFeishuDefinitionShape(t *testing.T) {
	raw := loadFeishuDefinitionRaw(t)
	def, err := connectorapi.ParseConnector(raw)
	if err != nil {
		t.Fatalf("ParseConnector(feishu.json) 失败: %v", err)
	}
	if def.ID != "feishu" {
		t.Errorf("id = %q, want feishu", def.ID)
	}
	if def.BaseURL != "https://open.feishu.cn/open-apis" {
		t.Errorf("baseUrl = %q, want https://open.feishu.cn/open-apis", def.BaseURL)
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
	if !strings.HasSuffix(def.Auth.OAuth2.TokenURL, "/auth/v3/tenant_access_token/internal") {
		t.Errorf("tokenUrl = %q, 应以 /auth/v3/tenant_access_token/internal 结尾", def.Auth.OAuth2.TokenURL)
	}
	if def.Auth.OAuth2.TokenRequestStyle != "json_app_credentials" {
		t.Errorf("tokenRequestStyle = %q, want json_app_credentials", def.Auth.OAuth2.TokenRequestStyle)
	}

	type wantAction struct {
		opType string
		scopes []string
		method string
		path   string
	}
	want := map[string]wantAction{
		"feishu.search_wiki_nodes":    {"read", []string{"feishu.wiki.read"}, "POST", "/wiki/v2/spaces/{space_id}/nodes/search"},
		"feishu.read_document":        {"read", []string{"feishu.docs.read"}, "GET", "/docx/v1/documents/{document_id}/raw_content"},
		"feishu.list_mail_messages":   {"read", []string{"feishu.mail.read"}, "GET", "/mail/v1/user_mailboxes/{user_mailbox_id}/messages"},
		"feishu.list_calendar_events": {"read", []string{"feishu.calendar.read"}, "GET", "/calendar/v4/calendars/{calendar_id}/events"},
		"feishu.send_message":         {"write", []string{"feishu.im.send"}, "POST", "/im/v1/messages"},
		"feishu.get_document_meta":    {"read", []string{"feishu.docs.read"}, "GET", "/docx/v1/documents/{document_id}"},
		"feishu.list_chat_messages":   {"read", []string{"feishu.im.history.read"}, "GET", "/im/v1/chats/{chat_id}/messages"},
	}
	if len(def.Actions) != len(want) {
		t.Fatalf("动作数 = %d, want %d (%v)", len(def.Actions), len(want), def.Actions)
	}
	for _, a := range def.Actions {
		w, ok := want[a.ID]
		if !ok {
			t.Errorf("意外动作 %q", a.ID)
			continue
		}
		if a.OperationType != w.opType {
			t.Errorf("%s operationType = %q, want %q", a.ID, a.OperationType, w.opType)
		}
		if len(a.RequiredScopes) != len(w.scopes) {
			t.Errorf("%s requiredScopes = %v, want %v", a.ID, a.RequiredScopes, w.scopes)
		} else {
			for i := range w.scopes {
				if a.RequiredScopes[i] != w.scopes[i] {
					t.Errorf("%s requiredScopes[%d] = %q, want %q", a.ID, i, a.RequiredScopes[i], w.scopes[i])
				}
			}
		}
		if a.HTTP.Method != w.method {
			t.Errorf("%s http.method = %q, want %q", a.ID, a.HTTP.Method, w.method)
		}
		if a.HTTP.Path != w.path {
			t.Errorf("%s http.path = %q, want %q", a.ID, a.HTTP.Path, w.path)
		}
	}

	// search_actions 目录接线：能列全部动作（只作目录证据，不冒充操作已验）。
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})
	res, err := b.CallTool(context.Background(), feishuTenantRecord(feishuFakeTenantID), "search_actions", map[string]any{"connectorId": "feishu"})
	if err != nil {
		t.Fatal(err)
	}
	if res.IsError {
		t.Fatalf("search_actions 应成功: %s", res.Content[0].Text)
	}
	var summaries []struct {
		ID             string   `json:"id"`
		ConnectorID    string   `json:"connectorId"`
		OperationType  string   `json:"operationType"`
		RequiredScopes []string `json:"requiredScopes"`
	}
	if err := json.Unmarshal([]byte(res.Content[0].Text), &summaries); err != nil {
		t.Fatalf("search_actions 结果非 JSON 数组: %v (%s)", err, res.Content[0].Text)
	}
	if len(summaries) != len(want) {
		t.Fatalf("search_actions 返回 %d 个动作, want %d: %s", len(summaries), len(want), res.Content[0].Text)
	}
	for _, s := range summaries {
		if _, ok := want[s.ID]; !ok {
			t.Errorf("search_actions 含意外动作 %q", s.ID)
		}
		if s.ConnectorID != "feishu" {
			t.Errorf("%s connectorId = %q, want feishu", s.ID, s.ConnectorID)
		}
	}
}

// ---- FR-2 知识库检索 ----

func TestFeishuWikiSearchAgainstFake(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.search_wiki_nodes", feishuReadConnID, map[string]any{
		"space_id": "space_fake_1",
		"body":     map[string]any{"query": "quarterly plan"},
	})
	feishuAssertOKMetadata(t, res, "feishu.search_wiki_nodes")
	feishuAssertSecretsHidden(t, res)

	body := feishuDecodeBody[struct {
		Code int `json:"code"`
		Data struct {
			Items []struct {
				NodeToken string `json:"node_token"`
				Title     string `json:"title"`
				ObjToken  string `json:"obj_token"`
				ObjType   string `json:"obj_type"`
			} `json:"items"`
			PageToken string `json:"page_token"`
		} `json:"data"`
	}](t, res)
	if len(body.Data.Items) != 1 || body.Data.Items[0].NodeToken != "node_fake_1" {
		t.Fatalf("wiki items 不符: %+v", body.Data.Items)
	}
	if body.Data.PageToken != "wiki-page-2" {
		t.Errorf("page_token = %q, want wiki-page-2", body.Data.PageToken)
	}

	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 1 {
		t.Fatalf("业务端点应只被调用 1 次, got %d (%v)", len(biz), up.snapshot())
	}
	c := biz[0]
	if c.Method != http.MethodPost || c.Path != "/wiki/v2/spaces/space_fake_1/nodes/search" {
		t.Errorf("业务请求形状不符: %s %s", c.Method, c.Path)
	}
	if c.Authorization != "Bearer "+syntheticTenantValue {
		t.Errorf("Authorization = %q, 未带假租户令牌", c.Authorization)
	}
	var reqBody map[string]any
	if err := json.Unmarshal(c.Body, &reqBody); err != nil {
		t.Fatalf("wiki 请求体非 JSON: %v", err)
	}
	if reqBody["query"] != "quarterly plan" {
		t.Errorf("wiki 请求体 query = %v, want quarterly plan (body=%s)", reqBody["query"], string(c.Body))
	}
}

// ---- FR-3 云文档单篇读取 ----

func TestFeishuReadDocumentAgainstFake(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.read_document", feishuReadConnID, map[string]any{
		"document_id": "doc_fake_1",
	})
	feishuAssertOKMetadata(t, res, "feishu.read_document")
	feishuAssertSecretsHidden(t, res)

	body := feishuDecodeBody[struct {
		Code int `json:"code"`
		Data struct {
			Content string `json:"content"`
		} `json:"data"`
	}](t, res)
	if body.Data.Content != "FEISHU-DOC-TEXT" {
		t.Fatalf("content = %q, want FEISHU-DOC-TEXT", body.Data.Content)
	}

	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 1 {
		t.Fatalf("业务端点应只被调用 1 次, got %d", len(biz))
	}
	c := biz[0]
	if c.Method != http.MethodGet || c.Path != "/docx/v1/documents/doc_fake_1/raw_content" {
		t.Errorf("业务请求形状不符: %s %s", c.Method, c.Path)
	}
	if c.Authorization != "Bearer "+syntheticTenantValue {
		t.Errorf("Authorization = %q, 未带假租户令牌", c.Authorization)
	}
}

// ---- FR-4 邮箱列表与分页 ----

func TestFeishuListMailPaginationAgainstFake(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})
	rec := feishuTenantRecord(feishuFakeTenantID)

	type mailBody struct {
		Code int `json:"code"`
		Data struct {
			Messages []struct {
				ID string `json:"id"`
			} `json:"messages"`
			HasMore   bool   `json:"has_more"`
			PageToken string `json:"page_token"`
		} `json:"data"`
	}

	res1 := feishuExecute(t, b, rec, "feishu.list_mail_messages", feishuReadConnID, map[string]any{
		"user_mailbox_id": "mb_fake_1",
	})
	feishuAssertOKMetadata(t, res1, "feishu.list_mail_messages")
	body1 := feishuDecodeBody[mailBody](t, res1)
	if len(body1.Data.Messages) != 1 || body1.Data.Messages[0].ID != "mail_fake_1" {
		t.Fatalf("第一页 messages 不符: %+v", body1.Data.Messages)
	}
	if !body1.Data.HasMore || body1.Data.PageToken != "mail-page-2" {
		t.Fatalf("第一页分页字段不符: has_more=%v page_token=%q", body1.Data.HasMore, body1.Data.PageToken)
	}

	res2 := feishuExecute(t, b, rec, "feishu.list_mail_messages", feishuReadConnID, map[string]any{
		"user_mailbox_id": "mb_fake_1",
		"page_token":      body1.Data.PageToken,
	})
	feishuAssertOKMetadata(t, res2, "feishu.list_mail_messages")
	body2 := feishuDecodeBody[mailBody](t, res2)
	if len(body2.Data.Messages) != 1 || body2.Data.Messages[0].ID != "mail_fake_2" {
		t.Fatalf("第二页 messages 不符: %+v", body2.Data.Messages)
	}
	if body2.Data.HasMore {
		t.Errorf("第二页 has_more 应为 false")
	}

	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 2 {
		t.Fatalf("业务端点应被调用 2 次, got %d", len(biz))
	}
	if biz[0].Method != http.MethodGet || biz[0].Path != "/mail/v1/user_mailboxes/mb_fake_1/messages" {
		t.Errorf("第一页请求形状不符: %s %s", biz[0].Method, biz[0].Path)
	}
	if biz[0].Query.Get("page_token") != "" {
		t.Errorf("第一页不应带 page_token, got %q", biz[0].Query.Get("page_token"))
	}
	if biz[1].Query.Get("page_token") != "mail-page-2" {
		t.Errorf("第二页 page_token = %q, want mail-page-2", biz[1].Query.Get("page_token"))
	}
	for _, c := range biz {
		if c.Authorization != "Bearer "+syntheticTenantValue {
			t.Errorf("Authorization = %q, 未带假租户令牌", c.Authorization)
		}
	}
}

// ---- FR-5 日历议程 ----

func TestFeishuListCalendarAgainstFake(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.list_calendar_events", feishuReadConnID, map[string]any{
		"calendar_id": "cal_fake_1",
		"start_time":  "1700000000",
		"end_time":    "1700003600",
	})
	feishuAssertOKMetadata(t, res, "feishu.list_calendar_events")
	feishuAssertSecretsHidden(t, res)

	body := feishuDecodeBody[struct {
		Code int `json:"code"`
		Data struct {
			Items []struct {
				EventID string `json:"event_id"`
				Summary string `json:"summary"`
			} `json:"items"`
		} `json:"data"`
	}](t, res)
	if len(body.Data.Items) != 1 || body.Data.Items[0].EventID != "evt_fake_1" {
		t.Fatalf("calendar items 不符: %+v", body.Data.Items)
	}

	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 1 {
		t.Fatalf("业务端点应只被调用 1 次, got %d", len(biz))
	}
	c := biz[0]
	if c.Method != http.MethodGet || c.Path != "/calendar/v4/calendars/cal_fake_1/events" {
		t.Errorf("业务请求形状不符: %s %s", c.Method, c.Path)
	}
	if c.Query.Get("start_time") != "1700000000" || c.Query.Get("end_time") != "1700003600" {
		t.Errorf("日历窗口 query 不符: start_time=%q end_time=%q", c.Query.Get("start_time"), c.Query.Get("end_time"))
	}
	if c.Authorization != "Bearer "+syntheticTenantValue {
		t.Errorf("Authorization = %q, 未带假租户令牌", c.Authorization)
	}
}

// ---- FR-6 发消息门控 ----

func TestFeishuSendBlockedWithoutScope(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.send_message", feishuReadConnID, map[string]any{
		"receive_id_type": "open_id",
		"body": map[string]any{
			"receive_id": "ou_fake_1",
			"msg_type":   "text",
			"content":    `{"text":"hello"}`,
		},
	})
	feishuAssertDenied(t, res, "feishu.send_message", "scope_denied")
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("未授予 scope 时假上游总调用数应为 0（含令牌端点），实际 %d: %v", n, up.snapshot())
	}
}

func TestFeishuSendWithScopeAgainstFake(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuFullConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.send_message", feishuFullConnID, map[string]any{
		"receive_id_type": "open_id",
		"body": map[string]any{
			"receive_id": "ou_fake_1",
			"msg_type":   "text",
			"content":    `{"text":"hello feishu"}`,
		},
	})
	feishuAssertOKMetadata(t, res, "feishu.send_message")
	feishuAssertSecretsHidden(t, res)

	body := feishuDecodeBody[struct {
		Code int `json:"code"`
		Data struct {
			MessageID string `json:"message_id"`
		} `json:"data"`
	}](t, res)
	if body.Data.MessageID != "om_fake_1" {
		t.Fatalf("message_id = %q, want om_fake_1", body.Data.MessageID)
	}

	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 1 {
		t.Fatalf("业务端点应只被调用 1 次, got %d", len(biz))
	}
	c := biz[0]
	if c.Method != http.MethodPost || c.Path != "/im/v1/messages" {
		t.Errorf("业务请求形状不符: %s %s", c.Method, c.Path)
	}
	if c.Query.Get("receive_id_type") != "open_id" {
		t.Errorf("receive_id_type query = %q, want open_id", c.Query.Get("receive_id_type"))
	}
	if c.Authorization != "Bearer "+syntheticTenantValue {
		t.Errorf("Authorization = %q, 未带假租户令牌", c.Authorization)
	}
	var reqBody struct {
		ReceiveID string `json:"receive_id"`
		MsgType   string `json:"msg_type"`
		Content   string `json:"content"`
	}
	if err := json.Unmarshal(c.Body, &reqBody); err != nil {
		t.Fatalf("send_message 请求体非 JSON: %v body=%s", err, string(c.Body))
	}
	if reqBody.ReceiveID != "ou_fake_1" || reqBody.MsgType != "text" {
		t.Errorf("send_message 请求体不符: receive_id=%q msg_type=%q", reqBody.ReceiveID, reqBody.MsgType)
	}
	var content struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal([]byte(reqBody.Content), &content); err != nil {
		t.Fatalf("content 应为可解 JSON 字符串: %v content=%q", err, reqBody.Content)
	}
	if content.Text != "hello feishu" {
		t.Errorf("content.text = %q, want hello feishu", content.Text)
	}
}

// ---- FR-7 租户与个人面隔离 ----

func TestFeishuCrossTenantConnectionRefused(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	// 连接只登记在 tenant-a 名下；以 tenant-b 记录调用同一连接 id 应被解析层拒绝。
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuOtherTenantID), "feishu.search_wiki_nodes", feishuReadConnID, map[string]any{
		"space_id": "space_fake_1",
		"body":     map[string]any{"query": "x"},
	})
	feishuAssertDenied(t, res, "feishu.search_wiki_nodes", "connection_not_found")
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("跨租户调用假上游总调用数应为 0，实际 %d", n)
	}
}

func TestFeishuPersonalBindingDoesNotSatisfyEnterpriseCall(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	bindingDir := filepath.Join(home, ".agenticx")
	if err := os.MkdirAll(bindingDir, 0o755); err != nil {
		t.Fatal(err)
	}
	binding := []byte(`{"app_id":"personal_fake_app","open_id":"ou_personal_fake"}`)
	if err := os.WriteFile(filepath.Join(bindingDir, "feishu_binding.json"), binding, 0o600); err != nil {
		t.Fatal(err)
	}

	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	// 企业替身存储无任何连接：个人绑定文件存在永不产生企业连接行。
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: {secret: feishuFakeConnectionSecret()}})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.search_wiki_nodes", feishuReadConnID, map[string]any{
		"space_id": "space_fake_1",
		"body":     map[string]any{"query": "x"},
	})
	feishuAssertDenied(t, res, "feishu.search_wiki_nodes", "connection_not_found")
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("仅有个人绑定时假上游总调用数应为 0，实际 %d", n)
	}
}

// ---- FR-8 令牌交换缓存与秘密不外泄 ----

func TestFeishuTokenExchangeOnceAndSecretsHidden(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})
	rec := feishuTenantRecord(feishuFakeTenantID)

	res1 := feishuExecute(t, b, rec, "feishu.search_wiki_nodes", feishuReadConnID, map[string]any{
		"space_id": "space_fake_1",
		"body":     map[string]any{"query": "quarterly plan"},
	})
	feishuAssertOKMetadata(t, res1, "feishu.search_wiki_nodes")
	feishuAssertSecretsHidden(t, res1)

	res2 := feishuExecute(t, b, rec, "feishu.read_document", feishuReadConnID, map[string]any{
		"document_id": "doc_fake_1",
	})
	feishuAssertOKMetadata(t, res2, "feishu.read_document")
	feishuAssertSecretsHidden(t, res2)

	if n := up.tokenCallCount(); n != 1 {
		t.Fatalf("同一连接连续两动作令牌端点应只命中 1 次（缓存生效），实际 %d", n)
	}
	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 2 {
		t.Fatalf("业务端点应被调用 2 次, got %d", len(biz))
	}
	for _, c := range biz {
		if c.Authorization != "Bearer "+syntheticTenantValue {
			t.Errorf("业务调用 Authorization = %q, 未带假租户令牌", c.Authorization)
		}
	}
}

// ---- FR-9 文档元信息与群聊历史（自测缺口补齐） ----

func TestFeishuGetDocumentMetaAgainstFake(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.get_document_meta", feishuReadConnID, map[string]any{
		"document_id": "doc_fake_1",
	})
	feishuAssertOKMetadata(t, res, "feishu.get_document_meta")
	feishuAssertSecretsHidden(t, res)

	body := feishuDecodeBody[struct {
		Code int `json:"code"`
		Data struct {
			DocumentID string `json:"document_id"`
			Title      string `json:"title"`
			RevisionID int    `json:"revision_id"`
		} `json:"data"`
	}](t, res)
	if body.Data.Title != "Fake Doc" || body.Data.RevisionID != 7 {
		t.Fatalf("doc meta 不符: %+v", body.Data)
	}

	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 1 {
		t.Fatalf("业务端点应只被调用 1 次, got %d", len(biz))
	}
	if biz[0].Method != http.MethodGet || biz[0].Path != "/docx/v1/documents/doc_fake_1" {
		t.Errorf("业务请求形状不符: %s %s", biz[0].Method, biz[0].Path)
	}
}

func TestFeishuListChatMessagesAgainstFake(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuFullConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.list_chat_messages", feishuFullConnID, map[string]any{
		"chat_id":           "oc_fake_1",
		"container_id":      "oc_fake_1",
		"container_id_type": "chat",
		"sort_type":         "ByCreateTimeDesc",
		"page_size":         20,
	})
	feishuAssertOKMetadata(t, res, "feishu.list_chat_messages")
	feishuAssertSecretsHidden(t, res)

	body := feishuDecodeBody[struct {
		Code int `json:"code"`
		Data struct {
			Items []struct {
				MessageID string `json:"message_id"`
				ChatID    string `json:"chat_id"`
				Content   string `json:"content"`
			} `json:"items"`
			HasMore bool `json:"has_more"`
		} `json:"data"`
	}](t, res)
	if len(body.Data.Items) != 1 || body.Data.Items[0].MessageID != "om_hist_1" {
		t.Fatalf("chat history items 不符: %+v", body.Data.Items)
	}
	if body.Data.HasMore {
		t.Errorf("has_more 应为 false")
	}

	feishuAssertTokenExchange(t, up)
	biz := up.businessCalls()
	if len(biz) != 1 {
		t.Fatalf("业务端点应只被调用 1 次, got %d", len(biz))
	}
	c := biz[0]
	if c.Method != http.MethodGet || c.Path != "/im/v1/chats/oc_fake_1/messages" {
		t.Errorf("业务请求形状不符: %s %s", c.Method, c.Path)
	}
	if c.Query.Get("container_id_type") != "chat" || c.Query.Get("container_id") != "oc_fake_1" {
		t.Errorf("容器 query 不符: %v", c.Query)
	}
	if c.Authorization != "Bearer "+syntheticTenantValue {
		t.Errorf("Authorization = %q, 未带假租户令牌", c.Authorization)
	}
}

func TestFeishuListChatMessagesBlockedWithoutScope(t *testing.T) {
	up := newFeishuFakeUpstream(t)
	def := loadFeishuDefinitionForFake(t, up.url())
	b := feishuBackend(def, map[string]*fakeAPIConnections{feishuFakeTenantID: feishuReadConns()})

	res := feishuExecute(t, b, feishuTenantRecord(feishuFakeTenantID), "feishu.list_chat_messages", feishuReadConnID, map[string]any{
		"chat_id": "oc_fake_1",
	})
	feishuAssertDenied(t, res, "feishu.list_chat_messages", "scope_denied")
	if n := up.totalCalls(); n != 0 {
		t.Fatalf("未授予 history scope 时假上游总调用数应为 0（含令牌端点），实际 %d: %v", n, up.snapshot())
	}
}
