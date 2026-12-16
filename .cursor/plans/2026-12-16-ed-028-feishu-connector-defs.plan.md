# ED-028 飞书企业连接器定义（五类操作离线可驱动）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`，提交 `f020c491559f201b6a4d0f012d78335fb5c3e251`（2026-12-16）；本计划文件落在 07-integration 工作树分支 `integration/enterprise-delivery`、同一提交。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；本轮不写产品代码、不跑测试、不提交。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- **D-AUTH（令牌交换挂钩，阻塞 happy-path）**：现有 oauth2 `client_credentials` 执行路径与飞书租户令牌交换线协议不兼容（证据见第 2 节末两行）。三选一：
  - **A1（推荐）**：给 `OAuth2Auth` 加可选字段 `tokenRequestStyle: "json_app_credentials"`，执行器在该样式下按飞书形状交换（JSON `app_id/app_secret` 两键 → `{code:0, tenant_access_token, expire}`），并补 `connectorstore` 的 oauth2 连接录入（`ClientID`/`ClientSecret`）。涉生产代码，文件清单见第 5.3 节，**只有本决策批准后才可改**（批准时用 `--allow-out-of-scope` 记录或先修订本计划把文件并入第 9 节主清单）。
  - A2（不推荐）：`auth.type=bearer`，连接密钥直接存预取的 `tenant_access_token`。否决理由：令牌 `expire` 约 7200 秒、无刷新路径（401 重取只对 oauth2 生效），且与「连接存 app_id/app_secret」的凭据来源要求相悖。
  - A3：只落定义与门控测试，happy-path 记 `blocked`，定义不登记进任何租户目录。D-AUTH 未批时自动落入此档。
- **D-IM（发消息门形状）**：推荐 **I1 scope 门为主**——`feishu.send_message` 的 `requiredScopes` 为 `["feishu.im.send"]`，未授予该 scope 的连接在执行器触达上游前即 `scope_denied`（第 6 节 FR-6 钉死）；「单独授权」= 管理员给专用连接授予该 scope + ED-028 D4 的人工事前授权（真实发送另行授权并指定合成接收面，本计划不执行任何真实发送）。可选 **I2** 第二道 belt：宿主 connector 阶段策略规则按动作 id 阻断 `feishu.send_message`（纯策略配置、无代码），留待真实发送前由策略面决定，本计划只钉 I1。
- **D-SEED（定义登记方式）**：本实施不建登记机制。推荐激活时由运维把第 5.1 节 JSON 文件按条登记进目标租户的 `connector_definitions`（数据行，非 DDL、非迁移文件）。否决项：走 `/internal/connectors/import` 的 OpenAPI 导入面（证据：第 2 节，导入面丢 oauth2 与 requiredScopes）；在网关启动时自动 seed（新代码路径，超出最小构建）；把定义放进 standalone runtime 的 builtin 目录（企业网关从不读该目录，证据见第 2 节）。
- **D-DISC（发现类导航动作）**：知识库搜索要 `space_id`、邮箱列表要 `user_mailbox_id`、日历议程要 `calendar_id`，三者均为必填输入，由调用方提供；列空间/列邮箱/列日历的发现动作本期不加（保持五动作最小面），真实环境取这些 id 的路径留待后续单独定格。

## 1. Goal

把飞书登记为一条企业连接器定义（声明式 JSON 数据行），使知识库搜索、云文档单篇读取、邮箱列表、日历议程、消息发送五类操作在企业网关 `ConnectorBackend.CallTool` 面上以假上游（httptest）真实驱动：门控（scope/租户/连接解析）在触达上游前拒绝未授权调用，令牌交换与五类端点形状对假飞书按真实线协议断言；消息发送在未单独授权前恒被门控挡下。离线通过不冒充真实飞书已验（ED-028 口径不变）。

## 2. 根因与证据

对应总规划 G-04 与 ED-028（`2026-12-15-ed-028-connector-operations.plan.md` 第 0 节 B2 附录：D1 企业共享面为主、D4 写动作单独授权）。ED-028 的 STOP 结论是「通用连接器机器齐备、无飞书定义」；本条补定义面，不重验机器本身。

