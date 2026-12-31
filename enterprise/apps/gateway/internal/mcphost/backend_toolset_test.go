package mcphost

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

type memToolsetStore struct {
	toolsets map[string]*ToolsetRecord
	items    map[string][]ToolsetItem
	sources  map[string]*ServerRecord
}

func (m *memToolsetStore) GetToolsetByName(_ context.Context, tenantID, name string) (*ToolsetRecord, error) {
	rec := m.toolsets[tenantID+"/"+name]
	if rec == nil || rec.Status != "active" {
		return nil, fmt.Errorf("mcp:server_not_found")
	}
	copied := *rec
	return &copied, nil
}

func (m *memToolsetStore) ListActiveToolsets(_ context.Context, tenantID string) ([]*ToolsetRecord, error) {
	out := make([]*ToolsetRecord, 0)
	for _, rec := range m.toolsets {
		if rec.TenantID == tenantID && rec.Status == "active" {
			copied := *rec
			out = append(out, &copied)
		}
	}
	return out, nil
}

func (m *memToolsetStore) ListToolsetItems(_ context.Context, toolsetID string) ([]ToolsetItem, error) {
	return append([]ToolsetItem{}, m.items[toolsetID]...), nil
}

func (m *memToolsetStore) GetSourceServer(_ context.Context, tenantID, name string) (*ServerRecord, error) {
	rec := m.sources[tenantID+"/"+name]
	if rec == nil {
		return nil, fmt.Errorf("mcp:server_not_found")
	}
	copied := *rec
	return &copied, nil
}

type recordingBackend struct {
	name  string
	calls []string
}

func (b *recordingBackend) Name() string { return b.name }
func (b *recordingBackend) ListTools(context.Context, *ServerRecord) ([]Tool, error) {
	return nil, nil
}
func (b *recordingBackend) CallTool(_ context.Context, _ *ServerRecord, name string, _ map[string]any) (CallResult, error) {
	b.calls = append(b.calls, name)
	return textResult("called:"+name, false), nil
}

func toolsetIdentity(scopes ...string) Identity {
	return Identity{TenantID: "t1", UserID: "u1", Scopes: scopes}
}

func sampleItem(id, public, sourceServer, sourceTool, desc string, tags []string) ToolsetItem {
	schema, _ := json.Marshal(map[string]any{"type": "object", "properties": map[string]any{"q": map[string]any{"type": "string"}}})
	return ToolsetItem{
		ID:                id,
		ToolsetID:         "ts1",
		TenantID:          "t1",
		SourceServerID:    "sid-" + sourceServer,
		SourceServerName:  sourceServer,
		SourceToolName:    sourceTool,
		PublicName:        public,
		Description:       desc,
		InputSchema:       schema,
		Tags:              tags,
		Enabled:           true,
		SourceFingerprint: "fp-" + id,
	}
}

func setupToolsetHost(t *testing.T, mode string, items []ToolsetItem, sources map[string]*ServerRecord) (*Host, *ToolsetBackend, *recordingBackend, *memToolsetStore) {
	t.Helper()
	store := &memToolsetStore{
		toolsets: map[string]*ToolsetRecord{
			"t1/office": {
				ID: "ts1", TenantID: "t1", Name: "office", DisplayName: "办公",
				ReturnMode: mode, Status: "active", ReturnTags: []string{"crm"},
			},
		},
		items:   map[string][]ToolsetItem{"ts1": items},
		sources: sources,
	}
	host := NewHost(nil, nil, nil, nil, nil)
	backend := NewToolsetBackend(store, host.registry, host.entitlement)
	backend.SetHost(host)
	host.backends[BackendToolset] = backend
	src := &recordingBackend{name: BackendEcho}
	host.backends[BackendEcho] = src
	host.registry.toolsets = store
	return host, backend, src, store
}

func sourceRec(name, backend string) *ServerRecord {
	return &ServerRecord{
		ID: "sid-" + name, TenantID: "t1", Name: name, BackendType: backend,
		Status: "active", Transport: "streamable-http",
		BackendConfig: map[string]any{"url": "http://10.0.0.8/mcp"},
	}
}

