package server

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultMAAffinityTTLSeconds     = 3600
	defaultMAHealthPath             = "/healthz"
	defaultMAHealthTimeoutMS        = 500
	defaultMAHealthCacheMS          = 2000
	maCreateSessionBindBodyMaxBytes = 1 << 20
)

type affinityBinding struct {
	runtimeURL string
	expiresAt  time.Time
}

type healthCacheEntry struct {
	healthy bool
	until   time.Time
}

type staticRuntimePicker struct {
	base string
}

func (p staticRuntimePicker) RuntimeBaseURL(string) string { return p.base }

func (staticRuntimePicker) BindSession(string, string) {}

type affinityRuntimePicker struct {
	replicas      []string
	ttl           time.Duration
	healthPath    string
	healthTimeout time.Duration
	healthCache   time.Duration
	client        *http.Client
	rr            atomic.Uint64
	mu            sync.Mutex
	bindings      map[string]affinityBinding
	health        map[string]healthCacheEntry
	now           func() time.Time
}

func parseMARuntimeReplicas() []string {
	raw := strings.TrimSpace(os.Getenv("GATEWAY_MA_RUNTIME_URLS"))
	if raw != "" {
		seen := map[string]struct{}{}
		out := make([]string, 0)
		for _, part := range strings.Split(raw, ",") {
			item := strings.TrimRight(strings.TrimSpace(part), "/")
			if item == "" {
				continue
			}
			if _, ok := seen[item]; ok {
				continue
			}
			seen[item] = struct{}{}
			out = append(out, item)
		}
		return out
	}
	single := maRuntimeURL()
	if single == "" {
		return nil
	}
	return []string{single}
}

func maAffinityTTL() time.Duration {
	raw := strings.TrimSpace(os.Getenv("GATEWAY_MA_AFFINITY_TTL_SECONDS"))
	if raw == "" {
		return time.Duration(defaultMAAffinityTTLSeconds) * time.Second
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds <= 0 {
		return time.Duration(defaultMAAffinityTTLSeconds) * time.Second
	}
	return time.Duration(seconds) * time.Second
}

func maHealthPath() string {
	raw := strings.TrimSpace(os.Getenv("GATEWAY_MA_RUNTIME_HEALTH_PATH"))
	if raw == "" || !strings.HasPrefix(raw, "/") {
		return defaultMAHealthPath
	}
	return raw
}

func maHealthTimeout() time.Duration {
	return time.Duration(maPositiveIntEnv("GATEWAY_MA_RUNTIME_HEALTH_TIMEOUT_MS", defaultMAHealthTimeoutMS)) * time.Millisecond
}

func maHealthCache() time.Duration {
	return time.Duration(maPositiveIntEnv("GATEWAY_MA_RUNTIME_HEALTH_CACHE_MS", defaultMAHealthCacheMS)) * time.Millisecond
}

func maPositiveIntEnv(name string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value <= 0 {
		return fallback
	}
	return value
}

func newMARuntimePickerFromEnv() MARuntimePicker {
	replicas := parseMARuntimeReplicas()
	if len(replicas) >= 2 {
		return newAffinityRuntimePicker(replicas)
	}
	if len(replicas) == 1 && strings.TrimSpace(os.Getenv("GATEWAY_MA_RUNTIME_URLS")) != "" {
		return staticRuntimePicker{base: replicas[0]}
	}
	return singleRuntimePicker{}
}

func newAffinityRuntimePicker(replicas []string) *affinityRuntimePicker {
	timeout := maHealthTimeout()
	return &affinityRuntimePicker{
		replicas:      append([]string{}, replicas...),
		ttl:           maAffinityTTL(),
		healthPath:    maHealthPath(),
		healthTimeout: timeout,
		healthCache:   maHealthCache(),
		client:        &http.Client{Timeout: timeout},
		bindings:      map[string]affinityBinding{},
		health:        map[string]healthCacheEntry{},
		now:           time.Now,
	}
}

func (p *affinityRuntimePicker) RuntimeBaseURL(sessionID string) string {
	if p == nil || len(p.replicas) == 0 {
		return ""
	}
	now := p.now()
	if sessionID != "" {
		if url, ok := p.lookup(sessionID, now); ok && p.replicaHealthy(url, now) {
			p.BindSession(sessionID, url)
			return url
		}
		p.forget(sessionID)
	}
	chosen := p.pickHealthy(now)
	if sessionID != "" && chosen != "" {
		p.BindSession(sessionID, chosen)
	}
	return chosen
}

func (p *affinityRuntimePicker) BindSession(sessionID, runtimeURL string) {
	if p == nil || sessionID == "" || runtimeURL == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.bindings[sessionID] = affinityBinding{
		runtimeURL: runtimeURL,
		expiresAt:  p.now().Add(p.ttl),
	}
}

func (p *affinityRuntimePicker) lookup(sessionID string, now time.Time) (string, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	entry, ok := p.bindings[sessionID]
	if !ok {
		return "", false
	}
	if !entry.expiresAt.IsZero() && !now.Before(entry.expiresAt) {
		delete(p.bindings, sessionID)
		return "", false
	}
	return entry.runtimeURL, entry.runtimeURL != ""
}

func (p *affinityRuntimePicker) forget(sessionID string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.bindings, sessionID)
}

func (p *affinityRuntimePicker) pickHealthy(now time.Time) string {
	healthy := make([]string, 0, len(p.replicas))
	for _, replica := range p.replicas {
		if p.replicaHealthy(replica, now) {
			healthy = append(healthy, replica)
		}
	}
	pool := healthy
	if len(pool) == 0 {
		pool = p.replicas
	}
	index := p.rr.Add(1) - 1
	return pool[int(index)%len(pool)]
}

func (p *affinityRuntimePicker) replicaHealthy(runtimeURL string, now time.Time) bool {
	p.mu.Lock()
	cached, ok := p.health[runtimeURL]
	p.mu.Unlock()
	if ok && now.Before(cached.until) {
		return cached.healthy
	}
	healthy := p.probe(runtimeURL)
	p.mu.Lock()
	p.health[runtimeURL] = healthCacheEntry{healthy: healthy, until: now.Add(p.healthCache)}
	p.mu.Unlock()
	return healthy
}

func (p *affinityRuntimePicker) probe(runtimeURL string) bool {
	if _, code := parseMAUpstream(runtimeURL); code != "" {
		return false
	}
	req, err := http.NewRequest(http.MethodGet, runtimeURL+p.healthPath, nil)
	if err != nil {
		return false
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	return resp.StatusCode == http.StatusOK
}

func bindCreatedMASession(picker MARuntimePicker, runtimeURL string, resp *http.Response) {
	if picker == nil || runtimeURL == "" || resp == nil || resp.Body == nil {
		return
	}
	limited, err := io.ReadAll(io.LimitReader(resp.Body, maCreateSessionBindBodyMaxBytes+1))
	rest, restErr := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	body := append(limited, rest...)
	if err != nil || restErr != nil {
		resp.Body = io.NopCloser(strings.NewReader(string(body)))
		resp.ContentLength = int64(len(body))
		resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
		return
	}
	resp.Body = io.NopCloser(strings.NewReader(string(body)))
	resp.ContentLength = int64(len(body))
	resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
	if len(body) == 0 || len(body) > maCreateSessionBindBodyMaxBytes {
		return
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return
	}
	id, _ := payload["id"].(string)
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	picker.BindSession(id, runtimeURL)
}
