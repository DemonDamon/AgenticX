package mcphost

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
)

const (
	protocolVersion20241105 = "2024-11-05"
	protocolVersion20250326 = "2025-03-26"
	protocolVersion20250618 = "2025-06-18"
	protocolVersion20251125 = "2025-11-25"
	protocolVersion20260728 = "2026-07-28"

	metaProtocolVersion    = "io.modelcontextprotocol/protocolVersion"
	metaClientCapabilities = "io.modelcontextprotocol/clientCapabilities"
	metaServerInfo         = "io.modelcontextprotocol/serverInfo"

	mcpServerName    = "agenticx-gateway-mcp"
	mcpServerVersion = "1.0.0"
)

// supportedInboundVersions is newest-first. Handshake versions keep the
// initialize lifecycle; 2026-07-28 is the sessionless path.
var supportedInboundVersions = []string{
	protocolVersion20260728,
	protocolVersion20251125,
	protocolVersion20250618,
	protocolVersion20250326,
	protocolVersion20241105,
}

type inboundVersion struct {
	Version string
	Modern  bool
}

func isSupportedInboundVersion(version string) bool {
	for _, item := range supportedInboundVersions {
		if item == version {
			return true
		}
	}
	return false
}

func isHandshakeVersion(version string) bool {
	return isSupportedInboundVersion(version) && version != protocolVersion20260728
}

func parseParamsMap(params json.RawMessage) map[string]any {
	if len(params) == 0 {
		return map[string]any{}
	}
	var out map[string]any
	if err := json.Unmarshal(params, &out); err != nil || out == nil {
		return map[string]any{}
	}
	return out
}

func metaMap(params map[string]any) (map[string]any, bool) {
	raw, ok := params["_meta"]
	if !ok || raw == nil {
		return nil, false
	}
	meta, ok := raw.(map[string]any)
	if !ok {
		return nil, true
	}
	return meta, true
}

func metaString(meta map[string]any, key string) (string, bool) {
	if meta == nil {
		return "", false
	}
	v, ok := meta[key]
	if !ok || v == nil {
		return "", false
	}
	s, ok := v.(string)
	if !ok {
		return "", false
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return "", false
	}
	return s, true
}

func unsupportedVersionError(id any, requested string) jsonRPCResponse {
	return jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error: &rpcError{
			Code:    -32022,
			Message: "Unsupported protocol version",
			Data: map[string]any{
				"supported": append([]string(nil), supportedInboundVersions...),
				"requested": requested,
			},
		},
	}
}

func headerMismatchError(id any, msg string) jsonRPCResponse {
	return rpcErr(id, -32020, msg)
}

// resolveInboundVersion implements D1–D4. Requests without _meta and without
// MCP-Protocol-Version stay on the 2024-11-05 legacy path.
func resolveInboundVersion(req jsonRPCRequest, headerVersion string) (inboundVersion, *jsonRPCResponse) {
	params := parseParamsMap(req.Params)
	meta, _ := metaMap(params)
	metaVersion, hasMetaVersion := metaString(meta, metaProtocolVersion)
	headerVersion = strings.TrimSpace(headerVersion)

	if hasMetaVersion && headerVersion != "" && metaVersion != headerVersion {
		resp := headerMismatchError(req.ID, "Header mismatch: MCP-Protocol-Version does not match _meta protocolVersion")
		return inboundVersion{}, &resp
	}

	if req.Method == "initialize" {
		requested := ""
		if v, ok := params["protocolVersion"].(string); ok {
			requested = strings.TrimSpace(v)
		}
		if requested == "" {
			return inboundVersion{Version: protocolVersion20241105, Modern: false}, nil
		}
		if requested == protocolVersion20260728 || !isHandshakeVersion(requested) {
			resp := unsupportedVersionError(req.ID, requested)
			return inboundVersion{}, &resp
		}
		return inboundVersion{Version: requested, Modern: false}, nil
	}

	version := ""
	switch {
	case hasMetaVersion:
		version = metaVersion
	case headerVersion != "":
		version = headerVersion
	}
	if version == "" {
		// D4: no _meta version and no MCP-Protocol-Version → legacy 2024-11-05.
		version = protocolVersion20241105
	}
	if !isSupportedInboundVersion(version) {
		resp := unsupportedVersionError(req.ID, version)
		return inboundVersion{}, &resp
	}
	return inboundVersion{Version: version, Modern: version == protocolVersion20260728}, nil
}

