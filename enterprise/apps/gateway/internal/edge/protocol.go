package edge

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"
)

const (
	ModeOff     = "off"
	ModeObserve = "observe"
	ModeEnforce = "enforce"
)

var (
	deviceIDRe    = regexp.MustCompile(`^[A-Za-z0-9._-]{8,64}$`)
	forbiddenKeys = map[string]struct{}{
		"command": {}, "args": {}, "env": {}, "cwd": {}, "headers": {},
		"url": {}, "path": {}, "token": {}, "secret": {}, "authorization": {},
	}
)

// ModeFromEnv reads GATEWAY_EDGE_NODE. Empty or invalid values become observe.
func ModeFromEnv() string {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_EDGE_NODE")))
	switch raw {
	case ModeOff, ModeObserve, ModeEnforce:
		return raw
	case "":
		return ModeObserve
	default:
		return ModeObserve
	}
}

func ValidDeviceID(id string) bool {
	return deviceIDRe.MatchString(strings.TrimSpace(id))
}

func HostedName(tenantID, deviceID, localName string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(tenantID) + "|" + strings.TrimSpace(deviceID) + "|" + strings.TrimSpace(localName)))
	return "edg-" + hex.EncodeToString(sum[:8])
}

func newNonce() string {
	var buf [16]byte
	_, _ = rand.Read(buf[:])
	return hex.EncodeToString(buf[:])
}

func newRequestID() string {
	const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
	var buf [16]byte
	_, _ = rand.Read(buf[:])
	out := make([]byte, 26)
	for i := 0; i < 26; i++ {
		out[i] = alphabet[int(buf[i%16]+byte(i))%len(alphabet)]
	}
	return string(out)
}

func newULIDLike() string {
	return newRequestID()
}

// ContainsForbiddenField reports whether raw JSON contains a forbidden key.
func ContainsForbiddenField(raw []byte) bool {
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return false
	}
	return walkForbidden(value)
}

func walkForbidden(value any) bool {
	switch typed := value.(type) {
	case map[string]any:
		for key, child := range typed {
			if _, bad := forbiddenKeys[strings.ToLower(strings.TrimSpace(key))]; bad {
				return true
			}
			if walkForbidden(child) {
				return true
			}
		}
	case []any:
		for _, child := range typed {
			if walkForbidden(child) {
				return true
			}
		}
	}
	return false
}

type NodeInfo struct {
	TenantID    string
	UserID      string
	DeptID      string
	DeviceID    string
	DisplayName string
}

type ToolSpec struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"inputSchema"`
	Write       bool            `json:"write"`
}

type ShareSpec struct {
	Kind        string     `json:"kind"`
	LocalName   string     `json:"local_name"`
	CallerScope string     `json:"caller_scope"`
	ExpiresAt   time.Time  `json:"expires_at"`
	Tools       []ToolSpec `json:"tools"`
}

type RegisterInput struct {
	TenantID     string
	UserID       string
	DeptID       string
	DeviceID     string
	SessionNonce string
	DisplayName  string
	Shares       []ShareSpec
}

type CallRequest struct {
	TenantID     string
	UserID       string
	BusinessUser string
	DeptID       string
	HostedName   string
	Tool         string
	Arguments    map[string]any
	Timeout      time.Duration
}

type CallResult struct {
	Content string
	IsError bool
}

type ResultInput struct {
	TenantID     string
	UserID       string
	DeviceID     string
	SessionNonce string
	RequestID    string
	OK           bool
	Content      string
	IsError      bool
}

type Event struct {
	Type         string         `json:"type"`
	SessionNonce string         `json:"session_nonce,omitempty"`
	HeartbeatS   int            `json:"heartbeat_s,omitempty"`
	RequestID    string         `json:"request_id,omitempty"`
	HostedName   string         `json:"hosted_name,omitempty"`
	Tool         string         `json:"tool,omitempty"`
	Arguments    map[string]any `json:"arguments,omitempty"`
	Write        bool           `json:"write,omitempty"`
	ExpiresAt    string         `json:"expires_at,omitempty"`
	Reason       string         `json:"reason,omitempty"`
}

type Session struct {
	TenantID string
	UserID   string
	DeptID   string
	DeviceID string
	Nonce    string
	Events   <-chan Event
	events   chan Event
}

type ShareRecord struct {
	TenantID    string
	OwnerUserID string
	OwnerDeptID string
	DeviceID    string
	HostedName  string
	LocalName   string
	CallerScope string
	ExpiresAt   time.Time
	Status      string
	Tools       []ToolSpec
}

func errf(code string) error {
	return fmt.Errorf("%s", code)
}
