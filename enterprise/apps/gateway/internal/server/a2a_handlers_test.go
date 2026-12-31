package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/a2a"
	gatewayauth "github.com/agenticx/enterprise/gateway/internal/auth"
	"github.com/agenticx/enterprise/gateway/internal/authz"
	"github.com/agenticx/enterprise/gateway/internal/database"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	policyengine "github.com/agenticx/enterprise/policy-engine"
)

// lockedRecorder serializes handler writes with test-side body reads so
// polling a streaming response does not race the handler goroutine.
type lockedRecorder struct {
	mu  sync.Mutex
	rec *httptest.ResponseRecorder
}

func newLockedRecorder() *lockedRecorder {
	return &lockedRecorder{rec: httptest.NewRecorder()}
}

func (l *lockedRecorder) Header() http.Header { return l.rec.Header() }

func (l *lockedRecorder) WriteHeader(code int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rec.WriteHeader(code)
}

func (l *lockedRecorder) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.rec.Write(p)
}

func (l *lockedRecorder) Flush() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rec.Flush()
}

func (l *lockedRecorder) bodyString() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.rec.Body.String()
}

type a2aPATStubDriver struct{}
type a2aPATStubConn struct{}
type a2aPATStubRows struct {
	values []driver.Value
	done   bool
}

func (a2aPATStubDriver) Open(string) (driver.Conn, error) { return a2aPATStubConn{}, nil }
func (a2aPATStubConn) Prepare(string) (driver.Stmt, error) {
	return nil, driver.ErrSkip
}
func (a2aPATStubConn) Close() error { return nil }
func (a2aPATStubConn) Begin() (driver.Tx, error) {
	return nil, driver.ErrSkip
}

func (a2aPATStubConn) QueryContext(_ context.Context, _ string, args []driver.NamedValue) (driver.Rows, error) {
	tokenHash := ""
	if len(args) > 0 {
		tokenHash, _ = args[0].Value.(string)
	}
	userID := "user-1"
	scopes := `["ma:sessions:read","ma:sessions:write"]`
	switch tokenHash {
	case a2aPATHash("agx-pat-a2a-b"):
		userID = "user-2"
	case a2aPATHash("agx-pat-chat-only"):
		scopes = `["workspace:chat"]`
	}
	return &a2aPATStubRows{values: []driver.Value{
		int64(21),
		"tenant-1",
		userID,
		"dept-1",
		"active",
		[]byte(scopes),
		[]byte("null"),
		nil,
	}}, nil
}

func (r *a2aPATStubRows) Columns() []string {
	return []string{"id", "tenant_id", "user_id", "dept_id", "status", "scopes", "allowed_models", "expire_at"}
}
func (r *a2aPATStubRows) Close() error { return nil }
func (r *a2aPATStubRows) Next(dest []driver.Value) error {
	if r.done {
		return io.EOF
	}
	r.done = true
	for i := range dest {
		if i < len(r.values) {
			dest[i] = r.values[i]
		}
	}
	return nil
}

var registerA2APATStubOnce sync.Once

func a2aPATHash(plain string) string {
	sum := sha256.Sum256([]byte(plain))
	return hex.EncodeToString(sum[:])
}

