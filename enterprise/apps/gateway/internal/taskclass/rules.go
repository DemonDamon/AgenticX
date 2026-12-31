package taskclass

import (
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/openai"
)

var (
	codingKeywords = []string{
		"func ", "def ", "class ", "import ", "package ", "console.log",
		"stack trace", "null pointer", "compile", "refactor", "unit test",
		"syntax error", "exception", "pull request",
		"编译", "重构", "报错", "堆栈", "空指针", "单元测试", "函数", "代码审查", "调试", "这段代码",
	}
	dataKeywords = []string{
		"select ", "insert ", "update ", "delete from", "join ", "group by",
		"order by", "sql", "csv", "dataframe", "pivot", "aggregate", "dataset",
		"查询", "统计", "聚合", "报表", "数据集", "数据表", "字段", "去重", "透视", "同比", "环比",
	}
	writingKeywords = []string{
		"rewrite", "polish", "proofread", "translate", "summarize",
		"draft an email", "blog post", "paraphrase",
		"润色", "改写", "翻译", "摘要", "写一封", "邮件", "公文", "扩写", "缩写", "文案",
	}
	chatKeywords = []string{
		"hello", "hi", "how are you", "thanks", "good morning", "what's up",
		"你好", "在吗", "谢谢", "早上好", "聊聊", "今天天气",
	}
	complexHints = []string{
		"step by step", "分步", "架构", "多表", "迁移方案",
	}
)

// RulesClassifier is the default local, deterministic classifier.
type RulesClassifier struct{}

func (RulesClassifier) Classify(req openai.ChatCompletionRequest) Result {
	feat := extractFeatures(req)
	category, confidence := classifyCategory(feat)
	return Result{
		Category:   category,
		Complexity: classifyComplexity(feat),
		Confidence: clampConfidence(confidence),
		Source:     SourceRule,
	}
}

func classifyCategory(feat features) (Category, float64) {
	if feat.hasCodeFence {
		return CategoryCoding, 0.92
	}

	codingHits := countKeywordHits(feat.lower, feat.text, codingKeywords)
	dataHits := countKeywordHits(feat.lower, feat.text, dataKeywords)
	writingHits := countKeywordHits(feat.lower, feat.text, writingKeywords)
	chatHits := countKeywordHits(feat.lower, feat.text, chatKeywords)

	if feat.hasTools && dataHits == 0 && writingHits == 0 {
		return CategoryCoding, 0.88
	}

	type scored struct {
		category Category
		hits     int
	}
	ranked := []scored{
		{CategoryCoding, codingHits},
		{CategoryData, dataHits},
		{CategoryWriting, writingHits},
		{CategoryChat, chatHits},
	}
	best := ranked[0]
	second := 0
	tied := false
	for i := 1; i < len(ranked); i++ {
		if ranked[i].hits > best.hits {
			second = best.hits
			best = ranked[i]
			tied = false
			continue
		}
		if ranked[i].hits == best.hits && ranked[i].hits > 0 {
			tied = true
		}
		if ranked[i].hits > second && ranked[i].category != best.category {
			second = ranked[i].hits
		}
	}

	if best.hits == 0 {
		return CategoryOther, 0.40
	}
	if tied || best.hits-second < 1 {
		return best.category, 0.50
	}
	if best.category == CategoryChat {
		return CategoryChat, 0.80
	}
	return best.category, 0.84
}

func classifyComplexity(feat features) Complexity {
	if feat.runes >= 1200 || feat.userTurns >= 4 || feat.hasTools || feat.codeFenceLines >= 15 {
		return ComplexityComplex
	}
	if countKeywordHits(feat.lower, feat.text, complexHints) > 0 {
		return ComplexityComplex
	}
	return ComplexitySimple
}

func truncateRunes(text string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit])
}

func normalizeModelJSON(raw string) string {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "```") {
		text = strings.TrimPrefix(text, "```json")
		text = strings.TrimPrefix(text, "```JSON")
		text = strings.TrimPrefix(text, "```")
		if idx := strings.LastIndex(text, "```"); idx >= 0 {
			text = text[:idx]
		}
	}
	return strings.TrimSpace(text)
}
