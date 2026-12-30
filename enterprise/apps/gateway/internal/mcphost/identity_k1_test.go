package mcphost

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/quota"
)

type k1Audit struct {
	mu     sync.Mutex
	events []audit.Event
}

func (m *k1Audit) Write(event *audit.Event) error {
	if event == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.events = append(m.events, *event)
	return nil
}

func TestWriteToolAuditIncludesBillingAndExecutingAgent(t *testing.T) {
	writer := &k1Audit{}
	host := NewHost(nil, nil, nil, writer, nil)
	rec, _ := builtinServer("demo")
	identity := Identity{
		TenantID:         "t1",
		UserID:           "pat-owner",
		BusinessUserID:   "U-biz",
		BillingAgentID:   "AGT-BILL",
		ExecutingAgentID: "AGT-EXEC",
		SessionID:        "sess-1",
		TraceID:          "trace-1",
		Scopes:           []string{"mcp:*"},
	}
	_, status, err := host.invokeTool(context.Background(), rec, identity, "echo", map[string]any{"message": "hi"})
	if err != nil || status != "ok" {
		t.Fatalf("invoke status=%s err=%v", status, err)
	}
	if len(writer.events) == 0 {
		t.Fatal("expected audit event")
	}
	got := writer.events[len(writer.events)-1]
	if got.AgentID != "AGT-BILL" || got.ExecutionAgentID != "AGT-EXEC" {
		t.Fatalf("audit agents = %q %q", got.AgentID, got.ExecutionAgentID)
	}
	if got.BusinessUserID != "U-biz" || got.SessionID != "sess-1" || got.TraceID != "trace-1" {
		t.Fatalf("audit correlation = %+v", got)
	}
}

func TestInvokeToolQuotaContextIncludesBillingAgent(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	usagePath := filepath.Join(dir, "usage.json")
	cfg := `{
	  "defaults": {"role": {"staff": {"toolCallsPerMinute": 60, "action": "block"}}, "model": {}},
	  "users": {},
	  "departments": {},
	  "agents": {"AGT-BILL": {"toolCallsPerMinute": 1, "action": "block"}}
	}`
	if err := os.WriteFile(cfgPath, []byte(cfg), 0o600); err != nil {
		t.Fatal(err)
	}
	tracker := quota.NewTracker(cfgPath, usagePath, nil)
	host := NewHost(nil, nil, tracker, &k1Audit{}, nil)
	rec, _ := builtinServer("demo")
	rec.ToolCallsPerMin = 0
	identity := Identity{
		TenantID:       "t1",
		UserID:         "u1",
		BillingAgentID: "AGT-BILL",
		Scopes:         []string{"mcp:*"},
	}
	if _, status, err := host.invokeTool(context.Background(), rec, identity, "echo", map[string]any{"message": "one"}); err != nil || status != "ok" {
		t.Fatalf("first call status=%s err=%v", status, err)
	}
	_, status, err := host.invokeTool(context.Background(), rec, identity, "echo", map[string]any{"message": "two"})
	if err == nil || status != "rate_limited" {
		t.Fatalf("second call should hit agent toolCallsPerMinute=1, status=%s err=%v", status, err)
	}
}
