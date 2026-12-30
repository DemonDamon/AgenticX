package taskclass

import (
	"strings"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/openai"
)

func userReq(text string) openai.ChatCompletionRequest {
	return openai.ChatCompletionRequest{
		Model: "demo",
		Messages: []openai.ChatMessage{
			{Role: "user", Content: openai.NewStringContent(text)},
		},
	}
}

func TestResultFieldsFromRules(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq("hello"))
	switch got.Category {
	case CategoryCoding, CategoryData, CategoryChat, CategoryWriting, CategoryOther:
	default:
		t.Fatalf("category = %q, want one of the five labels", got.Category)
	}
	switch got.Complexity {
	case ComplexitySimple, ComplexityComplex:
	default:
		t.Fatalf("complexity = %q, want simple or complex", got.Complexity)
	}
	if got.Confidence < 0 || got.Confidence > 1 {
		t.Fatalf("confidence = %v, want [0,1]", got.Confidence)
	}
	if got.Source != SourceRule {
		t.Fatalf("source = %q, want %q", got.Source, SourceRule)
	}
}

func TestRulesCodingFence(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq("Please inspect this snippet:\n```go\nfmt.Println(1)\n```"))
	if got.Category != CategoryCoding {
		t.Fatalf("category = %q, want coding", got.Category)
	}
	if got.Confidence < 0.90 {
		t.Fatalf("confidence = %v, want >= 0.90", got.Confidence)
	}
	if got.Source != SourceRule {
		t.Fatalf("source = %q, want rule", got.Source)
	}
}

func TestRulesDataSQL(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq("SELECT id, name FROM users WHERE active = 1"))
	if got.Category != CategoryData {
		t.Fatalf("category = %q, want data", got.Category)
	}
}

func TestRulesWritingKeywords(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq("请润色下面这段文案"))
	if got.Category != CategoryWriting {
		t.Fatalf("category = %q, want writing", got.Category)
	}
}

func TestRulesChatGreeting(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq("你好"))
	if got.Category != CategoryChat {
		t.Fatalf("category = %q, want chat", got.Category)
	}
}

func TestRulesOtherUnmatched(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq("帮我订一张明天去上海的票"))
	if got.Category != CategoryOther {
		t.Fatalf("category = %q, want other", got.Category)
	}
}

func TestRulesToolsLeanCoding(t *testing.T) {
	req := userReq("continue")
	req.Tools = []openai.Tool{{
		Type: "function",
		Function: &openai.ToolFunction{
			Name:        "apply_patch",
			Description: "edit a source file",
		},
	}}
	got := RulesClassifier{}.Classify(req)
	if got.Category != CategoryCoding {
		t.Fatalf("category = %q, want coding", got.Category)
	}
}

func TestRulesSimpleShort(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq("你好"))
	if got.Complexity != ComplexitySimple {
		t.Fatalf("complexity = %q, want simple", got.Complexity)
	}
}

func TestRulesComplexLong(t *testing.T) {
	got := RulesClassifier{}.Classify(userReq(strings.Repeat("背景说明。", 400)))
	if got.Complexity != ComplexityComplex {
		t.Fatalf("complexity = %q, want complex", got.Complexity)
	}
}

func TestRulesClassifierIgnoresEnv(t *testing.T) {
	req := userReq("请润色下面这段文案")
	before := RulesClassifier{}.Classify(req)
	t.Setenv("GATEWAY_TASKCLASS_ENDPOINT", "http://127.0.0.1:9")
	t.Setenv("GATEWAY_TASKCLASS_API_KEY", "dummy-key")
	t.Setenv("GATEWAY_TASKCLASS_MODEL", "dummy-model")
	after := RulesClassifier{}.Classify(req)
	if before != after {
		t.Fatalf("rules result changed after env set: before=%+v after=%+v", before, after)
	}
}
