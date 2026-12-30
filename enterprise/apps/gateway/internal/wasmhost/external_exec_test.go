package wasmhost

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func writeExternalPlugin(t *testing.T, root, name, extraYAML string, wasm []byte) {
	t.Helper()
	dir := filepath.Join(root, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := "name: " + name + "\nruntime: wasm\nenabled: true\npriority: 1\nwasm:\n  binary: plugin.wasm\n" + extraYAML
	if err := os.WriteFile(filepath.Join(dir, "manifest.yaml"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	if wasm != nil {
		if err := os.WriteFile(filepath.Join(dir, "plugin.wasm"), wasm, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func loadExternalManager(t *testing.T, name, extraYAML string, wasm []byte) *Manager {
	t.Helper()
	root := t.TempDir()
	writeExternalPlugin(t, root, name, extraYAML, wasm)
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestExternalABIModuleLoads(t *testing.T) {
	m := loadExternalManager(t, "ext-ok", "", encodeContinueModule())
	found := false
	for _, item := range m.List() {
		if item.Name == "ext-ok" {
			found = true
		}
	}
	if !found {
		t.Fatalf("loaded = %#v failed = %#v", m.List(), m.Failed())
	}
	if len(m.Failed()) != 0 {
		t.Fatalf("failed = %#v", m.Failed())
	}
}

func TestExternalHookRequestHeadersOverlay(t *testing.T) {
	m := loadExternalManager(t, "ext-hdr", "", encodeHeaderOverlayModule("X-Agx-Demo", "1"))
	ctx := &HookContext{TenantID: "t1", Route: "/v1/chat/completions", Headers: map[string]string{"Accept": "application/json"}}
	if err := m.RunRequestHeaders(ctx); err != nil {
		t.Fatal(err)
	}
	if ctx.Headers["X-Agx-Demo"] != "1" {
		t.Fatalf("headers = %#v", ctx.Headers)
	}
	if ctx.Headers["Accept"] != "application/json" {
		t.Fatalf("existing header lost: %#v", ctx.Headers)
	}
}

func TestExternalHookRequestBodyStop(t *testing.T) {
	m := loadExternalManager(t, "ext-stop", "", encodeRequestBodyStopModule())
	ctx := &HookContext{TenantID: "t1", Route: "/v1/chat/completions"}
	err := m.RunRequestBody(ctx, []byte(`{"q":"x"}`), true)
	if !errors.Is(err, ErrStopped) {
		t.Fatalf("err = %v, want ErrStopped", err)
	}
	if ctx.StopStatus != 403 {
		t.Fatalf("StopStatus = %d", ctx.StopStatus)
	}
	if string(ctx.StopBody) != `{"blocked":true}` {
		t.Fatalf("StopBody = %s", ctx.StopBody)
	}
}

func TestExternalHookResponseHeadersOverlay(t *testing.T) {
	m := loadExternalManager(t, "ext-rh", "", encodeHeaderOverlayModule("X-Resp", "ok"))
	ctx := &HookContext{TenantID: "t1", Route: "/v1/chat/completions", Headers: map[string]string{}}
	if err := m.RunResponseHeaders(ctx); err != nil {
		t.Fatal(err)
	}
	if ctx.Headers["X-Resp"] != "ok" {
		t.Fatalf("headers = %#v", ctx.Headers)
	}
}

func TestExternalHookResponseBodyRewrite(t *testing.T) {
	m := loadExternalManager(t, "ext-rb", "", encodeBodyRewriteModule("aaa", "bbb"))
	ctx := &HookContext{TenantID: "t1", Route: "/v1/chat/completions"}
	out, err := m.RunResponseBody(ctx, []byte("aaa"), true)
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != "bbb" {
		t.Fatalf("body = %s", out)
	}
}

func TestExternalHookStreamChunkRewrite(t *testing.T) {
	m := loadExternalManager(t, "ext-sc", "", encodeBodyRewriteModule("aaa", "bbb"))
	ctx := &HookContext{TenantID: "t1", Route: "/v1/chat/completions"}
	out, err := m.RunStreamChunk(ctx, []byte("aaa"))
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != "bbb" {
		t.Fatalf("chunk = %s", out)
	}
}

func TestExternalMissingBinaryRecorded(t *testing.T) {
	root := t.TempDir()
	writeExternalPlugin(t, root, "ext-miss", "", nil)
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	if len(m.List()) != 0 {
		t.Fatalf("list = %#v", m.List())
	}
	failed := m.Failed()
	if len(failed) != 1 || failed[0].Name != "ext-miss" || !contains(failed[0].Reason, "wasm binary missing") {
		t.Fatalf("failed = %#v", failed)
	}
}

func TestExternalSHA256MismatchRecorded(t *testing.T) {
	sum := sha256.Sum256([]byte("other"))
	extra := "  sha256: " + hex.EncodeToString(sum[:]) + "\n"
	m := loadExternalManager(t, "ext-hash", extra, encodeContinueModule())
	if len(m.List()) != 0 {
		t.Fatalf("list = %#v", m.List())
	}
	failed := m.Failed()
	if len(failed) != 1 || !contains(failed[0].Reason, "sha256 mismatch") {
		t.Fatalf("failed = %#v", failed)
	}
}

func TestExternalMissingExportRecorded(t *testing.T) {
	m := loadExternalManager(t, "ext-exp", "", encodeMissingExportModule())
	if len(m.List()) != 0 {
		t.Fatalf("list = %#v", m.List())
	}
	failed := m.Failed()
	if len(failed) != 1 || !contains(failed[0].Reason, wasmHookStreamChunk) {
		t.Fatalf("failed = %#v", failed)
	}
}

func TestExternalHostImportRejected(t *testing.T) {
	m := loadExternalManager(t, "ext-imp", "", encodeImportModule())
	if len(m.List()) != 0 {
		t.Fatalf("list = %#v", m.List())
	}
	failed := m.Failed()
	if len(failed) != 1 || !contains(failed[0].Reason, "host imports are not allowed") {
		t.Fatalf("failed = %#v", failed)
	}
}