```mermaid
flowchart LR
  caller["execute_action 调用"] --> resolve["连接解析 ( tenantConnections.Get )"]
  resolve --> scope["scope 子集门 EvaluateConnection"]
  scope -->|"未授予"| denied["scope_denied, 零触达上游"]
  scope -->|"已授予"| token["租户令牌交换 / 缓存"]
  token --> upstream["飞书动作端点 (假上游)"]
  upstream --> result["CallResult text JSON + connector metadata"]
  skill["定义 JSON (本条新增)"] -.->|"ListDefinitions(PG)"| resolve
```

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 企业面执行入口：按租户从存储取定义建目录、以该租户连接视图执行；5 个发现型工具（`list_apps`/`list_connections`/`search_actions`/`get_action_guide`/`execute_action`）；结果映射为 MCP `CallResult`，metadata 带 execution/action/connector/connection/status/error_code | `enterprise/apps/gateway/internal/mcphost/backend_connector.go` 函数 `CallTool`、字段映射段 | 65 至 100 |
| 宿主在执行前还有 connector 阶段策略评估（以 `execute_action` 的 actionId 为文本，规则按 stage 生效） | `enterprise/apps/gateway/internal/mcphost/host.go` `invokeTool` 的 connector 阶段 | 194 至 203 |
| 执行顺序：动作策略 → 连接解析（无连接即 `connection_not_found`）→ 连接级 scope 子集门 → 执行器；scope 门在执行器之前，故未授予时连令牌交换都不会发生 | `connector-runtime/api/tools.go` 函数 `executeAction`；`connector-runtime/internal/policy/policy.go` 函数 `EvaluateConnection`（requiredScopes 须为 grantedScopes 子集，空要求直接放行） | tools.go 163 至 256；policy.go 104 至 118 |
| 成功结果文本 = JSON `{executionId, statusCode, durationMs, body}`，`body` 为上游响应体原样嵌入（合法 JSON 时）；错误文本 = `{"error":{"code","message"}}` 且 `IsError` | `connector-runtime/api/tools.go` 函数 `okResult`/`errResult` 与 `executeAction` 末段 | 270 至 310 |
| 定义模型唯一事实源：`Connector{id,displayName,baseUrl,auth,actions}`、`Action{id,title,operationType(read/write/destructive),inputSchema,requiredScopes,http{method,path,query,headers,bodyField}}`；动作校验只查 id 前缀/标题/类型词汇/方法字母/路径斜杠，不查 method 与 operationType 的一致性 | `connector-runtime/internal/model/model.go` 类型 `Connector`/`Action`/`HTTPAction`/`AuthSpec`/`OAuth2Auth`，函数 `Validate` | 44 至 102、230 至 246 |
| Python 侧 `rest_spec` 输出与上述 Go 模型同形（模块 docstring 明示）；但其 `actions_from_openapi` 产物不写 `requiredScopes`，`suggest_auth` 对 oauth2 只产出标准 `client_credentials` 形状 | `agenticx/connectors/rest_spec.py` 函数 `actions_from_openapi`、`suggest_auth`、`build_connector`、`actions_from_endpoint_list` | 1 至 10、150 至 177、196 至 293、298 至 347、350 至 380 |
| Go 侧 OpenAPI 导入面同样丢这两样：`resolveAuth` 只把首个 apiKey 方案映为 `api_key`、其余一律 `none`；`buildActions` 从不写 `RequiredScopes`；POST 一律映 `write`（搜索类 POST 会被标错） | `enterprise/apps/gateway/internal/connectorstore/importer.go` 函数 `resolveAuth`、`buildActions`、`ImportOpenAPI` | 111 至 164、165 至 178、180 至 260 |
| 仓内无 OpenAPI 文档可作种子：起草时检索 `*.json/*.yaml/*.yml` 的 `"openapi":`/`openapi: 3` 零命中（检索命令见第 7 节前置核对） | 全仓只读检索结果 | 2026-12-16 起草时 |
| 定义与连接的既有存储面：`connector_definitions(tenant_id, connector_id, definition jsonb, status)` 与 `connector_connections(..., granted_scopes jsonb, encrypted_secret, status)` 已在 PG 与 MySQL 两套迁移中建好（0051 / 0025）；`ListDefinitions` 按 `tenant_id + status='active'` 读，行损坏跳过不阻断目录 | `enterprise/packages/db-schema/drizzle/0051_connector_gateway.sql`、`enterprise/packages/db-schema/drizzle-mysql/0025_connector_gateway.sql`；`enterprise/apps/gateway/internal/connectorstore/store.go` 函数 `ListDefinitions`/`UpsertDefinition` | sql 2 至 32；store.go 64 至 127 |
| 连接读面天然租户隔离：`tenantConnections` 的 List/Get/Reveal 全部带 `tenant_id = ? AND status='active'`；凭据仅 Reveal 时解密 | `enterprise/apps/gateway/internal/connectorstore/connections.go` 类型 `tenantConnections` | 39 至 110 |
| **载体结论一（选型证据）**：企业网关只从 PG `connector_definitions` 读定义（上行）；standalone runtime 的 builtin embed 目录（仅 `httpbin`/`ipinfo`/`jsonplaceholder` 三条且全是 `auth.type=none`）只被 `connector-runtime/cmd/connector-runtime` 经 `connectors.All` 装配，企业网关宿主从不调用 `Builtin()`。故飞书定义放 builtin 目录在企业面不可见。 | `connector-runtime/internal/connectors/connectors.go` 函数 `Builtin`/`All`；`connector-runtime/cmd/connector-runtime/main.go`；`enterprise/apps/gateway/internal/mcphost/host.go` 装配段（有库时才注册 ConnectorBackend，存储为 `connectorstore.New`） | connectors.go 全文件；main.go 91、226；host.go 56 至 60 |
| **载体结论二（令牌挂钩缺口）**：执行器 oauth2 的 `client_credentials` 是表单形状——`grant_type/client_id/client_secret/scope` 表单 POST、响应 `{access_token, expires_in}`；飞书租户令牌是 JSON 形状（下两行），字段名与编码都不合。401 重取只对 oauth2 类型生效，bearer 无刷新。 | `connector-runtime/internal/executor/auth.go` 函数 `oauthToken`、类型 `tokenResponse`；`connector-runtime/internal/executor/executor.go` 函数 `ExecuteConn`/`executeOnce` 的 auth 分支 | auth.go 138 至 220；executor.go 187 至 245 |
| 飞书租户令牌真实形状（仓内双实现互证）：POST `/open-apis/auth/v3/tenant_access_token/internal`，JSON `app_id/app_secret` 两键 → `{code:0, tenant_access_token, expire:7200}`；仓内实现均提前 60 秒判过期、且有令牌无效码集合 | `agenticx/gateway/adapters/feishu.py` 方法 `_ensure_tenant_token`；`enterprise/apps/agent-runtime/ma_agent_runtime/channels/feishu_api.py` 类 `FeishuOpenApi` 方法 `_token_value`、常量 `_TOKEN_INVALID` | feishu.py 168 至 186；feishu_api.py 21、88 至 117 |
| 飞书发消息真实形状（仓内已证）：POST `/open-apis/im/v1/messages?receive_id_type=open_id`，头 `Authorization: Bearer <tenant_token>`，体 `{receive_id, msg_type:"text", content: JSON 字符串（含 text)}` | `agenticx/gateway/adapters/feishu.py` 方法 `send_reply` | 137 至 165 |
| 企业面连接录入缺口：`CreateConnection` 的认证 switch 只接受 `api_key`/`none`，其余报错「暂不支持的认证类型」；输入结构只有 `APIKey` 字段，HTTP 层 DTO 也只有 `api_key`。但凭据结构 `connection.Secret` 已有 `ClientID`/`ClientSecret` 字段，执行器与加密信封（JSON 序列化 Secret 入 `encrypted_secret`）无需改形状。 | `enterprise/apps/gateway/internal/connectorstore/connections.go` 函数 `CreateConnection`、类型 `CreateConnectionInput`；`enterprise/apps/gateway/internal/server/connector_handlers.go` 函数 `handleConnectionCreate`；`connector-runtime/internal/connection/connection.go` 类型 `Secret` | connections.go 24 至 30、150 至 177；connection.go 23 至 31 |
| 个人端面与企业面无共享存储：个人侧是本机 `lark-cli` 子进程用户身份（`docs +search`/`docs +fetch --as user`，响应 `data.results[].result_meta` / `data.document.content` Markdown）与 `~/.agenticx/feishu_binding.json` 绑定文件；企业面只认 PG 连接行。个人绑定存在永不产生企业连接，反之亦然（无代码路径互通） | `agenticx/gateway/client.py` 函数 `_rpc_docs_search`、`_lark_fetch_doc_markdown`、`_lark_require_user_identity`；`agenticx/gateway/feishu_longconn.py` 常量 `_BINDING_FILE` | client.py 129、967 至 1056；feishu_longconn.py 46 |
| 既有测试范式可直接复用：`fakeConnectorStore`/`fakeAPIConnections` 替身、httptest 环回假上游、`NewConnectorBackend(store, nil, true)` 放行私网、metadata 断言、宿主策略阶段阻断断言；凭据不出现于结果文本已有先例断言 | `enterprise/apps/gateway/internal/mcphost/backend_connector_test.go` | 20 至 80、110 至 181、258 至 310 |

