// Package modelaccess decides whether a PAT may call a requested model.
//
// The allowed list comes from api_tokens.allowed_models. A nil or empty
// list means unrestricted, preserving behavior for tokens issued before
// the column existed.
package modelaccess

import (
	"os"
	"strings"
)

// Mode is the enforcement mode for model access checks.
type Mode string

const (
	ModeOff     Mode = "off"
	ModeObserve Mode = "observe"
	ModeEnforce Mode = "enforce"
	defaultMode      = ModeObserve
)

// ModeFromEnv reads GATEWAY_MODEL_ACCESS_MODE. Unknown values fall back to
// observe so a typo never silently disables or unexpectedly enforces.
func ModeFromEnv() Mode {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_MODEL_ACCESS_MODE"))) {
	case string(ModeEnforce):
		return ModeEnforce
	case string(ModeOff):
		return ModeOff
	default:
		return defaultMode
	}
}

// Allowed reports whether requested is permitted by the allowed list.
// Matching is case-sensitive: a full-name match wins, and a match on the
// segment after the last "/" on either side also counts, so a bare model
// name matches a provider/model entry and vice versa.
func Allowed(allowed []string, requested string) bool {
	if len(allowed) == 0 {
		return true
	}
	req := strings.TrimSpace(requested)
	if req == "" {
		return false
	}
	for _, entry := range allowed {
		e := strings.TrimSpace(entry)
		if e == "" {
			continue
		}
		if e == req || e == segment(req) || segment(e) == req {
			return true
		}
	}
	return false
}

func segment(s string) string {
	if i := strings.LastIndex(s, "/"); i >= 0 {
		return s[i+1:]
	}
	return s
}
