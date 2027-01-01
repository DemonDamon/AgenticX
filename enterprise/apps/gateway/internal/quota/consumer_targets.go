package quota

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strings"
	"sync"
	"time"
)

// ConsumerContext carries server-confirmed business attribution for a
// managed call. The authenticated credential stays in the regular request
// identity fields; these fields only steer business-side rule evaluation.
type ConsumerContext struct {
	BusinessUserID string
	BusinessDeptID string
	BillingAgentID string
	// SnapshotRequired fails closed when no consumer snapshot is available
	// for the tenant. Only set on the enforce path.
	SnapshotRequired bool
}

// consumerBaseContext derives the identity used by the legacy rule paths for
// a consumer-attributed request: business user/department replace the
// service credential owner, the PAT linkage is preserved, and the legacy
// header-agent override is disabled so consumer targets own agent sizing.
func consumerBaseContext(ctx RequestContext) RequestContext {
	effective := ctx
	effective.AgentID = ""
	if ctx.Consumer.BusinessUserID != "" {
		// Business identity replaces the credential identity wholesale for
		// rule selection and counting: the service PAT linkage is evaluated
		// by the separate credential pass in CheckRequest, and the business
		// department never inherits the service account's department.
		effective.UserID = ctx.Consumer.BusinessUserID
		effective.DeptID = ctx.Consumer.BusinessDeptID
		effective.APITokenID = ""
	} else {
		// System tasks have no business user: clear personal identity so
		// they never land in the service account's personal buckets. The
		// credential pass still applies explicit PAT rules.
		effective.UserID = ""
		effective.DeptID = ""
		effective.APITokenID = ""
	}
	return effective
}

var consumerNow = time.Now

var consumerTZCache sync.Map // string -> *time.Location

func consumerLocation(name string) (*time.Location, bool) {
	name = strings.TrimSpace(name)
	if name == "" {
		return time.UTC, false
	}
	if cached, ok := consumerTZCache.Load(name); ok {
		return cached.(*time.Location), true
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return time.UTC, false
	}
	consumerTZCache.Store(name, loc)
	return loc, true
}

func consumerPeriodKey(kind string, now time.Time, loc *time.Location) string {
	local := now.In(loc)
	switch kind {
	case "week":
		year, week := local.ISOWeek()
		return fmt.Sprintf("%d-W%02d", year, week)
	case "month":
		return local.Format("2006-01")
	default:
		return local.Format("2006-01-02")
	}
}

func poolUnavailable(counter PoolCounter) bool {
	if counter == nil {
		return true
	}
	_, unavailable := counter.(unavailablePoolCounter)
	return unavailable
}

func consumerRateKey(kind string, ctx RequestContext) string {
	tenant := strings.TrimSpace(ctx.TenantID)
	if tenant == "" {
		tenant = "default"
	}
	return kind + "::tenant::" + tenant + "::agent::" + ctx.Consumer.BillingAgentID
}

func consumerConcurrencyKey(ctx RequestContext) string {
	return fmt.Sprintf("%s%x", concurrencyKeyPrefix, sha256.Sum256([]byte(ctx.TenantID+"\x00"+consumerRateKey("concurrency", ctx))))
}

// consumerPersonalWindow resolves the effective per-user window for one
// billing agent: an explicit user override wholly replaces the per-user
// default; neither is ever a shared pool.
func consumerPersonalWindow(snap *ConsumerV1Snapshot, c *ConsumerContext) (PersonalWindow, bool) {
	if c.BusinessUserID == "" {
		return PersonalWindow{}, false
	}
	if perAgent, ok := snap.AgentUsers[c.BillingAgentID]; ok {
		if window, ok := perAgent[c.BusinessUserID]; ok {
			return window, true
		}
	}
	window, ok := snap.AgentUserDefaults[c.BillingAgentID]
	return window, ok
}

