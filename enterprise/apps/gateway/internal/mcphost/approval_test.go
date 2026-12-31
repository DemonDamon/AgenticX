package mcphost

import (
	"context"
	"errors"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/approval"
)

func TestRequireApprovalOpensTicketAndSkipsBackend(t *testing.T) {
	backend := &countingBackend{}
	host := NewHost(nil, nil, nil, nil, nil)
	host.backends[BackendEcho] = backend
	host.SetApprovalStore(approval.NewStore())
	host.SetAccessGuard(func(context.Context, Identity, string, string) error {
		return errors.New("mcp:approval_required")
	})
	_, status, err := host.invokeTool(context.Background(), &ServerRecord{Name: "erp", BackendType: BackendEcho}, Identity{TenantID: "T1", UserID: "U1"}, "write_invoice", map[string]any{"id": "1"})
	if err == nil || status != "approval_required" {
		t.Fatalf("status=%s err=%v", status, err)
	}
	if backend.calls != 0 {
		t.Fatalf("CallTool calls = %d", backend.calls)
	}
}

func TestWriteToolRequiresIdempotencyKey(t *testing.T) {
	backend := &countingBackend{}
	host := NewHost(nil, nil, nil, nil, nil)
	host.backends[BackendEcho] = backend
	host.SetApprovalStore(approval.NewStore())
	_, status, err := host.invokeTool(context.Background(), &ServerRecord{Name: "erp", BackendType: BackendEcho}, Identity{TenantID: "T1", UserID: "U1"}, "write_invoice", map[string]any{"id": "1"})
	if err == nil || status != "idempotency_required" {
		t.Fatalf("status=%s err=%v", status, err)
	}
	if backend.calls != 0 {
		t.Fatalf("CallTool calls = %d", backend.calls)
	}
}

type failBackend struct{ calls int }

func (b *failBackend) Name() string { return BackendEcho }
func (b *failBackend) ListTools(context.Context, *ServerRecord) ([]Tool, error) {
	return nil, nil
}
func (b *failBackend) CallTool(context.Context, *ServerRecord, string, map[string]any) (CallResult, error) {
	b.calls++
	return CallResult{}, errors.New("upstream timeout")
}

func TestUnknownIdempotencyDoesNotRetry(t *testing.T) {
	backend := &failBackend{}
	host := NewHost(nil, nil, nil, nil, nil)
	host.backends[BackendEcho] = backend
	ctx := approval.WithIdempotencyKey(context.Background(), "k1")
	_, _, err := host.invokeTool(ctx, &ServerRecord{Name: "erp", BackendType: BackendEcho}, Identity{TenantID: "T1", UserID: "U1"}, "write_invoice", map[string]any{"id": "1"})
	if err == nil {
		t.Fatal("first call should fail")
	}
	_, status, err := host.invokeTool(ctx, &ServerRecord{Name: "erp", BackendType: BackendEcho}, Identity{TenantID: "T1", UserID: "U1"}, "write_invoice", map[string]any{"id": "1"})
	if err == nil || status != "idempotency_unknown" {
		t.Fatalf("status=%s err=%v", status, err)
	}
	if backend.calls != 1 {
		t.Fatalf("backend calls=%d", backend.calls)
	}
}
