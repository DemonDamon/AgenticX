# 企业网关 Consumer：按业务用户与 Agent 归属配额、预算、限流和审计

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1 High（主实施）；GPT-6.3 Astra High（关键决策与最终复核）
Plan-Kind: single
Parent-Plan: 无（单份规划）
Status: pending（2026-12-14 评审修订；未开工。实施前移回 `.cursor/plans/` 根目录）
需求简报：`research/enterprise-gateway-consumer/brief.md`

**起草时核对过的仓库状态：** 分支 `main`，提交 `cb6470cbe`，2026-12-14。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。编号说明：本文 FR-1 至 FR-7 与 2026-12-14 评审版七个阶段一一对应，内容与验收边界不变。

> 风险：高。先证明托管调用的业务归属，再执行配额。本文的字段、开关、新文件和测试均为拟议变更，不代表已上线。FR-1 未通过，不得启用新计费路径。

## 子任务与模型

| 阶段 | 推荐模型 | 理由 |
|---|---|---|
| FR-1 身份、额度和账本口径 | GPT-6.3 Astra High | 需要判断跨服务事实能否支撑业务承诺 |
| FR-2 管理台配置与读取时聚合 | Muse Ember 1.1 High | 双数据库、既有配置兼容与快照契约 |
| FR-3 网关准入、分桶与结算 | Muse Ember 1.1 High | 按固定样例实现，逐项验证并发和退款 |
| FR-4 独立 Agent 预算 | Muse Ember 1.1 High | 复用预算收据与配置 API |
| FR-5 审计与双数据库迁移 | Muse Ember 1.1 High | 增量迁移、事件和校验和兼容 |
| FR-6 身份解析与入口接线 | Muse Ember 1.1 High | 只实现 FR-1 已验证的归属契约 |
| FR-7 文档、回归与对账 | Muse Ember 1.1 Medium | 执行固定验证矩阵，提交原始结果 |
| 合入前独立复核 | GPT-6.3 Astra High | 重点复核 FR-1/FR-3/FR-5/FR-6、混合版本和回滚；不由实施者自行裁决偏差 |

---

## 1. Goal

同一服务凭证下，两名员工使用同一托管 Agent，各自消耗个人额度；管理员另设的 Agent 总额度由所有人共享。一次调用可以同时受多个上限约束，但实际用量只计一次。审计能区分凭证主体、业务发起人、计费 Agent 和实际执行 Agent。

## 2. 根因与证据

路径缩写：`GW` = `enterprise/apps/gateway/internal`，`AC` = `enterprise/apps/admin-console/src`，`IAM` = `enterprise/packages/iam-core/src`，`DB` = `enterprise/packages/db-schema`，`MA` = `enterprise/apps/agent-runtime/ma_agent_runtime`。下文以符号定位，同时给出起草时行号。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
|---|---|---|
| MA 的 `default` 是每人默认额度，不是共享池：`getEffectiveMaAgentQuota` 按用户覆盖优先、否则返回 default 一整条规则；`USAGE_SQL` 始终按 tenant、agent、user 求和。把 default 投影进 `Config.Agents` 会把每人 10 万变成所有人共享 10 万 | `IAM/repos/ma-agent-quotas.ts:getEffectiveMaAgentQuota`；`MA/quota.py:USAGE_SQL` | quotas.ts 约 263-265；quota.py 43-49 |
| 凭证主人不是业务发起人：运行时用统一 `gateway_token` 创建工厂；网关请求身份的 `UserID` 来自 PAT 所有者 | `MA/app.py` 的 `GatewayLLMFactory`、`MA/config.py` 的 `gateway_token`；`agenticx/managed/gateway_llm.py:gateway_headers`；`GW/server/server.go:identityFromRequest` | server.go 1745 起 |
| 委派时两个 Agent ID 合法地不同：成员线程用 `member.agent_id`，沿用会话创建人；用量表把会话主 Agent 与创建人写入 `ma_session_usage` | `agenticx/managed/host/service.py:create_session`；`host/threads.py:_ensure_bundle`；`MA/pg_event_store.py` 的 `span.model_request_end` 处理；`DB/src/schema/ma-sessions.ts:maSessions` | threads.py 362-370；pg_event_store.py 300-324 |
| 现有数据源边界不同：管理台保存 MA 配额；内部配额响应只返回原配额包；三处归一化都不发布 MA 规则；旧 Go 已识别 `agents` 段 | `AC/lib/metering-service.ts:saveAgentQuota/removeAgentQuota`；`AC/app/api/internal/quotas/route.ts:GET`；`AC/lib/db-stores/{postgresql,mysql}/token-quota-store.ts:normalizeQuota`；`IAM/runtime-legacy-migrate.ts:normalizeQuota`；`GW/quota/tracker.go:Config` | tracker.go 的 `Config.Agents` 约 50 |
| 选规则和选桶不一致：扩展规则选整条规则，限流键按 PAT、用户、部门、租户分桶；月度收据用 Agent 规则替换原月度规则 | `GW/quota/check_request.go:selectRuleExtended/rateKey`；`GW/quota/reservation_receipt.go:reserveMonthlyReceipt` | check_request.go 约 203 与 293；reservation_receipt.go 131-177 |
| 周期与存储不等价：MA 按配置时区算周期，网关窗口用 UTC；日周 Token 窗同时依赖窗口开关与共享池计数器 | `MA/quota.py:window_starts`；`GW/quota/request_count.go:requestCountNow`；`GW/quota/token_window.go:reserveTokenWindowReceipt`；`GW/quota/ledger.go:newPoolCounter` | quota.py 58-68；request_count.go 19；token_window.go 40；ledger.go 105-106 |
| 拒绝事件不会因加列自动产生：网关准入的两个拒绝分支提前返回，预算提示事件只处理 budget | `GW/server/budget_integration.go:runChatQuotaGate/emitBudgetAuditIfNeeded`；`GW/audit/writer.go:Event`；`GW/audit/pg_writer.go:Insert`；两套 `gateway-audit-events.ts` | pg_writer.go 25 起 |
| 预算快照的真实入口与配额快照不同，早先规划写错路径 | `AC/app/api/internal/budget-snapshot/route.ts:GET` 调 `buildBudgetSnapshotForGateway` | route.ts 20-30 |

