package identity

import (
	"context"
	"strings"
	"time"
)

// ExchangeRequest is the runtime payload for POST /internal/agent-token.
type ExchangeRequest struct {
	SessionID           string
	AgentID             string
	Audience            string
	ThreadID            string
	TraceID             string
	ParentToken         string
	ChainBudgetID       string
	ChainBudgetUnit     string
	ChainBudgetLimit    float64
	ChainBudgetHopLimit float64
}

// Exchange issues a short-lived Agent token after server-side session checks.
func Exchange(ctx context.Context, keys *KeySet, lookup Lookup, tenantID, authSubject string, req ExchangeRequest, now time.Time) (string, Context, error) {
	if !keys.Enabled() {
		return "", Context{}, ErrDisabled
	}
	if lookup == nil {
		return "", Context{}, ErrUnavailable
	}
	audience := NormalizeAudience(req.Audience)
	if audience == "" {
		return "", Context{}, ErrInvalid
	}
	sessionID := strings.TrimSpace(req.SessionID)
	agentID := strings.TrimSpace(req.AgentID)
	if sessionID == "" || agentID == "" || strings.TrimSpace(tenantID) == "" {
		return "", Context{}, ErrInvalid
	}
	session, found, err := lookup.Session(ctx, tenantID, sessionID)
	if err != nil {
		return "", Context{}, ErrUnavailable
	}
	if !found || session.Archived || session.Status == "archived" {
		return "", Context{}, ErrInvalid
	}
	if session.CreatorUserID != "" {
		user, ufound, uerr := lookup.User(ctx, tenantID, session.CreatorUserID)
		if uerr != nil {
			return "", Context{}, ErrUnavailable
		}
		if !ufound || user.Deleted || user.Status != "active" {
			return "", Context{}, ErrInvalid
		}
	}
	active, aerr := lookup.AgentActive(ctx, tenantID, agentID)
	if aerr != nil {
		return "", Context{}, ErrUnavailable
	}
	if !active {
		return "", Context{}, ErrInvalid
	}
	billingActive, berr := lookup.AgentActive(ctx, tenantID, session.BillingAgentID)
	if berr != nil {
		return "", Context{}, ErrUnavailable
	}
	if !billingActive {
		return "", Context{}, ErrInvalid
	}

	chain := []string{session.BillingAgentID}
	if strings.TrimSpace(req.ParentToken) == "" {
		if agentID != session.BillingAgentID {
			return "", Context{}, ErrInvalid
		}
	} else {
		parent, _, verr := VerifyAny(keys, req.ParentToken, now)
		if verr != nil {
			return "", Context{}, ErrInvalid
		}
		if parent.TenantID != tenantID || parent.SessionID != sessionID {
			return "", Context{}, ErrInvalid
		}
		if err := RecheckLive(ctx, lookup, parent); err != nil {
			return "", Context{}, err
		}
		if contains(parent.AgentChain, agentID) {
			return "", Context{}, ErrInvalid
		}
		members, merr := lookup.SessionMembers(ctx, tenantID, sessionID)
		if merr != nil {
			return "", Context{}, ErrUnavailable
		}
		if agentID != session.BillingAgentID && !contains(members, agentID) {
			return "", Context{}, ErrInvalid
		}
		chain = append(append([]string{}, parent.AgentChain...), agentID)
		if len(chain) > MaxChain {
			return "", Context{}, ErrInvalid
		}
	}

	userID := session.CreatorUserID
	var azv int64
	if userID != "" {
		user, _, _ := lookup.User(ctx, tenantID, userID)
		azv = user.AuthzVersion
	}
	issued := Context{
		TenantID:            tenantID,
		AuthSubject:         authSubject,
		UserID:              userID,
		BillingAgentID:      session.BillingAgentID,
		ExecutingAgentID:    agentID,
		AgentChain:          chain,
		SessionID:           sessionID,
		ThreadID:            strings.TrimSpace(req.ThreadID),
		TraceID:             strings.TrimSpace(req.TraceID),
		AuthzVersion:        azv,
		ChainBudgetID:       strings.TrimSpace(req.ChainBudgetID),
		ChainBudgetUnit:     strings.TrimSpace(req.ChainBudgetUnit),
		ChainBudgetLimit:    req.ChainBudgetLimit,
		ChainBudgetHopLimit: req.ChainBudgetHopLimit,
	}
	token, ierr := Issue(keys, issued, audience, time.Duration(DefaultTTL)*time.Second, now)
	if ierr != nil {
		return "", Context{}, ierr
	}
	verified, _, _ := VerifyAny(keys, token, now)
	return token, verified, nil
}

// RecheckLive rejects archived sessions, disabled users, and stale authz versions.
func RecheckLive(ctx context.Context, lookup Lookup, claims Context) error {
	if lookup == nil {
		return ErrUnavailable
	}
	session, found, err := lookup.Session(ctx, claims.TenantID, claims.SessionID)
	if err != nil {
		return ErrUnavailable
	}
	if !found || session.Archived || session.Status == "archived" {
		return ErrInvalid
	}
	if claims.UserID == "" {
		return nil
	}
	user, ufound, uerr := lookup.User(ctx, claims.TenantID, claims.UserID)
	if uerr != nil {
		return ErrUnavailable
	}
	if !ufound || user.Deleted || user.Status != "active" {
		return ErrInvalid
	}
	if user.AuthzVersion != claims.AuthzVersion {
		return ErrInvalid
	}
	return nil
}

func contains(items []string, want string) bool {
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}
