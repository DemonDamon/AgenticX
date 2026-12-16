# ED-107 三档通知：飞书消息、短信、电话分档核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与源码树 `06-platform` 分支 `feat/ed-platform`，两边提交都是 `d5144616f074ba22779ba70886712f900ffdb037`，2026-12-16。06-platform 起草前先在该树执行 `git merge --ff-only integration/enterprise-delivery` 快进成功（`39b25f939..d5144616f`，无合并提交），下文行号是该提交上的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

按清单原文把 ED-107 拆成三档分别验收并钉死各自的离线证据边界：飞书消息档已有出站群机器人卡片分发，本条只补未覆盖的卡片形状/模板映射与非 2xx 失败回执两组离线断言；短信、电话两档在当前代码里没有通道实现，本条以管理端配置门（admin store 校验）的真实拒绝行为把「不存在」钉死，并明确两档须另行立项、不得用 webhook 或严重度过滤冒充。离线切片通过后清单 107 行仍保持黄色，不划线：飞书真实送达须真实机器人 webhook 凭据，短信/电话须先有通道本体。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-107（旧子规划 `2026-12-15-ed-107-alert-delivery.plan.md` 第 2 节同样结论）。口径以复核文件为准：`../wave0/06-review.md:9` 写明「107 明确为飞书消息、短信、电话，分别验收，不是日志严重度」；`../wave0/06.md:15` 的内部盘点（四级 Severity + MinSeverity 过滤、无档位到通道/接收人/升级路径映射、无未 ack 升级与已读状态）已被该复核修正，本条不把严重度四档当三档通知策略。清单原文（sheet seq 107，建议完成）：「三档通知：飞书消息、短信、电话」。

```mermaid
flowchart LR
  src["告警源<br/>policy_hit / budget_alert / chain_check / moderation_degraded"] --> disp["Dispatcher.Dispatch<br/>归一严重度·缺省去重键·查配置"]
  disp -->|"claimDedup 窗口内"| drop["丢弃不落审计"]
  disp --> deliver["deliver 逐通道<br/>MinSeverity 过滤 → claimRate 限流 → send"]
  deliver -->|"type=feishu"| card["feishuCardPayload<br/>interactive 卡片 POST"]
  deliver -->|"type=webhook 或未知 type"| jsonpost["通用 JSON POST"]
  deliver --> audit["writeAudit<br/>逐通道 outcome 上审计链"]
  admin["admin-console<br/>alert-channels-store"] -->|"落盘 alert-channels.json"| loader["ConfigLoader 10s 轮询"]
  loader --> disp
  admin -.->|"sms / phone 类型"| reject["writeTenantAlertChannels<br/>unsupported channel type 拒绝"]
```

三档分验总表（当前 HEAD `d5144616f` 实测结论）：

