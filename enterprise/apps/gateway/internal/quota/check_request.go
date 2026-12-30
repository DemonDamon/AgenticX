package quota

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strings"
	"sync"
)

var rateLimiterOnce sync.Once
var sharedRateLimiter *RateLimiter

func sharedLimiter() *RateLimiter {
	rateLimiterOnce.Do(func() {
		sharedRateLimiter = buildSharedRateLimiter()
	})
	return sharedRateLimiter
}

// RequestContext carries identity dimensions for quota evaluation.
type RequestContext struct {
	Context     context.Context
	TenantID    string
	UserID      string
	DeptID      string
	APITokenID  string
	AgentID     string
	Role        string
	Model       string
	Reservation *ReservationReceipt
	// Consumer carries server-confirmed business attribution for managed
	// calls. Nil means the legacy credential-only admission path.
	Consumer *ConsumerContext
	// Chain budget fields come from a verified Agent token. Empty ID means
	// the request is not attached to a delegation-chain budget.
	ChainBudgetID       string
	ChainBudgetUnit     string
	ChainBudgetLimit    float64
	ChainBudgetHopLimit float64
	ChainBudgetHopKey   string
}

// CheckResult aggregates quota decision across dimensions.
type CheckResult struct {
	Allowed              bool
	StorageError         bool
	Reservation          *ReservationReceipt
	Warn                 bool
	Kind                 string
	Rule                 Rule
	Used                 int64
	Limit                int64
	Description          string
	Headers              map[string]string
	FallbackModel        string
	BudgetReservedTokens int64
	BudgetReservedCost   float64
	BudgetReceipt        *BudgetReceipt
}

