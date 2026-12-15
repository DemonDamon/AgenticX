# ED-107 告警三通道投递核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `674beb74f`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:9`（104–107 条）为准：107 的三通道是**飞书消息、短信、电话**，须分别验收，**不是日志严重度**。现行四级 Severity + MinSeverity 过滤只是严重度过滤，不得冒充三档通知策略。只规划：禁真实账号凭据与数据、禁联网、禁启服务、禁连库、禁实际投递、禁跑测试、禁改台账或提交。

---

## 1. Goal

按飞书消息、短信、电话三通道分别核对普通业务异常的告警链路——真实调用方、分发逻辑、回执留痕与关联键——区分**通道配置、分发判定、回执审计**三层；只为已有 httptest 缝隙下未覆盖的真实纯业务分支规划非重复离线验证。短信/电话通道不存在的事实如实标 blocked，不以 webhook/飞书卡片代证。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-107。依据：`../wave0/06-review.md:9`（优先）、`../wave0/06.md:15`（内部盘点，已修正）、ED-104/105/106 已合入结论。

三通道分验现状：

| 通道 | 配置面 | 分发 | 回执 | 结论 |
| --- | --- | --- | --- | --- |
| 飞书消息 | `type=feishu` 群机器人 webhook（interactive 卡片） | `feishuCardPayload` 按严重度选模板色、拼 title/summary/trace_id/tenant/user/session/model/time | HTTP 2xx→sent；逐通道 outcome 写审计链 | 已实现（出站卡片；与 114 入站机器人长连接是两个面） |
| 短信 | 无 `sms` 类型（ChannelConfig 仅 webhook/feishu 两类注释与分支） | 无 | 无 | **blocked：通道不存在** |
| 电话 | 无 `phone`/`voice` 类型与呼叫实现 | 无 | 无 | **blocked：通道不存在** |
| webhook（既有第四面） | `type=webhook` 通用 JSON POST；未知 type 落 default 分支亦发 JSON（outcome 仍记原始 type） | JSON 体含 source/severity/title/summary/tenant_id/trace_id/session_id/user_id/model/event_time | 同上按 HTTP 状态 | 已实现，非三通道之一，不代证短信/电话 |

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 配置：`ChannelConfig{Type, URL, MinSeverity}` + 租户级 `DedupWindowSeconds`（默认 600）、`RateLimitPerMinute`（默认 10，0=不限）；ConfigLoader 轮询 admin 落盘 `alert-channels.json`，文件缺失/坏解析保持旧快照 | `enterprise/apps/gateway/internal/alertdispatch/config.go` | 15–54 |
| E2 | 真实调用方（普通业务异常源）：server 内两处 `alertDispatcher.Dispatch`（server.go:1913 以 MaxSeverity 聚合、:1938）、moderation.go:84 策略命中分发，及周期性 `StartChainCheck` 审计链自检（server.go:273） | `enterprise/apps/gateway/internal/server/server.go`、`moderation.go`；`alertdispatch/chaincheck.go` | 1913、1938、84 |
| E3 | 分发判定：`Dispatch` 归一 severity（未知→MEDIUM）、缺省 DedupKey=`Source\|Title\|TraceID`、无配置直接返回；`deliver` 逐通道 MinSeverity 过滤→通道级限流→send；15s 超时上下文 | `alertdispatch/dispatcher.go` `Dispatch` / `deliver` / `claimRate` / `send` | 62–213 |
| E4 | 回执留痕：逐通道 outcome（sent/failed/filtered/rate_limited，含 URLDigest 不含原 URL）经 `writeAudit` 写审计链；既有测试已覆盖已审计上链、链篡改検出、自检 CRITICAL 分发 | `dispatcher.go:215 writeAudit`；`alertdispatch_test.go:306,328,358` | 215 |
| E5 | 既有覆盖（10 例）：webhook 投递、飞书卡片（HIGH→orange）、去重窗口、过期重发、通道限流、MinSeverity 过滤、审计上链、篡改検出、自检分发、无配置不分发。未覆盖：缺省 DedupKey 组合语义、未知通道 type 的回退与 outcome 原样记录、混合通道 outcomes 组合（过滤+发送并存） | `alertdispatch_test.go:99–391` | 99 |
| E6 | 关联键：Alert 携带 TraceID/SessionID/UserID/Model，webhook JSON 与飞书卡片均写入（E3 卡片行）；与 105 trace、106 导出的同一次异常对照仍是人工关联（104 AC-3.1 口径），本计划不升级为唯一键断言 | `dispatcher.go` send / feishuCardPayload | 170、243 |

## 3. In scope / Out of scope

### In scope

- 本计划文档：三通道分验现状、调用方/分发/回执三层证据、§5.2 切片。
- 引用 ED-104（告警源面）、ED-105（trace 关联）、ED-106（回执审计行关联）的已合入结论，不重验。

### Out of scope

- 短信/电话通道实现与真实验收（blocked，须先立项通道类型与供应商，见 §7 D1）。
- 三档通知策略（severity→通道/接收人/升级映射、ack/已读/升级超时）——政策待决（D2），不以现行 MinSeverity 过滤冒充。
- 114 入站机器人长连接（方向相反：入站问答 vs 本计划出站告警卡片）。

