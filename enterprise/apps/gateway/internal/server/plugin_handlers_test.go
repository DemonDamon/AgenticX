package server

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/wasmhost"
)

func buildPluginUploadReq(t *testing.T, name string, token string) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("name", name); err != nil {
		t.Fatal(err)
	}
	fw, err := mw.CreateFormFile("manifest", "manifest.yaml")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fw.Write([]byte("name: test\n")); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/internal/plugins/upload", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	return req
}

func TestHandleInternalPluginsUploadRejectsPathTraversal(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GATEWAY_PLUGINS_DIR", root)
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "test-internal-token")

	s := &Server{wasmManager: wasmhost.NewManager(root, nil)}

	badNames := []string{
		"..",
		"../escape",
		"../../tmp/pwn",
		"foo/bar",
		"foo\\bar",
		".hidden",
		"a..b",
	}
	for _, bad := range badNames {
		rec := httptest.NewRecorder()
		req := buildPluginUploadReq(t, bad, "test-internal-token")
		s.handleInternalPluginsUpload(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for name=%q, got %d body=%s", bad, rec.Code, rec.Body.String())
		}
	}

	// Verify valid plugin name succeeds and lands strictly under root.
	rec := httptest.NewRecorder()
	req := buildPluginUploadReq(t, "my-plugin_v1.0", "test-internal-token")
	s.handleInternalPluginsUpload(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid plugin name, got %d body=%s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(filepath.Join(root, "my-plugin_v1.0", "manifest.yaml")); err != nil {
		t.Fatalf("expected manifest.yaml under plugins root: %v", err)
	}
}
