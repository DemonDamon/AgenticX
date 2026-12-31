package audit

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWriteChainHead(t *testing.T) {
	dir, events := writeChain(t, 2)
	_ = dir
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	head, err := BuildChainHead(events, key, "k1")
	if err != nil {
		t.Fatal(err)
	}
	out := t.TempDir()
	if err := WriteChainHeadFile(out, head); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(out, "chain-head.json"))
	if err != nil {
		t.Fatal(err)
	}
	if head.LastChecksum == "" || head.Signature == "" || head.KeyID != "k1" || head.EventCount != 2 {
		t.Fatalf("head=%+v file=%s", head, raw)
	}
}

func TestHeadDetectsWholesaleReplace(t *testing.T) {
	dirA, eventsA := writeChain(t, 3)
	dirB := t.TempDir()
	w := NewFileWriter(dirB)
	for i := 0; i < 3; i++ {
		ev := Event{
			ID: "other_" + string(rune('a'+i)), TenantID: "t2", EventTime: "2026-12-31T00:00:00Z",
			EventType: "chat_call", ClientType: "web-portal", Route: "local", Model: "other",
			TaskID: "task_other", CallID: "call_other_" + string(rune('a'+i)),
		}
		if err := w.Write(&ev); err != nil {
			t.Fatal(err)
		}
	}
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	head, err := BuildChainHead(eventsA, key, "k1")
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyAuditChainWithHead(dirA, head, key); err != nil {
		t.Fatalf("original chain should pass: %v", err)
	}
	if err := VerifyAuditChainWithHead(dirB, head, key); err == nil {
		t.Fatal("replaced chain must fail against original head")
	}
}
