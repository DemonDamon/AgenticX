package wasmhost

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReloadStable(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "wasm-keyword-rewrite")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `name: wasm-keyword-rewrite
runtime: wasm
enabled: true
wasm:
  binary: builtin:keyword-rewrite
`
	if err := os.WriteFile(filepath.Join(dir, "manifest.yaml"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	m := NewManager(root, noopMetrics{})
	for i := 0; i < 5; i++ {
		if err := m.Reload(); err != nil {
			t.Fatalf("reload %d: %v", i, err)
		}
	}
}

func TestExternalWasmIsRecordedAsFailed(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "ext-demo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `name: ext-demo
runtime: wasm
enabled: true
priority: 1
wasm:
  binary: ext.wasm
`
	if err := os.WriteFile(filepath.Join(dir, "manifest.yaml"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	// 最小 wasm 二进制（仅 magic 与 version），只用于证明构建阶段拒绝，而非执行成功。
	if err := os.WriteFile(filepath.Join(dir, "ext.wasm"), []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}, 0o644); err != nil {
		t.Fatal(err)
	}
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	for _, loaded := range m.List() {
		if loaded.Name == "ext-demo" {
			t.Fatal("external wasm must not appear in loaded list")
		}
	}
	failed := m.Failed()
	if len(failed) != 1 || failed[0].Name != "ext-demo" {
		t.Fatalf("failed = %#v, want one ext-demo entry", failed)
	}
	if contains(failed[0].Reason, "external wasm execution is not supported yet") {
		t.Fatalf("reason = %q, still reports unsupported execution", failed[0].Reason)
	}
	if failed[0].Reason == "" {
		t.Fatal("expected compile or validation failure reason")
	}
}

func TestBuiltinPluginStillLoads(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "wasm-keyword-rewrite")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	manifest := `name: wasm-keyword-rewrite
runtime: wasm
enabled: true
priority: 1
wasm:
  binary: builtin:keyword-rewrite
`
	if err := os.WriteFile(filepath.Join(dir, "manifest.yaml"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	if len(m.List()) != 1 {
		t.Fatalf("builtin plugins = %d, want 1", len(m.List()))
	}
	if len(m.Failed()) != 0 {
		t.Fatalf("failed = %#v, want empty", m.Failed())
	}
}

func TestLoadManifestDefaultsRuntime(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "manifest.yaml")
	if err := os.WriteFile(path, []byte("name: demo\nenabled: true\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m, err := LoadManifest(path)
	if err != nil {
		t.Fatal(err)
	}
	if m.Runtime != "wasm" {
		t.Fatalf("runtime=%q", m.Runtime)
	}
}
