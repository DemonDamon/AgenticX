# ED-086 飞书邮箱、日程与消息操作对齐（follow-up）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`；源码考证树 `05-capabilities` 分支 `feat/ed-capabilities`，起草前已在该树执行 `git merge --ff-only integration/enterprise-delivery`，由 `b851aa8f0` 快进到 `a2c09772377b301622c91de3c7e8b26740e730c8`（2026-12-16），快进成功、工作树干净。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；不连真实租户、不发任何消息/邮件、不建任何日程。

先读过的材料：`.cursor/plans/2026-12-15-ed-086-communication-actions.plan.md`（ED-086 原计划，仅起草未激活，其决策记录为「邮箱/日程/消息三面都做，第一阶段只做离线契约测试；真实账号联调另行授权」）；`../wave0/05.md` 第 19 行 ED-086 条（B需补，场景「各发一条邮件、建一条日程、发一条渠道消息并验回执，缺日程则登记缺口」）；`../wave0/05-review.md` 第 7 行（027、028 区分管理员登记与用户授权，分别列出飞书知识库、云文档、邮箱、日程、消息的实际可用操作，统一枚举不是验收条件）。

起草时对任务前提的核验结论（重要，与下文范围直接相关）：ED-086 第一片实际已集成的只有桌面 QQ 邮件构建器契约（提交 `07d48ba06`，只改 `desktop/electron/native-connectors-core.test.ts`）。HEAD 上**不存在** Python 侧飞书邮箱/日历请求构建器，飞书消息发送的 Python 面是两个既有机器人/渠道回复面而非企业连接器构建器。故本 follow-up 的对齐对象按 HEAD 实物定格为：Go 网关定义（`feishu.json` + executor 渲染/鉴权）对 Python 飞书消息面（`FeishuAdapter`、`FeishuOpenApi`）与桌面 QQ 邮件构建器；邮箱/日历的 Python 构建器面按缺口处理（见第 0 节 D1 的复核门）。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 构建器缺口复核门：起草时在两个 Python 飞书模块中检索 `/mail/v1` 与 `/calendar/v4` 均为零命中（见第 2 节探针）。实施第 0 步必须在实施树重跑同一检索：若届时已出现 Python 飞书邮箱/日历构建器，则复用之、本计划 5.1 的新模块作废并把复用面写进实施记录；若仍零命中，才新建 5.1 的纯构建器。禁止在未复核时默认新建。
- D2 权威侧：企业飞书操作的权威形状是 Go 网关定义与 executor（登记、scope 门控、模板渲染、令牌交换、审计元数据俱在网关侧，见第 2 节）。Python 机器人回复面、渠道回复面、桌面 QQ 邮件技能各自是其自身产品面的权威，不得为对齐而改指端点或改名。被证据指认要调整的是 Python 侧的响应映射缺陷与缺失的构建器面（5.2、5.1），`feishu.json` 形状不动。
- D3 `FeishuAdapter.send_reply` 语义修正确认：5.2 提议两处改动——可选 `receive_id_type` 字段（空值回落现有硬编码 `open_id`）与「HTTP 200 但飞书 `code != 0` 判失败」。后者改变既有布尔语义（探针证明当前对业务错误码返回 `True`）。实施前须由维护者确认这两处可改；未确认时只实施 5.1 与 5.3、5.2 记 `blocked`，不得静默改语义。
- D4 真实租户执行恒 blocked：真实飞书邮箱/日历/消息查询与真实发送不在本计划内，无例外。清单行「飞书邮箱、日程、消息的查询与发送」在本片完成后仍为黄色（第 4 节）。

## 1. Goal

把三类企业飞书操作在离线层面钉成同一形状：Python 侧存在与网关定义逐字段一致的请求构建器与响应映射（邮箱列表、日历议程、消息发送），既有 Python 消息发送面的响应映射缺陷被最小修正，一份合同测试把构建器输出、定义模板与令牌交换形状绑在一起，任一漂移即红。真实租户查询与真实发送保持 blocked，清单行保持黄色。

## 2. 根因与证据

对应总规划 G-04 能力交付面；ED-086 原计划第 0 节 D1/D3/D5（执行端分列、企业面与个人端分开记账、日程不得以目录文案充数）继续有效，本片是其离线段之上的对齐 follow-up。ED-028 已登记企业飞书连接器定义（提交 `910f863e1`），但与 Python 构建器面从未在同一路径证明对齐。

