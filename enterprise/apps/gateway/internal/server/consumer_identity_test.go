package server

import (
	"context"
	"errors"
	"testing"
)

type fakeConsumerStore struct {
	sessions map[string]sessionAttributionRow // key: tenant|session
	agents   map[string]bool                  // key: tenant|agent (active)
	depts    map[string]string                // key: tenant|user
	err      error
}

func (f *fakeConsumerStore) SessionAttribution(_ context.Context, tenantID, sessionID string) (sessionAttributionRow, bool, error) {
	if f.err != nil {
		return sessionAttributionRow{}, false, f.err
	}
	row, ok := f.sessions[tenantID+"|"+sessionID]
	return row, ok, nil
}

func (f *fakeConsumerStore) AgentActive(_ context.Context, tenantID, agentID string) (bool, error) {
	if f.err != nil {
		return false, f.err
	}
	return f.agents[tenantID+"|"+agentID], nil
}

func (f *fakeConsumerStore) UserDept(_ context.Context, tenantID, userID string) (string, error) {
	if f.err != nil {
		return "", f.err
	}
	return f.depts[tenantID+"|"+userID], nil
}

func newContractResolver() *ConsumerResolver {
	store := &fakeConsumerStore{
		sessions: map[string]sessionAttributionRow{
			"T|S1": {BillingAgentID: "MAIN", CreatorUserID: "U1"},
			"T|S2": {BillingAgentID: "MAIN", CreatorUserID: "U2"},
			"T|S3": {BillingAgentID: "MAIN", CreatorUserID: ""},
		},
		agents: map[string]bool{"T|MAIN": true, "T|MEM": true},
		depts:  map[string]string{"T|U1": "D1", "T|U2": "D2"},
	}
	return NewConsumerResolver(store, map[int64]bool{9001: true}, ConsumerModeEnforce)
}

func managedIdentity(sessionID, headerAgent string) requestIdentity {
	return requestIdentity{
		TenantID:   "T",
		UserID:     "SVC-OWNER",
		AuthViaPAT: true,
		APITokenID: 9001,
		SessionID:  sessionID,
		AgentID:    headerAgent,
	}
}

func TestConsumerAttributionContract(t *testing.T) {
	r := newContractResolver()
	ctx := context.Background()

	// Same service PAT, two different session creators stay distinct.
	a1, st := r.Resolve(ctx, managedIdentity("S1", "MAIN"))
	if st != AttributionConfirmed || a1.BusinessUserID != "U1" || a1.BusinessDeptID != "D1" || a1.BillingAgentID != "MAIN" || a1.ExecutionAgentID != "MAIN" {
		t.Fatalf("creator U1 attribution = %+v status=%v", a1, st)
	}
	a2, st := r.Resolve(ctx, managedIdentity("S2", "MAIN"))
	if st != AttributionConfirmed || a2.BusinessUserID != "U2" || a2.BusinessDeptID != "D2" {
		t.Fatalf("creator U2 attribution = %+v status=%v", a2, st)
	}

	// Delegated member thread: billing stays with the session agent,
	// execution records the member agent.
	a3, st := r.Resolve(ctx, managedIdentity("S1", "MEM"))
	if st != AttributionConfirmed || a3.BillingAgentID != "MAIN" || a3.ExecutionAgentID != "MEM" || a3.BusinessUserID != "U1" {
		t.Fatalf("member attribution = %+v status=%v", a3, st)
	}

	// System session without a creator: confirmed billing, no personal user.
	a4, st := r.Resolve(ctx, managedIdentity("S3", "MAIN"))
	if st != AttributionConfirmed || a4.BusinessUserID != "" || a4.BillingAgentID != "MAIN" {
		t.Fatalf("system attribution = %+v status=%v", a4, st)
	}

	// Unknown execution agent clears only the execution dimension.
	a5, st := r.Resolve(ctx, managedIdentity("S1", "GHOST"))
	if st != AttributionConfirmed || a5.BillingAgentID != "MAIN" || a5.ExecutionAgentID != "" {
		t.Fatalf("ghost execution attribution = %+v status=%v", a5, st)
	}

	// Non-service PAT and plain JWT identities never gain attribution.
	otherPAT := managedIdentity("S1", "MAIN")
	otherPAT.APITokenID = 123
	if _, st := r.Resolve(ctx, otherPAT); st != AttributionNone {
		t.Fatalf("non-service PAT status = %v, want none", st)
	}
	jwtID := managedIdentity("S1", "MAIN")
	jwtID.AuthViaPAT = false
	jwtID.APITokenID = 0
	if _, st := r.Resolve(ctx, jwtID); st != AttributionNone {
		t.Fatalf("jwt status = %v, want none", st)
	}

	// Unknown session (including cross-tenant sessions) is invalid, not unavailable.
	if _, st := r.Resolve(ctx, managedIdentity("NOPE", "MAIN")); st != AttributionInvalid {
		t.Fatalf("unknown session status = %v, want invalid", st)
	}

	// Missing attribution headers: unattributed, no managed lookup.
	if _, st := r.Resolve(ctx, managedIdentity("", "")); st != AttributionNone {
		t.Fatalf("missing headers status = %v, want none", st)
	}
}

func TestConsumerAttributionUnavailableAndOff(t *testing.T) {
	ctx := context.Background()

	errStore := &fakeConsumerStore{err: errors.New("db down")}
	r := NewConsumerResolver(errStore, map[int64]bool{9001: true}, ConsumerModeEnforce)
	if _, st := r.Resolve(ctx, managedIdentity("S1", "MAIN")); st != AttributionUnavailable {
		t.Fatalf("store error status = %v, want unavailable", st)
	}

	nilStore := NewConsumerResolver(nil, map[int64]bool{9001: true}, ConsumerModeEnforce)
	if _, st := nilStore.Resolve(ctx, managedIdentity("S1", "MAIN")); st != AttributionUnavailable {
		t.Fatalf("nil store status = %v, want unavailable", st)
	}

	off := NewConsumerResolver(newContractResolver().store, map[int64]bool{9001: true}, ConsumerModeOff)
	if _, st := off.Resolve(ctx, managedIdentity("S1", "MAIN")); st != AttributionNone {
		t.Fatalf("off mode status = %v, want none", st)
	}
}

func TestParseServicePATIDs(t *testing.T) {
	ids := ParseServicePATIDs("9001, 42,9001,abc,-3,0")
	if len(ids) != 2 || !ids[9001] || !ids[42] {
		t.Fatalf("parsed ids = %v", ids)
	}
	if ids := ParseServicePATIDs(""); len(ids) != 0 {
		t.Fatalf("empty parse = %v", ids)
	}
}
