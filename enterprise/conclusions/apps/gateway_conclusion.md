# AgenticX Enterprise gateway 模块总结

> 结论生成时间：2026-12-02（基于提交 `cd5471bb`）

> 说明：本文档描述 **企业 AI 控制平面网关**（OpenAI 兼容 HTTP 数据面，多 provider 路由 + 治理）。与主仓 `agenticx/gateway`（IM 远程指令网关）、`agenticx/studio/server.py`（FastAPI 服务网关）是完全不同的模块，请勿混淆。本网关灵感借鉴 APIPark / Higress ai-load-balancer，但代码完全自研（`internal/channel/lb_policy.go` 顶部标注 Apache-2.0 NOTICE）。

## 模块定位

`apps/gateway` 是 **AgenticX 企业 AI 控制平面数据面**，Go 1.26 + Chi router 实现，默认监听 `:8088`（`GATEWAY_HTTP_ADDR` 可覆盖）。对外是 OpenAI 兼容的 HTTP 网关，前面挂多 vendor LLM（OpenAI、Anthropic Claude、Google Gemini、Azure OpenAI、AWS Bedrock、DeepSeek、Moonshot、自托管 Ollama / edge-agent），背后是一整套企业治理能力：**三路由决策（local · private-cloud · third-party）**、虚拟模型到真实模型的分层选路、嵌入式 `policy-engine` 与可插拔第三方内容审核、配额与预算追踪、防篡改审计日志（File + Postgres + blake2b 链）、告警分发与事件处置、语义缓存、Wasm 插件链、MCP host + proxy、跨境数据合规、channel/key 两级轮转、出站地址守护、Prometheus 指标 + Pyroscope 性能剖析。核心配置通过 5-10s 轮询 admin-console 热加载；providers/channels/policy/MCP server 在解析失败或已成功加载后的远端 404 时继续服务最后一次可用快照。

## 目录结构（internal/* 真实包）

