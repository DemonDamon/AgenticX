package authz

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/configstatus"
	"github.com/agenticx/enterprise/gateway/internal/gatewayinternal"
)

const defaultReloadInterval = 5 * time.Second

var errRemote404Keep = errors.New("remote 404, keeping last known good")

type snapshot struct {
	version string
	rules   []Rule
	raw     []byte
}

// Loader polls GATEWAY_REMOTE_ACCESS_RULES_URL.
type Loader struct {
	path    string
	remote  bool
	logger  *slog.Logger
	status  *configstatus.Registry
	current atomic.Pointer[snapshot]
	hasGood atomic.Bool
	mu      sync.Mutex
}

// New reads GATEWAY_REMOTE_ACCESS_RULES_URL. An unset or non-HTTP value leaves the snapshot unloaded.
func NewLoader(logger *slog.Logger) *Loader {
	if logger == nil {
		logger = slog.Default()
	}
	url := strings.TrimSpace(os.Getenv("GATEWAY_REMOTE_ACCESS_RULES_URL"))
	l := &Loader{logger: logger}
	if gatewayinternal.IsHTTPURL(url) {
		l.path = url
		l.remote = true
	}
	l.current.Store(&snapshot{})
	return l
}

// SetConfigStatus registers apply success and failure. Call before Start.
func (l *Loader) SetConfigStatus(status *configstatus.Registry) {
	if l == nil {
		return
	}
	l.status = status
}

// SetSnapshot replaces the in-memory published rules. Tests use it.
func (l *Loader) SetSnapshot(rules []Rule) {
	if l == nil {
		return
	}
	copied := append([]Rule(nil), rules...)
	l.current.Store(&snapshot{rules: copied})
	l.hasGood.Store(true)
}

// HasGood reports whether a snapshot has been applied at least once.
func (l *Loader) HasGood() bool {
	return l != nil && l.hasGood.Load()
}

// Version returns the last successfully loaded snapshot version.
func (l *Loader) Version() string {
	if l == nil {
		return ""
	}
	snap := l.current.Load()
	if snap == nil {
		return ""
	}
	return snap.version
}

// PublishedRules returns published rules for one tenant from the last good snapshot.
func (l *Loader) PublishedRules(tenantID string) []Rule {
	if l == nil {
		return nil
	}
	snap := l.current.Load()
	if snap == nil {
		return nil
	}
	return tenantPublished(tenantID, snap.rules)
}

// AllRules returns every published rule in the last good snapshot.
func (l *Loader) AllRules() []Rule {
	if l == nil {
		return nil
	}
	snap := l.current.Load()
	if snap == nil {
		return nil
	}
	return append([]Rule(nil), snap.rules...)
}

// Start loads once, then polls. A missing URL is a no-op.
func (l *Loader) Start(ctx context.Context) {
	if l == nil || !l.remote {
		return
	}
	if err := l.Reload(); err != nil {
		l.logger.Warn("access rules snapshot not loaded", "path", l.path, "error", err)
		l.reportFailure(err)
	} else {
		l.logger.Info("access rules snapshot loaded", "path", l.path, "rules", len(l.AllRules()))
	}
	go func() {
		ticker := time.NewTicker(defaultReloadInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := l.Reload(); err != nil {
					l.logger.Debug("reload access rules snapshot failed", "error", err)
					l.reportFailure(err)
				}
			}
		}
	}()
}

// Reload fetches and applies the remote snapshot.
func (l *Loader) Reload() error {
	if l == nil || !l.remote {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	raw, applied, err := l.readPayload()
	if err != nil {
		return err
	}
	if !applied {
		return nil
	}
	var parsed struct {
		Version string `json:"version"`
		Rules   []Rule `json:"rules"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return err
	}
	if parsed.Rules == nil {
		parsed.Rules = []Rule{}
	}
	l.current.Store(&snapshot{version: parsed.Version, rules: parsed.Rules, raw: append([]byte(nil), raw...)})
	l.hasGood.Store(true)
	if l.status != nil {
		l.status.ReportSuccess(configstatus.DomainAccessRules, l.path, configstatus.HashBytes(raw), parsed.Version)
	}
	return nil
}

func (l *Loader) readPayload() (raw []byte, applied bool, err error) {
	body, code, getErr := gatewayinternal.HTTPGet(l.path)
	if getErr != nil {
		return nil, false, getErr
	}
	if code == http.StatusNotFound {
		if l.hasGood.Load() {
			return nil, false, errRemote404Keep
		}
		return nil, false, nil
	}
	if code < 200 || code >= 300 {
		return nil, false, errors.New("remote access rules: http " + http.StatusText(code))
	}
	return body, true, nil
}

func (l *Loader) reportFailure(err error) {
	if l == nil || l.status == nil || err == nil {
		return
	}
	l.status.ReportFailure(configstatus.DomainAccessRules, l.path, err)
}
