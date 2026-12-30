package mcphost

import (
	"context"
	"errors"
	"testing"
)

type countingBackend struct {
	calls int
}

func (b *countingBackend) Name() string { return BackendEcho }
func (b *countingBackend) ListTools(context.Context, *ServerRecord) ([]Tool, error) {
	return nil, nil
}
func (b *countingBackend) CallTool(context.Context, *ServerRecord, string, map[string]any) (CallResult, error) {
	b.calls++
	return textResult("ok", false), nil
}

func TestInvokeToolEnforceSkipsBackend(t *testing.T) {
	backend := &countingBackend{}
	host := NewHost(nil, nil, nil, nil, nil)
	host.backends[BackendEcho] = backend
	host.SetAccessGuard(func(context.Context, Identity, string, string) error {
		return errors.New("mcp:access_denied")
	})
	_, status, err := host.invokeTool(context.Background(), &ServerRecord{Name: "demo", BackendType: BackendEcho}, Identity{TenantID: "T1", UserID: "U1"}, "echo", map[string]any{"message": "hi"})
	if err == nil || status != "access_denied" {
		t.Fatalf("status=%s err=%v", status, err)
	}
	if backend.calls != 0 {
		t.Fatalf("CallTool calls = %d", backend.calls)
	}
}
