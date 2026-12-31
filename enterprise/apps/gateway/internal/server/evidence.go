package server

import (
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/audit"
)

func (s *Server) ensureTaskID(id *requestIdentity) {
	if id == nil {
		return
	}
	if id.SessionVerified && strings.TrimSpace(id.SessionID) != "" {
		id.TaskID = strings.TrimSpace(id.SessionID)
		id.RuleVersion = s.ruleVersion()
		return
	}
	if id.ConsumerEnforced && strings.TrimSpace(id.SessionID) != "" {
		id.TaskID = strings.TrimSpace(id.SessionID)
		id.RuleVersion = s.ruleVersion()
		return
	}
	if strings.TrimSpace(id.TaskID) != "" {
		id.RuleVersion = s.ruleVersion()
		return
	}
	id.TaskID = audit.NewTaskID()
	id.RuleVersion = s.ruleVersion()
}

func (s *Server) ruleVersion() string {
	if s == nil || s.accessLoader == nil {
		return ""
	}
	return s.accessLoader.Version()
}

func (s *Server) stampAuditEvent(ev *audit.Event) {
	if ev == nil {
		return
	}
	parent := ""
	if strings.TrimSpace(ev.TaskID) != "" && s != nil {
		s.taskCallsMu.Lock()
		if s.taskLastCall == nil {
			s.taskLastCall = map[string]string{}
		}
		parent = s.taskLastCall[ev.TaskID]
		s.taskCallsMu.Unlock()
	}
	audit.StampCall(ev, ev.TaskID, parent, s.ruleVersion(), ev.DecisionVersion)
	if strings.TrimSpace(ev.TaskID) != "" && strings.TrimSpace(ev.CallID) != "" && s != nil {
		s.taskCallsMu.Lock()
		if s.taskLastCall == nil {
			s.taskLastCall = map[string]string{}
		}
		s.taskLastCall[ev.TaskID] = ev.CallID
		s.taskCallsMu.Unlock()
	}
}

func (s *Server) attachTask(id requestIdentity, ev audit.Event) audit.Event {
	s.ensureTaskID(&id)
	if strings.TrimSpace(ev.TaskID) == "" {
		ev.TaskID = id.TaskID
	}
	if strings.TrimSpace(ev.SessionID) == "" {
		ev.SessionID = id.SessionID
	}
	return ev
}
