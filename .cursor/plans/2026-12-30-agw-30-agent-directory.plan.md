# AGW-30 Agent 目录扩展：外部 Agent、空间、检索

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw30-33-registry`，提交 `269faa96d`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在复用 `enterprise_agents` 的前提下登记外部 Agent 名片、用缺省空间承接存量 Agent，并按名称、技能、描述做关键词检索且按可见范围过滤；名片更新只进入待发布差异，管理员确认后才覆盖线上字段。

## 2. 根因与证据

对应主规划 AGW-30、冻结契约 K-6（C-06）与证据 E-14。企业 Agent 已有 slug、版本、能力、可见范围、生命周期和来源，但没有外部端点、名片和空间字段；也没有按名称/技能/描述检索。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `enterprise_agents` 无 `space_id`，`origin` 注释只写 `enterprise` / `employee` | `enterprise/packages/db-schema/src/schema/agents.ts` `enterpriseAgents` | 13 至 58 |
| MySQL 同表同样缺空间与名片结构 | `enterprise/packages/db-schema/src/mysql-schema/agents.ts` `enterpriseAgents` | 15 至 52 |
| `AgentOrigin` 只允许 `enterprise` \| `employee`；`validateAgentInput` 拒绝其它来源 | `enterprise/packages/iam-core/src/repos/agents.ts` `AgentOrigin`、`validateAgentInput`、`asOrigin` | 36、208 至 210、370 至 373 |
| 可见范围过滤在 `listAgentsVisibleToKeys`，口径是 `isVisibleToEmployees` 且 `assignment_keys` 相交 | `repos/agents.ts` `listAgentsVisibleToKeys`、`isVisibleToEmployees` | 212 至 214、778 至 788 |
| 分配键唯一解析 | `enterprise/packages/iam-core/src/repos/assignment-keys.ts` `resolveAssignmentKeysForUser` | 29 至 49 |
| 管理台列表只展示企业/员工来源字段，无外部登记入口 | `enterprise/apps/admin-console/src/app/admin/_sections/agents.tsx` `AgentRecord` 与表格列 | 53 至 73、406 至 445 |
| `/api/admin/agents` GET 返回 `listAgentsWithMa`，POST 走 `prepareCreateInput` | `enterprise/apps/admin-console/src/app/api/admin/agents/route.ts` | 8 至 33 |
| 内部 agent-versions 路由不按用户过滤，本期不改其语义 | `enterprise/apps/admin-console/src/app/api/internal/ma/agent-versions/[agentId]/[version]/route.ts` GET | 35 至 61 |
| 管理台 TS 侧出站守护在 SSO URL 校验：解析 DNS、拒绝环回/私网/链路本地与 IPv4 映射 | `enterprise/apps/admin-console/src/lib/sso-url-guard.ts` `isLoopbackOrPrivateIPv4`、`assertSafeIssuerUrl` | 39 至 49、141 至 165 |
| 连接器 SSRF 守护在 Go `connector-runtime`，管理台只转发内部接口，不在 TS 拉上游 | `enterprise/apps/admin-console/src/lib/gateway-connectors-store.ts` `call`；`connector-runtime/internal/executor/executor.go` | store 22 至 24 |
| 最新迁移 PG `0094`、MySQL `0068`；parity 表计数 126；PG journal 94 条、磁盘 96 个 SQL（含 2 个 orphan） | `drizzle/meta/_journal.json`；`drizzle-mysql/meta/_journal.json`；`schema-parity.test.ts`；`migration-inventory.test.ts` | journal 末条；parity 57 至 59；inventory 16 至 42 |

## 3. In scope / Out of scope

### In scope

- 双方言新增 `enterprise_agent_spaces`、`enterprise_agent_endpoints`；`enterprise_agents` 只新增可空列 `space_id`，不改既有列类型、默认值与语义。
- `origin` 取值集合增加 `external`；既有 `enterprise` / `employee` 读写路径不变。
- 迁移为每个已有租户插入 slug=`default` 的缺省空间，并把该租户下 `space_id` 为空的 Agent 回填到该空间。
- iam-core：空间确保、外部 Agent 导入落库、名片差异计算、确认发布、关键词检索（先可见范围过滤再匹配）。
- 管理台：名片地址拉取（出站守护）、JSON 导入、待发布差异、确认发布、检索查询参数；智能体页最小展示来源、空间、名片状态与登记入口。
- 测试覆盖恶意名片地址、名片变更不自动上线、存量可见范围回归。

### Out of scope

- 向量检索、A2A 调用代理、网关目录 MCP 与开放查询接口（AGW-31、AGW-33）。
- 修改 `enterprise_agents` 既有列语义、`listAgentsVisibleToKeys` 对存量企业/员工 Agent 的过滤结果。
- 内部 `agent-versions` 路由的鉴权与返回字段。
- `desktop/`、门户 Agent 列表、托管运行时。
- 完整密码学验签与外部信任根配置；本期只记录签名是否存在及校验结论枚举。

## 4. 契约引用

实现 C-06（K-6）：继续以 `enterprise_agents`、`enterprise_agent_versions` 为 Agent 主数据，不新建第二套 Agent 主表。C-03：检索结果按调用者分配键与 `assignment_keys` 过滤，默认拒绝不可见资产。不改 C-01 调用上下文字段。

### 关键决策与不变量

- 表名固定：`enterprise_agent_spaces`、`enterprise_agent_endpoints`。禁止再建 `external_agents` 一类主表。
- `enterprise_agents.space_id`：`varchar(26)`，可空。空值在读取时视为缺省空间，不改变 `assignment_keys`、`lifecycle`、`status`、`origin` 既有取值语义。
- 缺省空间：`slug = default`，`is_default = true`，每租户至多一行（唯一索引 `(tenant_id, slug)`，部分唯一或应用层保证每租户一个 `is_default`）。
- `origin = external` 的行：`model` 写入占位 `external/unspecified`（既有 `model` 列仍 NOT NULL，不改该列语义）；`runtime` 仍为 `cloud`；`system_prompt` 默认空串；`lifecycle` 创建时为 `draft`。
- 名片字段落在 `enterprise_agent_endpoints`，每个 Agent 至多一行（唯一 `(tenant_id, agent_id)`）：
  - 已发布：`card_url`、`card_raw`、`card_digest`、`protocol_version`、`signature_status`、`supported_interfaces`、`published_at`
  - 待发布：`pending_card_url`、`pending_card_raw`、`pending_card_digest`、`pending_protocol_version`、`pending_signature_status`、`pending_supported_interfaces`、`pending_fetched_at`
- `card_digest` / `pending_card_digest` 格式 `sha256:<64 hex>`，对规范化 JSON 文本计算。
- `signature_status` 枚举：`none`（无 signatures 字段或空数组）、`unverified`（存在 signatures 但本期不验密码学）、`invalid`（signatures 字段类型不合法）。
- `supported_interfaces`：JSON 数组，元素 `{ "url": string, "transport": string }`。从名片 `url` + `preferredTransport`（缺省 `JSONRPC`）以及 `additionalInterfaces[]` 的 `url`/`transport` 收集；缺字段则跳过该项。
- `protocol_version`：取名片字符串字段 `protocolVersion`，缺省 `unknown`，最长 32。
- 出站守护（管理台 `fetchAgentCard`）：只允许 `http:`/`https:`；主机名 `localhost` 拒绝；字面量与 DNS 全部 A/AAAA 记录若命中环回、RFC1918、链路本地 `169.254.0.0/16`、IPv6 ULA/`::1`、IPv4 映射私网则拒绝；DNS 混合应答（同时含公网与私网）拒绝；重定向最多 3 跳，每跳重新做地址校验，禁止跟随到上述地址；超时 5000 ms；响应体上限 262144 字节；`redirect: manual`。
- 首次导入：写入 endpoints 的**已发布**字段，Agent 仍为 `draft`，不自动 `published`。
- 再次拉取或再次提交 JSON：只写 pending_*，已发布字段与 Agent 的 `display_name`/`description` 不变；接口返回 `diff`（字段级 before/after）。管理员调用确认接口后，才把 pending 拷到已发布，并清空 pending。
- 检索：查询串 trim 后大小写不敏感子串匹配 `display_name`、`description`、`capability_ids`（含 `skill:` 前缀项）、以及 endpoints 已发布名片 JSON 里 `skills[].name` / `skills[].description`（若存在）。空查询返回可见集合本身。不可见 Agent 不出现在结果中，也不出现在错误信息里。
- 管理台检索：`GET /api/admin/agents?q=` 仍要求管理员 scope；管理员可见本租户全部 Agent（含 draft），与现列表一致。员工可见过滤函数 `searchAgentsVisibleToKeys` 供后续目录复用，本期管理台路由不改成员工身份。
- 用户可见错误文案中文，不出现内部路径与环境变量名。拉取失败统一「名片地址不可访问」或「名片内容不合法」。

## 5. 改动清单

### T-1 双方言 schema 与迁移

- 位置：新建 `enterprise/packages/db-schema/src/schema/agent-spaces.ts`、`agent-endpoints.ts` 及 mysql 对应文件；改 `schema/agents.ts`、`mysql-schema/agents.ts` 在 `pinnedVersion` 与 `auditColumns` 之间插入 `spaceId`；`schema/index.ts` 与 `mysql-schema/index.ts` 在 `export * from "./agents"` 之后增加两行 export；迁移 `drizzle/0095_enterprise_agent_directory.sql`、`drizzle-mysql/0069_enterprise_agent_directory.sql`；更新两份 `_journal.json`；`schema-parity.test.ts` 表计数 126→128，并增加新表存在断言；`migration-inventory.test.ts` journal 94→95、磁盘 96→97，末条 tag 加上 `0095_enterprise_agent_directory`；schema-parity 中 MySQL 文件清单追加 `0069_enterprise_agent_directory.sql` 与 journal idx 69。
- 改之前：无 spaces/endpoints 表，agents 无 `space_id`。
- 改之后：PG 表示例（MySQL 把 `jsonb` 换成 `json`，`timestamp with time zone` 换成 `datetime(6)`，索引用反引号）：

```sql
ALTER TABLE "enterprise_agents" ADD COLUMN IF NOT EXISTS "space_id" varchar(26);
CREATE TABLE IF NOT EXISTS "enterprise_agent_spaces" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "slug" varchar(64) NOT NULL,
  "display_name" varchar(64) NOT NULL,
  "is_default" boolean DEFAULT false NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_agent_spaces_tenant_slug_uq"
  ON "enterprise_agent_spaces" ("tenant_id", "slug");
