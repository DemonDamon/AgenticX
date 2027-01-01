# PROD-01 管理台三处界面补齐

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-production-hardening
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/prod01-admin-ui`，提交 `a53dd8f03`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理台可以维护外部签发方、在审计详情里看到选模决策字段、在策略规则表单里编辑密级；保存后的密级进入既有策略快照 `payload.classification`；启用中的外部签发方经内部快照路由按网关既有 `{ "issuers": [...] }` 结构被消费；文件模式加载保持可用。

## 2. 根因与证据

对应主规划差距 **G-01**：外部信任来源无配置界面，选模决策无展示，策略密级不可编辑。AGW-20b / AGW-11 / AGW-14 完成记录均把管理台界面标为延期。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 外部签发方优先读远程 URL，否则读文件，否则 `${cwd}/../../.runtime/admin/external-issuers.json`；JSON 根为 `{ "issuers": [...] }` | `enterprise/apps/gateway/internal/identity/external.go` `LoadExternalIssuersFromEnv`、`externalSnapshot`、`ExternalIssuer` | 20、50 至 52、82 至 100 |
| 网关结构没有 `name`/`enabled`；缺 `issuer` 或 `jwks_url` 的条目被丢弃；算法白名单 `RS256/RS384/RS512/ES256/ES384` | 同文件 `sanitizeIssuers`、`allowedExternalAlgs` | 23 至 25、113 至 147 |
| 进程启动时只加载一次，没有轮询，也没有写入 configstatus | `enterprise/apps/gateway/internal/server/server.go` `New` 装配 `externalIssuers: identity.LoadExternalIssuersFromEnv()` | 292 |
| 远程 GET 走 `gatewayinternal.HTTPGet`，带内部 Bearer | `enterprise/apps/gateway/internal/gatewayinternal/http.go` `HTTPGet` | 21 至 24 |
| 访问规则加载器是既有快照域样板：远程 URL、5 秒轮询、`ReportSuccess`/`ReportFailure` | `enterprise/apps/gateway/internal/authz/loader.go` `Loader`、`reload` | 19、169、195 |
| configstatus 核心域目前是 `access_rules`/`channels`/`policy`/`mcp_servers`/`providers`；`FillCoreDomains` 固定这五项 | `enterprise/apps/gateway/internal/configstatus/status.go` 常量与 `FillCoreDomains` | 17 至 23、138 至 153 |
| 内部快照路由惯例：`isGatewayInternalAuthorized`，失败 401，成功 `cache-control: no-store` | `enterprise/apps/admin-console/src/app/api/internal/virtual-models/route.ts`；`authz-epochs-snapshot/route.ts`；`access-rules-snapshot/route.ts` | virtual-models 8 至 28 |
| 策略规则 `payload` 类型没有 `classification` | `enterprise/features/policy/src/types.ts` `PolicyRulePayload` | 44 至 53 |
| `normalizeRulePayload` 重建 payload 时只保留 keywords/pattern/piiType 与 category，其它键被丢掉 | `enterprise/features/policy/src/services/pg-store.ts` 与 `mysql-store.ts` `normalizeRulePayload` | 100 至 116 |
| 管理台策略表单保存 payload 只带 keywords/pattern/piiType | `enterprise/apps/admin-console/src/app/policy/page.tsx` `saveRule`、`RuleForm`、对话框字段 | 99 至 117、306 至 330、769 至 786 |
| 发布快照把规则 `payload` 原样写入 | `enterprise/features/policy/src/services/pg-store.ts` 构建 snapshot pack rules 的 `payload: r.payload` | 636 |
| 网关从快照 `payload.classification` 填 `ruleClassifications`；取值 `public`/`internal`/`confidential` | `enterprise/apps/gateway/internal/server/classification.go` `loadRuleClassifications`、`classificationRank` | 13 至 26、77 至 103 |
| 选模决策写入审计事件 `routing_policy` JSON，字段含 `route_rule`、`filtered`、`source`、`switch_count`、`candidate_count`、`points_estimate`、`requested_model` | `enterprise/apps/gateway/internal/server/channel_relay.go` `annotateVirtualDecision`；`internal/virtualmodel/select.go` `Decision` | channel_relay 144 至 164；select 65 至 73 |
| JSONL 事件含 `routing_policy`；PG 插入语句没有该列 | `enterprise/apps/gateway/internal/audit/writer.go` `Event.RoutingPolicy`；`pg_writer.go` `INSERT INTO gateway_audit_events` | writer 111；pg_writer 112 至 140 |
| v2 校验把整份事件 JSON（含 `routing_policy`）写入 `checksum_payload` | `writer.go` `FileWriter.Write` 设 `ChecksumVersion = v2` 并保存 `ChecksumPayload`；`pg_writer.go` 写入 `checksum_payload` | writer 170 至 178；pg_writer 71 至 87、188 |
| 管理台查询映射不返回 `routing_policy`，`AuditEvent` 类型也没有该字段 | `enterprise/features/audit/src/services/pg-store.ts` 与 `mysql-store.ts` `rowToAuditEvent`；`enterprise/packages/core-api/src/audit.ts` `AuditEvent` | pg-store 29 至 85；audit.ts 33 至 88 |
| 审计详情只有概览 / 策略 / 原始 JSON 三个页签 | `enterprise/apps/admin-console/src/app/audit/audit-page.tsx` 详情 `Tabs` | 668 至 846 |
| 平台页走 `/admin/[section]` 动态路由；导航在 `AppShell.tsx` `NAV_GROUPS` | `admin-platform-sections.ts` `PLATFORM_SECTION_IDS`；`app/admin/[section]/page.tsx` | sections 全文；page 38 至 73 |
| PG 迁移 inventory：journal 102、磁盘 SQL 104（含 2 个已知孤儿）；表数 137；MySQL 增量到 `0076_mcp_user_oauth` | `db-schema/src/__tests__/migration-inventory.test.ts`；`schema-parity.test.ts` | inventory 16 至 42；parity 57 至 59、396、490 |
| AGW-20b 明确把管理台信任来源页与 configstatus 新域留到后续 | `.cursor/plans/2026-12-30-agw-20b-external-issuer-jwks.plan.md` 配置落点决定 | 34、49 |
| AGW-11 决策 JSON 字段约定；管理台审计页当时不在边界内 | `.cursor/plans/2026-12-30-agw-11-routing-sticky.plan.md` | 69、95 |
| AGW-14 密级枚举与 `payload.classification`；管理台策略编辑页当时不在边界内 | `.cursor/plans/2026-12-30-agw-14-classification-routing.plan.md` | 42、53、64 至 66 |

主规划写「数据已在审计事件 JSONL/PG 中」。核对后的事实是：JSONL 与 PG 的 `checksum_payload` 里有 `routing_policy`，独立列和查询映射都没有。本期从 `checksum_payload` 解析后交给前端展示，不改网关写入语义，不新增审计列。

`normalizeRulePayload` 会丢掉未声明字段，所以只改管理台表单不够，必须让 policy 包保留 `classification`。`enterprise/packages/iam-core` 的 store 通过 `@agenticx/db-schema` 表对象查询，访问规则页已经这样工作，本期不改 iam-core。

## 3. In scope / Out of scope

### In scope

- 双方言新表 `enterprise_external_issuers` 及迁移、parity/inventory 计数。
- 管理台信任来源页、CRUD API、内部快照 `GET /api/internal/external-issuers-snapshot`。
- 网关外部签发方加载器：远程 URL 轮询、文件模式保持、configstatus 新域 `external_issuers`。
- `start-dev.sh` 在已有 providers 远程地址时派生外部签发方快照 URL（与虚拟模型同一惯例）。
- 审计查询从 `checksum_payload` 取出 `routing_policy`；详情页展示决策字段，缺字段显示空缺。
- 策略规则表单密级字段；`PolicyRulePayload.classification`；pg/mysql `normalizeRulePayload` 保留合法密级。
- 验证记录与 Playwright 点选脚本、截图。

### Out of scope

- 不改访问规则求值语义、工具出口开关矩阵、链预算口径、审批单状态模型。
- 不改 `internal/virtualmodel` 选模顺序、过滤原因码、`Select` 行为。
- 不改 `parseIdentityFromJWT`、内部 Agent 令牌优先级、JWKS 校验算法。
- 不改 `pg_writer.go` 插入列，不给 `gateway_audit_events` 加 `routing_policy` 列。
- 不改 `packages/policy-engine`。
- 不做生产部署、容量压测、多可用区。
- 不接真实第三方 OAuth。
- 不把 JWT 可见性、用量独立权限、额度重置做进本包（PROD-04）。
- 页面不展示内部文件路径、环境变量名、快照路由实现细节。

## 4. 契约引用

实现主规划：

**C-01 并行隔离**

- 数据库容器端口段 156xx；运行时进程端口 181xx；Redis 容器端口 16379；OAuth 夹具端口 182xx。容器名统一前缀 `agw-prod`。
- 归属差距：G-01、G-02、G-03、G-04、G-05。回滚开关：无（验证环境约定）。
- 本包验证使用容器名 `agw-prod-pg1`、宿主端口 `15611`。

**C-03 证据标准**

- 每包在 `docs/verification/2027-01-02-production-hardening/` 下留记录：环境、命令、退出码、关键输出、截图（如适用）。界面结论必须有同轮次截图；接口结果不能冒充界面结果。
- 归属差距：G-01、G-02、G-03、G-04、G-05。回滚开关：无。

本包不实现 C-02。

网关既有外部签发方快照契约（不得改字段名）：

```json
{
  "issuers": [
    {
      "issuer": "https://idp.example",
      "jwks_url": "https://idp.example/jwks",
      "audience": "agenticx-gateway",
      "algorithms": ["RS256"],
      "claims": {
        "tenant_id": "tenant_id",
        "auth_subject": "sub",
        "user_id": "user_id",
        "billing_agent_id": "billing_agent_id",
        "executing_agent_id": "executing_agent_id",
        "agent_chain": "agent_chain",
        "session_id": "session_id",
        "thread_id": "thread_id",
        "trace_id": "trace_id",
        "token_id": "jti"
      }
    }
  ]
}
```

加载优先级保持：`GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL`（HTTP）→ `GATEWAY_EXTERNAL_ISSUERS_FILE` → 默认文件路径。文件模式仍可用。

内部快照路由：`GET /api/internal/external-issuers-snapshot`。与 PROD-04 可能新增的管理台快照路由前缀区分，本包只用 `external-issuers-snapshot`。

密级枚举：空（未分级）、`public`、`internal`、`confidential`。写入快照的键名是 `classification`。

审计决策展示字段：`route_rule`、`filtered`、`source`、`switch_count`、`candidate_count`、`points_estimate`、`requested_model`。缺哪个显示「—」，不编造。

### 关键决策与不变量

- 快照只输出 `enabled=true` 的行；停用行留在库里，不进网关。
- 快照 JSON 不含管理台用的 `id`/`name`/`enabled`，避免网关结构漂移。未知字段网关本就会忽略，但仍不输出。
- 同一租户 `issuer` 唯一。保存时拒绝门户 issuer `agenticx-enterprise-web-portal` 与内部 issuer `agenticx-enterprise-gateway`。
- 算法只允许 `RS256`、`RS384`、`RS512`、`ES256`、`ES384`；空数组保存时写成 `["RS256"]`。
- `jwks_url` 必须以 `https://` 或 `http://` 开头。
- 远程快照轮询间隔 5 秒，与访问规则加载器相同。远程失败保留上一份成功快照；从未成功过则外部信任为空，门户 JWT 路径不变。
- 文件模式：启动时读一次文件，行为与现在一致；不把文件模式改成必须有管理台。
- `FillCoreDomains` 增加 `external_issuers`，心跳与 `/internal/config-status` 能看到该域。
- 密级空字符串表示未分级，normalize 后不写 `classification` 键。非法值保存失败，错误信息为「密级取值无效」。
- 审计解析：`checksum_payload` 不是 JSON、或没有 `routing_policy`、或 `routing_policy` 不是对象时，接口字段省略；界面按空缺显示。
- 不把 `checksum_payload` 整段返回给前端。

