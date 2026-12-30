package identity

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/gatewayinternal"
	"github.com/golang-jwt/jwt/v5"
)

const (
	portalIssuer               = "agenticx-enterprise-web-portal"
	defaultExternalIssuersFile = "../../.runtime/admin/external-issuers.json"
)

var allowedExternalAlgs = map[string]bool{
	"RS256": true, "RS384": true, "RS512": true, "ES256": true, "ES384": true,
}

// ClaimMap names the external JWT claims that fill InvocationContext.
type ClaimMap struct {
	TenantID         string `json:"tenant_id"`
	AuthSubject      string `json:"auth_subject"`
	UserID           string `json:"user_id"`
	BillingAgentID   string `json:"billing_agent_id"`
	ExecutingAgentID string `json:"executing_agent_id"`
	AgentChain       string `json:"agent_chain"`
	SessionID        string `json:"session_id"`
	ThreadID         string `json:"thread_id"`
	TraceID          string `json:"trace_id"`
	TokenID          string `json:"token_id"`
}

// ExternalIssuer is one trusted third-party token issuer.
type ExternalIssuer struct {
	Issuer     string   `json:"issuer"`
	JWKSURL    string   `json:"jwks_url"`
	Audience   string   `json:"audience"`
	Algorithms []string `json:"algorithms"`
	Claims     ClaimMap `json:"claims"`
}

type externalSnapshot struct {
	Issuers []ExternalIssuer `json:"issuers"`
}

// ExternalTrust verifies tokens from configured external issuers.
type ExternalTrust struct {
	issuers map[string]ExternalIssuer
	order   []string
	jwks    *JWKSCache
}

func DefaultClaimMap() ClaimMap {
	return ClaimMap{
		TenantID: "tenant_id", AuthSubject: "sub", UserID: "user_id",
		BillingAgentID: "billing_agent_id", ExecutingAgentID: "executing_agent_id",
		AgentChain: "agent_chain", SessionID: "session_id", ThreadID: "thread_id",
		TraceID: "trace_id", TokenID: "jti",
	}
}

func NewExternalTrust(issuers []ExternalIssuer, client *http.Client) *ExternalTrust {
	trust := &ExternalTrust{issuers: map[string]ExternalIssuer{}, jwks: NewJWKSCache(client)}
	for _, item := range sanitizeIssuers(issuers) {
		if _, exists := trust.issuers[item.Issuer]; exists {
			continue
		}
		trust.issuers[item.Issuer] = item
		trust.order = append(trust.order, item.Issuer)
	}
	return trust
}

func LoadExternalIssuersFromEnv() *ExternalTrust {
	path := strings.TrimSpace(os.Getenv("GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL"))
	if !gatewayinternal.IsHTTPURL(path) {
		path = strings.TrimSpace(os.Getenv("GATEWAY_EXTERNAL_ISSUERS_FILE"))
		if path == "" {
			cwd, _ := os.Getwd()
			path = filepath.Clean(filepath.Join(cwd, defaultExternalIssuersFile))
		}
	}
	raw, err := readExternalSnapshot(path)
	if err != nil || len(raw) == 0 {
		return NewExternalTrust(nil, nil)
	}
	var snap externalSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return NewExternalTrust(nil, nil)
	}
	return NewExternalTrust(snap.Issuers, nil)
}

func readExternalSnapshot(path string) ([]byte, error) {
	if gatewayinternal.IsHTTPURL(path) {
		raw, code, err := gatewayinternal.HTTPGet(path)
		if err != nil || code < 200 || code >= 300 {
			return nil, errors.New("external issuer snapshot unavailable")
		}
		return raw, nil
	}
	return os.ReadFile(path)
}

func sanitizeIssuers(in []ExternalIssuer) []ExternalIssuer {
	out := make([]ExternalIssuer, 0, len(in))
	for _, item := range in {
		item.Issuer = strings.TrimSpace(item.Issuer)
		item.JWKSURL = strings.TrimSpace(item.JWKSURL)
		item.Audience = strings.TrimSpace(item.Audience)
		if item.Issuer == "" || item.JWKSURL == "" {
			continue
		}
		if item.Issuer == portalIssuer || item.Issuer == Issuer {
			continue
		}
		algs := make([]string, 0, len(item.Algorithms))
		if len(item.Algorithms) == 0 {
			algs = []string{"RS256"}
		} else {
			bad := false
			for _, alg := range item.Algorithms {
				alg = strings.TrimSpace(alg)
				if alg == "none" || strings.HasPrefix(alg, "HS") || !allowedExternalAlgs[alg] {
					bad = true
					break
				}
				algs = append(algs, alg)
			}
			if bad {
				continue
			}
		}
		item.Algorithms = algs
		item.Claims = mergeClaimMap(item.Claims)
		out = append(out, item)
	}
	return out
}