func (t *Tracker) CheckRequest(ctx RequestContext, tokens int64, costUSD float64) (result CheckResult) {
	cfg := t.loadConfig()
	effectiveCtx := ctx
	if ctx.Consumer != nil {
		effectiveCtx = consumerBaseContext(ctx)
	}
	rule := selectRuleExtended(cfg, effectiveCtx)
	if ctx.Consumer != nil {
		if failure := t.consumerDepsFailure(cfg, effectiveCtx); failure != nil {
			return *failure
		}
	}
	lim := t.rateLimiter()
	receipt := &ReservationReceipt{ID: newLedgerID()}
	defer func() {
		result.Reservation = receipt
		if !result.Allowed {
			if err := t.FinishReservation(receipt, 0, 0); err != nil {
				result.StorageError = true
				result.Description = "quota compensation storage failed"
			}
			t.ReleaseReservation(receipt)
		}
	}()
	var warning *CheckResult
	remember := func(r CheckResult) {
		if r.Warn {
			copy := r
			warning = &copy
		}
	}
	// Rate/window/concurrency constraints for one identity. For consumer
	// calls this runs twice: once for the business identity and once for the
	// credential (PAT) identity, so neither whole rule shadows the other.
	applyRateConstraints := func(ec RequestContext, ecRule Rule) *CheckResult {
		if ecRule.RPM > 0 {
			ok, used := lim.AllowRPM(rateKey("rpm", ec), ecRule.RPM)
			if !ok {
				if ecRule.Action == ActionBlock {
					blocked := blockedResult("rpm", ecRule, int64(used), int64(ecRule.RPM))
					return &blocked
				}
				remember(warnResult("rpm", ecRule))
			}
		}
		if r, done := t.checkRequestCountLimits(ec, ecRule); done {
			if !r.Allowed {
				return &r
			}
			remember(r)
		}
		if r, done := t.reserveTokenWindowReceipt(ec, ecRule, tokens, receipt); done {
			if !r.Allowed {
				return &r
			}
			remember(r)
		}
		if ecRule.TPM > 0 {
			ok, used := lim.AllowTPM(rateKey("tpm", ec), ecRule.TPM, max64(tokens, 1))
			if !ok {
				if ecRule.Action == ActionBlock {
					blocked := blockedResult("tpm", ecRule, used, int64(ecRule.TPM))
					return &blocked
				}
				remember(warnResult("tpm", ecRule))
			}
		}
		if ecRule.MaxConcurrency > 0 {
			parent := ec.Context
			if parent == nil {
				parent = context.Background()
			}
			lease, used, err := lim.AcquireConcurrencyLease(parent, concurrencyKey(ec), ecRule.MaxConcurrency)
			if err != nil {
				blocked := CheckResult{Allowed: false, StorageError: true, Kind: "concurrency", Rule: ecRule, Description: "concurrency storage unavailable"}
				return &blocked
			}
			if lease == nil {
				if ecRule.Action == ActionBlock {
					blocked := blockedResult("concurrency", ecRule, int64(used), int64(ecRule.MaxConcurrency))
					return &blocked
				}
				remember(warnResult("concurrency", ecRule))
			} else {
				appendConcurrencyLease(receipt, lease)
			}
		}
		return nil
	}
	if blocked := applyRateConstraints(effectiveCtx, rule); blocked != nil {
		return *blocked
	}
	if ctx.Consumer != nil && ctx.APITokenID != "" {
		// Credential pass applies only an explicit PAT rule; falling back
		// to the service account's user/department rules would leak them
		// into every business user's traffic.
		if patRule, ok := cfg.APITokens[ctx.APITokenID]; ok {
			credCtx := ctx
			credCtx.AgentID = ""
			credCtx.Consumer = nil
			if blocked := applyRateConstraints(credCtx, sanitizeRuleExtended(patRule)); blocked != nil {
				return *blocked
			}
		}
	}
	if ctx.Consumer != nil {
		if r, done := t.checkConsumerTargets(cfg, effectiveCtx, tokens, receipt); done {
			if !r.Allowed {
				return r
			}
			remember(r)
		}
	}
	monthly := t.reserveMonthlyReceipt(effectiveCtx, cfg, tokens, receipt)
	if !monthly.Allowed {
		return CheckResult{Allowed: false, StorageError: monthly.StorageError, Kind: "monthly", Rule: monthly.Rule, Used: monthly.UsedAfter, Limit: monthly.Rule.MonthlyTokens, Description: "policy:quota:monthly_exceeded"}
	}
	if monthly.Rule.Action == ActionWarn && monthly.ExceededBy > 0 {
		remember(warnResult("monthly", monthly.Rule))
	}
	budget := t.CheckBudget(effectiveCtx, tokens, costUSD)
	receipt.Budget = budget.Receipt
	if !budget.Allowed {
		return budgetDecisionToCheckResult(budget)
	}
	result = CheckResult{Allowed: true, Rule: rule, Description: "ok", BudgetReservedTokens: budget.ReservedTokens, BudgetReservedCost: budget.ReservedCost, BudgetReceipt: budget.Receipt}
	if warning != nil {
		result.Warn = true
		result.Kind = warning.Kind
		result.Description = warning.Description
		result.Headers = warning.Headers
	}
	if budget.Warn || budget.FallbackModel != "" {
		result.Warn = budget.Warn || result.Warn
		result.Kind = "budget"
		result.Description = budget.Description
		result.FallbackModel = budget.FallbackModel
		if result.Headers == nil {
			result.Headers = map[string]string{}
		}
		if budget.Warn {
			result.Headers["X-AgenticX-Budget-Warn"] = budget.Description
		}
		if budget.Limit > 0 {
			result.Headers["X-AgenticX-Budget-Used"] = fmt.Sprintf("%.6f", budget.Used)
			result.Headers["X-AgenticX-Budget-Limit"] = fmt.Sprintf("%.6f", budget.Limit)
		}
	}
	return result
}

