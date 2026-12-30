# AGW-33 目录对 Agent 开放：只读目录 MCP 与查询接口

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw30-33-registry`，提交 `414f223ab`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

网关提供只读目录：调用者只能发现自己有权看到的 Agent、工具和技能；MCP 工具、内部查询接口与 CLI 走同一套过滤后的查询结果，看不到的资产不能从搜索、详情或错误信息推断存在。

## 2. 根因与证据

对应主规划 AGW-33。AGW-30 已落地 `enterprise_agents` 检索与可见范围，但网关没有面向 Agent 的只读目录入口。MCP 托管已有 builtin backend 机制，适合挂目录服务。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 内置 MCP 目前只有 `demo`，`builtinServer` 对其它名字返回 false | `enterprise/apps/gateway/internal/mcphost/host.go` `builtinServer` | 331 至 344 |
| backend 注册：echo/openapi 始终注册；connector/remote-mcp 在有数据库时注册 | `host.go` `NewHost` | 40 至 67 |
| `Backend` 接口是 `ListTools` + `CallTool`，`CallTool` 不接收 Identity | `internal/mcphost/types.go` `Backend` | 52 至 57 |
| `invokeTool` 持有 Identity，但调用 backend 时未写入 context | `host.go` `invokeTool` | 169 至 221 |
| 可见范围键由 `EntitlementChecker.assignmentKeys` 计算，含全员、本人、邮箱、部门链、用户组 | `internal/mcphost/entitlement.go` `assignmentKeys` | 213 至 236 |
| MCP 工具可见性走 `EffectiveScopes` 与 `CanListTools` | `host.go` `ListRegistry`、`EffectiveScopes` | 83 至 127 |
| 内部接口用 `gatewayInternalAuthorized` 校验 Bearer 内部令牌 | `internal/server/channel_handlers.go` `gatewayInternalAuthorized` | 271 至 282 |
| 内部路由集中在 `Router` | `internal/server/server.go` `Router` | 771 至 784 |
| CLI 子命令懒导入，例如 ma | `agenticx/cli/main.py` 注册 ma | 516 至 521 |
| AGW-30 已提供 `searchAgentsVisibleToKeys` 与 endpoints 表，网关本期直接查库，不改 iam-core | `enterprise/packages/iam-core/src/repos/agent-directory.ts` | 全文 |
| Agent 员工可见条件：`status=active` 且 `lifecycle=published` 且 assignment_keys 相交 | `repos/agents.ts` `listAgentsVisibleToKeys`、`isVisibleToEmployees` | 以符号为准 |

## 3. In scope / Out of scope

### In scope

- 新增 builtin MCP 服务名 `catalog`，`backend_type=catalog`，四个只读工具：`search_agents`、`search_tools`、`search_skills`、`get_detail`。
- 查询实现放在 `internal/mcphost/directory.go`，MCP backend 与内部 HTTP 接口共用。
- `invokeTool` 把 Identity 放入 context，catalog backend 读取后过滤。
- `GET /internal/directory/search` 与 `GET /internal/directory/detail`，内部令牌守卫。
- CLI：`agx directory search` 与 `agx directory get`，懒导入；缺配置时中文报错，不打印内部路径或环境变量名。
- 测试覆盖三处入口对不可见资产不泄露存在性。

### Out of scope

- A2A 实际调用、MCP 工具真正执行（目录只发现）。
- 向量检索。
- 修改 AGW-30 的 schema 或管理台页面。
- `agenticx/studio/server.py`、`desktop/`。
- 把 catalog 写入 `mcp_servers` 表；它与 `demo` 一样是进程内 builtin。

## 4. 契约引用

实现 C-03：默认拒绝，目录结果是调用者可见集合的子集。C-06：继续读 `enterprise_agents`、`mcp_servers`、`mcp_tools`、`enterprise_skills` 与能力包分配表，不新建目录主表。不实现 A2A 调用。

### 关键决策与不变量

- 挂载形态：与 `demo` 相同的 builtin `ServerRecord`，不是 `mcp_servers` 行。`builtinServer("catalog")` 返回 `{Name:"catalog", DisplayName:"目录", Transport:"streamable-http", BackendType:"catalog", Status:"active", Builtin:true}`。`ListRegistry` 在调用者具备 `mcp:*` 或 `mcp:catalog:*` 或 `mcp:catalog:tools` 时附带该服务。
- `NewHost` 始终注册 `BackendCatalog`（常量 `catalog`）。无数据库时查询返回空列表，不报内部错误给调用方。
- 工具名固定：`search_agents`、`search_tools`、`search_skills`、`get_detail`。参数：`query` 字符串（可空）；`get_detail` 另需 `kind`（`agent`/`tool`/`skill`）与 `id`。
- 过滤：
  - Agent：`tenant_id` 匹配，`status=active`，`lifecycle=published`，`assignment_keys` 与调用者分配键相交。draft/recalled/disabled 不可见。
  - Tool：所属 MCP 服务对调用者 `EffectiveScopes` 允许列出工具；工具 `enabled=true`。关键词匹配 `tool_name` 与 `description`。
  - Skill：`enterprise_skills.status=active` 且 `shelf_status=published`，并且存在 active 能力包成员 `skill:<id>`，该包 assignment_key 与调用者键相交。
- `get_detail` 对不存在与不可见返回同一错误文本 `not found`，HTTP 内部接口对不可见返回 404 且 body 不含名称。
- MCP 与内部接口调用同一个 `Directory.Search` / `Directory.Detail`。
- 内部接口查询参数：`tenant_id`、`user_id`、`user_email`、`department_id`、`kind`（`agents`/`tools`/`skills`）、`q`；detail 用 `kind`+`id`。缺 `tenant_id` 或 `user_id` 返回 400。
- CLI 读取 `~/.agenticx/config.yaml` 的 `enterprise_directory.base_url`、`enterprise_directory.token`、`enterprise_directory.tenant_id`、`enterprise_directory.user_id`。缺任一项时退出码 2，stderr 打印「未配置企业目录查询，无法继续」。不在用户可见输出中写配置键以外的内部路径；错误句本身不含路径。
- 目录响应不含 `system_prompt`、内部 URL 凭据、未发布名片 pending 字段。

## 5. 改动清单

### T-1 共用查询实现与 catalog backend

- 位置：新建 `enterprise/apps/gateway/internal/mcphost/directory.go`、`backend_catalog.go`、`identity_context.go`；改 `backend.go` 增加 `BackendCatalog = "catalog"` 与 `NewBackend` 分支；`host.go` 的 `NewHost` 注册 catalog backend，`builtinServer` 识别 `catalog`，`ListRegistry` 附带 catalog，`invokeTool` 在 `backend.CallTool` 前 `ctx = WithIdentity(ctx, identity)`。
- 改之前：无 catalog；CallTool 拿不到 Identity。
- 改之后：`Directory` 持有 `*database.Handle` 与 `*EntitlementChecker`。测试注入 `directoryStore` 接口，假存储即可。`Search(ctx, identity, kind, query)` 先算 keys 再过滤。`Detail` 找不到或不可见返回 `errDirectoryNotFound`。

### T-2 内部查询路由

- 位置：新建 `internal/server/directory_handlers.go`；`server.go` `Router` 在 `/internal/perf` 之后注册 `GET /internal/directory/search` 与 `GET /internal/directory/detail`。
- 改之前：无目录内部路由。
- 改之后：先 `gatewayInternalAuthorized`，再组 Identity，调用 `s.mcpHost` 上的 Directory；若 mcpHost 为 nil 则现场 `NewHost` 所用同一查询对象。为避免 Hosting 关闭时无 Host，Server 增加 `directory *mcphost.Directory`，在 `New`/`initMCPHost` 旁初始化：有 database 就创建 Directory。handler 只调 Directory，不复制过滤逻辑。

### T-3 CLI 查询命令

- 位置：新建 `agenticx/cli/directory_commands.py`；`main.py` 在 ma 注册块之后增加懒导入 `directory_app`。新建 `tests/test_cli_directory.py`。
- 改之前：无 directory 命令。
- 改之后：`agx directory search --kind agents --query 合同` 调用内部 search；`agx directory get --kind agent --id <id>` 调用 detail。核心函数 `query_directory(...)` 供测试直接调用。不修改 `agenticx/studio/server.py`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 调用者通过 catalog MCP 搜索，THEN 只返回其可见的 Agent、工具或技能。
  - AC-1.1 [mcp-search-hides-invisible]：`enterprise/apps/gateway/internal/mcphost/directory_test.go::TestSearchAgentsHidesInvisible`，假存储含可见与不可见 Agent，搜索结果只有可见 id。
  - AC-1.2 [mcp-tools-listed]：同文件 `TestCatalogBackendListsFourTools`，`ListTools` 返回四个固定工具名。
- **FR-2**：WHEN 调用者对不可见或未知 id 调用 get_detail，THEN 错误与不存在相同，响应不含该资产名称。
  - AC-2.1 [mcp-detail-not-found]：`directory_test.go::TestDetailInvisibleLooksMissing`，不可见 Agent 的 Detail 错误为 `not found` 且文本不含其 display name。
- **FR-3**：WHEN 内部查询接口携带内部令牌，THEN 返回与 Directory.Search 相同的过滤结果；无令牌返回 401。
  - AC-3.1 [internal-search-same]：`enterprise/apps/gateway/internal/server/directory_handlers_test.go::TestInternalDirectorySearchUsesSharedFilter`，同一假数据下 HTTP 结果 id 集合等于 Directory.Search。
  - AC-3.2 [internal-unauthorized]：同文件 `TestInternalDirectoryRequiresToken`，无 Authorization 时 401。
  - AC-3.3 [internal-detail-hides]：同文件 `TestInternalDirectoryDetailHidesInvisible`，不可见 id 返回 404 且 body 不含名称。
- **FR-4**：WHEN CLI 核心查询函数拿到过滤后的结果，THEN 不把不可见资产写入输出；缺配置时报错且退出。
  - AC-4.1 [cli-hides-invisible]：`tests/test_cli_directory.py::test_query_directory_omits_invisible_ids`，mock HTTP 返回不含不可见 id 的列表，函数输出不含该 id。
  - AC-4.2 [cli-missing-config]：同文件 `test_query_directory_errors_when_unconfigured`，配置缺失时抛出含「未配置企业目录查询」的错误。
- **FR-5**：WHEN 目录返回发现结果，THEN 不提供直接调用 Agent 或工具的执行入口。
  - AC-5.1 [catalog-readonly]：`directory_test.go::TestCatalogRejectsUnknownWriteTool`，调用 `execute_action` 返回 unknown tool 且 `IsError` 为真。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | mcp-search-hides-invisible | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/directory_test.go::TestSearchAgentsHidesInvisible | 搜索结果不含不可见 Agent |
| AC-1.2 | mcp-tools-listed | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/directory_test.go::TestCatalogBackendListsFourTools | 四个目录工具均列出 |
| AC-2.1 | mcp-detail-not-found | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/directory_test.go::TestDetailInvisibleLooksMissing | 不可见详情表现为 not found |
| AC-3.1 | internal-search-same | REQ | T-2 | enterprise/apps/gateway/internal/server/directory_handlers_test.go::TestInternalDirectorySearchUsesSharedFilter | HTTP 与 Search 的 id 集合一致 |
| AC-3.2 | internal-unauthorized | REQ | T-2 | enterprise/apps/gateway/internal/server/directory_handlers_test.go::TestInternalDirectoryRequiresToken | 无内部令牌返回 401 |
| AC-3.3 | internal-detail-hides | REQ | T-2 | enterprise/apps/gateway/internal/server/directory_handlers_test.go::TestInternalDirectoryDetailHidesInvisible | 404 且不含资产名称 |
| AC-4.1 | cli-hides-invisible | REQ | T-3 | tests/test_cli_directory.py::test_query_directory_omits_invisible_ids | CLI 输出不含不可见 id |
| AC-4.2 | cli-missing-config | REQ | T-3 | tests/test_cli_directory.py::test_query_directory_errors_when_unconfigured | 缺配置时报未配置企业目录查询 |
| AC-5.1 | catalog-readonly | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/directory_test.go::TestCatalogRejectsUnknownWriteTool | 非目录工具被拒绝 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./...
python -m pytest -o addopts="" tests/test_cli_directory.py -q
```

