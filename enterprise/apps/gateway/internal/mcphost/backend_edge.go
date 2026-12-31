package mcphost

import (
	"context"
	"fmt"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/edge"
)

// EdgeBackend forwards tool calls to a desktop outbound session.
type EdgeBackend struct {
	manager *edge.Manager
}

func NewEdgeBackend(manager *edge.Manager) *EdgeBackend {
	return &EdgeBackend{manager: manager}
}

func (b *EdgeBackend) Name() string { return BackendEdge }

func (b *EdgeBackend) ListTools(ctx context.Context, rec *ServerRecord) ([]Tool, error) {
	if b == nil || b.manager == nil || rec == nil {
		return nil, fmt.Errorf("edge:unavailable")
	}
	share, ok := b.manager.LookupShare(rec.TenantID, rec.Name)
	if !ok {
		return []Tool{}, nil
	}
	identity, _ := IdentityFrom(ctx)
	caller := strings.TrimSpace(identity.BusinessUserID)
	if caller == "" {
		caller = strings.TrimSpace(identity.UserID)
	}
	visible := b.manager.ListVisible(rec.TenantID, identity.UserID, caller, identity.DepartmentID)
	allowed := false
	for _, item := range visible {
		if item.HostedName == rec.Name {
			allowed = true
			share = item
			break
		}
	}
	if !allowed {
		return []Tool{}, nil
	}
	out := make([]Tool, 0, len(share.Tools))
	for _, spec := range share.Tools {
		schema := spec.InputSchema
		if len(schema) == 0 {
			schema = defaultInputSchema()
		}
		out = append(out, Tool{
			Name:        spec.Name,
			Description: spec.Description,
			InputSchema: schema,
			Enabled:     true,
		})
	}
	return out, nil
}

func (b *EdgeBackend) CallTool(ctx context.Context, rec *ServerRecord, name string, args map[string]any) (CallResult, error) {
	if b == nil || b.manager == nil || rec == nil {
		return CallResult{}, fmt.Errorf("edge:unavailable")
	}
	identity, _ := IdentityFrom(ctx)
	result, err := b.manager.Call(ctx, edge.CallRequest{
		TenantID:     rec.TenantID,
		UserID:       identity.UserID,
		BusinessUser: identity.BusinessUserID,
		DeptID:       identity.DepartmentID,
		HostedName:   rec.Name,
		Tool:         name,
		Arguments:    args,
	})
	if err != nil {
		return textResult(err.Error(), true), err
	}
	return textResult(result.Content, result.IsError), nil
}

func edgeRecordFromShare(share *edge.ShareRecord) *ServerRecord {
	if share == nil {
		return nil
	}
	tools := make([]Tool, 0, len(share.Tools))
	for _, spec := range share.Tools {
		schema := spec.InputSchema
		if len(schema) == 0 {
			schema = defaultInputSchema()
		}
		tools = append(tools, Tool{Name: spec.Name, Description: spec.Description, InputSchema: schema, Enabled: true})
	}
	return &ServerRecord{
		TenantID:    share.TenantID,
		Name:        share.HostedName,
		DisplayName: share.LocalName,
		Transport:   "streamable-http",
		BackendType: BackendEdge,
		BackendConfig: map[string]any{
			"device_id":     share.DeviceID,
			"owner_user_id": share.OwnerUserID,
			"local_name":    share.LocalName,
			"caller_scope":  share.CallerScope,
			"expires_at":    share.ExpiresAt.UTC().Format("2006-01-02T15:04:05Z"),
		},
		Status: "active",
		Tools:  tools,
	}
}
