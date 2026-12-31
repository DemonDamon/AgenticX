package audit

import (
	"bufio"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"golang.org/x/crypto/blake2b"
)

const (
	StatusPass = "pass"
	StatusFail = "fail"
	StatusGap  = "gap"
)

// Gap describes a missing parent call or truncated tail.
type Gap struct {
	AfterChecksum string `json:"after_checksum,omitempty"`
	Missing       string `json:"missing"`
}

// VerifyResult is the offline verification outcome.
type VerifyResult struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	Gaps   []Gap  `json:"gaps,omitempty"`
}

// Bundle is the evidence export package.
type Bundle struct {
	Format        string            `json:"format"`
	ExportedAt    string            `json:"exported_at,omitempty"`
	KeyID         string            `json:"key_id,omitempty"`
	EventCount    int               `json:"event_count"`
	FirstChecksum string            `json:"first_checksum,omitempty"`
	LastChecksum  string            `json:"last_checksum,omitempty"`
	Events        []json.RawMessage `json:"events"`
	Head          *ChainHead        `json:"head,omitempty"`
}

// VerifyBundle checks hashes, order, declared counts, head signature, and parent links.
func VerifyBundle(bundle Bundle, key []byte) VerifyResult {
	if bundle.Head != nil && len(key) > 0 {
		if err := VerifyChainHead(*bundle.Head, key); err != nil {
			return VerifyResult{Status: StatusFail, Reason: err.Error()}
		}
	}
	prev := "GENESIS"
	seenCalls := map[string]struct{}{}
	var gaps []Gap
	var lastChecksum string
	for i, raw := range bundle.Events {
		var meta struct {
			PrevChecksum string `json:"prev_checksum"`
			Checksum     string `json:"checksum"`
			CallID       string `json:"call_id"`
			ParentCallID string `json:"parent_call_id"`
		}
		if err := json.Unmarshal(raw, &meta); err != nil {
			return VerifyResult{Status: StatusFail, Reason: fmt.Sprintf("event %d json: %v", i, err)}
		}
		if meta.PrevChecksum != prev {
			return VerifyResult{Status: StatusFail, Reason: "prev_checksum mismatch"}
		}
		expected := recomputeLineChecksum(raw, meta.Checksum)
		if expected == "" || expected != meta.Checksum {
			return VerifyResult{Status: StatusFail, Reason: "checksum mismatch"}
		}
		if meta.ParentCallID != "" {
			if _, ok := seenCalls[meta.ParentCallID]; !ok {
				gaps = append(gaps, Gap{AfterChecksum: prev, Missing: meta.ParentCallID})
			}
		}
		if meta.CallID != "" {
			seenCalls[meta.CallID] = struct{}{}
		}
		prev = meta.Checksum
		lastChecksum = meta.Checksum
	}
	if bundle.EventCount > 0 && bundle.EventCount > len(bundle.Events) {
		return VerifyResult{Status: StatusGap, Reason: "truncated", Gaps: []Gap{{AfterChecksum: lastChecksum, Missing: "tail"}}}
	}
	if bundle.Head != nil && bundle.Head.EventCount > len(bundle.Events) {
		return VerifyResult{Status: StatusGap, Reason: "truncated", Gaps: []Gap{{AfterChecksum: lastChecksum, Missing: "tail"}}}
	}
	if bundle.Head != nil && bundle.Head.LastChecksum != "" && lastChecksum != "" && bundle.Head.LastChecksum != lastChecksum {
		return VerifyResult{Status: StatusGap, Reason: "truncated", Gaps: []Gap{{AfterChecksum: lastChecksum, Missing: "tail"}}}
	}
	if len(gaps) > 0 {
		return VerifyResult{Status: StatusGap, Reason: "missing parent call", Gaps: gaps}
	}
	return VerifyResult{Status: StatusPass}
}

func recomputeLineChecksum(line []byte, checksum string) string {
	marker := []byte(`"checksum":"` + checksum + `"`)
	replaced := replaceOnceBytes(line, marker, []byte(`"checksum":""`))
	if replaced == nil {
		return ""
	}
	var event struct {
		PrevChecksum string `json:"prev_checksum"`
	}
	if err := json.Unmarshal(replaced, &event); err != nil {
		return ""
	}
	sum := blake2b.Sum512([]byte(event.PrevChecksum + "|" + string(replaced)))
	return hex.EncodeToString(sum[:])[:64]
}

func replaceOnceBytes(data, old, neu []byte) []byte {
	idx := indexBytes(data, old)
	if idx < 0 {
		return nil
	}
	out := make([]byte, 0, len(data)+len(neu)-len(old))
	out = append(out, data[:idx]...)
	out = append(out, neu...)
	out = append(out, data[idx+len(old):]...)
	return out
}

func indexBytes(data, sub []byte) int {
	for i := 0; i+len(sub) <= len(data); i++ {
		match := true
		for j := range sub {
			if data[i+j] != sub[j] {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

// ReadDirEvents loads JSONL audit events in file-name order.
func ReadDirEvents(auditDir string) ([]Event, error) {
	files, err := listAuditJSONL(auditDir)
	if err != nil {
		return nil, err
	}
	var out []Event
	for _, name := range files {
		f, err := os.Open(filepath.Join(auditDir, name))
		if err != nil {
			return nil, err
		}
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			var ev Event
			if err := json.Unmarshal([]byte(line), &ev); err != nil {
				_ = f.Close()
				return nil, err
			}
			out = append(out, ev)
		}
		scanErr := scanner.Err()
		_ = f.Close()
		if scanErr != nil {
			return nil, scanErr
		}
	}
	return out, nil
}

// ReadDirRaw loads raw JSONL lines.
func ReadDirRaw(auditDir string) ([]json.RawMessage, error) {
	files, err := listAuditJSONL(auditDir)
	if err != nil {
		return nil, err
	}
	var out []json.RawMessage
	for _, name := range files {
		f, err := os.Open(filepath.Join(auditDir, name))
		if err != nil {
			return nil, err
		}
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			out = append(out, json.RawMessage(append([]byte(nil), line...)))
		}
		scanErr := scanner.Err()
		_ = f.Close()
		if scanErr != nil {
			return nil, scanErr
		}
	}
	return out, nil
}

func listAuditJSONL(auditDir string) ([]string, error) {
	entries, err := os.ReadDir(auditDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasPrefix(name, "audit-") && strings.HasSuffix(name, ".jsonl") {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	return names, nil
}

// VerifyAuditChainWithHead verifies JSONL then compares the signed head.
func VerifyAuditChainWithHead(auditDir string, head ChainHead, key []byte) error {
	raws, err := ReadDirRaw(auditDir)
	if err != nil {
		return err
	}
	bundle := Bundle{Format: "agx-audit-evidence-v1", EventCount: len(raws), Events: raws, Head: &head}
	got := VerifyBundle(bundle, key)
	if got.Status != StatusPass {
		return fmt.Errorf("%s: %s", got.Status, got.Reason)
	}
	return nil
}
