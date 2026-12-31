package mcphost

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

const (
	toolsetSearchTool = "search_tools"
	toolsetCallTool   = "call_tool"
)

// ToolsetBackend exposes a saved toolset as an MCP server.
type ToolsetBackend struct {
	store       ToolsetStore
	registry    *Registry
	entitlement *EntitlementChecker
	host        *Host
}

func NewToolsetBackend(store ToolsetStore, registry *Registry, entitlement *EntitlementChecker) *ToolsetBackend {
	return &ToolsetBackend{store: store, registry: registry, entitlement: entitlement}
}

func (b *ToolsetBackend) SetHost(host *Host) {
	if b == nil {
		return
	}
	b.host = host
}

func (b *ToolsetBackend) Name() string { return BackendToolset }

func (b *ToolsetBackend) ListTools(ctx context.Context, rec *ServerRecord) ([]Tool, error) {
	toolset, items, err := b.load(ctx, rec)
	if err != nil {
		return nil, err
	}
	mode := normalizeReturnMode(toolset.ReturnMode)
	if mode == "search" {
		return searchModeTools(), nil
	}
	identity, _ := IdentityFrom(ctx)
	visible := b.visibleItems(ctx, identity, items, mode, toolset.ReturnTags)
	out := make([]Tool, 0, len(visible))
	for _, item := range visible {
		out = append(out, itemToTool(item))
	}
	return out, nil
}

func (b *ToolsetBackend) CallTool(ctx context.Context, rec *ServerRecord, name string, args map[string]any) (CallResult, error) {
	toolset, items, err := b.load(ctx, rec)
	if err != nil {
		return textResult(err.Error(), true), nil
	}
	identity, ok := IdentityFrom(ctx)
	if !ok {
		return textResult("mcp:source_forbidden", true), nil
	}
	mode := normalizeReturnMode(toolset.ReturnMode)
	switch {
	case mode == "search" && name == toolsetSearchTool:
		return b.search(ctx, identity, items, args)
	case mode == "search" && name == toolsetCallTool:
		public, _ := args["name"].(string)
		nested, _ := args["arguments"].(map[string]any)
		return b.invokePublic(ctx, identity, items, public, nested)
	case mode == "search":
		return textResult("unknown tool: "+name, true), nil
	default:
		return b.invokePublic(ctx, identity, items, name, args)
	}
}

func (b *ToolsetBackend) load(ctx context.Context, rec *ServerRecord) (*ToolsetRecord, []ToolsetItem, error) {
	if b == nil || b.store == nil || rec == nil {
		return nil, nil, fmt.Errorf("mcp:server_not_found")
	}
	toolset, err := b.store.GetToolsetByName(ctx, rec.TenantID, rec.Name)
	if err != nil {
		return nil, nil, err
	}
	items, err := b.store.ListToolsetItems(ctx, toolset.ID)
	if err != nil {
		return nil, nil, err
	}
	return toolset, items, nil
}

func searchModeTools() []Tool {
	return []Tool{
		{
			Name:        toolsetSearchTool,
			Description: "在本工具集内搜索可调用的工具",
			InputSchema: json.RawMessage(`{"type":"object","properties":{"query":{"type":"string"},"max_results":{"type":"integer"}},"required":["query"]}`),
			Enabled:     true,
		},
		{
			Name:        toolsetCallTool,
			Description: "按公开名调用本工具集内的工具",
			InputSchema: json.RawMessage(`{"type":"object","properties":{"name":{"type":"string"},"arguments":{"type":"object"}},"required":["name"]}`),
			Enabled:     true,
		},
	}
}

func itemToTool(item ToolsetItem) Tool {
	schema := item.InputSchema
	if len(schema) == 0 {
		schema = defaultInputSchema()
	}
	tool := Tool{
		Name:        item.PublicName,
		Description: item.Description,
		InputSchema: schema,
		Enabled:     true,
	}
	if len(item.OutputSchema) > 0 {
		tool.OutputSchema = item.OutputSchema
	}
	return tool
}