载体结论（一句话）：五动作以**声明式定义 JSON** 为唯一载体、落 `connectorstore` 旁的种子数据文件（第 5.1 节），不写 OpenAPI 文档、不走导入面、不进 builtin 目录。理由：导入面（Python `rest_spec` 与 Go `importer` 双份）都丢 `requiredScopes` 且把 oauth2 降级，仓内又没有任何现成 OpenAPI 文档；声明式 JSON 与模型 `model.Connector` 的 JSON 标签同形，`connectorapi.ParseConnector` 直接校验入库。

## 3. In scope / Out of scope

### In scope

- 新增种子定义文件 `enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json`：一条 `id=feishu`、`baseUrl=https://open.feishu.cn/open-apis`、oauth2 `client_credentials` + 飞书令牌端点的连接器，含第 5.1 节五动作（端点/输入/类型/门控 scope 逐一写死）。
- 新增离线测试 `enterprise/apps/gateway/internal/mcphost/backend_connector_feishu_test.go`：复用既有 `fakeConnectorStore`/`fakeAPIConnections`/`connectorRecord` 替身（同包，不重定义），以 httptest 假飞书上游驱动五类操作与门控用例（第 6 节 FR-1 至 FR-8）。
- 分两段实施：**Stage A（无决策前置）**= 定义文件 + 门控/租户/隔离用例（scope 与连接解析在触达上游前拒绝，不依赖令牌交换挂钩）；**Stage B（须 D-AUTH 批准 A1）**= happy-path 与令牌交换形状用例 + 第 5.3 节挂钩代码。D-AUTH 未批时 Stage B 恒 `blocked`，禁止把假上游改成迁就表单形状来凑绿。

### Out of scope

- 任何真实飞书触达：不连 `open.feishu.cn`、不用真实 app_id/app_secret、不读真实文档/邮件/日程、不发真实消息。真实取证仍归 ED-028 的授权环境段，本计划的 `passed` 上限是「离线可驱动」，C-01 记录状态上限见第 4 节。
- 生产登记机制的建设（启动 seed、管理员 upsert 端点）：D-SEED 只定口径，激活登记是运维数据步；本轮测试以替身注入定义（既有范式），不写 PG。
- 发现类导航动作（列知识空间、列邮箱、列日历、`"me"`/`"primary"` 别名解析）、文档 Markdown 渲染（docx blocks 转 Markdown 需新代码面，个人端 `docs +fetch` 的 markdown 形状只作响应字段参照，不复用其路径）、邮件 filter 高级参数、IM 富文本/post 内容、消息回复（`im/v1/messages/{id}/reply` 归 ED-114 渠道面）、机器人入站链路。
- 改动 `ConnectorBackend`、工具体系（`tools.go`）、执行器渲染/SSRF、宿主策略链路（第 5.3 节 A1 挂钩除外）、桌面个人端连接面、OpenAPI 导入面。

## 4. 契约引用

