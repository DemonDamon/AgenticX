# ED-029 企查查腿：远程 MCP 执行面（假服务器离线可驱动）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`，提交 `45587190ccafcf9fef0e78c88ed581c8edab690c`（2026-12-16，起草前已在该树 `git merge --ff-only integration/enterprise-delivery` 快进至此）；本计划文件落在 07-integration 工作树分支 `integration/enterprise-delivery`、同一提交。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；本轮不写产品代码、不提交。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- **D-ROUTE（执行面路线，探针定格）**：企查查是远程 MCP 服务器（端点 `https://agent.qcc.com/mcp/company/stream`），不是 REST 上游。起草时探针（第 2 节末）证明既有 `ConnectorBackend` 静态动作路线只能搬运 JSON-RPC 信封、不能做 MCP 发现与会话。推荐 **R1（新后端）**：在 mcphost 新增 `remote-mcp` backend 作为 MCP 客户端代理——`ListTools` 走上游 `tools/list`、`CallTool` 走上游 `tools/call`，负责 `initialize` 握手、`Mcp-Session-Id` 会话与 OAuth 令牌。否决 **R2（静态信封动作）**：定义里每动作以 `bodyField` 透传整封 JSON-RPC，调用方须自拼信封、自解嵌套 `result`，且无会话时被会话型服务器拒绝（探针 P2/P3）；**R3（桌面个人面冒充企业面）**否决：`stub:qichacha` 的桌面 `mcp_url` 消费链是个人端，本条企业执行面不复用其存储（第 2 节个人面锚点）。
- **D-AUTH-QCC（令牌形状，真实段阻塞项）**：仓内没有任何 `agent.qcc.com` 的令牌端点/grant 证据（只有目录行 `auth=mcp_oauth` 与桌面提示 `oauth_dcr`，见第 2 节）。推荐 **A1**：本条定义按 `oauth2` + `client_credentials` 表单形状落盘（仓内既有执行器与连接录入路径可直接承载、零挂钩），令牌 URL 先置与端点同域的占位字面量并在定义 `description` 明示「待真实段确认」；离线探针与测试只证明机器形状，**不宣称企查查真实支持该 grant**。若真实段（另行授权后）发现须 `authorization_code`（用户 OAuth），则触发第 5.4 节条件文件组的挂钩（连接录入补 `refresh_token` intake），未触发时该组文件零改动。
- **D-TRANSPORT（传输）**：只做 streamable HTTP（POST 单端点，含 `application/json` 与 `text/event-stream` 两种响应帧）。旧式 SSE 双通道（GET `/sse` 建连 + POST `/messages`）本期不做——企查查端点路径 `/mcp/company/stream` 与个人面既有远程消费的 `streamable_http` 优先序一致（第 2 节锚点）； SSE 帧支持只指 streamable 响应以事件流返回时的解析，不建订阅通道。
- **D-DEF（定义动作语义）**：企查查定义 JSON 只承载 `baseUrl` 与 `auth` 规格（供连接录入与令牌形状使用），`actions` 放单条声明性动作 `qichacha.mcp_stream`（POST `/mcp/company/stream`）仅为满足模型 `Validate` 的非空要求并留档端点；`remote-mcp` backend 的工具面来自上游 `tools/list` 实时发现，不读定义 `actions` 执行。真实工具名清单待真实段发现后另行决定是否回填声明（本条不虚构工具名）。
- **D-SEED（登记方式）**：本实施不建登记代码。激活时由运维按第 5.3 节把三行数据（`connector_definitions` 定义行、`mcp_servers` 入口行、`connector_connections` 连接行）登记进目标租户（数据行，非 DDL、非迁移）。否决：启动 seed 代码（新代码路径，超最小构建）、走 OpenAPI 导入面（导入面丢 oauth2，ED-028 已证）。

## 1. Goal

清单第 29 行「微信、腾讯会议、企查查连接器」三腿中，只补企查查腿的企业执行面：登记一条 `qichacha` 连接器定义（`stub:qichacha` 目录行在桌面/运行时目录保持不变），在企业网关 mcphost 新增 `remote-mcp` 代理 backend，使托管面 `tools/list` 能发现假企查查服务器的 `company_search` 工具、`tools/call` 能完成会话握手后的调用往返与结果映射，全程离线（假 MCP 服务器 + 内存替身）。微信腿与腾讯会议腿的真实账号段、以及企查查的真实账号段（真实 OAuth、真实 `agent.qcc.com` 工具发现）全部保持 `blocked`，不在本条范围、不重新划界。

## 2. 根因与证据

对应总规划 ED-029 与清单第 29 行；ED-029 本体（`.cursor/plans/2026-12-16-ed-029-extra-connectors.plan.md`）已把企查查钉在目录行层（`offline_pin`），其第 2 节明示企查查腿远程 MCP OAuth 授权与工具发现归真实段。本条是 ED-029 的跟进子规划，只补执行面：ED-028 已建的通用连接器定义 + Go mcphost 派发之上，是否存在远程 MCP 的客户形态。结论：托管面是「服务器宿主」而非「MCP 客户端」，故需新后端（探针证据见本节末）。

