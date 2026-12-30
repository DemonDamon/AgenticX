# AGW-11 路由规则、能力过滤与会话保持

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw11-14-routing`，提交 `269faa96d`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

虚拟模型在授权之后按能力过滤、会话保持、五种互斥路由规则选出目标顺序；失败可进入一次备用虚拟模型；每次请求把选模决策写入审计 `routing_policy`。旧快照缺新字段时保持现有权重行为。

## 2. 根因与证据

对应主规划 B-01、B-02、B-03、B-04、B-05 与 AGW-11。五种路由、能力过滤、模型级会话保持、备用组和决策日志都还没接到选模入口。AGW-13 只交付了 `internal/taskclass`，FR-3 与 FR-4 的网关侧留给本期。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 虚拟模型快照只有 tenantId/name/displayName/enabled/targets | `enterprise/apps/gateway/internal/virtualmodel/plan.go` `Model`、`Target` | 9 至 24 |
| `Plan` 只做最低优先级层内加权抽样，其余按优先级稳定排序 | 同上 `Plan` | 38 至 82 |
| 加载器解析 `virtualModels` 数组，旧 JSON 无新字段 | `enterprise/apps/gateway/internal/virtualmodel/loader.go` `reload`、`Plan` | 119 至 166 |
| 三入口在额度预留前调用 `admitVirtual(tenantID, requested)`，不读请求头与消息 | `internal/server/virtual_quota.go` `admitVirtual`；`server.go` `handleChatCompletions`；`protocol_handlers.go` `dispatchProtocol` | virtual_quota 28 至 41；server 900 至 902；protocol 160 至 162 |
| 虚拟模型失败切换只认无渠道或 `IsChannelRetryable`，上限 `maxModelSwitches` | `internal/relay/executor.go` `completeVirtual`、`streamVirtual`、`switchableVirtual` | 117 至 142、281 至 317 |
| 流式已向客户端输出后不换模型 | 同上 `streamVirtual` 的 `emitted` 守卫 | 290 至 307 |
| PAT 模型授权在选模之前，校验的是请求里的虚拟名 | `internal/server/model_access.go` `enforceModelAccess` | 13 至 32 |
| 能力字段已在供应商快照：模态、上下文、工具调用、思考、结构化输出、倍率 | `internal/runtimeconfig/runtimeconfig.go` `ProviderModel` | 33 至 48 |
| `ResolveByModel` 只返回路由，不返回能力字段 | 同上 `ResolveByModel` | 254 至 304 |
| 渠道统计只有总时延环、成功/失败计数，没有首字时间和每字时间 | `internal/channel/picker.go` `StatsStore`、`RecordSuccess` | 292 至 393 |
| 渠道亲和键是 `sessionID::model`，不含租户与凭证主体 | 同上 `AffinityStore`、`affinityKey` | 441 至 457 |
| 任务分类包已存在，网关选路未调用 | `internal/taskclass/classifier.go` `Classifier`；全仓检索选路侧无 `taskclass` 引用 | classifier 全文件 |
| HTTP 小模型分类器直连外部端点，不走网关计量 | `internal/taskclass/http.go` `HTTPClassifier` | 59 至 80 |
| 审计已有 `routing_policy` JSON，虚拟名写入 `requested_model` | `internal/audit/writer.go` `Event.RoutingPolicy`；`internal/server/channel_relay.go` `annotateVirtualModelAudit` | writer 110；channel_relay 104 至 129 |
| 管理台审计详情展示策略命中与原始 JSON，`AuditEvent` 类型没有 `routing_policy` 字段 | `enterprise/apps/admin-console/src/app/audit/audit-page.tsx`；`enterprise/packages/core-api/src/audit.ts` `AuditEvent` | audit-page 756 至 788；audit.ts 30 至 76 |
| 虚拟模型表只有 name/display/enabled/targets | `enterprise/packages/db-schema/src/schema/runtime-config.ts` `enterpriseRuntimeVirtualModels` | 222 至 236 |
| 管理台校验与编辑页只处理名称、显示名、启用、目标权重与优先级 | `admin-console/src/lib/virtual-models-shared.ts` `validateVirtualModelInput`；`_sections/virtual-models.tsx` | shared 27 至 73；tsx 96 至 106 |
| 内部快照只下发 tenantId/name/displayName/enabled/targets | `admin-console/src/app/api/internal/virtual-models/route.ts` | 14 至 20 |
| 最新迁移 PG `0094`、MySQL `0068`；inventory 断言 journal 94 条、磁盘 SQL 96 个 | `drizzle/meta/_journal.json`；`migration-inventory.test.ts` | journal 末条；inventory 16 至 42 |
| 共享存储读取 `GATEWAY_REDIS_URL` 再 `REDIS_URL`，失败退回进程内 | `internal/channel/circuit_store.go` `NewRedisCircuitBackendFromEnv`、`redisURLFromEnv` | 104 至 122 |

主规划 AGW-11 FR-5 写「状态存 Redis，不可用时退回无会话保持」。本期按实施指令改为：有共享存储则写入共享存储，无 Redis 时进程内保持会话，并在本节与 Out of scope 写明。多副本在无 Redis 时各进程各自保持，不宣称跨副本一致。

## 3. In scope / Out of scope

### In scope

- 双方言扩展 `enterprise_runtime_virtual_models`：路由规则、会话保持开关、空闲秒数、会话头列表、备用虚拟模型名；`targets` JSON 增加可选 `scenes`。
- 管理台虚拟模型编辑页与保存校验同步这些字段；文案中文化；保存时拒绝成本规则缺倍率、任务场景重叠、备用成环、自引用。
- 网关快照向后兼容：缺新字段时 `routeRule=weight`，会话保持关闭，无备用。
- 选模管线落在 `internal/virtualmodel`，由 `admitVirtual` 调用。顺序固定为：模型授权（入口已做）→ 能力过滤 → 密级过滤钩子（本期恒通过，留给 AGW-14）→ 会话保持 → 路由规则 → 返回顺序供额度预留。
- 五种互斥规则：`weight`、`priority`、`cost`、`latency`、`task`。
- 会话保持：可配置请求头，缺省六个头；无头时用前 4 条消息前缀；键含租户与凭证主体；空闲 1 至 86400 秒，缺省 3600；过期重选；已输出后不换模型。
- 备用虚拟模型最多进入一次；切换沿用 `switchableVirtual` 与 `GATEWAY_VIRTUAL_MAX_MODEL_SWITCHES`。
- 时延统计扩展渠道 `StatsStore`：首字毫秒、每字毫秒、成功率；样本不足时在候选间均衡。
- 任务规则消费 `taskclass.Classifier`，不改分类语义。小模型分类调用走既有 `metering.ReportAsync`，并带分类旁路标记，禁止再次触发任务场景路由。
- 决策字段写入现有审计事件的 `routing_policy` JSON。
- 三入口（`/v1/chat/completions`、`/v1/messages`、`/v1/responses`）都走同一 `admitVirtual`。

### Out of scope

- 不改 `internal/taskclass` 的分类规则、置信度阈值和语料。
- 不改 `internal/mcphost`、`internal/wasmhost`。
- 不改 `internal/modelaccess` 的匹配语义；授权仍只校验请求中的虚拟名。
- 不实现 AGW-14 的密级过滤；管线预留 `Classification` 字段，空字符串时该步不过滤。
- 不把地域跨境判定并入选模（跨境拦截仍走现有 `enforceCrossBorder`）。
- 管理台审计页与 `packages/core-api` 的 `AuditEvent` 不在本任务文件边界内。决策写入网关审计 `routing_policy`；管理台按请求查看决策详情延期，原始 JSON 页若已展示完整事件则可间接看到。
- 管理台策略规则编辑页不在边界内。
- 不新增独立 `off|observe|enforce` 开关：未配置新字段的存量虚拟模型行为与升级前一致。
- 无 Redis 时不做「关闭会话保持」；改为进程内存储。跨副本会话保持只在 Redis 可用时成立。
- 结构化输出：当前 `openai.ChatCompletionRequest` 没有 `response_format` 字段，能力过滤不根据结构化输出剔除候选。
- 不改普通（非虚拟）模型的渠道选择。

## 4. 契约引用

实现 C-02 选模顺序：授权 → 能力过滤 → 密级钩子 → 会话保持 → 路由规则 → 额度预留 → 转发与重试。会话保持不能绕过授权与能力过滤。每次换模型重走过滤；已向客户端输出后不换。能力元数据缺失时不因能力过滤剔除。C-04：存量缺字段行为不变。C-05：不新增配置快照源，沿用现有虚拟模型远程快照。C-06：复用 `enterprise_runtime_virtual_models`，不新建主表。C-01：会话保持键使用已验证身份的 `tenant_id` 与凭证主体（PAT 用 `APITokenID`，JWT 用 `UserID`），不接受客户端自报主体。

### 关键决策与不变量

- `routeRule` 只允许 `weight`、`priority`、`cost`、`latency`、`task`。空值或未知值按 `weight`。
- 能力过滤原因码固定为：`capability_modality`、`capability_context`、`capability_tools`、`capability_thinking`。元数据对应字段为 nil 或空切片时该维不过滤。
- 请求需要视觉：任一消息 `content` JSON 含 `"type":"image_url"`。需要工具：`len(Tools)>0`。需要思考：`ReasoningEffort` 非空或 `ThinkingBudget>0`。上下文需求：`estimateTextTokens(joinMessages)`，实现里用 rune 数除以 3 向上取整，与现有 `estimateTextTokens` 相同。
- 全部候选被能力过滤后，`admitVirtual` 让入口返回 HTTP 400，`message` 为 `no eligible model for required capabilities`，正文不出现任何目标模型名。
- 成本分：`(estimatedInput + maxOutput) * multiplier`。`maxOutput` 取 `MaxCompletionTokens`，否则 `MaxTokens`，否则 0。`multiplier` 只认 `ProviderModel.BillingMultiplier` 非 nil 的值；计价表缺省 1.0 不算已配置倍率。同分按目标输入顺序稳定排序，分低者优先。
- 时延分：对模型下各渠道，取有样本渠道的首字 p50 均值、每字毫秒均值、成功率均值。样本定义：该模型至少一个渠道成功次数加失败次数 `>= 5`。任一侧样本不足则对该次选择在过滤后候选里均匀随机（固定种子可复现）。分低者优先。
- 任务规则：分类得到 `category` 后，保留 `scenes` 含该 category 的目标。若无一命中，过滤后全部候选进入均分（权重都视为 1）。保存时同一 `scene` 出现在两个目标上则拒绝。
- 会话保持开启且键非空时，若存储中的模型仍在过滤后候选中，则把它放到顺序第一位，其余仍按当前规则排序。存储模型已不在候选中则重选并覆盖。
- 会话键：`tenantID + "|" + subject + "|" + sessionToken`。`subject` 为 `pat:<APITokenID>` 或 `user:<UserID>`。`sessionToken` 按配置头列表（空则缺省六头）取第一个非空请求头；都空则 `prefix:` 加前 4 条消息 `ContentText` 拼接的 sha256 前 16 字节 hex。
- 缺省会话头（大小写不敏感）：`session-id`、`session_id`、`thread-id`、`conversation_id`、`x-session-id`、`x-claude-code-session-id`。
- 空闲秒数小于 1 或大于 86400 时保存拒绝；快照缺省或 0 按 3600。
- 备用名非空时必须是同租户另一条已存在虚拟模型；禁止等于自身；沿备用链行走若回到起点则保存拒绝。运行时一组目标全部 `switchableVirtual` 失败后，最多再规划一次备用虚拟模型，不再跟随备用的备用。
- 分类旁路：请求头 `X-Agx-Task-Classify: 1` 时跳过任务分类与任务规则，按 `weight` 选模。HTTP 分类器若把请求打到本网关，必须带此头。
- 决策 JSON 字段：`route_rule`、`candidate_count`、`filtered`（`[{reason}]` 不含模型名）、`source`（`rule`|`sticky`|`retry`|`fallback`）、`switch_count`、`points_estimate`、`requested_model`。`points_estimate` 为 `(estimatedInput+maxOutput)*multiplier*1000000` 的整数，无倍率时用 1.0。
- `Plan` 函数保留，供旧测试与 `routeRule=weight` 调用；新入口走 `Select`。

## 5. 改动清单

### T-1 双方言 schema 与迁移计数

- 位置：`enterprise/packages/db-schema/src/schema/runtime-config.ts` 与 `src/mysql-schema/runtime-config.ts` 的 `enterpriseRuntimeVirtualModels`；新建 `drizzle/0095_virtual_model_routing.sql`、`drizzle-mysql/0069_virtual_model_routing.sql`；两套 `_journal.json`；`migration-inventory.test.ts` journal 94→95、磁盘 SQL 96→97、末 10 条补 `0095_virtual_model_routing`；`schema-parity.test.ts` MySQL 文件列表与 journal 补 `0069_virtual_model_routing`。
- 改之前：表无路由与会话列。
- 改之后：双方言增加 `route_rule varchar(16) NOT NULL DEFAULT 'weight'`、`session_sticky boolean NOT NULL DEFAULT false`、`session_idle_seconds integer/int NOT NULL DEFAULT 3600`、`session_headers jsonb/json NOT NULL DEFAULT '[]'`、`fallback_virtual_name varchar(128) NOT NULL DEFAULT ''`。`RuntimeVirtualModelTarget` 增加可选 `scenes?: string[]`。

### T-2 管理台保存、快照与编辑页

- 位置：`virtual-models-shared.ts`、PG/MySQL `virtual-models-store.ts`、内部快照 `route.ts` 及其测试、`virtual-models.tsx`、`messages/zh.json` 与 `messages/en.json` 的 `pages.admin.models.virtualModels`、`virtual-models-validate.test.ts`。
- 改之前：校验与 UI 只有名称和目标权重优先级。
- 改之后：`VirtualModelInput` 增加 `routeRule`、`sessionSticky`、`sessionIdleSeconds`、`sessionHeaders`、`fallbackVirtualName`；目标可带 `scenes`。`validateVirtualModelInput` 在 `routeRule=cost` 时不查倍率（倍率在模型元数据，保存端由 store 读取供应商模型；若 store 无法读供应商，则校验函数接受可选 `multipliers: Record<string, number|undefined>`，缺任一目标倍率抛 `cost rule requires billing multiplier`）。`routeRule=task` 时 scenes 重叠抛 `task scenes overlap`。`fallbackVirtualName` 非空时由 store 在写入前做存在性与成环检查，失败抛 `fallback cycle` 或 `fallback not found`。编辑页增加中文字段：路由规则（权重/优先级/成本/时延/任务场景）、会话保持开关、空闲秒数、会话头（逗号分隔，可空）、备用虚拟模型。任务规则下每个目标可填场景，逗号分隔，取值仅 `coding`/`data`/`chat`/`writing`/`other`。内部快照下发新字段。界面不出现文件路径与环境变量名。

### T-3 快照结构、能力查找与 Select 管线

- 位置：`internal/virtualmodel/plan.go` 扩展 `Model`/`Target`；新建 `select.go`、`capability.go`、`select_test.go`；`loader.go` 的 `Plan` 改为调用 `Select` 的权重路径以保持旧签名；`runtimeconfig.go` 增加 `ModelMeta(modelName string) (ProviderModel, bool)`，按 `ResolveByModel` 同样的命中规则返回模型元数据。
- 改之前：`Plan` 只加权。
- 改之后：

```go
type SelectInput struct {
    TenantID, VirtualName, Subject, SessionToken string
    RouteRule string
    SessionSticky bool
    IdleSeconds int
    Headers []string
    Request openai.ChatCompletionRequest
    Meta func(model string) (runtimeconfig.ProviderModel, bool)
    Available func(model string) bool
    Sticky StickyStore
    Latency func(model string) LatencySample
    Classify func(openai.ChatCompletionRequest) taskclass.Result
    Classification string
    Now time.Time
    RNG *rand.Rand
}
type Decision struct {
    Order []string
    Rule string
    CandidateCount int
    Filtered []string
    Source string
    PointsEstimate int64
}
func Select(model Model, in SelectInput) (Decision, error)
```

`Classification` 非空时本期仍不过滤（钩子空实现，函数留在 `select.go` 的 `filterClassification`，直接返回原候选）。能力过滤在授权之后立刻执行。`weight` 调用现有 `Plan`。`priority` 取过滤后最低优先级层，层内按输入顺序，第一名之后其余按优先级稳定排序。错误 `ErrNoEligible` 表示能力过滤后为空。

### T-4 成本、时延、任务规则与分类计量

- 位置：`select.go` 的规则分支；`internal/channel/picker.go` `Stat` 增加 `TTFTMs []int64`、`PerCharMs []float64`；`RecordSuccess` 保持签名，新增 `RecordStreamTiming(channelID string, ttftMS int64, outputChars int, totalMS int64)`；`internal/relay/executor.go` 流式首包记录 TTFT；新建 `internal/server/taskclass_meter.go`：包装 `taskclass.NewFromEnv()`，当结果 `Source=="model"` 时调用 `s.metering.ReportAsync`，`Route` 为 `taskclass`，token 用分类提示估算；分类请求不得调用 `admitVirtual` 的任务规则。
- 改之前：无成本/时延/任务选模；分类 HTTP 不计量。
- 改之后：成本、时延、任务按第 4 节公式排序。`latency` 从 `StatsStore` 聚合模型级样本。任务规则调用注入的 `Classify`；server 注入带计量的分类器。请求头 `X-Agx-Task-Classify: 1` 时 `Classify` 不被调用。

### T-5 会话保持存储

- 位置：新建 `internal/virtualmodel/sticky.go`、`sticky_redis.go`、`sticky_test.go`。
- 改之前：无模型级会话保持。
- 改之后：`StickyStore` 接口 `Get(key) (model string, ok bool)`、`Set(key, model string, idle time.Duration)`。内存实现带过期。Redis 实现键前缀 `agx:vmsticky:`，TTL 等于空闲秒数。`NewStickyStoreFromEnv`：Redis URL 可连则用 Redis，否则内存。`Select` 在规则之前查 sticky。

### T-6 备用虚拟模型与执行器衔接

- 位置：`loader.go` 增加 `Lookup(tenantID, name) (Model, bool)`；`relay/executor.go` 的 `completeVirtual`/`streamVirtual` 在顺序耗尽且错误可切换、且尚未进入备用时，若 context 中有备用顺序则继续；`virtualmodel/context.go` 的 `plannedRoute` 增加 `FallbackOrder []string`、`FallbackName string`、`Decision Decision`。
- 改之前：只在当前虚拟模型的目标间切换。
- 改之后：主顺序失败后若 `FallbackOrder` 非空，将 `source` 视为后续审计的 `fallback`，再跑同一 `switchableVirtual` 与上限。已 `emitted` 不进入备用。

### T-7 三入口接线与决策审计

- 位置：`virtual_quota.go` `admitVirtual` 改为接收 `admitVirtualInput`（含 request、http.Request、identity）；`server.go` `handleChatCompletions`；`protocol_handlers.go` `dispatchProtocol`；`channel_relay.go` `annotateVirtualModelAudit` 合并 Decision 字段；无合格候选时写 400。`admitVirtual` 必须在 `enforceModelAccess` 之后调用。聊天入口把 `admitVirtual` 移到请求侧策略判定之后、额度预留之前，以便后续 AGW-14 读取策略命中；策略拦截路径保持先返回。
- 改之前：`admitVirtual` 只拿租户和模型名，且聊天入口在策略前选模。
- 改之后：过滤后无候选返回 400；决策进入 context；成功与失败审计都带 `routing_policy` 决策字段。400 响应不含目标模型名。

### T-8 回归测试

- 位置：`virtualmodel/select_test.go`、`sticky_test.go`、`loader_test.go`、`relay/virtual_model_test.go`、`server/virtual_route_test.go`、`channel/picker_test.go`、admin `virtual-models-validate.test.ts`、内部快照测试。
- 改之前：无上述场景。
- 改之后：第 6 节每条 AC 对应一个测试函数，先写失败测试再实现。

## 6. FR / NFR / AC

- **FR-1**：WHEN 虚拟模型 `routeRule` 为 `weight`、`priority`、`cost`、`latency` 或 `task`，THEN 选模按该规则排序；WHEN 快照缺少 `routeRule`，THEN 行为与现有权重抽样一致。
  - AC-1.1 [legacy-weight]：`enterprise/apps/gateway/internal/virtualmodel/loader_test.go::TestLegacySnapshotUsesWeightPlan`，旧 JSON 无新字段，固定种子下 `Select` 的第一目标与现有 `Plan` 相同。
  - AC-1.2 [rule-priority]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectPriorityPrefersLowestNumber`，priority 0 与 1，第一目标为 priority 0。
