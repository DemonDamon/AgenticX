# AGW-24 跨服务工具集

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw24-toolsets`，提交 `adeb9e6e4`，2026-12-31。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理员能从多个已发布 MCP 服务挑选工具组成工具集；每个工具集本身是一个可被 `tools/list` 的 MCP 服务。检索模式首轮只暴露搜索与调用两个工具；搜索先按调用者权限过滤再排序；真正调用时重新判权并校验命中归属。

## 2. 根因与证据

对应主规划 AGW-24、B-08、E-12。依赖 AGW-22、AGW-23。主规划原文：

- 落点：新表 `mcp_toolsets`、`mcp_toolset_items`；`GW/mcphost/` 新增 toolset 后端；管理台工具集页。
- FR-1 从多个已发布 MCP 服务挑选工具，允许重命名；同名冲突在保存时解决。固定服务版本，源工具变化后提示更新，不自动生效。
- FR-2 三种返回方式：全量、检索、标签。检索方式只暴露「搜索工具」和「调用工具」。
- FR-3 搜索先做权限过滤再排序；调用时重新判权，不能凭猜到的工具名越权。
- FR-4 缺省关键词排序，移植 E-12 的算法并共用测试样例；向量检索是可选项，向量服务不可用时退回关键词。
- AC：工具集总数超过 200 时，检索方式的首轮工具定义不超过 2 个；仅私网可达的 MCP 也能加入工具集；提交首轮工具定义 token 的前后实测值。

本期把 FR-4 的向量检索整段划入 Out of scope，只移植关键词排序。K-6 要求复用 `mcp_servers` / `mcp_tools` / `mcp_server_versions`，不新建第二套 MCP 主表；工具集是挑选层，源服务仍走原表。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `invokeTool` 顺序为访问规则 → 配额 → 链预算 → 内容策略 → 凭据注入 → backend.CallTool → 审计 | `enterprise/apps/gateway/internal/mcphost/host.go` `invokeTool`，锚点 `if guard != nil` 之后 `h.quota.CheckMCPToolCall`、`CheckChainBudget`、`h.policy`、`attachSessionCredential`、`backend.CallTool`、`writeToolAudit` | 212 至 314 |
| `NewHost` 注册 echo/openapi/catalog；有库时再注册 connector 与 remote-mcp | 同上 `NewHost`，锚点 `h.backends[BackendCatalog] = NewCatalogBackend` | 63 至 92 |
| `ResolveServer` 先 `builtinServer` 再 `registry.GetByName` | 同上 `ResolveServer` | 95 至 103 |
| `ListRegistry` 遍历 `registry.ListActive`，再补 demo 与 catalog | 同上 `ListRegistry` | 127 至 164 |
| `listTools` 已 `WithIdentity` 后调 `backend.ListTools` | 同上 `listTools` | 191 至 201 |
| `Backend` 接口是 `ListTools` + `CallTool` | `internal/mcphost/types.go` `Backend` | 52 至 57 |
| `Identity` 已含业务用户、计费 Agent、执行 Agent、Agent 链、会话 | 同上 `Identity` | 65 至 89 |
| backend 常量目前到 `catalog`，`NewBackend` 无 toolset 分支 | `internal/mcphost/backend.go` `BackendCatalog`、`NewBackend` | 8 至 28 |
| catalog 是进程内 backend：固定工具面，从 context 取 Identity | `internal/mcphost/backend_catalog.go` `CatalogBackend` | 全文 |
| `tools/list` 走 `CanListTools` 后 `h.listTools`；`tools/call` 走 `CanInvokeTool` 后 `h.invokeTool` | `internal/mcphost/protocol.go` `dispatchRPCMethod` | 125 至 168 |
| Registry 只读 `mcp_servers`，已发布版本读 `mcp_server_versions.tools_json`，否则读 `mcp_tools` | `internal/mcphost/registry.go` `GetByName`、`ListActive`、`applyToolSurface` | 26 至 130 |
| 版本假驱动对未知 SQL 返回 `unexpected query` | `internal/mcphost/registry_version_test.go` `QueryContext` default 分支 | 69 至 87 |
| 访问规则资源值为 `serverName/toolName`，`resourceType=tool` | `internal/server/access_rules.go` `mcpAccessGuard` | 115 至 162 |
| 判定器默认拒绝、拒绝优先 | `internal/authz/eval.go` `Evaluate` | 37 至 69 |
| MCP 身份已由 AGW-22 写入 K-1 字段 | `internal/server/mcp_handlers.go` `toMCPIdentity` | 135 至 150 |
| 确定性排序：`select:` 精确名、`+token` 必含、名称/提示/描述加权、同分按 `stable_id` | `agenticx/runtime/tool_search.py` `rank_tools`、`_tokenize_query` | 545 至 653 |
| 共用样例：`select:web_fetch`、`+fetch web`、同分 `aaa_tool` 先于 `bbb_tool` | `tests/test_tool_search.py` `test_select_exact_name`、`test_plus_required_filters`、`test_rank_stable_tiebreak` | 82 至 114 |
| token 估算：`int(len(payload) / 3.5)` | 同上 `estimate_schema_tokens` | 249 至 253 |
| 源表：`mcp_servers.name` 租户内唯一，长度 64；`published_version_id` 指向已发布版本 | `enterprise/packages/db-schema/src/schema/mcp-servers.ts` | 7 至 28 |
| 当前迁移水位 PG `0097`、MySQL `0071`，表数量 129；PG journal 97 条、磁盘 99 个 SQL（含 2 个 orphan） | `schema-parity.test.ts` 表数量 129；`migration-inventory.test.ts` journal 97、磁盘 99 | parity 57 至 58；inventory 16 至 42 |
| 管理台 MCP 页走 `/admin/[section]`，`mcp-servers` 已在 `PLATFORM_SECTION_IDS` | `admin-console/src/lib/admin-platform-sections.ts`；`src/app/admin/[section]/page.tsx` | sections 15；page 48 |
| 管理台 MCP API 用 `provider:read` / `provider:update` | `admin-console/src/app/api/admin/mcp-servers/route.ts` | 7、21 |

## 3. In scope / Out of scope

### In scope

- 新表 `mcp_toolsets`、`mcp_toolset_items`：PG 与 MySQL 双方言迁移、两套 schema、parity 与 inventory 同步。迁移编号 PG `0098_mcp_toolsets`、MySQL `0072_mcp_toolsets`。
- 网关 `internal/mcphost`：`BackendToolset = "toolset"` 进程内 backend；Registry 在 `mcp_servers` 未命中时解析工具集；三种返回模式；关键词排序；搜索过滤与调用再判权。
- `host.go` 只在 `NewHost` 注册 toolset backend，并把 Host 指针交给该 backend。不改 `invokeTool` 既有顺序，不改其它 backend 的 ListTools/CallTool 语义。
- `registry.go` 增加工具集解析；`registry_version_test.go` 假驱动对 `mcp_toolsets` / `mcp_toolset_items` 查询返回空结果，避免存量版本测试因未知 SQL 失败。
- 管理台最小工具集页：新建、挑选工具、改公开名、选模式、启停；文案中文化。源工具变化只提示，不自动改已保存快照。
- 测试：排序共用样例、三种模式契约、搜索过滤、猜名越权、规模断言、私网源服务可加入、token 实测日志。

### Out of scope

- 向量检索、嵌入服务、向量不可用时的回退分支。主规划 FR-4 的向量可选项本期不做。
- 修改 `host.go` `invokeTool` 的访问规则、配额、链预算、策略、凭据、审计顺序。
- 修改 echo / openapi / connector / remote-mcp / catalog 的既有工具语义。
- 把工具集写入 `mcp_servers` 行；工具集不是第二套 MCP 主表。
- 配置生效域 `configstatus` 新增 `mcp_toolsets`（网关每次按库解析，不走快照文件）。
- `enterprise/scripts/db-portability/table-manifest.ts`（该清单未收录 `mcp_server_versions`，本期不扩）。
- `desktop/`、`enterprise/apps/web-portal/`、`agenticx/studio/server.py`、`agenticx/runtime/tool_search.py` 本身。
- 官方 MCP 一致性套件、AGW-25 本地包托管、AGW-26 用户委托。

## 4. 契约引用

实现主规划 C-01（调用上下文沿用已验证 Identity）、C-03（默认拒绝，搜索与调用都按调用者权限收窄）、C-06（继续读 `mcp_servers`、`mcp_tools`、`mcp_server_versions`，新增挑选层两表）。不改 C-01 至 C-06 的字段名。

### 4.1 数据模型

`mcp_toolsets`：

| 列 | 类型 | 约束与缺省 |
| --- | --- | --- |
| `id` | varchar(26) | PK |
| `tenant_id` | varchar(26) | NOT NULL，FK `tenants.id` ON DELETE CASCADE |
| `name` | varchar(64) | NOT NULL；与 `mcp_servers.name` 同一 MCP 路径段；租户内唯一 |
| `display_name` | varchar(128) | 可空 |
| `return_mode` | varchar(16) | NOT NULL，缺省 `'search'`；CHECK `IN ('full','search','tag')` |
| `return_tags` | jsonb / json | NOT NULL，缺省 `[]`；仅 `tag` 模式使用 |
| `status` | varchar(16) | NOT NULL，缺省 `'active'`；取值 `active` / `disabled` |
| `required_scopes` | jsonb / json | NOT NULL，缺省 `[]` |
| `rate_limit` | jsonb / json | NOT NULL，缺省 `{}` |
| `created_at` / `updated_at` | 与现有 audit 列一致 | NOT NULL |

唯一索引 `mcp_toolsets_tenant_name_uq (tenant_id, name)`；普通索引 `mcp_toolsets_tenant_status_idx (tenant_id, status)`。

`mcp_toolset_items`：

| 列 | 类型 | 约束与缺省 |
| --- | --- | --- |
| `id` | varchar(26) | PK，同时作为排序 `stable_id` |
| `toolset_id` | varchar(26) | NOT NULL，FK `mcp_toolsets.id` ON DELETE CASCADE |
| `tenant_id` | varchar(26) | NOT NULL，FK `tenants.id` ON DELETE CASCADE |
| `source_server_id` | varchar(26) | NOT NULL，FK `mcp_servers.id` ON DELETE RESTRICT |
| `source_server_name` | varchar(64) | NOT NULL，保存时的源服务名快照 |
| `source_version_id` | varchar(26) | 可空；保存时源服务的 `published_version_id`；源服务无版本时为空 |
| `source_tool_name` | varchar(128) | NOT NULL |
| `public_name` | varchar(128) | NOT NULL；工具集内对外工具名 |
| `description` | text | 保存时从源工具复制的快照 |
| `input_schema` | jsonb / json | NOT NULL，缺省 `{}` |
| `output_schema` | jsonb / json | 可空 |
| `tags` | jsonb / json | NOT NULL，缺省 `[]` |
| `enabled` | boolean | NOT NULL，缺省 true |
| `source_fingerprint` | varchar(64) | NOT NULL；保存时对 `source_tool_name + description + canonical(input_schema)` 做 SHA-256 十六进制 |
| `created_at` / `updated_at` | 与现有 audit 列一致 | NOT NULL |

唯一索引：`mcp_toolset_items_toolset_public_uq (toolset_id, public_name)`；`mcp_toolset_items_toolset_source_uq (toolset_id, source_server_id, source_tool_name)`。普通索引 `mcp_toolset_items_toolset_idx (toolset_id)`。

保存规则：

1. 源服务必须属于同一租户、`status='active'`。`backend_type` 不限，含 `remote-mcp`。保存逻辑不解析、不过滤源 `backend_config.url`，因此仅私网可达的已登记 MCP 可以加入。
2. 源工具必须出现在该服务当前对外工具面：有 `published_version_id` 时读该 published 版本的 `tools_json` 且 `enabled!=false`；否则读 `mcp_tools` 且 `enabled=true`。
3. 写入时把当时的 `published_version_id`（可空）、描述、schema、fingerprint 固化到 item。之后源服务发布新版本或改工具定义，网关仍按 item 快照对外；管理台 GET 详情时若当前源 fingerprint 或 `published_version_id` 与快照不同，返回 `sourceChanged: true` 与中文提示「源工具已变化，保存后才会更新工具集」，不自动改 item。
4. 同一工具集内 `public_name` 重复：保存失败，错误信息含「公开名冲突」以及冲突的 `public_name`。不自动改名。
5. 工具集 `name` 与同租户已有 `mcp_servers.name`、内置名 `demo`/`catalog`、或其它工具集重名：保存失败，错误信息含「名称冲突」。
6. 禁止把 `backend_type=toolset` 的记录当作源（当前工具集不进 `mcp_servers`，此条防止以后误加）。
7. 新建时若请求未给 `return_mode`，写入 `search`。

### 4.2 三种返回模式

工具集解析成 `ServerRecord`：`BackendType="toolset"`，`Transport="streamable-http"`，`Tools` 可空（工具面由 backend 按模式现场生成），`ID` 为工具集 id，`Name` 为工具集 name。

`tools/list` 仍走现有 `CanListTools(identity.Scopes, rec.Name, rec.RequiredScopes)`，然后 `backend.ListTools`。

| `return_mode` | `tools/list` 返回 | 说明 |
| --- | --- | --- |
| `full` | 该工具集全部 `enabled=true` 的 item，工具名为 `public_name`，描述与 `inputSchema` 用快照 | 列表阶段按 4.4 的源权限过滤，调用者看不到无权调用的源工具 |
| `search`（缺省） | 恰好两个工具：`search_tools`、`call_tool` | 不返回任何源工具定义。源工具数大于 200 时列表长度仍为 2 |
| `tag` | `enabled=true` 且 `tags` 与工具集 `return_tags` 交集非空的 item | `return_tags` 为空时返回空列表。列表阶段同样做源权限过滤 |
| 其它或空字符串 | 按 `search` 处理 | 与列缺省一致 |

`search` 模式两个工具的定义：

- `search_tools`：description `在本工具集内搜索可调用的工具`；inputSchema `{"type":"object","properties":{"query":{"type":"string"},"max_results":{"type":"integer"}},"required":["query"]}`
- `call_tool`：description `按公开名调用本工具集内的工具`；inputSchema `{"type":"object","properties":{"name":{"type":"string"},"arguments":{"type":"object"}},"required":["name"]}`

`search_tools` 成功结果：`content[0].text` 为 JSON，形状：

```json
{"matches":[{"name":"公开名","description":"...","inputSchema":{}}]}
```

`max_results` 缺省 5，钳制到 1..20，与 Python `rank_tools` 一致。搜索结果只含当前调用者有权调用的源工具。

### 4.3 检索调用协议

1. 客户端对工具集服务发 `tools/call`，`name=search_tools`，`arguments.query` 为检索串。该调用走完整 `invokeTool`（工具集名 + `search_tools`）。
2. 客户端再发 `tools/call`，`name=call_tool`，`arguments.name` 为公开名，`arguments.arguments` 为源工具参数对象（缺省 `{}`）。
3. `full` / `tag` 模式下，客户端直接 `tools/call`，`name` 为 `public_name`，`arguments` 为源工具参数。
4. `call_tool` 或公开名调用时：backend 用 `(toolset_id, public_name)` 查 item；找不到或 `enabled=false` 返回 `isError=true`，文本 `mcp:tool_not_in_toolset`，不泄露其它工具集或源服务是否存在该名字。
5. 命中后不得直接调源 `backend.CallTool`。必须 `host.invokeTool(ctx, sourceRec, identity, source_tool_name, sourceArgs)`，使源服务再次走访问规则 → 配额 → 链预算 → 策略 → 凭据注入 → 源 backend → 审计。源 `ServerRecord` 用现有 `Registry.GetByName(tenant, source_server_name)` 解析，从而带上源服务当前已发布版本的 backend 配置。
6. 为避免工具集互相嵌套，源 `backend_type` 若为 `toolset` 则拒绝，文本 `mcp:toolset_source_invalid`。
7. 外层 `invokeTool` 仍先对工具集服务名执行一遍既有顺序；内层对源服务再执行一遍。两次都不得跳过。

`search_tools` 的 `query` 语法与 Python 相同：

- `select:<name>`：`name` 与 `public_name` 完全相等则只返回该条；否则把 `<name>` 小写后当作自由词继续打分。
- `+token`：必含词，token 必须出现在 `public_name`、hints 或 description 的小写拼接串中，否则该条丢弃。
- 其余空白分词为自由词，一律小写。

### 4.4 判权点

按发生顺序：

1. HTTP 入口：现有 PAT/JWT 与 `EffectiveScopes`（能力包）针对**工具集服务名**。
2. `tools/list`：`CanListTools` 针对工具集服务名。
3. `tools/call` 进入 `invokeTool` 之前：`CanInvokeTool` 针对工具集服务名与本次工具名（`search_tools` / `call_tool` / `public_name`）。
4. `invokeTool` 内：现有 `accessGuard(identity, toolsetName, toolName)`，资源值 `toolsetName/toolName`。
5. **搜索过滤（排序之前）**：对每个候选 item 解析源 `ServerRecord`，要求源服务 `EffectiveScopes` 后 `CanInvokeTool(scopes, sourceServerName, sourceRequiredScopes, sourceToolMetadata)` 为真；若 Host 上挂了 `accessGuard`，再要求 `accessGuard(identity, sourceServerName, sourceToolName)==nil`。任一条失败则该 item 不进入排序，也不出现在 `full`/`tag` 的 `tools/list`。
6. **调用再判权**：`call_tool` 或公开名调用在命中 item 之后、内层 `invokeTool` 之前，重复第 5 步的源权限检查；失败返回 `mcp:source_forbidden`。内层 `invokeTool` 还会再跑源服务的 `accessGuard`、配额、策略。猜到未授权公开名不能调用。
7. 搜索阶段不得把无权限工具的名字、描述或「存在但无权限」写进结果或错误文本。

`Identity` 从 `listTools` / `CallTool` 的 context 读取（`IdentityFrom`）。缺失 Identity 时 `ListTools` 对 `full`/`tag` 返回空列表，`search` 仍返回两个元工具；`search_tools` 返回空 matches；真正调用返回 `mcp:source_forbidden`。

### 4.5 排序算法（移植 `rank_tools`）

Go 函数：`RankToolsetItems(query string, items []ToolsetRankItem, maxResults int) []ToolsetRankItem`。

`ToolsetRankItem` 字段：`StableID`（item.id）、`Name`（public_name）、`Description`、`SearchHints`（`[]string{source_server_name, source_tool_name}`）、`ServerSlug`（`slugify(source_server_name)`）、`InputSchema`。

`slugify`：trim、小写、把非 `[a-zA-Z0-9_-]` 换成 `_`、合并连续 `_`、去掉首尾 `_`；空则 `"x"`。与 `slugify_mcp_segment` 一致。

打分（先匹配先生效的短路除外）：

1. `maxResults` 钳制到 1..20。
2. 若 query 以 `select:` 开头（大小写不敏感前缀）：存在 `Name == select_name` 则只返回该条；否则 `free = [lower(select_name)]`，继续。
3. 若存在 `Name == rawQuery` 且没有 required 词：只返回该条。
4. `prefer_server`：query 小写以 `mcp__` 开头时取第二段；否则若第一个自由词等于某条的 `ServerSlug`，取该 slug。
5. 对每条：`name/hints/desc` 小写；`blob = name + " " + hints + " " + desc`。required 词有任一不在 blob 则跳过。
6. 分数：`Name == rawQuery` 加 10000；`ServerSlug == prefer_server` 加 500；`lower(Name)` 以 `mcp__{prefer_server}__` 开头加 400。每个自由词：落在 name、或 name 以该词为前缀、或 name 含 `_`+词，加 100；否则落在 hints 加 40；否则落在 desc 加 10。每个 required 词：落在 name 加 80；否则 hints 加 30；否则 desc 加 8。
7. 无 required 且 score<=0 则丢弃；有 required 且 score<=0 则 score=1。
8. 按 `(-score, StableID)` 排序，截取前 `maxResults`。

共用样例写入 `enterprise/apps/gateway/internal/mcphost/testdata/tool_search_rank_cases.json`，内容与下列 Python 用例同构：

- `select:web_fetch` 对目录 `web_fetch` / `web_search` / `photos.search`，期望唯一命中 `web_fetch`。
- `+fetch web` 对 `web_fetch`（desc 含 fetch）与 `web_search`、`liteparse`，期望含 `web_fetch`、不含 `web_search`。
- query `widget` 对 `bbb_tool` 与 `aaa_tool`（描述同为 `shared token widget`），期望顺序 `aaa_tool`、`bbb_tool`（同分按 StableID；样例里 StableID 取 `builtin:<name>` 以对齐 Python）。

本期不实现向量检索，不读取任何 embedding 配置。

### 4.6 关键决策与不变量

- 挂载形态：toolset backend 与 catalog 一样在进程内注册；工具集不是 builtin 单例，而是按租户多行，由 Registry 解析成普通 MCP 服务名，因此 `/mcp/{toolsetName}/streamable-http` 可直接 `tools/list`。
- `ListRegistry` 不改代码路径：`ListActive` 在现有 `mcp_servers` 结果之后追加 `status=active` 的工具集 `ServerRecord`。
- `GetByName`：先查 `mcp_servers`；未命中再查 `mcp_toolsets` 且 `status=active`。
- 源工具变化只提示：网关 ListTools/CallTool 只读 item 快照与固定的 `source_version_id` 所对应的源服务当前注册信息；不在请求路径上改写 item。
- 首轮 token 实测：测试对同一批 201 个源工具分别构造 `full` 与 `search` 的 `tools/list` JSON，用 `int(len(payload)/3.5)` 估算，并用 `t.Logf` 打出两个整数。不断言固定比例。
- 不改 `invokeTool` 函数体顺序。

## 5. 改动清单

### T-1 双方言表结构与 schema 测试

- 位置：新建 `enterprise/packages/db-schema/src/schema/mcp-toolsets.ts`、`mcp-toolset-items.ts` 及 mysql 对应文件；`schema/index.ts` 与 `mysql-schema/index.ts` 在 `mcp-server-versions` 导出之后增加导出；新建 `drizzle/0098_mcp_toolsets.sql`、`drizzle-mysql/0072_mcp_toolsets.sql`；更新两份 `meta/_journal.json`；`schema-parity.test.ts` 表数量 129 改为 131，新增用例 `creates mcp toolset tables in both dialects`，MySQL 文件列表与 journal 末尾追加 `0072_mcp_toolsets`；`migration-inventory.test.ts` journal 长度 97 改为 98，末尾 tag 改为含 `0098_mcp_toolsets`，磁盘 SQL 99 改为 100。
- 改之前：无工具集表；parity 129 张表。
- 改之后：两表双方言可建；parity 校验列集合一致；inventory 能对上新迁移。SQL 多语句之间使用 `--> statement-breakpoint`。

### T-2 关键词排序与共用样例

- 位置：新建 `internal/mcphost/toolset_rank.go`、`toolset_rank_test.go`、`testdata/tool_search_rank_cases.json`。
- 改之前：网关无排序实现。
- 改之后：`RankToolsetItems` 实现第 4.5 节；测试读取 JSON 样例，三条期望与 Python 一致。

### T-3 Registry 解析工具集并注册 backend

- 位置：`backend.go` 增加 `BackendToolset = "toolset"` 与 `NewBackend` 分支；新建 `toolset_store.go`、`backend_toolset.go`；`registry.go` 的 `GetByName`/`ListActive` 追加工具集查询；`host.go` `NewHost` 在 catalog 注册之后执行 `toolsetBackend := NewToolsetBackend(...)`、`h.backends[BackendToolset] = toolsetBackend`、`toolsetBackend.SetHost(h)`；`registry_version_test.go` 假驱动增加 `mcp_toolsets`/`mcp_toolset_items` 空结果分支。
- 改之前：未知服务名直接 `mcp:server_not_found`；无 toolset backend。
- 改之后：启用中的工具集可被 `ResolveServer` 解析；`ListRegistry` 在调用者具备该工具集 read/invoke scope 时列出它。无数据库时工具集解析失败，不影响 demo/catalog。

### T-4 三种返回模式、搜索过滤、调用再判权

- 位置：`backend_toolset.go` 的 `ListTools`/`CallTool`；新建 `backend_toolset_test.go`。
- 改之前：无模式分支。
- 改之后：按第 4.2、4.3、4.4 节实现。`CallTool` 对源工具只通过 `host.invokeTool` 转发。测试用内存 store 与假源 backend，不连真实库。

### T-5 规模、私网源、token 日志

- 位置：`backend_toolset_test.go` 增加 `TestSearchModeListsTwoToolsWhenSourceExceeds200`、`TestPrivateNetworkSourceCanJoinToolset`、`TestFirstRoundSchemaTokensLogged`。
- 改之前：无规模与私网用例。
- 改之后：构造 201 个 enabled item，`return_mode=search` 时 `ListTools` 长度 `<=2` 且名字恰好为 `search_tools` 与 `call_tool`。私网用例：源服务 `backend_config.url=http://10.0.0.8/mcp`，保存校验函数接受该源，工具集 `CallTool` 能打到假源 backend。token 用例对 201 工具分别估算 full 与 search 的首轮定义，测试日志打印 `full_tokens=` 与 `search_tokens=` 实测整数。

