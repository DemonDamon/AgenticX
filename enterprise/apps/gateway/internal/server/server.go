package server

import (
	"bytes"
	"context"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"os"

	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/a2a"
	"github.com/agenticx/enterprise/gateway/internal/adaptor"
	"github.com/agenticx/enterprise/gateway/internal/alertdispatch"
	"github.com/agenticx/enterprise/gateway/internal/approval"
	"github.com/agenticx/enterprise/gateway/internal/audit"
	gatewayauth "github.com/agenticx/enterprise/gateway/internal/auth"
	"github.com/agenticx/enterprise/gateway/internal/authz"
	"github.com/agenticx/enterprise/gateway/internal/billing"
	"github.com/agenticx/enterprise/gateway/internal/cache"
	"github.com/agenticx/enterprise/gateway/internal/channel"
	"github.com/agenticx/enterprise/gateway/internal/config"
	"github.com/agenticx/enterprise/gateway/internal/configstatus"
	"github.com/agenticx/enterprise/gateway/internal/connectorstore"
	"github.com/agenticx/enterprise/gateway/internal/database"
	"github.com/agenticx/enterprise/gateway/internal/edge"
	"github.com/agenticx/enterprise/gateway/internal/gatewayinternal"
	"github.com/agenticx/enterprise/gateway/internal/gwerrors"
	"github.com/agenticx/enterprise/gateway/internal/identity"
	"github.com/agenticx/enterprise/gateway/internal/keypool"
	"github.com/agenticx/enterprise/gateway/internal/mcp"
	"github.com/agenticx/enterprise/gateway/internal/mcphost"
	"github.com/agenticx/enterprise/gateway/internal/metering"
	"github.com/agenticx/enterprise/gateway/internal/modelvisibility"
	"github.com/agenticx/enterprise/gateway/internal/moderation"
	"github.com/agenticx/enterprise/gateway/internal/observability"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/provider"
	"github.com/agenticx/enterprise/gateway/internal/quota"
	"github.com/agenticx/enterprise/gateway/internal/relay"
	"github.com/agenticx/enterprise/gateway/internal/residency"
	"github.com/agenticx/enterprise/gateway/internal/routing"
	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
	"github.com/agenticx/enterprise/gateway/internal/taskclass"
	"github.com/agenticx/enterprise/gateway/internal/virtualmodel"
	"github.com/agenticx/enterprise/gateway/internal/wasmhost"
	policyengine "github.com/agenticx/enterprise/policy-engine"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/blake2b"
)

type Server struct {
	trustedProxies        []netip.Prefix
	cfg                   config.Config
	logger                *slog.Logger
	provider              provider.ChatProvider
	decider               *routing.Decider
	policy                *policyengine.Engine
	policyMu              sync.RWMutex
	policyManifest        string
	policySnapshot        string
	policySnapshotMod     time.Time
	policyOverride        string
	policyOverrideMod     time.Time
	audit                 audit.EventWriter
	metering              metering.Sink
	traceReporter         *metering.TraceReporter
	adminLoader           *runtimeconfig.Loader
	virtualLoader         *virtualmodel.Loader
	virtualSticky         virtualmodel.StickyStore
	taskClassifier        taskclass.Classifier
	classifyCalls         int
	ruleClassifications   map[string]string
	quotaTracker          *quota.Tracker
	alertDispatcher       *alertdispatch.Dispatcher
	moderation            *moderation.Service
	policySnapBodyHash    string
	policyRemoteCheckedAt time.Time
	policySnapshotStatus  policySnapshotRuntimeStatus
	channelRegistry       *channel.Registry
	channelPicker         *channel.Picker
	channelStats          *channel.StatsStore
	channelAffinity       *channel.AffinityStore
	adaptorFactory        *adaptor.Factory
	keyPool               *keypool.Pool
	relayExecutor         *relay.Executor
	billingService        *billing.Service
	patVerifier           *gatewayauth.PATVerifier
	consumerResolver      *ConsumerResolver
	agentKeys             *identity.KeySet
	agentLookup           identity.Lookup
	agentTokenPAT         func(context.Context, string) (gatewayauth.PATIdentity, error)
	externalIssuers       *identity.ExternalTrust
	externalLoader        *identity.ExternalLoader
	sessionGrants         *gatewayauth.SessionGrantStore
	sessionRevocations    *gatewayauth.SessionRevocationStore
	authzEpochs           *gatewayauth.AuthzEpochStore
	compliance            *residency.ComplianceStore
	cacheService          *cache.Service
	pricing               *metering.PricingTable
	pricingLoader         *metering.PricingLoader
	metrics               *observability.Registry
	database              *database.Handle
	redisStore            *cache.RedisStore
	mcpHost               *mcphost.Host
	edgeManager           *edge.Manager
	directory             *mcphost.Directory
	mcpStreamable         mcphost.StreamableHTTPTransport
	mcpSSE                *mcphost.SSETransport
	mcpRegistry           *mcp.Registry
	mcpLoader             *mcp.Loader
	mcpProxy              *mcp.Handler
	maRuntimePicker       MARuntimePicker
	connectorStore        *connectorstore.Store
	wasmManager           *wasmhost.Manager
	errorStore            *gwerrors.Store
	channelProber         *channel.Prober
	configStatus          *configstatus.Registry
	startedAt             time.Time
	usageLogPath          string
	accessLoader          *authz.Loader
	visibilityLoader      *modelvisibility.Loader
	accessKeys            func(context.Context, requestIdentity) ([]string, error)
	a2aRegistry           a2a.Registry
	a2aStore              *a2a.FileStore
	taskCallsMu           sync.Mutex
	taskLastCall          map[string]string
}

var _ configstatus.Metrics = (*observability.Registry)(nil)

var (
	publicKeyOnce sync.Once
	publicKey     *rsa.PublicKey
	publicKeyErr  error
)

func New(cfg config.Config, logger *slog.Logger) (*Server, error) {
	trustedProxies, err := parseTrustedProxies(cfg.TrustedProxyCIDRs)
	if err != nil {
		return nil, fmt.Errorf("configure trusted proxies: %w", err)
	}
	// metering：开发态可选数据库，未配 DATABASE_URL 时降级到本地 jsonl，
	// 让前台 token chip 与 admin 看用量都能继续工作而不必启数据库。
	dbURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	var dbHandle *database.Handle
	if dbURL != "" {
		handle, err := database.OpenFromEnv()
		if err != nil {
			logger.Warn("database unavailable", "error", err)
		} else {
			dbHandle = handle
		}
	}

	var sink metering.Sink
	usageLogPath := strings.TrimSpace(os.Getenv("GATEWAY_USAGE_LOG"))
	if usageLogPath == "" {
		usageLogPath = "./.runtime/usage.jsonl"
	}
	if dbHandle != nil {
		reporter, err := metering.NewReporter(dbHandle, logger)
		if err != nil {
			logger.Warn("metering reporter unavailable, fallback to file sink", "error", err, "path", usageLogPath)
			fileSink, fileErr := metering.NewFileSink(usageLogPath, logger)
			if fileErr != nil {
				return nil, fmt.Errorf("init metering fallback file sink: %w", fileErr)
			}
			sink = fileSink
		} else {
			sink = reporter
		}
	} else {
		fileSink, err := metering.NewFileSink(usageLogPath, logger)
		if err != nil {
			return nil, fmt.Errorf("init metering file sink: %w", err)
		}
		sink = fileSink
		logger.Info("metering using file sink", "path", usageLogPath)
	}

	var traceReporter *metering.TraceReporter
	if dbHandle != nil {
		if reporter, err := metering.NewTraceReporter(dbHandle, logger); err != nil {
			logger.Warn("trace reporter unavailable", "error", err)
		} else {
			traceReporter = reporter
		}
	}

	metrics := observability.NewRegistryFromEnv()
	cfgStatus := configstatus.NewRegistry(metrics)
	startedAt := time.Now().UTC()

	adminLoader := runtimeconfig.New(logger)
	adminLoader.SetConfigStatus(cfgStatus)
	adminLoader.Start(context.Background())
	virtualLoader := virtualmodel.New(logger)
	virtualLoader.Start(context.Background())
	accessLoader := authz.NewLoader(logger)
	accessLoader.SetConfigStatus(cfgStatus)
	accessLoader.Start(context.Background())
	visibilityLoader := modelvisibility.NewLoader(logger)
	visibilityLoader.SetConfigStatus(cfgStatus)
	visibilityLoader.Start(context.Background())
	externalLoader := identity.NewExternalLoader(logger, cfgStatus)
	externalLoader.Start(context.Background())

	quotaCfgPath := strings.TrimSpace(os.Getenv("GATEWAY_QUOTA_CONFIG_FILE"))
	if quotaCfgPath == "" {
		quotaCfgPath = quota.DefaultConfigPath()
	}
	quotaUsagePath := strings.TrimSpace(os.Getenv("GATEWAY_QUOTA_USAGE_FILE"))
	if quotaUsagePath == "" {
		quotaUsagePath = quota.DefaultUsagePath()
	}
	policyOverridePath := strings.TrimSpace(os.Getenv("GATEWAY_POLICY_OVERRIDE_FILE"))
	if policyOverridePath == "" {
		policyOverridePath = filepath.Join(filepath.Dir(quotaCfgPath), "policy-overrides.json")
	}
	policySnapshotPath := strings.TrimSpace(os.Getenv("GATEWAY_REMOTE_POLICY_SNAPSHOT_URL"))
	if policySnapshotPath == "" {
		policySnapshotPath = strings.TrimSpace(os.Getenv("GATEWAY_POLICY_SNAPSHOT_FILE"))
		if policySnapshotPath == "" {
			policySnapshotPath = filepath.Join(filepath.Dir(quotaCfgPath), "policy-snapshot.json")
		}
	}

	engine, snapshotModTime, snapBodyHash, overrideModTime, snapshotStatus, err := buildPolicyEngine(cfg.PolicyManifest, policySnapshotPath, policyOverridePath)
	if err != nil {
		cfgStatus.ReportFailure(configstatus.DomainPolicy, policySnapshotPath, err)
		return nil, err
	}
	cfgStatus.ReportSuccess(configstatus.DomainPolicy, policySnapshotPath, snapBodyHash, policyPublishVersion(snapshotStatus))

	fileWriter := audit.NewFileWriter(cfg.AuditDir)
	var auditWriter audit.EventWriter = fileWriter
	var patVerifier *gatewayauth.PATVerifier
	if dbHandle != nil {
		patVerifier = gatewayauth.NewPATVerifier(dbHandle)
		auditWriter = audit.NewDualWriter(fileWriter, audit.NewPgWriter(dbHandle), cfg.AuditDir, logger)
		days := audit.BackfillDaysFromEnv()
		realHandle := dbHandle
		realDays := days
		realDir := cfg.AuditDir
		go func() {
			if err := audit.RunBackfill(context.Background(), realHandle, realDir, realDays, logger); err != nil {
				logger.Warn("audit backfill failed", "error", err)
			}
		}()
	} else if dbURL != "" {
		logger.Warn("audit database unavailable, using file-only audit")
	}

	srv := &Server{
		trustedProxies:    trustedProxies,
		cfg:               cfg,
		logger:            logger,
		provider:          provider.NewOpenAICompatibleProvider(),
		decider:           routing.NewDeciderWithAdmin(cfg, adminLoader),
		policy:            engine,
		policyManifest:    cfg.PolicyManifest,
		policySnapshot:    policySnapshotPath,
		policySnapshotMod: snapshotModTime,
		policyOverride:    policyOverridePath,
		policyOverrideMod: overrideModTime,

		policySnapBodyHash:   snapBodyHash,
		policySnapshotStatus: snapshotStatus,
		audit:                auditWriter,
		metering:             sink,
		traceReporter:        traceReporter,
		adminLoader:          adminLoader,
		virtualLoader:        virtualLoader,
		virtualSticky:        virtualmodel.NewStickyStoreFromEnv(),
		taskClassifier:       taskclass.NewFromEnv(),
		ruleClassifications:  loadRuleClassifications(policySnapshotPath),
		usageLogPath:         usageLogPath,
		quotaTracker:         quota.NewTracker(quotaCfgPath, quotaUsagePath, dbHandle),
		maRuntimePicker:      newMARuntimePickerFromEnv(),
		patVerifier:          patVerifier,
		consumerResolver:     NewConsumerResolverFromDB(dbHandle, ServicePATIDsFromEnv(), ConsumerModeFromEnv()),
		agentKeys:            loadAgentTokenKeys(logger),
		agentLookup:          identity.NewDBLookup(dbHandle),
		externalIssuers:      externalLoader.Trust(),
		externalLoader:       externalLoader,
		sessionGrants:        gatewayauth.NewSessionGrantStore(dbHandle),
		sessionRevocations:   gatewayauth.NewSessionRevocationStore(),
		authzEpochs:          gatewayauth.NewAuthzEpochStore(),
		compliance:           residency.NewComplianceStore(dbHandle),
		cacheService:         nil,
		pricingLoader:        initPricingLoader(logger),
		metrics:              metrics,
		database:             dbHandle,
		configStatus:         cfgStatus,
		startedAt:            startedAt,
		accessLoader:         accessLoader,
		visibilityLoader:     visibilityLoader,
	}
	cacheSvc, redisStore := initCacheService(logger)
	srv.cacheService = cacheSvc
	srv.redisStore = redisStore
	srv.directory = mcphost.NewDirectory(dbHandle, mcphost.NewEntitlementChecker(dbHandle, logger))
	srv.initMCPHost()
	srv.edgeManager = edge.NewManager(dbHandle)
	if srv.mcpHost != nil {
		srv.mcpHost.SetAccessGuard(srv.mcpAccessGuard)
		srv.mcpHost.SetEdgeManager(srv.edgeManager)
		srv.mcpHost.SetApprovalStore(approval.NewSQLStore(dbHandle))
	}
	srv.initMCPProxy()
	srv.initChannelRelay()
	alertCfgLoader := alertdispatch.NewConfigLoader(logger)
	srv.alertDispatcher = alertdispatch.NewDispatcher(alertCfgLoader, auditWriter, logger)
	srv.alertDispatcher.Start(nil)
	alertdispatch.StartChainCheck(nil, cfg.AuditDir, srv.alertDispatcher, logger, 0)
	headInterval := 5 * time.Minute
	if raw := strings.TrimSpace(os.Getenv("GATEWAY_AUDIT_CHAIN_HEAD_INTERVAL_SEC")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			headInterval = time.Duration(n) * time.Second
		}
	}
	audit.StartChainHeadWriter(nil, cfg.AuditDir, strings.TrimSpace(os.Getenv("GATEWAY_AUDIT_CHAIN_KEY_FILE")), strings.TrimSpace(os.Getenv("GATEWAY_AUDIT_CHAIN_KEY_ID")), strings.TrimSpace(os.Getenv("GATEWAY_AUDIT_CHAIN_HEAD_DIR")), headInterval, logger)
	// SP3 compliance-moderation：第三方内容安全 provider 适配层（未配置租户 = 现状等价）。
	moderationCfgLoader := moderation.NewConfigLoader(logger)
	srv.moderation = moderation.NewService(moderationCfgLoader, logger)
	moderationCfgLoader.Start(nil)
	if dbHandle != nil {
		srv.connectorStore = connectorstore.New(dbHandle, logger)
		if budgetReporter, err := quota.NewBudgetAlertReporter(dbHandle, logger); err != nil {
			logger.Warn("budget alert reporter unavailable", "error", err)
		} else {
			reporter := budgetReporter
			srv.quotaTracker.SetBudgetAlertSink(func(rec quota.BudgetAlertRecord) {
				reporter.Emit(rec)
				srv.dispatchBudgetAlert(rec)
			})
		}
	}
	srv.errorStore = gwerrors.NewStore()
	srv.channelProber = channel.NewProber()
	srv.initWasmHost()
	observability.InitPyroscopeFromEnv()
	configstatus.StartHeartbeat(context.Background(), cfgStatus, startedAt, logger)
	return srv, nil
}