```mermaid
flowchart LR
  caller["托管面 tools/call 调用"] --> host["Host.invokeTool 配额/策略/审计"]
  host -->|backend_type=remote-mcp| proxy["RemoteMCPBackend 新增"]
  proxy --> session["initialize 握手 + Mcp-Session-Id 会话"]
  session --> upstream["假企查查 streamable HTTP tools/list, tools/call"]
  token["OAuth 令牌表单交换/缓存"] --> proxy
  cred["租户连接 Reveal 凭据"] --> token
  defn["qichacha.json 定义行 + mcp_servers 入口行"] -.->|"ListDefinitions / Registry"| proxy
```

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 企查查目录行（运行时侧）：`id=stub:qichacha`、`kind=mcp`、`auth=mcp_oauth`、`category=crm`、`wired=true`、`create_via=mcp_url`、`mcp_url=https://agent.qcc.com/mcp/company/stream` | `agenticx/runtime/connector_templates.json` | 402 至 411 |
| 桌面镜像同行：`authFormHint=oauth_dcr`、`docsUrl=https://agent.qcc.com/guide`；既有 parity/OAuth 测试只钉目录字段，不证明任何执行 | `desktop/src/components/settings/connectors/connector-supply.ts` 常量 `CONNECTOR_SUPPLY` 的 `stub:qichacha` 条目；`ed029-connector-rows.test.ts`、`mcp-oauth.test.ts` | supply 619 至 630 |
| 全仓检索 `qichacha`：命中只有上述两处目录行、图标资产、locale 文案与 ED-029 计划；无原生执行器、无工具名清单、无令牌端点证据 | 只读检索结果（起草时） | 2026-12-17 起草时 |
| mcphost 是托管宿主：`Host.dispatchRPC` 应答下游 `initialize`/`tools/list`/`tools/call`，工具面来自所选 backend 的 `ListTools`、调用走 `invokeTool`（配额→`mcp_tool` 策略→backend→审计） | `enterprise/apps/gateway/internal/mcphost/protocol.go` 函数 `dispatchRPC`；`host.go` 函数 `invokeTool` | protocol 74 至 118；host 162 至 227 |
| backend 注册面只有三类：`echo`/`openapi`/`connector`；`NewBackend` 对其余值直接报错 `unsupported backend_type`；`Host.backendFor` 先查表未中回落 `NewBackend` | `enterprise/apps/gateway/internal/mcphost/backend.go` 常量与函数 `NewBackend`；`host.go` 函数 `NewHost`/`backendFor` | backend.go 7 至 23；host 38 至 63、229 至 237 |
| `ConnectorBackend.ListTools` 返回 `connectorapi.Definitions()` 的 5 个固定发现工具（`list_apps`/`list_connections`/`search_actions`/`get_action_guide`/`execute_action`），与任何租户定义无关；`CallTool` 按租户取定义建目录、经 `NewTools(...).Call` 执行 HTTP 动作 | `enterprise/apps/gateway/internal/mcphost/backend_connector.go` 函数 `ListTools`/`CallTool` | 48 至 102 |
| 连接器动作模型只有 HTTP 形状：`Action.http{method,path,query,headers,bodyField}`，动作校验只查 id 前缀/标题/类型词汇/方法字母/路径斜杠；`bodyField` 非空时请求体取 `input[field]` 原样 | `connector-runtime/internal/model/model.go` 类型 `Connector`/`Action`/`HTTPAction`/`AuthSpec`/`OAuth2Auth`；`connector-runtime/internal/executor/executor.go` 函数 `render` | model 44 至 108、230 至 246；executor 344 至 361 |
| 执行器 OAuth2 既有形状：`client_credentials` 表单（`grant_type/client_id/client_secret/scope`，basic 可选）与 `authorization_code` 的 `refresh_token` 刷新；令牌进程内缓存、401 强制重取一次；`json_app_credentials` 为飞书专用样式 | `connector-runtime/internal/executor/auth.go` 函数 `oauthToken`/`oauthTokenJSONAppCredentials`、类型 `tokenCache` | 90 至 270 |
| 企业连接录入：`CreateConnection` 的 oauth2 分支要求 `ClientID`+`ClientSecret` 并加密入 PG；输入结构与 DTO 均无 `refresh_token` 字段；轮转只支持 api_key | `enterprise/apps/gateway/internal/connectorstore/connections.go` 类型 `CreateConnectionInput`、函数 `CreateConnection`/`RotateConnectionSecret`；`enterprise/apps/gateway/internal/server/connector_handlers.go` 类型 `connectionCreateRequest` | connections 24 至 32、150 至 185；handlers 159 至 166 |
| 凭据信封形态已有全字段：`Secret{APIKey, AccessKeyID, SecretKey, ClientID, ClientSecret, RefreshToken}`，JSON 序列化后 AES-GCM 入 `encrypted_secret`，`Reveal` 时才解密 | `connector-runtime/internal/connection/connection.go` 类型 `Secret`；`connections.go` 函数 `Reveal`/`encryptSecret` | connection 23 至 30；connections 87 至 112、272 至 281 |
| 托管服务器注册面：`mcp_servers(tenant_id, name, transport, backend_type, backend_config, required_scopes, status, rate_limit, published_version_id)`，`Registry.GetByName` 按租户+名加载并解 `backend_config`；连接器入口行由 `EnsureConnectorServer` 幂等保障（`name=connector, backend_type=connector`） | `enterprise/apps/gateway/internal/mcphost/registry.go` 函数 `GetByName`/`applyToolSurface`；`enterprise/apps/gateway/internal/connectorstore/admin.go` 函数 `EnsureConnectorServer` | registry 28 至 64；admin 29 至 52 |
| OpenAPI backend 是「配置驱动后端」的先例：工具面可来自已发布版本行或 `backend_config` 内规格，调用按 `base_url` 拼请求并经 egress 守护客户端出网，`base_url` 校验为 http(s) 绝对地址 | `enterprise/apps/gateway/internal/mcphost/backend_openapi.go` 函数 `ListTools`/`CallTool`/`NewOpenAPIBackend` | 26 至 34、88 至 160 |
| 个人面远程 MCP 消费（非企业面）：按 `server.transport` 选 `streamable_http`（http）或 `sse`，以编译后 MCP 客户端 SDK 连接、自带 Bearer 凭据；其存储与企业 PG 连接行无共享路径 | `agenticx/managed/mcp_session.py` 会话装配段 | 160 至 185 |
| 既有测试范式可直接复用：`fakeConnectorStore`/`fakeAPIConnections` 同包替身、httptest 环回假上游、`connectorRecord()` 记录构造、结果不含凭据断言、ED-028 飞书测试的定义装载与上游录制形状 | `enterprise/apps/gateway/internal/mcphost/backend_connector_test.go`、`backend_connector_feishu_test.go` | test 20 至 87；feishu test 40 至 117 |

