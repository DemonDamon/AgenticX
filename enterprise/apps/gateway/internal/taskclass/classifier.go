package taskclass

import "github.com/agenticx/enterprise/gateway/internal/openai"

// Classifier labels one chat completion request.
type Classifier interface {
	Classify(req openai.ChatCompletionRequest) Result
}
