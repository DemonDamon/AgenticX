# AGW-23 MCP 多版本协议

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw23-mcp-protocol`，提交 `41d8a3172`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

网关 MCP 入站同时承接 `2026-07-28` 无会话路径与 `2025-11-25` / `2025-06-18` / `2025-03-26` / `2024-11-05` 握手路径；入站版本与上游版本各自协商，无法可靠转换的多轮输入结果返回明确错误。

## 2. 根因与证据

对应主规划 E-11、B-09、AGW-23。`handleInitialize` 固定返回 `2024-11-05`，没有 `server/discover`，也没有按请求 `_meta` 分流。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `initialize` 忽略客户端请求版本，固定回 `2024-11-05` | `enterprise/apps/gateway/internal/mcphost/protocol.go` `handleInitialize`，锚点 `"protocolVersion": "2024-11-05"` | 58 至 71 |
| `dispatchRPC` 方法集为 `initialize` / `ping` / `notifications/initialized` / `tools/list` / `tools/call` / `prompts/list` / `resources/list`，无 `server/discover` | 同上 `dispatchRPC`，锚点 `switch req.Method` | 73 至 125 |
| Streamable HTTP 入口只解析 JSON-RPC 后调用 `dispatchRPC(r.Context(), ...)`，不读 `Mcp-Method` / `Mcp-Name` | `enterprise/apps/gateway/internal/mcphost/transport.go` `StreamableHTTPTransport.Handle`，锚点 `resp := host.dispatchRPC(r.Context(), rec, identity, req)` | 22 至 44 |
| HTTP 路由把 Streamable HTTP 交给上述 Handle | `enterprise/apps/gateway/internal/server/mcp_handlers.go` `handleMCPStreamableHTTP` | 73 至 75 |
| 上游 remote-mcp 握手固定发 `protocolVersion: 2024-11-05`，随后 `notifications/initialized` | `enterprise/apps/gateway/internal/mcphost/backend_remote_mcp.go` `ensureSession`，锚点 `"protocolVersion": "2024-11-05"` | 503 至 532 |
| 上游 `tools/call` 只抽取 `content[].text`、`structuredContent`、`isError`，不看 `resultType` / `inputRequests` | 同上 `CallTool`，锚点 `var result struct` | 256 至 306 |
| 上游 `tools/list` 只抽取 `tools[]` 的 name/description/inputSchema/outputSchema | 同上 `ListTools` | 208 至 254 |
| 存量测试：无 `_meta` 的 `tools/call`、无版本的 `initialize`、缺 read scope 的 `tools/list` | `enterprise/apps/gateway/internal/mcphost/integration_test.go` `TestStreamableHTTPDemoEcho`、`TestDispatchInitialize`、`TestStreamableHTTPUnauthorizedScopes` | 15 至 95 |
| 取消链路：传输把 `r.Context()` 传入 `dispatchRPC`，`invokeTool` 再把同一 `ctx` 交给 `backend.CallTool`；remote-mcp 的 `doRPC` 使用 `http.NewRequestWithContext` | `transport.go` 37 行；`protocol.go` 111 行；`host.go` `invokeTool` 221 行；`backend_remote_mcp.go` `doRPC` 579 行 | 见左列 |

协议依据（起草时已核对规范正文）：`2026-07-28` 取消 `initialize` 握手与协议级会话；每请求 `_meta` 必带 `io.modelcontextprotocol/protocolVersion` 与 `io.modelcontextprotocol/clientCapabilities`；服务端必须实现 `server/discover`；普通结果 `resultType` 为 `"complete"`；Streamable HTTP POST 必须带 `Mcp-Method`，`tools/call` 还必须带 `Mcp-Name`；头与正文不一致时 JSON-RPC `-32020` 且 HTTP 400；不支持的版本 JSON-RPC `-32022`；缺必填 `_meta` 为 `-32602` 且 HTTP 400；关闭响应流即取消该请求。

## 3. In scope / Out of scope

### In scope

- 入站版本判定、握手协商、无会话路径、`server/discover`、`resultType`、`_meta` 与 Streamable HTTP 头校验。
- 入站新版结果封装；remote-mcp 上游仍走现有 `2024-11-05` 握手；对 `tools/list`、`tools/call`、`ping` 做最小转换；多轮输入类结果显式失败。
- 客户端断开时沿用现有 `r.Context()` 取消链，并用测试钉住。
- 新增 `protocol_version.go`、`protocol_convert.go` 及对应测试；扩展 `protocol.go`、`transport.go`、`backend_remote_mcp.go`。

### Out of scope

- `host.go` 的配额、策略、审计顺序与 `invokeTool` 实现。
- `internal/relay`、`internal/virtualmodel`、MCP 代理包 `internal/mcp`。
- 把 remote-mcp 上游改成 `2026-07-28` 无会话客户端。
- `subscriptions/listen`、MRTR 服务端主动要输入、`x-mcp-header` 自定义头、官方一致性套件接入。
- SSE 旧传输的会话存储与签名逻辑（`transport_sse.go`）。
- AGW-22 的 Agent 身份字段、AGW-24 工具集。

## 4. 契约引用

本子规划不改主规划第 5 节 C-01 至 C-06 的字段名。实现主规划 AGW-23 的 FR-1 至 FR-4：入站多版本、无会话路径、独立协商与转换、断开即取消。K-4 的 `off|observe|enforce` 不适用于本条：协议版本协商没有观察模式，不支持的版本直接拒绝。

### 4.1 版本协商矩阵

支持集合（入站）：`2026-07-28`、`2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`。

判定顺序（先匹配先生效）：

| 序号 | 条件 | 判定版本 | 路径 |
| --- | --- | --- | --- |
| D1 | `params._meta["io.modelcontextprotocol/protocolVersion"]` 为非空字符串 | 取该字符串 | 见 4.2 |
| D2 | 无 `_meta` 或 `_meta` 无版本字段，且 HTTP 头 `MCP-Protocol-Version` 非空 | 取该头 | 见 4.2 |
| D3 | `method=initialize` 且 `params.protocolVersion` 非空 | 取该字段 | 握手路径 |
| D4 | 以上皆无 | `2024-11-05` | 握手路径（存量客户端） |

补充规则：

- `_meta` 存在但缺少 `io.modelcontextprotocol/protocolVersion`，且请求已因头或方法进入 `2026-07-28` 路径：按缺必填 `_meta` 拒绝，错误码 `-32602`，HTTP 400。
- `_meta` 版本与 `MCP-Protocol-Version` 同时存在且不相等：`-32020` HeaderMismatch，HTTP 400。
- 判定版本不在支持集合：`-32022` UnsupportedProtocolVersion，`data.supported` 为上述五元组，`data.requested` 为请求值。握手路径的 `initialize` 同样拒绝，不回落到 `2024-11-05`。
- 无 `_meta` 且无 `MCP-Protocol-Version`：按旧版 `2024-11-05` 处理。这是存量兼容口径，必须在实现注释与本表 D4 写明。

`initialize` 成功时：请求版本在支持集合且属于握手版本（`2024-11-05` 至 `2025-11-25`）则回显该版本；请求版本为 `2026-07-28` 则 `-32022`（该版本不走握手）；缺省请求版本回 `2024-11-05`。

### 4.2 每版本走哪条路径

| 入站版本 | 生命周期 | 必填 | 成功结果 | 拒绝 |
| --- | --- | --- | --- | --- |
| `2024-11-05` | 握手：`initialize` → `notifications/initialized` → 业务方法 | 无 `_meta`、无 `Mcp-Method` 要求 | 与现网相同，结果不带 `resultType` | 仅沿用现有 JSON-RPC 错误；HTTP 仍 200（`-32029` 仍 429） |
| `2025-03-26` | 同上握手 | 同上；该版本尚未强制 `MCP-Protocol-Version` | `initialize` 回显 `2025-03-26`；业务结果不带 `resultType` | 不支持版本 `-32022` |
| `2025-06-18` | 同上握手 | 若带了 `MCP-Protocol-Version` 则必须是支持集合内的值 | `initialize` 回显 `2025-06-18` | 头值不在支持集合：HTTP 400 + `-32022` |
| `2025-11-25` | 同上握手 | 同 `2025-06-18` | `initialize` 回显 `2025-11-25` | 同 `2025-06-18` |
| `2026-07-28` | 无会话：不依赖 `initialize`；每请求独立处理 | `_meta` 的 protocolVersion 与 clientCapabilities；Streamable HTTP 的 `Mcp-Method`；`tools/call` 的 `Mcp-Name` | 普通结果带 `resultType:"complete"`；`server/discover` 返回 supportedVersions、capabilities、result 内 `_meta.io.modelcontextprotocol/serverInfo` | 见 4.3 |

`2026-07-28` 仍允许 `tools/list`、`tools/call`、`prompts/list`、`resources/list`。`initialize` 与 `ping` 在该版本返回 `-32601`。`server/discover` 在握手版本返回 `-32601`。

### 4.3 拒绝规则（协议层，禁止静默降级）

| 条件 | JSON-RPC code | HTTP（仅 `2026-07-28` 或头校验失败） | message 要点 |
| --- | --- | --- | --- |
| 版本不在支持集合 | `-32022` | 400 | `Unsupported protocol version`，data 含 supported/requested |
| `2026-07-28` 缺 `io.modelcontextprotocol/protocolVersion` 或 `io.modelcontextprotocol/clientCapabilities` | `-32602` | 400 | 写明缺失的 `_meta` 键 |
| `2026-07-28` 缺 `Mcp-Method`，或值与 body.method 不一致 | `-32020` | 400 | `Header mismatch` |
| `2026-07-28` 的 `tools/call` 缺 `Mcp-Name`，或解码后与 `params.name` 不一致 | `-32020` | 400 | `Header mismatch` |
| `Mcp-Name` 使用 `=?base64?...?=` 时先按标准 Base64 解码再比较 | 同上 | 同上 | 同上 |
| `2026-07-28` 调用 `initialize` 或 `ping` | `-32601` | 404 | `method not found` |
| 握手版本调用 `server/discover` | `-32601` | 200（保持旧路径 HTTP 口径） | `method not found` |
| 上游返回 `resultType=input_required` 或非空 `inputRequests` | `-32000` | 200 | `mcp:unconvertible_input_required` |
| 上游 `tools/call` 既无 `content` 也无 `structuredContent`，且不是完整错误对象 | `-32000` | 200 | `mcp:unconvertible_result` |

握手路径（含存量无头请求）的业务错误 HTTP 状态保持现状，避免存量测试从 200 变成 400。

### 4.4 入站新版 → 旧版上游转换表

上游 remote-mcp 继续 `ensureSession` 的 `2024-11-05` 握手，与入站版本无关。echo / openapi / connector 后端没有独立 MCP 版本，入站 `2026-07-28` 只在网关侧封装结果。

| 入站方法（`2026-07-28`） | 上游动作 | 转换 | 失败 |
| --- | --- | --- | --- |
| `server/discover` | 不访问上游 | 本地返回 supportedVersions=五元组、capabilities.tools/prompts/resources（listChanged=false）、`resultType=complete`、`_meta.io.modelcontextprotocol/serverInfo={name:agenticx-gateway-mcp,version:1.0.0}`、`ttlMs=0`、`cacheScope=private` | 无 |
| `tools/list` | 现有 `ListTools`（remote-mcp 仍先握手再 `tools/list`） | 把 `[]Tool` 编成 `{tools:[{name,description,inputSchema}], resultType:complete, ttlMs:0, cacheScope:private}` | 上游若带 `resultType=input_required` 或 `inputRequests`：ListTools 返回错误，dispatch 变成 `-32000` / `mcp:unconvertible_input_required` |
| `tools/call` | 现有 `CallTool` | 把 `CallResult` 编成 `{content,isError,resultType:complete}` | 同上多轮字段；content 与 structuredContent 皆空且无法构成完整结果：`mcp:unconvertible_result` |
| `ping` | 无 | 不转换 | `-32601` |
| `prompts/list` | 无（现网关固定空列表） | `{prompts:[], resultType:complete, ttlMs:0, cacheScope:private}` | 无 |
| `resources/list` | 无（现网关固定空列表） | `{resources:[], resultType:complete, ttlMs:0, cacheScope:private}` | 无 |
| `initialize` | 无 | 不转换 | `-32601` |
| 其它方法 | 无 | 不转换 | `-32601` |

握手版本入站：继续走现有 `dispatchRPC` 结果形状，不附加 `resultType`。remote-mcp 仍用旧握手。若旧版入站碰上上游多轮结果，同样返回 `mcp:unconvertible_input_required`，不把 `inputRequests` 丢弃后假装成功。

`tools/call` 参数只转发 `name` 与 `arguments`。入站 `_meta` 不转发到旧版上游。上游结果里的 `resultType=complete` 可忽略，因为网关会按入站版本重写。

### 4.5 关键决策与不变量

- 入站版本与上游版本独立：入站 `2026-07-28` 不改变 `ensureSession` 发出的 `2024-11-05`。
- 无 `_meta` 的请求保持旧路径，现有 `integration_test.go` 与 `backend_remote_mcp_test.go` 必须继续通过。
- 不改 `host.go`。
- 取消：不新增取消 RPC。`StreamableHTTPTransport.Handle` 已把 `r.Context()` 传入 `dispatchRPC`；客户端断开后该 ctx 取消，remote-mcp 的 `http.NewRequestWithContext` 随之失败。实施时用阻塞 backend 测试复核，不改 `host.go`。
- `jsonRPCRequest.Params` 已是整段 RawMessage，`_meta` 从 params 解析，不改 JSON-RPC 信封字段名。
- `rpcError` 已有 `Data` 字段，`-32022` 的 supported/requested 写入 `error.data`。

## 5. 改动清单

### T-1 版本判定与 initialize 协商

- 位置：新建 `enterprise/apps/gateway/internal/mcphost/protocol_version.go`；修改 `protocol.go` 的 `handleInitialize`（锚点 `"protocolVersion": "2024-11-05"`）与 `dispatchRPC`（锚点 `switch req.Method`）。
- 改之前：`handleInitialize` 固定返回 `2024-11-05`；无版本解析。
- 改之后：
  - 常量：`protocolVersion20260728 = "2026-07-28"` 等五个字符串；`supportedInboundVersions` 切片按新到旧排列。
  - `requestProtocolVersion(req jsonRPCRequest, headerVersion string) (version string, modern bool, rpcErr *rpcError)` 实现第 4.1 节 D1–D4。
  - `handleInitialize` 改为接收 params：解析 `protocolVersion`；支持的握手版本原样回显；`2026-07-28` 或不在集合内则返回对应 rpc 错误；缺省回 `2024-11-05`。capabilities 与 serverInfo 字段保持现有三键。
  - `dispatchRPC` 在 switch 前解析版本；不支持则直接返回错误。`dispatchRPC` 签名保持 `(ctx, rec, identity, req)`，HTTP 头由 transport 写入 `req` 旁路：给 `jsonRPCRequest` 不新增 JSON 字段；transport 调用新函数 `dispatchRPCVersioned(ctx, rec, identity, req, headerVersion)`，旧 `dispatchRPC` 转调 `headerVersion=""`，保证直接调用 `dispatchRPC` 的存量测试仍走 D3/D4。

### T-2 无会话路径、discover、resultType、_meta

- 位置：`protocol.go` `dispatchRPCVersioned`；`protocol_version.go` 的 `handleDiscover`、`requireModernMeta`、`attachModernResult`。
- 改之前：无 `server/discover`；成功结果无 `resultType`。
- 改之后：modern 请求先 `requireModernMeta`；`server/discover` 走 `handleDiscover`；其它成功 map 结果经 `attachModernResult` 写入 `resultType:"complete"`，列表类再写 `ttlMs:0`、`cacheScope:"private"`。modern 的 `initialize`/`ping` 返回 `-32601`。

### T-3 Streamable HTTP 头校验与 HTTP 状态

- 位置：`transport.go` `StreamableHTTPTransport.Handle`（锚点 `parseJSONRPC` 之后、`dispatchRPC` 之前）与 `writeRPCResponse`。
- 改之前：不读 MCP 头；除 `-32029` 外一律 HTTP 200。
- 改之后：读取 `MCP-Protocol-Version`、`Mcp-Method`、`Mcp-Name`（头名大小写不敏感）。判定为 modern 后调用 `validateModernHeaders(req, headers)`，失败则 `writeRPCStatus` 写 400 与 JSON-RPC 错误。modern 的 `-32601` 写 404；`-32602`/`-32020`/`-32022` 写 400。SSE 的 `HandleMessages` 不强制 `Mcp-Method`（旧传输），但仍把空头版本传入 `dispatchRPCVersioned`。`mcp_handlers.go` 不改：它只把 `r` 交给 transport，头校验放在 transport。

### T-4 上游多轮结果显式失败

- 位置：`backend_remote_mcp.go` `ListTools` 与 `CallTool`；新建 `protocol_convert.go` 的 `rejectUnconvertibleResult(raw json.RawMessage) error`。
- 改之前：`CallTool` 忽略未知字段；`ListTools` 在无 tools 时返回空切片。
- 改之后：解析结果后若 `resultType=="input_required"` 或 `inputRequests` 为非空 JSON 数组/对象，返回 `fmt.Errorf("mcp:unconvertible_input_required")`。`CallTool` 在 content 与 structuredContent 皆空、且 `isError` 为 false、且没有可识别完成字段时返回 `mcp:unconvertible_result`。`ensureSession` 的握手版本字符串保持 `2024-11-05`。

### T-5 断开取消复核

- 位置：不改 `host.go`。测试文件新建取消用例，backend 在 `CallTool` 里阻塞直到 `ctx.Done()`。
- 改之前：取消链已存在但无测试钉住。
- 改之后：仅当测试证明 `r.Context()` 取消能传到 backend 时保持生产代码不动；若传输未传 `r.Context()`，只改 `transport.go` 把 context 传入，仍然不改 `host.go`。

### T-6 存量回归

- 位置：不改现有测试断言。实施后跑 `go test ./internal/mcphost/... ./internal/server/... -count=1`。
- 改之前：存量用例不带 `_meta` 与 MCP 头。
- 改之后：这些用例仍走 D4 旧路径。

## 6. FR / NFR / AC

- **FR-1**：WHEN 入站 `initialize` 携带 `2025-11-25` 或 `2025-06-18` 或 `2025-03-26`，THEN 响应 `protocolVersion` 回显该版本；WHEN 请求不带版本且不带 `_meta`，THEN 仍返回 `2024-11-05` 且现有 tools 调用成功。
  - AC-1.1 [init-2025-11-25]：`enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestInitializeEchoes20251125`，`dispatchRPC` 发送 `initialize` 且 `params.protocolVersion=2025-11-25`，断言 result.protocolVersion 等于该值。
  - AC-1.2 [init-2025-06-18]：同文件 `TestInitializeEchoes20250618`，请求版本 `2025-06-18`，断言回显。
  - AC-1.3 [init-2025-03-26]：同文件 `TestInitializeEchoes20250326`，请求版本 `2025-03-26`，断言回显。
  - AC-1.4 [legacy-2024-11-05]：同文件 `TestLegacyInitializeDefault20241105`，无 params 的 `initialize` 断言 `2024-11-05`；并保留 `integration_test.go::TestDispatchInitialize` 通过。
- **FR-2**：WHEN 入站请求 `_meta.io.modelcontextprotocol/protocolVersion=2026-07-28` 且带齐 clientCapabilities 与匹配的 `Mcp-Method`/`Mcp-Name`，THEN 走无会话路径：`server/discover` 返回支持版本列表、capabilities、resultType complete、result._meta.serverInfo；`tools/list` 与 `tools/call` 的普通结果带 `resultType:"complete"`。
  - AC-2.1 [discover-modern]：`protocol_version_test.go::TestServerDiscoverModern`，POST Streamable HTTP，头 `Mcp-Method=server/discover` 与 `MCP-Protocol-Version=2026-07-28`，body 带齐 `_meta`，断言 supportedVersions 含五元组、resultType 为 complete、`_meta.io.modelcontextprotocol/serverInfo.name` 为 `agenticx-gateway-mcp`。
  - AC-2.2 [tools-list-result-type]：同文件 `TestModernToolsListHasResultType`，modern `tools/list` 断言 resultType 为 complete 且 tools 含 echo。
  - AC-2.3 [tools-call-result-type]：同文件 `TestModernToolsCallHasResultType`，modern `tools/call` echo，断言 resultType 为 complete 且文本含 hello-mcp。
  - AC-2.4 [header-method-mismatch]：同文件 `TestModernRejectsMcpMethodMismatch`，body.method 为 tools/list 但 `Mcp-Method` 为 tools/call，断言 HTTP 400 且 error.code 为 -32020。
  - AC-2.5 [header-name-mismatch]：同文件 `TestModernRejectsMcpNameMismatch`，tools/call 的 params.name 为 echo 但 `Mcp-Name` 为 ping，断言 HTTP 400 且 error.code 为 -32020。
  - AC-2.6 [missing-meta]：同文件 `TestModernRejectsMissingClientCapabilities`，`_meta` 只有 protocolVersion，断言 HTTP 400 且 error.code 为 -32602。
  - AC-2.7 [no-meta-legacy]：同文件 `TestNoMetaUsesLegacyPath`，无 `_meta` 的 tools/list 成功且 result 不含 resultType。
- **FR-3**：WHEN 入站为 `2026-07-28` 且后端为 remote-mcp，THEN 上游仍出现 `initialize` 且 protocolVersion 为 `2024-11-05`；`tools/list` 与 `tools/call` 对客户端返回 complete 结果；上游若返回 `input_required` 则客户端收到 `mcp:unconvertible_input_required`。
  - AC-3.1 [inbound-modern-upstream-legacy-list]：`enterprise/apps/gateway/internal/mcphost/protocol_convert_test.go::TestModernInboundListsToolsFromLegacyUpstream`，用现有假上游完成握手后，以 modern 入站 `tools/list`，断言客户端 tools 含 company_search，且假上游 initialize 计数至少为 1。
  - AC-3.2 [inbound-modern-upstream-legacy-call]：同文件 `TestModernInboundCallsToolFromLegacyUpstream`，modern `tools/call` 调 company_search，断言返回文本含 QCC-FAKE-RESULT 且 resultType 为 complete。
  - AC-3.3 [unconvertible-input-required]：同文件 `TestUnconvertibleInputRequired`，假上游 `tools/call` 返回 `resultType=input_required` 与 `inputRequests`，断言错误信息含 `mcp:unconvertible_input_required`，响应不得带空 content 的成功结果。
  - AC-3.4 [legacy-ping-still-works]：`protocol_version_test.go::TestLegacyPingStillWorks`，无 `_meta` 的 ping 返回空 result 且无 error。
- **FR-4**：WHEN Streamable HTTP 请求的 context 被取消，THEN 正在执行的 backend.CallTool 观察到 ctx.Done。
  - AC-4.1 [cancel-on-disconnect]：`protocol_version_test.go::TestStreamableHTTPCancelPropagates`，注入阻塞 backend，启动 Handle 后 cancel request context，断言 backend 在 2 秒内收到取消。
- **FR-5**：WHEN 入站版本为 `1999-01-01` 或不在支持集合，THEN 返回 `-32022`，不得按 `2024-11-05` 继续处理。
  - AC-5.1 [unsupported-meta-version]：`protocol_version_test.go::TestUnsupportedMetaVersionRejected`，`_meta` 版本为 `1999-01-01`，断言 error.code 为 -32022 且 data.supported 含 `2026-07-28`。
  - AC-5.2 [unsupported-initialize-version]：同文件 `TestUnsupportedInitializeVersionRejected`，initialize 请求 `1999-01-01`，断言 error.code 为 -32022，result 为空。
- **FR-6**：WHEN 存量客户端按无 `_meta`、无 MCP 头的旧报文调用 demo echo，THEN 调用成功，行为与升级前一致。
  - AC-6.1 [legacy-suite]：`enterprise/apps/gateway/internal/mcphost/integration_test.go::TestStreamableHTTPDemoEcho` 在无 `_meta` 条件下仍成功。
- **NFR-1**：存量 `2024-11-05` 测试与 remote-mcp 握手顺序测试保持通过；不改 `host.go`。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | init-2025-11-25 | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestInitializeEchoes20251125 | initialize 回显 2025-11-25 |
| AC-1.2 | init-2025-06-18 | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestInitializeEchoes20250618 | initialize 回显 2025-06-18 |
| AC-1.3 | init-2025-03-26 | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestInitializeEchoes20250326 | initialize 回显 2025-03-26 |
| AC-1.4 | legacy-2024-11-05 | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestLegacyInitializeDefault20241105 | 缺省 initialize 返回 2024-11-05 |
| AC-2.1 | discover-modern | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestServerDiscoverModern | discover 含五版本、complete、serverInfo |
| AC-2.2 | tools-list-result-type | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestModernToolsListHasResultType | tools/list 带 resultType complete |
| AC-2.3 | tools-call-result-type | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestModernToolsCallHasResultType | tools/call 带 resultType complete |
| AC-2.4 | header-method-mismatch | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestModernRejectsMcpMethodMismatch | HTTP 400 且 code -32020 |
| AC-2.5 | header-name-mismatch | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestModernRejectsMcpNameMismatch | HTTP 400 且 code -32020 |
| AC-2.6 | missing-meta | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestModernRejectsMissingClientCapabilities | HTTP 400 且 code -32602 |
| AC-2.7 | no-meta-legacy | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestNoMetaUsesLegacyPath | 无 _meta 的 tools/list 无 resultType |
| AC-3.1 | inbound-modern-upstream-legacy-list | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/protocol_convert_test.go::TestModernInboundListsToolsFromLegacyUpstream | 入站 modern 列出上游工具且上游仍握手 |
| AC-3.2 | inbound-modern-upstream-legacy-call | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/protocol_convert_test.go::TestModernInboundCallsToolFromLegacyUpstream | 入站 modern 调上游工具成功且 complete |
| AC-3.3 | unconvertible-input-required | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/protocol_convert_test.go::TestUnconvertibleInputRequired | 错误含 mcp:unconvertible_input_required |
| AC-3.4 | legacy-ping-still-works | REQ | T-6 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestLegacyPingStillWorks | 旧路径 ping 成功 |
| AC-4.1 | cancel-on-disconnect | REQ | T-5 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestStreamableHTTPCancelPropagates | backend 观察到 ctx 取消 |
| AC-5.1 | unsupported-meta-version | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestUnsupportedMetaVersionRejected | code -32022 且 supported 含新版本 |
| AC-5.2 | unsupported-initialize-version | REQ | T-1 | enterprise/apps/gateway/internal/mcphost/protocol_version_test.go::TestUnsupportedInitializeVersionRejected | initialize 不支持版本返回 -32022 |
| AC-6.1 | legacy-suite | REQ | T-6 | enterprise/apps/gateway/internal/mcphost/integration_test.go::TestStreamableHTTPDemoEcho | 无 _meta 的 echo 调用成功 |

## 7. 测试命令

先写失败测试，确认红灯后再改生产代码。全量验收：

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./internal/mcphost/... ./internal/server/...
```