**探针证据（起草时进程内实测，探针文件跑后已删除，05 树 `git status` 复核干净）：** 在 mcphost 包内临时测试以 httptest 假 MCP 服务器（`initialize` 发 `Mcp-Session-Id`、表单令牌端点、`tools/list` 返回 `company_search`、`tools/call` 回文本，Bearer 须为假令牌）驱动既有面，结果定格如下（HEAD `45587190c`）：

- **P1 发现面不存在**：`ConnectorBackend.ListTools` 输出恰为 `[list_apps list_connections search_actions get_action_guide execute_action]`，`company_search present=false`。即静态定义登记后托管面发现不到上游工具，与「`ListTools` 发现返回假企业搜索工具」的验收形状直接冲突。
- **P2 宽容假服务器下静态信封可搬运**：单动作 `qichacha.mcp_call`（POST `/mcp/company/stream`，`bodyField=rpc`）在宽容模式下，`tools/list` 与 `tools/call` 信封均往返成功：结果 `body` 原样嵌入上游 JSON-RPC 响应（含 `result.tools[0].name=company_search` 与文本 `QCC-FAKE-RESULT keyword=Acme tool=company_search`），OAuth 表单令牌交换生效。此路要求调用方自拼整封信封、自解两层嵌套，协议语义泄漏给调用方。
- **P3 会话型假服务器下静态路失败**：同一调用在要求 `Mcp-Session-Id` 的严格模式下返回工具级错误：`上游返回 404: ... "session not found"`。执行器单发无状态（无 `initialize` 前置、无响应头捕获与回填通道），对会话型 streamable 服务器不可用；真实 `agent.qcc.com` 是否会话型离线未知，不可赌宽容。
- **P4 新后端类型不存在**：`NewBackend("remote-mcp")` 与 `Host.backendFor(backend_type=remote-mcp)` 均报错 `mcphost: unsupported backend_type "remote-mcp"`。

载体结论（一句话）：企查查执行面走 **新增 `remote-mcp` 代理 backend + `qichacha` 定义行 + `mcp_servers` 入口行** 三件套；定义行沿用 ED-028 的 `definitions/*.json` 种子文件位置与 `ParseConnector` 校验，不进 standalone builtin 目录（企业网关不读，ED-028 已证）、不走 OpenAPI 导入面（丢 oauth2）、不动桌面目录行与运行时模板（个人面口径不变）。

## 3. In scope / Out of scope

### In scope

- 新增种子定义 `enterprise/apps/gateway/internal/connectorstore/definitions/qichacha.json`：`id=qichacha`、`baseUrl=https://agent.qcc.com`、`auth.type=oauth2`（`grant=client_credentials` + 占位 `tokenUrl`，见 D-AUTH-QCC），单条声明性动作 `qichacha.mcp_stream`（第 5.1 节全文写死）。
- 新增 `remote-mcp` backend：`enterprise/apps/gateway/internal/mcphost/backend_remote_mcp.go`（MCP 客户端代理：会话握手、`tools/list` 发现、`tools/call` 映射、OAuth 令牌、streamable 双帧解析），并在 `backend.go` 登记类型常量与 `NewBackend` 分支、`host.go` 的 `NewHost` 装配段注册（第 5.2 节）。
- 新增离线测试 `enterprise/apps/gateway/internal/mcphost/backend_remote_mcp_test.go`：以会话型假 MCP 服务器（httptest）驱动发现与调用往返、会话过期重握手、缺连接门控、秘密不外泄（第 6 节 FR-1 至 FR-6）。
- 入口行登记口径写死在第 5.3 节（`mcp_servers` 行字段），本实施不写登记代码、测试以内存 `ServerRecord` 驱动（既有范式）。

