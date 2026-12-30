package mcphost

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInternalAuthListsToolsWithoutConnectionID(t *testing.T) {
	const auth = "fixture-auth"
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+auth {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		var req struct {
			ID     any    `json:"id"`
			Method string `json:"method"`
		}
		_ = json.Unmarshal(raw, &req)
		w.Header().Set("Content-Type", "application/json")
		switch req.Method {
		case "initialize":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"protocolVersion": "2024-11-05",
					"capabilities":    map[string]any{},
					"serverInfo":      map[string]any{"name": "runner", "version": "1"},
				},
			})
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		case "tools/list":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"tools": []map[string]any{{
						"name":        "pack_echo",
						"description": "echo",
						"inputSchema": map[string]any{"type": "object"},
					}},
				},
			})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  map[string]any{},
			})
		}
	}))
	t.Cleanup(up.Close)

	t.Setenv("MCP_RUNNER_URL_PREFIX", up.URL)
	t.Setenv("MCP_RUNNER_INTERNAL_TOKEN", auth)

	b := NewRemoteMCPBackend(nil, up.Client(), nil)
	tools, err := b.ListTools(context.Background(), &ServerRecord{
		Name:        "hosted-echo",
		TenantID:    "tenant-a",
		BackendType: BackendRemoteMCP,
		Status:      "active",
		BackendConfig: map[string]any{
			"url":       up.URL,
			"transport": "streamable-http",
			"auth_mode": "internal",
		},
	})
	if err != nil {
		t.Fatalf("ListTools: %v", err)
	}
	if len(tools) != 1 || tools[0].Name != "pack_echo" {
		t.Fatalf("tools=%v", tools)
	}
}

func TestInternalAuthRejectsURLOutsideRunnerPrefix(t *testing.T) {
	t.Setenv("MCP_RUNNER_URL_PREFIX", "http://mcp-runner:8093")
	t.Setenv("MCP_RUNNER_INTERNAL_TOKEN", "fixture-auth")
	b := NewRemoteMCPBackend(nil, nil, nil)
	_, err := b.ListTools(context.Background(), &ServerRecord{
		Name:        "hosted-echo",
		TenantID:    "tenant-a",
		BackendType: BackendRemoteMCP,
		BackendConfig: map[string]any{
			"url":       "http://evil.example/mcp",
			"transport": "streamable-http",
			"auth_mode": "internal",
		},
	})
	if err == nil || !strings.Contains(err.Error(), "invalid url") {
		t.Fatalf("want invalid url, err=%v", err)
	}
}