分版本命令：

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... -run 'TestLegacyInitializeDefault20241105|TestStreamableHTTPDemoEcho|TestLegacyPingStillWorks|TestNoMetaUsesLegacyPath' -count=1
cd enterprise/apps/gateway && go test ./internal/mcphost/... -run 'TestInitializeEchoes20250326' -count=1
cd enterprise/apps/gateway && go test ./internal/mcphost/... -run 'TestInitializeEchoes20250618' -count=1
cd enterprise/apps/gateway && go test ./internal/mcphost/... -run 'TestInitializeEchoes20251125' -count=1
cd enterprise/apps/gateway && go test ./internal/mcphost/... -run 'TestServerDiscoverModern|TestModernToolsListHasResultType|TestModernToolsCallHasResultType|TestModernRejects' -count=1
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./internal/mcphost/... ./internal/server/...`

## 8. 回滚方式

回退本子规划对应提交，即恢复 `initialize` 固定返回 `2024-11-05`、无 `server/discover`、无头校验。无数据库迁移。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/gateway/internal/server/mcp_handlers.go
```

- 不得碰：`enterprise/apps/gateway/internal/mcphost/host.go` 的配额、策略、审计顺序；`internal/relay/**`；`internal/virtualmodel/**`；`internal/mcp/**`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 主规划 AC 要求官方一致性测试或官方 SDK 按版本跑一轮。本仓库网关模块没有该套件，本期用进程内 Go 测试覆盖五版本行为，官方套件留待后续接入。
- `2026-07-28` 的 `subscriptions/listen`、MRTR 服务端、`x-mcp-header` 未实施。
- remote-mcp 上游客户端仍只发 `2024-11-05` 握手。