func TestFullModeListsPublicNames(t *testing.T) {
	items := []ToolsetItem{
		sampleItem("i1", "alpha", "crm", "search", "alpha desc", nil),
		sampleItem("i2", "beta", "mail", "send", "beta desc", nil),
	}
	_, backend, _, _ := setupToolsetHost(t, "full", items, map[string]*ServerRecord{
		"t1/crm":  sourceRec("crm", BackendEcho),
		"t1/mail": sourceRec("mail", BackendEcho),
	})
	tools, err := backend.ListTools(WithIdentity(context.Background(), toolsetIdentity("mcp:*")), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, tool := range tools {
		got[tool.Name] = true
	}
	if !got["alpha"] || !got["beta"] || len(tools) != 2 {
		t.Fatalf("tools = %#v", tools)
	}
}

func TestDefaultModeIsSearchAndListsTwoMetaTools(t *testing.T) {
	items := []ToolsetItem{sampleItem("i1", "alpha", "crm", "search", "alpha desc", nil)}
	_, backend, _, store := setupToolsetHost(t, "", items, map[string]*ServerRecord{"t1/crm": sourceRec("crm", BackendEcho)})
	store.toolsets["t1/office"].ReturnMode = ""
	tools, err := backend.ListTools(WithIdentity(context.Background(), toolsetIdentity("mcp:*")), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset})
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) != 2 {
		t.Fatalf("len(tools)=%d", len(tools))
	}
	names := map[string]bool{tools[0].Name: true, tools[1].Name: true}
	if !names["search_tools"] || !names["call_tool"] {
		t.Fatalf("names=%v", names)
	}
}

func TestTagModeFiltersByReturnTags(t *testing.T) {
	items := []ToolsetItem{
		sampleItem("i1", "alpha", "crm", "search", "alpha desc", []string{"crm"}),
		sampleItem("i2", "beta", "mail", "send", "beta desc", []string{"mail"}),
	}
	_, backend, _, _ := setupToolsetHost(t, "tag", items, map[string]*ServerRecord{
		"t1/crm":  sourceRec("crm", BackendEcho),
		"t1/mail": sourceRec("mail", BackendEcho),
	})
	tools, err := backend.ListTools(WithIdentity(context.Background(), toolsetIdentity("mcp:*")), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset})
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) != 1 || tools[0].Name != "alpha" {
		t.Fatalf("tools=%#v", tools)
	}
}

func TestSearchToolsThenCallToolInvokesSource(t *testing.T) {
	items := []ToolsetItem{sampleItem("i1", "crm_search", "crm", "search", "search crm", []string{"crm"})}
	host, backend, src, _ := setupToolsetHost(t, "search", items, map[string]*ServerRecord{"t1/crm": sourceRec("crm", BackendEcho)})
	ctx := WithIdentity(context.Background(), toolsetIdentity("mcp:*"))
	rec := &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset}
	search, err := backend.CallTool(ctx, rec, "search_tools", map[string]any{"query": "crm"})
	if err != nil || search.IsError {
		t.Fatalf("search err=%v result=%#v", err, search)
	}
	if !strings.Contains(search.Content[0].Text, "crm_search") {
		t.Fatalf("search text=%s", search.Content[0].Text)
	}
	call, err := backend.CallTool(ctx, rec, "call_tool", map[string]any{"name": "crm_search", "arguments": map[string]any{"q": "acme"}})
	if err != nil || call.IsError {
		t.Fatalf("call err=%v result=%#v", err, call)
	}
	if len(src.calls) != 1 || src.calls[0] != "search" {
		t.Fatalf("source calls=%v", src.calls)
	}
	_ = host
}

func TestSearchFiltersUnauthorizedBeforeRank(t *testing.T) {
	items := []ToolsetItem{
		sampleItem("i1", "alpha_widget", "alpha", "widget", "shared token widget", nil),
		sampleItem("i2", "beta_widget", "beta", "widget", "shared token widget", nil),
	}
	_, backend, _, _ := setupToolsetHost(t, "search", items, map[string]*ServerRecord{
		"t1/alpha": sourceRec("alpha", BackendEcho),
		"t1/beta":  sourceRec("beta", BackendEcho),
	})
	identity := toolsetIdentity(ScopeInvoke("office"), ScopeRead("office"), ScopeInvoke("alpha"), ScopeRead("alpha"))
	result, err := backend.CallTool(WithIdentity(context.Background(), identity), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset}, "search_tools", map[string]any{"query": "widget"})
	if err != nil || result.IsError {
		t.Fatalf("err=%v result=%#v", err, result)
	}
	text := result.Content[0].Text
	if !strings.Contains(text, "alpha_widget") {
		t.Fatalf("missing authorized hit: %s", text)
	}
	if strings.Contains(text, "beta_widget") {
		t.Fatalf("unauthorized hit leaked: %s", text)
	}
}

