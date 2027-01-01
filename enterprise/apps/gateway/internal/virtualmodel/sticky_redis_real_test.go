package virtualmodel

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestStickyRedisSharedAcrossStores(t *testing.T) {
	raw := os.Getenv("GATEWAY_STICKY_TEST_REDIS_URL")
	if raw == "" {
		t.Skip("requires disposable Redis service")
	}
	opts, err := redis.ParseURL(raw)
	if err != nil {
		t.Fatal("invalid fixture Redis URL")
	}
	client := redis.NewClient(opts)
	defer client.Close()
	if err = client.Ping(context.Background()).Err(); err != nil {
		t.Fatal("fixture Redis unreachable")
	}
	key := "prod03-sticky"
	redisKey := stickyKeyPrefix + key
	defer client.Del(context.Background(), redisKey)

	t.Setenv("GATEWAY_REDIS_URL", raw)
	t.Setenv("REDIS_URL", "")
	storeA := NewStickyStoreFromEnv()
	storeB := NewStickyStoreFromEnv()
	now := time.Now()
	storeA.Set(key, "model-a", 30*time.Second, now)
	got, ok := storeB.Get(key, now)
	if !ok || got != "model-a" {
		t.Fatalf("shared sticky got=%q ok=%v", got, ok)
	}
}