// consumerDepsFailure validates consumer admission dependencies (snapshot,
// timezone, day/week feature flag, shared pool) without consuming any
// base attempt counters. CheckRequest runs it before rate constraints.
func (t *Tracker) consumerDepsFailure(cfg Config, ctx RequestContext) *CheckResult {
	c := ctx.Consumer
	if c == nil || strings.TrimSpace(c.BillingAgentID) == "" {
		return nil
	}
	snap := cfg.ConsumerSnapshotFor(ctx.TenantID)
	if snap == nil {
		if c.SnapshotRequired {
			return &CheckResult{Allowed: false, StorageError: true, Kind: "consumer", Description: "consumer snapshot unavailable"}
		}
		return nil
	}
	if _, tzOK := consumerLocation(snap.TimeZone); !tzOK && c.SnapshotRequired {
		return &CheckResult{Allowed: false, StorageError: true, Kind: "consumer", Description: "consumer snapshot timezone invalid"}
	}
	totalLimit, hasTotal := snap.AgentLimits[c.BillingAgentID]
	if hasTotal {
		totalLimit = sanitizeRuleExtended(totalLimit)
	}
	personal, hasPersonal := consumerPersonalWindow(snap, c)
	enforceDayWeek := tokenWindowFeatureEnabled()
	dayWeekConfigured := hasTotal && (totalLimit.DailyTokens > 0 || totalLimit.WeeklyTokens > 0) ||
		hasPersonal && (personal.DailyTokens > 0 || personal.WeeklyTokens > 0)
	if dayWeekConfigured && !enforceDayWeek {
		return &CheckResult{Allowed: false, StorageError: true, Kind: "consumer", Description: "consumer day/week quota requires GATEWAY_TOKEN_WINDOW_QUOTA=on"}
	}
	needsPool := hasTotal && (totalLimit.MonthlyTokens > 0 || (enforceDayWeek && (totalLimit.DailyTokens > 0 || totalLimit.WeeklyTokens > 0))) ||
		hasPersonal && (personal.MonthlyTokens > 0 || (enforceDayWeek && (personal.DailyTokens > 0 || personal.WeeklyTokens > 0)))
	if needsPool && poolUnavailable(t.poolCounter) {
		return &CheckResult{Allowed: false, StorageError: true, Kind: "consumer", Description: "consumer quota storage unavailable"}
	}
	return nil
}

// checkConsumerTargets evaluates the additional consumer targets on the same
// receipt as the base admission. It reports done=false when no snapshot or
// no billing agent applies, leaving the base result untouched.
func (t *Tracker) checkConsumerTargets(cfg Config, ctx RequestContext, tokens int64, receipt *ReservationReceipt) (CheckResult, bool) {
	c := ctx.Consumer
	if c == nil || strings.TrimSpace(c.BillingAgentID) == "" {
		return CheckResult{}, false
	}
	if failure := t.consumerDepsFailure(cfg, ctx); failure != nil {
		return *failure, true
	}
	snap := cfg.ConsumerSnapshotFor(ctx.TenantID)
	if snap == nil {
		return CheckResult{}, false
	}
	loc, _ := consumerLocation(snap.TimeZone)
	now := consumerNow()

	totalLimit, hasTotal := snap.AgentLimits[c.BillingAgentID]
	if hasTotal {
		totalLimit = sanitizeRuleExtended(totalLimit)
	}
	personal, hasPersonal := consumerPersonalWindow(snap, c)

	var warning *CheckResult
	remember := func(r CheckResult) {
		if r.Warn && warning == nil {
			copy := r
			warning = &copy
		}
	}

	if tokens > 0 {
		if hasTotal {
			for _, w := range []struct {
				scope string
				limit int64
			}{
				{"ag_day", totalLimit.DailyTokens},
				{"ag_week", totalLimit.WeeklyTokens},
				{"ag_month", totalLimit.MonthlyTokens},
			} {
				if r, done := t.reserveConsumerWindow(ctx, receipt, w.scope, c.BillingAgentID, w.limit, totalLimit.Action, tokens, loc, now); done {
					if !r.Allowed {
						return r, true
					}
					remember(r)
				}
			}
		}
		if hasPersonal {
			scopeID := c.BillingAgentID + ":" + c.BusinessUserID
			for _, w := range []struct {
				scope string
				limit int64
			}{
				{"au_day", personal.DailyTokens},
				{"au_week", personal.WeeklyTokens},
				{"au_month", personal.MonthlyTokens},
			} {
				if r, done := t.reserveConsumerWindow(ctx, receipt, w.scope, scopeID, w.limit, ActionBlock, tokens, loc, now); done {
					if !r.Allowed {
						return r, true
					}
					remember(r)
				}
			}
		}
	}

	if hasTotal {
		lim := t.rateLimiter()
		if totalLimit.RPM > 0 {
			ok, used := lim.AllowRPM(consumerRateKey("rpm", ctx), totalLimit.RPM)
			if !ok {
				if totalLimit.Action == ActionBlock {
					return blockedResult("agent_rpm", totalLimit, int64(used), int64(totalLimit.RPM)), true
				}
				remember(warnResult("agent_rpm", totalLimit))
			}
		}
		if totalLimit.TPM > 0 {
			ok, used := lim.AllowTPM(consumerRateKey("tpm", ctx), totalLimit.TPM, max64(tokens, 1))
			if !ok {
				if totalLimit.Action == ActionBlock {
					return blockedResult("agent_tpm", totalLimit, used, int64(totalLimit.TPM)), true
				}
				remember(warnResult("agent_tpm", totalLimit))
			}
		}
		if totalLimit.MaxConcurrency > 0 {
			parent := ctx.Context
			if parent == nil {
				parent = context.Background()
			}
			lease, used, err := lim.AcquireConcurrencyLease(parent, consumerConcurrencyKey(ctx), totalLimit.MaxConcurrency)
			if err != nil {
				return CheckResult{Allowed: false, StorageError: true, Kind: "concurrency", Rule: totalLimit, Description: "consumer concurrency storage unavailable"}, true
			}
			if lease == nil {
				if totalLimit.Action == ActionBlock {
					return blockedResult("agent_concurrency", totalLimit, int64(used), int64(totalLimit.MaxConcurrency)), true
				}
				remember(warnResult("agent_concurrency", totalLimit))
			} else {
				appendConcurrencyLease(receipt, lease)
			}
		}
	}

	if warning != nil {
		return *warning, true
	}
	return CheckResult{Allowed: true, Rule: totalLimit}, true
}