func TestCallToolRechecksSourceAuthz(t *testing.T) {
	items := []ToolsetItem{sampleItem("i1", "alpha_widget", "alpha", "widget", "shared token widget", nil)}
	_, backend, src, _ := setupToolsetHost(t, "search", items, map[string]*ServerRecord{"t1/alpha": sourceRec("alpha", BackendEcho)})
	rec := &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset}
	allowed := toolsetIdentity(ScopeInvoke("office"), ScopeInvoke("alpha"), ScopeRead("alpha"))
	if _, err := backend.CallTool(WithIdentity(context.Background(), allowed), rec, "search_tools", map[string]any{"query": "widget"}); err != nil {
		t.Fatal(err)
	}
	denied := toolsetIdentity(ScopeInvoke("office"), ScopeRead("office"))
	result, err := backend.CallTool(WithIdentity(context.Background(), denied), rec, "call_tool", map[string]any{"name": "alpha_widget"})
	if err == nil && !result.IsError {
		t.Fatalf("expected forbidden, result=%#v", result)
	}
	if len(src.calls) != 0 {
		t.Fatalf("source backend called: %v", src.calls)
	}
}

func TestCallToolRejectsNameNotInToolset(t *testing.T) {
	items := []ToolsetItem{sampleItem("i1", "alpha_widget", "alpha", "widget", "shared token widget", nil)}
	_, backend, src, _ := setupToolsetHost(t, "search", items, map[string]*ServerRecord{"t1/alpha": sourceRec("alpha", BackendEcho)})
	result, err := backend.CallTool(WithIdentity(context.Background(), toolsetIdentity("mcp:*")), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset}, "call_tool", map[string]any{"name": "guessed"})
	if err == nil && !result.IsError {
		t.Fatalf("expected not in toolset, result=%#v", result)
	}
	text := ""
	if len(result.Content) > 0 {
		text = result.Content[0].Text
	}
	if err != nil {
		text += err.Error()
	}
	if !strings.Contains(text, "mcp:tool_not_in_toolset") {
		t.Fatalf("text=%s err=%v", text, err)
	}
	if len(src.calls) != 0 {
		t.Fatalf("source backend called: %v", src.calls)
	}
}

func TestPinnedSnapshotIgnoresLaterSourceChange(t *testing.T) {
	items := []ToolsetItem{sampleItem("i1", "alpha", "crm", "search", "old-desc", nil)}
	_, backend, _, store := setupToolsetHost(t, "full", items, map[string]*ServerRecord{"t1/crm": sourceRec("crm", BackendEcho)})
	store.sources["t1/crm"].Tools = []Tool{{Name: "search", Description: "new-desc", InputSchema: defaultInputSchema(), Enabled: true}}
	tools, err := backend.ListTools(WithIdentity(context.Background(), toolsetIdentity("mcp:*")), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset})
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) != 1 || tools[0].Description != "old-desc" {
		t.Fatalf("tools=%#v", tools)
	}
}

func TestRegistryResolvesActiveToolset(t *testing.T) {
	store := &memToolsetStore{
		toolsets: map[string]*ToolsetRecord{
			"t1/office": {ID: "ts1", TenantID: "t1", Name: "office", DisplayName: "办公", ReturnMode: "search", Status: "active"},
		},
	}
	reg := NewRegistry(nil, nil)
	reg.toolsets = store
	rec, err := reg.GetByName(context.Background(), "t1", "office")
	if err != nil {
		t.Fatal(err)
	}
	if rec.BackendType != BackendToolset || rec.Name != "office" {
		t.Fatalf("rec=%#v", rec)
	}
}