```
apps/gateway/
├── README.md                  # 构建/运行/环境变量文档（部分内容已陈旧，见"诚实缺口"）
├── Dockerfile                 # 仓库根为构建上下文的 Distroless 多阶段构建，依赖 policy-engine + connector-runtime
├── Dockerfile.dockerignore    # BuildKit allow-list，仅送入网关及两个本地 Go module
├── go.mod                     # go 1.26; chi, jwt, pgx, mysql-driver, redis, prometheus, wazero, fsnotify, blake2b, yaml, connector-runtime
├── cmd/gateway/main.go        # 入口：config.Load → server.New → http.ListenAndServe(srv.Router())
├── scripts/build-image.sh
└── internal/
    ├── server/                # HTTP 层（Server struct, chi 路由注册, 请求生命周期）
    │   ├── server.go              # Server + New() + Router() + handleChatCompletions/handleStream/handleEmbeddings
    │   ├── connector_handlers.go  # /internal/connectors/*（OpenAPI 导入、连接 CRUD，GATEWAY_INTERNAL_TOKEN）
    │   ├── desktop_audit_handlers.go  # POST /v1/desktop/action-audit（PAT desktop:managed → audit）
    │   ├── retrieval_policy.go    # 公开检索签名 + evaluateChatRequestPolicy（PolicyContext 分层策略）
    │   ├── request_timeout.go     # Chi 全局 GATEWAY_REQUEST_TIMEOUT（默认 10m）
    │   ├── protocol_handlers.go   # /v1/messages (Claude) / /v1beta/.../generateContent (Gemini) / /v1/responses
    │   ├── protocol_config.go     # GATEWAY_INBOUND_CLAUDE/GEMINI/RESPONSES 开关
    │   ├── mcp_handlers.go        # MCP host 端点（/mcp/registry、/mcp/{server}/streamable-http|sse|messages）
    │   ├── mcp_proxy_handlers.go  # 通用 MCP 反向代理（/v1/mcp/{server_id}/*）
    │   ├── channel_handlers.go    # /internal/channel-stats、/internal/keypool-stats、probe
    │   ├── channel_relay.go        # useChannelRelay() 判定 + 装配 channel/adaptor/keypool/relay
    │   ├── virtual_quota.go        # 虚拟模型准入计划与真实模型配额结算
    │   ├── moderation.go           # 第三方内容审核接线、审计与降级告警
    │   ├── incident_action_handlers.go # /internal/security/incident-action
    │   ├── plugin_handlers.go     # /internal/plugins（list、reload、upload）
    │   ├── plugin_chain.go         # Wasm hook 在请求/响应/stream-chunk 前后的调用链
    │   ├── cache_handlers.go      # /internal/cache/{reload,evict}
    │   ├── cache_integration.go   # 缓存命中后回放 SSE 的包装
    │   ├── budget_integration.go  # 配额/预算准入 + ReservationReceipt 最终结算
    │   ├── concurrency_lease.go   # 并发租约绑定请求 context、失效中止与缓存写保护
    │   ├── request_diagnostics.go # 流式错误到固定终结原因的安全映射
    │   ├── stream_accounting.go   # 保留上游 usage 或按已输出字符估算中断流用量
    │   ├── trusted_proxy.go       # 仅对可信 socket peer 解析 XFF/X-Real-IP
    │   ├── crossborder_integration.go  # 跨境数据驻留校验
    │   ├── rbac_integration.go    # Scope 检查（workspace:chat 等）
    │   ├── trace_context.go       # Trace-id/Step 头部 → identity
    │   ├── health.go              # /healthz, /readyz
    │   └── init_cache.go          # 装配 cache.Service（可选 Redis L1+L2）
    ├── virtualmodel/          # 租户虚拟模型快照、分层加权计划与上下文传递
    ├── moderation/            # 可插拔 HTTP 内容安全 provider；degraded/strict 语义
    ├── alertdispatch/         # webhook/飞书告警、去重限流、审计链持续自检
    ├── configstatus/          # providers/channels/policy/MCP 生效状态与心跳
    ├── egress/               # MCP/OpenAPI 出站 DNS/IP 判定与 allowlist
    ├── config/config.go       # YAML 配置（HTTPAddr、Models[]、PolicyManifest、AuditDir）+ env 覆盖
    ├── routing/decision.go    # Decider：admin 覆盖 → header 覆盖 → YAML 查表 → 默认
    ├── runtimeconfig/runtimeconfig.go  # 轮询 admin-console providers JSON（5s）；ResolveByModel() → ResolvedRoute
    ├── adaptor/               # 各 vendor 协议 adaptor（OpenAI shape in → vendor wire out）
    │   ├── adaptor.go             # Adaptor 接口
    │   ├── factory.go / factory_for.go  # Factory: openai|claude|gemini|azure|bedrock
    │   ├── openai.go / claude.go / gemini.go / azure.go / bedrock.go
    │   ├── sigv4.go               # AWS SigV4 签名
    │   ├── errors_map.go / metadata.go / stubs.go
    ├── inbound/               # vendor 协议 → OpenAI ChatCompletionRequest 翻译（claude/gemini/responses）
    ├── outbound/              # OpenAI 响应 → vendor 协议（claude/gemini/responses）
    ├── transform/             # tools_mapping、reasoning_effort、thinking-mode 归一化
    ├── openai/                # 共享 OpenAI 请求/响应类型 + 流式 reasoning 状态
    │   ├── types.go               # ChatCompletionRequest + PolicyContext（__policy_context，relay 前剥离）
    │   ├── sse.go                 # 共享 SSE 解码、错误事件与协议终止判定
    │   └── request_compatibility.go  # CompatibleRequest（system 合并、Kimi 模板 wire 修正）
    ├── streamio/              # 流传输共用边界：响应头超时、字节级 idle、单帧/累计缓冲上限
    │   ├── http.go                # DoStream：独立 header timeout，不给整条流设置 client timeout
    │   └── sse.go                 # ReadSSE：context-aware、有界读泵与 SSE 事件拆分
    ├── connectorstore/        # 连接器定义/连接 PG 存储（AES-GCM 凭据列；OpenAPI 导入单源）
    │   ├── store.go / importer.go / connections.go / admin.go / env.go
    ├── provider/              # 旧路径"单 provider"直连（非 channel relay）
    │   ├── provider.go            # ChatProvider 接口
    │   ├── openai_http.go         # OpenAICompatibleProvider（env-key 回退链 → mock）
    │   └── mock.go                # 无 key 时回 mock
    ├── channel/               # 租户级 channel pool + LB + 健康检查
    │   ├── registry.go            # 从 channels.json 或 admin URL 加载，5s 重载；synthesizeFromProviders 向后兼容 providers.json
    │   ├── types.go               # Channel{BaseURL, APIKey, KeyRefs, Weight, Priority, SupportedModels}
    │   ├── picker.go              # Picker, StatsStore（LRU 统计）, AffinityStore（粘性）
    │   ├── lb_policy.go           # LBPolicy: weight / latency_aware / prefix_cache（fnv hash 粘性）
    │   └── probe.go               # Prober：周期 + on-demand 健康探测
    ├── keypool/pool.go        # 每 channel 多 key 轮转，401/429/5xx 后冷却
    ├── relay/executor.go      # 选 channel → adaptor.Call → 双层重试（defaultMaxRetries=2, cooldown=30s），返回 Attempts
    ├── quota/                 # token quota、RPM/TPM/RPD/RPW/RPM/并发、MCP 限速、预算告警
    │   ├── tracker.go             # Tracker（文件 或 PG-backed usage）；remote 10s 缓存
    │   ├── limiter.go / limiter_backend.go  # 内存 limiter
    │   ├── limiter_redis.go       # 分布式 Redis 限流；速率窗口可本地降级
    │   ├── concurrency_lease.go / concurrency_redis.go  # Redis ZSET 共享并发 + 可续约租约
    │   ├── reservation_receipt.go # 准入时捕获实际扣费行、预算收据与并发租约
    │   ├── budget.go / budget_alert_reporter.go  # cost & token 预算 + 告警写 PG
    │   ├── ledger.go / remaining.go / request_count.go / token_window.go / check_request.go
    ├── billing/service.go     # Reserve/Settle/Rollback 包装 quotaTracker（流式专用）
    ├── metering/              # 用量上报 sink（jsonl 或 PG usage_records）+ pricing 表加载
    │   ├── reporter.go            # PG reporter（INSERT usage_records）
    │   ├── sink.go                # Sink 接口 + FileSink
    │   ├── pricing.go / pricing.yaml / pricing_loader.go  # PricingTable + 10s 热加载
    │   ├── trace_reporter.go      # 多步 trace usage 回写
    │   └── usage_normalizer.go
    ├── audit/                 # 防篡改审计日志（blake2b prev_checksum 链）
    │   ├── writer.go              # FileWriter（jsonl + 链）+ Event/Digest/PolicyHit 类型
    │   ├── writer_iface.go        # EventWriter 接口
    │   ├── dual_writer.go         # File + Postgres 双写
    │   ├── pg_writer.go           # pgx INSERT gateway_audit_events
    │   ├── backfill.go            # 启动时把孤儿 file 事件回灌 PG（默认 7 天，GATEWAY_AUDIT_BACKFILL_DAYS）
    │   └── pending.go             # 背压队列
    ├── cache/                 # L1 LRU + L2 语义相似度缓存
    │   ├── service.go             # Service：Lookup / Write 协调（LayerL1/L2/None）
    │   ├── store.go / store_memory.go / store_redis.go
    │   ├── l2.go                  # 语义索引（cosine 阈值）
    │   ├── key.go / entry.go / replay.go / admin_config.go / config.go
    ├── auth/                  # JWT 以外的鉴权（PAT、session scope、吊销）
    │   ├── pat.go                 # PATVerifier（DB 查 + 内存 TTL cache）
    │   ├── session_grant.go       # SessionGrantStore（短期临时 scope）
    │   ├── revocation.go          # PATRevocationStore（从 admin 拉哈希列表）
    │   └── session_revocation.go  # JWT session 即时吊销 + admin 快照轮询
    ├── residency/             # 数据驻留 / 跨境判定
    │   ├── store.go               # ComplianceStore（每租户 policy 快照）
    │   └── judge.go               # JudgeRequest → allow / block / require_approval
    ├── mcp/                   # MCP **proxy**（转发到外部 MCP server + 审计 + 限速）
    │   ├── handler.go             # httputil.ReverseProxy + quota + audit
    │   ├── registry.go / loader.go / parse.go
    ├── mcphost/               # MCP **host**（网关自己说 MCP：echo / openapi backends）
    │   ├── host.go                # Host 编排（resolve + quota + policy + audit + backends）
    │   ├── protocol.go            # JSON-RPC 2.0 + initialize/list/call
    │   ├── transport.go / transport_sse.go  # Streamable-HTTP / SSE 传输
    │   ├── backend.go / backend_echo.go / backend_openapi.go / backend_connector.go / openapi_loader.go
    │   ├── registry.go            # ServerRecord（PG/MySQL；已发布版本钉住工具面）
    │   ├── scopes.go              # CanListTools / CanCallTool
    │   └── types.go
    ├── wasmhost/              # 进程内插件链（wazero + 原生内置）
    │   ├── manager.go             # 发现 / 加载 / 按优先级排序 / fsnotify 热重载
    │   ├── runtime.go             # wazero Runtime 包装
    │   ├── loader.go              # Manifest（yaml）+ Scope / WasmSpec / NativeSpec
    │   ├── types.go               # Plugin 接口（5 hook 点）+ HookContext
    │   └── builtin.go             # KeywordRewrite, AuditTagger, WAFBasic, BearerExtractor
    ├── observability/         # Prometheus 指标 + Pyroscope 剖析
    │   ├── metrics.go             # AI/HTTP/插件指标 + sampled request phase/terminal 指标
    │   ├── request_phases.go      # 固定阶段、白名单终结原因、常量内存采样记录器
    │   └── pyroscope.go           # 可选连续剖析
    ├── database/              # PG(pgx) + MySQL 双方言 DB 句柄（DATABASE_DIALECT）
    │   ├── config.go / dialect.go / handle.go / rebind.go / errors.go
    ├── gwerrors/fingerprint.go  # 错误指纹聚合（/internal/errors）
    └── gatewayinternal/http.go  # HTTPGet 辅助（Bearer token, IsHTTPURL）拉 admin internal API
```

