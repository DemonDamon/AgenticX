package edge

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

const defaultCallTimeout = 60 * time.Second
const onlineWindow = 45 * time.Second

type pendingCall struct {
	deviceID string
	nonce    string
	state    string
	result   CallResult
	done     chan struct{}
}

type nodeState struct {
	info     NodeInfo
	nonce    string
	online   bool
	lastSeen time.Time
	events   chan Event
	session  *Session
}

type Manager struct {
	db      *database.Handle
	mu      sync.Mutex
	nodes   map[string]*nodeState
	shares  map[string]*ShareRecord
	pending map[string]*pendingCall
}

func NewManager(db *database.Handle) *Manager {
	return &Manager{
		db:      db,
		nodes:   map[string]*nodeState{},
		shares:  map[string]*ShareRecord{},
		pending: map[string]*pendingCall{},
	}
}

func nodeKey(tenantID, deviceID string) string {
	return tenantID + "|" + deviceID
}

func (m *Manager) Open(info NodeInfo) (*Session, error) {
	if m == nil {
		return nil, errf("edge:unavailable")
	}
	info.DeviceID = strings.TrimSpace(info.DeviceID)
	info.TenantID = strings.TrimSpace(info.TenantID)
	info.UserID = strings.TrimSpace(info.UserID)
	if !ValidDeviceID(info.DeviceID) || info.TenantID == "" || info.UserID == "" {
		return nil, errf("edge:invalid_device")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	key := nodeKey(info.TenantID, info.DeviceID)
	if existing, ok := m.nodes[key]; ok {
		if existing.info.UserID != "" && existing.info.UserID != info.UserID {
			return nil, errf("edge:device_owned")
		}
		m.closeLocked(existing, "offline")
	}
	events := make(chan Event, 16)
	nonce := newNonce()
	sess := &Session{
		TenantID: info.TenantID,
		UserID:   info.UserID,
		DeptID:   info.DeptID,
		DeviceID: info.DeviceID,
		Nonce:    nonce,
		Events:   events,
		events:   events,
	}
	m.nodes[key] = &nodeState{
		info:     info,
		nonce:    nonce,
		online:   true,
		lastSeen: time.Now(),
		events:   events,
		session:  sess,
	}
	m.persistNodeLocked(info, "online")
	return sess, nil
}

func (m *Manager) Register(in RegisterInput) ([]string, error) {
	if m == nil {
		return nil, errf("edge:unavailable")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	node, err := m.requireSessionLocked(in.TenantID, in.UserID, in.DeviceID, in.SessionNonce)
	if err != nil {
		return nil, err
	}
	node.lastSeen = time.Now()
	keep := map[string]struct{}{}
	hosted := make([]string, 0, len(in.Shares))
	for _, share := range in.Shares {
		kind := strings.TrimSpace(share.Kind)
		if kind == "" {
			kind = "mcp"
		}
		if kind == "agent" {
			return nil, errf("edge:agent_unsupported")
		}
		if kind != "mcp" {
			return nil, errf("edge:invalid_kind")
		}
		local := strings.TrimSpace(share.LocalName)
		if local == "" {
			return nil, errf("edge:invalid_share")
		}
		scope := strings.TrimSpace(share.CallerScope)
		if scope == "" {
			scope = "self"
		}
		if scope != "self" && scope != "department" && scope != "tenant" {
			return nil, errf("edge:invalid_scope")
		}
		expires := share.ExpiresAt
		if expires.IsZero() {
			expires = time.Now().Add(8 * time.Hour)
		}
		if expires.After(time.Now().Add(7 * 24 * time.Hour)) {
			return nil, errf("edge:expiry_too_long")
		}
		name := HostedName(in.TenantID, in.DeviceID, local)
		tools := sanitizeTools(share.Tools)
		rec := &ShareRecord{
			TenantID:    in.TenantID,
			OwnerUserID: in.UserID,
			OwnerDeptID: in.DeptID,
			DeviceID:    in.DeviceID,
			HostedName:  name,
			LocalName:   local,
			CallerScope: scope,
			ExpiresAt:   expires,
			Status:      "active",
			Tools:       tools,
		}
		m.shares[in.TenantID+"|"+name] = rec
		keep[name] = struct{}{}
		hosted = append(hosted, name)
		m.persistShareLocked(rec)
	}
	for key, rec := range m.shares {
		if rec.TenantID == in.TenantID && rec.DeviceID == in.DeviceID {
			if _, ok := keep[rec.HostedName]; !ok && rec.Status == "active" {
				rec.Status = "revoked"
				m.shares[key] = rec
			}
		}
	}
	return hosted, nil
}

func sanitizeTools(in []ToolSpec) []ToolSpec {
	out := make([]ToolSpec, 0, len(in))
	for _, tool := range in {
		name := strings.TrimSpace(tool.Name)
		if name == "" {
			continue
		}
		schema := tool.InputSchema
		if len(schema) == 0 {
			schema = []byte(`{"type":"object"}`)
		}
		out = append(out, ToolSpec{
			Name:        name,
			Description: tool.Description,
			InputSchema: schema,
			Write:       tool.Write,
		})
	}
	return out
}

func (m *Manager) Heartbeat(tenantID, userID, deviceID, nonce string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	node, err := m.requireSessionLocked(tenantID, userID, deviceID, nonce)
	if err != nil {
		return err
	}
	node.lastSeen = time.Now()
	return nil
}

func (m *Manager) Disconnect(tenantID, userID, deviceID, nonce string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	node, err := m.requireSessionLocked(tenantID, userID, deviceID, nonce)
	if err != nil {
		// Allow disconnect by device owner even if nonce already rotated.
		key := nodeKey(tenantID, deviceID)
		existing, ok := m.nodes[key]
		if !ok || existing.info.UserID != userID {
			return err
		}
		node = existing
	}
	m.cancelDeviceLocked(deviceID, "edge:disconnected")
	m.closeLocked(node, "disconnect")
	return nil
}

func (m *Manager) Close(deviceID, nonce, reason string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, node := range m.nodes {
		if node.info.DeviceID == deviceID && (nonce == "" || node.nonce == nonce) {
			code := "edge:device_offline"
			if reason == "disconnect" {
				code = "edge:disconnected"
			}
			m.cancelDeviceLocked(deviceID, code)
			m.closeLocked(node, reason)
			return
		}
	}
}

func (m *Manager) SubmitResult(in ResultInput) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	node, ok := m.nodes[nodeKey(in.TenantID, in.DeviceID)]
	if !ok || node.info.UserID != in.UserID {
		return errf("edge:nonce_mismatch")
	}
	if node.nonce != in.SessionNonce {
		return errf("edge:nonce_mismatch")
	}
	pending, ok := m.pending[in.RequestID]
	if !ok {
		return errf("edge:unknown_request")
	}
	if pending.deviceID != in.DeviceID {
		return errf("edge:device_mismatch")
	}
	if pending.state != "pending" {
		return errf("edge:duplicate_result")
	}
	pending.state = "completed"
	pending.result = CallResult{Content: in.Content, IsError: in.IsError || !in.OK}
	close(pending.done)
	node.lastSeen = time.Now()
	return nil
}

func (m *Manager) Call(ctx context.Context, req CallRequest) (CallResult, error) {
	if m == nil {
		return CallResult{}, errf("edge:unavailable")
	}
	timeout := req.Timeout
	if timeout <= 0 {
		timeout = defaultCallTimeout
	}
	m.mu.Lock()
	share, ok := m.shares[req.TenantID+"|"+req.HostedName]
	if !ok || share.Status != "active" {
		m.mu.Unlock()
		return CallResult{}, errf("mcp:server_not_found")
	}
	if time.Now().After(share.ExpiresAt) {
		share.Status = "expired"
		m.mu.Unlock()
		return CallResult{}, errf("edge:share_expired")
	}
	caller := strings.TrimSpace(req.BusinessUser)
	if caller == "" {
		caller = strings.TrimSpace(req.UserID)
	}
	if !callerAllowed(share, caller, req.DeptID, req.TenantID) {
		m.mu.Unlock()
		return CallResult{}, errf("mcp:server_not_found")
	}
	node := m.nodes[nodeKey(share.TenantID, share.DeviceID)]
	if node == nil || !node.online || time.Since(node.lastSeen) > onlineWindow {
		owner := caller == share.OwnerUserID
		m.mu.Unlock()
		if owner {
			return CallResult{}, errf("edge:device_offline")
		}
		return CallResult{}, errf("mcp:server_not_found")
	}
	write := false
	found := false
	for _, tool := range share.Tools {
		if tool.Name == req.Tool {
			found = true
			write = tool.Write
			break
		}
	}
	if !found {
		m.mu.Unlock()
		return CallResult{}, errf("mcp:tool_not_found")
	}
	requestID := newRequestID()
	pending := &pendingCall{deviceID: share.DeviceID, nonce: node.nonce, state: "pending", done: make(chan struct{})}
	m.pending[requestID] = pending
	event := Event{
		Type:       "tool_call",
		RequestID:  requestID,
		HostedName: share.HostedName,
		Tool:       req.Tool,
		Arguments:  req.Arguments,
		Write:      write,
		ExpiresAt:  share.ExpiresAt.UTC().Format(time.RFC3339),
	}
	select {
	case node.events <- event:
	default:
		pending.state = "cancelled"
		close(pending.done)
		m.mu.Unlock()
		return CallResult{}, errf("edge:device_offline")
	}
	m.mu.Unlock()

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-pending.done:
		m.mu.Lock()
		state := pending.state
		result := pending.result
		m.mu.Unlock()
		if state == "cancelled" {
			if result.Content != "" {
				return result, errf(result.Content)
			}
			return CallResult{}, errf("edge:disconnected")
		}
		if result.IsError {
			return result, errf(result.Content)
		}
		return result, nil
	case <-timer.C:
		m.mu.Lock()
		if pending.state == "pending" {
			pending.state = "cancelled"
			pending.result = CallResult{Content: "edge:call_timeout", IsError: true}
			close(pending.done)
			m.sendLocked(node, Event{Type: "cancel", RequestID: requestID, Reason: "timeout"})
		}
		m.mu.Unlock()
		return CallResult{}, errf("edge:call_timeout")
	case <-ctx.Done():
		m.mu.Lock()
		if pending.state == "pending" {
			pending.state = "cancelled"
			pending.result = CallResult{Content: "edge:disconnected", IsError: true}
			close(pending.done)
			m.sendLocked(node, Event{Type: "cancel", RequestID: requestID, Reason: "cancel"})
		}
		m.mu.Unlock()
		return CallResult{}, errf("edge:disconnected")
	}
}