func TestToolsetCallGoesThroughInvokeToolGuard(t *testing.T) {
	items := []ToolsetItem{sampleItem("i1", "alpha", "crm", "echo", "echo", nil)}
	host, _, src, _ := setupToolsetHost(t, "full", items, map[string]*ServerRecord{"t1/crm": sourceRec("crm", BackendEcho)})
	host.SetAccessGuard(func(context.Context, Identity, string, string) error {
		return fmt.Errorf("mcp:access_denied")
	})
	_, status, err := host.invokeTool(context.Background(), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset}, toolsetIdentity("mcp:*"), "alpha", map[string]any{})
	if err == nil || status != "access_denied" {
		t.Fatalf("status=%s err=%v", status, err)
	}
	if len(src.calls) != 0 {
		t.Fatalf("source backend called: %v", src.calls)
	}
}

func TestSearchModeListsTwoToolsWhenSourceExceeds200(t *testing.T) {
	items := make([]ToolsetItem, 0, 201)
	for i := 0; i < 201; i++ {
		items = append(items, sampleItem(fmt.Sprintf("i%03d", i), fmt.Sprintf("tool_%03d", i), "crm", fmt.Sprintf("src_%03d", i), "desc", nil))
	}
	_, backend, _, _ := setupToolsetHost(t, "search", items, map[string]*ServerRecord{"t1/crm": sourceRec("crm", BackendEcho)})
	tools, err := backend.ListTools(WithIdentity(context.Background(), toolsetIdentity("mcp:*")), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset})
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) > 2 {
		t.Fatalf("search mode listed %d tools", len(tools))
	}
}

func TestPrivateNetworkSourceCanJoinToolset(t *testing.T) {
	src := sourceRec("intranet", BackendEcho)
	if err := sourceJoinable(src); err != nil {
		t.Fatal(err)
	}
	items := []ToolsetItem{sampleItem("i1", "intra_echo", "intranet", "echo", "echo", nil)}
	_, backend, recBackend, _ := setupToolsetHost(t, "search", items, map[string]*ServerRecord{"t1/intranet": src})
	result, err := backend.CallTool(WithIdentity(context.Background(), toolsetIdentity("mcp:*")), &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset}, "call_tool", map[string]any{"name": "intra_echo", "arguments": map[string]any{"message": "hi"}})
	if err != nil || result.IsError {
		t.Fatalf("err=%v result=%#v", err, result)
	}
	if len(recBackend.calls) != 1 || recBackend.calls[0] != "echo" {
		t.Fatalf("calls=%v", recBackend.calls)
	}
}

func TestFirstRoundSchemaTokensLogged(t *testing.T) {
	items := make([]ToolsetItem, 0, 201)
	for i := 0; i < 201; i++ {
		items = append(items, sampleItem(fmt.Sprintf("i%03d", i), fmt.Sprintf("tool_%03d", i), "crm", fmt.Sprintf("src_%03d", i), "description for tool", nil))
	}
	_, backend, _, store := setupToolsetHost(t, "full", items, map[string]*ServerRecord{"t1/crm": sourceRec("crm", BackendEcho)})
	rec := &ServerRecord{ID: "ts1", TenantID: "t1", Name: "office", BackendType: BackendToolset}
	ctx := WithIdentity(context.Background(), toolsetIdentity("mcp:*"))
	fullTools, err := backend.ListTools(ctx, rec)
	if err != nil {
		t.Fatal(err)
	}
	store.toolsets["t1/office"].ReturnMode = "search"
	searchTools, err := backend.ListTools(ctx, rec)
	if err != nil {
		t.Fatal(err)
	}
	fullTokens := EstimateMCPToolListTokens(fullTools)
	searchTokens := EstimateMCPToolListTokens(searchTools)
	t.Logf("full_tokens=%d search_tokens=%d full_tools=%d search_tools=%d", fullTokens, searchTokens, len(fullTools), len(searchTools))
	if len(searchTools) != 2 {
		t.Fatalf("search tools=%d", len(searchTools))
	}
	if fullTokens <= 0 || searchTokens <= 0 {
		t.Fatalf("tokens full=%d search=%d", fullTokens, searchTokens)
	}
}
