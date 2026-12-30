package taskclass

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/agenticx/enterprise/gateway/internal/openai"
)

type features struct {
	text           string
	lower          string
	runes          int
	userTurns      int
	hasTools       bool
	hasCodeFence   bool
	codeFenceLines int
}

func extractFeatures(req openai.ChatCompletionRequest) features {
	var b strings.Builder
	if system := strings.TrimSpace(req.System); system != "" {
		b.WriteString(system)
		b.WriteByte('\n')
	}
	userTurns := 0
	for _, msg := range req.Messages {
		if strings.EqualFold(strings.TrimSpace(msg.Role), "user") {
			userTurns++
		}
		if text := openai.ContentText(msg.Content); text != "" {
			b.WriteString(text)
			b.WriteByte('\n')
		}
	}
	for _, tool := range req.Tools {
		if tool.Function == nil {
			continue
		}
		if name := strings.TrimSpace(tool.Function.Name); name != "" {
			b.WriteString(name)
			b.WriteByte(' ')
		}
		if desc := strings.TrimSpace(tool.Function.Description); desc != "" {
			b.WriteString(desc)
			b.WriteByte('\n')
		}
	}
	text := b.String()
	fence, fenceLines := detectCodeFence(text)
	return features{
		text:           text,
		lower:          strings.ToLower(text),
		runes:          utf8.RuneCountInString(text),
		userTurns:      userTurns,
		hasTools:       len(req.Tools) > 0,
		hasCodeFence:   fence,
		codeFenceLines: fenceLines,
	}
}

func detectCodeFence(text string) (bool, int) {
	if !strings.Contains(text, "```") && !strings.Contains(text, "~~~") {
		return false, 0
	}
	lines := strings.Split(text, "\n")
	inFence := false
	maxLines := 0
	cur := 0
	marker := ""
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !inFence {
			if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
				inFence = true
				cur = 0
				if strings.HasPrefix(trimmed, "```") {
					marker = "```"
				} else {
					marker = "~~~"
				}
			}
			continue
		}
		if strings.HasPrefix(trimmed, marker) {
			if cur > maxLines {
				maxLines = cur
			}
			inFence = false
			marker = ""
			continue
		}
		cur++
	}
	if inFence && cur > maxLines {
		maxLines = cur
	}
	return true, maxLines
}

func countKeywordHits(lower, original string, keywords []string) int {
	hits := 0
	for _, keyword := range keywords {
		if containsKeyword(lower, original, keyword) {
			hits++
		}
	}
	return hits
}

func containsKeyword(lower, original, keyword string) bool {
	key := strings.ToLower(strings.TrimSpace(keyword))
	if key == "" {
		return false
	}
	if isASCIIKeyword(key) {
		return containsASCIIWord(lower, key)
	}
	return strings.Contains(original, strings.TrimSpace(keyword)) || strings.Contains(lower, key)
}

func isASCIIKeyword(keyword string) bool {
	for _, r := range keyword {
		if r > unicode.MaxASCII {
			return false
		}
	}
	return true
}

func containsASCIIWord(lower, keyword string) bool {
	start := 0
	for {
		idx := strings.Index(lower[start:], keyword)
		if idx < 0 {
			return false
		}
		idx += start
		beforeOK := idx == 0 || !isASCIIWordChar(rune(lower[idx-1]))
		after := idx + len(keyword)
		afterOK := after >= len(lower) || !isASCIIWordChar(rune(lower[after]))
		if beforeOK && afterOK {
			return true
		}
		start = idx + 1
		if start >= len(lower) {
			return false
		}
	}
}

func isASCIIWordChar(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_'
}
