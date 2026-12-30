package wasmhost

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestCredentialRelocateMovesBearer(t *testing.T) {
	p, err := newBuiltinPlugin("credential-relocate", Manifest{
		Name: "wasm-credential-relocate",
		Config: map[string]any{
			"from": "Authorization",
			"to":   "X-Api-Key",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Start(nil); err != nil {
		t.Fatal(err)
	}
	ctx := &HookContext{Headers: map[string]string{"Authorization": "Bearer abc"}}
	action, err := p.OnRequestHeaders(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if action != ActionContinue {
		t.Fatalf("action = %d", action)
	}
	if ctx.Headers["X-Api-Key"] != "abc" {
		t.Fatalf("headers = %#v", ctx.Headers)
	}
}

func TestRequestSignWritesHMAC(t *testing.T) {
	secret := "k"
	body := []byte(`{"n":1}`)
	p, err := newBuiltinPlugin("request-sign", Manifest{
		Name:   "wasm-request-sign",
		Config: map[string]any{"secret": secret, "header": "X-Agx-Signature"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Start(nil); err != nil {
		t.Fatal(err)
	}
	ctx := &HookContext{Headers: map[string]string{}}
	if _, err := p.OnRequestBody(ctx, body, true); err != nil {
		t.Fatal(err)
	}
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write(body)
	want := hex.EncodeToString(mac.Sum(nil))
	if ctx.Headers["X-Agx-Signature"] != want {
		t.Fatalf("signature = %q want %q", ctx.Headers["X-Agx-Signature"], want)
	}
}

func TestExampleTransformManifestsParse(t *testing.T) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("caller")
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "plugins"))
	cred, err := LoadManifest(filepath.Join(root, "wasm-credential-relocate", "manifest.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if cred.Enabled {
		t.Fatal("credential relocate example must stay disabled")
	}
	if cred.Wasm.Binary != "builtin:credential-relocate" {
		t.Fatalf("binary = %q", cred.Wasm.Binary)
	}
	sign, err := LoadManifest(filepath.Join(root, "wasm-request-sign", "manifest.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if sign.Enabled {
		t.Fatal("request sign example must stay disabled")
	}
	if sign.Wasm.Binary != "builtin:request-sign" {
		t.Fatalf("binary = %q", sign.Wasm.Binary)
	}
}

func osWriteFile(path string, data []byte) error {
	return os.WriteFile(path, data, 0o644)
}
