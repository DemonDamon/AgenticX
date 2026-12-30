# AGW-21 用户到 Agent 到工具的访问规则

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw21-access-rules`，提交 `d5ddf23de`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理台可起草并发布结构化访问规则；网关按已发布快照对「业务用户 × Agent 链 × 资源」做默认拒绝、拒绝优先的判定，且只能收窄现有 scope、PAT 模型范围与分配键，不能放宽。

## 2. 根因与证据

对应主规划 AGW-21、B-11、E-05、E-06，契约 C-01 / C-03 / C-04 / C-05。主规划原文：`GW/server/consumer_identity.go` 能由服务凭证反查 `ma_sessions`，得到业务用户、计费 Agent、执行 Agent。`GATEWAY_CONSUMER_MODE` 默认 `off`，用途是配额和归因，不是授权。`GW/server/mcp_handlers.go` 的 `toMCPIdentity` 与 `GW/mcphost/types.go` 的 `Identity` 没有 Agent、会话、业务用户字段。MCP 调用无法按 Agent 判权或审计。Agent 有可见范围，工具有 scope；没有「用户→Agent→工具」规则。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 调用上下文已含业务用户、执行 Agent、有序链 | `enterprise/apps/gateway/internal/identity/context.go` `Context`；`server.go` `requestIdentity` 的 `BusinessUserID`、`AgentChain`、`AuthViaAgentToken` | context.go 16 至 28；server.go 1773 至 1808 |
| Agent 令牌把业务用户写入 `BusinessUserID`，凭证主体仍在 `UserID` | `internal/server/agent_token.go` 组装 `requestIdentity` | 128 至 145 |
| 服务 PAT 反查只做归因，默认关闭 | `internal/server/consumer_identity.go` `ConsumerResolver.Resolve`、`applyConsumerAttribution` | 文件头部注释与 Resolve |
| 模型入口在解析模型后调用 PAT 允许列表 | `server.go` `handleChatCompletions`、`handleEmbeddings`；`protocol_handlers.go` `dispatchProtocol`；`model_access.go` `enforceModelAccess` | chat 873；embeddings 1227；protocol 154；model_access 13 至 32 |
| PAT `allowed_models` 空表示不限制 | `internal/auth/pat.go` `PATIdentity.AllowedModels`；`model_access.go` 第 18 行 | pat.go 16 至 24 |
| MCP `Identity` 无链与业务用户；`toMCPIdentity` 不拷这些字段 | `internal/mcphost/types.go` `Identity`；`mcp_handlers.go` `toMCPIdentity` | types.go 66 至 75；mcp_handlers.go 119 至 130 |
| 工具真正执行点在 `invokeTool`，配额与策略之后、`CallTool` 之前 | `internal/mcphost/host.go` `invokeTool` | 182 至 234 |
| AGW-33 已把 Identity 放入 context | `internal/mcphost/identity_context.go` `WithIdentity`、`IdentityFrom` | 7 至 13 |
| 分配键唯一口径：`all`、用户 id、`email:`、`dept:` 部门链、`group:` | `enterprise/packages/iam-core/src/repos/assignment-keys.ts` `resolveAssignmentKeysForUser`；网关镜像 `mcphost/entitlement.go` `assignmentKeys` | assignment-keys.ts 29 至 49；entitlement.go 213 至 236 |
| Agent 可见范围字段 `assignment_keys` | `enterprise/packages/db-schema/src/schema/agents.ts` | 33 |
| 虚拟模型快照：内部令牌守卫、轮询、失败保留上一份 | `admin-console/.../api/internal/virtual-models/route.ts`；`internal/virtualmodel/loader.go` `Loader` | route.ts 8 至 28；loader.go 28 至 56 |
| 配置生效上报目前只填四个核心域，心跳解析丢弃未知域 | `internal/configstatus/status.go` `FillCoreDomains`；`admin-console/src/lib/gateway-instances-model.ts` `CORE_DOMAINS`、`parseHeartbeatBody` | status.go 137 至 151；gateway-instances-model.ts 3、63 至 94 |
| 策略规则草稿/发布与内部快照惯例 | `admin-console/src/app/policy/page.tsx`；`api/internal/policy-snapshot/route.ts`；`api/policy/rules/route.ts` 用 `policy:read` / `policy:create` | policy page；snapshot 7 至 12 |
| 当前迁移水位 PG `0096`、MySQL `0070`，表数量 128 | `db-schema/src/__tests__/migration-inventory.test.ts`；`schema-parity.test.ts` | inventory 22 至 34；parity 57 至 58、331、419 |
| 权限版本快照未配 URL 时不判过期 | `internal/auth/authz_epoch.go` `IsStale` | 53 至 66 |

## 3. In scope / Out of scope

### In scope

- 新表 `enterprise_access_rules`：PG 与 MySQL 双方言迁移、两套 schema、parity 与 inventory 同步。
- 管理台访问规则页：四套模板向导、列表、草稿与发布、单次模拟。
- 内部快照 `GET /api/internal/access-rules-snapshot`，只输出 `status=published` 的规则。
- 网关新包 `internal/authz`：求值、模式开关、快照加载、最后可用版本。
- 模型入口（聊天、嵌入、协议补全）在现有 `enforceModelAccess` 之后接入；MCP 在 `invokeTool` 里、配额与内容策略之前接入。
- `toMCPIdentity` 与 `mcphost.Identity` 增补业务用户、部门、邮箱、Agent 链字段，只消费已验证的 `requestIdentity`，不改令牌签发与校验。
- 配置生效域 `access_rules` 接入 `configstatus` 与管理台副本页。
- TS 与 Go 共用 `enterprise/apps/gateway/internal/authz/testdata/cases.json`。

### Out of scope

- 从旧配置导入生成草稿：本期延期，不写导入入口，不自动发布。
- 历史流量批量回放（AGW-44）。
- 改配额账本、`quotaContext`、`GATEWAY_CONSUMER_MODE` 语义。
- 改 `internal/identity` 的令牌签发、校验、受众、链长度语义。
- MCP 凭据注入与运行时出口收口（AGW-22）。
- 托管会话创建时的 Agent 可见范围（AGW-02 已落地，继续有效）。
- 网关对 `resource_type=agent` 的调用拦截：A2A 代理尚未落地（AGW-31）；本期求值器与模拟接口支持该资源类型，模型入口与 MCP 入口不拿 Agent 当资源去拦。
- 门户聊天可见模型列表。
- 新增 IAM scope 目录；管理接口复用现有 `policy:read` / `policy:create` / `policy:update` / `policy:publish`。

## 4. 契约引用

实现 C-01（判定主体取业务用户，链只来自已验证令牌或服务端反查）、C-03（默认拒绝、拒绝优先、结构化字段、无表达式语言、有效权限为交集）、C-04（`off|observe|enforce`，缺省 `observe`）、C-05（新快照接入 `configstatus`）。

C-03 原文：默认拒绝，拒绝规则优先。规则为结构化字段：主体（用户、部门、用户组）、必经 Agent 链（可空，完整且有序匹配）、资源（模型、工具、Agent）、效果。不引入通用表达式语言。有效权限等于用户权限、Agent 权限、令牌范围三者的交集。

C-04 原文：所有改变放行结果的能力使用 `off | observe | enforce`。`off` 与升级前行为一致；`observe` 只记录「本应拒绝」；`enforce` 生效。

C-05 原文：新增快照一律接入 `configstatus`，在网关副本页能看到版本与生效状态。按这条实现时，11 月总纲的候选 C-01 只对本规划新增的配置源生效，不顺带改存量源。

### 4.1 规则数据结构

表名 `enterprise_access_rules`。双方言列一致：

| 列 | 类型口径 | 取值 |
| --- | --- | --- |
| `id` | varchar(26) PK | ulid |
| `tenant_id` | varchar(26) NOT NULL，FK `tenants.id` ON DELETE CASCADE | 租户 |
| `name` | varchar(128) NOT NULL | 展示名 |
| `template` | varchar(32) NOT NULL | `all` / `dept` / `user` / `deny_user` / `custom` |
| `subject_kind` | varchar(16) NOT NULL | `all` / `user` / `dept` / `group` |
| `subject_value` | varchar(128) NOT NULL | `all` 时固定 `all`；`user` 为用户 ulid；`dept` 为部门 id；`group` 为组 ulid |
| `agent_chain` | PG `jsonb`、MySQL `json`，NOT NULL，缺省 `[]` | 字符串数组，最多 5 个 Agent id；空数组表示不限制链 |
| `resource_type` | varchar(16) NOT NULL | `model` / `tool` / `agent` |
| `resource_value` | varchar(256) NOT NULL | 见 4.2 |
| `effect` | varchar(16) NOT NULL | `allow` / `deny` |
| `priority` | integer NOT NULL，缺省 0 | 只用于选出「命中规则」展示，不改变拒绝优先 |
| `status` | varchar(16) NOT NULL，缺省 `draft` | `draft` / `published` |
| `created_by` | varchar(26) 可空 | 创建人 |
| `created_at` / `updated_at` | 与现有 `auditColumns` 相同 | |

索引：`(tenant_id, status)`、`(tenant_id, updated_at)`。不建表达式列，不建规则 DSL 列。

模板写入时的固定映射：

| 模板 | subject_kind | effect |
| --- | --- | --- |
| 全员 `all` | `all` | `allow` |
| 指定部门 `dept` | `dept` | `allow` |
| 指定人 `user` | `user` | `allow` |
| 拒绝指定人 `deny_user` | `user` | `deny` |

`custom` 允许任意合法 `subject_kind` 与 `effect` 组合，供用户组主体使用。保存时校验枚举，非法值返回 400。

主体匹配把规则还原成分配键后再与调用者键集合求交：

- `all` → 键 `all`
- `user` → 键等于 `subject_value`（用户 ulid）；不把 `email:` 写入规则行
- `dept` → 键 `dept:` + `subject_value`
- `group` → 键 `group:` + `subject_value`

调用者键集合与 `resolveAssignmentKeysForUser` 相同：`all` + 用户 id + `email:` 小写邮箱 + 部门链到根的 `dept:` + 所属组的 `group:`。部门规则因此对下级部门成员生效。

### 4.2 资源值

- `model`：请求里的原始模型名，与 AGW-01 相同，不展开虚拟模型目标。匹配：去空白后大小写敏感全等。
- `tool`：`{mcp_servers.name}/{toolName}`，例如 `catalog/search_agents`。匹配全等。
- `agent`：`enterprise_agents.id`。匹配全等。

### 4.3 求值顺序

输入：`tenant_id`、业务用户 id、用户分配键、`agent_chain`、`resource_type`、`resource_value`、该租户已发布规则列表、快照是否曾经成功加载、模式。

```mermaid
flowchart TD
  A[读模式] -->|off| Z[放行且不记本能力日志]
  A -->|observe 或 enforce| B{快照曾经成功加载?}
  B -->|否且 enforce| D[拒绝并告警]
  B -->|否且 observe| O[放行并告警]
  B -->|是| C{该租户已发布规则条数}
  C -->|0| Z2[本能力不收窄 保持升级前]
  C -->|大于 0| E[筛主体匹配且资源匹配且链匹配的规则]
  E --> F{存在 effect=deny?}
  F -->|是| G[拒绝 命中 priority 最大的 deny 并列取 id 字典序最小]
  F -->|否| H{存在 effect=allow?}
  H -->|是| I[允许 命中 priority 最大的 allow 并列取 id 字典序最小]
  H -->|否| J[默认拒绝 无命中规则]
