package mcphost

import (
	"context"
	"strings"
	"testing"
)

type fakeDirectoryStore struct {
	agents []directoryAgent
	tools  []directoryTool
	skills []directorySkill
}

func (f fakeDirectoryStore) ListAgents(context.Context, string) ([]directoryAgent, error) {
	return f.agents, nil
}
func (f fakeDirectoryStore) ListTools(context.Context, string) ([]directoryTool, error) {
	return f.tools, nil
}
func (f fakeDirectoryStore) ListSkills(context.Context, string) ([]directorySkill, error) {
	return f.skills, nil
}

func TestSearchAgentsHidesInvisible(t *testing.T) {
	dir := NewDirectoryWithStore(fakeDirectoryStore{
		agents: []directoryAgent{
			{ID: "visible-1", DisplayName: "合同审阅", Description: "公开", Status: "active", Lifecycle: "published", AssignmentKeys: []string{"all"}},
			{ID: "hidden-1", DisplayName: "内部薪酬", Description: "机密", Status: "active", Lifecycle: "published", AssignmentKeys: []string{"dept:secret"}},
		},
	}, nil)
	hits, err := dir.Search(context.Background(), Identity{TenantID: "t1", UserID: "u1"}, "agents", "合同")
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "visible-1" {
		t.Fatalf("hits = %#v", hits)
	}
	for _, hit := range hits {
		if hit.ID == "hidden-1" || strings.Contains(hit.Name, "薪酬") {
			t.Fatalf("invisible asset leaked: %#v", hit)
		}
	}
}

func TestCatalogBackendListsFourTools(t *testing.T) {
	backend := NewCatalogBackend(NewDirectoryWithStore(fakeDirectoryStore{}, nil))
	tools, err := backend.ListTools(context.Background(), &ServerRecord{Name: "catalog"})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, tool := range tools {
		got[tool.Name] = true
	}
	for _, name := range []string{"search_agents", "search_tools", "search_skills", "get_detail"} {
		if !got[name] {
			t.Fatalf("missing tool %s in %#v", name, tools)
		}
	}
}

func TestDetailInvisibleLooksMissing(t *testing.T) {
	dir := NewDirectoryWithStore(fakeDirectoryStore{
		agents: []directoryAgent{
			{ID: "hidden-1", DisplayName: "内部薪酬", Status: "active", Lifecycle: "published", AssignmentKeys: []string{"dept:secret"}},
		},
	}, nil)
	_, err := dir.Detail(context.Background(), Identity{TenantID: "t1", UserID: "u1"}, "agent", "hidden-1")
	if err == nil {
		t.Fatal("expected not found")
	}
	if err.Error() != "not found" {
		t.Fatalf("error = %q", err.Error())
	}
	if strings.Contains(err.Error(), "薪酬") {
		t.Fatal("error leaked display name")
	}
}

func TestCatalogRejectsUnknownWriteTool(t *testing.T) {
	backend := NewCatalogBackend(NewDirectoryWithStore(fakeDirectoryStore{}, nil))
	result, err := backend.CallTool(WithIdentity(context.Background(), Identity{TenantID: "t1", UserID: "u1"}), &ServerRecord{Name: "catalog"}, "execute_action", nil)
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError {
		t.Fatal("expected error result")
	}
	if !strings.Contains(result.Content[0].Text, "unknown tool") {
		t.Fatalf("text = %q", result.Content[0].Text)
	}
}
