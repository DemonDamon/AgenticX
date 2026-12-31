package quota

import (
	"sync"
	"sync/atomic"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

func TestChainBudgetDatabaseConcurrentReserveDoesNotExceed(t *testing.T) {
	for _, dialect := range []database.Dialect{database.MySQL, database.PostgreSQL} {
		t.Run(string(dialect), func(t *testing.T) {
			t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
			handle, state := budgetTestDatabase(t, dialect)
			dir := t.TempDir()
			cfg := writeBudgetConfig(t, dir, BudgetConfig{Version: 2})
			first := newBudgetDatabaseTracker(t, handle, dir, cfg)
			second := newBudgetDatabaseTracker(t, handle, dir, cfg)
			ctx := RequestContext{
				TenantID:          "tenant-chain",
				UserID:            "u1",
				ChainBudgetID:     "cb-db-concurrent",
				ChainBudgetUnit:   BudgetUnitTokens,
				ChainBudgetLimit:  100,
				ChainBudgetHopKey: "tok-root",
			}
			const workers = 8
			const each = 30
			var wg sync.WaitGroup
			var reserved atomic.Int64
			wg.Add(workers)
			for i := 0; i < workers; i++ {
				go func(i int) {
					defer wg.Done()
					tracker := first
					if i%2 == 1 {
						tracker = second
					}
					d := tracker.CheckBudget(ctx, each, 0)
					if d.Allowed {
						reserved.Add(each)
					}
				}(i)
			}
			wg.Wait()
			if reserved.Load() > 100 {
				t.Fatalf("%s concurrent reserved %d exceeds cap 100", dialect, reserved.Load())
			}
			state.mu.Lock()
			defer state.mu.Unlock()
			var chainUsed float64
			for key, value := range state.usage {
				if containsChainUsage(key) {
					chainUsed += value
				}
			}
			if chainUsed > 100 {
				t.Fatalf("%s ledger chain used=%v exceeds 100; usage=%v", dialect, chainUsed, state.usage)
			}
		})
	}
}

func containsChainUsage(key string) bool {
	return len(key) > 0 && (containsDimension(key, "chain") || containsDimension(key, "chainhop"))
}

func containsDimension(key, dimension string) bool {
	needle := "|" + dimension + "|"
	for i := 0; i+len(needle) <= len(key); i++ {
		if key[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}

func TestChainBudgetReclaimsStaleReservation(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	t.Setenv("GATEWAY_CHAIN_BUDGET_RESERVE_TTL_SEC", "0")
	handle, state := budgetTestDatabase(t, database.PostgreSQL)
	dir := t.TempDir()
	cfg := writeBudgetConfig(t, dir, BudgetConfig{Version: 2})
	tracker := newBudgetDatabaseTracker(t, handle, dir, cfg)
	ctx := RequestContext{
		TenantID:          "tenant-reclaim",
		UserID:            "u1",
		ChainBudgetID:     "cb-reclaim",
		ChainBudgetUnit:   BudgetUnitTokens,
		ChainBudgetLimit:  100,
		ChainBudgetHopKey: "tok-root",
	}
	first := tracker.CheckBudget(ctx, 40, 0)
	if !first.Allowed || first.Receipt == nil || first.Receipt.ID == "" {
		t.Fatalf("reserve: %+v", first)
	}
	state.mu.Lock()
	receipt := state.receipts[first.Receipt.ID]
	if receipt.state != "reserved" {
		state.mu.Unlock()
		t.Fatalf("state=%s", receipt.state)
	}
	state.mu.Unlock()

	second := tracker.CheckBudget(ctx, 10, 0)
	if !second.Allowed {
		t.Fatalf("after reclaim a new reserve should fit: %+v", second)
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.receipts[first.Receipt.ID].state != "rolled_back" {
		t.Fatalf("stale receipt state=%s", state.receipts[first.Receipt.ID].state)
	}
	var chainUsed float64
	for key, value := range state.usage {
		if containsChainUsage(key) {
			chainUsed += value
		}
	}
	if chainUsed != 10 {
		t.Fatalf("after reclaim+new reserve chain used=%v want 10; usage=%v", chainUsed, state.usage)
	}
}
