package identity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

var (
	ErrDisabled     = errors.New("agent_token_disabled")
	ErrInvalid      = errors.New("agent_token_invalid")
	ErrUnavailable  = errors.New("agent_token_unavailable")
	ErrUnauthorized = errors.New("agent_token_unauthorized")
)

// Lookup is the persistence seam for exchange and live token checks.
type Lookup interface {
	Session(ctx context.Context, tenantID, sessionID string) (SessionRecord, bool, error)
	User(ctx context.Context, tenantID, userID string) (UserRecord, bool, error)
	AgentActive(ctx context.Context, tenantID, agentID string) (bool, error)
	SessionMembers(ctx context.Context, tenantID, sessionID string) ([]string, error)
}

type dbLookup struct {
	db *database.Handle
}

func NewDBLookup(handle *database.Handle) Lookup {
	if handle == nil || handle.DB == nil {
		return nil
	}
	return &dbLookup{db: handle}
}

func (s *dbLookup) Session(ctx context.Context, tenantID, sessionID string) (SessionRecord, bool, error) {
	var row SessionRecord
	var archivedAt sql.NullTime
	queryRow, qerr := s.db.QueryRowContext(ctx,
		`SELECT agent_id, COALESCE(created_by_user_id, ''), status, archived_at FROM ma_sessions WHERE id = ? AND tenant_id = ? LIMIT 1`,
		sessionID, tenantID)
	if qerr != nil {
		return SessionRecord{}, false, qerr
	}
	err := queryRow.Scan(&row.BillingAgentID, &row.CreatorUserID, &row.Status, &archivedAt)
	if err == sql.ErrNoRows {
		return SessionRecord{}, false, nil
	}
	if err != nil {
		return SessionRecord{}, false, err
	}
	row.Archived = archivedAt.Valid || row.Status == "archived"
	return row, true, nil
}

func (s *dbLookup) User(ctx context.Context, tenantID, userID string) (UserRecord, bool, error) {
	var row UserRecord
	queryRow, qerr := s.db.QueryRowContext(ctx,
		`SELECT COALESCE(status, ''), COALESCE(is_deleted, false), COALESCE(authz_version, 0), COALESCE(dept_id, '') FROM users WHERE id = ? AND tenant_id = ? LIMIT 1`,
		userID, tenantID)
	if qerr != nil {
		return UserRecord{}, false, qerr
	}
	err := queryRow.Scan(&row.Status, &row.Deleted, &row.AuthzVersion, &row.DeptID)
	if err == sql.ErrNoRows {
		return UserRecord{}, false, nil
	}
	if err != nil {
		return UserRecord{}, false, err
	}
	return row, true, nil
}

func (s *dbLookup) AgentActive(ctx context.Context, tenantID, agentID string) (bool, error) {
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

func (s *dbLookup) SessionMembers(ctx context.Context, tenantID, sessionID string) ([]string, error) {
	var raw []byte
	queryRow, qerr := s.db.QueryRowContext(ctx,
		`SELECT v.manifest FROM ma_sessions s JOIN enterprise_agent_versions v ON v.agent_id = s.agent_id AND v.version = s.agent_version WHERE s.id = ? AND s.tenant_id = ? LIMIT 1`,
		sessionID, tenantID)
	if qerr != nil {
		return nil, qerr
	}
	err := queryRow.Scan(&raw)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var manifest struct {
		Multiagent *struct {
			Agents []struct {
				Type string `json:"type"`
				ID   string `json:"id"`
			} `json:"agents"`
		} `json:"multiagent"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil || manifest.Multiagent == nil {
		return nil, nil
	}
	out := make([]string, 0, len(manifest.Multiagent.Agents))
	for _, member := range manifest.Multiagent.Agents {
		if member.Type == "agent" && member.ID != "" {
			out = append(out, member.ID)
		}
	}
	return out, nil
}
