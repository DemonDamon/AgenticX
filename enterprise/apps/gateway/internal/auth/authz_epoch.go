package auth

import (
	"encoding/json"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/gatewayinternal"
)

// AuthzEpochSnapshot is pulled from admin-console internal API（ED-132）。
// 仅含 authz_version>0 的用户行，version 为快照最大 updated_at 毫秒。
type AuthzEpochSnapshot struct {
	Version int64           `json:"version"`
	Epochs  []AuthzEpochRow `json:"epochs"`
}

type AuthzEpochRow struct {
	TenantID     string `json:"tenantId"`
	UserID       string `json:"userId"`
	AuthzVersion int64  `json:"authzVersion"`
}

// AuthzEpochStore tracks per-user authorization epochs for near-realtime
// invalidation of in-flight JWTs（ED-132）：权限回收 bump 版本后，旧 azv 令牌
// 在下一次快照刷新（≤5s）内被拒；未配置远程 URL 时零行为变化（与撤销快照同语义）。
type AuthzEpochStore struct {
	remoteURL string
	mu        sync.RWMutex
	version   int64
	epochs    map[string]int64
	fetchedAt time.Time
	cacheTTL  time.Duration
}

func NewAuthzEpochStore() *AuthzEpochStore {
	return &AuthzEpochStore{
		remoteURL: strings.TrimSpace(os.Getenv("GATEWAY_REMOTE_AUTHZ_EPOCHS_URL")),
		epochs:    map[string]int64{},
		cacheTTL:  5 * time.Second,
	}
}

func authzEpochKey(tenantID, userID string) string {
	return strings.TrimSpace(tenantID) + "\x00" + strings.TrimSpace(userID)
}

// IsStale reports whether the token's azv claim lags the snapshot current value.
// 未配置远程 URL 时恒 false（零行为变化）；快照无此用户条目按版本 0。
func (s *AuthzEpochStore) IsStale(tenantID, userID string, claimAzv int64) bool {
	if s == nil {
		return false
	}
	u := strings.TrimSpace(s.remoteURL)
	if u == "" || !gatewayinternal.IsHTTPURL(u) {
		return false
	}
	s.refreshIfNeeded()
	s.mu.RLock()
	defer s.mu.RUnlock()
	current := s.epochs[authzEpochKey(tenantID, userID)]
	return claimAzv != current
}

func (s *AuthzEpochStore) refreshIfNeeded() {
	u := strings.TrimSpace(s.remoteURL)
	if u == "" || !gatewayinternal.IsHTTPURL(u) {
		return
	}
	s.mu.RLock()
	stale := s.fetchedAt.IsZero() || time.Since(s.fetchedAt) >= s.cacheTTL
	s.mu.RUnlock()
	if !stale {
		return
	}
	raw, code, err := gatewayinternal.HTTPGet(u)
	if err != nil || code < 200 || code >= 300 {
		if err != nil {
			log.Printf("[authz-epochs] remote fetch failed: %v", err)
		}
		return
	}
	var snap AuthzEpochSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		log.Printf("[authz-epochs] parse failed: %v", err)
		return
	}
	next := map[string]int64{}
	for _, row := range snap.Epochs {
		tenantID := strings.TrimSpace(row.TenantID)
		userID := strings.TrimSpace(row.UserID)
		if tenantID == "" || userID == "" {
			continue
		}
		next[authzEpochKey(tenantID, userID)] = row.AuthzVersion
	}
	s.mu.Lock()
	s.version = snap.Version
	s.epochs = next
	s.fetchedAt = time.Now()
	s.mu.Unlock()
}