| 档 | 配置面 | 分发 | 回执 | 结论 |
| --- | --- | --- | --- | --- |
| 飞书消息 | `type=feishu` 群机器人 webhook URL（admin 落盘 `alert-channels.json`，网关轮询读取） | `feishuCardPayload` 按严重度选模板色，拼标题/摘要/trace/租户/用户/会话/模型/时间，HTTP POST | 2xx→`sent`、非 2xx→`failed`、低于门槛→`filtered`、超限流→`rate_limited`，逐通道写审计链 | **exists（离线）**；真实送达 blocked-on-real-credentials（真实机器人 webhook URL 只存在于运行时配置文件，仓库内无真值） |
| 短信 | 无 `sms` 通道类型：Go 与 TS 两侧类型联合都只有 `webhook \| feishu`；admin store 对其它类型直接抛错 | 无短信发送实现、无供应商客户端、无收件人手机号字段 | 无 | **missing**，须另行立项（通道类型 + 供应商 + 凭据保管 + 回执语义），本条只钉死「配置门拒绝」 |
| 电话 | 无 `phone`/`voice` 通道类型与呼叫实现 | 无拨号/语音外呼实现 | 无 | **missing**，须另行立项（通道类型 + 外呼供应商 + 号码与凭据 + 通话结果回执），本条只钉死「配置门拒绝」 |
| webhook（既有第四面，非三档之一） | `type=webhook` 通用 JSON POST；未被 admin 识别的类型若绕过管理端直接写配置文件，网关 `send` 落 default 分支同样发 JSON 且 outcome 仍记配置原 type | JSON 体含 source/severity/title/summary/tenant_id/trace_id/session_id/user_id/model/event_time | 同上按 HTTP 状态记 outcome | 已实现，不代证任何一档；尤其不能把「配置文件填了 sms 字符串」当短信能力 |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 通道类型联合两侧一致且只有两类。Go 注释明写「当前支持 webhook / feishu」；TS `AlertChannel.type` 同为 `"webhook" \| "feishu"`；管理端卡片 UI 的本地类型亦然 | `enterprise/apps/gateway/internal/alertdispatch/config.go` `ChannelConfig`；`enterprise/apps/admin-console/src/lib/alert-channels-store.ts` `AlertChannel`；`enterprise/apps/admin-console/src/app/audit/alert-channels-card.tsx` `AlertChannel` | config.go 12–19；store.ts 5–9；card.tsx 21–25 |
| 管理端是唯一配置写入口且硬拒绝未知类型：`writeTenantAlertChannels` 在落盘前逐通道校验，类型不是 webhook/feishu 就抛 `unsupported channel type: {type}`；空 URL 同样拒绝。路由 `PUT` 把该错误映射为 HTTP 400 `code=40001` | `alert-channels-store.ts` 函数 `writeTenantAlertChannels`；`enterprise/apps/admin-console/src/app/api/admin/alerts/channels/route.ts` 函数 `PUT` | store.ts 50–63；route.ts 43–51 |
| 既有路由测试只用 mock 钉了「sms 经 store 校验被拒返回 400」这一层（mock 的正是 store 写函数），store 本身没有直接单测文件；`phone` 类型在任何测试里都没有出现 | `enterprise/apps/admin-console/src/app/api/admin/alerts/channels/__tests__/channels-route.test.ts` 用例「非法通道类型经 store 校验拒绝」 | 98–114 |
| 配置面：租户级 `{channels, dedupWindowSeconds, rateLimitPerMinute}`；`ConfigLoader` 从环境变量 `GATEWAY_ADMIN_ALERTS_FILE` 或默认 `.runtime/admin/alert-channels.json` 每 10 秒轮询，文件缺失清空快照、坏解析保留旧快照。admin 侧 `configPath()` 读同一环境变量 | `config.go` `TenantAlertConfig`、`ConfigLoader.Start`/`Reload`；`alert-channels-store.ts` 函数 `configPath` | config.go 21–26、32–97；store.ts 23–28 |
| 真实告警源四处：策略命中（`MaxSeverity` 聚合）、预算告警（warn→HIGH / block→CRITICAL）、内容安全降级（CRITICAL）、审计链自检失败（CRITICAL）。均只构造 `Alert` 调 `Dispatch`，不按档选通道——发到哪几档完全由租户通道配置决定 | `enterprise/apps/gateway/internal/server/server.go` 函数 `dispatchBudgetAlert` 及 policy_hit 分发点；`enterprise/apps/gateway/internal/server/moderation.go` 函数 `dispatchModerationDegradedAlert`；`enterprise/apps/gateway/internal/alertdispatch/chaincheck.go` `StartChainCheck` | server.go 1913、1938；moderation.go 80–84；chaincheck.go 43–51 |
| 分发判定：`Dispatch` 归一严重度（未知→MEDIUM）、缺省去重键 `Source\|Title\|TraceID`（三段以 `\|` 连接，空 TraceID 以空串参与）、无通道配置直接返回、去重未过期直接返回；`deliver` 逐通道做 MinSeverity 过滤、通道级限流、发送；15 秒超时上下文 | `enterprise/apps/gateway/internal/alertdispatch/dispatcher.go` 函数 `Dispatch`、`claimDedup`、`deliver`、`claimRate` | dispatcher.go 62–85、88–98、112–148、151–168 |
| 升级/已读不存在：`Alert` 结构体字段只有 TenantID/Source/Severity/Title/Summary/TraceID/SessionID/UserID/Model/DedupKey/EventTime，没有接收人、ack、已读、升级路径字段；`alertdispatch` 包与 store 内搜 `escalat`、`ack`、已读、升级均无命中。现有「去重 + 限流 + 严重度门槛」是防刷屏，不是三档升级策略 | `enterprise/apps/gateway/internal/alertdispatch/alert.go` 结构体 `Alert` | alert.go 5–18 |
| 发送与失败语义：`send` 对 `feishu` 走卡片、其余一切 type（含 `webhook` 与未知字符串）走 default JSON；HTTP 非 2xx 返回错误，`deliver` 记 `failed`。outcome 的 Type 记配置原值、URL 只记 12 位 sha256 摘要 `URLDigest` 不记原文 | `dispatcher.go` 函数 `send`、`urlDigest` | dispatcher.go 170–213、302–305 |
| 飞书卡片形状：`msg_type=interactive`；标题 `[agx 告警] {Title}`；模板色 CRITICAL→red、HIGH→orange、MEDIUM→yellow、其余（含 LOW）→grey；正文首行带严重度图标与标题，其后摘要行、以及仅在非空时出现的 trace_id/tenant/user/session/model 行，末行恒有 time。图标依次为 🔴🟠🟡⚪ | `dispatcher.go` 函数 `feishuCardPayload` | dispatcher.go 242–301 |
| 回执留痕：`deliver` 把逐通道 outcome 汇成 `audit.Event{EventType: \"alert_dispatch\"}` 写审计链（含 DedupKey、Source、Severity、Title 与通道 outcomes）；`writeAudit` 在 writer 为 nil 时静默跳过 | `dispatcher.go` 函数 `deliver`、`writeAudit` | dispatcher.go 148、214–241 |
| 旧切片已合入（本条不得重做）：提交 `e5c530ad8`「test(alerts): verify default dedup keys and unknown alert channels」在既有测试文件尾部新增两例——缺省去重键含 Title 且空 TraceID 参与组合、未知类型 `relay-x` 回退 JSON 且混合 outcomes 中 feishu 记 `filtered`。加上此前 10 例，`alertdispatch_test.go` 现有 12 例：webhook 投递、飞书 HIGH 卡片、显式键去重、去重过期、通道限流（含 `rate_limited` 落审计）、MinSeverity 过滤（含 `filtered` 落审计）、分发上链且链校验通过、链篡改检出、链自检 CRITICAL 分发、无配置不分发、以及上述 ED-107 两例 | `enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go`；`git log -- enterprise/apps/gateway/internal/alertdispatch/` | 99–492（新增两例在 426、452） |
| 本条切片的两个真实未覆盖分支：①卡片模板只断言了 HIGH→orange（test 第 149 行），CRITICAL/MEDIUM/LOW 三个映射与正文行包含/省略条件无断言；②非 2xx 的 `failed` outcome 无任何用例（测试文件内搜不到 500 或 `failed` 断言，`newWebhookCapture` 恒返回 200） | `alertdispatch_test.go` 函数 `TestDispatchFeishuCard`、`newWebhookCapture`；`dispatcher.go` 的 `feishuCardPayload`、`deliver` 失败分支 | test 44–58、127–154；dispatcher.go 137–140、209–210 |
| 短信侧全仓证据为零（已在 06-platform HEAD 对 `enterprise/` 与 `agenticx/` 搜 `sms`、短信、`aliyun`、`message-center`、SendSms 类词）：仅有两处同文案「（例如：值班群 / 短信 / 邮件）」的澄清提示文案和上述路由测试的 mock 字符串；`aliyun` 命中全部是百炼/DashScope 模型与Embedding、`moderation/provider.go:30` 的厂商注释，无短信供应商客户端、无短信通道配置键、无手机号收件人字段 | `enterprise/apps/admin-console/src/lib/disambiguation-types.ts`；`enterprise/apps/web-portal/src/lib/disambiguation-types.ts`；`enterprise/apps/gateway/internal/moderation/provider.go` | 两处 disambiguation-types.ts 94；provider.go 30 |
| 电话侧全仓证据为零（搜 `twilio`、`voice-call`、`phone-call`、`outbound call`、电话、语音通知）：只有两个无关命中——检索策略测试里用户手机号形态的 PII 样本、web 门户搜索必要性正则里的「电话」关键词。桌面端语音能力（Focus Mode 实时语音）是会话内语音对话面，不是告警外呼通道，本条不引用 | `enterprise/apps/gateway/internal/server/retrieval_policy_test.go`；`enterprise/apps/web-portal/src/lib/web-search/search-necessity.ts` | retrieval_policy_test.go 72；search-necessity.ts 29 |
| 自动化健康不是通知面（任务指定核查的 admin-console 之外表面）：`apply_run_outcome` 只做连续失败计数与自动暂停（默认阈值 3 次）及「需要用户处理」标记，不发送任何外部消息；调度器只调用该纯函数改任务记录。桌面端 `desktop-notify.ts` 是本机 Electron 系统通知（任务完成横幅），也不是飞书/短信/电话外呼。两者都不得冒充 ED-107 任一档 | `agenticx/runtime/automation_run_health.py` 函数 `apply_run_outcome`；`agenticx/studio/automation_scheduler.py`；`desktop/electron/desktop-notify.ts` 函数 `parseTaskCompleteNotifyPayload` | automation_run_health.py 70–109；automation_scheduler.py 34–36、366；desktop-notify.ts 1–58 |
| 注释与代码不一致（只登记不修）：`TenantAlertConfig.RateLimitPerMinute` 注释写「默认 10，0=不限」（config.go:25），但 `rateLimit()` 对 ≤0 一律返回 10（config.go:127–132），即填 0 实际是 10/分而非不限。本条不钉该语义、也不改注释，列入待决 D4 由实施前决策 | `enterprise/apps/gateway/internal/alertdispatch/config.go` | 25、127–132 |