### T-6 管理台工具集页

- 位置：新建 store（PG/MySQL/分发）、`src/lib/mcp-toolsets-shared.ts`（保存校验：公开名冲突、名称冲突、缺省 search、源变化检测）、API `src/app/api/admin/mcp-toolsets/route.ts` 与 `[id]/route.ts`、页面 `src/app/admin/_sections/mcp-toolsets.tsx`；`admin-platform-sections.ts` 在 `mcp-servers` 后加入 `mcp-toolsets`；`page.tsx` 注册页面；`AppShell.tsx` 在 MCP 托管后加入口；`messages/zh.json` 与 `en.json` 补导航与页面文案（中文页：工具集、新建工具集、挑选工具、公开名、返回模式、全量/检索/按标签、启用、停用、源工具已变化）；更新 `admin-platform-sections.test.ts` 与 `nav-groups-messages.test.ts`。新建 `src/lib/__tests__/mcp-toolsets-shared.test.ts`。
- 改之前：无工具集管理面。
- 改之后：管理员可新建工具集、从已启用 MCP 服务勾选工具、改公开名、选择三种模式、启停。保存冲突返回 400 且中文信息含「公开名冲突」或「名称冲突」。详情带 `sourceChanged`。权限沿用 `provider:read` / `provider:update`。页面不出现内部路径或环境变量名。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理员从多个已启用 MCP 服务挑选工具并保存工具集，THEN 写入 `mcp_toolsets` 与 `mcp_toolset_items`，公开名可改；WHEN 同一工具集出现重复公开名，THEN 保存失败且不落库。
  - AC-1.1 [save-rename]：`enterprise/apps/admin-console/src/lib/__tests__/mcp-toolsets-shared.test.ts::test_save_accepts_renamed_public_name`，两个源工具改成不同公开名时校验通过。
  - AC-1.2 [save-public-name-conflict]：同文件 `test_save_rejects_duplicate_public_name`，两个 item 公开名同为 `search` 时抛出含「公开名冲突」的错误。
  - AC-1.3 [pin-source-version]：`enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestPinnedSnapshotIgnoresLaterSourceChange`，item 快照描述为 `old-desc`，源工具后来变成 `new-desc`，`full` 模式 `ListTools` 仍返回 `old-desc`。
  - AC-1.4 [source-changed-flag]：`mcp-toolsets-shared.test.ts::test_source_changed_when_fingerprint_differs`，当前 fingerprint 与快照不同时 `sourceChanged` 为 true。