Go 测试使用假存储，不连真实数据库。CLI 测试 mock HTTP。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 -run 'TestSearchAgentsHidesInvisible|TestCatalogBackendListsFourTools|TestDetailInvisibleLooksMissing|TestCatalogRejectsUnknownWriteTool|TestInternalDirectory' && python -m pytest -o addopts="" tests/test_cli_directory.py -q`

## 8. 回滚方式

回退本子规划对应提交。不注册 catalog builtin 即回到仅 demo 内置服务。内部路由删除后 CLI 会因请求失败退出。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/directory_handlers.go
enterprise/apps/gateway/internal/server/directory_handlers_test.go
agenticx/cli/main.py
agenticx/cli/directory_commands.py
tests/test_cli_directory.py
.cursor/plans/2026-12-30-agw-33-directory-open.plan.md
.cursor/plans/pending/2026-12-30-agw-33-directory-open.plan.md
```

- 不得碰：`enterprise/packages/db-schema/**`、`iam-core`、`admin-console`、`agenticx/studio/server.py`、`desktop/`、既有 `demo` echo 工具语义。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- MCP `Identity` 仍无 Agent 链字段；目录过滤本期按业务用户分配键，不按执行 Agent。
- `GATEWAY_MCP_HOSTING` 关闭时 `/mcp/catalog/*` 不注册；内部 `/internal/directory/*` 仍可用。
