package quota

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

var ErrUnsupportedSubject = errors.New("unsupported_subject")

// ResetSubject identifies one quota principal inside a tenant.
type ResetSubject struct {
	TenantID string
	Kind     string
	ID       string
}

// ResetWindow is one cleared counter snapshot.
type ResetWindow struct {
	ScopeType string `json:"scope_type"`
	ScopeID   string `json:"scope_id"`
	Period    string `json:"period"`
	Used      int64  `json:"used"`
}

// ResetBudget is one cleared budget row snapshot.
type ResetBudget struct {
	Dimension string  `json:"dimension"`
	Key       string  `json:"key"`
	Period    string  `json:"period"`
	Unit      string  `json:"unit"`
	Used      float64 `json:"used"`
}

// ResetBefore is the usage captured immediately before a period reset.
type ResetBefore struct {
	MonthlyTokens int64         `json:"monthly_tokens"`
	Windows       []ResetWindow `json:"windows"`
	Budget        []ResetBudget `json:"budget"`
}

func monthlyUserEpochKey(userID, period string) string {
	return "monthly_user::" + userID + "::" + period
}

func budgetEpochKey(dimension, key, period, unit string) string {
	return "budget::" + dimension + "::" + key + "::" + period + "::" + unit
}

func (t *Tracker) currentEpoch(key string) uint64 {
	if t == nil {
		return 0
	}
	t.resetMu.Lock()
	defer t.resetMu.Unlock()
	if t.resetEpochs == nil {
		return 0
	}
	return t.resetEpochs[key]
}

func (t *Tracker) bumpEpoch(key string) {
	if t == nil || key == "" {
		return
	}
	t.resetMu.Lock()
	defer t.resetMu.Unlock()
	if t.resetEpochs == nil {
		t.resetEpochs = map[string]uint64{}
	}
	t.resetEpochs[key]++
}

func (t *Tracker) stampReservationLine(line *ReservationLine) {
	if t == nil || line == nil {
		return
	}
	line.Epoch = t.currentEpoch(reservationEpochKey(*line))
}

func reservationEpochKey(line ReservationLine) string {
	if line.Kind == "monthly_user" {
		return monthlyUserEpochKey(line.UserID, line.Period)
	}
	if line.Key.valid() {
		return line.Key.cacheKey()
	}
	return ""
}

func (t *Tracker) reservationEpochStale(line ReservationLine) bool {
	key := reservationEpochKey(line)
	if key == "" {
		return false
	}
	return line.Epoch < t.currentEpoch(key)
}

func (t *Tracker) stampBudgetLine(line *BudgetReceiptLine) {
	if t == nil || line == nil {
		return
	}
	line.Epoch = t.currentEpoch(budgetEpochKey(line.Dimension, line.Key, line.Period, line.Unit))
}

func (t *Tracker) budgetEpochStale(line BudgetReceiptLine) bool {
	return line.Epoch < t.currentEpoch(budgetEpochKey(line.Dimension, line.Key, line.Period, line.Unit))
}

