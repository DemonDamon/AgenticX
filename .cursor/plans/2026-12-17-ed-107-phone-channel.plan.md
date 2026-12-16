# ED-107 电话告警通道（通用 HTTP 语音网关合同离线切片）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与实施树 `06-platform` 分支 `feat/ed-platform`，起草前先在 06-platform 执行 `git merge --ff-only integration/enterprise-delivery` 快进成功（`7ab8d7aff..45587190c`，无合并提交，`45587190ccafcf9fef0e78c88ed581c8edab690c`），两边提交一致，06-platform 工作区干净，2026-12-17。下文行号是该提交上的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本条是 ED-107 的跟进子规划，只补电话一档，前置三条（`2026-12-15-ed-107-alert-delivery`、`2026-12-16-ed-107-alert-tiers`、`2026-12-16-ed-107-sms-channel`）已合入的结论不重做：webhook/feishu 通道、generic SMS 合同、admin store 对 sms 的接受与残缺拒绝均已在 HEAD 有测试钉死（见第 2 节，SMS 落地提交 `7ab8d7aff feat(alerts): add generic SMS gateway channel`）。

---

## 1. Goal

给告警分发新增一个 `phone` 通道类型：网关按一份与短信完全同构的厂商中立通用 HTTP 语音网关合同（endpoint + JSON 体 `{to, content, template_params}` + 可选 Bearer 鉴权头，令牌本身只经环境变量名引用、从不落配置）向语音网关 POST，由网关侧把 `content` 文本播报为一通外呼语音通知，并把 `sent`/`failed`/`filtered`/`rate_limited` 回执写进既有审计链；管理端 store 接受 `phone` 配置并拒绝缺收件人/缺 endpoint 的残缺配置。用户已确认三档（飞书消息、短信、电话）全部要建、电话不再推迟（前置短信子规划的 `phone=missing` 记账由本条取代）；真实电话须真实厂商凭据与线路，本条不提供、不冒充——具体厂商绑定（语音模板 API 形态、主叫显示号码、通话回执等）明确推迟，见第 4、8 节。离线切片通过只记 `offline_phone=passed`；`phone_live=blocked`，清单 107 行是否划线由第 8 节 D7 单独决定，本条不自行划线。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-107（前置三条子规划同口径）。清单原文（sheet seq 107，建议完成）：「三档通知：飞书消息、短信、电话」。前置规划 `2026-12-16-ed-107-alert-tiers.plan.md` 第 8 节 D1 把短信立项列为前置待决，`2026-12-16-ed-107-sms-channel.plan.md` 第 4、6 节把电话明确登记为仍缺失（FR-6 `phone=missing`、其 D4「电话通道是否立项」）。用户本轮确认电话不再推迟、三档全部建设，本条即电话档的离线切片，范围与短信条严格同构的一一镜像，见第 5 节逐点对照。其 `5.4` 与本条 `5.4` 中「phone 拒绝」一例（store 测试第 80–89 行）在本条实施后由「接受 phone」取代，前置测试须同步改，其余前置断言（飞书模板、failed 回执、缺省去重键、未知类型 `relay-x` 回退、SMS 五例）保持不动、不重测。