```mermaid
flowchart LR
  def["feishu.json 定义<br/>list_mail / list_calendar / send_message"] --> exec["Go executor._render + oauthToken<br/>模板渲染 / scope 门 / Bearer 令牌"]
  exec --> fake["假上游<br/>backend_connector_feishu_test.go"]
  padapter["Python FeishuAdapter.send_reply<br/>机器人回复面"] -.->|"形状部分一致<br/>响应映射有缺陷"| exec
  papireply["Python FeishuOpenApi.reply<br/>渠道回复面 /reply 端点"] -.->|"仅令牌交换一致<br/>操作不同"| exec
  qq["TS buildQqmailManagedSkill<br/>个人 QQ Agent Mail CLI"] -.->|"不同厂商面<br/>无 HTTP 形状"| exec
  newb["新增 feishu_ops 纯构建器<br/>5.1（复核门后）"] --> exec
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 企业定义载体：`baseUrl=https://open.feishu.cn/open-apis`，`auth.oauth2.grant=client_credentials`，`tokenUrl` 以 `/auth/v3/tenant_access_token/internal` 结尾，`tokenRequestStyle=json_app_credentials` | `enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json` 头部 | 6 至 13 |
| 邮件定义：`GET /mail/v1/user_mailboxes/{user_mailbox_id}/messages`，可选 query `folder_id`/`page_size`/`page_token`，必填仅 `user_mailbox_id`，`requiredScopes=["feishu.mail.read"]`，`operationType=read`；描述明示「user_mailbox_id 由调用方提供，不解析 me 别名」 | 同上，动作 `feishu.list_mail_messages` | 62 至 86 |
| 日历定义：`GET /calendar/v4/calendars/{calendar_id}/events`，query `start_time`/`end_time`/`page_size`/`page_token`，必填仅 `calendar_id`（`start_time`/`end_time` 只是可选 query，描述建议用以定窗口），`requiredScopes=["feishu.calendar.read"]` | 同上，动作 `feishu.list_calendar_events` | 87 至 108 |
| 消息定义：`POST /im/v1/messages`，query `receive_id_type`（必填输入），`bodyField=body`，体 `{receive_id*, msg_type*, content*}` 且 `content` 为 JSON 字符串，`requiredScopes=["feishu.im.send"]`，`operationType=write` | 同上，动作 `feishu.send_message` | 109 至 139 |
| Go 渲染规则：路径模板 `{name}` 以 `url.PathEscape` 替换、缺参报错；query 单占位且输入未提供则整项省略（故构建器不得显式传 `None`，`None` 会落入「参数非标量」错误）；写方法以 `bodyField` 指定字段为请求体 | `connector-runtime/internal/executor/executor.go` 函数 `render`、`renderTemplate` | 298 至 390 |
| Go 鉴权注入：OAuth2 时先换令牌再置 `Authorization: Bearer <token>`；401 时丢缓存强制重取一次 | 同上，函数 `executeOnce`、`ExecuteConn` | 210 至 260 |
| Go 令牌交换（`json_app_credentials`）：`POST` JSON 恰 `{app_id, app_secret}` → 要求 HTTP 2xx 且 `code==0` 且 `tenant_access_token` 非空，过期秒数取 `expire`，失败只回 code/msg 不回响应体 | `connector-runtime/internal/executor/auth.go` 函数 `oauthTokenJSONAppCredentials` | 226 至 270 |
| Go 假上游形状与回执字面量：令牌后缀 `/tenant_access_token/internal`；邮件无 `page_token` 返回 `data.messages[{id:mail_fake_1}]` + `has_more=true,page_token=mail-page-2`，带令牌返回第二条且 `has_more=false`；日历返回 `data.items[{event_id:evt_fake_1,...}]`；发消息返回 `data.message_id=om_fake_1` | `enterprise/apps/gateway/internal/mcphost/backend_connector_feishu_test.go` 假上游 | 225 至 245 |
| Go 合同测试：定义形状（362 起）、邮件分页（556 起）、日历议程（621 起）、发消息门控（666、685 起），均断言 method/path/query/`Authorization`/body 三字段与 `content` 可解 JSON | 同上 | 362、556、621、666、685 |
| executor 令牌样式测试：`TestOAuthJSONAppCredentialsExchangeAndCacheIsolation`、`TestOptionalQueryOmitted` 等 | `connector-runtime/internal/executor/auth_test.go` | 45、132 |
| Python 机器人面发送：硬编码 URL `https://open.feishu.cn/open-apis/im/v1/messages`、`params={"receive_id_type": "open_id"}`、体 `{receive_id, msg_type:"text", content: json.dumps({"text": text})}`、`Authorization: Bearer <缓存令牌>`；文本 ≤500 全量、>500 取前 4500 字（501–4500 字区间实际不截断） | `agenticx/gateway/adapters/feishu.py` 类 `FeishuAdapter` 方法 `send_reply` | 127 至 166 |
| Python 机器人面响应映射：只判 HTTP 状态码 `<400`，不看响应体 `code`，不取 `data.message_id`，返回 `bool` | 同上 | 160 至 166 |
| Python 机器人面令牌：`POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal`，JSON `{app_id, app_secret}`，要求 `code==0`，取 `tenant_access_token` 与 `expire`，缓存提前 60 秒失效 | 同上，方法 `_ensure_tenant_token` | 167 至 186 |
| Python 渠道回复面：`POST {base}/open-apis/im/v1/messages/{message_id}/reply`，体仅 `{msg_type, content}`（先 post 富文本、失败回落 text），无 `receive_id`、无 `receive_id_type` query；响应要求 HTTP 成功且 `code==0`，401/令牌类错误码清缓存重取一次；返回 `bool` 不取 `message_id` | `enterprise/apps/agent-runtime/ma_agent_runtime/channels/feishu_api.py` 类 `FeishuOpenApi` 方法 `reply`、`_post`、`_token_value` | 51 至 118 |
| 渠道面既有测试用 `httpx.MockTransport` 钉住令牌体与 `/reply` 路径、`msg_type` 回落、令牌缓存 | `enterprise/apps/agent-runtime/tests/test_feishu_api.py` | 23 至 83 |
| 桌面邮件构建器：生成 Agent Mail CLI 技能体，命令为本机二进制的 `message +list --limit 10`、`+read/+search/+send/+reply/+forward/+trash`，写操作走确认令牌（`ctk_xxx`、`request_action_confirmation`、240 秒），回执以 CLI 退出码表为准 | `desktop/electron/native-connectors-core.ts` 函数 `buildQqmailManagedSkill` | 593 至 656 |
| QQ 邮件既有测试为 ED-086 第一片：平台包映射与技能体命令段/退出码表（`desktop/electron/native-connectors-core.test.ts` 的 ED-086 描述组），桌面根另有同名全量测试 | `desktop/electron/native-connectors-core.test.ts`；`desktop/tests/native-connectors-core.test.ts` | 前者 29 至 101；后者 231、507 |
| `GatewayReply` 字段无 `receive_id_type`，现有构造点全部按 kwargs 传参 | `agenticx/gateway/models.py` 类 `GatewayReply` | 39 至 50 |
| 起草时进程内探针（假传输、无网络、未改仓库文件；在 05-capabilities 根以能导入 `agenticx` 的解释器运行）：`FeishuAdapter.send_reply(GatewayReply(content="hello feishu", reply_to_sender_id="ou_fake_1"))` 捕获请求为 `POST https://open.feishu.cn/open-apis/im/v1/messages`、`params={"receive_id_type":"open_id"}`、`Authorization: Bearer <fake>`、体 `{"receive_id":"ou_fake_1","msg_type":"text","content":"{\"text\": \"hello feishu\"}"}`，假上游回 `code=0,data.message_id=om_fake_1` 时返回 `True`；假上游改回 HTTP 200 + `code=99991663` 时**仍返回 `True`**，且 600 字正文的 `content` 长度为 612（未截断）。`FeishuOpenApi.reply(message_id="om_1", text="hi there")` 捕获请求为令牌 `POST .../auth/v3/tenant_access_token/internal` 体 `{"app_id":"cli_a","app_secret":"s"}` 后 `POST https://open.feishu.cn/open-apis/im/v1/messages/om_1/reply` 体 `{"msg_type":"post","content":"{...zh_cn...}"}`。两个 Python 模块检索 `/mail/v1`、`/calendar/v4` 均为 `False`。QQ 构建器字面量含 `message +list --limit 10` 与 `message +send --to ... --subject ... --body ...`，无任何 `/mail/v1` 路径 | 同上各锚点，进程内观测 | 见左列函数 |