CREATE TABLE IF NOT EXISTS "enterprise_agent_endpoints" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL,
  "agent_id" varchar(26) NOT NULL REFERENCES "enterprise_agents"("id") ON DELETE CASCADE,
  "card_url" text,
  "card_raw" jsonb,
  "card_digest" varchar(80),
  "protocol_version" varchar(32),
  "signature_status" varchar(16) DEFAULT 'none' NOT NULL,
  "supported_interfaces" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "published_at" timestamp with time zone,
  "pending_card_url" text,
  "pending_card_raw" jsonb,
  "pending_card_digest" varchar(80),
  "pending_protocol_version" varchar(32),
  "pending_signature_status" varchar(16),
  "pending_supported_interfaces" jsonb,
  "pending_fetched_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_agent_endpoints_tenant_agent_uq"
  ON "enterprise_agent_endpoints" ("tenant_id", "agent_id");
```

回填：对 `tenants` 每一行插入缺省空间。空间 id 用 26 字符：`substr(tenant_id || '00000000000000000000000000', 1, 26)` 在实现时若与 ULID 冲突则改为应用层 `ensureDefaultAgentSpace`；迁移 SQL 采用：`INSERT ... SELECT`，id 取 `md5(tenant_id || ':default-space')` 的前 26 位十六进制（双方言都能算）。然后 `UPDATE enterprise_agents SET space_id = <该租户缺省空间 id> WHERE space_id IS NULL`。

新建 `src/__tests__/agent-directory-schema.test.ts`：双方言存在两张新表及 `enterprise_agents.space_id`。

### T-2 iam-core 来源、空间、导入、差异、检索

- 位置：`repos/agents.ts` 扩展 `AgentOrigin` 与 `asOrigin`/`validateAgentInput`；`AgentRow`/`EnterpriseAgent`/`AgentInput` 增加可选 `spaceId`；`mapAgent` 映射 `spaceId`；`normalizeForWrite` 写入 `spaceId`；`createAgent` 在未给 `spaceId` 时调用 `ensureDefaultAgentSpace`。新建 `repos/agent-spaces.ts`、`repos/agent-endpoints.ts`、`repos/agent-directory.ts`；`src/index.ts` 在 `export * from "./repos/agents"` 后导出新模块。MySQL 写路径同步改 `repos/mysql/agents.ts` 的 insert/update 字段（drizzle 按 schema 列写入，确认 `$inferInsert` 含 `spaceId`）。
- 改之前：来源只有两种；无检索函数。
- 改之后：
  - `ensureDefaultAgentSpace(tenantId)`：无则插入 `{ slug: "default", displayName: "缺省空间", isDefault: true }`，返回该行。
  - `importExternalAgent(tenantId, input)`：`input` 含 `slug`、`displayName`、`description`、`assignmentKeys`、`cardUrl`（可空）、解析后的 `card` 对象。创建 `origin: "external"`、`lifecycle: "draft"`、`model: "external/unspecified"` 的 Agent，写入 endpoints 已发布字段。
  - `stageExternalAgentCardUpdate(tenantId, agentId, cardUrl, card)`：只更新 pending_*，返回 `diffAgentCard(published, pending)`。
  - `publishExternalAgentCard(tenantId, agentId)`：无 pending 则抛 `AgentValidationError("没有待发布的名片变更")`；有则覆盖已发布字段并清空 pending。
  - `parseAgentCard(raw: unknown)`：必须是对象；`name` 为 1–64 字符串；可选 `description`、`url`、`protocolVersion`、`skills`、`signatures`、`additionalInterfaces`、`preferredTransport`。
  - `searchAgentsVisibleToKeys(tenantId, keys, query)`：先 `listAgentsVisibleToKeys`，再关键词过滤。
  - `searchAgentsForAdmin(tenantId, query)`：`listAgents` 后同样关键词过滤，不过滤 assignment。
  - `listAgentsVisibleToKeys` 函数体不改过滤条件。

测试文件：`enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts`（mock `getIamDb` 与 mysql 分支，模式同 `agents-visible-to-keys.test.ts`）；并扩展 `agents-visible-to-keys.test.ts` 增加一例：带 `spaceId` 的存量行，可见集合 id 与改前口径一致。

### T-3 管理台出站拉取、导入与确认发布接口

- 位置：新建 `enterprise/apps/admin-console/src/lib/agent-card-fetch.ts`（私网判定逻辑按 `sso-url-guard.ts` 的 IPv4/IPv6/映射规则实现，不修改 `sso-url-guard.ts`）；新建路由：
  - `POST /api/admin/agents/external`：body `{ source: "url", cardUrl, slug?, assignmentKeys? }` 或 `{ source: "json", card, slug?, assignmentKeys? }`
  - `POST /api/admin/agents/[agentId]/card-refresh`：再次拉取或提交 JSON，只 stage
  - `POST /api/admin/agents/[agentId]/card-publish`：确认发布
  - `GET /api/admin/agents`：若 query `q` 非空，改调 `searchAgentsForAdmin`
  - `GET /api/admin/agent-spaces`：返回空间列表（确保缺省空间存在）
- 改之前：无上述路由；GET 忽略 `q`。
- 改之后：外部登记 `requireAdminScope(["provider:update"])`；列表与空间 `provider:read`。URL 源先 `fetchAgentCard` 再 `parseAgentCard`。恶意地址在发请求前或 DNS 后失败，不落库。

测试：
- `src/lib/__tests__/agent-card-fetch.test.ts`
- `src/app/api/admin/agents/__tests__/external-route.test.ts`
- `src/app/api/admin/agents/__tests__/card-publish-route.test.ts`
- 扩展 `agents/__tests__/route.test.ts`：`?q=` 调用搜索（mock）。

### T-4 智能体页最小展示

- 位置：`agents.tsx` 的 `AgentRecord` 增加 `origin`、`spaceId`、`cardUrl`、`protocolVersion`、`signatureStatus`、`pendingCardDigest`；表头增加「来源」「空间」；`origin === "external"` 显示「外部」；页头增加「登记外部智能体」打开最小对话框（地址或 JSON 文本）；有 pending 时行内显示「待确认名片」按钮，点击后展示差异并「确认发布」。文案写入 `messages/zh.json` 与 `messages/en.json` 的 `agents` 段，中文界面不出现内部路径。
- 改之前：无外部登记与名片状态。
- 改之后：现有新建/编辑/发布/回收流程保持；外部行模型列可显示占位模型字符串。展示文案抽到 `enterprise/apps/admin-console/src/app/admin/_sections/agent-directory-display.ts` 的 `formatAgentOriginLabel` 与 `formatAgentSpaceLabel`，页面只调用这两个函数。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理员用名片地址或 JSON 导入外部 Agent，THEN 在 `enterprise_agents` 写入 `origin=external` 的草稿，并在 endpoints 保存原文、摘要、协议版本、签名校验结果和支持接口。
  - AC-1.1 [import-json]：`enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts::imports external agent from json card`，导入后 `origin` 为 `external`，endpoints 含 `cardDigest` 以 `sha256:` 开头且 `supportedInterfaces` 非空。
  - AC-1.2 [import-url-route]：`enterprise/apps/admin-console/src/app/api/admin/agents/__tests__/external-route.test.ts::imports from card url after fetch`，mock 拉取返回合法名片，断言 200 且调用 import。
- **FR-2**：WHEN 名片地址指向环回、私网或元数据地址，THEN 拒绝拉取且不创建 Agent。
  - AC-2.1 [ssrf-loopback]：`enterprise/apps/admin-console/src/lib/__tests__/agent-card-fetch.test.ts::rejects loopback card url`，`http://127.0.0.1/card.json` 抛错且 fetch 不被调用。
  - AC-2.2 [ssrf-metadata]：同文件 `rejects metadata card url`，`http://169.254.169.254/latest/meta-data` 拒绝。
  - AC-2.3 [ssrf-redirect-private]：同文件 `rejects redirect to private address`，首跳公网 302 到 `http://10.0.0.8/card` 时失败。
  - AC-2.4 [fetch-size-limit]：同文件 `rejects oversized card body`，Content-Length 或实际字节超过 262144 时失败。
