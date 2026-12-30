package mcphost

import (
	"os"
	"strings"
)

const (
	ToolEgressOff     = "off"
	ToolEgressObserve = "observe"
	ToolEgressEnforce = "enforce"
)

// ToolEgressModeFromEnv reads GATEWAY_MCP_TOOL_EGRESS. Empty defaults to observe.
func ToolEgressModeFromEnv() string {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_MCP_TOOL_EGRESS")))
	switch raw {
	case ToolEgressOff, ToolEgressObserve, ToolEgressEnforce:
		return raw
	case "":
		return ToolEgressObserve
	default:
		return ToolEgressObserve
	}
}

func upstreamURLOf(rec *ServerRecord) string {
	if rec == nil || rec.BackendConfig == nil {
		return ""
	}
	switch rec.BackendType {
	case BackendRemoteMCP:
		return remoteConfigString(rec.BackendConfig, "url")
	case BackendOpenAPI:
		return remoteConfigString(rec.BackendConfig, "base_url")
	default:
		return ""
	}
}
