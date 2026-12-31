package authz

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestLoaderKeepsLastGoodOnParseError(t *testing.T) {
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if n.Add(1) == 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"version": "v1",
				"rules": []map[string]any{{
					"id": "R1", "tenantId": "T1", "subjectKind": "all", "subjectValue": "all",
					"agentChain": []string{}, "resourceType": "model", "resourceValue": "gpt-x",
					"effect": "allow", "priority": 0,
				}},
			})
			return
		}
		_, _ = w.Write([]byte("{not-json"))
	}))
	t.Cleanup(srv.Close)
	t.Setenv("GATEWAY_REMOTE_ACCESS_RULES_URL", srv.URL)
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "tok")

	loader := NewLoader(nil)
	if err := loader.Reload(); err != nil {
		t.Fatal(err)
	}
	if !loader.HasGood() {
		t.Fatal("expected first snapshot to load")
	}
	if err := loader.Reload(); err == nil {
		t.Fatal("expected parse error")
	}
	rules := loader.PublishedRules("T1")
	if len(rules) != 1 || rules[0].ID != "R1" {
		t.Fatalf("rules = %+v", rules)
	}
}

func TestLoaderNeverLoadedHasGoodFalse(t *testing.T) {
	t.Setenv("GATEWAY_REMOTE_ACCESS_RULES_URL", "")
	loader := NewLoader(nil)
	if loader.HasGood() {
		t.Fatal("unset URL must not count as loaded")
	}
}