## 请求流（handleChatCompletions 标准生命周期）

`server.go` 的 `Server` 结构体编排一切。`New(cfg, logger)` 装配：database handle（可选 PG/MySQL）、metering sink、providers/virtual-model loader、quota tracker、policy engine、audit writer、cache、MCP host/proxy、channel relay、第三方内容审核、告警分发、审计链自检、配置状态/心跳、wasm manager 与 observability registry。

**`handleChatCompletions` 是标准请求生命周期**：

1. **身份**（`identityFromRequest`）：`agx-pat-*` 走 `PATVerifier`（DB 查 + TTL cache），其余走 RS256 JWT（issuer `agenticx-enterprise-web-portal`，audience `agenticx-web-users`，env `AUTH_JWT_PUBLIC_KEY`，强制 `typ=access`）；JWT 的 `sessionId` 还会经过 `SessionRevocationStore.IsRevoked`
2. **scope 检查**：`hasEffectiveScope(r, identity, "workspace:chat")`，PAT 命中时 `NoteUsed`
3. **路由决策**：`decider.Decide(r, model)` → `Decision{Route, Provider, Endpoint, APIKey, Model, ChannelID}`
4. **跨境合规**：`enforceCrossBorder` 基于 `DataResidency` claim + 租户 policy 决定 allow/block/require_approval
5. **wasm 请求 hook**：`runWasmRequestHooks` 可短路返回（命中即写 audit 后 return）
6. **策略与审核**：本地 `evaluateChatRequestPolicy` 通过后，`enforceModeration` 可按租户外呼内容安全 provider；degraded 默认放行并告警，strict 失败关闭
7. **虚拟模型准入、配额+预算闸门**：`admitVirtual` 先生成真实模型顺序，以首选真实模型预检/预占；`CheckRequest` 返回 `ReservationReceipt`，把实际扣费行、预算收据与并发租约绑定到本次请求，执行后按实际命中模型和原始收据结算
8. **缓存查找**：`tryServeFromCache` 命中即回放 SSE/JSON
9. **执行**：`useChannelRelay()` 为真走 `relay.Executor`；虚拟模型按计划在真实模型之间回退，channel 再按 priority tier → affinity/prefix/latency/weight 选择
10. **响应治理**：本地 response policy、字段级策略和第三方内容审核依次执行；block 返回 `90002`
11. **wasm 响应 hook**：`transformChatResponseJSON`
12. **写缓存 + 审计 + 上报 usage**：审计中的 `Model` 记录真实模型，`routing_policy.requested_model` 保留虚拟模型名

**`handleStream` 结构相同，但本地 policy 与 metering 每 chunk 增量执行**：`StreamDelta.ToolCalls` 原样透传，不进入文本策略；`streamio.DoStream` 与 `openai.ReadSSE` 分离响应头超时、字节级 idle、缓冲上限和协议终止判定。一旦 push 被调用（即使下游写帧失败）即视为已提交，`relay.Executor` 不再换 key、channel 或虚拟模型目标，避免故障转移重复输出。`streamAccounting` 优先保留上游最终 usage；缺失或仅收到全零占位时，按已观察的 content/reasoning/tool-call 字符估算，流中断也会结算已交付工作而非整笔退款。第三方审核在流尾对完整文本执行，随后按实际真实模型结算。

### 策略三通道（核实）

| 通道 | 触发点 | 代码位置 |
|---|---|---|
| **请求前置** | `evaluateChatRequestPolicy` → `evaluatePolicy`（含公开检索分层） | `retrieval_policy.go` / `server.go` |
| **公开检索 warn** | `writePublicRetrievalWarnings`（仅 `ActionWarn`） | `retrieval_policy.go` |
| **响应后置** | `evaluatePolicy(responseContent, makeEvalContext(identity, "response"))` + `applyResponseFieldPolicy` | `server.go` |
| **流式 per-chunk** | `evaluatePolicy(merged, makeEvalContext(identity, "response"))` 在 `push` 回调内 | `server.go` |

