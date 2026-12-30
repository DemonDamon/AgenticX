package mcphost

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/database"
)

// VaultSessionStore loads vault ids bound to a managed session.
type VaultSessionStore interface {
	VaultIDs(ctx context.Context, tenantID, sessionID string) ([]string, error)
}

// VaultResolver calls the existing admin vault-resolve API and never returns
// credential material in error text.
type VaultResolver struct {
	BaseURL       string
	InternalToken string
	Client        *http.Client
	Sessions      VaultSessionStore
}

type vaultResolveResponse struct {
	Credentials []map[string]any `json:"credentials"`
}

// ResolveBearer returns the first matching MCP bearer for the session and URL.
// Empty session, empty vault list, or no matching credential returns "", nil.
func (v *VaultResolver) ResolveBearer(ctx context.Context, tenantID, sessionID, upstreamURL string) (string, error) {
	if v == nil {
		return "", nil
	}
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return "", nil
	}
	if v.Sessions == nil {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	ids, err := v.Sessions.VaultIDs(ctx, tenantID, sessionID)
	if err != nil {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	if len(ids) == 0 {
		return "", nil
	}
	base := strings.TrimRight(strings.TrimSpace(v.BaseURL), "/")
	token := strings.TrimSpace(v.InternalToken)
	if base == "" || token == "" {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	payload, err := json.Marshal(map[string]any{
		"tenant_id":  tenantID,
		"session_id": sessionID,
		"vault_ids":  ids,
	})
	if err != nil {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/internal/ma/vault-resolve", bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	client := v.Client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	var parsed vaultResolveResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", fmt.Errorf("mcp:credential_unavailable")
	}
	want := normalizeMCPMatchURL(upstreamURL)
	if want == "" {
		return "", nil
	}
	for _, item := range parsed.Credentials {
		credType, _ := item["type"].(string)
		if credType != "static_bearer" && credType != "mcp_oauth" {
			continue
		}
		rawURL, _ := item["mcp_server_url"].(string)
		if normalizeMCPMatchURL(rawURL) != want {
			continue
		}
		secret := ""
		if credType == "static_bearer" {
			secret, _ = item["token"].(string)
		} else {
			secret, _ = item["access_token"].(string)
		}
		secret = strings.TrimSpace(secret)
		if secret != "" {
			return secret, nil
		}
	}
	return "", nil
}

func normalizeMCPMatchURL(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	parsed, err := url.Parse(text)
	if err != nil || parsed.Host == "" {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "" {
		return ""
	}
	port := parsed.Port()
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		port = ""
	}
	netloc := host
	if port != "" {
		netloc = host + ":" + port
	}
	path := strings.TrimRight(parsed.EscapedPath(), "/")
	query := ""
	if parsed.RawQuery != "" {
		query = "?" + parsed.RawQuery
	}
	return scheme + "://" + netloc + path + query
}

type dbVaultSessions struct {
	db *database.Handle
}

func (s *dbVaultSessions) VaultIDs(ctx context.Context, tenantID, sessionID string) ([]string, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("mcp:credential_unavailable")
	}
	row, err := s.db.QueryRowContext(ctx, `SELECT vault_ids FROM ma_sessions WHERE id = ? AND tenant_id = ? LIMIT 1`, sessionID, tenantID)
	if err != nil {
		return nil, err
	}
	var raw []byte
	if scanErr := row.Scan(&raw); scanErr != nil {
		if scanErr == sql.ErrNoRows {
			return nil, fmt.Errorf("mcp:credential_unavailable")
		}
		return nil, scanErr
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, nil
	}
	var ids []string
	if err := json.Unmarshal(raw, &ids); err != nil {
		return nil, err
	}
	return ids, nil
}

func vaultResolverFromEnv(handle *database.Handle) *VaultResolver {
	base := strings.TrimSpace(os.Getenv("GATEWAY_MA_VAULT_URL"))
	token := strings.TrimSpace(os.Getenv("GATEWAY_MA_INTERNAL_TOKEN"))
	if base == "" && token == "" && handle == nil {
		return nil
	}
	return &VaultResolver{
		BaseURL:       base,
		InternalToken: token,
		Client:        &http.Client{Timeout: 10 * time.Second},
		Sessions:      &dbVaultSessions{db: handle},
	}
}

type injectedBearerKey struct{}

func withInjectedBearer(ctx context.Context, bearer string) context.Context {
	if strings.TrimSpace(bearer) == "" {
		return ctx
	}
	return context.WithValue(ctx, injectedBearerKey{}, bearer)
}

func injectedBearerFrom(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	value, _ := ctx.Value(injectedBearerKey{}).(string)
	return strings.TrimSpace(value)
}
