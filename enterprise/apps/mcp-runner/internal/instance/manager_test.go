package instance

import (
	"context"
	"io"
	"strings"
	"sync"
	"testing"

	"github.com/agenticx/enterprise/mcp-runner/internal/runtime"
)

func TestInstanceEnvIsolated(t *testing.T) {
	fake := runtime.NewFakeExecutor()
	mgr := NewManager(fake, []string{"registry.internal/"}, runtime.DefaultLimits())
	a, err := mgr.Deploy(context.Background(), runtime.DeployRequest{
		Name:  "svc-a",
		Image: "registry.internal/mcp/echo:1",
		Env:   map[string]string{"PACK_VALUE": "fixture-a-aaa"},
	})
	if err != nil {
		t.Fatal(err)
	}
	b, err := mgr.Deploy(context.Background(), runtime.DeployRequest{
		Name:  "svc-b",
		Image: "registry.internal/mcp/echo:1",
		Env:   map[string]string{"PACK_VALUE": "fixture-b-bbb"},
	})
	if err != nil {
		t.Fatal(err)
	}
	fake.SetLogs(a.ID, []string{"a fixture-a-aaa"})
	fake.SetLogs(b.ID, []string{"b fixture-b-bbb"})
	viewB, err := mgr.Get(b.ID)
	if err != nil {
		t.Fatal(err)
	}
	raw := viewB.Name + viewB.Image + viewB.Status + viewB.Version
	if strings.Contains(raw, "fixture-a-aaa") || strings.Contains(raw, "fixture-b-bbb") {
		t.Fatalf("inspect leaked secret: %+v", viewB)
	}
	logsB, err := mgr.Logs(context.Background(), b.ID)
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(logsB, "\n")
	if strings.Contains(joined, "fixture-a-aaa") {
		t.Fatalf("instance B logs contained instance A secret: %s", joined)
	}
	if strings.Contains(joined, "fixture-b-bbb") {
		t.Fatalf("instance B logs contained own secret: %s", joined)
	}
}

func TestMCPSequentialCallsReuseStdio(t *testing.T) {
	exec := &onceAttachExecutor{inner: runtime.NewFakeExecutor()}
	mgr := NewManager(exec, []string{"registry.internal/"}, runtime.DefaultLimits())
	created, err := mgr.Deploy(context.Background(), runtime.DeployRequest{
		Name:  "echo-pack",
		Image: "registry.internal/mcp/echo:1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.Start(context.Background(), created.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.MCP(context.Background(), created.ID, []byte(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`)); err != nil {
		t.Fatalf("initialize: %v", err)
	}
	if _, err := mgr.MCP(context.Background(), created.ID, []byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}`)); err != nil {
		t.Fatalf("notify: %v", err)
	}
	listed, err := mgr.MCP(context.Background(), created.ID, []byte(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`))
	if err != nil {
		t.Fatalf("tools/list: %v", err)
	}
	if !strings.Contains(string(listed), "pack_echo") {
		t.Fatalf("tools/list=%s", listed)
	}
	called, err := mgr.MCP(context.Background(), created.ID, []byte(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"pack_echo"}}`))
	if err != nil {
		t.Fatalf("tools/call: %v", err)
	}
	if !strings.Contains(string(called), "pack-echo") {
		t.Fatalf("tools/call=%s", called)
	}
	if exec.Attaches() != 1 {
		t.Fatalf("AttachStdio calls=%d, want 1", exec.Attaches())
	}
	if _, err := mgr.Stop(context.Background(), created.ID); err != nil {
		t.Fatal(err)
	}
}

type onceAttachExecutor struct {
	inner    *runtime.FakeExecutor
	mu       sync.Mutex
	attaches int
}

func (o *onceAttachExecutor) Create(ctx context.Context, spec runtime.ContainerSpec) (string, error) {
	return o.inner.Create(ctx, spec)
}
func (o *onceAttachExecutor) Start(ctx context.Context, runtimeID string) error {
	return o.inner.Start(ctx, runtimeID)
}
func (o *onceAttachExecutor) Stop(ctx context.Context, runtimeID string) error {
	return o.inner.Stop(ctx, runtimeID)
}
func (o *onceAttachExecutor) Inspect(ctx context.Context, runtimeID string) (runtime.InstanceStatus, error) {
	return o.inner.Inspect(ctx, runtimeID)
}
func (o *onceAttachExecutor) Logs(ctx context.Context, runtimeID string) ([]string, error) {
	return o.inner.Logs(ctx, runtimeID)
}
func (o *onceAttachExecutor) AttachStdio(ctx context.Context, runtimeID string) (io.ReadWriteCloser, error) {
	o.mu.Lock()
	o.attaches++
	n := o.attaches
	o.mu.Unlock()
	if n > 1 {
		return eofStdio{}, nil
	}
	return o.inner.AttachStdio(ctx, runtimeID)
}
func (o *onceAttachExecutor) Attaches() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.attaches
}

type eofStdio struct{}

func (eofStdio) Read([]byte) (int, error)    { return 0, io.EOF }
func (eofStdio) Write(p []byte) (int, error) { return len(p), nil }
func (eofStdio) Close() error                { return nil }