- **FR-2**：WHEN 工具集 `return_mode=full`，THEN `tools/list` 返回全部启用 item 的公开名；WHEN `return_mode=search` 或模式缺省，THEN 只返回 `search_tools` 与 `call_tool`；WHEN `return_mode=tag`，THEN 只返回 tags 与 `return_tags` 相交的工具。
  - AC-2.1 [mode-full]：`backend_toolset_test.go::TestFullModeListsPublicNames`，两个 item 公开名 `alpha`、`beta`，列表名字集合等于这两项。
  - AC-2.2 [mode-search-default]：同文件 `TestDefaultModeIsSearchAndListsTwoMetaTools`，`return_mode` 为空时列表长度 2 且名字为 `search_tools`、`call_tool`。
  - AC-2.3 [mode-tag]：同文件 `TestTagModeFiltersByReturnTags`，`return_tags=["crm"]`，仅 tags 含 `crm` 的 item 出现。
  - AC-2.4 [search-then-call]：同文件 `TestSearchToolsThenCallToolInvokesSource`，先 `search_tools` 命中公开名，再 `call_tool` 传入该公开名，假源 backend 收到源工具名而不是公开名。
- **FR-3**：WHEN 调用者对部分源工具无 invoke 权限，THEN `search_tools` 结果不含这些工具；WHEN 调用者猜测无权限或未入选的公开名并 `call_tool`，THEN 失败且源 backend 不被调用。
  - AC-3.1 [search-filters-before-rank]：`backend_toolset_test.go::TestSearchFiltersUnauthorizedBeforeRank`，两个 item 描述都含 `widget`，调用者只能 invoke 其中一个源服务，搜索 `widget` 的 matches 只有有权的那条。
  - AC-3.2 [call-rechecks-authz]：同文件 `TestCallToolRechecksSourceAuthz`，搜索之后撤销源服务 invoke scope，再 `call_tool` 同一公开名，返回错误且假源 backend 调用次数仍为 0。
  - AC-3.3 [call-rejects-unknown-name]：同文件 `TestCallToolRejectsNameNotInToolset`，`call_tool` 传入未入选名字，错误文本为 `mcp:tool_not_in_toolset`，源 backend 次数为 0。
