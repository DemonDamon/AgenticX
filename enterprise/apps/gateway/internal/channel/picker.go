package channel

import (
	"math/rand"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/openai"
)

// Identity 供 affinity 使用的会话主体。
type Identity struct {
	TenantID  string
	UserID    string
	SessionID string
}

// Picker 加权选择 + session 亲和 + 可选 latency/prefix 策略。
type Picker struct {
	registry   *Registry
	stats      *StatsStore
	affinity   *AffinityStore
	rng        *rand.Rand
	mu         sync.Mutex
	policy     LBPolicy
	prefixMsgs int
}

func NewPicker(registry *Registry, stats *StatsStore, affinity *AffinityStore) *Picker {
	return &Picker{
		registry:   registry,
		stats:      stats,
		affinity:   affinity,
		rng:        rand.New(rand.NewSource(time.Now().UnixNano())),
		policy:     LBPolicyFromEnv(),
		prefixMsgs: PrefixMsgsFromEnv(),
	}
}

// HasRoutableChannel reports whether any channel for the model is outside cooldown.
// It does not use filterHealthy's all-cooldown fallback, so a fully cooled model
// stays unavailable to virtual-model failover.
func (p *Picker) HasRoutableChannel(tenantID, model string) bool {
	if p == nil || p.registry == nil {
		return false
	}
	now := time.Now()
	if p.stats != nil {
		now = p.stats.Now()
	}
	for _, ch := range p.registry.ListByModel(tenantID, model) {
		if p.stats != nil && p.stats.InCooldown(ch.ID, now) {
			continue
		}
		return true
	}
	return false
}

// Pick 返回候选 Channel；exclude 用于重试时跳过已失败通道。
func (p *Picker) Pick(model string, id Identity, exclude map[string]struct{}) (Channel, bool) {
	ch, _, ok := p.PickWithPrefix(model, id, exclude, nil)
	return ch, ok
}

// PickWithPrefix 支持 prefix-cache 策略；messages 为 nil 时 prefix 分支不生效。
func (p *Picker) PickWithPrefix(
	model string,
	id Identity,
	exclude map[string]struct{},
	messages []openai.ChatMessage,
) (Channel, PickDecision, bool) {
	if p == nil || p.registry == nil {
		return Channel{}, PickDecision{}, false
	}
	policy := p.policy
	if policy == "" {
		policy = LBWeight
	}
	cands := p.registry.ListByModel(id.TenantID, model)
	if len(cands) == 0 {
		return Channel{}, PickDecision{}, false
	}
	healthy := p.filterHealthy(cands, exclude)
	if len(healthy) == 0 {
		return Channel{}, PickDecision{}, false
	}
	tier := lowestPriorityTier(healthy)
	if len(tier) == 0 {
		return Channel{}, PickDecision{}, false
	}

	if policy == LBPrefixCache && len(messages) > 0 {
		if ch, ok := p.pickByPrefix(tier, messages); ok {
			return ch, decisionFor(ch, LBPrefixCache, "prefix"), true
		}
	}

	if p.affinity != nil {
		if lastID, ok := p.affinity.Get(id.SessionID, model); ok {
			for _, ch := range tier {
				if ch.ID == lastID {
					return ch, decisionFor(ch, policy, "affinity"), true
				}
			}
		}
	}

	if policy == LBLatencyAware {
		ch := p.latencyAwareSample(tier)
		if ch.ID == "" {
			return Channel{}, PickDecision{}, false
		}
		return ch, decisionFor(ch, LBLatencyAware, "latency"), true
	}

	ch := p.weightedSample(tier)
	if ch.ID == "" {
		return Channel{}, PickDecision{}, false
	}
	return ch, decisionFor(ch, LBWeight, "weight"), true
}

