# AGW-41 委派链共享预算

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw41-chain-budget`，提交 `d5ddf23de`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

入口任务可设一份链预算；同一委派链上的子 Agent、模型调用和已接线的工具调用从这份预算预留，已用加预留不超过上限，子上限不能大于父剩余，并与现有公司、部门、个人、Agent 预算同时生效。

## 2. 根因与证据

对应主规划 AGW-41 与阶段 4 超越项「委派链共享一份预算，子 Agent 不能超过父任务剩余额度」。底座是预算事务预留与收据、会话主 Agent 归因。K-1 要求归因只来自已验证令牌或服务端反查。2026-12-12 归因规划口径：凭证主体、业务用户、计费 Agent、执行 Agent 分开；一次调用可同时受多个上限约束，实际用量只计一次；各约束桶可以各记同一笔消耗，不能把这些桶相加算总成本。不改 `ma_session_usage` 历史语义。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 预算规则支持 `cost_usd` 与 `tokens` 两种单位；公司、租户、部门、个人、Agent 多层目标在一次 `CheckBudget` 里叠加预留 | `enterprise/apps/gateway/internal/quota/budget.go` `BudgetUnitCostUSD`、`BudgetUnitTokens`、`selectBudgetTargets`、`CheckBudget` | 20 至 21、436 至 492、579 至 605 |
| `selectBudgetTargets` 在 `len(targets)==0` 时直接返回 `no budget`，链预算若不并入目标列表会被跳过 | 同文件 `CheckBudget` | 594 至 597 |
| 数据库账本在同一事务里按规范顺序锁行、预留、写 `gateway_budget_reservations` 收据；`used_value` 在预留时已加上 delta | `enterprise/apps/gateway/internal/quota/budget_database.go` `checkBudgetDatabase`、`readBudgetUsedTx` | 60 至 170、200 至 218 |
| 结算与回滚走收据：`SettleBudgetReceipt`、`RollbackBudgetReceipt`；重复回滚是空操作 | `budget.go` `SettleBudgetReceipt`、`RollbackBudgetReceipt`；`budget_database.go` `finishBudgetDatabase` | 740 至 788、261 至 335 |
| 准入收据挂在 `ReservationReceipt.Budget`；`FinishReservation` 在实际 tokens 与 cost 都为 0 时回滚预算 | `check_request.go` `CheckRequest`；`reservation_receipt.go` `finishReservation` | 174 至 178、149 至 160 |
| 聊天取消路径：`defer s.finishChatReservation` 以 0/0 结束收据 | `enterprise/apps/gateway/internal/server/server.go` `handleChatCompletions`；`budget_integration.go` `finishChatReservation` | 1010、213 至 223 |
| 现有并发夹具用内存 SQL 驱动分别跑 MySQL 与 PostgreSQL 方言，两副本同时预留公司上限 100、各要 60，只放行 1 笔 | `budget_database_test.go` `TestBudgetDatabaseSharedHardLimitsAreAtomicAcrossReplicas`、`budgetTestDatabase` | 59 至 116、454 至 466 |
| 真实库测试是可选的：`GATEWAY_QUOTA_TEST_DATABASE_URL` 指向库名 `agx_quota_test` 才跑；预算并发默认走上述夹具 | `reservation_receipt_real_db_test.go` `TestReservationRealDatabase` | 17 至 29 |
| 账本表主键含 `dimension varchar(16)`、`dimension_key varchar(128)`、`period varchar(16)`；不改 schema 也能新增维度名 `chain` 与 `chainhop` | `enterprise/packages/db-schema/drizzle/0059_gateway_budget_ledger.sql`；`drizzle-mysql/0033_gateway_budget_ledger.sql` | 1 至 10 |
| Agent 令牌声明只有 K-1 字段，没有预算编号 | `enterprise/apps/gateway/internal/identity/context.go` `Context`；`token.go` `agentClaims`、`Issue`、`VerifyAny` | context 16 至 28；token 14 至 28、46 至 71、118 至 130 |
| 换发请求只有 session/agent/audience/thread/trace/parent_token | `identity/exchange.go` `ExchangeRequest`、`Exchange`；`server/agent_token.go` `agentTokenExchangeBody` | exchange 10 至 17；agent_token 28 至 35 |
| `quotaContext` 只在 `ConsumerEnforced` 时挂 Consumer；Agent 令牌路径当前不设 `ConsumerEnforced` | `server.go` `quotaContext`；`consumer_identity.go` `applyConsumerAttribution` 对 `AuthViaAgentToken` 直接返回 | 1811 至 1834、449 至 451 |
| MCP 托管与代理只做每分钟次数限制，不预留预算；`mcphost.Identity` 无预算字段 | `quota/check_request.go` `CheckMCPToolCall`；`mcphost/host.go` `invokeTool`；`mcphost/types.go` `Identity`；`server/mcp_handlers.go` `toMCPIdentity`；`internal/mcp/handler.go` | 205 至 237；host 187 至 197；types 66 至 75；mcp_handlers 119 至 130；handler 117 至 131 |
| 预算拦截响应已带 `X-AgenticX-Budget-Used` 与 `X-AgenticX-Budget-Limit`；`writeQuotaError` 用描述字符串 | `budget.go` `budgetDecisionToCheckResult`；`server.go` `writeQuotaError` | 978 至 1000、1861 至 1878 |
| 预算快照配置路径是 `GATEWAY_BUDGET_CONFIG_FILE`，缺省 `DefaultBudgetConfigPath` 指向 `.runtime/admin/budgets.json`；`Agents` 段是按计费 Agent 的月预算，不是任务链预算 | `quota/tracker.go` `newTracker`、`DefaultBudgetConfigPath`；`budget.go` `BudgetConfig.Agents` | 136 至 140、173 至 174、58 |
| 进程崩溃后没有扫描 `state=reserved` 的回收任务；取消依赖请求结束时的收据回滚 | 全仓检索 `gateway_budget_reservations` 只出现在预留与结算 SQL | budget_database.go 142、276、323 |

## 3. In scope / Out of scope

### In scope

- `internal/quota`：链预算目标并入现有 `CheckBudget` 事务；`RequestContext` 增加链预算字段；MCP 工具调用在带链预算时预留；过期 `reserved` 收据回收；并发、叠加、回滚、耗尽明细测试。
- `internal/identity`：令牌声明增加链预算编号、单位、链上限、本跳上限；换发请求增加创建与收紧字段。
- `internal/server`：换发时创建或继承预算并拒绝放大；`quotaContext` 把已验证令牌的预算字段写入准入上下文；耗尽时错误描述带已用明细；MCP 身份透传预算字段。
- `internal/mcphost` 与 `internal/mcp`：Identity 增加预算字段，工具调用走同一 `CheckBudget`。
- 本子规划文件与上述包内测试。

### Out of scope

- 管理台预算配置页、预算快照 JSON 增加任务预算段。
- Python 运行时自动带上创建字段；本波由换发 API 接收，运行时后续再接。
- 改 `ma_session_usage` 表结构或写入语义。
- 改虚拟模型选路、`completeVirtual` / `streamVirtual`。
- 改公司/部门/个人/Agent 预算规则选择与 consumer 快照契约。
- 新建第二套账本表或迁移。
- 门户、桌面、管理台界面。
- 主规划非目标：不替换网关、不加边车。

## 4. 契约引用

实现 C-01（K-1）：`tenant_id`、`auth_subject`、`user_id`、`billing_agent_id`、`executing_agent_id`、`agent_chain`、`session_id`、`thread_id`、`trace_id`、`token_id`。链预算编号只能来自已验证令牌，不接受模型或工具请求头自报。

C-04：`GATEWAY_CHAIN_BUDGET_MODE=off|observe|enforce`。缺省 `off`，与升级前行为一致。`observe` 只在将拒绝时打日志，不改放行结果、不写链维度。`enforce` 生效。

C-06：复用 `gateway_budget_usage` 与 `gateway_budget_reservations`，不新建账本表。

### 关键决策与不变量

**主口径：Token。** 现有账本同时支持 `tokens` 与 `cost_usd`。链预算创建时 `chain_budget_unit` 缺省 `tokens`，也允许显式 `cost_usd`。准入预留量与现有 `CheckBudget(tokens, costUSD)` 相同：单位为 `tokens` 时 delta 取本次 `tokens`，单位为 `cost_usd` 时 delta 取本次 `costUSD`。测试主路径用 `tokens`。

**创建主体。** 只有首跳换发（`parent_token` 为空）且 `GATEWAY_CHAIN_BUDGET_MODE` 不是 `off` 时，服务 PAT 持有者可在 `POST /internal/agent-token` 提交 `chain_budget_limit`（大于 0）创建预算。网关生成 `chain_budget_id`，格式 `cb` 加 24 位十六进制，写入首跳令牌。客户端提交的 `chain_budget_id` 一律忽略。未提交 `chain_budget_limit` 或值为 0：不创建预算，令牌不带预算声明，行为与现在一致。

**令牌如何携带预算编号。** JWT 声明（可空，旧令牌没有这些字段仍能校验）：

| JSON 字段 | 含义 |
| --- | --- |
| `cbid` | 链预算编号 |
| `cbu` | `tokens` 或 `cost_usd` |
| `cbl` | 链总上限 |
| `cbhl` | 本跳上限；0 表示本跳不另加上限，只受链总上限约束 |

**传播。** 委派跳必须带父令牌。子令牌复制父令牌的 `cbid`、`cbu`、`cbl`。子请求可带 `chain_budget_hop_limit`；缺省则 `cbhl=0`。模型调用与工具调用只读已验证令牌上的这四个字段。

**父剩余。** 换发时读取账本：`chainUsed = used_value(dimension=chain, key=cbid, period=task, unit=cbu)`。该值已包含未结算预留。`parentHopLimit = parent.cbhl`，若为 0 则等于 `parent.cbl`。`parentHopUsed = used_value(dimension=chainhop, key=cbid+":"+parent.token_id, ...)`，若父 `cbhl=0` 则 `parentHopUsed` 不参与。`parentRemaining = min(cbl-chainUsed, parentHopLimit-parentHopUsed)`，小于 0 时当 0。

**不能放大。** 子请求若带 `chain_budget_hop_limit`：必须 `>0` 且 `<= parentRemaining`，否则换发拒绝（`agent_token_invalid`）。子请求若带 `chain_budget_limit` 且大于父 `cbl`，拒绝。子请求不得更换 `cbid`。

**预留时点。** 模型：`runChatQuotaGate` → `CheckRequest` → `CheckBudget`。工具：速率检查通过后、真正调用后端前，调用 `CheckChainBudget`（内部仍走 `CheckBudget`）。无链预算字段时这两处不增加链目标。

**结算时点。** 模型成功或得到实际用量：现有 `FinishReservation` / `SettleCheckedBudget` 按收据把预留调整为实际 tokens 与 cost。链维度与公司等维度在同一收据上一起结算。

**释放时点。** 取消、上游失败、进程内请求结束但未结算：现有 `finishChatReservation(..., 0, 0)` 与 `RollbackBudgetReceipt`。工具调用失败：对该次 `BudgetReceipt` 调用 `RollbackBudgetReceipt`。进程崩溃：收据留在 `reserved`，`used_value` 仍占着预留。`CheckBudget` 在 `enforce` 下、开启数据库账本时，先把 `created_at` 早于 `GATEWAY_CHAIN_BUDGET_RESERVE_TTL_SEC`（缺省 1800）且 `state=reserved`、`lines_json` 含 `"dimension":"chain"` 的收据按现有 `finishBudgetDatabase(..., rollback=true)` 释放。文件账本模式没有跨进程收据表，崩溃释放只覆盖请求路径上的回滚；数据库模式才覆盖崩溃回收。测试用夹具把 TTL 设为 0 或把 `created_at` 写成过去时间。

**叠加且只记一次。** `CheckBudget` 目标列表 = 现有 `selectBudgetTargets` 结果 +（enforce 且上下文带 `cbid` 时）`chain` 目标 +（`cbhl>0` 时）`chainhop` 目标。同一事务全部预留或全部不预留。每个维度自己的 `used_value` 加上同一笔 delta，这是约束桶记账，不是把各层加总成第二份成本。用量事件仍由现有 `reportUsageDetailed` 写一份。不改 `ma_session_usage`。

**耗尽。** 任一硬上限 `used+delta > limit` 则拒绝新调用。链维度拒绝时 `Description` 为 `policy:budget:chain_exceeded used=<used> reserved=<delta> limit=<limit> unit=<unit>`，并继续写现有 Used/Limit 响应头。已结算的结果不回滚。

**MCP 预留量。** 工具调用没有模型 token 估计。`tokens` 单位预留 `1`；`cost_usd` 单位预留 `0.000001`。调用成功后按该预留量结算（工具侧没有独立用量计），失败则回滚。耗尽后新的工具调用被拒绝。

**旧链路。** 模式 `off`，或令牌无 `cbid`，或请求不是 Agent 令牌：不读链预算字段，`CheckBudget` 目标与现在相同。

## 5. 改动清单

### T-1 链预算并入现有 CheckBudget

- 位置：`enterprise/apps/gateway/internal/quota/check_request.go` `RequestContext`（约 21 至 34 行）；`budget.go` `CheckBudget`（579 行）、`selectBudgetTargets`（436 行）、`budgetPeriodKey`（517 行）；新建 `chain_budget.go`。
- 锚点：`targets := selectBudgetTargets(cfg, ctx)` 以及随后的 `if len(targets) == 0`。
- 改之前：没有链预算字段；无公司等目标时直接放行。
- 改之后：
  - `RequestContext` 增加 `ChainBudgetID`、`ChainBudgetUnit`、`ChainBudgetLimit`、`ChainBudgetHopLimit`、`ChainBudgetHopKey`（值为令牌 `token_id`）。
  - `ChainBudgetMode()` 读 `GATEWAY_CHAIN_BUDGET_MODE`，空或非法视为 `off`。
  - `appendChainBudgetTargets(ctx)`：模式不是 `enforce`，或 `ChainBudgetID` 为空，或 `ChainBudgetLimit<=0`，返回空。否则追加 `{dimension:"chain", key:ChainBudgetID, rule:{Unit, Period:"task", Limit:ChainBudgetLimit, Action:block}}`；若 `ChainBudgetHopLimit>0` 再追加 `{dimension:"chainhop", key:ChainBudgetID+":"+ChainBudgetHopKey, Limit:ChainBudgetHopLimit}`。
  - `budgetPeriodKey` 对 `task` 原样返回 `task`。
  - `CheckBudget` 在 `selectBudgetTargets` 之后追加链目标，再判断空列表。
  - 链目标拒绝时 Description 使用上一节耗尽格式。
  - 数据库模式下 `CheckBudget` 开头调用 `reclaimStaleChainReservations`。
  - 新增 `CheckChainBudget(ctx)`：无链预算则 `Allowed:true`；有则 `CheckBudget(ctx, chainReserveTokens(ctx), chainReserveCost(ctx))`，其中 tokens 单位用 1，cost 单位用 0.000001。
  - 新增 `ChainBudgetRemaining(tenantID, ctx) (remaining, used, limit, error)` 供换发使用。

### T-2 令牌声明与换发字段

- 位置：`internal/identity/context.go` `Context`；`token.go` `agentClaims`、`Issue`、`VerifyAny`；`exchange.go` `ExchangeRequest`、`Exchange`。
- 锚点：`TokenID string` 与 `ParentToken string`。
- 改之前：声明与换发都没有预算字段。
- 改之后：`Context` 与 claims 增加 `ChainBudgetID` `cbid`、`ChainBudgetUnit` `cbu`、`ChainBudgetLimit` `cbl`、`ChainBudgetHopLimit` `cbhl`。`ExchangeRequest` 增加 `ChainBudgetUnit`、`ChainBudgetLimit`、`ChainBudgetHopLimit`。`Exchange` 本身不读账本；由 server 在调用前填好要写入令牌的四个字段。`Issue`/`VerifyAny` 原样拷贝。缺省空字符串与 0，旧令牌继续通过。

### T-3 换发创建、继承与拒绝放大

- 位置：`internal/server/agent_token.go` `agentTokenExchangeBody`、`handleAgentTokenExchange`、`identityFromAgentToken`；`server.go` `requestIdentity`、`quotaContext`。
- 锚点：`ParentToken string \`json:"parent_token"\``；`qctx.Consumer = &quota.ConsumerContext`。
- 改之前：换发不处理预算；`quotaContext` 不传链预算。
- 改之后：
  - 请求体增加 `chain_budget_unit`、`chain_budget_limit`、`chain_budget_hop_limit`。
  - 模式 `off`：忽略这三个字段。
  - 首跳且 `chain_budget_limit>0`：生成 `cbid`，单位缺省 `tokens`，写入即将签发的 Context。
  - 委派跳：校验父令牌已有 `cbid` 时，计算 `parentRemaining`；若请求 `chain_budget_hop_limit>parentRemaining` 或 `chain_budget_limit>父 cbl`，拒绝。子令牌继承 `cbid/cbu/cbl`。
  - 父令牌无 `cbid` 而子请求要建预算：拒绝（只有入口任务能创建）。
  - `identityFromAgentToken` 把四个字段写入 `requestIdentity`。
  - `quotaContext` 把它们写入 `quota.RequestContext`，`ChainBudgetHopKey=identity.TokenID`。
  - `writeQuotaError` 在 Kind 为 budget 时保持现有 429，描述已含明细。

