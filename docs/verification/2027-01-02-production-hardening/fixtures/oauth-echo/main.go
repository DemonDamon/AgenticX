package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
)

type echoServer struct {
	mu       sync.Mutex
	oauthURL string
	lastFP   string
	hits     int
}

func main() {
	addr := envOr("OAUTH_ECHO_ADDR", "127.0.0.1:18202")
	s := &echoServer{oauthURL: strings.TrimRight(envOr("OAUTH_PROVIDER_URL", "http://127.0.0.1:18201"), "/")}
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) })
	mux.HandleFunc("/echo", s.handleEcho)
	mux.HandleFunc("/debug/last-token-fp", s.handleLast)
	log.Printf("oauth echo listening on %s", addr)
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

func (s *echoServer) handleEcho(w http.ResponseWriter, r *http.Request) {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if !strings.HasPrefix(strings.ToLower(auth), "bearer ") {
		http.Error(w, "missing bearer", http.StatusUnauthorized)
		return
	}
	token := strings.TrimSpace(auth[7:])
	req, err := http.NewRequest(http.MethodGet, s.oauthURL+"/userinfo", nil)
	if err != nil {
		http.Error(w, "userinfo request", http.StatusBadGateway)
		return
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		http.Error(w, "userinfo unreachable", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		http.Error(w, "invalid token", http.StatusUnauthorized)
		return
	}
	fp := fingerprint(token)
	s.mu.Lock()
	s.lastFP = fp
	s.hits++
	hits := s.hits
	s.mu.Unlock()
	msg := r.URL.Query().Get("message")
	if msg == "" && r.Body != nil {
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 4096))
		msg = string(raw)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"echo": msg, "token_fp": fp, "hits": hits})
}

func (s *echoServer) handleLast(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	fp := s.lastFP
	hits := s.hits
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"token_fp": fp, "hits": hits})
}

func fingerprint(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])[:12]
}