## 核心组件分析

### routing 包（`routing/decision.go`）

`Decider.Decide(r, model)` 返回 `Decision{Route, Provider, Endpoint, APIKey, Model, ChannelID}`，决策优先级：**admin runtimeconfig `ResolveByModel` → `x-agenticx-provider` / `x-agenticx-route` 请求头 → YAML `Models[]` 查表 → `DefaultRoute`**。三种路由：`local`（本机 / edge-agent / Ollama）/ `private-cloud`（私有云上游）/ `third-party`（公有 LLM）。

### adaptor + provider（两路并存）

1. **旧路径：直连 `provider.OpenAICompatibleProvider`** —— 用 `Decision.Endpoint` + `Decision.APIKey` 直连；env-key 回退链：`<PROVIDER>_API_KEY` → `LLM_API_KEY` → mock
2. **新路径：`relay.Executor` 中继**（`useChannelRelay()` 为真时启用，`channel_relay.go:18`）—— `channel.Picker.PickWithPrefix` 选 channel → `keypool.Pool` 拿 key → `adaptor.Factory.For(ch)` 返回 `OpenAIAdaptor`/`ClaudeAdaptor`/`GeminiAdaptor`/`AzureAdaptor`/`BedrockAdaptor` 之一；**双层重试**（`executor.go`）：外层 `IsChannelRetryable` 决定换 channel（`defaultMaxRetries=2`，`cooldown=30s`），内层 `IsKeyRetryable` 决定换 key（401/403/429/5xx、net error、超时）

### channel + keypool

- `channel.Registry` —— 租户级 channel 快照，5s 重载；`synthesizeFromProviders` 直接基于 `runtimeconfig.Loader.Providers()` 内存快照合成兼容 Channel，远程 provider 同样适用
- `channel.Picker` —— 先只保留最小 `Priority` 的可用层，再在层内执行 `weight` / `latency_aware` / `prefix_cache` 与 affinity；高优先级层冷却或排除后才落到下一层，`PickDecision.Priority` 进入审计
- `channel.Prober` —— 周期 + on-demand 健康探测
- `keypool.Pool` —— 每 channel 多 key 轮转，失败后冷却

### virtualmodel

- `virtualmodel.Loader` 每 5s 拉取 `GATEWAY_REMOTE_VIRTUAL_MODELS_URL`，解析失败或成功加载后的 404 保留最后可用快照
- `virtualmodel.Plan` 在最低可用 priority 层按 weight 选首个真实模型，其余目标按 priority 与声明顺序构成回退序列；`virtualmodel.WithPlan` 保证配额预检与 relay 执行复用同一计划
- 虚拟模型只有在当前目标无可路由 channel 时切换目标；流式一旦提交输出则停止所有后续回退

### cache 包（两层，`cache/service.go`）

- **L1 精确匹配 LRU**（`store_memory.go` 内存或 `store_redis.go` Redis）
- **L2 语义相似度**（`l2.go` cosine 阈值匹配 prompt 向量）
- `Service.Lookup` 返回 `LookupResult{Layer: LayerL1|LayerL2|LayerNone}`；遵循 per-model allow-list；`replay.go` 从缓存的 stream entry 重构 SSE chunks

### quota + billing

- `quota.Tracker`（`tracker.go`）—— 多维度限制：`MonthlyTokens` / `DailyTokens` / `WeeklyTokens` / `TPM` / `RPM` / `MaxConcurrency` / `ToolCallsPerMinute` / `RequestsPerDay/Week/Month`；`Config.agents` + `RequestContext.AgentID` 可走分身/Agent 级规则（`appliedAgentRule`）；remote URL 10s 缓存
- `quota.RedisLimiter`（`limiter_redis.go`）—— RPM/TPM 分布式 fixed-window Lua（key 前缀 `agx-gateway-rl:`，60s 窗口）；速率窗口在 Redis 故障时仍可回退进程内
- **共享并发租约**（`concurrency_lease.go` / `concurrency_redis.go`）—— `AcquireConcurrencyLease` 用 Redis ZSET + Redis 服务端时间原子清理过期 owner、准入并续约；默认 TTL 45s、10s 续约，并以最后成功续约的安全截止时间为准。`ConcurrencyLease.Bind` 用 `context.WithCancelCause` 把租约丢失传播为 `ErrConcurrencyLeaseLost`；缓存、非流和流式写出前均复查，返回 `50301`（共享存储不可用）或 `50302`（已取得租约后失效）。配置了 Redis 但共享并发存储不可用时并发准入 fail-closed；未配置 Redis 时明确退化为每进程并发
- **预算 v2**（`budget.go`，`budgetConfigVersion = 2`）—— 同时评估 `companyLimits`（公司月硬顶）→ tenant → dept → user / group（`groups` + `userGroups`，同 unit/period 取最严）多层；远程配置按租户缓存，拉取时附加 `X-AgenticX-Tenant-Id`（`HTTPGetWithHeaders`）。`GATEWAY_BUDGET_BACKEND=database` 时走 PG ledger（`gateway_budget_usage` + `BudgetReceipt` 多行预占/结算，`budget_database.go`），配置或存储不可用 **fail-closed**；文件模式仍保留历史 fail-open
- `Tracker.RemainingBudget` —— 查询 company/tenant/dept 共享预算余量（`remaining.go`）
- `quota.BudgetAlertReporter` —— 预算告警写 PG
- `ReservationReceipt`（`reservation_receipt.go`）—— 准入时保存 day/week/month 实际预占行的 `PoolKey` 或 user/month、period、reserve ID 与规则快照，并持有 `BudgetReceipt`/`ConcurrencyLease`；`FinishReservation` 首次选择实际 tokens/cost 后结果不可变，逐行幂等重试未完成结算。PG `PGPoolCounter.finishReservation` 只按原 reserve ID 调整已存在扣费，避免规则变化、跨周期或丢失提交确认后结算到错误行
- `billing.Service` —— **Reserve/Settle/Rollback 三段式**：`ReserveContext` 产生并传递原始 `ReservationReceipt`；成功、缓存命中、策略中止和传输中断都从同一收据最终化，`ReleaseContext` 精确释放该请求的并发租约。流式 usage 的全零占位不会覆盖已观察输出

