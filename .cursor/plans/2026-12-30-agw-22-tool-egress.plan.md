# AGW-22 托管 Agent 的工具出口收口

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw22-tool-egress`，提交 `d5ddf23de`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

托管会话的 MCP 工具调用只经网关入口转发；MCP 身份带上已验证的 K-1 字段；工具凭据由网关按会话与目标解析并注入，运行时进程不再持有工具凭据明文。

## 2. 根因与证据

对应主规划 AGW-22，依据 E-06、E-07，契约 C-01（K-1）、C-04（K-4）。主规划原文：

- **E-06** `GW/server/mcp_handlers.go` 的 `toMCPIdentity` 与 `GW/mcphost/types.go` 的 `Identity` 没有 Agent、会话、业务用户字段。MCP 调用无法按 Agent 判权或审计。
- **E-07** `MA/mcp_session.py` 约 175 行，托管会话在运行时进程内直连 MCP 地址，并把凭据拼成 `Authorization`。模型调用则由 `MA/gateway_llm.py` 走网关。工具出口绕过了网关的策略、配额和审计。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| MCP Identity 只有租户、用户、部门、scope、PAT | `enterprise/apps/gateway/internal/mcphost/types.go` `Identity` | 66 至 75 |
| `toMCPIdentity` 不拷贝 Billing/Execution/Session/Trace | `enterprise/apps/gateway/internal/server/mcp_handlers.go` `toMCPIdentity` | 119 至 130 |
| MCP 入口走 `identityFromRequest`，未调用 `applyConsumerAttribution` | 同文件 `serveMCP`、`handleMCPRegistry` | 34 至 43、85 至 117 |
| Agent 令牌已把 K-1 写入 `requestIdentity`；`/mcp/` 要求受众 `agx-gateway-tool` | `internal/server/agent_token.go` `identityFromAgentToken`、`audienceForPath` | 107 至 151 |
| 服务 PAT 可经 `applyConsumerAttribution` 反查会话；Agent 令牌路径直接返回 | `internal/server/consumer_identity.go` `applyConsumerAttribution` | 449 至 489 |
| `invokeTool` 顺序为配额 → 策略 → connector 策略 → backend；CallTool 前已 `WithIdentity` | `internal/mcphost/host.go` `invokeTool` | 182 至 245 |
| 配额 MCP 检查未填 `AgentID`；`appliedAgentRule` 读 `ctx.AgentID` | `host.go` 188 至 193；`internal/quota/tracker.go` `appliedAgentRule` | 658 至 667 |
| 审计事件已有 `AgentID`、`ExecutionAgentID`、`BusinessUserID`、`SessionID`、`TraceID`，MCP 写入未填 | `internal/audit/writer.go` `Event`；`host.go` `writeToolAudit` | Event 63 至 69；writeToolAudit 258 至 315 |
| 策略 `EvalContext` 无 Agent 字段 | `enterprise/packages/policy-engine/types.go` `EvalContext` | 63 至 72 |
| AGW-33 已用 `identity_context.go` 把 Identity 放入 context | `internal/mcphost/identity_context.go` `WithIdentity`、`IdentityFrom` | 全文 |
| `tools/list` 调 `listTools` 时未把 Identity 放入 context | `host.go` `listTools`；`protocol.go` `dispatchRPCMethod` | listTools 165 至 171；protocol 125 至 145 |
| 远程 MCP 上游凭据来自连接器 Reveal 或内部 runner token | `internal/mcphost/backend_remote_mcp.go` `resolve`、`doRPC` | 146 至 206、626 至 627 |
| 托管会话 `SessionMcpPool.open` 直连 `server.url` 并注入 vault Bearer | `agenticx/managed/mcp_session.py` `SessionMcpPool.open` | 160 至 178 |
| vault 按 URL 匹配 `static_bearer`/`mcp_oauth` | `agenticx/managed/credentials.py` `CredentialBundle.mcp_credential_for` | 71 至 81 |
| 企业 vault 解密接口：`POST /api/internal/ma/vault-resolve`，鉴权 `MA_INTERNAL_TOKEN`，入参 `tenant_id`/`session_id`/`vault_ids` | `enterprise/apps/admin-console/src/app/api/internal/ma/vault-resolve/route.ts`；`credentials.py` `EnterpriseVaultProvider.resolve` | route 18 至 68；credentials 377 至 407 |
| 网关当前没有调用该 vault 接口的客户端 | 网关源码检索无 `vault-resolve` | 无 |
| 会话表有 `vault_ids` | `enterprise/packages/db-schema/src/schema/ma-sessions.ts` | 20 |
| 凭据扩展每回合 resolve vault 后把 bundle 交给 pool | `agenticx/managed/credential_extension.py` `before_turn` | 151 至 171 |
| 工具审批在运行时 `ManagedPermissionHook.before_tool_call`，发生在 `ManagedMcpResolver.resolve` 之前 | `agenticx/managed/permissions.py` `ManagedPermissionHook.before_tool_call` | 294 至 318 |
| `environment_variable` 替换走 `SessionEgressPolicy.substitute_arguments` 与 `command_env` | `mcp_session.py` `call`；`egress_policy.py` | call 257；egress 71 至 80 |
| 运行时网关地址为 `MA_RUNTIME_GATEWAY_URL`（必须以 `/v1` 结尾）；换发根地址去掉 `/v1` | `enterprise/apps/agent-runtime/ma_agent_runtime/config.py`；`gateway_llm.py` `gateway_root` | config 260 至 263；gateway_llm 45 至 49 |
| 注册表 `RegistryEntry` 不含上游 URL；remote-mcp 的 URL 在 `backend_config.url`，openapi 在 `base_url` | `host.go` `registryEntryFromRecord`；`backend_remote_mcp.go` `remoteConfig`；`backend_openapi.go` `CallTool` | registry 143 至 155；remote 97；openapi 125 至 128 |
| `/v1/mcp/{server_id}/*` 是另一条代理，本期不改 | `internal/server/mcp_proxy_handlers.go` | 28 |

## 3. In scope / Out of scope

### In scope

- `mcphost.Identity` 增加 K-1 业务字段；`toMCPIdentity` 从已验证 `requestIdentity` 拷贝；MCP 入口对非 Agent 令牌走现有 `applyConsumerAttribution`。
- 配额 `RequestContext.AgentID`、审计 `AgentID`/`ExecutionAgentID`/`BusinessUserID`/`SessionID`/`TraceID` 带上计费与执行 Agent。策略继续用现有 `EvalContext`（无 Agent 字段，不改 policy-engine）；UserID 在有 `BusinessUserID` 时改用业务用户。
- `GET /mcp/registry` 为每条已登记服务增加 `upstream_url`（无上游则为空串）。
- 网关按会话 `vault_ids` 调用现有 `POST {admin}/api/internal/ma/vault-resolve`，匹配上游 URL 后在转发时注入 Bearer；解析失败明确失败。
- 运行时 `SessionMcpPool` 在 `observe`/`enforce` 下改连网关 MCP 入口；`enforce` 禁止直连且不回退。
- 环境开关与测试。`environment_variable` 替换规则保持现状。

### Out of scope

- 命令行子进程外连、桌面 stdio MCP。
- 改 `host.go` `invokeTool` 的配额 → 策略 → 审计顺序。
- 改 `admin-console` vault-resolve 实现、schema、管理台页面。
- `/v1/mcp/{server_id}/*` 代理路径、AGW-21 访问规则、AGW-23 协议版本、AGW-24 工具集。
- 用户委托 OAuth（AGW-26）。
- `desktop/`、`agenticx/studio/server.py`。
- 把 policy-engine 增加 Agent 字段。

## 4. 契约引用

实现 C-01。字段原样：`tenant_id`、`auth_subject`、`user_id`、`billing_agent_id`、`executing_agent_id`、`agent_chain`（最多 5 级）、`session_id`、`thread_id`、`trace_id`、`token_id`。只能来自已验证令牌或服务端反查，不接受客户端自报。凭证主体、业务用户、计费 Agent、执行 Agent 四者分开。

实现 C-04。开关取值 `off | observe | enforce`。`off` 与升级前行为一致；`observe` 只记录本应拒绝；`enforce` 生效。

实现 C-06。继续读 `mcp_servers` 与 `ma_sessions.vault_ids`，不新建 MCP 主表。

### 4.1 运行时到网关的连接形态

- 网关 MCP 入口保持现有路径：`GET /mcp/registry`、`POST /mcp/{server}/streamable-http`、`GET /mcp/{server}/sse`、`POST /mcp/{server}/messages`。
- 运行时网关根地址：`gateway_root(MA_RUNTIME_GATEWAY_URL)`，即去掉末尾 `/v1`。连接 URL 为 `{root}/mcp/{registered_name}/streamable-http`。清单 `transport=sse` 时用 `{root}/mcp/{registered_name}/sse`。
- 运行时 `Authorization` 只带工具受众 Agent 令牌（`aud=agx-gateway-tool`）。换发复用 `POST {root}/internal/agent-token`，请求体 `audience` 为 `tool`。换发关闭（HTTP 404 或正文含 `agent_token_disabled`）时改用服务 PAT `MA_RUNTIME_GATEWAY_TOKEN` 连接网关，仍不把工具凭据放进 MCP 客户端。换发已开启但失败：抛错，不直连。
- 关联头继续发送 `X-AgenticX-Session-Id`、`X-Agenticx-Agent-Id`、`X-AgenticX-Trace-Id`，但 Agent 令牌路径的归因只取令牌（AGW-20 已实现）。
- 清单原始 URL 与已登记服务的对应：运行时用同一 Bearer `GET {root}/mcp/registry`，读取 `data.servers[]`。匹配规则：将清单 URL 与条目 `upstream_url` 各自规范化后相等。规范化：去首尾空白、scheme 与 host 小写、去掉 path 末尾 `/`、去掉默认端口（http:80、https:443）、保留 query。`upstream_url` 取值：`backend_type=remote-mcp` 用 `backend_config.url`；`backend_type=openapi` 用 `backend_config.base_url`；其它类型为空串，不能靠 URL 匹配。多条命中时取 `name` 字典序最小的一条。零条命中视为未登记。

### 4.2 凭据注入发生在哪一层

- 注入只发生在网关转发上游时，不发生在运行时 MCP 客户端。
- 网关读取已验证身份的 `session_id`。无 `session_id`：不走 vault，保持各 backend 现有凭据路径（连接器 Reveal、runner 内部 token、openapi 现状）。
- 有 `session_id`：查询 `ma_sessions.vault_ids`（`id` 与 `tenant_id` 同时匹配）。`vault_ids` 为空：不走 vault。
- `vault_ids` 非空：网关 `POST {GATEWAY_MA_VAULT_URL}/api/internal/ma/vault-resolve`，头 `Authorization: Bearer {GATEWAY_MA_INTERNAL_TOKEN}`，体 `{"tenant_id","session_id","vault_ids"}`。`GATEWAY_MA_VAULT_URL` 缺省空；空且需要解析时视为凭据不可用。`GATEWAY_MA_INTERNAL_TOKEN` 与运行时 `MA_INTERNAL_TOKEN` 同值，由部署注入网关进程。
- 响应 `credentials[]` 中取 `type` 为 `static_bearer` 或 `mcp_oauth` 且规范化 `mcp_server_url` 等于该服务 `upstream_url` 的第一条（与运行时 `mcp_credential_for` 同序：响应数组顺序即 vault 顺序）。`static_bearer` 用 `token`，`mcp_oauth` 用 `access_token`。
- 命中后：remote-mcp 的 `doRPC`/`notifyInitialized` 把上游 `Authorization` 设为该 Bearer，覆盖连接器 token。openapi 出站请求同样注入。echo/catalog 无上游，忽略 vault。
- 未命中匹配凭据：不注入 vault Bearer，backend 继续用自己的现有凭据。这与当前运行时「无匹配则 headers 为空」一致。
- vault HTTP 非 200、超时、会话不存在或已终止：返回错误 `mcp:credential_unavailable`，不改连清单原始 URL。
- 运行时在 `observe`/`enforce` 且已改连网关时：MCP 客户端 headers 不含 vault 工具密钥。`CredentialBrokerExtension` 在把 bundle 交给 `SessionMcpPool` 之前，将 `static_bearer` 与 `mcp_oauth` 的 `secret` 置空；`environment_variable` 与 host 型 `bearer` 保留，供命令环境与非 MCP 出站使用。`off` 模式保持现状，pool 仍按 URL 取 secret 并直连。

### 4.3 环境开关与回退语义

两个进程各读一个变量，取值必须同为 `off`、`observe` 或 `enforce`（大小写不敏感）。未设置时：

- 网关 `GATEWAY_MCP_TOOL_EGRESS` 缺省 `observe`。
- 运行时 `MA_RUNTIME_MCP_TOOL_EGRESS` 缺省 `observe`。
- 新环境部署把二者设为 `enforce`。存量升级保持缺省 `observe`。

非法值按 `observe` 处理并打一条警告日志。

| 模式 | 运行时连接 | 未登记清单 URL | 网关停止或 MCP 入口失败 | 工具凭据所在进程 |
| --- | --- | --- | --- | --- |
| `off` | 清单原始 URL | 允许直连 | 与升级前相同（直连不依赖网关 MCP） | 运行时 |
| `observe` | 已登记则连网关；未登记则直连并打日志 `mcp direct egress observed` | 允许直连 | 已改连网关的调用失败，不回退直连 | 已改连网关：仅网关；仍直连的观察路径：运行时 |
| `enforce` | 只连网关 | 拒绝，事件类型 `mcp_unregistered`，不发起直连 | 工具调用失败，不回退直连 | 仅网关 |

`enforce` 下直连被禁：`SessionMcpPool.open` 不得对清单原始 URL 调用 `client_factory`。`call` 失败只返回错误字符串，不再次用原始 URL 建连。

网关侧 `GATEWAY_MCP_TOOL_EGRESS=enforce` 时：若请求身份没有已验证的 `session_id` 且调用的是非 builtin 服务，不在本期额外拒绝（门户与 PAT 调试仍走现有 MCP 入口）。本期强制点在托管运行时出口。

### 4.4 审批接线点

审批仍在运行时：`ManagedPermissionHook.before_tool_call` 对 MCP 工具调用 `evaluate_mcp`，拒绝或待确认时不会进入 `ManagedMcpResolver.resolve` → `SessionMcpPool.call`。切换连接目标后该钩子仍包在工具执行之外，因此审批仍发生在网关转发之前。本期不把审批搬到网关。

### 4.5 身份字段映射

`mcphost.Identity` 在现有字段之后增加：

- `AuthSubject` ← `requestIdentity.AuthSubject`，空则 `requestIdentity.UserID`
- `BusinessUserID` ← `requestIdentity.BusinessUserID`
- `BillingAgentID` ← `requestIdentity.BillingAgentID`
- `ExecutingAgentID` ← `requestIdentity.ExecutionAgentID`
- `AgentChain` ← `requestIdentity.AgentChain` 的副本
- `SessionID` ← `requestIdentity.SessionID`
- `ThreadID` ← `requestIdentity.ThreadID`
- `TraceID` ← `requestIdentity.TraceID`
- `TokenID` ← `requestIdentity.TokenID`

`Identity.UserID` 保持 `requestIdentity.UserID`（凭证主体），避免改 entitlement 现有按 `identity.UserID` 取分配键的口径。审计 `UserID` 仍写凭证主体；`BusinessUserID` 写业务用户。

`serveMCP` 与 `handleMCPRegistry` 在 `identityFromRequest` 成功后调用 `applyConsumerAttribution`。Agent 令牌路径该函数直接返回。失败时按现有 `writeConsumerAttributionError` 映射 403/503。

`invokeTool` 配额上下文增加 `AgentID: identity.BillingAgentID`。不改检查顺序。

`writeToolAudit` 增加：`AgentID=BillingAgentID`，`ExecutionAgentID=ExecutingAgentID`，`BusinessUserID=BusinessUserID`，`SessionID=SessionID`，`TraceID=TraceID`。

策略 `EvalContext.UserID`：`BusinessUserID` 非空则用它，否则用 `identity.UserID`。不改 policy-engine。

`listTools` 增加 identity 参数，调用 `backend.ListTools(WithIdentity(ctx, identity), rec)`，使发现阶段也能按会话注入凭据。

禁止第二套 context key。catalog 继续 `IdentityFrom`。

### 关键决策与不变量

- 不把 vault 明文返回给运行时 MCP 客户端。
- 拿不到凭据（vault 调用失败）时失败，不直连。
- 不修改 `invokeTool` 内配额、策略、审计的先后。
- `environment_variable` 的 `substitute_arguments` 与 `command_env` 规则不变。
- 现有 `tests/managed/test_mcp_session.py` 在未传入网关参数时保持直连与 Bearer 注入断言，对应 `off`。

## 5. 改动清单

### T-1 MCP 身份补齐与 registry 上游地址

- 位置：`types.go` `Identity`（66 至 75 行）；`mcp_handlers.go` `toMCPIdentity`（119 至 130 行）、`serveMCP`、`handleMCPRegistry`；`host.go` `registryEntryFromRecord`（143 至 155 行）、`ListRegistry`；`writeToolAudit`；`invokeTool` 配额块只增加字段。
- 改之前：Identity 无 Agent/会话字段；registry 无 `upstream_url`；MCP 审计无 Agent。
- 改之后：按 4.5 填字段。`RegistryEntry` 增加 `UpstreamURL string json:"upstream_url"`。`upstreamURLOf(rec)`：remote-mcp 读 `url`，openapi 读 `base_url`，否则 `""`。`serveMCP` 在认证后 `applyConsumerAttribution`。

### T-2 网关 vault 解析与转发注入

- 位置：新建 `internal/mcphost/vault_resolve.go`、`tool_egress.go`；`backend_remote_mcp.go` `doRPC`/`notifyInitialized` 在设置 Authorization 前读取 context 中的注入 token；`backend_openapi.go` 出站同样读取；`host.go` `listTools` 传入 identity；`NewHost` 装配 resolver。`internal/server/server.go` 仅在 `initMCPHost` 把 vault URL/token 传入 Host，不改聊天路径。
- 改之前：网关不调 vault-resolve；remote-mcp 只用连接器或内部 token。
- 改之后：`VaultResolver.ResolveBearer(ctx, tenantID, sessionID, upstreamURL) (bearer string, err error)`。测试注入假 HTTP。匹配规则见 4.2。context key 使用独立类型存放注入 Bearer，与 Identity key 分开。无 session 或无匹配时返回空串且 err 为 nil。

### T-3 运行时改连网关并剥离工具凭据

- 位置：`agenticx/managed/mcp_session.py` `SessionMcpPool.__init__`/`open`/`call`；`credential_extension.py` `before_turn` 与 `install_credential_broker`；`gateway_llm.py` 增加 `audience=tool` 的换发缓存键；`agent-runtime` `config.py` 增加 `mcp_tool_egress`；`app.py` 把开关、gateway URL、token、session 上下文传入 broker。
- 改之前：`open` 使用 `server.url` 与 vault Bearer。
- 改之后：`SessionMcpPool` 增加可选参数 `egress_mode`（缺省 `off`）、`gateway_root`、`gateway_bearer`、`session_headers`。`off`：现逻辑。`observe`/`enforce`：先拉 registry 匹配 `upstream_url`；命中则 `MCPServerConfig.url` 为网关入口，headers 为网关 Bearer 加关联头，不含 vault secret。未命中：`observe` 走旧直连并 `logger.warning("mcp direct egress observed: %s", server.url)`；`enforce` 追加 `_mcp_error(..., "mcp_unregistered", ...)` 且不建连。网关连接失败：记 `mcp_connection_failed`，不改用 `server.url`。
- `GatewayLLMFactory` 增加 `tool_bearer_for(context)`，换发 `audience` 为 `tool`，缓存键后缀 `|tool`。disabled 时返回服务 PAT。
- 测试文件：网关 `internal/mcphost/identity_k1_test.go`、`vault_resolve_test.go`、`tool_egress_test.go`、`internal/server/mcp_identity_test.go`；Python `tests/managed/test_mcp_tool_egress.py` 与 `enterprise/apps/agent-runtime/tests/test_config.py`。

## 6. FR / NFR / AC

- **FR-1**：WHEN MCP 请求携带已验证 Agent 令牌，THEN `toMCPIdentity` 填入业务用户、计费 Agent、执行 Agent、`agent_chain`、session、trace，且这些值来自令牌而非请求头自报。
  - AC-1.1 [mcp-identity-from-token]：`enterprise/apps/gateway/internal/server/mcp_identity_test.go::TestMCPIdentityCopiesK1FromAgentToken`，构造带 K-1 声明的 `requestIdentity`（`AuthViaAgentToken=true`），断言 `toMCPIdentity` 各字段相等，且请求头里不同的 Session 值不会覆盖令牌值（令牌路径 Session 已在 `identityFromAgentToken` 写回）。
  - AC-1.2 [mcp-audit-carries-agents]：`enterprise/apps/gateway/internal/mcphost/identity_k1_test.go::TestWriteToolAuditIncludesBillingAndExecutingAgent`，假 audit writer 收到 `AgentID` 与 `ExecutionAgentID`。
  - AC-1.3 [mcp-quota-carries-billing-agent]：同文件 `TestInvokeToolQuotaContextIncludesBillingAgent`，假 quota 在 `CheckMCPToolCall` 看到 `AgentID` 等于计费 Agent。
- **FR-2**：WHEN 托管会话在 `observe` 或 `enforce` 下打开已登记 MCP，THEN 客户端 URL 为网关入口，headers 不含 vault 工具密钥。
  - AC-2.1 [runtime-connects-gateway]：`tests/managed/test_mcp_tool_egress.py::test_pool_enforce_connects_gateway_without_tool_secret`，假 registry 返回匹配 `upstream_url`，断言 factory 收到的 url 以 `/mcp/` 开头且 headers 的 Authorization 为网关令牌，字符串中不含 vault secret。
  - AC-2.2 [gateway-injects-vault-bearer]：`enterprise/apps/gateway/internal/mcphost/vault_resolve_test.go::TestResolveBearerMatchesNormalizedURL`，假 vault 返回两条凭据，断言取第一条匹配 URL 的 token。
  - AC-2.3 [vault-failure-no-direct]：`tests/managed/test_mcp_tool_egress.py::test_enforce_gateway_down_does_not_dial_manifest_url`，factory 若收到清单原始 URL 则失败；网关 URL 连接抛错后断言未用原始 URL 建连。
- **FR-3**：WHEN 清单 URL 未对应任何已登记 `upstream_url`，THEN `enforce` 拒绝且不直连；`observe` 记录日志并允许直连。
  - AC-3.1 [enforce-unregistered]：`tests/managed/test_mcp_tool_egress.py::test_enforce_rejects_unregistered_url`，registry 无匹配，断言事件 `mcp_unregistered` 且 factory 调用次数为 0。
  - AC-3.2 [observe-unregistered]：同文件 `test_observe_logs_unregistered_direct_connect`，断言 factory 收到原始 URL 且日志含 `mcp direct egress observed`。
  - AC-3.3 [default-observe]：`enterprise/apps/agent-runtime/tests/test_config.py::test_mcp_tool_egress_defaults_to_observe`，环境未设该变量时 `Settings.mcp_tool_egress == "observe"`。
  - AC-3.4 [gateway-mode-default]：`enterprise/apps/gateway/internal/mcphost/tool_egress_test.go::TestToolEgressModeDefaultObserve`，未设置环境变量时模式为 `observe`。
- **FR-4**：WHEN MCP 工具需要审批，THEN 仍由运行时 `ManagedPermissionHook.before_tool_call` 在 `SessionMcpPool.call` 之前处理。
  - AC-4.1 [approval-before-pool-call]：`tests/managed/test_mcp_tool_egress.py::test_permission_hook_still_wraps_mcp_before_pool`，源码断言 `permissions.py` 仍在 `evaluate_mcp` 之后才可能进入 resolver；并用假 hook 在 deny 时断言 pool.call 次数为 0。
- **FR-5**：WHEN 凭据类型为 `environment_variable`，THEN 参数替换与命令环境规则与现在一致。
  - AC-5.1 [env-substitute-unchanged]：`tests/managed/test_egress_policy.py` 现有用例保持通过；另增 `tests/managed/test_mcp_tool_egress.py::test_enforce_keeps_env_placeholder_substitution`，enforce 下 `substitute_arguments` 仍把占位符换成 secret。
- **FR-6**：WHEN 开关为 `off`，THEN `SessionMcpPool.open` 行为与现有 `test_pool_injects_matching_bearer` 一致。
  - AC-6.1 [off-keeps-direct]：现有 `tests/managed/test_mcp_session.py::test_pool_injects_matching_bearer` 不改断言仍通过。

- **NFR-1**：vault 解析失败的错误文本不含 token 或 access_token。
- **NFR-2**：不改 `invokeTool` 中配额检查、策略评估、审计写入的先后次序。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | mcp-identity-from-token | REQ | T-1 | enterprise/apps/gateway/internal/server/mcp_identity_test.go::TestMCPIdentityCopiesK1FromAgentToken | Identity 含 K-1 字段且来自令牌身份 |
| AC-1.2 | mcp-audit-carries-agents | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/identity_k1_test.go::TestWriteToolAuditIncludesBillingAndExecutingAgent | 审计事件含计费与执行 Agent |
| AC-1.3 | mcp-quota-carries-billing-agent | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/identity_k1_test.go::TestInvokeToolQuotaContextIncludesBillingAgent | 配额上下文 AgentID 为计费 Agent |
| AC-2.1 | runtime-connects-gateway | REQ | T-3 | tests/managed/test_mcp_tool_egress.py::test_pool_enforce_connects_gateway_without_tool_secret | 连接网关且 headers 无工具密钥 |
| AC-2.2 | gateway-injects-vault-bearer | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/vault_resolve_test.go::TestResolveBearerMatchesNormalizedURL | 按 URL 取第一条匹配 token |
| AC-2.3 | vault-failure-no-direct | REQ | T-3 | tests/managed/test_mcp_tool_egress.py::test_enforce_gateway_down_does_not_dial_manifest_url | 网关失败后不直连清单 URL |
| AC-3.1 | enforce-unregistered | REQ | T-3 | tests/managed/test_mcp_tool_egress.py::test_enforce_rejects_unregistered_url | 未登记 URL 被拒且未建连 |
| AC-3.2 | observe-unregistered | REQ | T-3 | tests/managed/test_mcp_tool_egress.py::test_observe_logs_unregistered_direct_connect | 观察模式记录并允许直连 |
| AC-3.3 | default-observe | REQ | T-3 | enterprise/apps/agent-runtime/tests/test_config.py::test_mcp_tool_egress_defaults_to_observe | 缺省 observe |
| AC-3.4 | gateway-mode-default | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/tool_egress_test.go::TestToolEgressModeDefaultObserve | 网关缺省 observe |
| AC-4.1 | approval-before-pool-call | REQ | T-3 | tests/managed/test_mcp_tool_egress.py::test_permission_hook_still_wraps_mcp_before_pool | deny 时 pool.call 次数为 0 |
| AC-5.1 | env-substitute-unchanged | REQ | T-3 | tests/managed/test_mcp_tool_egress.py::test_enforce_keeps_env_placeholder_substitution | 占位符仍被替换 |
| AC-6.1 | off-keeps-direct | REQ | T-3 | tests/managed/test_mcp_session.py::test_pool_injects_matching_bearer | off 仍直连并注入匹配 Bearer |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./...
python -m pytest -o addopts="" -o asyncio_mode=auto tests/managed/test_mcp_session.py tests/managed/test_mcp_tool_egress.py tests/managed/test_egress_policy.py tests/managed/test_credentials.py -q
python -m pytest -o addopts="" -o asyncio_mode=auto enterprise/apps/agent-runtime/tests/test_config.py enterprise/apps/agent-runtime/tests/test_vault_wiring.py -q
```

运行前：工作目录为仓库根。Go 测试用假 vault HTTP 与假 audit/quota，不连真实凭据库。Python 测试用假 MCP 客户端与假 registry HTTP。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./... && cd ../../.. && python -m pytest -o addopts="" -o asyncio_mode=auto tests/managed/test_mcp_session.py tests/managed/test_mcp_tool_egress.py tests/managed/test_egress_policy.py enterprise/apps/agent-runtime/tests/test_config.py -q`

## 8. 回滚方式

把 `GATEWAY_MCP_TOOL_EGRESS` 与 `MA_RUNTIME_MCP_TOOL_EGRESS` 设为 `off`，运行时回到直连。代码回退本子规划对应提交。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/gateway/internal/server/mcp_handlers.go
enterprise/apps/gateway/internal/server/mcp_identity_test.go
enterprise/apps/gateway/internal/server/server.go
agenticx/managed/mcp_session.py
agenticx/managed/credentials.py
agenticx/managed/credential_extension.py
agenticx/managed/gateway_llm.py
enterprise/apps/agent-runtime/ma_agent_runtime/config.py
enterprise/apps/agent-runtime/ma_agent_runtime/app.py
enterprise/apps/agent-runtime/tests/test_config.py
tests/managed/test_mcp_session.py
tests/managed/test_mcp_tool_egress.py
tests/managed/test_egress_policy.py
.cursor/plans/2026-12-30-agw-22-tool-egress.plan.md
.cursor/plans/pending/2026-12-30-agw-22-tool-egress.plan.md
```

- 不得碰的文件或函数：`host.go` 的 `invokeTool` 内配额、策略、审计调用顺序；`enterprise/packages/policy-engine/**`；`enterprise/apps/admin-console/**`；`enterprise/packages/db-schema/**`；`desktop/**`；`agenticx/studio/server.py`；`internal/server/mcp_proxy_handlers.go`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 运行时在 `enforce` 下仍调用 vault-resolve 以取得 `environment_variable` 凭据，HTTP 响应在剥离前会短暂进入进程；彻底按调用方过滤返回字段需要改 vault 接口，超出本期边界。
- `/v1/mcp/` 代理身份未补 K-1，留给后续与托管出口无关的入口治理。
