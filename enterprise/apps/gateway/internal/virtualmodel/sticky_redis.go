package virtualmodel

import (
	"context"
	"os"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const stickyKeyPrefix = "agx:vmsticky:"

type redisStickyStore struct {
	client *redis.Client
}

func (s *redisStickyStore) Get(key string, now time.Time) (string, bool) {
	_ = now
	if s == nil || s.client == nil || key == "" {
		return "", false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	value, err := s.client.Get(ctx, stickyKeyPrefix+key).Result()
	if err != nil || strings.TrimSpace(value) == "" {
		return "", false
	}
	return value, true
}

func (s *redisStickyStore) Set(key, model string, idle time.Duration, now time.Time) {
	_ = now
	if s == nil || s.client == nil || key == "" || model == "" {
		return
	}
	if idle <= 0 {
		idle = time.Duration(defaultIdleSeconds) * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_ = s.client.Set(ctx, stickyKeyPrefix+key, model, idle).Err()
}

// NewStickyStoreFromEnv uses Redis when GATEWAY_REDIS_URL or REDIS_URL is reachable.
// Otherwise it returns an in-process store.
func NewStickyStoreFromEnv() StickyStore {
	url := strings.TrimSpace(os.Getenv("GATEWAY_REDIS_URL"))
	if url == "" {
		url = strings.TrimSpace(os.Getenv("REDIS_URL"))
	}
	if url == "" {
		return NewMemoryStickyStore()
	}
	opts, err := redis.ParseURL(url)
	if err != nil {
		return NewMemoryStickyStore()
	}
	client := redis.NewClient(opts)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := client.Ping(ctx).Err(); err != nil {
		_ = client.Close()
		return NewMemoryStickyStore()
	}
	return &redisStickyStore{client: client}
}
