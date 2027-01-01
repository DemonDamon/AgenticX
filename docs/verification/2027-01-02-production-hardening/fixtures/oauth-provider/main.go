package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

type authCode struct {
	ClientID    string
	RedirectURI string
	Challenge   string
	User        string
	Scope       string
	ExpiresAt   time.Time
	Used        bool
}

type tokenRec struct {
	User      string
	ClientID  string
	Scope     string
	ExpiresAt time.Time
	Refresh   string
}

type refreshRec struct {
	User      string
	ClientID  string
	Scope     string
	Access    string
	Revoked   bool
	ExpiresAt time.Time
}

type event struct {
	At        string `json:"at"`
	GrantType string `json:"grant_type"`
	HasVerify bool   `json:"has_verifier"`
	Result    string `json:"result"`
}

type server struct {
	mu            sync.Mutex
	clientID      string
	clientSecret  string
	redirectURI   string
	fixtureUser   string
	accessTTL     time.Duration
	refreshTTL    time.Duration
	codes         map[string]*authCode
	access        map[string]*tokenRec
	refresh       map[string]*refreshRec
	events        []event
	refreshKilled bool
}

func main() {
	addr := envOr("OAUTH_FIXTURE_ADDR", "127.0.0.1:18201")
	ttlSec, _ := strconv.Atoi(envOr("OAUTH_ACCESS_TTL_SECONDS", "8"))
	if ttlSec <= 0 {
		ttlSec = 8
	}
	s := &server{
		clientID:     envOr("OAUTH_CLIENT_ID", "prod05-client"),
		clientSecret: strings.TrimSpace(os.Getenv("OAUTH_CLIENT_SECRET")),
		redirectURI:  envOr("OAUTH_REDIRECT_URI", "http://127.0.0.1:3105/api/me/oauth/callback"),
		fixtureUser:  envOr("OAUTH_FIXTURE_USER", "fixture-user"),
		accessTTL:    time.Duration(ttlSec) * time.Second,
		refreshTTL:   24 * time.Hour,
		codes:        map[string]*authCode{},
		access:       map[string]*tokenRec{},
		refresh:      map[string]*refreshRec{},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.handleHealth)
	mux.HandleFunc("/authorize", s.handleAuthorize)
	mux.HandleFunc("/token", s.handleToken)
	mux.HandleFunc("/userinfo", s.handleUserinfo)
	mux.HandleFunc("/debug/events", s.handleEvents)
	mux.HandleFunc("/debug/revoke-refresh", s.handleRevokeRefresh)
	log.Printf("oauth fixture listening on %s ttl=%s", addr, s.accessTTL)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func (s *server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	_, _ = w.Write([]byte("ok"))
}

func (s *server) handleAuthorize(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		s.renderAuthorize(w, r, "")
	case http.MethodPost:
		s.completeAuthorize(w, r)
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *server) parseAuthorize(r *http.Request) (url.Values, string) {
	_ = r.ParseForm()
	q := r.Form
	if r.Method == http.MethodGet {
		q = r.URL.Query()
	}
	if q.Get("response_type") != "code" {
		return q, "response_type must be code"
	}
	if q.Get("client_id") != s.clientID {
		return q, "unknown client_id"
	}
	if q.Get("redirect_uri") != s.redirectURI {
		return q, "redirect_uri mismatch"
	}
	if strings.TrimSpace(q.Get("state")) == "" {
		return q, "state required"
	}
	if q.Get("code_challenge_method") != "S256" {
		return q, "code_challenge_method must be S256"
	}
	if strings.TrimSpace(q.Get("code_challenge")) == "" {
		return q, "code_challenge required"
	}
	return q, ""
}

func (s *server) renderAuthorize(w http.ResponseWriter, r *http.Request, errMsg string) {
	q, problem := s.parseAuthorize(r)
	if problem != "" {
		http.Error(w, problem, http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	hidden := func(name string) string {
		return fmt.Sprintf(`<input type="hidden" name="%s" value="%s">`, html.EscapeString(name), html.EscapeString(q.Get(name)))
	}
	fmt.Fprintf(w, `<!doctype html><html><body>
<h1>PROD-05 fixture consent</h1>
<p>account: %s</p>
<p style="color:red">%s</p>
<form method="post" action="/authorize">
%s%s%s%s%s%s%s
<label>account <input name="account" value="%s"></label>
<button type="submit" name="consent" value="yes">同意授权</button>
</form></body></html>`,
		html.EscapeString(s.fixtureUser),
		html.EscapeString(errMsg),
		hidden("response_type"), hidden("client_id"), hidden("redirect_uri"),
		hidden("state"), hidden("code_challenge"), hidden("code_challenge_method"), hidden("scope"),
		html.EscapeString(s.fixtureUser),
	)
}

func (s *server) completeAuthorize(w http.ResponseWriter, r *http.Request) {
	q, problem := s.parseAuthorize(r)
	if problem != "" {
		http.Error(w, problem, http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(r.Form.Get("account")) != s.fixtureUser {
		s.renderAuthorize(w, r, "account rejected")
		return
	}
	if r.Form.Get("consent") != "yes" {
		s.renderAuthorize(w, r, "consent required")
		return
	}
	code := randomToken(24)
	s.mu.Lock()
	s.codes[code] = &authCode{
		ClientID:    s.clientID,
		RedirectURI: s.redirectURI,
		Challenge:   q.Get("code_challenge"),
		User:        s.fixtureUser,
		Scope:       q.Get("scope"),
		ExpiresAt:   time.Now().Add(5 * time.Minute),
	}
	s.mu.Unlock()
	redir, _ := url.Parse(s.redirectURI)
	qs := redir.Query()
	qs.Set("code", code)
	qs.Set("state", q.Get("state"))
	redir.RawQuery = qs.Encode()
	http.Redirect(w, r, redir.String(), http.StatusFound)
}

func (s *server) handleToken(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	_ = r.ParseForm()
	grant := r.Form.Get("grant_type")
	switch grant {
	case "authorization_code":
		s.exchangeCode(w, r)
	case "refresh_token":
		s.exchangeRefresh(w, r)
	default:
		s.record(grant, r.Form.Get("code_verifier") != "", "unsupported_grant")
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported_grant_type"})
	}
}

func (s *server) clientOK(r *http.Request) bool {
	id := r.Form.Get("client_id")
	secret := r.Form.Get("client_secret")
	if id == "" {
		if u, p, ok := r.BasicAuth(); ok {
			id, secret = u, p
		}
	}
	if id != s.clientID {
		return false
	}
	if s.clientSecret == "" {
		return true
	}
	return subtle.ConstantTimeCompare([]byte(secret), []byte(s.clientSecret)) == 1
}

func (s *server) exchangeCode(w http.ResponseWriter, r *http.Request) {
	verifier := r.Form.Get("code_verifier")
	if !s.clientOK(r) {
		s.record("authorization_code", verifier != "", "invalid_client")
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}
	code := r.Form.Get("code")
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.codes[code]
	if !ok || rec.Used || time.Now().After(rec.ExpiresAt) {
		s.events = append(s.events, event{At: time.Now().UTC().Format(time.RFC3339), GrantType: "authorization_code", HasVerify: verifier != "", Result: "invalid_grant"})
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
		return
	}
	if r.Form.Get("redirect_uri") != rec.RedirectURI {
		rec.Used = true
		s.events = append(s.events, event{At: time.Now().UTC().Format(time.RFC3339), GrantType: "authorization_code", HasVerify: verifier != "", Result: "invalid_grant"})
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
		return
	}
	if pkceS256(verifier) != rec.Challenge {
		rec.Used = true
		s.events = append(s.events, event{At: time.Now().UTC().Format(time.RFC3339), GrantType: "authorization_code", HasVerify: verifier != "", Result: "invalid_grant"})
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
		return
	}
	rec.Used = true
	access, refresh := s.issueLocked(rec.User, rec.ClientID, rec.Scope)
	s.events = append(s.events, event{At: time.Now().UTC().Format(time.RFC3339), GrantType: "authorization_code", HasVerify: true, Result: "ok"})
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token":  access,
		"refresh_token": refresh,
		"expires_in":    int(s.accessTTL.Seconds()),
		"token_type":    "Bearer",
		"scope":         rec.Scope,
	})
}

func (s *server) exchangeRefresh(w http.ResponseWriter, r *http.Request) {
	if !s.clientOK(r) {
		s.record("refresh_token", false, "invalid_client")
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_client"})
		return
	}
	old := r.Form.Get("refresh_token")
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.refresh[old]
	if s.refreshKilled || !ok || rec.Revoked || time.Now().After(rec.ExpiresAt) {
		s.events = append(s.events, event{At: time.Now().UTC().Format(time.RFC3339), GrantType: "refresh_token", Result: "invalid_grant"})
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
		return
	}
	rec.Revoked = true
	if prev, ok := s.access[rec.Access]; ok {
		prev.ExpiresAt = time.Now().Add(-time.Second)
	}
	access, refresh := s.issueLocked(rec.User, rec.ClientID, rec.Scope)
	s.events = append(s.events, event{At: time.Now().UTC().Format(time.RFC3339), GrantType: "refresh_token", Result: "ok"})
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token":  access,
		"refresh_token": refresh,
		"expires_in":    int(s.accessTTL.Seconds()),
		"token_type":    "Bearer",
		"scope":         rec.Scope,
	})
}

func (s *server) issueLocked(user, clientID, scope string) (string, string) {
	access := randomToken(32)
	refresh := randomToken(32)
	s.access[access] = &tokenRec{
		User: user, ClientID: clientID, Scope: scope,
		ExpiresAt: time.Now().Add(s.accessTTL), Refresh: refresh,
	}
	s.refresh[refresh] = &refreshRec{
		User: user, ClientID: clientID, Scope: scope, Access: access,
		ExpiresAt: time.Now().Add(s.refreshTTL),
	}
	return access, refresh
}

func (s *server) handleUserinfo(w http.ResponseWriter, r *http.Request) {
	raw := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	s.mu.Lock()
	rec, ok := s.access[raw]
	s.mu.Unlock()
	if !ok || time.Now().After(rec.ExpiresAt) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid_token"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"sub": rec.User})
}

func (s *server) handleEvents(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	out := append([]event{}, s.events...)
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, out)
}

func (s *server) handleRevokeRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.mu.Lock()
	s.refreshKilled = true
	for _, rec := range s.refresh {
		rec.Revoked = true
	}
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{"status": "revoked"})
}

func (s *server) record(grant string, hasVerify bool, result string) {
	s.mu.Lock()
	s.events = append(s.events, event{At: time.Now().UTC().Format(time.RFC3339), GrantType: grant, HasVerify: hasVerify, Result: result})
	s.mu.Unlock()
}

func pkceS256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func randomToken(n int) string {
	buf := make([]byte, n)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
