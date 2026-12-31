package runtime

import (
	"context"
	"testing"
)

func TestFakeExecutorRecordsSafeSpec(t *testing.T) {
	fake := NewFakeExecutor()
	spec, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1"}, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	id, err := fake.Create(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	if id == "" {
		t.Fatal("runtime id empty")
	}
	got := fake.LastSpec()
	if got.User != "65532:65532" || !got.ReadonlyRootfs || got.NetworkMode != "none" || got.Privileged {
		t.Fatalf("unsafe spec recorded: %+v", got)
	}
	if got.MemoryBytes <= 0 || got.NanoCPUs <= 0 {
		t.Fatalf("resource limits missing: %+v", got)
	}
	if fake.EngineInvoked() {
		t.Fatal("fake executor must not invoke a real container engine")
	}
}
