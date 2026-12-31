package approval

import (
	"context"
	"encoding/json"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

// SQLStore persists tickets so admin and portal can decide them.
type SQLStore struct {
	db  *database.Handle
	mem *Store
}

func NewSQLStore(db *database.Handle) *SQLStore {
	return &SQLStore{db: db, mem: NewStore()}
}

func (s *SQLStore) Open(t Ticket) Ticket {
	opened := s.mem.Open(t)
	if s.db == nil {
		return opened
	}
	chain, _ := json.Marshal(opened.AgentChain)
	_, _ = s.db.ExecContext(context.Background(), `
INSERT INTO enterprise_approval_tickets (
  id, tenant_id, kind, requester_id, agent_chain, resource_type, resource_value,
  params_sha256, rule_id, rule_version, allow_self_approve, status, expires_at, created_at, updated_at
) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
`, opened.ID, opened.TenantID, opened.Kind, opened.RequesterID, chain, opened.ResourceType, opened.ResourceValue,
		opened.ParamsSHA256, opened.RuleID, opened.RuleVersion, opened.AllowSelfApprove, opened.Status, opened.ExpiresAt, opened.CreatedAt, opened.CreatedAt)
	return opened
}

func (s *SQLStore) Get(id string) (Ticket, bool) {
	if s.db != nil {
		if row, ok := s.load(id); ok {
			return row, true
		}
	}
	return s.mem.Get(id)
}

func (s *SQLStore) load(id string) (Ticket, bool) {
	var t Ticket
	var chain []byte
	var decided, consumed *time.Time
	row, qerr := s.db.QueryRowContext(context.Background(), `
SELECT id, tenant_id, kind, requester_id, agent_chain, resource_type, resource_value,
       params_sha256, rule_id, rule_version, allow_self_approve, status, COALESCE(approver_id,''),
       expires_at, decided_at, consumed_at, created_at
FROM enterprise_approval_tickets WHERE id = ?`, id)
	if qerr != nil {
		return Ticket{}, false
	}
	err := row.Scan(
		&t.ID, &t.TenantID, &t.Kind, &t.RequesterID, &chain, &t.ResourceType, &t.ResourceValue,
		&t.ParamsSHA256, &t.RuleID, &t.RuleVersion, &t.AllowSelfApprove, &t.Status, &t.ApproverID,
		&t.ExpiresAt, &decided, &consumed, &t.CreatedAt,
	)
	if err != nil {
		return Ticket{}, false
	}
	_ = json.Unmarshal(chain, &t.AgentChain)
	if decided != nil {
		t.DecidedAt = *decided
	}
	if consumed != nil {
		t.ConsumedAt = *consumed
	}
	s.mem.mu.Lock()
	copied := t
	s.mem.tickets[t.ID] = &copied
	s.mem.mu.Unlock()
	return t, true
}

func (s *SQLStore) Decide(id, approverID, decision string) (Ticket, error) {
	if _, ok := s.Get(id); !ok {
		return Ticket{}, ErrNotUsable
	}
	out, err := s.mem.Decide(id, approverID, decision)
	if err != nil {
		return out, err
	}
	if s.db != nil {
		_, _ = s.db.ExecContext(context.Background(), `
UPDATE enterprise_approval_tickets SET status=?, approver_id=?, decided_at=?, updated_at=? WHERE id=? AND status='pending'
`, out.Status, out.ApproverID, out.DecidedAt, out.DecidedAt, id)
	}
	return out, nil
}

func (s *SQLStore) Consume(id string, bind Binding) (Ticket, error) {
	if _, ok := s.Get(id); !ok {
		return Ticket{}, ErrNotUsable
	}
	out, err := s.mem.Consume(id, bind)
	if err != nil {
		return out, err
	}
	if s.db != nil {
		_, _ = s.db.ExecContext(context.Background(), `
UPDATE enterprise_approval_tickets SET consumed_at=?, updated_at=? WHERE id=? AND consumed_at IS NULL
`, out.ConsumedAt, out.ConsumedAt, id)
	}
	return out, nil
}

func (s *SQLStore) ListPending(tenantID string) []Ticket {
	return s.mem.ListPending(tenantID)
}
