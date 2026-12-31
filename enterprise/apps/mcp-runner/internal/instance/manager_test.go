package instance

import (
	"context"
	"strings"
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