func (b *ToolsetBackend) visibleItems(ctx context.Context, identity Identity, items []ToolsetItem, mode string, returnTags []string) []ToolsetItem {
	out := make([]ToolsetItem, 0, len(items))
	for _, item := range items {
		if !item.Enabled {
			continue
		}
		if mode == "tag" && !tagsIntersect(item.Tags, returnTags) {
			continue
		}
		if !b.callerCanInvokeSource(ctx, identity, item) {
			continue
		}
		out = append(out, item)
	}
	return out
}

func (b *ToolsetBackend) search(ctx context.Context, identity Identity, items []ToolsetItem, args map[string]any) (CallResult, error) {
	query, _ := args["query"].(string)
	maxResults := 5
	switch v := args["max_results"].(type) {
	case float64:
		maxResults = int(v)
	case int:
		maxResults = v
	case json.Number:
		if n, err := v.Int64(); err == nil {
			maxResults = int(n)
		}
	}
	visible := b.visibleItems(ctx, identity, items, "full", nil)
	rankItems := make([]ToolsetRankItem, 0, len(visible))
	byID := map[string]ToolsetItem{}
	for _, item := range visible {
		rankItems = append(rankItems, ToolsetRankItem{
			StableID:    item.ID,
			Name:        item.PublicName,
			Description: item.Description,
			SearchHints: []string{item.SourceServerName, item.SourceToolName},
			ServerSlug:  slugifyMCPSegment(item.SourceServerName),
			InputSchema: item.InputSchema,
		})
		byID[item.ID] = item
	}
	hits := RankToolsetItems(query, rankItems, maxResults)
	matches := make([]map[string]any, 0, len(hits))
	for _, hit := range hits {
		item := byID[hit.StableID]
		var schema any
		_ = json.Unmarshal(item.InputSchema, &schema)
		matches = append(matches, map[string]any{
			"name":        item.PublicName,
			"description": item.Description,
			"inputSchema": schema,
		})
	}
	return jsonResult(map[string]any{"matches": matches})
}

func (b *ToolsetBackend) invokePublic(ctx context.Context, identity Identity, items []ToolsetItem, publicName string, args map[string]any) (CallResult, error) {
	publicName = strings.TrimSpace(publicName)
	var hit *ToolsetItem
	for i := range items {
		if items[i].Enabled && items[i].PublicName == publicName {
			copied := items[i]
			hit = &copied
			break
		}
	}
	if hit == nil {
		return textResult("mcp:tool_not_in_toolset", true), nil
	}
	if !b.callerCanInvokeSource(ctx, identity, *hit) {
		return textResult("mcp:source_forbidden", true), nil
	}
	source, err := b.store.GetSourceServer(ctx, identity.TenantID, hit.SourceServerName)
	if err != nil || sourceJoinable(source) != nil {
		return textResult("mcp:toolset_source_invalid", true), nil
	}
	if args == nil {
		args = map[string]any{}
	}
	if b.host == nil {
		return textResult("mcp:toolset_host_unavailable", true), nil
	}
	result, _, callErr := b.host.invokeTool(ctx, source, identity, hit.SourceToolName, args)
	if callErr != nil {
		if result.Content == nil {
			return textResult(callErr.Error(), true), nil
		}
		return result, nil
	}
	return result, nil
}

func (b *ToolsetBackend) callerCanInvokeSource(ctx context.Context, identity Identity, item ToolsetItem) bool {
	if strings.TrimSpace(identity.UserID) == "" && len(identity.Scopes) == 0 {
		return false
	}
	source, err := b.store.GetSourceServer(ctx, identity.TenantID, item.SourceServerName)
	if err != nil || sourceJoinable(source) != nil {
		return false
	}
	scopes := identity.Scopes
	if b.host != nil {
		effective, err := b.host.EffectiveScopes(ctx, identity, source)
		if err != nil {
			return false
		}
		scopes = effective
	}
	if !CanInvokeTool(scopes, source.Name, source.RequiredScopes, nil) {
		return false
	}
	if b.host != nil {
		b.host.mu.RLock()
		guard := b.host.accessGuard
		b.host.mu.RUnlock()
		if guard != nil {
			if err := guard(ctx, identity, source.Name, item.SourceToolName); err != nil {
				return false
			}
		}
	}
	return true
}
