package mcphost

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

var errDirectoryNotFound = errors.New("not found")

type directoryAgent struct {
	ID             string
	DisplayName    string
	Description    string
	Status         string
	Lifecycle      string
	AssignmentKeys []string
	CapabilityIDs  []string
}

type directoryTool struct {
	ID          string
	Name        string
	Description string
	ServerID    string
	ServerName  string
}

type directorySkill struct {
	ID             string
	Name           string
	Description    string
	AssignmentKeys []string
}

type directoryStore interface {
	ListAgents(ctx context.Context, tenantID string) ([]directoryAgent, error)
	ListTools(ctx context.Context, tenantID string) ([]directoryTool, error)
	ListSkills(ctx context.Context, tenantID string) ([]directorySkill, error)
}

type DirectoryHit struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
}

type Directory struct {
	store       directoryStore
	entitlement *EntitlementChecker
}

func NewDirectory(handle *database.Handle, entitlement *EntitlementChecker) *Directory {
	return &Directory{store: sqlDirectoryStore{database: handle}, entitlement: entitlement}
}

func NewDirectoryWithStore(store directoryStore, entitlement *EntitlementChecker) *Directory {
	return &Directory{store: store, entitlement: entitlement}
}

type ExportAgent = directoryAgent

type memoryDirectoryStore struct {
	agents []directoryAgent
	tools  []directoryTool
	skills []directorySkill
}

func (m memoryDirectoryStore) ListAgents(context.Context, string) ([]directoryAgent, error) {
	return m.agents, nil
}
func (m memoryDirectoryStore) ListTools(context.Context, string) ([]directoryTool, error) {
	return m.tools, nil
}
func (m memoryDirectoryStore) ListSkills(context.Context, string) ([]directorySkill, error) {
	return m.skills, nil
}

func ExportFakeStore(agents []directoryAgent, tools []directoryTool, skills []directorySkill) directoryStore {
	return memoryDirectoryStore{agents: agents, tools: tools, skills: skills}
}

func (d *Directory) callerKeys(ctx context.Context, identity Identity) ([]string, error) {
	if d != nil && d.entitlement != nil && d.entitlement.database != nil {
		return d.entitlement.assignmentKeys(ctx, identity.TenantID, identity)
	}
	return baseAssignmentKeys(identity), nil
}

func keysIntersect(have, want []string) bool {
	set := map[string]struct{}{}
	for _, key := range have {
		key = strings.TrimSpace(key)
		if key != "" {
			set[key] = struct{}{}
		}
	}
	for _, key := range want {
		if _, ok := set[strings.TrimSpace(key)]; ok {
			return true
		}
	}
	return false
}

func visibleAgent(agent directoryAgent, keys []string) bool {
	if agent.Status == "disabled" || agent.Lifecycle != "published" {
		return false
	}
	return keysIntersect(agent.AssignmentKeys, keys)
}

func matchesKeyword(query string, parts ...string) bool {
	needle := strings.ToLower(strings.TrimSpace(query))
	if needle == "" {
		return true
	}
	return strings.Contains(strings.ToLower(strings.Join(parts, "\n")), needle)
}

func (d *Directory) Search(ctx context.Context, identity Identity, kind, query string) ([]DirectoryHit, error) {
	if d == nil || d.store == nil {
		return []DirectoryHit{}, nil
	}
	keys, err := d.callerKeys(ctx, identity)
	if err != nil {
		return nil, err
	}
	switch kind {
	case "agents", "agent":
		agents, err := d.store.ListAgents(ctx, identity.TenantID)
		if err != nil {
			return nil, err
		}
		out := make([]DirectoryHit, 0)
		for _, agent := range agents {
			if !visibleAgent(agent, keys) {
				continue
			}
			if !matchesKeyword(query, agent.DisplayName, agent.Description, strings.Join(agent.CapabilityIDs, " ")) {
				continue
			}
			out = append(out, DirectoryHit{ID: agent.ID, Kind: "agent", Name: agent.DisplayName, Description: agent.Description})
		}
		return out, nil
	case "tools", "tool":
		tools, err := d.store.ListTools(ctx, identity.TenantID)
		if err != nil {
			return nil, err
		}
		out := make([]DirectoryHit, 0)
		for _, tool := range tools {
			if d.entitlement != nil && d.entitlement.database != nil {
				rec := &ServerRecord{ID: tool.ServerID, Name: tool.ServerName, TenantID: identity.TenantID, Status: "active"}
				decision, checkErr := d.entitlement.Check(ctx, identity, rec)
				if checkErr != nil || revoked(decision) {
					continue
				}
				scopes := identity.Scopes
				if decision.Governed && decision.Allowed {
					scopes = grantServerScopes(identity.Scopes, tool.ServerName)
				}
				if !CanListTools(scopes, tool.ServerName, rec.RequiredScopes) {
					continue
				}
			}
			if !matchesKeyword(query, tool.Name, tool.Description, tool.ServerName) {
				continue
			}
			out = append(out, DirectoryHit{ID: tool.ID, Kind: "tool", Name: tool.Name, Description: tool.Description})
		}
		return out, nil
	case "skills", "skill":
		skills, err := d.store.ListSkills(ctx, identity.TenantID)
		if err != nil {
			return nil, err
		}
		out := make([]DirectoryHit, 0)
		for _, skill := range skills {
			if !keysIntersect(skill.AssignmentKeys, keys) {
				continue
			}
			if !matchesKeyword(query, skill.Name, skill.Description) {
				continue
			}
			out = append(out, DirectoryHit{ID: skill.ID, Kind: "skill", Name: skill.Name, Description: skill.Description})
		}
		return out, nil
	default:
		return nil, errors.New("invalid kind")
	}
}