## 5. 改动清单

### T-1 双方言 schema 与迁移计数

- 位置：新建 `enterprise/packages/db-schema/src/schema/external-issuers.ts`、`src/mysql-schema/external-issuers.ts`；`src/schema/index.ts` 与 `src/mysql-schema/index.ts` 在 `export * from "./access-rules";` 之后增加 `export * from "./external-issuers";`；新建 `drizzle/0103_enterprise_external_issuers.sql`、`drizzle-mysql/0077_enterprise_external_issuers.sql`；两套 `meta/_journal.json` 追加 idx 102 / 77；`migration-inventory.test.ts` journal 102→103、磁盘 SQL 104→105、末 10 条末项改为 `0103_enterprise_external_issuers`；`schema-parity.test.ts` 表数 137→138，MySQL 文件列表与 journal 补 `0077_enterprise_external_issuers`，并增加双方言表存在断言。
- 改之前：无此表。journal 末条 PG `0102_mcp_user_oauth`、MySQL `0076_mcp_user_oauth`。
- 改之后：表 `enterprise_external_issuers` 列：
  - `id` varchar(26) PK
  - `tenant_id` varchar(26) NOT NULL，FK `tenants.id` ON DELETE CASCADE
  - `name` varchar(128) NOT NULL
  - `issuer` varchar(512) NOT NULL
  - `jwks_url` varchar(1024) NOT NULL
  - `audience` varchar(256) NOT NULL DEFAULT `''`
  - `algorithms` jsonb/json NOT NULL DEFAULT `'[]'`
  - `claims` jsonb/json NOT NULL DEFAULT `'{}'`
  - `enabled` boolean NOT NULL DEFAULT true
  - `created_at` / `updated_at`
  - UNIQUE `(tenant_id, issuer)`
  - INDEX `(tenant_id, enabled)`
