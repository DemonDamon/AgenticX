package modelvisibility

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
	"github.com/agenticx/enterprise/gateway/internal/modelaccess"
)

const defaultReloadInterval = 5 * time.Second

var errRemote404Keep = errors.New("remote 404, keeping last known good")

// Mode is the JWT visibility enforcement mode.
type Mode string

const (
	ModeOff     Mode = "off"
	ModeObserve Mode = "observe"
	ModeEnforce Mode = "enforce"
	defaultMode      = ModeObserve
)

// ModeFromEnv reads GATEWAY_JWT_MODEL_VISIBILITY_MODE. Unknown values fall back to observe.
func ModeFromEnv() Mode {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("GATEWAY_JWT_MODEL_VISIBILITY_MODE"))) {
	case string(ModeEnforce):
		return ModeEnforce
	case string(ModeOff):
		return ModeOff
	default:
		return defaultMode
	}
}

// UserModels is one user's effective model list.
type UserModels struct {
	DeptID string   `json:"deptId"`
	Email  string   `json:"email"`
	Models []string `json:"models"`
}

// Snapshot is the tenant-scoped visibility document published by admin-console.
type Snapshot struct {
	Version      string                `json:"version"`
	TenantID     string                `json:"tenantId"`
	Unrestricted []string              `json:"unrestricted"`
	Departments  map[string][]string   `json:"departments"`
	Users        map[string]UserModels `json:"users"`
}

type loadedSnapshot struct {
	version string
	doc     Snapshot
	raw     []byte
}

// Loader polls GATEWAY_REMOTE_MODEL_VISIBILITY_URL.
type Loader struct {
	path    string
	remote  bool
	logger  *slog.Logger
	status  *configstatus.Registry
	current atomic.Pointer[loadedSnapshot]
	hasGood atomic.Bool
	mu      sync.Mutex
}

// NewLoader reads GATEWAY_REMOTE_MODEL_VISIBILITY_URL.
func NewLoader(logger *slog.Logger) *Loader {
	if logger == nil {
		logger = slog.Default()
	}
	url := strings.TrimSpace(os.Getenv("GATEWAY_REMOTE_MODEL_VISIBILITY_URL"))
	l := &Loader{logger: logger}
	if gatewayinternal.IsHTTPURL(url) {
		l.path = url
		l.remote = true
	}
	l.current.Store(&loadedSnapshot{})
	return l
}

func (l *Loader) SetConfigStatus(status *configstatus.Registry) {
	if l == nil {
		return
	}
	l.status = status
}

// SetSnapshot replaces the in-memory document. Tests use it.
func (l *Loader) SetSnapshot(doc Snapshot) {
	if l == nil {
		return
	}
	if doc.Users == nil {
		doc.Users = map[string]UserModels{}
	}
	if doc.Departments == nil {
		doc.Departments = map[string][]string{}
	}
	l.current.Store(&loadedSnapshot{version: doc.Version, doc: doc})
	l.hasGood.Store(true)
}

func (l *Loader) HasGood() bool {
	return l != nil && l.hasGood.Load()
}

func (l *Loader) Start(ctx context.Context) {
	if l == nil || !l.remote {
		return
	}
	if err := l.Reload(); err != nil {
		l.logger.Warn("model visibility snapshot not loaded", "path", l.path, "error", err)
		l.reportFailure(err)
	} else {
		l.logger.Info("model visibility snapshot loaded", "path", l.path)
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
					l.logger.Debug("reload model visibility snapshot failed", "error", err)
					l.reportFailure(err)
				}
			}
		}
	}()
}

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
	var parsed Snapshot
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return err
	}
	if parsed.Users == nil {
		parsed.Users = map[string]UserModels{}
	}
	if parsed.Departments == nil {
		parsed.Departments = map[string][]string{}
	}
	l.current.Store(&loadedSnapshot{version: parsed.Version, doc: parsed, raw: append([]byte(nil), raw...)})
	l.hasGood.Store(true)
	if l.status != nil {
		l.status.ReportSuccess(configstatus.DomainModelVisibility, l.path, configstatus.HashBytes(raw), parsed.Version)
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
		return nil, false, errors.New("remote model visibility: http " + http.StatusText(code))
	}
	return body, true, nil
}

func (l *Loader) reportFailure(err error) {
	if l == nil || l.status == nil || err == nil {
		return
	}
	l.status.ReportFailure(configstatus.DomainModelVisibility, l.path, err)
}

// AllowedModels returns the effective list for a JWT identity.
// ok=false means the snapshot has no restriction for this identity.
func (l *Loader) AllowedModels(tenantID, userID, deptID string) (models []string, restricted bool) {
	if l == nil || !l.hasGood.Load() {
		return nil, false
	}
	snap := l.current.Load()
	if snap == nil {
		return nil, false
	}
	if tenantID != "" && snap.doc.TenantID != "" && snap.doc.TenantID != tenantID {
		return nil, false
	}
	if user, ok := snap.doc.Users[userID]; ok {
		return append([]string(nil), user.Models...), true
	}
	if deptID != "" {
		if models, ok := snap.doc.Departments[deptID]; ok {
			return append([]string(nil), models...), true
		}
	}
	return nil, false
}

// Visible reports whether requested is allowed by the identity list.
func Visible(allowed []string, requested string) bool {
	return modelaccess.Allowed(allowed, requested)
}
