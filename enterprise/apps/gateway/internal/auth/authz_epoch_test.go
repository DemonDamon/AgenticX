package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// ED-132: authz epoch 快照强校验存储单元测试（模式同 session_revocation_test）。

func TestAuthzEpochUnconfiguredNeverStale(t *testing.T) {
	t.Setenv("GATEWAY_REMOTE_AUTHZ_EPOCHS_URL", "")
	s := NewAuthzEpochStore()
	if s.IsStale("tenant-1", "user-1", 0) {
		t.Fatal("unconfigured store must never report stale")
	}
	if s.IsStale("tenant-1", "user-1", 99) {
		t.Fatal("unconfigured store must never report stale for any claim")
	}
	var nilStore *AuthzEpochStore
	if nilStore.IsStale("tenant-1", "user-1", 0) {
		t.Fatal("nil store must never report stale")
	}
}

func TestAuthzEpochSnapshotFetchAndStale(t *testing.T) {
	var served int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		served++
		w.Write([]byte(`{"version":1793868012000,"epochs":[{"tenantId":"tenant-1","userId":"user-1","authzVersion":3},{"tenantId":"tenant-1","userId":"user-2","authzVersion":1}]}`))
	}))
	defer srv.Close()

	t.Setenv("GATEWAY_REMOTE_AUTHZ_EPOCHS_URL", srv.URL)
	s := NewAuthzEpochStore()

	if !s.IsStale("tenant-1", "user-1", 2) {
		t.Fatal("older azv claim must be stale after snapshot load")
	}
	if s.IsStale("tenant-1", "user-1", 3) {
		t.Fatal("current azv claim must not be stale")
	}
	if s.IsStale("tenant-1", "user-2", 1) {
		t.Fatal("current azv claim must not be stale (user-2)")
	}
	if !s.IsStale("tenant-1", "user-2", 0) {
		t.Fatal("pre-bump azv=0 claim must be stale once user has an epoch")
	}
	// 未在快照中的用户按版本 0：旧令牌（缺 azv=0）放行，非零 claim 视为漂移。
	if s.IsStale("tenant-1", "user-unknown", 0) {
		t.Fatal("unknown user with azv=0 must not be stale")
	}
	if !s.IsStale("tenant-1", "user-unknown", 1) {
		t.Fatal("unknown user with azv=1 must be stale against implicit 0")
	}
	// 跨租户同名用户不串扰。
	if s.IsStale("tenant-2", "user-1", 0) {
		t.Fatal("other tenant user-1 has implicit epoch 0")
	}
	if served == 0 {
		t.Fatal("snapshot endpoint was never fetched")
	}
}