- **FR-4**：WHEN 使用与 Python `rank_tools` 相同的三条样例查询，THEN Go 排序结果的名字与顺序一致。
  - AC-4.1 [rank-select]：`enterprise/apps/gateway/internal/mcphost/toolset_rank_test.go::TestRankSelectExactName`，`select:web_fetch` 只返回 `web_fetch`。
  - AC-4.2 [rank-required]：同文件 `TestRankPlusRequiredFilters`，`+fetch web` 含 `web_fetch`、不含 `web_search`。
  - AC-4.3 [rank-tiebreak]：同文件 `TestRankStableTiebreak`，`widget` 的顺序为 `aaa_tool`、`bbb_tool`。
- **FR-5**：WHEN 工具集处于启用状态，THEN 网关可按工具集 name 解析为 `backend_type=toolset` 的 MCP 服务，客户端可对该服务 `tools/list`。
  - AC-5.1 [registry-resolves-toolset]：`backend_toolset_test.go::TestRegistryResolvesActiveToolset`，内存库返回启用工具集行时 `GetByName` 的 `BackendType` 为 `toolset`。
  - AC-5.2 [invoke-keeps-host-order]：同文件 `TestToolsetCallGoesThroughInvokeToolGuard`，Host 安装拒绝型 AccessGuard 后对工具集 `invokeTool`，源 backend 次数为 0。
