package server

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	gatewayauth "github.com/agenticx/enterprise/gateway/internal/auth"
	"github.com/agenticx/enterprise/gateway/internal/database"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/golang-jwt/jwt/v5"
)

type maPATStubDriver struct{}
type maPATStubConn struct{}
type maPATStubRows struct {
	values []driver.Value
	done   bool
}

func (maPATStubDriver) Open(string) (driver.Conn, error) { return maPATStubConn{}, nil }
func (maPATStubConn) Prepare(string) (driver.Stmt, error) {
	return nil, driver.ErrSkip
}
func (maPATStubConn) Close() error { return nil }
func (maPATStubConn) Begin() (driver.Tx, error) {
	return nil, driver.ErrSkip
}

func (maPATStubConn) QueryContext(_ context.Context, _ string, args []driver.NamedValue) (driver.Rows, error) {
	tokenHash := ""
	if len(args) > 0 {
		tokenHash, _ = args[0].Value.(string)
	}
	scopes := `["workspace:chat"]`
	switch tokenHash {
	case maPATHash("agx-pat-ma-full"):
		scopes = `["ma:sessions:read","ma:sessions:write","ma:agents:read","ma:worker","ma:admin"]`
	case maPATHash("agx-pat-ma-sessions"):
		scopes = `["ma:sessions:read","ma:sessions:write"]`
	case maPATHash("agx-pat-chat-only"):
		scopes = `["workspace:chat"]`
	}
	return &maPATStubRows{values: []driver.Value{
		int64(11),
		"tenant-1",
		"user-1",
		"dept-1",
		"active",
		[]byte(scopes),
		[]byte("null"),
		nil,
	}}, nil
}

func (r *maPATStubRows) Columns() []string {
	return []string{"id", "tenant_id", "user_id", "dept_id", "status", "scopes", "allowed_models", "expire_at"}
}
func (r *maPATStubRows) Close() error { return nil }
func (r *maPATStubRows) Next(dest []driver.Value) error {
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

var registerMAPATStubOnce sync.Once

func maPATHash(plain string) string {
	sum := sha256.Sum256([]byte(plain))
	return hex.EncodeToString(sum[:])
}

func newMAProxyPATVerifier(t *testing.T) *gatewayauth.PATVerifier {
	t.Helper()
	registerMAPATStubOnce.Do(func() {
		sql.Register("ma-proxy-pat", maPATStubDriver{})
	})
	db, err := sql.Open("ma-proxy-pat", "mem")
	if err != nil {
		t.Fatalf("open stub database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return gatewayauth.NewPATVerifier(&database.Handle{Dialect: database.MySQL, DB: db})
}

func newMAProxyServer(t *testing.T, runtimeURL, adminURL string) *Server {
	t.Helper()
	t.Setenv("GATEWAY_MA_PROXY", "on")
	t.Setenv("GATEWAY_MA_RUNTIME_URL", runtimeURL)
	t.Setenv("GATEWAY_MA_ADMIN_URL", adminURL)
	t.Setenv("GATEWAY_MA_PROXY_TIMEOUT", "5s")
	return &Server{
		patVerifier:     newMAProxyPATVerifier(t),
		quotaTracker:    quota.NewTrackerWithRateLimiter(filepath.Join(t.TempDir(), "missing-quotas.json"), filepath.Join(t.TempDir(), "usage.json"), nil, quota.NewRateLimiter()),
		maRuntimePicker: singleRuntimePicker{},
	}
}

func maProxyDo(s *Server, method, path, token string, body io.Reader, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, body)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	s.Router().ServeHTTP(rec, req)
	return rec
}

func TestMAProxyPassesRuntimeRequest(t *testing.T) {
	var gotPath, gotQuery, gotAuth, gotOnBehalf, gotMethod string
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		gotAuth = r.Header.Get("Authorization")
		gotOnBehalf = r.Header.Get("X-AgenticX-On-Behalf-Of")
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-Id", "rid-1")
		_, _ = w.Write([]byte(`{"id":"sess-1"}`))
	}))
	t.Cleanup(runtime.Close)
	admin := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Fatal("admin upstream must not be called")
	}))
	t.Cleanup(admin.Close)

	s := newMAProxyServer(t, runtime.URL, admin.URL)
	rec := maProxyDo(s, http.MethodPost, "/ma/v1/sessions?x=1", "agx-pat-ma-sessions", strings.NewReader(`{"agent_id":"AGT1"}`), map[string]string{
		"Content-Type":            "application/json",
		"X-AgenticX-On-Behalf-Of": "user-9",
		"Cookie":                  "secret=1",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if gotMethod != http.MethodPost || gotPath != "/ma/v1/sessions" || gotQuery != "x=1" {
		t.Fatalf("upstream got %s %s?%s", gotMethod, gotPath, gotQuery)
	}
	if gotAuth != "Bearer agx-pat-ma-sessions" || gotOnBehalf != "user-9" {
		t.Fatalf("headers auth=%q onbehalf=%q", gotAuth, gotOnBehalf)
	}
	if rec.Body.String() != `{"id":"sess-1"}` {
		t.Fatalf("body=%s", rec.Body.String())
	}
	if rec.Header().Get("X-Request-Id") != "rid-1" {
		t.Fatalf("response header X-Request-Id=%q", rec.Header().Get("X-Request-Id"))
	}
}

func TestMAProxyRewritesAdminPath(t *testing.T) {
	var gotPath, gotQuery string
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(admin.Close)
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Fatal("runtime upstream must not be called")
	}))
	t.Cleanup(runtime.Close)

	s := newMAProxyServer(t, runtime.URL, admin.URL)
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/agents/A1?limit=2", "agx-pat-ma-full", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if gotPath != "/api/ma/v1/agents/A1" || gotQuery != "limit=2" {
		t.Fatalf("admin got %s?%s", gotPath, gotQuery)
	}
}