- **FR-2**：WHEN 请求需要工具调用且某目标 `toolCalling=false`，THEN 该目标被剔除；WHEN 目标元数据缺失，THEN 不因能力过滤剔除；WHEN 过滤后候选为空，THEN 返回 400 且响应不含目标模型名。
  - AC-2.1 [capability-tools]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectFiltersToolCallingFalse`，一带 tools 的请求剔除 `toolCalling=false` 的目标。
  - AC-2.2 [capability-missing-meta]：同文件 `TestSelectKeepsTargetWithoutMeta`，`Meta` 返回 false 的目标仍在候选中。
  - AC-2.3 [capability-all-filtered-400]：`enterprise/apps/gateway/internal/server/virtual_route_test.go::TestAdmitVirtualAllFilteredReturns400WithoutModelNames`，两目标均 `toolCalling=false`，HTTP 400，body 不含这两个模型名。
- **FR-3**：WHEN 规则为成本，THEN 按估算输入加最大输出再乘倍率升序；WHEN 保存成本规则且某目标无倍率，THEN 保存失败。
  - AC-3.1 [cost-order]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectCostOrdersByEstimate`，倍率 1 与 3，第一目标为倍率 1。
  - AC-3.2 [cost-save-requires-multiplier]：`enterprise/apps/admin-console/src/lib/__tests__/virtual-models-validate.test.ts::cost rule requires multiplier`，缺倍率时抛错。
