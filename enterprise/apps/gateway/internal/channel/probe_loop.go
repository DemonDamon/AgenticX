package channel

import (
	"context"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	probeLeasePrefix = "agx-gateway-probe:"
	probeLeaseTTL    = 20 * time.Second
	defaultProbeTick = 60 * time.Second
)

// ProbeLoopEnabled reports whether periodic probing is on.
// Default is off so upgraded processes keep the previous manual-only behavior.
func ProbeLoopEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_CHANNEL_PROBE_ENABLED"))) {
	case "1", "true", "on", "yes":
		return true
	default:
		return false
	}
}

func getenvOS(key string) string {
	return os.Getenv(key)
}

// ProbeChannel runs the existing list-models probe.
// It does not perform model inference and must not write business usage.
// A future inference probe would incur upstream cost and must be billed separately.
func ProbeChannel(
	ctx context.Context,
	prober *Prober,
	stats *StatsStore,
	ch Channel,
	keys map[string]string,
	usageHook func(),
) ProbeResult {
	_ = usageHook // business usage is intentionally not recorded for probes
	if prober == nil {
		prober = NewProber()
	}
	result := prober.Probe(ctx, ch, keys)
	failed := strings.TrimSpace(result.LastProbeError) != ""
	if !failed {
		for _, key := range result.KeyHealth {
			if key.Status != "healthy" {
				failed = true
				break
			}
		}
	}
	if stats != nil {
		if failed {
			reason := result.LastProbeError
			if reason == "" {
				reason = "probe unhealthy"
			}
			stats.RecordProbeFailure(ch.ID, reason, 30*time.Second)
		} else {
			stats.RecordSuccess(ch.ID, 0)
		}
	}
	return result
}

// ProbeLease grants exclusive probe rights for one channel.
type ProbeLease interface {
	TryAcquire(ctx context.Context, channelID, owner string) (bool, error)
}

type redisProbeLease struct {
	client *redis.Client
}

type localProbeLease struct{}

func (localProbeLease) TryAcquire(context.Context, string, string) (bool, error) {
	return true, nil
}

// NewRedisProbeLease connects to Redis for cross-replica probe exclusion.
func NewRedisProbeLease(redisURL string) (*redisProbeLease, error) {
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
	return &redisProbeLease{client: client}, nil
}

func (l *redisProbeLease) TryAcquire(ctx context.Context, channelID, owner string) (bool, error) {
	ok, err := l.client.SetNX(ctx, probeLeasePrefix+strings.TrimSpace(channelID), owner, probeLeaseTTL).Result()
	return ok, err
}

// NewProbeLeaseFromEnv returns a Redis lease when Redis is reachable.
// Without Redis each replica probes independently.
func NewProbeLeaseFromEnv() ProbeLease {
	url := redisURLFromEnv()
	if url == "" {
		return localProbeLease{}
	}
	lease, err := NewRedisProbeLease(url)
	if err != nil {
		return localProbeLease{}
	}
	return lease
}

// StartProbeLoop probes active channels on an interval when enabled.
func StartProbeLoop(
	ctx context.Context,
	logger *slog.Logger,
	registry *Registry,
	prober *Prober,
	stats *StatsStore,
	lease ProbeLease,
	keysFor func(Channel) map[string]string,
	owner string,
) {
	if !ProbeLoopEnabled() || registry == nil {
		return
	}
	if logger == nil {
		logger = slog.Default()
	}
	if lease == nil {
		lease = localProbeLease{}
	}
	if owner == "" {
		owner = "gateway"
	}
	go func() {
		ticker := time.NewTicker(probeIntervalFromEnv())
		defer ticker.Stop()
		runProbeRound(ctx, logger, registry, prober, stats, lease, keysFor, owner)
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runProbeRound(ctx, logger, registry, prober, stats, lease, keysFor, owner)
			}
		}
	}()
}

func probeIntervalFromEnv() time.Duration {
	raw := strings.TrimSpace(os.Getenv("GATEWAY_CHANNEL_PROBE_INTERVAL"))
	if raw == "" {
		return defaultProbeTick
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return defaultProbeTick
	}
	return d
}

func runProbeRound(
	ctx context.Context,
	logger *slog.Logger,
	registry *Registry,
	prober *Prober,
	stats *StatsStore,
	lease ProbeLease,
	keysFor func(Channel) map[string]string,
	owner string,
) {
	for _, ch := range registry.Snapshot() {
		if !ch.Active() {
			continue
		}
		ok, err := lease.TryAcquire(ctx, ch.ID, owner)
		if err != nil {
			logger.Debug("channel probe lease failed", "channel", ch.ID, "error", err)
			continue
		}
		if !ok {
			continue
		}
		keys := map[string]string{}
		if keysFor != nil {
			keys = keysFor(ch)
		}
		result := ProbeChannel(ctx, prober, stats, ch, keys, nil)
		if result.LastProbeError != "" {
			logger.Info("channel probe failed", "channel", ch.ID, "error", result.LastProbeError)
		}
	}
}