已具备、不重复造轮子：上游真实 Key 只存网关与管理台侧、调用方用 JWT/PAT 二次凭证（PAT 有 scope 与吊销，`GW/auth/pat.go`）；用量表 `ma_session_usage` 与计量聚合页已可按 Agent 分组；部门与租户共享池 `poolKeyFor`（`GW/quota/ledger.go` 约 82）语义正确，本期不动。

## 3. In scope / Out of scope

### In scope

- 单个 Enterprise 部署的 `DEFAULT_TENANT_ID`；经过 `runChatQuotaGate` 的模型调用（含流式、非流式及协议转换）。
- 管理台现有配额与预算配置 API、内部快照、Go 网关准入和收据、PG/MySQL 审计迁移。
- 读取时聚合的 `consumerV1` 快照；显式 `agentLimits` 总限额；独立 Agent 预算维度。
- `GATEWAY_CONSUMER_MODE=off|observe|enforce` 三档模式与回滚口径。

### Out of scope

- 新建 Consumer 账户或发钥系统；重写用户、部门原有策略。
- 改 MA 计量表历史语义、删除或改写运行时提前拦截行为。
- 跨租户共用一份配置；按会话或 Pod 发放实例额度；Team 计费。
- 按用户或 Agent 灰度选路；渠道统一（Q2，独立计划）；Team YAML bundle（Q3，独立计划）。
- Embeddings、MCP、连接器准入改造；Portal、Desktop 与前端改动。
- 若必须修改 Python，先按 FR-1 回填最小变更和测试边界，不能自行扩展为运行时重构。

本期粒度：`agent_id` 是企业注册 Agent ID，不是运行副本 ID。用户口径是托管会话创建人，不承诺识别 IM 群内每条消息的真人发送者。不能把成功写入审计表描述为管理台已支持 Agent 筛选。

## 4. 契约引用（本单份规划冻结的接口与数据约定）

### 4.1 每类规则一个权威来源，读取时合成，不在保存时双写

| 规则 | 唯一写入源 | 作用域和关系 |
|---|---|---|
| 原用户、部门、角色、模型、PAT 规则 | 现有网关配额配置 | 保留已有规则含义和默认顺序；新增维度不得替换旧上限 |
| Agent 总额度和速率 | 网关配额配置新增 `agentLimits[agentId]` | 同租户同 Agent 共享，必须显式设置；未配不限制 |
| Agent 每人默认额度 | `ma_agent_quotas` 的 `subject=default` | 每个业务用户独立计数，不生成 Agent 总额度 |
| Agent 指定用户额度 | 同表 `subject=user` | 只在该 Agent 内整条替代每人默认值，0 表示该周期不限制；不替代总额度或原用户上限 |
| Agent 金额或 Token 预算 | 预算配置 `agents[agentId]` | 独立于 Token 配额，与现有公司、租户、部门、个人预算叠加 |

不在 `saveAgentQuota` / `removeAgentQuota` 里调用 `setQuotaConfig`，不写投影表、不加同步任务。既有 MA 行首次读取即纳入，下次读取自然反映新增、覆盖、删除。快照是配置视图，不是新的用量账本。

### 4.2 身份口径（认证主体、业务用户、计费 Agent、执行 Agent 分开）