```mermaid
flowchart LR
  src["告警源 policy_hit / budget_alert / chain_check"] --> disp["Dispatcher.Dispatch<br/>归一严重度·缺省去重键·查配置"]
  disp -->|"claimDedup 窗口内"| drop["丢弃不落审计"]
  disp --> deliver["deliver 逐通道<br/>MinSeverity 过滤 → claimRate 限流 → send"]
  deliver -->|"type=feishu"| card["feishuCardPayload 既有"]
  deliver -->|"type=sms 已建成"| sms["smsPayload 通用 HTTP 合同<br/>POST endpoint · to/content/template_params<br/>可选 Bearer（env 名引用）"]
  deliver -->|"type=phone 本条新增"| phone["phonePayload 通用语音合同（本条决策）<br/>POST endpoint · to/content/template_params<br/>网关侧文本播报外呼通知 · 可选 Bearer"]
  deliver -->|"type=webhook 或未知"| jsonpost["通用 JSON POST 既有"]
  deliver --> audit["writeAudit 逐通道 outcome<br/>Type/URLDigest/Outcome"]
  admin["admin-console alert-channels-store"] -->|"落盘 alert-channels.json<br/>含 endpoint/recipients/env 名"| loader["ConfigLoader 10s 轮询"]
  loader --> disp
  vendor["具体厂商绑定（语音 API/线路/回执）<br/>待凭据后立项 D1"] -.->|"只替换 phone 分支内<br/>payload 与鉴权拼装"| phone
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 通道类型联合两侧现在只有 webhook/feishu/sms 三类。Go `ChannelConfig.Type` 注释为「webhook \| feishu \| sms」；TS `AlertChannel.type` 同为 `"webhook" \| "feishu" \| "sms"`。卡片 UI 本地类型仍是 webhook/feishu 两类（本条不动卡片 UI，见第 3 节 Out of scope 与 D5） | `enterprise/apps/gateway/internal/alertdispatch/config.go` 结构体 `ChannelConfig`；`enterprise/apps/admin-console/src/lib/alert-channels-store.ts` 类型 `AlertChannel`；`enterprise/apps/admin-console/src/app/audit/alert-channels-card.tsx` 类型 `AlertChannel` | config.go 12–26；store.ts 4–14；card.tsx 21–25 |
| `channelTarget` 只认 sms：phone 配置即便被绕过 store 手写入运行时文件，outcome 摘要与限流键仍会取 `ch.URL`。短信条已把 `deliver` 的全部五处 `urlDigest(ch.URL)` 改走 `channelTarget(ch)`（filtered、rateKey、rate_limited、failed、sent），故本条只需扩展 `channelTarget` 的类型条件，`deliver` 函数体一字不动，电话即继承 endpoint 摘要与以目标为键的限流 | `config.go` 函数 `channelTarget`；`dispatcher.go` 函数 `deliver` | config.go 29–37；dispatcher.go 114–150（五处调用在 123、127、130、138、144 行） |
| 发送与失败语义：`send` 对 `feishu` 走卡片、对 `sms` 走 `smsPayload`、其余一切 type（含 webhook、未知字符串与现在的 phone）走 default JSON；HTTP 非 2xx 返回错误，`deliver` 记 `failed` 并打一条不含目标与请求体的 Warn 日志；Authorization 头只在 sms 且 `authTokenEnv` 非空时设置，令牌env 为空时在发出请求前返回 `channel sms auth token env {name} is empty`。本条在 `send` 内新增 phone 分支与一组对称的发送前失败（第 4 节逐字写死），default 回退路径保持原样（未知类型 relay-x 既有钉死不许改坏） | `dispatcher.go` 函数 `send`；`enterprise/apps/gateway/internal/audit/writer.go` 结构体 `ChannelOutcome` | dispatcher.go 171–232（switch 在 175–208 行，鉴权头在 214–222 行，非 2xx 错误在 229 行）；writer.go 既有 |
| 本条要继承的分发管线（不改判定、只加分支）：`Dispatch` 归一严重度、缺省去重键 `Source\|Title\|TraceID`、去重窗口内直接返回；`deliver` 逐通道 MinSeverity 过滤 → 按 `TenantID\|idx\|urlDigest` 键限流 → `send`；15 秒超时上下文、5 秒 HTTP 客户端超时在 `NewDispatcher`。phone 通道天然继承 filtered/rate_limited/failed/sent 四种 outcome 与去重窗口，与 sms 条逐字同理 | `dispatcher.go` 函数 `Dispatch`、`claimDedup`、`deliver`、`claimRate`、`NewDispatcher` | dispatcher.go 42–53（超时构造）、63–87、89–110、114–150、152–169 |
| 收件人没有现成来源：`Alert` 结构体只有 TenantID/Source/Severity/Title/Summary/TraceID/SessionID/UserID/Model/DedupKey/EventTime，**没有手机号字段**；`UserID` 是用户标识不是号码。仓内确有 `users.phone varchar(32)` 列，但全仓没有用户目录→号码的解析面，本条不建——把被叫人定为通道配置上的静态列表 `recipients`（与短信同一来源口径），按用户解析、外呼授权来源留作 D3 | `enterprise/apps/gateway/internal/alertdispatch/alert.go` 结构体 `Alert`；`enterprise/packages/db-schema/src/schema/users.ts` 的 `phone` 列 | alert.go 6–18；users.ts 20 |
| 配置面与迁移结论：租户级 `{channels, dedupWindowSeconds, rateLimitPerMinute}`；`ConfigLoader` 从环境变量 `GATEWAY_ADMIN_ALERTS_FILE` 或默认 `.runtime/admin/alert-channels.json` 每 10 秒轮询，文件缺失清空快照、坏解析保留旧快照。**通道配置只是运行时文件、无数据库表**：`enterprise/.runtime/` 等三处 `.runtime/` 被 `.gitignore` 忽略，在 `enterprise/packages/db-schema` 内搜不到 alert-channels 通道实体（`phone` 命中只有上行 `users.phone` 列，与通道无关）。本条因此不需要任何迁移；实施第一步须复跑复核（见 5.0） | `config.go` 结构体 `TenantAlertConfig`、`ConfigLoader.Start`/`Reload`；`alert-channels-store.ts` 函数 `configPath`；仓库根 `.gitignore` | config.go 39–44、54–67、73–118；store.ts 28–33；.gitignore 118–120 |
| 短信合同的既有实现（phone 的镜像原件，逐字对照源）：`smsPayload` 清洗 recipients、拼 `{to, content, source, severity, title, summary, tenant_id, trace_id, template_params}`、`sign_name`/`template_code` 非空才透传；配置五字段 endpoint/recipients/authTokenEnv/signName/templateCode 全部 omitempty，老配置零影响。本条电话合同除类型名与三条错误文案外与之完全一致（决策理由与被否的直呼语义见第 4 节） | `dispatcher.go` 函数 `smsPayload`、`feishuCardPayload`；`config.go` 结构体 `ChannelConfig` | dispatcher.go 262–297（`smsPayload` 自 265 行）、299–355；config.go 18–26 |
| 管理端是唯一配置写入口：`writeTenantAlertChannels` 落盘前逐通道校验，现行逻辑先查类型白名单（webhook/feishu/sms 之外抛 `unsupported channel type: {type}`）、再分类型必填（sms 校验 endpoint 与 recipients，继续 `continue`；webhook/feishu 校验 url）。路由 `PUT` 把该错误映射为 HTTP 400 `code=40001`、message 为错误原文。路由层无需改动，本条只改 store 的类型联合、白名单与 sms/phone 共用必填分支 | `alert-channels-store.ts` 函数 `writeTenantAlertChannels`；`enterprise/apps/admin-console/src/app/api/admin/alerts/channels/route.ts` 函数 `PUT` | store.ts 55–84；route.ts 25–51 |
| 前置切片已在 HEAD 钉死、本条不得重做也不得改坏：`alertdispatch_test.go` 共 855 行、19 例，含 `TestDispatchFeishuCardTemplatesAndBody`、`TestDispatchFeishuNon2xxRecordsFailedOutcome`、`TestDispatchDefaultDedupKeyIncludesTitle`、`TestDispatchUnknownTypeFallbackAndFilteredOutcome`（未知类型 relay-x 回退 JSON、feishu 记 filtered）与 SMS 五例（`TestDispatchSMSRequestShapeAuthAndDedup` 起，捕获助手 `startSMSCapture`/`smsAuditRaw` 已记 body+鉴权头+Content-Type，本条直接复用，不复制、不改名）；`alert-channels-store.test.ts` 第 80–89 行现行钉死 phone 拒绝，本条按 5.4 改为接受，并新增两例残缺拒绝与一例未知类型拒绝 | `enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go`；`enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts` | test.go 103–855（SMS 五例在 668–855 行，助手在 611–665 行）；store.test.ts 80–89 |

结论：电话档的缺失与短信档同型——通道本体缺失，但分发管线（去重/限流/过滤/审计）已完备，且短信条刚把 `channelTarget` 与通用 HTTP 合同的全部骨架落好，缺的只是一个发送分支与 phone 在两侧联合中的登记。本条把「选哪家语音厂商、语音模板 API 长什么样、主叫号码与通话回执怎么回」推迟到凭据到位后的绑定子规划（D1），不预建任何厂商客户端、不发任何真实呼叫。

## 3. In scope / Out of scope

### In scope

- Go 配置模型：`ChannelConfig.Type` 注释联合增加 `phone`；字段注释从「sms」放宽为「sms/phone」口径（`endpoint`/`recipients`/`signName`/`templateCode` 的 json 字段与类型不变，**不新增任何语音专属字段**），`channelTarget` 的类型条件扩展为 sms 或 phone（见 5.1）。
- Go 分发分支：`send` 新增 `phone` 分支与 `phonePayload` 纯函数（与 `smsPayload` 同形的通用 HTTP 语音合同请求体）、Authorization 头条件扩展为 sms 或 phone（错误文案按归一后类型名插值，sms 既有文案逐字不变）、缺收件人/缺 endpoint/令牌环境变量为空时的发送前失败（见 5.2）。`deliver`、`Dispatch`、`claimDedup`、`claimRate` 的判定逻辑不动。
- 管理端配置门：store 的 `AlertChannel` 类型联合增加 `"phone"`；`writeTenantAlertChannels` 白名单增加 phone，必填校验与 sms 共用同一分支（endpoint 或 url 非空、至少一个非空号码）；`phone` 之外的一切其他类型继续抛 `unsupported channel type: {type}`（见 5.3）。
- 测试：Go 侧在 `alertdispatch_test.go` 末尾追加 `phoneTestChannel` 与五例（请求形状+鉴权+sent+去重继承、非 2xx→failed 且审计不含令牌、令牌 env 为空时失败且上游零请求、直写配置缺 recipients 时失败且上游零请求、限流继承 rate_limited），捕获与审计原始读取复用 SMS 条既有助手（见 5.2）；TS 侧把 store 测试的 phone 拒绝一例改写为接受+字段往返，新增缺 endpoint、缺 recipients 两例拒绝与一例未知类型拒绝，sms 与 webhook/feishu 用例原样保留（见 5.4）。
- 记账：离线命令通过只更新离线结论；`phone_live=blocked`（无真实语音网关、线路与凭据）不变，并沿用前置记账 `sms_live=blocked;feishu_live=blocked;sheet=yellow`（划线与否见 D7）。

### Out of scope

- 具体厂商绑定：任何语音厂商的签名算法、请求格式、回执码解析（如签名 RPC 风格的供应商 API）、供应商 SDK 引入——全部推迟到 D1 凭据到位后另立绑定子规划，本条的通用合同不冒充任何真实厂商已打通。
- 直呼/真人对话语义：不做「接通后由智能体对话/播放录音文件/按 DTMF 交互」的外呼形态。`Alert` 只有 Title/Summary 文本、无对话脚本位，本条决策为纯文本播报式语音通知（网关侧 TTS），直呼形态需要脚本与媒体面，留待 D1 在厂商合同内讨论（见第 4 节）。
- 真实呼叫：不向任何真实语音网关发请求，不读不写真实 `alert-channels.json` 真值，不使用任何真实号码、令牌或模板。
- 语音专属配置字段：不新增 `voiceCode`、`calledShowNumber`、播放次数、语速音色、通话状态回调地址等字段——通用合同阶段不需要，厂商绑定时在 `phonePayload` 与 `send` 的 phone 分支内另行定义（第 4 节推迟点声明）。
- 收件人解析与号码授权：不做按 UserID 查用户目录得号码的逻辑，不改 `Alert` 结构体，不读取 `users.phone` 列；本条被叫人只来自通道配置静态列表（来源改造与外呼授权见 D3）。
- 卡片 UI：`alert-channels-card.tsx` 的类型联合和下拉选项本条不动（无「电话网关」选项；注意 sms 条同样未加，UI 现仍只有 webhook/feishu 两类）。已知后果如实登记：UI 加载到既有 sms/phone 通道时类型下拉显示为空选项，但通道对象本身不被改写、保存时原样带回；为 UI 补齐 sms 与 phone 入口需要 endpoint/recipients/令牌环境变量名输入面，单独立项（D5），不在本条顺手加半个表单。phone 通道在本条落地后只能经管理端 API 或直接编辑运行时文件配置。
- 三档通知策略（严重度档位→通道/接收人的映射表、未 ack 升级、已读状态）：不在本条。phone 落到哪个严重度由通道的既有 `minSeverity` 配置表达（例如只配 CRITICAL 才响铃），升级策略留待前置规划的 D4 口径收口，本条不新造映射表。
- 数据库迁移、db-schema 改动、路由文件改动、审计结构体改动：通道配置只是运行时文件（第 2 节证据行），`ChannelOutcome` 三个字段已够用。
- 不连库、不启服务、不启桌面端；主规划第 3.2 节纪律：不自动提交推送合并部署、不以替身冒充实测、不预建上游能力。

## 4. 契约引用

无主规划 C-编号对应 ED-107。本条定义并钉死以下电话合同字符串（除注明「既有」外均为本条新造或由 sms 镜像而来，实施时原样使用，不另造同义名）：

- **语义决策（本条唯一语音语义，不许现场改口径）**：phone 类型 = 经通用 HTTP 语音网关发出的一通**外呼语音通知**，请求体与 sms 逐字同形 `{to, content, …}`，`content` 为 `[{SEVERITY}] {Title}: {Summary}` 文本，由网关侧（厂商或自建语音网关）完成文本播报与外呼建立。被否的替代语义是直呼/对话式外呼（接通后播放录音、IVR 按键或智能体实时对话）——它需要对话脚本、媒体文件与通话控制面，`Alert` 结构体与通用合同都不具备，归入 D1 厂商绑定时讨论，本条不预留其字段。基于同一理由，本条**不新增**任何语音专属字段：合同阶段网关不需要 `voiceCode` 之类字段，直呼形态所需的播放参数留到 D1 在 phone 分支内定义；既有 `templateCode` 在 phone 上仅作语音模板代码透传位（合同层无语义），`signName` 仅作透传元数据，与 sms 完全同位。
- 通道类型联合（改后）：`webhook | feishu | sms | phone`，两处镜像：Go `ChannelConfig.Type` 注释与字段、TS `AlertChannel.type`。卡片 UI 本地联合仍是两类（Out of scope 已登记）。联合之外的任何字符串：store 侧抛 `unsupported channel type: {type}`（既有文案），网关 `send` 侧仍落 default JSON 回退（既有未知类型行为，relay-x 钉死用例保持），不得在实施报告中把回退登记为电话能力已存在。
- Go 配置字段（`config.go` 的 `ChannelConfig`，json tag 原样）：既有 `type`、`url`、`minSeverity` 与 sms 五字段 `endpoint`（phone 时为语音网关地址，空时回退 `url`）、`recipients`（被叫号码字面量数组）、`authTokenEnv`（**环境变量名，不是令牌值**）、`signName`、`templateCode`（后两者为透传元数据，phone 上 `templateCode` 即语音模板透传，见上）。本条不新增字段，只放宽四处字段注释的「sms」表述为「sms/phone」。
- TS 配置字段（`alert-channels-store.ts` 的 `AlertChannel`）与 Go 一一同名同义：`endpoint?: string`、`recipients?: string[]`、`authTokenEnv?: string`、`signName?: string`、`templateCode?: string`；`url` 保持必填字符串（phone 可填空串，此时必须有 endpoint）。
- 管理端校验（`writeTenantAlertChannels`）：类型不在 `webhook|feishu|sms|phone` → 抛 `unsupported channel type: {type}`（既有文案）；sms 或 phone 且 endpoint 与 url 都为空 → 抛 `channel endpoint is required`（既有文案，sms 条新增，phone 共用）；sms 或 phone 且 recipients 无任一非空号码 → 抛 `channel recipients is required`（既有文案，phone 共用）；webhook/feishu 且 url 为空 → 抛既有 `channel url is required`。路由层映射不变：HTTP 400、`code=40001`、message 为上述错误原文（route.ts 既有）。
- 请求合同（`send` 的 phone 分支，通用 HTTP 语音网关）：方法 POST，目标为有效 endpoint（`endpoint` 非空取它，否则取 `url`），头 `Content-Type: application/json`、`User-Agent: agenticx-gateway-alertdispatch/1.0`（既有），`Authorization: Bearer {token}` 仅当 `authTokenEnv` 非空时设置，token 为发送时 `os.Getenv(authTokenEnv)` 的值。请求体 JSON 字段原样：`to`（清洗后非空号码数组，顺序同配置）、`content`（格式 `[{SEVERITY}] {Title}: {Summary}`，如 `[CRITICAL] 策略命中: 规则 x`）、`source`、`severity`（归一后）、`title`、`summary`、`tenant_id`、`trace_id`、`template_params`（对象，含 `source`/`severity`/`title`/`summary`/`tenant_id`/`trace_id` 六键，与体顶层同值）；`sign_name` 仅当配置 `signName` 非空时出现、`template_code` 仅当 `templateCode` 非空时出现（透传，通用合同不赋予它们任何签名/前缀/播放语义）。
- 发送前失败（均不发请求、直接记 `failed`）：recipients 清洗为空 → 错误 `channel phone recipients is required`；有效 endpoint 为空 → `channel phone endpoint is required`；`authTokenEnv` 非空但对应环境变量为空 → `channel phone auth token env {name} is empty`（{name} 为环境变量名，绝不含令牌值）。HTTP 非 2xx 沿用既有错误形状 `channel {type} responded http {code}`（dispatcher.go:229），phone 即 `channel phone responded http {code}`，不回显响应体。
- 回执 outcome（既有）：`sent | failed | filtered | rate_limited`，Type 记配置原值（phone 记 `phone`）；`URLDigest` 为有效目标（phone 时是 endpoint，见扩展后的 `channelTarget`）的 sha256 前 12 位十六进制，既有一致。审计与日志任何位置不得出现令牌值、`Authorization` 头值或目标原文（既有口径：目标只出现在 URLDigest 里）。
- **厂商绑定推迟点（本条最重要的边界声明）**：本条实现的是厂商中立的通用 HTTP 语音合同；具体厂商绑定被推迟到凭据到位后的绑定子规划（D1），其落点被限定在 `dispatcher.go` 的 `send` phone 分支内部——届时只需替换 `phonePayload` 的体拼装与 Authorization 头的拼装方式（例如换成某厂商的语音模板 API 请求、补主叫号码与通话状态回执），`deliver` 的过滤/限流/去重与 outcome 记账路径不用动。本条不出现任何厂商名、签名参数名或 SDK 依赖；合同里的 `signName`/`templateCode` 字段在 phone 上只是为那次绑定预留的透传位，在绑定落地前不产生任何厂商语义，实施与汇报中不得表述为「已对接某厂商」「外呼线路已就绪」。

## 5. 改动清单

### 5.0 实施第一步复核（只读，失败即停工）

在 06-platform 根目录执行并核对：`git branch --show-current` 为 `feat/ed-platform`，`git rev-parse HEAD` 含 sms 落地提交（`git log --oneline -1 7ab8d7aff` 可达）；`rg -n "alert-channels|AlertChannel" enterprise/packages/db-schema` 无通道实体命中（`users.phone` 列命中属既有无关列，不算通道实体，若出现 alert channel 表停工回报）；`rg -n "phone" enterprise/apps/gateway/internal/alertdispatch enterprise/apps/admin-console/src/lib/alert-channels-store.ts` 无命中（phone 只应在 store 测试的拒绝用例里）。任一不符先回报，不动手。

### 5.1 Go 配置模型（config.go）

- 位置：`enterprise/apps/gateway/internal/alertdispatch/config.go` 结构体 `ChannelConfig`（18–26 行）与函数 `channelTarget`（29–37 行）。import 块已含 `strings`（sms 条已加），本条不加 import。
- 改之前：`Type` 注释为三类，`channelTarget` 只对 sms 取 endpoint。
- 改之后：

```go
// ChannelConfig 描述一个出站告警通道。当前支持：
//   - type=webhook：通用 JSON POST（自有运维端点）
//   - type=feishu ：飞书群机器人 webhook（interactive 卡片）
//   - type=sms    ：通用 HTTP 短信网关（endpoint + 可选 Bearer，令牌只经环境变量名引用；
//     具体厂商绑定待凭据后立项，见 ED-107 短信子规划契约与 D1）
//   - type=phone  ：通用 HTTP 语音网关（endpoint + 可选 Bearer，令牌只经环境变量名引用；
//     外呼语音通知由网关侧文本播报，具体厂商绑定待凭据后立项，见 ED-107 电话子规划契约与 D1）
type ChannelConfig struct {
	Type         string   `json:"type"` // webhook | feishu | sms | phone
	URL          string   `json:"url"`
	MinSeverity  string   `json:"minSeverity,omitempty"`  // 默认 MEDIUM
	Endpoint     string   `json:"endpoint,omitempty"`     // sms/phone 网关地址；空时回退 URL
	Recipients   []string `json:"recipients,omitempty"`   // sms/phone 收件号码（通道级静态列表）
	AuthTokenEnv string   `json:"authTokenEnv,omitempty"` // 仅存环境变量名；令牌值从不落配置
	SignName     string   `json:"signName,omitempty"`     // sms/phone 透传位；厂商绑定前无语义
	TemplateCode string   `json:"templateCode,omitempty"` // sms/phone 透传位；厂商绑定前无语义
}