- **FR-4**：WHEN 规则为时延且样本充足，THEN 综合首字、每字、成功率较低者优先；WHEN 样本不足，THEN 在候选间均衡。
  - AC-4.1 [latency-prefers-faster]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectLatencyPrefersLowerScore`，固定样本下第一目标为低时延模型。
  - AC-4.2 [latency-insufficient-even]：同文件 `TestSelectLatencyInsufficientSamplesSpreads`，无样本时固定种子 1000 次，两目标次数差小于 15%。
- **FR-5**：WHEN 会话保持开启且同一租户同一凭证再次带来相同会话头，THEN 仍使用上次模型；WHEN 另一凭证使用相同会话头，THEN 不得命中前者的保持；WHEN 授权后该模型已被能力过滤剔除，THEN 重选。
  - AC-5.1 [sticky-same-subject]：`enterprise/apps/gateway/internal/virtualmodel/sticky_test.go::TestStickyReusesModelForSameSubject`，第二次 `Select` 的 `Source` 为 `sticky` 且第一目标不变。
  - AC-5.2 [sticky-isolates-subject]：同文件 `TestStickyDoesNotCrossSubject`，不同 subject 相同 session 头，第二次不复用。
  - AC-5.3 [sticky-respects-filter]：同文件 `TestStickyReselectsWhenFiltered`，保持模型变为 `toolCalling=false` 后带 tools 的请求不再选它。
- **FR-6**：WHEN 主虚拟模型目标全部可切换失败且配置了备用，THEN 最多进入备用一次；WHEN 保存形成备用环，THEN 拒绝。
  - AC-6.1 [fallback-once]：`enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestVirtualModelEntersFallbackOnce`，主目标 503 后备用目标 200，且不会进入第三组。
  - AC-6.2 [fallback-cycle-rejected]：`enterprise/apps/admin-console/src/lib/__tests__/virtual-models-validate.test.ts::fallback cycle rejected`，A 备用 B、B 备用 A 的成环检测函数返回错误。
- **FR-7**：WHEN 一次虚拟模型请求完成选模，THEN 审计 `routing_policy` 含规则、候选数、过滤原因码、来源、切换次数和点数估算。
  - AC-7.1 [decision-audit-fields]：`enterprise/apps/gateway/internal/server/virtual_route_test.go::TestVirtualDecisionWrittenToRoutingPolicy`，构造事件后 JSON 含 `route_rule`、`candidate_count`、`source`、`points_estimate`。
- **FR-8**：WHEN 规则为任务场景，THEN 调用分类器并把请求分到声明了该场景的目标；WHEN 分类结果未命中任何场景，THEN 在过滤后候选中均分；WHEN 分类来源为小模型，THEN 写入一条计量且该分类调用不走任务规则。
  - AC-8.1 [task-hit-scene]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectTaskUsesSceneMatch`，coding 请求第一目标为 scenes 含 coding 的模型。
  - AC-8.2 [task-miss-even]：同文件 `TestSelectTaskMissSpreadsEvenly`，未命中时固定种子 1000 次两目标次数差小于 15%。
  - AC-8.3 [taskclass-meter-no-recurse]：`enterprise/apps/gateway/internal/server/virtual_route_test.go::TestTaskClassifyMetersAndSkipsTaskRule`，假分类器返回 `Source=model`，计量次数加一；带 `X-Agx-Task-Classify: 1` 的请求不调用分类器。