- PG SQL 用 `CREATE TABLE IF NOT EXISTS` 与 `--> statement-breakpoint`。MySQL 方言文件不得出现 `CHARSET`/`COLLATE`。

### T-2 管理台 store、校验、管理 API、内部快照

- 位置：新建
  - `enterprise/apps/admin-console/src/lib/external-issuers-shared.ts`（类型与 `validateExternalIssuerInput`）
  - `src/lib/external-issuers-store.ts`（按 `resolveDatabaseConfig().dialect` 转发）
  - `src/lib/db-stores/postgresql/external-issuers-store.ts`
  - `src/lib/db-stores/mysql/external-issuers-store.ts`
  - `src/app/api/external-issuers/route.ts` GET 列表 / POST 创建
  - `src/app/api/external-issuers/[id]/route.ts` PATCH 更新 / DELETE 删除
  - `src/app/api/internal/external-issuers-snapshot/route.ts`
  - 对应 `__tests__`
- 改之前：无这些文件。
- 改之后：
  - 管理 API 鉴权与访问规则相同：GET `policy:read`，POST `policy:create`，PATCH/DELETE `policy:update`。
  - 列表按当前会话 `tenantId` 过滤。
  - 内部快照：未授权 401；成功返回 `{ issuers: [ { issuer, jwks_url, audience, algorithms, claims } ] }`，只含全部租户里 `enabled=true` 的行（网关进程级信任表，与当前文件快照同样无 tenant 字段）。
  - `validateExternalIssuerInput`：`name`/`issuer`/`jwks_url` 去空白后非空；issuer 不得为两个内置值；算法校验见第 4 节；claims 缺键用网关 `DefaultClaimMap` 同名默认值补齐。

