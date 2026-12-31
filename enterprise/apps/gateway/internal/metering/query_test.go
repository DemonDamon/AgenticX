package metering

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPointsUseStoredCostNotCurrentMultiplier(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "usage.jsonl")
	line := `{"ID":"u1","TenantID":"t1","UserID":"user-a","APITokenID":0,"Provider":"p","Model":"m1","Route":"third-party","TimeBucket":"2026-12-30T00:00:00Z","InputTokens":10,"OutputTokens":5,"TotalTokens":15,"CostUSD":0.002,"BillingAgentID":"agent-1"}` + "\n"
	if err := os.WriteFile(path, []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	table := loadTestTable(t, `
default:
  input: 0.000001
  output: 0.000002
  billing_multiplier: 9
`)
	_ = table.ComputeCost("m1", usage(10, 5), CostContext{At: time.Now().UTC()})

	got, err := QueryUsage(context.Background(), UsageStore{FilePath: path}, UsageFilter{
		TenantID: "t1",
		UserID:   "user-a",
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Points != 2000 {
		t.Fatalf("points=%v, want 2000 derived from stored cost 0.002", got.Points)
	}
	if got.CostUSD != 0.002 {
		t.Fatalf("cost=%v, want stored 0.002", got.CostUSD)
	}
}