### T-4 工具调用接线

- 位置：`mcphost/types.go` `Identity`；`mcphost/host.go` `invokeTool`；`server/mcp_handlers.go` `toMCPIdentity`；`internal/mcp/handler.go` 配额检查处。
- 锚点：`check := h.quota.CheckMCPToolCall(...)`。
- 改之前：工具调用不碰预算账本。
- 改之后：Identity 增加与 RequestContext 相同的链预算字段。速率检查通过后，若 `ChainBudgetID` 非空且模式为 `enforce`，调用 `CheckChainBudget`；拒绝则返回预算耗尽，不调用后端。成功则在工具返回后 `SettleBudgetReceipt`（实际量等于预留量）；失败 `RollbackBudgetReceipt`。模式 `observe` 时若将拒绝只打日志仍放行。

### T-5 测试

- 位置：新建 `internal/quota/chain_budget_test.go`、`internal/quota/chain_budget_database_test.go`；扩展 `internal/identity/token_test.go`；新建 `internal/server/chain_budget_test.go`；扩展 MCP 测试。
- 改之前：没有链预算测试。
- 改之后：覆盖矩阵中的全部测试函数。数据库并发测试复用 `budgetTestDatabase`，MySQL 与 PostgreSQL 两种方言各跑一遍。真实库不是本波默认命令的一部分。

