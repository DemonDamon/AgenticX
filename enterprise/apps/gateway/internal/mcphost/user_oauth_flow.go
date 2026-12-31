package mcphost

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// UserOAuthFlow implements authorization-code + PKCE against a UserOAuthStore.
type UserOAuthFlow struct {
	Store  UserOAuthStore
	Client *http.Client
	Now    func() time.Time
}

// StartResult is the browser redirect produced by Start.
type StartResult struct {
	State        string
	AuthorizeURL string
}

// CompleteInput is the callback payload after the user authorizes.
type CompleteInput struct {
	State        string
	Code         string
	UserID       string
	TenantID     string
	RedirectURI  string
	CodeVerifier string
}

func (f *UserOAuthFlow) now() time.Time {
	if f != nil && f.Now != nil {
		return f.Now()
	}
	return time.Now()
}

func randomURLToken(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func hashState(state string) string {
	sum := sha256.Sum256([]byte(state))
	return hex.EncodeToString(sum[:])
}

func pkceChallengeS256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// Start creates a one-time state and the service authorization URL.
func (f *UserOAuthFlow) Start(ctx context.Context, client UserOAuthClient, userID, redirectURI string) (StartResult, error) {
	if f == nil || f.Store == nil {
		return StartResult{}, fmt.Errorf("oauth_unavailable")
	}
	verifier, err := randomURLToken(32)
	if err != nil {
		return StartResult{}, err
	}
	state, err := randomURLToken(32)
	if err != nil {
		return StartResult{}, err
	}
	cipherText, err := encryptSecretEnvelope(verifier)
	if err != nil {
		return StartResult{}, err
	}
	now := f.now()
	if err := f.Store.InsertState(ctx, UserOAuthState{
		StateHash:      hashState(state),
		TenantID:       client.TenantID,
		UserID:         userID,
		ServerID:       client.ServerID,
		VerifierCipher: cipherText,
		ExpiresAt:      now.Add(10 * time.Minute),
	}); err != nil {
		return StartResult{}, err
	}
	u, err := url.Parse(client.AuthorizationEndpoint)
	if err != nil {
		return StartResult{}, err
	}
	q := u.Query()
	q.Set("response_type", "code")
	q.Set("client_id", client.ClientID)
	q.Set("redirect_uri", redirectURI)
	q.Set("state", state)
	q.Set("code_challenge", pkceChallengeS256(verifier))
	q.Set("code_challenge_method", "S256")
	if strings.TrimSpace(client.Scopes) != "" {
		q.Set("scope", client.Scopes)
	}
	u.RawQuery = q.Encode()
	return StartResult{State: state, AuthorizeURL: u.String()}, nil
}

// Complete consumes state, exchanges the code, and stores the user grant.
func (f *UserOAuthFlow) Complete(ctx context.Context, client UserOAuthClient, in CompleteInput) (UserOAuthGrant, error) {
	if f == nil || f.Store == nil {
		return UserOAuthGrant{}, fmt.Errorf("oauth_unavailable")
	}
	now := f.now()
	st, err := f.Store.GetState(ctx, hashState(in.State))
	if err != nil || st == nil {
		return UserOAuthGrant{}, fmt.Errorf("oauth_state_invalid")
	}
	if st.HasConsumed || !now.Before(st.ExpiresAt) {
		return UserOAuthGrant{}, fmt.Errorf("oauth_state_invalid")
	}
	if st.UserID != in.UserID || st.TenantID != in.TenantID || st.ServerID != client.ServerID {
		return UserOAuthGrant{}, fmt.Errorf("oauth_state_invalid")
	}
	if err := f.Store.ConsumeState(ctx, st.StateHash, now); err != nil {
		return UserOAuthGrant{}, fmt.Errorf("oauth_state_invalid")
	}
	verifier := strings.TrimSpace(in.CodeVerifier)
	if verifier == "" {
		plain, decErr := decryptSecretEnvelope(st.VerifierCipher)
		if decErr != nil {
			return UserOAuthGrant{}, fmt.Errorf("oauth_state_invalid")
		}
		verifier = plain
	}
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", in.Code)
	form.Set("redirect_uri", in.RedirectURI)
	form.Set("client_id", client.ClientID)
	form.Set("code_verifier", verifier)
	if secret := decryptClientSecret(client.ClientSecretCipher); secret != "" {
		form.Set("client_secret", secret)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, client.TokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return UserOAuthGrant{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	httpClient := f.Client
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
		return UserOAuthGrant{}, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return UserOAuthGrant{}, fmt.Errorf("oauth_token_rejected")
	}
	var parsed struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int64  `json:"expires_in"`
		Scope        string `json:"scope"`
		TokenType    string `json:"token_type"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || strings.TrimSpace(parsed.AccessToken) == "" {
		return UserOAuthGrant{}, fmt.Errorf("oauth_token_rejected")
	}
	payload := userTokenPayload{
		AccessToken:  parsed.AccessToken,
		RefreshToken: parsed.RefreshToken,
		TokenType:    parsed.TokenType,
	}
	if payload.TokenType == "" {
		payload.TokenType = "Bearer"
	}
	encoded, _ := json.Marshal(payload)
	cipherText, err := encryptSecretEnvelope(string(encoded))
	if err != nil {
		return UserOAuthGrant{}, err
	}
	grant := UserOAuthGrant{
		TenantID:    client.TenantID,
		UserID:      in.UserID,
		ServerID:    client.ServerID,
		TokenCipher: cipherText,
		Scopes:      client.Scopes,
		Status:      "active",
	}
	if parsed.Scope != "" {
		grant.Scopes = parsed.Scope
	}
	if parsed.ExpiresIn > 0 {
		grant.ExpiresAt = now.Add(time.Duration(parsed.ExpiresIn) * time.Second)
		grant.HasExpiry = true
	}
	if err := f.Store.SaveGrant(ctx, grant); err != nil {
		return UserOAuthGrant{}, err
	}
	return grant, nil
}