func newA2APATVerifier(t *testing.T) *gatewayauth.PATVerifier {
	t.Helper()
	registerA2APATStubOnce.Do(func() {
		sql.Register("a2a-pat", a2aPATStubDriver{})
	})
	db, err := sql.Open("a2a-pat", "mem")
	if err != nil {
		t.Fatalf("open stub database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return gatewayauth.NewPATVerifier(&database.Handle{Dialect: database.MySQL, DB: db})
}

func newA2ATestServer(t *testing.T, runtimeURL string, registry a2a.Registry) *Server {
	t.Helper()
	t.Setenv("GATEWAY_A2A_PROXY", "on")
	t.Setenv("GATEWAY_MA_RUNTIME_URL", runtimeURL)
	t.Setenv("GATEWAY_A2A_DEFAULT_TENANT", "tenant-1")
	t.Setenv("GATEWAY_A2A_TASK_STORE", filepath.Join(t.TempDir(), "a2a-tasks.jsonl"))
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "off")
	t.Setenv("GATEWAY_PUBLIC_BASE_URL", "https://gw.example")
	engine, err := policyengine.NewEngine(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &Server{
		logger:       slog.New(slog.NewTextHandler(io.Discard, nil)),
		patVerifier:  newA2APATVerifier(t),
		quotaTracker: quota.NewTrackerWithRateLimiter(filepath.Join(t.TempDir(), "missing-quotas.json"), filepath.Join(t.TempDir(), "usage.json"), nil, quota.NewRateLimiter()),
		policy:       engine,
		a2aRegistry:  registry,
		a2aStore:     a2a.NewFileStore(filepath.Join(t.TempDir(), "store.jsonl")),
	}
}

func hostedRegistry() a2a.Registry {
	return a2a.MemoryRegistry{Agents: []a2a.AgentRecord{{
		ID:            "AGT1",
		TenantID:      "tenant-1",
		Slug:          "helper",
		DisplayName:   "Helper",
		Description:   "Answers",
		SystemPrompt:  "do not leak",
		Status:        "active",
		Lifecycle:     "published",
		Origin:        "enterprise",
		LatestVersion: 1,
		CapabilityIDs: []string{"skill:chat"},
	}}}
}

func a2aDo(s *Server, method, path, token, version string, body io.Reader) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, body)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if version != "" {
		req.Header.Set("A2A-Version", version)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	s.Router().ServeHTTP(rec, req)
	return rec
}

func rpcBody(method string, params any) io.Reader {
	payload := map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
	raw, _ := json.Marshal(payload)
	return bytes.NewReader(raw)
}

func rpcErrorCode(t *testing.T, rec *httptest.ResponseRecorder) float64 {
	t.Helper()
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("json: %v body=%s", err, rec.Body.String())
	}
	errObj, _ := payload["error"].(map[string]any)
	if errObj == nil {
		t.Fatalf("missing error: %s", rec.Body.String())
	}
	code, _ := errObj["code"].(float64)
	return code
}

func TestExtendedCardRequiresPAT(t *testing.T) {
	s := newA2ATestServer(t, "http://127.0.0.1:1", hostedRegistry())
	rec := a2aDo(s, http.MethodPost, "/a2a/helper", "", "1.0", rpcBody("GetExtendedAgentCard", map[string]any{}))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestMissingVersionRejected(t *testing.T) {
	var hits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		hits.Add(1)
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())
	rec := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "", rpcBody("GetTask", map[string]any{"id": "t1"}))
	if rpcErrorCode(t, rec) != -32009 {
		t.Fatalf("code body=%s", rec.Body.String())
	}
	if hits.Load() != 0 {
		t.Fatalf("upstream hits=%d", hits.Load())
	}
}

func TestUnsupportedVersionRejected(t *testing.T) {
	s := newA2ATestServer(t, "http://127.0.0.1:1", hostedRegistry())
	rec := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "0.3", rpcBody("GetTask", map[string]any{"id": "t1"}))
	if rpcErrorCode(t, rec) != -32009 {
		t.Fatalf("code body=%s", rec.Body.String())
	}
}