// CheckMAProxyLimits enforces per-user, per-department, and per-agent RPM and
// concurrency for /ma/v1 proxy admission. It does not reserve monthly tokens
// or budget. A missing rule or a zero limit skips that dimension.
func (t *Tracker) CheckMAProxyLimits(ctx context.Context, tenantID, userID, deptID, agentID string) (result CheckResult) {
	if t == nil {
		return CheckResult{Allowed: true, Description: "no quota"}
	}
	cfg := t.loadConfig()
	lim := t.rateLimiter()
	receipt := &ReservationReceipt{ID: newLedgerID()}
	defer func() {
		result.Reservation = receipt
		if !result.Allowed {
			if err := t.FinishReservation(receipt, 0, 0); err != nil {
				result.StorageError = true
				result.Description = "quota compensation storage failed"
			}
			t.ReleaseReservation(receipt)
		}
	}()
	apply := func(dim, id string, rule Rule, found bool) *CheckResult {
		if !found || strings.TrimSpace(id) == "" {
			return nil
		}
		rule = sanitizeRuleExtended(rule)
		if rule.RPM > 0 {
			ok, used := lim.AllowRPM("rpm::ma::"+dim+"::"+id, rule.RPM)
			if !ok {
				if rule.Action == ActionBlock {
					blocked := blockedResult("rpm", rule, int64(used), int64(rule.RPM))
					return &blocked
				}
			}
		}
		if rule.MaxConcurrency > 0 {
			parent := ctx
			if parent == nil {
				parent = context.Background()
			}
			lease, used, err := lim.AcquireConcurrencyLease(parent, maConcurrencyKey(tenantID, dim, id), rule.MaxConcurrency)
			if err != nil {
				blocked := CheckResult{Allowed: false, StorageError: true, Kind: "concurrency", Rule: rule, Description: "concurrency storage unavailable"}
				return &blocked
			}
			if lease == nil {
				if rule.Action == ActionBlock {
					blocked := blockedResult("concurrency", rule, int64(used), int64(rule.MaxConcurrency))
					return &blocked
				}
			} else {
				appendConcurrencyLease(receipt, lease)
			}
		}
		return nil
	}
	if userID != "" {
		rule, ok := cfg.Users[userID]
		if blocked := apply("user", userID, rule, ok); blocked != nil {
			return *blocked
		}
	}
	if deptID != "" {
		rule, ok := cfg.Departments[deptID]
		if blocked := apply("dept", deptID, rule, ok); blocked != nil {
			return *blocked
		}
	}
	if agentID != "" {
		rule, ok := cfg.Agents[agentID]
		if blocked := apply("agent", agentID, rule, ok); blocked != nil {
			return *blocked
		}
	}
	return CheckResult{Allowed: true, Description: "ok"}
}

func maConcurrencyKey(tenantID, dim, id string) string {
	return fmt.Sprintf("%s%x", concurrencyKeyPrefix, sha256.Sum256([]byte(tenantID+"\x00ma\x00"+dim+"\x00"+id)))
}

// CheckMCPToolCall enforces per-minute MCP tool invocation limits.
func (t *Tracker) CheckMCPToolCall(ctx RequestContext, serverName string, overrideLimit int) CheckResult {
	cfg := t.loadConfig()
	rule := selectRuleExtended(cfg, ctx)
	limit := rule.ToolCallsPerMinute
	if overrideLimit > 0 {
		limit = overrideLimit
	}
	if limit <= 0 {
		limit = 60
	}
	lim := sharedLimiter()
	key := rateKey("mcp_tool", ctx) + "::" + strings.TrimSpace(serverName)
	ok, used := lim.AllowRPM(key, limit)
	if !ok {
		if rule.Action == ActionBlock || rule.Action == "" {
			return CheckResult{
				Allowed:     false,
				Kind:        "mcp_tool",
				Rule:        rule,
				Description: "mcp:rate_limited",
				Used:        int64(used),
				Limit:       int64(limit),
				Headers: map[string]string{
					"X-AgenticX-Quota-Used":  fmt.Sprintf("%d", used),
					"X-AgenticX-Quota-Limit": fmt.Sprintf("%d", limit),
				},
			}
		}
		return warnResult("mcp_tool", rule)
	}
	return CheckResult{Allowed: true, Rule: rule, Description: "ok"}
}

func (t *Tracker) ReleaseConcurrency(ctx RequestContext) {
	cfg := t.loadConfig()
	rule := selectRuleExtended(cfg, ctx)
	if rule.MaxConcurrency <= 0 {
		return
	}
	sharedLimiter().ReleaseConcurrency(rateKey("concurrency", ctx))
}