- **FR-3**：WHEN 已登记外部 Agent 再次拉取到不同名片，THEN 只产生差异，已发布字段保持不变，直到管理员确认发布。
  - AC-3.1 [card-diff-not-live]：`enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts::stages card update without changing published digest`，stage 后 published digest 不变，pending digest 为新值。
  - AC-3.2 [card-publish-confirm]：`enterprise/apps/admin-console/src/app/api/admin/agents/__tests__/card-publish-route.test.ts::publishes pending card only after confirm`，未确认前 GET 语义下 published 不变；POST 确认后 pending 清空。
- **FR-4**：WHEN 迁移完成，THEN 每个已有租户有缺省空间，存量 Agent 归属该空间，且 `listAgentsVisibleToKeys` 对原样本的可见 id 集合不变。
  - AC-4.1 [default-space-schema]：`enterprise/packages/db-schema/src/__tests__/agent-directory-schema.test.ts::declares spaces endpoints and space_id`，双方言具备新表与 `space_id` 列。
  - AC-4.2 [visibility-regression]：`enterprise/packages/iam-core/src/repos/__tests__/agents-visible-to-keys.test.ts::keeps visibility when agents carry default space`，`assignmentKeys: ["all"]` 且带 `spaceId` 的 published/active 行仍对 `["all"]` 可见，对不相交部门键不可见。