- **FR-6**：WHEN 管理员打开工具集页，THEN 可新建、挑选工具、改公开名、选择返回模式、启停；界面文案为中文。
  - AC-6.1 [admin-section-registered]：`enterprise/apps/admin-console/src/lib/__tests__/admin-platform-sections.test.ts::isPlatformSection` 的既有用例在加入 `mcp-toolsets` 后仍通过，且 `PLATFORM_SECTION_IDS` 含 `mcp-toolsets`。
  - AC-6.2 [admin-nav-label]：`enterprise/apps/admin-console/src/components/__tests__/nav-groups-messages.test.ts` 导航用例通过，且中文 `mcpToolsets` 为「工具集」。
- **FR-8**：WHEN 执行双方言 schema 测试，THEN PostgreSQL 与 MySQL 都存在 `mcp_toolsets` 与 `mcp_toolset_items`，且 `mcp_toolsets.return_mode` 缺省语义为检索模式。
  - AC-8.1 [schema-toolset-tables]：`enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates mcp toolset tables in both dialects`，两种方言的表集合都含这两张表，且 `mcp_toolsets` 含 `return_mode` 列。
- **FR-7**：WHEN 工具集启用 item 数量为 201 且模式为 search，THEN 首轮 `tools/list` 工具数不超过 2；WHEN 源服务 URL 为私网地址，THEN 仍可加入工具集并被调用。
  - AC-7.1 [scale-search-two-tools]：`backend_toolset_test.go::TestSearchModeListsTwoToolsWhenSourceExceeds200`，201 个 item，断言 `len(tools)<=2`。
  - AC-7.2 [private-source-join]：同文件 `TestPrivateNetworkSourceCanJoinToolset`，源 URL `http://10.0.0.8/mcp` 通过保存校验，且 `call_tool` 打到假源 backend。
  - AC-7.3 [token-log]：同文件 `TestFirstRoundSchemaTokensLogged`，日志含 `full_tokens=` 与 `search_tokens=` 两个实测整数，且 search 的工具数为 2。
