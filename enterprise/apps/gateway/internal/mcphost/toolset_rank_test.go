package mcphost

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type rankCaseFile struct {
	Cases []rankCase `json:"cases"`
}

type rankCase struct {
	ID             string               `json:"id"`
	Query          string               `json:"query"`
	MaxResults     int                  `json:"max_results"`
	Catalog        []rankCaseDescriptor `json:"catalog"`
	ExpectNames    []string             `json:"expect_names"`
	ExpectContains []string             `json:"expect_contains"`
	ExpectExcludes []string             `json:"expect_excludes"`
}

type rankCaseDescriptor struct {
	StableID    string   `json:"stable_id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Kind        string   `json:"kind"`
	ServerSlug  string   `json:"server_slug"`
	SearchHints []string `json:"search_hints"`
}

func loadRankCases(t *testing.T) rankCaseFile {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "tool_search_rank_cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var file rankCaseFile
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	return file
}

func rankCaseByID(t *testing.T, id string) rankCase {
	t.Helper()
	for _, c := range loadRankCases(t).Cases {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("missing rank case %s", id)
	return rankCase{}
}

func rankItemsFromCase(c rankCase) []ToolsetRankItem {
	out := make([]ToolsetRankItem, 0, len(c.Catalog))
	for _, d := range c.Catalog {
		out = append(out, ToolsetRankItem{
			StableID:    d.StableID,
			Name:        d.Name,
			Description: d.Description,
			SearchHints: d.SearchHints,
			ServerSlug:  d.ServerSlug,
		})
	}
	return out
}

func rankedNames(items []ToolsetRankItem) []string {
	names := make([]string, 0, len(items))
	for _, item := range items {
		names = append(names, item.Name)
	}
	return names
}

func TestRankSelectExactName(t *testing.T) {
	c := rankCaseByID(t, "select")
	hits := RankToolsetItems(c.Query, rankItemsFromCase(c), c.MaxResults)
	if got := rankedNames(hits); len(got) != 1 || got[0] != "web_fetch" {
		t.Fatalf("hits = %v", got)
	}
}

func TestRankPlusRequiredFilters(t *testing.T) {
	c := rankCaseByID(t, "required")
	hits := RankToolsetItems(c.Query, rankItemsFromCase(c), c.MaxResults)
	names := rankedNames(hits)
	foundFetch := false
	for _, name := range names {
		if name == "web_fetch" {
			foundFetch = true
		}
		if name == "web_search" {
			t.Fatalf("web_search should be filtered out, hits=%v", names)
		}
	}
	if !foundFetch {
		t.Fatalf("web_fetch missing, hits=%v", names)
	}
}

func TestRankStableTiebreak(t *testing.T) {
	c := rankCaseByID(t, "tiebreak")
	hits := RankToolsetItems(c.Query, rankItemsFromCase(c), c.MaxResults)
	got := rankedNames(hits)
	if len(got) != 2 || got[0] != "aaa_tool" || got[1] != "bbb_tool" {
		t.Fatalf("hits = %v", got)
	}
}