// channelTarget 返回 outcome 摘要与限流键使用的通道目标：sms/phone 用 endpoint
// （空时回退 URL），其余类型用 URL。保证只配 endpoint 的 sms/phone 通道摘要不退化为常量。
func channelTarget(ch ChannelConfig) string {
	t := strings.ToLower(strings.TrimSpace(ch.Type))
	if (t == "sms" || t == "phone") && strings.TrimSpace(ch.Endpoint) != "" {
		return ch.Endpoint
	}
	return ch.URL
}
```

### 5.2 Go 分发分支与电话测试（dispatcher.go、alertdispatch_test.go）

生产改动只在 `dispatcher.go`，两处：

1. `send`（171–232 行）：switch 在既有 `sms` case 之后、`webhook`/`default` 之前插入 `phone` case（拼 `phonePayload`、POST 目标换 `channelTarget(ch)`、endpoint 为空时发送前失败）；鉴权头条件从仅 sms 扩为 sms 或 phone，错误文案按归一后类型名插值——sms 的既有错误字符串逐字不变（归一后值即 `sms`）。构造请求后的其余代码（非 2xx 处理）不动。import 块已含 `os`（sms 条已加），本条不加 import。改后相关片段：

```go
	switch strings.ToLower(strings.TrimSpace(ch.Type)) {
	case "feishu":
		payload = feishuCardPayload(alert)
	case "sms":
		var err error
		payload, err = smsPayload(ch, alert)
		if err != nil {
			return err
		}
		targetURL = channelTarget(ch)
		if strings.TrimSpace(targetURL) == "" {
			return fmt.Errorf("channel sms endpoint is required")
		}
	case "phone":
		var err error
		payload, err = phonePayload(ch, alert)
		if err != nil {
			return err
		}
		targetURL = channelTarget(ch)
		if strings.TrimSpace(targetURL) == "" {
			return fmt.Errorf("channel phone endpoint is required")
		}
	case "webhook":
		fallthrough
	default:
		/* 既有 webhook 体不变 */
	}
	/* NewRequestWithContext 与两个既有 Header 不变 */
	if t := strings.ToLower(strings.TrimSpace(ch.Type)); (t == "sms" || t == "phone") && strings.TrimSpace(ch.AuthTokenEnv) != "" {
		envName := strings.TrimSpace(ch.AuthTokenEnv)
		token := os.Getenv(envName)
		if token == "" {
			return fmt.Errorf("channel %s auth token env %s is empty", t, envName)
		}
		req.Header.Set("Authorization", "Bearer "+token)
	}
