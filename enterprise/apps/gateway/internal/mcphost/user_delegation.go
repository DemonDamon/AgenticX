package mcphost

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

// AuthorizationRequiredError is returned when a user-delegated MCP server
// cannot be called with the current business user's grant.
type AuthorizationRequiredError struct {
	Server       string
	AuthorizeURL string
	Reason       string
}

func (e *AuthorizationRequiredError) Error() string {
	return "mcp:authorization_required"
}

// UserOAuthClient is the tenant×server OAuth client used for user delegation.
type UserOAuthClient struct {
	TenantID              string
	ServerID              string
	AuthorizationEndpoint string
	TokenEndpoint         string
	ClientID              string
	ClientSecretCipher    string
	Scopes                string
	Status                string
}

// UserOAuthGrant is one user's encrypted tokens for one server.
type UserOAuthGrant struct {
	TenantID    string
	UserID      string
	ServerID    string
	TokenCipher string
	Scopes      string
	ExpiresAt   time.Time
	HasExpiry   bool
	Status      string
}

// UserOAuthState is a one-time authorization state row.
type UserOAuthState struct {
	StateHash      string
	TenantID       string
	UserID         string
	ServerID       string
	VerifierCipher string
	ExpiresAt      time.Time
	ConsumedAt     time.Time
	HasConsumed    bool
}

type userTokenPayload struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	TokenType    string `json:"token_type"`
}

// UserOAuthStore persists user-delegation clients, grants, and states.
type UserOAuthStore interface {
	Client(ctx context.Context, tenantID, serverID string) (*UserOAuthClient, error)
	Grant(ctx context.Context, tenantID, userID, serverID string) (*UserOAuthGrant, error)
	SaveGrant(ctx context.Context, grant UserOAuthGrant) error
	RevokeGrant(ctx context.Context, tenantID, userID, serverID string) error
	InsertState(ctx context.Context, state UserOAuthState) error
	GetState(ctx context.Context, stateHash string) (*UserOAuthState, error)
	ConsumeState(ctx context.Context, stateHash string, at time.Time) error
}

func delegationBusinessUser(id Identity) string {
	if user := strings.TrimSpace(id.BusinessUserID); user != "" {
		return user
	}
	if id.AuthViaPAT || id.AuthViaAgentToken {
		return ""
	}
	return strings.TrimSpace(id.UserID)
}

func portalPublicBaseURL() string {
	if v := strings.TrimRight(strings.TrimSpace(os.Getenv("GATEWAY_PORTAL_PUBLIC_BASE_URL")), "/"); v != "" {
		return v
	}
	return strings.TrimRight(strings.TrimSpace(os.Getenv("WEB_PORTAL_PUBLIC_BASE_URL")), "/")
}

func authorizeStartURL(serverName string) string {
	base := portalPublicBaseURL()
	if base == "" {
		return ""
	}
	return base + "/api/me/oauth/start?server=" + url.QueryEscape(serverName)
}

func newAuthorizationRequired(serverName, reason string) *AuthorizationRequiredError {
	return &AuthorizationRequiredError{
		Server:       serverName,
		AuthorizeURL: authorizeStartURL(serverName),
		Reason:       reason,
	}
}

func (h *Host) attachUserGrant(ctx context.Context, rec *ServerRecord, identity Identity, client *UserOAuthClient) (context.Context, error) {
	userID := delegationBusinessUser(identity)
	if userID == "" {
		return ctx, newAuthorizationRequired(rec.Name, "no_business_user")
	}
	grant, err := h.userOAuth.Grant(ctx, rec.TenantID, userID, rec.ID)
	if err != nil {
		return ctx, fmt.Errorf("mcp:credential_unavailable")
	}
	if grant == nil || grant.Status != "active" || strings.TrimSpace(grant.TokenCipher) == "" {
		reason := "not_granted"
		if grant != nil && grant.Status == "revoked" {
			reason = "revoked"
		}
		return ctx, newAuthorizationRequired(rec.Name, reason)
	}
	plain, err := decryptSecretEnvelope(grant.TokenCipher)
	if err != nil {
		return ctx, newAuthorizationRequired(rec.Name, "not_granted")
	}
	var payload userTokenPayload
	if err := json.Unmarshal([]byte(plain), &payload); err != nil || strings.TrimSpace(payload.AccessToken) == "" {
		return ctx, newAuthorizationRequired(rec.Name, "not_granted")
	}
	if grant.HasExpiry && !time.Now().Before(grant.ExpiresAt.Add(-30*time.Second)) {
		refreshed, refreshErr := h.refreshUserGrant(ctx, rec, client, grant, payload)
		if refreshErr != nil {
			_ = h.userOAuth.RevokeGrant(ctx, rec.TenantID, userID, rec.ID)
			return ctx, newAuthorizationRequired(rec.Name, "refresh_failed")
		}
		payload = refreshed
	}
	return withInjectedBearer(ctx, payload.AccessToken), nil
}