- **FR-9**：WHEN 保存任务规则且两个目标声明同一场景，THEN 保存拒绝。
  - AC-9.1 [task-overlap-save]：`enterprise/apps/admin-console/src/lib/__tests__/virtual-models-validate.test.ts::task scenes overlap rejected`，两目标都含 `coding` 时抛错。
- **FR-10**：WHEN 管理员在虚拟模型编辑页保存新字段，THEN 内部快照带出这些字段。
  - AC-10.1 [snapshot-new-fields]：`enterprise/apps/admin-console/src/app/api/internal/virtual-models/__tests__/route.test.ts::returns routing fields`，快照 JSON 含 `routeRule` 与 `sessionSticky`。
- **FR-11**：WHEN 双方言执行新迁移，THEN journal 与磁盘清单计数同步增加，虚拟模型表含路由与会话列。
  - AC-11.1 [schema-pg-journal]：`enterprise/packages/db-schema/src/__tests__/migration-inventory.test.ts::journal has exactly 95 entries and must not be renumbered`，journal 长度为 95 且末条为 `0095_virtual_model_routing`。
  - AC-11.2 [schema-mysql-journal]：`enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::tracks MySQL migrations and excludes PostgreSQL orphan migrations`，MySQL journal 含 `0069_virtual_model_routing`。
