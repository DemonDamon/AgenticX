package quota

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	chainBudgetModeOff     = "off"
	chainBudgetModeObserve = "observe"
	chainBudgetModeEnforce = "enforce"

	chainBudgetDimension    = "chain"
	chainBudgetHopDimension = "chainhop"

	chainBudgetMCPReserveTokens = 1
	chainBudgetMCPReserveCost   = 0.000001
	defaultChainReserveTTLSec   = 1800
)

// ChainBudgetMode returns off, observe, or enforce. Empty or unknown values
// keep the pre-upgrade unlimited path.
func ChainBudgetMode() string {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_CHAIN_BUDGET_MODE"))) {
	case chainBudgetModeObserve:
		return chainBudgetModeObserve
	case chainBudgetModeEnforce:
		return chainBudgetModeEnforce
	default:
		return chainBudgetModeOff
	}
}

// NewChainBudgetID returns a gateway-issued chain budget identifier.
func NewChainBudgetID() (string, error) {
	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return "cb" + hex.EncodeToString(raw[:]), nil
}

func appendChainBudgetTargets(ctx RequestContext) []budgetTarget {
	if ChainBudgetMode() != chainBudgetModeEnforce {
		return nil
	}
	id := strings.TrimSpace(ctx.ChainBudgetID)
	if id == "" || ctx.ChainBudgetLimit <= 0 {
		return nil
	}
	unit := strings.ToLower(strings.TrimSpace(ctx.ChainBudgetUnit))
	if unit != BudgetUnitCostUSD {
		unit = BudgetUnitTokens
	}
	targets := []budgetTarget{{
		rule: BudgetRule{
			Unit:             unit,
			Period:           BudgetPeriodTask,
			Limit:            ctx.ChainBudgetLimit,
			WarnThresholdPct: 80,
			Action:           ActionBlock,
		},
		dimension: chainBudgetDimension,
		key:       id,
	}}
	hopKey := strings.TrimSpace(ctx.ChainBudgetHopKey)
	if ctx.ChainBudgetHopLimit > 0 && hopKey != "" {
		targets = append(targets, budgetTarget{
			rule: BudgetRule{
				Unit:             unit,
				Period:           BudgetPeriodTask,
				Limit:            ctx.ChainBudgetHopLimit,
				WarnThresholdPct: 80,
				Action:           ActionBlock,
			},
			dimension: chainBudgetHopDimension,
			key:       id + ":" + hopKey,
		})
	}
	return targets
}

func decorateChainBudgetDecision(decision BudgetDecision, tokens int64, costUSD float64) BudgetDecision {
	if decision.Allowed || (decision.Dimension != chainBudgetDimension && decision.Dimension != chainBudgetHopDimension) {
		return decision
	}
	delta := budgetDelta(BudgetRule{Unit: decision.Unit}, tokens, costUSD)
	used := decision.Used - delta
	if used < 0 {
		used = 0
	}
	decision.Description = fmt.Sprintf(
		"policy:budget:chain_exceeded used=%.6f reserved=%.6f limit=%.6f unit=%s",
		used, delta, decision.Limit, decision.Unit,
	)
	return decision
}

func chainReserveTokens(ctx RequestContext) int64 {
	if strings.EqualFold(strings.TrimSpace(ctx.ChainBudgetUnit), BudgetUnitCostUSD) {
		return 0
	}
	return chainBudgetMCPReserveTokens
}

func chainReserveCost(ctx RequestContext) float64 {
	if strings.EqualFold(strings.TrimSpace(ctx.ChainBudgetUnit), BudgetUnitCostUSD) {
		return chainBudgetMCPReserveCost
	}
	return 0
}

// CheckChainBudget reserves the MCP tool-call unit against the chain budget.
// Requests without a chain budget stay allowed.
func (t *Tracker) CheckChainBudget(ctx RequestContext) BudgetDecision {
	if t == nil {
		return BudgetDecision{Allowed: true, Description: "no budget"}
	}
	if strings.TrimSpace(ctx.ChainBudgetID) == "" || ctx.ChainBudgetLimit <= 0 {
		return BudgetDecision{Allowed: true, Description: "no budget"}
	}
	mode := ChainBudgetMode()
	if mode == chainBudgetModeOff {
		return BudgetDecision{Allowed: true, Description: "chain budget off"}
	}
	tokens := chainReserveTokens(ctx)
	cost := chainReserveCost(ctx)
	if mode == chainBudgetModeObserve {
		remaining, _, _, err := t.ChainBudgetRemaining(ctx.TenantID, ctx)
		if err != nil {
			log.Printf("[budget] chain observe remaining failed: %v", err)
			return BudgetDecision{Allowed: true, Description: "chain budget observe"}
		}
		need := float64(tokens)
		if cost > 0 {
			need = cost
		}
		if remaining < need {
			log.Printf("[budget] chain observe would deny tenant=%s budget=%s remaining=%.6f", ctx.TenantID, ctx.ChainBudgetID, remaining)
		}
		return BudgetDecision{Allowed: true, Description: "chain budget observe"}
	}
	return t.CheckBudget(ctx, tokens, cost)
}