func TestMAProxySendsWorkerPollToRuntime(t *testing.T) {
	var runtimeHits, adminHits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		runtimeHits.Add(1)
		if r.URL.Path != "/ma/v1/environments/E1/work/poll" {
			t.Errorf("runtime path=%s", r.URL.Path)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"work":null}`))
	}))
	t.Cleanup(runtime.Close)
	admin := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		adminHits.Add(1)
	}))
	t.Cleanup(admin.Close)

	s := newMAProxyServer(t, runtime.URL, admin.URL)
	rec := maProxyDo(s, http.MethodPost, "/ma/v1/environments/E1/work/poll", "agx-pat-ma-full", strings.NewReader(`{}`), map[string]string{
		"Content-Type": "application/json",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if runtimeHits.Load() != 1 || adminHits.Load() != 0 {
		t.Fatalf("runtime=%d admin=%d", runtimeHits.Load(), adminHits.Load())
	}
}

func TestMAProxySSEFlushesEachFrame(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			t.Errorf("upstream missing flusher")
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		_, _ = w.Write([]byte("id: 1\nevent: ping\ndata: one\n\n"))
		flusher.Flush()
		close(started)
		<-release
		_, _ = w.Write([]byte("id: 2\nevent: ping\ndata: two\n\n"))
		flusher.Flush()
		_, _ = w.Write([]byte("id: 3\nevent: ping\ndata: three\n\n"))
		flusher.Flush()
	}))
	t.Cleanup(runtime.Close)
	admin := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(admin.Close)

	s := newMAProxyServer(t, runtime.URL, admin.URL)
	gw := httptest.NewServer(s.Router())
	t.Cleanup(gw.Close)

	req, err := http.NewRequest(http.MethodGet, gw.URL+"/ma/v1/sessions/SID/events/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer agx-pat-ma-sessions")
	req.Header.Set("Accept", "text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status=%d", resp.StatusCode)
	}
	<-started
	reader := bufio.NewReader(resp.Body)
	frame, err := reader.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(frame, "id: 1") {
		t.Fatalf("first line=%q", frame)
	}
	close(release)
	rest, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	all := frame + string(rest)
	if !strings.Contains(all, "data: one") || !strings.Contains(all, "data: two") || !strings.Contains(all, "data: three") {
		t.Fatalf("frames=%q", all)
	}
}

func TestMAProxySSECancelsUpstreamOnClientClose(t *testing.T) {
	canceled := make(chan struct{})
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher := w.(http.Flusher)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("id: 1\ndata: hold\n\n"))
		flusher.Flush()
		<-r.Context().Done()
		close(canceled)
	}))
	t.Cleanup(runtime.Close)
	admin := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(admin.Close)

	s := newMAProxyServer(t, runtime.URL, admin.URL)
	gw := httptest.NewServer(s.Router())
	t.Cleanup(gw.Close)

	ctx, cancel := context.WithCancel(context.Background())
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, gw.URL+"/ma/v1/sessions/SID/events/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer agx-pat-ma-sessions")
	req.Header.Set("Accept", "text/event-stream")
	done := make(chan struct{})
	go func() {
		resp, err := http.DefaultClient.Do(req)
		if err == nil {
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
		}
		close(done)
	}()
	time.Sleep(50 * time.Millisecond)
	cancel()
	select {
	case <-canceled:
	case <-time.After(2 * time.Second):
		t.Fatal("upstream was not canceled")
	}
	<-done
}

func TestMAProxyForwardsLastEventID(t *testing.T) {
	var got string
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Get("Last-Event-ID")
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("id: 18\ndata: next\n\n"))
	}))
	t.Cleanup(runtime.Close)
	admin := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(admin.Close)

	s := newMAProxyServer(t, runtime.URL, admin.URL)
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID/events/stream", "agx-pat-ma-sessions", nil, map[string]string{
		"Accept":        "text/event-stream",
		"Last-Event-ID": "17",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if got != "17" {
		t.Fatalf("Last-Event-ID=%q", got)
	}
}

func TestMAProxyRejectsMissingBearer(t *testing.T) {
	var hits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		hits.Add(1)
	}))
	t.Cleanup(runtime.Close)
	s := newMAProxyServer(t, runtime.URL, "http://127.0.0.1:1")
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "", nil, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if hits.Load() != 0 {
		t.Fatalf("upstream hits=%d", hits.Load())
	}
}

func TestMAProxyRejectsPortalJWT(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	publicKeyOnce = sync.Once{}
	publicKey = nil
	publicKeyErr = nil
	t.Setenv("AUTH_JWT_PUBLIC_KEY", string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pub})))
	claims := accessClaims{
		UserID:   "user-jwt",
		TenantID: "tenant-jwt",
		Type:     "access",
		Scopes:   []string{"ma:sessions:read", "workspace:chat"},
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "agenticx-enterprise-web-portal",
			Audience:  jwt.ClaimStrings{"agenticx-web-users"},
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodRS256, claims).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	var hits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		hits.Add(1)
	}))
	t.Cleanup(runtime.Close)
	s := newMAProxyServer(t, runtime.URL, "http://127.0.0.1:1")
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", signed, nil, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if hits.Load() != 0 {
		t.Fatalf("upstream hits=%d", hits.Load())
	}
}

func TestMAProxyRejectsMissingScope(t *testing.T) {
	var hits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		hits.Add(1)
	}))
	t.Cleanup(runtime.Close)
	s := newMAProxyServer(t, runtime.URL, "http://127.0.0.1:1")
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-chat-only", nil, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if hits.Load() != 0 {
		t.Fatalf("upstream hits=%d", hits.Load())
	}
}

func TestMAProxyRateLimitUserRPM(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	if err := os.WriteFile(cfgPath, []byte(`{"defaults":{"role":{},"model":{}},"users":{"user-1":{"rpm":1,"action":"block"}},"departments":{},"agents":{}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	var hits atomic.Int32
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	t.Cleanup(runtime.Close)
	s := newMAProxyServer(t, runtime.URL, "http://127.0.0.1:1")
	s.quotaTracker = quota.NewTrackerWithRateLimiter(cfgPath, filepath.Join(dir, "usage.json"), nil, quota.NewRateLimiter())

	first := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	if first.Code != http.StatusOK {
		t.Fatalf("first status=%d body=%s", first.Code, first.Body.String())
	}
	second := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	if second.Code != http.StatusTooManyRequests {
		t.Fatalf("second status=%d body=%s", second.Code, second.Body.String())
	}
	if hits.Load() != 1 {
		t.Fatalf("upstream hits=%d", hits.Load())
	}
}

func TestMAProxyUnconfiguredRuntime(t *testing.T) {
	s := newMAProxyServer(t, "", "http://127.0.0.1:1")
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "ma_upstream_unconfigured") {
		t.Fatalf("body=%s", rec.Body.String())
	}
}