## 4. 契约引用

无主规划 C-编号。现行契约以代码为准：

- 通道类型仅 `webhook | feishu`（config.go:12–19）；未知 type 在 `send` 落 default 按 webhook JSON 发送，outcome 的 Type 仍记配置原值（dispatcher.go:170–176、deliver outcomes）。
- 严重度归一：CRITICAL>HIGH>MEDIUM>LOW，未知值归 MEDIUM（alert.go:45–57）；通道 MinSeverity 默认 MEDIUM（config.go:18）。
- 缺省去重键：`fmt.Sprintf("%s|%s|%s", Source, Title, TraceID)`（dispatcher.go:71–73）；去重窗口默认 600s，通道限流默认 10/min（config.go:22–26）。
- 回执：HTTP 2xx=sent、非 2xx/传输错误=failed，逐通道写审计链（dispatcher.go:170–215）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-107-alert-delivery.plan.md`
- 改之前：空模板骨架（74 行占位）。
- 改之后：按 §2 三通道与三层证据填满；无代码改动。

### 5.2 离线切片：分发判定未覆盖分支（实施阶段）

- **文件（精确）**：扩展 `enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go`（沿用既有 `newWebhookCapture` httptest 捕获与 `newTestDispatcher` 装配，不新建文件）。
- **真实运行函数**：`Dispatcher.Dispatch → deliver → send` 与 `feishuCardPayload`（经 httptest 服务器收请求体断言，不出网、不连库；审计 writer 沿用既有 fake）。
- **独立断言（E5 未覆盖，不重复既有 10 例）**：
  1. 缺省去重键语义：同 Source/Title/TraceID 连发两次（均不给 DedupKey）→ 捕获计数仍为 1；改 Title 后再发 → 计数增至 2（证键组成含 Title，TraceID 缺省时以空串参与）。
  2. 未知类型回退与混合 outcomes：配置两通道——`{type:"relay-x"}` 指向捕获服务、`{type:"feishu", minSeverity:"CRITICAL"}`；发 HIGH 告警 → 未知类型收到 webhook JSON（断言含 source/severity/trace_id 字段）、feishu 通道计 filtered；审计 outcomes 逐通道记录（类型原样为 relay-x 与 feishu，filtered/sent 分别成立）。该类型名只代表未实现类型，不代表短信通道。去重判定在异步发送前完成，断言须等待既有测试同样的请求到达，避免把未发出误判为已去重。
- **边界**：只验分发与回执判定；短信/电话通道本体、真实送达与三档策略不在切片内。

## 6. FR / NFR / AC

- **FR-1 三通道分验**：WHEN 报告 107 状态，THEN 飞书消息以卡片投递证据登记、短信/电话分别标 blocked（类型不存在），不用 webhook 或严重度过滤代证任何一通道。
  - AC-1.1：实施报告对照 `ChannelConfig` 类型注释（config.go:12–19）与 `send` 分支（dispatcher.go:170–176）逐通道登记。
- **FR-2 分发判定纯逻辑**：WHEN 以合成告警与 httptest 捕获服务调用 Dispatch，THEN 缺省去重键与未知类型回退语义按 §4 成立。
  - AC-2.1：`alertdispatch_test.go` 新增两例断言 §5.2 的 1–2 组；既有 10 例仅回归。
- **FR-3 回执与关联登记**：WHEN 同一次异常告警分发，THEN 回执以审计链 outcomes 登记（sent/failed/filtered/rate_limited），与 trace 的关联仅作人工对照键。
  - AC-3.1：实施报告以 `writeAudit`（dispatcher.go:215）锚点登记 outcomes 语义；跨面一致性与 ED-104 AC-3.1 同口径标 blocked。

- **NFR-1**：切片纯离线：httptest 本地捕获、不发真实消息到任何通道、不读真实飞书/短信凭据、不连库。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令（Go 隔离口径同 110 既有）：

```bash
cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/alertdispatch/ -run 'TestDispatchDefaultDedupKey|TestDispatchUnknownTypeFallback' -count=1 -v
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（AC-2.1）须待实施授权后复跑上列命令，不在本计划内验收。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | 短信/电话通道是否立项：类型、供应商、凭据保管与回执语义 | FR-1 两通道解除 blocked 的前置 |
| D2 | 三档通知策略口径（severity 档位→通道/接收人/升级路径映射，ack 与未读升级） | 现行 MinSeverity 之外的策略层 |
| D3 | 飞书卡片交互（处置按钮回调/已读回执）是否纳入（现仅单向卡片） | 回执深度 |

## 9. 回滚方式

本计划仅文档。切片仅在既有测试文件新增用例，回滚即删除新增用例。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-107-alert-delivery.plan.md
```

- 实施阶段唯一允许改：`enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go`（新增 §5.2 两例）。
- 不得碰：生产代码（alertdispatch/*、server 调用方）、114 入站机器人、台账 `.rdflow/`、树外脚本；不以严重度过滤冒充三档策略，不以 webhook 通道冒充短信/电话。

## 11. 明确不做（本计划）

- 不跑测试、不连库、不启服务、不发任何真实消息/短信/电话。
- 不触真实账号凭据与通道 URL 配置真值。
- 不新造短信/电话通道类型，不定义三档策略。