func callerAllowed(share *ShareRecord, caller, deptID, tenantID string) bool {
	switch share.CallerScope {
	case "tenant":
		return tenantID == share.TenantID
	case "department":
		return share.OwnerDeptID != "" && deptID == share.OwnerDeptID
	default:
		return caller == share.OwnerUserID
	}
}

func (m *Manager) LookupShare(tenantID, hostedName string) (*ShareRecord, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	share, ok := m.shares[tenantID+"|"+hostedName]
	if !ok || share.Status != "active" {
		return nil, false
	}
	if time.Now().After(share.ExpiresAt) {
		share.Status = "expired"
		return nil, false
	}
	cp := *share
	cp.Tools = append([]ToolSpec{}, share.Tools...)
	return &cp, true
}

func (m *Manager) ListVisible(tenantID, userID, businessUser, deptID string) []*ShareRecord {
	m.mu.Lock()
	defer m.mu.Unlock()
	caller := strings.TrimSpace(businessUser)
	if caller == "" {
		caller = strings.TrimSpace(userID)
	}
	out := make([]*ShareRecord, 0)
	now := time.Now()
	for _, share := range m.shares {
		if share.TenantID != tenantID || share.Status != "active" {
			continue
		}
		if now.After(share.ExpiresAt) {
			share.Status = "expired"
			continue
		}
		if !callerAllowed(share, caller, deptID, tenantID) {
			continue
		}
		node := m.nodes[nodeKey(share.TenantID, share.DeviceID)]
		online := node != nil && node.online && now.Sub(node.lastSeen) <= onlineWindow
		if !online && caller != share.OwnerUserID {
			continue
		}
		cp := *share
		cp.Tools = append([]ToolSpec{}, share.Tools...)
		out = append(out, &cp)
	}
	return out
}

