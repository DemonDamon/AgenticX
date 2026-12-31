# AGW-10 模型元数据、计价单位与开放用量

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw10-12-meta-probe`，提交 `41d8a3172`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

网关对外提供需认证的模型列表与调用凭证自身用量查询；模型快照以向后兼容方式承载能力与计价倍率字段；点数由已落盘费用派生，不新建账本。

## 2. 根因与证据

对应主规划阶段 1 的 AGW-10，以及证据 E-10 中「门户模型有 capabilities、网关选模不使用」的元数据缺口。选模过滤本身归 AGW-11，本期只把字段与只读接口落地。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 供应商快照模型只有 name/label/capabilities/enabled | `enterprise/apps/gateway/internal/runtimeconfig/runtimeconfig.go` `ProviderModel` | 33 至 38 |
| 门户只读 capabilities 字符串数组 | `enterprise/apps/web-portal/src/lib/admin-providers-reader.ts` `ProviderModelRecord` | 36 至 41 |
| 供应商表 `models` 已是 JSON，加字段不必改表结构 | `enterprise/packages/db-schema/src/schema/runtime-config.ts` `enterpriseRuntimeModelProviders.models` | 36 |
| 路由没有 `GET /v1/models` 与 `GET /v1/usage` | `enterprise/apps/gateway/internal/server/server.go` `Router` | 783 至 798 |
| PAT 模型范围由 `modelaccess.Allowed` 判定 | `enterprise/apps/gateway/internal/modelaccess/modelaccess.go`；`server/model_access.go` `enforceModelAccess` | 全文件 |
| 虚拟模型加载器可 `SetSnapshot`，无 List 方法 | `enterprise/apps/gateway/internal/virtualmodel/loader.go` | 60 至 65、168 至 184 |
| 用量写入 `usage_records` 或 `GATEWAY_USAGE_LOG` jsonl；记录无 Agent 字段 | `internal/metering/reporter.go` `UsageRecord` 与 INSERT；`internal/server/server.go` sink 装配；`internal/server/cache_integration.go` `ReportAsync` | reporter 14 至 36、67 至 97；server 143 至 167；cache 198 至 220 |
| `usage_records` 无 `billing_agent_id` | `enterprise/packages/db-schema/src/schema/usage-records.ts` | 全表 |
| 计价倍率已在 `pricing.yaml` 的 `billing_multiplier`，写入时乘进 `cost_usd` | `internal/metering/pricing.go` `ComputeCost`、`billingMultiplier` | 319 至 359 |
| PAT 允许的 scope 只有 `workspace:chat`、`desktop:managed` 与托管 Agent scope，不含 `metering:read` | `enterprise/packages/iam-core/src/pat-service.ts` `ALLOWED_PAT_SCOPES`；`enterprise/packages/core-api/src/managed-agents.ts` `PAT_SCOPES` | pat-service 98；managed-agents 44 至 64 |
| 配额用量分散在用户月文件、池计数、预算账本、日周窗口，Tracker 没有按主体重置当前周期的方法 | `internal/quota/tracker.go` `Tracker` 字段与 `writeUsage`；`internal/quota/budget.go` | tracker 103 至 131、727 至 747 |
| 最新迁移 PG `0093`、MySQL `0067` | `drizzle/meta/_journal.json`；`migration-inventory.test.ts` | journal 末条；inventory 16 至 35 |

## 3. In scope / Out of scope

### In scope

- `ProviderModel` 增加可选能力字段；旧快照缺字段时 JSON 反序列化成功。
- 门户 `admin-providers-reader` 透传这些可选字段，避免门户读路径丢掉元数据。
- `GET /v1/models`：认证 + `workspace:chat`；返回启用的供应商模型与启用的虚拟模型；PAT 的 `allowed_models` 非空时用 `modelaccess.Allowed` 收窄。
- `usage_records` 增加可空列 `billing_agent_id`（双方言）；写入路径带上 `identity.BillingAgentID`，空则写 `identity.AgentID`。
- `GET /v1/usage`：认证 + `workspace:chat`；只返回当前凭证自己的用量；按模型与 Agent 聚合；数据来自数据库 `usage_records` 或 jsonl 文件，读不到存储时返回 503，不返回伪造数字。
- 点数 `points` 等于已落盘 `cost_usd * 1000000`；查询时不按当前倍率重算历史行。

### Out of scope

- 管理台模型页编辑能力字段（本任务文件边界不含 `admin-console`）。
- JWT 用户级可见模型快照（门户 `listAvailableModelsForUser` 的部门/用户级联）；网关当前没有该快照加载器。JWT 调用者看到本租户全部启用模型。
- 独立 scope `usage:read` 与给 PAT 发放 `metering:read`：二者都要改 IAM / PAT 白名单，超出本任务边界。本期 `/v1/usage` 复用 `workspace:chat`，结果仍按凭证主体收窄。
- 管理员重置当前周期额度：Tracker 同时维护 `quota-usage.json`、池计数、预算账本、日周窗口与 consumer 窗口，没有单一安全重置入口。只清月文件会让其它窗口继续拦截。本期不新增重置接口，也不改 Tracker 计数语义。
- 能力过滤选模、密级选模、路由规则（AGW-11、AGW-14）。
- 不改 `internal/modelaccess` 的匹配语义。

## 4. 契约引用

实现 C-02 的元数据承载（能力过滤在 AGW-11 使用；K-2：能力元数据缺失时不因能力过滤被剔除，本期列表接口对缺字段模型照常返回）。C-04：本期只读接口不改变放行结果，不新增 `off|observe|enforce` 开关。C-05：不新增配置快照源。C-06：复用 `usage_records` 与现有 providers JSON，不新建账本表。

### 关键决策与不变量

- 旧快照只有 `capabilities: ["text","vision"]` 时，加载不报错；`/v1/models` 仍返回该模型，结构化字段省略或为零值。
- `/v1/models` 响应：`{"object":"list","data":[{"id":"...","object":"model","created":0,"owned_by":"..."}]}`。供应商模型 `id` 为 `providerId/modelName`；虚拟模型 `id` 为虚拟名，`owned_by` 为 `virtual`。
- PAT 且 `TokenAllowedModels` 非空：模型（含虚拟入口名）必须 `modelaccess.Allowed` 为真才出现在列表中。空列表表示不限制。JWT 不做 PAT 收窄。
- `/v1/usage` 过滤：PAT 按 `tenant_id + api_token_id`；JWT 按 `tenant_id + user_id`。查询参数若带 `user_id` 或 `api_token_id` 且与当前凭证不一致，返回 403。
- 无数据库且 jsonl 路径不可读时返回 503，`message` 为 `usage store unavailable`。
- `points` 只从该行已写入的 `cost_usd` 派生。测试先写入 `cost_usd=0.002` 的行，再把内存计价表倍率改掉，查询仍返回由 `0.002` 算出的点数。
- 额度重置延期，不写半套清零。

## 5. 改动清单

### T-1 快照能力字段

- 位置：`runtimeconfig.go` 的 `ProviderModel`；`runtimeconfig_test.go`；`admin-providers-reader.ts` 的 `ProviderModelRecord` 与 `rowToProvider`。
- 改之前：只有 `Capabilities []string`。
- 改之后：增加可选字段 `inputModalities []string`、`outputModalities []string`、`contextWindow *int`、`maxOutputTokens *int`、`toolCalling *bool`、`thinking *bool`、`structuredOutput *bool`、`region string`、`allowedClassifications []string`、`billingMultiplier *float64`。JSON 名用 camelCase。旧 JSON 无这些键时解码成功。门户映射同样透传。

### T-2 模型列表接口

- 位置：`server.go` `Router` 增加 `r.Get("/v1/models", s.handleListModels)`；新建 `internal/server/models_usage_handlers.go`；`virtualmodel/loader.go` 增加 `ListEnabled(tenantID string) []Model`。
- 改之前：无此路由。
- 改之后：无 Bearer 返回 401；缺 `workspace:chat` 返回 403；列出启用供应商的启用模型与该租户启用虚拟模型，再按 PAT 允许列表过滤。

### T-3 用量存储补 Agent 列并提供查询

- 位置：双方言 `usage-records.ts`；PG `drizzle/0094_usage_records_billing_agent.sql`；MySQL `drizzle-mysql/0068_usage_records_billing_agent.sql`；两套 journal；`migration-inventory.test.ts` 条数 93→94、磁盘 SQL 95→96；`schema-parity.test.ts` MySQL 列表补 `0068_...`。`UsageRecord` 增加 `BillingAgentID`；Reporter INSERT 增加该列；`cache_integration.go` 写入时填 Agent。新建 `internal/metering/query.go`：`QueryUsage(ctx, store, filter)`，数据库优先，否则读 jsonl。
- 改之前：用量行没有 Agent；网关不能按凭证回读用量。
- 改之后：新行带 `billing_agent_id`；查询按凭证过滤后按 model、agent 聚合 `input_tokens`、`output_tokens`、`total_tokens`、`cost_usd`、`points`。

### T-4 用量接口与点数派生

- 位置：`Router` 增加 `r.Get("/v1/usage", s.handleUsage)`；`models_usage_handlers.go`。
- 改之前：无此路由。
- 改之后：认证与 scope 同 T-2；跨凭证查询 403；返回 `by_model` 与 `by_agent`。`points` 用落盘 `cost_usd` 计算。

## 6. FR / NFR / AC

- **FR-1**：WHEN 供应商快照缺少新增能力字段，THEN 加载成功；WHEN 快照带齐字段，THEN `/v1/models` 条目带回这些字段。
  - AC-1.1 [legacy-snapshot]：`enterprise/apps/gateway/internal/runtimeconfig/runtimeconfig_test.go::TestProviderModelLegacySnapshotLoads`，写入仅含 name/label/enabled 的 providers.json，断言 `ResolveByModel` 命中且不报错。
  - AC-1.2 [capability-fields]：`enterprise/apps/gateway/internal/server/models_usage_test.go::TestListModelsIncludesCapabilityFields`，快照写入 contextWindow=8192 与 toolCalling=true，断言列表对应条目含这两项。
- **FR-2**：WHEN 已认证调用者请求 `/v1/models`，THEN 只返回其有权看到的启用模型与虚拟模型；无凭证返回 401。
  - AC-2.1 [models-unauth]：`enterprise/apps/gateway/internal/server/models_usage_test.go::TestListModelsRequiresAuth`，无 Authorization 断言 401。
  - AC-2.2 [models-pat-filter]：同文件 `TestListModelsPATAllowedModels`，PAT 允许列表只有 `visible-a`，快照同时有 `visible-a` 与 `hidden-b`，断言 data 只含允许模型。
  - AC-2.3 [models-virtual]：同文件 `TestListModelsIncludesVirtual`，启用虚拟模型 `team-chat`，断言 data 含 id=`team-chat`。
- **FR-3**：WHEN 调用者请求 `/v1/usage`，THEN 只返回该凭证自己的用量，并按模型与 Agent 聚合；查询其他主体返回 403。
  - AC-3.1 [usage-self-only]：`enterprise/apps/gateway/internal/server/models_usage_test.go::TestUsageRejectsCrossSubject`，JWT 用户 A 带 `user_id=B` 断言 403。
  - AC-3.2 [usage-aggregate]：同文件 `TestUsageAggregatesByModelAndAgent`，jsonl 写入同一用户两条不同模型、不同 Agent 的记录，断言 `by_model` 与 `by_agent` 分组正确。
- **FR-4**：WHEN 计价倍率在查询前被改掉，THEN 历史用量的点数仍按落盘 `cost_usd` 计算。
  - AC-4.1 [points-from-stored-cost]：`enterprise/apps/gateway/internal/metering/query_test.go::TestPointsUseStoredCostNotCurrentMultiplier`，记录 `cost_usd=0.002`，断言 points=2000，且不读取当前 PricingTable。
- **NFR-1**：旧客户端忽略未知 JSON 字段仍可解析 `/v1/models` 的 `data[].id`。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | legacy-snapshot | REQ | T-1 | enterprise/apps/gateway/internal/runtimeconfig/runtimeconfig_test.go::TestProviderModelLegacySnapshotLoads | 旧快照可解析且模型可解析 |
| AC-1.2 | capability-fields | REQ | T-1 | enterprise/apps/gateway/internal/server/models_usage_test.go::TestListModelsIncludesCapabilityFields | 列表含 contextWindow 与 toolCalling |
| AC-2.1 | models-unauth | REQ | T-2 | enterprise/apps/gateway/internal/server/models_usage_test.go::TestListModelsRequiresAuth | 无凭证 401 |
| AC-2.2 | models-pat-filter | REQ | T-2 | enterprise/apps/gateway/internal/server/models_usage_test.go::TestListModelsPATAllowedModels | 只返回允许模型 |
| AC-2.3 | models-virtual | REQ | T-2 | enterprise/apps/gateway/internal/server/models_usage_test.go::TestListModelsIncludesVirtual | 含启用虚拟模型 |
| AC-3.1 | usage-self-only | REQ | T-4 | enterprise/apps/gateway/internal/server/models_usage_test.go::TestUsageRejectsCrossSubject | 跨用户 403 |
| AC-3.2 | usage-aggregate | REQ | T-3 | enterprise/apps/gateway/internal/server/models_usage_test.go::TestUsageAggregatesByModelAndAgent | 按模型与 Agent 聚合 |
| AC-4.1 | points-from-stored-cost | REQ | T-4 | enterprise/apps/gateway/internal/metering/query_test.go::TestPointsUseStoredCostNotCurrentMultiplier | points 由落盘 cost 派生 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/runtimeconfig/... ./internal/metering/... ./internal/server/... ./internal/virtualmodel/... -count=1 && go vet ./...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/app-web-portal test -- admin-providers-reader
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/runtimeconfig/... ./internal/metering/... ./internal/server/... -run 'TestProviderModelLegacySnapshotLoads|TestListModels|TestUsage|TestPointsUseStoredCost' -count=1`

