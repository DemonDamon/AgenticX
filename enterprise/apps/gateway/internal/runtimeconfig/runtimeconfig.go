// Package runtimeconfig 读取 admin-console 落盘的 providers.json，
// 提供 model -> (provider/endpoint/api_key) 的实时查表。
//
// 设计要点：
//   - 文件不存在或解析失败时返回空快照，调用方应回退原有 YAML/env 路径。
//   - 后台 goroutine 每 ProvidersReloadInterval 重读一次，不会阻塞业务请求；
//     这样 admin 在控制台改完 Key 几秒内就能在网关上生效，无需重启。
package runtimeconfig

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/configstatus"
	"github.com/agenticx/enterprise/gateway/internal/gatewayinternal"
)

const (
	defaultProvidersFile  = "../../.runtime/admin/providers.json"
	defaultReloadInterval = 5 * time.Second
)

// ProviderModel 与 admin-console 字段对齐。新增能力字段全部可选，旧快照缺键不报错。
type ProviderModel struct {
	Name                   string   `json:"name"`
	Label                  string   `json:"label"`
	Capabilities           []string `json:"capabilities,omitempty"`
	Enabled                bool     `json:"enabled"`
	InputModalities        []string `json:"inputModalities,omitempty"`
	OutputModalities       []string `json:"outputModalities,omitempty"`
	ContextWindow          *int     `json:"contextWindow,omitempty"`
	MaxOutputTokens        *int     `json:"maxOutputTokens,omitempty"`
	ToolCalling            *bool    `json:"toolCalling,omitempty"`
	Thinking               *bool    `json:"thinking,omitempty"`
	StructuredOutput       *bool    `json:"structuredOutput,omitempty"`
	Region                 string   `json:"region,omitempty"`
	AllowedClassifications []string `json:"allowedClassifications,omitempty"`
	BillingMultiplier      *float64 `json:"billingMultiplier,omitempty"`
}

type ProviderRecord struct {
	ID          string          `json:"id"`
	DisplayName string          `json:"displayName"`
	BaseURL     string          `json:"baseUrl"`
	APIKey      string          `json:"apiKey"`
	Enabled     bool            `json:"enabled"`
	IsDefault   bool            `json:"isDefault"`
	Route       string          `json:"route"`
	EnvKey      string          `json:"envKey,omitempty"`
	Models      []ProviderModel `json:"models"`
}

// ResolvedRoute 是 gateway 真正需要的最少信息。
type ResolvedRoute struct {
	Provider string
	Route    string
	Endpoint string
	APIKey   string
	Model    string
}

type snapshot struct {
	providers []ProviderRecord
}

// Loader 负责后台异步刷新 providers.json（或远程 JSON），并对外提供原子快照查询。
type Loader struct {
	path    string // 本地路径或 https URL
	logger  *slog.Logger
	remote  bool
	current atomic.Pointer[snapshot]
	status  *configstatus.Registry
	hasGood atomic.Bool
}

// SetConfigStatus 在 Start 之前注入生效状态登记点。
func (l *Loader) SetConfigStatus(status *configstatus.Registry) {
	if l == nil {
		return
	}
	l.status = status
}

// New 创建一个 Loader 但不启动；调用方需 Start。
//
// 默认从 GATEWAY_REMOTE_PROVIDERS_URL（若配置）后台轮询；
// 否则从 GATEWAY_ADMIN_PROVIDERS_FILE 读取；
// 若均未设置则回退到 `${cwd}/<defaultProvidersFile>`。
func New(logger *slog.Logger) *Loader {
	url := strings.TrimSpace(os.Getenv("GATEWAY_REMOTE_PROVIDERS_URL"))
	path := strings.TrimSpace(os.Getenv("GATEWAY_ADMIN_PROVIDERS_FILE"))
	remote := false
	if gatewayinternal.IsHTTPURL(url) {
		path = url
		remote = true
	} else if path == "" {
		cwd, _ := os.Getwd()
		path = filepath.Clean(filepath.Join(cwd, defaultProvidersFile))
	}
	l := &Loader{path: path, remote: remote, logger: logger}
	empty := &snapshot{}
	l.current.Store(empty)
	return l
}

// Path 暴露当前 watch 的路径，方便 admin/healthz 类信息回显。
func (l *Loader) Path() string { return l.path }

// Start 立即读取一次，然后开 goroutine 周期刷新；ctx 取消时 goroutine 退出。
func (l *Loader) Start(ctx context.Context) {
	if err := l.reload(); err != nil {
		l.logger.Warn("admin providers config not loaded", "path", l.path, "error", err)
	} else {
		l.logger.Info("admin providers config loaded", "path", l.path, "providers", len(l.snapshot().providers))
	}
	go func() {
		ticker := time.NewTicker(defaultReloadInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := l.reload(); err != nil {
					l.logger.Debug("reload admin providers config failed", "error", err)
				}
			}
		}
	}()
}

func (l *Loader) snapshot() *snapshot {
	return l.current.Load()
}

// ReloadNow reloads the snapshot immediately. Tests use it to avoid waiting for the ticker.
func (l *Loader) ReloadNow() error {
	if l == nil {
		return nil
	}
	return l.reload()
}