// ResetPeriodUsage zeros the current-period counters for one subject and
// returns the usage observed immediately before the reset.
func (t *Tracker) ResetPeriodUsage(subj ResetSubject) (ResetBefore, error) {
	if t == nil {
		return ResetBefore{}, errors.New("quota tracker unavailable")
	}
	kind := strings.TrimSpace(subj.Kind)
	id := strings.TrimSpace(subj.ID)
	tenantID := strings.TrimSpace(subj.TenantID)
	if tenantID == "" || id == "" {
		return ResetBefore{}, errors.New("tenant_id and subject_id required")
	}
	switch kind {
	case "user", "dept", "tenant", "pat", "agent":
	default:
		return ResetBefore{}, ErrUnsupportedSubject
	}

	before := ResetBefore{Windows: []ResetWindow{}, Budget: []ResetBudget{}}
	now := requestCountNow()
	month := now.UTC().Format("2006-01")
	day := requestWindowPeriod("day", now)
	week := requestWindowPeriod("week", now)

	switch kind {
	case "user":
		used, err := t.resetMonthlyUser(id, month)
		if err != nil {
			return ResetBefore{}, err
		}
		before.MonthlyTokens = used
		before.Windows = append(before.Windows, t.resetIdentityWindows(tenantID, "user::"+id, day, week)...)
		before.Windows = append(before.Windows, t.resetConsumerPersonal(tenantID, id)...)
		budget, err := t.resetBudgetDimension(tenantID, "user", id)
		if err != nil {
			return ResetBefore{}, err
		}
		before.Budget = budget
	case "dept":
		used, windows, err := t.resetPoolScope(tenantID, PoolScopeDept, id, month)
		if err != nil {
			return ResetBefore{}, err
		}
		before.MonthlyTokens = used
		before.Windows = append(before.Windows, windows...)
		before.Windows = append(before.Windows, t.resetIdentityWindows(tenantID, "dept::"+id, day, week)...)
		budget, err := t.resetBudgetDimension(tenantID, "dept", id)
		if err != nil {
			return ResetBefore{}, err
		}
		before.Budget = budget
	case "tenant":
		used, windows, err := t.resetPoolScope(tenantID, PoolScopeTenant, tenantID, month)
		if err != nil {
			return ResetBefore{}, err
		}
		before.MonthlyTokens = used
		before.Windows = append(before.Windows, windows...)
		before.Windows = append(before.Windows, t.resetIdentityWindows(tenantID, "tenant::"+id, day, week)...)
		for _, dim := range []string{"tenant", "company"} {
			budget, err := t.resetBudgetDimension(tenantID, dim, tenantID)
			if err != nil {
				return ResetBefore{}, err
			}
			before.Budget = append(before.Budget, budget...)
		}
	case "pat":
		before.Windows = append(before.Windows, t.resetIdentityWindows(tenantID, "pat::"+id, day, week)...)
	case "agent":
		used, err := t.resetMonthlyUser("agent:"+id, month)
		if err != nil {
			return ResetBefore{}, err
		}
		before.MonthlyTokens = used
		before.Windows = append(before.Windows, t.resetAgentWindows(tenantID, id)...)
		budget, err := t.resetBudgetDimension(tenantID, "agent", id)
		if err != nil {
			return ResetBefore{}, err
		}
		before.Budget = budget
	}
	if t.requestCounter != nil {
		identity := kind + "::" + id
		if kind == "tenant" {
			identity = "tenant::" + tenantID
		}
		before.Windows = append(before.Windows, t.requestCounter.ResetIdentity(tenantID, identity)...)
	}
	return before, nil
}

func (t *Tracker) resetMonthlyUser(userID, month string) (int64, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	unlock, ok := t.lockUsageFile()
	if !ok {
		return 0, errors.New("quota usage lock failed")
	}
	defer unlock()
	rows := []usageRow{}
	raw, err := os.ReadFile(t.usagePath)
	if err != nil && !os.IsNotExist(err) {
		return 0, err
	}
	if err == nil && len(raw) > 0 {
		if err = json.Unmarshal(raw, &rows); err != nil {
			return 0, errors.New("invalid quota usage file")
		}
	}
	before := int64(0)
	found := false
	for i := range rows {
		if rows[i].UserID == userID && rows[i].Month == month {
			before = rows[i].UsedTotal
			rows[i].UsedTotal = 0
			found = true
			break
		}
	}
	key := cacheKey(userID, month)
	if cached, ok := t.usageCache[key]; ok && cached > before {
		before = cached
	}
	if found || before > 0 {
		if !found {
			rows = append(rows, usageRow{UserID: userID, Month: month, UsedTotal: 0})
		}
		if !t.writeUsage(rows) {
			return before, errors.New("quota usage persist failed")
		}
	}
	t.usageCache[key] = 0
	t.bumpEpoch(monthlyUserEpochKey(userID, month))
	return before, nil
}