实现 ED-028 的定义面（ED-028 第 6 节 FR-1 至 FR-4 的入口定格），证据口径沿用 ED-028 第 4 节冻结契约：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-028/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`；本条离线用例通过只允许 `reason` 分段记 `offline_defs=passed`，五类真实操作仍无授权环境证据时整条 `status` 恒 `blocked`（消息类 D4 未授权恒 blocked）。`reason` 五类逐行写明（动作、假上游回执、门控结论），不以目录枚举充数。
- C-02/C-03：本条不发生跨端联验与目标环境取样，不产出 `task.json`/`environment.json`。

既有字符串原样沿用、不新造同义名：错误码 `connection_not_found`、`scope_denied`、`unknown_action`，审计状态 `ok|denied|error`，发现工具名 `list_apps`/`list_connections`/`search_actions`/`get_action_guide`/`execute_action`，结果 metadata 键 `connector_execution_id`/`connector_action_id`/`connector_id`/`connector_connection_id`/`connector_status`/`connector_error_code`（均见第 2 节锚点）。

范围标签定格（连接 `granted_scopes` 与动作 `requiredScopes` 的比对串，网关内部标签、非飞书权限名——飞书侧应用权限在开放平台单独授予，租户令牌的实际权限网关不可见，不冒充一致）：

| 动作 | operationType | requiredScopes |
| --- | --- | --- |
| `feishu.search_wiki_nodes` | `read` | `["feishu.wiki.read"]` |
| `feishu.read_document` | `read` | `["feishu.docs.read"]` |
| `feishu.list_mail_messages` | `read` | `["feishu.mail.read"]` |
| `feishu.list_calendar_events` | `read` | `["feishu.calendar.read"]` |
| `feishu.send_message` | `write` | `["feishu.im.send"]` |

**迁移裁决：不需要任何迁移。** 证据：定义与连接两张表已在 `0051_connector_gateway.sql`（PG）与 `0025_connector_gateway.sql`（MySQL）建好，`definition`/`granted_scopes` 均为 JSON 列、新 scope 串是自由文本、凭据信封已能装 `ClientID`/`ClientSecret`；A1 挂钩给 `OAuth2Auth` 加的字段只存在于定义 JSON 内部，不改表结构。D-SEED 的登记是数据行操作，不产生迁移文件。

## 5. 改动清单

### 5.1 新增种子定义：`enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json`

- 位置：新目录 `definitions/` 放在 `connectorstore` 包旁（该包是定义落 PG 的属主）；文件内容为 `model.Connector` 的 JSON 形态，与 `rest_spec.build_connector` 输出、builtin 定义文件同形。不放 `connector-runtime/internal/connectors/definitions/`（企业网关不读，见第 2 节载体结论一）。
- 官方形状核对状态（实施 Stage A 前置第 0 步）：令牌端点与 `send_message` 端点形状已由仓内双实现互证（第 2 节）；其余四个端点为飞书开放平台公开形状，**以假上游钉死前须对官方文档复核一次**——若官方参数位置与下表不符，只改本 JSON 数据（不改代码、不改测试断言之外的假上游期望之外的任何东西），并把复核结论写进实施记录。假上游回执永不作为官方形状的证据。

| 动作 | HTTP | 路径与参数 | 成功响应映射（调用方从结果 `body` 取） |
| --- | --- | --- | --- |
| `feishu.search_wiki_nodes` 知识库检索 | POST | `/wiki/v2/spaces/{space_id}/nodes/search`；输入 `space_id*`（路径）、`body.query*`（`bodyField=body`）、可选 query `page_size`/`page_token`；`space_id` 不解析别名（D-DISC） | `body.data.items[]`（`node_token`/`title`/`obj_token`/`obj_type`）；续页用 `body.data.page_token` 回填 |
| `feishu.read_document` 云文档单篇读取 | GET | `/docx/v1/documents/{document_id}/raw_content`；输入 `document_id*`（路径）、可选 query `lang` | `body.data.content` 为可读纯文本（**不宣称 Markdown**） |
| `feishu.list_mail_messages` 邮箱列表 | GET | `/mail/v1/user_mailboxes/{user_mailbox_id}/messages`；输入 `user_mailbox_id*`（路径，不预设 `"me"` 别名）、可选 query `folder_id`/`page_size`/`page_token`；filter 参数本期不带 | `body.data.messages[]`；续页用 `body.data.page_token` 回填（`has_more` 为 true 时） |
| `feishu.list_calendar_events` 日历议程 | GET | `/calendar/v4/calendars/{calendar_id}/events`；输入 `calendar_id*`（路径，不预设 `"primary"` 别名）、可选 query `start_time`/`end_time`/`page_size`/`page_token`（`start_time`/`end_time` 为 Unix 秒字符串，建议必备以定议程窗口） | `body.data.items[]`（`event_id`/`summary`/`start_time`/`end_time`） |
| `feishu.send_message` 消息发送（写，门控） | POST | `/im/v1/messages`；query `receive_id_type*`（模板）；`bodyField=body`，体 `{receive_id*, msg_type*, content*}`，`content` 为 JSON 字符串（如 `{"text":"..."}` 的字符串化） | `body.data.message_id` 等；metadata 的 `connector_action_id=feishu.send_message` 为审计锚点 |

- 改之前：无此文件，全仓检索不到任何飞书连接器定义/动作（ED-028 STOP 结论）。
- 改之后（全文写死，`tokenRequestStyle` 为 A1 挂钩的目标字段，未批时 Stage A 只落不含该字段的回退文本并在实施记录注明待挂钩——见 Stage 说明）：

```json
{
  "id": "feishu",
  "displayName": "Feishu",
  "description": "飞书企业连接器：知识库检索、云文档读取、邮件列表、日历议程、消息发送（租户应用身份）",
  "categories": ["enterprise", "collaboration"],
  "baseUrl": "https://open.feishu.cn/open-apis",
  "auth": {
    "type": "oauth2",
    "oauth2": {
      "grant": "client_credentials",
      "tokenUrl": "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
      "tokenRequestStyle": "json_app_credentials"
    }
  },
  "actions": [
    {
      "id": "feishu.search_wiki_nodes",
      "title": "搜索知识库节点",
      "description": "按关键词在一个知识空间内搜索节点。space_id 由调用方提供（列空间导航动作未建，见计划 D-DISC）",
      "operationType": "read",
      "requiredScopes": ["feishu.wiki.read"],
      "inputSchema": {
        "type": "object",
        "properties": {
          "space_id": {"type": "string", "description": "知识空间 id"},
          "body": {
            "type": "object",
            "description": "请求体",
            "properties": {"query": {"type": "string", "description": "搜索关键词"}},
            "required": ["query"]
          },
          "page_size": {"type": "integer"},
          "page_token": {"type": "string"}
        },
        "required": ["space_id", "body"]
      },
      "http": {
        "method": "POST",
        "path": "/wiki/v2/spaces/{space_id}/nodes/search",
        "query": {"page_size": "{page_size}", "page_token": "{page_token}"},
        "bodyField": "body"
      }
    },
    {
      "id": "feishu.read_document",
      "title": "读取云文档正文",
      "description": "按 document_id 读取单篇文档纯文本正文（body.data.content）；不做 Markdown 渲染",
      "operationType": "read",
      "requiredScopes": ["feishu.docs.read"],
      "inputSchema": {
        "type": "object",
        "properties": {
          "document_id": {"type": "string", "description": "云文档 id"},
          "lang": {"type": "string", "description": "可选语言参数"}
        },
        "required": ["document_id"]
      },
      "http": {
        "method": "GET",
        "path": "/docx/v1/documents/{document_id}/raw_content",
        "query": {"lang": "{lang}"}
      }
    },
    {
      "id": "feishu.list_mail_messages",
      "title": "邮箱邮件列表",
      "description": "分页列出指定邮箱的邮件摘要。user_mailbox_id 由调用方提供，不解析 me 别名",
      "operationType": "read",
      "requiredScopes": ["feishu.mail.read"],
      "inputSchema": {
        "type": "object",
        "properties": {
          "user_mailbox_id": {"type": "string", "description": "邮箱 id"},
          "folder_id": {"type": "string"},
          "page_size": {"type": "integer"},
          "page_token": {"type": "string", "description": "上一页响应回填的续页令牌"}
        },
        "required": ["user_mailbox_id"]
      },
      "http": {
        "method": "GET",
        "path": "/mail/v1/user_mailboxes/{user_mailbox_id}/messages",
        "query": {"folder_id": "{folder_id}", "page_size": "{page_size}", "page_token": "{page_token}"}
      }
    },
    {
      "id": "feishu.list_calendar_events",
      "title": "日历议程列表",
      "description": "按时间窗列出指定日历的议程（start_time/end_time 为 Unix 秒字符串）；calendar_id 由调用方提供，不解析 primary 别名",
      "operationType": "read",
      "requiredScopes": ["feishu.calendar.read"],
      "inputSchema": {
        "type": "object",
        "properties": {
          "calendar_id": {"type": "string", "description": "日历 id"},
          "start_time": {"type": "string"},
          "end_time": {"type": "string"},
          "page_size": {"type": "integer"},
          "page_token": {"type": "string", "description": "上一页响应回填的续页令牌"}
        },
        "required": ["calendar_id"]
      },
      "http": {
        "method": "GET",
        "path": "/calendar/v4/calendars/{calendar_id}/events",
        "query": {"start_time": "{start_time}", "end_time": "{end_time}", "page_size": "{page_size}", "page_token": "{page_token}"}
      }
    },
    {
      "id": "feishu.send_message",
      "title": "发送消息",
      "description": "以租户应用身份发送消息（写动作）。须连接授予 feishu.im.send scope 且另行人工授权后才可对真实环境使用；实现期只测门控与假上游形状",
      "operationType": "write",
      "requiredScopes": ["feishu.im.send"],
      "inputSchema": {
        "type": "object",
        "properties": {
          "receive_id_type": {"type": "string", "description": "接收方 id 类型，如 open_id / chat_id"},
          "body": {
            "type": "object",
            "description": "请求体；content 为 JSON 字符串",
            "properties": {
              "receive_id": {"type": "string"},
              "msg_type": {"type": "string"},
              "content": {"type": "string", "description": "如 {\"text\":\"你好\"} 的 JSON 字符串"}
            },
            "required": ["receive_id", "msg_type", "content"]
          }
        },
        "required": ["receive_id_type", "body"]
      },
      "http": {
        "method": "POST",
        "path": "/im/v1/messages",
        "query": {"receive_id_type": "{receive_id_type}"},
        "bodyField": "body"
      }
    }
  ]
}
```

要点说明（避免实施时误改）：wiki 搜索用 POST 但显式标 `read`（`model.Validate` 不查 method 与 operationType 一致性，第 2 节已证；若走导入面会被标 `write`，这也是不用导入面的理由之一）。可选 query 参数走执行器既有语义：输入未带则模板渲染时省略（既有 `TestOptionalQueryOmitted` 先例），故分页参数缺省不报错。`inputSchema` 是给 `get_action_guide` 的 advisory，执行器不强制校验 body 内必填——假上游测试以完整输入驱动，必填缺失的真机拒绝归上游，本计划不断言本地拦截 body 字段。

### 5.2 新增离线测试：`enterprise/apps/gateway/internal/mcphost/backend_connector_feishu_test.go`

- 位置：与 `backend_connector_test.go` 同包，复用其 `fakeConnectorStore`/`fakeAPIConnections`/`connectorRecord`（**不重定义、不改原文件**）；租户行用本文件内新记录结构（`TenantID: "tenant-b"`）。
- 定义装载：`os.ReadFile("../connectorstore/definitions/feishu.json")` 后在两个层次断言——(a) 原样 `connectorapi.ParseConnector` 通过且逐项核对 `id`/`baseUrl`/`auth.oauth2.tokenUrl`/`tokenRequestStyle` 与五动作的 id、operationType、requiredScopes、http method/path（形状用例不依赖令牌挂钩，Stage A 可过，`tokenRequestStyle` 字段在挂钩落地前被 JSON 解码静默忽略、不影响解析）；(b) 把 `BaseURL` 与 `Auth.OAuth2.TokenURL` 改写到 httptest 假上游地址后注入替身存储驱动。
- 假飞书上游（`httptest.NewServer`，全程环回+内存）：记录每次调用的 method/path/query/`Authorization`/body；命中 `/tenant_access_token/internal` 后缀时断言 JSON 是 `app_id/app_secret` 两键 且值等于替身连接密钥（`cli_synthetic_app_id`/`synthetic-app-value`），返回 `code` 为 0 且 `expire` 为 7200、令牌字段回填 syntheticTenantValue；五个业务端点先验 Authorization 头等于 Bearer 加 syntheticTenantValue，否则 401。回执字面量定格：wiki 返回一条 `node_token` 取值 `node_fake_1` 的 item + `page_token` 取值 `wiki-page-2`；文档返回 `content="FEISHU-DOC-TEXT"`；邮件在无 `page_token` 时返回一条 `id="mail_fake_1"` + `has_more=true, page_token 取值 mail-page-2`，带该令牌时返回第二条且 `has_more=false`；日历返回一条 `event_id="evt_fake_1"`；发消息返回 `message_id="om_fake_1"` 并断言 query `receive_id_type` 与 body 三字段、`content` 可 JSON 解出 `text`。
- 连接替身定格：只读连接 `GrantedScopes=["feishu.wiki.read","feishu.docs.read","feishu.mail.read","feishu.calendar.read"]`（无 `feishu.im.send`）；全权连接为另一替身含五 scope 仅供 FR-6 假上游形状用例；凭据恒 `ConnectionSecret{ClientID:"cli_synthetic_app_id", ClientSecret: syntheticAppValue}`。断言结果文本不含 `synthetic-app-value` 与 `synthetic-tenant-value`（既有先例：`backend_connector_test.go` 对 api_key 的同型断言）。
- 改之后：新增下述测试函数（函数名与断言点见第 6 节 AC）；`TestFeishu*Happy*` 系（令牌交换 + 四读一写对假上游）须 D-AUTH 批准 A1 后才允许变绿，批准前该批记 `blocked` 并在实施记录注明挂钩缺口，**禁止**回头改假上游去接受表单令牌形状。

### 5.3 D-AUTH=A1 时才可动的挂钩代码（本节为决策规格，不在第 9 节主清单内）

批准后各文件改动意图（精确落点，行号以第 2 节锚点为准）：

- `connector-runtime/internal/model/model.go` 类型 `OAuth2Auth`：新增字段 `TokenRequestStyle string`，JSON 标签 `tokenRequestStyle,omitempty`，注释写明取值 `form`（默认，存量行为不变）|`json_app_credentials`；`AuthSpec.validate` 的 oauth2 分支加校验：样式只允许空/`form`/`json_app_credentials`，`json_app_credentials` 必须配 `grant=client_credentials`。
- `connector-runtime/internal/executor/auth.go` 函数 `oauthToken`：在 client_id 空检查之后、表单构造之前插入新样式分支——POST JSON `{"app_id": sec.ClientID, "app_secret": sec.ClientSecret}` 到 `spec.TokenURL`（`Content-Type: application/json`）；响应解为通用 map：`code != 0` 或无 `tenant_access_token` 时回上游错误（只带 code 与描述、绝不回显响应体；允许从 map 取可选 `msg` 作描述）；`expire`（秒，缺失按 0）走既有 `tokens.put` 缓存；轮换回写（`refresh_token`）逻辑不适用该样式、跳过。表单样式的既有路径与缓存键逐字不动；401 强制重取（`ExecuteConn` 既有逻辑）对 oauth2 通用、新样式自动受益。
- `connector-runtime/internal/executor/auth_test.go`：新增样式用例——假端点断言收到 JSON `{app_id,app_secret}`（`Content-Type` 含 `application/json`）、独立两连接缓存互不串、错误 `code` 时不回显被测响应体中的秘密样字符串；既有 `TestOAuthClientCredentialsCacheAndRetry`（表单样式）保持原样全绿。
- `enterprise/apps/gateway/internal/connectorstore/connections.go` 函数 `CreateConnection` 与类型 `CreateConnectionInput`：输入加 `ClientID`/`ClientSecret`；认证 switch 加 oauth2 分支（两字段必填，加密 `ConnectionSecret{ClientID, ClientSecret}`）。轮转（`RotateConnectionSecret`）本期不跟进——替代路径是撤销后重建，记录进实施说明，不为轮转扩面。
- `enterprise/apps/gateway/internal/server/connector_handlers.go` 类型 `connectionCreateRequest` 与函数 `handleConnectionCreate`：DTO 加 `client_id`/`client_secret` 透传；其余 handler 不动。

五处之外（网关 `CallTool`、工具调度、策略、目录、渲染、SSRF、审计）零改动；若实施中发现结论与代码不符而必须再扩，停工回报、不自行追加。

## 6. FR / NFR / AC

- **FR-1 定义形状与载体**：WHEN 测试装载 `enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json`，THEN `connectorapi.ParseConnector` 成功，且定义为 `id=feishu`、`baseUrl=https://open.feishu.cn/open-apis`、`auth.type=oauth2`、`grant=client_credentials`、`tokenUrl` 以 `/auth/v3/tenant_access_token/internal` 结尾；五动作 id 恰为 `feishu.search_wiki_nodes`/`feishu.read_document`/`feishu.list_mail_messages`/`feishu.list_calendar_events`/`feishu.send_message`，前四 `operationType=read`、末一 `write`，各自 `requiredScopes` 与第 4 节表一致。
  - AC-1.1：`backend_connector_feishu_test.go::TestFeishuDefinitionShape` 用独立字面量逐项断言上述字段（对原文未改写定义断言），并断言经 `search_actions`（`connectorId=feishu`）能列全五动作（只作目录接线证据，不冒充操作已验，遵 ED-028 D3）。
