package quota

import (
	"os"
	"path/filepath"
	"testing"
)

func TestConsumerSnapshotParsing(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	raw := `{
	  "defaults": {"role": {"staff": {"monthlyTokens": 600000, "action": "warn"}}, "model": {}},
	  "users": {}, "departments": {},
	  "consumerV1": {
	    "tenantId": "tenant-a",
	    "timeZone": "Asia/Shanghai",
	    "agentLimits": {"AGT1": {"monthlyTokens": 5000, "dailyTokens": 100, "tpm": 50, "action": "block"}},
	    "agentUserDefaults": {"AGT1": {"dailyTokens": 10, "weeklyTokens": 20, "monthlyTokens": 30}},
	    "agentUsers": {"AGT1": {"U1": {"dailyTokens": 1, "weeklyTokens": 2, "monthlyTokens": 3}}}
	  }
	}`
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	tracker := NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
	cfg := tracker.loadConfig()

	snap := cfg.ConsumerSnapshotFor("tenant-a")
	if snap == nil {
		t.Fatal("expected snapshot for owning tenant")
	}
	if snap.TimeZone != "Asia/Shanghai" {
		t.Fatalf("timezone = %q", snap.TimeZone)
	}
	limit, ok := snap.AgentLimits["AGT1"]
	if !ok || limit.MonthlyTokens != 5000 || limit.DailyTokens != 100 || limit.TPM != 50 {
		t.Fatalf("agent limit = %+v ok=%v", limit, ok)
	}
	def, ok := snap.AgentUserDefaults["AGT1"]
	if !ok || def.MonthlyTokens != 30 || def.DailyTokens != 10 {
		t.Fatalf("agent user default = %+v ok=%v", def, ok)
	}
	usr, ok := snap.AgentUsers["AGT1"]["U1"]
	if !ok || usr.MonthlyTokens != 3 {
		t.Fatalf("agent user override = %+v ok=%v", usr, ok)
	}
	if got := cfg.ConsumerSnapshotFor("tenant-b"); got != nil {
		t.Fatalf("cross-tenant snapshot must be nil, got %+v", got)
	}
}

func TestConsumerSnapshotAbsentInLegacyConfig(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	raw := `{"defaults": {"role": {"staff": {"monthlyTokens": 1, "action": "warn"}}, "model": {}}, "users": {}, "departments": {}}`
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	tracker := NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
	cfg := tracker.loadConfig()
	if got := cfg.ConsumerSnapshotFor("tenant-a"); got != nil {
		t.Fatalf("legacy config snapshot = %+v, want nil", got)
	}
}
