package server

import (
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/identity"
	"github.com/agenticx/enterprise/gateway/internal/quota"
)

func chainBudgetTestTracker(t *testing.T) *quota.Tracker {
	t.Helper()
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "budgets.json")
	usagePath := filepath.Join(dir, "budget-usage.json")
	t.Setenv("GATEWAY_BUDGET_CONFIG_FILE", cfgPath)
	t.Setenv("GATEWAY_BUDGET_USAGE_FILE", usagePath)
	return quota.NewTracker(filepath.Join(dir, "quotas.json"), usagePath, nil)
}

func TestChainBudgetExchangeCreatesIDAndQuotaContextReserves(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	srv := testAgentServer(t, defaultLookup())
	srv.quotaTracker = chainBudgetTestTracker(t)
	rec := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "MAIN", "audience": "model", "chain_budget_limit": 100,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	token, _ := decodeExchange(t, rec)["token"].(string)
	claims, err := identity.Verify(srv.agentKeys, token, identity.AudienceModel, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if claims.ChainBudgetID == "" || claims.ChainBudgetLimit != 100 || claims.ChainBudgetUnit != quota.BudgetUnitTokens {
		t.Fatalf("claims=%+v", claims)
	}
	reqIdentity := requestIdentity{
		TenantID:            claims.TenantID,
		UserID:              claims.AuthSubject,
		TokenID:             claims.TokenID,
		ChainBudgetID:       claims.ChainBudgetID,
		ChainBudgetUnit:     claims.ChainBudgetUnit,
		ChainBudgetLimit:    claims.ChainBudgetLimit,
		ChainBudgetHopLimit: claims.ChainBudgetHopLimit,
	}
	qctx := srv.quotaContext(reqIdentity, "m")
	if qctx.ChainBudgetID != claims.ChainBudgetID {
		t.Fatalf("quotaContext budget=%s want %s", qctx.ChainBudgetID, claims.ChainBudgetID)
	}
	if d := srv.quotaTracker.CheckBudget(qctx, 40, 0); !d.Allowed {
		t.Fatalf("reserve 40: %+v", d)
	}
}

func TestChainBudgetRejectsHopLimitAboveParentRemaining(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	srv := testAgentServer(t, defaultLookup())
	srv.quotaTracker = chainBudgetTestTracker(t)
	parentRec := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "MAIN", "audience": "model", "chain_budget_limit": 100,
	})
	parent, _ := decodeExchange(t, parentRec)["token"].(string)
	claims, err := identity.Verify(srv.agentKeys, parent, identity.AudienceModel, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	qctx := srv.quotaContext(requestIdentity{
		TenantID:         claims.TenantID,
		UserID:           claims.AuthSubject,
		TokenID:          claims.TokenID,
		ChainBudgetID:    claims.ChainBudgetID,
		ChainBudgetUnit:  claims.ChainBudgetUnit,
		ChainBudgetLimit: claims.ChainBudgetLimit,
	}, "m")
	reserved := srv.quotaTracker.CheckBudget(qctx, 40, 0)
	if !reserved.Allowed {
		t.Fatalf("parent reserve: %+v", reserved)
	}
	if err := srv.quotaTracker.SettleBudgetReceipt(reserved.Receipt, 40, 0); err != nil {
		t.Fatal(err)
	}
	child := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "MEM", "audience": "model", "parent_token": parent, "chain_budget_hop_limit": 70,
	})
	if child.Code == http.StatusOK {
		t.Fatalf("hop 70 must be rejected when remaining is 60: %s", child.Body.String())
	}
}

func TestChainBudgetAllowsSmallerHopLimit(t *testing.T) {
	t.Setenv("GATEWAY_CHAIN_BUDGET_MODE", "enforce")
	srv := testAgentServer(t, defaultLookup())
	srv.quotaTracker = chainBudgetTestTracker(t)
	parentRec := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "MAIN", "audience": "model", "chain_budget_limit": 100,
	})
	parent, _ := decodeExchange(t, parentRec)["token"].(string)
	claims, err := identity.Verify(srv.agentKeys, parent, identity.AudienceModel, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	qctx := srv.quotaContext(requestIdentity{
		TenantID:         claims.TenantID,
		UserID:           claims.AuthSubject,
		TokenID:          claims.TokenID,
		ChainBudgetID:    claims.ChainBudgetID,
		ChainBudgetUnit:  claims.ChainBudgetUnit,
		ChainBudgetLimit: claims.ChainBudgetLimit,
	}, "m")
	reserved := srv.quotaTracker.CheckBudget(qctx, 40, 0)
	if !reserved.Allowed {
		t.Fatalf("parent reserve: %+v", reserved)
	}
	if err := srv.quotaTracker.SettleBudgetReceipt(reserved.Receipt, 40, 0); err != nil {
		t.Fatal(err)
	}
	child := exchangeRequest(t, srv, map[string]any{
		"session_id": "S1", "agent_id": "MEM", "audience": "model", "parent_token": parent, "chain_budget_hop_limit": 20,
	})
	if child.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", child.Code, child.Body.String())
	}
	token, _ := decodeExchange(t, child)["token"].(string)
	got, err := identity.Verify(srv.agentKeys, token, identity.AudienceModel, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if got.ChainBudgetID != claims.ChainBudgetID || got.ChainBudgetHopLimit != 20 {
		t.Fatalf("child claims=%+v", got)
	}
}
