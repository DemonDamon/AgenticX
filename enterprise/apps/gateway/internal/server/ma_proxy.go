package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/go-chi/chi/v5"
)

const maProxyMaxBodyBytes = 20 << 20

var (
	maWorkerEnvPath = regexp.MustCompile(`^/ma/v1/environments/[^/]+/work(/|$)`)
	maAdminPrefixes = []struct {
		prefix string
		scope  string
	}{
		{"/ma/v1/agents", "ma:agents"},
		{"/ma/v1/environments", "ma:environments"},
		{"/ma/v1/vaults", "ma:vaults"},
		{"/ma/v1/memory_stores", "ma:memory"},
		{"/ma/v1/schedules", "ma:schedules"},
		{"/ma/v1/channels", "ma:channels"},
		{"/ma/v1/webhooks", "ma:webhooks"},
	}
	maRequestHeaderAllowlist = []string{
		"Authorization",
		"Content-Type",
		"Accept",
		"Accept-Language",
		"Last-Event-ID",
		"Cache-Control",
		"X-AgenticX-On-Behalf-Of",
		"X-Request-Id",
		"X-AgenticX-Trace-Id",
		"X-AgenticX-Session-Id",
	}
	maResponseHeaderAllowlist = map[string]struct{}{
		"Content-Type":      {},
		"Content-Length":    {},
		"Cache-Control":     {},
		"X-Accel-Buffering": {},
		"X-Request-Id":      {},
		"Retry-After":       {},
		"Www-Authenticate":  {},
		"Etag":              {},
		"Last-Modified":     {},
	}
)

// MARuntimePicker selects the runtime upstream for a session.
type MARuntimePicker interface {
	RuntimeBaseURL(sessionID string) string
	BindSession(sessionID, runtimeURL string)
}

type singleRuntimePicker struct{}

func (singleRuntimePicker) RuntimeBaseURL(string) string {
	return maRuntimeURL()
}

func (singleRuntimePicker) BindSession(string, string) {}

func maProxyEnabled() bool {
	return !strings.EqualFold(strings.TrimSpace(os.Getenv("GATEWAY_MA_PROXY")), "off")
}

func maRuntimeURL() string {
	return strings.TrimRight(strings.TrimSpace(os.Getenv("GATEWAY_MA_RUNTIME_URL")), "/")
}

func maAdminURL() string {
	return strings.TrimRight(strings.TrimSpace(os.Getenv("GATEWAY_MA_ADMIN_URL")), "/")
}

func (s *Server) registerMAProxyRoutes(r chi.Router) {
	r.Handle("/ma/v1", http.HandlerFunc(s.handleMAProxy))
	r.Handle("/ma/v1/*", http.HandlerFunc(s.handleMAProxy))
}

func classifyMAPath(path, method string) (kind, scope, destPath string) {
	write := method != http.MethodGet && method != http.MethodHead
	readWrite := func(base string) string {
		if write {
			return base + ":write"
		}
		return base + ":read"
	}
	if maWorkerEnvPath.MatchString(path) || path == "/ma/v1/work" || strings.HasPrefix(path, "/ma/v1/work/") {
		return "runtime", "ma:worker", path
	}
	for _, item := range maAdminPrefixes {
		if path == item.prefix || strings.HasPrefix(path, item.prefix+"/") {
			return "admin", readWrite(item.scope), "/api" + path
		}
	}
	return "runtime", readWrite("ma:sessions"), path
}

func maSessionID(path string) string {
	const prefix = "/ma/v1/sessions/"
	if !strings.HasPrefix(path, prefix) {
		return ""
	}
	rest := strings.TrimPrefix(path, prefix)
	if rest == "" {
		return ""
	}
	id, _, _ := strings.Cut(rest, "/")
	return id
}

func maAgentID(path string, query url.Values, body []byte) string {
	const prefix = "/ma/v1/agents/"
	if strings.HasPrefix(path, prefix) {
		id, _, _ := strings.Cut(strings.TrimPrefix(path, prefix), "/")
		if id != "" {
			return id
		}
	}
	if query != nil {
		if id := strings.TrimSpace(query.Get("agent_id")); id != "" {
			return id
		}
	}
	if len(body) == 0 || len(body) > 1<<20 {
		return ""
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return ""
	}
	id, _ := payload["agent_id"].(string)
	return strings.TrimSpace(id)
}

func parseMAUpstream(raw string) (*url.URL, string) {
	if strings.TrimSpace(raw) == "" {
		return nil, "ma_upstream_unconfigured"
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, "ma_upstream_invalid"
	}
	return parsed, ""
}