- **FR-2 知识库检索**：WHEN 以只读连接（持 `feishu.wiki.read`）对假上游调用 `execute_action` + `feishu.search_wiki_nodes`，输入 `space_id` 与 `body.query`，THEN 结果非错误、metadata 的 `connector_action_id=feishu.search_wiki_nodes`、`connector_status=ok`，结果 `body.data.items[0].node_token=="node_fake_1"` 且 `body.data.page_token=="wiki-page-2"`，假上游只见到对应 POST 路径一次且带 `Bearer <syntheticTenantValue>`。
  - AC-2.1：`backend_connector_feishu_test.go::TestFeishuWikiSearchAgainstFake`（属 Stage B，须 D-AUTH=A1）。
- **FR-3 云文档单篇读取**：WHEN 只读连接调用 `feishu.read_document`，THEN 结果 `body.data.content=="FEISHU-DOC-TEXT"`，metadata 动作维度正确，假上游路径含文档 id。
  - AC-3.1：`backend_connector_feishu_test.go::TestFeishuReadDocumentAgainstFake`（Stage B）。
- **FR-4 邮箱列表与分页**：WHEN 只读连接先无令牌、再带 `page_token` 取值 `mail-page-2` 调用 `feishu.list_mail_messages`，THEN 第一页 `body.data.messages` 含 `id="mail_fake_1"` 与 `has_more=true`，第二页返回续页结果且假上游第二次调用的 query 带该 `page_token`。
  - AC-4.1：`backend_connector_feishu_test.go::TestFeishuListMailPaginationAgainstFake`（Stage B）。