结论：飞书档的配置—分发—回执三层在代码里闭环，缺的只是卡片形状三映射与失败回执两处离线钉死，以及真实机器人 URL 的活体验证；短信、电话两档的缺失是通道本体缺失而非配置缺失，任何离线测试都变不出供应商外呼。本条切片只做前者的钉死与后者「不存在」的钉死，生产代码零改动。

## 3. In scope / Out of scope

### In scope

- 在 06-platform 既有测试文件 `enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go` 末尾新增两例（沿用既有 `newWebhookCapture`/`newTestDispatcher`/`waitFor`/`findAlertDispatch` 缝隙）：飞书卡片 CRITICAL/MEDIUM/LOW 模板映射与正文行条件、飞书通道非 2xx 的 `failed` 回执（见第 5.1 节）。只允许在该文件追加用例与所需的 `strings` 导入，不新建 Go 文件、不改既有 12 例。
- 在 admin-console 新增 `enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts` 一份 store 直接单测：真实 `writeTenantAlertChannels` 拒绝 `sms` 与 `phone` 类型（错误文案原样断言）、接受 `webhook`/`feishu` 并落盘可读回（见第 5.2 节）。
- 交付记录按档分开写：离线命令通过只更新离线钉死结论；`feishu_live=blocked`（无真实机器人 webhook）、`sms=missing`、`phone=missing`、`sheet=yellow` 四项保持不变（见第 4、7.1 节）。

