package mcphost

import (
	"encoding/json"
	"regexp"
	"sort"
	"strings"
)

// ToolsetRankItem is one candidate for deterministic keyword ranking.
type ToolsetRankItem struct {
	StableID    string
	Name        string
	Description string
	SearchHints []string
	ServerSlug  string
	InputSchema json.RawMessage
}

var slugNonAlnum = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)

func slugifyMCPSegment(raw string) string {
	text := strings.ToLower(strings.TrimSpace(raw))
	text = slugNonAlnum.ReplaceAllString(text, "_")
	for strings.Contains(text, "__") {
		text = strings.ReplaceAll(text, "__", "_")
	}
	text = strings.Trim(text, "_")
	if text == "" {
		return "x"
	}
	return text
}

func tokenizeToolQuery(query string) (required []string, free []string, selectName string, hasSelect bool) {
	q := strings.TrimSpace(query)
	if strings.HasPrefix(strings.ToLower(q), "select:") {
		return nil, nil, strings.TrimSpace(q[strings.Index(q, ":")+1:]), true
	}
	for _, tok := range strings.Fields(q) {
		if tok == "" {
			continue
		}
		if strings.HasPrefix(tok, "+") && len(tok) > 1 {
			required = append(required, strings.ToLower(tok[1:]))
			continue
		}
		free = append(free, strings.ToLower(tok))
	}
	return required, free, "", false
}

func rankHaystack(item ToolsetRankItem) (name, hints, desc string) {
	name = strings.ToLower(item.Name)
	hints = strings.ToLower(strings.Join(item.SearchHints, " "))
	desc = strings.ToLower(item.Description)
	return name, hints, desc
}

// RankToolsetItems ports the deterministic weighted ranking from the runtime
// tool search helper: exact name, select prefix, token hits, stable id tie-break.
func RankToolsetItems(query string, items []ToolsetRankItem, maxResults int) []ToolsetRankItem {
	if maxResults < 1 {
		maxResults = 5
	}
	if maxResults > 20 {
		maxResults = 20
	}
	required, free, selectName, hasSelect := tokenizeToolQuery(query)
	qRaw := strings.TrimSpace(query)
	qLower := strings.ToLower(qRaw)

	if hasSelect {
		for _, item := range items {
			if item.Name == selectName {
				return []ToolsetRankItem{item}
			}
		}
		free = []string{strings.ToLower(selectName)}
	}

	if !hasSelect && len(required) == 0 {
		for _, item := range items {
			if item.Name == qRaw {
				return []ToolsetRankItem{item}
			}
		}
	}

	preferServer := ""
	if strings.HasPrefix(qLower, "mcp__") {
		parts := strings.Split(qLower, "__")
		if len(parts) >= 2 && parts[1] != "" {
			preferServer = parts[1]
		}
	} else if len(free) > 0 && !strings.HasPrefix(free[0], "+") {
		for _, item := range items {
			if item.ServerSlug != "" && item.ServerSlug == free[0] {
				preferServer = free[0]
				break
			}
		}
	}

	type scored struct {
		score int
		id    string
		item  ToolsetRankItem
	}
	out := make([]scored, 0, len(items))
	for _, item := range items {
		name, hints, desc := rankHaystack(item)
		blob := name + " " + hints + " " + desc
		skip := false
		for _, tok := range required {
			if tok != "" && !strings.Contains(blob, tok) {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		score := 0
		if item.Name == qRaw {
			score += 10000
		}
		if preferServer != "" && item.ServerSlug == preferServer {
			score += 500
		}
		if preferServer != "" && strings.HasPrefix(strings.ToLower(item.Name), "mcp__"+preferServer+"__") {
			score += 400
		}
		for _, tok := range free {
			if tok == "" {
				continue
			}
			if strings.Contains(name, tok) || strings.HasPrefix(name, tok) || strings.Contains(name, "_"+tok) {
				score += 100
			} else if strings.Contains(hints, tok) {
				score += 40
			} else if strings.Contains(desc, tok) {
				score += 10
			}
		}
		for _, tok := range required {
			if tok == "" {
				continue
			}
			if strings.Contains(name, tok) {
				score += 80
			} else if strings.Contains(hints, tok) {
				score += 30
			} else if strings.Contains(desc, tok) {
				score += 8
			}
		}
		if score <= 0 && len(required) == 0 {
			continue
		}
		if score <= 0 && len(required) > 0 {
			score = 1
		}
		out = append(out, scored{score: score, id: item.StableID, item: item})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].score != out[j].score {
			return out[i].score > out[j].score
		}
		return out[i].id < out[j].id
	})
	if len(out) > maxResults {
		out = out[:maxResults]
	}
	ranked := make([]ToolsetRankItem, 0, len(out))
	for _, row := range out {
		ranked = append(ranked, row.item)
	}
	return ranked
}

// EstimateMCPToolListTokens matches the runtime helper: int(len(json)/3.5).
func EstimateMCPToolListTokens(tools []Tool) int {
	payload := make([]map[string]any, 0, len(tools))
	for _, tool := range tools {
		payload = append(payload, map[string]any{
			"name":        tool.Name,
			"description": tool.Description,
			"inputSchema": json.RawMessage(tool.InputSchema),
		})
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return 0
	}
	return int(float64(len(raw)) / 3.5)
}

func sourceJoinable(rec *ServerRecord) error {
	if rec == nil {
		return errString("mcp:server_not_found")
	}
	if rec.Status != "" && rec.Status != "active" {
		return errString("mcp:server_disabled")
	}
	if rec.BackendType == BackendToolset {
		return errString("mcp:toolset_source_invalid")
	}
	return nil
}

type errString string

func (e errString) Error() string { return string(e) }

func tagsIntersect(itemTags, want []string) bool {
	if len(want) == 0 {
		return false
	}
	have := map[string]struct{}{}
	for _, tag := range itemTags {
		tag = strings.TrimSpace(tag)
		if tag != "" {
			have[tag] = struct{}{}
		}
	}
	for _, tag := range want {
		if _, ok := have[strings.TrimSpace(tag)]; ok {
			return true
		}
	}
	return false
}

func normalizeReturnMode(mode string) string {
	switch strings.TrimSpace(mode) {
	case "full", "tag":
		return strings.TrimSpace(mode)
	default:
		return "search"
	}
}