```

注意 sms 错误插值后的字面量：t=`sms` 时错误为 `channel sms auth token env {name} is empty`，与现行硬编码字符串逐字相同，SMS 五例与既有断言文本不受影响；禁止把 sms case 的 `channel sms endpoint is required` 也改成插值写法（保持 sms 分支字节级不动，本条只加 phone 分支）。

2. `phonePayload` 紧挨 `smsPayload` 之后新增（265–297 行的 `smsPayload` 之后、`feishuCardPayload` 注释之前；纯函数，无网络、无 env 读取）。**禁止**把 `smsPayload` 改写为共用助手或参数化——本条的镜像方式就是一份自带 phone 错误字面量的独立函数，sms 分支与函数体一字不动，厂商绑定时各自替换：

```go
// phonePayload 构造通用 HTTP 语音网关请求体（厂商中立合同，见子规划第 4 节）。
// 与 smsPayload 同形：网关侧对 content 文本做播报并建立外呼通知。
// 具体厂商绑定待凭据后在本函数与 send 的鉴权头拼装处替换，deliver 路径不变。
func phonePayload(ch ChannelConfig, alert Alert) ([]byte, error) {
	recipients := make([]string, 0, len(ch.Recipients))
	for _, r := range ch.Recipients {
		if v := strings.TrimSpace(r); v != "" {
			recipients = append(recipients, v)
		}
	}
	if len(recipients) == 0 {
		return nil, fmt.Errorf("channel phone recipients is required")
	}
	body := map[string]any{
		"to":      recipients,
		"content": fmt.Sprintf("[%s] %s: %s", alert.Severity, alert.Title, alert.Summary),
		"source":     alert.Source,
		"severity":   alert.Severity,
		"title":      alert.Title,
		"summary":    alert.Summary,
		"tenant_id":  alert.TenantID,
		"trace_id":   alert.TraceID,
		"template_params": map[string]any{
			"source": alert.Source, "severity": alert.Severity,
			"title": alert.Title, "summary": alert.Summary,
			"tenant_id": alert.TenantID, "trace_id": alert.TraceID,
		},
	}
	if v := strings.TrimSpace(ch.SignName); v != "" {
		body["sign_name"] = v
	}
	if v := strings.TrimSpace(ch.TemplateCode); v != "" {
		body["template_code"] = v
	}
	return json.Marshal(body)
}
```

随后在 `alertdispatch_test.go` 末尾（855 行之后）追加电话助手与五例。捕获助手直接复用 SMS 条既有 `startSMSCapture`（记 body + Authorization + Content-Type，状态码可控）与 `smsAuditRaw`——两个助手无 sms 专属逻辑，仅名字带 sms 字样；**禁止**改名（改名会波及 SMS 五例的引用面，属无关改动），也禁止复制一份改名副本（捕获已钉死，复制只增加漂移面）。import 块已含所需的 `crypto/sha256`、`encoding/hex`、`io`（sms 条已加），本条不加 import：

```go
// --- ED-107 电话：通用 HTTP 语音合同捕获助手状态与通道构造（捕获服务复用 smsCapture） ---