### Out of scope

- 短信/电话通道实现：新增类型联合成员、供应商客户端（任何厂商）、号码字段、模板签名、凭据环境变量、送达回执——全部不在本条（见第 8 节 D1/D2 立项前置）。
- 三档通知策略：严重度档位到通道/接收人的映射表、未 ack 升级轮次、已读状态、处置按钮回调——不在本条（D3）。不把现有 MinSeverity 过滤改名充当策略。
- 飞书入站机器人长连接面（ED-114 的渠道会话方向：外部消息进来问答）与本条出站告警卡片方向相反，不在本条；桌面本机通知与自动化健康自动暂停见第 2 节证据行，不在本条。
- `rateLimit()` 的 0 语义修正或注释修正（D4 待决）；`dedupWindow()`/`rateLimit()` 默认值行为不在本条钉死范围。
- 真实飞书群投递、真实短信、真实电话、`alert-channels.json` 真值文件、任何真实通道凭据；不连库、不启服务、不启桌面端。
- 改动 `dispatcher.go`、`config.go`、`alert.go`、`chaincheck.go` 任何生产逻辑；改动 admin 路由/store 生产代码与卡片 UI。既有 12 例 Go 测试与既有路由测试保持原样。
- 主规划第 3.2 节纪律：不自动提交推送合并部署、不以替身冒充实测、不预建上游能力。
- 本计划阶段（起草）不跑任何测试、不激活本计划；不改 `.rdflow/` 台账。

## 4. 契约引用

无主规划 C-编号对应 ED-107（与旧子规划同口径）。本条沿用并钉死以下现行契约字符串，不新造同义名：

