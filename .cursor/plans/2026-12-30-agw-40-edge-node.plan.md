# AGW-40 桌面端侧节点

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw40-edge-node`，提交 `adeb9e6e4`，2026-12-31。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

主规划第 0 节第 6 条要求改 `desktop/` 的子规划单独成份。本次任务把网关、桌面最小界面和本机客户端放在同一份子规划，越界边界按目录分别列出。主规划第 0 节第 3 条限制一份子规划最多两个技术栈；本次按任务要求同时改 Go、Python、TypeScript，不另拆。

---

## 1. Goal

员工桌面用已登录的企业 PAT 向企业网关建立出站长连接，只登记员工主动共享的本机 stdio MCP 工具；网关把这些工具表现为 mcphost 的 remote 形态后端，企业侧永不主动连接桌面入站端口；缺省不共享任何内容。

## 2. 根因与证据

对应主规划 AGW-40，依据第 2.2 节第一条与第 4 节边界「端侧节点只建立出站连接，企业侧不需要访问员工电脑的入站端口」。主规划原文：

- **依据：** 桌面已能以出站连接领取企业任务；现有 Worker 协议只派发 Agent 任务，不提供单个工具调用。
- **落点：** 网关端侧会话管理；复用设备登记规划；桌面独立子规划负责连接与授权界面。
- **FR-1** 桌面用设备凭证建立出站长连接，登记员工主动共享的 stdio MCP 或本机 Agent。缺省不共享任何内容。
- **FR-2** 共享对象、可调用者、有效期由员工选择；企业策略只能进一步收紧。写操作缺省逐次确认。
- **FR-3** 本机路径、环境变量和密钥不上传；只上传工具定义、调用参数和结果，并经过内容策略。
- **FR-4** 设备离线时返回明确状态，不自动换到别人的设备。员工可一键断开，进行中的调用随即取消。
- **FR-5** 每次调用绑定设备、员工、发起人和 Agent，写入同一审计链。
- **AC：** 企业侧无法主动连接桌面端口；未共享的工具不可发现；断开、休眠、换网、重放和重复回执均有测试。
- **规划要求：** 开工前核对 `2026-09-07-mobile-edge-control-master` 的设备表是否已落地，落地则复用，不建第二份设备登记。

第 2.2 节超越项第一条：员工桌面作为端侧节点，把本机 stdio 工具和本机 Agent 安全接进企业网关。对方情况口径：明示不直接接 stdio、不支持私网 IP 后端。我们的底座：桌面企业 Worker、动作审批、本地 MCP、动作审计上报。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `desktop_device_auth` 只是登录设备码状态机，PAT 明文不存 | `enterprise/packages/db-schema/src/schema/desktop-device-auth.ts` | 全文 |
| `enterprise_edge_devices` / `enterprise_edge_grants` 只出现在 pending 规划，schema 与迁移中不存在 | `.cursor/plans/pending/2026-09-07-mobile-edge-01-device-registry.plan.md`；`enterprise/packages/db-schema` 检索无表名 | 规划 19 至 20 |
| 手机控制总规划禁止把 `desktop_device_auth` 当设备登记 | `.cursor/plans/pending/2026-09-07-mobile-edge-control-master.plan.md` | 29、92 |
| 桌面登录走门户 `/api/desktop/auth/device/*`，成功后持有 `agx-pat-` | `desktop/electron/enterprise-device-login.ts` `startEnterpriseDeviceAuth` | 57 至 80 |
| 桌面 PAT 范围为 `workspace:chat` 与 `desktop:managed` | `enterprise/apps/web-portal/src/lib/desktop-auth.ts` `DESKTOP_MANAGED_PAT_SCOPES` | 4 |
| Worker 在 `~/.agenticx/enterprise_worker/device.json` 生成 `near-` 加 32 位 hex 的本机 `device_id` | `agenticx/runtime/enterprise_worker.py` `_ensure_device_id`、`_DEVICE_RE` | 46、634 至 641 |
| Worker 用 PAT 出站心跳和领取任务，不提供单个工具调用 | `enterprise_worker.py` `run_forever`；门户 `/api/desktop/worker/*` | 420 至 445 |
| Worker 已能解析 SSE `data:` 块 | `enterprise_worker.py` `_parse_sse_block`、`_iter_sse` | 320 至 348 |
| 网关 PAT 校验走 `identityFromRequest` 的 `agx-pat-` 分支 | `enterprise/apps/gateway/internal/server/server.go` `identityFromRequest` | 1909 至 1932 |
| 桌面动作审计入口要求 PAT 且 scope 含 `desktop:managed` | `internal/server/desktop_audit_handlers.go` `handleDesktopActionAudit` | 30 至 38 |
| 网关 `go.mod` 没有 WebSocket 库；MCP 已有 SSE 传输 | `enterprise/apps/gateway/go.mod`；`internal/mcphost/transport_sse.go` | go.mod 全文；sse 1 至 20 |
| 默认请求超时 10 分钟；`/ma/v1` 单独放宽到 60 分钟 | `internal/server/request_timeout.go` `requestTimeout`、`requestTimeoutFromEnv` | 17 至 32、51 至 70 |
| mcphost 后端类型为 echo / openapi / custom-go / remote-mcp / catalog；`NewBackend` 不识别 edge | `internal/mcphost/backend.go` `NewBackend` | 8 至 28 |
| `Host.backends` 在 `NewHost` 注册；`BackendConnector` 常量在 host 侧另有使用 | `internal/mcphost/host.go` `NewHost` | 63 至 92 |
| `ResolveServer` 先 builtin 再查 `mcp_servers` | `host.go` `ResolveServer` | 95 至 102 |
| `ListRegistry` 只列库内 active 服务加 demo/catalog | `host.go` `ListRegistry` | 127 至 160 |
| `invokeTool` 顺序为访问规则 → 配额 → 入参内容策略 → backend；结果文本写入审计哈希 | `host.go` `invokeTool`、`writeToolAudit` | 212 至 314、327 至 365 |
| 审计事件已有 `AgentID`、`ExecutionAgentID`、`BusinessUserID`、`SessionID`、`TraceID`；`DeploymentID` 注明仅 JSONL | `internal/audit/writer.go` `Event` | 55 至 69、101 至 105 |
| MCP 入口 `/mcp/{server}/*` 在 `GATEWAY_MCP_HOSTING` 开启后注册 | `internal/server/mcp_handlers.go` `registerMCPRoutes`；`host.go` `HostingEnabled` | 24 至 32；489 至 492 |
| 企业动作策略经门户 bootstrap 下发，桌面写入 `enterprise.agent_action_policy` | `enterprise/apps/web-portal/src/app/api/desktop/bootstrap/route.ts`；`agenticx/runtime/enterprise_agent_policy.py` `load_enterprise_agent_policy` | bootstrap 52 至 71；policy 81 至 94 |
| 策略字段为 `denied_tools`、`always_ask_tools`、`disable_session_allow`；MCP 主体为 `mcp:<tool_name>` | `enterprise_agent_policy.py` `policy_subjects` | 97 至 113 |
| MCPHub 调用前用该策略拒绝工具 | `agenticx/tools/mcp_hub.py` `call_tool` | 193 至 216 |
| 写工具判定复用 `tool_requires_write_enable` | `agenticx/managed/templates/data_suite/write_guards.py` | 22 至 50 |
| 对话内确认走 `confirm_required` SSE 与 `ConfirmGate.request_confirm`，绑定聊天 session | `agenticx/runtime/confirm.py` `ConfirmGate`；`desktop/src/components/ChatPane.tsx` `confirm_required` | confirm 142 至 147；ChatPane 14290 |
| 通用动作确认 UI 原语是 `action_confirmation`，传输仍走聊天 clarify | `desktop/src/utils/action-confirmation.ts` | 1 至 16 |
| 本机 MCP 配置在 `~/.agenticx/mcp.json`，stdio 条目含 `command`/`args`/`env`/`cwd` | `agenticx/tools/remote_v2.py` `MCPServerConfig`；`desktop/electron/main.ts` mcp.json 读写 | remote_v2 93 至 115 |
| 本地 Python 网关 `_require_device_token` 校验的是本机 device token 表，不是企业 Go 网关 | `agenticx/gateway/app.py` `_require_device_token` | 173 至 177 |
| 最新迁移 PG `0097_enterprise_access_rules`、MySQL `0071_enterprise_access_rules` | `drizzle/meta/_journal.json`；`schema-parity.test.ts` | journal 677 至 682；parity 342 |
| Studio 已启动 `EnterpriseWorker.run_forever`；Worker 路由已注册，不必改 `server.py` 顶层 import 区 | `agenticx/studio/server.py` 启动段；`register_enterprise_worker_routes` | 2110 至 2122；2545 |
| 企业 Worker 设置页只在企业登录后出现 | `desktop/src/components/SettingsPanel.tsx` | 5221、7452 |
| AGW-22 凭据注入只发生在网关转发 remote-mcp/openapi 上游时 | `.cursor/plans/2026-12-30-agw-22-tool-egress.plan.md` 第 4.2 节 | 87 至 97 |

结论：手机控制规划的设备表没有落地。`desktop_device_auth` 不得改语义。本期用 PAT 识别员工，用 Worker 已有 `device_id` 识别电脑，另建共享登记表保存「哪台设备共享了哪些工具」，不实现手机控制设备舰队。

## 3. In scope / Out of scope

### In scope

- 网关 `internal/edge`：出站 SSE 会话、共享登记、一次性请求 id、断开取消、离线状态。
- mcphost 新增 `edge` 后端；`ResolveServer` / `ListRegistry` 叠加共享工具；调用仍走现有 `invokeTool` 顺序。
- 双方言表 `enterprise_edge_nodes`、`enterprise_edge_shares`。
- Python 客户端 `agenticx/runtime/enterprise_edge_node.py`：出站连接、本机 stdio 托管、写确认、策略收紧。
- 从 `EnterpriseWorker.run_forever` 拉起 edge 循环；在已注册的 `enterprise_worker_routes.py` 增加本机状态、共享、断开、确认接口。
- 桌面企业 Worker 设置页增加共享开关、可调用者、有效期、一键断开、写确认条。
- `/edge/v1/connect` 使用与 `/ma/v1` 相同的 60 分钟超时，避免默认 10 分钟切断长连接。

### Out of scope

- 本机 Agent 作为可调用形态。登记 `kind=agent` 返回 `edge:agent_unsupported`。接口字段保留，不假装完成。
- 实现 `2026-09-07-mobile-edge-*` 的手机控制、设备舰队管理台、门户 H5。
- 改 `desktop_device_auth` 表或 `/api/desktop/auth/*`。
- 改 AGW-22 的 `GATEWAY_MCP_TOOL_EGRESS` / `MA_RUNTIME_MCP_TOOL_EGRESS` 矩阵、vault 注入、运行时 MCP 出口。
- 改桌面个人模式：未登录企业、或 `enterprise.edge.enabled` 不为 true 时，不建立 edge 连接，不改本地 MCP 对话路径。
- 管理台设备页、门户发现页、把共享写入 `mcp_servers` 主表。
- 网关进程执行本机命令、读取桌面磁盘、接收 `command`/`args`/`env`/`cwd`。
- 改 `invokeTool` 内访问规则、配额、入参策略的先后。
- 改 `agenticx/gateway/app.py` 的 `_require_device_token`。
- 改 `agenticx/studio/server.py` 顶层 import 区。
- AGW-43 统一审批单、跨设备漫游、自动换设备。

## 4. 契约引用

实现 C-01。字段原样：`tenant_id`、`auth_subject`、`user_id`、`billing_agent_id`、`executing_agent_id`、`agent_chain`、`session_id`、`thread_id`、`trace_id`、`token_id`。只能来自已验证令牌或服务端反查。

实现 C-04。本期 edge 能力用独立开关 `GATEWAY_EDGE_NODE=off|observe|enforce`，缺省 `observe`。`off` 不注册 `/edge/v1/*`，MCP 不叠加 edge 服务。`observe` 接受连接与登记，调用 edge 工具时记录本应拒绝并仍转发。`enforce` 按共享、在线、可调用者、有效期拒绝。非法值按 `observe` 并打警告日志。不改 AGW-22 的两个工具出口开关。

实现 C-05。本期不新增网关配置快照域。企业收紧继续走已有两条下发：门户 bootstrap 的 `policy.agentActions` 写入桌面 `enterprise.agent_action_policy`；网关内容策略继续读 `policy-snapshot.json`。访问规则继续走已发布 `access_rules` 快照，edge 工具名同样进入 `mcpAccessGuard`。

实现 C-06。不把共享写入 `mcp_servers` / `mcp_tools`。共享登记是设备授权数据，不是第二套 MCP 主表。调用入口仍是现有 `/mcp/{server}/streamable-http`。

### 4.1 连接形态与选型理由

选用 **桌面出站 SSE 下行 + HTTPS POST 上行**，路径如下。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/edge/v1/connect` | 桌面持 PAT 建立 SSE。查询参数 `device_id`。响应头 `Content-Type: text/event-stream`。 |
| POST | `/edge/v1/register` | 上报共享清单。体见 4.2。 |
| POST | `/edge/v1/result` | 回执一次工具调用。 |
| POST | `/edge/v1/disconnect` | 员工断开。取消该设备进行中请求。 |
| POST | `/edge/v1/heartbeat` | 可选保活。SSE 注释行 `: ping` 每 15 秒由网关写出。 |

鉴权：`Authorization: Bearer agx-pat-...`，`identityFromRequest` 成功，且 `AuthViaPAT` 为真，且 `hasScope(..., "desktop:managed")`。`device_id` 必须匹配 `^[A-Za-z0-9._-]{8,64}$`。PAT 的 `tenant_id`+`user_id` 与登记行绑定；同一 `device_id` 被另一用户占用则 409 `edge:device_owned`。

SSE 事件（每条 `data:` 一行 JSON）：

```json
{"type":"hello","session_nonce":"<32 hex>","heartbeat_s":15}
{"type":"tool_call","request_id":"<ulid>","hosted_name":"edg-...","tool":"read_file","arguments":{},"write":true,"expires_at":"..."}
{"type":"cancel","request_id":"<ulid>","reason":"disconnect"}
{"type":"policy","denied_tools":[],"always_ask_tools":[]}
```

选型理由：

1. 企业侧只接受桌面连入的 GET/POST，网关代码路径不向桌面 IP 或端口发起连接。
2. 网关已有 SSE 写出与桌面 Worker 已有 SSE 解析，不必新增 WebSocket 依赖。
3. 工具调用需要网关主动推到桌面；纯 Worker 式领取轮询做不到断开即时取消。
4. 上行用独立 POST，回执可做一次性 `request_id` 校验，不把结果塞进 SSE。

`requestTimeout`：路径前缀 `/edge/v1/connect` 使用 `maProxyTimeoutFromEnv`（缺省 60 分钟）。其它 `/edge/v1/*` 仍走默认超时。

网关根地址：桌面读 `enterprise.worker.gateway_url`，空则 `enterprise.base_url` 去尾斜杠后加 `/v1`，再去掉末尾 `/v1`，与 Worker 的 `_ma_gateway_url` 同一口径。连接 URL 为 `{root}/edge/v1/connect?device_id=...`。

休眠、合盖、换网：SSE 读失败后客户端按 1s、2s、5s、10s 重连。重连必须重新 GET connect，网关发放新 `session_nonce`，旧 nonce 立即失效。进行中请求在旧连接断开时以 `edge:device_offline` 结束，不迁移到新连接上继续等旧回执。

### 4.2 注册模型

缺省：`enterprise.edge.enabled` 不为 true，或共享列表为空。网关侧该设备没有 active share 时，`ListRegistry` 不出现任何 `edg-` 服务，`tools/list` 不可发现。

员工在桌面选择：

- 共享对象：本机 `mcp.json` 里 `transport` 为 stdio（有 `command`、无 `url`）的服务器名，可再勾选该服务器下的工具名。未勾选服务器等于不共享。
- 可调用者 `caller_scope`：`self`（缺省，仅共享人员工本人）、`department`（同部门）、`tenant`（同租户）。
- 有效期 `expires_at`：缺省现在加 8 小时，最长 7 天。过期后 share `status=expired`，发现与调用都失败，错误码 `edge:share_expired`。

登记 POST 体只允许这些字段：

```json
{
  "device_id": "near-...",
  "session_nonce": "...",
  "display_name": "hostname",
  "shares": [
    {
      "kind": "mcp",
      "local_name": "filesystem",
      "caller_scope": "self",
      "expires_at": "2026-12-31T12:00:00Z",
      "tools": [
        {"name": "read_file", "description": "...", "inputSchema": {"type": "object"}, "write": false}
      ]
    }
  ]
}
```

禁止出现的键（出现即 400 `edge:forbidden_field`）：`command`、`args`、`env`、`cwd`、`headers`、`url`、`path`、`token`、`secret`、`authorization`。工具对象只保留 `name`、`description`、`inputSchema`、`write`。`kind` 本期只接受 `mcp`。`kind=agent` 返回 400 `edge:agent_unsupported`。

托管名：`edg-` 加 `sha256(tenant_id + "|" + device_id + "|" + local_name)` 的 hex 前 16 位。同一租户内唯一。`display_name` 用 `local_name`。`backend_type=edge`。`backend_config` 只含 `device_id`、`owner_user_id`、`local_name`、`caller_scope`、`expires_at`。

可调用者判定（网关，在 `invokeTool` 进入 backend 之前由 edge backend 执行；`ListRegistry` 同步过滤）：

- `self`：调用者业务用户 `BusinessUserID` 非空则用它，否则 `UserID`，必须等于 share 的 `owner_user_id`。
- `department`：调用者 `DepartmentID` 等于设备主人登记时的 `dept_id`，且二者都非空。
- `tenant`：调用者 `TenantID` 等于 share 的 `tenant_id`。
- 不匹配：`tools/list` 对该调用者返回空列表；`tools/call` 返回 `mcp:server_not_found`（不暴露设备是否存在）。设备主人自己调用离线设备时返回明确 `edge:device_offline`。

企业策略只能收紧：

- 桌面执行前：`enterprise_denied_subject("mcp_call", {"tool_name": name})` 命中则拒绝，不执行 stdio。
- `always_ask` 命中或 `write=true`：必须本机确认。
- 员工选的 `caller_scope` 企业不能放宽。网关不提供管理员改宽接口。
- 网关内容策略继续评估入参；edge backend 在返回前对结果文本再评估一次 `Stage=mcp_tool`，拦截则 `policy:blocked`。

### 4.3 调用时序

```mermaid
sequenceDiagram
  participant Caller as 调用方
  participant GW as Go网关
  participant Desk as 桌面客户端
  participant MCP as 本机stdio
  Caller->>GW: MCP tools/call
  GW->>GW: 访问规则 配额 入参策略
  GW->>GW: 校验 share 在线 可调用者 有效期
  GW->>Desk: SSE tool_call request_id
  Desk->>Desk: 策略拒绝或写确认
  Desk->>MCP: tools/call
  MCP-->>Desk: result
  Desk->>GW: POST /edge/v1/result
  GW->>GW: 结果内容策略 审计
  GW-->>Caller: MCP result
```

超时：网关等待回执 60 秒，超时 `edge:call_timeout`，并向桌面发 `cancel`。桌面收到 cancel 后若 stdio 仍在跑，取消等待，迟到回执按重复回执拒绝。

离线：无活 SSE 或 `last_seen` 超过 45 秒，返回错误文本 `edge:device_offline`，HTTP/MCP 层 `isError=true`。禁止改派到同用户其它 `device_id`。

### 4.4 断开语义

- 员工一键断开：桌面 POST `/edge/v1/disconnect`，关闭 SSE，停止 stdio 子进程，配置 `enterprise.edge.enabled=false`。网关将该设备标 offline，所有 pending `request_id` 以 `edge:disconnected` 完成，并向仍连着的旧连接发 `cancel`。
- 进程退出、休眠导致 TCP 断开：同样标 offline，pending 以 `edge:device_offline` 完成。
- 断开后共享行保留到 `expires_at`，便于重连后不必重新勾选；发现列表在 offline 期间对非主人隐藏，主人调用得到 `edge:device_offline`。
- 员工关闭某一共享：下次 register 不包含该 `local_name`，网关把对应 share `status=revoked`。

### 4.5 请求 id 与一次性回执

- 每个 `tool_call` 的 `request_id` 为 26 位 ULID，网关生成。
- 网关内存表：`request_id -> {device_id, session_nonce, state}`，`state` 为 `pending|completed|cancelled`。
- POST `/edge/v1/result` 必须带 `device_id`、`session_nonce`、`request_id`、`ok`、`content`、`is_error`。
- nonce 不匹配：401 `edge:nonce_mismatch`。
- `request_id` 未知：404 `edge:unknown_request`。
- `state` 已是 `completed` 或 `cancelled`：409 `edge:duplicate_result`，不覆盖第一次结果。
- 回执 `device_id` 与 pending 记录不一致：403 `edge:device_mismatch`。
- 重放旧 SSE 上的 `tool_call`：桌面若发现 `request_id` 已处理过，只再 POST 一次相同回执；网关第二次返回 409。

### 4.6 与 AGW-22 凭据注入的边界

- edge 后端不调用 vault-resolve，不注入 Bearer，不读取连接器 token。
- 本机 stdio 的 `env` 与密钥只留在桌面进程，登记与调用参数都不得带这些字段。
- AGW-22 的运行时改连网关、未登记 URL 拒绝、开关矩阵全部保持原样。
- 调用方访问 edge 工具仍走 `/mcp/edg-.../streamable-http`，身份仍是调用方的 PAT 或 Agent 令牌，不是桌面设备 PAT。桌面设备 PAT 只用于 `/edge/v1/*`。

### 4.7 写操作确认接线点

对话内 `ConfirmGate` 与 `confirm_required` 绑定聊天 session，edge 调用没有该 session。接线如下：

- 复用 `tool_requires_write_enable` 判定写工具；登记时由桌面写入 `write` 布尔值。
- 复用 `enterprise_ask_subject` / `enterprise_denied_subject`。
- 复用桌面 `action_confirmation` 的批准/拒绝语义与按钮文案键，不走聊天 `POST /api/clarify`。
- 本机接口：`GET /api/enterprise-edge/pending` 列出待确认；`POST /api/enterprise-edge/confirm` 体 `{request_id, approved}`。
- 缺省：`write=true` 必须确认。超时 240 秒未确认视为拒绝，回执 `edge:confirm_timeout`。
- 读工具且未命中 `always_ask`：直接执行。

### 4.8 审计

`writeToolAudit` 在 `rec.BackendType=="edge"` 时：

- 保持现有 MCP 审计字段。
- `Event.DeviceID` 写入 `backend_config.device_id`（JSONL 字段 `device_id`；PG 列本期不加，与 `DeploymentID` 同样仅 JSONL）。
- `UserID` 仍为凭证主体；`BusinessUserID` 为发起人；`AgentID` / `ExecutionAgentID` 沿用 K-1。
- 设备主人用户 id 写入 `Digest.PromptSummary` 前缀 `owner=` 加 owner_user_id，便于同一条链检索。不把路径和密钥写入摘要。

### 4.9 开关与个人模式

- 桌面：`enterprise.enabled==true` 且 token、base_url 非空，且 `enterprise.edge.enabled==true`，才启动 edge 循环。
- 缺省 `enterprise.edge.enabled` 为 false。
- 网关：`GATEWAY_EDGE_NODE` 缺省 `observe`。`off` 时 `/edge/v1/*` 返回 404。
- 个人模式本地 MCP 对话不读这些开关。

### 关键决策与不变量

- 网关不向桌面发起 TCP。
- 不上传 command/args/env/cwd/密钥。
- 离线不换设备。
- 回执一次性。
- 不改 AGW-22 开关。
- 不改 `desktop_device_auth`。
- 本机 Agent 本期不做。

## 5. 改动清单

### T-1 双方言共享登记表

- 位置：新建 `enterprise/packages/db-schema/src/schema/edge-nodes.ts`、`src/mysql-schema/edge-nodes.ts`；`src/schema/index.ts` 与 `src/mysql-schema/index.ts` 末尾 export；`drizzle/0098_enterprise_edge_nodes.sql`；`drizzle-mysql/0072_enterprise_edge_nodes.sql`；两份 journal；`schema-parity.test.ts` MySQL 文件列表与 journal 断言；`migration-inventory.test.ts` 的 journal 长度 97→98、disk 99→100、slice 末项改为 `0098_enterprise_edge_nodes`；`enterprise/scripts/db-portability/table-manifest.ts` 在 `desktop_device_auth` 后追加两表名。
- 改之前：无这两张表。
- 改之后：

`enterprise_edge_nodes`：`id` varchar(26) PK；`tenant_id` varchar(26) NOT NULL；`user_id` varchar(26) NOT NULL；`dept_id` varchar(26) 可空；`device_id` varchar(64) NOT NULL；`display_name` varchar(128) NOT NULL；`last_seen_at` timestamptz/datetime(6) NOT NULL；`status` varchar(16) NOT NULL 缺省 `offline`（`online|offline`）；audit 列。唯一索引 `(tenant_id, device_id)`。

`enterprise_edge_shares`：`id` varchar(26) PK；`tenant_id`；`node_id` varchar(26) NOT NULL；`owner_user_id` varchar(26) NOT NULL；`hosted_name` varchar(64) NOT NULL；`local_name` varchar(64) NOT NULL；`kind` varchar(16) NOT NULL 缺省 `mcp`；`caller_scope` varchar(16) NOT NULL 缺省 `self`；`tools_json` jsonb/json NOT NULL；`expires_at` NOT NULL；`status` varchar(16) NOT NULL 缺省 `active`（`active|revoked|expired`）；audit 列。唯一索引 `(tenant_id, hosted_name)`；查询索引 `(tenant_id, owner_user_id, status)`。

无数据库时网关 edge 管理器退化为进程内 map，单测不依赖真库。有数据库时 register 写库，进程重启后 offline 调用仍能解析 hosted_name 并返回 `edge:device_offline`。

### T-2 网关 edge 会话与 HTTP

- 位置：新建 `enterprise/apps/gateway/internal/edge/`：`manager.go`、`protocol.go`、`store.go`、`manager_test.go`、`protocol_test.go`。`internal/server/edge_handlers.go`、`edge_handlers_test.go`。`server.go` `registerMCPRoutes` 之后调用 `s.registerEdgeRoutes(r)`。`request_timeout.go` 对 `/edge/v1/connect` 放宽超时。`initMCPHost` 之后 `s.mcpHost.SetEdgeManager(s.edgeManager)`。
- 改之前：无 `/edge/v1`。
- 改之后：`Manager` 提供 `Connect`、`Register`、`Heartbeat`、`Disconnect`、`SubmitResult`、`Call`、`CancelAll`、`LookupShare`、`ListVisible`。`Call` 向该设备 SSE 发送 `tool_call` 并等待 result 或超时。单测用 `httptest` 与假 ResponseWriter，不连真桌面。

### T-3 mcphost edge 后端

- 位置：`backend.go` 增加 `BackendEdge = "edge"`；`backend_edge.go`；`host.go` `NewHost` 注册 backend，`ResolveServer` 在 builtin 之后、registry 之前查 edge hosted_name；`ListRegistry` 追加当前调用者可见的 edge 服务；`writeToolAudit` 填 `DeviceID`；`audit.Event` 增加 `DeviceID string \`json:"device_id,omitempty"\``。`invokeTool` 在 backend 返回后若 backend 为 edge 且 policy 非空，对结果文本再评估，Blocked 则改 status 为 blocked。不改访问规则、配额、入参策略顺序。
- 改之前：未知 backend_type 报 unsupported；registry 无 edge。
- 改之后：`EdgeBackend.ListTools` 返回 share 内工具定义。`CallTool` 调 `Manager.Call`。离线返回 error `edge:device_offline`。

### T-4 Python 客户端与 Worker 拉起

- 位置：新建 `agenticx/runtime/enterprise_edge_node.py`；`enterprise_worker.py` `run_forever` 在循环外 `asyncio.create_task` 启动 `EnterpriseEdgeNode.run_forever`，`finally` 取消该 task；`enterprise_worker_routes.py` 增加 `/api/enterprise-edge/status|share|disconnect|pending|confirm`。新建 `tests/test_enterprise_edge_node.py`。
- 改之前：Worker 只领取 Agent 任务。
- 改之后：edge 循环在开关打开时读 `mcp.json`，按 share 配置拉起 stdio（`MCPClientV2`），连接网关 SSE，处理 `tool_call`。上传前剥离禁止字段。stdio 子进程由该模块持有，断开时 terminate。

### T-5 桌面最小界面

- 位置：`desktop/src/components/settings/enterprise/EnterpriseWorkerPanel.tsx` 增加共享区；`enterprise-edge-status.ts` 解析函数；`EnterpriseWorkerPanel.test.tsx` 或新建 `enterprise-edge-status.test.ts`；`desktop/locales/zh/settings.json` 与 `en/settings.json` 的 `enterpriseWorker` 增加键。界面中文：共享本机工具、允许调用的人、有效期、断开、待确认。不出现路径、环境变量名、内部表名。
- 改之前：设置页只有 Worker 接单开关。
- 改之后：企业登录后可勾选 stdio 服务器、选可调用者与有效期、一键断开、对写调用点批准或拒绝。未登录不渲染该页（沿用现有 tab 隐藏）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 桌面持有效设备 PAT 请求 `GET /edge/v1/connect`，THEN 网关建立 SSE 并发放 `session_nonce`；缺省 register 空列表时 registry 不出现 edge 服务。
  - AC-1.1 [connect-sse-hello]：`enterprise/apps/gateway/internal/server/edge_handlers_test.go::TestEdgeConnectIssuesHelloNonce`，假 PAT 校验通过后 GET connect，断言 `Content-Type` 含 `text/event-stream` 且首条 data 含 `session_nonce`。
  - AC-1.2 [default-share-nothing]：`enterprise/apps/gateway/internal/mcphost/edge_backend_test.go::TestListRegistryOmitsEdgeWhenNoShares`，无 share 时 `ListRegistry` 的 name 都不以 `edg-` 开头。
  - AC-1.3 [reject-without-desktop-scope]：`edge_handlers_test.go::TestEdgeConnectRejectsPATWithoutDesktopManaged`，scope 只有 `workspace:chat` 时 403。
- **FR-2**：WHEN 员工登记共享并选定 `caller_scope=self`，THEN 其他用户 `tools/list` 看不到这些工具；企业 `denied_tools` 命中时桌面拒绝执行。
  - AC-2.1 [self-scope-hides-from-others]：`edge_backend_test.go::TestEdgeToolsHiddenFromOtherUser`，主人可见，另一 `UserID` 的 list 为空。
  - AC-2.2 [policy-denied-blocks-local-exec]：`tests/test_enterprise_edge_node.py::test_denied_tool_is_not_executed`，策略 `denied_tools=["mcp:write_file"]` 时假 MCP 客户端 `call_tool` 次数为 0。
  - AC-2.3 [write-requires-confirm]：同文件 `test_write_tool_waits_for_confirm`，`write=true` 且未 confirm 时不调用 stdio；confirm approved 后才调用。
- **FR-3**：WHEN 登记体含 `command` 或 `env`，THEN 400；WHEN 结果文本被内容策略拦截，THEN 调用失败且不把原文返回给调用方。
  - AC-3.1 [reject-secret-fields]：`edge_handlers_test.go::TestEdgeRegisterRejectsCommandAndEnv`，body 含 `command` 时 400 且 `edge:forbidden_field`。
  - AC-3.2 [result-policy-blocks]：`edge_backend_test.go::TestEdgeResultPolicyBlock`，假 policy 对结果返回 Blocked，断言 error `policy:blocked`。
- **FR-4**：WHEN 设备无活连接，THEN 返回 `edge:device_offline`，不改派其它 device；WHEN 员工 disconnect，THEN pending 调用以 `edge:disconnected` 结束。
  - AC-4.1 [offline-no-failover]：`manager_test.go::TestCallOfflineDoesNotPickAnotherDevice`，同用户两台设备，目标离线时错误为 `edge:device_offline`，另一台 `Call` 次数为 0。
  - AC-4.2 [disconnect-cancels-inflight]：`manager_test.go::TestDisconnectCancelsPendingCall`，Call 等待中 Disconnect，Call 返回 `edge:disconnected`。
  - AC-4.3 [duplicate-result-rejected]：`manager_test.go::TestDuplicateResultReturnsConflict`，同一 `request_id` 第二次 SubmitResult 失败且第一次结果不变。
  - AC-4.4 [replay-nonce-rejected]：`manager_test.go::TestStaleNonceRejectedAfterReconnect`，重连后旧 nonce 的 result 失败。
- **FR-5**：WHEN edge 工具调用结束，THEN 审计事件含 device_id、BusinessUserID、AgentID、ExecutionAgentID。
  - AC-5.1 [audit-binds-device-and-agents]：`edge_backend_test.go::TestEdgeAuditIncludesDeviceAndAgents`，假 writer 收到 `DeviceID`、`BusinessUserID`、`AgentID`。
- **FR-6**：WHEN 登记 `kind=agent`，THEN 400 `edge:agent_unsupported`。
  - AC-6.1 [agent-kind-unsupported]：`edge_handlers_test.go::TestEdgeRegisterRejectsAgentKind`。
- **FR-7**：WHEN `GATEWAY_EDGE_NODE=off`，THEN `/edge/v1/connect` 为 404。
  - AC-7.1 [edge-off-hides-routes]：`edge_handlers_test.go::TestEdgeRoutesOffReturns404`。
- **FR-8**：WHEN 未设置 `enterprise.edge.enabled`，THEN Python 客户端不发起 connect。
  - AC-8.1 [desktop-default-off]：`tests/test_enterprise_edge_node.py::test_edge_disabled_does_not_connect`，假 HTTP 的 GET 次数为 0。
- **FR-9**：WHEN 执行 db-schema 测试，THEN 双方言均包含 `enterprise_edge_nodes` 与 `enterprise_edge_shares`，且 journal 收录 `0098_enterprise_edge_nodes` / `0072_enterprise_edge_nodes`。
  - AC-9.1 [schema-parity-edge-tables]：`enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates edge node tables in both dialects`，断言 PG 与 MySQL schema 都导出 `enterpriseEdgeNodes` 与 `enterpriseEdgeShares`。
- **FR-10**：WHEN 解析桌面 edge 状态 JSON 缺字段，THEN 视为未开启且共享列表为空。
  - AC-10.1 [desktop-status-default]：`desktop/src/components/settings/enterprise/enterprise-edge-status.test.ts::parses default disabled share state`，输入 `{}` 时 `enabled===false` 且 `shares` 长度为 0。

- **NFR-1**：错误文本与审计摘要不含 PAT、command、env。
- **NFR-2**：不改 `invokeTool` 中访问规则、配额、入参策略的先后次序。
- **NFR-3**：网关 edge 包源码检索不到对桌面地址的 `http.Get` / `Dial`。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | connect-sse-hello | REQ | T-2 | enterprise/apps/gateway/internal/server/edge_handlers_test.go::TestEdgeConnectIssuesHelloNonce | SSE 首包带 session_nonce |
| AC-1.2 | default-share-nothing | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/edge_backend_test.go::TestListRegistryOmitsEdgeWhenNoShares | 无共享则无 edg- 服务 |
| AC-1.3 | reject-without-desktop-scope | REQ | T-2 | enterprise/apps/gateway/internal/server/edge_handlers_test.go::TestEdgeConnectRejectsPATWithoutDesktopManaged | 缺 desktop:managed 则 403 |
| AC-2.1 | self-scope-hides-from-others | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/edge_backend_test.go::TestEdgeToolsHiddenFromOtherUser | 非主人 list 为空 |
| AC-2.2 | policy-denied-blocks-local-exec | REQ | T-4 | tests/test_enterprise_edge_node.py::test_denied_tool_is_not_executed | 拒绝后 stdio 调用次数为 0 |
| AC-2.3 | write-requires-confirm | REQ | T-4 | tests/test_enterprise_edge_node.py::test_write_tool_waits_for_confirm | 未确认不执行 |
| AC-3.1 | reject-secret-fields | REQ | T-2 | enterprise/apps/gateway/internal/server/edge_handlers_test.go::TestEdgeRegisterRejectsCommandAndEnv | 禁止字段 400 |
| AC-3.2 | result-policy-blocks | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/edge_backend_test.go::TestEdgeResultPolicyBlock | 结果策略拦截 |
| AC-4.1 | offline-no-failover | REQ | T-2 | enterprise/apps/gateway/internal/edge/manager_test.go::TestCallOfflineDoesNotPickAnotherDevice | 离线不换设备 |
| AC-4.2 | disconnect-cancels-inflight | REQ | T-2 | enterprise/apps/gateway/internal/edge/manager_test.go::TestDisconnectCancelsPendingCall | 断开取消进行中调用 |
| AC-4.3 | duplicate-result-rejected | REQ | T-2 | enterprise/apps/gateway/internal/edge/manager_test.go::TestDuplicateResultReturnsConflict | 重复回执 冲突 |
| AC-4.4 | replay-nonce-rejected | REQ | T-2 | enterprise/apps/gateway/internal/edge/manager_test.go::TestStaleNonceRejectedAfterReconnect | 旧 nonce 拒绝 |
| AC-5.1 | audit-binds-device-and-agents | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/edge_backend_test.go::TestEdgeAuditIncludesDeviceAndAgents | 审计含设备与 Agent |
| AC-6.1 | agent-kind-unsupported | REQ | T-2 | enterprise/apps/gateway/internal/server/edge_handlers_test.go::TestEdgeRegisterRejectsAgentKind | kind=agent 被拒 |
| AC-7.1 | edge-off-hides-routes | REQ | T-2 | enterprise/apps/gateway/internal/server/edge_handlers_test.go::TestEdgeRoutesOffReturns404 | off 时 404 |
| AC-8.1 | desktop-default-off | REQ | T-4 | tests/test_enterprise_edge_node.py::test_edge_disabled_does_not_connect | 缺省不连接 |
| AC-9.1 | schema-parity-edge-tables | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates edge node tables in both dialects | 双方言导出 edge 节点与共享表 |
| AC-10.1 | desktop-status-default | REQ | T-5 | desktop/src/components/settings/enterprise/enterprise-edge-status.test.ts::parses default disabled share state | 缺省关闭且 shares 为空 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/edge/... ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./...
python -m pytest -o addopts="" -o asyncio_mode=auto tests/test_enterprise_edge_node.py tests/test_enterprise_worker.py -q
pnpm -C enterprise --filter @agenticx/db-schema test
```

桌面（worktree 若无 `desktop/node_modules`，先：`ln -s /Users/damon/myWork/AgenticX/desktop/node_modules /Users/damon/myWork/agx-wt4-wasm/desktop/node_modules`）：

```bash
cd desktop && npm test -- src/components/settings/enterprise/enterprise-edge-status.test.ts src/components/settings/enterprise/EnterpriseWorkerPanel.test.tsx
```

主仓复跑：

```bash
cd /Users/damon/myWork/AgenticX/desktop && npm test -- src/components/settings/enterprise/enterprise-edge-status.test.ts
```

运行前：工作目录为仓库根。Go 测试用假 PAT、假 SSE、假 audit/policy，不连真实桌面。Python 测试用假 HTTP 与假 MCP 客户端。不声称真实桌面联调。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/edge/... ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./... && cd ../../.. && python -m pytest -o addopts="" -o asyncio_mode=auto tests/test_enterprise_edge_node.py -q && pnpm -C enterprise --filter @agenticx/db-schema test`

## 8. 回滚方式

把 `GATEWAY_EDGE_NODE` 设为 `off`，并把桌面 `enterprise.edge.enabled` 设为 false。代码回退本子规划对应提交。新表可保留空表。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/edge/**
enterprise/apps/gateway/internal/mcphost/backend.go
enterprise/apps/gateway/internal/mcphost/backend_edge.go
enterprise/apps/gateway/internal/mcphost/edge_backend_test.go
enterprise/apps/gateway/internal/mcphost/host.go
enterprise/apps/gateway/internal/audit/writer.go
enterprise/apps/gateway/internal/server/edge_handlers.go
enterprise/apps/gateway/internal/server/edge_handlers_test.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/request_timeout.go
enterprise/apps/gateway/internal/server/request_timeout_test.go
enterprise/packages/db-schema/**
enterprise/scripts/db-portability/table-manifest.ts
agenticx/runtime/enterprise_edge_node.py
agenticx/runtime/enterprise_worker.py
agenticx/studio/enterprise_worker_routes.py
tests/test_enterprise_edge_node.py
desktop/src/components/settings/enterprise/**
desktop/locales/zh/settings.json
desktop/locales/en/settings.json
.cursor/plans/2026-12-30-agw-40-edge-node.plan.md
.cursor/plans/pending/2026-12-30-agw-40-edge-node.plan.md
```

- 不得碰的文件或函数：`desktop_device_auth` 表与 `/api/desktop/auth/*`；`agenticx/gateway/app.py` `_require_device_token`；AGW-22 的 `tool_egress.go` 与运行时 `mcp_session.py` 开关矩阵；`invokeTool` 内访问规则、配额、入参策略顺序；`agenticx/studio/server.py` 顶层 import 区；桌面个人模式 MCP 对话路径。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 手机控制规划的 `enterprise_edge_devices` 仍未落地；本期共享表不是那份设备舰队。
- 网关多副本时 SSE 会话在进程内，跨副本调用需要后续会话亲和，本期单副本语义。
- 审计 `device_id` 只进 JSONL，未加 PG 列。
- 管理台看不到设备在线列表。
- 本机 Agent 形态未做。
- `request_timeout` 对 MCP SSE `/mcp/{server}/sse` 仍走默认 10 分钟，与本期 edge 连接超时分开，不顺手改。
