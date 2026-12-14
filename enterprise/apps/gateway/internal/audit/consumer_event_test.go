package audit

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/blake2b"
)

func TestConsumerEventFieldsOmittedWhenEmpty(t *testing.T) {
	raw, err := json.Marshal(Event{ID: "e1", TenantID: "t1", EventType: "quota.block", Route: "policy:quota:monthly_exceeded"})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"agent_id"`, `"execution_agent_id"`, `"business_user_id"`} {
		if strings.Contains(string(raw), key) {
			t.Fatalf("empty consumer field %s must be omitted from %s", key, raw)
		}
	}
}

// Golden payload pin: an event without consumer fields must serialize and
// checksum exactly as before consumer fields existed.
func TestConsumerEventGoldenPayloadChecksum(t *testing.T) {
	dir := t.TempDir()
	writer := NewFileWriter(dir)
	event := &Event{ID: "e-golden", TenantID: "t1", EventType: "quota.block", Route: "r1"}
	if err := writer.Write(event); err != nil {
		t.Fatal(err)
	}
	const goldenPayload = `{"id":"e-golden","tenant_id":"t1","event_time":"","event_type":"quota.block","client_type":"","route":"r1","checksum_version":"v2","prev_checksum":"GENESIS","checksum":""}`
	sum := blake2b.Sum512([]byte("GENESIS|" + goldenPayload))
	want := hex.EncodeToString(sum[:])[:64]
	if event.Checksum != want {
		t.Fatalf("golden checksum mismatch:\n got %s\nwant %s", event.Checksum, want)
	}
}

func TestConsumerEventFieldsSurviveChecksumWrite(t *testing.T) {
	dir := t.TempDir()
	writer := NewFileWriter(dir)
	event := &Event{
		ID:               "e2",
		TenantID:         "t1",
		EventType:        "quota.block",
		Route:            "policy:quota:au_month_exceeded",
		AgentID:          "AGT1",
		ExecutionAgentID: "AGT2",
		BusinessUserID:   "U9",
	}
	if err := writer.Write(event); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected one audit file, got %v", entries)
	}
	line, err := os.ReadFile(filepath.Join(dir, entries[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	var stored Event
	if err := json.Unmarshal(line, &stored); err != nil {
		t.Fatal(err)
	}
	if stored.AgentID != "AGT1" || stored.ExecutionAgentID != "AGT2" || stored.BusinessUserID != "U9" {
		t.Fatalf("consumer fields lost in JSONL: %+v", stored)
	}
	// ChecksumPayload is json:"-" (persisted only as the PG column), so
	// reconstruct the signed payload from the stored event the same way the
	// FileWriter did: PrevChecksum set, Checksum cleared.
	reconstructed := stored
	reconstructed.Checksum = ""
	payload, err := json.Marshal(reconstructed)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(payload), `"agent_id":"AGT1"`) {
		t.Fatalf("signed payload missing agent_id: %s", payload)
	}
	sum := blake2b.Sum512([]byte(stored.PrevChecksum + "|" + string(payload)))
	if hex.EncodeToString(sum[:])[:64] != stored.Checksum {
		t.Fatalf("checksum mismatch for consumer event")
	}
}
