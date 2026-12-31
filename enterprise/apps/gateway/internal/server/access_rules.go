package server

import (
	"context"
	"database/sql"
	"net/http"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/authz"
	"github.com/agenticx/enterprise/gateway/internal/mcphost"
	"github.com/agenticx/enterprise/gateway/internal/openai"
)

func (s *Server) enforceAccessRules(w http.ResponseWriter, r *http.Request, identity requestIdentity, resourceType, resourceValue string) bool {
	mode := authz.ModeFromEnv()
	if mode == authz.ModeOff {
		return true
	}
	if s.accessLoader == nil || !s.accessLoader.HasGood() {
		if s.logger != nil {
			s.logger.Warn("access_rules_snapshot_missing", "mode", string(mode), "resource_type", resourceType, "resource", resourceValue)
		}
		if mode == authz.ModeEnforce {
			writeAPIError(w, openai.Forbidden("access denied"))
			return false
		}
		return true
	}
	keys, err := s.accessAssignmentKeys(r.Context(), identity)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("access_rules_keys_unavailable", "error", err, "mode", string(mode))
		}
		if mode == authz.ModeEnforce {
			writeAPIError(w, openai.APIError{HTTPStatus: http.StatusServiceUnavailable, Code: "50300", Message: "access rules unavailable"})
			return false
		}
		return true
	}
	decision := authz.Evaluate(authz.Input{
		TenantID:       identity.TenantID,
		AssignmentKeys: keys,
		AgentChain:     identity.AgentChain,
		ResourceType:   resourceType,
		ResourceValue:  resourceValue,
		Rules:          s.accessLoader.AllRules(),
	})
	if decision.Allowed {
		return true
	}
	if s.logger != nil {
		s.logger.Warn("access_rules_denied", "reason", decision.Reason, "rule_id", decision.HitRuleID, "resource_type", resourceType, "resource", resourceValue, "mode", string(mode))
	}
	if mode == authz.ModeObserve {
		return true
	}
	writeAPIError(w, openai.Forbidden("access denied"))
	return false
}

func (s *Server) accessAssignmentKeys(ctx context.Context, identity requestIdentity) ([]string, error) {
	if s.accessKeys != nil {
		return s.accessKeys(ctx, identity)
	}
	userID := strings.TrimSpace(identity.BusinessUserID)
	email := strings.TrimSpace(identity.UserEmail)
	deptID := strings.TrimSpace(identity.DepartmentID)
	if userID == "" {
		userID = strings.TrimSpace(identity.UserID)
	} else if s.database != nil {
		lookedEmail, lookedDept, err := lookupUserEmailDept(ctx, s, identity.TenantID, userID)
		if err != nil {
			return nil, err
		}
		if lookedEmail != "" {
			email = lookedEmail
		}
		if lookedDept != "" {
			deptID = lookedDept
		}
	}
	mcpID := mcphost.Identity{
		TenantID:     identity.TenantID,
		UserID:       userID,
		UserEmail:    email,
		DepartmentID: deptID,
	}
	if s.mcpHost != nil {
		return s.mcpHost.AssignmentKeys(ctx, mcpID)
	}
	return mcphost.BaseAssignmentKeys(mcpID), nil
}

func lookupUserEmailDept(ctx context.Context, s *Server, tenantID, userID string) (string, string, error) {
	if s == nil || s.database == nil {
		return "", "", nil
	}
	row, err := s.database.QueryRowContext(ctx,
		`SELECT COALESCE(email, ''), COALESCE(dept_id, '') FROM users WHERE id = ? AND tenant_id = ? LIMIT 1`,
		userID, tenantID)
	if err != nil {
		return "", "", err
	}
	var email, deptID string
	scanErr := row.Scan(&email, &deptID)
	if scanErr == sql.ErrNoRows {
		return "", "", nil
	}
	if scanErr != nil {
		return "", "", scanErr
	}
	return email, deptID, nil
}

func (s *Server) mcpAccessGuard(ctx context.Context, identity mcphost.Identity, serverName, toolName string) error {
	mode := authz.ModeFromEnv()
	if mode == authz.ModeOff {
		return nil
	}
	reqID := requestIdentity{
		TenantID:       identity.TenantID,
		UserID:         identity.UserID,
		UserEmail:      identity.UserEmail,
		DepartmentID:   identity.DepartmentID,
		BusinessUserID: identity.BusinessUserID,
		AgentChain:     append([]string{}, identity.AgentChain...),
	}
	if s.accessLoader == nil || !s.accessLoader.HasGood() {
		if s.logger != nil {
			s.logger.Warn("access_rules_snapshot_missing", "mode", string(mode), "resource_type", "tool")
		}
		if mode == authz.ModeEnforce {
			return errAccessDenied
		}
		return nil
	}
	keys, err := s.accessAssignmentKeys(ctx, reqID)
	if err != nil {
		if mode == authz.ModeEnforce {
			return errAccessUnavailable
		}
		return nil
	}
	decision := authz.Evaluate(authz.Input{
		TenantID:       identity.TenantID,
		AssignmentKeys: keys,
		AgentChain:     identity.AgentChain,
		ResourceType:   "tool",
		ResourceValue:  strings.TrimSpace(serverName) + "/" + strings.TrimSpace(toolName),
		Rules:          s.accessLoader.AllRules(),
	})
	if decision.Allowed {
		return nil
	}
	if s.logger != nil {
		s.logger.Warn("access_rules_denied", "reason", decision.Reason, "rule_id", decision.HitRuleID, "resource_type", "tool", "resource", serverName+"/"+toolName, "mode", string(mode))
	}
	if mode == authz.ModeObserve {
		return nil
	}
	if decision.Reason == "require_approval" {
		return errApprovalRequired
	}
	return errAccessDenied
}
