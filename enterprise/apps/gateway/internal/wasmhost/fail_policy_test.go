package wasmhost

import (
	"testing"
)

func TestExternalTimeoutFailOpen(t *testing.T) {
	root := t.TempDir()
	writeExternalPlugin(t, root, "ext-loop", "", encodeTimeoutModule())
	manifest := "name: ext-loop\nruntime: wasm\nenabled: true\nfail_policy: fail_open\nwasm:\n  binary: plugin.wasm\n  timeout_ms: 40\n"
	if err := writeFile(root+"/ext-loop/manifest.yaml", manifest); err != nil {
		t.Fatal(err)
	}
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	if len(m.List()) != 1 {
		t.Fatalf("list = %#v failed = %#v", m.List(), m.Failed())
	}
	ctx := &HookContext{TenantID: "t1", Route: "/v1/x"}
	if err := m.RunRequestHeaders(ctx); err != nil {
		t.Fatalf("fail_open timeout should continue, err=%v", err)
	}
	if err := m.RunRequestBody(ctx, []byte(`{}`), true); err != nil {
		t.Fatalf("follow-up hook failed: %v", err)
	}
}

func TestExternalCrashFailClosed(t *testing.T) {
	root := t.TempDir()
	writeExternalPlugin(t, root, "ext-crash", "fail_policy: fail_closed\n", encodeCrashOnRequestBodyModule())
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	ctx := &HookContext{TenantID: "t1", Route: "/v1/x"}
	err := m.RunRequestBody(ctx, []byte(`{}`), true)
	if err == nil {
		t.Fatal("expected stop")
	}
	if ctx.StopStatus != 503 {
		t.Fatalf("StopStatus = %d body=%s", ctx.StopStatus, ctx.StopBody)
	}
}

func TestExternalMemoryLimitFailOpen(t *testing.T) {
	root := t.TempDir()
	writeExternalPlugin(t, root, "ext-mem", "", encodeMemoryGrowModule())
	manifest := "name: ext-mem\nruntime: wasm\nenabled: true\nfail_policy: fail_open\nwasm:\n  binary: plugin.wasm\n  memory_limit_pages: 1\n"
	if err := writeFile(root+"/ext-mem/manifest.yaml", manifest); err != nil {
		t.Fatal(err)
	}
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	if len(m.List()) != 1 {
		t.Fatalf("list = %#v failed = %#v", m.List(), m.Failed())
	}
	ctx := &HookContext{TenantID: "t1", Route: "/v1/x"}
	if err := m.RunRequestHeaders(ctx); err != nil {
		t.Fatalf("fail_open memory trap should continue, err=%v", err)
	}
}

func TestExternalMalformedReturnFailClosed(t *testing.T) {
	root := t.TempDir()
	writeExternalPlugin(t, root, "ext-bad", "fail_policy: fail_closed\ntype: security\n", encodeMalformedReturnModule())
	m := NewManager(root, noopMetrics{})
	if err := m.Reload(); err != nil {
		t.Fatal(err)
	}
	ctx := &HookContext{TenantID: "t1", Route: "/v1/x"}
	err := m.RunRequestHeaders(ctx)
	if err == nil {
		t.Fatal("expected stop")
	}
	if ctx.StopStatus != 503 {
		t.Fatalf("StopStatus = %d", ctx.StopStatus)
	}

	root2 := t.TempDir()
	writeExternalPlugin(t, root2, "ext-magic", "fail_policy: fail_closed\n", encodeBadMagicOutputModule())
	m2 := NewManager(root2, noopMetrics{})
	if err := m2.Reload(); err != nil {
		t.Fatal(err)
	}
	ctx2 := &HookContext{TenantID: "t1", Route: "/v1/x", Headers: map[string]string{}}
	if err := m2.RunRequestHeaders(ctx2); err == nil {
		t.Fatal("expected stop on bad magic")
	}
	if ctx2.StopStatus != 503 {
		t.Fatalf("bad magic StopStatus = %d", ctx2.StopStatus)
	}
}

func TestExternalDefaultFailOpen(t *testing.T) {
	m := loadExternalManager(t, "ext-open", "", encodeMalformedReturnModule())
	if len(m.List()) != 1 {
		t.Fatalf("list = %#v failed = %#v", m.List(), m.Failed())
	}
	ctx := &HookContext{TenantID: "t1", Route: "/v1/x"}
	if err := m.RunRequestHeaders(ctx); err != nil {
		t.Fatalf("default fail_open should continue, err=%v", err)
	}
}

func writeFile(path, content string) error {
	return osWriteFile(path, []byte(content))
}