校验函数签名：

```ts
export type ExternalIssuerInput = {
  name: string;
  issuer: string;
  jwksUrl: string;
  audience: string;
  algorithms: string[];
  claims: Record<string, string>;
  enabled: boolean;
};
export function validateExternalIssuerInput(raw: ExternalIssuerInput): ExternalIssuerInput
```

### T-3 信任来源页与导航

- 位置：新建 `src/app/admin/_sections/external-issuers.tsx`；`admin-platform-sections.ts` 的 `PLATFORM_SECTION_IDS` 在 `"access-rules"` 后插入 `"external-issuers"`；`app/admin/[section]/page.tsx` 注册组件；`AppShell.tsx` `NAV_GROUPS` platform 组在 `/admin/access-rules` 后增加 `{ href: "/admin/external-issuers", labelKey: "externalIssuers", icon: Shield }`；`messages/zh.json` 与 `en.json` 增加 `shell.nav.items.externalIssuers`（中文「信任来源」）和 `pages.admin.externalIssuers.*`；更新 `nav-groups-messages.test.ts` 的 `PLATFORM_HREFS` 与 `admin-platform-sections.test.ts` 的 ID 列表。
- 改之前：无此页。
- 改之后：页面中文：列表（名称、签发方、JWKS 地址、受众、算法、状态）、新建/编辑对话框（名称、issuer、JWKS 地址、audience、允许算法多选、声明映射各字段、启停）、保存/取消。`data-testid="external-issuers-page"`、`external-issuer-create`、`external-issuer-save`、`external-issuer-row`。文案不出现路径或环境变量名。对话框底部取消紧挨保存左侧。

### T-4 网关 loader 轮询与 configstatus