func (p *Picker) filterHealthy(cands []Channel, exclude map[string]struct{}) []Channel {
	now := time.Now()
	if p.stats != nil {
		now = p.stats.Now()
	}
	healthy := make([]Channel, 0, len(cands))
	for _, ch := range cands {
		if exclude != nil {
			if _, skip := exclude[ch.ID]; skip {
				continue
			}
		}
		if p.stats != nil && p.stats.InCooldown(ch.ID, now) {
			continue
		}
		healthy = append(healthy, ch)
	}
	if len(healthy) == 0 {
		healthy = cands
		if len(exclude) > 0 {
			filtered := make([]Channel, 0, len(cands))
			for _, ch := range cands {
				if _, skip := exclude[ch.ID]; skip {
					continue
				}
				filtered = append(filtered, ch)
			}
			if len(filtered) > 0 {
				healthy = filtered
			}
		}
	}
	return healthy
}

// lowestPriorityTier keeps every channel at the minimum Priority.
// Smaller numbers are preferred; 0 is the highest tier used by existing channels.
// Relative order is preserved so same-tier weight and prefix selection stay stable.
func lowestPriorityTier(healthy []Channel) []Channel {
	if len(healthy) == 0 {
		return nil
	}
	minP := healthy[0].Priority
	for _, ch := range healthy[1:] {
		if ch.Priority < minP {
			minP = ch.Priority
		}
	}
	tier := make([]Channel, 0, len(healthy))
	for _, ch := range healthy {
		if ch.Priority == minP {
			tier = append(tier, ch)
		}
	}
	return tier
}

func decisionFor(ch Channel, policy LBPolicy, reason string) PickDecision {
	return PickDecision{
		ChannelID: ch.ID,
		Policy:    policy,
		Reason:    reason,
		Priority:  ch.Priority,
	}
}

func (p *Picker) pickByPrefix(healthy []Channel, messages []openai.ChatMessage) (Channel, bool) {
	sorted := stableSortedChannels(healthy)
	if len(sorted) == 0 {
		return Channel{}, false
	}
	idx := PrefixHashIndex(messages, p.prefixMsgs, len(sorted))
	if idx < 0 || idx >= len(sorted) {
		return Channel{}, false
	}
	return sorted[idx], true
}

func (p *Picker) latencyAwareSample(cands []Channel) Channel {
	if len(cands) == 0 {
		return Channel{}
	}
	if len(cands) == 1 {
		return cands[0]
	}
	weights := make([]int, len(cands))
	allMissing := true
	for i, ch := range cands {
		w := ch.Weight
		if w <= 0 {
			w = 1
		}
		if p.stats != nil && p.stats.HasLatencySamples(ch.ID) {
			allMissing = false
			w = InverseLatencyWeight(p.stats.P50Latency(ch.ID), ch.Weight)
		}
		weights[i] = w
	}
	if allMissing {
		return p.weightedSample(cands)
	}
	return p.weightedSampleWithWeights(cands, weights)
}

func (p *Picker) weightedSample(cands []Channel) Channel {
	if len(cands) == 0 {
		return Channel{}
	}
	weights := make([]int, len(cands))
	for i, ch := range cands {
		w := ch.Weight
		if w <= 0 {
			w = 1
		}
		weights[i] = w
	}
	return p.weightedSampleWithWeights(cands, weights)
}

func (p *Picker) weightedSampleWithWeights(cands []Channel, weights []int) Channel {
	if len(cands) == 0 {
		return Channel{}
	}
	if len(cands) == 1 {
		return cands[0]
	}
	total := 0
	for _, w := range weights {
		if w <= 0 {
			w = 1
		}
		total += w
	}
	if total <= 0 {
		return cands[0]
	}
	p.mu.Lock()
	n := p.rng.Intn(total)
	p.mu.Unlock()
	for i, ch := range cands {
		w := weights[i]
		if w <= 0 {
			w = 1
		}
		if n < w {
			return ch
		}
		n -= w
	}
	return cands[len(cands)-1]
}

func (p *Picker) MarkSuccess(id Identity, model string, ch Channel, latencyMS int64) {
	if p.affinity != nil && strings.TrimSpace(id.SessionID) != "" {
		p.affinity.Set(id.SessionID, model, ch.ID)
	}
	if p.stats != nil {
		p.stats.RecordSuccess(ch.ID, latencyMS)
	}
}

