package taskclass

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/openai"
)

const (
	envEndpoint       = "GATEWAY_TASKCLASS_ENDPOINT"
	envClassifierAuth = "GATEWAY_TASKCLASS_API_KEY"
	envModel          = "GATEWAY_TASKCLASS_MODEL"
	envTimeoutMS      = "GATEWAY_TASKCLASS_TIMEOUT_MS"

	defaultHTTPTimeout = 800 * time.Millisecond
	defaultThreshold   = 0.60
	maxPromptRunes     = 4000
)

// HTTPConfig is the optional small-model endpoint. All three of Endpoint,
// APIKey, and Model must be non-empty before any request is sent.
type HTTPConfig struct {
	Endpoint string
	APIKey   string
	Model    string
	Timeout  time.Duration
	Client   *http.Client
}

func (c HTTPConfig) Enabled() bool {
	return strings.TrimSpace(c.Endpoint) != "" &&
		strings.TrimSpace(c.APIKey) != "" &&
		strings.TrimSpace(c.Model) != ""
}

func configFromEnv() HTTPConfig {
	timeout := defaultHTTPTimeout
	if raw := strings.TrimSpace(os.Getenv(envTimeoutMS)); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms > 0 {
			timeout = time.Duration(ms) * time.Millisecond
		}
	}
	return HTTPConfig{
		Endpoint: strings.TrimSpace(os.Getenv(envEndpoint)),
		APIKey:   strings.TrimSpace(os.Getenv(envClassifierAuth)),
		Model:    strings.TrimSpace(os.Getenv(envModel)),
		Timeout:  timeout,
	}
}

// HTTPClassifier calls a chat-completions compatible endpoint.
type HTTPClassifier struct {
	cfg HTTPConfig
}

func NewHTTPClassifier(cfg HTTPConfig) *HTTPClassifier {
	if cfg.Timeout <= 0 {
		cfg.Timeout = defaultHTTPTimeout
	}
	if cfg.Client == nil {
		cfg.Client = &http.Client{Timeout: cfg.Timeout}
	}
	return &HTTPClassifier{cfg: cfg}
}

func (c *HTTPClassifier) Classify(req openai.ChatCompletionRequest) Result {
	got, err := c.classify(req)
	if err != nil {
		return Result{
			Category:   CategoryOther,
			Complexity: ComplexitySimple,
			Confidence: 0,
			Source:     SourceRule,
		}
	}
	return got
}

func (c *HTTPClassifier) classify(req openai.ChatCompletionRequest) (Result, error) {
	if c == nil || !c.cfg.Enabled() {
		return Result{}, fmt.Errorf("taskclass http classifier is not configured")
	}
	payload := map[string]any{
		"model":       c.cfg.Model,
		"temperature": 0,
		"messages": []map[string]string{
			{
				"role":    "system",
				"content": `Classify the user request. Reply with JSON only: {"category":"coding|data|chat|writing|other","complexity":"simple|complex","confidence":0.0}`,
			},
			{
				"role":    "user",
				"content": truncateRunes(extractFeatures(req).text, maxPromptRunes),
			},
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return Result{}, err
	}

	httpReq, err := http.NewRequest(http.MethodPost, completionsURL(c.cfg.Endpoint), bytes.NewReader(body))
	if err != nil {
		return Result{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	httpReq.Header.Set("X-Agx-Task-Classify", "1")

	client := c.cfg.Client
	if client == nil {
		client = &http.Client{Timeout: c.cfg.Timeout}
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return Result{}, err
	}
	defer resp.Body.Close()
	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return Result{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return Result{}, fmt.Errorf("taskclass http status %d", resp.StatusCode)
	}
	return parseModelResult(respBody)
}

func completionsURL(endpoint string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if strings.HasSuffix(trimmed, "/chat/completions") {
		return trimmed
	}
	return trimmed + "/chat/completions"
}

type chatCompletionEnvelope struct {
	Choices []struct {
		Message struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	} `json:"choices"`
}

type modelLabel struct {
	Category   Category   `json:"category"`
	Complexity Complexity `json:"complexity"`
	Confidence float64    `json:"confidence"`
}

func parseModelResult(raw []byte) (Result, error) {
	var envelope chatCompletionEnvelope
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return Result{}, err
	}
	if len(envelope.Choices) == 0 {
		return Result{}, fmt.Errorf("taskclass http response has no choices")
	}
	text := normalizeModelJSON(openai.ContentText(envelope.Choices[0].Message.Content))
	var label modelLabel
	if err := json.Unmarshal([]byte(text), &label); err != nil {
		return Result{}, err
	}
	if !validCategory(label.Category) || !validComplexity(label.Complexity) {
		return Result{}, fmt.Errorf("taskclass http response has invalid labels")
	}
	return Result{
		Category:   label.Category,
		Complexity: label.Complexity,
		Confidence: clampConfidence(label.Confidence),
		Source:     SourceModel,
	}, nil
}
