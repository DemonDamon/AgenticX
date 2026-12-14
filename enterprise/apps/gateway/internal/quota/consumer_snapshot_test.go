package quota

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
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

func TestConsumerSnapshotPartialDiscarded(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	// agentUsers missing: an incomplete snapshot must not read as "cleared".
	raw := `{"defaults":{"role":{},"model":{}},"users":{},"departments":{},"consumerV1":{"tenantId":"tenant-a","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{}}}`
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	tracker := NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
	if got := tracker.loadConfig().ConsumerSnapshotFor("tenant-a"); got != nil {
		t.Fatalf("partial snapshot must be discarded, got %+v", got)
	}
}

func TestConsumerSnapshotLastGoodFallback(t *testing.T) {
	t.Setenv("DEFAULT_TENANT_ID", "")
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "quotas.json")
	withSnap := `{"defaults":{"role":{},"model":{}},"users":{"U1":{"monthlyTokens":7,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-a","timeZone":"Asia/Shanghai","agentLimits":{"AGT1":{"monthlyTokens":5,"action":"block"}},"agentUserDefaults":{},"agentUsers":{}}}`
	// Base rules present but consumerV1 partial (agentUsers missing): the
	// whole last-good config must win over this partial load.
	without := `{"defaults":{"role":{},"model":{}},"users":{"U2":{"monthlyTokens":9,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-a","timeZone":"Asia/Shanghai","agentLimits":{}}}`
	if err := os.WriteFile(cfgPath, []byte(withSnap), 0o600); err != nil {
		t.Fatal(err)
	}
	tracker := NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
	if got := tracker.loadConfig().ConsumerSnapshotFor("tenant-a"); got == nil {
		t.Fatal("expected snapshot on first load")
	}
	if err := os.WriteFile(cfgPath, []byte(without), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded := tracker.loadConfig()
	if got := loaded.ConsumerSnapshotFor("tenant-a"); got == nil {
		t.Fatal("last good snapshot must survive within the grace window")
	}
	if rule, ok := loaded.Users["U1"]; !ok || rule.MonthlyTokens != 7 {
		t.Fatalf("full last-good config must retain base rules, got users=%+v", loaded.Users)
	}
	// A structurally complete snapshot with an invalid timezone must not
	// replace the last-good config either.
	badTZ := `{"defaults":{"role":{},"model":{}},"users":{"U2":{"monthlyTokens":9,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-a","timeZone":"","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	if err := os.WriteFile(cfgPath, []byte(badTZ), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded = tracker.loadConfig()
	if got := loaded.ConsumerSnapshotFor("tenant-a"); got == nil || got.TimeZone != "Asia/Shanghai" {
		t.Fatalf("invalid-timezone snapshot must fall back to last-good, got %+v", got)
	}

	// A complete snapshot for a different tenant must not replace or be
	// returned over the fresh last-good config for the current tenant.
	otherTenant := `{"defaults":{"role":{},"model":{}},"users":{"U9":{"monthlyTokens":99,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-b","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	if err := os.WriteFile(cfgPath, []byte(otherTenant), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded = tracker.loadConfig()
	if got := loaded.ConsumerSnapshotFor("tenant-a"); got == nil {
		t.Fatal("wrong-tenant snapshot must fall back to the tenant's last-good config")
	}

	// A successful legacy load without consumerV1 is a valid new config:
	// it must not be overridden by the last-good consumer config.
	plain := `{"defaults":{"role":{},"model":{}},"users":{"U3":{"monthlyTokens":3,"action":"block"}},"departments":{}}`
	if err := os.WriteFile(cfgPath, []byte(plain), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded = tracker.loadConfig()
	if got := loaded.ConsumerSnapshotFor("tenant-a"); got != nil {
		t.Fatalf("valid legacy config must not be overridden by last-good, got snapshot %+v", got)
	}
	if rule, ok := loaded.Users["U3"]; !ok || rule.MonthlyTokens != 3 {
		t.Fatalf("valid legacy config must win, got users=%+v", loaded.Users)
	}
	// A bad-timezone snapshot after the legacy success must fall back to
	// the newer legacy base config, not the older consumer config.
	badTZ2 := `{"defaults":{"role":{},"model":{}},"users":{"U2":{"monthlyTokens":9,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-a","timeZone":"","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	if err := os.WriteFile(cfgPath, []byte(badTZ2), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded = tracker.loadConfig()
	if rule, ok := loaded.Users["U3"]; !ok || rule.MonthlyTokens != 3 {
		t.Fatalf("bad-snapshot fallback must keep newest base rules, got users=%+v", loaded.Users)
	}
	if got := loaded.ConsumerSnapshotFor("tenant-a"); got != nil {
		t.Fatalf("legacy base config has no consumer snapshot, got %+v", got)
	}

	// A later load failure must fall back to the last successful (legacy)
	// base config, not resurrect the older consumer-carrying config.
	if err := os.WriteFile(cfgPath, []byte("{corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	loaded = tracker.loadConfig()
	if got := loaded.ConsumerSnapshotFor("tenant-a"); got != nil {
		t.Fatalf("legacy success must replace consumer fallback, got snapshot %+v", got)
	}
	if rule, ok := loaded.Users["U3"]; !ok || rule.MonthlyTokens != 3 {
		t.Fatalf("failure after legacy success must keep legacy base rules, got users=%+v", loaded.Users)
	}
	tracker.consumerMu.Lock()
	tracker.lastGoodAt = tracker.lastGoodAt.Add(-2 * time.Minute)
	tracker.lastGoodBaseAt = tracker.lastGoodBaseAt.Add(-2 * time.Minute)
	tracker.consumerMu.Unlock()
	if got := tracker.loadConfig().ConsumerSnapshotFor("tenant-a"); got != nil {
		t.Fatalf("stale last-good snapshot must expire, got %+v", got)
	}
}

func TestConsumerSnapshotRemoteCacheKeepsFallback(t *testing.T) {
	t.Setenv("DEFAULT_TENANT_ID", "")
	good := `{"defaults":{"role":{},"model":{}},"users":{"U1":{"monthlyTokens":7,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-a","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	wrong := `{"defaults":{"role":{},"model":{}},"users":{"U9":{"monthlyTokens":99,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-b","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	var body atomic.Value
	body.Store(good)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body.Load().(string)))
	}))
	defer srv.Close()

	dir := t.TempDir()
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), filepath.Join(dir, "usage.json"), nil)
	tracker.remoteURL = srv.URL
	if got := tracker.loadConfig().ConsumerSnapshotFor("tenant-a"); got == nil {
		t.Fatal("expected tenant-a snapshot on first remote load")
	}
	// Force a refetch; the remote now serves a different tenant.
	body.Store(wrong)
	tracker.remoteMu.Lock()
	tracker.remoteFetched = time.Now().Add(-11 * time.Second)
	tracker.remoteMu.Unlock()
	if got := tracker.loadConfig().ConsumerSnapshotFor("tenant-a"); got == nil {
		t.Fatal("wrong-tenant refetch must fall back to tenant-a last-good")
	}
	// Immediate re-read hits the remote cache: tenant consistency must
	// still hold instead of returning the cached wrong-tenant config.
	if got := tracker.loadConfig().ConsumerSnapshotFor("tenant-a"); got == nil {
		t.Fatal("cached wrong-tenant snapshot must still fall back to tenant-a")
	}
}

func TestConsumerSnapshotColdStartWrongTenantDoesNotStick(t *testing.T) {
	t.Setenv("DEFAULT_TENANT_ID", "tenant-a")
	good := `{"defaults":{"role":{},"model":{}},"users":{},"departments":{},"consumerV1":{"tenantId":"tenant-a","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	wrong := `{"defaults":{"role":{},"model":{}},"users":{"U9":{"monthlyTokens":99,"action":"block"}},"departments":{},"consumerV1":{"tenantId":"tenant-b","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{},"agentUsers":{}}}`
	var body atomic.Value
	body.Store(wrong)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body.Load().(string)))
	}))
	defer srv.Close()

	dir := t.TempDir()
	tracker := NewTracker(filepath.Join(dir, "quotas.json"), filepath.Join(dir, "usage.json"), nil)
	tracker.remoteURL = srv.URL
	// Cold start adopts nothing: with no fallback available, the
	// wrong-tenant config must not be returned at all — neither its
	// snapshot nor its base rules.
	loaded := tracker.loadConfig()
	if got := loaded.ConsumerSnapshotFor("tenant-a"); got != nil {
		t.Fatalf("tenant-a must not resolve from a tenant-b snapshot: %+v", got)
	}
	if len(loaded.Users) != 0 {
		t.Fatalf("wrong-tenant base rules must not be adopted, got users=%+v", loaded.Users)
	}
	// Remote recovers to the expected tenant: accepted immediately.
	body.Store(good)
	tracker.remoteMu.Lock()
	tracker.remoteFetched = time.Now().Add(-11 * time.Second)
	tracker.remoteMu.Unlock()
	if got := tracker.loadConfig().ConsumerSnapshotFor("tenant-a"); got == nil {
		t.Fatal("correct tenant snapshot after recovery must be accepted")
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