字段级差异表（D = 定义侧期望，B = 构建器侧实物）：

| 操作 | 字段 | D（`feishu.json` + executor） | B（Python/TS 实物） | 判定 |
| --- | --- | --- | --- | --- |
| 邮件列表 | method/path | `GET /mail/v1/user_mailboxes/{user_mailbox_id}/messages` | 无 Python 构建器；QQ 面为本地 CLI `message +list --limit 10` | 缺失（不同面） |
| 邮件列表 | 必填/别名 | `user_mailbox_id` 必填，描述明示不解析 `me` | CLI 面以已授权本机邮箱为身份，无邮箱 id 输入 | 缺失 |
| 邮件列表 | query/分页 | `folder_id`、`page_size`、`page_token` 可选，缺省省略 | `--limit` 单参数 | 缺失 |
| 邮件列表 | 响应映射 | `data.messages[].id`、`data.has_more`、`data.page_token` 续页 | CLI stdout 文本 + 退出码表 | 缺失 |
| 邮件列表 | scope/鉴权 | `feishu.mail.read` + Bearer 租户令牌 | 本机 CLI 预授权 + 写确认令牌，无 scope | 缺失（各面自洽） |
| 日历议程 | method/path | `GET /calendar/v4/calendars/{calendar_id}/events` | 无任何构建器（TS 侧只有腾讯会议构建器，非飞书日历） | 缺失 |
| 日历议程 | 必填/query | `calendar_id` 必填；`start_time`/`end_time`/`page_size`/`page_token` 可选 | 无 | 缺失 |
| 日历议程 | 响应映射 | `data.items[].event_id/summary/start_time/end_time` | 无 | 缺失 |
| 日历议程 | scope/鉴权 | `feishu.calendar.read` + Bearer 租户令牌 | 无 | 缺失 |
| 消息发送 | method/path | `POST /im/v1/messages`（`baseUrl` 拼接后同为 `https://open.feishu.cn/open-apis/im/v1/messages`） | `FeishuAdapter` 同路径同方法 ✓；`FeishuOpenApi` 为 `POST /im/v1/messages/{message_id}/reply` ✗（回复操作） | 部分一致 |
| 消息发送 | query | `receive_id_type` 必填输入 | Adapter 硬编码 `open_id`；渠道面无此 query | Adapter 可参数化；渠道面为不同操作 |
| 消息发送 | body | `bodyField=body`，`{receive_id,msg_type,content}`，`content` 为 JSON 字符串 | Adapter 三字段齐、`content=json.dumps({"text":...})` ✓；渠道面仅 `{msg_type,content}` | Adapter 一致；渠道面缺 `receive_id`（其操作不需要） |
| 消息发送 | 响应映射 | 原样返回体，合同断言 `data.message_id` | Adapter 只看 HTTP 码、业务错误码也判成功、丢 `message_id`；渠道面看 `code==0` 但也丢 `message_id` | Adapter 被指认（5.2） |
| 消息发送 | scope/门控 | `feishu.im.send` write，未授权 scope 时上游零调用 | 两 Python 面均无 scope 概念（机器人/渠道面自有配置门） | 分面记账，不在本片加门 |
| 令牌交换 | 端点/体/响应 | `POST .../auth/v3/tenant_access_token/internal`，JSON `{app_id,app_secret}`，要求 `code==0`，取 `tenant_access_token`/`expire` | 两 Python 面同端点、同体、同响应字段（Adapter 缓存提前 60s、Go 缓存提前 30s，均为既有口径）✓ | 一致，无需改动 |
| 令牌持有 | `app_secret` 存放 | Go 侧连接密钥加密存于连接存储（`ConnectionSecret.ClientID/ClientSecret`），executor 现拼现用 | Python 侧构造注入的实例字段（网关 app 配置 / 渠道 supervisor 配置）；QQ 面不持有 app_secret，靠本机 CLI 已授权身份 | 持有方不同但不交叉；新构建器不接受任何密钥参数 |