func sha256Hex(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func snapshotManifestsFromRaw(raw []byte, mod time.Time) ([]policyengine.RulePackManifest, time.Time, policySnapshotRuntimeStatus, error) {
	var parsed policySnapshotStoreFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, mod, policySnapshotRuntimeStatus{}, fmt.Errorf("parse policy snapshot file: %w", err)
	}
	status := policySnapshotRuntimeStatus{
		UpdatedAt: parsed.UpdatedAt,
		Tenants:   make(map[string]policySnapshotTenantStatus, len(parsed.Tenants)),
	}
	if len(parsed.Tenants) == 0 {
		return nil, mod, status, nil
	}
	manifests := make([]policyengine.RulePackManifest, 0)
	for tenantID, tenantSnapshot := range parsed.Tenants {
		status.Tenants[tenantID] = policySnapshotTenantStatus{
			TenantID:    tenantID,
			Version:     tenantSnapshot.Version,
			PublishID:   tenantSnapshot.PublishID,
			PublishedAt: tenantSnapshot.PublishedAt,
		}
		for _, pack := range tenantSnapshot.Packs {
			manifest := policyengine.RulePackManifest{
				Name:      pack.Code,
				Version:   fmt.Sprintf("%d", tenantSnapshot.Version),
				Type:      "snapshot-pack",
				AppliesTo: pack.AppliesTo,
				Rules:     make([]policyengine.Rule, 0, len(pack.Rules)),
			}
			for _, rule := range pack.Rules {
				normalizedID := strings.TrimSpace(rule.Code)
				if normalizedID == "" {
					normalizedID = strings.TrimSpace(rule.ID)
				}
				if normalizedID == "" {
					normalizedID = makeID("policy_rule")
				}
				nextRule := policyengine.Rule{
					ID:        normalizedID,
					TenantID:  tenantID,
					Kind:      rule.Kind,
					Action:    rule.Action,
					Severity:  rule.Severity,
					Message:   rule.Message,
					AppliesTo: rule.AppliesTo,
				}
				// SP3 合规类别：console 侧规则把 category 存在 payload 数据通道里，
				// 这里提升为引擎一等字段，随 HitEvent 回显到 90001/90002 与审计链。
				if value, ok := rule.Payload["category"].(string); ok {
					nextRule.Category = strings.TrimSpace(value)
				}
				switch rule.Kind {
				case policyengine.RuleKindKeyword:
					if values, ok := rule.Payload["keywords"].([]any); ok {
						for _, value := range values {
							if text, ok := value.(string); ok && strings.TrimSpace(text) != "" {
								nextRule.Keywords = append(nextRule.Keywords, text)
							}
						}
					}
				case policyengine.RuleKindRegex:
					if value, ok := rule.Payload["pattern"].(string); ok {
						nextRule.Pattern = value
					}
				case policyengine.RuleKindPII:
					if value, ok := rule.Payload["piiType"].(string); ok {
						nextRule.PIIType = value
					}
				case policyengine.RuleKindField:
					if value, ok := rule.Payload["jsonPath"].(string); ok {
						nextRule.JSONPath = value
					}
					if value, ok := rule.Payload["target"].(string); ok {
						nextRule.FieldTarget = value
					}
					if value, ok := rule.Payload["fieldAction"].(string); ok {
						nextRule.FieldAction = value
					}
				}
				manifest.Rules = append(manifest.Rules, nextRule)
			}
			manifests = append(manifests, manifest)
		}
	}
	return manifests, mod, status, nil
}

type policyOverrideFile struct {
	DisabledPacks []string `json:"disabledPacks"`
}

type policySnapshotStoreFile struct {
	UpdatedAt string                          `json:"updatedAt"`
	Tenants   map[string]tenantPolicySnapshot `json:"tenants"`
}

type tenantPolicySnapshot struct {
	Version     int                `json:"version"`
	PublishID   string             `json:"publishId"`
	PublishedAt string             `json:"publishedAt"`
	Packs       []snapshotPackItem `json:"packs"`
}

type policySnapshotTenantStatus struct {
	TenantID    string `json:"tenantId"`
	Version     int    `json:"version"`
	PublishID   string `json:"publishId"`
	PublishedAt string `json:"publishedAt"`
}

type policySnapshotRuntimeStatus struct {
	UpdatedAt string                                `json:"updatedAt"`
	Tenants   map[string]policySnapshotTenantStatus `json:"tenants"`
}

type snapshotPackItem struct {
	Code      string                  `json:"code"`
	Name      string                  `json:"name"`
	Type      string                  `json:"type"`
	Source    string                  `json:"source"`
	AppliesTo *policyengine.AppliesTo `json:"appliesTo"`
	Rules     []snapshotRuleItem      `json:"rules"`
}

type snapshotRuleItem struct {
	ID        string                  `json:"id"`
	Code      string                  `json:"code"`
	Kind      policyengine.RuleKind   `json:"kind"`
	Action    policyengine.Action     `json:"action"`
	Severity  string                  `json:"severity"`
	Message   string                  `json:"message"`
	Payload   map[string]any          `json:"payload"`
	AppliesTo *policyengine.AppliesTo `json:"appliesTo"`
}

func buildPolicyEngine(manifestGlob, snapshotPath, overridePath string) (*policyengine.Engine, time.Time, string, time.Time, policySnapshotRuntimeStatus, error) {
	manifests, snapshotMod, snapHash, snapshotStatus, err := loadPolicySnapshot(snapshotPath)
	if err != nil {
		return nil, time.Time{}, "", time.Time{}, policySnapshotRuntimeStatus{}, err
	}
	// A published tenant snapshot is authoritative even when it intentionally
	// contains zero packs/rules. Falling back to bundled manifests here would
	// resurrect policies that an administrator just disabled.
	if len(manifests) > 0 || len(snapshotStatus.Tenants) > 0 {
		engine, buildErr := policyengine.NewEngine(manifests)
		if buildErr != nil {
			return nil, time.Time{}, "", time.Time{}, policySnapshotRuntimeStatus{}, fmt.Errorf("build snapshot policy engine: %w", buildErr)
		}
		return engine, snapshotMod, snapHash, time.Time{}, snapshotStatus, nil
	}

	disabled, modTime, err := readDisabledPolicyPacks(overridePath)
	if err != nil {
		return nil, time.Time{}, "", time.Time{}, policySnapshotRuntimeStatus{}, err
	}
	manifestsGlob, err := policyengine.LoadRulePacksWithDisabled(manifestGlob, disabled)
	if err != nil {
		return nil, time.Time{}, "", time.Time{}, policySnapshotRuntimeStatus{}, fmt.Errorf("load policy manifests: %w", err)
	}
	engine, err := policyengine.NewEngine(manifestsGlob)
	if err != nil {
		return nil, time.Time{}, "", time.Time{}, policySnapshotRuntimeStatus{}, fmt.Errorf("build policy engine: %w", err)
	}
	return engine, time.Time{}, snapHash, modTime, snapshotStatus, nil
}

func loadPolicySnapshot(snapshotPath string) ([]policyengine.RulePackManifest, time.Time, string, policySnapshotRuntimeStatus, error) {
	path := strings.TrimSpace(snapshotPath)
	if path == "" {
		return nil, time.Time{}, "", policySnapshotRuntimeStatus{}, nil
	}
	if gatewayinternal.IsHTTPURL(path) {
		raw, code, err := gatewayinternal.HTTPGet(path)
		if err != nil {
			return nil, time.Time{}, "", policySnapshotRuntimeStatus{}, err
		}
		if code == http.StatusNotFound {
			return nil, time.Time{}, "", policySnapshotRuntimeStatus{}, nil
		}
		if code < 200 || code >= 300 {
			return nil, time.Time{}, "", policySnapshotRuntimeStatus{}, fmt.Errorf("policy snapshot fetch returned http %d", code)
		}
		mod := time.Now().UTC()
		manifests, _, status, err := snapshotManifestsFromRaw(raw, mod)
		if err != nil {
			return nil, mod, "", policySnapshotRuntimeStatus{}, err
		}
		return manifests, mod, sha256Hex(raw), status, nil
	}

	info, statErr := os.Stat(path)
	if statErr != nil {
		if os.IsNotExist(statErr) {
			return nil, time.Time{}, "", policySnapshotRuntimeStatus{}, nil
		}
		return nil, time.Time{}, "", policySnapshotRuntimeStatus{}, fmt.Errorf("stat policy snapshot file: %w", statErr)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, time.Time{}, "", policySnapshotRuntimeStatus{}, fmt.Errorf("read policy snapshot file: %w", err)
	}
	mod := info.ModTime()
	manifests, mod, status, err := snapshotManifestsFromRaw(raw, mod)
	if err != nil {
		return nil, mod, "", policySnapshotRuntimeStatus{}, err
	}
	return manifests, mod, sha256Hex(raw), status, nil
}

