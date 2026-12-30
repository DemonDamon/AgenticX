package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/wasmhost"
)

func TestPluginsListIncludesFailed(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "ext-demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := "name: ext-demo\nruntime: wasm\nenabled: true\npriority: 1\nwasm:\n  binary: ext.wasm\n"
	if err := os.WriteFile(filepath.Join(dir, "manifest.yaml"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "ext.wasm"), []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}, 0o644); err != nil {
		t.Fatal(err)
	}
	mgr := wasmhost.NewManager(root, nil)
	if err := mgr.Reload(); err != nil {
		t.Fatal(err)
	}
	s := &Server{wasmManager: mgr}
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "test-internal-token")
	req := httptest.NewRequest(http.MethodGet, "/internal/plugins", nil)
	req.Header.Set("Authorization", "Bearer test-internal-token")
	rec := httptest.NewRecorder()
	s.handleInternalPluginsList(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body struct {
		Data struct {
			Failed []struct {
				Name   string `json:"name"`
				Reason string `json:"reason"`
			} `json:"failed"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Data.Failed) != 1 || body.Data.Failed[0].Name != "ext-demo" {
		t.Fatalf("data.failed = %#v, want one ext-demo entry", body.Data.Failed)
	}
}
