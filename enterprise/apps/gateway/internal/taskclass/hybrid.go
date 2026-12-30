package taskclass

import "github.com/agenticx/enterprise/gateway/internal/openai"

// HybridClassifier runs local rules first and calls the optional small model
// only when rule confidence is below Threshold.
type HybridClassifier struct {
	Rules     Classifier
	HTTP      *HTTPClassifier
	Threshold float64
}

func (h HybridClassifier) Classify(req openai.ChatCompletionRequest) Result {
	rules := h.Rules
	if rules == nil {
		rules = RulesClassifier{}
	}
	base := rules.Classify(req)
	if h.HTTP == nil || !h.HTTP.cfg.Enabled() {
		return base
	}
	threshold := h.Threshold
	if threshold <= 0 {
		threshold = defaultThreshold
	}
	if base.Confidence >= threshold {
		return base
	}
	got, err := h.HTTP.classify(req)
	if err != nil {
		return base
	}
	return got
}

// NewFromEnv returns a hybrid classifier when endpoint, key, and model are all
// set. Otherwise it returns the local rules classifier and never sends HTTP.
func NewFromEnv() Classifier {
	cfg := configFromEnv()
	if !cfg.Enabled() {
		return RulesClassifier{}
	}
	return HybridClassifier{
		Rules:     RulesClassifier{},
		HTTP:      NewHTTPClassifier(cfg),
		Threshold: defaultThreshold,
	}
}
