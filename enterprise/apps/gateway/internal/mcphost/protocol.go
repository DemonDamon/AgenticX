package mcphost

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

type jsonRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type jsonRPCResponse struct {
	JSONRPC string    `json:"jsonrpc"`
	ID      any       `json:"id,omitempty"`
	Result  any       `json:"result,omitempty"`
	Error   *rpcError `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

type toolsCallParams struct {
	Name      string         `json:"name"`
	Arguments map[string]any `json:"arguments"`
}

func parseJSONRPC(raw []byte) (jsonRPCRequest, error) {
	var req jsonRPCRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		return req, err
	}
	if req.JSONRPC == "" {
		req.JSONRPC = "2.0"
	}
	return req, nil
}

func rpcOK(id any, result any) jsonRPCResponse {
	return jsonRPCResponse{JSONRPC: "2.0", ID: id, Result: result}
}

func rpcErr(id any, code int, msg string) jsonRPCResponse {
	return jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error:   &rpcError{Code: code, Message: msg},
	}
}

func rpcErrData(id any, code int, msg string, data any) jsonRPCResponse {
	return jsonRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error:   &rpcError{Code: code, Message: msg, Data: data},
	}
}

func authorizationRequiredRPC(id any, err error) (jsonRPCResponse, bool) {
	var need *AuthorizationRequiredError
	if !errors.As(err, &need) || need == nil {
		return jsonRPCResponse{}, false
	}
	return rpcErrData(id, -32041, "mcp:authorization_required", map[string]any{
		"error":         "authorization_required",
		"server":        need.Server,
		"authorize_url": need.AuthorizeURL,
		"reason":        need.Reason,
	}), true
}

func handleInitialize(id any, params json.RawMessage) jsonRPCResponse {
	requested := ""
	parsed := parseParamsMap(params)
	if v, ok := parsed["protocolVersion"].(string); ok {
		requested = strings.TrimSpace(v)
	}
	version := protocolVersion20241105
	if requested != "" {
		if requested == protocolVersion20260728 || !isHandshakeVersion(requested) {
			return unsupportedVersionError(id, requested)
		}
		version = requested
	}
	return rpcOK(id, map[string]any{
		"protocolVersion": version,
		"capabilities": map[string]any{
			"tools":     map[string]any{"listChanged": false},
			"prompts":   map[string]any{"listChanged": false},
			"resources": map[string]any{"listChanged": false},
		},
		"serverInfo": map[string]any{
			"name":    mcpServerName,
			"version": mcpServerVersion,
		},
	})
}

func (h *Host) dispatchRPC(ctx context.Context, rec *ServerRecord, identity Identity, req jsonRPCRequest) jsonRPCResponse {
	return h.dispatchRPCVersioned(ctx, rec, identity, req, "")
}

func (h *Host) dispatchRPCVersioned(ctx context.Context, rec *ServerRecord, identity Identity, req jsonRPCRequest, headerVersion string) jsonRPCResponse {
	ver, verErr := resolveInboundVersion(req, headerVersion)
	if verErr != nil {
		return *verErr
	}
	if ver.Modern {
		if metaErr := requireModernMeta(req); metaErr != nil {
			return *metaErr
		}
	}
	resp := h.dispatchRPCMethod(ctx, rec, identity, req, ver)
	if ver.Modern {
		return attachModernResult(req.Method, resp)
	}
	return resp
}

func (h *Host) dispatchRPCMethod(ctx context.Context, rec *ServerRecord, identity Identity, req jsonRPCRequest, ver inboundVersion) jsonRPCResponse {
	switch req.Method {
	case "initialize":
		if ver.Modern {
			return rpcErr(req.ID, -32601, fmt.Sprintf("method not found: %s", req.Method))
		}
		return handleInitialize(req.ID, req.Params)
	case "server/discover":
		if !ver.Modern {
			return rpcErr(req.ID, -32601, fmt.Sprintf("method not found: %s", req.Method))
		}
		return handleDiscover(req.ID)
	case "ping":
		if ver.Modern {
			return rpcErr(req.ID, -32601, fmt.Sprintf("method not found: %s", req.Method))
		}
		return rpcOK(req.ID, map[string]any{})
	case "notifications/initialized":
		return jsonRPCResponse{JSONRPC: "2.0"}
	case "tools/list":
		if !CanListTools(identity.Scopes, rec.Name, rec.RequiredScopes) {
			return rpcErr(req.ID, -32003, "mcp:forbidden: missing read scope")
		}
		tools, err := h.listTools(ctx, rec, identity)
		if err != nil {
			if resp, ok := authorizationRequiredRPC(req.ID, err); ok {
				return resp
			}
			if isUnconvertibleError(err) {
				return rpcErr(req.ID, -32000, err.Error())
			}
			return rpcErr(req.ID, -32603, err.Error())
		}
		items := make([]map[string]any, 0, len(tools))
		for _, t := range tools {
			item := map[string]any{
				"name":        t.Name,
				"description": t.Description,
				"inputSchema": json.RawMessage(t.InputSchema),
			}
			items = append(items, item)
		}
		return rpcOK(req.ID, map[string]any{"tools": items})
	case "tools/call":
		var params toolsCallParams
		if len(req.Params) > 0 {
			_ = json.Unmarshal(req.Params, &params)
		}
		if strings.TrimSpace(params.Name) == "" {
			return rpcErr(req.ID, -32602, "tools/call: name required")
		}
		toolMeta := h.toolMetadata(rec, params.Name)
		if !CanInvokeTool(identity.Scopes, rec.Name, rec.RequiredScopes, toolMeta) {
			return rpcErr(req.ID, -32003, "mcp:forbidden: missing invoke scope")
		}
		result, status, err := h.invokeTool(ctx, rec, identity, params.Name, params.Arguments)
		if err != nil {
			if resp, ok := authorizationRequiredRPC(req.ID, err); ok {
				return resp
			}
			if status == "rate_limited" {
				return rpcErr(req.ID, -32029, "mcp:rate_limited")
			}
			if isUnconvertibleError(err) {
				return rpcErr(req.ID, -32000, err.Error())
			}
			return rpcErr(req.ID, -32603, err.Error())
		}
		return rpcOK(req.ID, result)
	case "prompts/list":
		return rpcOK(req.ID, map[string]any{"prompts": []any{}})
	case "resources/list":
		return rpcOK(req.ID, map[string]any{"resources": []any{}})
	default:
		return rpcErr(req.ID, -32601, fmt.Sprintf("method not found: %s", req.Method))
	}
}
