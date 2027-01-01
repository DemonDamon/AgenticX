package modelvisibility

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLoaderNeverLoadedHasGoodFalse(t *testing.T) {
	t.Setenv("GATEWAY_REMOTE_MODEL_VISIBILITY_URL", "")
	loader := NewLoader(nil)
	if loader.HasGood() {
		t.Fatal("unset URL must not count as loaded")
	}
}

func TestLoaderLoadsRemoteSnapshot(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(Snapshot{
			Version:  "v1",
			TenantID: "T1",
			Users: map[string]UserModels{
				"U1": {DeptID: "D1", Models: []string{"acme/visible"}},
			},
		})
	}))
	t.Cleanup(srv.Close)
	t.Setenv("GATEWAY_REMOTE_MODEL_VISIBILITY_URL", srv.URL)
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "tok")
	loader := NewLoader(nil)
	if err := loader.Reload(); err != nil {
		t.Fatal(err)
	}
	if !loader.HasGood() {
		t.Fatal("expected snapshot")
	}
	models, restricted := loader.AllowedModels("T1", "U1", "D1")
	if !restricted || len(models) != 1 || models[0] != "acme/visible" {
		t.Fatalf("models=%v restricted=%v", models, restricted)
	}
}

func TestModeFromEnvDefaultsToObserve(t *testing.T) {
	t.Setenv("GATEWAY_JWT_MODEL_VISIBILITY_MODE", "")
	if ModeFromEnv() != ModeObserve {
		t.Fatalf("mode=%s", ModeFromEnv())
	}
}
