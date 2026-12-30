package mcp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/egress"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/go-chi/chi/v5"
)

// CallerIdentity is the authenticated subject for MCP proxy requests.
type CallerIdentity struct {
	TenantID            string
	UserID              string
	UserEmail           string
	DepartmentID        string
	SessionID           string
	APITokenID          int64
	AuthViaPAT          bool
	ClientIP            string
	ChainBudgetID       string
	ChainBudgetUnit     string
	ChainBudgetLimit    float64
	ChainBudgetHopLimit float64
	ChainBudgetHopKey   string
}

// Handler proxies MCP streamable-HTTP traffic to registered upstream servers.
type Handler struct {
	Registry        *Registry
	Quota           *quota.Tracker
	Audit           audit.EventWriter
	Logger          *slog.Logger
	Client          *http.Client
	egressMode      egress.Mode
	allowlist       *egress.Allowlist
	egressOnce      sync.Once
	egressTransport http.RoundTripper
}

func NewHandler(reg *Registry, quotaTracker *quota.Tracker, auditWriter audit.EventWriter, logger *slog.Logger) *Handler {
	if logger == nil {
		logger = slog.Default()
	}
	return &Handler{
		Registry:   reg,
		Quota:      quotaTracker,
		Audit:      auditWriter,
		Logger:     logger,
		Client:     &http.Client{Timeout: 10 * time.Minute},
		egressMode: egress.ModeFromEnv(),
		allowlist:  egress.AllowlistFromEnv(),
	}
}

// guardedTransport 在首次出站时按当前 Client 构建一次连接池并缓存。
// NewHandler 之后、第一次请求之前替换 Client 仍然生效。
func (h *Handler) guardedTransport() http.RoundTripper {
	h.egressOnce.Do(func() {
		guarded := egress.NewHTTPClient(h.Client, h.egressMode, h.allowlist, nil)
		h.egressTransport = guarded.Transport
	})
	return h.egressTransport
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	serverID := strings.TrimSpace(chi.URLParam(r, "server_id"))
	if serverID == "" {
		writeProxyError(w, http.StatusNotFound, "mcp:server_not_found", serverID)
		return
	}

	rec, ok := h.Registry.Get(serverID)
	if !ok || !rec.Enabled {
		writeProxyError(w, http.StatusNotFound, "mcp:server_not_found", serverID)
		return
	}
	if rec.TenantID != "" {
		id := identityFromContext(r.Context())
		if id.TenantID != "" && !strings.EqualFold(rec.TenantID, id.TenantID) {
			writeProxyError(w, http.StatusNotFound, "mcp:server_not_found", serverID)
			return
		}
	}

	upstreamBase := strings.TrimRight(strings.TrimSpace(rec.UpstreamURL), "/")
	if upstreamBase == "" {
		writeProxyError(w, http.StatusBadGateway, "mcp:upstream_unconfigured", serverID)
		return
	}

	var bodyBytes []byte
	if r.Body != nil && r.Method == http.MethodPost {
		var err error
		bodyBytes, err = PeekBody(r.Body, 4<<20)
		if err != nil {
			writeProxyError(w, http.StatusBadRequest, "mcp:bad_request", serverID)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(bodyBytes))
	}
	toolName := ParseToolName(bodyBytes)

	id := identityFromContext(r.Context())
	var chainReceipt *quota.BudgetReceipt
	chainFailed := false
	if h.Quota != nil {
		check := h.Quota.CheckMCPToolCall(quota.RequestContext{
			TenantID:   id.TenantID,
			UserID:     id.UserID,
			DeptID:     id.DepartmentID,
			APITokenID: apiTokenIDStr(id.APITokenID),
		}, serverID, rec.ToolRateLimit)
		if !check.Allowed {
			for k, v := range check.Headers {
				w.Header().Set(k, v)
			}
			writeProxyError(w, http.StatusTooManyRequests, "mcp:rate_limited", serverID)
			h.writeAudit(id, rec, toolName, "rate_limited", started, hashText(string(bodyBytes)), "")
			return
		}
		if toolName != "" {
			budget := h.Quota.CheckChainBudget(quota.RequestContext{
				TenantID:            id.TenantID,
				UserID:              id.UserID,
				DeptID:              id.DepartmentID,
				APITokenID:          apiTokenIDStr(id.APITokenID),
				ChainBudgetID:       id.ChainBudgetID,
				ChainBudgetUnit:     id.ChainBudgetUnit,
				ChainBudgetLimit:    id.ChainBudgetLimit,
				ChainBudgetHopLimit: id.ChainBudgetHopLimit,
				ChainBudgetHopKey:   id.ChainBudgetHopKey,
			})
			if !budget.Allowed {
				writeProxyError(w, http.StatusTooManyRequests, budget.Description, serverID)
				h.writeAudit(id, rec, toolName, "budget_exceeded", started, hashText(string(bodyBytes)), "")
				return
			}
			if budget.Receipt != nil {
				chainReceipt = budget.Receipt
				defer func() {
					if chainFailed {
						_ = h.Quota.RollbackBudgetReceipt(chainReceipt)
						return
					}
					tokens := int64(1)
					cost := 0.0
					if id.ChainBudgetUnit == quota.BudgetUnitCostUSD {
						tokens = 0
						cost = 0.000001
					}
					_ = h.Quota.SettleBudgetReceipt(chainReceipt, tokens, cost)
				}()
			}
		}
	}

	suffix := chi.URLParam(r, "*")
	target, err := url.Parse(upstreamBase)
	if err != nil {
		chainFailed = true
		writeProxyError(w, http.StatusBadGateway, "mcp:upstream_invalid", serverID)
		return
	}
	if suffix != "" {
		target.Path = strings.TrimRight(target.Path, "/") + "/" + strings.TrimPrefix(suffix, "/")
	}
	if target.Path == "" {
		target.Path = "/"
	}

	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = h.guardedTransport()
	r = r.WithContext(egress.WithDecisionCallback(r.Context(), func(d egress.Decision) {
		status := "egress_would_block"
		if d.Blocked {
			status = "egress_blocked"
		}
		summary := ""
		if d.IP != nil {
			summary = d.IP.String()
		}
		h.writeAudit(id, rec, toolName, status, started, hashText(string(bodyBytes)), summary)
	}))
	origDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		origDirector(req)
		req.URL.Scheme = target.Scheme
		req.URL.Host = target.Host
		req.URL.Path = target.Path
		if target.RawQuery != "" {
			req.URL.RawQuery = target.RawQuery
		} else if suffix != "" {
			if i := strings.Index(suffix, "?"); i >= 0 {
				req.URL.RawQuery = suffix[i+1:]
				req.URL.Path = strings.TrimRight(target.Path, "/") + "/" + strings.TrimPrefix(suffix[:i], "/")
			}
		}
		req.Host = target.Host
		req.Header.Del("Authorization")
		if auth := strings.TrimSpace(rec.AuthHeader); auth != "" {
			if i := strings.Index(auth, ":"); i > 0 {
				req.Header.Set(strings.TrimSpace(auth[:i]), strings.TrimSpace(auth[i+1:]))
			} else {
				req.Header.Set("Authorization", auth)
			}
		}
	}
	proxy.FlushInterval = 50 * time.Millisecond
	proxy.ErrorHandler = func(rw http.ResponseWriter, req *http.Request, proxyErr error) {
		chainFailed = true
		h.Logger.Warn("mcp upstream proxy error", "server_id", serverID, "error", proxyErr)
		code := "mcp:upstream_unreachable"
		if proxyErr != nil && (errors.Is(proxyErr, egress.ErrForbidden) || strings.Contains(proxyErr.Error(), "egress:forbidden")) {
			code = "egress:forbidden"
		}
		writeProxyError(rw, http.StatusBadGateway, code, serverID)
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		status := "ok"
		if resp.StatusCode >= 400 {
			status = "error"
		}
		h.writeAudit(id, rec, toolName, status, started, hashText(string(bodyBytes)), strconv.Itoa(resp.StatusCode))
		return nil
	}

	proxy.ServeHTTP(w, r)
}