- **FR-5**：WHEN 按名称、技能或描述检索，THEN 只返回调用者可见且关键词命中的 Agent。
  - AC-5.1 [search-visible]：`enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts::search returns only visible keyword hits`，查询命中名称的不可见 Agent 不出现在结果中。
  - AC-5.2 [search-skill]：同文件 `search matches skill capability id`，`skill:` 能力或名片 skills 名称命中。
- **FR-6**：WHEN 管理台渲染智能体来源与空间，THEN 外部来源显示「外部」，缺省空间显示「缺省空间」。
  - AC-6.1 [admin-origin-label]：`enterprise/apps/admin-console/src/app/admin/_sections/__tests__/agent-directory-display.test.ts::labels external origin in Chinese`，`formatAgentOriginLabel("external")` 返回 `外部`。
  - AC-6.2 [admin-space-label]：同文件 `labels default space in Chinese`，空 `spaceId` 或 slug `default` 时 `formatAgentSpaceLabel` 返回 `缺省空间`。
- **NFR-1**：名片拉取超时 5 秒、正文上限 256 KiB、重定向不超过 3 跳。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | import-json | REQ | T-2 | enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts::imports external agent from json card | origin 为 external 且摘要与接口已保存 |
| AC-1.2 | import-url-route | REQ | T-3 | enterprise/apps/admin-console/src/app/api/admin/agents/__tests__/external-route.test.ts::imports from card url after fetch | 合法地址导入返回 200 |
| AC-2.1 | ssrf-loopback | REQ | T-3 | enterprise/apps/admin-console/src/lib/__tests__/agent-card-fetch.test.ts::rejects loopback card url | 环回地址拒绝且未发请求 |
| AC-2.2 | ssrf-metadata | REQ | T-3 | enterprise/apps/admin-console/src/lib/__tests__/agent-card-fetch.test.ts::rejects metadata card url | 元数据地址拒绝 |
| AC-2.3 | ssrf-redirect-private | REQ | T-3 | enterprise/apps/admin-console/src/lib/__tests__/agent-card-fetch.test.ts::rejects redirect to private address | 重定向到私网失败 |
| AC-2.4 | fetch-size-limit | REQ | T-3 | enterprise/apps/admin-console/src/lib/__tests__/agent-card-fetch.test.ts::rejects oversized card body | 超限正文拒绝 |
| AC-3.1 | card-diff-not-live | REQ | T-2 | enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts::stages card update without changing published digest | 已发布摘要不变 |
| AC-3.2 | card-publish-confirm | REQ | T-3 | enterprise/apps/admin-console/src/app/api/admin/agents/__tests__/card-publish-route.test.ts::publishes pending card only after confirm | 确认后才切换已发布名片 |
| AC-4.1 | default-space-schema | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/agent-directory-schema.test.ts::declares spaces endpoints and space_id | 新表与 space_id 双方言存在 |
| AC-4.2 | visibility-regression | REQ | T-2 | enterprise/packages/iam-core/src/repos/__tests__/agents-visible-to-keys.test.ts::keeps visibility when agents carry default space | 存量可见集合不变 |
| AC-5.1 | search-visible | REQ | T-2 | enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts::search returns only visible keyword hits | 不可见命中不返回 |
| AC-5.2 | search-skill | REQ | T-2 | enterprise/packages/iam-core/src/repos/__tests__/agent-directory.test.ts::search matches skill capability id | 技能关键词命中可见 Agent |
| AC-6.1 | admin-origin-label | REQ | T-4 | enterprise/apps/admin-console/src/app/admin/_sections/__tests__/agent-directory-display.test.ts::labels external origin in Chinese | 外部来源显示为外部 |
| AC-6.2 | admin-space-label | REQ | T-4 | enterprise/apps/admin-console/src/app/admin/_sections/__tests__/agent-directory-display.test.ts::labels default space in Chinese | 缺省空间显示为缺省空间 |