// reserveConsumerWindow pre-charges one consumer token window on the shared
// receipt. done=false means the window is disabled (limit 0).
func (t *Tracker) reserveConsumerWindow(ctx RequestContext, receipt *ReservationReceipt, scopeType, scopeID string, limit int64, action Action, tokens int64, loc *time.Location, now time.Time) (CheckResult, bool) {
	if limit <= 0 {
		return CheckResult{}, false
	}
	kind := strings.TrimPrefix(scopeType, "ag_")
	kind = strings.TrimPrefix(kind, "au_")
	tenantID := strings.TrimSpace(ctx.TenantID)
	if tenantID == "" {
		tenantID = "default"
	}
	key := PoolKey{
		TenantID:  tenantID,
		ScopeType: scopeType,
		ScopeID:   scopeID,
		Period:    consumerPeriodKey(kind, now, loc),
	}
	rule := Rule{MonthlyTokens: limit, Action: action}
	counter, ok := t.poolCounter.(atomicPoolCounter)
	if !ok {
		return CheckResult{Allowed: false, StorageError: true, Kind: scopeType, Rule: rule, Description: "consumer quota storage unavailable"}, true
	}
	line := ReservationLine{
		Kind:      scopeType,
		Key:       key,
		Period:    key.Period,
		Rule:      rule,
		Reserved:  tokens,
		ReserveID: receipt.ID + "/reserve/" + scopeType,
	}
	t.stampReservationLine(&line)
	_, databaseCounter := t.poolCounter.(*PGPoolCounter)
	if databaseCounter {
		receipt.Lines = append(receipt.Lines, line)
	}
	usedAfter, allowed, err := counter.ReserveWithinLimit(key, tokens, limit, line.ReserveID)
	if err != nil {
		return CheckResult{Allowed: false, StorageError: true, Kind: "consumer", Rule: rule, Description: "consumer quota window storage failed"}, true
	}
	if !allowed {
		if action == ActionBlock {
			return blockedResult(scopeType, rule, usedAfter, limit), true
		}
		// Warn-mode windows still record usage past the limit, mirroring the
		// legacy token-window semantics.
		if _, err := t.poolCounter.Add(key, tokens, LedgerEventReserve, line.ReserveID); err != nil {
			return CheckResult{Allowed: false, StorageError: true, Kind: "consumer", Rule: rule, Description: "consumer quota window storage failed"}, true
		}
		if !databaseCounter {
			receipt.Lines = append(receipt.Lines, line)
		}
		return warnResult(scopeType, rule), true
	}
	if !databaseCounter {
		receipt.Lines = append(receipt.Lines, line)
	}
	return CheckResult{Allowed: true}, true
}
