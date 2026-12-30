package mcphost

import (
	"context"
	"encoding/json"
)

type CatalogBackend struct {
	directory *Directory
}

func NewCatalogBackend(directory *Directory) *CatalogBackend {
	return &CatalogBackend{directory: directory}
}

func (b *CatalogBackend) Name() string { return BackendCatalog }

func (b *CatalogBackend) ListTools(_ context.Context, _ *ServerRecord) ([]Tool, error) {
	querySchema := json.RawMessage(`{"type":"object","properties":{"query":{"type":"string"}}}`)
	detailSchema := json.RawMessage(`{"type":"object","properties":{"kind":{"type":"string"},"id":{"type":"string"}},"required":["kind","id"]}`)
	return []Tool{
		{Name: "search_agents", Description: "搜索可见智能体", InputSchema: querySchema, Enabled: true},
		{Name: "search_tools", Description: "搜索可见工具", InputSchema: querySchema, Enabled: true},
		{Name: "search_skills", Description: "搜索可见技能", InputSchema: querySchema, Enabled: true},
		{Name: "get_detail", Description: "查看可见资产详情", InputSchema: detailSchema, Enabled: true},
	}, nil
}

func (b *CatalogBackend) CallTool(ctx context.Context, _ *ServerRecord, name string, args map[string]any) (CallResult, error) {
	identity, ok := IdentityFrom(ctx)
	if !ok {
		return textResult("not found", true), nil
	}
	if b.directory == nil {
		return textResult("not found", true), nil
	}
	query, _ := args["query"].(string)
	switch name {
	case "search_agents":
		return b.search(ctx, identity, "agents", query)
	case "search_tools":
		return b.search(ctx, identity, "tools", query)
	case "search_skills":
		return b.search(ctx, identity, "skills", query)
	case "get_detail":
		kind, _ := args["kind"].(string)
		id, _ := args["id"].(string)
		hit, err := b.directory.Detail(ctx, identity, kind, id)
		if err != nil {
			return textResult("not found", true), nil
		}
		return jsonResult(hit)
	default:
		return textResult("unknown tool: "+name, true), nil
	}
}

func (b *CatalogBackend) search(ctx context.Context, identity Identity, kind, query string) (CallResult, error) {
	hits, err := b.directory.Search(ctx, identity, kind, query)
	if err != nil {
		return textResult("not found", true), nil
	}
	return jsonResult(map[string]any{"items": hits})
}
