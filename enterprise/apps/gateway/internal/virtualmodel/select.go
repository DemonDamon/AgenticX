package virtualmodel

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"math/rand"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
	"github.com/agenticx/enterprise/gateway/internal/taskclass"
)

const (
	RuleWeight   = "weight"
	RulePriority = "priority"
	RuleCost     = "cost"
	RuleLatency  = "latency"
	RuleTask     = "task"

	SourceRule     = "rule"
	SourceSticky   = "sticky"
	SourceRetry    = "retry"
	SourceFallback = "fallback"

	ReasonModality         = "capability_modality"
	ReasonContext          = "capability_context"
	ReasonTools            = "capability_tools"
	ReasonThinking         = "capability_thinking"
	ReasonClassification   = "classification_denied"
	ReasonRegion           = "region_denied"

	defaultIdleSeconds = 3600
	minLatencySamples  = 5
	prefixMessageCount = 4
)

// ErrNoEligible is returned when capability filtering removes every target.
var ErrNoEligible = errors.New("no eligible model for required capabilities")

var defaultSessionHeaders = []string{
	"session-id",
	"session_id",
	"thread-id",
	"conversation_id",
	"x-session-id",
	"x-claude-code-session-id",
}

// LatencySample is the model-level rolling stats used by the latency rule.
type LatencySample struct {
	TTFTMs      float64
	PerCharMs   float64
	SuccessRate float64
	Samples     int
}

// Decision records how a virtual model was resolved.
type Decision struct {
	Order          []string `json:"order,omitempty"`
	Rule           string   `json:"route_rule"`
	CandidateCount int      `json:"candidate_count"`
	Filtered       []string `json:"filtered,omitempty"`
	Source         string   `json:"source"`
	SwitchCount    int      `json:"switch_count"`
	PointsEstimate int64    `json:"points_estimate"`
}

// SelectInput carries one request into the routing pipeline.
type SelectInput struct {
	TenantID       string
	VirtualName    string
	Subject        string
	SessionToken   string
	Request        openai.ChatCompletionRequest
	Meta           func(model string) (runtimeconfig.ProviderModel, bool)
	Available      func(model string) bool
	Sticky         StickyStore
	Latency        func(model string) LatencySample
	Classify       func(openai.ChatCompletionRequest) taskclass.Result
	Classification      string
	SrcRegion           string
	CrossBorderAction   string
	Now                 time.Time
	RNG                 *rand.Rand
}

// Select applies K-2 filtering and the virtual model's routing rule.
func Select(vm Model, in SelectInput) (Decision, error) {
	rule := NormalizeRule(vm.RouteRule)
	rng := in.RNG
	if rng == nil {
		rng = rand.New(rand.NewSource(1))
	}
	now := in.Now
	if now.IsZero() {
		now = time.Now()
	}

	cleaned := normalizeTargets(vm.Targets)
	filtered := make([]string, 0)
	remaining := make([]indexedTarget, 0, len(cleaned))
	for _, target := range cleaned {
		reason := capabilityReject(in.Request, target.Model, in.Meta)
		if reason != "" {
			filtered = append(filtered, reason)
			continue
		}
		remaining = append(remaining, target)
	}
	kept := make([]indexedTarget, 0, len(remaining))
	for _, target := range remaining {
		if reason := classificationReject(target.Model, in); reason != "" {
			filtered = append(filtered, reason)
			continue
		}
		if reason := regionReject(target.Model, in); reason != "" {
			filtered = append(filtered, reason)
			continue
		}
		kept = append(kept, target)
	}
	remaining = kept
	if len(remaining) == 0 {
		return Decision{Rule: rule, CandidateCount: 0, Filtered: uniqueReasons(filtered), Source: SourceRule}, ErrNoEligible
	}

	source := SourceRule
	order := applyRule(rule, remaining, in, rng)
	if vm.SessionSticky && in.Sticky != nil {
		key := StickyKey(in.TenantID, in.Subject, in.SessionToken)
		if key != "" {
			if held, ok := in.Sticky.Get(key, now); ok && containsModel(remaining, held) {
				order = moveFront(order, held)
				source = SourceSticky
			}
		}
	}
	if len(order) == 0 {
		return Decision{Rule: rule, CandidateCount: len(remaining), Filtered: uniqueReasons(filtered), Source: source}, ErrNoEligible
	}
	if vm.SessionSticky && in.Sticky != nil {
		key := StickyKey(in.TenantID, in.Subject, in.SessionToken)
		if key != "" {
			in.Sticky.Set(key, order[0], idleDuration(vm.SessionIdleSeconds), now)
		}
	}
	return Decision{
		Order:          order,
		Rule:           rule,
		CandidateCount: len(remaining),
		Filtered:       uniqueReasons(filtered),
		Source:         source,
		PointsEstimate: estimatePoints(order[0], in),
	}, nil
}

