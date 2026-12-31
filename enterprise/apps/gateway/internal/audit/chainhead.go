package audit

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const chainHeadFileName = "chain-head.json"

// ChainHead is the signed tip of the audit hash chain.
type ChainHead struct {
	LastChecksum string `json:"last_checksum"`
	EventCount   int    `json:"event_count"`
	SignedAt     string `json:"signed_at"`
	KeyID        string `json:"key_id"`
	Signature    string `json:"signature"`
}

func headMAC(key []byte, lastChecksum string, eventCount int, signedAt, keyID string) string {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(lastChecksum + "|" + strconv.Itoa(eventCount) + "|" + signedAt + "|" + keyID))
	return hex.EncodeToString(mac.Sum(nil))
}

// BuildChainHead signs the current chain tip.
func BuildChainHead(events []Event, key []byte, keyID string) (ChainHead, error) {
	if len(key) == 0 {
		return ChainHead{}, fmt.Errorf("missing chain signing key")
	}
	if strings.TrimSpace(keyID) == "" {
		keyID = "k1"
	}
	head := ChainHead{
		EventCount: len(events),
		SignedAt:   time.Now().UTC().Format(time.RFC3339),
		KeyID:      keyID,
	}
	if len(events) > 0 {
		head.LastChecksum = events[len(events)-1].Checksum
	} else {
		head.LastChecksum = "GENESIS"
	}
	head.Signature = headMAC(key, head.LastChecksum, head.EventCount, head.SignedAt, head.KeyID)
	return head, nil
}

// VerifyChainHead checks the HMAC on a chain head.
func VerifyChainHead(head ChainHead, key []byte) error {
	if len(key) == 0 {
		return fmt.Errorf("missing chain signing key")
	}
	want := headMAC(key, head.LastChecksum, head.EventCount, head.SignedAt, head.KeyID)
	if !hmac.Equal([]byte(want), []byte(strings.TrimSpace(head.Signature))) {
		return fmt.Errorf("chain head signature mismatch")
	}
	return nil
}

// WriteChainHeadFile atomically writes chain-head.json into dir.
func WriteChainHeadFile(dir string, head ChainHead) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	raw, err := json.Marshal(head)
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, chainHeadFileName+".tmp")
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, chainHeadFileName))
}

// ReadChainHeadFile loads chain-head.json from dir.
func ReadChainHeadFile(dir string) (ChainHead, error) {
	raw, err := os.ReadFile(filepath.Join(dir, chainHeadFileName))
	if err != nil {
		return ChainHead{}, err
	}
	var head ChainHead
	if err := json.Unmarshal(raw, &head); err != nil {
		return ChainHead{}, err
	}
	return head, nil
}

// StartChainHeadWriter periodically signs the JSONL chain tip into an independent directory.
func StartChainHeadWriter(stop <-chan struct{}, auditDir, keyFile, keyID, headDir string, interval time.Duration, logger *slog.Logger) {
	if strings.TrimSpace(auditDir) == "" || strings.TrimSpace(keyFile) == "" || strings.TrimSpace(headDir) == "" {
		return
	}
	if interval <= 0 {
		interval = 5 * time.Minute
	}
	if logger == nil {
		logger = slog.Default()
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		writeOnce := func() {
			key, err := LoadChainKey(keyFile)
			if err != nil {
				logger.Error("audit chain head key unreadable", "error", err)
				return
			}
			events, err := ReadDirEvents(auditDir)
			if err != nil {
				logger.Error("audit chain head read failed", "error", err)
				return
			}
			head, err := BuildChainHead(events, key, keyID)
			if err != nil {
				logger.Error("audit chain head sign failed", "error", err)
				return
			}
			if err := WriteChainHeadFile(headDir, head); err != nil {
				logger.Error("audit chain head write failed", "error", err)
			}
		}
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				writeOnce()
			}
		}
	}()
}

// LoadChainKey reads a key file as raw bytes or hex.
func LoadChainKey(path string) ([]byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	trimmed := strings.TrimSpace(string(raw))
	if decoded, err := hex.DecodeString(trimmed); err == nil && len(decoded) > 0 {
		return decoded, nil
	}
	if trimmed == "" {
		return nil, fmt.Errorf("empty chain key")
	}
	return []byte(trimmed), nil
}