func copyMARequestHeaders(dst, src http.Header) {
	for _, name := range maRequestHeaderAllowlist {
		if values := src.Values(name); len(values) > 0 {
			dst[http.CanonicalHeaderKey(name)] = append([]string{}, values...)
		}
	}
}

func filterMAResponseHeaders(header http.Header) {
	for key := range header {
		if _, ok := maResponseHeaderAllowlist[http.CanonicalHeaderKey(key)]; !ok {
			header.Del(key)
		}
	}
}

func writeMAProxyError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": message,
		},
	})
}

func (s *Server) handleMAProxy(w http.ResponseWriter, r *http.Request) {
	if !maProxyEnabled() {
		writeMAProxyError(w, http.StatusNotFound, "ma_proxy_disabled", "ma proxy disabled")
		return
	}
	identity, err := s.identityFromRequest(r)
	if err != nil {
		writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		return
	}
	if !identity.AuthViaPAT {
		writeAPIError(w, openai.Forbidden("ma proxy requires api token"))
		return
	}
	kind, scope, destPath := classifyMAPath(r.URL.Path, r.Method)
	if !s.hasEffectiveScope(r, identity, "ma:admin") && !s.hasEffectiveScope(r, identity, scope) {
		writeAPIError(w, openai.Forbidden("missing "+scope+" scope"))
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maProxyMaxBodyBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeMAProxyError(w, http.StatusRequestEntityTooLarge, "ma_payload_too_large", "ma payload too large")
			return
		}
		writeAPIError(w, openai.BadRequest("invalid body"))
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))

	sessionID := maSessionID(r.URL.Path)
	agentID := maAgentID(r.URL.Path, r.URL.Query(), body)
	if strings.Contains(strings.ToLower(r.Header.Get("Content-Type")), "application/json") && len(body) > 1<<20 {
		agentID = maAgentID(r.URL.Path, r.URL.Query(), nil)
	}

	var upstreamRaw string
	picker := s.maRuntimePicker
	if kind == "admin" {
		upstreamRaw = maAdminURL()
	} else {
		if picker == nil {
			picker = newMARuntimePickerFromEnv()
		}
		upstreamRaw = picker.RuntimeBaseURL(sessionID)
	}
	target, code := parseMAUpstream(upstreamRaw)
	if target == nil {
		writeMAProxyError(w, http.StatusServiceUnavailable, code, code)
		return
	}

	if s.quotaTracker != nil {
		check := s.quotaTracker.CheckMAProxyLimits(r.Context(), identity.TenantID, identity.UserID, identity.DepartmentID, agentID)
		if !check.Allowed {
			s.writeQuotaError(w, check)
			return
		}
		defer func() {
			_ = s.quotaTracker.FinishReservation(check.Reservation, 0, 0)
			s.quotaTracker.ReleaseReservation(check.Reservation)
		}()
	}
	if s.patVerifier != nil && identity.APITokenID > 0 {
		s.patVerifier.NoteUsed(identity.APITokenID)
	}

	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.FlushInterval = -1
	proxy.Director = func(req *http.Request) {
		req.URL.Scheme = target.Scheme
		req.URL.Host = target.Host
		req.URL.Path = destPath
		req.URL.RawQuery = r.URL.RawQuery
		req.Host = target.Host
		filtered := make(http.Header, len(maRequestHeaderAllowlist))
		copyMARequestHeaders(filtered, r.Header)
		req.Header = filtered
		req.Body = io.NopCloser(bytes.NewReader(body))
		req.ContentLength = int64(len(body))
		req.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(body)), nil
		}
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		filterMAResponseHeaders(resp.Header)
		if kind == "runtime" && r.Method == http.MethodPost && r.URL.Path == "/ma/v1/sessions" && resp.StatusCode == http.StatusCreated {
			bindCreatedMASession(picker, upstreamRaw, resp)
		}
		return nil
	}
	proxy.ErrorHandler = func(rw http.ResponseWriter, req *http.Request, proxyErr error) {
		if proxyErr != nil && (errors.Is(proxyErr, r.Context().Err()) || errors.Is(req.Context().Err(), http.ErrAbortHandler)) {
			return
		}
		if r.Context().Err() != nil {
			return
		}
		writeMAProxyError(rw, http.StatusBadGateway, "ma_upstream_unavailable", "ma_upstream_unavailable")
	}
	proxy.ServeHTTP(w, r)
}
