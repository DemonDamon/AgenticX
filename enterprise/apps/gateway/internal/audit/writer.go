package audit

import (
	"bufio"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/blake2b"
)

type PolicyHit struct {
	PolicyID    string `json:"policy_id"`
	Severity    string `json:"severity"`
	Action      string `json:"action"`
	MatchedRule string `json:"matched_rule,omitempty"`
	// Category 合规类别（politics/porn/terrorism/ad/moderation 等，SP3 合规内容审核）。
	Category string `json:"category,omitempty"`
}

// ChannelOutcome 记录一个告警通道的分发结果（alert-dispatch SP4）。
type ChannelOutcome struct {
	Type      string `json:"type"`
	URLDigest string `json:"url_digest,omitempty"`
	Outcome   string `json:"outcome"` // sent | failed | rate_limited | filtered
}

// AlertDispatchRecord 是 alert_dispatch 审计事件的载荷：告警分发动作本身可追溯。
type AlertDispatchRecord struct {
	Source   string           `json:"source"` // policy_hit | budget_alert | chain_check
	Severity string           `json:"severity"`
	Title    string           `json:"title"`
	DedupKey string           `json:"dedup_key"`
	Channels []ChannelOutcome `json:"channels,omitempty"`
}

// IncidentActionRecord 是 incident_action 审计事件的载荷：安全事件一键处置动作本身可追溯（SP5）。
type IncidentActionRecord struct {
	IncidentID string `json:"incident_id,omitempty"`
	// Action: terminate_session | revoke_pat | disable_user | block_model
	Action     string `json:"action"`
	TargetType string `json:"target_type"` // session | pat | user | model
	TargetID   string `json:"target_id,omitempty"`
	// TargetHash 是吊销目标的摘要（PAT hash / session id），仅内部链使用。
	TargetHash string `json:"target_hash,omitempty"`
	Actor      string `json:"actor,omitempty"`
	// Outcome: executed（网关侧有即时内存副作用）| recorded（纯记录，执行体在 console）
	Outcome string `json:"outcome"`
}

type Event struct {
	ID           string `json:"id"`
	TenantID     string `json:"tenant_id"`
	EventTime    string `json:"event_time"`
	EventType    string `json:"event_type"`
	UserID       string `json:"user_id,omitempty"`
	UserEmail    string `json:"user_email,omitempty"`
	DepartmentID string `json:"department_id,omitempty"`
	SessionID    string `json:"session_id,omitempty"`
	TraceID      string `json:"trace_id,omitempty"`
	// DeploymentID is JSONL-only in S1; PG column is out of scope.
	DeploymentID       string                `json:"deployment_id,omitempty"`
	AgentID            string                `json:"agent_id,omitempty"`
	ExecutionAgentID   string                `json:"execution_agent_id,omitempty"`
	BusinessUserID     string                `json:"business_user_id,omitempty"`
	DeviceID           string                `json:"device_id,omitempty"`
	ClientType         string                `json:"client_type"`
	ClientIP           string                `json:"client_ip,omitempty"`
	Provider           string                `json:"provider,omitempty"`
	Model              string                `json:"model,omitempty"`
	Route              string                `json:"route"`
	ChannelID          string                `json:"channel_id,omitempty"`
	ChannelKeyRef      string                `json:"channel_key_ref,omitempty"`
	APITokenID         int64                 `json:"api_token_id,omitempty"`
	AttemptIndex       int                   `json:"attempt_index,omitempty"`
	RetryReason        string                `json:"retry_reason,omitempty"`
	InboundProtocol    string                `json:"inbound_protocol,omitempty"`
	OutboundProtocol   string                `json:"outbound_protocol,omitempty"`
	ReasoningEffort    string                `json:"reasoning_effort,omitempty"`
	ThinkingMode       string                `json:"thinking_mode,omitempty"`
	CacheLayer         string                `json:"cache_layer,omitempty"`
	CacheKeyHash       string                `json:"cache_key_hash,omitempty"`
	SemanticSimilarity float64               `json:"semantic_similarity,omitempty"`
	LatencyMSUpstream  int64                 `json:"latency_ms_upstream,omitempty"`
	EstimatedTokens    int                   `json:"estimated_tokens,omitempty"`
	ActualTokens       int                   `json:"actual_tokens,omitempty"`
	SettleDelta        int64                 `json:"settle_delta,omitempty"`
	Attempts           json.RawMessage       `json:"attempts,omitempty"`
	InputTokens        int                   `json:"input_tokens,omitempty"`
	OutputTokens       int                   `json:"output_tokens,omitempty"`
	TotalTokens        int                   `json:"total_tokens,omitempty"`
	LatencyMS          int64                 `json:"latency_ms,omitempty"`
	Digest             *Digest               `json:"digest,omitempty"`
	ToolsCalled        []string              `json:"tools_called,omitempty"`
	PoliciesHit        []PolicyHit           `json:"policies_hit,omitempty"`
	AlertDispatch      *AlertDispatchRecord  `json:"alert_dispatch,omitempty"`
	IncidentAction     *IncidentActionRecord `json:"incident_action,omitempty"`
	MCPStatus          string                `json:"mcp_status,omitempty"`
	MCPServer          string                `json:"mcp_server,omitempty"`
	MCPToolName        string                `json:"mcp_tool_name,omitempty"`
	MCPInputHash       string                `json:"mcp_input_hash,omitempty"`
	MCPOutputHash      string                `json:"mcp_output_hash,omitempty"`
	// 连接器执行维度：审计可回答「谁何时用哪个连接执行了什么动作」。
	ConnectorExecutionID  string          `json:"connector_execution_id,omitempty"`
	ConnectorActionID     string          `json:"connector_action_id,omitempty"`
	ConnectorConnectionID string          `json:"connector_connection_id,omitempty"`
	RoutingPolicy         json.RawMessage `json:"routing_policy,omitempty"`
	TaskID                string          `json:"task_id,omitempty"`
	CallID                string          `json:"call_id,omitempty"`
	ParentCallID          string          `json:"parent_call_id,omitempty"`
	RuleVersion           string          `json:"rule_version,omitempty"`
	DecisionVersion       string          `json:"decision_version,omitempty"`
	KeyID                 string          `json:"key_id,omitempty"`
	Signature             string          `json:"signature,omitempty"`
	PluginsInvoked        []string        `json:"plugins_invoked,omitempty"`
	SrcRegion             string          `json:"src_region,omitempty"`
	DstRegion             string          `json:"dst_region,omitempty"`
	CrossBorder           bool            `json:"cross_border,omitempty"`
	ResidencyRule         string          `json:"residency_rule,omitempty"`
	ChecksumVersion       string          `json:"checksum_version,omitempty"`
	PrevChecksum          string          `json:"prev_checksum"`
	Checksum              string          `json:"checksum"`
	ChecksumPayload       string          `json:"-"`
}