## 6. FR / NFR / AC

- **FR-1**：WHEN 模式为 `enforce` 且入口换发提交正数 `chain_budget_limit`，THEN 首跳令牌带上网关生成的 `cbid`；同一 `cbid` 上后续模型预留使已用加预留不超过上限。
  - AC-1.1 [create-and-reserve]：`enterprise/apps/gateway/internal/server/chain_budget_test.go::TestChainBudgetExchangeCreatesIDAndQuotaContextReserves`，首跳换发 `chain_budget_limit=100`，断言令牌含 `cbid`，`quotaContext` 带同一编号，第一次 `CheckBudget` 40 通过。
  - AC-1.2 [shared-cap]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetSharedCapBlocksWhenUsedPlusReservedExceeds`，上限 100，先预留 60 再预留 50，第二次拒绝且 Description 含 `policy:budget:chain_exceeded`。
- **FR-2**：WHEN 子换发提交的本跳上限大于父剩余，THEN 拒绝签发。
  - AC-2.1 [reject-amplify]：`enterprise/apps/gateway/internal/server/chain_budget_test.go::TestChainBudgetRejectsHopLimitAboveParentRemaining`，父上限 100 已用 40，子请求 hop 上限 70，断言换发失败。
  - AC-2.2 [allow-tighten]：`enterprise/apps/gateway/internal/server/chain_budget_test.go::TestChainBudgetAllowsSmallerHopLimit`，父剩余 60，子 hop 上限 20，断言签发成功且令牌 `cbhl=20`。
- **FR-3**：WHEN 链预算耗尽，THEN 新的模型或工具调用被拒绝，响应或决策含已用、预留增量、上限；已经结算的用量保持不变。
  - AC-3.1 [exhaust-details]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetExhaustionReturnsUsedDetails`，上限 50 预留并结算 50 后再预留 1，断言拒绝且 Description 含 `used=`、`limit=50`。
  - AC-3.2 [settled-kept]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetKeepsSettledUsageAfterExhaustion`，结算 50 后再次拒绝，账本 chain 行仍为 50。
- **FR-4**：WHEN 同时存在公司预算与链预算，THEN 一次 `CheckBudget` 两层都预留同一 delta；任一层拒绝则两层都不增加。
  - AC-4.1 [stack-both]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetStacksWithCompanyWithoutDoubleCount`，公司上限 100、链上限 80，预留 30 后两行 used 都是 30。
  - AC-4.2 [stack-atomic-deny]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetDenyDoesNotChargeCompany`，公司 100、链 20，预留 30 被链拒绝后公司 used 仍为 0。
- **FR-5**：WHEN 模式为 `off` 或令牌没有 `cbid`，THEN 准入结果与现在一致。
  - AC-5.1 [mode-off]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetModeOffIgnoresChainFields`，上下文带 `cbid` 与上限 1，模式 `off`，预留 50 仍通过。
  - AC-5.2 [no-budget-legacy]：`enterprise/apps/gateway/internal/quota/budget_agent_test.go::TestBudgetAgentTargetBlocks`，现有 Agent 预算用例继续通过。
