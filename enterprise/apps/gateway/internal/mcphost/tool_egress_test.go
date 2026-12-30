package mcphost

import "testing"

func TestToolEgressModeDefaultObserve(t *testing.T) {
	t.Setenv("GATEWAY_MCP_TOOL_EGRESS", "")
	if got := ToolEgressModeFromEnv(); got != "observe" {
		t.Fatalf("default mode = %q", got)
	}
	t.Setenv("GATEWAY_MCP_TOOL_EGRESS", "enforce")
	if got := ToolEgressModeFromEnv(); got != "enforce" {
		t.Fatalf("enforce mode = %q", got)
	}
	t.Setenv("GATEWAY_MCP_TOOL_EGRESS", "off")
	if got := ToolEgressModeFromEnv(); got != "off" {
		t.Fatalf("off mode = %q", got)
	}
}

func TestUpstreamURLOfRemoteAndOpenAPI(t *testing.T) {
	remote := &ServerRecord{BackendType: BackendRemoteMCP, BackendConfig: map[string]any{"url": "https://mcp.example/mcp"}}
	if got := upstreamURLOf(remote); got != "https://mcp.example/mcp" {
		t.Fatalf("remote upstream = %q", got)
	}
	openapi := &ServerRecord{BackendType: BackendOpenAPI, BackendConfig: map[string]any{"base_url": "https://api.example"}}
	if got := upstreamURLOf(openapi); got != "https://api.example" {
		t.Fatalf("openapi upstream = %q", got)
	}
	echo := &ServerRecord{BackendType: BackendEcho}
	if got := upstreamURLOf(echo); got != "" {
		t.Fatalf("echo upstream = %q", got)
	}
}
