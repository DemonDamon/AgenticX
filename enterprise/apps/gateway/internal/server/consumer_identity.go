package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

// ConsumerMode gates the consumer attribution path. Default off keeps the
// pre-existing credential-based admission behavior untouched.
type ConsumerMode string

const (
	ConsumerModeOff     ConsumerMode = "off"
	ConsumerModeObserve ConsumerMode = "observe"
	ConsumerModeEnforce ConsumerMode = "enforce"
)

// AttributionStatus is the outcome of resolving managed-call attribution.
type AttributionStatus int

const (
	AttributionNone AttributionStatus = iota
	AttributionConfirmed
	AttributionInvalid
	AttributionUnavailable
)

// ConsumerAttribution carries the server-confirmed business attribution of a
// managed call. It never replaces the authenticated credential identity.
type ConsumerAttribution struct {
	BusinessUserID   string
	BusinessDeptID   string
	BillingAgentID   string
	ExecutionAgentID string
}

type sessionAttributionRow struct {
	BillingAgentID string
	CreatorUserID  string
}

// consumerStore is the persistence seam for attribution lookups. The
// production implementation reads the MA session registry; tests inject a
// fake with the same semantics.
type consumerStore interface {
	SessionAttribution(ctx context.Context, tenantID, sessionID string) (sessionAttributionRow, bool, error)
	AgentActive(ctx context.Context, tenantID, agentID string) (bool, error)
	UserDept(ctx context.Context, tenantID, userID string) (string, bool, error)
	// SessionManifest returns the pinned version manifest JSON of the
	// session's billing agent.
	SessionManifest(ctx context.Context, tenantID, sessionID string) (string, bool, error)
}

type consumerDBStore struct {
	db *database.Handle
}

func (s *consumerDBStore) SessionAttribution(ctx context.Context, tenantID, sessionID string) (sessionAttributionRow, bool, error) {
	var row sessionAttributionRow
	queryRow, qerr := s.db.QueryRowContext(ctx,
		`SELECT agent_id, COALESCE(created_by_user_id, '') FROM ma_sessions WHERE id = ? AND tenant_id = ? LIMIT 1`,
		sessionID, tenantID)
	if qerr != nil {
		return sessionAttributionRow{}, false, qerr
	}
	err := queryRow.Scan(&row.BillingAgentID, &row.CreatorUserID)
	if err == sql.ErrNoRows {
		return sessionAttributionRow{}, false, nil
	}
	if err != nil {
		return sessionAttributionRow{}, false, err
	}
	return row, true, nil
}

func (s *consumerDBStore) SessionManifest(ctx context.Context, tenantID, sessionID string) (string, bool, error) {
	var raw []byte
	queryRow, qerr := s.db.QueryRowContext(ctx,
		`SELECT v.manifest FROM ma_sessions s JOIN enterprise_agent_versions v ON v.agent_id = s.agent_id AND v.version = s.agent_version WHERE s.id = ? AND s.tenant_id = ? LIMIT 1`,
		sessionID, tenantID)
	if qerr != nil {
		return "", false, qerr
	}
	err := queryRow.Scan(&raw)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return string(raw), true, nil
}

func (s *consumerDBStore) AgentActive(ctx context.Context, tenantID, agentID string) (bool, error) {
	var id string
	queryRow, qerr := s.db.QueryRowContext(ctx,
		`SELECT id FROM enterprise_agents WHERE id = ? AND tenant_id = ? AND status = 'active' LIMIT 1`,
		agentID, tenantID)
	if qerr != nil {
		return false, qerr
	}
	err := queryRow.Scan(&id)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *consumerDBStore) UserDept(ctx context.Context, tenantID, userID string) (string, bool, error) {
	var deptID string
	queryRow, qerr := s.db.QueryRowContext(ctx,
		`SELECT COALESCE(dept_id, '') FROM users WHERE id = ? AND tenant_id = ? LIMIT 1`,
		userID, tenantID)
	if qerr != nil {
		return "", false, qerr
	}
	err := queryRow.Scan(&deptID)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return deptID, true, nil
}

type consumerCacheEntry struct {
	billingAgentID string
	creatorUserID  string
	businessDeptID string
	expires        time.Time
}

type agentActiveEntry struct {
	active  bool
	expires time.Time
}