- **FR-6**：WHEN 多个 goroutine 同时对同一 `cbid` 预留，THEN 成功预留之和不超过上限。
  - AC-6.1 [concurrent-file]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetConcurrentReserveDoesNotExceed`，8 个 goroutine 各预留 30，上限 100，成功次数 `<=3` 且账本 used `<=100`。
  - AC-6.2 [concurrent-mysql]：`enterprise/apps/gateway/internal/quota/chain_budget_database_test.go::TestChainBudgetDatabaseConcurrentReserveDoesNotExceed/mysql`，夹具方言 MySQL，两 Tracker 模拟两副本，8 路各 30，上限 100，成功预留合计 `<=100`。
  - AC-6.3 [concurrent-postgres]：同一测试的 `/postgresql` 子用例，断言相同。
- **FR-7**：WHEN 预留后回滚或回收过期 reserved 收据，THEN 链维度 used 回到预留前。
  - AC-7.1 [cancel-rollback]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetRollbackReleasesReservation`，预留 40 后 `RollbackBudgetReceipt`，used 为 0。
  - AC-7.2 [crash-reclaim]：`enterprise/apps/gateway/internal/quota/chain_budget_database_test.go::TestChainBudgetReclaimsStaleReservation`，写入 reserved 收据后把 TTL 视为已过期并再跑一次 `CheckBudget`，原收据变为 `rolled_back` 且 used 不含该笔预留。