func TestHostedSendGetCancel(t *testing.T) {
	var lastMethod string
	var sawInterrupt atomic.Bool
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var payload map[string]any
		_ = json.Unmarshal(body, &payload)
		lastMethod, _ = payload["method"].(string)
		if lastMethod == "CancelTask" {
			sawInterrupt.Store(true)
		}
		w.Header().Set("Content-Type", "application/json")
		state := "TASK_STATE_WORKING"
		if lastMethod == "CancelTask" {
			state = "TASK_STATE_CANCELED"
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"task":{"id":"sess-1","contextId":"sess-1","status":{"state":"` + state + `"}}}}`))
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())

	send := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "1.0", rpcBody("SendMessage", map[string]any{
		"message":       map[string]any{"messageId": "m1", "role": "ROLE_USER", "parts": []map[string]any{{"text": "hello"}}},
		"configuration": map[string]any{"returnImmediately": true},
	}))
	if send.Code != http.StatusOK || !strings.Contains(send.Body.String(), "sess-1") {
		t.Fatalf("send status=%d body=%s", send.Code, send.Body.String())
	}
	get := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "1.0", rpcBody("GetTask", map[string]any{"id": "sess-1"}))
	if get.Code != http.StatusOK || !strings.Contains(get.Body.String(), "sess-1") {
		t.Fatalf("get status=%d body=%s", get.Code, get.Body.String())
	}
	cancel := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "1.0", rpcBody("CancelTask", map[string]any{"id": "sess-1"}))
	if cancel.Code != http.StatusOK {
		t.Fatalf("cancel status=%d body=%s", cancel.Code, cancel.Body.String())
	}
	if !sawInterrupt.Load() {
		t.Fatal("cancel was not forwarded to runtime")
	}
}

func TestListTasksFiltersOwner(t *testing.T) {
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"tasks":[{"id":"sess-a","contextId":"sess-a","status":{"state":"TASK_STATE_WORKING"}}],"nextPageToken":""}}`))
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())
	_ = s.a2aStore.Put(a2a.TaskBinding{TaskID: "sess-a", TenantID: "tenant-1", UserID: "user-1", AgentID: "AGT1", Kind: "hosted", UpstreamTaskID: "sess-a"})
	_ = s.a2aStore.Put(a2a.TaskBinding{TaskID: "sess-b", TenantID: "tenant-1", UserID: "user-2", AgentID: "AGT1", Kind: "hosted", UpstreamTaskID: "sess-b"})

	rec := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "1.0", rpcBody("ListTasks", map[string]any{}))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "sess-b") {
		t.Fatalf("listed another user's task: %s", rec.Body.String())
	}
}

func TestStreamingFlushesEachEvent(t *testing.T) {
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, _ := w.(http.Flusher)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"task\":{\"id\":\"sess-1\"}}}\n\n"))
		if flusher != nil {
			flusher.Flush()
		}
		time.Sleep(150 * time.Millisecond)
		_, _ = w.Write([]byte("data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"statusUpdate\":{\"taskId\":\"sess-1\"}}}\n\n"))
		if flusher != nil {
			flusher.Flush()
		}
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())
	_ = s.a2aStore.Put(a2a.TaskBinding{TaskID: "sess-1", TenantID: "tenant-1", UserID: "user-1", AgentID: "AGT1", Kind: "hosted", UpstreamTaskID: "sess-1"})

	req := httptest.NewRequest(http.MethodPost, "/a2a/helper", rpcBody("SendStreamingMessage", map[string]any{
		"message": map[string]any{"messageId": "m1", "role": "ROLE_USER", "parts": []map[string]any{{"text": "hello"}}},
	}))
	req.Header.Set("Authorization", "Bearer agx-pat-a2a-a")
	req.Header.Set("A2A-Version", "1.0")
	req.Header.Set("Content-Type", "application/json")
	rec := newLockedRecorder()

	done := make(chan struct{})
	go func() {
		s.Router().ServeHTTP(rec, req)
		close(done)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if strings.Contains(rec.bodyString(), "sess-1") {
			select {
			case <-done:
				t.Fatal("stream finished before first frame was observed independently")
			default:
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("did not observe first frame early: %s", rec.bodyString())
}

func TestStreamingCancelPropagates(t *testing.T) {
	started := make(chan struct{})
	canceled := atomic.Bool{}
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		close(started)
		<-r.Context().Done()
		canceled.Store(true)
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())

	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodPost, "/a2a/helper", rpcBody("SendStreamingMessage", map[string]any{
		"message": map[string]any{"messageId": "m1", "role": "ROLE_USER", "parts": []map[string]any{{"text": "hello"}}},
	})).WithContext(ctx)
	req.Header.Set("Authorization", "Bearer agx-pat-a2a-a")
	req.Header.Set("A2A-Version", "1.0")
	req.Header.Set("Content-Type", "application/json")

	done := make(chan struct{})
	go func() {
		s.Router().ServeHTTP(httptest.NewRecorder(), req)
		close(done)
	}()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("runtime did not start")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("handler did not return")
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if canceled.Load() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("upstream was not canceled")
}