func TestMAProxyUpstreamUnavailable(t *testing.T) {
	runtime := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	dead := runtime.URL
	runtime.Close()
	s := newMAProxyServer(t, dead, "http://127.0.0.1:1")
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "ma_upstream_unavailable") {
		t.Fatalf("body=%s", rec.Body.String())
	}
}

func TestMAProxyDisabledReturns404(t *testing.T) {
	s := newMAProxyServer(t, "http://127.0.0.1:1", "http://127.0.0.1:1")
	t.Setenv("GATEWAY_MA_PROXY", "off")
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions", "agx-pat-ma-sessions", nil, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "ma_proxy_disabled") {
		t.Fatalf("body=%s", rec.Body.String())
	}
}

type recordingPicker struct {
	sessionID string
	base      string
}

func (p *recordingPicker) RuntimeBaseURL(sessionID string) string {
	p.sessionID = sessionID
	return p.base
}

func (p *recordingPicker) BindSession(string, string) {}

func TestMAProxyPickerReceivesSessionID(t *testing.T) {
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	t.Cleanup(runtime.Close)
	s := newMAProxyServer(t, runtime.URL, "http://127.0.0.1:1")
	picker := &recordingPicker{base: runtime.URL}
	s.maRuntimePicker = picker
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID/events", "agx-pat-ma-sessions", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if picker.sessionID != "SID" {
		t.Fatalf("picker session=%q", picker.sessionID)
	}
}

func TestMAProxyIgnoresShortGlobalTimeout(t *testing.T) {
	runtime := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(200 * time.Millisecond)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("id: 1\ndata: late\n\n"))
	}))
	t.Cleanup(runtime.Close)
	s := newMAProxyServer(t, runtime.URL, "http://127.0.0.1:1")
	t.Setenv("GATEWAY_REQUEST_TIMEOUT", "50ms")
	t.Setenv("GATEWAY_MA_PROXY_TIMEOUT", "2s")
	rec := maProxyDo(s, http.MethodGet, "/ma/v1/sessions/SID/events/stream", "agx-pat-ma-sessions", nil, map[string]string{
		"Accept": "text/event-stream",
	})
	if rec.Code == http.StatusGatewayTimeout {
		t.Fatalf("got 504 body=%s", rec.Body.String())
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "data: late") {
		t.Fatalf("body=%s", rec.Body.String())
	}
}