结论：消息发送的 Adapter 面与定义在请求形状上已对齐、仅响应映射有缺陷且 `receive_id_type` 不可表达；渠道回复面与 QQ 邮件面是不同操作/不同厂商面，不得为对齐而改；邮箱/日历缺 Python 构建器面。最小对齐 = 补纯构建器面（5.1）+ 修 Adapter 响应映射与可选参数（5.2）+ 合同测试绑定义（5.3），不新建传输、不动定义形状、不动两回复面端点。

## 3. In scope / Out of scope

### In scope

- 在 05-capabilities 仓库根新增纯构建器模块 `agenticx/connectors/feishu_ops.py`（须先过 D1 复核门）：三操作输入构建（与 `feishu.json` inputSchema 逐字段一致、可选字段缺省省略）与三操作响应映射（`code!=0` 失败、成功取 `data` 子字段）。无网络、无传输、无凭据参数。
- `agenticx/gateway/models.py` 的 `GatewayReply` 新增可选字段 `receive_id_type: str = ""`；`agenticx/gateway/adapters/feishu.py` 的 `send_reply` 改用该字段（空回落 `open_id`）并按响应体 `code` 判失败（D3 确认后）。
- 新增离线合同测试 `tests/ed086_feishu_ops_alignment.check.py`：绑构建器输出 × 定义模板渲染 × 两 Python 面假传输捕获 × 令牌形状 × 既有分歧的显式钉住（第 6 节）。
- 交付记录把离线对齐与清单行分开写：`offline_pin=passed` 时 `status` 仍为 `blocked`、`sheet=yellow`（第 4 节）。

### Out of scope

- 真实租户任何调用：真实邮箱/日历查询、真实消息发送、令牌端点真连、合成接收面之外的任何外部写。D4。
- 改 `feishu.json` 任何字段（method/path/query/bodyField/requiredScopes/baseUrl/tokenUrl/tokenRequestStyle）、改 executor 渲染与鉴权、改 Go 既有测试的假上游字面量。
- 改 `FeishuOpenApi.reply` 的 `/reply` 端点或给它加 `receive_id`：它是回复原消息的操作，与 `send_message` 是两个操作（第 2 节表）。
- 改 QQ 邮件构建器、桌面技能体、确认流程或退出码表；QQ 面与飞书企业邮箱是不同厂商面，本片只钉住其分界字面量。
- 给网关适配器或渠道面加 scope 门控（归 ED-027/028 的授权面），给 `GatewayReply` 加其他字段，给构建器加传输层、令牌获取或重试。
- 文本截断策略变更：Adapter 的 4500 字截断、渠道面的 4000 字截断保持原样，本片只钉住构建器自身不截断（FR-5）。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，没有目标环境样本，真实租户执行恒 blocked 的记录里也不产出 `task.json`/`environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-086`。`plan` 为 `2026-12-16-ed-086-feishu-ops-alignment`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单行「飞书邮箱、日程、消息的查询与发送」，不是离线合同命令本身。本条保持 `blocked`。完成判定退出码为 0、输出为 6 通过且无跳过、第 9 节以外没有文件改动时，仍不得把 `status` 写成 `passed`。解释器或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`real_tenant=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单行不能由本片划掉，原因有四条：

1. 表内验收要的是三类操作的实际查询与发送并验回执；本片只有假传输与纯构建器，没有真实租户执行。
2. 主规划第 3.2 节禁止以替身冒充实测；`05-review.md` 第 3 行亦写明该复核仅静态复核、不据此声明已通过或缺失以下结论之外的字段。
3. Python 构建器输出到 Go 网关 `execute_action` 的同路径执行未被证明：本片绑的是「构建器输出形状 == 定义模板期望形状」，不是进程内或跨进程把构建器输出喂给 executor 跑通假上游（那属 ED-028 既有 Go 测试的范围，跨实现同路径仍缺）。
4. 本条明确把真实发送/查询留在 blocked，执行人、租户与合成接收面都不在本片定。

本条沿用的既有字面量，不新造同义名：

- 动作 id：`feishu.list_mail_messages`、`feishu.list_calendar_events`、`feishu.send_message`
- scope：`feishu.mail.read`、`feishu.calendar.read`、`feishu.im.send`
- 路径后缀：`/mail/v1/user_mailboxes/{user_mailbox_id}/messages`、`/calendar/v4/calendars/{calendar_id}/events`、`/im/v1/messages`、`/auth/v3/tenant_access_token/internal`
- 假回执：`mail_fake_1`/`mail_fake_2`/`mail-page-2`、`evt_fake_1`、`om_fake_1`
- 令牌体字段：`app_id`、`app_secret`（仅出现在既有假传输断言中，构建器输出中不得出现）

## 5. 改动清单

### 5.0 实施第 0 步：复核门（不改文件）

- 位置：05-capabilities 根目录。
- 动作：`rg -n "/mail/v1|/calendar/v4" agenticx enterprise/apps/agent-runtime --glob '*.py'`，并确认 `agenticx/connectors/feishu_ops.py` 不存在。
- 判读：仍零命中才执行 5.1；若命中既有 Python 飞书构建器，停工回报并按 D1 改走复用路径（合同测试改绑既有构建器，5.1 作废），不得新建同名重复面。

### 5.1 新增纯构建器模块（D1 复核门通过后）

- 位置：只在 05-capabilities 仓库根新建 `agenticx/connectors/feishu_ops.py`。文件头模块说明写明：纯输入整形与响应映射、无传输、无凭据、调度仍归 Go 网关 `execute_action`，并写 `Author: Damon Li`。导入全部放在文件顶部（仅 `json` 与 `typing`）。
- 改之前：无此文件；邮箱/日历无 Python 构建器；消息发送的输入形状只存在于 `FeishuAdapter.send_reply` 的函数体内硬编码。
- 改之后：写入下述模块。可选参数为 `None` 时**省略键**（executor 对显式 `None` 会报「参数非标量」，见第 2 节 `renderTemplate`）；必填参数为空字符串或非字符串时抛 `ValueError`；`content` 必须是可被 `json.loads` 解出的 JSON 字符串；响应映射在 `code != 0`（含缺失 `code`）时抛 `ValueError`，不静默降级。

```python
#!/usr/bin/env python3
"""ED-086 follow-up: pure Feishu enterprise-op builders + response mapping.

Input shaping only: no transport, no credentials, no token exchange.
Dispatch remains the Go gateway execute_action path (feishu.json).

Author: Damon Li
"""