func (p *Picker) RecordStreamTiming(ch Channel, ttftMS int64, outputChars int, totalMS int64) {
	if p == nil || p.stats == nil {
		return
	}
	p.stats.RecordStreamTiming(ch.ID, ttftMS, outputChars, totalMS)
}

// ModelLatencySample averages channel stats for one model.
func (p *Picker) ModelLatencySample(tenantID, model string) (ttft float64, perChar float64, successRate float64, samples int) {
	if p == nil || p.registry == nil || p.stats == nil {
		return 0, 0, 0, 0
	}
	channels := p.registry.ListByModel(tenantID, model)
	var ttftSum, perSum, rateSum float64
	var ttftN, perN, rateN int
	for _, ch := range channels {
		count := p.stats.SampleCount(ch.ID)
		samples += count
		if v := p.stats.TTFTP50(ch.ID); v > 0 {
			ttftSum += float64(v)
			ttftN++
		} else if v := p.stats.P50Latency(ch.ID); v > 0 {
			ttftSum += float64(v)
			ttftN++
		}
		if v := p.stats.PerCharAvg(ch.ID); v > 0 {
			perSum += v
			perN++
		}
		if count > 0 {
			rateSum += p.stats.SuccessRate(ch.ID)
			rateN++
		}
	}
	if ttftN > 0 {
		ttft = ttftSum / float64(ttftN)
	}
	if perN > 0 {
		perChar = perSum / float64(perN)
	}
	if rateN > 0 {
		successRate = rateSum / float64(rateN)
	}
	return ttft, perChar, successRate, samples
}

func (p *Picker) MarkFailure(ch Channel, reason string, cooldown time.Duration) {
	if p.stats != nil {
		p.stats.RecordFailure(ch.ID, reason, cooldown)
	}
}

// StatsStore 进程内 Channel 健康统计。共享熔断后端可用时优先走共享状态。
type StatsStore struct {
	mu      sync.RWMutex
	stats   map[string]*Stat
	backend CircuitBackend
	clock   func() time.Time
}

func NewStatsStore() *StatsStore {
	return &StatsStore{stats: map[string]*Stat{}}
}

func (s *StatsStore) SetCircuitBackend(backend CircuitBackend) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.backend = backend
	s.mu.Unlock()
}

func (s *StatsStore) SetClock(clock func() time.Time) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.clock = clock
	s.mu.Unlock()
}

func (s *StatsStore) Now() time.Time {
	if s == nil {
		return time.Now()
	}
	s.mu.RLock()
	clock := s.clock
	s.mu.RUnlock()
	if clock != nil {
		return clock()
	}
	return time.Now()
}