### Out of scope

- 微信腿、腾讯会议腿的一切（真实账号段保持 `blocked`，不重新划界）；企查查真实段：不连 `agent.qcc.com`、不用真实凭据、不做真实 OAuth 授权、不以真实工具发现为准——离线通过上限是「假服务器可驱动」，清单第 29 行不划线（第 4 节）。
- 桌面目录行与运行时模板（`connector_templates.json` 的 `stub:qichacha`、`connector-supply.ts` 镜像、parity/OAuth 测试）零改动；个人面远程 MCP 消费链（`mcp_session.py`）零改动。
- 旧式 SSE 双通道传输、服务端主动通知（GET 流订阅）、分页 `nextCursor` 续拉（`tools/list` 大目录分页）——`tools/list` 只取第一页结果，分页列为后续项。
- 宿主 connector 阶段策略对远程工具的动作级扩展（`invokeTool` 既有 `mcp_tool` 阶段策略对参数 JSON 保持生效，本条不新增阶段、不改 `host.go` 策略段逻辑，只在装配段注册新 backend）。
- `authorization_code` 的 `refresh_token` 录入与轮转回写挂钩（第 5.4 节条件组，D-AUTH-QCC 的 A1 档下不触发）；连接器轮转 `RotateConnectionSecret` 不动。

## 4. 契约引用

实现 ED-029 企查查腿的执行面（ED-029 第 2 节真实段三行中的企查查行之离线部分），记账口径沿用 ED-029 第 4 节冻结的四段 `reason` 形态，本条只在企查查腿内增加执行面分段，不改他腿分段：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-029/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`；本条离线用例通过只允许 `reason` 的企查查腿第一段记可驱动结论，企查查 `real_account:blocked`、微信与腾讯两腿整段、末段 `sheet=yellow` 恒不变，故整条 `status` 恒 `blocked`（与 ED-029 同口径，不冒充全条通过）。
- C-02/C-03：本条不发生跨端联验与目标环境取样，不产出 `task.json`/`environment.json`。

既有字符串原样沿用、不新造同义名：backend 类型串 `remote-mcp`（本条新增的类型值，登记于 `backend.go` 常量）、托管工具名 `tools/list`/`tools/call`、错误文本口径 `remote-mcp backend: ...`（与 `connector backend: ...` 同族）、结果类型 `CallResult`（`Content` 为 `ContentBlock{Type:"text"}` 列表、`IsError` 布尔）与上游 `result.content[].text` 的映射口径（`protocol.go` 的 `tools/call` 结果形状不变）。上游错误码（JSON-RPC `error.code/message`、HTTP 状态）只进结果文本的错误描述，不回显响应体中可能的凭据字段（沿用执行器 `auth.go` 的不回显原则）。

范围标签定格（连接 `granted_scopes` 与企业连接行比对；`remote-mcp` backend 按连接存在性与文件样式调用，scope 粒度与 ED-028 同口径只作连接级集合，真实工具级授权归真实段）：

| 面 | 串 | 口径 |
| --- | --- | --- |
| 连接 `granted_scopes`（假连接） | `["qichacha.mcp.read"]` | 测试替身定格值；真实授权粒度待真实段确认，本条不断言 |
| backend 配置键 | `url`、`transport`、`connection_id`、`connector_id` | `backend_config` JSON 的四键（第 5.3 节），其余键忽略 |

**迁移裁决：不需要任何迁移。** 证据：`mcp_servers` 表与 `connector_definitions`/`connector_connections` 两表已在既有迁移建好（ED-028 第 4 节已证 0051/0025 与 `mcp_servers` 的 0016/0027），`backend_type` 是自由 `varchar(32)`、`backend_config` 是 JSON 列，新值 `remote-mcp` 与新配置键都是数据行内容；D-SEED 的登记是数据行操作，不产生迁移文件。

## 5. 改动清单

### 5.1 新增种子定义：`enterprise/apps/gateway/internal/connectorstore/definitions/qichacha.json`

- 位置：与 `feishu.json` 同目录（`connectorstore` 包旁，定义落 PG 的属主包）；内容为 `model.Connector` 的 JSON 形态，`connectorapi.ParseConnector` 直接校验。不放 `connector-runtime/internal/connectors/definitions/`（企业网关不读，ED-028 载体结论一）。
- 令牌端点占位说明（诚实标注，实施时不得把占位写成已证事实）：仓内无 `agent.qcc.com` 令牌端点证据，下文 `tokenUrl` 取同域占位字面量 `https://agent.qcc.com/oauth/token`，仅为让定义通过 `validateEndpointURL` 并给假服务器同形状测试一个锚点；定义 `description` 明示「令牌端点与 grant 待真实段确认」。真实段确认后只改本 JSON 数据（不改代码），并把确认结论写进实施记录。假上游回执永不作为真实授权形状的证据。
- 改之前：无此文件；企业面无 `qichacha` 定义行，`CreateConnection` 对该 id 必然 `连接器不存在`。
- 改之后（全文写死）：