```

链匹配：

- 规则 `agent_chain` 长度为 0：任意请求链（含空链）都匹配。
- 规则 `agent_chain` 长度大于 0：请求链必须长度相等、逐项相等、顺序相同。缺一级、多一级、顺序不同都不匹配。

已发布规则只按 `tenant_id` 过滤。其它租户的规则不参与。

本能力的允许结果还要与入口已有判定求交，只能收窄：

1. 现有 scope 检查失败：请求在进入本能力之前已经结束。
2. PAT `allowed_models` 非空且模型不在列表：`enforceModelAccess` 已处理；本能力不得把该拒绝改成允许。
3. MCP `EffectiveScopes` 失败：`serveMCP` 已返回 403；本能力在 `invokeTool` 内执行，到不了的请求不重判。
4. Agent `assignment_keys`：创建会话仍走 AGW-02；本能力不替代那一层。
5. 本能力判定为允许时，不授予任何原本没有的 scope、模型或工具。

业务用户口径：`BusinessUserID` 非空则用它，否则用 `UserID`。Agent 令牌路径的 `UserID` 是凭证主体，不得拿来当规则主体。

分配键解析失败（存储错误）：`enforce` 返回 503，不放行；`observe` 记日志后放行。

### 4.4 开关模式

环境变量 `GATEWAY_ACCESS_RULES_MODE`，取值 `off` | `observe` | `enforce`。未设置或无法识别时视为 `observe`。

| 模式 | 放行结果 | 日志 |
| --- | --- | --- |
| `off` | 与升级前完全一致，不读快照、不求值 | 无本能力日志 |
| `observe` | 本应拒绝时仍放行 | warn，字段含 `access_rules_denied` 或 `access_rules_snapshot_missing`，不含规则以外的密钥 |
| `enforce` | 本应拒绝则拒绝 | 同上，并写审计：模型入口走现有 audit writer，事件类型沿用拒绝路径；MCP 走 `writeToolAudit`，status `access_denied` |

模型入口 `enforce` 拒绝：`openai.Forbidden("access denied")`，HTTP 403。MCP `enforce` 拒绝：`invokeTool` 返回 error `mcp:access_denied`，不调用 backend。

### 4.5 快照格式与下发

内部接口：`GET /api/internal/access-rules-snapshot`。守卫与虚拟模型快照相同：`isGatewayInternalAuthorized`，失败 401。成功正文：

```json
{
  "version": "2026-12-30T07:00:00.000Z",
  "rules": [
    {
      "id": "01RULE",
      "tenantId": "01TENANT",
      "subjectKind": "dept",
      "subjectValue": "01DEPT",
      "agentChain": ["MAIN", "MEM"],
      "resourceType": "model",
      "resourceValue": "gpt-x",
      "effect": "allow",
      "priority": 10
    }
  ]
}
```

- 只包含 `status=published` 的行。草稿不得出现。
- `version` 取已发布行里最大的 `updated_at` ISO 字符串；没有已发布行时 `version` 为空字符串，`rules` 为空数组。空数组合法，表示该部署尚未启用本能力的收窄。
- 响应头 `cache-control: no-store`。
- 网关环境变量 `GATEWAY_REMOTE_ACCESS_RULES_URL`。值为 HTTP(S) 时轮询，间隔 5 秒，拉取方式对齐 `virtualmodel.Loader`：带内部令牌的 GET。解析失败或远端 404 且已有成功快照：保留最后可用版本并 `ReportFailure`。从未成功加载：内存规则为空，`HasGood=false`。
- URL 未配置：不轮询，`HasGood=false`。此时 `off` 与 `observe` 不改变放行；`enforce` 按「从未加载」拒绝并告警。
- 加载成功：`configstatus.ReportSuccess("access_rules", url, hash, version)`。
- `FillCoreDomains` 在原四个域之后追加 `access_rules`，按域名排序。管理台 `CORE_DOMAINS`、`parseHeartbeatBody`、副本页同步增加该域，标签「访问规则」。存量四域的字段与判定不改。

### 4.6 模拟接口

管理台 `POST /api/access-rules/simulate`，scope `policy:read`。请求：

```json
{
  "userId": "01USER",
  "agentChain": ["MAIN"],
  "resourceType": "model",
  "resourceValue": "gpt-x"
}
```

处理：用 `getAdminUser` 取该租户用户的 email 与 deptId，再 `resolveAssignmentKeysForUser`；读取该租户**已发布**规则；调用与网关同一套 JSON 样例所约束的 TS 求值函数 `evaluateAccess`。响应：

```json
{
  "allowed": false,
  "reason": "default_deny",
  "hitRuleId": "",
  "hitEffect": "",
  "modeNote": "simulation uses published rules only"
}
```

`reason` 取值：`legacy_open`（该租户无已发布规则）、`allow`、`deny`、`default_deny`。模拟不读取 `GATEWAY_ACCESS_RULES_MODE`，也不模拟「快照从未加载」；那两条只在网关测试覆盖。用户不存在返回 404。

Go 测试与 TS 测试都读取 `enterprise/apps/gateway/internal/authz/testdata/cases.json`。每条样例含 `name`、`input`、`expect`。`input` 直接给出 `assignmentKeys` 与 `rules`，避免两边各自解析用户。

### 4.7 管理台页面

路径 `/admin/access-rules`，挂在平台配置导航，紧挨「策略规则」。页面能力：

- 列表：名称、模板、主体、链、资源、效果、优先级、状态（草稿 / 已发布）。
- 向导：先选四套模板之一，再填资源类型与值、可选 Agent 链、优先级；指定部门 / 指定人 / 拒绝指定人必须填主体值。
- 保存只写 `draft`。发布把该租户选中规则标为 `published`。把已发布改回草稿后，下一份快照不再包含它。
- 模拟区：用户、链、资源类型与值，展示允许或拒绝以及命中规则 id。
- 文案不出现内部路径、环境变量名。

接口：

- `GET/POST /api/access-rules`：列表与创建草稿。
- `PATCH/DELETE /api/access-rules/[id]`：改草稿或删除；已发布行允许改回草稿，不允许在 `published` 状态下改匹配字段。
- `POST /api/access-rules/publish`：body `{ "ids": ["..."] }`，将这些行标为 `published`。
- `POST /api/access-rules/simulate`：见 4.6。

存储按现有虚拟模型写法分 PG / MySQL 两套 store，由 `resolveDatabaseConfig().dialect` 选择。

### 关键决策与不变量

- 无已发布规则时行为不变：这是存量兼容，优先于「有规则之后才默认拒绝」。
- 一旦该租户存在至少一条已发布规则，未命中允许即拒绝。
- 拒绝优先于允许，与 priority 无关。
- 新规则不能让 `enforceModelAccess` 已拒绝的模型变为允许。
- 草稿永不进入快照。
- 不引入表达式语言。
- 导入延期：不提供从 PAT 允许列表或 assignment_keys 生成规则的接口。
- `internal/identity` 包文件不改。

## 5. 改动清单

### T-1 双方言表与 schema

- 位置：新建 `enterprise/packages/db-schema/src/schema/access-rules.ts` 与 `src/mysql-schema/access-rules.ts`；`src/schema/index.ts`、`src/mysql-schema/index.ts` 增加 export；迁移 `drizzle/0097_enterprise_access_rules.sql`、`drizzle-mysql/0071_enterprise_access_rules.sql`；两套 `meta/_journal.json` 追加条目。同步改 `migration-inventory.test.ts`（PG 条目 96→97、磁盘 SQL 98→99、末尾 tag）、`schema-parity.test.ts`（表数 128→129、MySQL 文件列表与 journal idx 71）。
- 改之前：无此表。最新迁移 PG `0096_enterprise_agent_directory`、MySQL `0070_enterprise_agent_directory`。
- 改之后：表结构按 4.1。PG 用 `jsonb` 存 `agent_chain`，MySQL 用 `json`。多语句用 `--> statement-breakpoint` 分隔。

### T-2 Go 求值器与共用样例

- 位置：新建 `enterprise/apps/gateway/internal/authz/eval.go`、`mode.go`、`eval_test.go`、`testdata/cases.json`。
- 改之前：无 `internal/authz` 包。
- 改之后：`ModeFromEnv()`、`Evaluate(input Input) Decision`。`Decision` 含 `Allowed`、`Reason`、`HitRuleID`、`HitEffect`。纯函数，不读库。测试遍历 `cases.json`。

样例至少覆盖：无规则放行；默认拒绝；拒绝优先；部门键命中；链全等命中；链缺一级不命中；链顺序不同不命中；空链规则匹配任意链；用户拒绝模板。

### T-3 快照加载与 configstatus

- 位置：新建 `internal/authz/loader.go`、`loader_test.go`。`configstatus/status.go` 增加 `DomainAccessRules = "access_rules"`，`FillCoreDomains` 纳入该域。更新 `status_test.go`、`heartbeat_test.go`、`server/config_status_test.go`。`server.New` 创建 loader、注入 configstatus、`Start`。
- 改之前：`FillCoreDomains` 只返回四个域；虚拟模型 loader 不登记 configstatus。
- 改之后：loader 行为按 4.5。测试：首次失败 `HasGood=false`；成功后再给坏 JSON 仍保留上一份；404 且已有快照保留上一份。

### T-4 模型入口与 MCP 入口

- 位置：`server.go` 三处 `enforceModelAccess` 之后调用 `enforceAccessRules`；`protocol_handlers.go` `dispatchProtocol` 同样。新建 `internal/server/access_rules.go`。`mcp_handlers.go` `toMCPIdentity` 拷贝 `BusinessUserID`、`BusinessDeptID`、`AgentChain`、执行 Agent。`mcphost/types.go` `Identity` 增加对应字段。`host.go` `invokeTool` 在配额检查之前调用可注入的 `AccessGuard`。`Server.initMCPHost` 把 guard 设到 Host。
- 改之前：模型入口只做 PAT 允许列表；`invokeTool` 无访问规则；MCP Identity 无链。
- 改之后：
  - `enforceAccessRules` 在 mode=`off` 时立即返回 true。
  - 业务用户、链从 `requestIdentity` 读取，不读客户端自报头。
  - 分配键：有数据库时按 `assignmentKeys` 同口径查询；测试注入假解析器。
  - 已有 `enforceModelAccess` 返回 false 时，本函数不被调用。
  - MCP 资源值拼 `rec.Name + "/" + toolName`。
  - `Identity.UserID` 保持原值，供配额与审计；规则主体用 `BusinessUserID` 非空时的业务用户。

### T-5 管理台存储、快照、模拟与页面

- 位置：`admin-console` 新建 store、API、`_sections/access-rules.tsx`；`admin-platform-sections.ts` 与 `[section]/page.tsx` 注册 `access-rules`；`AppShell.tsx` 导航；`messages/zh.json` 与 `en.json`；`gateway-instances-model.ts`、`gateway-replicas.tsx`、相关测试。TS 求值 `src/lib/access-rules-eval.ts` 读取同一份 `cases.json`。
- 改之前：无访问规则页；心跳只收四个域。
- 改之后：按 4.5、4.6、4.7。快照路由测试断言草稿 id 不出现在 `rules` 里。模拟路由测试用固定用户键与规则，断言 `reason` 与 `hitRuleId`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理员用模板保存规则，THEN 行以结构化字段落库且状态为草稿；WHEN 发布，THEN 仅已发布行进入快照。
  - AC-1.1 [schema-table]：`enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates access rules table in both dialects`，双方言都有 `enterprise_access_rules` 且含 `subject_kind`、`agent_chain`、`effect`、`status`。
  - AC-1.2 [snapshot-published-only]：`enterprise/apps/admin-console/src/app/api/internal/access-rules-snapshot/__tests__/route.test.ts::returns only published rules`，草稿 id 不在响应 `rules` 中。
  - AC-1.3 [template-mapping]：`enterprise/apps/admin-console/src/lib/__tests__/access-rules-template.test.ts::maps four templates to subject and effect`，四套模板分别得到 4.1 表中的 `subject_kind` 与 `effect`。
- **FR-2**：WHEN 规则声明了非空 Agent 链，THEN 仅当请求链完整且顺序一致时该规则才匹配；缺一级、多一级或顺序不同都不匹配。
  - AC-2.1 [chain-exact]：`enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCases`，样例 `chain-exact-allow` 期望允许。
  - AC-2.2 [chain-missing-hop]：同一测试函数由样例名区分；样例 `chain-missing-hop` 期望 `default_deny`。覆盖矩阵此行验证位置写 `eval_test.go::TestSharedCases/chain-missing-hop`。
  - AC-2.3 [chain-order]：样例 `chain-wrong-order` 期望 `default_deny`。
  - AC-2.4 [chain-empty-wildcard]：样例 `chain-empty-matches-any` 期望允许。
- **FR-3**：WHEN 管理台提交单次模拟，THEN 返回允许或拒绝以及命中规则；WHEN Go 与 TS 跑同一份 JSON 样例，THEN 每条 `allowed`、`reason`、`hitRuleId` 一致。
  - AC-3.1 [simulate-deny]：`enterprise/apps/admin-console/src/app/api/access-rules/simulate/__tests__/route.test.ts::returns deny and hit rule`，拒绝规则命中时 `allowed=false` 且 `hitRuleId` 等于该规则 id。
  - AC-3.2 [ts-shared-cases]：`enterprise/apps/admin-console/src/lib/__tests__/access-rules-eval.test.ts::matches shared JSON cases`，逐条对比 `cases.json`。
  - AC-3.3 [go-shared-cases]：`enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCasesMatchFile`，逐条对比同一文件。
- **FR-4**：WHEN 租户没有任何已发布规则，THEN 模型与工具入口保持升级前放行结果；WHEN 已发布规则给出允许，THEN 仍不能突破 PAT 模型允许列表。
  - AC-4.1 [legacy-open]：`enterprise/apps/gateway/internal/authz/eval_test.go::TestNoPublishedRulesStayOpen`，规则列表空时期望 `legacy_open` 且 Allowed 为真。
  - AC-4.2 [pat-still-narrows]：`enterprise/apps/gateway/internal/server/access_rules_test.go::TestAccessRulesCannotWidenPATAllowList`，PAT 仅允许 `allowed-model`，访问规则允许 `other-model`，请求 `other-model` 仍被 `enforceModelAccess` 拒绝。
  - AC-4.3 [import-deferred]：`enterprise/apps/admin-console/src/app/api/access-rules/__tests__/route.test.ts::has no import endpoint`，对 `/api/access-rules/import` 的请求得到 404。
- **FR-5**：WHEN 模式为 `observe` 且规则判定拒绝，THEN 请求仍放行并写拒绝日志；WHEN 模式为 `enforce`，THEN 模型入口返回 403，MCP 工具不调用 backend。
  - AC-5.1 [observe-allows]：`enterprise/apps/gateway/internal/server/access_rules_test.go::TestAccessRulesObserveAllows`，`GATEWAY_ACCESS_RULES_MODE=observe` 且无匹配允许时 `enforceAccessRules` 返回 true。
  - AC-5.2 [enforce-model-deny]：同文件 `TestAccessRulesEnforceDeniesModel`，enforce 下返回 false 且状态 403。
  - AC-5.3 [enforce-mcp-deny]：`enterprise/apps/gateway/internal/mcphost/access_guard_test.go::TestInvokeToolEnforceSkipsBackend`，guard 拒绝时 backend `CallTool` 次数为 0。
  - AC-5.4 [mode-off]：`access_rules_test.go::TestAccessRulesOffSkipsEval`，mode=`off` 时即使规则拒绝也返回 true。
- **FR-6**：WHEN `enforce` 且快照从未成功加载，THEN 拒绝并告警；WHEN 已有成功快照后刷新失败，THEN 继续使用最后可用版本。
  - AC-6.1 [never-loaded-enforce]：`access_rules_test.go::TestAccessRulesNeverLoadedEnforceDenies`，loader `HasGood=false` 且 enforce 时返回 false。
  - AC-6.2 [keep-last-good]：`enterprise/apps/gateway/internal/authz/loader_test.go::TestLoaderKeepsLastGoodOnParseError`，第二次坏 JSON 后规则仍为第一次内容。
- **FR-7**：WHEN 网关成功加载访问规则快照，THEN `configstatus` 出现 `access_rules` 域，管理台副本模型能解析该域。
  - AC-7.1 [configstatus-domain]：`enterprise/apps/gateway/internal/configstatus/status_test.go::TestFillCoreDomainsIncludesAccessRules`，返回域列表含 `access_rules`。
  - AC-7.2 [heartbeat-keeps-domain]：`enterprise/apps/admin-console/src/lib/gateway-instances-model.ts` 的解析由 `enterprise/apps/admin-console/src/app/api/internal/gateway-heartbeat/__tests__/route.test.ts::keeps access_rules domain` 断言心跳正文保留该域。

- **NFR-1**：求值不访问网络；单次判定只扫该租户已发布规则。
- **NFR-2**：管理台与网关错误响应不出现内部路径与环境变量名。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | schema-table | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates access rules table in both dialects | 双方言存在表与关键列 |
| AC-1.2 | snapshot-published-only | REQ | T-5 | enterprise/apps/admin-console/src/app/api/internal/access-rules-snapshot/__tests__/route.test.ts::returns only published rules | 草稿 id 不在 rules |
| AC-1.3 | template-mapping | REQ | T-5 | enterprise/apps/admin-console/src/lib/__tests__/access-rules-template.test.ts::maps four templates to subject and effect | 四套模板映射正确 |
| AC-2.1 | chain-exact | REQ | T-2 | enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCases/chain-exact-allow | 允许 |
| AC-2.2 | chain-missing-hop | REQ | T-2 | enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCases/chain-missing-hop | default_deny |
| AC-2.3 | chain-order | REQ | T-2 | enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCases/chain-wrong-order | default_deny |
| AC-2.4 | chain-empty-wildcard | REQ | T-2 | enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCases/chain-empty-matches-any | 允许 |
| AC-3.1 | simulate-deny | REQ | T-5 | enterprise/apps/admin-console/src/app/api/access-rules/simulate/__tests__/route.test.ts::returns deny and hit rule | allowed false 且 hitRuleId 匹配 |
| AC-3.2 | ts-shared-cases | REQ | T-5 | enterprise/apps/admin-console/src/lib/__tests__/access-rules-eval.test.ts::matches shared JSON cases | 与 cases.json 逐条一致 |
| AC-3.3 | go-shared-cases | REQ | T-2 | enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCasesMatchFile | 与 cases.json 逐条一致 |
| AC-4.1 | legacy-open | REQ | T-2 | enterprise/apps/gateway/internal/authz/eval_test.go::TestNoPublishedRulesStayOpen | legacy_open 且 Allowed |
| AC-4.2 | pat-still-narrows | REQ | T-4 | enterprise/apps/gateway/internal/server/access_rules_test.go::TestAccessRulesCannotWidenPATAllowList | other-model 仍被拒绝 |
| AC-4.3 | import-deferred | REQ | T-5 | enterprise/apps/admin-console/src/app/api/access-rules/__tests__/route.test.ts::has no import endpoint | 404 |
| AC-5.1 | observe-allows | REQ | T-4 | enterprise/apps/gateway/internal/server/access_rules_test.go::TestAccessRulesObserveAllows | 返回 true |
| AC-5.2 | enforce-model-deny | REQ | T-4 | enterprise/apps/gateway/internal/server/access_rules_test.go::TestAccessRulesEnforceDeniesModel | 返回 false 且 403 |
| AC-5.3 | enforce-mcp-deny | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/access_guard_test.go::TestInvokeToolEnforceSkipsBackend | CallTool 次数 0 |
| AC-5.4 | mode-off | REQ | T-4 | enterprise/apps/gateway/internal/server/access_rules_test.go::TestAccessRulesOffSkipsEval | 返回 true |
| AC-6.1 | never-loaded-enforce | REQ | T-4 | enterprise/apps/gateway/internal/server/access_rules_test.go::TestAccessRulesNeverLoadedEnforceDenies | 返回 false |
| AC-6.2 | keep-last-good | REQ | T-3 | enterprise/apps/gateway/internal/authz/loader_test.go::TestLoaderKeepsLastGoodOnParseError | 规则仍为上一份 |
| AC-7.1 | configstatus-domain | REQ | T-3 | enterprise/apps/gateway/internal/configstatus/status_test.go::TestFillCoreDomainsIncludesAccessRules | 含 access_rules |
| AC-7.2 | heartbeat-keeps-domain | REQ | T-5 | enterprise/apps/admin-console/src/app/api/internal/gateway-heartbeat/__tests__/route.test.ts::keeps access_rules domain | 解析结果含该域 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/authz/... ./internal/server/... ./internal/mcphost/... ./internal/configstatus/... -count=1 && go vet ./...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/app-admin-console test -- access-rules
pnpm -C enterprise --filter @agenticx/app-admin-console test -- gateway-heartbeat
pnpm -C enterprise --filter @agenticx/app-admin-console test -- admin-platform-sections
pnpm -C enterprise --filter @agenticx/app-admin-console test -- nav-groups-messages
pnpm -C enterprise --filter @agenticx/app-admin-console typecheck
```

