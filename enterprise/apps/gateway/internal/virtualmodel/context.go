package virtualmodel

import (
	"context"
	"strings"
)

type planContextKey struct{}

type plannedRoute struct {
	Order         []string
	Name          string
	FallbackOrder []string
	FallbackName  string
	Decision      Decision
}

// WithPlan attaches one already chosen target order so a later Executor call
// uses the same first model as the quota pre-check.
func WithPlan(ctx context.Context, order []string, name string) context.Context {
	return WithPlanDecision(ctx, order, name, nil, "", Decision{})
}

// WithPlanDecision attaches the primary order, optional fallback order, and decision.
func WithPlanDecision(ctx context.Context, order []string, name string, fallbackOrder []string, fallbackName string, decision Decision) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, planContextKey{}, plannedRoute{
		Order:         append([]string(nil), order...),
		Name:          strings.TrimSpace(name),
		FallbackOrder: append([]string(nil), fallbackOrder...),
		FallbackName:  strings.TrimSpace(fallbackName),
		Decision:      decision,
	})
}

// PlanFromContext returns the plan attached by WithPlan.
func PlanFromContext(ctx context.Context) (order []string, name string, ok bool) {
	if ctx == nil {
		return nil, "", false
	}
	value, found := ctx.Value(planContextKey{}).(plannedRoute)
	if !found || len(value.Order) == 0 || value.Name == "" {
		return nil, "", false
	}
	return value.Order, value.Name, true
}

// FallbackFromContext returns the one-shot fallback virtual model order.
func FallbackFromContext(ctx context.Context) (order []string, name string, ok bool) {
	if ctx == nil {
		return nil, "", false
	}
	value, found := ctx.Value(planContextKey{}).(plannedRoute)
	if !found || len(value.FallbackOrder) == 0 || value.FallbackName == "" {
		return nil, "", false
	}
	return value.FallbackOrder, value.FallbackName, true
}

// DecisionFromContext returns the routing decision attached to the plan.
func DecisionFromContext(ctx context.Context) (Decision, bool) {
	if ctx == nil {
		return Decision{}, false
	}
	value, found := ctx.Value(planContextKey{}).(plannedRoute)
	if !found || value.Name == "" {
		return Decision{}, false
	}
	return value.Decision, true
}