### audit 包（防篡改，`audit/writer.go`）

`audit.Event` 字段非常宽：tenant / user / model / route / channel / channel_key_ref / tokens / latency / policy hits / cache layer / MCP 字段 / **connector_execution_id / connector_action_id / connector_connection_id** / 跨境字段 / 插件链 / **blake2b prev_checksum 链**；Desktop 侧 `POST /v1/desktop/action-audit` 写入 `event_type=desktop_agent_action`（`client_type=near-desktop`）。

- **哈希链实现**（`writer.go:124`）：`blake2b.Sum512(prevChecksum + "|" + rawEvent)`，截取前 64 hex 字符（256-bit）作为 `Checksum`；首条事件 `PrevChecksum = "GENESIS"`；`ChecksumVersion = "v2"`
- `FileWriter` —— 按日 `audit-YYYYMMDD.jsonl` 落盘 + 哈希链
- `DualWriter` —— File + Postgres 双写
- `pg_writer.go` —— pgx INSERT `gateway_audit_events` 表
- `backfill.go` —— 启动时把孤儿 file 事件回灌 PG（默认 7 天，`GATEWAY_AUDIT_BACKFILL_DAYS`），保证最终一致
- `alertdispatch.VerifyAuditChain` 周期重算跨行/跨文件 checksum；断链由 `StartChainCheck` 触发 CRITICAL 告警
- `alert_dispatch` 与 `incident_action` 有独立载荷；事件处置端点遵循“先写防篡改审计，再执行本副本即时吊销”

### moderation + alertdispatch

- `moderation.Service.Enforce` 按租户配置调用通用 HTTP JSON provider；未配置租户零外呼。provider 故障时默认 degraded（本地规则继续、发 CRITICAL 告警），`mode=strict` 时合成 `moderation_strict_fail_closed` block hit
- 审核命中被提升为带 `Category` 的 `policyengine.HitEvent`，贯穿 `90001/90002` 与 `audit.PolicyHit.Category`
- `alertdispatch.Dispatcher` 支持通用 webhook 和飞书 interactive card，按 severity 过滤、DedupKey 窗口去重、通道滑动窗口限流；发送结果写 `alert_dispatch` 审计事件
- `POST /internal/security/incident-action` 支持 `terminate_session`、`revoke_pat`、`disable_user`、`block_model`；前两项在审计成功后即时写本副本吊销状态，后两项只记录，持久化执行由控制台负责

### mcp + mcphost（双模 MCP）

- **`mcp` = MCP 代理模式**（`mcp/handler.go`）：`Handler` 是 `httputil.ReverseProxy`，重写 auth header，调 quota，响应后写审计；出站拨号经过 `egress` 守护
- **`mcphost` = MCP host 模式**（`mcphost/host.go`）：`BackendOpenAPI` 的 HTTP 调用同样受 `egress` 守护；托管 server 若有 `published_version_id`，工具与 backend config 只读 `mcp_server_versions` 的 published 版本，不回落草稿表或重新从 OpenAPI 推导
- SSE session 在配置 `GATEWAY_MCP_SESSION_SECRET` 后使用 HMAC 签名的 `v1.<payload>.<mac>` ID，可跨副本验证；未配置时保持进程本地会话并记录警告
- **`BackendConnector`**（需 PG）：五个发现型工具 + `execute_action` 调 `connector-runtime` Executor；每工具配额 + policy + 审计（含 connector_* 字段）

### wasmhost 包（插件链，`wasmhost/`）

- `Manager` 在 root dir 下发现 manifests，加载 wazero Wasm 模块和原生 builtins，`fsnotify` 热重载（`manager.go:97`）
- 原生 builtins（`builtin.go`）：`KeywordRewritePlugin`、`AuditTaggerPlugin`、`WAFBasicPlugin`、`BearerExtractorPlugin`
- `Plugin` 接口 5 个 hook 点（`types.go:46`）：`OnRequestHeaders` / `OnRequestBody` / `OnResponseHeaders` / `OnResponseBody` / `OnStreamChunk`
- 插件失败自动 disable，不影响主流程

### residency + auth

- `residency.ComplianceStore` + `judge.go` —— 基于 `DataResidency` claim + 租户 policy 决定 `allow` / `block` / `require_approval`
- `auth.PATVerifier` —— `agx-pat-*` token，DB 查询 + TTL cache（`GATEWAY_PAT_CACHE_TTL` 默认 5s）
- `SessionGrantStore` —— 短期临时 scope
- `PATRevocationStore` —— 从 admin 拉哈希列表（近实时吊销）
- `SessionRevocationStore` —— `terminate_session` 本副本即时生效，并按 `GATEWAY_REMOTE_SESSION_REVOCATION_URL` 5s 缓存轮询快照，JWT 请求在 `identityFromRequest` 阶段返回 `auth:session_revoked`

### observability + metering

- `observability.Registry` 在既有 AI/HTTP/插件指标外增加 `gateway_config_apply_failures_total{domain}` 与 `gateway_config_last_success_timestamp_seconds{domain}`
- **有界请求阶段诊断**（`request_phases.go` / `request_diagnostics.go`）—— `GATEWAY_REQUEST_DIAGNOSTICS_SAMPLE_EVERY=N` 按进程固定序列采样（默认关闭），每个采样请求仅保存 admission wait、upstream start、response headers、first body byte、first content 五个固定值与总时长，重复阶段不覆盖、时长封顶 24h；终结原因严格白名单化，不保留 error、正文、URL 或任意请求属性。`Finish` 最多写一条 `gateway.request_phases` 日志，并复用固定字段向 trace metadata 暴露快照
- Prometheus 新增采样指标 `agx_gateway_request_phase_seconds{phase}` 与 `agx_gateway_request_terminal_total{reason}`；标签均来自闭集，不能当作全量请求计数
- `GET /internal/config-status` 返回 providers/channels/policy/mcp_servers 四域的来源、内容哈希、版本、生效/检查时间与连续失败；`configstatus.StartHeartbeat` 可每 30s POST 同一结构到 `GATEWAY_ADMIN_HEARTBEAT_URL`
- 可选 Pyroscope 连续剖析
- `metering.Reporter`（`reporter.go`）写 `UsageRecord` 到 PG `usage_records` 表，回退 `FileSink` jsonl