- 通道类型：`webhook | feishu`（Go `ChannelConfig.Type` 注释、`AlertChannel.type` 类型联合、卡片 UI 类型三处一致）。未知类型在网关 `send` 落 default 发 JSON——该行为已由在库用例 `TestDispatchUnknownTypeFallbackAndFilteredOutcome` 钉死，本条不重复断言，只在记账时注明「绕过 admin 写配置文件填 sms 只会得到 webhook JSON 投递，不是短信能力」。
- 管理端拒绝文案：`unsupported channel type: {type}`（store.ts:61）；路由映射 HTTP 400、`code=40001`、`message` 为该错误原文（route.ts:45–48）。
- 飞书卡片：`msg_type` = `interactive`；header.title.content = `[agx 告警] {Title}`；header.template ∈ `red | orange | yellow | grey`；正文元素 `tag=div`、`text.tag=lark_md`。
- 模板映射原样：CRITICAL→`red`、HIGH→`orange`、MEDIUM→`yellow`、default（含 LOW）→`grey`（dispatcher.go:246–261）。HIGH→orange 已由既有用例断言，本条新用例只断言其余三档与正文条件，HIGH 仍由既有用例回归覆盖。
- 正文行原样格式：首行 `{icon} **[{SEVERITY}] {Title}**`；其后 Summary 原文行；非空才出现 `trace_id: \`{TraceID}\``、`tenant: \`{TenantID}\``、`user: \`{UserID}\``、`session: \`{SessionID}\``、`model: \`{Model}\``；末行 `time: {RFC3339}`（dispatcher.go:262–284）。
- 回执 outcome 原样：`sent | failed | filtered | rate_limited`（dispatcher.go:120–145）；审计事件 `EventType` = `alert_dispatch`；`URLDigest` 为 sha256 十六进制前 12 位（dispatcher.go:302–305），不出现通道 URL 原文。
- 严重度归一与缺省去重键已由在库用例钉死（未知→MEDIUM，`Source|Title|TraceID`），本条只引用不重测。

## 5. 改动清单

### 5.1 扩展既有 Go 测试文件（预期零生产改动）

- 位置：只在 06-platform 的 `enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go` 末尾追加（现有 492 行，最后一例是 452 行起的 `TestDispatchUnknownTypeFallbackAndFilteredOutcome`）。允许给 import 块加一行 `strings`。不新建测试文件（避免 httptest 捕获辅助重复实现）。
- 改之前：飞书模板只断言 HIGH→orange；非 2xx 响应没有任何用例，`deliver` 的 `failed` 分支（dispatcher.go:137–140）与 `send` 的非 2xx 错误（dispatcher.go:209–210）无覆盖。
- 改之后：追加下面两例。`newWebhookCapture`（test:44–58）恒返回 200 且用单次 4096 字节 `Read` 收体——卡片体远小于 4096 字节，沿用它即可；失败用例不能用它（它永远成功），按下面写法在本例内直起一个恒返回 500 的 httptest 服务器并复用同包的 `capture` 计数结构。

```go
// --- ED-107 三档：飞书卡片模板映射与正文行条件 ---

func TestDispatchFeishuCardTemplatesAndBody(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			{Type: "feishu", URL: os.Getenv("_test_hook_url")},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, nil)

	cases := []struct {
		severity string
		template string
	}{
		{"CRITICAL", "red"},
		{"MEDIUM", "yellow"},
		{"LOW", "grey"},
	}
	for i, tc := range cases {
		d.Dispatch(Alert{
			TenantID: "tenant-1", Source: "policy_hit", Severity: tc.severity,
			Title: "模板例", Summary: "摘要正文", TraceID: "trace-tpl",
			UserID: "user-1", SessionID: "sess-1", Model: "model-1",
			DedupKey: fmt.Sprintf("tpl-%d", i),
		})
		want := i + 1
		waitFor(t, 3*time.Second, func() bool { return hook.count() == want }, "飞书卡片送达")

		var card map[string]any
		if err := json.Unmarshal([]byte(hook.last()), &card); err != nil {
			t.Fatalf("卡片不是合法 JSON: %v", err)
		}
		header := card["card"].(map[string]any)["header"].(map[string]any)
		if header["template"] != tc.template {
			t.Fatalf("%s 应为 %s 模板: %v", tc.severity, tc.template, header)
		}
		if header["title"].(map[string]any)["content"] != "[agx 告警] 模板例" {
			t.Fatalf("标题不符: %v", header["title"])
		}
		content := card["card"].(map[string]any)["elements"].([]any)[0].(map[string]any)["text"].(map[string]any)["content"].(string)
		for _, frag := range []string{
			"摘要正文", "trace_id: `trace-tpl`", "tenant: `tenant-1`",
			"user: `user-1`", "session: `sess-1`", "model: `model-1`", "time: ",
		} {
			if !strings.Contains(content, frag) {
				t.Fatalf("%s 正文缺 %q: %s", tc.severity, frag, content)
			}
		}
	}

	// 可选字段全空时对应行必须省略，而不是打印空值。
	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "LOW",
		Title: "空字段例", Summary: "s", DedupKey: "tpl-empty",
	})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 4 }, "空字段卡片送达")
	var card map[string]any
	if err := json.Unmarshal([]byte(hook.last()), &card); err != nil {
		t.Fatalf("卡片不是合法 JSON: %v", err)
	}
	content := card["card"].(map[string]any)["elements"].([]any)[0].(map[string]any)["text"].(map[string]any)["content"].(string)
	for _, frag := range []string{"trace_id:", "user:", "session:", "model:"} {
		if strings.Contains(content, frag) {
			t.Fatalf("空字段时不应出现 %q: %s", frag, content)
		}
	}
}

// --- ED-107 三档：飞书通道非 2xx → failed 回执落审计 ---

func TestDispatchFeishuNon2xxRecordsFailedOutcome(t *testing.T) {
	hit := &capture{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit.add("x")
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(server.Close)

	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			{Type: "feishu", URL: server.URL},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "失败回执例", Summary: "s", TraceID: "trace-fail", DedupKey: "fail-1",
	})
	waitFor(t, 3*time.Second, func() bool { return hit.count() == 1 }, "500 捕获服务收到请求")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "failed 落审计")

	ev := findAlertDispatch(t, auditDir, "failed")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("failed 审计事件不完整: %+v", ev)
	}
	ch := ev.AlertDispatch.Channels[0]
	if ch.Type != "feishu" || ch.Outcome != "failed" {
		t.Fatalf("outcome 应为 feishu/failed: %+v", ch)
	}
	if len(ch.URLDigest) != 12 || ch.URLDigest == server.URL {
		t.Fatalf("URLDigest 应为 12 位摘要而非 URL 原文: %q", ch.URLDigest)
	}
}
```