// NormalizeRule maps empty or unknown values to weight.
func NormalizeRule(rule string) string {
	switch strings.ToLower(strings.TrimSpace(rule)) {
	case RulePriority:
		return RulePriority
	case RuleCost:
		return RuleCost
	case RuleLatency:
		return RuleLatency
	case RuleTask:
		return RuleTask
	default:
		return RuleWeight
	}
}

func idleDuration(seconds int) time.Duration {
	if seconds < 1 || seconds > 86400 {
		seconds = defaultIdleSeconds
	}
	return time.Duration(seconds) * time.Second
}

func applyRule(rule string, remaining []indexedTarget, in SelectInput, rng *rand.Rand) []string {
	switch rule {
	case RulePriority:
		return orderByPriority(remaining)
	case RuleCost:
		return orderByCost(remaining, in)
	case RuleLatency:
		return orderByLatency(remaining, in, rng)
	case RuleTask:
		return orderByTask(remaining, in, rng)
	default:
		targets := make([]Target, 0, len(remaining))
		for _, item := range remaining {
			targets = append(targets, item.Target)
		}
		return Plan(targets, in.Available, rng)
	}
}

func orderByPriority(remaining []indexedTarget) []string {
	items := append([]indexedTarget(nil), remaining...)
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Priority != items[j].Priority {
			return items[i].Priority < items[j].Priority
		}
		return items[i].index < items[j].index
	})
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, item.Model)
	}
	return out
}

func orderByCost(remaining []indexedTarget, in SelectInput) []string {
	type scored struct {
		model string
		score float64
		index int
	}
	inputTokens, maxOut := requestCostUnits(in.Request)
	items := make([]scored, 0, len(remaining))
	for _, target := range remaining {
		mult := 1.0
		if in.Meta != nil {
			if meta, ok := in.Meta(target.Model); ok && meta.BillingMultiplier != nil {
				mult = *meta.BillingMultiplier
			} else if ok && meta.BillingMultiplier == nil {
				mult = math.Inf(1)
			}
		}
		items = append(items, scored{
			model: target.Model,
			score: float64(inputTokens+maxOut) * mult,
			index: target.index,
		})
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].score != items[j].score {
			return items[i].score < items[j].score
		}
		return items[i].index < items[j].index
	})
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, item.model)
	}
	return out
}

func orderByLatency(remaining []indexedTarget, in SelectInput, rng *rand.Rand) []string {
	insufficient := in.Latency == nil
	if !insufficient {
		for _, target := range remaining {
			if in.Latency(target.Model).Samples < minLatencySamples {
				insufficient = true
				break
			}
		}
	}
	if insufficient {
		return evenOrder(remaining, rng)
	}
	type scored struct {
		model string
		score float64
		index int
	}
	_, maxOut := requestCostUnits(in.Request)
	chars := maxOut
	if chars <= 0 {
		chars = 1
	}
	items := make([]scored, 0, len(remaining))
	for _, target := range remaining {
		sample := in.Latency(target.Model)
		rate := sample.SuccessRate
		if rate <= 0 {
			rate = 0.01
		}
		score := (sample.TTFTMs + sample.PerCharMs*float64(chars)) / rate
		items = append(items, scored{model: target.Model, score: score, index: target.index})
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].score != items[j].score {
			return items[i].score < items[j].score
		}
		return items[i].index < items[j].index
	})
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, item.model)
	}
	return out
}