- **NFR-1**：不改 `host.go` `invokeTool` 顺序；存量 `go test ./internal/mcphost/... ./internal/server/... ./internal/authz/...` 保持通过。
- **NFR-2**：向量检索不出现在代码路径与配置项中。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | save-rename | REQ | T-6 | enterprise/apps/admin-console/src/lib/__tests__/mcp-toolsets-shared.test.ts::test_save_accepts_renamed_public_name | 不同公开名校验通过 |
| AC-1.2 | save-public-name-conflict | REQ | T-6 | enterprise/apps/admin-console/src/lib/__tests__/mcp-toolsets-shared.test.ts::test_save_rejects_duplicate_public_name | 错误含公开名冲突 |
| AC-1.3 | pin-source-version | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestPinnedSnapshotIgnoresLaterSourceChange | 列表描述仍为 old-desc |
| AC-1.4 | source-changed-flag | REQ | T-6 | enterprise/apps/admin-console/src/lib/__tests__/mcp-toolsets-shared.test.ts::test_source_changed_when_fingerprint_differs | sourceChanged 为 true |
| AC-2.1 | mode-full | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestFullModeListsPublicNames | 列出 alpha 与 beta |
| AC-2.2 | mode-search-default | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestDefaultModeIsSearchAndListsTwoMetaTools | 仅两个元工具 |
| AC-2.3 | mode-tag | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestTagModeFiltersByReturnTags | 仅 crm 标签工具 |
| AC-2.4 | search-then-call | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestSearchToolsThenCallToolInvokesSource | 源 backend 收到源工具名 |
| AC-3.1 | search-filters-before-rank | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestSearchFiltersUnauthorizedBeforeRank | 搜索结果不含无权工具 |
| AC-3.2 | call-rechecks-authz | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestCallToolRechecksSourceAuthz | 再判权失败且源 backend 未调用 |
| AC-3.3 | call-rejects-unknown-name | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestCallToolRejectsNameNotInToolset | 错误为 mcp:tool_not_in_toolset |
| AC-4.1 | rank-select | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/toolset_rank_test.go::TestRankSelectExactName | select 精确命中 web_fetch |
| AC-4.2 | rank-required | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/toolset_rank_test.go::TestRankPlusRequiredFilters | 必含词过滤掉 web_search |
| AC-4.3 | rank-tiebreak | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/toolset_rank_test.go::TestRankStableTiebreak | 同分按 StableID 稳定排序 |
| AC-5.1 | registry-resolves-toolset | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestRegistryResolvesActiveToolset | BackendType 为 toolset |
| AC-5.2 | invoke-keeps-host-order | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestToolsetCallGoesThroughInvokeToolGuard | 拒绝守卫下源 backend 未调用 |
| AC-6.1 | admin-section-registered | REQ | T-6 | enterprise/apps/admin-console/src/lib/__tests__/admin-platform-sections.test.ts::accepts the platform slugs that share /admin/[section] | 平台分区含 mcp-toolsets |
| AC-6.2 | admin-nav-label | REQ | T-6 | enterprise/apps/admin-console/src/components/__tests__/nav-groups-messages.test.ts::has a label for every group and item in zh and en | 中文导航含工具集 |
| AC-7.1 | scale-search-two-tools | REQ | T-5 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestSearchModeListsTwoToolsWhenSourceExceeds200 | 201 源工具时列表不超过 2 |
| AC-7.2 | private-source-join | REQ | T-5 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestPrivateNetworkSourceCanJoinToolset | 私网源可加入并被调用 |
| AC-7.3 | token-log | REQ | T-5 | enterprise/apps/gateway/internal/mcphost/backend_toolset_test.go::TestFirstRoundSchemaTokensLogged | 日志给出 full 与 search 的 token 实测值 |
| AC-8.1 | schema-toolset-tables | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates mcp toolset tables in both dialects | 双方言均有两张工具集表且含 return_mode |

