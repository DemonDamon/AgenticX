package runtime

import "testing"

func TestBuildSpecUsesUniqueName(t *testing.T) {
	a, err := BuildSpec(DeployRequest{Name: "alpha", Image: "registry.internal/mcp/echo:1"}, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	b, err := BuildSpec(DeployRequest{Name: "beta", Image: "registry.internal/mcp/echo:1"}, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	if a.Name == "" || a.Name == b.Name {
		t.Fatalf("spec names should be unique, got %q and %q", a.Name, b.Name)
	}
}

func TestBuildSpecNonRoot(t *testing.T) {
	spec, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1"}, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	if spec.User != "65532:65532" {
		t.Fatalf("User=%q, want 65532:65532", spec.User)
	}
}

func TestBuildSpecReadOnlyRoot(t *testing.T) {
	spec, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1"}, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	if !spec.ReadonlyRootfs {
		t.Fatal("ReadonlyRootfs should be true")
	}
	if len(spec.Binds) != 0 {
		t.Fatalf("default binds should be empty, got %v", spec.Binds)
	}
	writable, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1", WritableWork: true}, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	if len(writable.Binds) != 1 || writable.Binds[0].Target != "/work" {
		t.Fatalf("writable work should mount only /work, got %+v", writable.Binds)
	}
}

func TestBuildSpecRejectsZeroOrOverLimitResources(t *testing.T) {
	limits := DefaultLimits()
	if _, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1", MemoryBytes: -1, NanoCPUs: 1}, limits); err == nil {
		t.Fatal("negative memory should be rejected")
	}
	if _, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1", MemoryBytes: 1, NanoCPUs: -1}, limits); err == nil {
		t.Fatal("negative cpu should be rejected")
	}
	if _, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1", MemoryBytes: limits.MaxMemoryBytes + 1}, limits); err == nil {
		t.Fatal("memory over limit should be rejected")
	}
}

func TestBuildSpecDefaultNetworkNone(t *testing.T) {
	spec, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1"}, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	if spec.NetworkMode != "none" {
		t.Fatalf("NetworkMode=%q, want none", spec.NetworkMode)
	}
}

func TestBuildSpecRejectsHostNetworkAndMetadataHost(t *testing.T) {
	if _, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1", NetworkMode: "host"}, DefaultLimits()); err == nil {
		t.Fatal("host network should be rejected")
	}
	if _, err := BuildSpec(DeployRequest{Name: "echo", Image: "registry.internal/mcp/echo:1", ExtraHosts: []string{"metadata:169.254.169.254"}}, DefaultLimits()); err == nil {
		t.Fatal("metadata extra host should be rejected")
	}
}