## 外部依赖与集成点

**Go 依赖**（`go.mod`）：`chi/v5` · `golang-jwt/jwt/v5` · `jackc/pgx/v5` · `go-sql-driver/mysql` · `redis/go-redis/v9` · `prometheus/client_golang` · `tetratelabs/wazero` · `fsnotify` · `golang.org/x/crypto` · `gopkg.in/yaml.v3` · `github.com/agenticx/connector-runtime` · `alicebob/miniredis/v2`（测试）。

**本地 replace**：`policy-engine → ../../packages/policy-engine`；`connector-runtime → ../../../connector-runtime`。

**数据库**：`database/` 包支持 **PostgreSQL（pgx）与 MySQL 双方言**（`dialect.go`，`DATABASE_DIALECT` env 控制，默认 postgres）。PG 表：`usage_records`（metering）、`gateway_audit_events`（audit，与 IAM CRUD 用的 `audit_events` **分表**）、`gateway_budget_usage` / budget ledger（`GATEWAY_BUDGET_BACKEND=database`）、`connector_definitions` / `connector_connections`、PAT / session_grants / compliance。Redis：分布式限流、cache L1/L2。本地 `.runtime/` jsonl：优雅降级兜底。

**与 admin-console 的内部集成**（通过 `GATEWAY_INTERNAL_TOKEN` Bearer 鉴权的 HTTP(S) GET/POST，`gatewayinternal/http.go`）：

| 环境变量 | 用途 | 刷新 |
|---|---|---|
| `GATEWAY_REMOTE_POLICY_SNAPSHOT_URL` | 哈希 diff 热重载 policy | 5s（`GATEWAY_POLICY_REMOTE_RELOAD_INTERVAL`） |
| `GATEWAY_REMOTE_PROVIDERS_URL` | 等价 `providers.json` | 5s |
| `GATEWAY_REMOTE_QUOTA_CONFIG_URL` | 等价 `quotas.json` | 10s |
| `GATEWAY_REMOTE_PRICING_CONFIG_URL` | 计价快照 | 10s |
| `GATEWAY_REMOTE_BUDGET_CONFIG_URL` | 成本/词元预算（v2；可按 `X-AgenticX-Tenant-Id` 分租户） | 10s |
| `GATEWAY_REMOTE_VIRTUAL_MODELS_URL` | 虚拟模型快照；未配置时虚拟模型名按普通模型透传 | 5s |
| `GATEWAY_BUDGET_BACKEND` | `database` 启用 PG budget ledger（否则文件 fail-open） | — |
| `GATEWAY_CONNECTOR_MASTER_KEY` | 连接器连接凭据 AES 主密钥（base64 32B） | — |
| `GATEWAY_CONNECTOR_ALLOW_PRIVATE_NETWORK` | 连接器上游私网/环回放行 | — |
| `GATEWAY_REQUEST_TIMEOUT` | 全局 HTTP 请求 context 超时（默认 10m） | — |
| `GATEWAY_STREAM_HEADER_TIMEOUT` / `GATEWAY_STREAM_IDLE_TIMEOUT` / `GATEWAY_STREAM_SCANNER_MAX_BUFFER_MB` | 流式响应头等待、字节空闲与单帧/累计载荷上限 | 调用时/适配器初始化 |
| `GATEWAY_REQUEST_DIAGNOSTICS_SAMPLE_EVERY` | 有界请求阶段诊断采样频率；缺失/0/无效/超过 1000000 均关闭 | 启动时 |
| `GATEWAY_TRUSTED_PROXY_CIDRS` | 可信入口代理 IP/CIDR；覆盖 YAML `trusted_proxy_cidrs`，空值关闭 | 启动时 |
| `GATEWAY_REMOTE_PAT_REVOCATION_URL` | 吊销 hash 列表 | 按需 |
| `GATEWAY_REMOTE_SESSION_REVOCATION_URL` | JWT session 吊销快照 | 调用时按 5s TTL 刷新 |
| `GATEWAY_REMOTE_SESSION_GRANTS_URL` | 会话临时 scope | 按需 |
| `GATEWAY_REMOTE_COMPLIANCE_URL` | 数据驻留 / 跨境策略 | 按需 |
| `GATEWAY_REMOTE_CHANNELS_URL` | channel 列表 | 5s |
| `GATEWAY_ADMIN_MODERATION_FILE` | 每租户第三方内容审核配置 | 10s |
| `GATEWAY_ADMIN_ALERTS_FILE` | 每租户 webhook/飞书告警通道 | 10s |
| `GATEWAY_EGRESS_GUARD_MODE` / `GATEWAY_EGRESS_ALLOWLIST` | MCP proxy/OpenAPI backend 出站守护（默认 audit） | 启动时 |
| `GATEWAY_MCP_SESSION_SECRET` / `GATEWAY_MCP_SESSION_TTL` | MCP SSE 跨副本签名会话（TTL 默认 24h） | 启动/签发时 |
| `GATEWAY_ADMIN_HEARTBEAT_URL` | 网关配置生效状态回传 admin | 30s |

**上游 LLM provider**：OpenAI、DeepSeek、Moonshot (Kimi)、Anthropic Claude Messages、Google Gemini、Azure OpenAI、AWS Bedrock (SigV4)、自托管 OpenAI 兼容（Ollama、edge-agent）。