断言不符时停工并回报。禁止为了让断言变绿去改 `dispatcher.go` 的模板映射、`send` 或 `deliver`；若实现与第 4 节契约不符，先回报证据再议，不在本条内改生产代码。`fmt`、`os`、`httptest`、`audit` 均已在现有 import 块内，只需补 `strings` 一行。

### 5.2 新增 admin store 直接单测（钉死短信/电话缺失）

- 位置：06-platform 新建 `enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts`（该目录已有大量同类 `*-store.test.ts`，沿用 vitest 约定）。只测真实 `writeTenantAlertChannels`/`readTenantAlertChannels`，不 mock store 本身；既有路由测试保持原样不动。
- 改之前：store 的类型拒绝只有路由层 mock 覆盖（`mockRejectedValue(new Error(\"unsupported channel type: sms\"))`），被 mock 的恰好是被测函数本身；`phone` 从未被任何用例拒绝过。
- 改之后：写入下面文件。路径隔离靠环境变量：`configPath()`（store.ts:23–28）每次调用都重读 `GATEWAY_ADMIN_ALERTS_FILE`，所以在 `beforeEach` 把它指向 `mkdtemp` 下的临时文件、`afterEach` 删除该变量并清理目录即可，无需 mock `node:fs`。类型联合不含 sms/phone，测试里把非法通道对象经 `as never` 断言绕过字面量类型（运行时 JSON 入口本来就可能收到任意字符串，这正是要钉的运行时行为）。

```ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readTenantAlertChannels,
  writeTenantAlertChannels,
} from "../alert-channels-store";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "alert-channels-store-"));
  process.env.GATEWAY_ADMIN_ALERTS_FILE = path.join(dir, "alert-channels.json");
});

afterEach(async () => {
  delete process.env.GATEWAY_ADMIN_ALERTS_FILE;
  await rm(dir, { recursive: true, force: true });
});

describe("writeTenantAlertChannels channel types", () => {
  it("rejects sms channel type", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          { type: "sms", url: "https://example.invalid/sms" } as never,
        ],
      }),
    ).rejects.toThrow("unsupported channel type: sms");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("rejects phone channel type", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          { type: "phone", url: "https://example.invalid/voice" } as never,
        ],
      }),
    ).rejects.toThrow("unsupported channel type: phone");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("accepts webhook and feishu and reads them back", async () => {
    await writeTenantAlertChannels("tenant-1", {
      channels: [
        { type: "webhook", url: "https://example.invalid/hook" },
        { type: "feishu", url: "https://example.invalid/feishu", minSeverity: "HIGH" },
      ],
      dedupWindowSeconds: 600,
      rateLimitPerMinute: 10,
    });
    const got = await readTenantAlertChannels("tenant-1");
    expect(got?.channels.map((c) => c.type)).toEqual(["webhook", "feishu"]);
  });
});
```

