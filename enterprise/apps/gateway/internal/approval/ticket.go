package approval

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"sync"
	"time"
)

const DefaultTTL = 15 * time.Minute

var (
	ErrNotPending     = errors.New("approval ticket is not pending")
	ErrExpired        = errors.New("approval ticket expired")
	ErrSelfApprove    = errors.New("requester cannot approve this ticket")
	ErrNotUsable      = errors.New("approval ticket is not usable")
	ErrAlreadyDecided = errors.New("approval ticket already decided")
)

// Ticket is one approval request.
type Ticket struct {
	ID               string
	TenantID         string
	Kind             string
	RequesterID      string
	AgentChain       []string
	ResourceType     string
	ResourceValue    string
	ParamsSHA256     string
	RuleID           string
	RuleVersion      string
	AllowSelfApprove bool
	Status           string
	ApproverID       string
	ExpiresAt        time.Time
	DecidedAt        time.Time
	ConsumedAt       time.Time
	CreatedAt        time.Time
}

// Binding is the consume-time identity of a call.
type Binding struct {
	TenantID      string
	RequesterID   string
	AgentChain    []string
	ResourceType  string
	ResourceValue string
	ParamsSHA256  string
	RuleVersion   string
}

// Store is an in-memory ticket store used by gateway tests and single-process mode.
type Store struct {
	mu      sync.Mutex
	tickets map[string]*Ticket
	now     func() time.Time
}

func NewStore() *Store {
	return &Store{tickets: map[string]*Ticket{}, now: func() time.Time { return time.Now().UTC() }}
}

func (s *Store) SetNow(now func() time.Time) {
	if s == nil || now == nil {
		return
	}
	s.now = now
}

func ParamsDigest(args map[string]any) string {
	raw := canonicalJSON(args)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func canonicalJSON(v any) []byte {
	switch typed := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(typed))
		for k := range typed {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		buf := []byte("{")
		for i, k := range keys {
			if i > 0 {
				buf = append(buf, ',')
			}
			key, _ := json.Marshal(k)
			buf = append(buf, key...)
			buf = append(buf, ':')
			buf = append(buf, canonicalJSON(typed[k])...)
		}
		buf = append(buf, '}')
		return buf
	case []any:
		buf := []byte("[")
		for i, item := range typed {
			if i > 0 {
				buf = append(buf, ',')
			}
			buf = append(buf, canonicalJSON(item)...)
		}
		buf = append(buf, ']')
		return buf
	default:
		raw, _ := json.Marshal(typed)
		return raw
	}
}

func newID() string {
	buf := make([]byte, 13)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func (s *Store) Open(t Ticket) Ticket {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if t.ID == "" {
		t.ID = newID()
	}
	if t.Kind == "" {
		t.Kind = "access_require_approval"
	}
	t.Status = "pending"
	t.CreatedAt = now
	t.ExpiresAt = now.Add(DefaultTTL)
	copied := t
	copied.AgentChain = append([]string{}, t.AgentChain...)
	s.tickets[t.ID] = &copied
	return copied
}

func (s *Store) Get(id string) (Ticket, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row, ok := s.tickets[id]
	if !ok {
		return Ticket{}, false
	}
	return *row, true
}

func (s *Store) ListPending(tenantID string) []Ticket {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Ticket
	now := s.now()
	for _, row := range s.tickets {
		if row.TenantID != tenantID || row.Status != "pending" {
			continue
		}
		if now.After(row.ExpiresAt) {
			continue
		}
		out = append(out, *row)
	}
	return out
}

func (s *Store) Decide(id, approverID, decision string) (Ticket, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row, ok := s.tickets[id]
	if !ok {
		return Ticket{}, ErrNotUsable
	}
	now := s.now()
	if now.After(row.ExpiresAt) {
		return *row, ErrExpired
	}
	if row.Status != "pending" {
		return *row, ErrNotPending
	}
	if decision != "approve" && decision != "reject" {
		return *row, ErrNotUsable
	}
	if decision == "approve" && approverID == row.RequesterID && !row.AllowSelfApprove {
		return *row, ErrSelfApprove
	}
	if decision == "approve" {
		row.Status = "approved"
	} else {
		row.Status = "rejected"
	}
	row.ApproverID = approverID
	row.DecidedAt = now
	return *row, nil
}

func chainEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func (s *Store) Consume(id string, bind Binding) (Ticket, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	row, ok := s.tickets[id]
	if !ok {
		return Ticket{}, ErrNotUsable
	}
	now := s.now()
	if now.After(row.ExpiresAt) {
		return *row, ErrExpired
	}
	if row.Status != "approved" || !row.ConsumedAt.IsZero() {
		return *row, ErrNotUsable
	}
	if row.TenantID != bind.TenantID || row.RequesterID != bind.RequesterID || row.ResourceType != bind.ResourceType || row.ResourceValue != bind.ResourceValue || row.ParamsSHA256 != bind.ParamsSHA256 || row.RuleVersion != bind.RuleVersion || !chainEqual(row.AgentChain, bind.AgentChain) {
		return *row, ErrNotUsable
	}
	row.ConsumedAt = now
	return *row, nil
}