type manifestCacheEntry struct {
	raw     string
	found   bool
	expires time.Time
}

// ConsumerResolver resolves managed-call attribution for allowlisted service
// PATs. Header values alone never establish attribution: the billing agent
// and business user come from the tenant-scoped MA session row.
type ConsumerResolver struct {
	store         consumerStore
	servicePATIDs map[int64]bool
	mode          ConsumerMode
	ttl           time.Duration

	mu            sync.Mutex
	sessionCache  map[string]consumerCacheEntry
	agentCache    map[string]agentActiveEntry
	manifestCache map[string]manifestCacheEntry
	now           func() time.Time
}

func NewConsumerResolver(store consumerStore, servicePATIDs map[int64]bool, mode ConsumerMode) *ConsumerResolver {
	if mode == "" {
		mode = ConsumerModeOff
	}
	return &ConsumerResolver{
		store:         store,
		servicePATIDs: servicePATIDs,
		mode:          mode,
		ttl:           30 * time.Second,
		sessionCache:  map[string]consumerCacheEntry{},
		agentCache:    map[string]agentActiveEntry{},
		manifestCache: map[string]manifestCacheEntry{},
		now:           time.Now,
	}
}

// NewConsumerResolverFromDB builds a resolver backed by the gateway database
// handle. A nil handle yields a resolver whose managed lookups report
// unavailable instead of trusting unverified headers.
func NewConsumerResolverFromDB(handle *database.Handle, servicePATIDs map[int64]bool, mode ConsumerMode) *ConsumerResolver {
	var store consumerStore
	if handle != nil && handle.DB != nil {
		store = &consumerDBStore{db: handle}
	}
	return NewConsumerResolver(store, servicePATIDs, mode)
}

func (r *ConsumerResolver) Mode() ConsumerMode {
	if r == nil {
		return ConsumerModeOff
	}
	return r.mode
}

// Resolve maps an authenticated identity plus its correlation headers to a
// server-confirmed attribution. Ordinary (non-service-PAT) requests are
// unattributed; service-PAT calls without a session correlation are invalid
// rather than silently unattributed.
func (r *ConsumerResolver) Resolve(ctx context.Context, identity requestIdentity) (ConsumerAttribution, AttributionStatus) {
	if r == nil || r.mode == ConsumerModeOff {
		return ConsumerAttribution{}, AttributionNone
	}
	if !identity.AuthViaPAT || !r.servicePATIDs[identity.APITokenID] {
		return ConsumerAttribution{}, AttributionNone
	}
	sessionID := strings.TrimSpace(identity.SessionID)
	headerAgent := strings.TrimSpace(identity.AgentID)
	if sessionID == "" {
		return ConsumerAttribution{}, AttributionInvalid
	}
	if r.store == nil {
		return ConsumerAttribution{}, AttributionUnavailable
	}
	base, status := r.resolveSession(ctx, identity.TenantID, sessionID)
	if status != AttributionConfirmed {
		return ConsumerAttribution{}, status
	}
	billingActive, agentStatus := r.agentActiveStatus(ctx, identity.TenantID, base.billingAgentID)
	if agentStatus != AttributionConfirmed {
		return ConsumerAttribution{}, agentStatus
	}
	if !billingActive {
		return ConsumerAttribution{}, AttributionInvalid
	}
	attr := ConsumerAttribution{
		BusinessUserID:   base.creatorUserID,
		BusinessDeptID:   base.businessDeptID,
		BillingAgentID:   base.billingAgentID,
		ExecutionAgentID: base.billingAgentID,
	}
	if headerAgent != "" && headerAgent != base.billingAgentID {
		attr.ExecutionAgentID = ""
		if active, _ := r.agentActiveStatus(ctx, identity.TenantID, headerAgent); active &&
			r.memberOfSession(ctx, identity.TenantID, sessionID, headerAgent, identity.DeploymentID) {
			attr.ExecutionAgentID = headerAgent
		}
	}
	return attr, AttributionConfirmed
}