注意拒绝用例里 `readTenantAlertChannels` 返回 `null` 的前提：临时文件初始不存在，`readAlertChannels` 捕获读失败返回空配置——若被测实现先落盘再抛错，本断言会先失败并暴露问题，按停工规则回报，不改 store 迎合断言。

### 5.3 生产路径保持原样（零生产改动）

- 不修改 `enterprise/apps/gateway/internal/alertdispatch/` 任何非测试 Go 文件，不修改 `server.go`/`moderation.go`/`chaincheck.go` 调用方，不修改 `alert-channels-store.ts`、路由 `route.ts` 与卡片 UI `alert-channels-card.tsx`。
- 短信/电话两档不新增任何类型、字段、环境变量或供应商代码；「钉死缺失」只落在第 5.2 节的拒绝断言上。

## 6. FR / NFR / AC

- **FR-1 飞书卡片形状**：WHEN 以 CRITICAL/MEDIUM/LOW 合成告警经既有捕获服务调用 `Dispatch`（通道类型 `feishu`），THEN 卡片 `header.template` 依次为 `red`/`yellow`/`grey`、标题为 `[agx 告警] {Title}`、正文含摘要与非空的 trace_id/tenant/user/session/model 行及 time 行；WHEN TraceID/UserID/SessionID/Model 全空，THEN 对应行不出现在正文里。
  - AC-1.1：`enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go::TestDispatchFeishuCardTemplatesAndBody` 按第 5.1 节字面量断言三档模板、标题、B 数组七个正文片段，并对空字段卡片断言四个片段缺席。
- **FR-2 飞书失败回执**：WHEN 飞书通道的 httptest 捕获服务恒返回 HTTP 500，THEN 请求确实到达捕获服务恰 1 次，且审计链 `alert_dispatch` 事件恰含一条 `Type=feishu`、`Outcome=failed` 的通道记录，其 `URLDigest` 为 12 位摘要、不等于通道 URL 原文。
  - AC-2.1：`enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go::TestDispatchFeishuNon2xxRecordsFailedOutcome` 用第 5.1 节的 500 服务器与 `findAlertDispatch` 断言 `failed` outcome、类型原样与 12 位摘要。
- **FR-3 短信/电话缺失钉死**：WHEN 管理员以 `type=sms` 或 `type=phone` 调真实 `writeTenantAlertChannels`，THEN 写入被 `unsupported channel type: sms` / `unsupported channel type: phone` 拒绝且租户配置未落盘（读回为 `null`）；WHEN 类型为 `webhook` 或 `feishu`，THEN 写入成功且可经 `readTenantAlertChannels` 原样读回类型序列。
  - AC-3.1：`enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts` 的 `it(\"rejects sms channel type\")`、`it(\"rejects phone channel type\")`、`it(\"accepts webhook and feishu and reads them back\")` 按第 5.2 节字面量断言拒绝文案与读回结果。
- **FR-4 分档记账不冒充**：WHEN 报告 ED-107 状态，THEN 飞书档只登记「离线钉死 + 真实送达待真实机器人 webhook 验证」、短信与电话分别登记 `missing`、webhook 第四面单独登记且不代证任一档、严重度过滤不登记为三档策略；本切片退出码 0 不得触发清单划线。
  - AC-4.1：实施报告逐档对照第 2 节锚点（`config.go:12-19`、`store.ts:60-62`、`dispatcher.go:170-176`）登记结论，并引用第 7.1 节判定命令的实际输出；报告中 `sms`/`phone` 出现时必须带 `missing` 标记，与命令输出一并提交核对。
- **NFR-1 离线纯度**：两组新测试全程离线：Go 侧只访问回环 httptest 服务器，TS 侧只写临时目录文件；不发送真实飞书/短信/电话、不读真实通道 URL 或凭据、不连库、不启服务。
  - AC-NFR1.1：在 06-platform 根目录执行 `rg -n \"example.invalid|newWebhookCapture|httptest.NewServer\" enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts`，命中只应落在回环捕获与 `.invalid` 保留域名上；判定命令输出不含 `skipped`。

## 7. 测试命令

运行前准备：在 06-platform 仓库根目录执行（实施树就是 06-platform，规划树 07-integration 不放测试文件）。Go 侧需本机 Go 工具链可离线构建 `enterprise/apps/gateway` 模块；TS 侧需该仓依赖已安装（`pnpm` 工作区）。不需要网络、模型凭据、Docker 或真实通道凭据。

