package wasmhost

import (
	"bytes"
	"testing"
)

func TestABIRoundTripInput(t *testing.T) {
	in := hookInput{
		HookID:     2,
		Flags:      1,
		TenantID:   "t1",
		UserID:     "u1",
		Route:      "/v1/chat/completions",
		Method:     "POST",
		ClientIP:   "127.0.0.1",
		Headers:    map[string]string{"X-B": "2", "X-A": "1"},
		Properties: map[string]string{"audit_tag": "wasm"},
		Body:       []byte(`{"ok":true}`),
	}
	raw, err := encodeHookInput(in)
	if err != nil {
		t.Fatal(err)
	}
	got, err := decodeHookInput(raw)
	if err != nil {
		t.Fatal(err)
	}
	if got.TenantID != in.TenantID || got.Route != in.Route || !bytes.Equal(got.Body, in.Body) {
		t.Fatalf("decoded = %#v", got)
	}
	if got.Headers["X-A"] != "1" || got.Properties["audit_tag"] != "wasm" {
		t.Fatalf("maps = %#v %#v", got.Headers, got.Properties)
	}
	if got.HookID != 2 || got.Flags != 1 {
		t.Fatalf("hook/flags = %d/%d", got.HookID, got.Flags)
	}
}