func (m *Manager) DeviceOnline(tenantID, deviceID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	node := m.nodes[nodeKey(tenantID, deviceID)]
	return node != nil && node.online && time.Since(node.lastSeen) <= onlineWindow
}

func (m *Manager) requireSessionLocked(tenantID, userID, deviceID, nonce string) (*nodeState, error) {
	node, ok := m.nodes[nodeKey(tenantID, deviceID)]
	if !ok || !node.online {
		return nil, errf("edge:device_offline")
	}
	if node.info.UserID != userID {
		return nil, errf("edge:device_owned")
	}
	if node.nonce != nonce {
		return nil, errf("edge:nonce_mismatch")
	}
	return node, nil
}

func (m *Manager) closeLocked(node *nodeState, reason string) {
	if node == nil {
		return
	}
	node.online = false
	node.nonce = ""
	if node.events != nil {
		close(node.events)
		node.events = nil
	}
	node.session = nil
	m.persistNodeLocked(node.info, "offline")
	_ = reason
}

func (m *Manager) cancelDeviceLocked(deviceID, code string) {
	for id, pending := range m.pending {
		if pending.deviceID != deviceID || pending.state != "pending" {
			continue
		}
		pending.state = "cancelled"
		pending.result = CallResult{Content: code, IsError: true}
		close(pending.done)
		_ = id
	}
	for _, node := range m.nodes {
		if node.info.DeviceID == deviceID && node.online {
			m.sendLocked(node, Event{Type: "cancel", Reason: code})
		}
	}
}