// memberOfSession reports whether the execution agent is listed, at the
// deployed version, in the session billing agent's pinned version manifest.
func (r *ConsumerResolver) memberOfSession(ctx context.Context, tenantID, sessionID, executionAgentID, deploymentID string) bool {
	version, ok := parseDeploymentVersion(deploymentID, executionAgentID)
	if !ok {
		return false
	}
	raw, found := r.sessionManifest(ctx, tenantID, sessionID)
	if !found {
		return false
	}
	var manifest struct {
		Multiagent *struct {
			Agents []struct {
				Type    string `json:"type"`
				ID      string `json:"id"`
				Version *int   `json:"version"`
			} `json:"agents"`
		} `json:"multiagent"`
	}
	if err := json.Unmarshal([]byte(raw), &manifest); err != nil || manifest.Multiagent == nil {
		return false
	}
	for _, member := range manifest.Multiagent.Agents {
		if member.Type == "agent" && member.ID == executionAgentID &&
			(member.Version == nil || *member.Version == version) {
			return true
		}
	}
	return false
}

func parseDeploymentVersion(deploymentID, agentID string) (int, bool) {
	prefix := "ma-" + agentID + "-v"
	deploymentID = strings.TrimSpace(deploymentID)
	if !strings.HasPrefix(deploymentID, prefix) {
		return 0, false
	}
	version, err := strconv.Atoi(strings.TrimSpace(deploymentID[len(prefix):]))
	if err != nil || version <= 0 {
		return 0, false
	}
	return version, true
}

func (r *ConsumerResolver) sessionManifest(ctx context.Context, tenantID, sessionID string) (string, bool) {
	key := tenantID + "|" + sessionID
	r.mu.Lock()
	if entry, ok := r.manifestCache[key]; ok && r.now().Before(entry.expires) {
		r.mu.Unlock()
		return entry.raw, entry.found
	}
	r.mu.Unlock()
	raw, found, err := r.store.SessionManifest(ctx, tenantID, sessionID)
	if err != nil {
		return "", false
	}
	r.mu.Lock()
	if r.manifestCache == nil {
		r.manifestCache = map[string]manifestCacheEntry{}
	}
	r.manifestCache[key] = manifestCacheEntry{raw: raw, found: found, expires: r.now().Add(r.ttl)}
	r.sweepManifestCacheLocked()
	r.mu.Unlock()
	return raw, found
}

func (r *ConsumerResolver) sweepManifestCacheLocked() {
	if len(r.manifestCache) <= 1000 {
		return
	}
	now := r.now()
	for key, entry := range r.manifestCache {
		if !now.Before(entry.expires) {
			delete(r.manifestCache, key)
		}
	}
}

func (r *ConsumerResolver) resolveSession(ctx context.Context, tenantID, sessionID string) (consumerCacheEntry, AttributionStatus) {
	key := tenantID + "|" + sessionID
	r.mu.Lock()
	if entry, ok := r.sessionCache[key]; ok && r.now().Before(entry.expires) {
		r.mu.Unlock()
		return entry, AttributionConfirmed
	}
	r.mu.Unlock()

	row, found, err := r.store.SessionAttribution(ctx, tenantID, sessionID)
	if err != nil {
		return consumerCacheEntry{}, AttributionUnavailable
	}
	if !found {
		return consumerCacheEntry{}, AttributionInvalid
	}
	entry := consumerCacheEntry{
		billingAgentID: row.BillingAgentID,
		creatorUserID:  row.CreatorUserID,
		expires:        r.now().Add(r.ttl),
	}
	if row.CreatorUserID != "" {
		dept, found, derr := r.store.UserDept(ctx, tenantID, row.CreatorUserID)
		if derr != nil || !found {
			// A failed or missing-user department lookup must not be
			// cached as a confirmed attribution with an empty department.
			return consumerCacheEntry{}, AttributionUnavailable
		}
		entry.businessDeptID = dept
	}
	r.mu.Lock()
	if r.sessionCache == nil {
		r.sessionCache = map[string]consumerCacheEntry{}
	}
	r.sessionCache[key] = entry
	if len(r.sessionCache) > 1000 {
		now := r.now()
		for k, cached := range r.sessionCache {
			if !now.Before(cached.expires) {
				delete(r.sessionCache, k)
			}
		}
	}
	r.mu.Unlock()
	return entry, AttributionConfirmed
}