func orderByTask(remaining []indexedTarget, in SelectInput, rng *rand.Rand) []string {
	category := ""
	if in.Classify != nil {
		category = string(in.Classify(in.Request).Category)
	}
	matched := make([]indexedTarget, 0, len(remaining))
	if category != "" {
		for _, target := range remaining {
			if sceneContains(target.Scenes, category) {
				matched = append(matched, target)
			}
		}
	}
	if len(matched) == 0 {
		return evenOrder(remaining, rng)
	}
	return evenOrder(matched, rng)
}

func evenOrder(remaining []indexedTarget, rng *rand.Rand) []string {
	items := append([]indexedTarget(nil), remaining...)
	if len(items) == 0 {
		return nil
	}
	pick := 0
	if rng != nil && len(items) > 1 {
		pick = rng.Intn(len(items))
	}
	out := []string{items[pick].Model}
	for i, item := range items {
		if i == pick {
			continue
		}
		out = append(out, item.Model)
	}
	return out
}

func classificationRank(level string) int {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "", "public":
		if strings.TrimSpace(level) == "" {
			return 0
		}
		return 1
	case "internal":
		return 2
	default:
		return 3
	}
}

func classificationReject(model string, in SelectInput) string {
	need := classificationRank(in.Classification)
	if need <= 1 {
		return ""
	}
	if in.Meta == nil {
		return ReasonClassification
	}
	meta, ok := in.Meta(model)
	if !ok || len(meta.AllowedClassifications) == 0 {
		return ReasonClassification
	}
	for _, allowed := range meta.AllowedClassifications {
		if classificationRank(allowed) >= need {
			return ""
		}
	}
	return ReasonClassification
}

func regionReject(model string, in SelectInput) string {
	if strings.ToLower(strings.TrimSpace(in.CrossBorderAction)) != "block" {
		return ""
	}
	src := strings.ToLower(strings.TrimSpace(in.SrcRegion))
	if src == "" || in.Meta == nil {
		return ""
	}
	meta, ok := in.Meta(model)
	if !ok {
		return ""
	}
	dst := strings.ToLower(strings.TrimSpace(meta.Region))
	if dst == "" || dst == src {
		return ""
	}
	return ReasonRegion
}

func filterClassification(remaining []indexedTarget, in SelectInput) []indexedTarget {
	out := make([]indexedTarget, 0, len(remaining))
	for _, target := range remaining {
		if classificationReject(target.Model, in) != "" {
			continue
		}
		out = append(out, target)
	}
	return out
}

func capabilityReject(req openai.ChatCompletionRequest, model string, metaFn func(string) (runtimeconfig.ProviderModel, bool)) string {
	if metaFn == nil {
		return ""
	}
	meta, ok := metaFn(model)
	if !ok {
		return ""
	}
	if requestNeedsVision(req) && len(meta.InputModalities) > 0 && !containsFold(meta.InputModalities, "image") && !containsFold(meta.InputModalities, "vision") {
		return ReasonModality
	}
	if meta.ContextWindow != nil && *meta.ContextWindow > 0 {
		if estimateRequestTokens(req) > *meta.ContextWindow {
			return ReasonContext
		}
	}
	if len(req.Tools) > 0 && meta.ToolCalling != nil && !*meta.ToolCalling {
		return ReasonTools
	}
	if requestNeedsThinking(req) && meta.Thinking != nil && !*meta.Thinking {
		return ReasonThinking
	}
	return ""
}

func requestNeedsVision(req openai.ChatCompletionRequest) bool {
	for _, msg := range req.Messages {
		if strings.Contains(string(msg.Content), `"type":"image_url"`) || strings.Contains(string(msg.Content), `"type": "image_url"`) {
			return true
		}
	}
	return false
}

func requestNeedsThinking(req openai.ChatCompletionRequest) bool {
	return strings.TrimSpace(req.ReasoningEffort) != "" || req.ThinkingBudget > 0
}