// ChainBudgetRemaining returns leftover chain capacity after reserved and settled usage.
func (t *Tracker) ChainBudgetRemaining(tenantID string, ctx RequestContext) (remaining, used, limit float64, err error) {
	limit = ctx.ChainBudgetLimit
	if t == nil || strings.TrimSpace(ctx.ChainBudgetID) == "" || limit <= 0 {
		return limit, 0, limit, nil
	}
	unit := strings.ToLower(strings.TrimSpace(ctx.ChainBudgetUnit))
	if unit != BudgetUnitCostUSD {
		unit = BudgetUnitTokens
	}
	used, err = t.readBudgetUsedValue(tenantID, chainBudgetDimension, ctx.ChainBudgetID, BudgetPeriodTask, unit)
	if err != nil {
		return 0, 0, limit, err
	}
	remaining = limit - used
	if ctx.ChainBudgetHopLimit > 0 && strings.TrimSpace(ctx.ChainBudgetHopKey) != "" {
		hopUsed, hopErr := t.readBudgetUsedValue(tenantID, chainBudgetHopDimension, ctx.ChainBudgetID+":"+ctx.ChainBudgetHopKey, BudgetPeriodTask, unit)
		if hopErr != nil {
			return 0, 0, limit, hopErr
		}
		hopRemaining := ctx.ChainBudgetHopLimit - hopUsed
		if hopRemaining < remaining {
			remaining = hopRemaining
		}
	}
	if remaining < 0 {
		remaining = 0
	}
	return remaining, used, limit, nil
}

func chainReserveTTL() time.Duration {
	raw := strings.TrimSpace(os.Getenv("GATEWAY_CHAIN_BUDGET_RESERVE_TTL_SEC"))
	if raw == "" {
		return time.Duration(defaultChainReserveTTLSec) * time.Second
	}
	sec, err := strconv.Atoi(raw)
	if err != nil || sec < 0 {
		return time.Duration(defaultChainReserveTTLSec) * time.Second
	}
	return time.Duration(sec) * time.Second
}

func (t *Tracker) reclaimStaleChainReservations() {
	if t == nil || !t.budgetDatabaseRequired || t.budgetDatabase == nil || t.budgetDatabase.DB == nil {
		return
	}
	if ChainBudgetMode() != chainBudgetModeEnforce {
		return
	}
	ttl := chainReserveTTL()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	rows, err := t.budgetDatabase.QueryContext(ctx, `SELECT receipt_id, tenant_id, lines_json, created_at
		FROM gateway_budget_reservations WHERE state = 'reserved'`)
	if err != nil {
		return
	}
	defer rows.Close()
	cutoff := time.Now().UTC().Add(-ttl)
	type stale struct {
		id, tenant, lines string
	}
	var pending []stale
	for rows.Next() {
		var id, tenant, lines string
		var created time.Time
		if scanErr := rows.Scan(&id, &tenant, &lines, &created); scanErr != nil {
			return
		}
		if ttl > 0 && created.After(cutoff) {
			continue
		}
		if !chainBudgetLinesContainChain(lines) {
			continue
		}
		pending = append(pending, stale{id: id, tenant: tenant, lines: lines})
	}
	for _, item := range pending {
		receipt := &BudgetReceipt{ID: item.id, database: true}
		if err := t.finishBudgetDatabase(receipt, 0, 0, true); err != nil {
			log.Printf("[budget] reclaim stale chain reservation %s: %v", item.id, err)
		}
	}
}

func chainBudgetLinesContainChain(linesJSON string) bool {
	var lines []budgetStoredLine
	if err := json.Unmarshal([]byte(linesJSON), &lines); err != nil {
		return strings.Contains(linesJSON, `"dimension":"chain"`)
	}
	for _, line := range lines {
		if line.Dimension == chainBudgetDimension || line.Dimension == chainBudgetHopDimension {
			return true
		}
	}
	return false
}
