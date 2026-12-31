package mcphost

import (
	"encoding/json"
	"fmt"
)

const (
	BackendEcho      = "echo"
	BackendOpenAPI   = "openapi"
	BackendCustom    = "custom-go"
	BackendRemoteMCP = "remote-mcp"
	BackendCatalog   = "catalog"
	BackendToolset   = "toolset"
	BackendEdge      = "edge"
)

func NewBackend(backendType string) (Backend, error) {
	switch backendType {
	case BackendEcho, "":
		return &EchoBackend{}, nil
	case BackendOpenAPI:
		return NewOpenAPIBackend(), nil
	case BackendRemoteMCP:
		return NewRemoteMCPBackend(nil, nil, nil), nil
	case BackendCatalog:
		return NewCatalogBackend(NewDirectory(nil, nil)), nil
	case BackendToolset:
		return NewToolsetBackend(nil, nil, nil), nil
	default:
		return nil, fmt.Errorf("mcphost: unsupported backend_type %q", backendType)
	}
}

func defaultInputSchema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{}}`)
}

func textResult(text string, isError bool) CallResult {
	return CallResult{
		Content: []ContentBlock{{Type: "text", Text: text}},
		IsError: isError,
	}
}

func jsonResult(v any) (CallResult, error) {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return CallResult{}, err
	}
	return textResult(string(raw), false), nil
}