```json
{
  "id": "qichacha",
  "displayName": "Qichacha",
  "description": "企查查远程 MCP 连接器（streamable HTTP 上游 https://agent.qcc.com/mcp/company/stream；令牌端点与 grant 待真实段确认，见 ED-029 跟进子规划 D-AUTH-QCC）",
  "categories": ["enterprise", "crm"],
  "baseUrl": "https://agent.qcc.com",
  "auth": {
    "type": "oauth2",
    "oauth2": {
      "grant": "client_credentials",
      "tokenUrl": "https://agent.qcc.com/oauth/token"
    }
  },
  "actions": [
    {
      "id": "qichacha.mcp_stream",
      "title": "企查查远程 MCP 入口（声明性）",
      "description": "远程 MCP 端点声明：实际工具发现与执行由 mcphost remote-mcp backend 按上游 tools/list 与 tools/call 代理，本动作不经 ConnectorBackend 执行",
      "operationType": "read",
      "requiredScopes": ["qichacha.mcp.read"],
      "inputSchema": {
        "type": "object",
        "properties": {
          "tool": {"type": "string", "description": "上游 MCP 工具名（由 tools/list 发现）"},
          "arguments": {"type": "object", "description": "上游工具参数对象"}
        },
        "required": ["tool", "arguments"]
      },
      "http": {"method": "POST", "path": "/mcp/company/stream"}
    }
  ]
}
```

要点说明（避免实施时误改）：`baseUrl` 取端点同域根、`http.path` 与目录行 `mcp_url` 的路径段一致，两处路径字面须在测试里同源断言（FR-1）。声明动作的 `http` 只作端点留档，`remote-mcp` backend 不执行它；若实施者发现 `ConnectorBackend` 意外执行了该动作，说明登记路径走错了面，停工回报，不现场改路由。

### 5.2 新增远程 MCP 代理后端：`enterprise/apps/gateway/internal/mcphost/backend_remote_mcp.go`

- 位置：与 `backend_connector.go`/`backend_openapi.go` 同包；复用同包既有缝隙 `ConnectorStore` 接口（`backend_connector.go` 第 22 至 25 行，不新定义接口）、`textResult`（`backend.go`）、`ServerRecord.BackendConfig`（`registry.go` 解出）。`Host` 与协议分发零逻辑改动（只在装配段加一行注册，见下）。
- 改之前：`backend_type` 只有 `echo`/`openapi`/`custom-go`(未实现)/`connector`；远程 MCP 服务器在企业面无任何客户端形态（探针 P4）。
- 改之后（结构与流程写死，行号以第 2 节锚点为准）：

```text
const BackendRemoteMCP = "remote-mcp"（登记在 backend.go 常量块，与 BackendConnector 并列）

type RemoteMCPBackend struct {
    store    ConnectorStore                  // 凭据解析（ConnectionsFor/Reveal），可为 nil
    client   *http.Client                    // 出网客户端；生产为 egress 守护客户端，测试注入 httptest 客户端
    logger   *slog.Logger
    mu       sync.Mutex
    sessions map[string]*remoteMCPSession    // key = tenantID + "|" + serverName + "|" + connectionID
    tokens   map[string]remoteMCPToken       // key 同上加 clientID 指纹；access + expiry
}
type remoteMCPSession struct { id string }    // Mcp-Session-Id；空 = 未握手

func NewRemoteMCPBackend(store ConnectorStore, client *http.Client, logger *slog.Logger) *RemoteMCPBackend
    // client 为 nil 时用默认 http.Client{Timeout: 30s}（与 executor 默认超时同口径）

func (b *RemoteMCPBackend) Name() string → 返回 BackendRemoteMCP

func (b *RemoteMCPBackend) ListTools(ctx, rec) ([]Tool, error)
    // 取 url/connection（同 CallTool 前置）；ensureSession 后 doRPC("tools/list", {})
    // result.tools[] 逐项映射 Tool{Name, Description, InputSchema 原样 raw}
    // 上游/会话失败返回 error（宿主映射为 JSON-RPC -32603，与 OpenAPI backend 同口径）

func (b *RemoteMCPBackend) CallTool(ctx, rec, name, args) (CallResult, error)
    // 前置同上；doRPC("tools/call", {"name": name, "arguments": args})
    // result.content[] 仅 text 块逐块映射 ContentBlock；result.structuredContent 存在时
    // 追加一块 text（其 JSON 紧凑序列化）排在文本块之后；IsError 取 result.isError
    // 上游 JSON-RPC error → textResult(message 文本, true)，只带 message 不回显完整响应体

前置解析（remoteConfig(rec)）:
    rec 为 nil → 错误 "remote-mcp backend: nil server"
    url = rec.BackendConfig["url"]（非空、http(s) 绝对地址、无 userinfo，校验口径同 backend_openapi.go）
    transport = rec.BackendConfig["transport"]，缺省 "streamable-http"；其余值 → 错误（旧式 sse 本期不支持）
    connection_id = rec.BackendConfig["connection_id"]（非空）
    connector_id = rec.BackendConfig["connector_id"]，缺省 "qichacha"（连接投影的 ConnectorID 须与之相等，
        不等视为连接不可用——防跨连接器凭据错配，口径同 ConnectorBackend 的连接解析）

凭据与令牌（accessToken(ctx, rec, cfg, secret)）:
    store 为 nil 或 Reveal 失败 → textResult("remote-mcp backend: 连接凭据不可用", true)（CallTool 路径），零上游调用
    定义取向：从 store.ListDefinitions 中找 connector_id 对应定义取 Auth.OAuth2 规格；
        找不到定义 → 同上「不可用」文本（定义行是令牌形状的事实源，不在代码里写死端点）
    grant=client_credentials：表单 POST {grant_type, client_id, client_secret[, scope]} → {access_token, expires_in}
    grant=authorization_code：表单 POST {grant_type=refresh_token, refresh_token, client_id?, client_secret?}
        （调用方可达——Reveal 的 Secret 已有 RefreshToken 字段；录入 intake 缺口见第 5.4 节）
    令牌缓存：进程内 map，过期前 30s 判失效（与 core tokenCache 同口径）；401 触发时丢弃并重取一次
    令牌端点非 2xx 或无 access_token → 只回 error 码与描述（截断 200 字），不回显响应体

会话（ensureSession / doRPC）:
    无会话或会话已失效标记时：POST initialize
        {jsonrpc:"2.0", id:<递增>, method:"initialize",
         params:{protocolVersion:"2024-11-05", capabilities:{}, clientInfo:{name:"agenticx-gateway-mcp", version:"1.0.0"}}}
        头带 Authorization/Accept；从响应头 Mcp-Session-Id 取会话 id（无此头 = 无状态服务器，session.id 留空）
        随后 POST notifications/initialized（无 id），期望 202，其响应体忽略
    tools/list、tools/call 的 POST 头：Authorization: Bearer <token>、
        Accept: application/json, text/event-stream、Content-Type: application/json、
        Mcp-Session-Id: <会话 id>（非空时）
    响应解析双帧：Content-Type 含 text/event-stream → 按行收集 data: 负载、逐行 JSON 解码，
        取 id 与请求 id 相等的信封（无匹配取最后一个含 result/error 的信封）；
        否则单体 JSON 解码。解码失败 → 工具级错误文本（CallTool）/ error（ListTools）
    会话失效自愈：RPC 或 HTTP 指示会话不存在（HTTP 404 且已握手）→ 清该会话、重走握手、原请求重试恰一次；
        第二次仍失败 → 按错误映射返回，不循环
    并发：同一会话 key 的握手与调用经 per-key 互斥串行（map + sync.Mutex 保护结构，调用本身不加全局锁）
```