- **FR-8**：WHEN 工具调用带链预算且剩余不足 1 个 token，THEN 拒绝工具调用。
  - AC-8.1 [mcp-exhaust]：`enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetMCPReserveBlocksWhenExhausted`，上限 1 已用 1，`CheckChainBudget` 拒绝。
- **FR-9**：WHEN 校验缺少预算声明的旧 Agent 令牌，THEN 仍然成功。
  - AC-9.1 [legacy-token]：`enterprise/apps/gateway/internal/identity/token_test.go::TestVerifyAcceptsTokenWithoutChainBudgetClaims`，用不含 `cbid` 的 Context 签发再 Verify，成功且 `ChainBudgetID` 为空。

- **NFR-1**：链预算并发预留必须走现有文件锁或数据库事务，禁止先读后写的无锁累加。
- **NFR-2**：不新增账本表；`dimension` 取值 `chain` 与 `chainhop` 长度不超过 16。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | create-and-reserve | REQ | T-3 | enterprise/apps/gateway/internal/server/chain_budget_test.go::TestChainBudgetExchangeCreatesIDAndQuotaContextReserves | 令牌与 quotaContext 的 cbid 相同，预留 40 通过 |
| AC-1.2 | shared-cap | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetSharedCapBlocksWhenUsedPlusReservedExceeds | 第二次预留拒绝且描述含 chain_exceeded |
| AC-2.1 | reject-amplify | REQ | T-3 | enterprise/apps/gateway/internal/server/chain_budget_test.go::TestChainBudgetRejectsHopLimitAboveParentRemaining | 子 hop 70 大于剩余 60 时换发失败 |
| AC-2.2 | allow-tighten | REQ | T-3 | enterprise/apps/gateway/internal/server/chain_budget_test.go::TestChainBudgetAllowsSmallerHopLimit | 子 hop 20 签发成功 |
| AC-3.1 | exhaust-details | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetExhaustionReturnsUsedDetails | 拒绝描述含 used 与 limit |
| AC-3.2 | settled-kept | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetKeepsSettledUsageAfterExhaustion | 拒绝后 used 仍为 50 |
| AC-4.1 | stack-both | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetStacksWithCompanyWithoutDoubleCount | 公司行与链行 used 都是 30 |
| AC-4.2 | stack-atomic-deny | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetDenyDoesNotChargeCompany | 链拒绝后公司 used 为 0 |
| AC-5.1 | mode-off | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetModeOffIgnoresChainFields | 模式 off 时预留 50 通过 |
| AC-5.2 | no-budget-legacy | REQ | T-1 | enterprise/apps/gateway/internal/quota/budget_agent_test.go::TestBudgetAgentTargetBlocks | 现有 Agent 预算用例通过 |
| AC-6.1 | concurrent-file | REQ | T-5 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetConcurrentReserveDoesNotExceed | 成功预留合计不超过 100 |
| AC-6.2 | concurrent-mysql | REQ | T-5 | enterprise/apps/gateway/internal/quota/chain_budget_database_test.go::TestChainBudgetDatabaseConcurrentReserveDoesNotExceed | MySQL 夹具下合计不超过 100 |
| AC-6.3 | concurrent-postgres | REQ | T-5 | enterprise/apps/gateway/internal/quota/chain_budget_database_test.go::TestChainBudgetDatabaseConcurrentReserveDoesNotExceed | PostgreSQL 夹具下合计不超过 100 |
| AC-7.1 | cancel-rollback | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetRollbackReleasesReservation | 回滚后 used 为 0 |
| AC-7.2 | crash-reclaim | REQ | T-1 | enterprise/apps/gateway/internal/quota/chain_budget_database_test.go::TestChainBudgetReclaimsStaleReservation | 过期 reserved 被回滚 |
| AC-8.1 | mcp-exhaust | REQ | T-4 | enterprise/apps/gateway/internal/quota/chain_budget_test.go::TestChainBudgetMCPReserveBlocksWhenExhausted | 剩余不足时 CheckChainBudget 拒绝 |
| AC-9.1 | legacy-token | REQ | T-2 | enterprise/apps/gateway/internal/identity/token_test.go::TestVerifyAcceptsTokenWithoutChainBudgetClaims | 无 cbid 的令牌 Verify 成功 |

