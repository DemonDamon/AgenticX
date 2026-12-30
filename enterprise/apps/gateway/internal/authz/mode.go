package authz

import (
	"os"
	"strings"
)

// Mode is the rollout switch for access rules.
type Mode string

const (
	ModeOff     Mode = "off"
	ModeObserve Mode = "observe"
	ModeEnforce Mode = "enforce"
)

// ModeFromEnv reads GATEWAY_ACCESS_RULES_MODE. Unknown or empty values observe.
func ModeFromEnv() Mode {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_ACCESS_RULES_MODE"))) {
	case string(ModeOff):
		return ModeOff
	case string(ModeEnforce):
		return ModeEnforce
	default:
		return ModeObserve
	}
}