- **FR-5 日历议程**：WHEN 只读连接带 `start_time`/`end_time` 调用 `feishu.list_calendar_events`，THEN 结果 `body.data.items[0].event_id=="evt_fake_1"`，假上游见对应 query 两参数。
  - AC-5.1：`backend_connector_feishu_test.go::TestFeishuListCalendarAgainstFake`（Stage B）。
- **FR-6 发消息门控（D4/I1）**：WHEN 只读连接（无 `feishu.im.send`）调用 `feishu.send_message`，THEN 结果为错误、`connector_error_code=="scope_denied"`、`connector_status=="denied"`，且假上游总调用数为 0（令牌端点与业务端点皆无）。WHEN 全权连接（持该 scope）对假上游调用同一动作，THEN 结果非错误、`body.data.message_id=="om_fake_1"`，假上游断言 query `receive_id_type` 与 body 三字段且 `content` 可解出文本。
  - AC-6.1：`backend_connector_feishu_test.go::TestFeishuSendBlockedWithoutScope`（Stage A，无前置）断言上述拒绝与零调用；`backend_connector_feishu_test.go::TestFeishuSendWithScopeAgainstFake`（Stage B）断言假上游形状。真实发送不测、恒 blocked（见第 4 节）。
- **FR-7 租户与个人面隔离**：WHEN 以 tenant-b 的记录 + tenant-a 的连接 id 调用任一读动作，THEN `connector_error_code=="connection_not_found"`、状态 denied、假上游零调用。WHEN `HOME` 指向临时目录且其中存在伪造的 `~/.agenticx/feishu_binding.json`、而企业替身存储无连接时调用 `feishu.search_wiki_nodes`，THEN 同样 `connection_not_found` 且零调用（个人绑定永不冒充企业连接；反向由「企业存储无读个人面路径」的代码分界成立——第 2 节锚点，本条不加运行期反向测试，避免为测试去碰个人侧被禁文件）。
  - AC-7.1：`backend_connector_feishu_test.go::TestFeishuCrossTenantConnectionRefused`、`backend_connector_feishu_test.go::TestFeishuPersonalBindingDoesNotSatisfyEnterpriseCall`（均 Stage A）。