- **FR-12**：WHEN 流式请求记录首字与输出字数，THEN 渠道统计可提供模型级时延样本供时延规则使用。
  - AC-12.1 [stream-ttft-record]：`enterprise/apps/gateway/internal/channel/picker_test.go::TestRecordStreamTimingStoresTTFT`，调用 `RecordStreamTiming` 后能读到该渠道 TTFT。
  - AC-12.2 [channel-latency-sample]：同文件 `TestModelLatencySampleAveragesChannels`，两渠道样本聚合后的模型级首字均值为两者平均。
- **NFR-1**：规则测试使用固定 `rand.Source` 与固定 `Now`；会话保持测试不连接真实 Redis，可用内存存储或 miniredis。
- **NFR-2**：旧客户端忽略未知 JSON 字段仍可解析虚拟模型快照的 `name` 与 `targets`。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | legacy-weight | REQ | T-3 | enterprise/apps/gateway/internal/virtualmodel/loader_test.go::TestLegacySnapshotUsesWeightPlan | 旧快照第一目标与 Plan 相同 |
| AC-1.2 | rule-priority | REQ | T-3 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectPriorityPrefersLowestNumber | 第一目标 priority 为 0 |
| AC-2.1 | capability-tools | REQ | T-3 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectFiltersToolCallingFalse | toolCalling false 被剔除 |
| AC-2.2 | capability-missing-meta | REQ | T-3 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectKeepsTargetWithoutMeta | 无元数据目标保留 |
| AC-2.3 | capability-all-filtered-400 | REQ | T-7 | enterprise/apps/gateway/internal/server/virtual_route_test.go::TestAdmitVirtualAllFilteredReturns400WithoutModelNames | 400 且不含模型名 |
| AC-3.1 | cost-order | REQ | T-4 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectCostOrdersByEstimate | 低倍率优先 |
| AC-3.2 | cost-save-requires-multiplier | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/virtual-models-validate.test.ts::cost rule requires multiplier | 缺倍率保存失败 |
| AC-4.1 | latency-prefers-faster | REQ | T-4 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectLatencyPrefersLowerScore | 低时延优先 |
| AC-4.2 | latency-insufficient-even | REQ | T-4 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectLatencyInsufficientSamplesSpreads | 样本不足时接近均分 |
| AC-5.1 | sticky-same-subject | REQ | T-5 | enterprise/apps/gateway/internal/virtualmodel/sticky_test.go::TestStickyReusesModelForSameSubject | 同主体复用且 Source 为 sticky |
| AC-5.2 | sticky-isolates-subject | REQ | T-5 | enterprise/apps/gateway/internal/virtualmodel/sticky_test.go::TestStickyDoesNotCrossSubject | 跨主体不命中 |
| AC-5.3 | sticky-respects-filter | REQ | T-5 | enterprise/apps/gateway/internal/virtualmodel/sticky_test.go::TestStickyReselectsWhenFiltered | 过滤后重选 |
| AC-6.1 | fallback-once | REQ | T-6 | enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestVirtualModelEntersFallbackOnce | 主失败后备用成功且只进一次 |
| AC-6.2 | fallback-cycle-rejected | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/virtual-models-validate.test.ts::fallback cycle rejected | 成环保存失败 |
| AC-7.1 | decision-audit-fields | REQ | T-7 | enterprise/apps/gateway/internal/server/virtual_route_test.go::TestVirtualDecisionWrittenToRoutingPolicy | routing_policy 含决策字段 |
| AC-8.1 | task-hit-scene | REQ | T-4 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectTaskUsesSceneMatch | 命中场景目标优先 |
| AC-8.2 | task-miss-even | REQ | T-4 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectTaskMissSpreadsEvenly | 未命中接近均分 |
| AC-8.3 | taskclass-meter-no-recurse | REQ | T-4 | enterprise/apps/gateway/internal/server/virtual_route_test.go::TestTaskClassifyMetersAndSkipsTaskRule | 小模型分类计量且旁路不递归 |
| AC-9.1 | task-overlap-save | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/virtual-models-validate.test.ts::task scenes overlap rejected | 重叠场景保存失败 |
| AC-10.1 | snapshot-new-fields | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/virtual-models/__tests__/route.test.ts::returns routing fields | 快照含 routeRule 与 sessionSticky |
| AC-11.1 | schema-pg-journal | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/migration-inventory.test.ts::journal has exactly 95 entries and must not be renumbered | journal 95 条且含 0095 |
| AC-11.2 | schema-mysql-journal | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::tracks MySQL migrations and excludes PostgreSQL orphan migrations | MySQL journal 含 0069 |
| AC-12.1 | stream-ttft-record | REQ | T-8 | enterprise/apps/gateway/internal/channel/picker_test.go::TestRecordStreamTimingStoresTTFT | 记录后能读到该渠道 TTFT |
| AC-12.2 | channel-latency-sample | REQ | T-8 | enterprise/apps/gateway/internal/channel/picker_test.go::TestModelLatencySampleAveragesChannels | 两渠道样本聚合为模型级均值 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/virtualmodel/... ./internal/relay/... ./internal/server/... ./internal/channel/... -count=1 && go vet ./...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/app-admin-console test -- virtual-models
pnpm -C enterprise --filter @agenticx/app-admin-console typecheck
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/virtualmodel/... ./internal/relay/... ./internal/server/... ./internal/channel/... -count=1 && go vet ./...`

## 8. 回滚方式

回退本提交即去掉新列与选模管线。未填新字段的存量行在回滚后仍按权重工作。去掉 Redis 地址后会话保持退回进程内，不影响权重规则。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/virtualmodel/**
enterprise/apps/gateway/internal/relay/executor.go
enterprise/apps/gateway/internal/relay/virtual_model_test.go
enterprise/apps/gateway/internal/server/virtual_quota.go
enterprise/apps/gateway/internal/server/virtual_quota_test.go
enterprise/apps/gateway/internal/server/virtual_route_test.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/protocol_handlers.go
enterprise/apps/gateway/internal/server/channel_relay.go
enterprise/apps/gateway/internal/server/taskclass_meter.go
enterprise/apps/gateway/internal/runtimeconfig/runtimeconfig.go
enterprise/apps/gateway/internal/runtimeconfig/runtimeconfig_test.go
enterprise/apps/gateway/internal/channel/picker.go
enterprise/apps/gateway/internal/channel/picker_test.go
enterprise/packages/db-schema/src/schema/runtime-config.ts
enterprise/packages/db-schema/src/mysql-schema/runtime-config.ts
enterprise/packages/db-schema/drizzle/0095_*.sql
enterprise/packages/db-schema/drizzle-mysql/0069_*.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/db-schema/src/__tests__/**
enterprise/apps/admin-console/src/lib/virtual-models-shared.ts
enterprise/apps/admin-console/src/lib/virtual-models-store.ts
enterprise/apps/admin-console/src/lib/db-stores/postgresql/virtual-models-store.ts
enterprise/apps/admin-console/src/lib/db-stores/mysql/virtual-models-store.ts
enterprise/apps/admin-console/src/lib/__tests__/virtual-models-validate.test.ts
enterprise/apps/admin-console/src/app/admin/_sections/virtual-models.tsx
enterprise/apps/admin-console/src/app/api/admin/virtual-models/**
enterprise/apps/admin-console/src/app/api/internal/virtual-models/**
enterprise/apps/admin-console/messages/zh.json
enterprise/apps/admin-console/messages/en.json
.cursor/plans/2026-12-30-agw-11-routing-sticky.plan.md
.cursor/plans/pending/2026-12-30-agw-11-routing-sticky.plan.md
```

- 不得碰：`internal/taskclass` 分类语义、`internal/mcphost`、`internal/wasmhost`、`internal/modelaccess` 匹配语义、审计页、`desktop/`、Python 框架。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 管理台审计详情尚未单独展示选模决策字段；决策已写入网关 `routing_policy`。
- 供应商模型编辑页仍未提供能力字段表单；过滤读取快照里已有的可选键。
- 聊天请求结构没有 `response_format`，结构化输出能力本期不参与过滤。