```bash
(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -run 'TestDispatchFeishuCardTemplatesAndBody|TestDispatchFeishuNon2xxRecordsFailedOutcome' -count=1 -v)
(cd enterprise/apps/admin-console && pnpm exec vitest run src/lib/__tests__/alert-channels-store.test.ts)
(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -count=1)
```

前两条是本条新增用例（期望退出码 0），第三条是既有 12 例回归（期望退出码 0）；任一条失败都按第 5 节停工规则回报，不改生产代码迎合断言。

### 7.1 完成判定

- 判定命令：`(cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -run 'TestDispatchFeishuCardTemplatesAndBody|TestDispatchFeishuNon2xxRecordsFailedOutcome' -count=1 -v) && (cd enterprise/apps/admin-console && pnpm exec vitest run src/lib/__tests__/alert-channels-store.test.ts)`
- 说明：在 06-platform 仓库根目录执行这一条命令。退出码为 0 表示离线钉死成立：飞书卡片形状/模板/失败回执与短信电话配置门拒绝均被测试钉住，记账为 `offline_pin=passed`。同一记账后三段必须仍是 `feishu_live=blocked;sms=missing;phone=missing;sheet=yellow`——飞书真实送达缺真实机器人 webhook 凭据，短信电话通道本体不存在，故清单 107 行不得划线、状态不得写 passed。任一子命令收集到的用例不是预期数量或输出含 `skipped`，记 `offline_pin=blocked`；断言不符记 `offline_pin=failed` 并停工。验收人运行的就是这一条命令。

## 8. 待决事项（不擅定，另行立项）

| 编号 | 事项 | 影响与前置 |
| --- | --- | --- |
| D1 | 短信档是否立项：通道类型命名、供应商选型、签名模板、手机号收件人字段来源、凭据保管、送达/失败回执语义、admin 卡片 UI 入口 | FR-3 的 sms 部分由「拒绝」转为「可配置可投递」的前置；须独立子规划，不得在本条顺手加 `sms` 类型 |
| D2 | 电话档是否立项：外呼类型命名、供应商与线路、被叫号码来源与授权、通话状态回执、重复外呼限流 | 同 D1，独立子规划；桌面语音对话面不可复用为外呼面 |
| D3 | 三档通知策略口径：严重度档位到通道/接收人/升级路径的映射、未读升级轮次与间隔、ack/已读状态存储 | 在 D1/D2 通道存在后才有完整三档可言；现行 MinSeverity + 去重 + 限流不是策略层，不在本条定义 |
| D4 | `rateLimit` 的 0 语义：注释「0=不限」（config.go:25）与代码「≤0 返回 10」（config.go:127–132）不一致，改注释还是改行为 | 须先决策再钉任何默认限流断言；本条两个切片都不依赖该语义 |
| D5 | 飞书真实送达验收的材料：真实群机器人 webhook URL 的保管位置、测试群、验收人 | 决定 `feishu_live` 何时从 blocked 转为可验；离线卡片断言不依赖它 |

## 9. 回滚方式

删除新增的 `alert-channels-store.test.ts`、并从 `alertdispatch_test.go` 末尾删去两例新用例（及补加的 `strings` 导入，若无他用）即回到本条实施前。本条预期没有生产代码、配置键、接口或数据变更，没有开关可关。

## 10. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 06-platform，路径相对该仓库根：

```text
enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go
enterprise/apps/admin-console/src/lib/__tests__/alert-channels-store.test.ts
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/alertdispatch/dispatcher.go` 的 `Dispatch`/`deliver`/`send`/`feishuCardPayload`、`config.go`、`alert.go`、`chaincheck.go`；`enterprise/apps/gateway/internal/server/server.go` 与 `moderation.go` 的告警源调用点；`enterprise/apps/admin-console/src/lib/alert-channels-store.ts`、`src/app/api/admin/alerts/channels/route.ts`、`src/app/audit/alert-channels-card.tsx`；`agenticx/runtime/automation_run_health.py` 与 `desktop/electron/desktop-notify.ts`（仅作证据引用）。
- 不得以任何理由新增 `sms`/`phone` 通道类型、供应商客户端、环境变量或 UI 入口；不得把 webhook 第四面或 MinSeverity 过滤登记为短信/电话/三档策略的证据。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope \"原因\"`，原因会记进台账。