- 注册接线（两处，各一行级改动）：
  - `backend.go`：常量块加 `BackendRemoteMCP = "remote-mcp"`；`NewBackend` 的 switch 加 `case BackendRemoteMCP: return NewRemoteMCPBackend(nil, nil, nil), nil`（无存储回落只为让 `backendFor` 不报错，实际调用走「凭据不可用」文本，与 ConnectorBackend 的 nil 存储口径一致）。
  - `host.go` 的 `NewHost` 装配段：在既有「有库才注册 ConnectorBackend」的同一 `if handle != nil` 块内加 `h.backends[BackendRemoteMCP] = NewRemoteMCPBackend(connectorstore.New(handle, logger), egressClient, logger)`，其中 `egressClient` = `egress.NewHTTPClient(&http.Client{Timeout: 30 * time.Second}, egress.ModeFromEnv(), egress.AllowlistFromEnv(), nil)`（与 OpenAPI backend 同装配口径，`backend_openapi.go` 第 26 至 34 行同形状）。无库时不注册、走 `NewBackend` 回落。
- 五处接线之外（`protocol.go` 分发、`invokeTool` 策略/审计、`registry.go` 加载、`ConnectorBackend`、执行器）零改动；若实施中发现结论与代码不符而必须再扩，停工回报、不自行追加。

### 5.3 入口行登记口径（数据行，非代码）

激活时由运维为每个启用租户登记（测试不写 PG，本节只是登记规格）：

```text
connector_definitions: tenant_id=<租户>, connector_id=qichacha,
  definition=<第 5.1 节 JSON 原文>, status=active
mcp_servers: name=qichacha, display_name=企查查,
  transport=streamable-http, backend_type=remote-mcp,
  backend_config={"url":"https://agent.qcc.com/mcp/company/stream",
                  "transport":"streamable-http",
                  "connection_id":"<该租户企查查连接 id>",
                  "connector_id":"qichacha"},
  status=active
connector_connections: 经既有 CreateConnection oauth2 路径录入
  （ClientID/ClientSecret + granted_scopes=["qichacha.mcp.read"]，真实 scope 待真实段）
```

登记后下游经 `/mcp/qichacha/streamable-http` 调用（`registryEntryFromRecord` 的端点拼法既有）。`EnsureConnectorServer`（只保障 `connector` 入口行）不动。

### 5.4 D-AUTH-QCC=A2 时才可动的条件文件组（不在第 9 节主清单内）

仅当真实段结论要求 `authorization_code` 且批准补录入挂钩时，各文件改动意图（精确落点）：

