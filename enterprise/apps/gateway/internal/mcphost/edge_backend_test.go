package mcphost

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/edge"
	policyengine "github.com/agenticx/enterprise/policy-engine"
)

func edgeHost(t *testing.T, policy PolicyEvaluator) (*Host, *edge.Manager, *edge.Session, string) {
	t.Helper()
	host := NewHost(nil, nil, nil, &k1Audit{}, policy)
	mgr := edge.NewManager(nil)
	host.SetEdgeManager(mgr)
	sess, err := mgr.Open(edge.NodeInfo{
		TenantID:    "t1",
		UserID:      "owner-1",
		DeptID:      "dept-1",
		DeviceID:    "near-ffffffffffffffffffffffffffffffff",
		DisplayName: "desk",
	})
	if err != nil {
		t.Fatal(err)
	}
	hosted, err := mgr.Register(edge.RegisterInput{
		TenantID:     "t1",
		UserID:       "owner-1",
		DeptID:       "dept-1",
		DeviceID:     sess.DeviceID,
		SessionNonce: sess.Nonce,
		Shares: []edge.ShareSpec{{
			Kind:        "mcp",
			LocalName:   "files",
			CallerScope: "self",
			ExpiresAt:   time.Now().Add(time.Hour),
			Tools: []edge.ToolSpec{{
				Name:        "read_file",
				Description: "read",
				InputSchema: []byte(`{"type":"object"}`),
			}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return host, mgr, sess, hosted[0]
}

func TestListRegistryOmitsEdgeWhenNoShares(t *testing.T) {
	host := NewHost(nil, nil, nil, nil, nil)
	host.SetEdgeManager(edge.NewManager(nil))
	entries, err := host.ListRegistry(context.Background(), Identity{TenantID: "t1", UserID: "owner-1", Scopes: []string{"mcp:*"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name, "edg-") {
			t.Fatalf("unexpected edge entry %#v", entry)
		}
	}
}

func TestEdgeToolsHiddenFromOtherUser(t *testing.T) {
	host, _, _, hosted := edgeHost(t, nil)
	ownerTools, err := host.listTools(context.Background(), mustEdgeRecord(t, host, hosted), Identity{
		TenantID: "t1", UserID: "owner-1", BusinessUserID: "owner-1", Scopes: []string{"mcp:*"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(ownerTools) != 1 || ownerTools[0].Name != "read_file" {
		t.Fatalf("owner tools = %#v", ownerTools)
	}
	otherTools, err := host.listTools(context.Background(), mustEdgeRecord(t, host, hosted), Identity{
		TenantID: "t1", UserID: "other-2", BusinessUserID: "other-2", Scopes: []string{"mcp:*"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(otherTools) != 0 {
		t.Fatalf("other user saw tools %#v", otherTools)
	}
}

func mustEdgeRecord(t *testing.T, host *Host, name string) *ServerRecord {
	t.Helper()
	rec, err := host.ResolveServer(context.Background(), "t1", name)
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

func TestEdgeResultPolicyBlock(t *testing.T) {
	host, mgr, sess, hosted := edgeHost(t, func(text string, ctx policyengine.EvalContext) policyengine.EvaluateResult {
		if strings.Contains(text, "SECRET_RESULT") {
			return policyengine.EvaluateResult{Blocked: true}
		}
		return policyengine.EvaluateResult{}
	})
	go func() {
		ev := <-sess.Events
		_ = mgr.SubmitResult(edge.ResultInput{
			TenantID:     "t1",
			UserID:       "owner-1",
			DeviceID:     sess.DeviceID,
			SessionNonce: sess.Nonce,
			RequestID:    ev.RequestID,
			OK:           true,
			Content:      "SECRET_RESULT",
		})
	}()
	rec := mustEdgeRecord(t, host, hosted)
	_, status, err := host.invokeTool(context.Background(), rec, Identity{
		TenantID: "t1", UserID: "owner-1", BusinessUserID: "owner-1", Scopes: []string{"mcp:*"},
	}, "read_file", map[string]any{"path": "a.txt"})
	if err == nil || status != "blocked" {
		t.Fatalf("status=%s err=%v", status, err)
	}
}

func TestEdgeAuditIncludesDeviceAndAgents(t *testing.T) {
	writer := &k1Audit{}
	host := NewHost(nil, nil, nil, writer, nil)
	mgr := edge.NewManager(nil)
	host.SetEdgeManager(mgr)
	sess, err := mgr.Open(edge.NodeInfo{
		TenantID: "t1", UserID: "owner-1", DeptID: "dept-1",
		DeviceID: "near-ffffffffffffffffffffffffffffffff", DisplayName: "desk",
	})
	if err != nil {
		t.Fatal(err)
	}
	hosted, err := mgr.Register(edge.RegisterInput{
		TenantID: "t1", UserID: "owner-1", DeptID: "dept-1",
		DeviceID: sess.DeviceID, SessionNonce: sess.Nonce,
		Shares: []edge.ShareSpec{{
			Kind: "mcp", LocalName: "files", CallerScope: "self",
			ExpiresAt: time.Now().Add(time.Hour),
			Tools:     []edge.ToolSpec{{Name: "read_file", InputSchema: []byte(`{"type":"object"}`)}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		ev := <-sess.Events
		_ = mgr.SubmitResult(edge.ResultInput{
			TenantID: "t1", UserID: "owner-1", DeviceID: sess.DeviceID,
			SessionNonce: sess.Nonce, RequestID: ev.RequestID, OK: true, Content: "ok",
		})
	}()
	rec := mustEdgeRecord(t, host, hosted[0])
	_, status, err := host.invokeTool(context.Background(), rec, Identity{
		TenantID: "t1", UserID: "pat-owner", BusinessUserID: "owner-1",
		BillingAgentID: "AGT-BILL", ExecutingAgentID: "AGT-EXEC",
		Scopes: []string{"mcp:*"},
	}, "read_file", map[string]any{})
	if err != nil || status != "ok" {
		t.Fatalf("status=%s err=%v", status, err)
	}
	if len(writer.events) == 0 {
		t.Fatal("missing audit")
	}
	got := writer.events[len(writer.events)-1]
	if got.DeviceID != sess.DeviceID {
		t.Fatalf("device = %q", got.DeviceID)
	}
	if got.BusinessUserID != "owner-1" || got.AgentID != "AGT-BILL" || got.ExecutionAgentID != "AGT-EXEC" {
		t.Fatalf("audit = %+v", got)
	}
}