func (l *Loader) reload() error {
	raw, applied, err := l.readPayload()
	if err != nil {
		l.reportFailure(err)
		return err
	}
	if !applied {
		// 文件不存在，或远端 404 且从未成功加载：保持原有的空快照。
		l.current.Store(&snapshot{})
		return nil
	}
	var parsed struct {
		Providers []ProviderRecord `json:"providers"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		l.reportFailure(err)
		return err
	}
	if parsed.Providers == nil {
		parsed.Providers = []ProviderRecord{}
	}
	l.current.Store(&snapshot{providers: parsed.Providers})
	l.hasGood.Store(true)
	l.reportSuccess(raw)
	return nil
}

func (l *Loader) readPayload() (raw []byte, applied bool, err error) {
	if l.remote {
		body, code, getErr := gatewayinternal.HTTPGet(l.path)
		if getErr != nil {
			return nil, false, getErr
		}
		if code == http.StatusNotFound {
			if l.hasGood.Load() {
				return nil, false, configstatus.ErrRemote404Keep
			}
			return nil, false, nil
		}
		if code < 200 || code >= 300 {
			return nil, false, fmt.Errorf("remote providers: http %d", code)
		}
		return body, true, nil
	}
	body, readErr := os.ReadFile(l.path)
	if readErr != nil {
		if errors.Is(readErr, os.ErrNotExist) {
			return nil, false, nil
		}
		return nil, false, readErr
	}
	return body, true, nil
}

func (l *Loader) reportSuccess(raw []byte) {
	if l.status == nil {
		return
	}
	l.status.ReportSuccess(configstatus.DomainProviders, l.path, configstatus.HashBytes(raw), "")
}

func (l *Loader) reportFailure(err error) {
	if l.status == nil {
		return
	}
	l.status.ReportFailure(configstatus.DomainProviders, l.path, err)
}

// Providers 返回当前内存快照中 providers 的副本。
// Loader 为 nil 或快照为空时返回 nil。
func (l *Loader) Providers() []ProviderRecord {
	if l == nil {
		return nil
	}
	snap := l.snapshot()
	if snap == nil || len(snap.providers) == 0 {
		return nil
	}
	out := make([]ProviderRecord, len(snap.providers))
	copy(out, snap.providers)
	for i := range out {
		if len(out[i].Models) == 0 {
			continue
		}
		models := make([]ProviderModel, len(out[i].Models))
		copy(models, out[i].Models)
		out[i].Models = models
	}
	return out
}

// ResolveByModel 根据用户请求里的模型名查 admin 配置：
//   - modelName 形如 "gpt-4o-mini"（来自请求 body.model）；
//   - explicitProvider 来自上游代理的请求头 x-agenticx-provider，可空。
//
// 命中条件（按优先级）：
//  1. provider id 与 model.name 同时匹配（大小写敏感对齐 admin 写入值）；
//  2. 仅模型名命中且只有一个 provider 提供该模型；
//  3. 模型名命中多家 provider 时，优先 isDefault & enabled。
//
// 未命中返回 false，由调用方回退到 YAML 配置。
func (l *Loader) ResolveByModel(modelName, explicitProvider string) (ResolvedRoute, bool) {
	snap := l.snapshot()
	if snap == nil || len(snap.providers) == 0 {
		return ResolvedRoute{}, false
	}
	model := strings.TrimSpace(modelName)
	if model == "" {
		return ResolvedRoute{}, false
	}
	provider := strings.TrimSpace(explicitProvider)

	type candidate struct {
		p ProviderRecord
		m ProviderModel
	}
	var matches []candidate
	for _, p := range snap.providers {
		if !p.Enabled {
			continue
		}
		if provider != "" && !strings.EqualFold(p.ID, provider) {
			continue
		}
		for _, m := range p.Models {
			if !m.Enabled {
				continue
			}
			if m.Name == model {
				matches = append(matches, candidate{p: p, m: m})
			}
		}
	}
	if len(matches) == 0 {
		return ResolvedRoute{}, false
	}

	// pick best
	best := matches[0]
	for _, c := range matches[1:] {
		if c.p.IsDefault && !best.p.IsDefault {
			best = c
		}
	}
	return ResolvedRoute{
		Provider: best.p.ID,
		Route:    best.p.Route,
		Endpoint: best.p.BaseURL,
		APIKey:   best.p.APIKey,
		Model:    best.m.Name,
	}, true
}

// ModelMeta returns capability metadata for a model name using the same match
// rules as ResolveByModel. ok is false when the snapshot has no enabled match.
func (l *Loader) ModelMeta(modelName string) (ProviderModel, bool) {
	snap := l.snapshot()
	if snap == nil || len(snap.providers) == 0 {
		return ProviderModel{}, false
	}
	model := strings.TrimSpace(modelName)
	if model == "" {
		return ProviderModel{}, false
	}
	type candidate struct {
		p ProviderRecord
		m ProviderModel
	}
	var matches []candidate
	for _, p := range snap.providers {
		if !p.Enabled {
			continue
		}
		for _, m := range p.Models {
			if !m.Enabled {
				continue
			}
			if m.Name == model {
				matches = append(matches, candidate{p: p, m: m})
			}
		}
	}
	if len(matches) == 0 {
		return ProviderModel{}, false
	}
	best := matches[0]
	for _, c := range matches[1:] {
		if c.p.IsDefault && !best.p.IsDefault {
			best = c
		}
	}
	return best.m, true
}