func requireModernMeta(req jsonRPCRequest) *jsonRPCResponse {
	params := parseParamsMap(req.Params)
	meta, hasMeta := metaMap(params)
	if !hasMeta || meta == nil {
		resp := rpcErr(req.ID, -32602, "missing _meta.io.modelcontextprotocol/protocolVersion")
		return &resp
	}
	if _, ok := metaString(meta, metaProtocolVersion); !ok {
		resp := rpcErr(req.ID, -32602, "missing _meta.io.modelcontextprotocol/protocolVersion")
		return &resp
	}
	if _, ok := meta[metaClientCapabilities]; !ok || meta[metaClientCapabilities] == nil {
		resp := rpcErr(req.ID, -32602, "missing _meta.io.modelcontextprotocol/clientCapabilities")
		return &resp
	}
	return nil
}

func decodeHeaderValue(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	const prefix = "=?base64?"
	const suffix = "?="
	if strings.HasPrefix(raw, prefix) && strings.HasSuffix(raw, suffix) && len(raw) >= len(prefix)+len(suffix) {
		decoded, err := base64.StdEncoding.DecodeString(raw[len(prefix) : len(raw)-len(suffix)])
		if err != nil {
			return "", err
		}
		return string(decoded), nil
	}
	return raw, nil
}

func modernNameSource(method string, params map[string]any) (string, bool) {
	switch method {
	case "tools/call", "prompts/get":
		name, _ := params["name"].(string)
		return strings.TrimSpace(name), true
	case "resources/read":
		uri, _ := params["uri"].(string)
		return strings.TrimSpace(uri), true
	default:
		return "", false
	}
}

func validateModernHeaders(req jsonRPCRequest, protocolHeader, methodHeader, nameHeader string) *jsonRPCResponse {
	protocolHeader = strings.TrimSpace(protocolHeader)
	methodHeader = strings.TrimSpace(methodHeader)
	if protocolHeader == "" {
		resp := headerMismatchError(req.ID, "Header mismatch: MCP-Protocol-Version header is missing")
		return &resp
	}
	if methodHeader == "" {
		resp := headerMismatchError(req.ID, "Header mismatch: Mcp-Method header is missing")
		return &resp
	}
	if methodHeader != req.Method {
		resp := headerMismatchError(req.ID, fmt.Sprintf("Header mismatch: Mcp-Method header value %q does not match body value %q", methodHeader, req.Method))
		return &resp
	}
	params := parseParamsMap(req.Params)
	wantName, needName := modernNameSource(req.Method, params)
	if !needName {
		return nil
	}
	if strings.TrimSpace(nameHeader) == "" {
		resp := headerMismatchError(req.ID, "Header mismatch: Mcp-Name header is missing")
		return &resp
	}
	gotName, err := decodeHeaderValue(nameHeader)
	if err != nil {
		resp := headerMismatchError(req.ID, "Header mismatch: Mcp-Name header is malformed")
		return &resp
	}
	if gotName != wantName {
		resp := headerMismatchError(req.ID, fmt.Sprintf("Header mismatch: Mcp-Name header value %q does not match body value %q", gotName, wantName))
		return &resp
	}
	return nil
}

func handleDiscover(id any) jsonRPCResponse {
	return rpcOK(id, map[string]any{
		"resultType":        "complete",
		"supportedVersions": append([]string(nil), supportedInboundVersions...),
		"capabilities": map[string]any{
			"tools":     map[string]any{"listChanged": false},
			"prompts":   map[string]any{"listChanged": false},
			"resources": map[string]any{"listChanged": false},
		},
		"_meta": map[string]any{
			metaServerInfo: map[string]any{
				"name":    mcpServerName,
				"version": mcpServerVersion,
			},
		},
		"ttlMs":      0,
		"cacheScope": "private",
	})
}

func resultAsMap(result any) map[string]any {
	if result == nil {
		return map[string]any{}
	}
	if m, ok := result.(map[string]any); ok {
		out := make(map[string]any, len(m)+4)
		for k, v := range m {
			out[k] = v
		}
		return out
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return map[string]any{}
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil || out == nil {
		return map[string]any{}
	}
	return out
}

func attachModernResult(method string, resp jsonRPCResponse) jsonRPCResponse {
	if resp.Error != nil || resp.Result == nil {
		return resp
	}
	out := resultAsMap(resp.Result)
	if _, ok := out["resultType"]; !ok {
		out["resultType"] = "complete"
	}
	switch method {
	case "tools/list", "prompts/list", "resources/list", "server/discover":
		if _, ok := out["ttlMs"]; !ok {
			out["ttlMs"] = 0
		}
		if _, ok := out["cacheScope"]; !ok {
			out["cacheScope"] = "private"
		}
	}
	resp.Result = out
	return resp
}

func modernHTTPStatus(resp jsonRPCResponse) int {
	if resp.Error == nil {
		return 200
	}
	switch resp.Error.Code {
	case -32029:
		return 429
	case -32601:
		return 404
	case -32602, -32020, -32022:
		return 400
	default:
		return 200
	}
}

func isUnconvertibleError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "mcp:unconvertible_input_required") || strings.Contains(msg, "mcp:unconvertible_result")
}