- 位置：`internal/configstatus/status.go` 增加 `DomainExternalIssuers = "external_issuers"`，`FillCoreDomains` 的域列表加入该常量，容量从 5 改为 6；更新 `status_test.go`、`heartbeat_test.go`、`internal/server/config_status_test.go` 的期望域集合。新建 `internal/identity/external_loader.go`：
  - `type ExternalLoader struct` 持有 path、remote、logger、status、`atomic.Pointer[ExternalTrust]`
  - `NewExternalLoader(logger, status)` 复用与 `LoadExternalIssuersFromEnv` 相同的路径选择
  - `Start(ctx)`：立刻 `reload` 一次；若 remote 则 5 秒轮询
  - `Trust() *ExternalTrust` 给请求路径用
  - 成功：`ReportSuccess(DomainExternalIssuers, path, HashBytes(raw), "")`
  - 失败：`ReportFailure`；若已有成功快照则保留
  - 文件模式：启动读文件；文件不存在时与现在一样得到空信任，并 `ReportSuccess` 空内容哈希或按失败记录，选一种并在测试里固定：文件不存在视为空信任成功加载（与当前 `LoadExternalIssuersFromEnv` 返回空 `NewExternalTrust` 一致）
- `server.go`：`Server` 增加 `externalLoader *identity.ExternalLoader`；`New` 里创建 loader、`SetConfigStatus` 若需要、`Start`；`externalIssuers` 改为从 loader 取。`identityFromRequest` 仍调用 `s.externalIssuers.HasIssuer` / `Verify`。为避免请求期空指针，`New` 把 `s.externalIssuers` 设为 loader 当前 Trust，reload 成功后替换指针时用 mutex 或 atomic。选定：`ExternalLoader.Trust()` 返回当前指针；`identityFromExternalToken` 与 `identityFromRequest` 改为 `s.externalLoader.Trust()`。保留 `s.externalIssuers` 字段供现有测试直接赋值：若 `externalLoader == nil` 则回退 `s.externalIssuers`。
- 改之前：启动加载一次，无 configstatus。
- 改之后：远程模式可热更新；文件模式启动加载；configstatus 出现 `external_issuers`。不改 `Verify` 与 `sanitizeIssuers`。
- `LoadExternalIssuersFromEnv` 保留，供旧测试调用。
- `enterprise/scripts/start-dev.sh` 在虚拟模型 URL 派生段落后增加：若 `GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL` 为空且 `GATEWAY_REMOTE_PROVIDERS_URL` 非空，则 export 为 `${GATEWAY_REMOTE_PROVIDERS_URL%/api/internal/providers}/api/internal/external-issuers-snapshot`。

`identityFromRequest` 锚点（约 1970 行）：

```go
if s.externalIssuers != nil && s.externalIssuers.HasIssuer(identity.PeekIssuer(token)) {
```

改之后：

```go
trust := s.externalTrust()
if trust != nil && trust.HasIssuer(identity.PeekIssuer(token)) {
```

`externalTrust()`：loader 非空则 `loader.Trust()`，否则 `s.externalIssuers`。

### T-5 审计 `routing_policy` 查询映射与详情展示

- 位置：`enterprise/packages/core-api/src/audit.ts` `AuditEvent` 增加 `routing_policy?: Record<string, unknown>`；新建 `enterprise/features/audit/src/services/routing-policy.ts` 导出 `routingPolicyFromChecksumPayload(payload: string | null | undefined): Record<string, unknown> | undefined`；`pg-store.ts` 与 `mysql-store.ts` 的 `rowToAuditEvent` 把解析结果赋给 `routing_policy`；新建 `enterprise/features/audit/src/services/routing-policy.test.ts`；`audit-page.tsx` 详情增加页签 `routing`；`messages/zh.json` 与 `en.json` 的 `pages.ops.audit.detail` 增加文案。
- 改之前：映射丢弃 checksum 载荷中的决策；详情无决策页签。原始 JSON 也看不到，因为映射结果不含该字段。
- 改之后：解析函数：

```ts
export function routingPolicyFromChecksumPayload(
  payload: string | null | undefined,
): Record<string, unknown> | undefined {
  if (!payload || !payload.trim()) return undefined;
  try {
    const parsed = JSON.parse(payload) as { routing_policy?: unknown };
    const value = parsed.routing_policy;
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
```

详情页签「选模决策」`data-testid="audit-routing-decision"`。展示行：路由规则、过滤原因、最终来源、切换次数、候选数量、积分估计、请求模型。取值函数：字段缺失或 `null` 显示 `—`；`filtered` 若为数组则把元素的 `reason` 或字符串本身用顿号连接，空数组显示 `—`。禁止用默认规则名填空。

`TabsTrigger value="routing"` 文案「选模决策」。

### T-6 策略密级编辑并进入快照 payload