func TestSubscribeResumesAfterLastEventID(t *testing.T) {
	var gotLast string
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotLast = r.Header.Get("Last-Event-ID")
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"task\":{\"id\":\"sess-1\"}}}\n\n"))
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())
	_ = s.a2aStore.Put(a2a.TaskBinding{TaskID: "sess-1", TenantID: "tenant-1", UserID: "user-1", AgentID: "AGT1", Kind: "hosted", UpstreamTaskID: "sess-1"})

	req := httptest.NewRequest(http.MethodPost, "/a2a/helper", rpcBody("SubscribeToTask", map[string]any{"id": "sess-1"}))
	req.Header.Set("Authorization", "Bearer agx-pat-a2a-a")
	req.Header.Set("A2A-Version", "1.0")
	req.Header.Set("Last-Event-ID", "17")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.Router().ServeHTTP(rec, req)
	if gotLast != "17" {
		t.Fatalf("Last-Event-ID = %q", gotLast)
	}
}

func TestAccessRuleDenyBlocksSend(t *testing.T) {
	var hits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		hits.Add(1)
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "enforce")
	loader := authz.NewLoader(s.logger)
	loader.SetSnapshot([]authz.Rule{{
		ID: "R-deny-agent", TenantID: "tenant-1", SubjectKind: "all", SubjectValue: "all",
		ResourceType: "agent", ResourceValue: "AGT1", Effect: "deny",
	}})
	s.accessLoader = loader
	s.accessKeys = func(context.Context, requestIdentity) ([]string, error) {
		return []string{"all", "user-1"}, nil
	}
	rec := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "1.0", rpcBody("SendMessage", map[string]any{
		"message": map[string]any{"messageId": "m1", "role": "ROLE_USER", "parts": []map[string]any{{"text": "hello"}}},
	}))
	if hits.Load() != 0 {
		t.Fatalf("upstream hits=%d body=%s", hits.Load(), rec.Body.String())
	}
}

func TestInboundPolicyBlocksSend(t *testing.T) {
	var hits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		hits.Add(1)
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())
	engine, err := policyengine.NewEngine([]policyengine.RulePackManifest{{
		Rules: []policyengine.Rule{{
			ID: "block-secret", Kind: policyengine.RuleKindKeyword, Action: policyengine.ActionBlock,
			Severity: "high", Message: "blocked", Keywords: []string{"secret-block"},
		}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	s.policy = engine
	rec := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-a", "1.0", rpcBody("SendMessage", map[string]any{
		"message": map[string]any{"messageId": "m1", "role": "ROLE_USER", "parts": []map[string]any{{"text": "please secret-block now"}}},
	}))
	if hits.Load() != 0 {
		t.Fatalf("upstream hits=%d body=%s", hits.Load(), rec.Body.String())
	}
}

func TestCrossUserGetTaskNotFound(t *testing.T) {
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("runtime must not be called for foreign task")
	}))
	t.Cleanup(runtime.Close)
	s := newA2ATestServer(t, runtime.URL, hostedRegistry())
	_ = s.a2aStore.Put(a2a.TaskBinding{TaskID: "sess-a", TenantID: "tenant-1", UserID: "user-1", AgentID: "AGT1", Kind: "hosted", UpstreamTaskID: "sess-a"})
	rec := a2aDo(s, http.MethodPost, "/a2a/helper", "agx-pat-a2a-b", "1.0", rpcBody("GetTask", map[string]any{"id": "sess-a"}))
	if rpcErrorCode(t, rec) != -32001 {
		t.Fatalf("body=%s", rec.Body.String())
	}
}

func TestGatewayWellKnownCard(t *testing.T) {
	s := newA2ATestServer(t, "http://127.0.0.1:1", hostedRegistry())
	rec := a2aDo(s, http.MethodGet, "/.well-known/agent-card.json", "", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}