Go 测试不连真实数据库。admin-console typecheck 若仍出现与本次文件无关的既有错误，单独列出，不把它们算作本次失败，也不把未跑的命令写成通过。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/authz/... ./internal/server/... ./internal/mcphost/... ./internal/configstatus/... -count=1 && go vet ./... && cd ../../.. && pnpm -C enterprise --filter @agenticx/db-schema test && pnpm -C enterprise --filter @agenticx/app-admin-console test -- access-rules gateway-heartbeat admin-platform-sections nav-groups-messages`

## 8. 回滚方式

把 `GATEWAY_ACCESS_RULES_MODE` 设为 `off` 即回到升级前放行结果。代码回退本提交。表可保留，空表且无已发布规则时即使 `observe` 也不收窄。

## 9. 越界边界（no-scope-creep）

```text
enterprise/packages/db-schema/**
enterprise/apps/admin-console/**
enterprise/apps/gateway/internal/authz/**
enterprise/apps/gateway/internal/server/**
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/gateway/internal/configstatus/**
.cursor/plans/2026-12-30-agw-21-access-rules.plan.md
.cursor/plans/pending/2026-12-30-agw-21-access-rules.plan.md
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/identity/**`、配额账本与 `quotaContext`、`GATEWAY_CONSUMER_MODE`、`desktop/**`、`enterprise/apps/web-portal/**`、`agenticx/studio/server.py`。
- `iam-core` 只复用 `resolveAssignmentKeysForUser` 与 `getAdminUser`，不改其实现。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 从旧 PAT `allowed_models` 与 Agent `assignment_keys` 导入草稿：主规划 FR-4 要求导入只生成草稿。本期不做导入，避免误发布。
- `resource_type=agent` 的网关拦截留给 A2A 入口。
- MCP 审计事件仍用 `Identity.UserID`；业务用户写入规则判定，完整 K-1 审计字段归 AGW-22。
- 虚拟模型 loader 仍未接入 configstatus，按 C-05 不顺带改存量源。