func (t *Tracker) resetIdentityWindows(tenantID, identity, day, week string) []ResetWindow {
	out := []ResetWindow{}
	for _, item := range []struct {
		scope  string
		period string
	}{{tokenScopeDay, day}, {tokenScopeWeek, week}} {
		key := PoolKey{TenantID: tenantID, ScopeType: item.scope, ScopeID: identity, Period: item.period}
		if win, ok := t.resetPoolKey(key); ok {
			out = append(out, win)
		}
	}
	return out
}

func (t *Tracker) resetPoolScope(tenantID, scopeType, scopeID, period string) (int64, []ResetWindow, error) {
	key := PoolKey{TenantID: tenantID, ScopeType: scopeType, ScopeID: scopeID, Period: period}
	win, ok := t.resetPoolKey(key)
	if !ok {
		if t.poolCounter == nil {
			return 0, nil, nil
		}
		if _, unavailable := t.poolCounter.(unavailablePoolCounter); unavailable {
			return 0, nil, errors.New("quota pool unavailable")
		}
		return 0, nil, nil
	}
	return win.Used, []ResetWindow{win}, nil
}

func (t *Tracker) resetPoolKey(key PoolKey) (ResetWindow, bool) {
	resetter, ok := t.poolCounter.(resettablePoolCounter)
	if !ok || t.poolCounter == nil {
		return ResetWindow{}, false
	}
	before, err := resetter.Reset(key)
	if err != nil {
		return ResetWindow{}, false
	}
	t.bumpEpoch(key.cacheKey())
	if before == 0 {
		return ResetWindow{ScopeType: key.ScopeType, ScopeID: key.ScopeID, Period: key.Period, Used: 0}, true
	}
	return ResetWindow{ScopeType: key.ScopeType, ScopeID: key.ScopeID, Period: key.Period, Used: before}, true
}

func (t *Tracker) resetConsumerPersonal(tenantID, userID string) []ResetWindow {
	return t.resetMatchingPoolRows(tenantID, func(row poolUsageRow) bool {
		return strings.HasPrefix(row.ScopeType, "au_") && strings.HasSuffix(row.ScopeID, ":"+userID)
	})
}

func (t *Tracker) resetAgentWindows(tenantID, agentID string) []ResetWindow {
	return t.resetMatchingPoolRows(tenantID, func(row poolUsageRow) bool {
		if strings.HasPrefix(row.ScopeType, "ag_") && row.ScopeID == agentID {
			return true
		}
		return strings.HasPrefix(row.ScopeType, "au_") && strings.HasPrefix(row.ScopeID, agentID+":")
	})
}

func (t *Tracker) resetMatchingPoolRows(tenantID string, match func(poolUsageRow) bool) []ResetWindow {
	lister, ok := t.poolCounter.(resettablePoolCounter)
	if !ok {
		return nil
	}
	rows, err := lister.List(tenantID)
	if err != nil {
		return nil
	}
	out := []ResetWindow{}
	for _, row := range rows {
		if !match(row) {
			continue
		}
		key := PoolKey{TenantID: row.TenantID, ScopeType: row.ScopeType, ScopeID: row.ScopeID, Period: row.Period}
		if win, ok := t.resetPoolKey(key); ok {
			out = append(out, win)
		}
	}
	return out
}

func currentBudgetPeriods() []string {
	at := budgetUsageNow().UTC()
	return []string{
		budgetPeriodKey(BudgetPeriodDay, at),
		budgetPeriodKey(BudgetPeriodWeek, at),
		budgetPeriodKey(BudgetPeriodMonth, at),
	}
}

func (t *Tracker) resetBudgetDimension(tenantID, dimension, key string) ([]ResetBudget, error) {
	periods := currentBudgetPeriods()
	if t.budgetDatabaseRequired {
		return t.resetBudgetDimensionDatabase(tenantID, dimension, key, periods)
	}
	return t.resetBudgetDimensionFile(dimension, key, periods)
}