func readDisabledPolicyPacks(path string) (map[string]bool, time.Time, error) {
	disabled := map[string]bool{}
	if strings.TrimSpace(path) == "" {
		return disabled, time.Time{}, nil
	}
	info, statErr := os.Stat(path)
	if statErr != nil {
		if os.IsNotExist(statErr) {
			return disabled, time.Time{}, nil
		}
		return nil, time.Time{}, fmt.Errorf("stat policy override file: %w", statErr)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("read policy override file: %w", err)
	}
	var parsed policyOverrideFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, time.Time{}, fmt.Errorf("parse policy override file: %w", err)
	}
	for _, name := range parsed.DisabledPacks {
		clean := strings.TrimSpace(name)
		if clean != "" {
			disabled[clean] = true
		}
	}
	return disabled, info.ModTime(), nil
}

func makeEvalContext(identity requestIdentity, stage string) policyengine.EvalContext {
	roleCodes := identity.RoleCodes
	if len(roleCodes) == 0 {
		roleCodes = []string{roleFromScopes(identity.Scopes)}
	}
	deptIDs := identity.DepartmentIDs
	if len(deptIDs) == 0 && strings.TrimSpace(identity.DepartmentID) != "" {
		deptIDs = []string{identity.DepartmentID}
	}
	if len(deptIDs) == 0 {
		deptIDs = []string{"*"}
	}
	clientType := strings.TrimSpace(identity.ClientType)
	if clientType == "" {
		clientType = "web-portal"
	}
	return policyengine.EvalContext{
		PublicRetrieval: identity.PublicRetrieval,
		TenantID:        identity.TenantID,
		DeptIDs:         deptIDs,
		RoleCodes:       roleCodes,
		UserID:          identity.UserID,
		ClientType:      clientType,
		Stage:           stage,
	}
}

func (s *Server) evaluatePolicy(text string, ctx policyengine.EvalContext) policyengine.EvaluateResult {
	s.reloadPolicyIfNeeded()
	s.policyMu.RLock()
	engine := s.policy
	s.policyMu.RUnlock()
	return engine.EvaluateWithContext(text, ctx)
}

