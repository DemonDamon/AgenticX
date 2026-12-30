package server

import (
	"encoding/json"
	"os"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/virtualmodel"
	policyengine "github.com/agenticx/enterprise/policy-engine"
)

func classificationRank(level string) int {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "":
		return 0
	case "public":
		return 1
	case "internal":
		return 2
	default:
		if strings.TrimSpace(level) == "" {
			return 0
		}
		return 3
	}
}

func higherClassification(a, b string) string {
	if classificationRank(b) > classificationRank(a) {
		return strings.ToLower(strings.TrimSpace(b))
	}
	return strings.ToLower(strings.TrimSpace(a))
}

func (s *Server) requestClassification(hits []policyengine.HitEvent) string {
	level := ""
	for _, hit := range hits {
		if strings.EqualFold(strings.TrimSpace(hit.PIIType), "id-card") {
			level = higherClassification(level, "confidential")
		}
		if s != nil && s.ruleClassifications != nil {
			if marked := strings.TrimSpace(s.ruleClassifications[hit.RuleID]); marked != "" {
				level = higherClassification(level, marked)
			}
		}
		if cat := strings.ToLower(strings.TrimSpace(hit.Category)); cat == "confidential" || cat == "internal" || cat == "public" {
			level = higherClassification(level, cat)
		}
	}
	return level
}

func (s *Server) raiseSessionClassification(identity requestIdentity, reqSession string, current string, idleSeconds int) string {
	if s == nil || s.virtualSticky == nil {
		return current
	}
	key := virtualmodel.StickyKey(identity.TenantID, credentialSubject(identity), reqSession)
	if key == "" {
		return current
	}
	key += "|cls"
	now := time.Now()
	if held, ok := s.virtualSticky.Get(key, now); ok {
		current = higherClassification(current, held)
	}
	if classificationRank(current) > 1 {
		idle := time.Duration(idleSeconds) * time.Second
		if idleSeconds < 1 {
			idle = 3600 * time.Second
		}
		s.virtualSticky.Set(key, current, idle, now)
	}
	return current
}

func loadRuleClassifications(snapshotPath string) map[string]string {
	out := map[string]string{}
	raw, err := os.ReadFile(strings.TrimSpace(snapshotPath))
	if err != nil || len(raw) == 0 {
		return out
	}
	var parsed policySnapshotStoreFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return out
	}
	for _, tenant := range parsed.Tenants {
		for _, pack := range tenant.Packs {
			for _, rule := range pack.Rules {
				id := strings.TrimSpace(rule.Code)
				if id == "" {
					id = strings.TrimSpace(rule.ID)
				}
				if id == "" || rule.Payload == nil {
					continue
				}
				if value, ok := rule.Payload["classification"].(string); ok && strings.TrimSpace(value) != "" {
					out[id] = strings.ToLower(strings.TrimSpace(value))
				}
			}
		}
	}
	return out
}