const syntheticPhoneValue = "fake-phone-token-for-test"

func phoneTestChannel(endpoint string) ChannelConfig {
	return ChannelConfig{
		Type: "phone", Endpoint: endpoint,
		Recipients:   []string{"13800000000", " 13900000001 "},
		AuthTokenEnv: "AGX_TEST_PHONE_TOKEN",
		SignName:     "AgenticX告警", TemplateCode: "VOICE_TEST_001",
		MinSeverity:  "LOW",
	}
}

// --- ED-107 电话：请求形状 + 鉴权头 + sent 落审计且不回显令牌；去重继承 ---

func TestDispatchPhoneRequestShapeAuthAndDedup(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{phoneTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	alert := Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "策略命中", Summary: "规则 x", TraceID: "trace-phone-1", DedupKey: "phone-1",
	}
	d.Dispatch(alert)
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "语音网关收到请求")
	d.Dispatch(alert) // 同 DedupKey：去重窗口内不重发（既有管线继承）
	time.Sleep(200 * time.Millisecond)
	if got := hook.count(); got != 1 {
		t.Fatalf("去重窗口内 phone 应只发 1 条，实际 %d", got)
	}

	hook.mu.Lock()
	auth, ctype, bodyRaw := hook.auths[0], hook.contentTypes[0], hook.bodies[0]
	hook.mu.Unlock()
	if auth != "Bearer "+syntheticPhoneValue {
		t.Fatalf("Authorization 头应为 Bearer 环境变量值: %q", auth)
	}
	if ctype != "application/json" {
		t.Fatalf("Content-Type 应为 application/json: %q", ctype)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(bodyRaw), &body); err != nil {
		t.Fatalf("phone 请求体不是合法 JSON: %v", err)
	}
	to, _ := body["to"].([]any)
	if len(to) != 2 || to[0] != "13800000000" || to[1] != "13900000001" {
		t.Fatalf("to 应为清洗后号码数组（空格已 trim）: %v", body["to"])
	}
	if body["content"] != "[CRITICAL] 策略命中: 规则 x" {
		t.Fatalf("content 格式不符: %v", body["content"])
	}
	if body["severity"] != "CRITICAL" || body["source"] != "policy_hit" || body["trace_id"] != "trace-phone-1" {
		t.Fatalf("顶层字段不符: %v", body)
	}
	if body["sign_name"] != "AgenticX告警" || body["template_code"] != "VOICE_TEST_001" {
		t.Fatalf("sign_name/template_code 应透传: %v", body)
	}
	tp, _ := body["template_params"].(map[string]any)
	if tp["title"] != "策略命中" || tp["tenant_id"] != "tenant-1" {
		t.Fatalf("template_params 不符: %v", tp)
	}

	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "sent") != nil }, "phone sent 落审计")
	ev := findAlertDispatch(t, auditDir, "sent")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("phone 审计事件不完整: %+v", ev)
	}
	ch := ev.AlertDispatch.Channels[0]
	sum := sha256.Sum256([]byte(server.URL))
	wantDigest := hex.EncodeToString(sum[:])[:12]
	if ch.Type != "phone" || ch.Outcome != "sent" || ch.URLDigest != wantDigest {
		t.Fatalf("outcome 应为 phone/sent 且摘要按 endpoint 计算: %+v want %s", ch, wantDigest)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticPhoneValue) {
		t.Fatal("审计文件不得出现电话令牌")
	}
}

// --- ED-107 电话：非 2xx → failed，上游不回显令牌 ---

func TestDispatchPhoneNon2xxRecordsFailedWithoutTokenEcho(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusInternalServerError)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{phoneTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "失败例", Summary: "s", DedupKey: "phone-fail-1",
	})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "500 捕获服务收到请求")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "phone failed 落审计")
	ev := findAlertDispatch(t, auditDir, "failed")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("failed 审计事件不完整: %+v", ev)
	}
	if ch := ev.AlertDispatch.Channels[0]; ch.Type != "phone" || ch.Outcome != "failed" {
		t.Fatalf("outcome 应为 phone/failed: %+v", ch)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticPhoneValue) {
		t.Fatal("失败回执不得回显电话令牌")
	}
}

// --- ED-107 电话：令牌环境变量为空 → 发送前失败，上游零请求 ---

func TestDispatchPhoneMissingTokenEnvFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", "") // AuthTokenEnv 已配置但值为空
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{phoneTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无令牌例", Summary: "s", DedupKey: "phone-notoken-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无令牌 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("令牌环境变量为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 电话：直写配置缺 recipients → 发送前失败，上游零请求 ---

func TestDispatchPhoneMissingRecipientsFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	ch := phoneTestChannel(server.URL)
	ch.Recipients = nil // 绕过 admin store 直写配置文件时的残缺形态
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{ch}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无收件人例", Summary: "s", DedupKey: "phone-norecip-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无收件人 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("recipients 为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 电话：限流继承（RateLimitPerMinute=1 时第二条 rate_limited） ---

func TestDispatchPhoneRateLimitedInherited(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{phoneTestChannel(server.URL)},
			RateLimitPerMinute: 1,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	for i := 0; i < 2; i++ {
		d.Dispatch(Alert{
			TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
			Title: fmt.Sprintf("限流例 %d", i), Summary: "s",
			DedupKey: fmt.Sprintf("phone-rl-%d", i),
		})
	}
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "限流后仅 1 条送达语音网关")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "rate_limited") != nil }, "rate_limited 落审计")
	ev := findAlertDispatch(t, auditDir, "rate_limited")
	if ev == nil || ev.AlertDispatch == nil {
		t.Fatalf("rate_limited 审计事件不完整: %+v", ev)
	}
	found := false
	for _, ch := range ev.AlertDispatch.Channels {
		if ch.Type == "phone" && ch.Outcome == "rate_limited" {
			found = true
		}
	}
	if !found {
		t.Fatalf("应有 phone/rate_limited outcome: %+v", ev.AlertDispatch.Channels)
	}
}
```

断言不符时停工并回报。禁止为了让断言变绿去改 `deliver` 的过滤/限流判定、`claimDedup`/`claimRate`、既有 19 例用例、`smsPayload` 或 `feishuCardPayload`；若实现与第 4 节合同不符（例如现行 `send` 的 default 分支意外吞掉 phone），按停工规则回报证据，不绕开 phone 分支去复用 webhook 的 JSON 体冒充电话合同。注意 `Dispatch` 是异步发送：所有「零请求」断言必须在等到对应审计 outcome 落盘之后再验，不许靠 sleep 猜时序（去重继承一例里的 200ms 只用于确认重复 Dispatch 未新增请求，与既有用例同口径）。

### 5.3 admin store 接受 phone（alert-channels-store.ts）

- 位置：`enterprise/apps/admin-console/src/lib/alert-channels-store.ts` 类型 `AlertChannel`（4–14 行）与函数 `writeTenantAlertChannels` 的校验循环（63–82 行）。路由文件 `route.ts` 不动（其错误映射已通用）。
- 改之前：联合只有 webhook/feishu/sms；phone 在类型白名单处被拒（「unsupported channel type: phone」）。
- 改之后：

```ts
export type AlertChannel = {
  type: "webhook" | "feishu" | "sms" | "phone";
  url: string;
  minSeverity?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  // sms/phone 通用 HTTP 网关合同字段（与 Go ChannelConfig 同名）：
  endpoint?: string; // sms/phone 网关地址；与 url 二选一必填
  recipients?: string[]; // sms/phone 收件号码（通道级静态列表）
  authTokenEnv?: string; // 只存环境变量名；令牌值从不落盘
  signName?: string; // 透传位；厂商绑定前无语义
  templateCode?: string; // 透传位；phone 时为语音模板透传位，厂商绑定前无语义
};
```

校验循环的白名单增加 `"phone"`，sms 的必填分支放宽为 sms/phone 共用（错误文案本就是无类型名的通用字符串，逐字不变），webhook/feishu 的既有错误文案与未知类型的拒绝文案保持不变：

```ts
for (const channel of channels.channels ?? []) {
  if (
    channel.type !== "webhook" &&
    channel.type !== "feishu" &&
    channel.type !== "sms" &&
    channel.type !== "phone"
  ) {
    throw new Error(`unsupported channel type: ${channel.type}`);
  }
  if (channel.type === "sms" || channel.type === "phone") {
    if (!channel.endpoint?.trim() && !channel.url?.trim()) {
      throw new Error("channel endpoint is required");
    }
    if (!channel.recipients?.some((r) => r?.trim())) {
      throw new Error("channel recipients is required");
    }
    continue;
  }
  if (!channel.url?.trim()) {
    throw new Error("channel url is required");
  }
}
```

为什么这样改：类型先行让未知类型的拒绝原因稳定（即使同时缺 url 也报类型错）；sms/phone 共用同一必填分支保证两档合同的配置门逐字一致，不新造 phone 专属错误字符串。注意运行时 JSON 入口可能收到联合之外的任意字符串，`as never` 绕过仅限测试写法（见 5.4），生产代码不做任何类型断言放行。

### 5.4 admin store 测试（`__tests__/alert-channels-store.test.ts`）

- 位置：修改既有文件的 phone 一例（80–89 行 `rejects phone channel type`），新增两例 phone 残缺拒绝与一例未知类型拒绝；sms 三例与 webhook/feishu 接受例保持原样。
- 改之前：`it("rejects phone channel type")` 断言 `unsupported channel type: phone` 且读回 `null`——本条实施后此断言必然失效，这正是要改的用例，不许保留为「跳过」或改名冒充phone 仍被拒。翻转后 store 侧将不再有任何用例钉死白名单拒绝分支，故本条在同一文件补一例未知类型拒绝（`email`），断言与原 phone 拒绝例逐字同形。
- 改之后：把该用例替换为下述四例（环境隔离手法沿用既有 `beforeEach` 的 `GATEWAY_ADMIN_ALERTS_FILE` 临时目录，不 mock store 本身）：

```ts
it("accepts phone channel and reads phone fields back", async () => {
  await writeTenantAlertChannels("tenant-1", {
    channels: [
      {
        type: "phone",
        url: "",
        endpoint: "https://voice-gateway.example.invalid/call",
        recipients: ["13800000000"],
        authTokenEnv: "AGX_PHONE_TOKEN",
        signName: "AgenticX告警",
        templateCode: "VOICE_TEST_001",
        minSeverity: "HIGH",
      },
    ],
    dedupWindowSeconds: 600,
    rateLimitPerMinute: 10,
  });
  const got = await readTenantAlertChannels("tenant-1");
  expect(got?.channels).toHaveLength(1);
  expect(got?.channels[0]).toMatchObject({
    type: "phone",
    endpoint: "https://voice-gateway.example.invalid/call",
    recipients: ["13800000000"],
    authTokenEnv: "AGX_PHONE_TOKEN",
    signName: "AgenticX告警",
    templateCode: "VOICE_TEST_001",
  });
});

it("rejects phone channel without endpoint or url", async () => {
  await expect(
    writeTenantAlertChannels("tenant-1", {
      channels: [
        { type: "phone", url: "", recipients: ["13800000000"] },
      ],
    }),
  ).rejects.toThrow("channel endpoint is required");
  expect(await readTenantAlertChannels("tenant-1")).toBeNull();
});

it("rejects phone channel without recipients", async () => {
  await expect(
    writeTenantAlertChannels("tenant-1", {
      channels: [
        {
          type: "phone",
          url: "https://voice-gateway.example.invalid/call",
          recipients: [],
        },
      ],
    }),
  ).rejects.toThrow("channel recipients is required");
  expect(await readTenantAlertChannels("tenant-1")).toBeNull();
});

