package virtualmodel

import (
	"math/rand"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
)

func TestStickyReusesModelForSameSubject(t *testing.T) {
	store := NewMemoryStickyStore()
	vm := Model{
		Name:               "virt",
		RouteRule:          RulePriority,
		SessionSticky:      true,
		SessionIdleSeconds: 3600,
		Targets: []Target{
			{Model: "first", Weight: 1, Priority: 0},
			{Model: "second", Weight: 1, Priority: 1},
		},
	}
	in := SelectInput{
		TenantID:     "t1",
		Subject:      "user:a",
		SessionToken: "sess-1",
		Sticky:       store,
		Now:          time.Unix(100, 0),
		RNG:          rand.New(rand.NewSource(1)),
	}
	first, err := Select(vm, in)
	if err != nil {
		t.Fatal(err)
	}
	vm.Targets = []Target{
		{Model: "second", Weight: 1, Priority: 0},
		{Model: "first", Weight: 1, Priority: 1},
	}
	second, err := Select(vm, in)
	if err != nil {
		t.Fatal(err)
	}
	if second.Source != SourceSticky || second.Order[0] != first.Order[0] {
		t.Fatalf("first=%#v second=%#v", first, second)
	}
}

func TestStickyDoesNotCrossSubject(t *testing.T) {
	store := NewMemoryStickyStore()
	vm := Model{
		Name:          "virt",
		RouteRule:     RulePriority,
		SessionSticky: true,
		Targets: []Target{
			{Model: "first", Weight: 1, Priority: 0},
			{Model: "second", Weight: 1, Priority: 1},
		},
	}
	_, err := Select(vm, SelectInput{
		TenantID: "t1", Subject: "user:a", SessionToken: "sess-1", Sticky: store, Now: time.Unix(100, 0),
	})
	if err != nil {
		t.Fatal(err)
	}
	vm.Targets = []Target{
		{Model: "second", Weight: 1, Priority: 0},
		{Model: "first", Weight: 1, Priority: 1},
	}
	got, err := Select(vm, SelectInput{
		TenantID: "t1", Subject: "user:b", SessionToken: "sess-1", Sticky: store, Now: time.Unix(101, 0),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Source == SourceSticky || got.Order[0] != "second" {
		t.Fatalf("got = %#v", got)
	}
}

func TestStickyReselectsWhenFiltered(t *testing.T) {
	store := NewMemoryStickyStore()
	vm := Model{
		Name:          "virt",
		RouteRule:     RulePriority,
		SessionSticky: true,
		Targets: []Target{
			{Model: "held", Weight: 1, Priority: 0},
			{Model: "other", Weight: 1, Priority: 1},
		},
	}
	_, err := Select(vm, SelectInput{
		TenantID: "t1", Subject: "user:a", SessionToken: "sess-1", Sticky: store, Now: time.Unix(100, 0),
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := Select(vm, SelectInput{
		TenantID:     "t1",
		Subject:      "user:a",
		SessionToken: "sess-1",
		Sticky:       store,
		Now:          time.Unix(101, 0),
		Request:      openai.ChatCompletionRequest{Tools: []openai.Tool{{Type: "function"}}},
		Meta: func(model string) (runtimeconfig.ProviderModel, bool) {
			if model == "held" {
				return runtimeconfig.ProviderModel{ToolCalling: boolPtr(false)}, true
			}
			return runtimeconfig.ProviderModel{ToolCalling: boolPtr(true)}, true
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Order[0] != "other" {
		t.Fatalf("got = %#v", got)
	}
}
