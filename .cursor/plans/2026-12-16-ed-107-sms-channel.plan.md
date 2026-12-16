# ED-107 短信告警通道（通用 HTTP 网关合同离线切片）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与实施树 `06-platform` 分支 `feat/ed-platform`，两边提交都是 `743970965758f427df07bab9197ae362fb2169fb`，2026-12-16。起草前先在 06-platform 执行 `git merge --ff-only integration/enterprise-delivery` 快进成功（`b8f78baac..743970965`，无合并提交），06-platform 工作区干净。下文行号是该提交上的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本条是 ED-107 的跟进子规划：前置两条（`2026-12-15-ed-107-alert-delivery`、`2026-12-16-ed-107-alert-tiers`）已合入的结论不重做——飞书卡片三档模板与正文行条件、非 2xx `failed` 回执、缺省去重键、未知类型回退、admin store 对 sms/phone 的真实拒绝均已在 HEAD 有测试钉死（见第 2 节）。

---

## 1. Goal

给告警分发新增一个 `sms` 通道类型：网关按一份厂商中立的通用 HTTP 短信网关合同（endpoint + JSON 体 `{to, content, template_params}` + 可选 Bearer 鉴权头，令牌本身只经环境变量名引用、从不落配置）向短信网关 POST，并把 `sent`/`failed`/`filtered`/`rate_limited` 回执写进既有审计链；管理端 store 接受 `sms` 配置并拒绝缺收件人/缺 endpoint 的残缺配置，`phone` 仍被硬拒绝。用户本轮决策短信先行、电话不动；真实短信发送须真实厂商凭据，本条不提供、不冒充——具体厂商绑定（签名 RPC 与否）明确推迟，见第 4、8 节。离线切片通过后清单 107 行仍保持黄色，不划线：live 短信缺真实网关与凭据，电话通道仍缺失。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-107（前置两条子规划同口径）。清单原文（sheet seq 107，建议完成）：「三档通知：飞书消息、短信、电话」。口径以复核文件为准：`../wave0/06.md:15` 内部盘点已被 `../wave0/06-review.md:9` 修正，写明「107 明确为飞书消息、短信、电话，分别验收，不是日志严重度」。前置规划 `2026-12-16-ed-107-alert-tiers.plan.md` 第 8 节 D1 已把短信立项列为前置待决，本条即该立项的离线切片；其第 5.2 节钉死的「sms 被 store 拒绝」在本条实施后由「接受 sms、仍拒绝 phone」取代，前置测试须同步改（见 5.4），其余前置断言（飞书模板、failed 回执、缺省去重键、未知类型 `relay-x` 回退）保持不动、不重测。

