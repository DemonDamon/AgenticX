package server

import (
	"net/http/httptest"
	"testing"
)

func TestMCPIdentityCopiesK1FromAgentToken(t *testing.T) {
	req := httptest.NewRequest("POST", "/mcp/demo/streamable-http", nil)
	req.Header.Set("X-AgenticX-Session-Id", "header-session")
	req.RemoteAddr = "127.0.0.1:9"
	id := requestIdentity{
		TenantID:          "t1",
		UserID:            "pat-owner",
		UserEmail:         "a@example.com",
		DepartmentID:      "d1",
		Scopes:            []string{"mcp:*"},
		SessionID:         "sess-token",
		TraceID:           "trace-token",
		BusinessUserID:    "U-biz",
		BillingAgentID:    "AGT-BILL",
		ExecutionAgentID:  "AGT-EXEC",
		AuthSubject:       "pat-owner",
		AgentChain:        []string{"AGT-BILL", "AGT-EXEC"},
		TokenID:           "tok-1",
		ThreadID:          "th-1",
		AuthViaAgentToken: true,
	}
	got := toMCPIdentity(id, req)
	if got.BusinessUserID != "U-biz" || got.BillingAgentID != "AGT-BILL" || got.ExecutingAgentID != "AGT-EXEC" {
		t.Fatalf("k1 agents = %+v", got)
	}
	if got.SessionID != "sess-token" || got.TraceID != "trace-token" || got.TokenID != "tok-1" || got.ThreadID != "th-1" {
		t.Fatalf("k1 session = %+v", got)
	}
	if len(got.AgentChain) != 2 || got.AgentChain[0] != "AGT-BILL" || got.AgentChain[1] != "AGT-EXEC" {
		t.Fatalf("chain = %#v", got.AgentChain)
	}
	if got.UserID != "pat-owner" {
		t.Fatalf("credential subject changed: %q", got.UserID)
	}
}
