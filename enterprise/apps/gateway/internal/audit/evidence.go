package audit

import (
	"crypto/rand"
	"encoding/hex"
	"strings"
	"sync"
)

var lastCallByTask sync.Map

// NewCallID returns a server-generated call identifier.
func NewCallID() string {
	return "call_" + randomHex(16)
}

// NewTaskID returns a server-generated task identifier.
func NewTaskID() string {
	return "task_" + randomHex(16)
}

func randomHex(n int) string {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return hex.EncodeToString([]byte("fallback-call-id!!"))[:n*2]
	}
	return hex.EncodeToString(buf)
}

// StampCall fills call identifiers when empty.
func StampCall(ev *Event, taskID, parentCallID, ruleVersion, decisionVersion string) {
	if ev == nil {
		return
	}
	if strings.TrimSpace(ev.TaskID) == "" {
		ev.TaskID = strings.TrimSpace(taskID)
	}
	if strings.TrimSpace(ev.CallID) == "" {
		ev.CallID = NewCallID()
	}
	if strings.TrimSpace(ev.ParentCallID) == "" {
		ev.ParentCallID = strings.TrimSpace(parentCallID)
	}
	if strings.TrimSpace(ev.ParentCallID) == "" && strings.TrimSpace(ev.TaskID) != "" {
		if prev, ok := lastCallByTask.Load(ev.TaskID); ok {
			ev.ParentCallID, _ = prev.(string)
		}
	}
	if strings.TrimSpace(ev.TaskID) != "" && strings.TrimSpace(ev.CallID) != "" {
		lastCallByTask.Store(ev.TaskID, ev.CallID)
	}
	if strings.TrimSpace(ev.RuleVersion) == "" {
		ev.RuleVersion = strings.TrimSpace(ruleVersion)
	}
	if strings.TrimSpace(ev.DecisionVersion) == "" {
		ev.DecisionVersion = strings.TrimSpace(decisionVersion)
	}
}