- 位置：`enterprise/features/policy/src/types.ts` `PolicyRulePayload` 增加 `classification?: string`；pg/mysql `normalizeRulePayload` 在返回对象上附加合法 classification；`tests/rule-category.test.ts` 旁新增 `tests/rule-classification.test.ts`；`admin-console/src/app/policy/page.tsx` 的 `PolicyRule.payload`、`RuleForm`、`resetForm`、`openEdit`、`saveRule`、对话框；`messages/zh.json` `pages.policy.dialog` 增加 `classificationLabel` 等。
- 改之前：表单无密级；normalize 丢掉 classification。
- 改之后：normalize 辅助：

```ts
const ALLOWED = new Set(["public", "internal", "confidential"]);
function normalizeClassification(raw: string | undefined): string | undefined {
  const value = raw?.trim().toLowerCase() ?? "";
  if (!value) return undefined;
  if (!ALLOWED.has(value)) throw new Error("密级取值无效");
  return value;
}
```

keyword/regex/pii 三种返回都展开 `...(classification ? { classification } : {})`，与 category 并列。表单 `<select data-testid="policy-rule-classification">` 选项：未分级（空）、公开 `public`、内部 `internal`、机密 `confidential`。保存 payload 带上所选值。发布后快照 `payload.classification` 由现有 `payload: r.payload` 带出，不改 snapshot writer。网关 `loadRuleClassifications` 不改。

### T-7 验证记录与浏览器点选

- 位置：新建 `docs/verification/2027-01-02-production-hardening/prod-01-admin-ui.md`、`docs/verification/2027-01-02-production-hardening/prod-01-click.mjs`、截图目录 `docs/verification/2027-01-02-production-hardening/prod-01-evidence/`。
- 脚本用仓库已有的 `playwright`（`enterprise/scripts/e2e-visual-tour.ts` 同款 `chromium`）。登录：`/login`，邮箱 `admin@agenticx.local`，密码读 `ADMIN_CONSOLE_LOGIN_PASSWORD` 否则 `AUTH_DEV_OWNER_PASSWORD` 否则 `change-me`。
- 点选顺序：登录 → `/admin/external-issuers` 新建一条并在列表看到 → `/policy` 打开新建或编辑规则，选择密级「机密」并保存草稿 → `/audit` 打开一条事件详情，进入「选模决策」页签。每步截图。
- 审计若库中没有带 `routing_policy` 的事件：脚本用 PG 插入一条 v2 事件，`checksum_payload` 为含 `routing_policy.route_rule=weight` 等字段的 JSON；插入后在界面打开该事件。不得只靠接口 JSON 充当界面证据。
- 开发服务：真实 PG 容器 `agw-prod-pg1:15611`；admin `:3001`；portal `:3000` 一并拉起以满足「管理台/门户开发服务」。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理员在信任来源页保存一条启用的外部签发方，THEN 该行写入 `enterprise_external_issuers`，且 `GET /api/internal/external-issuers-snapshot` 在内部令牌授权下返回的 `issuers` 含对应 `issuer`/`jwks_url`/`audience`/`algorithms`/`claims`；WHEN 该行停用，THEN 快照不再包含它。
  - AC-1.1 [snapshot-enabled]：内部快照返回启用签发方的网关字段，正文不含 enabled。
  - AC-1.2 [snapshot-unauthorized]：未授权访问内部快照返回 401，且不读取 store。
  - AC-1.3 [reject-portal-issuer]：issuer 为门户内置值时保存校验失败。
  - AC-1.4 [ui-create]：浏览器打开信任来源页，新建后列表出现该名称。
  - AC-1.5 [schema-table]：双方言 schema 与迁移 inventory 计入新表。
  - AC-1.6 [nav-registered]：平台动态路由与导航登记信任来源页。
- **FR-2**：WHEN 网关配置了 HTTP 远程外部签发方地址，THEN loader 拉取快照并 `ReportSuccess("external_issuers", ...)`；WHEN 未配置远程地址，THEN 仍按文件路径加载，文件缺失时外部信任为空。
  - AC-2.1 [remote-reload]：远程快照中的 issuer 进入 Trust。
  - AC-2.2 [file-mode]：未设远程 URL 时仍从文件加载 issuer。
  - AC-2.3 [configstatus-domain]：FillCoreDomains 结果含 external_issuers。
