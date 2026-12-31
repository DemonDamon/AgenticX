package server

import (
	"time"

	"github.com/agenticx/enterprise/gateway/internal/metering"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/taskclass"
)

func (s *Server) meterTaskClassify(req openai.ChatCompletionRequest, result taskclass.Result) {
	if s == nil || s.metering == nil {
		return
	}
	_ = result
	tokens := estimateTextTokens(joinMessages(req.Messages))
	s.metering.ReportAsync(metering.UsageRecord{
		ID:           makeID("usage"),
		TenantID:     "",
		Model:        "taskclass",
		Route:        "taskclass",
		TimeBucket:   time.Now().UTC(),
		InputTokens:  tokens,
		OutputTokens: 8,
		TotalTokens:  tokens + 8,
		UsageSource:  "taskclass",
	})
}