- **认证主体**：原身份字段与权限保持原意，不以业务用户替换授权主体。
- **业务用户**：普通用户请求沿用原身份；托管调用由服务端确认的托管来源与同租户会话创建人确定。不得用服务 PAT 所有者或客户端自报用户代替。业务部门须按已确认业务用户解析，不能把服务账号部门当员工部门。
- **计费 Agent**：本期 MA 个人额度、Agent 总额度和预算按会话主 Agent 归集，对齐用量表，且主 Agent 必须同租户有效（active）。**执行 Agent**：主线程为主 Agent；已确认的委派线程为对应成员，单独留审计维度，不再扣一份成员总额度，成员关系以会话固定版本清单（`multiagent.agents` 含该成员）核对为准，核对失败仅清空执行维度。不得只用「请求 Agent 等于主 Agent」判断有效性。若现场证据与此不符，在 FR-1 停止并修订口径。
- **失败语义**：区分普通无 Agent 请求、已确认的托管请求、归属无效、依赖不可用。普通请求保留原路径；明确无效的托管归属拒绝，依赖不可用返回可重试的服务错误，均不预扣。状态未知不能当作已确认，也不静默转到 PAT 所有人。合法无创建人的系统任务仅应用已确认的共享上限和原服务规则，不生成虚构个人桶；与「本应有创建人但解析失败」分开测试。

### 4.3 叠加上限与窗口口径

对托管请求分别求出旧凭证约束、业务用户原规则、Agent 总规则、该用户在该 Agent 上的有效规则及预算。原用户、部门、模型、角色仍走既有规则选择；旧 PAT 在扩展路径的适用性保持，不新增 PAT 月度语义。每个目标独立选择规则与计数键，按目标去重。仅 `user` 对 `default` 是整条覆盖；不要用只含 Token 窗口的规则把 TPM、RPM、并发或请求次数清零。

只要任一有效硬上限拒绝即停止；已成功的 Token 与预算预留按原收据回退，已获取的并发租约全部释放。RPM、TPM、请求次数沿用既有尝试计数语义，不宣称可退款。最终用量事件每次模型调用仅一份；各约束桶可以各记同一笔消耗，不能把这些桶相加算总成本。流结束按实际量调整，不能承诺输出绝不超过预估预留。

新增 MA 每人窗口及新 Agent 总 Token 窗口使用快照 `timeZone`，与运行时采用同一 `MA_QUOTA_TIMEZONE`；自然日、周一开始的 ISO 周、自然月按本地日历计算。准入时固定 `period`；结算不重算。原非 MA 窗口、请求数、速率和独立预算不改时区，文档分别说明。

`GATEWAY_CONSUMER_MODE` 默认 `off`；`observe` 只解析、对照和审计，不写新桶、不更改原准入结果；`enforce` 仅在 FR-7 通过后启用。模式覆盖新增配额、预算和归属路径，不能仅关闭校验却继续按未确认 Agent 计费。新 Token 桶依赖 `GATEWAY_QUOTA_POOL=on`；日周另需 `GATEWAY_TOKEN_WINDOW_QUOTA=on`。单进程开发可用本地实现，多副本验收要求真实共享数据库计数器及共享速率与并发后端。配置了正限额但依赖不满足时禁止切到 `enforce`，热更新后发现同类错误不得报告已生效。不开启时 MA 原拦截仍受自身开关控制。复用 MA 的是规则与归属，不是直接共享运行时累计数；新桶不自动获得存量用量，启用边界见 §8。

目标解析（已确认托管请求）：

```text
base = resolveExistingTargets(credential, businessUser, businessDept, role, model)
total = snapshot.agentLimits[billingAgent]
personal = snapshot.agentUsers[billingAgent][businessUser] ?? snapshot.agentUserDefaults[billingAgent]
targets = deduplicate(base + enabled(total) + enabled(personal if businessUser exists))
for target in stableOrder(targets):
    checkAndReserve(target, receipt)   # 拒绝即按同一收据补偿
checkBudgetOnce(receipt)
```

```mermaid
flowchart LR
    Q["原配额配置与 Agent 总额"] --> S["管理台按租户读取并合成快照"]
    M["MA 每人默认及指定用户规则"] --> S
    M --> R["MA 原有提前检查"]
    S --> G["网关按已确认的业务归属选取各层规则"]
    I["托管会话归属"] --> G
    B["独立预算快照"] --> G
    G --> A["准入、收据结算和拒绝审计"]
```

### 4.4 快照契约

内部配额响应保留旧顶层字段，新增独立命名空间 `consumerV1`。仅该响应生成 `consumerV1`，不允许经通用配置 PUT 回写。不要把 MA 默认值塞进旧 `agents`。配额源和预算源的同名字段不可混用。

```ts
type PersonalWindow = {
  dailyTokens: number; weeklyTokens: number; monthlyTokens: number;
};
type AgentLimit = PersonalWindow & {
  tpm: number; rpm: number; maxConcurrency: number; action: "block" | "warn";
};
type ConsumerV1 = {
  tenantId: string;
  timeZone: string;
  agentLimits: Record<string, AgentLimit>;
  agentUserDefaults: Record<string, PersonalWindow>;
  agentUsers: Record<string, Record<string, PersonalWindow>>;
};
```

