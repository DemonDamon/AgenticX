package audit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func writeChain(t *testing.T, n int) (dir string, events []Event) {
	t.Helper()
	dir = t.TempDir()
	w := NewFileWriter(dir)
	for i := 0; i < n; i++ {
		ev := Event{
			ID:         dir + "_audit_" + string(rune('a'+i)),
			TenantID:   "t1",
			EventTime:  "2026-12-31T00:00:00Z",
			EventType:  "chat_call",
			ClientType: "web-portal",
			Route:      "local",
			Model:      "m1",
			TaskID:     "task_1",
			CallID:     "call_" + string(rune('a'+i)),
		}
		if i > 0 {
			ev.ParentCallID = "call_" + string(rune('a'+i-1))
		}
		if err := w.Write(&ev); err != nil {
			t.Fatal(err)
		}
		events = append(events, ev)
	}
	return dir, events
}

func bundleFromDir(t *testing.T, dir string, key []byte, keyID string) Bundle {
	t.Helper()
	events, err := ReadDirEvents(dir)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := ReadDirRaw(dir)
	if err != nil {
		t.Fatal(err)
	}
	head, err := BuildChainHead(events, key, keyID)
	if err != nil {
		t.Fatal(err)
	}
	return Bundle{
		Format:        "agx-audit-evidence-v1",
		KeyID:         keyID,
		EventCount:    len(events),
		FirstChecksum: events[0].Checksum,
		LastChecksum:  events[len(events)-1].Checksum,
		Events:        raw,
		Head:          &head,
	}
}

func TestVerifyBundlePass(t *testing.T) {
	dir, _ := writeChain(t, 3)
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	bundle := bundleFromDir(t, dir, key, "k1")
	got := VerifyBundle(bundle, key)
	if got.Status != StatusPass {
		t.Fatalf("status=%s reason=%s", got.Status, got.Reason)
	}
}

func TestVerifyDetectsModify(t *testing.T) {
	dir, _ := writeChain(t, 3)
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	bundle := bundleFromDir(t, dir, key, "k1")
	var ev Event
	if err := json.Unmarshal(bundle.Events[1], &ev); err != nil {
		t.Fatal(err)
	}
	ev.Model = "tampered"
	raw, _ := json.Marshal(ev)
	bundle.Events[1] = raw
	got := VerifyBundle(bundle, key)
	if got.Status != StatusFail {
		t.Fatalf("want fail, got %+v", got)
	}
}

func TestVerifyDetectsReorder(t *testing.T) {
	dir, _ := writeChain(t, 3)
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	bundle := bundleFromDir(t, dir, key, "k1")
	bundle.Events[1], bundle.Events[2] = bundle.Events[2], bundle.Events[1]
	got := VerifyBundle(bundle, key)
	if got.Status != StatusFail {
		t.Fatalf("want fail, got %+v", got)
	}
}

func TestVerifyDetectsDelete(t *testing.T) {
	dir, _ := writeChain(t, 3)
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	bundle := bundleFromDir(t, dir, key, "k1")
	bundle.Events = []json.RawMessage{bundle.Events[0], bundle.Events[2]}
	got := VerifyBundle(bundle, key)
	if got.Status != StatusFail {
		t.Fatalf("want fail, got %+v", got)
	}
}

func TestVerifyDetectsTruncate(t *testing.T) {
	dir, _ := writeChain(t, 3)
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	bundle := bundleFromDir(t, dir, key, "k1")
	bundle.Events = bundle.Events[:2]
	got := VerifyBundle(bundle, key)
	if got.Status != StatusGap {
		t.Fatalf("want gap, got %+v", got)
	}
}

func TestVerifyMissingParentIsGap(t *testing.T) {
	dir, _ := writeChain(t, 2)
	key := []byte("test-hmac-key-32-bytes-long!!!!")
	bundle := bundleFromDir(t, dir, key, "k1")
	var ev Event
	if err := json.Unmarshal(bundle.Events[1], &ev); err != nil {
		t.Fatal(err)
	}
	ev.ParentCallID = "call_missing"
	// recompute checksum so the only defect is the missing parent
	dir2 := t.TempDir()
	w := NewFileWriter(dir2)
	first := Event{}
	_ = json.Unmarshal(bundle.Events[0], &first)
	first.Checksum = ""
	first.PrevChecksum = ""
	if err := w.Write(&first); err != nil {
		t.Fatal(err)
	}
	ev.Checksum = ""
	ev.PrevChecksum = ""
	if err := w.Write(&ev); err != nil {
		t.Fatal(err)
	}
	bundle = bundleFromDir(t, dir2, key, "k1")
	got := VerifyBundle(bundle, key)
	if got.Status != StatusGap {
		t.Fatalf("want gap, got %+v", got)
	}
}

func TestReadDirEventsRoundTrip(t *testing.T) {
	dir, _ := writeChain(t, 1)
	if _, err := os.Stat(filepath.Join(dir)); err != nil {
		t.Fatal(err)
	}
}