type Digest struct {
	PromptHash      string `json:"prompt_hash"`
	ResponseHash    string `json:"response_hash"`
	PromptSummary   string `json:"prompt_summary,omitempty"`
	ResponseSummary string `json:"response_summary,omitempty"`
}

type FileWriter struct {
	dir          string
	currentDate  string
	lastChecksum string
	mu           sync.Mutex
}

const checksumVersionV2 = "v2"

func NewFileWriter(dir string) *FileWriter {
	return &FileWriter{dir: dir}
}

func (w *FileWriter) Write(event *Event) error {
	if event == nil {
		return os.ErrInvalid
	}
	w.mu.Lock()
	defer w.mu.Unlock()

	if err := os.MkdirAll(w.dir, 0o700); err != nil {
		return err
	}
	date := time.Now().UTC().Format("20060102")
	if w.currentDate != date {
		w.currentDate = date
	}
	filePath := filepath.Join(w.dir, "audit-"+date+".jsonl")
	if w.lastChecksum == "" {
		w.lastChecksum = readGlobalLastChecksum(w.dir)
	}

	event.PrevChecksum = nonEmpty(w.lastChecksum, "GENESIS")
	event.ChecksumVersion = checksumVersionV2
	event.Checksum = ""
	rawForChecksum, err := json.Marshal(event)
	if err != nil {
		return err
	}
	sum := blake2b.Sum512([]byte(event.PrevChecksum + "|" + string(rawForChecksum)))
	event.Checksum = hex.EncodeToString(sum[:])[:64]
	event.ChecksumPayload = string(rawForChecksum)
	finalRaw, err := json.Marshal(event)
	if err != nil {
		return err
	}

	f, err := os.OpenFile(filePath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.Write(append(finalRaw, '\n')); err != nil {
		return err
	}
	w.lastChecksum = event.Checksum
	return nil
}

func readLastChecksum(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()

	var line string
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line = scanner.Text()
	}
	if strings.TrimSpace(line) == "" {
		return ""
	}
	var event Event
	if err := json.Unmarshal([]byte(line), &event); err != nil {
		return ""
	}
	return event.Checksum
}

func readGlobalLastChecksum(dir string) string {
	files, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	lastFile := ""
	for _, file := range files {
		if file.IsDir() {
			continue
		}
		name := file.Name()
		if !strings.HasPrefix(name, "audit-") || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		if name > lastFile {
			lastFile = name
		}
	}
	if lastFile == "" {
		return ""
	}
	return readLastChecksum(filepath.Join(dir, lastFile))
}

func nonEmpty(value, fallback string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return fallback
}