- **FR-8 令牌交换与秘密不外泄**：WHEN 同一 backend 实例用同一连接连续执行 FR-2 与 FR-3 两动作，THEN 假上游令牌端点只被命中 1 次（缓存生效），两业务调用都带 `Bearer <syntheticTenantValue>`，两结果文本均不含 `synthetic-app-value` 与 `synthetic-tenant-value`。
  - AC-8.1：`backend_connector_feishu_test.go::TestFeishuTokenExchangeOnceAndSecretsHidden`（Stage B，须 A1 的 JSON 交换分支；fake 断言请求体恰为 `app_id/app_secret` 两键 两字段的 JSON）。
- **NFR-1 离线纯度**：全程只打 httptest 环回假上游与内存替身，不连 `open.feishu.cn`、不读真实连接行、不发子进程。
  - AC-NFR1.1：`backend_connector_feishu_test.go` 内检索 `open.feishu.cn` 只允许出现在定义原文断言字面量（`baseUrl`/`tokenUrl` 核对），业务驱动一律用改写后的假地址；完成判定命令输出不含 `skipped`。
- **NFR-2 生产面零改动（Stage A）与挂钩有界（Stage B）**：Stage A 差异只有第 9 节两个新文件；Stage B 只多第 5.3 节五处挂钩文件及其既有测试文件，`backend_connector.go`/`tools.go`/`executor.go` 渲染段/`host.go` 零改动。
  - AC-NFR2.1：`git status --short` 复核改动文件集合与第 9 节清单一致（Stage B 加挂钩批准记录后按批准清单核对）。

