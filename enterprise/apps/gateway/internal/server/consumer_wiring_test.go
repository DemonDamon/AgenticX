package server

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/quota"
)

func consumerWiringTracker(t *testing.T, withSnapshot bool) *quota.Tracker {
	t.Helper()
	t.Setenv("GATEWAY_REMOTE_QUOTA_CONFIG_URL", "")
	dir := t.TempDir()
	raw := `{"defaults":{"role":{},"model":{}},"users":{},"departments":{}}`
	if withSnapshot {
		raw = `{"defaults":{"role":{},"model":{}},"users":{},"departments":{},"consumerV1":{"tenantId":"T","timeZone":"Asia/Shanghai","agentLimits":{},"agentUserDefaults":{"MAIN":{"monthlyTokens":100}},"agentUsers":{}}}`
	}
	cfgPath := filepath.Join(dir, "quotas.json")
	if err := os.WriteFile(cfgPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	return quota.NewTracker(cfgPath, filepath.Join(dir, "usage.json"), nil)
}

func TestApplyConsumerAttributionEnforceSetsQuotaContext(t *testing.T) {
	r := NewConsumerResolver(newContractResolver().store, map[int64]bool{9001: true}, ConsumerModeEnforce)
	srv := &Server{
		consumerResolver: r,
		quotaTracker:     consumerWiringTracker(t, true),
		logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	member := managedIdentity("S1", "MEM")
	member.DeploymentID = "ma-MEM-v2"
	got, err := srv.applyConsumerAttribution(context.Background(), member)
	if err != nil {
		t.Fatalf("enforce apply: %v", err)
	}
	if !got.ConsumerEnforced || got.BusinessUserID != "U1" || got.BillingAgentID != "MAIN" || got.ExecutionAgentID != "MEM" {
		t.Fatalf("identity attribution = %+v", got)
	}
	qctx := srv.quotaContext(got, "m")
	if qctx.Consumer == nil {
		t.Fatal("enforce must attach quota ConsumerContext")
	}
	if qctx.Consumer.BusinessUserID != "U1" || qctx.Consumer.BillingAgentID != "MAIN" || !qctx.Consumer.SnapshotRequired {
		t.Fatalf("quota consumer = %+v", qctx.Consumer)
	}
	// Credential identity remains the service PAT owner.
	if got.UserID != "SVC-OWNER" || got.APITokenID != 9001 {
		t.Fatalf("credential identity rewritten: %+v", got)
	}
}

func TestApplyConsumerAttributionObserveOnlyFillsAuditIdentity(t *testing.T) {
	r := NewConsumerResolver(newContractResolver().store, map[int64]bool{9001: true}, ConsumerModeObserve)
	srv := &Server{
		consumerResolver: r,
		quotaTracker:     consumerWiringTracker(t, true),
		logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	got, err := srv.applyConsumerAttribution(context.Background(), managedIdentity("S1", "MAIN"))
	if err != nil {
		t.Fatalf("observe apply: %v", err)
	}
	if got.ConsumerEnforced || got.BusinessUserID != "U1" || got.BillingAgentID != "MAIN" {
		t.Fatalf("observe identity = %+v", got)
	}
	if qctx := srv.quotaContext(got, "m"); qctx.Consumer != nil {
		t.Fatalf("observe must not attach quota ConsumerContext: %+v", qctx.Consumer)
	}
}

func TestApplyConsumerAttributionOffAndInvalid(t *testing.T) {
	offSrv := &Server{
		consumerResolver: NewConsumerResolver(newContractResolver().store, map[int64]bool{9001: true}, ConsumerModeOff),
		logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	got, err := offSrv.applyConsumerAttribution(context.Background(), managedIdentity("S1", "MAIN"))
	if err != nil || got.BusinessUserID != "" || got.ConsumerEnforced {
		t.Fatalf("off identity = %+v err=%v", got, err)
	}

	enforceSrv := &Server{
		consumerResolver: NewConsumerResolver(newContractResolver().store, map[int64]bool{9001: true}, ConsumerModeEnforce),
		quotaTracker:     consumerWiringTracker(t, true),
		logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	if _, err := enforceSrv.applyConsumerAttribution(context.Background(), managedIdentity("NOPE", "MAIN")); err == nil || !strings.Contains(err.Error(), "consumer_attribution_invalid") {
		t.Fatalf("enforce invalid err = %v", err)
	}

	observeSrv := &Server{
		consumerResolver: NewConsumerResolver(newContractResolver().store, map[int64]bool{9001: true}, ConsumerModeObserve),
		quotaTracker:     consumerWiringTracker(t, true),
		logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	got, err = observeSrv.applyConsumerAttribution(context.Background(), managedIdentity("NOPE", "MAIN"))
	if err != nil || got.BusinessUserID != "" {
		t.Fatalf("observe invalid must pass through untouched: %+v err=%v", got, err)
	}
}

func TestApplyConsumerAttributionEnforceRequiresFreshSnapshot(t *testing.T) {
	r := NewConsumerResolver(newContractResolver().store, map[int64]bool{9001: true}, ConsumerModeEnforce)
	srv := &Server{
		consumerResolver: r,
		quotaTracker:     consumerWiringTracker(t, false),
		logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	if _, err := srv.applyConsumerAttribution(context.Background(), managedIdentity("S1", "MAIN")); err == nil || !strings.Contains(err.Error(), "consumer_attribution_unavailable") {
		t.Fatalf("missing snapshot in enforce err = %v", err)
	}
}