- **FR-3**：WHEN 审计事件的 `checksum_payload` 含 `routing_policy` 对象，THEN 查询映射后的事件带 `routing_policy`，详情页展示其中已有字段；WHEN 某字段缺失，THEN 该行显示「—」。
  - AC-3.1 [parse-present]：checksum payload 含 route_rule 时解析结果带该字段。
  - AC-3.2 [parse-missing]：payload 无 routing_policy 时返回空。
  - AC-3.3 [ui-detail]：审计详情选模决策页签展示已有字段或空缺破折号。
- **FR-4**：WHEN 管理员在策略规则表单选择密级 `confidential` 并保存，THEN 再次读取该规则 `payload.classification` 为 `confidential`；WHEN 发布，THEN 快照规则 payload 含同一值。normalize 对非法密级抛「密级取值无效」。
  - AC-4.1 [normalize-keeps]：keyword payload 保留 classification confidential。
  - AC-4.2 [normalize-rejects]：classification 为 secret 时 normalize 抛错。
  - AC-4.3 [normalize-omits-empty]：空 classification 不写入结果键。
  - AC-4.4 [ui-edit]：策略对话框可见密级控件并可保存。
- **FR-5**：WHEN 打开信任来源页与策略对话框，THEN 可见文案为中文，且不含内部路径或环境变量名。
  - AC-5.1 [no-internal-paths]：三处界面点选过程中页面正文不含内部路径字符串。
- **FR-6**：WHEN 运行既有外部签发方与门户 JWT 测试，THEN 校验语义与改前一致。
  - AC-6.1 [gateway-identity-regression]：既有外部签发方与门户 JWT 测试通过。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | snapshot-enabled | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/external-issuers-snapshot/__tests__/route.test.ts::returns enabled issuers in gateway snapshot shape | 快照含 jwks_url，不含 enabled |
| AC-1.2 | snapshot-unauthorized | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/external-issuers-snapshot/__tests__/route.test.ts::returns 401 before reading issuers | 401 且不读库 |
| AC-1.3 | reject-portal-issuer | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/external-issuers-validate.test.ts::rejects portal issuer | 门户 issuer 被拒绝 |
| AC-1.4 | ui-create | REQ | T-3 | manual:docs/verification/2027-01-02-production-hardening/prod-01-admin-ui.md | 列表出现新建名称并截图 |
| AC-1.5 | schema-table | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates external issuers table in both dialects | 双方言存在 enterprise_external_issuers |
| AC-1.6 | nav-registered | REQ | T-3 | enterprise/apps/admin-console/src/lib/__tests__/admin-platform-sections.test.ts::accepts the platform slugs that share /admin/[section] | PLATFORM_SECTION_IDS 含 external-issuers |
| AC-2.1 | remote-reload | REQ | T-4 | enterprise/apps/gateway/internal/identity/external_loader_test.go::TestExternalLoaderRemoteAppliesIssuers | 远程 issuer 进入 Trust |
| AC-2.2 | file-mode | REQ | T-4 | enterprise/apps/gateway/internal/identity/external_loader_test.go::TestExternalLoaderFileModeStillLoads | 文件模式仍加载 |
| AC-2.3 | configstatus-domain | REQ | T-4 | enterprise/apps/gateway/internal/configstatus/status_test.go::TestFillCoreDomainsIncludesExternalIssuers | FillCoreDomains 含 external_issuers |
| AC-3.1 | parse-present | REQ | T-5 | enterprise/features/audit/src/services/routing-policy.test.ts::reads routing_policy from checksum payload | 解析出 route_rule |
| AC-3.2 | parse-missing | REQ | T-5 | enterprise/features/audit/src/services/routing-policy.test.ts::returns undefined when routing_policy absent | 缺键返回 undefined |
| AC-3.3 | ui-detail | REQ | T-5 | manual:docs/verification/2027-01-02-production-hardening/prod-01-evidence/02-audit-routing.png | 详情页签可见并截图 |
| AC-4.1 | normalize-keeps | REQ | T-6 | enterprise/features/policy/tests/rule-classification.test.ts::keyword payload keeps confidential | 保留 confidential |
| AC-4.2 | normalize-rejects | REQ | T-6 | enterprise/features/policy/tests/rule-classification.test.ts::rejects unknown classification | 非法值抛错 |
| AC-4.3 | normalize-omits-empty | REQ | T-6 | enterprise/features/policy/tests/rule-classification.test.ts::empty classification is omitted | 空值不写键 |
| AC-4.4 | ui-edit | REQ | T-6 | manual:docs/verification/2027-01-02-production-hardening/prod-01-evidence/03-policy-classification.png | 表单密级可保存并截图 |
| AC-5.1 | no-internal-paths | REQ | T-7 | manual:docs/verification/2027-01-02-production-hardening/prod-01-click.mjs | 点选脚本断言页面无内部路径 |
| AC-6.1 | gateway-identity-regression | REQ | T-4 | enterprise/apps/gateway/internal/server/external_issuer_test.go::TestPortalJWTStillUsesStaticKeyWhenNoExternalIssuer | 门户 JWT 路径仍成功 |