`agentUsers[agentId][userId]` 不使用复合字符串拆分。ID 对齐 MA 的 `/^[0-9A-HJKMNP-TV-Z]{26}$/`；Token 为 0 到 `1_000_000_000_000` 的整数，速率与并发为 0 到 `2_147_483_647` 的整数，0 禁用该项；MA 不新增 action，沿用硬拦截。Agent 总规则缺省数值归零、action 默认 `block`；非法负数、非整数、未知字段或跨租户引用拒绝保存。空 map 输出 `{}`；显式清空与读取失败不得混淆。`agentLimits` 是管理台持久化字段，快照中只在 `consumerV1` 下输出。`GET /api/internal/quotas` 与 `GET /api/internal/budget-snapshot` 不得互相替代。

目标计数键：新增 Token 桶使用 `PoolKey{TenantID, ScopeType, ScopeID, Period}`；`ScopeType` 为 `ag_day/ag_week/ag_month` 或 `au_day/au_week/au_month`，`ScopeID` 为 `<agentId>` 或 `<agentId>:<userId>`，期键为 `YYYY-MM-DD`、`YYYY-Www`、`YYYY-MM`。新 Agent 速率与并发独立用 `<kind>::tenant::<tenantId>::agent::<agentId>`。

## 5. 改动清单

按 FR-1 至 FR-7 顺序推进。每阶段先补失败用例，确认失败原因，再写最小实现。FR-2 至 FR-5 用确定的测试输入独立验收，不提前声称线上已接通；FR-6 才接入真实身份链路。下文缩写见 §2。

### 5.1 FR-1 归属契约与基线（阻断门）

- 新建：`GW/server/consumer_identity.go` 与 `GW/server/consumer_identity_test.go`（相对缩写根目录，下文同）。
- 位置：对照 `MA/app.py` 的 `GatewayLLMFactory`、`agenticx/managed/host/{service,actor,threads}.py`、`MA/pg_event_store.py`、`DB/src/schema/ma-sessions.ts` 及 `GW/server/{server,trace_context}.go`。
- 改之前：网关只有凭证主体与关联头，没有已确认业务归属。
- 改之后：记录普通请求、同一服务 PAT 下两位创建人、系统任务、委派线程各自的凭证主体、会话创建人、主 Agent、执行 Agent 和用量归属；候选实现从已确认会话读取，不以单个关联头或仅凭 Agent 属于租户判定合格。按现有 IAM 部门口径核对数据源、失败码与测试夹具；若现有契约不足，先回填最小补充方案（候选落点 `agenticx/managed/gateway_llm.py:gateway_headers` 与 MA 接线）并获确认后才改边界。同时核实存量 `agents` 配置、MA 时区与启用状态、数据库与并发后端、历史周期用量。

### 5.2 FR-2 管理台读时聚合

- 修改：`IAM/repos/ma-agent-quotas.ts` 新增 `listTenantMaAgentQuotas(tenantId)`；`IAM/repos/mysql/ma-agent-quotas.ts` 补同等查询。锚点：`getEffectiveMaAgentQuota` 的 default/user 选择逻辑（约 263-265），新查询按租户批量读并复用 `mapRow`，禁止逐 Agent 查询。
- 修改：`AC/lib/db-stores/{postgresql,mysql}/token-quota-store.ts:normalizeQuota` 与 `AC/lib/quota-config-patch.ts:QUOTA_PATCH_KEYS`、`AC/app/api/metering/quota/route.ts:PUT`。改之前：PUT 只接受原字段且归一化丢弃新段。改之后：支持持久字段 `agentLimits`，缺省保留已有 map、显式 `{}` 清空、保留 `expectedUpdatedAt` 冲突行为；复用同一校验器。`IAM/runtime-legacy-migrate.ts` 只为显式 `agentLimits` 补类型与保真，不把旧 `agents` 改名迁入；`featureUsage` 等原字段保持不变。
- 新建：`AC/lib/consumer-quota-snapshot.ts:buildConsumerQuotaSnapshot`。位置：`AC/app/api/internal/quotas/route.ts:GET` 内按与 `getQuotaConfig()` 一致的部署租户聚合。使用 `AC/lib/metering-service.ts:quotaTimeZone`。改之前：成功响应只有原配额包。改之后：`default` 放入 `agentUserDefaults`，`user` 放入 `agentUsers`，时间戳来源为完整成功聚合时间而非原配额包单独时间；任一来源失败返回非 2xx，禁止用空 map 覆盖成功快照。`saveAgentQuota/removeAgentQuota` 不双写。
- 修改：`GW/quota/tracker.go:Config/loadConfig`。改之后：区分无新段的旧快照、明确空集、错误与租户不符；复用现有约 10 秒缓存窗口；`off|observe|enforce` 模式只接受完整且同租户的成功快照。读取失败可用最近完整快照至其成功时间后 60 秒，超时或冷启动无可用快照时受影响的托管准入返回服务不可用；下一次成功读取整体替换，不逐键合并残留已删规则；`off` 保留原兼容逻辑。新 `consumerV1` 字段的 Go 结构与 §4.4 逐字对应。

