# PROD-04 额度周期重置、用量独立权限与 JWT 可见性快照

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-production-hardening
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/prod04-quota-visibility`，提交 `a53dd8f03`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理员能按租户与主体把当前周期已用量安全清零并留下审计；PAT 读取 `/v1/usage` 在观察期后必须持有 `metering:usage`；JWT 直连网关时按与门户同源的用户/部门有效模型集合做观察或强制校验。

## 2. 根因与证据

对应主规划差距 **G-04**：额度无周期重置入口；用量接口无独立权限；JWT 无网关侧可见性校验。AGW-10 完成记录明确把这三项延期。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 个人月度已用量写在 JSON 文件，键为 `user_id` + `YYYY-MM`，进程内还有 `usageCache` | `enterprise/apps/gateway/internal/quota/tracker.go` `usageRow`、`checkAndAddUserLocked`、`writeUsage`、`usageCache` | 87 至 91、258 至 322、727 至 747、103 至 131 |
| 部门/租户共享池、日周 token 窗口、请求次数窗口都走 `PoolCounter`（本地文件或 PG `gateway_quota_pool_usage`） | `internal/quota/ledger.go` `PoolKey`、`LocalPoolCounter`、`PGPoolCounter`；`token_window.go` `tokenWindowPoolKey`；`request_count.go` `requestCountPoolKey` | ledger 33 至 54、105 至 119；token_window 20 至 36；request_count 76 至 95 |
| 预算已用量在文件 `budget-usage.json` 或表 `gateway_budget_usage`；预留收据结算按 `actual - reserved` 回写 | `internal/quota/budget.go` `budgetUsageRow`、`adjustBudgetReceiptLocal`；`budget_database.go` `finishBudgetDatabase` | budget 107 至 113、817 至 841；budget_database 261 至 334 |
| 消费者窗口 `ag_*` / `au_*` 也记在同一 `PoolCounter` | `internal/quota/consumer_targets.go` `reserveConsumerWindow` | 274 至 329 |
| Tracker 没有按主体重置当前周期的方法；只清月文件会让其它窗口继续拦截 | `.cursor/plans/2026-12-30-agw-10-model-meta-usage.plan.md` Out of scope | 52 |
| `/v1/usage` 只要求 `workspace:chat`，结果按凭证主体收窄 | `internal/server/models_usage_handlers.go` `handleUsage` | 111 至 145 |
| PAT 允许的 scope 为 `workspace:chat`、`desktop:managed` 与 `PAT_SCOPES`，不含用量独立权限 | `enterprise/packages/iam-core/src/pat-service.ts` `ALLOWED_PAT_SCOPES` | 98 至 102 |
| 管理台 PAT 创建页只勾选托管智能体 scope | `enterprise/apps/admin-console/src/app/admin/_sections/api-tokens.tsx` 创建对话框 | 298 至 316 |
| PAT 模型校验已有 `GATEWAY_MODEL_ACCESS_MODE`；JWT 身份直接放行 | `internal/server/model_access.go` `enforceModelAccess`；`internal/modelaccess/modelaccess.go` `ModeFromEnv` | model_access 13 至 31；modelaccess 23 至 34 |
| 门户有效模型 = 启用集合经部门祖先链再与用户配置求交 | `enterprise/apps/web-portal/src/lib/effective-models.ts` `computeEffectiveDeptAllowed`、`computeEffectiveUserAllowed`；调用点 `admin-providers-reader.ts` `listAvailableModelsForUser` | effective-models 33 至 44、103 至 110；reader 197 至 219 |
| 管理台已有同一套纯函数副本，用户模型编辑走它，不是第二套求交规则 | `enterprise/apps/admin-console/src/lib/effective-models.ts` 同名函数；`user-models-store.ts` `computeUserParentAllowed` | effective-models 33 至 110；store 61 至 79 |
| 访问规则快照：loader 轮询、`HasGood`、configstatus、从未加载且 enforce 则拒绝 | `internal/authz/loader.go` `Loader`；`internal/server/access_rules.go` `enforceAccessRules`；`internal/configstatus/status.go` `DomainAccessRules` | loader 29 至 53、115 至 140；access_rules 14 至 27；status 18 至 23 |
| 管理台内部快照路由用内部 Bearer，网关 `HTTPGet` 自动带同一令牌 | `admin-console/src/app/api/internal/access-rules-snapshot/route.ts`；`internal/gatewayinternal/http.go` `HTTPGet` | route 8 至 10；http 21 至 43 |
| 网关内部写接口先例：`POST /internal/keypool/reset`，管理台用内部令牌调用 | `internal/server/server.go` Router；`admin-console/src/lib/db-stores/postgresql/gateway-channels-store.ts` | server 825；store 249 |
| 管理台写操作审计走 `auditConsoleEvent` → `insertAuditEvent` | `admin-console/src/lib/console-audit.ts` `auditConsoleEvent` | 9 至 24 |

## 3. In scope / Out of scope

### In scope

- 网关 `Tracker.ResetPeriodUsage`：按租户 + 主体清当前周期计数，返回重置前已用量。
- 网关 `POST /internal/quota/reset`（内部令牌）与管理台 `POST /api/metering/quota/reset`（`metering:manage`）及额度页入口。
- 重置写网关审计事件与管理台 `auditConsoleEvent`。
- PAT 增加 `metering:usage`：`ALLOWED_PAT_SCOPES`、`SCOPE_REGISTRY.metering`、签发校验、管理台创建页勾选。
- `/v1/usage` 按 `GATEWAY_USAGE_SCOPE_MODE` 收紧 PAT。
- 管理台 `GET /api/internal/model-visibility-snapshot`，复用管理台已有 `computeEffective*`。
- 网关可见性 loader 轮询该快照并接入 configstatus；JWT 在 `GATEWAY_JWT_MODEL_VISIBILITY_MODE` 下校验模型列表与调用。
- 文件账本与数据库账本的自动化测试；真实 PG 容器实测记录。

### Out of scope

- 不改预算求值口径、限额字段、告警阈值、链预算 `period=task` 计数。
- 不改 MA 计量历史：`usage_records`、用量 jsonl、`/v1/usage` 聚合结果在重置后仍保留历史行。
- 不改 `modelaccess.Allowed` 的匹配规则，不改 PAT `allowed_models` 路径。
- 不把缺省模式改成 enforce。
- 不改访问规则求值、工具出口、审批单状态。
- 不改 `desktop/`、门户页面、PROD-01 将新增的管理台路由。
- 不新增 Redis 作为额度账本。
- 不重置 TPM/RPM/并发租约（它们不是周期已用量）。
- 不支持 `role`、`model` 作为重置主体：这两类规则没有独立计数器，用量记在用户或池上。

## 4. 契约引用

实现主规划 **C-02**（原文照抄）：

- 用量独立权限、JWT 可见性校验都提供环境变量模式（默认观察），观察期满确认无误伤后再切强制；切强制的决定和时间写进验证记录，不在本规划内直接改缺省为强制，除非实测证据支持且子规划写明。
- 归属差距：G-04。回滚开关：各自的环境变量模式。

实现主规划 **C-01** 中与本包相关的隔离约定：数据库容器端口 `15644`，容器名 `agw-prod-pg4`。

实现主规划 **C-03**：验证记录写到 `docs/verification/2027-01-02-production-hardening/prod-04-quota-visibility.md`。

本规划冻结的接口与数据（子规划内约定，不改主规划其它契约）：

### 4.1 重置范围语义

支持的 `subject_kind`：`user` | `dept` | `tenant` | `pat` | `agent`。请求必须带 `tenant_id` 与 `subject_id`。`role` / `model` 返回 HTTP 400，`error` 为 `unsupported_subject`。

当前周期一律用与计数路径相同的时钟：月度 `requestCountNow().UTC().Format("2006-01")`；日/周 token 与请求次数用 `requestWindowPeriod`；预算用 `budgetPeriodKey`；消费者窗口用快照时区的 `consumerPeriodKey`。没有消费者快照时跳过 `ag_*` / `au_*`，不报错。

**清除（当前周期计数器归零，行可留 used=0）：**

| 主体 | 月度文件 `quota-usage.json` | 池 / 窗口 / 请求次数 | 预算账本 | 消费者窗口 |
| --- | --- | --- | --- | --- |
| `user` | `user_id=subject_id` 且 `month=当前月` 的 `used_total` 置 0，并删掉对应 `usageCache` 键 | `tok_day`/`tok_week` 且 `scope_id=user::{id}`；`req_day`/`req_week`/`req_month` 且 identity 为 `user::{id}` | `dimension=user` 且 `dimension_key=subject_id` 的当前 day/week/month 行 | `au_day`/`au_week`/`au_month` 且 `scope_id` 以 `:{subject_id}` 结尾 |
| `dept` | 不清个人月文件 | `scope_type=dept` 且 `scope_id=subject_id` 的当前月池；identity 为 `dept::{id}` 的日周 token 与请求次数 | `dimension=dept` 且 `dimension_key=subject_id` | 不清 `au_*` |
| `tenant` | 不清个人月文件 | `scope_type=tenant` 且 `scope_id=tenant_id` 的当前月池；identity 为 `tenant::{id}` 的窗口 | `dimension=tenant` 与 `dimension=company` 且 key 为该租户的当前周期行 | 不清 |
| `pat` | 不清（月度个人计数键是 user_id，不是 PAT） | identity 为 `pat::{id}` 的日周 token 与请求次数 | 不清（预算键是 user/dept/tenant/agent） | 不清 |
| `agent` | `user_id=agent:{subject_id}` 的当前月行（与 `appliedAgentRule` 的 subject 一致） | 该 agent 作为 `AgentID` 时 identity 为 `user::{...}` 的窗口不在本主体下清 | `dimension=agent` 且 `dimension_key=subject_id` | `ag_day`/`ag_week`/`ag_month` 且 `scope_id=subject_id`；该 agent 下全部 `au_*`（`scope_id` 前缀 `{agent}:`） |

**保留：**

- 非当前周期的月/日/周行。
- `gateway_quota_ledger` 历史行；重置在 PG 池路径追加一条 `event=reset` 的 ledger 行，不删旧行。
- `usage_records` 与用量 jsonl。
- 预算预留表 `gateway_budget_reservations` 的历史收据行；只把对应 `gateway_budget_usage.used_value` 置 0，并把该主体当前周期仍为 `reserved` 的收据标成 `reset`（见 4.2）。
- 配额规则、预算规则本身。

**存储模式覆盖：**

- 文件账本：`GATEWAY_BUDGET_BACKEND` 不是 `database`，池后端不是 `pg`。月文件、本地池文件、预算文件、进程内请求次数 map 全部按上表处理。
- 数据库账本：`GATEWAY_QUOTA_POOL=on` 且 `GATEWAY_QUOTA_POOL_BACKEND=pg`，并且 `GATEWAY_BUDGET_BACKEND=database`。池/窗口/请求次数走 PG `UPDATE used_total=0`；预算走 `UPDATE gateway_budget_usage SET used_value=0`。
- 个人月度计数在两种模式下都只存在 `quota-usage.json`，没有 PG 表。这是现状，本包不新建个人月度表。
- 请求次数本地后端是进程内 map，不是文件；文件模式下重置该 map。PG 模式下走池表。
- MySQL 方言的池/预算表结构已存在，本包重置 SQL 走现有 `database.Handle`；实机验收只跑指定 PG 容器。MySQL 实机不在本包范围。

### 4.2 并发原子性

重置与准入共用现有锁，禁止先读后写的无锁清零。

1. 个人月文件：持有 `Tracker.mu` 与 `lockUsageFile`，与 `adjustUserReservation` 相同。
2. 本地池：持有 `LocalPoolCounter.mu` 与池文件 flock，与 `Add` 相同。
3. PG 池：单事务内对该行 `SELECT ... FOR UPDATE`，再 `used_total=0`，再插入 `event=reset`。
4. 文件预算：持有预算文件 flock。
5. 数据库预算：事务内对目标 `gateway_budget_usage` 行 `FOR UPDATE` 后置 0。

进行中的预留不得把计数算偏，规则如下：

- Tracker 为每个被清零的计数键记下 `resetEpoch`（进程内，键为计数器身份字符串）。准入成功时把当时 epoch 写入 `ReservationLine` 的新字段 `Epoch`（预算行写在 `BudgetReceiptLine` 的新字段 `Epoch`）。
- `FinishReservation` / `finishBudgetDatabase` / 文件预算结算：若该行 `Epoch` 小于当前 `resetEpoch`，跳过对该计数器的 delta 回写，只把收据标完成。预留发生在重置前的用量已被重置丢弃，结算不得再减一次，也不得把 actual 加回已清零的计数器。
- 重置之后新准入的 epoch 等于新值，正常结算。
- 数据库预算：重置事务把该主体当前周期 `state=reserved` 的 `gateway_budget_reservations` 更新为 `state=reset`。随后 `finishBudgetDatabase` 读到 `reset` 时直接返回成功，不再改 `used_value`。
- 测试必须覆盖：限额 100，先预留 60，重置后计数为 0；再预留 60 必须允许；然后把第一笔按 actual=60 结算，计数仍为 60，不得变成 0 或 120。

### 4.3 重置 HTTP

网关：`POST /internal/quota/reset`  
鉴权：与其它 `/internal/*` 相同的内部 Bearer。  
请求 JSON：

```json
{"tenant_id":"T1","subject_kind":"user","subject_id":"U1","actor_user_id":"admin-1"}
```

成功 200：

```json
{"ok":true,"tenant_id":"T1","subject_kind":"user","subject_id":"U1","before":{"monthly_tokens":12,"windows":[{"scope_type":"tok_day","scope_id":"user::U1","period":"2027-01-01","used":12}],"budget":[{"dimension":"user","key":"U1","period":"2027-01","unit":"tokens","used":12}]}}
```

失败：401 未授权；400 缺字段或主体不支持；503 存储失败。  
网关在改计数之前写审计事件：`event_type=quota_period_reset`，`tenant_id`，`user_id=actor_user_id`，`route=/internal/quota/reset`，并把 `before` 放进现有可扩展 JSON 字段 `attempts`（`json.RawMessage`）。审计写失败则不改计数，返回 503。

管理台：`POST /api/metering/quota/reset`  
守卫：`requireAdminScope(["metering:manage"])`。  
先 `auditConsoleEvent(session, "metering.quota_period_reset", subject_kind, {subject_id, tenant_id})`，再调用网关内部重置；网关失败则把错误返回给界面，已写的管理台审计保留。  
界面：`enterprise/apps/admin-console/src/app/metering/quota/page.tsx` 增加「重置当前周期用量」区块：主体类型下拉、主体 ID 输入、确认按钮。成功 toast「已重置当前周期用量」。失败 toast 显示返回的中文或英文错误句，不展示内部路径、环境变量名、堆栈。

### 4.4 用量独立权限

- 新 scope 字符串：`metering:usage`。
- `SCOPE_REGISTRY.metering` 增加 `"usage"`，使 `metering:usage` 成为注册 scope。
- `ALLOWED_PAT_SCOPES` 增加 `"metering:usage"`。不把它写入 `PAT_SCOPES`（那是托管智能体清单，管理台测试要求与 `MA_PAT_SCOPE_OPTIONS` 逐项相等）。
- 签发上限：`assertPatScopeCeiling` 对 `metering:usage` 视为 PAT 能力。目标用户持有 `workspace:chat` 即可被授予 `metering:usage`，不要求目标账号角色已含该 scope。操作者仍须通过现有 `user:update` 守卫。
- 环境变量 `GATEWAY_USAGE_SCOPE_MODE`：`off` | `observe` | `enforce`。空值与无法识别的值视为 `observe`。
- JWT 调用 `/v1/usage`：仍只要求 `workspace:chat`，本开关不收紧 JWT。
- PAT 调用 `/v1/usage`：
  - 仍先要求 `workspace:chat`（或已持有 `metering:usage`）。
  - `off`：保持现状，不额外检查。
  - `observe`（缺省）：仅有 `workspace:chat`、没有 `metering:usage` 的存量 PAT 仍返回 200，并打日志 `usage_scope_observe`（含 token id，不含令牌明文）。
  - `enforce`：PAT 必须持有 `metering:usage`，否则 403，`message` 为 `missing metering:usage scope`。
- 管理台 PAT 创建页在托管智能体权限之外增加独立勾选「允许查询用量」，勾选后 scopes 含 `workspace:chat` 与 `metering:usage`。文案不出现内部路径或环境变量名。

### 4.5 JWT 可见性快照

管理台路由前缀：`/api/internal/model-visibility-snapshot`（避开 PROD-01 可能占用的其它 internal 名）。  
鉴权：`isGatewayInternalAuthorized`。  
查询参数 `tenant_id` 可省略，省略时用管理台当前租户解析函数（与 `/api/internal/quotas` 相同的 `resolveTenantId`）。

响应形状：

```json
{
  "version": "2027-01-01T00:00:00.000Z",
  "tenantId": "T1",
  "unrestricted": ["acme/m1", "acme/m2", "team-chat"],
  "departments": {"D1": ["acme/m1", "team-chat"]},
  "users": {
    "U1": {"deptId": "D1", "email": "u1@examplecorp.local", "models": ["acme/m1"]}
  }
}
```

- `unrestricted`：当前租户全部启用的 `providerId/modelName`，加上门户同样规则下目标全部可见的虚拟模型名。
- `departments[deptId]`：对该部门祖先链调用管理台 `computeEffectiveDeptAllowed` 的结果，再按门户 `listAvailableModelsForUser` 的虚拟模型规则补上虚拟名。
- `users[userId].models`：`computeEffectiveUserAllowed(deptEffective, mergeUserStoredSet(...))`，用户键收集与门户一致：`userId` 与 `email:{normalized}`。
- **复用点（禁止再写一份求交）：** 快照构建函数只 import `enterprise/apps/admin-console/src/lib/effective-models.ts` 的 `computeEffectiveDeptAllowed`、`computeEffectiveUserAllowed`、`mergeUserStoredSet`、`collectUserAssignmentKeys`。这四个函数与门户 `enterprise/apps/web-portal/src/lib/effective-models.ts` 同名同语义。启用模型 ID 用管理台已有 `listAllEnabledModelIds`，分配表用已有 `listAllAssignments`，部门祖先用 `listDepartmentAncestorIds`，用户列表分页调用 `listAdminUsers` 直到取完，部门列表用 `listDepartmentsFlat`。虚拟模型目标可见性按门户 `targetVisible` 的同一比较规则实现为快照构建文件内的局部函数，比较规则写进该文件注释并指向门户函数名，不把门户文件复制进管理台。
- 用户超过 200 人时必须翻页，不得只导出第一页。

网关 loader：新建 `enterprise/apps/gateway/internal/modelvisibility/loader.go`，结构照抄 `authz.Loader`：读 `GATEWAY_REMOTE_MODEL_VISIBILITY_URL`，5 秒轮询，`HTTPGet`，404 且已有好快照则保留，`HasGood`/`SetSnapshot`/`SetConfigStatus`。  
configstatus 新域：`DomainModelVisibility = "model_visibility"`。`FillCoreDomains` 与依赖它的测试把该域列入核心域清单。

环境变量 `GATEWAY_JWT_MODEL_VISIBILITY_MODE`：`off` | `observe` | `enforce`。空值与无法识别的值视为 `observe`。  
PAT 路径不读该快照，继续只用 `allowed_models`。

JWT（`AuthViaPAT=false`）校验：

- `off`：不校验。
- 快照 `HasGood=false`：与访问规则相同——`observe` 放行并打日志 `model_visibility_snapshot_missing`；`enforce` 拒绝，HTTP 403，`message` 为 `model not allowed`。
- 快照已加载：取 `users[userId].models`；用户不在快照中则取 `departments[deptId]`；部门也不在则视为不限制。请求模型用现有 `modelaccess.Allowed` 对应该列表（空列表表示不限制，与 PAT 空 `allowed_models` 相同）。不在列表中：`observe` 放行并打日志 `model_visibility_observe`；`enforce` 403。
- `GET /v1/models` 对 JWT 使用同一列表过滤；observe 且模型不在列表中时仍返回该模型（与调用观察语义一致：观察期不改变可见结果以外的拒绝）。为避免列表与调用不一致：observe 下 `/v1/models` 仍返回过滤后的列表，但调用不拒绝；enforce 下列表与调用都拒绝不可见模型。
- 本规划不把缺省改为 enforce。验证记录写明实测时实际开关值。

### 关键决策与不变量

- 重置不清历史计量，只清当前周期拦截计数。
- 重置与预留结算靠 epoch / 预算收据 `reset` 状态对齐，禁止结算把已清零计数减成负数后再被后续请求看到错误余额。
- 可见性口径只有 `computeEffective*` 这一套。
- PAT `allowed_models` 与 JWT 快照同时存在时：PAT 仍只走 `allowed_models`。
- 三个新开关缺省都是观察或沿用现有 PAT 模式；本包验证可以临时把某一开关设为 enforce，但不得改代码缺省值。

## 5. 改动清单

### T-1 重置核心

- 位置：新建 `enterprise/apps/gateway/internal/quota/reset.go`；`reservation_receipt.go` 的 `ReservationLine` 与 `finishReservation`；`budget.go` 的 `BudgetReceiptLine`；`budget_database.go` 的 `finishBudgetDatabase`。
- 锚点：`type ReservationLine struct {`；`func (t *Tracker) finishReservation`；`func (t *Tracker) finishBudgetDatabase`。
- 改之前：没有 `ResetPeriodUsage`；结算总是按 actual-reserved 回写。
- 改之后：

```go
type ResetSubject struct {
    TenantID, Kind, ID string
}
type ResetBefore struct { /* monthly, windows, budget 摘要 */ }
func (t *Tracker) ResetPeriodUsage(subj ResetSubject) (ResetBefore, error)
```

  按 4.1 收集并清零；按 4.2 递增 epoch。`ReservationLine` 增加 `Epoch uint64`。结算时 epoch 落后则跳过回写。

### T-2 重置 HTTP 与审计

- 位置：`internal/server/server.go` Router 在 `r.Post("/internal/keypool/reset", s.handleKeypoolReset)` 旁增加 `r.Post("/internal/quota/reset", s.handleQuotaReset)`；新建 `internal/server/quota_reset_handlers.go`。
- 改之前：没有该路由。
- 改之后：校验内部令牌与 JSON；先写 `quota_period_reset` 审计，再调用 `ResetPeriodUsage`。

### T-3 管理台重置入口

- 位置：新建 `enterprise/apps/admin-console/src/app/api/metering/quota/reset/route.ts` 与测试；`metering/quota/page.tsx`；`messages/zh.json` 与 `messages/en.json` 的 metering.quota 文案。
- 改之前：额度页只能改规则，不能清已用量。
- 改之后：`metering:manage` 守卫；调用网关 `/internal/quota/reset`；页面提供主体类型与主体 ID。

### T-4 PAT scope

- 位置：`iam-core/src/pat-service.ts` `ALLOWED_PAT_SCOPES` 与 `assertPatScopeCeiling`；`iam-core/src/scope-registry.ts` `SCOPE_REGISTRY.metering`；`api-tokens.tsx`；`api-tokens/__tests__/route.test.ts` 的 mock 允许列表；中英文文案。
- 改之前：`["workspace:chat", "desktop:managed", ...PAT_SCOPES]`。
- 改之后：数组末尾增加 `"metering:usage"`；ceiling 对它按 4.4 放行。

### T-5 `/v1/usage` 收紧

- 位置：`models_usage_handlers.go` `handleUsage`；`models_usage_test.go`。
- 锚点：`if !s.hasEffectiveScope(r, identity, "workspace:chat")`。
- 改之前：PAT 与 JWT 都只查 `workspace:chat`。
- 改之后：JWT 不变；PAT 走 4.4 的模式开关。

### T-6 可见性快照接口

- 位置：新建 `admin-console/src/lib/model-visibility-snapshot.ts`、`admin-console/src/app/api/internal/model-visibility-snapshot/route.ts` 及测试。
- 改之前：没有该路由。
- 改之后：按 4.5 输出 JSON；未授权 401。

### T-7 网关 loader 与 JWT 校验

- 位置：新建 `internal/modelvisibility/loader.go` 与测试；`configstatus/status.go`；`server.go` 启动 loader；`model_access.go` `enforceModelAccess`；`models_usage_handlers.go` `modelVisibleToIdentity`；`model_access_test.go` 里「JWT identity must pass」改为在可见性 off 或快照允许时通过。
- 改之前：JWT 在 `enforceModelAccess` 直接 `return true`。
- 改之后：PAT 分支保持原样；JWT 分支走 4.5。

### T-8 验证记录

- 位置：新建 `docs/verification/2027-01-02-production-hardening/prod-04-quota-visibility.md`。
- 内容：环境、命令、退出码、关键输出、模式开关实际值、容器删除记录。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理台持 `metering:manage` 的会话对合法主体请求重置，THEN 网关把该主体当前周期计数清零，响应带重置前已用量，并写出含操作人、主体、重置前已用量的审计。
  - AC-1.1 [file-reset]：文件账本下用户月用量 40，重置后已用为 0，返回 before.monthly_tokens=40。
  - AC-1.2 [db-reset]：数据库账本下租户池已用 40，重置后池计数为 0，ledger 保留旧行并新增 reset 行。
  - AC-1.3 [invalid]：`subject_kind=role` 返回 400 `unsupported_subject`，计数不变。
  - AC-1.4 [auth]：管理台无 `metering:manage` 时重置接口 403。
  - AC-1.5 [audit]：网关重置成功时审计事件含操作人、主体与重置前已用量。
- **FR-2**：WHEN 重置与进行中的预留交错，THEN 重置后新请求按 0 起算，旧收据结算不把计数改回错误值。
  - AC-2.1 [concurrent]：限额 100，预留 60，重置，再预留 60 允许，再结算第一笔 actual=60，最终已用为 60。
- **FR-3**：WHEN PAT 调用 `/v1/usage`，THEN 按 `GATEWAY_USAGE_SCOPE_MODE` 决定是否要求 `metering:usage`。
  - AC-3.1 [observe]：缺省或 `observe` 下，仅 `workspace:chat` 的 PAT 返回 200。
  - AC-3.2 [enforce]：`enforce` 下，仅 `workspace:chat` 的 PAT 返回 403；持有 `metering:usage` 的 PAT 返回 200。
  - AC-3.3 [issue]：管理台创建 PAT 可提交含 `metering:usage` 的 scopes，未知 scope 仍 400。
- **FR-4**：WHEN 网关已加载可见性快照且身份为 JWT，THEN 不可见模型在 observe 下被记录且调用仍通过，在 enforce 下调用被拒绝；`/v1/models` 不列出不可见模型。
  - AC-4.1 [jwt-observe]：快照中用户只能看 `acme/visible`，请求 `acme/hidden` 时 observe 放行。
  - AC-4.2 [jwt-enforce]：同一配置 enforce 下返回 403。
  - AC-4.3 [missing]：快照从未加载且 enforce 时 JWT 调用被拒绝；observe 时放行。
  - AC-4.4 [pat]：PAT 仍只按 `allowed_models` 校验，不读 JWT 快照。
- **FR-5**：WHEN 快照接口计算用户有效模型，THEN 结果等于管理台 `computeEffectiveUserAllowed` 对同一输入的输出。
  - AC-5.1 [snapshot]：部门只允许 `a/A`，用户配置 `a/A` 与 `a/B`，快照中该用户 models 仅为 `a/A`。
- **FR-6**：WHEN 本包实机验收结束，THEN 验证记录写明真实 PG 重置回零、并发预留不超额、JWT 可见性至少一例，以及容器已删除。
  - AC-6.1 [live]：验证文件包含上述实测命令、退出码与关键输出。
- **NFR-1**：重置与准入使用同一把存储锁或同一行锁；文件账本与数据库账本都有自动化测试。
- **NFR-2**：管理台面向操作者的文案不出现仓库路径与环境变量名。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | file-reset | REQ | T-1 | `enterprise/apps/gateway/internal/quota/reset_test.go::TestResetUserFileLedgerClearsCurrentMonth` | 用户月用量 40，重置后 used=0，返回 before.monthly_tokens=40 |
| AC-1.2 | db-reset | REQ | T-1 | `enterprise/apps/gateway/internal/quota/reset_real_db_test.go::TestResetTenantPoolDatabaseLedger` | PG 池 used_total=0；ledger 保留旧行并新增 reset |
| AC-1.3 | invalid | REQ | T-2 | `enterprise/apps/gateway/internal/server/quota_reset_handlers_test.go::TestQuotaResetRejectsRole` | HTTP 400 且 error=unsupported_subject，计数不变 |
| AC-1.4 | auth | REQ | T-3 | `enterprise/apps/admin-console/src/app/api/metering/quota/reset/__tests__/route.test.ts::rejectsWithoutMeteringManage` | 无 metering:manage 时 HTTP 403 |
| AC-1.5 | audit | REQ | T-2 | `enterprise/apps/gateway/internal/server/quota_reset_handlers_test.go::TestQuotaResetWritesAudit` | 审计 event_type=quota_period_reset，含 actor 与 before |
| AC-2.1 | concurrent | REQ | T-1 | `enterprise/apps/gateway/internal/quota/reset_test.go::TestResetDuringReservationDoesNotSkew` | 预留 60、重置、再预留 60、结算第一笔后 used=60 |
| AC-3.1 | observe | REQ | T-5 | `enterprise/apps/gateway/internal/server/models_usage_test.go::TestUsagePATObserveAllowsWorkspaceChat` | 仅 workspace:chat 的 PAT 得到 HTTP 200 |
| AC-3.2 | enforce | REQ | T-5 | `enterprise/apps/gateway/internal/server/models_usage_test.go::TestUsagePATEnforceRequiresMeteringUsage` | 无 metering:usage 为 403，有则为 200 |
| AC-3.3 | issue | REQ | T-4 | `enterprise/apps/admin-console/src/app/api/admin/api-tokens/__tests__/route.test.ts::issuesMeteringUsageScope` | 提交 metering:usage 可签发，未知 scope 仍 400 |
| AC-4.1 | jwt-observe | REQ | T-7 | `enterprise/apps/gateway/internal/server/model_access_test.go::TestJWTVisibilityObserveAllowsHidden` | JWT 请求不可见模型时函数返回 true |
| AC-4.2 | jwt-enforce | REQ | T-7 | `enterprise/apps/gateway/internal/server/model_access_test.go::TestJWTVisibilityEnforceDeniesHidden` | JWT 请求不可见模型时 HTTP 403 |
| AC-4.3 | missing | REQ | T-7 | `enterprise/apps/gateway/internal/server/model_access_test.go::TestJWTVisibilityNeverLoaded` | 从未加载时 enforce 拒绝、observe 放行 |
| AC-4.4 | pat | REQ | T-7 | `enterprise/apps/gateway/internal/server/model_access_test.go::TestEnforceModelAccessRejectsOutsidePATScope` | PAT 仍按 allowed_models 拒绝名单外模型 |
| AC-5.1 | snapshot | REQ | T-6 | `enterprise/apps/admin-console/src/lib/__tests__/model-visibility-snapshot.test.ts::computesUserModelsWithEffectiveHelpers` | 部门只允许 a/A 时用户 models 仅为 a/A |
| AC-6.1 | live | REQ | T-8 | `manual:docs/verification/2027-01-02-production-hardening/prod-04-quota-visibility.md` | 记录真实 PG 重置回零、并发预留不超额、JWT 可见性一例、容器已删除 |

## 7. 测试命令

在 `enterprise/apps/gateway`：

```bash
go test ./internal/quota/ ./internal/modelaccess/ ./internal/modelvisibility/ ./internal/server/ ./internal/configstatus/ ./internal/authz/
go vet ./internal/quota/ ./internal/modelaccess/ ./internal/modelvisibility/ ./internal/server/ ./internal/configstatus/
```

在 `enterprise/apps/admin-console`：

```bash
pnpm exec vitest run src/app/api/metering/quota/reset/__tests__/route.test.ts src/app/api/admin/api-tokens/__tests__/route.test.ts src/app/api/internal/model-visibility-snapshot/__tests__/route.test.ts src/lib/__tests__/model-visibility-snapshot.test.ts src/lib/__tests__/effective-models.test.ts
pnpm typecheck
```

`pnpm typecheck` 若仍有仓库基线错误，逐条列出，并确认没有本包新引入的错误。

真实 PG（容器名与端口按 C-01）：

```bash
docker run -d --name agw-prod-pg4 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=agenticx -p 15644:5432 postgres:16
```

迁移后设置 `GATEWAY_QUOTA_TEST_DATABASE_URL` 指向该库，跑 `go test ./internal/quota/ -run 'Reset|ReservationReal' -count=1`。进程级 JWT 可见性用网关进程或 `httptest` 加真实 loader 拉快照，至少一例。结束后 `docker rm -f agw-prod-pg4`。

### 7.1 完成判定

- 判定命令：`cd /Users/damon/myWork/agx-prod4-gateway/enterprise/apps/gateway && go test ./internal/quota/ ./internal/modelaccess/ ./internal/modelvisibility/ ./internal/server/ ./internal/configstatus/ && go vet ./internal/quota/ ./internal/modelaccess/ ./internal/modelvisibility/ ./internal/server/ ./internal/configstatus/`

## 8. 回滚方式

- 用量权限：`GATEWAY_USAGE_SCOPE_MODE=off` 或保持缺省 observe。
- JWT 可见性：`GATEWAY_JWT_MODEL_VISIBILITY_MODE=off`，或不配置 `GATEWAY_REMOTE_MODEL_VISIBILITY_URL`。
- 重置入口：回退本包提交后接口消失；已清零的计数不能自动恢复，只能等下一周期或从备份恢复运行时文件与表。
- PAT 新 scope：回退后旧二进制会忽略未知 scope；已签发含 `metering:usage` 的令牌在旧白名单下无法再签发，已发出的令牌校验取决于旧代码是否原样保存 scopes 数组。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/quota/**
enterprise/apps/gateway/internal/modelaccess/**
enterprise/apps/gateway/internal/modelvisibility/**
enterprise/apps/gateway/internal/configstatus/**
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/models_usage_handlers.go
enterprise/apps/gateway/internal/server/models_usage_test.go
enterprise/apps/gateway/internal/server/model_access.go
enterprise/apps/gateway/internal/server/model_access_test.go
enterprise/apps/gateway/internal/server/quota_reset_handlers.go
enterprise/apps/gateway/internal/server/quota_reset_handlers_test.go
enterprise/apps/gateway/internal/server/config_status_test.go
enterprise/apps/admin-console/src/app/api/metering/quota/reset/**
enterprise/apps/admin-console/src/app/api/admin/api-tokens/**
enterprise/apps/admin-console/src/app/api/internal/model-visibility-snapshot/**
enterprise/apps/admin-console/src/app/admin/_sections/api-tokens.tsx
enterprise/apps/admin-console/src/app/metering/quota/page.tsx
enterprise/apps/admin-console/src/lib/model-visibility-snapshot.ts
enterprise/apps/admin-console/src/lib/__tests__/model-visibility-snapshot.test.ts
enterprise/apps/admin-console/src/lib/ma/pat-scope-options.ts
enterprise/apps/admin-console/messages/zh.json
enterprise/apps/admin-console/messages/en.json
enterprise/packages/iam-core/**
docs/verification/2027-01-02-production-hardening/prod-04-quota-visibility.md
.cursor/plans/2027-01-01-prod-04-quota-visibility.plan.md
.cursor/plans/pending/2027-01-01-prod-04-quota-visibility.plan.md
```

- 不得碰的文件或函数：`evaluateBudgetTarget`、`budgetDelta`、`selectBudgetTargets` 的限额选择、`modelaccess.Allowed` 匹配语义、`usage_records` 写入、`internal/metering/query.go` 的历史聚合、`desktop/`、`web-portal` 页面、`PAT_SCOPES` 数组本身。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
