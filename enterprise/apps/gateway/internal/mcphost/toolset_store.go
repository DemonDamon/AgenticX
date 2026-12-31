package mcphost

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

// ToolsetRecord is one enabled cross-server toolset.
type ToolsetRecord struct {
	ID              string
	TenantID        string
	Name            string
	DisplayName     string
	ReturnMode      string
	ReturnTags      []string
	Status          string
	RequiredScopes  []string
	ToolCallsPerMin int
}

// ToolsetItem is one pinned tool snapshot inside a toolset.
type ToolsetItem struct {
	ID                string
	ToolsetID         string
	TenantID          string
	SourceServerID    string
	SourceServerName  string
	SourceVersionID   string
	SourceToolName    string
	PublicName        string
	Description       string
	InputSchema       json.RawMessage
	OutputSchema      json.RawMessage
	Tags              []string
	Enabled           bool
	SourceFingerprint string
}

// ToolsetStore loads toolsets and their pinned items.
type ToolsetStore interface {
	GetToolsetByName(ctx context.Context, tenantID, name string) (*ToolsetRecord, error)
	ListActiveToolsets(ctx context.Context, tenantID string) ([]*ToolsetRecord, error)
	ListToolsetItems(ctx context.Context, toolsetID string) ([]ToolsetItem, error)
	GetSourceServer(ctx context.Context, tenantID, name string) (*ServerRecord, error)
}

type sqlToolsetStore struct {
	database *database.Handle
	registry *Registry
}

func NewSQLToolsetStore(handle *database.Handle, registry *Registry) ToolsetStore {
	if handle == nil {
		return nil
	}
	return &sqlToolsetStore{database: handle, registry: registry}
}

func (s *sqlToolsetStore) GetToolsetByName(ctx context.Context, tenantID, name string) (*ToolsetRecord, error) {
	if s == nil || s.database == nil {
		return nil, fmt.Errorf("mcp:server_not_found")
	}
	row, err := s.database.QueryRowContext(ctx, `
SELECT id, tenant_id, name, COALESCE(display_name,''), return_mode, return_tags, status, required_scopes, rate_limit
FROM mcp_toolsets
WHERE tenant_id = ? AND name = ? AND status = 'active'
LIMIT 1`, strings.TrimSpace(tenantID), strings.TrimSpace(name))
	if err != nil {
		return nil, fmt.Errorf("mcp:server_not_found")
	}
	rec, err := scanToolset(row)
	if err != nil {
		return nil, fmt.Errorf("mcp:server_not_found")
	}
	return rec, nil
}

func (s *sqlToolsetStore) ListActiveToolsets(ctx context.Context, tenantID string) ([]*ToolsetRecord, error) {
	if s == nil || s.database == nil {
		return nil, nil
	}
	rows, err := s.database.QueryContext(ctx, `
SELECT id, tenant_id, name, COALESCE(display_name,''), return_mode, return_tags, status, required_scopes, rate_limit
FROM mcp_toolsets
WHERE tenant_id = ? AND status = 'active'
ORDER BY name ASC`, strings.TrimSpace(tenantID))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*ToolsetRecord
	for rows.Next() {
		rec, err := scanToolset(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *sqlToolsetStore) ListToolsetItems(ctx context.Context, toolsetID string) ([]ToolsetItem, error) {
	if s == nil || s.database == nil {
		return nil, nil
	}
	rows, err := s.database.QueryContext(ctx, `
SELECT id, toolset_id, tenant_id, source_server_id, source_server_name, COALESCE(source_version_id,''),
       source_tool_name, public_name, COALESCE(description,''), input_schema, output_schema, tags, enabled, source_fingerprint
FROM mcp_toolset_items
WHERE toolset_id = ?
ORDER BY public_name ASC`, strings.TrimSpace(toolsetID))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ToolsetItem
	for rows.Next() {
		var item ToolsetItem
		var input, output, tags []byte
		if err := rows.Scan(&item.ID, &item.ToolsetID, &item.TenantID, &item.SourceServerID, &item.SourceServerName, &item.SourceVersionID, &item.SourceToolName, &item.PublicName, &item.Description, &input, &output, &tags, &item.Enabled, &item.SourceFingerprint); err != nil {
			return nil, err
		}
		item.InputSchema = json.RawMessage(input)
		if len(output) > 0 {
			item.OutputSchema = json.RawMessage(output)
		}
		item.Tags = parseJSONStringList(tags)
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *sqlToolsetStore) GetSourceServer(ctx context.Context, tenantID, name string) (*ServerRecord, error) {
	if s == nil || s.registry == nil {
		return nil, fmt.Errorf("mcp:server_not_found")
	}
	return s.registry.lookupMCPServer(ctx, tenantID, name)
}

type toolsetScanner interface {
	Scan(dest ...any) error
}

func scanToolset(row toolsetScanner) (*ToolsetRecord, error) {
	var rec ToolsetRecord
	var tags, scopes, rate []byte
	if err := row.Scan(&rec.ID, &rec.TenantID, &rec.Name, &rec.DisplayName, &rec.ReturnMode, &tags, &rec.Status, &scopes, &rate); err != nil {
		return nil, err
	}
	rec.ReturnTags = parseJSONStringList(tags)
	rec.RequiredScopes = parseJSONStringList(scopes)
	rec.ToolCallsPerMin = toolCallsPerMinuteFromRateLimit(rate)
	rec.ReturnMode = normalizeReturnMode(rec.ReturnMode)
	return &rec, nil
}

func parseJSONStringList(raw []byte) []string {
	if len(raw) == 0 {
		return nil
	}
	var out []string
	if err := json.Unmarshal(raw, &out); err == nil {
		return out
	}
	return decodeScopes(raw)
}

func serverRecordFromToolset(ts *ToolsetRecord) *ServerRecord {
	if ts == nil {
		return nil
	}
	return &ServerRecord{
		ID:              ts.ID,
		TenantID:        ts.TenantID,
		Name:            ts.Name,
		DisplayName:     ts.DisplayName,
		Transport:       "streamable-http",
		BackendType:     BackendToolset,
		RequiredScopes:  ts.RequiredScopes,
		Status:          ts.Status,
		ToolCallsPerMin: ts.ToolCallsPerMin,
	}
}
