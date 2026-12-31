package metering

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

const pointsPerUSD = 1_000_000

// UsageStore is the real metering backend: database when Handle is set, otherwise jsonl.
type UsageStore struct {
	DB       *database.Handle
	FilePath string
}

// UsageFilter restricts rows to one credential subject.
type UsageFilter struct {
	TenantID   string
	UserID     string
	APITokenID int64
	AuthViaPAT bool
}

// ModelUsage is usage aggregated by model.
type ModelUsage struct {
	Model        string  `json:"model"`
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	TotalTokens  int64   `json:"total_tokens"`
	CostUSD      float64 `json:"cost_usd"`
	Points       float64 `json:"points"`
}

// AgentUsage is usage aggregated by billing agent.
type AgentUsage struct {
	AgentID      string  `json:"agent_id"`
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	TotalTokens  int64   `json:"total_tokens"`
	CostUSD      float64 `json:"cost_usd"`
	Points       float64 `json:"points"`
}

// UsageSummary is the caller-scoped usage view.
type UsageSummary struct {
	InputTokens  int64        `json:"input_tokens"`
	OutputTokens int64        `json:"output_tokens"`
	TotalTokens  int64        `json:"total_tokens"`
	CostUSD      float64      `json:"cost_usd"`
	Points       float64      `json:"points"`
	ByModel      []ModelUsage `json:"by_model"`
	ByAgent      []AgentUsage `json:"by_agent"`
}

// PointsFromStoredCost derives points from the cost already written at request time.
func PointsFromStoredCost(costUSD float64) float64 {
	return costUSD * pointsPerUSD
}

// QueryUsage reads persisted usage for one credential. It never recomputes cost.
func QueryUsage(ctx context.Context, store UsageStore, filter UsageFilter) (UsageSummary, error) {
	rows, err := loadUsageRows(ctx, store, filter)
	if err != nil {
		return UsageSummary{}, err
	}
	return aggregateUsage(rows), nil
}

func loadUsageRows(ctx context.Context, store UsageStore, filter UsageFilter) ([]UsageRecord, error) {
	if store.DB != nil && store.DB.DB != nil {
		return loadUsageRowsDB(ctx, store.DB, filter)
	}
	if strings.TrimSpace(store.FilePath) == "" {
		return nil, fmt.Errorf("usage store unavailable")
	}
	return loadUsageRowsFile(store.FilePath, filter)
}

func loadUsageRowsFile(path string, filter UsageFilter) ([]UsageRecord, error) {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("usage store unavailable")
	}
	defer f.Close()
	out := make([]UsageRecord, 0)
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var rec UsageRecord
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			continue
		}
		if !usageRowMatches(rec, filter) {
			continue
		}
		out = append(out, rec)
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("usage store unavailable")
	}
	return out, nil
}

func loadUsageRowsDB(ctx context.Context, handle *database.Handle, filter UsageFilter) ([]UsageRecord, error) {
	query := `
		select model, coalesce(billing_agent_id, ''), input_tokens, output_tokens, total_tokens, cost_usd
		from usage_records
		where tenant_id = ?`
	args := []any{strings.TrimSpace(filter.TenantID)}
	if filter.AuthViaPAT && filter.APITokenID > 0 {
		query += ` and api_token_id = ?`
		args = append(args, filter.APITokenID)
	} else {
		query += ` and user_id = ?`
		args = append(args, strings.TrimSpace(filter.UserID))
	}
	rows, err := handle.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("usage store unavailable")
	}
	defer rows.Close()
	out := make([]UsageRecord, 0)
	for rows.Next() {
		var rec UsageRecord
		if err := rows.Scan(&rec.Model, &rec.BillingAgentID, &rec.InputTokens, &rec.OutputTokens, &rec.TotalTokens, &rec.CostUSD); err != nil {
			return nil, fmt.Errorf("usage store unavailable")
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("usage store unavailable")
	}
	return out, nil
}

func usageRowMatches(rec UsageRecord, filter UsageFilter) bool {
	if strings.TrimSpace(filter.TenantID) != "" && rec.TenantID != filter.TenantID {
		return false
	}
	if filter.AuthViaPAT && filter.APITokenID > 0 {
		return rec.APITokenID == filter.APITokenID
	}
	return rec.UserID == filter.UserID
}

func aggregateUsage(rows []UsageRecord) UsageSummary {
	summary := UsageSummary{
		ByModel: []ModelUsage{},
		ByAgent: []AgentUsage{},
	}
	modelIdx := map[string]int{}
	agentIdx := map[string]int{}
	for _, rec := range rows {
		summary.InputTokens += int64(rec.InputTokens)
		summary.OutputTokens += int64(rec.OutputTokens)
		summary.TotalTokens += int64(rec.TotalTokens)
		summary.CostUSD += rec.CostUSD

		model := rec.Model
		if i, ok := modelIdx[model]; ok {
			summary.ByModel[i].InputTokens += int64(rec.InputTokens)
			summary.ByModel[i].OutputTokens += int64(rec.OutputTokens)
			summary.ByModel[i].TotalTokens += int64(rec.TotalTokens)
			summary.ByModel[i].CostUSD += rec.CostUSD
		} else {
			modelIdx[model] = len(summary.ByModel)
			summary.ByModel = append(summary.ByModel, ModelUsage{
				Model:        model,
				InputTokens:  int64(rec.InputTokens),
				OutputTokens: int64(rec.OutputTokens),
				TotalTokens:  int64(rec.TotalTokens),
				CostUSD:      rec.CostUSD,
			})
		}

		agent := rec.BillingAgentID
		if i, ok := agentIdx[agent]; ok {
			summary.ByAgent[i].InputTokens += int64(rec.InputTokens)
			summary.ByAgent[i].OutputTokens += int64(rec.OutputTokens)
			summary.ByAgent[i].TotalTokens += int64(rec.TotalTokens)
			summary.ByAgent[i].CostUSD += rec.CostUSD
		} else {
			agentIdx[agent] = len(summary.ByAgent)
			summary.ByAgent = append(summary.ByAgent, AgentUsage{
				AgentID:      agent,
				InputTokens:  int64(rec.InputTokens),
				OutputTokens: int64(rec.OutputTokens),
				TotalTokens:  int64(rec.TotalTokens),
				CostUSD:      rec.CostUSD,
			})
		}
	}
	summary.Points = PointsFromStoredCost(summary.CostUSD)
	for i := range summary.ByModel {
		summary.ByModel[i].Points = PointsFromStoredCost(summary.ByModel[i].CostUSD)
	}
	for i := range summary.ByAgent {
		summary.ByAgent[i].Points = PointsFromStoredCost(summary.ByAgent[i].CostUSD)
	}
	return summary
}
