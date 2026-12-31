package audit

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
	"golang.org/x/crypto/blake2b"
)

// PgWriter inserts events into gateway_audit_events and persists the exact v2 checksum payload.
type PgWriter struct {
	database *database.Handle
}

func NewPgWriter(handle *database.Handle) *PgWriter {
	return &PgWriter{database: handle}
}

// Insert copies the event as stored in JSONL (checksum chain already set by FileWriter).
func (p *PgWriter) Insert(ctx context.Context, e Event) error {
	if p == nil || p.database == nil {
		return fmt.Errorf("audit database writer: nil handle")
	}
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(e.EventTime))
	if err != nil {
		return fmt.Errorf("parse event_time: %w", err)
	}

	var digest []byte
	if e.Digest != nil {
		digest, err = json.Marshal(e.Digest)
		if err != nil {
			return fmt.Errorf("marshal digest: %w", err)
		}
	}

	var policies []byte
	if len(e.PoliciesHit) > 0 {
		policies, err = json.Marshal(e.PoliciesHit)
		if err != nil {
			return fmt.Errorf("marshal policies_hit: %w", err)
		}
	}

	var tools []byte
	toolsCalled := append([]string(nil), e.ToolsCalled...)
	if strings.TrimSpace(e.MCPToolName) != "" {
		seen := false
		for _, name := range toolsCalled {
			if name == e.MCPToolName {
				seen = true
				break
			}
		}
		if !seen {
			toolsCalled = append(toolsCalled, e.MCPToolName)
		}
	}
	if len(toolsCalled) > 0 {
		tools, err = json.Marshal(toolsCalled)
		if err != nil {
			return fmt.Errorf("marshal tools_called: %w", err)
		}
	}

	checksumVersion := strings.TrimSpace(e.ChecksumVersion)
	if checksumVersion == "" {
		checksumVersion = "v1"
	}
	var checksumPayload string
	if checksumVersion == checksumVersionV2 {
		checksumPayload = strings.TrimSpace(e.ChecksumPayload)
		if checksumPayload == "" {
			clone := e
			clone.Checksum = ""
			clone.ChecksumPayload = ""
			raw, marshalErr := json.Marshal(clone)
			if marshalErr != nil {
				return fmt.Errorf("marshal checksum payload: %w", marshalErr)
			}
			checksumPayload = string(raw)
		}
		sum := blake2b.Sum512([]byte(strings.TrimSpace(e.PrevChecksum) + "|" + checksumPayload))
		if expected := hex.EncodeToString(sum[:])[:64]; expected != strings.TrimSpace(e.Checksum) {
			return fmt.Errorf("checksum payload does not match checksum for event %s", e.ID)
		}
	}

	nullStr := func(s string) any {
		s = strings.TrimSpace(s)
		if s == "" {
			return nil
		}
		return s
	}

	ct := strings.TrimSpace(e.ClientType)
	if ct == "" {
		ct = "web-portal"
	}

	conflictClause := "ON CONFLICT (id) DO NOTHING"
	if p.database.Dialect == database.MySQL {
		conflictClause = "ON DUPLICATE KEY UPDATE id = id"
	}
	query := `
INSERT INTO gateway_audit_events (
  id, tenant_id, event_time, event_type,
  user_id, user_email, department_id, session_id, trace_id,
  client_type, client_ip, provider, model, route,
  channel_id, channel_key_ref, api_token_id,
  input_tokens, output_tokens, total_tokens, latency_ms,
	  digest, policies_hit, tools_called,
  mcp_server, mcp_tool_name, mcp_input_hash, mcp_output_hash, mcp_status,
  connector_execution_id, connector_action_id, connector_connection_id,
  agent_id, execution_agent_id, business_user_id,
  src_region, dst_region, cross_border, residency_rule,
  task_id, call_id, parent_call_id, rule_version, decision_version, key_id,
	  checksum_version, checksum_payload, prev_checksum, checksum, signature,
  created_at, updated_at
) VALUES (
  ?,?,?,?,
  ?,?,?,?,?,
  ?,?,?,?,?,
  ?,?,?,
  ?,?,?,?,
  ?,?,?,
  ?,?,?,?,?,
  ?,?,?,
  ?,?,?,
  ?,?,?,?,
  ?,?,?,?,?,?,
  ?,?,?,?,?,
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
)
` + conflictClause
	_, err = p.database.ExecContext(ctx, query,
		strings.TrimSpace(e.ID),
		strings.TrimSpace(e.TenantID),
		t,
		strings.TrimSpace(e.EventType),
		nullStr(e.UserID),
		nullStr(e.UserEmail),
		nullStr(e.DepartmentID),
		nullStr(e.SessionID),
		nullStr(e.TraceID),
		ct,
		nullStr(e.ClientIP),
		nullStr(e.Provider),
		nullStr(e.Model),
		strings.TrimSpace(e.Route),
		nullStr(e.ChannelID),
		nullStr(e.ChannelKeyRef),
		nullInt64(e.APITokenID),
		e.InputTokens,
		e.OutputTokens,
		e.TotalTokens,
		e.LatencyMS,
		nullJSON(digest),
		nullJSON(policies),
		nullJSON(tools),
		nullStr(e.MCPServer),
		nullStr(e.MCPToolName),
		nullStr(e.MCPInputHash),
		nullStr(e.MCPOutputHash),
		nullStr(e.MCPStatus),
		nullStr(e.ConnectorExecutionID),
		nullStr(e.ConnectorActionID),
		nullStr(e.ConnectorConnectionID),
		nullStr(e.AgentID),
		nullStr(e.ExecutionAgentID),
		nullStr(e.BusinessUserID),
		nullStr(e.SrcRegion),
		nullStr(e.DstRegion),
		nullBool(e.CrossBorder),
		nullStr(e.ResidencyRule),
		nullStr(e.TaskID),
		nullStr(e.CallID),
		nullStr(e.ParentCallID),
		nullStr(e.RuleVersion),
		nullStr(e.DecisionVersion),
		nullStr(e.KeyID),
		checksumVersion,
		nullStr(checksumPayload),
		strings.TrimSpace(e.PrevChecksum),
		strings.TrimSpace(e.Checksum),
		nullStr(e.Signature),
	)
	if err != nil {
		return fmt.Errorf("insert gateway_audit_events: %w", err)
	}
	return nil
}

func nullJSON(b []byte) any {
	if len(b) == 0 {
		return nil
	}
	return b
}

func nullInt64(v int64) any {
	if v <= 0 {
		return nil
	}
	return v
}

func nullBool(v bool) any {
	if !v {
		return nil
	}
	return v
}
