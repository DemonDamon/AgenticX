package approval

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func sampleTicket() Ticket {
	return Ticket{
		TenantID:      "T1",
		RequesterID:   "U1",
		AgentChain:    []string{"MAIN"},
		ResourceType:  "tool",
		ResourceValue: "erp/write_invoice",
		ParamsSHA256:  ParamsDigest(map[string]any{"id": "1"}),
		RuleID:        "R1",
		RuleVersion:   "v1",
	}
}

func bindOf(t Ticket) Binding {
	return Binding{
		TenantID: t.TenantID, RequesterID: t.RequesterID, AgentChain: t.AgentChain,
		ResourceType: t.ResourceType, ResourceValue: t.ResourceValue,
		ParamsSHA256: t.ParamsSHA256, RuleVersion: t.RuleVersion,
	}
}

func TestConsumeOnce(t *testing.T) {
	s := NewStore()
	opened := s.Open(sampleTicket())
	if _, err := s.Decide(opened.ID, "U2", "approve"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Consume(opened.ID, bindOf(opened)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Consume(opened.ID, bindOf(opened)); err == nil {
		t.Fatal("second consume must fail")
	}
}

func TestRejectEndsCall(t *testing.T) {
	s := NewStore()
	opened := s.Open(sampleTicket())
	if _, err := s.Decide(opened.ID, "U2", "reject"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Consume(opened.ID, bindOf(opened)); err == nil {
		t.Fatal("rejected ticket must not consume")
	}
}

func TestExpiredTicketRejected(t *testing.T) {
	s := NewStore()
	now := time.Date(2026, 12, 31, 0, 0, 0, 0, time.UTC)
	s.SetNow(func() time.Time { return now })
	opened := s.Open(sampleTicket())
	s.SetNow(func() time.Time { return now.Add(16 * time.Minute) })
	if _, err := s.Decide(opened.ID, "U2", "approve"); err != ErrExpired {
		t.Fatalf("err=%v", err)
	}
}

func TestConcurrentApproveOnlyOnce(t *testing.T) {
	s := NewStore()
	opened := s.Open(sampleTicket())
	var okCount atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.Decide(opened.ID, "U2", "approve"); err == nil {
				okCount.Add(1)
			}
		}()
	}
	wg.Wait()
	if okCount.Load() != 1 {
		t.Fatalf("successes=%d", okCount.Load())
	}
}

func TestParamChangeRequiresNewTicket(t *testing.T) {
	s := NewStore()
	opened := s.Open(sampleTicket())
	if _, err := s.Decide(opened.ID, "U2", "approve"); err != nil {
		t.Fatal(err)
	}
	bind := bindOf(opened)
	bind.ParamsSHA256 = ParamsDigest(map[string]any{"id": "2"})
	if _, err := s.Consume(opened.ID, bind); err == nil {
		t.Fatal("changed params must not consume")
	}
}

func TestSelfApproveDenied(t *testing.T) {
	s := NewStore()
	opened := s.Open(sampleTicket())
	if _, err := s.Decide(opened.ID, "U1", "approve"); err != ErrSelfApprove {
		t.Fatalf("err=%v", err)
	}
}

func TestSelfApproveAllowedByRule(t *testing.T) {
	s := NewStore()
	ticket := sampleTicket()
	ticket.AllowSelfApprove = true
	opened := s.Open(ticket)
	if _, err := s.Decide(opened.ID, "U1", "approve"); err != nil {
		t.Fatal(err)
	}
}