func (m *Manager) sendLocked(node *nodeState, ev Event) {
	if node == nil || node.events == nil {
		return
	}
	select {
	case node.events <- ev:
	default:
	}
}

func (m *Manager) persistNodeLocked(info NodeInfo, status string) {
	if m.db == nil {
		return
	}
	_, _ = m.db.ExecContext(context.Background(), `
INSERT INTO enterprise_edge_nodes (id, tenant_id, user_id, dept_id, device_id, display_name, last_seen_at, status)
VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
ON CONFLICT (tenant_id, device_id) DO UPDATE SET last_seen_at = CURRENT_TIMESTAMP, status = EXCLUDED.status, display_name = EXCLUDED.display_name
`, newULIDLike(), info.TenantID, info.UserID, info.DeptID, info.DeviceID, info.DisplayName, status)
}

func sharePersistNodeID(nodePrimaryKey string) string {
	id := strings.TrimSpace(nodePrimaryKey)
	if id == "" || len(id) > 26 {
		return ""
	}
	return id
}

func (m *Manager) lookupNodeIDLocked(tenantID, deviceID string) string {
	if m == nil || m.db == nil {
		return ""
	}
	row, err := m.db.QueryRowContext(context.Background(), `
SELECT id FROM enterprise_edge_nodes WHERE tenant_id = ? AND device_id = ? LIMIT 1`, tenantID, deviceID)
	if err != nil || row == nil {
		return ""
	}
	var id string
	if scanErr := row.Scan(&id); scanErr != nil {
		return ""
	}
	return sharePersistNodeID(id)
}

func (m *Manager) persistShareLocked(rec *ShareRecord) {
	if m.db == nil || rec == nil {
		return
	}
	nodeID := m.lookupNodeIDLocked(rec.TenantID, rec.DeviceID)
	if nodeID == "" {
		return
	}
	tools, _ := jsonMarshal(rec.Tools)
	_, _ = m.db.ExecContext(context.Background(), `
INSERT INTO enterprise_edge_shares (id, tenant_id, node_id, owner_user_id, hosted_name, local_name, kind, caller_scope, tools_json, expires_at, status)
VALUES (?, ?, ?, ?, ?, ?, 'mcp', ?, ?, ?, ?)
ON CONFLICT (tenant_id, hosted_name) DO UPDATE SET node_id = EXCLUDED.node_id, caller_scope = EXCLUDED.caller_scope, tools_json = EXCLUDED.tools_json, expires_at = EXCLUDED.expires_at, status = EXCLUDED.status
`, newULIDLike(), rec.TenantID, nodeID, rec.OwnerUserID, rec.HostedName, rec.LocalName, rec.CallerScope, tools, rec.ExpiresAt.UTC(), rec.Status)
}