- `enterprise/apps/gateway/internal/connectorstore/connections.go` 类型 `CreateConnectionInput` 加 `RefreshToken`；`CreateConnection` 的 oauth2 分支在 `authorization_code` 定义下额外要求 `RefreshToken` 非空，加密信封写 `ConnectionSecret{ClientID, ClientSecret, RefreshToken}`；`client_credentials` 定义维持现状只存两字段。
- `enterprise/apps/gateway/internal/server/connector_handlers.go` 类型 `connectionCreateRequest` 与函数 `handleConnectionCreate` DTO 加 `refresh_token` 透传。
- 轮转回写（token 端点返回新 `refresh_token` 时持久化）涉及执行器 `SecretUpdater` 接线与 `tenantConnections` 更新面，量级超出本节，须另行定格——本条不预埋。

五处之外（网关 `CallTool`、工具调度、策略、目录、渲染、SSRF、审计）零改动；若实施中发现结论与代码不符而必须再扩，停工回报、不自行追加。

## 6. FR / NFR / AC

- **FR-1 定义形状与载体**：WHEN 测试装载 `enterprise/apps/gateway/internal/connectorstore/definitions/qichacha.json`，THEN `connectorapi.ParseConnector` 成功，且 `id=qichacha`、`baseUrl=https://agent.qcc.com`、`auth.type=oauth2`、`grant=client_credentials`，单动作 `qichacha.mcp_stream` 的 `http.method=POST`、`http.path=/mcp/company/stream`，与目录行 `mcp_url` 的 URL 路径段一致；定义原文含「待真实段确认」标注（占位诚实性）。
  - AC-1.1：`backend_remote_mcp_test.go::TestQichachaDefinitionShape` 用独立字面量逐项断言上述字段，并对 `agenticx/runtime/connector_templates.json` 中 `stub:qichacha` 的 `mcp_url` 路径段与定义 `http.path` 做同源断言（只读文件比对，不改模板）。
- **FR-2 工具发现**：WHEN 以内存替身存储（定义改写指向假上游 + 含 `qichacha.mcp.read` scope 的连接、`ServerRecord.BackendConfig` 指向假端点）对会话型假服务器调用 `RemoteMCPBackend.ListTools`，THEN 返回恰一个工具 `company_search`，其 `inputSchema` 含必填 `keyword`；假服务器记录到调用顺序为令牌交换、`initialize`、`notifications/initialized`、`tools/list`，且 `tools/list` 带 `Bearer <fakeToken>` 与 `Mcp-Session-Id` 头。
  - AC-2.1：`backend_remote_mcp_test.go::TestRemoteMCPListToolsDiscovery` 断言工具面与假服务器调用序（独立字面量逐项核对，不从被测输出反推期望）。
- **FR-3 调用往返与映射**：WHEN 对假服务器调用 `CallTool("company_search", {"keyword":"Acme"})`，THEN 结果 `IsError=false`、文本块含 `QCC-FAKE-RESULT keyword=Acme tool=company_search`；当假服务器以 `text/event-stream` 帧返回同一结果时，结果同样非错误且文本一致（双帧各测一次）；当返回体含 `structuredContent` 时，其紧凑 JSON 以独立文本块出现。
  - AC-3.1：`backend_remote_mcp_test.go::TestRemoteMCPCallToolRoundTrip`（JSON 帧）与 `::TestRemoteMCPCallToolEventStreamFrame`（SSE 帧）断言上述映射与假服务器见到的 `tools/call` 参数（`name`/`arguments.keyword`）。
- **FR-4 会话过期自愈**：WHEN 假服务器在首次握手后作废会话 id（后续请求回 404），THEN backend 清会话、重新 `initialize` 并重试原 `tools/call` 恰一次后成功，假服务器 `initialize` 命中计数为 2、`tools/call` 成功帧恰 1。
  - AC-4.1：`backend_remote_mcp_test.go::TestRemoteMCPSessionExpiryReinitializes` 断言计数与最终结果文本。
- **FR-5 凭据门控**：WHEN 存储中无该连接（或连接投影的 `ConnectorID` 与配置 `connector_id` 不等），THEN `CallTool` 返回工具级错误（文本含 `连接凭据不可用` 口径）且假服务器总调用数为 0（令牌端点在内）；WHEN 定义行缺失（存储只含连接无定义），THEN 同样拒绝、令牌端点零命中。
  - AC-5.1：`backend_remote_mcp_test.go::TestRemoteMCPMissingConnectionRefused`、`::TestRemoteMCPConnectorMismatchRefused`、`::TestRemoteMCPMissingDefinitionRefused` 断言拒绝文本口径与零调用。
- **FR-6 后端注册接线**：WHEN 以 `backend_type=remote-mcp` 构造记录经 `NewBackend` 与空库 `Host.backendFor` 取后端，THEN 均不报错（回落到无存储 backend）；WHEN 无存储回落 backend 被调用，THEN 得「凭据不可用」工具级错误而非 panic 或 `unsupported backend_type`。
  - AC-6.1：`backend_remote_mcp_test.go::TestRemoteMCPBackendTypeRegistered` 断言两路径不报错与回落调用结果。