## 7. 测试命令

运行前：在本 worktree 的 `enterprise/` 安装依赖。网关测试不需要数据库。

```bash
cd /Users/damon/myWork/agx-prod1-admin/enterprise/packages/db-schema && pnpm test
cd /Users/damon/myWork/agx-prod1-admin/enterprise/apps/admin-console && pnpm exec vitest run src/app/api/internal/external-issuers-snapshot src/lib/__tests__/external-issuers-validate.test.ts src/lib/__tests__/admin-platform-sections.test.ts src/components/__tests__/nav-groups-messages.test.ts
cd /Users/damon/myWork/agx-prod1-admin/enterprise/features/policy && pnpm exec vitest run tests/rule-classification.test.ts tests/rule-category.test.ts
cd /Users/damon/myWork/agx-prod1-admin/enterprise/features/audit && pnpm exec vitest run src/services/routing-policy.test.ts
cd /Users/damon/myWork/agx-prod1-admin/enterprise/apps/gateway && go test ./internal/identity/ ./internal/configstatus/ ./internal/server/ -count=1
cd /Users/damon/myWork/agx-prod1-admin/enterprise/apps/admin-console && pnpm typecheck
```

`admin-console` typecheck 基线若仍有与本次无关的 IAM 错误，记录全文，逐项标明是否本次引入。

浏览器点选（服务已启动后）：

```bash
node /Users/damon/myWork/agx-prod1-admin/docs/verification/2027-01-02-production-hardening/prod-01-click.mjs
```

### 7.1 完成判定

- 判定命令：`cd /Users/damon/myWork/agx-prod1-admin/enterprise/packages/db-schema && pnpm test && cd /Users/damon/myWork/agx-prod1-admin/enterprise/apps/admin-console && pnpm exec vitest run src/app/api/internal/external-issuers-snapshot src/lib/__tests__/external-issuers-validate.test.ts src/lib/__tests__/admin-platform-sections.test.ts src/components/__tests__/nav-groups-messages.test.ts && cd /Users/damon/myWork/agx-prod1-admin/enterprise/features/policy && pnpm exec vitest run tests/rule-classification.test.ts && cd /Users/damon/myWork/agx-prod1-admin/enterprise/features/audit && pnpm exec vitest run src/services/routing-policy.test.ts && cd /Users/damon/myWork/agx-prod1-admin/enterprise/apps/gateway && go test ./internal/identity/ ./internal/configstatus/ ./internal/server/ -count=1 && node /Users/damon/myWork/agx-prod1-admin/docs/verification/2027-01-02-production-hardening/prod-01-click.mjs`

## 8. 回滚方式

回退本包提交。新表可留在库中不用。网关去掉远程外部签发方地址后回到文件模式。策略规则去掉 `payload.classification` 后选模回到未分级。审计详情不再展示决策页签不影响审计写入。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/admin-console/**
enterprise/packages/db-schema/**
enterprise/packages/core-api/src/audit.ts
enterprise/features/policy/**
enterprise/features/audit/**
enterprise/apps/gateway/internal/configstatus/**
enterprise/apps/gateway/internal/identity/**
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/external_issuer.go
enterprise/apps/gateway/internal/server/config_status_test.go
enterprise/scripts/start-dev.sh
docs/verification/2027-01-02-production-hardening/**
.cursor/plans/2027-01-01-prod-01-admin-ui.plan.md
.cursor/plans/pending/2027-01-01-prod-01-admin-ui.plan.md
```

- 不得碰的文件或函数：`internal/virtualmodel/select.go` 的 `Select`/`filterClassification`；`internal/server/classification.go` 的求值函数；`internal/audit/pg_writer.go`；`packages/policy-engine/**`；`desktop/**`；其它 worktree。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
- `features/policy`、`features/audit`、`core-api` 的 `AuditEvent` 不在任务口述目录里，但第 2 节证据表明不改它们则密级存不进库、决策字段到不了界面，故列入本包边界。
