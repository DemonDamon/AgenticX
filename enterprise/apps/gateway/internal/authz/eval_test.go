package authz

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type caseFile struct {
	Cases []sharedCase `json:"cases"`
}

type sharedCase struct {
	Name   string   `json:"name"`
	Input  Input    `json:"input"`
	Expect Decision `json:"expect"`
}

func loadCases(t *testing.T) []sharedCase {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var parsed caseFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	if len(parsed.Cases) == 0 {
		t.Fatal("cases.json is empty")
	}
	return parsed.Cases
}

func TestSharedCases(t *testing.T) {
	for _, item := range loadCases(t) {
		item := item
		t.Run(item.Name, func(t *testing.T) {
			got := Evaluate(item.Input)
			if got.Allowed != item.Expect.Allowed || got.Reason != item.Expect.Reason || got.HitRuleID != item.Expect.HitRuleID || got.HitEffect != item.Expect.HitEffect {
				t.Fatalf("got %+v want %+v", got, item.Expect)
			}
		})
	}
}

func TestSharedCasesMatchFile(t *testing.T) {
	for _, item := range loadCases(t) {
		got := Evaluate(item.Input)
		if got != item.Expect {
			t.Fatalf("%s: got %+v want %+v", item.Name, got, item.Expect)
		}
	}
}

func TestNoPublishedRulesStayOpen(t *testing.T) {
	got := Evaluate(Input{
		TenantID:       "T1",
		AssignmentKeys: []string{"all", "U1"},
		ResourceType:   "model",
		ResourceValue:  "gpt-x",
	})
	if !got.Allowed || got.Reason != "legacy_open" {
		t.Fatalf("got %+v", got)
	}
}

func TestModeFromEnvDefaultsToObserve(t *testing.T) {
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "")
	if ModeFromEnv() != ModeObserve {
		t.Fatalf("mode = %s", ModeFromEnv())
	}
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "enforce")
	if ModeFromEnv() != ModeEnforce {
		t.Fatalf("mode = %s", ModeFromEnv())
	}
	t.Setenv("GATEWAY_ACCESS_RULES_MODE", "off")
	if ModeFromEnv() != ModeOff {
		t.Fatalf("mode = %s", ModeFromEnv())
	}
}