## 7. 测试命令

运行前：工作目录为仓库根。数据库并发默认使用 `budgetTestDatabase` 内存 SQL 夹具，分别注册 MySQL 与 PostgreSQL 方言，不需要真实数据库。真实库路径仅在设置 `GATEWAY_BUDGET_TEST_DATABASE_URL` 或现有配额真实库变量时才会跑；本波完成判定不依赖真实库。

```bash
cd enterprise/apps/gateway && go test ./internal/quota/... ./internal/server/... ./internal/identity/... -count=1 && go vet ./...
```

TDD 顺序：先落地 AC-6.1、AC-6.2、AC-6.3 并确认失败，再写实现。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/quota/... ./internal/server/... ./internal/identity/... -count=1 && go vet ./...`

## 8. 回滚方式

把 `GATEWAY_CHAIN_BUDGET_MODE` 设为 `off` 或不设，链预算层关闭，旧令牌与无预算换发保持原路径。代码回退本提交。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/quota/*.go
enterprise/apps/gateway/internal/identity/*.go
enterprise/apps/gateway/internal/server/agent_token.go
enterprise/apps/gateway/internal/server/agent_token_test.go
enterprise/apps/gateway/internal/server/chain_budget_test.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/budget_integration.go
enterprise/apps/gateway/internal/server/mcp_handlers.go
enterprise/apps/gateway/internal/mcphost/*.go
enterprise/apps/gateway/internal/mcp/*.go
```

- 不得碰的文件或函数：`ma_session_usage` 相关写入、`completeVirtual` / `streamVirtual`、`parseIdentityFromJWT`、consumer 快照字段名、`enterprise/packages/db-schema/**`、`enterprise/apps/admin-console/**`、`desktop/**`、`agenticx/managed/**`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 观察到但未处理

- Agent 令牌路径当前不设置 `ConsumerEnforced`，因此 Agent 维度预算是否挂上保持现状；链预算不依赖该开关。
- 运行时 `gateway_llm.py` 本波不发送 `chain_budget_limit`；没有该字段时入口任务不创建预算。
- 文件账本模式没有跨进程收据表，进程崩溃后的自动回收只在 `GATEWAY_BUDGET_BACKEND=database` 时生效。