func (d *Directory) Detail(ctx context.Context, identity Identity, kind, id string) (DirectoryHit, error) {
	id = strings.TrimSpace(id)
	hits, err := d.Search(ctx, identity, kind, "")
	if err != nil {
		return DirectoryHit{}, err
	}
	for _, hit := range hits {
		if hit.ID == id {
			return hit, nil
		}
	}
	return DirectoryHit{}, errDirectoryNotFound
}

type sqlDirectoryStore struct {
	database *database.Handle
}

func parseKeyList(raw []byte) []string {
	if len(raw) == 0 {
		return nil
	}
	var jsonKeys []string
	if err := json.Unmarshal(raw, &jsonKeys); err == nil {
		return jsonKeys
	}
	text := strings.TrimSpace(string(raw))
	text = strings.TrimPrefix(text, "{")
	text = strings.TrimSuffix(text, "}")
	if text == "" {
		return nil
	}
	parts := strings.Split(text, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.Trim(strings.TrimSpace(part), `"`)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func (s sqlDirectoryStore) ListAgents(ctx context.Context, tenantID string) ([]directoryAgent, error) {
	if s.database == nil {
		return nil, nil
	}
	rows, err := s.database.QueryContext(ctx, `
SELECT id, display_name, COALESCE(description,''), status, lifecycle, assignment_keys, capability_ids
FROM enterprise_agents WHERE tenant_id = ?`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []directoryAgent
	for rows.Next() {
		var item directoryAgent
		var keysRaw, capsRaw []byte
		if err := rows.Scan(&item.ID, &item.DisplayName, &item.Description, &item.Status, &item.Lifecycle, &keysRaw, &capsRaw); err != nil {
			return nil, err
		}
		item.AssignmentKeys = parseKeyList(keysRaw)
		item.CapabilityIDs = parseKeyList(capsRaw)
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s sqlDirectoryStore) ListTools(ctx context.Context, tenantID string) ([]directoryTool, error) {
	if s.database == nil {
		return nil, nil
	}
	rows, err := s.database.QueryContext(ctx, `
SELECT t.id, t.tool_name, COALESCE(t.description,''), s.id, s.name
FROM mcp_tools t
JOIN mcp_servers s ON s.id = t.server_id
WHERE s.tenant_id = ? AND s.status = 'active' AND t.enabled = true`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []directoryTool
	for rows.Next() {
		var item directoryTool
		if err := rows.Scan(&item.ID, &item.Name, &item.Description, &item.ServerID, &item.ServerName); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s sqlDirectoryStore) ListSkills(ctx context.Context, tenantID string) ([]directorySkill, error) {
	if s.database == nil {
		return nil, nil
	}
	rows, err := s.database.QueryContext(ctx, `
SELECT s.id, COALESCE(s.display_name, s.slug), COALESCE(s.description,''), a.assignment_key
FROM enterprise_skills s
JOIN enterprise_capability_pack_members m ON m.capability_id = CONCAT('skill:', s.id) OR m.capability_id = CONCAT('skill:', UPPER(s.id))
JOIN enterprise_capability_packs p ON p.id = m.pack_id AND p.status = 'active' AND p.tenant_id = s.tenant_id
JOIN enterprise_capability_assignments a ON a.pack_id = p.id AND a.tenant_id = s.tenant_id
WHERE s.tenant_id = ? AND s.status = 'active' AND s.shelf_status = 'published'`, tenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byID := map[string]*directorySkill{}
	order := make([]string, 0)
	for rows.Next() {
		var id, name, desc, key string
		if err := rows.Scan(&id, &name, &desc, &key); err != nil {
			return nil, err
		}
		item, ok := byID[id]
		if !ok {
			item = &directorySkill{ID: id, Name: name, Description: desc}
			byID[id] = item
			order = append(order, id)
		}
		item.AssignmentKeys = append(item.AssignmentKeys, key)
	}
	out := make([]directorySkill, 0, len(order))
	for _, id := range order {
		out = append(out, *byID[id])
	}
	return out, rows.Err()
}
