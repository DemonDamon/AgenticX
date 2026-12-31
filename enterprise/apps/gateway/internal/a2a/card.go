package a2a

import (
	"encoding/json"
	"strings"
)

// AgentRecord is the gateway view of one enterprise agent plus published endpoint.
type AgentRecord struct {
	ID              string
	TenantID        string
	Slug            string
	DisplayName     string
	Description     string
	SystemPrompt    string
	Status          string
	Lifecycle       string
	Origin          string
	LatestVersion   int
	CapabilityIDs   []string
	InternalURL     string
	ProtocolVersion string
	Interfaces      []Interface
	Metadata        map[string]any
}

// Interface is one published A2A interface.
type Interface struct {
	URL       string `json:"url"`
	Transport string `json:"transport"`
}

// Card is a public or extended agent card.
type Card map[string]any

var bannedCardNeedles = []string{
	"systemprompt", "system_prompt", "apikey", "api_key", "secret", "password",
	"authorization", "127.0.0.1", "localhost",
}

// BuildGatewayCard describes the gateway A2A entry.
func BuildGatewayCard(base string) Card {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	return Card{
		"name":        "Enterprise Agent Gateway",
		"description": "A2A 1.0 proxy for registered agents",
		"supportedInterfaces": []map[string]any{{
			"url":             base + "/a2a",
			"protocolBinding": "JSONRPC",
			"protocolVersion": "1.0",
		}},
		"version": "1.0.0",
		"capabilities": map[string]any{
			"streaming":         true,
			"pushNotifications": false,
			"extendedAgentCard": true,
		},
		"securitySchemes": map[string]any{
			"pat": map[string]any{
				"httpAuthSecurityScheme": map[string]any{"scheme": "Bearer"},
			},
		},
		"security":           []map[string]any{{"pat": []string{}}},
		"defaultInputModes":  []string{"text/plain"},
		"defaultOutputModes": []string{"text/plain"},
		"skills":             []map[string]any{},
	}
}

// BuildPublicCard builds a sanitized per-agent card that points at the gateway.
func BuildPublicCard(base string, agent AgentRecord) Card {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	desc := strings.TrimSpace(agent.Description)
	if desc == "" {
		desc = agent.DisplayName
	}
	version := "1"
	if agent.LatestVersion > 0 {
		version = itoa(agent.LatestVersion)
	}
	return Card{
		"name":        agent.DisplayName,
		"description": desc,
		"supportedInterfaces": []map[string]any{{
			"url":             base + "/a2a/" + agent.Slug,
			"protocolBinding": "JSONRPC",
			"protocolVersion": "1.0",
		}},
		"version": version,
		"capabilities": map[string]any{
			"streaming":         true,
			"pushNotifications": false,
			"extendedAgentCard": true,
		},
		"securitySchemes": map[string]any{
			"pat": map[string]any{
				"httpAuthSecurityScheme": map[string]any{"scheme": "Bearer"},
			},
		},
		"security":           []map[string]any{{"pat": []string{}}},
		"defaultInputModes":  []string{"text/plain"},
		"defaultOutputModes": []string{"text/plain"},
		"skills":             skillsFromAgent(agent),
	}
}

// BuildExtendedCard adds the agent id. Secrets stay omitted.
func BuildExtendedCard(base string, agent AgentRecord) Card {
	card := BuildPublicCard(base, agent)
	card["metadata"] = map[string]any{"agentId": agent.ID}
	return SanitizeCard(card)
}

// SanitizeCard drops banned keys and string values.
func SanitizeCard(card Card) Card {
	raw, err := json.Marshal(card)
	if err != nil {
		return Card{}
	}
	var parsed any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return Card{}
	}
	cleaned := sanitizeValue(parsed)
	out, _ := cleaned.(map[string]any)
	if out == nil {
		return Card{}
	}
	return Card(out)
}

func skillsFromAgent(agent AgentRecord) []map[string]any {
	var skills []map[string]any
	for _, capID := range agent.CapabilityIDs {
		capID = strings.TrimSpace(capID)
		if !strings.HasPrefix(capID, "skill:") {
			continue
		}
		name := strings.TrimPrefix(capID, "skill:")
		if name == "" {
			continue
		}
		skills = append(skills, map[string]any{
			"id": name, "name": name, "description": name, "tags": []string{},
		})
	}
	if len(skills) == 0 {
		skills = append(skills, map[string]any{
			"id": "chat", "name": "chat", "description": agent.DisplayName, "tags": []string{},
		})
	}
	return skills
}

func sanitizeValue(v any) any {
	switch typed := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(typed))
		for key, val := range typed {
			if bannedKey(key) {
				continue
			}
			cleaned := sanitizeValue(val)
			if s, ok := cleaned.(string); ok && bannedText(s) {
				continue
			}
			out[key] = cleaned
		}
		return out
	case []any:
		out := make([]any, 0, len(typed))
		for _, item := range typed {
			out = append(out, sanitizeValue(item))
		}
		return out
	case string:
		if bannedText(typed) {
			return ""
		}
		return typed
	default:
		return v
	}
}

func bannedKey(key string) bool {
	lower := strings.ToLower(strings.ReplaceAll(key, "-", ""))
	for _, needle := range bannedCardNeedles {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func bannedText(text string) bool {
	lower := strings.ToLower(text)
	for _, needle := range []string{"127.0.0.1", "localhost", "system_prompt_secret"} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
