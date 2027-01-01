package server

import (
	"errors"
	"net/http"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/identity"
)

var errExternalIssuerNotConfigured = errors.New("external issuer not configured")

func (s *Server) externalTrust() *identity.ExternalTrust {
	if s == nil {
		return nil
	}
	if s.externalLoader != nil {
		return s.externalLoader.Trust()
	}
	return s.externalIssuers
}

func (s *Server) identityFromExternalToken(r *http.Request, token string) (requestIdentity, error) {
	trust := s.externalTrust()
	if trust == nil {
		return requestIdentity{}, errExternalIssuerNotConfigured
	}
	claims, err := trust.Verify(token, time.Now().UTC())
	if err != nil {
		return requestIdentity{}, err
	}
	userID := claims.AuthSubject
	if userID == "" {
		userID = claims.UserID
	}
	id := requestIdentity{
		TenantID:          claims.TenantID,
		UserID:            userID,
		SessionID:         claims.SessionID,
		Scopes:            []string{"workspace:chat"},
		ClientType:        "external-issuer",
		AgentID:           claims.ExecutingAgentID,
		BusinessUserID:    claims.UserID,
		BillingAgentID:    claims.BillingAgentID,
		ExecutionAgentID:  claims.ExecutingAgentID,
		AuthSubject:       claims.AuthSubject,
		AgentChain:        append([]string{}, claims.AgentChain...),
		TokenID:           claims.TokenID,
		ThreadID:          claims.ThreadID,
		TraceID:           claims.TraceID,
		AuthViaAgentToken: true,
	}
	id = enrichTraceFromRequest(id, r)
	id.SessionID = claims.SessionID
	id.AgentID = claims.ExecutingAgentID
	if claims.TraceID != "" {
		id.TraceID = claims.TraceID
	}
	return id, nil
}
