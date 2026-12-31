package mcphost

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/approval"
)

var (
	errApprovalRequired    = errors.New("mcp:approval_required")
	errIdempotencyRequired = errors.New("mcp:idempotency_key_required")
	errIdempotencyUnknown  = errors.New("mcp:idempotency_unknown")
	writeToolName          = regexp.MustCompile(`^(write|create|update|delete|put|post|remove|execute)_`)
)

func IdempotencyKeyFrom(ctx context.Context) string {
	return approval.IdempotencyKeyFrom(ctx)
}

func withApprovalHeaders(r *http.Request) context.Context {
	ctx := r.Context()
	if ticket := strings.TrimSpace(r.Header.Get("X-Agenticx-Approval-Ticket")); ticket != "" {
		ctx = approval.WithTicketID(ctx, ticket)
	}
	if key := strings.TrimSpace(r.Header.Get("Idempotency-Key")); key != "" {
		ctx = approval.WithIdempotencyKey(ctx, key)
	}
	return ctx
}

func isWriteTool(name string, meta map[string]any) bool {
	if meta != nil {
		if v, ok := meta["write"].(bool); ok && v {
			return true
		}
	}
	return writeToolName.MatchString(strings.TrimSpace(name))
}

func requesterID(identity Identity) string {
	if strings.TrimSpace(identity.BusinessUserID) != "" {
		return identity.BusinessUserID
	}
	return identity.UserID
}

func (h *Host) enforceApproval(ctx context.Context, identity Identity, rec *ServerRecord, tool string, args map[string]any) error {
	if h.tickets == nil {
		h.tickets = approval.NewStore()
	}
	digest := approval.ParamsDigest(args)
	resource := strings.TrimSpace(rec.Name) + "/" + strings.TrimSpace(tool)
	if id := approval.TicketIDFrom(ctx); id != "" {
		_, err := h.tickets.Consume(id, approval.Binding{
			TenantID:      identity.TenantID,
			RequesterID:   requesterID(identity),
			AgentChain:    identity.AgentChain,
			ResourceType:  "tool",
			ResourceValue: resource,
			ParamsSHA256:  digest,
			RuleVersion:   identity.RuleVersion,
		})
		return err
	}
	opened := h.tickets.Open(approval.Ticket{
		TenantID:      identity.TenantID,
		RequesterID:   requesterID(identity),
		AgentChain:    append([]string{}, identity.AgentChain...),
		ResourceType:  "tool",
		ResourceValue: resource,
		ParamsSHA256:  digest,
		RuleID:        "require_approval",
		RuleVersion:   identity.RuleVersion,
	})
	return errors.New("mcp:approval_required:" + opened.ID)
}

func (h *Host) idempotencyState(tenant, server, tool, key string) string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.idempotency == nil {
		return ""
	}
	return h.idempotency[tenant+"|"+server+"|"+tool+"|"+key]
}

func (h *Host) setIdempotency(tenant, server, tool, key, state string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.idempotency == nil {
		h.idempotency = map[string]string{}
	}
	h.idempotency[tenant+"|"+server+"|"+tool+"|"+key] = state
}
