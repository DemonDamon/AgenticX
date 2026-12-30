package identity

// Issuer is the internal Agent token issuer. Portal JWT validation stays separate.
const Issuer = "agenticx-enterprise-gateway"

const (
	AudienceModel = "agx-gateway-model"
	AudienceTool  = "agx-gateway-tool"
	AudienceAgent = "agx-gateway-agent"
	TokenType     = "agx-agent"
	MaxChain      = 5
	DefaultTTL    = 5 * 60 // seconds
)

// Context is the K-1 invocation context carried by a verified Agent token.
type Context struct {
	TenantID            string
	AuthSubject         string
	UserID              string
	BillingAgentID      string
	ExecutingAgentID    string
	AgentChain          []string
	SessionID           string
	ThreadID            string
	TraceID             string
	TokenID             string
	AuthzVersion        int64
	ChainBudgetID       string
	ChainBudgetUnit     string
	ChainBudgetLimit    float64
	ChainBudgetHopLimit float64
}

// SessionRecord is the tenant-scoped MA session row used at exchange and verify.
type SessionRecord struct {
	BillingAgentID string
	CreatorUserID  string
	Status         string
	Archived       bool
}

// UserRecord is the business user row used at exchange and verify.
type UserRecord struct {
	Status       string
	Deleted      bool
	AuthzVersion int64
	DeptID       string
}