func (t *Tracker) resetBudgetDimensionFile(dimension, key string, periods []string) ([]ResetBudget, error) {
	unlock, lockOK := t.lockBudgetUsageFile()
	if !lockOK {
		return nil, errors.New("budget usage lock failed")
	}
	defer unlock()
	rows, err := t.readBudgetUsageStrict()
	if err != nil {
		return nil, err
	}
	periodSet := map[string]bool{}
	for _, period := range periods {
		periodSet[period] = true
	}
	out := []ResetBudget{}
	changed := false
	for i := range rows {
		if rows[i].Dimension != dimension || rows[i].Key != key || !periodSet[rows[i].Period] {
			continue
		}
		if rows[i].Used != 0 {
			out = append(out, ResetBudget{Dimension: rows[i].Dimension, Key: rows[i].Key, Period: rows[i].Period, Unit: rows[i].Unit, Used: rows[i].Used})
		}
		rows[i].Used = 0
		changed = true
		t.bumpEpoch(budgetEpochKey(rows[i].Dimension, rows[i].Key, rows[i].Period, rows[i].Unit))
	}
	if changed && !t.writeBudgetUsage(rows) {
		return nil, errors.New("budget usage persist failed")
	}
	return out, nil
}

func (t *Tracker) resetBudgetDimensionDatabase(tenantID, dimension, key string, periods []string) ([]ResetBudget, error) {
	if t.budgetDatabase == nil || t.budgetDatabase.DB == nil {
		return nil, errors.New("budget database unavailable")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	tx, err := t.budgetDatabase.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	out := []ResetBudget{}
	bind := func(q string) string { v, _ := database.Rebind(t.budgetDatabase.Dialect, q); return v }
	for _, period := range periods {
		rows, err := tx.QueryContext(ctx, bind(`
SELECT unit, used_value FROM gateway_budget_usage
WHERE tenant_id=? AND dimension=? AND dimension_key=? AND period=?
FOR UPDATE`), tenantID, dimension, key, period)
		if err != nil {
			return nil, err
		}
		type unitUsed struct {
			unit string
			used float64
		}
		found := []unitUsed{}
		for rows.Next() {
			var item unitUsed
			if err := rows.Scan(&item.unit, &item.used); err != nil {
				_ = rows.Close()
				return nil, err
			}
			found = append(found, item)
		}
		_ = rows.Close()
		for _, item := range found {
			if item.used != 0 {
				out = append(out, ResetBudget{Dimension: dimension, Key: key, Period: period, Unit: item.unit, Used: item.used})
			}
			if _, err := t.budgetTxExec(ctx, tx, `UPDATE gateway_budget_usage SET used_value=0, updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND dimension=? AND dimension_key=? AND period=? AND unit=?`, tenantID, dimension, key, period, item.unit); err != nil {
				return nil, err
			}
			t.bumpEpoch(budgetEpochKey(dimension, key, period, item.unit))
		}
	}
	resRows, err := tx.QueryContext(ctx, bind(`SELECT receipt_id, lines_json FROM gateway_budget_reservations WHERE tenant_id=? AND state='reserved' FOR UPDATE`), tenantID)
	if err != nil {
		return nil, err
	}
	ids := []string{}
	for resRows.Next() {
		var receiptID, linesJSON string
		if err := resRows.Scan(&receiptID, &linesJSON); err != nil {
			_ = resRows.Close()
			return nil, err
		}
		var lines []budgetStoredLine
		if err := json.Unmarshal([]byte(linesJSON), &lines); err != nil {
			continue
		}
		for _, line := range lines {
			if line.Dimension == dimension && line.Key == key {
				ids = append(ids, receiptID)
				break
			}
		}
	}
	_ = resRows.Close()
	for _, receiptID := range ids {
		if _, err := t.budgetTxExec(ctx, tx, `UPDATE gateway_budget_reservations SET state='reset', updated_at=CURRENT_TIMESTAMP WHERE receipt_id=? AND state='reserved'`, receiptID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return out, nil
}