- **NFR-1 离线纯度与秘密不外泄**：全程只打 httptest 环回假上游与内存替身，不连 `agent.qcc.com`、不读真实连接行、不发子进程；两结果文本均不含假 `client_secret` 与假令牌值（既有 `backend_connector_test.go` 对 api_key 的同型先例）。
  - AC-NFR1.1：`backend_remote_mcp_test.go` 内检索 `agent.qcc.com` 只允许出现在定义原文断言字面量与登记口径，业务驱动一律用改写后的假地址；完成判定命令输出不含 `skipped`。
- **NFR-2 生产面有界**：改动只有第 9 节清单内文件（条件文件组不触发时零碰）；`backend_connector.go`/`protocol.go`/`registry.go`/`tools.go`/`executor.go` 渲染段/`connector_templates.json`/`connector-supply.ts` 零改动。
  - AC-NFR2.1：`git status --short` 复核改动文件集合与第 9 节清单一致。

## 7. 测试命令

实施在 05-capabilities 工作树根目录执行（本轮仅规划、未运行）。前置核对（第 0 步，留痕）：

```bash
rg -n "agent.qcc.com|stub:qichacha" agenticx/runtime/connector_templates.json desktop/src/components/settings/connectors/connector-supply.ts
rg -n "unsupported backend_type" enterprise/apps/gateway/internal/mcphost/backend.go
```

主命令（模块根在 `enterprise/apps/gateway`）：

```bash
go test ./internal/mcphost/ -run 'TestRemoteMCP|TestQichacha' -count=1 -v
go test ./internal/mcphost/ ./internal/connectorstore/ -count=1
```

期望：第一条输出全部新用例 PASS 且无 `skipped`；第二条既有连接器与存储用例保持全绿（注册接线不得破坏 `connector` backend 装配）。

### 7.1 完成判定

- 判定命令：`go test ./internal/mcphost/ -run 'TestRemoteMCP|TestQichacha' -count=1`
- 说明：在 `enterprise/apps/gateway` 目录执行。退出码 0 且输出含 FR-1 至 FR-6 与 NFR-1 的全部用例通过，才算本计划实施完成；C-01 记录中 `status` 上限仍为 `blocked`（企查查真实段未验、清单第 29 行不划线），`reason` 企查查腿第一段只许记离线执行面结论，`real_account:blocked` 与 `sheet=yellow` 恒不变。收集用例缺失或出现 `skipped` 伪装，记 `blocked`；断言不符记 `failed` 并按第 5.2 节停工，不改假服务器形状凑绿（假服务器形状以 MCP streamable HTTP 规范为准：握手、会话头、双帧响应）。

## 8. 回滚方式

删除三个新增文件（定义 JSON、新 backend 文件、新测试文件）并回退 `backend.go`/`host.go` 的注册接线即回到实施前；登记侧回滚 = 删除第 5.3 节三行数据（`mcp_servers` 入口行须先于定义/连接行删，避免悬空引用；连接行走既有 revoke 路径留痕）。无开关、无配置键变更、无数据写入（测试的替身与假上游不落任何持久状态），更无迁移可回退（第 4 节裁决）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，路径相对 05-capabilities 工作树根目录：

```text
enterprise/apps/gateway/internal/connectorstore/definitions/qichacha.json
enterprise/apps/gateway/internal/mcphost/backend_remote_mcp.go
enterprise/apps/gateway/internal/mcphost/backend_remote_mcp_test.go
enterprise/apps/gateway/internal/mcphost/backend.go
enterprise/apps/gateway/internal/mcphost/host.go
```

条件文件组（只有 D-AUTH-QCC 指向 `authorization_code` 且批准挂钩后可加入范围，批准时修订本节或走 `--allow-out-of-scope` 并把理由记进台账；见第 5.4 节）：

```text
enterprise/apps/gateway/internal/connectorstore/connections.go
enterprise/apps/gateway/internal/server/connector_handlers.go
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/mcphost/backend_connector.go`、`backend_connector_test.go` 与 `backend_connector_feishu_test.go`（只复用其替身）、`protocol.go` 分发逻辑、`registry.go` 加载逻辑、`host.go` 的 `invokeTool` 策略/审计段；`connector-runtime/api/tools.go`、`internal/model/`、`internal/executor/`、`internal/catalog/`、`internal/policy/`（本条不动 connector-runtime 任何文件）；`enterprise/apps/gateway/internal/connectorstore/store.go`、`importer.go`、`admin.go` 与导入面；`agenticx/runtime/connector_templates.json`、`desktop/src/components/settings/connectors/connector-supply.ts` 及一切桌面/个人面文件、`agenticx/managed/mcp_session.py`；两套 drizzle 迁移与任何新迁移文件；ED-029 计划本体（`.cursor/plans/2026-12-16-ed-029-extra-connectors.plan.md`，本条是其跟进子面、不回写）；07 树的 plan 台账（C-01 记录在实施时按契约落盘，不属本节改码范围）。微信腿与腾讯会议腿的全部文件（`agenticx/gateway/adapters/wechat_ilink.py` 等）零触碰。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 协调方口径（ED-029 企查查腿，2026-12-16）

- A1 占位授权形态（同域占位端点 + 明示待真实段确认）按计划接受，只证机器形状。
- 离线执行面成立即合入，但清单第 29 行不划线：企查查真实端点与授权、微信腿、腾讯会议腿均为真实账号段缺口，单列跟进。