func selectRuleExtended(cfg Config, ctx RequestContext) Rule {
	if ctx.APITokenID != "" {
		if v, ok := cfg.APITokens[ctx.APITokenID]; ok {
			return sanitizeRuleExtended(v)
		}
	}
	if agentRule, _, ok := appliedAgentRule(cfg, ctx); ok {
		return sanitizeRuleExtended(agentRule)
	}
	if v, ok := cfg.Users[ctx.UserID]; ok {
		return sanitizeRuleExtended(v)
	}
	if v, ok := cfg.Departments[ctx.DeptID]; ok {
		return sanitizeRuleExtended(v)
	}
	if v, ok := cfg.Defaults.Model[ctx.Model]; ok {
		return sanitizeRuleExtended(v)
	}
	if v, ok := cfg.Defaults.Role[ctx.Role]; ok {
		return sanitizeRuleExtended(v)
	}
	if v, ok := cfg.Defaults.Role["staff"]; ok {
		return sanitizeRuleExtended(v)
	}
	return Rule{}
}

func sanitizeRuleExtended(in Rule) Rule {
	r := sanitizeRule(in)
	if r.DailyTokens < 0 {
		r.DailyTokens = 0
	}
	if r.WeeklyTokens < 0 {
		r.WeeklyTokens = 0
	}
	if r.TPM < 0 {
		r.TPM = 0
	}
	if r.RPM < 0 {
		r.RPM = 0
	}
	if r.MaxConcurrency < 0 {
		r.MaxConcurrency = 0
	}
	if r.ToolCallsPerMinute < 0 {
		r.ToolCallsPerMinute = 0
	}
	if r.RequestsPerDay < 0 {
		r.RequestsPerDay = 0
	}
	if r.RequestsPerWeek < 0 {
		r.RequestsPerWeek = 0
	}
	if r.RequestsPerMonth < 0 {
		r.RequestsPerMonth = 0
	}
	return r
}

func (t *Tracker) checkRequestCountLimits(ctx RequestContext, rule Rule) (CheckResult, bool) {
	if t == nil || t.requestCounter == nil || !requestCountFeatureEnabled() {
		return CheckResult{}, false
	}
	checks := []struct {
		kind  string
		limit int
	}{
		{"day", rule.RequestsPerDay},
		{"week", rule.RequestsPerWeek},
		{"month", rule.RequestsPerMonth},
	}
	for _, c := range checks {
		if c.limit <= 0 {
			continue
		}
		ok, used, err := t.requestCounter.Increment(ctx, c.kind, c.limit)
		if err != nil {
			return CheckResult{Allowed: false, StorageError: true, Kind: "requests", Rule: rule, Description: "request counter storage failed"}, true
		}
		if !ok {
			kind := "requests"
			if rule.Action == ActionBlock {
				return blockedResult(kind, rule, used, int64(c.limit)), true
			}
			return warnResult(kind, rule), true
		}
	}
	return CheckResult{}, false
}

func rateKey(kind string, ctx RequestContext) string {
	if ctx.APITokenID != "" {
		return kind + "::pat::" + ctx.APITokenID
	}
	if ctx.UserID != "" {
		return kind + "::user::" + ctx.UserID
	}
	if ctx.DeptID != "" {
		return kind + "::dept::" + ctx.DeptID
	}
	return kind + "::tenant::" + ctx.TenantID
}

func blockedResult(kind string, rule Rule, used, limit int64) CheckResult {
	return CheckResult{
		Allowed:     false,
		Kind:        kind,
		Rule:        rule,
		Description: fmt.Sprintf("policy:quota:%s_exceeded", kind),
		Used:        used,
		Limit:       limit,
		Headers: map[string]string{
			"X-AgenticX-Quota-Used":  fmt.Sprintf("%d", used),
			"X-AgenticX-Quota-Limit": fmt.Sprintf("%d", limit),
		},
	}
}

func warnResult(kind string, rule Rule) CheckResult {
	return CheckResult{
		Allowed:     true,
		Warn:        true,
		Kind:        kind,
		Rule:        rule,
		Description: fmt.Sprintf("policy:quota:%s_warn", kind),
		Headers:     map[string]string{"X-AgenticX-Quota-Warn": kind},
	}
}
