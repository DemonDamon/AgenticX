package channel

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	circuitKeyPrefix = "agx-gateway-cb:"
	circuitOpTimeout = 200 * time.Millisecond
)

type redisCircuitBackend struct {
	client *redis.Client
}

// NewRedisCircuitBackend connects to Redis for shared breaker state.
func NewRedisCircuitBackend(redisURL string) (*redisCircuitBackend, error) {
	opts, err := redis.ParseURL(strings.TrimSpace(redisURL))
	if err != nil {
		return nil, err
	}
	client := redis.NewClient(opts)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := client.Ping(ctx).Err(); err != nil {
		_ = client.Close()
		return nil, err
	}
	return &redisCircuitBackend{client: client}, nil
}

func circuitKey(channelID string) string {
	return circuitKeyPrefix + strings.TrimSpace(channelID)
}

func (b *redisCircuitBackend) load(ctx context.Context, channelID string) (circuitSnapshot, error) {
	raw, err := b.client.Get(ctx, circuitKey(channelID)).Bytes()
	if err == redis.Nil {
		return circuitSnapshot{State: CircuitClosed}, nil
	}
	if err != nil {
		return circuitSnapshot{}, err
	}
	var st circuitSnapshot
	if err := json.Unmarshal(raw, &st); err != nil {
		return circuitSnapshot{}, err
	}
	if st.State == "" {
		st.State = CircuitClosed
	}
	return st, nil
}

func (b *redisCircuitBackend) save(ctx context.Context, channelID string, st circuitSnapshot) error {
	raw, err := json.Marshal(st)
	if err != nil {
		return err
	}
	return b.client.Set(ctx, circuitKey(channelID), raw, 0).Err()
}

func (b *redisCircuitBackend) InCooldown(channelID string, now time.Time) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), circuitOpTimeout)
	defer cancel()
	st, err := b.load(ctx, channelID)
	if err != nil {
		return false, err
	}
	next, blocked := cooldownAfterTransition(st, now)
	if next != st {
		if err := b.save(ctx, channelID, next); err != nil {
			return false, err
		}
	}
	return blocked, nil
}

func (b *redisCircuitBackend) RecordFailure(channelID string, now time.Time, openFor time.Duration, probe bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), circuitOpTimeout)
	defer cancel()
	st, err := b.load(ctx, channelID)
	if err != nil {
		return err
	}
	return b.save(ctx, channelID, applyFailure(st, now, openFor, probe))
}

func (b *redisCircuitBackend) RecordSuccess(channelID string, now time.Time) error {
	ctx, cancel := context.WithTimeout(context.Background(), circuitOpTimeout)
	defer cancel()
	st, err := b.load(ctx, channelID)
	if err != nil {
		return err
	}
	_ = now
	return b.save(ctx, channelID, applySuccess(st))
}

// NewRedisCircuitBackendFromEnv uses GATEWAY_REDIS_URL, then REDIS_URL.
// Missing or unreachable Redis returns nil so callers keep in-process cooldown.
func NewRedisCircuitBackendFromEnv() CircuitBackend {
	url := redisURLFromEnv()
	if url == "" {
		return nil
	}
	backend, err := NewRedisCircuitBackend(url)
	if err != nil {
		return nil
	}
	return backend
}

func redisURLFromEnv() string {
	if v := strings.TrimSpace(getenv("GATEWAY_REDIS_URL")); v != "" {
		return v
	}
	return strings.TrimSpace(getenv("REDIS_URL"))
}

func getenv(key string) string {
	return strings.TrimSpace(lookupEnv(key))
}

// lookupEnv is overridden in tests if needed.
var lookupEnv = func(key string) string {
	return getenvOS(key)
}