**入站鉴权**：RS256 JWT（issuer `agenticx-enterprise-web-portal`，audience `agenticx-web-users`，`AUTH_JWT_PUBLIC_KEY`）+ PAT tokens（`agx-pat-*` 前缀）。

**客户端地址边界**：`trustedProxyRealIP` 默认不信任转发头；仅 socket peer 命中 `TrustedProxyCIDRs` 时才从右向左解析 `X-Forwarded-For`，停在第一个不可信 hop，不存在 XFF 时才接受单值 `X-Real-IP`。非法地址、zone、mapped IPv4 异常前缀及 `/0` 会拒绝配置或保留原连接来源。

**容器构建**：`Dockerfile` 以仓库根为 context，Go 1.26 builder 同时复制 `enterprise/packages/policy-engine` 与根级 `connector-runtime`；同目录 `Dockerfile.dockerignore` 用 allow-list 缩小上下文。`scripts/build-image.sh` 已同步改用仓库根构建。

## 显著的设计模式

| 模式 | 体现 |
|---|---|
| **Adaptor 模式** | `adaptor.Adaptor` 接口统一 vendor 协议；OpenAI 请求形状是规范的内部模型，`inbound/outbound/transform` 在边界翻译 Claude/Gemini/Responses |
| **两层执行路径并存** | 旧 `provider.ChatProvider` 直连 vs 新 `relay.Executor` + `channel.Picker` + `keypool.Pool`；都产出相同的 `openai.ChatCompletionResponse` |
| **Middleware/Hook 链** | wasm 插件通过 5 个 hook 点（`OnRequestHeaders/Body`、`OnResponseHeaders/Body`、`OnStreamChunk`）执行；policy engine 在前置/per-chunk/后置三阶段评估 |
| **最后可用快照** | providers/channels/policy/MCP server/virtual model 在解析失败或已成功加载后的远端 404 时保留旧快照，并将核心四域失败暴露到 config status |
| **优雅降级** | 每个外部依赖可选：无 PG → file sink；无 Redis → 内存 limiter；无 key → mock；无 remote URL → 本地 JSON；无 Pyroscope env → 跳过 |
| **防篡改审计链** | 每个 `Event` 携带 `prev_checksum` + `checksum`（blake2b-512 截 256-bit），首条 `GENESIS`，支持事后完整性校验 |
| **Reserve/Settle 配额对账** | 流式开始 `ReserveContext` 预占，结束 `SettleContext(reserved, actual)` 对账，错误 `RollbackContext`——解决流式 token 数估算偏差 |
| **原始收据最终化** | `ReservationReceipt` 捕获准入时真实扣费行/period/reserve ID、预算收据与并发租约；终态不可变且逐行幂等，规则热变更或跨周期不会把结算导向新行 |
| **可续约共享并发** | Redis ZSET owner 租约跨副本控制并发；续约失效通过 cancel cause 中止请求，所有响应路径在写出前复查 |
| **Virtual + Channel + Key 分层容错** | 虚拟目标按 priority/weight 计划，channel 按 priority tier 与 LB 选取，key 在 channel 内轮转；流式输出提交后禁止再切换 |
| **有界低基数诊断** | 按请求采样，仅记录固定阶段与白名单终态；常量内存、固定 Prometheus labels，不收集内容或任意维度 |
| **可信代理链** | 默认使用 TCP peer；只有受信入口代理可影响来源地址，并从右向左剥离可信 hop |
| **先审计后处置** | `handleInternalIncidentAction` 只有在 `incident_action` 成功写链后才执行本副本 PAT/session 吊销 |
| **多协议入站** | 同一内部管线服务 OpenAI chat/embeddings、Claude Messages、Gemini generateContent (流+非流)、OpenAI Responses API —— 在入站边界翻译，由 `GATEWAY_INBOUND_*` 开关按需启用 |

## 与 admin-console / policy-engine 的关系

| 关联 | 形态 | 说明 |
|---|---|---|
| `apps/admin-console` | 配置源（snapshot 拉取）| admin 是网关运行时配置的**唯一源头**；网关 5-10s 轮询其 `/api/internal/*`；admin 发布的 `policy-snapshot.json` 默认落 `enterprise/.runtime/admin/`，网关 `DefaultBudgetConfigPath` 等相对 `../../.runtime/admin/` 读取 |
| `apps/web-portal` | 间接 | portal 通过 admin 控制网关；其 SSO JWT 由网关验证；portal `/api/chat/completions` 反向代理时填 `x-agenticx-provider` 头 |
| `apps/edge-agent` | 上游（local route）/ 反向调用方 | 默认 `local` 路由指向 `http://127.0.0.1:11434/v1`（Ollama 风格），`edge-agent` 在默认 `Models[]` 中只是 provider 名；edge-agent v0.2（沙箱 + trace MVP，`127.0.0.1:7420`）的 model step 反向经网关转发并带 `X-AgenticX-Trace-Id` / `X-AgenticX-Trace-Step`，**网关侧没有专门对接 edge-agent sidecar 的代码路径** |
| `packages/policy-engine` | Go 包 replace 引入 | 嵌入在网关进程内做 PII / 敏感词 / 字段级脱敏；**不嵌入 LiteLLM**，上游模型调用走 Go 标准库 `net/http` 的 OpenAI 兼容客户端 |
| `plugins/moderation-*` / `plugins/wasm-*` | 策略规则 / wasm 插件 | policy 通过 manifest glob 装载；wasm 由 `wasmhost.Manager` 装载 |

**策略快照路径一致性**（重要排障点）：admin 发布的 `policy-snapshot.json` 默认在 `enterprise/.runtime/admin/`；网关进程读到的是否为**同一路径**取决于默认配额根（`quota.DefaultBudgetConfigPath` 等相对 `../../.runtime/`）。若误指仓库根 `.runtime` 会导致网关长期空快照、表现为「规则已保存/发布但前台仍不拦截」。

## 当前能力矩阵（v 当前）