it("rejects unknown channel type", async () => {
  await expect(
    writeTenantAlertChannels("tenant-1", {
      channels: [
        { type: "email", url: "https://example.invalid/mail" } as never,
      ],
    }),
  ).rejects.toThrow("unsupported channel type: email");
  expect(await readTenantAlertChannels("tenant-1")).toBeNull();
});
```

注意前三例的对象字面量类型合法（phone 已入改后联合、`url` 仍为必填 string 但空串合法、recipients 已在类型内），拒绝发生在运行时校验路径，不需要 `as never`——翻转后的接受例同样不得保留 `as never`；不得为了过编译去放宽 store 的类型定义（例如把 `url` 改 optional 或把 `recipients` 改 any）。既有 route 测试（`channels-route.test.ts` 用 mock 模拟 store 抛错再断言路由返回 400）本条**不动**：它测的是路由错误映射，与 store 现行白名单无关；但汇报中不得再引用它作为「phone 被拒」的证据。

### 5.5 生产路径保持原样（未改动面）

- 不改 `Dispatch`/`claimDedup`/`claimRate` 的判定逻辑，不改 `deliver` 的 outcome 组装与限流键（sms 条已全量走 `channelTarget`，本条只扩展 `channelTarget` 的类型条件，该函数在 config.go 内），不改 `feishuCardPayload`、`smsPayload`、webhook JSON 体、未知类型回退、审计写入与 `ChannelOutcome` 结构体；不改四个真实告警源（`server.go` 的 policy_hit/预算分发点、`moderation.go`、`chaincheck.go`）——发不发电话仍完全由租户通道配置决定。
- 不改 `alert-channels-card.tsx`、`route.ts`；不新增 env 变量读取点（`authTokenEnv` 指向的环境变量由部署侧自备，代码只在发送时 `os.Getenv`）；不新增数据库迁移，不改 `enterprise/packages/db-schema`（含既有无关的 `users.phone` 列）。

## 6. FR / NFR / AC

- **FR-1 电话合同请求形状**：WHEN 租户配置了带 `recipients`、`endpoint`、`authTokenEnv`、`signName`、`templateCode` 的 phone 通道且对应环境变量的值为假令牌，THEN 网关向该 endpoint 发恰一次 POST，体含清洗后的 `to` 数组、`content` 等于 `[{SEVERITY}] {Title}: {Summary}`、顶层 source/severity/title/summary/tenant_id/trace_id 与同值 `template_params`、`sign_name`/`template_code` 透传，头含 `Content-Type: application/json` 与 `Authorization: Bearer {环境变量值}`；WHEN 同 DedupKey 重复 Dispatch，THEN 窗口内仍只有一次请求。
  - AC-1.1：`alertdispatch_test.go::TestDispatchPhoneRequestShapeAuthAndDedup` 按 5.2 代码逐字段断言请求体、鉴权头、去重后计数仍为 1，以及 `sent` outcome 的 Type=`phone`、URLDigest 等于 endpoint 的 sha256 前 12 位。
- **FR-2 令牌不回显**：WHEN phone 通道发送成功或因上游非 2xx 失败，THEN 审计链落盘文件与 outcome 中都不出现令牌值与目标原文（目标只以摘要形式出现）。
  - AC-2.1：同文件 `TestDispatchPhoneRequestShapeAuthAndDedup` 与 `TestDispatchPhoneNon2xxRecordsFailedWithoutTokenEcho` 均读审计目录原始文件全文，断言不含 `syntheticPhoneValue` 字面量；后者另断言 outcome 为 `phone/failed`。
- **FR-3 发送前失败语义**：WHEN `authTokenEnv` 指向的环境变量为空，THEN 不发出任何 HTTP 请求且 outcome 记 `failed`；WHEN 配置文件被绕过 admin 直写入无 recipients 的 phone 通道，THEN 同样不发请求、outcome 记 `failed`（由 `phonePayload` 的错误在发送前返回）。
  - AC-3.1：`TestDispatchPhoneMissingTokenEnvFailsWithoutRequest` 与 `TestDispatchPhoneMissingRecipientsFailsWithoutRequest`（均按 5.2 字面量代码）都在等到 `failed` 落审计后断言捕获计数为 0。若审计或计数不符即停工回报，不靠加 sleep 掩盖。
- **FR-4 限流继承**：WHEN 租户 `rateLimitPerMinute=1` 且以不同 DedupKey 连发两条 HIGH 告警走 phone 通道，THEN 网关只发一次请求，第二条通道 outcome 为 `rate_limited` 并落审计。
  - AC-4.1：`TestDispatchPhoneRateLimitedInherited` 断言捕获计数为 1 且审计中存在 `phone/rate_limited`。
- **FR-5 配置门 phone 接受与残缺拒绝**：WHEN 管理端写入带 endpoint 与至少一个号码的 phone 通道，THEN 落盘成功且 `readTenantAlertChannels` 原样读回 phone 六字段；WHEN phone 缺 endpoint/url 或缺 recipients，THEN 写入被既有通用文案拒绝且不落盘（读回 `null`）。
  - AC-5.1：`alert-channels-store.test.ts` 的 `accepts phone channel and reads phone fields back`、`rejects phone channel without endpoint or url`、`rejects phone channel without recipients` 按 5.4 字面量断言。
- **FR-6 未知类型仍拒绝且 sms 行为不变**：WHEN 管理端写入联合之外的类型（如 `email`），THEN 仍被 `unsupported channel type: email` 拒绝且不落盘；网关侧 sms 分支与五例、未知类型 relay-x 回退与既有 19 例回归全部保持原行为（鉴权错误插值后 sms 字面量不变）。
  - AC-6.1：`alert-channels-store.test.ts::rejects unknown channel type`（按 5.4 字面量，`as never` 仅限该测试写法）通过，且第 7 节全包回归命令中 `TestDispatchSMS*` 五例与 `TestDispatchUnknownTypeFallbackAndFilteredOutcome` 一并通过；实施报告登记 `offline_phone=passed` 时必须同行登记 `phone_live=blocked`，区分「合同离线可用」与「真实外呼」。
- **NFR-1 离线纯度与密钥纪律**：全部测试离线：Go 侧只访问回环 httptest 服务器，TS 侧只写临时目录；不发真实呼叫或短信、不读真实令牌或 endpoint 真值、不连库、不启服务；生产代码不把令牌值写进配置、审计、日志或错误响应（错误只含环境变量名与归一后类型名）。
  - AC-NFR1.1：在 06-platform 根执行 `rg -n "Authorization|os.Getenv" enterprise/apps/gateway/internal/alertdispatch/dispatcher.go`，期望命中只落在 sms/phone 共用鉴权分支的 `os.Getenv(envName)` 与 `req.Header.Set("Authorization", ...)` 两行，任何 `fmt.Errorf` 行都不含令牌变量；判定命令输出不含 `skipped`。

## 7. 测试命令

运行前准备：在 06-platform 仓库根目录执行（实施树就是 06-platform，规划树 07-integration 不放测试文件）。Go 侧需本机 Go 工具链可离线构建 `enterprise/apps/gateway` 模块；TS 侧需该仓依赖已安装（`pnpm` 工作区）。不需要网络、模型凭据、Docker 或任何真实通道凭据。

```bash
(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -run 'TestDispatchPhone' -count=1 -v)
(cd enterprise/apps/admin-console && pnpm exec vitest run src/lib/__tests__/alert-channels-store.test.ts)
(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -count=1)
```

前两条是本条新增/改写用例（期望退出码 0），第三条是既有 19 例 + 本条 5 例共 24 例回归（期望退出码 0）；任一条失败都按第 5 节停工规则回报，不改既有判定逻辑迎合断言。

### 7.1 完成判定

- 判定命令：`(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -run 'TestDispatchPhone' -count=1 -v) && (cd enterprise/apps/admin-console && pnpm exec vitest run src/lib/__tests__/alert-channels-store.test.ts) && (cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -count=1)`
- 说明：在 06-platform 仓库根目录执行。退出码为 0 表示离线切片成立：phone 合同请求/鉴权/回执、限流去重继承与 admin 配置门（phone 接受、残缺拒绝、未知类型拒绝、sms 不变）均被测试钉住，记账为 `offline_phone=passed`。同一记账后必须仍是 `phone_live=blocked;sms_live=blocked;feishu_live=blocked;sheet=yellow`——真实外呼须真实语音网关与凭据且待 D1 厂商绑定，清单 107 行划线与否由 D7 决定，本条不自行划线、不写 passed。任一子命令收集到的用例不是预期数量或输出含 `skipped`，记 `offline_phone=blocked`；断言不符记 `offline_phone=failed` 并停工。验收人运行的就是这一条命令。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响与前置 |
| --- | --- | --- |
| D1 | 电话厂商绑定：选哪家语音供应商、请求走语音模板 API 还是签名 RPC、文本播报与模板播报的取舍、主叫显示号码、播放次数、通话状态回执（接通/忙线/无人接听/失败码）与状态回调入口、模板与话术由谁在厂商侧维护 | 决定 `phone_live` 何时从 blocked 转为可验；绑定范围被限定在 `send` 的 phone 分支内（第 4 节推迟点声明），不依赖凭据时不得开工 |
| D2 | 凭据保管口径（与短信条 D2 共用）：本条沿用「配置存环境变量名、网关进程环境持真值」。若部署形态不允许进程持密（如容器只读文件挂载），是否允 files 引用（文件路径进配置、真值在 gitignore 的运行时文件里）须先定 | 影响 `authTokenEnv` 是否需要同义的 `authTokenFile` 字段；两条口径二选一时本条代码只实现 env 名一支 |
| D3 | 被叫来源与外呼授权：本条静态 `recipients` 列表之外，是否按 TenantID/UserID 从用户目录解析号码（仓内 `users.phone` 列现成但无解析面）、号码由哪个系统维护、离职号码如何清理；外呼需号码所有者的接听意愿依据，与短信的退订口径不同，值班电话组名单由谁确认 | phone 从「值班组广播」升级为「按人通知」的前置；本条不建用户目录查询、不读 `users.phone` |
| D4 | 三档通知策略：哪一严重度档位触发 phone（现由通道 `minSeverity` 配置表达）、未接通时是否升级重拨、与 feishu/sms 的先后次序（同时发还是逐级升级）、已接通如何确认 | 前置规划已登记的策略缺口；本条只保证 phone 通道本身按既有过滤/限流/去重工作，不建升级编排 |
| D5 | 卡片 UI 的 sms/phone 入口：类型下拉加「短信网关」「电话网关」、endpoint/recipients/环境变量名输入面与保存校验提示 | 本条不动 UI 的已知后果（sms/phone 通道在 UI 里类型显示为空但保存不被改写、UI 无法新建这两档）在此收口；须与 D1 的真实厂商字段一并设计（sms 与 phone 一起补，避免做两遍表单） |
| D6 | 内容与模板口径：通用合同的 `content` 是否够真实播报场景（长度截断与摘要改写策略）、`signName`/`templateCode` 在 phone 上分别对应主叫名与语音模板码时的持有与轮换 | 绑定子规划（D1）受理；本条透传字段不产生厂商语义 |
| D7 | 清单 107 行划线口径：本条落地后飞书消息、短信、电话三档合同均离线可验，但三档真实发送同为 blocked（无厂商凭据与线路实测）。是否按「离线合同成立即划线并保留 live 阻断标注」处理、标注措辞由谁定 | 决定 `sheet` 从 yellow 转为划线；本条默认保持 yellow，验收时由协调方按投标清单口径裁决，不由实施报告自行宣布 |

## 9. 回滚方式

本条预期改动面小且全是新增分支与可选联合成员：回滚 = 在 06-platform 把 `config.go` 的 `Type` 注释与字段注释的 phone 表述还原、`channelTarget` 条件还原为仅 sms、删去 `send` 的 phone case 与 `phonePayload`、鉴权头条件还原为仅 sms 的硬编码错误写法、store 类型联合与校验循环还原为三类与 sms 单分支、两处测试文件的新增与改写用例还原（恢复 `rejects phone channel type` 一例），即回到短信条落地后的状态（phone 再次被 store 拒绝）。已写入运行时文件的 phone 通道配置在回滚后会被网关当未知类型回退 JSON 投递——回滚操作时须同时清理 `alert-channels.json` 中的 phone 通道条目（该文件是运行时配置、不入 git，清理它不在代码回滚内，实施报告须登记）。无数据库迁移、无开关、无审计结构变更，回滚不涉及数据。

## 10. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 06-platform，路径相对该仓库根：

```text
enterprise/apps/gateway/internal/alertdispatch/config.go
enterprise/apps/gateway/internal/alertdispatch/dispatcher.go
enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go
enterprise/apps/admin-console/src/lib/alert-channels-store.ts
enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts
```

- 不得碰的文件或函数：`dispatcher.go` 的 `Dispatch`、`claimDedup`、`claimRate`、`deliver` 全函数（本条 `deliver` 无需任何改动，含其五处 `channelTarget` 调用）、`smsPayload` 与 `feishuCardPayload` 函数体、webhook JSON 体；`alert.go`、`chaincheck.go`；`enterprise/apps/gateway/internal/server/server.go`、`moderation.go` 的告警源调用点；`enterprise/apps/admin-console/src/app/api/admin/alerts/channels/route.ts` 与其 `__tests__/channels-route.test.ts`、`src/app/audit/alert-channels-card.tsx`；`enterprise/packages/db-schema` 全部文件（无迁移，含既有 `users.phone` 列）；`internal/audit/writer.go` 的 `ChannelOutcome`。
- 不得以任何理由新增语音专属配置字段、把 `smsPayload` 重构为共用助手、给 SMS 捕获助手改名或复制副本、引入任何厂商 SDK 或签名代码、把令牌真值写进配置文件/测试夹具/审计、把 `signName`/`templateCode` 的透传登记为「厂商已绑定」，或把通用合同的 fake 上游通过登记为真实电话已接通。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-107 电话，协调方 2026-12-17 确认）

- 电话不再推迟：三档（飞书消息、短信、电话）全部建设，电话档按短信档同构的通用 HTTP 语音网关合同离线先行，endpoint/recipients/authTokenEnv/signName/templateCode 复用、令牌只存环境变量名、真值只在进程环境；具体厂商绑定（语音 API、线路、主叫号码、通话回执）待凭据后另立子规划。
- 语义定版为外呼语音通知（网关侧文本播报），不做直呼对话形态，本条不新增语音专属字段。
- 收件人为通道级静态列表；离线通过后三档 live 发送同为 blocked，清单 107 行划线口径由 D7 裁决，本条不自行划线。

## 协调方裁决（D7，2026-12-17）

- 三档合同离线齐备即划线（飞书/SMS/phone 均有离线执行面）；三档 live 发送须真实凭据与厂商绑定，单列缺口。
- D2 凭据口径维持「配置存环境变量名、进程环境持真值」。D5 卡片 UI 入口不在本条。