```mermaid
flowchart LR
  src["告警源 policy_hit / budget_alert / chain_check"] --> disp["Dispatcher.Dispatch<br/>归一严重度·缺省去重键·查配置"]
  disp -->|"claimDedup 窗口内"| drop["丢弃不落审计"]
  disp --> deliver["deliver 逐通道<br/>MinSeverity 过滤 → claimRate 限流 → send"]
  deliver -->|"type=feishu"| card["feishuCardPayload 既有"]
  deliver -->|"type=sms 本条新增"| sms["smsPayload 通用 HTTP 合同<br/>POST endpoint · to/content/template_params<br/>可选 Bearer（env 名引用）"]
  deliver -->|"type=webhook 或未知"| jsonpost["通用 JSON POST 既有"]
  deliver --> audit["writeAudit 逐通道 outcome<br/>Type/URLDigest/Outcome"]
  admin["admin-console alert-channels-store"] -->|"落盘 alert-channels.json<br/>含 endpoint/recipients/env 名"| loader["ConfigLoader 10s 轮询"]
  loader --> disp
  admin -.->|"type=phone"| reject["unsupported channel type: phone 拒绝不变"]
  vendor["具体厂商绑定（签名 RPC 等）<br/>待凭据后立项 D1"] -.->|"只替换 sms 分支内<br/>payload 与鉴权拼装"| sms
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 通道类型联合两侧只有两类。Go `ChannelConfig.Type` 注释「webhook \| feishu」；TS `AlertChannel.type` 同为 `"webhook" \| "feishu"`；卡片 UI 本地类型亦然（本条不动卡片 UI，见第 3 节 Out of scope 与 D5） | `enterprise/apps/gateway/internal/alertdispatch/config.go` 结构体 `ChannelConfig`；`enterprise/apps/admin-console/src/lib/alert-channels-store.ts` 类型 `AlertChannel`；`enterprise/apps/admin-console/src/app/audit/alert-channels-card.tsx` 类型 `AlertChannel` | config.go 12–19；store.ts 5–9；card.tsx 21–25 |
| 配置面：租户级 `{channels, dedupWindowSeconds, rateLimitPerMinute}`；`ConfigLoader` 从环境变量 `GATEWAY_ADMIN_ALERTS_FILE` 或默认 `.runtime/admin/alert-channels.json` 每 10 秒轮询，文件缺失清空快照、坏解析保留旧快照。**通道配置只是运行时文件、无数据库表**：`.runtime/` 被 `.gitignore` 忽略（仓库根 `.gitignore:120 enterprise/.runtime/`），`enterprise/packages/db-schema` 内搜不到 alert-channels 通道实体。本条因此不需要任何迁移；实施第一步须复跑复核（见 5.0） | `config.go` 结构体 `TenantAlertConfig`、`ConfigLoader.Start`/`Reload`；`alert-channels-store.ts` 函数 `configPath` | config.go 21–26、57–97；store.ts 23–28 |
| 既有密钥保管口径（本条沿用）：通道 URL 即凭据本体，明文落在 gitignore 的运行时文件 `alert-channels.json` 里；回执只记 `URLDigest`（目标字符串 sha256 十六进制前 12 位），从不记 URL 原文；网关进程级密钥走环境变量（如 `GATEWAY_INTERNAL_TOKEN`，仓内多处）。本条对短信取其混合：endpoint 与收件人是普通配置进运行时文件，**令牌值不进文件**，文件只存环境变量名 `authTokenEnv`，网关发送时才 `os.Getenv` 解析 | `dispatcher.go` 函数 `urlDigest`、`deliver` 的 outcome 组装与失败日志；`config.go` 文件头注释 | dispatcher.go 120–145、302–305；config.go 31–33 |
| 发送与失败语义：`send` 对 `feishu` 走卡片、其余一切 type（含 webhook 与未知字符串）走 default JSON；HTTP 非 2xx 返回错误，`deliver` 记 `failed` 并打一条不含目标与请求体的 Warn 日志；outcome 的 Type 记配置原值、URLDigest 记 `ch.URL` 的 12 位摘要。`send` 是具体方法、包内没有 sender 接口——本条的「接口」就是 `send` 的 sms 分支加两个纯函数助手，厂商绑定只换这处（见第 4 节的推迟点声明） | `dispatcher.go` 函数 `send`、`deliver`；`enterprise/apps/gateway/internal/audit/writer.go` 结构体 `ChannelOutcome` | dispatcher.go 112–148、170–213；writer.go 26–30 |
| 本条要 inheriting 的分发管线（不改判定、只加分支）：`Dispatch` 归一严重度、缺省去重键 `Source\|Title\|TraceID`、去重窗口内直接返回；`deliver` 逐通道 MinSeverity 过滤 → 按 `TenantID\|idx\|urlDigest` 键限流 → `send`；15 秒超时上下文、5 秒 HTTP 客户端超时在 `NewDispatcher`。sms 通道天然继承 filtered/rate_limited/failed/sent 四种 outcome 与去重窗口 | `dispatcher.go` 函数 `Dispatch`、`claimDedup`、`deliver`、`claimRate`、`NewDispatcher` | dispatcher.go 40–53、62–98、112–168 |
| 收件人没有现成来源：`Alert` 结构体只有 TenantID/Source/Severity/Title/Summary/TraceID/SessionID/UserID/Model/DedupKey/EventTime，**没有手机号字段**；`UserID` 是用户标识不是号码，全仓也没有用户目录→手机号的解析面。本条把收件人定为通道配置上的静态列表 `recipients`（租户级值班号码组），这是唯一不新造用户目录查询的可落地来源；按用户解析号码留作 D3 | `enterprise/apps/gateway/internal/alertdispatch/alert.go` 结构体 `Alert` | alert.go 5–18 |
| 短信侧全仓仍无任何实现（起草时在 06-platform HEAD 对 `enterprise/` 与 `agenticx/` 全量搜 `\bsms\b`、`dysms`、`twilio`、`SendSms`、「短信」，不含 `.cursor/plans`）：命中只剩三处——前置 store 测试的拒绝字符串、两处同文案澄清提示「（例如：值班群 / 短信 / 邮件）」、路由测试的 mock 字符串。`aliyun` 命中全部是百炼/DashScope 模型与镜像仓库覆盖层，无短信供应商客户端、无签名代码、无模板/签名配置键 | `enterprise/apps/admin-console/src/lib/disambiguation-types.ts`；`enterprise/apps/web-portal/src/lib/disambiguation-types.ts`；`enterprise/apps/admin-console/src/app/api/admin/alerts/channels/__tests__/channels-route.test.ts` | 两处 disambiguation-types.ts 94；channels-route.test.ts 99、106 |
| 管理端是唯一配置写入口：`writeTenantAlertChannels` 落盘前逐通道校验，现行逻辑先查 url 非空、再查类型白名单（webhook/feishu 之外抛 `unsupported channel type: {type}`）；路由 `PUT` 把该错误映射为 HTTP 400 `code=40001`、message 为错误原文。路由层无需改动，本条只改 store 的校验与类型联合 | `alert-channels-store.ts` 函数 `writeTenantAlertChannels`；`enterprise/apps/admin-console/src/app/api/admin/alerts/channels/route.ts` 函数 `PUT` | store.ts 50–63；route.ts 26–51 |
| 前置切片已在 HEAD 钉死、本条不得重做也不得改坏：`alertdispatch_test.go` 共 603 行、14 例，含 `TestDispatchFeishuCardTemplatesAndBody`（三档模板+正文条件）、`TestDispatchFeishuNon2xxRecordsFailedOutcome`（`failed` 落审计+12 位摘要）、`TestDispatchDefaultDedupKeyIncludesTitle`、`TestDispatchUnknownTypeFallbackAndFilteredOutcome`（未知类型 relay-x 回退 JSON、feishu 记 filtered）；`alert-channels-store.test.ts` 第 25–45 行现行钉死 sms 与 phone 双拒绝，本条只改其中 sms 一例 | `enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go`；`enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts` | test.go 426–603；store.test.ts 25–60 |

结论：短信档的缺失是通道本体缺失，与前置规划的判断一致；但分发管线（去重/限流/过滤/审计）已完备，缺的只是一个发送分支与一侧配置面。本条用厂商中立的通用 HTTP 合同把这一分支离线钉死，把「选哪家厂商、怎么签名、凭据从哪来」推迟到凭据到位后的绑定子规划（D1/D2），不预建任何厂商客户端。

## 3. In scope / Out of scope

### In scope

- Go 配置模型：在 `ChannelConfig` 增加 sms 字段（`endpoint`/`recipients`/`authTokenEnv`/`signName`/`templateCode`，全部 omitempty，老配置零影响），并增加 `channelTarget` 助手供 outcome 摘要与限流键取 sms 的有效 endpoint（见 5.1）。
- Go 分发分支：`deliver` 的 outcome 摘要与限流键改走 `channelTarget`；`send` 新增 `sms` 分支与 `smsPayload` 纯函数——通用 HTTP 合同的请求体、Authorization 头的环境变量解析、缺收件人/缺 endpoint/令牌环境变量为空时的发送前失败（见 5.2）。
- 管理端配置门：store 的 `AlertChannel` 类型联合增加 `"sms"` 与五个 sms 可选字段；`writeTenantAlertChannels` 接受 sms、按类型分别校验 sms 的 endpoint（endpoint 或 url 非空）与 recipients（至少一个非空号码），`phone` 及一切其他类型继续抛 `unsupported channel type: {type}`（见 5.3）。
- 测试：Go 侧追加短信捕获助手与五例（请求形状+鉴权+sent+去重继承、非 2xx→failed 且审计不含令牌、令牌 env 为空时失败且上游零请求、直写配置缺 recipients 时失败且上游零请求、限流继承 rate_limited）；TS 侧改 store 测试的 sms 一例为接受+字段往返，新增缺 endpoint/缺 recipients 两例拒绝，phone 拒绝例原样保留（见 5.2、5.4）。
- 记账：离线命令通过只更新离线结论；`sms_live=blocked`（无真实网关/凭据）、`phone=missing`、`sheet=yellow` 保持不变（见第 4、7.1 节）。

### Out of scope

- 具体厂商绑定：任何厂商的签名算法、请求格式、回执码解析（如签名 RPC 风格的供应商 API）、供应商 SDK 引入——全部推迟到 D1 凭据到位后另立绑定子规划，本条的通用合同不冒充任何真实厂商已打通。
- 真实发送：不向任何真实短信网关发消息，不读不写真实 `alert-channels.json` 真值，不使用任何真实号码、令牌或模板。
- 电话通道：不新增 `phone` 类型、呼叫分支、号码授权或通话回执；store 继续拒绝 `phone`，网关 `send` 不识别 phone（配置被绕过 store 手写入文件时，phone 与未知类型一样落 default JSON 分支——那不是电话能力，见第 4 节）。
- 收件人解析：不做按 UserID 查用户目录得号码的逻辑，不改 `Alert` 结构体；本条收件人只来自通道配置静态列表（来源改造见 D3）。
- 卡片 UI：`alert-channels-card.tsx` 的类型联合和下拉选项本条不动（无「短信网关」选项）。已知后果如实登记：UI 加载到既有 sms 通道时类型下拉显示为空选项，但通道对象本身不被改写、保存时原样带回；为 UI 补 sms 入口需要 endpoint/recipients/令牌环境变量名三个输入面，单独立项（D5），不在本条顺手加半个表单。
- 三档通知策略（严重度档位→通道/接收人的映射表、未 ack 升级、已读状态）与 `rateLimit()` 注释「0=不限」和代码「≤0 返回 10」的旧不一致（前置规划 D4）——均不在本条，本条不钉默认限流的 0 语义。
- 数据库迁移、db-schema 改动、路由文件改动、审计结构体改动：通道配置只是运行时文件（第 2 节证据行），`ChannelOutcome` 三个字段已够用。
- 不连库、不启服务、不启桌面端；主规划第 3.2 节纪律：不自动提交推送合并部署、不以替身冒充实测、不预建上游能力。

## 4. 契约引用

无主规划 C-编号对应 ED-107。本条定义并钉死以下短信合同字符串（除注明「既有」外均为本条新造，实施时原样使用，不另造同义名）：

- 通道类型联合（改后）：`webhook | feishu | sms`，三处镜像：Go `ChannelConfig.Type` 注释与字段、TS `AlertChannel.type`。卡片 UI 本地联合仍是两类（Out of scope 已登记）。`phone` 不在联合内，任何一层出现都是拒绝或回退 JSON，不得在实施报告中登记成电话通道已存在。
- Go 配置字段（`config.go` 的 `ChannelConfig`，json tag 原样）：既有 `type`、`url`、`minSeverity`；新增 `endpoint`（sms 网关地址，空时回退 `url`）、`recipients`（string 数组，号码字面量）、`authTokenEnv`（**环境变量名，不是令牌值**）、`signName`、`templateCode`（后两者为透传元数据，见下）。
- TS 配置字段（`alert-channels-store.ts` 的 `AlertChannel`）与 Go 一一同名同义：`endpoint?: string`、`recipients?: string[]`、`authTokenEnv?: string`、`signName?: string`、`templateCode?: string`；`url` 保持必填字符串（sms 可填空串，此时必须有 endpoint）。
- 管理端校验（`writeTenantAlertChannels`）：类型不在 `webhook|feishu|sms` → 抛 `unsupported channel type: {type}`（既有文案，phone 命中此句）；sms 且 endpoint 与 url 都为空 → 抛 `channel endpoint is required`（本条新增文案）；sms 且 recipients 无任一非空号码 → 抛 `channel recipients is required`（本条新增文案）；webhook/feishu 且 url 为空 → 抛既有 `channel url is required`。路由层映射不变：HTTP 400、`code=40001`、message 为上述错误原文（route.ts 既有）。
- 请求合同（`send` 的 sms 分支，通用 HTTP 网关）：方法 POST，目标为有效 endpoint（`endpoint` 非空取它，否则取 `url`），头 `Content-Type: application/json`、`User-Agent: agenticx-gateway-alertdispatch/1.0`（既有），`Authorization: Bearer {token}` 仅当 `authTokenEnv` 非空时设置，token 为发送时 `os.Getenv(authTokenEnv)` 的值。请求体 JSON 字段原样：`to`（清洗后非空号码数组，顺序同配置）、`content`（格式 `[{SEVERITY}] {Title}: {Summary}`，如 `[CRITICAL] 策略命中: 规则 x`）、`source`、`severity`（归一后）、`title`、`summary`、`tenant_id`、`trace_id`、`template_params`（对象，含 `source`/`severity`/`title`/`summary`/`tenant_id`/`trace_id` 六键，与体顶层同值）；`sign_name` 仅当配置 `signName` 非空时出现、`template_code` 仅当 `templateCode` 非空时出现（透传，通用合同不赋予它们任何签名/前缀语义）。
- 发送前失败（均不发请求、直接记 `failed`）：recipients 清洗为空 → 错误 `channel sms recipients is required`；有效 endpoint 为空 → `channel sms endpoint is required`；`authTokenEnv` 非空但对应环境变量为空 → `channel sms auth token env {name} is empty`（{name} 为环境变量名，绝不含令牌值）。HTTP 非 2xx 沿用既有错误形状 `channel {type} responded http {code}`（dispatcher.go:209），不回显响应体。
- 回执 outcome（既有）：`sent | failed | filtered | rate_limited`，Type 记配置原值（sms 记 `sms`）；`URLDigest` 为有效目标（sms 时是 endpoint，见 `channelTarget`）的 sha256 前 12 位十六进制，既有一致。审计与日志任何位置不得出现令牌值、`Authorization` 头值或 endpoint 原文以外的目标原文（既有口径：目标只出现在 URLDigest 里）。
- **厂商绑定推迟点（本条最重要的边界声明）**：本条实现的是厂商中立的通用 HTTP 合同；具体厂商绑定被推迟到凭据到位后的绑定子规划（D1），其落点被限定在 `dispatcher.go` 的 `send` sms 分支内部——届时只需替换 `smsPayload` 的体拼装与 Authorization 头的拼装方式（例如换成某厂商的签名 RPC 请求），`deliver` 的过滤/限流/去重与 outcome 记账路径不用动。本条不出现任何厂商名、签名参数名或 SDK 依赖；合同里的 `signName`/`templateCode` 字段名只是为那次绑定预留的透传位，在绑定落地前不产生任何厂商语义，实施与汇报中不得表述为「已对接某厂商」「签名已就绪」。

## 5. 改动清单

### 5.0 实施第一步复核（只读，失败即停工）

在 06-platform 根目录执行并核对：`git branch --show-current` 为 `feat/ed-platform`；`rg -n "alert-channels|AlertChannel" enterprise/packages/db-schema` 无命中（确认无迁移需求，若有命中停工回报）；`rg -n 'urlDigest\(ch\.URL\)' enterprise/apps/gateway/internal/alertdispatch/dispatcher.go` 恰 4 处（deliver 的 rateKey 一处 + filtered/rate_limited/failed/sent 四处 outcome 里各一，合计以现场 grep 为准——行号见第 2 节）。任一不符先回报，不动手。

### 5.1 Go 配置模型（config.go）

- 位置：`enterprise/apps/gateway/internal/alertdispatch/config.go` 结构体 `ChannelConfig`（12–19 行）与其后新增助手。import 块需加一行 `strings`。
- 改之前：结构体只有 `Type`/`URL`/`MinSeverity`；`send` 与 `deliver` 直接用 `ch.URL` 作目标与摘要。
- 改之后：

```go
// ChannelConfig 描述一个出站告警通道。当前支持：
//   - type=webhook：通用 JSON POST（自有运维端点）
//   - type=feishu ：飞书群机器人 webhook（interactive 卡片）
//   - type=sms    ：通用 HTTP 短信网关（endpoint + 可选 Bearer，令牌只经环境变量名引用；
//     具体厂商绑定待凭据后立项，见 ED-107 短信子规划契约与 D1）
type ChannelConfig struct {
	Type        string   `json:"type"` // webhook | feishu | sms
	URL         string   `json:"url"`
	MinSeverity string   `json:"minSeverity,omitempty"` // 默认 MEDIUM
	Endpoint    string   `json:"endpoint,omitempty"`    // sms 网关地址；空时回退 URL
	Recipients  []string `json:"recipients,omitempty"`  // sms 收件号码（通道级静态列表）
	AuthTokenEnv string  `json:"authTokenEnv,omitempty"` // 仅存环境变量名；令牌值从不落配置
	SignName    string   `json:"signName,omitempty"`    // sms 透传位；厂商绑定前无语义
	TemplateCode string  `json:"templateCode,omitempty"` // sms 透传位；厂商绑定前无语义
}

