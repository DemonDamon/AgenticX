package instance

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"sync"

	"github.com/agenticx/enterprise/mcp-runner/internal/bridge"
	"github.com/agenticx/enterprise/mcp-runner/internal/redact"
	"github.com/agenticx/enterprise/mcp-runner/internal/runtime"
	"github.com/agenticx/enterprise/mcp-runner/internal/source"
)

// View 是对外可见的实例状态，不含密钥。
type View struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Status  string `json:"status"`
	Image   string `json:"image"`
	Version string `json:"version"`
}

type record struct {
	view      View
	runtimeID string
	env       map[string]string
	stdio     io.ReadWriteCloser
	session   *bridge.Session
	ioMu      sync.Mutex
}

// Manager 管理实例生命周期。
type Manager struct {
	exec     runtime.Executor
	prefixes []string
	limits   runtime.Limits
	mu       sync.Mutex
	items    map[string]*record
}

func NewManager(exec runtime.Executor, prefixes []string, limits runtime.Limits) *Manager {
	return &Manager{
		exec:     exec,
		prefixes: append([]string{}, prefixes...),
		limits:   limits,
		items:    map[string]*record{},
	}
}

func (m *Manager) Deploy(ctx context.Context, req runtime.DeployRequest) (View, error) {
	image := strings.TrimSpace(req.Image)
	if req.Launch != nil && strings.TrimSpace(req.Launch.Image) != "" {
		image = strings.TrimSpace(req.Launch.Image)
	}
	if err := source.AllowImage(image, m.prefixes); err != nil {
		return View{}, err
	}
	id, err := newID()
	if err != nil {
		return View{}, err
	}
	req.InstanceID = id
	spec, err := runtime.BuildSpec(req, m.limits)
	if err != nil {
		return View{}, err
	}
	runtimeID, err := m.exec.Create(ctx, spec)
	if err != nil {
		return View{}, err
	}
	view := View{ID: id, Name: req.Name, Status: "created", Image: spec.Image, Version: spec.Image}
	env := map[string]string{}
	for k, v := range req.Env {
		env[k] = v
	}
	m.mu.Lock()
	m.items[id] = &record{view: view, runtimeID: runtimeID, env: env}
	m.mu.Unlock()
	return view, nil
}

func (m *Manager) Start(ctx context.Context, id string) (View, error) {
	rec, err := m.lookup(id)
	if err != nil {
		return View{}, err
	}
	if err := m.exec.Start(ctx, rec.runtimeID); err != nil {
		return View{}, err
	}
	stdio, err := m.exec.AttachStdio(context.Background(), rec.runtimeID)
	if err != nil {
		_ = m.exec.Stop(ctx, rec.runtimeID)
		return View{}, err
	}
	m.mu.Lock()
	if rec.stdio != nil {
		_ = rec.stdio.Close()
	}
	rec.stdio = stdio
	rec.session = bridge.NewSession(stdio)
	rec.view.Status = "running"
	view := rec.view
	m.mu.Unlock()
	return view, nil
}

func (m *Manager) Stop(ctx context.Context, id string) (View, error) {
	rec, err := m.lookup(id)
	if err != nil {
		return View{}, err
	}
	m.closeStdio(rec)
	if err := m.exec.Stop(ctx, rec.runtimeID); err != nil {
		return View{}, err
	}
	m.mu.Lock()
	rec.view.Status = "stopped"
	view := rec.view
	m.mu.Unlock()
	return view, nil
}

func (m *Manager) closeStdio(rec *record) {
	m.mu.Lock()
	stdio := rec.stdio
	rec.stdio = nil
	rec.session = nil
	m.mu.Unlock()
	if stdio != nil {
		_ = stdio.Close()
	}
}

func (m *Manager) Get(id string) (View, error) {
	rec, err := m.lookup(id)
	if err != nil {
		return View{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return rec.view, nil
}

func (m *Manager) Health(ctx context.Context, id string) (map[string]any, error) {
	rec, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	st, err := m.exec.Inspect(ctx, rec.runtimeID)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	status := rec.view.Status
	m.mu.Unlock()
	healthy := status == "running" && st.Running
	return map[string]any{"healthy": healthy, "status": status}, nil
}

func (m *Manager) Logs(ctx context.Context, id string) ([]string, error) {
	rec, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	lines, err := m.exec.Logs(ctx, rec.runtimeID)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	secrets := redact.Values(rec.env)
	m.mu.Unlock()
	return redact.Lines(lines, secrets), nil
}

func (m *Manager) MCP(ctx context.Context, id string, payload []byte) ([]byte, error) {
	rec, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	status := rec.view.Status
	session := rec.session
	m.mu.Unlock()
	if status != "running" {
		return nil, fmt.Errorf("mcp-runner:not_running")
	}
	if session == nil {
		return nil, fmt.Errorf("mcp-runner:not_running")
	}
	rec.ioMu.Lock()
	defer rec.ioMu.Unlock()
	return session.RoundTrip(payload)
}

func (m *Manager) lookup(id string) (*record, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.items[id]
	if !ok {
		return nil, fmt.Errorf("mcp-runner:not_found")
	}
	return rec, nil
}

func newID() (string, error) {
	var b [13]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}