| 能力 | 状态 |
|---|---|
| OpenAI 兼容 chat / embeddings | ✅ |
| 多 vendor adaptor（OpenAI/Claude/Gemini/Azure/Bedrock + SigV4） | ✅ |
| 多协议入站（Claude Messages / Gemini generateContent / Responses，按 env 开关） | ✅ |
| 三路由决策（local/private-cloud/third-party） | ✅ |
| 虚拟模型（priority/weight/可用性回退）+ 真实模型配额归集 | ✅ |
| Channel priority tier + KeyPool + 双层重试 + 健康探测 + LB | ✅ |
| L1 内存/Redis + L2 语义缓存 + SSE 回放 | ✅ |
| Wasm 插件链（wazero + 4 原生 builtin，5 hook 点，fsnotify 热重载） | ✅ |
| MCP host/proxy + published version 工具面 + SSE 跨副本签名 session | ✅ |
| MCP/OpenAPI 出站地址守护（audit/enforce + allowlist） | ✅ |
| Policy engine 字段级脱敏 + RBAC scope | ✅ |
| 第三方内容审核（degraded/strict）+ category 回显 | ✅（按租户配置） |
| 防篡改审计链（blake2b-512→256）+ File+PG 双写 + backfill | ✅ |
| 告警分发（webhook/飞书、去重、过滤、限流）+ 审计链持续自检 | ✅ |
| 事件处置（PAT/session 即时吊销；用户/模型动作留痕） | ✅ |
| 跨境数据驻留判定（allow/block/require_approval） | ✅ |
| 多维度配额（tokens/RPM/TPM/RPD/RPW/RPM/并发/MCP 限速）+ Redis 分布式限流 | ✅ |
| Redis 跨副本并发可续约租约 + 租约失效中止 | ✅（未配置 Redis 时仅每进程并发） |
| Agent 维度配额（`Config.agents` / `AgentID`） | ✅ |
| 预算 v2 多层（company/tenant/dept/user/group）+ PG ledger 可选 fail-closed | ✅（需 `GATEWAY_BUDGET_BACKEND=database` + 迁移表） |
| 连接器 OpenAPI 导入 + MCP connector backend + 内部管理 API | ✅（需 PG + 主密钥） |
| Desktop 托管动作审计上报（`/v1/desktop/action-audit`） | ✅ |
| 公开检索分层策略（签名 `PolicyContext`） | ✅ |
| 全局请求超时（`GATEWAY_REQUEST_TIMEOUT`） | ✅ |
| ReservationReceipt 准入收据 + 流式/缓存/中断统一最终化 | ✅ |
| PAT + Session Grant + PAT/session 近实时吊销 | ✅ |
| Prometheus 指标 + 有界请求阶段诊断 + 配置生效状态/心跳 + Pyroscope 连续剖析 | ✅ |
| 可信代理来源地址解析（默认不信任转发头） | ✅ |
| 配置热重载与最后可用快照保护 | ✅ |
| 优雅降级（无 PG/Redis/key 均可工作） | ✅ |
| PG + MySQL 双数据库方言 | ✅ |

## 诚实缺口（据代码核实）

1. **policy-engine 规则种类有限**：`packages/policy-engine/types.go:5` 仅定义 4 种 `RuleKind` —— `keyword` / `regex` / `pii` / `field`，**不含 `keyword-list`**；Go `loader.go` 的 `Extends` 字段是**单字符串**（`types.go:43`），自定义 manifest 用数组会反序列化失败或只取首项。
2. **PII 基线仅 5 类**：`engine.go:192` 的 `baselinePIIRegex` 只覆盖 `mobile` / `email` / `id-card` / `bank-card` / `api-key`。**"17 种密钥检测"仍留在 AgenticX Python 框架，未进 Go 网关**——客户方案中如需完整密钥扫描，需明确这不在网关侧。
3. **文本 Evaluate 不处理 field 规则**：`engine.go:75` 的 `EvaluateWithContext` 只 switch `keyword/regex/pii`；`field` 规则需经 `fields.go:25` 的 `EvaluateJSONFields` 单独入口（`server.go` 的 `applyResponseFieldPolicy` 已正确分流调用）。
4. **README 部分内容陈旧**：`README.md:9` 称审计写 "ClickHouse / 本地文件"，但实际代码写 PG `gateway_audit_events`（或 jsonl），**无 ClickHouse 集成**；`README.md:15` 称 "Go 1.22+"，`go.mod` 已为 `go 1.26.0`。
5. **edge-agent 侧未硬接**：默认 `local` 路由指向 Ollama 风格的 `http://127.0.0.1:11434/v1`；`enterprise/apps/edge-agent` 已是 v0.2 MVP（沙箱执行 + trace，见 [edge-agent_conclusion.md](edge-agent_conclusion.md)），但 Desktop 尚未接线，网关进程内也**没有**专门对接 edge-agent sidecar 的代码路径，描述端侧闭环时宜用「本地后端服务」等中性措辞。
6. **配额与预算的「控制面」仍偏 admin 发布 + 网关执行**：网关侧已支持 `users` / `departments` / `apiTokens` / `agents` 配额，以及预算 v2 的 company/tenant/dept/user/group 多层（PG ledger 模式 fail-closed）；但 admin-console「额度控制」页仍以查询/展示为主，远程 budget 拉取依赖 admin 按租户返回正确 bundle——**不可仅凭 UI 现状口头承诺「部门/用户级 TPM 已在控制台可配」**。
7. **事件处置并非全部由网关执行**：`terminate_session` 与 `revoke_pat` 只即时更新当前网关副本，跨副本/重启依赖控制台快照；`disable_user` 与 `block_model` 在网关仅写 `incident_action` 审计，真正持久化由控制台负责。
8. **配置状态只覆盖四个核心域**：`configstatus.FillCoreDomains` 固定为 providers/channels/policy/mcp_servers；虚拟模型、moderation 与 alert channel 的加载状态不会出现在 `/internal/config-status` 或 heartbeat。
9. **出站守护覆盖面有限**：`egress.NewHTTPClient` 已接入 MCP proxy 与 hosted OpenAPI backend，但第三方 moderation provider 仍使用普通 `http.Client`，不要把 `GATEWAY_EGRESS_GUARD_MODE` 描述成所有网关外呼的统一防线。