func (s *StatsStore) InCooldown(channelID string, now time.Time) bool {
	if s == nil {
		return false
	}
	s.mu.RLock()
	backend := s.backend
	s.mu.RUnlock()
	if backend != nil {
		blocked, err := backend.InCooldown(channelID, now)
		if err == nil {
			return blocked
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stats[channelID]
	if !ok {
		return false
	}
	return st.InCooldown(now)
}

func (s *StatsStore) HasLatencySamples(channelID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stats[channelID]
	return ok && st != nil && len(st.Latencies) > 0
}

func (s *StatsStore) P50Latency(channelID string) int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stats[channelID]
	if !ok || st == nil {
		return 0
	}
	return st.P50LatencyMS()
}

func (s *StatsStore) RecordStreamTiming(channelID string, ttftMS int64, outputChars int, totalMS int64) {
	if s == nil || strings.TrimSpace(channelID) == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.ensure(channelID)
	if ttftMS > 0 {
		if len(st.TTFTMs) >= LatencyRingSize {
			st.TTFTMs = st.TTFTMs[1:]
		}
		st.TTFTMs = append(st.TTFTMs, ttftMS)
	}
	if outputChars > 0 && totalMS > 0 {
		per := float64(totalMS) / float64(outputChars)
		if len(st.PerCharMs) >= LatencyRingSize {
			st.PerCharMs = st.PerCharMs[1:]
		}
		st.PerCharMs = append(st.PerCharMs, per)
	}
}

func (s *StatsStore) TTFTP50(channelID string) int64 {
	if s == nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stats[channelID]
	if !ok || st == nil || len(st.TTFTMs) == 0 {
		return 0
	}
	buf := append([]int64(nil), st.TTFTMs...)
	sortInt64(buf)
	return buf[len(buf)/2]
}

func (s *StatsStore) PerCharAvg(channelID string) float64 {
	if s == nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stats[channelID]
	if !ok || st == nil || len(st.PerCharMs) == 0 {
		return 0
	}
	sum := 0.0
	for _, v := range st.PerCharMs {
		sum += v
	}
	return sum / float64(len(st.PerCharMs))
}

func (s *StatsStore) SampleCount(channelID string) int {
	if s == nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stats[channelID]
	if !ok || st == nil {
		return 0
	}
	return int(st.SuccessCount + st.FailureCount)
}

func (s *StatsStore) SuccessRate(channelID string) float64 {
	if s == nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stats[channelID]
	if !ok || st == nil {
		return 0
	}
	return st.SuccessRate()
}

func (s *StatsStore) RecordSuccess(channelID string, latencyMS int64) {
	now := s.Now()
	s.mu.Lock()
	backend := s.backend
	st := s.ensure(channelID)
	st.SuccessCount++
	st.LastSuccess = now.UTC()
	st.LastError = ""
	st.CooldownUntil = time.Time{}
	if latencyMS > 0 {
		if len(st.Latencies) >= LatencyRingSize {
			st.Latencies = st.Latencies[1:]
		}
		st.Latencies = append(st.Latencies, latencyMS)
	}
	s.mu.Unlock()
	if backend != nil {
		_ = backend.RecordSuccess(channelID, now)
	}
}

func (s *StatsStore) RecordFailure(channelID string, reason string, cooldown time.Duration) {
	s.recordFailure(channelID, reason, cooldown, false)
}

func (s *StatsStore) RecordProbeFailure(channelID string, reason string, cooldown time.Duration) {
	s.recordFailure(channelID, reason, cooldown, true)
}

func (s *StatsStore) recordFailure(channelID string, reason string, cooldown time.Duration, probe bool) {
	now := s.Now()
	s.mu.Lock()
	backend := s.backend
	st := s.ensure(channelID)
	st.FailureCount++
	st.LastError = strings.TrimSpace(reason)
	if backend == nil && cooldown > 0 {
		st.CooldownUntil = now.UTC().Add(cooldown)
	}
	s.mu.Unlock()
	if backend != nil {
		_ = backend.RecordFailure(channelID, now, cooldown, probe)
	}
}

func (s *StatsStore) Snapshot() map[string]Stat {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]Stat, len(s.stats))
	for id, st := range s.stats {
		if st == nil {
			continue
		}
		out[id] = *st
	}
	return out
}

func (s *StatsStore) ensure(channelID string) *Stat {
	st, ok := s.stats[channelID]
	if !ok {
		st = &Stat{}
		s.stats[channelID] = st
	}
	return st
}

// AffinityStore session→channel 亲和。
type AffinityStore struct {
	mu   sync.RWMutex
	data map[string]string // key = sessionID+"::"+model
	ttl  time.Duration
}

func NewAffinityStore(ttl time.Duration) *AffinityStore {
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	return &AffinityStore{data: map[string]string{}, ttl: ttl}
}

func affinityKey(sessionID, model string) string {
	return strings.TrimSpace(sessionID) + "::" + strings.TrimSpace(model)
}

func (a *AffinityStore) Get(sessionID, model string) (string, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	v, ok := a.data[affinityKey(sessionID, model)]
	return v, ok && v != ""
}

func (a *AffinityStore) Set(sessionID, model, channelID string) {
	if strings.TrimSpace(sessionID) == "" || strings.TrimSpace(channelID) == "" {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.data[affinityKey(sessionID, model)] = channelID
}