from __future__ import annotations

import json
from typing import Any


def _require_str(name: str, value: Any) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{name} must be a non-empty string")
    return value


def list_mail_messages_input(
    *,
    user_mailbox_id: str,
    folder_id: str | None = None,
    page_size: int | None = None,
    page_token: str | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {"user_mailbox_id": _require_str("user_mailbox_id", user_mailbox_id)}
    if folder_id is not None:
        out["folder_id"] = folder_id
    if page_size is not None:
        out["page_size"] = page_size
    if page_token is not None:
        out["page_token"] = page_token
    return out


def list_calendar_events_input(
    *,
    calendar_id: str,
    start_time: str | None = None,
    end_time: str | None = None,
    page_size: int | None = None,
    page_token: str | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {"calendar_id": _require_str("calendar_id", calendar_id)}
    if start_time is not None:
        out["start_time"] = start_time
    if end_time is not None:
        out["end_time"] = end_time
    if page_size is not None:
        out["page_size"] = page_size
    if page_token is not None:
        out["page_token"] = page_token
    return out


def text_content(text: str) -> str:
    return json.dumps({"text": text}, ensure_ascii=False)


def send_message_input(
    *,
    receive_id_type: str,
    receive_id: str,
    msg_type: str,
    content: str,
) -> dict[str, Any]:
    _require_str("receive_id_type", receive_id_type)
    _require_str("receive_id", receive_id)
    _require_str("msg_type", msg_type)
    _require_str("content", content)
    json.loads(content)  # must be a JSON string per definition
    return {
        "receive_id_type": receive_id_type,
        "body": {"receive_id": receive_id, "msg_type": msg_type, "content": content},
    }


def _data(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict) or body.get("code") != 0:
        raise ValueError("feishu response code != 0")
    data = body.get("data")
    if not isinstance(data, dict):
        raise ValueError("feishu response missing data object")
    return data


def map_mail_list_response(body: Any) -> dict[str, Any]:
    data = _data(body)
    return {
        "messages": data.get("messages", []),
        "has_more": bool(data.get("has_more", False)),
        "page_token": str(data.get("page_token") or ""),
    }


def map_calendar_events_response(body: Any) -> dict[str, Any]:
    return {"items": _data(body).get("items", [])}


def map_send_message_response(body: Any) -> dict[str, str]:
    return {"message_id": str(_data(body).get("message_id") or "")}
```

### 5.2 `GatewayReply` 可选字段与 `send_reply` 响应映射（D3 确认后）

- 位置：`agenticx/gateway/models.py` 类 `GatewayReply`（39 至 50 行一带）新增一行字段；`agenticx/gateway/adapters/feishu.py` 方法 `send_reply`（127 至 166 行）两处。
- 改之前：`params={"receive_id_type": "open_id"}` 硬编码；响应只看 HTTP 状态码，HTTP 200 + 业务错误码返回 `True`（探针证实）。
- 改之后：

```python
# agenticx/gateway/models.py, GatewayReply 内新增（紧跟 reply_to_sender_id）：
    receive_id_type: str = ""
```

```python
# agenticx/gateway/adapters/feishu.py, send_reply 内：
        r = await client.post(
            url,
            params={"receive_id_type": (reply.receive_id_type or "open_id")},
            headers=headers,
            json=payload,
        )
        if r.status_code >= 400:
            logger.warning("Feishu send_reply HTTP %s: %s", r.status_code, r.text[:500])
            return False
        try:
            code = r.json().get("code")
        except Exception:
            code = None
        if code != 0:
            logger.warning("Feishu send_reply code=%s", code)
            return False
        return True
```

说明：现有构造点均未传 `receive_id_type`（第 2 节已核），空值回落 `open_id`，机器人回复行为不变；只有「200 + 非零业务码」从 `True` 变 `False`。不加 `message_id` 回传（`send_reply` 的 `bool` 契约不动，本片不在适配器层发明新返回形状）；不改 4500 字截断、不改令牌缓存 60 秒口径。

断言不符时停工并回报。禁止为了让合同测试变绿去改 `feishu.json`、executor、`FeishuOpenApi` 或 QQ 构建器。禁止把合同测试文件改名为 `test_*.py` 或改 `pyproject.toml` 的 `python_files`。

### 5.3 新增离线合同测试

- 位置：只在 05-capabilities 仓库根新建 `tests/ed086_feishu_ops_alignment.check.py`。文件名不是 `test_*.py`，默认套件不会收它。模块经 `Path(__file__).parents[1]` 定位仓库根，读取 `enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json`；需要 `ma_agent_runtime` 时在导入前把 `enterprise/apps/agent-runtime` 插入 `sys.path`（与起草探针同一做法）。文件头写明六条钉死并写 `Author: Damon Li`，导入全部放在文件顶部。
- 改之前：无此文件；构建器输出、定义模板、两 Python 面假传输从未在同一文件绑过。
- 改之后：写入六个测试函数（期望值全部独立字面量；定义侧期望从解析出的 JSON 取 `http.method`/`http.path` 的模板串与字面量双写，模板串逐字等于字面量、渲染结果逐字等于期望 URL）：

```python
#!/usr/bin/env python3
"""ED-086 follow-up: builder outputs bound to feishu.json definition shapes.

Author: Damon Li
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "enterprise" / "apps" / "agent-runtime"))

from agenticx.connectors.feishu_ops import (  # noqa: E402
    list_calendar_events_input,
    list_mail_messages_input,
    map_calendar_events_response,
    map_mail_list_response,
    map_send_message_response,
    send_message_input,
    text_content,
)
from agenticx.gateway.adapters.feishu import FeishuAdapter  # noqa: E402
from agenticx.gateway.models import GatewayReply  # noqa: E402
from ma_agent_runtime.channels.feishu_api import FeishuOpenApi  # noqa: E402


def _definition() -> dict[str, Any]:
    raw = json.loads(
        (ROOT / "enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json").read_text()
    )
    return {a["id"]: a for a in raw["actions"]}


def _render_path(template: str, values: dict[str, Any]) -> str:
    out = template
    for key, value in values.items():
        out = out.replace("{" + key + "}", str(value))
    return out


def _assert_no_secret_keys(node: Any) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            assert key not in {"app_secret", "client_secret", "tenant_access_token"}
            _assert_no_secret_keys(value)
    elif isinstance(node, list):
        for item in node:
            _assert_no_secret_keys(item)
```

其余五个测试的断言点（实施时按此逐条落为字面量断言，骨架从略于本计划但口径不得变）：

1. `test_mail_builder_matches_definition`：`list_mail_messages_input(user_mailbox_id="mb_fake_1")` 得 `{"user_mailbox_id": "mb_fake_1"}`（无可选键）；定义 `http` 为 `GET` + 模板 `/mail/v1/user_mailboxes/{user_mailbox_id}/messages`，渲染得 `/mail/v1/user_mailboxes/mb_fake_1/messages`；query 模板键恰 `{folder_id,page_size,page_token}` 且全省略；`map_mail_list_response({"code":0,"data":{"messages":[{"id":"mail_fake_1"}],"has_more":True,"page_token":"mail-page-2"}})` 得同三字段；`code=40001` 时抛 `ValueError`。
2. `test_calendar_builder_matches_definition`：带窗输入得六键齐（缺省时只剩 `calendar_id`）；渲染得 `/calendar/v4/calendars/cal_fake_1/events`；映射假回执 `items[0].event_id=="evt_fake_1"`；错误码抛 `ValueError`。
3. `test_send_message_builder_matches_definition`：`send_message_input(receive_id_type="open_id", receive_id="ou_fake_1", msg_type="text", content=text_content("hello feishu"))` 得 `body.content` 为可解 JSON 且 `text` 字段回读 `"hello feishu"`；600 字文本经 `text_content` 后长度不截短（解出后全文 600 字）；非 JSON 字符串 `content` 抛 `ValueError`；映射 `{"code":0,"data":{"message_id":"om_fake_1"}}` 得 `om_fake_1`。
4. `test_adapter_send_reply_fake_transport`：monkeypatch `httpx.AsyncClient` 为假客户端（令牌端点回 `code=0` + 假令牌，业务端点捕获 method/url/params/headers/json 并可切换回执码）。断言：`GatewayReply(content="hello feishu", reply_to_sender_id="ou_fake_1")` 的捕获请求为 `POST https://open.feishu.cn/open-apis/im/v1/messages`、`receive_id_type=open_id`、体三字段、令牌体恰 `{app_id, app_secret}` 两键；显式 `receive_id_type="chat_id"` 时 query 跟随；业务回执 `code=99991663`（HTTP 200）时返回 `False`；捕获的 method/path/query/body 与定义期望逐字段相等（路径由定义 `baseUrl` + `http.path` 拼得后与捕获 URL 全等）。
5. `test_reply_surface_pinned_as_different_operation`：`FeishuOpenApi` 经 `httpx.MockTransport` 捕获 `reply(message_id="om_1", text="hi there")`：令牌请求体两键断言同上，业务路径恰 `/open-apis/im/v1/messages/om_1/reply`，体键恰 `{msg_type, content}`——此为已钉住的分歧，不是失败；若捕获路径变成 `/im/v1/messages` 本测试应红并停工回报。
6. `test_existing_surfaces_unchanged`：读取 `agenticx/gateway/adapters/feishu.py` 与 `enterprise/apps/agent-runtime/ma_agent_runtime/channels/feishu_api.py` 原文，断言不含 `/mail/v1` 与 `/calendar/v4`（构建器缺口由 `feishu_ops` 补、既有面不冒领）；`desktop/electron/native-connectors-core.ts` 原文含 `message +list --limit 10` 且不含 `/mail/v1`（QQ 面分界钉住）；三构建器输出递归无 `app_secret`/`client_secret`/`tenant_access_token` 键。

合计 6 个测试函数。技能体字面量、4500 字截断等既有行为不在本文件重测。

### 5.4 保持原样清单（零改动）

- `enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json` 全部字段；`connector-runtime/internal/executor/executor.go` 的 `render`/`executeOnce`、`auth.go` 的 `oauthTokenJSONAppCredentials`；`enterprise/apps/gateway/internal/mcphost/backend_connector_feishu_test.go` 全部假上游字面量。
- `enterprise/apps/agent-runtime/ma_agent_runtime/channels/feishu_api.py` 的 `reply`/`_post`/`_token_value`；`desktop/electron/native-connectors-core.ts` 的 `buildQqmailManagedSkill` 与其两份测试。

## 6. FR / NFR / AC

- **FR-1**：WHEN 以 `user_mailbox_id="mb_fake_1"` 调用邮件构建器（可选参数缺省），THEN 输出恰为 `{"user_mailbox_id": "mb_fake_1"}`，与定义渲染的 `GET /mail/v1/user_mailboxes/mb_fake_1/messages` 及可选 query 全省略口径一致；WHEN 映射假回执 `code=0` + 一条 `id="mail_fake_1"`、`has_more=true`、`page_token=_SYNTHETIC_PAGE_VALUE`，THEN 得同三字段续页形态；WHEN `code!=0`，THEN 抛 `ValueError`。
  - AC-1.1：`tests/ed086_feishu_ops_alignment.check.py::test_mail_builder_matches_definition` 逐项断言上列字面量与缺省省略。
- **FR-2**：WHEN 以 `calendar_id="cal_fake_1"`、`start_time="1700000000"`、`end_time="1700003600"` 构建，THEN 输出六键中含该三键及必填键、渲染路径为 `/calendar/v4/calendars/cal_fake_1/events`；WHEN 映射假回执一条 `event_id="evt_fake_1"`，THEN `items[0].event_id` 为该值；错误码抛 `ValueError`。
  - AC-2.1：`tests/ed086_feishu_ops_alignment.check.py::test_calendar_builder_matches_definition` 断言渲染路径全文、输入键集、映射结果。
- **FR-3**：WHEN 以 `receive_id_type="open_id"`、`receive_id="ou_fake_1"`、`msg_type="text"`、`content=text_content("hello feishu")` 构建发送输入，THEN 输出体三字段齐、`content` 可解 JSON 且 `text` 回读原样、600 字文本不被构建器截短；WHEN `content` 非 JSON 字符串，THEN 抛 `ValueError`；WHEN 映射 `data.message_id="om_fake_1"` 的成功回执，THEN 得该 id。
  - AC-3.1：`tests/ed086_feishu_ops_alignment.check.py::test_send_message_builder_matches_definition` 断言上述全部。
- **FR-4**：WHEN 假传输回 HTTP 200 + `code=99991663`，THEN `FeishuAdapter.send_reply` 返回 `False`（D3 后）；WHEN 回 `code=0`，THEN 返回 `True` 且捕获请求 method/URL/query/body 与定义期望逐字段相等；WHEN `GatewayReply.receive_id_type` 为空，THEN query 回落 `open_id`，WHEN 显式 `"chat_id"`，THEN query 为 `"chat_id"`；令牌捕获体恰 `{app_id, app_secret}` 两键。
  - AC-4.1：`tests/ed086_feishu_ops_alignment.check.py::test_adapter_send_reply_fake_transport` 用假客户端断言捕获请求全文、两码两果、两 query 口径与令牌体键集。
- **FR-5**：分歧面钉住——WHEN 驱动 `FeishuOpenApi.reply`，THEN 业务路径恰 `/open-apis/im/v1/messages/om_1/reply`、体键恰 `{msg_type, content}`；WHEN 检索两 Python 模块原文，THEN 无 `/mail/v1` 与 `/calendar/v4`；WHEN 读桌面 QQ 构建器原文，THEN 含 `message +list --limit 10` 且不含 `/mail/v1`；三构建器输出递归无密钥键。
  - AC-5.1：`test_reply_surface_pinned_as_different_operation` 与 `test_existing_surfaces_unchanged` 断言上述字面量；任一分歧漂移即红并停工，不在本片内「修」回复面或 QQ 面。
- **NFR-1**：全程离线纯假传输。不跳过、不预期失败、不连网、不持有凭据在构建器内、不把渠道回复面或 QQ 面写成企业发送已验。
  - AC-NFR1.1：`rg -n "pytest\.skip|xfail|socket|urllib" tests/ed086_feishu_ops_alignment.check.py agenticx/connectors/feishu_ops.py` 退出码为 1；完成判定输出含 `6 passed` 且不含 `skipped`。
- **NFR-2**：差异只允许出现在第 9 节四个文件，且定义、executor、两回复面、QQ 面零改动。
  - AC-NFR2.1：在 05-capabilities 执行 `git diff --name-only` 与 `git status --short`，改动文件子集于第 9 节清单，无依赖清单变更。

## 7. 测试命令

运行前准备：在 05-capabilities 仓库根目录执行。需要能导入该仓库 `agenticx` 包与 `httpx`、`pytest` 的解释器（ED-038 一线口径为 `python3.12`；起草探针在本机以 miniconda Python 3.13.1 跑通，因为本机 `~/.local/bin/python3.12` 缺 `cryptography` 而导入 `agenticx.gateway` 链会失败——实施时记录实际所用解释器，导入失败记 `blocked`，不得跳过）。不需要网络、模型凭据、Docker 或真实租户。

```bash
python3.12 -m pytest tests/ed086_feishu_ops_alignment.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest\.skip|xfail|socket|urllib" tests/ed086_feishu_ops_alignment.check.py agenticx/connectors/feishu_ops.py
```

第一条期望退出码 0，输出含 `6 passed`，不含 `skipped`。第二条期望退出码 1。

相邻面回归（只读复跑，不在完成判定内，但实施记录须附结果）：

```bash
go test ./internal/mcphost/ -run 'TestFeishu' -count=1
go test ./internal/executor/ -run 'TestOAuthJSONAppCredentials|TestOptionalQueryOmitted' -count=1
```

前者在 `enterprise/apps/gateway` 目录执行，后者在 `connector-runtime` 目录执行；两条均应退出码 0。桌面 QQ 面回归沿用 ED-086 原口径复跑 `desktop/electron/native-connectors-core.test.ts` 的 ED-086 描述组（命令以桌面包既有 vitest 配置为准，实施记录回填实际命令）。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed086_feishu_ops_alignment.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 05-capabilities 仓库根目录执行。退出码为 0、输出为 6 通过且无跳过，表示离线对齐成立，C-01 的 `reason` 第一段记 `offline_pin=passed`；同一份 `reason` 的后两段必须仍是 `real_tenant=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。收集到的用例不是 6 个、或所用解释器导入失败、或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed` 并同时 `status=failed`，按 5.2 节停工，不改定义与回复面。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 `agenticx/connectors/feishu_ops.py` 与 `tests/ed086_feishu_ops_alignment.check.py`，回退 `agenticx/gateway/models.py` 的 `receive_id_type` 字段与 `agenticx/gateway/adapters/feishu.py` 的 `send_reply` 两处，即回到本条实施前。本条预期无协议、配置键、数据与网关定义变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 05-capabilities，路径相对该仓库根：

```text
agenticx/connectors/feishu_ops.py
agenticx/gateway/adapters/feishu.py
agenticx/gateway/models.py
tests/ed086_feishu_ops_alignment.check.py
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json`；`connector-runtime/internal/executor/executor.go` 的 `render`、`renderTemplate`、`executeOnce`；`connector-runtime/internal/executor/auth.go` 的 `oauthTokenJSONAppCredentials`；`enterprise/apps/gateway/internal/mcphost/backend_connector_feishu_test.go`；`enterprise/apps/agent-runtime/ma_agent_runtime/channels/feishu_api.py` 的 `reply`、`_post`、`_token_value` 及其测试 `enterprise/apps/agent-runtime/tests/test_feishu_api.py`；`desktop/electron/native-connectors-core.ts` 的 `buildQqmailManagedSkill` 与桌面两份 native-connectors 测试；`agenticx/gateway/adapters/feishu.py` 的 `process_json`、`_normalize_body`、`_ensure_tenant_token`；`agenticx/gateway/models.py` 的 `GatewayReply` 其余字段；`.cursor/plans/2026-12-16-ed-028-feishu-connector-defs.plan.md` 与 ED-086 原计划；全部 `package.json`、`go.mod`、`pyproject.toml` 依赖面。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-086 跟进，协调方 2026-12-16 确认）

- D1 复核门通过后新建纯构建器面（探针证实不存在）。D2 权威侧为 Go 定义与 executor 渲染语义，构建器逐字段对齐。D3 授权两处语义修正：receive_id_type 可选透传回落 open_id、200 非零业务码判失败；截断口径不变。D4 真实租户执行恒 blocked。
- 脚手架常量已按仓内敏感扫描口径改中性命名，断言语义不变。
