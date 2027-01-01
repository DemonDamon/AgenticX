package runtime

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("caller")
	}
	// enterprise/apps/mcp-runner/internal/runtime -> repo root
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", ".."))
}

func TestProdComposeDeclaresRunnerWithoutGatewayEngineSocket(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(repoRoot(t), "enterprise/deploy/docker-compose/prod.yml"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	if !strings.Contains(text, "mcp-runner:") {
		t.Fatal("prod compose missing mcp-runner service")
	}
	gateway := sectionAfter(text, "gateway-a:")
	if strings.Contains(gateway, "docker.sock") || strings.Contains(gateway, "containerd.sock") {
		t.Fatal("gateway-a must not mount a container engine socket")
	}
}

func TestRunnerDockerfileCopiesEngineCLI(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(repoRoot(t), "enterprise/apps/mcp-runner/Dockerfile"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	if !strings.Contains(text, "COPY --from=enginecli /usr/local/bin/docker /usr/local/bin/docker") {
		t.Fatal("runner image must copy a container engine CLI for compose executor")
	}
}

func TestClusterManifestDeclaresRunner(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(repoRoot(t), "enterprise/deploy/gateway/mcp-runner.deployment.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	if !strings.Contains(text, "mcp-runner") {
		t.Fatal("cluster manifest missing mcp-runner")
	}
	if !strings.Contains(text, "runAsUser") && !strings.Contains(text, "65532") {
		t.Fatal("cluster manifest missing non-root user constraint")
	}
}

func sectionAfter(text, marker string) string {
	i := strings.Index(text, marker)
	if i < 0 {
		return ""
	}
	rest := text[i+len(marker):]
	if j := strings.Index(rest, "\n  gateway-b:"); j >= 0 {
		return rest[:j]
	}
	return rest
}