func estimateRequestTokens(req openai.ChatCompletionRequest) int {
	total := 0
	if strings.TrimSpace(req.System) != "" {
		total += estimateTextTokens(req.System)
	}
	for _, msg := range req.Messages {
		total += estimateTextTokens(openai.ContentText(msg.Content))
	}
	return total
}

func estimateTextTokens(text string) int {
	if strings.TrimSpace(text) == "" {
		return 0
	}
	size := len([]rune(text))
	tokens := size / 3
	if size%3 != 0 {
		tokens++
	}
	if tokens == 0 {
		return 1
	}
	return tokens
}

func requestCostUnits(req openai.ChatCompletionRequest) (int, int) {
	maxOut := req.MaxCompletionTokens
	if maxOut <= 0 {
		maxOut = req.MaxTokens
	}
	if maxOut < 0 {
		maxOut = 0
	}
	return estimateRequestTokens(req), maxOut
}

func estimatePoints(model string, in SelectInput) int64 {
	inputTokens, maxOut := requestCostUnits(in.Request)
	mult := 1.0
	if in.Meta != nil {
		if meta, ok := in.Meta(model); ok && meta.BillingMultiplier != nil {
			mult = *meta.BillingMultiplier
		}
	}
	return int64(float64(inputTokens+maxOut) * mult * 1000000)
}

func containsFold(items []string, want string) bool {
	for _, item := range items {
		if strings.EqualFold(strings.TrimSpace(item), want) {
			return true
		}
	}
	return false
}

func sceneContains(scenes []string, category string) bool {
	for _, scene := range scenes {
		if strings.EqualFold(strings.TrimSpace(scene), category) {
			return true
		}
	}
	return false
}

func containsModel(remaining []indexedTarget, model string) bool {
	for _, item := range remaining {
		if item.Model == model {
			return true
		}
	}
	return false
}

func moveFront(order []string, model string) []string {
	out := []string{model}
	for _, item := range order {
		if item == model {
			continue
		}
		out = append(out, item)
	}
	return out
}

func uniqueReasons(in []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(in))
	for _, item := range in {
		if item == "" {
			continue
		}
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		out = append(out, item)
	}
	return out
}

// StickyKey binds tenant and credential subject so sessions cannot cross users.
func StickyKey(tenantID, subject, sessionToken string) string {
	tenantID = strings.TrimSpace(tenantID)
	subject = strings.TrimSpace(subject)
	sessionToken = strings.TrimSpace(sessionToken)
	if tenantID == "" || subject == "" || sessionToken == "" {
		return ""
	}
	return tenantID + "|" + subject + "|" + sessionToken
}

// ResolveSessionToken reads configured headers, then falls back to a message prefix hash.
func ResolveSessionToken(r *http.Request, req openai.ChatCompletionRequest, headers []string) string {
	names := headers
	if len(names) == 0 {
		names = defaultSessionHeaders
	}
	if r != nil {
		for _, name := range names {
			if value := strings.TrimSpace(r.Header.Get(name)); value != "" {
				return value
			}
		}
	}
	return prefixToken(req.Messages)
}

func prefixToken(messages []openai.ChatMessage) string {
	n := prefixMessageCount
	if n > len(messages) {
		n = len(messages)
	}
	if n == 0 {
		return ""
	}
	parts := make([]string, 0, n)
	for i := 0; i < n; i++ {
		text := strings.TrimSpace(openai.ContentText(messages[i].Content))
		if text != "" {
			parts = append(parts, text)
		}
	}
	if len(parts) == 0 {
		return ""
	}
	sum := sha256.Sum256([]byte(strings.Join(parts, "\n")))
	return "prefix:" + hex.EncodeToString(sum[:8])
}

// RequestWantsVision reports whether any message carries an image part.
func RequestWantsVision(req openai.ChatCompletionRequest) bool {
	return requestNeedsVision(req)
}

// DecodeContent is kept for tests that build image payloads.
func DecodeContent(raw json.RawMessage) string {
	return openai.ContentText(raw)
}
