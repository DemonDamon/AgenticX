package a2a

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

// Registry looks up published agents by tenant and slug.
type Registry interface {
	LookupBySlug(ctx context.Context, tenantID, slug string) (AgentRecord, bool, error)
}

// MemoryRegistry is an in-memory registry for tests.
type MemoryRegistry struct {
	Agents []AgentRecord
}

func (m MemoryRegistry) LookupBySlug(_ context.Context, tenantID, slug string) (AgentRecord, bool, error) {
	for _, agent := range m.Agents {
		if agent.TenantID == tenantID && agent.Slug == slug {
			return agent, true, nil
		}
	}
	return AgentRecord{}, false, nil
}

// SQLRegistry reads enterprise_agents and published endpoints.
type SQLRegistry struct {
	DB *database.Handle
}

func (s SQLRegistry) LookupBySlug(ctx context.Context, tenantID, slug string) (AgentRecord, bool, error) {
	if s.DB == nil {
		return AgentRecord{}, false, nil
	}
	row, err := s.DB.QueryRowContext(ctx, `
SELECT a.id, a.tenant_id, a.slug, a.display_name, COALESCE(a.description,''), COALESCE(a.system_prompt,''),
       a.status, a.lifecycle, a.origin, a.latest_version, a.capability_ids, a.metadata,
       COALESCE(e.protocol_version,''), e.supported_interfaces
FROM enterprise_agents a
LEFT JOIN enterprise_agent_endpoints e ON e.tenant_id = a.tenant_id AND e.agent_id = a.id
WHERE a.tenant_id = ? AND a.slug = ?
LIMIT 1`, tenantID, slug)
	if err != nil {
		return AgentRecord{}, false, err
	}
	var rec AgentRecord
	var capsRaw, metaRaw, ifacesRaw []byte
	var protocol sql.NullString
	if err := row.Scan(&rec.ID, &rec.TenantID, &rec.Slug, &rec.DisplayName, &rec.Description, &rec.SystemPrompt,
		&rec.Status, &rec.Lifecycle, &rec.Origin, &rec.LatestVersion, &capsRaw, &metaRaw, &protocol, &ifacesRaw); err != nil {
		if err == sql.ErrNoRows {
			return AgentRecord{}, false, nil
		}
		return AgentRecord{}, false, err
	}
	rec.CapabilityIDs = parseStringList(capsRaw)
	rec.Metadata = map[string]any{}
	_ = json.Unmarshal(metaRaw, &rec.Metadata)
	if protocol.Valid {
		rec.ProtocolVersion = protocol.String
	}
	rec.Interfaces = parseInterfaces(ifacesRaw)
	return rec, true, nil
}

func parseStringList(raw []byte) []string {
	if len(raw) == 0 {
		return nil
	}
	var out []string
	if json.Unmarshal(raw, &out) == nil {
		return out
	}
	text := strings.TrimSpace(string(raw))
	text = strings.TrimPrefix(text, "{")
	text = strings.TrimSuffix(text, "}")
	if text == "" {
		return nil
	}
	parts := strings.Split(text, ",")
	for _, part := range parts {
		part = strings.Trim(strings.TrimSpace(part), `"`)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func parseInterfaces(raw []byte) []Interface {
	if len(raw) == 0 {
		return nil
	}
	var items []map[string]any
	if json.Unmarshal(raw, &items) != nil {
		return nil
	}
	out := make([]Interface, 0, len(items))
	for _, item := range items {
		url, _ := item["url"].(string)
		transport, _ := item["transport"].(string)
		if transport == "" {
			transport, _ = item["protocolBinding"].(string)
		}
		if url == "" {
			continue
		}
		out = append(out, Interface{URL: url, Transport: transport})
	}
	return out
}

// JSONRPCURL returns the first JSON-RPC interface URL.
func JSONRPCURL(agent AgentRecord) string {
	for _, item := range agent.Interfaces {
		t := strings.ToUpper(strings.ReplaceAll(item.Transport, "_", "-"))
		if t == "JSONRPC" || t == "JSON-RPC" || t == "" {
			return item.URL
		}
	}
	return ""
}
