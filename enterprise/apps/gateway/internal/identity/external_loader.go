package identity

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/configstatus"
	"github.com/agenticx/enterprise/gateway/internal/gatewayinternal"
)

const externalReloadInterval = 5 * time.Second

// ExternalLoader loads the external issuer snapshot from a remote URL or file.
// File mode keeps the historical one-shot load. Remote mode polls.
type ExternalLoader struct {
	path    string
	remote  bool
	logger  *slog.Logger
	status  *configstatus.Registry
	current atomic.Pointer[ExternalTrust]
	hasGood atomic.Bool
	mu      sync.Mutex
}

func resolveExternalIssuersPath() (path string, remote bool) {
	path = strings.TrimSpace(os.Getenv("GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL"))
	if gatewayinternal.IsHTTPURL(path) {
		return path, true
	}
	path = strings.TrimSpace(os.Getenv("GATEWAY_EXTERNAL_ISSUERS_FILE"))
	if path == "" {
		cwd, _ := os.Getwd()
		path = filepath.Clean(filepath.Join(cwd, defaultExternalIssuersFile))
	}
	return path, false
}

func NewExternalLoader(logger *slog.Logger, status *configstatus.Registry) *ExternalLoader {
	if logger == nil {
		logger = slog.Default()
	}
	path, remote := resolveExternalIssuersPath()
	loader := &ExternalLoader{
		path:   path,
		remote: remote,
		logger: logger,
		status: status,
	}
	loader.current.Store(NewExternalTrust(nil, nil))
	return loader
}

func (l *ExternalLoader) Trust() *ExternalTrust {
	if l == nil {
		return nil
	}
	return l.current.Load()
}

func (l *ExternalLoader) ReloadOnce() {
	if l == nil {
		return
	}
	if err := l.reload(); err != nil {
		l.logger.Warn("external issuer snapshot not loaded", "path", l.path, "error", err)
		l.reportFailure(err)
	}
}

func (l *ExternalLoader) Start(ctx context.Context) {
	if l == nil {
		return
	}
	l.ReloadOnce()
	if !l.remote {
		return
	}
	go func() {
		ticker := time.NewTicker(externalReloadInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := l.reload(); err != nil {
					l.logger.Debug("reload external issuer snapshot failed", "error", err)
					l.reportFailure(err)
				}
			}
		}
	}()
}

func (l *ExternalLoader) reload() error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	raw, err := readExternalSnapshot(l.path)
	if err != nil || len(raw) == 0 {
		if l.remote {
			if err == nil {
				err = os.ErrNotExist
			}
			return err
		}
		l.current.Store(NewExternalTrust(nil, nil))
		l.reportSuccess(raw)
		return nil
	}
	var snap externalSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		if l.hasGood.Load() {
			return err
		}
		l.current.Store(NewExternalTrust(nil, nil))
		return err
	}
	l.current.Store(NewExternalTrust(snap.Issuers, nil))
	l.hasGood.Store(true)
	l.reportSuccess(raw)
	return nil
}

func (l *ExternalLoader) reportSuccess(raw []byte) {
	if l == nil || l.status == nil {
		return
	}
	l.status.ReportSuccess(configstatus.DomainExternalIssuers, l.path, configstatus.HashBytes(raw), "")
}

func (l *ExternalLoader) reportFailure(err error) {
	if l == nil || l.status == nil || err == nil {
		return
	}
	l.status.ReportFailure(configstatus.DomainExternalIssuers, l.path, err)
}
