package authz

import "strings"

// Rule is one published access rule from the snapshot.
type Rule struct {
	ID               string   `json:"id"`
	TenantID         string   `json:"tenantId"`
	SubjectKind      string   `json:"subjectKind"`
	SubjectValue     string   `json:"subjectValue"`
	AgentChain       []string `json:"agentChain"`
	ResourceType     string   `json:"resourceType"`
	ResourceValue    string   `json:"resourceValue"`
	Effect           string   `json:"effect"`
	Priority         int      `json:"priority"`
	AllowSelfApprove bool     `json:"allowSelfApprove"`
}

// Input is one evaluation request. Assignment keys use the same spelling as
// resolveAssignmentKeysForUser.
type Input struct {
	TenantID       string   `json:"tenantId"`
	AssignmentKeys []string `json:"assignmentKeys"`
	AgentChain     []string `json:"agentChain"`
	ResourceType   string   `json:"resourceType"`
	ResourceValue  string   `json:"resourceValue"`
	Rules          []Rule   `json:"rules"`
}

// Decision is the outcome of Evaluate.
type Decision struct {
	Allowed   bool   `json:"allowed"`
	Reason    string `json:"reason"`
	HitRuleID string `json:"hitRuleId"`
	HitEffect string `json:"hitEffect"`
}

// Evaluate applies default-deny and deny-overrides-allow to published rules
// for one tenant. An empty published set leaves the request open (legacy).
func Evaluate(in Input) Decision {
	tenantRules := tenantPublished(in.TenantID, in.Rules)
	if len(tenantRules) == 0 {
		return Decision{Allowed: true, Reason: "legacy_open"}
	}
	var denyHit, approvalHit, allowHit *Rule
	for i := range tenantRules {
		rule := tenantRules[i]
		if !ruleMatches(rule, in) {
			continue
		}
		switch rule.Effect {
		case "deny":
			if betterHit(denyHit, rule) {
				copied := rule
				denyHit = &copied
			}
		case "require_approval":
			if betterHit(approvalHit, rule) {
				copied := rule
				approvalHit = &copied
			}
		case "allow":
			if betterHit(allowHit, rule) {
				copied := rule
				allowHit = &copied
			}
		}
	}
	if denyHit != nil {
		return Decision{Allowed: false, Reason: "deny", HitRuleID: denyHit.ID, HitEffect: "deny"}
	}
	if approvalHit != nil {
		return Decision{Allowed: false, Reason: "require_approval", HitRuleID: approvalHit.ID, HitEffect: "require_approval"}
	}
	if allowHit != nil {
		return Decision{Allowed: true, Reason: "allow", HitRuleID: allowHit.ID, HitEffect: "allow"}
	}
	return Decision{Allowed: false, Reason: "default_deny"}
}

func tenantPublished(tenantID string, rules []Rule) []Rule {
	tenantID = strings.TrimSpace(tenantID)
	out := make([]Rule, 0, len(rules))
	for _, rule := range rules {
		if strings.TrimSpace(rule.TenantID) != tenantID {
			continue
		}
		out = append(out, rule)
	}
	return out
}

func ruleMatches(rule Rule, in Input) bool {
	if strings.TrimSpace(rule.ResourceType) != strings.TrimSpace(in.ResourceType) {
		return false
	}
	if strings.TrimSpace(rule.ResourceValue) != strings.TrimSpace(in.ResourceValue) {
		return false
	}
	if !subjectMatches(rule, in.AssignmentKeys) {
		return false
	}
	return chainMatches(rule.AgentChain, in.AgentChain)
}

func subjectMatches(rule Rule, keys []string) bool {
	want := subjectKey(rule)
	if want == "" {
		return false
	}
	for _, key := range keys {
		if strings.TrimSpace(key) == want {
			return true
		}
	}
	return false
}

func subjectKey(rule Rule) string {
	kind := strings.TrimSpace(rule.SubjectKind)
	value := strings.TrimSpace(rule.SubjectValue)
	switch kind {
	case "all":
		return "all"
	case "user":
		return value
	case "dept":
		if value == "" {
			return ""
		}
		return "dept:" + value
	case "group":
		if value == "" {
			return ""
		}
		return "group:" + value
	default:
		return ""
	}
}

func chainMatches(required, actual []string) bool {
	if len(required) == 0 {
		return true
	}
	if len(required) != len(actual) {
		return false
	}
	for i := range required {
		if strings.TrimSpace(required[i]) != strings.TrimSpace(actual[i]) {
			return false
		}
	}
	return true
}

func betterHit(current *Rule, candidate Rule) bool {
	if current == nil {
		return true
	}
	if candidate.Priority != current.Priority {
		return candidate.Priority > current.Priority
	}
	return candidate.ID < current.ID
}