### 5.3 FR-3 按目标分桶并复用收据

- 新建：`GW/quota/consumer_targets.go`。位置：`GW/quota/check_request.go:RequestContext/CheckRequest`。改之前：单条扩展规则决定限流字段，计数键以 PAT 优先。改之后：可选的已确认归属逐目标求值（§4.3 伪代码）；原 `selectRuleExtended/rateKey` 继续服务旧调用，不全局替换。对已确认托管请求，原凭证维度只执行原本适用的显式 PAT 约束，用户与部门规则用业务身份求值，不能用服务账号个人桶代替；原 JWT 与个人 PAT 维持旧准入。
- 修改：`GW/quota/{token_window,request_count,reservation_receipt,ledger}.go` 与 `check_request.go`、`concurrency_redis.go:concurrencyKey`。改之前：新增维度只能借旧键或单桶。改之后：新 Token 桶用 §4.4 的 `PoolKey`；原键（`monthly_user` 的 subject、dept/tenant 共享池、日周窗原键）保持不变。切换默认与覆盖规则不能重置同一人的桶。请求次数不从 MA 规则派生，在原约束内按对应 PAT 或业务用户计数。新共享桶在 `ledger.go:PGPoolCounter.mutate` 同一事务内完成上限检查和预留，本地实现持锁操作，不能跨进程先读后无条件累加。新 Agent 速率与并发只为正值创建目标，不改原 PAT 与用户键。`concurrency_lease.go:ConcurrencyLease` 为多个租约提供聚合实现，任一丢失传播至既有 `GW/server/concurrency_lease.go:bindChatLease`；部分获取失败只释放已获租约且各一次。
- 修改：`GW/quota/reservation_receipt.go:ReservationLine/finishReservation`。改之后：固定目标、期键及唯一 `ReserveID`（`<receiptID>/reserve/<目标序号>`）；拒绝、取消、超时、流式中止、正常结束沿用原收据终态语义，失败仅重试未完成行。核对 `GW/quota/remaining.go:RemainingForWindow` 不得把 PAT 或个人桶余额标为 Agent 余额；不新增余额 API；不得改写无收据的 Embeddings 路径。

### 5.4 FR-4 独立 Agent 预算

- 修改：`AC/lib/db-stores/{postgresql,mysql}/budget-store.ts` 的 `BudgetConfig/BudgetConfigPatch/BUDGET_PATCH_KEYS/normalizeBudget/mergeBudgetPatch/buildBudgetSnapshotForGateway`。改之前：无 `agents` 维度。改之后加入 `agents: Record<string, BudgetRule>`，双库镜像同步；`AC/app/api/metering/budget/route.ts:PUT` 按既有版本冲突与补丁语义处理，`AC/app/api/internal/budget-snapshot/route.ts:GET` 透传；校验 Agent 所属租户。规则沿用 `unit`、`period`、`limit`、`warnThresholdPct`、`action`、可选 `fallbackModel`；不从 MA 派生。新增管理员配置能力以 API 为验收边界，不改预算页面。
- 修改：`GW/quota/budget.go:BudgetConfig/cloneBudgetConfig/normalizeBudgetConfig/selectBudgetTargets`。改之后在部门和个人之间追加一个目标：`dimension=agent, key=billingAgentId`；使用已确认业务用户及部门，维持其他既有目标。只在 `enforce` 执行新增目标；数据库模式按租户隔离，文件模式只用于单租户。复用 `BudgetReceipt` 对所有目标一次预留、一次结算；预算目标的预留与结算不按维度重复估算。

### 5.5 FR-5 审计与双数据库迁移

- 修改：`DB/src/{schema,mysql-schema}/gateway-audit-events.ts` 与两套 `drizzle/` 目录。改之后增量迁移可空 `agent_id`（计费 Agent）、`execution_agent_id`（执行 Agent）、`business_user_id`（业务用户），均 `varchar(128)`，索引 `(tenant_id,agent_id,event_time)`。保留 `user_id/api_token_id` 原凭证含义。先检查两套迁移尾号与 journal，按 `db:generate:pg` / `db:generate:mysql` 惯例生成并审查差异，只允许本次列和索引；不回填猜测的历史身份。
- 修改：`GW/audit/writer.go:Event`、`GW/audit/pg_writer.go:Insert`、`GW/server/trace_context.go:fillAuditCorrelation`。改之后三个新字段用 `omitempty`，填充只用已确认归属；PG 写入对齐共用 INSERT 的列、占位、空值和实参。核对实际事件路径：`GW/server/server.go:handleChatCompletions/handleStream`、`GW/server/protocol_handlers.go:protocolAuditEvent`、`GW/server/budget_integration.go:emitBudgetAuditIfNeeded`、`GW/server/concurrency_lease.go:bindChatLease`。
- 修改：`GW/server/budget_integration.go:runChatQuotaGate`。改之前：额度与预算两个拒绝分支提前返回，提示事件只覆盖预算。改之后：两个拒绝分支共用一个事件出口，额度超限用 `quota.block`，预算超限用 `budget.block`，存储异常单独标记 `quota.error`，不重复写同一拒绝。全程保留原错误响应、trace/session 与拒绝原因，不记录凭证原文；拒绝事件不产生实际用量；未确认身份不填业务归属。

