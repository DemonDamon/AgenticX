package server

import (
	"net/http"
	"time"
)

func (s *Server) identityFromExternalToken(r *http.Request, token string) (requestIdentity, error) {
	claims, err := s.externalIssuers.Verify(token, time.Now().UTC())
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
