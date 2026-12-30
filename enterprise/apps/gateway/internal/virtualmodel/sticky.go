package virtualmodel

import (
	"sync"
	"time"
)

// StickyStore keeps the last chosen real model for one session key.
type StickyStore interface {
	Get(key string, now time.Time) (string, bool)
	Set(key, model string, idle time.Duration, now time.Time)
}

type stickyEntry struct {
	model     string
	expiresAt time.Time
}

// MemoryStickyStore is the in-process fallback when Redis is unavailable.
type MemoryStickyStore struct {
	mu   sync.Mutex
	data map[string]stickyEntry
}

func NewMemoryStickyStore() *MemoryStickyStore {
	return &MemoryStickyStore{data: map[string]stickyEntry{}}
}

func (s *MemoryStickyStore) Get(key string, now time.Time) (string, bool) {
	if s == nil || key == "" {
		return "", false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.data[key]
	if !ok {
		return "", false
	}
	if !entry.expiresAt.IsZero() && !now.Before(entry.expiresAt) {
		delete(s.data, key)
		return "", false
	}
	return entry.model, entry.model != ""
}

func (s *MemoryStickyStore) Set(key, model string, idle time.Duration, now time.Time) {
	if s == nil || key == "" || model == "" {
		return
	}
	if idle <= 0 {
		idle = time.Duration(defaultIdleSeconds) * time.Second
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data[key] = stickyEntry{model: model, expiresAt: now.Add(idle)}
}