### 5.6 FR-6 身份解析与入口接线

- 修改：`GW/server/server.go:New/requestIdentity/quotaContext/handleChatCompletions`、`GW/server/protocol_handlers.go:parseProtocolRequest/dispatchProtocol`。位置：`GW/server/trace_context.go:enrichTraceFromRequest` 的现有处理与两个协议入口的准入汇合点。改之前：身份解析后直接生成准入上下文。改之后：归属只在聊天准入入口（`handleChatCompletions` 与 `parseProtocolRequest`）解析，`identityFromRequest` 保持纯认证语义，Embeddings、MCP 与 Desktop 审计入口不进归属路径。在上述入口首次使用准入主体之前统一解析已确认归属，结果传给配额、预算及审计，不复写认证身份、权限或部门。结构上把关联信息与确认为计费用的字段分开（拟议字段名：`BusinessUserID/BusinessDeptID/BillingAgentID/ExecutionAgentID`）。承担失败语义的模块为新建的 `GW/server/consumer_identity.go`（§5.1），不得以请求头能解析代替业务身份已确认。
- 规则：仅在服务端确认来源与租户、会话、有效 Agent 和主/成员关系后形成归属。明确无效返回 403，依赖故障返回 503；普通请求不因 MA 依赖异常中断。模式语义按 §4.3：`off` 保持原行为，`observe` 只对照不改写原请求决策。不得保留「校验失败仍按自报 ID 计费」的开关。

### 5.7 FR-7 文档与验收收口

- 修改：`enterprise/docs/gateway/runtime-config.md`、`enterprise/docs/configuration/env-vars.md`。改之后写清规则来源、API 字段、归属边界、窗口时区、启用组合、快照缓存与失效、双层计量区别、验收及回退；保留 MA 自身开关和不可用时的既有行为说明。

## 6. FR / NFR / AC

- **FR-1**：WHEN 同一服务 PAT 下两位创建人分别使用同一托管 Agent，THEN 网关能由服务端证据区分两位业务用户，主 Agent 入账而执行 Agent 单独留痕；无创建人与查询失败得到不同结果。
  - AC-1.1：`GW/server/consumer_identity_test.go:TestConsumerAttributionContract`，同 PAT、不同会话创建人断言业务身份可区分，主/成员线程主账一致且执行人不同，并以 `MA/tests/test_quota.py`、`MA/tests/test_pg_event_store_contract.py` 交叉验证。未拿到可核实归属证据时停止，不能以构造好的 `RequestContext` 代替真实身份验证。
- **FR-2**：WHEN 管理台保存、覆盖、删除 MA 每人规则或显式清空 `agentLimits`，THEN 网关在下一次完整成功拉取后按新快照执行，既有 MA 行首次读取即可见且无残留键。
  - AC-2.1：`IAM/repos/__tests__/ma-agent-quotas.test.ts` 与 `AC/app/api/internal/quotas/route.test.ts`、`GW/quota/consumer_snapshot_test.go`，覆盖双库读取一致、存量首次可见、新增/覆盖/删除、删除覆盖回到 default、显式清空、原字段未变、故障、恢复、冷启动、错租户与过期快照。
  - AC-2.2：`AC/app/api/metering/quota/route.test.ts` 断言 `agentLimits` 的保留、清空与版本冲突行为。
- **FR-3**：WHEN 调用方没有业务用户覆盖，THEN 使用该 Agent 的每人默认桶；WHEN 有指定用户覆盖，THEN 只替换该用户在该 Agent 内的个人上限而不重置其已用量；WHEN 多个上限同时存在，THEN 任一硬上限拒绝即回退本请求全部预留与租约。
  - AC-3.1：`GW/quota/consumer_targets_test.go`（固定样例 1、2，见 §7 说明的验收矩阵），断言 A/B 各用 60 后独立剩余额度、覆盖后上限差、删除覆盖回 default 不重置已用量。
  - AC-3.2：`GW/quota/reservation_receipt_test.go` 扩展与 `GW/quota/reservation_receipt_real_db_test.go`，覆盖并发争抢最后额度只成功一次、后置拒绝回退、重试不重复结算、切换规则跨月结算同一原桶。
  - AC-3.3：`GW/quota/concurrency_lease_test.go`、`GW/quota/request_count_test.go`，覆盖 Agent 独立速率、PAT 总限额叠加、部分租约失败释放、任一租约丢失中止且租约各释放一次。
