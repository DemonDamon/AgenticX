package channel

import "time"

const (
	CircuitClosed   = "closed"
	CircuitOpen     = "open"
	CircuitHalfOpen = "half_open"

	circuitFailureThreshold = 3
	halfOpenMaxInflight     = 1
)

// CircuitBackend stores channel breaker state across gateway replicas.
type CircuitBackend interface {
	InCooldown(channelID string, now time.Time) (bool, error)
	RecordFailure(channelID string, now time.Time, openFor time.Duration, probe bool) error
	RecordSuccess(channelID string, now time.Time) error
}

type circuitSnapshot struct {
	State            string `json:"state"`
	Failures         int    `json:"failures"`
	OpenedAtUnixNano int64  `json:"opened_at_unix_nano"`
	HalfOpenInflight int    `json:"half_open_inflight"`
	OpenForNano      int64  `json:"open_for_nano"`
}

func applyFailure(st circuitSnapshot, now time.Time, openFor time.Duration, probe bool) circuitSnapshot {
	if st.State == "" {
		st.State = CircuitClosed
	}
	st.Failures++
	if probe || st.Failures >= circuitFailureThreshold || st.State == CircuitHalfOpen {
		st.State = CircuitOpen
		st.OpenedAtUnixNano = now.UnixNano()
		if openFor <= 0 {
			openFor = 30 * time.Second
		}
		st.OpenForNano = openFor.Nanoseconds()
		st.HalfOpenInflight = 0
	}
	return st
}

func applySuccess(st circuitSnapshot) circuitSnapshot {
	st.State = CircuitClosed
	st.Failures = 0
	st.OpenedAtUnixNano = 0
	st.HalfOpenInflight = 0
	return st
}

func cooldownAfterTransition(st circuitSnapshot, now time.Time) (circuitSnapshot, bool) {
	if st.State == "" || st.State == CircuitClosed {
		return st, false
	}
	openFor := time.Duration(st.OpenForNano)
	if openFor <= 0 {
		openFor = 30 * time.Second
	}
	openedAt := time.Unix(0, st.OpenedAtUnixNano)
	if st.State == CircuitOpen && !now.Before(openedAt.Add(openFor)) {
		st.State = CircuitHalfOpen
		st.HalfOpenInflight = 0
	}
	if st.State == CircuitOpen {
		return st, true
	}
	if st.State == CircuitHalfOpen {
		if st.HalfOpenInflight >= halfOpenMaxInflight {
			return st, true
		}
		st.HalfOpenInflight++
		return st, false
	}
	return st, false
}