func mergeClaimMap(in ClaimMap) ClaimMap {
	def := DefaultClaimMap()
	if in.TenantID == "" {
		in.TenantID = def.TenantID
	}
	if in.AuthSubject == "" {
		in.AuthSubject = def.AuthSubject
	}
	if in.UserID == "" {
		in.UserID = def.UserID
	}
	if in.BillingAgentID == "" {
		in.BillingAgentID = def.BillingAgentID
	}
	if in.ExecutingAgentID == "" {
		in.ExecutingAgentID = def.ExecutingAgentID
	}
	if in.AgentChain == "" {
		in.AgentChain = def.AgentChain
	}
	if in.SessionID == "" {
		in.SessionID = def.SessionID
	}
	if in.ThreadID == "" {
		in.ThreadID = def.ThreadID
	}
	if in.TraceID == "" {
		in.TraceID = def.TraceID
	}
	if in.TokenID == "" {
		in.TokenID = def.TokenID
	}
	return in
}

func (t *ExternalTrust) HasIssuer(issuer string) bool {
	if t == nil {
		return false
	}
	_, ok := t.issuers[strings.TrimSpace(issuer)]
	return ok
}

func PeekIssuer(raw string) string {
	parts := strings.Split(raw, ".")
	if len(parts) < 2 {
		return ""
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ""
	}
	var peek struct {
		Issuer string `json:"iss"`
	}
	if err := json.Unmarshal(payload, &peek); err != nil {
		return ""
	}
	return strings.TrimSpace(peek.Issuer)
}

func peekHeader(raw string) (alg, kid string) {
	parts := strings.Split(raw, ".")
	if len(parts) < 1 {
		return "", ""
	}
	header, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", ""
	}
	var peek struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := json.Unmarshal(header, &peek); err != nil {
		return "", ""
	}
	return peek.Alg, peek.Kid
}

func (t *ExternalTrust) Verify(raw string, now time.Time) (Context, error) {
	if t == nil {
		return Context{}, errors.New("external issuer not configured")
	}
	alg, kid := peekHeader(raw)
	if alg == "" || strings.EqualFold(alg, "none") || strings.HasPrefix(alg, "HS") {
		return Context{}, errors.New("external token algorithm rejected")
	}
	issuerName := PeekIssuer(raw)
	cfg, ok := t.issuers[issuerName]
	if !ok {
		return Context{}, errors.New("external issuer mismatch")
	}
	if !contains(cfg.Algorithms, alg) {
		return Context{}, errors.New("external token algorithm rejected")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	claims := jwt.MapClaims{}
	parsed, err := jwt.ParseWithClaims(raw, claims, func(token *jwt.Token) (any, error) {
		if token.Method == nil || token.Method.Alg() != alg {
			return nil, errors.New("external token algorithm rejected")
		}
		if _, ok := token.Method.(*jwt.SigningMethodRSA); !ok {
			if _, ok := token.Method.(*jwt.SigningMethodECDSA); !ok {
				return nil, errors.New("external token algorithm rejected")
			}
		}
		return t.jwks.Key(cfg.JWKSURL, kid)
	}, jwt.WithIssuer(cfg.Issuer), jwt.WithAudience(cfg.Audience), jwt.WithTimeFunc(func() time.Time { return now }))
	if err != nil {
		return Context{}, fmt.Errorf("external token: %w", err)
	}
	if !parsed.Valid {
		return Context{}, errors.New("external token invalid")
	}
	return mapExternalClaims(cfg, claims)
}

func mapExternalClaims(cfg ExternalIssuer, claims jwt.MapClaims) (Context, error) {
	get := func(name string) string {
		if name == "" {
			return ""
		}
		v, ok := claims[name]
		if !ok || v == nil {
			return ""
		}
		switch typed := v.(type) {
		case string:
			return strings.TrimSpace(typed)
		default:
			return strings.TrimSpace(fmt.Sprint(typed))
		}
	}
	ctx := Context{
		TenantID:         get(cfg.Claims.TenantID),
		AuthSubject:      get(cfg.Claims.AuthSubject),
		UserID:           get(cfg.Claims.UserID),
		BillingAgentID:   get(cfg.Claims.BillingAgentID),
		ExecutingAgentID: get(cfg.Claims.ExecutingAgentID),
		SessionID:        get(cfg.Claims.SessionID),
		ThreadID:         get(cfg.Claims.ThreadID),
		TraceID:          get(cfg.Claims.TraceID),
		TokenID:          get(cfg.Claims.TokenID),
	}
	if ctx.TenantID == "" || ctx.UserID == "" {
		return Context{}, errors.New("external token missing identity claims")
	}
	if raw, ok := claims[cfg.Claims.AgentChain]; ok {
		switch typed := raw.(type) {
		case []any:
			for _, item := range typed {
				ctx.AgentChain = append(ctx.AgentChain, strings.TrimSpace(fmt.Sprint(item)))
			}
		case []string:
			ctx.AgentChain = append([]string{}, typed...)
		}
	}
	if len(ctx.AgentChain) == 0 && ctx.ExecutingAgentID != "" {
		ctx.AgentChain = []string{ctx.ExecutingAgentID}
	}
	if len(ctx.AgentChain) > MaxChain {
		return Context{}, errors.New("external token chain invalid")
	}
	return ctx, nil
}