// policyRemoteReloadInterval controls how often GATEWAY_REMOTE_POLICY_SNAPSHOT_URL is
// re-fetched. Stream chunks call evaluatePolicy per token; without throttling, each
// chunk pays a full HTTP round-trip to admin-console (~100–300ms locally) and the UI
// appears stuck on "Thinking" / dribbles tokens. Channel registry already polls at 5s.
func policyRemoteReloadInterval() time.Duration {
	raw := strings.TrimSpace(os.Getenv("GATEWAY_POLICY_REMOTE_RELOAD_INTERVAL"))
	if raw == "" {
		return 5 * time.Second
	}
	if raw == "0" {
		return 0
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d < 0 {
		return 5 * time.Second
	}
	return d
}

func (s *Server) shouldFetchRemotePolicy(now time.Time) bool {
	interval := policyRemoteReloadInterval()
	if interval <= 0 {
		return true
	}
	s.policyMu.RLock()
	checkedAt := s.policyRemoteCheckedAt
	s.policyMu.RUnlock()
	if checkedAt.IsZero() {
		return true
	}
	return now.Sub(checkedAt) >= interval
}

func (s *Server) markRemotePolicyChecked(now time.Time) {
	s.policyMu.Lock()
	s.policyRemoteCheckedAt = now
	s.policyMu.Unlock()
}

func (s *Server) reloadPolicyIfNeeded() {
	if strings.TrimSpace(s.policyOverride) == "" && strings.TrimSpace(s.policySnapshot) == "" {
		return
	}

	var nextOverrideMod time.Time
	if ov := strings.TrimSpace(s.policyOverride); ov != "" {
		info, err := os.Stat(ov)
		if err != nil {
			if !os.IsNotExist(err) {
				s.logger.Warn("policy override stat failed", "path", ov, "error", err)
				s.reportPolicyFailure(err)
				return
			}
		} else {
			nextOverrideMod = info.ModTime()
		}
	}

	snap := strings.TrimSpace(s.policySnapshot)
	snapChanged := false
	if snap != "" {
		if gatewayinternal.IsHTTPURL(snap) {
			now := time.Now()
			if !s.shouldFetchRemotePolicy(now) {
				// Keep serving the in-memory engine; still allow override-file mtime below.
			} else {
				raw, code, err := gatewayinternal.HTTPGet(snap)
				s.markRemotePolicyChecked(now)
				if err != nil {
					s.logger.Warn("policy snapshot fetch failed", "url", snap, "error", err)
					s.reportPolicyFailure(err)
					return
				}
				var sum string
				switch {
				case code == http.StatusNotFound:
					s.policyMu.RLock()
					published := len(s.policySnapshotStatus.Tenants) > 0
					s.policyMu.RUnlock()
					if published {
						if s.logger != nil {
							s.logger.Warn("policy snapshot remote 404, keeping last known good", "url", snap)
						}
						s.reportPolicyFailure(configstatus.ErrRemote404Keep)
						return
					}
					sum = ""
				case code >= 200 && code < 300:
					sum = sha256Hex(raw)
				default:
					s.logger.Warn("policy snapshot bad status", "url", snap, "code", code)
					s.reportPolicyFailure(fmt.Errorf("policy snapshot bad status: http %d", code))
					return
				}
				s.policyMu.RLock()
				snapChanged = sum != s.policySnapBodyHash
				s.policyMu.RUnlock()
			}
		} else {
			info, err := os.Stat(snap)
			if err != nil {
				if !os.IsNotExist(err) {
					s.logger.Warn("policy snapshot stat failed", "path", snap, "error", err)
					s.reportPolicyFailure(err)
					return
				}
			} else {
				nextMod := info.ModTime()
				s.policyMu.RLock()
				snapChanged = !nextMod.Equal(s.policySnapshotMod)
				s.policyMu.RUnlock()
			}
		}
	}

	overrideChanged := false
	s.policyMu.RLock()
	curOverrideMod := s.policyOverrideMod
	s.policyMu.RUnlock()
	if !nextOverrideMod.Equal(curOverrideMod) {
		overrideChanged = true
	}

	if !snapChanged && !overrideChanged {
		return
	}

	engine, snapshotMod, snapHash, overrideMod, snapshotStatus, buildErr := buildPolicyEngine(s.policyManifest, s.policySnapshot, s.policyOverride)
	if buildErr != nil {
		s.logger.Warn("policy reload failed", "snapshot", s.policySnapshot, "override", s.policyOverride, "error", buildErr)
		s.reportPolicyFailure(buildErr)
		return
	}
	s.policyMu.Lock()
	s.policy = engine
	s.ruleClassifications = loadRuleClassifications(s.policySnapshot)
	s.policySnapshotMod = snapshotMod
	s.policyOverrideMod = overrideMod
	s.policySnapBodyHash = snapHash
	s.policySnapshotStatus = snapshotStatus
	s.policyMu.Unlock()
	s.reportPolicySuccess(snapHash, snapshotStatus)
	s.logger.Info("policy engine reloaded", "snapshot", s.policySnapshot, "override_file", s.policyOverride)
}

func policyPublishVersion(status policySnapshotRuntimeStatus) string {
	if len(status.Tenants) == 0 {
		return ""
	}
	ids := make([]string, 0, len(status.Tenants))
	for id := range status.Tenants {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	parts := make([]string, 0, len(ids))
	for _, id := range ids {
		parts = append(parts, status.Tenants[id].PublishID)
	}
	return strings.Join(parts, ",")
}

func (s *Server) reportPolicySuccess(hash string, status policySnapshotRuntimeStatus) {
	if s == nil || s.configStatus == nil {
		return
	}
	s.configStatus.ReportSuccess(configstatus.DomainPolicy, s.policySnapshot, hash, policyPublishVersion(status))
}

func (s *Server) reportPolicyFailure(err error) {
	if s == nil || s.configStatus == nil || err == nil {
		return
	}
	s.configStatus.ReportFailure(configstatus.DomainPolicy, s.policySnapshot, err)
}

func (s *Server) Router() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(trustedProxyRealIP(s.trustedProxies))
	r.Use(middleware.Recoverer)
	r.Use(requestTimeout(requestTimeoutFromEnv(s.logger)))
	r.Use(observability.NewPhaseSamplerFromEnv(s.logger, s.metrics).HTTPMiddleware())
	if s.metrics != nil && s.metrics.Enabled() {
		r.Use(s.metrics.HTTPMiddleware())
	}

	r.Get("/healthz", s.handleHealth)
	r.Get("/readyz", s.handleReady)
	if s.metrics != nil && s.metrics.Enabled() {
		r.Handle("/metrics", s.metrics.Handler())
	}
	r.Get("/internal/channel-stats", s.handleChannelStats)
	r.Get("/internal/policy-status", s.handleInternalPolicyStatus)
	r.Get("/internal/config-status", s.handleInternalConfigStatus)
	r.Get("/internal/keypool-stats", s.handleKeypoolStats)
	r.Post("/internal/keypool/reset", s.handleKeypoolReset)
	r.Post("/internal/quota/reset", s.handleQuotaReset)
	r.Post("/internal/cache/reload", s.handleCacheConfigReload)
	r.Post("/internal/cache/evict", s.handleCacheEvict)
	r.Get("/internal/plugins", s.handleInternalPluginsList)
	r.Post("/internal/plugins/reload", s.handleInternalPluginsReload)
	r.Post("/internal/plugins/upload", s.handleInternalPluginsUpload)
	r.Get("/internal/errors", s.handleInternalErrors)
	r.Get("/internal/perf", s.handleInternalPerf)
	r.Get("/internal/directory/search", s.handleInternalDirectorySearch)
	r.Get("/internal/directory/detail", s.handleInternalDirectoryDetail)
	r.Post("/internal/channels/{id}/probe", s.handleInternalChannelProbe)
	r.Post("/internal/security/incident-action", s.handleInternalIncidentAction)
	r.Post("/internal/agent-token", s.handleAgentTokenExchange)
	r.Get("/v1/models", s.handleListModels)
	r.Get("/v1/usage", s.handleUsage)
	r.Post("/v1/chat/completions", s.handleChatCompletions)
	r.Post("/v1/embeddings", s.handleEmbeddings)
	r.Post("/v1/desktop/action-audit", s.handleDesktopActionAudit)
	if claudeInboundEnabled() {
		r.Post("/v1/messages", s.handleClaudeMessages)
	}
	if geminiInboundEnabled() {
		r.Post("/v1beta/models/{model}:generateContent", func(w http.ResponseWriter, r *http.Request) {
			s.handleGeminiGenerate(w, r, chi.URLParam(r, "model"), false)
		})
		r.Post("/v1beta/models/{model}:streamGenerateContent", func(w http.ResponseWriter, r *http.Request) {
			s.handleGeminiGenerate(w, r, chi.URLParam(r, "model"), true)
		})
	}
	if responsesInboundEnabled() {
		r.Post("/v1/responses", s.handleResponses)
	}
	s.registerMCPRoutes(r)
	s.registerEdgeRoutes(r)
	s.registerMCPProxyRoutes(r)
	s.registerConnectorRoutes(r)
	s.registerMAProxyRoutes(r)
	s.registerA2ARoutes(r)

	return r
}

func (s *Server) handleChatCompletions(w http.ResponseWriter, r *http.Request) {
	startedAt := time.Now()
	identity, err := s.identityFromRequest(r)
	if err == nil {
		identity, err = s.applyConsumerAttribution(r.Context(), identity)
	}
	if err != nil {
		msg := err.Error()
		if writeConsumerAttributionError(w, err) {
			return
		}
		if strings.Contains(msg, "auth:pat") {
			writeAPIError(w, openai.Unauthorized(msg))
		} else {
			writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		}
		return
	}
	s.ensureTaskID(&identity)
	if !s.hasEffectiveScope(r, identity, "workspace:chat") {
		writeAPIError(w, openai.Forbidden("missing workspace:chat scope"))
		return
	}
	if identity.AuthViaPAT && identity.APITokenID > 0 && s.patVerifier != nil {
		s.patVerifier.NoteUsed(identity.APITokenID)
	}

	var req openai.ChatCompletionRequest
	rawBody, err := io.ReadAll(r.Body)
	if err != nil {
		writeAPIError(w, openai.BadRequest("invalid request body"))
		return
	}
	if err := json.Unmarshal(rawBody, &req); err != nil {
		writeAPIError(w, openai.BadRequest("invalid request body"))
		return
	}
	if strings.TrimSpace(req.Model) == "" {
		writeAPIError(w, openai.BadRequest("model is required"))
		return
	}
	if !s.enforceModelAccess(w, identity, req.Model) {
		return
	}
	if !s.enforceAccessRules(w, r, identity, "model", req.Model) {
		return
	}
	if len(req.Messages) == 0 {
		writeAPIError(w, openai.BadRequest("messages is required"))
		return
	}

	decision := s.decider.Decide(r, req.Model)
	s.logger.Info("gateway routing decision",
		"model", req.Model,
		"route", decision.Route,
		"provider", decision.Provider,
		"endpoint", decision.Endpoint,
	)

	cbResult, crossOk := s.enforceCrossBorder(w, r, identity, decision, startedAt, joinMessages(req.Messages))
	if !crossOk {
		return
	}

	pluginCtx := s.newPluginHookContext(identity, r, pluginRouteFromRequest(r))
	if s.runWasmRequestHooks(w, pluginCtx, rawBody) {
		_ = s.writeAuditEvent(s.attachTask(identity, audit.Event{
			ID:               makeID("audit"),
			TenantID:         identity.TenantID,
			EventTime:        time.Now().UTC().Format(time.RFC3339),
			EventType:        "policy_hit",
			UserID:           identity.UserID,
			UserEmail:        identity.UserEmail,
			DepartmentID:     identity.DepartmentID,
			SessionID:        identity.SessionID,
			TraceID:          identity.TraceID,
			DeploymentID:     identity.DeploymentID,
			AgentID:          identity.BillingAgentID,
			ExecutionAgentID: identity.ExecutionAgentID,
			BusinessUserID:   identity.BusinessUserID,
			APITokenID:       identity.APITokenID,
			ClientType:       "web-portal",
			ClientIP:         r.RemoteAddr,
			Model:            req.Model,
			Route:            decision.Route,
			Digest:           &audit.Digest{PromptHash: hashText(joinMessages(req.Messages))},
			LatencyMS:        time.Since(startedAt).Milliseconds(),
			PluginsInvoked:   append([]string(nil), pluginCtx.Invoked...),
		}))
		return
	}

	requestedModel := req.Model
	latestUserText := latestUserMessageContent(req.Messages)
	reqPolicy := s.evaluateChatRequestPolicy(r, rawBody, &req, &identity)
	if reqPolicy.Blocked {
		s.logger.Warn("policy blocked request", "model", req.Model, "hits", len(reqPolicy.Hits))
		if err := s.writeAuditEvent(s.attachTask(identity, audit.Event{
			ID:               makeID("audit"),
			TenantID:         identity.TenantID,
			EventTime:        time.Now().UTC().Format(time.RFC3339),
			EventType:        "policy_hit",
			UserID:           identity.UserID,
			UserEmail:        identity.UserEmail,
			DepartmentID:     identity.DepartmentID,
			SessionID:        identity.SessionID,
			TraceID:          identity.TraceID,
			DeploymentID:     identity.DeploymentID,
			AgentID:          identity.BillingAgentID,
			ExecutionAgentID: identity.ExecutionAgentID,
			BusinessUserID:   identity.BusinessUserID,
			APITokenID:       identity.APITokenID,
			ClientType:       "web-portal",
			ClientIP:         r.RemoteAddr,
			Model:            req.Model,
			Provider:         decision.Provider,
			Route:            decision.Route,
			Digest: &audit.Digest{
				PromptHash: hashText(joinMessages(req.Messages)),
			},
			PoliciesHit:  toAuditPolicyHits(reqPolicy.Hits),
			LatencyMS:    time.Since(startedAt).Milliseconds(),
			InputTokens:  estimateTextTokens(joinMessages(req.Messages)),
			OutputTokens: 0,
			TotalTokens:  estimateTextTokens(joinMessages(req.Messages)),
		})); err != nil {
			writeAPIError(w, openai.Internal("audit write failed"))
			return
		}
		s.dispatchPolicyAlert(identity, "请求侧拦截", req.Model, reqPolicy.Hits)
		writePolicyError(w, "90001", "请求触发合规拦截", reqPolicy.Hits)
		return
	}
	if err := s.writePublicRetrievalWarnings(r, identity, decision, req.Model, "request", latestUserText, reqPolicy.Hits, startedAt); err != nil {
		writeAPIError(w, openai.Internal("audit write failed"))
		return
	}
	if reqPolicy.RedactedText != latestUserText {
		req.Messages = replaceLastUserMessageContent(req.Messages, reqPolicy.RedactedText)
	}
	// SP3 compliance-moderation：本地规则通过后再外呼第三方内容安全 provider。
	if modRes := s.enforceModeration(r.Context(), identity, "request", latestUserText, req.Model, decision, r.RemoteAddr, startedAt); modRes.Blocked || modRes.AuditFailed {
		if modRes.AuditFailed {
			writeAPIError(w, openai.Internal("audit write failed"))
			return
		}
		writePolicyError(w, "90001", "请求触发合规拦截", []policyengine.HitEvent{modRes.Hit})
		return
	}
	admission := s.admitVirtualRequest(admitVirtualInput{
		TenantID:       identity.TenantID,
		Requested:      requestedModel,
		Identity:       identity,
		Request:        req,
		HTTP:           r,
		Classification: s.requestClassification(reqPolicy.Hits),
	})
	if admission.err != nil {
		msg := "no eligible model for required capabilities"
		for _, reason := range admission.decision.Filtered {
			if reason == "classification_denied" {
				msg = "no eligible model for required classification"
				break
			}
		}
		writeAPIError(w, openai.BadRequest(msg))
		return
	}
	qctx := s.quotaContext(identity, admission.quotaModel)
	defer s.billingService.ReleaseContext(qctx)
	estimatedInputTokens := estimateTextTokens(joinMessages(req.Messages))
	reserveTokens := estimateTokensWithMax(estimatedInputTokens, maxTokensFromRequest(req))
	budgetCheck, quotaReservation, ok := s.runChatQuotaGate(w, r, qctx, identity, &req, &decision, estimatedInputTokens, reserveTokens)
	if !ok {
		return
	}
	_ = quotaReservation
	r = s.withRelayContext(r, identity.TenantID, req.Model, admission)
	identity.quotaReservation = budgetCheck.Reservation
	qctx.Reservation = budgetCheck.Reservation
	defer s.finishChatReservation(budgetCheck.Reservation)
	r, cancelLease := s.bindChatLease(r, budgetCheck.Reservation)
	defer cancelLease()

	cacheCtx := cacheServeContext{
		w: w, r: r, req: req, identity: identity, decision: decision, startedAt: startedAt,
		estimatedInputTokens: estimatedInputTokens, reservedTokens: reserveTokens,
		inboundProtocol: inboundProtocolLabel("openai-chat"),
		budgetCheck:     &budgetCheck,
	}
	if s.tryServeFromCache(cacheCtx) {
		return
	}

	if req.Stream {
		s.handleStream(w, r, req, decision, startedAt, identity, estimatedInputTokens, reserveTokens, pluginCtx, budgetCheck, qctx)
		return
	}

	if s.useChannelRelay() {
		s.handleChatCompleteRelay(w, r, req, startedAt, identity, estimatedInputTokens, reserveTokens, pluginCtx, qctx)
		return
	}

	resp, err := s.provider.Complete(r.Context(), req, decision)
	if concurrencyLeaseLost(identity) {
		err = quota.ErrConcurrencyLeaseLost
	}
	if err != nil {
		rollbackModel := req.Model
		if admission.virtualName != "" {
			rollbackModel = qctx.Model
		}
		s.rollbackChatQuotaAndBudget(identity, rollbackModel, estimatedInputTokens, budgetCheck)
		s.reportUsageDetailed(identity, decision, openai.Usage{}, nil, spanMeta{
			DurationMS:   durationMSSince(startedAt),
			Status:       "error",
			ErrorMessage: sanitizeTraceError(err.Error()),
			PromptText:   joinMessages(req.Messages),
		})
		writeAPIError(w, leaseAwareAPIError(err))
		return
	}
	responseContent := ""
	if len(resp.Choices) > 0 {
		msg := &resp.Choices[0].Message
		responseContent = openai.ComposeMessageContent(openai.ContentText(msg.Content), msg.ReasoningContent)
		msg.Content = openai.NewStringContent(responseContent)
		msg.ReasoningContent = ""
	}
	providerInputTokens := resp.Usage.PromptTokens
	providerOutputTokens := resp.Usage.CompletionTokens
	if providerInputTokens == 0 {
		providerInputTokens = estimatedInputTokens
	}
	if providerOutputTokens == 0 {
		providerOutputTokens = estimateTextTokens(responseContent)
	}
	resp.Usage.PromptTokens = providerInputTokens
	resp.Usage.CompletionTokens = providerOutputTokens
	if resp.Usage.TotalTokens == 0 {
		resp.Usage.TotalTokens = providerInputTokens + providerOutputTokens
	}
	s.reportUsageDetailed(identity, decision, resp.Usage, &budgetCheck, spanMeta{
		DurationMS:     durationMSSince(startedAt),
		PromptText:     joinMessages(req.Messages),
		CompletionText: responseContent,
	})
	s.reconcileChatQuota(r.Context(), identity, qctx, estimatedInputTokens, providerInputTokens+providerOutputTokens, req.Model)

	s.writeChatCache(identity.TenantID, identity.UserID, req, cache.Entry{
		Stream:   false,
		Response: resp,
		Usage:    resp.Usage,
	})

	if len(resp.Choices) > 0 {
		respPolicy := s.evaluatePolicy(openai.ContentText(resp.Choices[0].Message.Content), makeEvalContext(identity, "response"))
		if respPolicy.Blocked {
			s.logger.Warn("policy blocked response", "model", req.Model, "hits", len(respPolicy.Hits))
			if err := s.writeAuditEvent(audit.Event{
				ID:               makeID("audit"),
				TenantID:         identity.TenantID,
				EventTime:        time.Now().UTC().Format(time.RFC3339),
				EventType:        "policy_hit",
				UserID:           identity.UserID,
				UserEmail:        identity.UserEmail,
				DepartmentID:     identity.DepartmentID,
				SessionID:        identity.SessionID,
				TraceID:          identity.TraceID,
				DeploymentID:     identity.DeploymentID,
				AgentID:          identity.BillingAgentID,
				ExecutionAgentID: identity.ExecutionAgentID,
				BusinessUserID:   identity.BusinessUserID,
				APITokenID:       identity.APITokenID,
				ClientType:       "web-portal",
				ClientIP:         r.RemoteAddr,
				Provider:         decision.Provider,
				Model:            req.Model,
				Route:            decision.Route,
				Digest: &audit.Digest{
					PromptHash:   hashText(joinMessages(req.Messages)),
					ResponseHash: hashText(openai.ContentText(resp.Choices[0].Message.Content)),
				},
				PoliciesHit: toAuditPolicyHits(respPolicy.Hits),
				LatencyMS:   time.Since(startedAt).Milliseconds(),
			}); err != nil {
				writeAPIError(w, openai.Internal("audit write failed"))
				return
			}
			s.dispatchPolicyAlert(identity, "响应侧拦截", req.Model, respPolicy.Hits)
			writePolicyError(w, "90002", "响应触发合规拦截", respPolicy.Hits)
			return
		}
		if respPolicy.RedactedText != openai.ContentText(resp.Choices[0].Message.Content) {
			resp.Choices[0].Message.Content = openai.NewStringContent(respPolicy.RedactedText)
		}
		// SP3 compliance-moderation：非流式在终态外呼第三方内容安全 provider。
		if modRes := s.enforceModeration(r.Context(), identity, "response", openai.ContentText(resp.Choices[0].Message.Content), req.Model, decision, r.RemoteAddr, startedAt); modRes.Blocked || modRes.AuditFailed {
			if modRes.AuditFailed {
				writeAPIError(w, openai.Internal("audit write failed"))
				return
			}
			writePolicyError(w, "90002", "响应触发合规拦截", []policyengine.HitEvent{modRes.Hit})
			return
		}
	}

	if fieldOut, fieldResult := s.applyResponseFieldPolicy(identity, resp); fieldResult.Blocked {
		s.writeFieldPolicyBlock(w, identity, r, fieldResult)
		return
	} else if rawField, err := json.Marshal(fieldOut); err == nil {
		var patched openai.ChatCompletionResponse
		if err := json.Unmarshal(rawField, &patched); err == nil {
			resp = patched
		}
	}

	s.transformChatResponseJSON(pluginCtx, &resp)
	if len(resp.Choices) > 0 {
		responseContent = openai.ComposeMessageContent(openai.ContentText(resp.Choices[0].Message.Content), resp.Choices[0].Message.ReasoningContent)
	}

	chatAudit := s.auditChatCall(audit.Event{
		ID:                makeID("audit"),
		TenantID:          identity.TenantID,
		EventTime:         time.Now().UTC().Format(time.RFC3339),
		EventType:         "chat_call",
		UserID:            identity.UserID,
		UserEmail:         identity.UserEmail,
		DepartmentID:      identity.DepartmentID,
		SessionID:         identity.SessionID,
		TraceID:           identity.TraceID,
		DeploymentID:      identity.DeploymentID,
		AgentID:           identity.BillingAgentID,
		ExecutionAgentID:  identity.ExecutionAgentID,
		BusinessUserID:    identity.BusinessUserID,
		APITokenID:        identity.APITokenID,
		ClientType:        "web-portal",
		ClientIP:          r.RemoteAddr,
		Provider:          decision.Provider,
		Model:             req.Model,
		Route:             decision.Route,
		InboundProtocol:   inboundProtocolLabel("openai-chat"),
		InputTokens:       estimateTextTokens(joinMessages(req.Messages)),
		OutputTokens:      estimateTextTokens(responseContent),
		TotalTokens:       estimateTextTokens(joinMessages(req.Messages)) + estimateTextTokens(responseContent),
		LatencyMS:         time.Since(startedAt).Milliseconds(),
		LatencyMSUpstream: time.Since(startedAt).Milliseconds(),
		Digest: &audit.Digest{
			PromptHash:      hashText(joinMessages(req.Messages)),
			ResponseHash:    hashText(responseContent),
			PromptSummary:   summarize(joinMessages(req.Messages), 120),
			ResponseSummary: summarize(responseContent, 120),
		},
	}, cache.LayerNone, "", 0, time.Since(startedAt).Milliseconds())
	applyCrossBorderAuditFields(&chatAudit, cbResult)
	applyPluginsInvoked(&chatAudit, pluginCtx)
	if err := s.writeAuditEvent(s.attachTask(identity, chatAudit)); err != nil {
		writeAPIError(w, openai.Internal("audit write failed"))
		return
	}
	if concurrencyLeaseLost(identity) {
		writeAPIError(w, leaseAwareAPIError(quota.ErrConcurrencyLeaseLost))
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleEmbeddings(w http.ResponseWriter, r *http.Request) {
	startedAt := time.Now()
	identity, err := s.identityFromRequest(r)
	if err != nil {
		msg := err.Error()
		if strings.Contains(msg, "auth:pat") {
			writeAPIError(w, openai.Unauthorized(msg))
		} else {
			writeAPIError(w, openai.Unauthorized("invalid or missing bearer token"))
		}
		return
	}
	if !s.hasEffectiveScope(r, identity, "workspace:chat") {
		writeAPIError(w, openai.Forbidden("missing workspace:chat scope"))
		return
	}
	var payload struct {
		Model string          `json:"model"`
		Input json.RawMessage `json:"input"`
	}
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		writeAPIError(w, openai.BadRequest("invalid request body"))
		return
	}
	if strings.TrimSpace(payload.Model) == "" {
		writeAPIError(w, openai.BadRequest("model is required"))
		return
	}
	if !s.enforceModelAccess(w, identity, payload.Model) {
		return
	}
	if !s.enforceAccessRules(w, r, identity, "model", payload.Model) {
		return
	}
	inputs, err := normalizeEmbeddingInput(payload.Input)
	if err != nil {
		writeAPIError(w, openai.BadRequest(err.Error()))
		return
	}
	if len(inputs) == 0 {
		writeAPIError(w, openai.BadRequest("input is required"))
		return
	}
	req := openai.EmbeddingRequest{
		Model: payload.Model,
		Input: inputs,
	}
	decision := s.decider.Decide(r, req.Model)
	sanitizedInputs := make([]string, 0, len(req.Input))
	hits := make([]policyengine.HitEvent, 0)
	for _, item := range req.Input {
		reqPolicy := s.evaluatePolicy(item, makeEvalContext(identity, "request"))
		if reqPolicy.Blocked {
			hits = append(hits, reqPolicy.Hits...)
			continue
		}
		sanitizedInputs = append(sanitizedInputs, reqPolicy.RedactedText)
	}
	if len(hits) > 0 {
		joined := strings.Join(req.Input, "\n")
		if err := s.writeAuditEvent(audit.Event{
			ID:               makeID("audit"),
			TenantID:         identity.TenantID,
			EventTime:        time.Now().UTC().Format(time.RFC3339),
			EventType:        "policy_hit",
			UserID:           identity.UserID,
			UserEmail:        identity.UserEmail,
			DepartmentID:     identity.DepartmentID,
			SessionID:        identity.SessionID,
			TraceID:          identity.TraceID,
			DeploymentID:     identity.DeploymentID,
			AgentID:          identity.BillingAgentID,
			ExecutionAgentID: identity.ExecutionAgentID,
			BusinessUserID:   identity.BusinessUserID,
			APITokenID:       identity.APITokenID,
			ClientType:       "web-portal",
			ClientIP:         r.RemoteAddr,
			Model:            req.Model,
			Provider:         decision.Provider,
			Route:            decision.Route,
			Digest: &audit.Digest{
				PromptHash: hashText(joined),
			},
			PoliciesHit:  toAuditPolicyHits(hits),
			LatencyMS:    time.Since(startedAt).Milliseconds(),
			InputTokens:  estimateTextTokens(joined),
			OutputTokens: 0,
			TotalTokens:  estimateTextTokens(joined),
		}); err != nil {
			writeAPIError(w, openai.Internal("audit write failed"))
			return
		}
		writePolicyError(w, "90001", "请求触发合规拦截", hits)
		return
	}
	req.Input = sanitizedInputs
	estimatedInputTokens := estimateTextTokens(strings.Join(req.Input, "\n"))
	quotaDecision := s.quotaTracker.CheckAndAdd(
		identity.UserID,
		identity.DepartmentID,
		roleFromScopes(identity.Scopes),
		req.Model,
		int64(estimatedInputTokens),
	)
	if !quotaDecision.Allowed {
		writeAPIError(w, openai.QuotaExceeded("token quota exceeded"))
		return
	}
	resp, err := s.provider.Embeddings(r.Context(), req, decision)
	if err != nil {
		s.rollbackQuotaReservation(s.quotaContext(identity, req.Model), estimatedInputTokens)
		writeAPIError(w, leaseAwareAPIError(err))
		return
	}
	inputTokens := resp.Usage.PromptTokens
	if inputTokens == 0 {
		inputTokens = estimatedInputTokens
	}
	s.reportUsage(identity, decision, inputTokens, 0)
	s.reconcileQuotaUsage(identity, req.Model, estimatedInputTokens, inputTokens)

	if err := s.writeAuditEvent(audit.Event{
		ID:               makeID("audit"),
		TenantID:         identity.TenantID,
		EventTime:        time.Now().UTC().Format(time.RFC3339),
		EventType:        "embedding_call",
		UserID:           identity.UserID,
		UserEmail:        identity.UserEmail,
		DepartmentID:     identity.DepartmentID,
		SessionID:        identity.SessionID,
		TraceID:          identity.TraceID,
		DeploymentID:     identity.DeploymentID,
		AgentID:          identity.BillingAgentID,
		ExecutionAgentID: identity.ExecutionAgentID,
		BusinessUserID:   identity.BusinessUserID,
		APITokenID:       identity.APITokenID,
		ClientType:       "web-portal",
		ClientIP:         r.RemoteAddr,
		Provider:         decision.Provider,
		Model:            req.Model,
		Route:            decision.Route,
		InputTokens:      resp.Usage.PromptTokens,
		OutputTokens:     0,
		TotalTokens:      resp.Usage.TotalTokens,
		LatencyMS:        time.Since(startedAt).Milliseconds(),
		Digest: &audit.Digest{
			PromptHash:    hashText(strings.Join(req.Input, "\n")),
			ResponseHash:  hashText(fmt.Sprintf("%d", len(resp.Data))),
			PromptSummary: summarize(strings.Join(req.Input, "\n"), 120),
		},
	}); err != nil {
		writeAPIError(w, openai.Internal("audit write failed"))
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleStream(
	w http.ResponseWriter,
	r *http.Request,
	req openai.ChatCompletionRequest,
	decision routing.Decision,
	startedAt time.Time,
	identity requestIdentity,
	estimatedInputTokens int,
	reservedTokens int64,
	pluginCtx *wasmhost.HookContext,
	budgetCheck quota.CheckResult,
	qctx quota.RequestContext,
) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeAPIError(w, openai.Internal("streaming unsupported"))
		return
	}

	var responseBuilder strings.Builder
	var accounting streamAccounting
	inputText := joinMessages(req.Messages)
	var blockedHits []policyengine.HitEvent
	var reasoningState openai.StreamReasoningState
	var streamChunks []openai.StreamChunk
	var firstTokenAt time.Time
	if s.metrics != nil {
		s.metrics.IncActiveStreams(req.Model)
		defer s.metrics.DecActiveStreams(req.Model)
	}

	push := func(chunk openai.StreamChunk) error {
		if concurrencyLeaseLost(identity) {
			return quota.ErrConcurrencyLeaseLost
		}
		accounting.observe(chunk)
		if firstTokenAt.IsZero() {
			firstTokenAt = time.Now()
			if s.metrics != nil {
				s.metrics.ObserveTTFT(req.Model, decision.ChannelID, inboundProtocolLabel("openai-chat"), firstTokenAt.Sub(startedAt))
			}
		}
		if len(chunk.Choices) > 0 {
			delta := &chunk.Choices[0].Delta
			delta.Content = openai.NormalizeThinkTags(delta.Content)
			delta.ReasoningContent = openai.NormalizeThinkTags(delta.ReasoningContent)
			merged := reasoningState.MergeDelta(responseBuilder.String(), delta.ReasoningContent, delta.Content)
			if merged != "" {
				policyResult := s.evaluatePolicy(merged, makeEvalContext(identity, "response"))
				if policyResult.Blocked {
					blockedHits = append(blockedHits, policyResult.Hits...)
					return fmt.Errorf("policy blocked stream chunk")
				}
				delta.Content = policyResult.RedactedText
				responseBuilder.WriteString(delta.Content)
			}
			delta.ReasoningContent = ""
		}
		streamChunks = append(streamChunks, chunk)
		payload, err := json.Marshal(chunk)
		if err != nil {
			return err
		}
		payload = s.applyWasmStreamChunk(pluginCtx, payload)
		if _, err := w.Write([]byte("data: " + string(payload) + "\n\n")); err != nil {
			recordDiagnosticFailure(r.Context(), err, observability.ReasonDownstreamError)
			return err
		}
		flusher.Flush()
		return nil
	}

	var streamErr error
	var streamResult relay.StreamResult
	if s.useChannelRelay() {
		streamResult, streamErr = s.relayExecutor.Stream(r.Context(), req, req.Model, channelIdentity(identity), push)
		decision = routingDecisionFromStream(streamResult, relayModel(req.Model, streamResult.ResolvedModel), decision)
	} else {
		streamErr = s.provider.Stream(r.Context(), req, decision, push)
	}
	if concurrencyLeaseLost(identity) {
		streamErr = quota.ErrConcurrencyLeaseLost
	}
	requestTimedOut := errors.Is(r.Context().Err(), context.DeadlineExceeded)
	if requestTimedOut {
		streamErr = fmt.Errorf("stream:request_timeout: %w", r.Context().Err())
	}

	recordStreamDiagnostic(r.Context(), streamErr, len(blockedHits) > 0)

	if streamErr != nil {
		if requestTimedOut {
			defer func() {
				_, writeErr := w.Write([]byte("data: [DONE]\n\n"))
				recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
				flusher.Flush()
			}()
		}
		if len(blockedHits) > 0 {
			ev := audit.Event{
				ID:               makeID("audit"),
				TenantID:         identity.TenantID,
				EventTime:        time.Now().UTC().Format(time.RFC3339),
				EventType:        "policy_hit",
				UserID:           identity.UserID,
				UserEmail:        identity.UserEmail,
				DepartmentID:     identity.DepartmentID,
				SessionID:        identity.SessionID,
				TraceID:          identity.TraceID,
				DeploymentID:     identity.DeploymentID,
				AgentID:          identity.BillingAgentID,
				ExecutionAgentID: identity.ExecutionAgentID,
				BusinessUserID:   identity.BusinessUserID,
				APITokenID:       identity.APITokenID,
				ClientType:       "web-portal",
				ClientIP:         r.RemoteAddr,
				Provider:         decision.Provider,
				Model:            req.Model,
				Route:            decision.Route,
				ChannelID:        decision.ChannelID,
				ChannelKeyRef:    streamResult.KeyRef,
				Digest: &audit.Digest{
					PromptHash:   hashText(inputText),
					ResponseHash: hashText(responseBuilder.String()),
				},
				PoliciesHit: toAuditPolicyHits(blockedHits),
				LatencyMS:   time.Since(startedAt).Milliseconds(),
			}
			enrichAuditFromAttempts(&ev, streamResult.Attempts)
			enrichAuditRoutingPolicy(&ev, streamResult.PickDecision)
			applyVirtualAudit(r.Context(), &ev, streamResult.VirtualName, streamResult.ResolvedModel, streamResult.Attempts)
			_ = s.writeAuditEvent(ev)
			writeStreamPolicyError(w, flusher, "90002", "响应触发合规拦截", blockedHits)
			partialOutputTokens := estimateTextTokens(responseBuilder.String())
			s.settleInterruptedStreamObservedUsage(accounting.usage(estimatedInputTokens, true),
				identity,
				decision,
				estimatedInputTokens,
				partialOutputTokens,
				reservedTokens,
				&budgetCheck,
				qctx,
				spanMeta{
					DurationMS:     durationMSSince(startedAt),
					Status:         "error",
					ErrorMessage:   "policy blocked stream chunk",
					PromptText:     inputText,
					CompletionText: responseBuilder.String(),
				},
			)
			return
		}
		partialOutputTokens := estimateTextTokens(responseBuilder.String())
		s.settleInterruptedStreamObservedUsage(accounting.usage(estimatedInputTokens, true),
			identity,
			decision,
			estimatedInputTokens,
			partialOutputTokens,
			reservedTokens,
			&budgetCheck,
			qctx,
			spanMeta{
				DurationMS:     durationMSSince(startedAt),
				Status:         "error",
				ErrorMessage:   sanitizeTraceError(formatStreamError(streamErr)),
				PromptText:     inputText,
				CompletionText: responseBuilder.String(),
			},
		)
		if code := streamErrorCode(streamErr); code != "" {
			writeStreamPolicyError(w, flusher, code, formatStreamError(streamErr), nil)
		} else if up, ok := streamErr.(*adaptor.UpstreamError); ok {
			apiErr := adaptor.MapUpstreamError(up.StatusCode, up.Body, "")
			if apiErr.Code == "42902" {
				writeStreamAPIError(w, flusher, apiErr)
			} else {
				writeStreamError(w, flusher, apiErr.Message)
			}
		} else {
			writeStreamError(w, flusher, formatStreamError(streamErr))
		}
		return
	}

	responseText := responseBuilder.String()
	if tail := reasoningState.CloseOpenReasoning(); tail != "" {
		responseText += tail
		tailChunk := openai.StreamChunk{
			Choices: []openai.StreamChoice{{
				Index: 0,
				Delta: openai.StreamDelta{Content: tail},
			}},
		}
		recordStreamDiagnostic(r.Context(), push(tailChunk), len(blockedHits) > 0)
	}
	// SP3 compliance-moderation：流式在流尾外呼第三方内容安全 provider。
	if modRes := s.enforceModeration(r.Context(), identity, "response", responseText, req.Model, decision, r.RemoteAddr, startedAt); modRes.Blocked || modRes.AuditFailed {
		partialOutputTokens := estimateTextTokens(responseText)
		// Stream-tail audit intercept keeps main's current refund/settlement:
		// charge estimated input plus observed output, not an empty-cancellation refund.
		s.settleInterruptedStreamObservedUsage(openai.Usage{
			PromptTokens:     estimatedInputTokens,
			CompletionTokens: partialOutputTokens,
			TotalTokens:      estimatedInputTokens + partialOutputTokens,
		},
			identity,
			decision,
			estimatedInputTokens,
			partialOutputTokens,
			reservedTokens,
			&budgetCheck,
			qctx,
			spanMeta{
				DurationMS:     durationMSSince(startedAt),
				Status:         "error",
				ErrorMessage:   sanitizeTraceError("moderation blocked stream tail"),
				PromptText:     inputText,
				CompletionText: responseText,
			},
		)
		if modRes.AuditFailed {
			writeStreamError(w, flusher, "audit write failed")
			return
		}
		writeStreamPolicyError(w, flusher, "90002", "响应触发合规拦截", []policyengine.HitEvent{modRes.Hit})
		return
	}
	streamUsage := accounting.usage(estimatedInputTokens, false)
	inputTokens := streamUsage.PromptTokens
	outputTokens := streamUsage.CompletionTokens
	var settleDelta int64
	if s.useChannelRelay() {
		actualModel := streamResult.ResolvedModel
		if strings.TrimSpace(actualModel) == "" {
			actualModel = req.Model
		}
		settle := s.settleRelayQuota(r.Context(), identity, qctx, reservedTokens, int64(streamUsage.TotalTokens), actualModel)
		settleDelta = settle.Delta
	} else {
		s.reconcileChatQuota(r.Context(), identity, qctx, estimatedInputTokens, streamUsage.TotalTokens, req.Model)
	}
	s.reportUsageDetailed(identity, decision, streamUsage, &budgetCheck, spanMeta{
		DurationMS:     durationMSSince(startedAt),
		PromptText:     inputText,
		CompletionText: responseText,
	})
	if s.metrics != nil && !firstTokenAt.IsZero() {
		s.metrics.ObserveTPS(req.Model, decision.ChannelID, outputTokens, time.Since(firstTokenAt))
	}
	s.writeChatCache(identity.TenantID, identity.UserID, req, cache.BuildStreamEntry(streamChunks, streamUsage, req.Model))

	ev := audit.Event{
		ID:               makeID("audit"),
		TenantID:         identity.TenantID,
		EventTime:        time.Now().UTC().Format(time.RFC3339),
		EventType:        "chat_call",
		UserID:           identity.UserID,
		UserEmail:        identity.UserEmail,
		DepartmentID:     identity.DepartmentID,
		SessionID:        identity.SessionID,
		TraceID:          identity.TraceID,
		DeploymentID:     identity.DeploymentID,
		AgentID:          identity.BillingAgentID,
		ExecutionAgentID: identity.ExecutionAgentID,
		BusinessUserID:   identity.BusinessUserID,
		APITokenID:       identity.APITokenID,
		ClientType:       "web-portal",
		ClientIP:         r.RemoteAddr,
		Provider:         decision.Provider,
		Model:            req.Model,
		Route:            decision.Route,
		ChannelID:        decision.ChannelID,
		ChannelKeyRef:    streamResult.KeyRef,
		InputTokens:      inputTokens,
		OutputTokens:     outputTokens,
		TotalTokens:      inputTokens + outputTokens,
		LatencyMS:        time.Since(startedAt).Milliseconds(),
		EstimatedTokens:  estimatedInputTokens,
		ActualTokens:     inputTokens + outputTokens,
		SettleDelta:      settleDelta,
		Digest: &audit.Digest{
			PromptHash:      hashText(inputText),
			ResponseHash:    hashText(responseText),
			PromptSummary:   summarize(inputText, 120),
			ResponseSummary: summarize(responseText, 120),
		},
	}
	enrichAuditFromAttempts(&ev, streamResult.Attempts)
	enrichAuditRoutingPolicy(&ev, streamResult.PickDecision)
	applyVirtualAudit(r.Context(), &ev, streamResult.VirtualName, streamResult.ResolvedModel, streamResult.Attempts)
	applyPluginsInvoked(&ev, pluginCtx)
	if err := s.writeAuditEvent(ev); err != nil {
		recordDiagnosticFailure(r.Context(), err, observability.ReasonInternalError)
		writeStreamError(w, flusher, "audit write failed")
		return
	}

	if concurrencyLeaseLost(identity) {
		writeStreamPolicyError(w, flusher, "50302", formatStreamError(quota.ErrConcurrencyLeaseLost), nil)
		return
	}
	usagePayload, marshalErr := json.Marshal(map[string]any{
		"agenticx_usage": map[string]any{
			"input_tokens":  inputTokens,
			"output_tokens": outputTokens,
			"total_tokens":  inputTokens + outputTokens,
			"provider":      decision.Provider,
			"model":         decision.Model,
		},
	})
	recordDiagnosticFailure(r.Context(), marshalErr, observability.ReasonInternalError)
	_, writeErr := w.Write([]byte("data: " + string(usagePayload) + "\n\n"))
	recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
	flusher.Flush()

	_, writeErr = w.Write([]byte("data: [DONE]\n\n"))
	recordDiagnosticFailure(r.Context(), writeErr, observability.ReasonDownstreamError)
	flusher.Flush()
}

func writeAPIError(w http.ResponseWriter, apiErr openai.APIError) {
	writeJSON(w, apiErr.HTTPStatus, map[string]any{
		"error": map[string]string{
			"code":    apiErr.Code,
			"message": apiErr.Message,
		},
	})
}

func writePolicyError(w http.ResponseWriter, code string, message string, hits []policyengine.HitEvent) {
	message = policyMessageWithHits(message, hits)
	writeJSON(w, openai.PolicyBlocked(message).HTTPStatus, map[string]any{
		"error": map[string]any{
			"code":    code,
			"message": message,
			"hits":    hits,
		},
	})
}

func writeJSON(w http.ResponseWriter, statusCode int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(statusCode)
	_ = json.NewEncoder(w).Encode(payload)
}

func joinMessages(messages []openai.ChatMessage) string {
	parts := make([]string, 0, len(messages))
	for _, msg := range messages {
		text := strings.TrimSpace(openai.ContentText(msg.Content))
		if text == "" {
			continue
		}
		parts = append(parts, text)
	}
	return strings.Join(parts, "\n")
}

// latestUserMessageContent 返回最后一条 user 消息的 content。
// 仅当本轮新增的 user 输入需要单独评估（如 request 阶段策略扫描）时使用，
// 避免历史轮次中残留的 PII/敏感词导致整个会话不可用。
// 若没有任何 user 消息，则回退到 joinMessages 全量内容，保留原始行为。
func latestUserMessageContent(messages []openai.ChatMessage) string {
	for i := len(messages) - 1; i >= 0; i-- {
		msg := messages[i]
		if strings.EqualFold(msg.Role, "user") && strings.TrimSpace(openai.ContentText(msg.Content)) != "" {
			return openai.ContentText(msg.Content)
		}
	}
	return joinMessages(messages)
}

// replaceLastUserMessageContent 仅替换最后一条 user 消息的 content，
// 保留多轮对话结构，避免把整段历史压成单条 user message。
func replaceLastUserMessageContent(messages []openai.ChatMessage, content string) []openai.ChatMessage {
	for i := len(messages) - 1; i >= 0; i-- {
		if strings.EqualFold(messages[i].Role, "user") {
			next := make([]openai.ChatMessage, len(messages))
			copy(next, messages)
			next[i].Content = openai.NewStringContent(content)
			return next
		}
	}
	return messages
}

func normalizeEmbeddingInput(raw json.RawMessage) ([]string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, errors.New("input is required")
	}
	if trimmed[0] == '"' {
		var input string
		if err := json.Unmarshal(trimmed, &input); err != nil {
			return nil, errors.New("input must be string or string[]")
		}
		if strings.TrimSpace(input) == "" {
			return nil, errors.New("input is required")
		}
		return []string{input}, nil
	}
	var inputs []string
	if err := json.Unmarshal(trimmed, &inputs); err != nil {
		return nil, errors.New("input must be string or string[]")
	}
	if len(inputs) == 0 {
		return nil, errors.New("input is required")
	}
	for _, item := range inputs {
		if strings.TrimSpace(item) == "" {
			return nil, errors.New("input contains empty string")
		}
	}
	return inputs, nil
}

type requestIdentity struct {
	diagnostics *observability.RequestPhases
	// PublicRetrieval is set only after a verified public-retrieval signature.
	PublicRetrieval    bool
	TenantID           string
	UserID             string
	UserEmail          string
	DepartmentID       string
	DepartmentIDs      []string
	SessionID          string
	RoleCodes          []string
	ClientType         string
	Scopes             []string
	DataResidency      string
	AuthzVersion       int64
	APITokenID         int64
	AuthViaPAT         bool
	TokenAllowedModels []string
	TraceID            string
	TraceStep          int
	TraceStage         string
	DeploymentID       string
	AgentID            string
	// Server-confirmed consumer attribution (populated by the consumer
	// resolver for managed calls; empty on the legacy credential path).
	BusinessUserID      string
	BusinessDeptID      string
	BillingAgentID      string
	ExecutionAgentID    string
	ConsumerEnforced    bool
	AuthSubject         string
	AgentChain          []string
	TokenID             string
	ThreadID            string
	AuthViaAgentToken   bool
	ChainBudgetID       string
	ChainBudgetUnit     string
	ChainBudgetLimit    float64
	ChainBudgetHopLimit float64
	quotaReservation    *quota.ReservationReceipt
	TaskID              string
	LastCallID          string
	SessionVerified     bool
	RuleVersion         string
}

func (s *Server) quotaContext(identity requestIdentity, model string) quota.RequestContext {
	apiTokenID := ""
	if identity.APITokenID > 0 {
		apiTokenID = fmt.Sprintf("%d", identity.APITokenID)
	}
	qctx := quota.RequestContext{
		Reservation:         identity.quotaReservation,
		TenantID:            identity.TenantID,
		UserID:              identity.UserID,
		DeptID:              identity.DepartmentID,
		APITokenID:          apiTokenID,
		AgentID:             identity.AgentID,
		Role:                roleFromScopes(identity.Scopes),
		Model:               model,
		ChainBudgetID:       identity.ChainBudgetID,
		ChainBudgetUnit:     identity.ChainBudgetUnit,
		ChainBudgetLimit:    identity.ChainBudgetLimit,
		ChainBudgetHopLimit: identity.ChainBudgetHopLimit,
		ChainBudgetHopKey:   identity.TokenID,
	}
	if identity.ConsumerEnforced && identity.BillingAgentID != "" {
		qctx.Consumer = &quota.ConsumerContext{
			BusinessUserID:   identity.BusinessUserID,
			BusinessDeptID:   identity.BusinessDeptID,
			BillingAgentID:   identity.BillingAgentID,
			SnapshotRequired: true,
		}
	}
	return qctx
}

// writeConsumerAttributionError maps consumer attribution failures to their
// HTTP shape (403 invalid, 503 unavailable) for every chat entry point.
func writeConsumerAttributionError(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	if strings.Contains(msg, "auth:consumer_attribution_invalid") {
		writeAPIError(w, openai.Forbidden("consumer attribution invalid"))
		return true
	}
	if strings.Contains(msg, "auth:consumer_attribution_unavailable") {
		writeAPIError(w, openai.APIError{Code: "50301", Message: "consumer attribution unavailable", HTTPStatus: http.StatusServiceUnavailable})
		return true
	}
	return false
}

func (s *Server) applyQuotaHeaders(w http.ResponseWriter, check quota.CheckResult) {
	for k, v := range check.Headers {
		w.Header().Set(k, v)
	}
}

func (s *Server) writeQuotaError(w http.ResponseWriter, check quota.CheckResult) {
	if check.StorageError && (check.Kind == "concurrency" || check.Kind == "consumer") {
		message := "并发控制暂时不可用，请稍后重试。"
		if check.Kind == "consumer" {
			message = "consumer 配额暂时不可用，请稍后重试。"
		}
		writeAPIError(w, openai.APIError{Code: "50301", Message: message, HTTPStatus: http.StatusServiceUnavailable})
		return
	}
	if check.StorageError {
		writeAPIError(w, openai.Internal("quota storage unavailable"))
		return
	}
	msg := check.Description
	if msg == "" {
		msg = "policy:quota:exceeded"
	}
	writeAPIError(w, openai.QuotaExceeded(msg))
}

func (s *Server) identityFromRequest(r *http.Request) (requestIdentity, error) {
	token := bearerToken(r.Header.Get("authorization"))
	if token == "" {
		return requestIdentity{}, errors.New("missing bearer token")
	}
	if strings.HasPrefix(token, "agx-pat-") {
		if s.patVerifier == nil {
			return requestIdentity{}, errors.New("auth:pat:database_unavailable")
		}
		pat, err := s.patVerifier.Verify(r.Context(), token)
		if err != nil {
			return requestIdentity{}, err
		}
		id := enrichTraceFromRequest(requestIdentity{
			TenantID:           pat.TenantID,
			UserID:             pat.UserID,
			DepartmentID:       pat.DeptID,
			Scopes:             pat.Scopes,
			ClientType:         "api-token",
			APITokenID:         pat.APITokenID,
			AuthViaPAT:         true,
			TokenAllowedModels: pat.AllowedModels,
			AuthSubject:        pat.UserID,
		}, r)
		s.ensureTaskID(&id)
		return id, nil
	}
	if s.agentKeys != nil && s.agentKeys.Enabled() && identity.LooksLikeAgentToken(token) {
		id, err := s.identityFromAgentToken(r, token)
		if err != nil {
			return requestIdentity{}, err
		}
		s.ensureTaskID(&id)
		return id, nil
	}
	if trust := s.externalTrust(); trust != nil && trust.HasIssuer(identity.PeekIssuer(token)) {
		return s.identityFromExternalToken(r, token)
	}
	fromJWT, err := parseIdentityFromJWT(token)
	if err != nil {
		return requestIdentity{}, err
	}
	// SP5 incident response: 处置终止的会话即时失效（未配置+无本地吊销 = 零行为变化）。
	if s.sessionRevocations != nil && s.sessionRevocations.IsRevoked(fromJWT.SessionID) {
		return requestIdentity{}, errors.New("auth:session_revoked")
	}
	// ED-132 授权版本强校验：权限回收 bump 后旧 azv 令牌在快照刷新内失效
	// （未配置快照 URL = 零行为变化）。
	if s.authzEpochs != nil && s.authzEpochs.IsStale(fromJWT.TenantID, fromJWT.UserID, fromJWT.AuthzVersion) {
		return requestIdentity{}, errors.New("auth:stale_authorization")
	}
	id := enrichTraceFromRequest(fromJWT, r)
	s.ensureTaskID(&id)
	return id, nil
}

func bearerToken(authHeader string) string {
	parts := strings.SplitN(strings.TrimSpace(authHeader), " ", 2)
	if len(parts) != 2 {
		return ""
	}
	if !strings.EqualFold(parts[0], "bearer") {
		return ""
	}
	return strings.TrimSpace(parts[1])
}

type accessClaims struct {
	UserID         string   `json:"userId"`
	TenantID       string   `json:"tenantId"`
	Email          string   `json:"email"`
	DepartmentID   string   `json:"deptId"`
	DepartmentPath []string `json:"deptPath"`
	SessionID      string   `json:"sessionId"`
	RoleCodes      []string `json:"roleCodes"`
	ClientType     string   `json:"clientType"`
	DataResidency  string   `json:"dataResidency"`
	Scopes         []string `json:"scopes"`
	Type           string   `json:"typ"`
	Azv            int64    `json:"azv"`
	jwt.RegisteredClaims
}

func parseIdentityFromJWT(token string) (requestIdentity, error) {
	pub, err := getPublicKey()
	if err != nil {
		return requestIdentity{}, err
	}
	claims := &accessClaims{}
	parsed, err := jwt.ParseWithClaims(token, claims, func(t *jwt.Token) (any, error) {
		if t.Method.Alg() != jwt.SigningMethodRS256.Alg() {
			return nil, fmt.Errorf("unexpected signing method: %s", t.Method.Alg())
		}
		return pub, nil
	}, jwt.WithIssuer("agenticx-enterprise-web-portal"), jwt.WithAudience("agenticx-web-users"))
	if err != nil {
		return requestIdentity{}, fmt.Errorf("verify token: %w", err)
	}
	if !parsed.Valid {
		return requestIdentity{}, errors.New("token invalid")
	}
	if claims.Type != "access" {
		return requestIdentity{}, errors.New("token type must be access")
	}
	if strings.TrimSpace(claims.UserID) == "" || strings.TrimSpace(claims.TenantID) == "" {
		return requestIdentity{}, errors.New("token missing identity claims")
	}
	return requestIdentity{
		TenantID:        strings.TrimSpace(claims.TenantID),
		UserID:          strings.TrimSpace(claims.UserID),
		UserEmail:       strings.TrimSpace(claims.Email),
		DepartmentID:    strings.TrimSpace(claims.DepartmentID),
		DepartmentIDs:   buildDepartmentIDs(strings.TrimSpace(claims.DepartmentID), claims.DepartmentPath),
		SessionID:       strings.TrimSpace(claims.SessionID),
		SessionVerified: strings.TrimSpace(claims.SessionID) != "",
		RoleCodes:       sanitizeRoleCodes(claims.RoleCodes),
		ClientType:      sanitizeClientType(claims.ClientType),
		Scopes:          sanitizeScopes(claims.Scopes),
		DataResidency:   residency.NormalizeRegion(claims.DataResidency),
		AuthzVersion:    claims.Azv,
	}, nil
}

func getPublicKey() (*rsa.PublicKey, error) {
	publicKeyOnce.Do(func() {
		pem := strings.TrimSpace(os.Getenv("AUTH_JWT_PUBLIC_KEY"))
		if pem == "" {
			publicKeyErr = errors.New("AUTH_JWT_PUBLIC_KEY is required")
			return
		}
		publicKey, publicKeyErr = jwt.ParseRSAPublicKeyFromPEM([]byte(pem))
	})
	return publicKey, publicKeyErr
}

func hashText(text string) string {
	sum := blake2b.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func summarize(text string, maxLen int) string {
	trimmed := strings.TrimSpace(text)
	if len(trimmed) <= maxLen {
		return trimmed
	}
	return trimmed[:maxLen] + "..."
}

func estimateTextTokens(text string) int {
	if strings.TrimSpace(text) == "" {
		return 0
	}
	size := len([]rune(text))
	tokens := size / 3
	if size%3 != 0 {
		tokens += 1
	}
	if tokens == 0 {
		return 1
	}
	return tokens
}

func toAuditPolicyHits(hits []policyengine.HitEvent) []audit.PolicyHit {
	out := make([]audit.PolicyHit, 0, len(hits))
	for _, hit := range hits {
		out = append(out, audit.PolicyHit{
			PolicyID:    hit.RuleID,
			Severity:    hit.Severity,
			Action:      string(hit.Action),
			MatchedRule: hit.RuleID,
			Category:    hit.Category,
		})
	}
	return out
}

func makeID(prefix string) string {
	return fmt.Sprintf("%s_%d", prefix, time.Now().UnixNano())
}

// dispatchPolicyAlert 在 policy_hit 审计落链成功后分发告警（alert-dispatch SP4）。
// 同步段仅查表+判重，发送在后台；无通道配置的租户零行为变化。
func (s *Server) dispatchPolicyAlert(identity requestIdentity, side string, model string, hits []policyengine.HitEvent) {
	if s.alertDispatcher == nil || len(hits) == 0 {
		return
	}
	sevs := make([]string, 0, len(hits))
	rules := make([]string, 0, len(hits))
	for _, hit := range hits {
		sevs = append(sevs, hit.Severity)
		rules = append(rules, hit.RuleID)
	}
	s.alertDispatcher.Dispatch(alertdispatch.Alert{
		TenantID:  identity.TenantID,
		Source:    "policy_hit",
		Severity:  alertdispatch.MaxSeverity(sevs),
		Title:     "策略命中：" + side,
		Summary:   "规则: " + strings.Join(rules, ", "),
		TraceID:   identity.TraceID,
		SessionID: identity.SessionID,
		UserID:    identity.UserID,
		Model:     model,
		DedupKey: fmt.Sprintf("policy_hit|%s|%s|%s", side, strings.Join(rules, ","),
			identity.TraceID),
		EventTime: time.Now().UTC(),
	})
}

// dispatchBudgetAlert 把预算告警同时送入分发管线（warn→HIGH / block→CRITICAL）。
func (s *Server) dispatchBudgetAlert(rec quota.BudgetAlertRecord) {
	if s.alertDispatcher == nil {
		return
	}
	sev := "HIGH"
	if rec.AlertType == "block" {
		sev = "CRITICAL"
	}
	s.alertDispatcher.Dispatch(alertdispatch.Alert{
		TenantID: rec.TenantID,
		Source:   "budget_alert",
		Severity: sev,
		Title:    "预算告警：" + rec.AlertType,
		Summary: fmt.Sprintf("tenant=%s dimension=%s(%s) period=%s used=%.2f/%.2f %s",
			rec.TenantID, rec.Dimension, rec.DimensionKey, rec.Period, rec.Used, rec.Limit, rec.Unit),
		UserID: rec.UserID,
		DedupKey: fmt.Sprintf("budget|%s|%s|%s|%s|%s", rec.TenantID, rec.Dimension,
			rec.DimensionKey, rec.Period, rec.AlertType),
		EventTime: rec.CreatedAt,
	})
}

func (s *Server) writeAuditEvent(event audit.Event) error {
	if s == nil || s.audit == nil {
		return nil
	}
	ev := event
	s.stampAuditEvent(&ev)
	if err := s.audit.Write(&ev); err != nil {
		if s.logger != nil {
			s.logger.Error("write audit event failed", "error", err)
		}
		return err
	}
	return nil
}

func (s *Server) reportUsage(identity requestIdentity, decision routing.Decision, inputTokens, outputTokens int) {
	s.reportUsageDetailed(identity, decision, openai.Usage{
		PromptTokens:     inputTokens,
		CompletionTokens: outputTokens,
		TotalTokens:      inputTokens + outputTokens,
	}, nil, spanMeta{})
}

// settleInterruptedStreamUsage converts a reservation into actual partial usage
// exactly once. Do not RollbackContext first — that double-counts with Settle.
func (s *Server) settleInterruptedStreamUsage(
	identity requestIdentity,
	decision routing.Decision,
	estimatedInputTokens int,
	partialOutputTokens int,
	reservedTokens int64,
	budgetCheck *quota.CheckResult,
	qctx quota.RequestContext,
	span spanMeta,
	observed ...openai.Usage,
) {
	if budgetCheck != nil && budgetCheck.Reservation != nil {
		identity.quotaReservation = budgetCheck.Reservation
		qctx.Reservation = budgetCheck.Reservation
	}
	usage := openai.Usage{}
	if partialOutputTokens > 0 {
		usage = openai.Usage{PromptTokens: estimatedInputTokens, CompletionTokens: partialOutputTokens, TotalTokens: estimatedInputTokens + partialOutputTokens}
	}
	if len(observed) > 0 {
		usage = observed[0]
	}
	if s.useChannelRelay() {
		s.billingService.SettleContext(qctx, reservedTokens, int64(usage.TotalTokens))
	} else {
		s.reconcileQuotaUsage(identity, qctx.Model, estimatedInputTokens, usage.TotalTokens)
	}
	s.reportUsageDetailed(identity, decision, usage, budgetCheck, span)
}

func (s *Server) reconcileQuotaUsage(
	identity requestIdentity,
	model string,
	estimatedInputTokens int,
	finalTotalTokens int,
) {
	if identity.quotaReservation != nil {
		if err := s.quotaTracker.FinishReservationTokens(identity.quotaReservation, int64(finalTotalTokens)); err != nil {
			s.logger.Error("quota reservation settlement failed", "error", err)
		}
		return
	}
	delta := finalTotalTokens - estimatedInputTokens
	if delta == 0 {
		return
	}
	qctx := s.quotaContext(identity, model)
	if delta < 0 {
		s.rollbackQuotaReservation(qctx, -delta)
		return
	}
	decision := s.quotaTracker.CheckAndAddContext(qctx, int64(delta), quota.LedgerEventSettle)
	if !decision.Allowed {
		if usedAfter, ok := s.quotaTracker.AddUsage(identity.UserID, int64(delta)); !ok {
			s.logger.Warn("quota settle persist failed",
				"user_id", identity.UserID,
				"model", model,
				"delta_tokens", delta,
			)
		} else {
			s.logger.Warn("quota exceeded during final settle",
				"user_id", identity.UserID,
				"model", model,
				"delta_tokens", delta,
				"used_after", usedAfter,
				"limit", decision.Rule.MonthlyTokens,
			)
		}
		return
	}
	if decision.Rule.MonthlyTokens > 0 && decision.UsedAfter > decision.Rule.MonthlyTokens {
		s.logger.Warn("quota exceeded during final settle",
			"user_id", identity.UserID,
			"model", model,
			"delta_tokens", delta,
			"used_after", decision.UsedAfter,
			"limit", decision.Rule.MonthlyTokens,
		)
	}
}

func (s *Server) rollbackQuotaReservation(qctx quota.RequestContext, tokens int) {
	if qctx.Reservation != nil {
		if err := s.quotaTracker.FinishReservation(qctx.Reservation, 0, 0); err != nil {
			s.logger.Error("quota reservation rollback failed", "error", err)
		}
		return
	}
	if tokens <= 0 {
		return
	}
	if ok := s.quotaTracker.RollbackContext(qctx, int64(tokens)); !ok {
		s.logger.Warn("quota rollback failed",
			"user_id", qctx.UserID,
			"tokens", tokens,
		)
	}
}

// databaseURL 已在 New() 中内联读取（允许为空时降级 file sink），保留此 helper 仅为后续 admin 状态接口预留。
func databaseURL() (string, error) {
	if value := strings.TrimSpace(os.Getenv("DATABASE_URL")); value != "" {
		return value, nil
	}
	return "", errors.New("DATABASE_URL is required")
}

func buildDepartmentIDs(primary string, pathValues []string) []string {
	out := make([]string, 0, len(pathValues)+1)
	seen := map[string]struct{}{}
	if clean := strings.TrimSpace(primary); clean != "" {
		out = append(out, clean)
		seen[clean] = struct{}{}
	}
	for _, value := range pathValues {
		clean := strings.TrimSpace(value)
		if clean == "" {
			continue
		}
		if _, ok := seen[clean]; ok {
			continue
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	return out
}

func sanitizeRoleCodes(codes []string) []string {
	out := make([]string, 0, len(codes))
	seen := map[string]struct{}{}
	for _, code := range codes {
		clean := strings.TrimSpace(code)
		if clean == "" {
			continue
		}
		if _, ok := seen[clean]; ok {
			continue
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	return out
}

func sanitizeClientType(value string) string {
	clean := strings.TrimSpace(value)
	if clean == "" {
		return "web-portal"
	}
	return clean
}

func sanitizeScopes(scopes []string) []string {
	out := make([]string, 0, len(scopes))
	for _, scope := range scopes {
		trimmed := strings.TrimSpace(scope)
		if trimmed == "" {
			continue
		}
		out = append(out, trimmed)
	}
	return out
}

func hasScope(scopes []string, required string) bool {
	for _, scope := range scopes {
		if scope == required {
			return true
		}
	}
	return false
}

func roleFromScopes(scopes []string) string {
	for _, scope := range scopes {
		scope = strings.ToLower(strings.TrimSpace(scope))
		switch scope {
		case "iam:admin", "role:admin", "workspace:admin", "admin":
			return "admin"
		}
	}
	return "staff"
}

func writeStreamAPIError(w http.ResponseWriter, flusher http.Flusher, apiErr openai.APIError) {
	payload := map[string]any{
		"error": map[string]string{
			"code":    apiErr.Code,
			"message": apiErr.Message,
		},
	}
	raw, _ := json.Marshal(payload)
	_, _ = w.Write([]byte("event: error\n"))
	_, _ = w.Write([]byte("data: " + string(raw) + "\n\n"))
	flusher.Flush()
}

func writeStreamError(w http.ResponseWriter, flusher http.Flusher, message string) {
	payload := map[string]any{
		"error": map[string]string{
			"code":    "50000",
			"message": message,
		},
	}
	raw, _ := json.Marshal(payload)
	_, _ = w.Write([]byte("event: error\n"))
	_, _ = w.Write([]byte("data: " + string(raw) + "\n\n"))
	flusher.Flush()
}

func writeStreamPolicyError(
	w http.ResponseWriter,
	flusher http.Flusher,
	code string,
	message string,
	hits []policyengine.HitEvent,
) {
	message = policyMessageWithHits(message, hits)
	payload := map[string]any{
		"error": map[string]any{
			"code":    code,
			"message": message,
			"hits":    hits,
		},
	}
	raw, _ := json.Marshal(payload)
	_, _ = w.Write([]byte("event: error\n"))
	_, _ = w.Write([]byte("data: " + string(raw) + "\n\n"))
	flusher.Flush()
}

func policyMessageWithHits(message string, hits []policyengine.HitEvent) string {
	policyIDs := make([]string, 0, len(hits))
	seen := map[string]struct{}{}
	ruleMessages := make([]string, 0, len(hits))
	seenMessage := map[string]struct{}{}
	for _, hit := range hits {
		id := strings.TrimSpace(hit.RuleID)
		if id == "" {
		} else {
			if _, ok := seen[id]; !ok {
				seen[id] = struct{}{}
				policyIDs = append(policyIDs, id)
			}
		}
		msg := strings.TrimSpace(hit.Message)
		if msg == "" {
			continue
		}
		if _, ok := seenMessage[msg]; ok {
			continue
		}
		seenMessage[msg] = struct{}{}
		ruleMessages = append(ruleMessages, msg)
	}
	if len(ruleMessages) > 0 {
		if len(policyIDs) > 0 {
			return fmt.Sprintf("%s：%s（命中策略: %s）", message, strings.Join(ruleMessages, "；"), strings.Join(policyIDs, ", "))
		}
		return fmt.Sprintf("%s：%s", message, strings.Join(ruleMessages, "；"))
	}
	if len(policyIDs) > 0 {
		return fmt.Sprintf("%s（命中策略: %s）", message, strings.Join(policyIDs, ", "))
	}
	return message
}

func (s *Server) settleInterruptedStreamObservedUsage(usage openai.Usage, identity requestIdentity, decision routing.Decision, estimatedInputTokens, partialOutputTokens int, reservedTokens int64, budgetCheck *quota.CheckResult, qctx quota.RequestContext, span spanMeta) {
	s.settleInterruptedStreamUsage(identity, decision, estimatedInputTokens, partialOutputTokens, reservedTokens, budgetCheck, qctx, span, usage)
}