- **FR-4**：WHEN 管理员经现有预算 API 写入 Agent 预算，THEN 网关在其他既有预算目标之外再检查该 Agent 目标，warn、fallback 与 block 语义和既有维度一致。
  - AC-4.1：`AC/lib/__tests__/budget-config-v2.test.ts` 与 `AC/app/api/internal/budget-snapshot/route.test.ts`，断言 patch 缺省保留、显式清空、快照透传与租户校验。
  - AC-4.2：`GW/quota/budget_agent_test.go` 与 `GW/quota/budget_database_test.go`，断言公司与 Agent 独立拒绝、warn/fallback、无 Agent 不命中、数据库与文件模式的结算退款。
- **FR-5**：WHEN 调用成功或被额度与预算拒绝，THEN 每类结果只产生其应有的审计数量，字段区分认证主体、业务发起人、计费 Agent 与执行 Agent，且拒绝不产生实际用量。
  - AC-5.1：`GW/audit/consumer_event_test.go` 与 `GW/server/consumer_audit_test.go`，对固定旧事件做 payload 与 checksum 金样比较，断言空值不改变历史序列化、新字段进入 checksum，两种入口与两种 relay 下成功/拒绝各一次，PG/MySQL 实际查询与 JSONL 一致。
  - AC-5.2：`DB/src/__tests__/schema-parity.test.ts` 经 `db:check:parity` 运行，另以两套隔离测试库真实应用迁移并插入查询；类型检查与 parity 不能替代真实插入。
- **FR-6**：WHEN 托管来源、租户、会话与 Agent 关系被服务端完整确认，THEN 业务身份进入配额、预算与审计的正确维度；WHEN 归属明确无效或依赖不可用，THEN 不按自报身份计费且不预扣。
  - AC-6.1：`GW/server/consumer_identity_test.go`、`GW/server/trace_context_test.go`、`GW/server/reservation_integration_test.go`，复用 `GW/server/desktop_audit_handlers_test.go:newPATServer` 的测试驱动方式，覆盖共享 PAT 两用户、主/成员线程、系统任务、普通 JWT 与个人 PAT、无效租户或停用 Agent、归属依赖故障、`off|observe|enforce` 三档。
  - AC-6.2：真实托管链路验收（样例 6），以独立 Agent 总限额触发网关拒绝以排除运行时先行拦截的假阴性，对照 `ma_session_usage`、目标桶、预算收据、审计表、JSONL 与上游实际调用次数。
- **FR-7**：WHEN 全部功能点合入，THEN 文档口径与代码实际一致且整套回归可复跑。
  - AC-7.1：按 §7 命令逐行运行并记录通过、失败、跳过数及原因；`SKIP`、`no tests to run`、`No projects matched` 均不算对应门禁通过。任一关键环境缺失标记未验证。
- **NFR-1**：并发与幂等。同一收据的完成、退款与重试不得重复结算；多副本下新共享桶的检查与预留必须在同一事务或持锁域内完成。
  - AC-N1.1：`GW/quota/reservation_receipt_real_db_test.go` 双连接并发用例与 `GW/server/concurrency_process_test.go` 既有进程级用例扩展，断言最后额度只成功一次、重复终态调用无额外增减。
- **NFR-2**：兼容与回滚。`off` 模式下原普通请求、原 JWT 与个人 PAT、MA 既有提前检查行为不变；旧快照无 `consumerV1` 时不报错。
  - AC-N2.1：`GW/quota/agent_quota_test.go` 旧模式回归与 `GW/server/reservation_integration_test.go` 三档模式用例，断言 `off` 与改造前准入结果一致。

固定验收样例（由 FR-2/FR-3/FR-6 的 AC 引用，数据隔离、可控时钟、固定用量上游，每例独立初始化）：

1. 默认独立：同租户同服务 PAT，A/B 使用 Agent X，默认 100，各消费 60 均成功；A 再申请 41 被拒，B 不受影响。
2. 覆盖与总额叠加：每人默认 100，A 覆盖 150，X 总额 180。A 用 120、B 用 60 后总额耗尽；B 再申请 1 被总额拒绝。删除 A 覆盖后回到默认 100，已用 120 不重置。原用户硬上限 50 时，X 的宽松额度不能使 51 通过。
3. 速率与并发：X/Y 分别限流互不影响，叠加 PAT 总限额后合计受限；仅有 MA 日周规则时原用户速率仍生效。
4. 时间边界：`Asia/Shanghai` 下 `2026-10-25T16:00:00Z` 已是周一，`2026-10-31T16:00:00Z` 已是 11 月；边界前预留、之后完成仍结算原桶。
5. 委派与拒绝：X 委派 Y 单次用量 30，主账 X 增 30，执行记录为 Y；模拟预算拒绝时 Token 预留归零，只有一条 `budget.block`。
6. 端到端：见 AC-6.2。

## 7. 测试命令

从仓库根目录逐行运行。真实数据库按 `GW/quota/reservation_receipt_real_db_test.go` 已有的 `GATEWAY_QUOTA_TEST_DATABASE_URL`、`GATEWAY_QUOTA_TEST_DIALECT` 在两套隔离环境各运行一次；并发集成沿用 `GW/server/concurrency_process_test.go` 的 Redis 测试配置。不要把连接串或凭证明文贴进验收记录。