## 7. 测试命令

先写失败测试，确认红灯后再改生产代码。全量验收：

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... ./internal/authz/... -count=1 && go vet ./...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/app-admin-console test -- mcp-toolsets admin-platform-sections nav-groups-messages
pnpm -C enterprise --filter @agenticx/app-admin-console typecheck
```

分项：

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... -count=1 -run 'TestRank|TestFullMode|TestDefaultMode|TestTagMode|TestSearch|TestCallTool|TestPinned|TestRegistryResolves|TestToolsetCall|TestPrivateNetwork|TestFirstRound'
```

Go 测试使用内存 store 与假 backend，不连真实数据库。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... ./internal/authz/... -count=1 && go vet ./... && cd ../../.. && pnpm -C enterprise --filter @agenticx/db-schema test && pnpm -C enterprise --filter @agenticx/app-admin-console test -- mcp-toolsets admin-platform-sections nav-groups-messages`

## 8. 回滚方式

回退本子规划对应提交。停止注册 `BackendToolset` 且不再解析 `mcp_toolsets` 后，现有 MCP 服务行为回到升级前。表可保留。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/mcphost/**
enterprise/packages/db-schema/**
enterprise/apps/admin-console/src/lib/mcp-toolsets-store.ts
enterprise/apps/admin-console/src/lib/mcp-toolsets-shared.ts
enterprise/apps/admin-console/src/lib/db-stores/postgresql/mcp-toolsets-store.ts
enterprise/apps/admin-console/src/lib/db-stores/mysql/mcp-toolsets-store.ts
enterprise/apps/admin-console/src/lib/__tests__/mcp-toolsets-shared.test.ts
enterprise/apps/admin-console/src/lib/__tests__/admin-platform-sections.test.ts
enterprise/apps/admin-console/src/lib/admin-platform-sections.ts
enterprise/apps/admin-console/src/app/api/admin/mcp-toolsets/**
enterprise/apps/admin-console/src/app/admin/_sections/mcp-toolsets.tsx
enterprise/apps/admin-console/src/app/admin/[section]/page.tsx
enterprise/apps/admin-console/src/components/AppShell.tsx
enterprise/apps/admin-console/src/components/__tests__/nav-groups-messages.test.ts
enterprise/apps/admin-console/messages/zh.json
enterprise/apps/admin-console/messages/en.json
.cursor/plans/2026-12-30-agw-24-toolsets.plan.md
.cursor/plans/pending/2026-12-30-agw-24-toolsets.plan.md
```

- 不得碰的文件或函数：`host.go` 的 `invokeTool` 函数体顺序；echo/openapi/connector/remote-mcp/catalog 的既有工具语义；`internal/relay/**`；`internal/authz/**` 判定实现；`desktop/**`；`enterprise/apps/web-portal/**`；`agenticx/runtime/tool_search.py`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 主规划 FR-4 把向量检索写成可选项；本期按任务边界整段不做，关键词排序是唯一检索路径。
- `invokeTool` 实际顺序是访问规则 → 配额 → 链预算 → 策略 → 凭据 → 后端 → 审计；任务说明里的「配额→访问规则」与代码不一致，实施以 `host.go` 现状为准。
- 工具集调用会对外层工具集与内层源服务各走一遍 `invokeTool`，配额按两次工具调用计数。
- `enterprise/scripts/db-portability/table-manifest.ts` 未收录 `mcp_server_versions`，本期不把新表补进该清单。
- 管理台 MCP 托管页仍保留历史产品称呼；本期只加工具集页，不改旧页文案。