## 7. 测试命令

实施在 05-capabilities 工作树根目录执行（本轮仅规划、未运行）。前置核对（第 0 步，官方形状复核 + 仓内检索留痕）：

```bash
rg -n "open.feishu.cn|tenant_access_token" agenticx/gateway/adapters/feishu.py enterprise/apps/agent-runtime/ma_agent_runtime/channels/feishu_api.py
rg -l '"openapi":' --glob '*.json' --glob '*.yaml' --glob '*.yml' . | grep -v node_modules || true
```

主命令（模块根在 `enterprise/apps/gateway`）：

```bash
go test ./internal/mcphost/ -run 'TestFeishu' -count=1 -v
go test ./internal/mcphost/ ./internal/connectorstore/ -count=1
```

Stage B 追加（挂钩落地后）：

```bash
go test ./internal/executor/ ./internal/model/ -count=1
```

（在 `connector-runtime/` 目录执行末一条。）期望：第一条输出全部新用例 PASS 且无 `skipped`；Stage B 未批时 `TestFeishu*AgainstFake` 系应记 blocked 而非改假上游迁就。

### 7.1 完成判定

- 判定命令：`go test ./internal/mcphost/ -run 'TestFeishu' -count=1`
- 说明：在 `enterprise/apps/gateway` 目录执行。退出码 0 且输出含全部 Stage A 用例通过、Stage B 用例状态与 D-AUTH 裁决一致（批准则全过、未批则 happy-path 用例显式 blocked 并在实施记录注明），才算本计划实施完成；C-01 记录中 `status` 上限仍为 `blocked`（真实五类操作未验），`reason` 只许分段记离线结论。收集用例缺失或出现 `skipped` 伪装，记 `blocked`；断言不符记 `failed` 并按第 5.2 节停工，不改假上游形状凑绿。

## 8. 回滚方式

删除两个新增文件（定义 JSON 与测试文件）即回到实施前；Stage B 挂钩回滚 = 还原第 5.3 节五处文件的改动并删除其新增用例。无开关、无配置键变更、无数据写入（测试的替身与假上游不落任何持久状态），更无迁移可回退（第 4 节裁决）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，路径相对 05-capabilities 工作树根目录（Stage A）：

```text
enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json
enterprise/apps/gateway/internal/mcphost/backend_connector_feishu_test.go
```

Stage B 挂钩文件（只有 D-AUTH 批准 A1 后可加入范围，批准时修订本节或走 `--allow-out-of-scope` 并把理由记进台账）：

```text
connector-runtime/internal/model/model.go
connector-runtime/internal/executor/auth.go
connector-runtime/internal/executor/auth_test.go
enterprise/apps/gateway/internal/connectorstore/connections.go
enterprise/apps/gateway/internal/server/connector_handlers.go
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/mcphost/backend_connector.go`、`backend_connector_test.go`（只复用其替身）、`host.go` 宿主策略链路；`connector-runtime/api/tools.go`、`internal/executor/executor.go` 的渲染/SSRF 段、`internal/catalog/`、`internal/policy/`；`enterprise/apps/gateway/internal/connectorstore/store.go`、`importer.go` 导入面；`agenticx/connectors/rest_spec.py`、`agenticx/gateway/client.py` 与 `adapters/feishu.py` 个人/渠道面；`connector-runtime/internal/connectors/definitions/` builtin 目录；两套 drizzle 迁移（0051/0025）与任何新迁移文件；ED-028 计划本体（`.cursor/plans/2026-12-15-ed-028-connector-operations.plan.md`，本计划是其子面补充、不回写）；07 树的 plan 台账与 `.rdflow`（C-01 记录在实施时按契约落盘，不属本节改码范围）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-028 建立，协调方 2026-12-16 确认）

- D-AUTH 采 A1 五文件最小挂钩（json_app_credentials），不批则 happy-path 恒 blocked 的条件随之解除。
- D-IM 以 scope 门为主门；宿主策略第二道仅在定义数据可表达时加，否则跳过记录。
- D-SEED 运维数据行登记，不建新登记代码/界面；D-DISC 三个 id 必填输入，不解析 me/primary 别名。
- 令牌挂钩只走既有缓存与 401 重取逻辑；错误回执只回上游 code 与可选 msg，绝不回显响应体。
