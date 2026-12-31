package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/audit"
)

func TestCLITamperExitCodes(t *testing.T) {
	dir := t.TempDir()
	w := audit.NewFileWriter(dir)
	for i := 0; i < 3; i++ {
		ev := audit.Event{
			ID: "e" + string(rune('0'+i)), TenantID: "t1", EventTime: "2026-12-31T00:00:00Z",
			EventType: "chat_call", ClientType: "web-portal", Route: "local", Model: "m1",
			TaskID: "task_1", CallID: "call_" + string(rune('0'+i)),
		}
		if err := w.Write(&ev); err != nil {
			t.Fatal(err)
		}
	}
	events, err := audit.ReadDirEvents(dir)
	if err != nil {
		t.Fatal(err)
	}
	raws, err := audit.ReadDirRaw(dir)
	if err != nil {
		t.Fatal(err)
	}
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	head, err := audit.BuildChainHead(events, key, "k1")
	if err != nil {
		t.Fatal(err)
	}
	keyPath := filepath.Join(t.TempDir(), "k")
	if err := os.WriteFile(keyPath, key, 0o600); err != nil {
		t.Fatal(err)
	}

	writeBundle := func(name string, b audit.Bundle) string {
		p := filepath.Join(t.TempDir(), name)
		raw, _ := json.Marshal(b)
		if err := os.WriteFile(p, raw, 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}

	good := audit.Bundle{Format: "agx-audit-evidence-v1", EventCount: 3, Events: raws, Head: &head, KeyID: "k1"}
	if code := run([]string{"--bundle", writeBundle("good.json", good), "--key-file", keyPath}); code != 0 {
		t.Fatalf("pass exit=%d", code)
	}

	var tampered audit.Event
	_ = json.Unmarshal(raws[1], &tampered)
	tampered.Model = "changed"
	modRaw, _ := json.Marshal(tampered)
	modEvents := append([]json.RawMessage{}, raws...)
	modEvents[1] = modRaw
	mod := good
	mod.Events = modEvents
	if code := run([]string{"--bundle", writeBundle("mod.json", mod), "--key-file", keyPath}); code != 2 {
		t.Fatalf("modify exit=%d", code)
	}

	trunc := good
	trunc.Events = raws[:2]
	if code := run([]string{"--bundle", writeBundle("trunc.json", trunc), "--key-file", keyPath}); code != 3 {
		t.Fatalf("truncate exit=%d", code)
	}
}
