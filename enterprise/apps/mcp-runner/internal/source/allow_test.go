package source

import (
	"strings"
	"testing"
)

func TestRejectForeignImagePrefix(t *testing.T) {
	err := AllowImage("evil.example/malware:latest", []string{"registry.internal/"})
	if err == nil || !strings.Contains(err.Error(), "mcp-runner:source_denied") {
		t.Fatalf("foreign image should be denied, err=%v", err)
	}
}

func TestRejectWhenAllowlistEmpty(t *testing.T) {
	err := AllowImage("registry.internal/mcp/echo:1", nil)
	if err == nil || !strings.Contains(err.Error(), "mcp-runner:source_denied") {
		t.Fatalf("empty allowlist should deny, err=%v", err)
	}
}

func TestAllowInternalRegistryPrefix(t *testing.T) {
	if err := AllowImage("registry.internal/mcp/echo:1", []string{"registry.internal/"}); err != nil {
		t.Fatalf("internal registry prefix should be allowed: %v", err)
	}
}