func (h *Host) refreshUserGrant(ctx context.Context, rec *ServerRecord, client *UserOAuthClient, grant *UserOAuthGrant, payload userTokenPayload) (userTokenPayload, error) {
	if strings.TrimSpace(payload.RefreshToken) == "" || client == nil || strings.TrimSpace(client.TokenEndpoint) == "" {
		return userTokenPayload{}, fmt.Errorf("refresh unavailable")
	}
	form := url.Values{}
	form.Set("grant_type", "refresh_token")
	form.Set("refresh_token", payload.RefreshToken)
	form.Set("client_id", client.ClientID)
	if secret := decryptClientSecret(client.ClientSecretCipher); secret != "" {
		form.Set("client_secret", secret)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, client.TokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return userTokenPayload{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	httpClient := h.userOAuthHTTP
	if httpClient == nil {
		httpClient = &http.Client{
			Timeout: 10 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return userTokenPayload{}, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return userTokenPayload{}, fmt.Errorf("refresh rejected")
	}
	var parsed struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int64  `json:"expires_in"`
		Scope        string `json:"scope"`
		TokenType    string `json:"token_type"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || strings.TrimSpace(parsed.AccessToken) == "" {
		return userTokenPayload{}, fmt.Errorf("refresh rejected")
	}
	next := userTokenPayload{
		AccessToken:  parsed.AccessToken,
		RefreshToken: payload.RefreshToken,
		TokenType:    payload.TokenType,
	}
	if strings.TrimSpace(parsed.RefreshToken) != "" {
		next.RefreshToken = parsed.RefreshToken
	}
	if next.TokenType == "" {
		next.TokenType = "Bearer"
	}
	encoded, _ := json.Marshal(next)
	cipherText, err := encryptSecretEnvelope(string(encoded))
	if err != nil {
		return userTokenPayload{}, err
	}
	updated := *grant
	updated.TokenCipher = cipherText
	updated.Status = "active"
	if parsed.Scope != "" {
		updated.Scopes = parsed.Scope
	}
	if parsed.ExpiresIn > 0 {
		updated.ExpiresAt = time.Now().Add(time.Duration(parsed.ExpiresIn) * time.Second)
		updated.HasExpiry = true
	}
	if err := h.userOAuth.SaveGrant(ctx, updated); err != nil {
		return userTokenPayload{}, err
	}
	return next, nil
}

func decryptClientSecret(cipherText string) string {
	cipherText = strings.TrimSpace(cipherText)
	if cipherText == "" {
		return ""
	}
	plain, err := decryptSecretEnvelope(cipherText)
	if err != nil {
		return ""
	}
	return plain
}

type memoryUserOAuthStore struct {
	mu      sync.Mutex
	clients map[string]UserOAuthClient
	grants  map[string]UserOAuthGrant
	states  map[string]UserOAuthState
}

func newMemoryUserOAuthStore() *memoryUserOAuthStore {
	return &memoryUserOAuthStore{
		clients: map[string]UserOAuthClient{},
		grants:  map[string]UserOAuthGrant{},
		states:  map[string]UserOAuthState{},
	}
}

func clientKey(tenantID, serverID string) string { return tenantID + "|" + serverID }
func grantKey(tenantID, userID, serverID string) string {
	return tenantID + "|" + userID + "|" + serverID
}

func (s *memoryUserOAuthStore) putClient(c UserOAuthClient) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.clients[clientKey(c.TenantID, c.ServerID)] = c
}

func (s *memoryUserOAuthStore) putGrant(g UserOAuthGrant) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.grants[grantKey(g.TenantID, g.UserID, g.ServerID)] = g
}

func (s *memoryUserOAuthStore) grant(tenantID, userID, serverID string) *UserOAuthGrant {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, ok := s.grants[grantKey(tenantID, userID, serverID)]
	if !ok {
		return nil
	}
	cp := g
	return &cp
}

func (s *memoryUserOAuthStore) grantCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, g := range s.grants {
		if g.Status == "active" && g.TokenCipher != "" {
			n++
		}
	}
	return n
}

func (s *memoryUserOAuthStore) revoke(tenantID, userID, serverID string) {
	_ = s.RevokeGrant(context.Background(), tenantID, userID, serverID)
}

func (s *memoryUserOAuthStore) Client(ctx context.Context, tenantID, serverID string) (*UserOAuthClient, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.clients[clientKey(tenantID, serverID)]
	if !ok || c.Status != "active" {
		return nil, nil
	}
	cp := c
	return &cp, nil
}

func (s *memoryUserOAuthStore) Grant(ctx context.Context, tenantID, userID, serverID string) (*UserOAuthGrant, error) {
	return s.grant(tenantID, userID, serverID), nil
}

func (s *memoryUserOAuthStore) SaveGrant(ctx context.Context, grant UserOAuthGrant) error {
	s.putGrant(grant)
	return nil
}

func (s *memoryUserOAuthStore) RevokeGrant(ctx context.Context, tenantID, userID, serverID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := grantKey(tenantID, userID, serverID)
	g, ok := s.grants[key]
	if !ok {
		return nil
	}
	g.Status = "revoked"
	g.TokenCipher = ""
	s.grants[key] = g
	return nil
}

func (s *memoryUserOAuthStore) InsertState(ctx context.Context, state UserOAuthState) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.states[state.StateHash] = state
	return nil
}

func (s *memoryUserOAuthStore) GetState(ctx context.Context, stateHash string) (*UserOAuthState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, ok := s.states[stateHash]
	if !ok {
		return nil, nil
	}
	cp := st
	return &cp, nil
}

func (s *memoryUserOAuthStore) ConsumeState(ctx context.Context, stateHash string, at time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, ok := s.states[stateHash]
	if !ok {
		return fmt.Errorf("oauth_state_invalid")
	}
	if st.HasConsumed {
		return fmt.Errorf("oauth_state_invalid")
	}
	st.HasConsumed = true
	st.ConsumedAt = at
	s.states[stateHash] = st
	return nil
}

type dbUserOAuthStore struct {
	db *database.Handle
}

func (s *dbUserOAuthStore) Client(ctx context.Context, tenantID, serverID string) (*UserOAuthClient, error) {
	if s == nil || s.db == nil {
		return nil, nil
	}
	row, err := s.db.QueryRowContext(ctx, `
SELECT tenant_id, server_id, authorization_endpoint, token_endpoint, client_id, COALESCE(client_secret_cipher,''), scopes, status
FROM mcp_user_oauth_clients
WHERE tenant_id = ? AND server_id = ? AND status = 'active'
LIMIT 1`, tenantID, serverID)
	if err != nil {
		return nil, err
	}
	var c UserOAuthClient
	if scanErr := row.Scan(&c.TenantID, &c.ServerID, &c.AuthorizationEndpoint, &c.TokenEndpoint, &c.ClientID, &c.ClientSecretCipher, &c.Scopes, &c.Status); scanErr != nil {
		if scanErr == sql.ErrNoRows {
			return nil, nil
		}
		return nil, scanErr
	}
	return &c, nil
}

func (s *dbUserOAuthStore) Grant(ctx context.Context, tenantID, userID, serverID string) (*UserOAuthGrant, error) {
	if s == nil || s.db == nil {
		return nil, nil
	}
	row, err := s.db.QueryRowContext(ctx, `
SELECT tenant_id, user_id, server_id, token_cipher, scopes, expires_at, status
FROM mcp_user_oauth_grants
WHERE tenant_id = ? AND user_id = ? AND server_id = ?
LIMIT 1`, tenantID, userID, serverID)
	if err != nil {
		return nil, err
	}
	var g UserOAuthGrant
	var expires sql.NullTime
	if scanErr := row.Scan(&g.TenantID, &g.UserID, &g.ServerID, &g.TokenCipher, &g.Scopes, &expires, &g.Status); scanErr != nil {
		if scanErr == sql.ErrNoRows {
			return nil, nil
		}
		return nil, scanErr
	}
	if expires.Valid {
		g.ExpiresAt = expires.Time
		g.HasExpiry = true
	}
	return &g, nil
}

func (s *dbUserOAuthStore) SaveGrant(ctx context.Context, grant UserOAuthGrant) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("mcp:credential_unavailable")
	}
	var expires any
	if grant.HasExpiry {
		expires = grant.ExpiresAt.UTC()
	}
	id := newULID()
	if s.db.Dialect == database.MySQL {
		_, err := s.db.ExecContext(ctx, `
INSERT INTO mcp_user_oauth_grants (id, tenant_id, user_id, server_id, token_cipher, scopes, expires_at, status, revoked_at, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON DUPLICATE KEY UPDATE
  token_cipher = VALUES(token_cipher),
  scopes = VALUES(scopes),
  expires_at = VALUES(expires_at),
  status = VALUES(status),
  revoked_at = NULL,
  updated_at = CURRENT_TIMESTAMP`,
			id, grant.TenantID, grant.UserID, grant.ServerID, grant.TokenCipher, grant.Scopes, expires, grant.Status)
		return err
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO mcp_user_oauth_grants (id, tenant_id, user_id, server_id, token_cipher, scopes, expires_at, status, revoked_at, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT (tenant_id, user_id, server_id) DO UPDATE SET
  token_cipher = EXCLUDED.token_cipher,
  scopes = EXCLUDED.scopes,
  expires_at = EXCLUDED.expires_at,
  status = EXCLUDED.status,
  revoked_at = NULL,
  updated_at = CURRENT_TIMESTAMP`,
		id, grant.TenantID, grant.UserID, grant.ServerID, grant.TokenCipher, grant.Scopes, expires, grant.Status)
	return err
}

func (s *dbUserOAuthStore) RevokeGrant(ctx context.Context, tenantID, userID, serverID string) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("mcp:credential_unavailable")
	}
	_, err := s.db.ExecContext(ctx, `
UPDATE mcp_user_oauth_grants
SET status = 'revoked', token_cipher = '', revoked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
WHERE tenant_id = ? AND user_id = ? AND server_id = ?`, tenantID, userID, serverID)
	return err
}

func (s *dbUserOAuthStore) InsertState(ctx context.Context, state UserOAuthState) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("oauth_state_invalid")
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO mcp_user_oauth_states (state_hash, tenant_id, user_id, server_id, verifier_cipher, expires_at, consumed_at, created_at)
VALUES (?, ?, ?, ?, ?, ?, NULL, CURRENT_TIMESTAMP)`,
		state.StateHash, state.TenantID, state.UserID, state.ServerID, state.VerifierCipher, state.ExpiresAt.UTC())
	return err
}

func (s *dbUserOAuthStore) GetState(ctx context.Context, stateHash string) (*UserOAuthState, error) {
	if s == nil || s.db == nil {
		return nil, nil
	}
	row, err := s.db.QueryRowContext(ctx, `
SELECT state_hash, tenant_id, user_id, server_id, verifier_cipher, expires_at, consumed_at
FROM mcp_user_oauth_states WHERE state_hash = ? LIMIT 1`, stateHash)
	if err != nil {
		return nil, err
	}
	var st UserOAuthState
	var consumed sql.NullTime
	if scanErr := row.Scan(&st.StateHash, &st.TenantID, &st.UserID, &st.ServerID, &st.VerifierCipher, &st.ExpiresAt, &consumed); scanErr != nil {
		if scanErr == sql.ErrNoRows {
			return nil, nil
		}
		return nil, scanErr
	}
	if consumed.Valid {
		st.HasConsumed = true
		st.ConsumedAt = consumed.Time
	}
	return &st, nil
}

func (s *dbUserOAuthStore) ConsumeState(ctx context.Context, stateHash string, at time.Time) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("oauth_state_invalid")
	}
	res, err := s.db.ExecContext(ctx, `
UPDATE mcp_user_oauth_states SET consumed_at = ? WHERE state_hash = ? AND consumed_at IS NULL`, at.UTC(), stateHash)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("oauth_state_invalid")
	}
	return nil
}

func newULID() string {
	buf := make([]byte, 16)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return fmt.Sprintf("%026d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)[:26]
}