## 7. 测试命令

```bash
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/iam-core test -- agent-directory agents-visible-to-keys
pnpm -C enterprise --filter @agenticx/app-admin-console test -- agent-card-fetch external-route card-publish-route agent-directory-display route.test
pnpm -C enterprise --filter @agenticx/app-admin-console typecheck
```

运行前在仓库根目录安装依赖。不连真实外网；拉取测试注入 `fetch` 与 DNS。

### 7.1 完成判定

- 判定命令：`pnpm -C enterprise --filter @agenticx/db-schema test && pnpm -C enterprise --filter @agenticx/iam-core test -- agent-directory agents-visible-to-keys && pnpm -C enterprise --filter @agenticx/app-admin-console test -- agent-card-fetch external-route card-publish-route agent-directory-display`

## 8. 回滚方式

回退本子规划对应提交。未跑 `0095`/`0069` 的库不受影响。已加列 `space_id` 可空，旧代码忽略该列仍可读写既有字段。

## 9. 越界边界（no-scope-creep）

```text
enterprise/packages/db-schema/**
enterprise/packages/iam-core/**
enterprise/apps/admin-console/**
.cursor/plans/2026-12-30-agw-30-agent-directory.plan.md
.cursor/plans/pending/2026-12-30-agw-30-agent-directory.plan.md
```

- 不得碰：`enterprise_agents` 既有列的类型与默认值、`listAgentsVisibleToKeys` 的过滤谓词、内部 `agent-versions` 路由、`sso-url-guard.ts`、`desktop/`、`enterprise/apps/gateway/**`、`agenticx/cli/**`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 内部 agent-versions 路由仍不按用户可见范围过滤；与 E-02 相关的会话创建检查不在本期。
- 连接器出站守护在 Go 运行时，管理台本期自建名片拉取守护，不把连接器执行器搬到 TS。