func (r *ConsumerResolver) agentActiveStatus(ctx context.Context, tenantID, agentID string) (bool, AttributionStatus) {
	key := tenantID + "|" + agentID
	r.mu.Lock()
	if entry, ok := r.agentCache[key]; ok && r.now().Before(entry.expires) {
		r.mu.Unlock()
		return entry.active, AttributionConfirmed
	}
	r.mu.Unlock()
	active, err := r.store.AgentActive(ctx, tenantID, agentID)
	if err != nil {
		return false, AttributionUnavailable
	}
	r.mu.Lock()
	if r.agentCache == nil {
		r.agentCache = map[string]agentActiveEntry{}
	}
	r.agentCache[key] = agentActiveEntry{active: active, expires: r.now().Add(r.ttl)}
	if len(r.agentCache) > 1000 {
		now := r.now()
		for k, entry := range r.agentCache {
			if !now.Before(entry.expires) {
				delete(r.agentCache, k)
			}
		}
	}
	r.mu.Unlock()
	return active, AttributionConfirmed
}

// ParseServicePATIDs parses a comma-separated PAT id allowlist. Invalid and
// non-positive entries are skipped.
func ParseServicePATIDs(raw string) map[int64]bool {
	ids := map[int64]bool{}
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, err := strconv.ParseInt(part, 10, 64)
		if err != nil || id <= 0 {
			continue
		}
		ids[id] = true
	}
	return ids
}

// ConsumerModeFromEnv reads GATEWAY_CONSUMER_MODE; unknown values fall back
// to off so a typo never enables enforcement accidentally.
func ConsumerModeFromEnv() ConsumerMode {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_CONSUMER_MODE"))) {
	case string(ConsumerModeObserve):
		return ConsumerModeObserve
	case string(ConsumerModeEnforce):
		return ConsumerModeEnforce
	default:
		return ConsumerModeOff
	}
}

// ServicePATIDsFromEnv reads GATEWAY_CONSUMER_SERVICE_PAT_IDS.
func ServicePATIDsFromEnv() map[int64]bool {
	return ParseServicePATIDs(os.Getenv("GATEWAY_CONSUMER_SERVICE_PAT_IDS"))
}

// applyConsumerAttribution attaches confirmed business attribution to the
// identity. Observe mode fills the audit-visible fields only; enforce mode
// additionally marks the identity so quotaContext attaches the consumer
// targets and requires a fresh snapshot. Invalid or unavailable attribution
// fails closed only in enforce mode.
func (s *Server) applyConsumerAttribution(ctx context.Context, identity requestIdentity) (requestIdentity, error) {
	if identity.AuthViaAgentToken {
		return identity, nil
	}
	if s == nil || s.consumerResolver == nil || s.consumerResolver.Mode() == ConsumerModeOff {
		return identity, nil
	}
	mode := s.consumerResolver.Mode()
	attr, status := s.consumerResolver.Resolve(ctx, identity)
	switch status {
	case AttributionNone:
		return identity, nil
	case AttributionConfirmed:
		identity.BusinessUserID = attr.BusinessUserID
		identity.BusinessDeptID = attr.BusinessDeptID
		identity.BillingAgentID = attr.BillingAgentID
		identity.ExecutionAgentID = attr.ExecutionAgentID
		identity.SessionVerified = strings.TrimSpace(identity.SessionID) != ""
		if mode == ConsumerModeEnforce {
			if s.quotaTracker != nil && !s.quotaTracker.ConsumerSnapshotFresh(identity.TenantID) {
				return identity, errors.New("auth:consumer_attribution_unavailable")
			}
			identity.ConsumerEnforced = true
		}
		return identity, nil
	case AttributionInvalid:
		if mode == ConsumerModeEnforce {
			return identity, errors.New("auth:consumer_attribution_invalid")
		}
		if s.logger != nil {
			s.logger.Warn("consumer attribution invalid in observe mode", "tenant_id", identity.TenantID, "session_id", identity.SessionID)
		}
		return identity, nil
	default: // AttributionUnavailable
		if mode == ConsumerModeEnforce {
			return identity, errors.New("auth:consumer_attribution_unavailable")
		}
		if s.logger != nil {
			s.logger.Warn("consumer attribution unavailable in observe mode", "tenant_id", identity.TenantID, "session_id", identity.SessionID)
		}
		return identity, nil
	}
}