## 8. 回滚方式

回退本提交即去掉两个 GET 路由与能力字段。`billing_agent_id` 列可空，旧写入路径忽略该列。无独立运行开关。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/runtimeconfig/**
enterprise/apps/gateway/internal/virtualmodel/loader.go
enterprise/apps/gateway/internal/virtualmodel/loader_test.go
enterprise/apps/gateway/internal/metering/**
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/cache_integration.go
enterprise/apps/gateway/internal/server/models_usage_handlers.go
enterprise/apps/gateway/internal/server/models_usage_test.go
enterprise/packages/db-schema/src/schema/usage-records.ts
enterprise/packages/db-schema/src/mysql-schema/usage-records.ts
enterprise/packages/db-schema/drizzle/0094_*.sql
enterprise/packages/db-schema/drizzle-mysql/0068_*.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/db-schema/src/__tests__/**
enterprise/apps/web-portal/src/lib/admin-providers-reader.ts
enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts
.cursor/plans/2026-12-30-agw-10-model-meta-usage.plan.md
.cursor/plans/pending/2026-12-30-agw-10-model-meta-usage.plan.md
```

- 不得碰：`internal/modelaccess` 匹配语义、`internal/quota` 计数与重置、`admin-console`、`desktop/`、Python 框架。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 管理台模型编辑页尚未提供新能力字段的表单；JSON 列已能存放这些键。
- JWT 用户可见模型仍只在门户过滤。
