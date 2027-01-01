package identity

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/configstatus"
)

func TestExternalLoaderRemoteAppliesIssuers(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuers": []map[string]any{{
				"issuer":   "https://idp.example",
				"jwks_url": "https://idp.example/jwks",
				"audience": "agenticx-gateway",
			}},
		})
	}))
	t.Cleanup(srv.Close)
	t.Setenv("GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL", srv.URL)
	t.Setenv("GATEWAY_EXTERNAL_ISSUERS_FILE", "")
	reg := configstatus.NewRegistry(nil)
	loader := NewExternalLoader(nil, reg)
	loader.ReloadOnce()
	if loader.Trust() == nil || !loader.Trust().HasIssuer("https://idp.example") {
		t.Fatal("expected remote issuer to be trusted")
	}
}

func TestExternalLoaderFileModeStillLoads(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "external-issuers.json")
	raw, err := json.Marshal(map[string]any{
		"issuers": []map[string]any{{
			"issuer":   "https://file-idp.example",
			"jwks_url": "https://file-idp.example/jwks",
			"audience": "agenticx-gateway",
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL", "")
	t.Setenv("GATEWAY_EXTERNAL_ISSUERS_FILE", path)
	loader := NewExternalLoader(nil, nil)
	loader.ReloadOnce()
	if loader.Trust() == nil || !loader.Trust().HasIssuer("https://file-idp.example") {
		t.Fatal("expected file issuer to be trusted")
	}
}