// channelTarget 返回 outcome 摘要与限流键使用的通道目标：sms 用 endpoint
// （空时回退 URL），其余类型用 URL。保证只配 endpoint 的 sms 通道摘要不退化为常量。
func channelTarget(ch ChannelConfig) string {
	if strings.EqualFold(strings.TrimSpace(ch.Type), "sms") && strings.TrimSpace(ch.Endpoint) != "" {
		return ch.Endpoint
	}
	return ch.URL
}
```

### 5.2 Go 分发分支与短信测试（dispatcher.go、alertdispatch_test.go）

生产改动两处，都在 `dispatcher.go`，import 块加一行 `os`：

1. `deliver`（112–148 行）把全部 `urlDigest(ch.URL)`（rateKey 与四个 outcome 分支）替换为 `urlDigest(channelTarget(ch))`。除此之外 `deliver` 的过滤、限流、记账逻辑一字不动——sms 由此继承既有管线。
2. `send`（170–213 行）：sms 分支拼 `smsPayload`、把 POST 目标换成 `channelTarget(ch)`、构造请求后按 `authTokenEnv` 补 Authorization 头。改后全文（webhook/feishu 与未知类型的既有路径原样）：

```go
func (d *Dispatcher) send(ctx context.Context, ch ChannelConfig, alert Alert) error {
	var payload []byte
	var contentType = "application/json"
	targetURL := ch.URL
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
	case "webhook":
		fallthrough
	default:
		body := map[string]any{ /* 既有 webhook 体不变 */ }
		var err error
		payload, err = json.Marshal(body)
		if err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("User-Agent", "agenticx-gateway-alertdispatch/1.0")
	if strings.EqualFold(strings.TrimSpace(ch.Type), "sms") && strings.TrimSpace(ch.AuthTokenEnv) != "" {
		envName := strings.TrimSpace(ch.AuthTokenEnv)
		token := os.Getenv(envName)
		if token == "" {
			return fmt.Errorf("channel sms auth token env %s is empty", envName)
		}
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := d.client.Do(req)
	/* 既有：非 2xx 返回 channel {type} responded http {code}，不记响应体 */
}
```

`smsPayload` 紧挨 `feishuCardPayload` 新增（纯函数，无网络、无 env 读取）：

```go
// smsPayload 构造通用 HTTP 短信网关请求体（厂商中立合同，见子规划第 4 节）。
// 具体厂商签名绑定待凭据后在本函数与 send 的鉴权头拼装处替换，deliver 路径不变。
func smsPayload(ch ChannelConfig, alert Alert) ([]byte, error) {
	recipients := make([]string, 0, len(ch.Recipients))
	for _, r := range ch.Recipients {
		if v := strings.TrimSpace(r); v != "" {
			recipients = append(recipients, v)
		}
	}
	if len(recipients) == 0 {
		return nil, fmt.Errorf("channel sms recipients is required")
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

随后在 `alertdispatch_test.go` 末尾（603 行之后）追加短信捕获助手与四例；import 块加 `crypto/sha256`、`encoding/hex`、`io` 三行。既有 `capture`/`newWebhookCapture` 只记请求体、不记头，短信合同要断言 Authorization 与 Content-Type，故新助手独立定义、不改既有助手（避免动到 14 例前置用例的捕获语义）：

```go
// --- ED-107 短信：通用 HTTP 合同捕获助手（记 body + 关键头 + 状态码可控） ---

type smsCapture struct {
	mu           sync.Mutex
	bodies       []string
	auths        []string
	contentTypes []string
	status       int
}

func (c *smsCapture) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.bodies)
}

func startSMSCapture(t *testing.T, status int) (*smsCapture, *httptest.Server) {
	t.Helper()
	c := &smsCapture{status: status}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		c.mu.Lock()
		c.bodies = append(c.bodies, string(raw))
		c.auths = append(c.auths, r.Header.Get("Authorization"))
		c.contentTypes = append(c.contentTypes, r.Header.Get("Content-Type"))
		c.mu.Unlock()
		w.WriteHeader(c.status)
	}))
	t.Cleanup(server.Close)
	return c, server
}

func smsAuditRaw(t *testing.T, dir string) string {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(dir, "audit-*.jsonl"))
	raw := ""
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err == nil {
			raw += string(b)
		}
	}
	return raw
}

const syntheticSmsValue = "fake-sms-token-for-test"

func smsTestChannel(endpoint string) ChannelConfig {
	return ChannelConfig{
		Type: "sms", Endpoint: endpoint,
		Recipients:   []string{"13800000000", " 13900000001 "},
		AuthTokenEnv: "AGX_TEST_SMS_TOKEN",
		SignName:     "AgenticX告警", TemplateCode: "SMS_TEST_001",
		MinSeverity:  "LOW",
	}
}

// --- ED-107 短信：请求形状 + 鉴权头 + sent 落审计且不回显令牌；去重继承 ---

func TestDispatchSMSRequestShapeAuthAndDedup(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{smsTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	alert := Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "策略命中", Summary: "规则 x", TraceID: "trace-sms-1", DedupKey: "sms-1",
	}
	d.Dispatch(alert)
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "短信网关收到请求")
	d.Dispatch(alert) // 同 DedupKey：去重窗口内不重发（既有管线继承）
	time.Sleep(200 * time.Millisecond)
	if got := hook.count(); got != 1 {
		t.Fatalf("去重窗口内 sms 应只发 1 条，实际 %d", got)
	}

	hook.mu.Lock()
	auth, ctype, bodyRaw := hook.auths[0], hook.contentTypes[0], hook.bodies[0]
	hook.mu.Unlock()
	if auth != "Bearer "+syntheticSmsValue {
		t.Fatalf("Authorization 头应为 Bearer 环境变量值: %q", auth)
	}
	if ctype != "application/json" {
		t.Fatalf("Content-Type 应为 application/json: %q", ctype)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(bodyRaw), &body); err != nil {
		t.Fatalf("sms 请求体不是合法 JSON: %v", err)
	}
	to, _ := body["to"].([]any)
	if len(to) != 2 || to[0] != "13800000000" || to[1] != "13900000001" {
		t.Fatalf("to 应为清洗后号码数组（空格已 trim）: %v", body["to"])
	}
	if body["content"] != "[CRITICAL] 策略命中: 规则 x" {
		t.Fatalf("content 格式不符: %v", body["content"])
	}
	if body["severity"] != "CRITICAL" || body["source"] != "policy_hit" || body["trace_id"] != "trace-sms-1" {
		t.Fatalf("顶层字段不符: %v", body)
	}
	if body["sign_name"] != "AgenticX告警" || body["template_code"] != "SMS_TEST_001" {
		t.Fatalf("sign_name/template_code 应透传: %v", body)
	}
	tp, _ := body["template_params"].(map[string]any)
	if tp["title"] != "策略命中" || tp["tenant_id"] != "tenant-1" {
		t.Fatalf("template_params 不符: %v", tp)
	}

	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "sent") != nil }, "sms sent 落审计")
	ev := findAlertDispatch(t, auditDir, "sent")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("sms 审计事件不完整: %+v", ev)
	}
	ch := ev.AlertDispatch.Channels[0]
	sum := sha256.Sum256([]byte(server.URL))
	wantDigest := hex.EncodeToString(sum[:])[:12]
	if ch.Type != "sms" || ch.Outcome != "sent" || ch.URLDigest != wantDigest {
		t.Fatalf("outcome 应为 sms/sent 且摘要按 endpoint 计算: %+v want %s", ch, wantDigest)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticSmsValue) {
		t.Fatal("审计文件不得出现短信令牌")
	}
}

// --- ED-107 短信：非 2xx → failed，上游不回显令牌 ---

func TestDispatchSMSNon2xxRecordsFailedWithoutTokenEcho(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusInternalServerError)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{smsTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "失败例", Summary: "s", DedupKey: "sms-fail-1",
	})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "500 捕获服务收到请求")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "sms failed 落审计")
	ev := findAlertDispatch(t, auditDir, "failed")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("failed 审计事件不完整: %+v", ev)
	}
	if ch := ev.AlertDispatch.Channels[0]; ch.Type != "sms" || ch.Outcome != "failed" {
		t.Fatalf("outcome 应为 sms/failed: %+v", ch)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticSmsValue) {
		t.Fatal("失败回执不得回显短信令牌")
	}
}

// --- ED-107 短信：令牌环境变量为空 → 发送前失败，上游零请求 ---

func TestDispatchSMSMissingTokenEnvFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", "") // AuthTokenEnv 已配置但值为空
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{smsTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无令牌例", Summary: "s", DedupKey: "sms-notoken-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无令牌 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("令牌环境变量为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 短信：直写配置缺 recipients → 发送前失败，上游零请求 ---

func TestDispatchSMSMissingRecipientsFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	ch := smsTestChannel(server.URL)
	ch.Recipients = nil // 绕过 admin store 直写配置文件时的残缺形态
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{ch}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无收件人例", Summary: "s", DedupKey: "sms-norecip-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无收件人 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("recipients 为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 短信：限流继承（RateLimitPerMinute=1 时第二条 rate_limited） ---

func TestDispatchSMSRateLimitedInherited(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{smsTestChannel(server.URL)},
			RateLimitPerMinute: 1,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	for i := 0; i < 2; i++ {
		d.Dispatch(Alert{
			TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
			Title: fmt.Sprintf("限流例 %d", i), Summary: "s",
			DedupKey: fmt.Sprintf("sms-rl-%d", i),
		})
	}
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "限流后仅 1 条送达短信网关")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "rate_limited") != nil }, "rate_limited 落审计")
	ev := findAlertDispatch(t, auditDir, "rate_limited")
	if ev == nil || ev.AlertDispatch == nil {
		t.Fatalf("rate_limited 审计事件不完整: %+v", ev)
	}
	found := false
	for _, ch := range ev.AlertDispatch.Channels {
		if ch.Type == "sms" && ch.Outcome == "rate_limited" {
			found = true
		}
	}
	if !found {
		t.Fatalf("应有 sms/rate_limited outcome: %+v", ev.AlertDispatch.Channels)
	}
}
```

断言不符时停工并回报。禁止为了让断言变绿去改 `deliver` 的过滤/限流判定、`claimDedup`/`claimRate`、既有 14 例用例或 `feishuCardPayload`；若实现与第 4 节合同不符（例如现行 `send` 的 default 分支意外吞掉 sms），按停工规则回报证据，不绕开 sms 分支去复用 webhook 的 JSON 体冒充短信合同。注意 `Dispatch` 是异步发送：所有「零请求」断言必须在等到对应审计 outcome 落盘之后再验，不许靠 sleep 猜时序（去重继承一例里的 200ms 只用于确认重复 Dispatch 未新增请求，与既有用例同口径）。

### 5.3 admin store 接受 sms（alert-channels-store.ts）

- 位置：`enterprise/apps/admin-console/src/lib/alert-channels-store.ts` 类型 `AlertChannel`（5–9 行）与函数 `writeTenantAlertChannels` 的校验循环（57–63 行）。路由文件 `route.ts` 不动（其错误映射已通用）。
- 改之前：联合只有 webhook/feishu；校验先查 url 再查类型白名单，sms 在落盘前被拒。
- 改之后：

```ts
export type AlertChannel = {
  type: "webhook" | "feishu" | "sms";
  url: string;
  minSeverity?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  // sms 通用 HTTP 网关合同字段（与 Go ChannelConfig 同名）：
  endpoint?: string; // sms 网关地址；与 url 二选一必填
  recipients?: string[]; // sms 收件号码（通道级静态列表）
  authTokenEnv?: string; // 只存环境变量名；令牌值从不落盘
  signName?: string; // 透传位；厂商绑定前无语义
  templateCode?: string; // 透传位；厂商绑定前无语义
};
```

校验循环改为先类型白名单、再分类型必填（webhook/feishu 的既有错误文案与 phone 的拒绝文案保持不变）：

```ts
for (const channel of channels.channels ?? []) {
  if (
    channel.type !== "webhook" &&
    channel.type !== "feishu" &&
    channel.type !== "sms"
  ) {
    throw new Error(`unsupported channel type: ${channel.type}`);
  }
  if (channel.type === "sms") {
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

为什么这样改：类型先行让 `phone` 的拒绝原因稳定（即使同时缺 url 也报类型错）；sms 的两条必填错误字符串与 Go 侧发送前失败文案同根（`channel endpoint is required`，recipients 侧 store 为 `channel recipients is required`、网关为 `channel sms recipients is required`，两段文案在第 4 节已分别写死，不要求逐字相同但不许现场改名）。注意运行时 JSON 入口可能收到联合之外的任意字符串，`as never` 绕过仅限测试写法（见 5.4），生产代码不做任何类型断言放行。

### 5.4 admin store 测试（`__tests__/alert-channels-store.test.ts`）

- 位置：修改既有文件的 sms 一例，新增两例拒绝；`rejects phone channel type` 与 webhook/feishu 接受例保持原样。
- 改之前：`it("rejects sms channel type")` 断言 `unsupported channel type: sms` 且读回 `null`——本条实施后此断言必然失效，这正是要改的用例，不许保留为「跳过」或改名冒充。
- 改之后：把该用例替换为下述三例（环境隔离手法沿用既有 `beforeEach` 的 `GATEWAY_ADMIN_ALERTS_FILE` 临时目录，不 mock store 本身）：

```ts
it("accepts sms channel and reads sms fields back", async () => {
  await writeTenantAlertChannels("tenant-1", {
    channels: [
      {
        type: "sms",
        url: "",
        endpoint: "https://sms-gateway.example.invalid/send",
        recipients: ["13800000000"],
        authTokenEnv: "AGX_SMS_TOKEN",
        signName: "AgenticX告警",
        templateCode: "SMS_TEST_001",
        minSeverity: "HIGH",
      },
    ],
    dedupWindowSeconds: 600,
    rateLimitPerMinute: 10,
  });
  const got = await readTenantAlertChannels("tenant-1");
  expect(got?.channels).toHaveLength(1);
  expect(got?.channels[0]).toMatchObject({
    type: "sms",
    endpoint: "https://sms-gateway.example.invalid/send",
    recipients: ["13800000000"],
    authTokenEnv: "AGX_SMS_TOKEN",
    signName: "AgenticX告警",
    templateCode: "SMS_TEST_001",
  });
});

it("rejects sms channel without endpoint or url", async () => {
  await expect(
    writeTenantAlertChannels("tenant-1", {
      channels: [
        { type: "sms", url: "", recipients: ["13800000000"] },
      ],
    }),
  ).rejects.toThrow("channel endpoint is required");
  expect(await readTenantAlertChannels("tenant-1")).toBeNull();
});

it("rejects sms channel without recipients", async () => {
  await expect(
    writeTenantAlertChannels("tenant-1", {
      channels: [
        {
          type: "sms",
          url: "https://sms-gateway.example.invalid/send",
          recipients: [],
        },
      ],
    }),
  ).rejects.toThrow("channel recipients is required");
  expect(await readTenantAlertChannels("tenant-1")).toBeNull();
});
```

注意拒绝两例的对象字面量本身类型合法（sms 已入改后联合、`url` 仍为必填 string 但空串合法、recipients 已在类型内），拒绝发生在运行时校验路径，不需要 `as never`；不得为了过编译去放宽 store 的类型定义（例如把 `url` 改 optional 或把 `recipients` 改 any）。既有 route 测试（`channels-route.test.ts` 用 mock 模拟 store 抛 `unsupported channel type: sms` 再断言路由返回 400）本条**不动**：它测的是路由错误映射，mock 与 store 现行白名单无关；但汇报中不得再引用它作为「sms 被拒」的证据。

### 5.5 生产路径保持原样（未改动面）

- 不改 `Dispatch`/`claimDedup`/`claimRate` 的判定逻辑，不改 `feishuCardPayload`、webhook JSON 体、未知类型回退、审计写入与 `ChannelOutcome` 结构体；不改四个真实告警源（`server.go` 的 policy_hit/预算分发点、`moderation.go`、`chaincheck.go`）——发不发短信仍完全由租户通道配置决定。
- 不改 `alert-channels-card.tsx`、`route.ts`；不新增 env 变量读取点（`authTokenEnv` 指向的环境变量由部署侧自备，代码只在发送时 `os.Getenv`）；不新增数据库迁移，不改 `enterprise/packages/db-schema`。

## 6. FR / NFR / AC

- **FR-1 短信合同请求形状**：WHEN 租户配置了带 `recipients`、`endpoint`、`authTokenEnv`、`signName`、`templateCode` 的 sms 通道且对应环境变量的值为假令牌，THEN 网关向该 endpoint 发恰一次 POST，体含清洗后的 `to` 数组、`content` 等于 `[{SEVERITY}] {Title}: {Summary}`、顶层 source/severity/title/summary/tenant_id/trace_id 与同值 `template_params`、`sign_name`/`template_code` 透传，头含 `Content-Type: application/json` 与 `Authorization: Bearer {环境变量值}`；WHEN 同 DedupKey 重复 Dispatch，THEN 窗口内仍只有一次请求。
  - AC-1.1：`alertdispatch_test.go::TestDispatchSMSRequestShapeAuthAndDedup` 按 5.2 代码逐字段断言请求体、鉴权头、去重后计数仍为 1，以及 `sent` outcome 的 Type=`sms`、URLDigest 等于 endpoint 的 sha256 前 12 位。
- **FR-2 令牌不回显**：WHEN sms 通道发送成功或因上游非 2xx 失败，THEN 审计链落盘文件与 outcome 中都不出现令牌值与 endpoint 原文（endpoint 只以摘要形式出现）。
  - AC-2.1：同文件 `TestDispatchSMSRequestShapeAuthAndDedup` 与 `TestDispatchSMSNon2xxRecordsFailedWithoutTokenEcho` 均读审计目录原始文件全文，断言不含 `syntheticSmsValue` 字面量；后者另断言 outcome 为 `sms/failed`。
- **FR-3 发送前失败语义**：WHEN `authTokenEnv` 指向的环境变量为空，THEN 不发出任何 HTTP 请求且 outcome 记 `failed`；WHEN 配置文件被绕过 admin 直写入无 recipients 的 sms 通道，THEN 同样不发请求、outcome 记 `failed`（由 `smsPayload` 的错误在发送前返回）。
  - AC-3.1：`TestDispatchSMSMissingTokenEnvFailsWithoutRequest` 与 `TestDispatchSMSMissingRecipientsFailsWithoutRequest`（均按 5.2 字面量代码）都在等到 `failed` 落审计后断言捕获计数为 0。若审计或计数不符即停工回报，不靠加 sleep 掩盖。
- **FR-4 限流继承**：WHEN 租户 `rateLimitPerMinute=1` 且以不同 DedupKey 连发两条 CRITICAL 告警走 sms 通道，THEN 网关只发一次请求，第二条通道 outcome 为 `rate_limited` 并落审计。
  - AC-4.1：`TestDispatchSMSRateLimitedInherited` 断言捕获计数为 1 且审计中存在 `sms/rate_limited`。
- **FR-5 配置门sms 接受与残缺拒绝**：WHEN 管理端写入带 endpoint 与至少一个号码的 sms 通道，THEN 落盘成功且 `readTenantAlertChannels` 原样读回 sms 六字段；WHEN sms 缺 endpoint/url 或缺 recipients，THEN 写入被本条新文案拒绝且不落盘（读回 `null`）。
  - AC-5.1：`alert-channels-store.test.ts` 的 `accepts sms channel and reads sms fields back`、`rejects sms channel without endpoint or url`、`rejects sms channel without recipients` 按 5.4 字面量断言。
- **FR-6 电话仍缺失**：WHEN 管理端写入 `type=phone` 通道，THEN 仍被 `unsupported channel type: phone` 拒绝且不落盘；网关侧不出现任何 phone 分支。
  - AC-6.1：`alert-channels-store.test.ts::rejects phone channel type`（前置既有用例，原样保留）通过；实施报告登记 `phone=missing`，与命令输出一并核对，报告中 sms 出现时必须区分「合同离线可用」与「真实送达」。
- **NFR-1 离线纯度与密钥纪律**：全部测试离线：Go 侧只访问回环 httptest 服务器，TS 侧只写临时目录；不发真实短信、不读真实令牌或 endpoint 真值、不连库、不启服务；生产代码不把令牌值写进配置、审计、日志或错误响应（错误只含环境变量名）。
  - AC-NFR1.1：在 06-platform 根执行 `rg -n "Authorization|os.Getenv" enterprise/apps/gateway/internal/alertdispatch/dispatcher.go`，期望命中只落在 sms 鉴权分支的 `os.Getenv(envName)` 与 `req.Header.Set("Authorization", ...)` 两行，任何 `fmt.Errorf` 行都不含令牌变量；判定命令输出不含 `skipped`。

## 7. 测试命令

运行前准备：在 06-platform 仓库根目录执行（实施树就是 06-platform，规划树 07-integration 不放测试文件）。Go 侧需本机 Go 工具链可离线构建 `enterprise/apps/gateway` 模块；TS 侧需该仓依赖已安装（`pnpm` 工作区）。不需要网络、模型凭据、Docker 或任何真实通道凭据。

```bash
(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -run 'TestDispatchSMS' -count=1 -v)
(cd enterprise/apps/admin-console && pnpm exec vitest run src/lib/__tests__/alert-channels-store.test.ts)
(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -count=1)
```

前两条是本条新增/改写用例（期望退出码 0），第三条是既有 14 例回归（期望退出码 0）；任一条失败都按第 5 节停工规则回报，不改既有判定逻辑迎合断言。

### 7.1 完成判定

- 判定命令：`(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -run 'TestDispatchSMS' -count=1 -v) && (cd enterprise/apps/admin-console && pnpm exec vitest run src/lib/__tests__/alert-channels-store.test.ts) && (cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -count=1)`
- 说明：在 06-platform 仓库根目录执行。退出码为 0 表示离线切片成立：sms 合同请求/鉴权/回执、限流去重继承与 admin 配置门（sms 接受、残缺拒绝、phone 继续拒绝）均被测试钉住，记账为 `offline_sms=passed`。同一记账后必须仍是 `sms_live=blocked;phone=missing;sheet=yellow`（并沿用前置记账 `feishu_live=blocked`）——真实短信须真实网关 endpoint 与凭据且待 D1 厂商绑定，电话通道不存在，故清单 107 行不得划线、状态不得写 passed。任一子命令收集到的用例不是预期数量或输出含 `skipped`，记 `offline_sms=blocked`；断言不符记 `offline_sms=failed` 并停工。验收人运行的就是这一条命令。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响与前置 |
| --- | --- | --- |
| D1 | 具体厂商绑定：选哪家短信供应商、其请求是否签名 RPC、绑定代码落点与回执码解析、模板/签名审核由谁在厂商侧维护 | 决定 `sms_live` 何时从 blocked 转为可验；绑定范围被限定在 `send` 的 sms 分支内（第 4 节推迟点声明），不依赖凭据时不得开工 |
| D2 | 凭据保管口径：本条用「配置存环境变量名、网关进程环境持真值」。若部署形态不允许进程持密（如容器只读文件挂载），是否允 files 引用（文件路径进配置、真值在 gitignore 的运行时文件里）须先定 | 影响 `authTokenEnv` 是否需要同义的 `authTokenFile` 字段；两条口径二选一时本条代码只实现 env 名一支 |
| D3 | 收件人来源：本条静态 `recipients` 列表之外，是否按 TenantID/UserID 从用户目录解析号码、号码字段由哪个系统维护、离职号码如何清理 | sms 从「值班组广播」升级为「按人通知」的前置；本条不建用户目录查询 |
| D4 | 电话通道是否立项：外呼类型命名、供应商与线路、被叫号码来源与授权、通话状态回执、重复外呼限流 | 清单 107 行划线的最后一块；本条只保证 phone 继续被拒，不得顺手加任何 phone 分支 |
| D5 | 卡片 UI 的 sms 入口：类型下拉加「短信网关」、endpoint/recipients/环境变量名输入面与保存校验提示 | 本条不动 UI 的已知后果（sms 通道在 UI 里类型显示为空但不被改写）在此收口；须与 D1 的真实厂商字段一并设计，避免做两遍表单 |
| D6 | 内容与模板口径：通用合同的 `content` 是否够真实场景（长度截断策略）、`signName`/`templateCode` 由谁持有与轮换 | 绑定子规划（D1）受理；本条透传字段不产生厂商语义 |

## 9. 回滚方式

本条预期改动面小且全是新增分支与可选字段：回滚 = 在 06-platform 删去 `config.go` 的五个 sms 字段与 `channelTarget` 助手、还原 `deliver` 的四处 `channelTarget` 调用与 `send` 的 sms 分支及 `smsPayload`、还原 store 类型联合与校验循环、删/还原两处测试文件的新增与改写用例，即回到前置切片状态（sms 再次被 store 拒绝）。已写入运行时文件的 sms 通道配置在回滚后会被网关当未知类型回退 JSON 投递——回滚操作时须同时清理 `alert-channels.json` 中的 sms 通道条目（该文件是运行时配置、不入 git，清理它不在代码回滚内，实施报告须登记）。无数据库迁移、无开关、无审计结构变更，回滚不涉及数据。

## 10. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 06-platform，路径相对该仓库根：

```text
enterprise/apps/gateway/internal/alertdispatch/config.go
enterprise/apps/gateway/internal/alertdispatch/dispatcher.go
enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go
enterprise/apps/admin-console/src/lib/alert-channels-store.ts
enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts
```

- 不得碰的文件或函数：`dispatcher.go` 的 `Dispatch`、`claimDedup`、`claimRate`、`deliver` 的过滤/限流判定段（仅允许把 `urlDigest(ch.URL)` 换成 `channelTarget(ch)`），`feishuCardPayload` 与 webhook JSON 体；`alert.go`、`chaincheck.go`；`enterprise/apps/gateway/internal/server/server.go`、`moderation.go` 的告警源调用点；`enterprise/apps/admin-console/src/app/api/admin/alerts/channels/route.ts` 与其 `__tests__/channels-route.test.ts`、`src/app/audit/alert-channels-card.tsx`；`enterprise/packages/db-schema` 全部文件（无迁移）；`internal/audit/writer.go` 的 `ChannelOutcome`。
- 不得以任何理由新增 `phone` 类型或分支、引入任何厂商 SDK 或签名代码、把令牌真值写进配置文件/测试夹具/审计、把 `signName`/`templateCode` 的透传登记为「厂商已绑定」，或把通用合同的 fake 上游通过登记为真实短信已送达。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-107 短信，协调方 2026-12-16 确认）

- 通用 HTTP 网关合同先行：endpoint/recipients/authTokenEnv/signName/templateCode，令牌只存环境变量名、真值只在进程环境；厂商绑定待凭据后另立子规划。
- 收件人为通道级静态列表；电话维持拒绝，本行不划线（sms_live 与 phone 仍 blocked/missing）。
- 脚手架常量已按仓内敏感扫描口径改中性命名，断言语义不变。