type ctxKey int

const identityCtxKey ctxKey = 1

func WithIdentity(ctx context.Context, id CallerIdentity) context.Context {
	return context.WithValue(ctx, identityCtxKey, id)
}

func identityFromContext(ctx context.Context) CallerIdentity {
	if v, ok := ctx.Value(identityCtxKey).(CallerIdentity); ok {
		return v
	}
	return CallerIdentity{}
}

func writeProxyError(w http.ResponseWriter, status int, message, serverID string) {
	msg := message
	if serverID != "" {
		msg = fmt.Sprintf("%s (server_id=%s)", message, serverID)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error": map[string]any{
			"message": msg,
			"type":    "gateway_error",
			"code":    message,
		},
	})
}

func (h *Handler) writeAudit(id CallerIdentity, rec MCPServer, toolName, status string, started time.Time, inputHash, upstreamStatus string) {
	if h.Audit == nil {
		return
	}
	ev := audit.Event{
		ID:           fmt.Sprintf("audit_%d", time.Now().UnixNano()),
		TenantID:     id.TenantID,
		EventTime:    time.Now().UTC().Format(time.RFC3339),
		EventType:    "mcp_tool_call",
		UserID:       id.UserID,
		UserEmail:    id.UserEmail,
		DepartmentID: id.DepartmentID,
		SessionID:    id.SessionID,
		ClientType:   clientTypeLabel(id),
		ClientIP:     id.ClientIP,
		Route:        "mcp-proxy",
		APITokenID:   id.APITokenID,
		LatencyMS:    time.Since(started).Milliseconds(),
		MCPServer:    rec.ID,
		MCPToolName:  toolName,
		ToolsCalled:  []string{toolName},
		MCPInputHash: inputHash,
		MCPStatus:    status,
		Digest: &audit.Digest{
			PromptHash:      inputHash,
			ResponseHash:    hashText(upstreamStatus),
			ResponseSummary: upstreamStatus,
		},
	}
	_ = h.Audit.Write(&ev)
}

func clientTypeLabel(id CallerIdentity) string {
	if id.AuthViaPAT {
		return "api-token"
	}
	return "web-portal"
}

func apiTokenIDStr(id int64) string {
	if id <= 0 {
		return ""
	}
	return strconv.FormatInt(id, 10)
}

func hashText(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
}
