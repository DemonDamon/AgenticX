# ED-110 分级额度计划与执行核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `aefe50ad1`（已合入 ED-109），2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:9` 优先于 `../wave0/06.md`。111 超限申请**不是** 110 的前置；预算、配额、限流分验。本版按独立复核收窄为**首轮纯离线测试设计**，不含生产改动；存在证据缺口的项标 `blocked`，阈值与默认策略不擅定（见 §10）。

---

## 1. Goal

首轮只回答一个问题：管理端写入的额度计划配置，能否被网关**生产读取与选择路径**真实消费——用两端同形合成配置离线验证「双库纯函数产出 → 网关 loadConfig/selectRule/CheckRequest 命中与拦截」。明确已证实的链路、已证实的断点（租户计划键无消费方）与未验项（真实发布/下发），为后续裁决提供证据，不先行修复、不预设策略。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-110（enterprise-delivery-master 未列 ED-110）。需求依据：`../wave0/06-review.md:9`（优先）、`../wave0/06.md:18`（旧表述以 review 修正）。

| # | 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- | --- |
| E1 | 双库（PG/MySQL）`applyPlanRuleToScope` 在 tenant 作用域写 `defaults.role["_plan_tenant"]`（并强制 `poolScope:"tenant"`）；dept 写 `departments[scopeId]`（`poolScope:"dept"`）；user 写 `users[scopeId]`；来源另记 `_planSources`（注释明言存于 config 元数据、网关忽略） | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/token-quota-store.ts`（mysql 同名文件同逻辑） | 215–238（PG 233 / MySQL 237） |
| E2 | 网关 `selectRule` 只按 `Users[userID]` → `Departments[deptID]` → `Defaults.Model[model]` → `Defaults.Role[role]` → `Defaults.Role["staff"]` 兜底；`selectRuleExtended` 同样只查具体角色与 `"staff"`。全仓 Go 代码无 `"_plan_tenant"` 字面量，无任何把该键转译为兜底规则的转换层 | `enterprise/apps/gateway/internal/quota/tracker.go` `selectRule`；`check_request.go` `selectRuleExtended` | 468–483；221–225 |
| E3 | 默认配置含 `admin/staff/guest` 三角色（staff 为现行兜底）。因此 tenant 计划当前**不会**被消费：未分配用户实际命中 staff 规则，而非 `_plan_tenant`。不得用手填 staff 或虚构角色名替代真实映射来"验通" | `token-quota-store.ts` `DEFAULT_CONFIG` | 35–44 |
| E4 | 序列化同形基础存在：TS `QuotaRule` 字段 `monthlyTokens/dailyTokens/weeklyTokens/tpm/rpm/maxConcurrency/requestsPerDay/requestsPerWeek/requestsPerMonth/poolScope/action` 与 Go `Rule` 的 json tag 一一对应；`Config` 为 `defaults{role,model}/users/departments/apiTokens/agents`。同形合成配置可直接喂双端 | TS `token-quota-store.ts` QuotaRule；Go `tracker.go` Rule/Config | TS 18–30；Go 27–51 |
| E5 | `CheckRequest` 先判速率和并发，再执行 `reserveMonthlyReceipt`（122），最后 `CheckBudget`（129）。速率拒绝发生在月度预留前，预算拒绝才需验证月度预留补偿。 | `enterprise/apps/gateway/internal/quota/check_request.go` `CheckRequest` | 51–154 |
| E6 | 预算是独立机制：`BudgetRule{unit: cost_usd\|tokens, period, limit, warnThresholdPct, action, fallbackModel}` + 公司硬停 `CompanyMonthlyLimits`；在 `CheckRequest` 内经 `CheckBudget` 产生 `BudgetReceipt` 与 `X-AgenticX-Budget-*` 头。预算断言须走同一入口而非仅 `budget_test.go` 单元 | `budget.go`；`check_request.go` | 32–44；129–154 |
| E7 | `quota-plans-store.test.ts` 现为**纯函数**测试（describe 为 "pure helpers"：`applyPlanRuleToScope`、`computePeriodBounds`、`planToQuotaRule` 等），不覆盖 `publishQuotaPlan`/`archiveQuotaPlan`/`rebuildQuotaMappingFromPlans`/`resetPoolUsageForAssignment`——这些函数读真 DB（`getIamDb`、`loadActivePlanAssignments`、`persistQuotaConfig` 整包写回 PG）。不能用 fake store 复写其逻辑冒充发布链路已验 | `enterprise/apps/admin-console/src/lib/__tests__/quota-plans-store.test.ts`；`quota-plans-store.ts` | 测试 8–70；发布 365、重建 340、清零 405 |
| E8 | 网关侧既有测试族可复用其替身装配：`pool_ledger_test.go`、`reservation_receipt_test.go`、`limiter_test.go`、`budget_test.go`、`tracker_test.go`；真 Redis/真 DB 文件（`*_real_redis_test.go`、`*_real_db_test.go`）不在首轮范围 | `enterprise/apps/gateway/internal/quota/*_test.go` | — |

待裁决断点（证据已确凿，修法不在首轮擅定）：

- **B-1（blocked）租户计划无消费方**：`_plan_tenant` 键已写入配置（E1），网关选择路径不查该键（E2），默认命中的是 staff（E3）。修法选项（改 TS 写入键 / Go 增加租户兜底查找 / 废弃该键改走 Defaults 结构化字段）须由用户裁决；首轮仅以同形配置把断点固化为失败/未命中断言并标 `blocked`，禁止手填 staff 规则或虚构角色绕过。
- **B-2（blocked）真实发布与下发未验**：publish→重建→整包写回 PG→网关 `loadConfig` 远程拉取（10 秒快照缓存，tracker.go:388）全程需 DB/HTTP，首轮不做；只验纯函数产出与 Go 读取两端同形配置的一致性。

## 3. In scope / Out of scope

### In scope（首轮，仅测试文件）

- Layer A 双库纯函数：PG 与 MySQL 两份 `token-quota-store` 的 `applyPlanRuleToScope`/`removePlanRuleFromScope`/`getPlanSources` 同形产出断言（扩展既有纯函数测试，不新增假 store 复写发布逻辑）。
- Layer B 网关生产读取与选择：同一份 JSON 合成配置经 Go `loadConfig`/`normalizeConfig` 路径读入，断言 `selectRule`/`selectRuleExtended` 对 user、dept 的命中与边界；tenant 项按 E1 原样写入、断言当前不命中并标 B-1 `blocked`。
- Layer C 真实入口记账：经 `CheckRequest` 断言预算（`CheckBudget` 段）与速率拒绝（RPM/TPM/并发段）路径下月度/池账本不被扣减（以 pool ledger / reservation receipt 可观察状态为准），对照 `pool_ledger_test.go` 既有装配。

### Out of scope

- 任何生产改动（TS/Go 逻辑、键名、默认值）；B-1 裁决落地另开子规划。
- 真实发布/换绑/归档/池清零的 DB 链路验证（E7，标未验，不用假 store 冒充）。
- 真实下发（PG 配置 → 网关远程拉取）、真实 Redis 池、真实部署联调。
- ED-111 提额申请（非前置）；阈值数值与默认 Action 策略拍板（§10）。
- 监听端口、起服务、联网探测、装依赖、触真实账号/生产数据。

## 4. 契约引用

无主规划 C-编号。以现行代码为准原样引用：

- TS 侧：`QuotaRule{monthlyTokens, dailyTokens?, weeklyTokens?, tpm?, rpm?, maxConcurrency?, requestsPerDay?, requestsPerWeek?, requestsPerMonth?, poolScope?: ""|"dept"|"tenant", action: "block"|"warn"|"fallback"}`；`QuotaConfig.defaults.role` 默认含 `admin/staff/guest`。
- Go 侧：`Rule` json tag 与上逐字段对应（omitempty 不影响同形）；`Config{Defaults{Role,Model}, Users, Departments, APITokens, Agents}`。
- 选规则优先级：`Users[userID] > Departments[deptID] > Defaults.Model[model] > Defaults.Role[role] > Defaults.Role["staff"]`（`selectRule`，tracker.go:468）；扩展入口同序另参 apiToken/agent（`selectRuleExtended`，check_request.go）。
- 计划来源元数据 `_planSources: Record<"scopeType:scopeId", planId>` 只存在于 TS 配置对象，网关忽略（token-quota-store.ts:209 注释）。

## 5. 改动清单

### 5.1 Layer A：双库纯函数同形断言

- 位置：`enterprise/apps/admin-console/src/lib/__tests__/quota-plans-store.test.ts`（既有纯函数文件）扩展。
- 构造：一份共享合成 JSON 配置常量（user/dept/tenant 三作用域各一份规则），分别喂 PG 与 MySQL 两份 `applyPlanRuleToScope`，断言产出对象深相等、tenant 项位于 `defaults.role["_plan_tenant"]` 且 `poolScope:"tenant"`、`_planSources` 三键齐全；`removePlanRuleFromScope` 对称删除断言。
- 禁止：引入 fake DB 复写 `publishQuotaPlan` 等（E7）。

### 5.2 Layer B：网关生产读取与选择

- 位置：新增 `enterprise/apps/gateway/internal/quota/quota_chain_synthetic_test.go`。
- 构造：与 5.1 **同一份 JSON**（字段同形，E4）写入临时文件/内存配置，经生产 `loadConfig` 路径读入。
  - user 规则命中：`selectRule` 返回该 user 规则（断言 MonthlyTokens/PoolScope/Action 原值）。
  - dept 规则命中：同部门另一用户命中同一 dept 规则且 PoolScope=dept。
  - tenant 规则：请求角色为普通角色（非 `_plan_tenant` 字面量）时断言未命中计划规则、实际命中 staff 兜底——此断言命名标 `blocked/B-1`，记录断点而非宣称生效。
- 禁止：为命中 `_plan_tenant` 预置 `Defaults.Role["staff"]=计划规则` 或虚构角色。

### 5.3 Layer C：CheckRequest 入口记账（预算与速率拒绝不增加月度账）

- 位置：同一新增测试文件，复用 `pool_ledger_test.go` 的进程内 poolCounter/ledger 装配。
- 预算：构造 `CheckBudget` 可达的预算规则，经 `CheckRequest` 断言预算 receipt/头存在、warn 阈值边界（达阈告警）；同时断言月度池计数仅按 tokens 记账一次（预算计量不改写月度账本）。
- 预算拒绝：单独验证拒绝类型与月度预留补偿后用量恢复至请求前值。
- 速率：RPM/TPM 达限时断言 `CheckRequest` 拒绝类型与池用量无新增，保留已有用量。
- 并发：`AcquireConcurrencyLease` 满额时同理断言不记账（以入口返回 + ledger 为准）。

## 6. FR / NFR / AC

- **FR-1 同形配置双端一致**：WHEN 同一份合成 JSON 分别经 TS 双库纯函数产出与 Go 生产读取，THEN 三作用域规则字段在两端取值一致（月度值、poolScope、action），且 tenant 项键名两端可观察地不同（TS 写 `_plan_tenant`、Go 选择不查该键）。
  - AC-1.1：`quota-plans-store.test.ts` 断言 PG/MySQL 产出深相等且 tenant 键位置如上；`quota_chain_synthetic_test.go` 以同一 JSON 断言 Go 解码后 `Defaults.Role["_plan_tenant"]` 原样存在但 `selectRule` 不返回它。
- **FR-2 user/dept 生产选择命中**：WHEN 请求上下文带 userID/deptID，THEN `selectRule`/`selectRuleExtended` 命中对应规则，边界（恰等于 MonthlyTokens 放行、超 1 拒绝）在 Layer C 经池计数复核。
  - AC-2.1：`quota_chain_synthetic_test.go` 的 user/dept 用例断言命中与边界，计数取自进程内 poolCounter。
- **FR-3 租户计划断点固化（blocked）**：WHEN tenant 计划已由 `applyPlanRuleToScope` 写入，THEN 网关普通角色请求命中 staff 兜底而非计划规则；该用例通过只证明断点位置，不宣称租户池生效，状态标 `blocked` 待 B-1 裁决。
  - AC-3.1：`quota_chain_synthetic_test.go` 中 blocked 用例断言 `selectRule(...).MonthlyTokens == staff 值` 且 `!= _plan_tenant 值`，用例名含 `Blocked` 并在注释引用本节 B-1。
- **FR-4 预算经真实入口分验**：WHEN 经 `CheckRequest` 触发预算规则，THEN 返回带 budget receipt/头，月度账本只记 tokens 一次，预算达 warn 阈值仅告警不改写月度拦截结论。
  - AC-4.1：新增测试以 `CheckRequest` 为入口断言上述三点；禁止仅以 `budget_test.go` 既有单元结论替代。
- **FR-5 速率拒绝不扣月度账**：WHEN RPM/TPM/并发任一窗口拒绝，THEN `CheckRequest` 返回不允许（block）且池 ledger 相对请求前净增为 0。
  - AC-5.1：新增测试分别构造三窗口达限，断言入口返回值 + ledger 无净预留；禁止仅以 `limiter_test.go` 的 `AllowTPM/AllowRPM` 结论替代。
- **FR-6 未验项明示**：真实 publish/换绑/归档/池清零/远程下发不在首轮宣称通过；实施报告须逐项列「未验」或 `blocked`，不得以 Layer A 纯函数结果覆盖。
  - AC-6.1：实施报告逐项列 publish/换绑/归档/池清零/远程下发为「未验」或 `blocked`，与 §2 B-2 对账；以 `quota-plans-store.test.ts` 的 describe 范围（pure helpers）为据，不得以 Layer A 结果宣称覆盖。

- **NFR-1**：全程离线：临时文件/进程内替身，不连 PG/MySQL/Redis、不发 HTTP、不监听端口、不读真实 `quotas.json` 与生产配置路径。
- **NFR-2**：两份测试共用第 9 节唯一静态 JSON 夹具（双库函数产出期望、Go 读取输入）。不引入生产文件。

## 7. 测试命令

无网络定向命令（实施时在 06-platform 树执行；管理端侧沿用既有离线 harness 对单个测试文件定向运行，不修改 harness 本身）：

```bash
# 网关生产读取/选择与 CheckRequest 入口（新增合成用例定向）
cd enterprise/apps/gateway && go test ./internal/quota/ -run 'TestQuotaChain|TestCheckRequestSynthetic' -count=1 -v

# 管理端双库纯函数（既有离线 harness 定向该文件）
python3.12 ../ed078-local-check.py <既有分支> -- <quota-plans-store.test.ts>  # 以实施时 harness 既有用法为准，只定向 run 该文件
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/quota/ -run 'TestQuotaChain|TestCheckRequestSynthetic' -count=1` 退出 0，且管理端 `quota-plans-store.test.ts` 定向 run 全过；blocked 用例（FR-3）以断言断点现状通过、报告中标 `blocked` 计为首轮完成，不以"租户池生效"计。

## 8. 回滚方式

首轮仅新增/扩展测试文件与一份 fixture，无生产改动；回滚即删除新增测试文件和 fixture、还原扩展用例，不涉及数据与配置迁移。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/admin-console/src/lib/__tests__/quota-plans-store.test.ts
enterprise/apps/gateway/internal/quota/quota_chain_synthetic_test.go
enterprise/apps/gateway/internal/quota/testdata/ed110-plan-config.json
```

- 不得碰：一切生产文件（含 `token-quota-store.ts`、`quota-plans-store.ts`、`tracker.go`、`check_request.go`、`budget.go`、`limiter.go`）、`enterprise/features/iam/*`、portal、desktop、树外脚本、台账 `.rdflow/`。
- 清单以外的改动一律先问用户；B-1 的任何修复须待裁决后另立子规划。

## 10. 待裁决（首轮不擅定）

1. **B-1 租户键修法**：改 TS 写入键名对齐 staff、或在 Go 选择路径增加租户兜底查找、或改结构化字段——附带优先级（租户计划 vs staff 默认）须一并裁决；禁止默认手填 staff 或虚构角色。
2. **阈值与默认策略**：各作用域上限数值、默认 Action、warn 阈值百分比只按现行代码做合成断言，不新增、不调整。
3. **预算与配额叠加优先级**：只分验各自计量，不定义同时达限时的裁决顺序与文案。
4. **真实链路验证方式**：publish/下发/清零的 DB 级验证（E7/B-2）须另行授权环境与合成数据方案，首轮不做。
