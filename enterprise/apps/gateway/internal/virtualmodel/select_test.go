package virtualmodel

import (
	"encoding/json"
	"math/rand"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
	"github.com/agenticx/enterprise/gateway/internal/taskclass"
)

func boolPtr(v bool) *bool        { return &v }
func floatPtr(v float64) *float64 { return &v }

func TestSelectPriorityPrefersLowestNumber(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RulePriority,
		Targets: []Target{
			{Model: "slow", Weight: 1, Priority: 1},
			{Model: "fast", Weight: 1, Priority: 0},
		},
	}
	got, err := Select(vm, SelectInput{RNG: rand.New(rand.NewSource(1)), Now: time.Unix(1, 0)})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Order) == 0 || got.Order[0] != "fast" {
		t.Fatalf("order = %#v", got.Order)
	}
}

func TestSelectFiltersToolCallingFalse(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RulePriority,
		Targets: []Target{
			{Model: "no-tools", Weight: 1, Priority: 0},
			{Model: "tools", Weight: 1, Priority: 1},
		},
	}
	got, err := Select(vm, SelectInput{
		Request: openai.ChatCompletionRequest{Tools: []openai.Tool{{Type: "function"}}},
		Meta: func(model string) (runtimeconfig.ProviderModel, bool) {
			if model == "no-tools" {
				return runtimeconfig.ProviderModel{Name: model, ToolCalling: boolPtr(false)}, true
			}
			return runtimeconfig.ProviderModel{Name: model, ToolCalling: boolPtr(true)}, true
		},
		RNG: rand.New(rand.NewSource(1)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Order[0] != "tools" {
		t.Fatalf("order = %#v", got.Order)
	}
	if len(got.Filtered) == 0 || got.Filtered[0] != ReasonTools {
		t.Fatalf("filtered = %#v", got.Filtered)
	}
}

func TestSelectKeepsTargetWithoutMeta(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RulePriority,
		Targets:   []Target{{Model: "unknown", Weight: 1, Priority: 0}},
	}
	got, err := Select(vm, SelectInput{
		Request: openai.ChatCompletionRequest{Tools: []openai.Tool{{Type: "function"}}},
		Meta:    func(string) (runtimeconfig.ProviderModel, bool) { return runtimeconfig.ProviderModel{}, false },
		RNG:     rand.New(rand.NewSource(1)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Order) != 1 || got.Order[0] != "unknown" {
		t.Fatalf("order = %#v", got.Order)
	}
}

func TestSelectCostOrdersByEstimate(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RuleCost,
		Targets: []Target{
			{Model: "pricey", Weight: 1, Priority: 0},
			{Model: "cheap", Weight: 1, Priority: 0},
		},
	}
	got, err := Select(vm, SelectInput{
		Request: openai.ChatCompletionRequest{
			Messages:  []openai.ChatMessage{{Role: "user", Content: openai.NewStringContent("hello world")}},
			MaxTokens: 10,
		},
		Meta: func(model string) (runtimeconfig.ProviderModel, bool) {
			if model == "pricey" {
				return runtimeconfig.ProviderModel{Name: model, BillingMultiplier: floatPtr(3)}, true
			}
			return runtimeconfig.ProviderModel{Name: model, BillingMultiplier: floatPtr(1)}, true
		},
		RNG: rand.New(rand.NewSource(1)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Order[0] != "cheap" {
		t.Fatalf("order = %#v", got.Order)
	}
}

func TestSelectLatencyPrefersLowerScore(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RuleLatency,
		Targets: []Target{
			{Model: "slow", Weight: 1, Priority: 0},
			{Model: "fast", Weight: 1, Priority: 0},
		},
	}
	got, err := Select(vm, SelectInput{
		Request: openai.ChatCompletionRequest{MaxTokens: 10},
		Latency: func(model string) LatencySample {
			if model == "slow" {
				return LatencySample{TTFTMs: 400, PerCharMs: 8, SuccessRate: 0.9, Samples: 8}
			}
			return LatencySample{TTFTMs: 40, PerCharMs: 1, SuccessRate: 0.99, Samples: 8}
		},
		RNG: rand.New(rand.NewSource(1)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Order[0] != "fast" {
		t.Fatalf("order = %#v", got.Order)
	}
}

func TestSelectLatencyInsufficientSamplesSpreads(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RuleLatency,
		Targets: []Target{
			{Model: "a", Weight: 1, Priority: 0},
			{Model: "b", Weight: 1, Priority: 0},
		},
	}
	rng := rand.New(rand.NewSource(1))
	counts := map[string]int{}
	for i := 0; i < 1000; i++ {
		got, err := Select(vm, SelectInput{
			Latency: func(string) LatencySample { return LatencySample{} },
			RNG:     rng,
		})
		if err != nil {
			t.Fatal(err)
		}
		counts[got.Order[0]]++
	}
	if counts["a"] < 350 || counts["b"] < 350 {
		t.Fatalf("counts = %#v", counts)
	}
}

func TestSelectTaskUsesSceneMatch(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RuleTask,
		Targets: []Target{
			{Model: "chat-model", Weight: 1, Priority: 0, Scenes: []string{"chat"}},
			{Model: "code-model", Weight: 1, Priority: 0, Scenes: []string{"coding"}},
		},
	}
	got, err := Select(vm, SelectInput{
		Classify: func(openai.ChatCompletionRequest) taskclass.Result {
			return taskclass.Result{Category: taskclass.CategoryCoding, Confidence: 0.9, Source: taskclass.SourceRule}
		},
		RNG: rand.New(rand.NewSource(1)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Order[0] != "code-model" {
		t.Fatalf("order = %#v", got.Order)
	}
}

func TestSelectTaskMissSpreadsEvenly(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RuleTask,
		Targets: []Target{
			{Model: "a", Weight: 1, Priority: 0, Scenes: []string{"coding"}},
			{Model: "b", Weight: 1, Priority: 0, Scenes: []string{"data"}},
		},
	}
	rng := rand.New(rand.NewSource(1))
	counts := map[string]int{}
	for i := 0; i < 1000; i++ {
		got, err := Select(vm, SelectInput{
			Classify: func(openai.ChatCompletionRequest) taskclass.Result {
				return taskclass.Result{Category: taskclass.CategoryWriting, Confidence: 0.9, Source: taskclass.SourceRule}
			},
			RNG: rng,
		})
		if err != nil {
			t.Fatal(err)
		}
		counts[got.Order[0]]++
	}
	if counts["a"] < 350 || counts["b"] < 350 {
		t.Fatalf("counts = %#v", counts)
	}
}

func TestSelectRejectsWhenAllFiltered(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RulePriority,
		Targets:   []Target{{Model: "no-tools", Weight: 1, Priority: 0}},
	}
	_, err := Select(vm, SelectInput{
		Request: openai.ChatCompletionRequest{Tools: []openai.Tool{{Type: "function"}}},
		Meta: func(string) (runtimeconfig.ProviderModel, bool) {
			return runtimeconfig.ProviderModel{ToolCalling: boolPtr(false)}, true
		},
	})
	if err != ErrNoEligible {
		t.Fatalf("err = %v", err)
	}
}

func TestSelectVisionFilter(t *testing.T) {
	vm := Model{
		Name:      "virt",
		RouteRule: RulePriority,
		Targets: []Target{
			{Model: "text-only", Weight: 1, Priority: 0},
			{Model: "vision", Weight: 1, Priority: 1},
		},
	}
	got, err := Select(vm, SelectInput{
		Request: openai.ChatCompletionRequest{
			Messages: []openai.ChatMessage{{
				Role:    "user",
				Content: json.RawMessage(`[{"type":"image_url","image_url":{"url":"https://example.com/a.png"}}]`),
			}},
		},
		Meta: func(model string) (runtimeconfig.ProviderModel, bool) {
			if model == "text-only" {
				return runtimeconfig.ProviderModel{InputModalities: []string{"text"}}, true
			}
			return runtimeconfig.ProviderModel{InputModalities: []string{"text", "image"}}, true
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Order[0] != "vision" {
		t.Fatalf("order = %#v", got.Order)
	}
}
