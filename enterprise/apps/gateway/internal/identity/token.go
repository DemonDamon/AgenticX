package identity

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type agentClaims struct {
	TenantID            string   `json:"tenant_id"`
	AuthSubject         string   `json:"auth_subject"`
	UserID              string   `json:"user_id"`
	BillingAgentID      string   `json:"billing_agent_id"`
	ExecutingAgentID    string   `json:"executing_agent_id"`
	AgentChain          []string `json:"agent_chain"`
	SessionID           string   `json:"session_id"`
	ThreadID            string   `json:"thread_id"`
	TraceID             string   `json:"trace_id"`
	TokenID             string   `json:"token_id"`
	AuthzVersion        int64    `json:"azv"`
	ChainBudgetID       string   `json:"cbid,omitempty"`
	ChainBudgetUnit     string   `json:"cbu,omitempty"`
	ChainBudgetLimit    float64  `json:"cbl,omitempty"`
	ChainBudgetHopLimit float64  `json:"cbhl,omitempty"`
	Type                string   `json:"typ"`
	jwt.RegisteredClaims
}

func Issue(keys *KeySet, ctx Context, audience string, ttl time.Duration, now time.Time) (string, error) {
	if !keys.Enabled() {
		return "", errors.New("agent_token_disabled")
	}
	if audience != AudienceModel && audience != AudienceTool && audience != AudienceAgent {
		return "", errors.New("invalid audience")
	}
	if ttl <= 0 {
		ttl = time.Duration(DefaultTTL) * time.Second
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if ctx.TokenID == "" {
		ctx.TokenID = fmt.Sprintf("agt_%d", now.UnixNano())
	}
	claims := agentClaims{
		TenantID:            ctx.TenantID,
		AuthSubject:         ctx.AuthSubject,
		UserID:              ctx.UserID,
		BillingAgentID:      ctx.BillingAgentID,
		ExecutingAgentID:    ctx.ExecutingAgentID,
		AgentChain:          append([]string{}, ctx.AgentChain...),
		SessionID:           ctx.SessionID,
		ThreadID:            ctx.ThreadID,
		TraceID:             ctx.TraceID,
		TokenID:             ctx.TokenID,
		AuthzVersion:        ctx.AuthzVersion,
		ChainBudgetID:       strings.TrimSpace(ctx.ChainBudgetID),
		ChainBudgetUnit:     strings.TrimSpace(ctx.ChainBudgetUnit),
		ChainBudgetLimit:    ctx.ChainBudgetLimit,
		ChainBudgetHopLimit: ctx.ChainBudgetHopLimit,
		Type:                TokenType,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    Issuer,
			Subject:   ctx.ExecutingAgentID,
			Audience:  jwt.ClaimStrings{audience},
			ExpiresAt: jwt.NewNumericDate(now.Add(ttl)),
			IssuedAt:  jwt.NewNumericDate(now),
			ID:        ctx.TokenID,
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"] = keys.currentKID
	return token.SignedString(keys.current)
}

func Verify(keys *KeySet, raw, expectedAud string, now time.Time) (Context, error) {
	ctx, aud, err := VerifyAny(keys, raw, now)
	if err != nil {
		return Context{}, err
	}
	if expectedAud != "" && aud != expectedAud {
		return Context{}, errors.New("agent token audience mismatch")
	}
	return ctx, nil
}

func VerifyAny(keys *KeySet, raw string, now time.Time) (Context, string, error) {
	if !keys.Enabled() {
		return Context{}, "", errors.New("agent_token_disabled")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	claims := &agentClaims{}
	parsed, err := jwt.ParseWithClaims(raw, claims, func(t *jwt.Token) (any, error) {
		if t.Method != jwt.SigningMethodRS256 {
			return nil, fmt.Errorf("unexpected signing method: %s", t.Method.Alg())
		}
		kid, _ := t.Header["kid"].(string)
		pub := keys.publicForKID(kid)
		if pub == nil {
			return nil, errors.New("unknown agent token kid")
		}
		return pub, nil
	}, jwt.WithIssuer(Issuer), jwt.WithTimeFunc(func() time.Time { return now }))
	if err != nil {
		return Context{}, "", err
	}
	if !parsed.Valid {
		return Context{}, "", errors.New("agent token invalid")
	}
	if claims.Type != TokenType {
		return Context{}, "", errors.New("agent token type mismatch")
	}
	if len(claims.Audience) != 1 {
		return Context{}, "", errors.New("agent token audience missing")
	}
	if len(claims.AgentChain) == 0 || len(claims.AgentChain) > MaxChain {
		return Context{}, "", errors.New("agent token chain invalid")
	}
	return Context{
		TenantID:            strings.TrimSpace(claims.TenantID),
		AuthSubject:         strings.TrimSpace(claims.AuthSubject),
		UserID:              strings.TrimSpace(claims.UserID),
		BillingAgentID:      strings.TrimSpace(claims.BillingAgentID),
		ExecutingAgentID:    strings.TrimSpace(claims.ExecutingAgentID),
		AgentChain:          append([]string{}, claims.AgentChain...),
		SessionID:           strings.TrimSpace(claims.SessionID),
		ThreadID:            strings.TrimSpace(claims.ThreadID),
		TraceID:             strings.TrimSpace(claims.TraceID),
		TokenID:             strings.TrimSpace(claims.TokenID),
		AuthzVersion:        claims.AuthzVersion,
		ChainBudgetID:       strings.TrimSpace(claims.ChainBudgetID),
		ChainBudgetUnit:     strings.TrimSpace(claims.ChainBudgetUnit),
		ChainBudgetLimit:    claims.ChainBudgetLimit,
		ChainBudgetHopLimit: claims.ChainBudgetHopLimit,
	}, claims.Audience[0], nil
}

// LooksLikeAgentToken reports whether the unverified payload issuer is the internal issuer.
func LooksLikeAgentToken(raw string) bool {
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return false
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	var peek struct {
		Issuer string `json:"iss"`
	}
	if err := json.Unmarshal(payload, &peek); err != nil {
		return false
	}
	return peek.Issuer == Issuer
}

func NormalizeAudience(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "model", AudienceModel:
		return AudienceModel
	case "tool", AudienceTool:
		return AudienceTool
	case "agent", AudienceAgent:
		return AudienceAgent
	default:
		return ""
	}
}