```bash
# FR-1：使用项目 Python 环境
(cd enterprise/apps/agent-runtime && python -m pytest tests/test_quota.py tests/test_pg_event_store_contract.py)
(cd enterprise/apps/gateway && go test -count=1 ./internal/server -run 'TestConsumerAttributionContract' -v)

# FR-2 / FR-4：包名必须匹配
pnpm -C enterprise --filter @agenticx/iam-core exec vitest run src/repos/__tests__/ma-agent-quotas.test.ts
pnpm -C enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/internal/quotas/route.test.ts src/app/api/metering/quota/route.test.ts src/app/api/metering/agents/__tests__/routes.test.ts
pnpm -C enterprise --filter @agenticx/app-admin-console exec vitest run src/lib/__tests__/budget-config-v2.test.ts src/app/api/internal/budget-snapshot/route.test.ts
pnpm -C enterprise --filter @agenticx/iam-core run typecheck
pnpm -C enterprise --filter @agenticx/app-admin-console run typecheck

# FR-3 / FR-4：快照、限流、收据、预算
(cd enterprise/apps/gateway && go test -count=1 -v ./internal/quota/... ./internal/billing/...)

# FR-5：先在已确认的隔离测试库应用对应方言迁移
pnpm -C enterprise --filter @agenticx/db-schema run typecheck
pnpm -C enterprise --filter @agenticx/db-schema run db:check:parity
pnpm -C enterprise --filter @agenticx/db-schema run test
(cd enterprise/apps/gateway && go test -count=1 -v ./internal/audit/... ./internal/server/... -run 'Consumer|Audit|Trace')

# FR-6 / FR-7：完整回归
(cd enterprise/apps/gateway && go test -count=1 ./internal/quota/... ./internal/billing/... ./internal/audit/... ./internal/auth/... ./internal/server/...)
(cd enterprise/apps/gateway && go vet ./internal/quota/... ./internal/billing/... ./internal/audit/... ./internal/auth/... ./internal/server/...)
```

## 8. 回滚方式

1. 先迁移可空审计列，再部署读取时聚合的管理台和默认 `off` 的网关。混部阶段禁止用旧管理台整包重写配置；先备份原配置并验证还原。
2. `observe` 使用隔离样例和实际托管调用对照；确认没有新桶扣款。不能在部分副本执行、部分副本仍按旧规则记账时宣称全局限额。
3. **存量切换**：本期不自动回填历史用量。逐项记录已存在的日、周、月窗口与账本起点；优先在新周期启用。若窗口不同步，保持 MA 原提前检查，在每项新桶覆盖完整周期前不宣称历史完全对齐；要求首日严格承接存量的部署，先完成独立迁移与对账审批，否则不得启用。
4. 回滚先将所有网关切回 `off` 并按部署方式重启或滚动替换，保留在途请求原收据至完成；核实原用户、PAT、MA 提前检查恢复基线，再视需要回退二进制和管理台。旧 Go 仍解释已有 `agents` 段，禁止误写或清空这段历史配置。审计新列、用量记录及历史校验载荷保留；再次开启前核对停用期间用量与快照版本。回退演练须覆盖新管理台配旧网关、旧管理台配关闭新模式的网关两种组合。

## 9. 越界边界（no-scope-creep）

- 不得碰：运行时提前拦截的规则求值与用量表写入语义（FR-1 证据结论要求最小补充契约的情况除外，且须先回填本文）、Embeddings 无收据路径、原非托管窗口与请求数的周期和原键、Portal 与 Desktop、连接器和渠道运行时、Team 编排。
- 不得碰：旧 `agents` 段的历史配置值（只读不改写）、原用户与部门规则的既有优先级、无收据调用的准入结果。
- 清单以外的改动一律先问用户，并先回填本文再改代码。
- 后续：Q2 统一托管 IM 渠道、Q3 Team YAML 复制交付、按用户或 Agent 灰度另行立项；不在本计划引入新的消息平台或编排控制器。
- 提交：按阶段精准暂存，关联计划随代码提交。`Plan-Id: 2026-12-12-enterprise-gateway-consumer-convergence`；`Plan-File: .cursor/plans/2026-12-12-enterprise-gateway-consumer-convergence.plan.md`。`Plan-Model`、`Impl-Model` 按用户确认的实际值填写，建议模型不等于实际实施记录；末项 `Made-with: Damon Li`。提交文案不含客户标识及第三方对标信息。

## 10. 变更记录

- 2026-12-14（全面复核后）：归属解析收敛到聊天与协议转换入口，通用身份解析保持纯认证；委派成员须以会话固定版本清单核对，主 Agent 须同租户有效；PAT 显式规则与业务用户规则改为独立叠加段；consumer Token 窗改为计数器内原子检查并预留；业务部门不再继承服务账号部门。此记录对应复核必须修项的修复提交，行为以 §4 与 §5.6 修订文本为准。
