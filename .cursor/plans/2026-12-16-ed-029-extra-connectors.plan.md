# ED-029 微信、腾讯会议、企查查连接器

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `05-capabilities` 分支 `feat/ed-capabilities`，两边提交都是 `6785e41983a251896dcf9a464a667395ad70fc27`，2026-12-16。源码树于起草前已执行 `git merge --ff-only integration/enterprise-delivery`，从 `db2fe4af9` 快进到该提交；下文行号是该提交上的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活、不实施、不连真实账号。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 三腿拆分：微信、腾讯会议、企查查三面形态完全不同（见第 2 节分列结论）。提案：激活时按三腿独立过门、独立记账，任一腿失败不拖其余两腿；是否拆为三份子规划待用户裁决。裁决前按单计划三腿实施，第 9 节文件范围按腿隔离（每腿只许动自己的文件）。
- D2 真实账号段：三腿的真实段一律 `blocked`，不在本条执行。微信腿须已扫码绑定的 iLink 账号与真实对端，腾讯会议腿须 `tmeet` 扫码授权账号，企查查腿须远程 MCP OAuth 授权与 `agent.qcc.com` 可达并完成工具发现。离线腿全程不触真实账号、凭据与网络。
- D3 清单划线口径：清单第 29 行是单行三连接器（「微信、腾讯会议、企查查连接器」）。离线腿通过只更新各腿 `offline_pin`，三腿真实段齐备前整行保持黄色、不划删除线。逐连接器口径见第 2 节末尾结论表与第 4 节 `reason` 填法。
- D4 与 ED-028 的分界：ED-028（pending `2026-12-15-ed-028-connector-operations.plan.md`）只核飞书五类业务操作入口与端归属，其 D1（企业共享面与个人端分开记账）、D3（目录枚举不证明可达）为既有裁决面，本条引用其结论、不重开。企微（`native:wecom`）属 028 相邻面，不在本条扩围；028 的任何证据不得引用为本条三腿已验，反之亦然。
- D5 与 ED-086 的分界：ED-086（`2026-12-15-ed-086-communication-actions.plan.md`）核邮件、日程、消息三类用户业务操作与回执。本条微信腿只钉网关适配器到边车 `/send` 的投递契约（机器人应答面），不验用户主动发送；腾讯会议技能文本既有的写操作确认要求只作字面钉死，不在本条新定义确认流程，不执行任何会议写操作。
- D6 企查查定位：检索范围内企查查无原生执行面，只有双镜像目录行与通用远程 MCP 入口（见第 2 节）。本条企查查腿只钉目录字面契约并记缺口，不新建企业信息查询工具或技能；若用户要求原生面，另立项。

## 1. Goal

用不连网的合成测试把三个连接器已经存在的面钉死：微信钉适配器向边车投递的回退组合与载荷键名、边车 `/send` 在监控未跑时的拒绝门；腾讯会议把内联在主进程的托管技能生成体抽为纯函数并逐字钉死（唯一生产改动，行为不变）；企查查只钉双镜像目录行的字面值并如实记「无原生执行面」。不新增任何连接器实现。清单第 29 行「微信、腾讯会议、企查查连接器」保持黄色，三腿真实账号段保持 `blocked`。

## 2. 根因与证据

对应主规划 G-04（目标环境依赖与模型调用待实证，外部连接器属同类依赖面）。主规划第 4 节把 WT05 定为「办公、连接器、技能」，第 8 节 W2 队列含 WT05 的 027–029。本条是该队列里的 ED-029。

清单口径纠偏（如实记录）：任务指定读 `../wave0/01.md` 的 ED-029 行，但 01 卷只含 ED-001~016，卷内无 ED-029；ED-029 实际在 `../wave0/05.md:14`，复核在 `../wave0/05-review.md`。05-review 未点名 ED-029，其第 8 行对同链 027/028 的口径是「分别列出实际可用操作，统一枚举不是验收条件」；本条按此把三连接器分列记账，不做三合一枚举验收。05.md 第 14 行原文要点：腾讯会议为 native 且 wired，企查查为 stub 仅 MCP 模板，微信为 iLink sidecar 适配非全量开放接口；其场景「三者各完成连通检查与一条只读查询」不照搬——三面动作形态各不相同（微信是消息往返、腾讯是 CLI 子命令、企查查工具名由服务端发现），统一「只读查询」不可执行，真实段统一记 `blocked`。

```mermaid
flowchart LR
  wxIn["微信入站 SSE 事件"] --> wxAd["WeChatILinkAdapter"]
  wxAd --> wxSend["_post_sidecar_send 回退组合"]
  wxSend --> sidecar["边车 POST /send"]
  sidecar --> gate{"监控未运行?"}
  gate -->|"是"| e503["503 monitor not running"]
  gate -->|"否"| ilink["iLink SendText / Push / SendMediaFile"]
  tm["tmeet CLI (auth status)"] --> parse["parseTmeetAuthStatus"]
  build["buildTmeetManagedSkill (抽取后)"] --> skill["托管 SKILL.md"]
  skill --> bash["bash_exec 调 tmeet 子命令"]
  qcJson["connector_templates.json 行"] --- qcSupply["connector-supply 行"]
  qcSupply --> oauth["远程 MCP OAuth (真实段 blocked)"]
```

### 2.1 微信：渠道面已存在，目录面不存在，真实往返 blocked

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 适配器类 `WeChatILinkAdapter`，`platform = "wechat_ilink"`；入站消费 SSE、出站经 `_send_reply` / `_send_file` 汇入 `_post_sidecar_send` | `agenticx/gateway/adapters/wechat_ilink.py` 类 `WeChatILinkAdapter`、方法 `_consume_sse`、`_handle_event`、`_send_reply`、`_send_file`、`_post_sidecar_send` | 247、250、361、385、1285、1310、1349 |
| 投递回退：收件候选依次为 group_id、session_id、sender（去重保序），令牌候选依次为 context_token、空串；每组合 POST 到 `{sidecar_url}/send`，载荷为 extra 加 `context_token` 与 `recipient`；HTTP ≥ 400、JSON `ok` 非 true、抛错都继续下一组合，首个 `ok=true` 或非 JSON 成功即停；全组合失败只记日志后返回 | 同上，方法 `_post_sidecar_send` | 1349 至 1470（候选 1361 至 1366，循环 1395 至 1460） |
| 入站转聊天请求体：`user_input`、`user_display_name`（缺省「微信用户」）、`keep_runtime_after_disconnect=True`，可选 `session_id` / provider / model / `image_inputs` | 同上，函数 `build_wechat_chat_body` | 209 至 244 |
| 边车进程与端口发现：Python 按端口文件读边车地址；网关与 Studio 各有一处实例化 | 同上函数 `_read_sidecar_port`；`agenticx/gateway/app.py`、`agenticx/studio/server.py` | wechat_ilink.py 200；app.py 143；server.py 1854 |
| Go 边车路由：`POST /bind/start`、`GET /bind/{session}/qr`、`GET /bind/{session}/ws`、`GET /status`、`POST /send`、`GET /events`、`POST /reconnect`、`POST /unbind`、`GET /health`、`GET/POST /profile`、`POST /media/download`、`POST /media/voice` | `packaging/wechat-sidecar/main.go` 路由注册 | 79 至 91 |
| `/send` 请求结构只有六键：`text`、`context_token`、`recipient`、`file`、`filename`、`caption`；响应三键：`ok`、`client_id`、`error`。监控未跑时在解码 body 之前就返回 503 `monitor not running`；有令牌走 `SendText`、无令牌走 `Push`；文件支先 base64 解码再 `SendMediaFile` | `packaging/wechat-sidecar/send.go` 类型 `sendRequest`、`sendResponse`，函数 `handleSend` | 13 至 26、28 至 88（门 29 至 37，base64 支 47 至 66，SendText/Push 74 至 79） |
| 健康端点无状态依赖，恒返回 200 `{"ok": true}`；监控启停与客户端取得由包内全局状态决定 | `packaging/wechat-sidecar/main.go` 函数 `handleHealth`；`monitor.go` 函数 `stopMonitor`、`getMonitorClient`、`isMonitorRunning` | main.go 207；monitor.go 205、240、64 |
| 既有 Python 测试 24 个用例（1035 行）：绑定会话优先、分组多发言逐条发、文本加文件、静态格式化、图片转发、SSE 持续读取；其中文件载荷用例断言首组合成功时 POST 到 `/send` 且 `file` 为原文 base64 | `tests/test_gateway_wechat_ilink.py` 函数 `test_send_file_posts_base64_payload` 等 | 281 至 335 |
| 既有 Go 测试只有入站转换与监控生命周期 6 例，无 `/send` 处理函数用例 | `packaging/wechat-sidecar/monitor_convert_test.go`、`monitor_lifecycle_test.go` | 9、45、76、110；38、71 |
| 缺口一：`_post_sidecar_send` 回退循环在既有测试中零调用（检索 `_post_sidecar_send` 在该测试文件中无命中），组合顺序、失败续试、非 JSON 成功即停均未钉死。起草时已在本机进程内以假客户端实测复现：队列 503 → `ok:false` → `ok:true` 时，实际 POST 序列为 `(grp-1, ctx)`、`(grp-1, "")`、`(sess-1, ctx)` 后停止，载荷键恒为 `{text, context_token, recipient}` | 同上 `_post_sidecar_send`，进程内观测（无文件改动） | 1349 至 1470 |
| 缺口二：Go 侧六键结构与 Python 载荷键名之间没有共享契约钉死；`handleSend` 的 400 支（非法 body、非法 base64、空 text）在监控门之后，离线无监控替身时不可达 | `send.go` 函数 `handleSend` | 28 至 88 |
| 目录面缺失：`agenticx/runtime/connector_templates.json` 无微信行（只有企业微信 `native:wecom`），微信主张落在 IM 网关渠道面，不在连接器目录面 | `agenticx/runtime/connector_templates.json` | 43（wecom 行） |

微信结论：**exists**（网关渠道往返面：入站 SSE → 聊天 → 边车投递，含扫码绑定路由）；**missing**（连接器目录行、回退循环与 `/send` 门的离线钉死、Go 校验支离线可达注入点）；**blocked**（真实段：已绑定 iLink 账号、真实对端消息一来一回）。
投标可演示最小主张不是「一条只读查询」，是同一绑定账号上完成「对端发文本 → 桌面端收到并由智能体回复 → 对端收到回复文本」的一来一回；该主张的离线对应物就是本条微信腿钉的投递契约，真实往返仍须在目标机用真实绑定取证。

### 2.2 腾讯会议：原生面已存在，技能生成体未钉死

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 目录行 `native:tencent-meeting`：native / oauth2 / meeting / wired=true / ui_native | `agenticx/runtime/connector_templates.json` 第一行模板 | 5 至 12 |
| 桌面供给侧同行经原生对照表给出 auth=oauth2、category=meeting、authFormHint=oauth_device，`wired` 由可用性集合决定 | `desktop/src/components/settings/connectors/connector-supply.ts` 常量 `NATIVE_AUTH`、`NATIVE_CATEGORY`、`NATIVE_AUTH_HINT`，函数 `nativeEntries` | 175、191、207、236 至 272 |
| 纯函数：可用性集合含 `tencent-meeting`；授权状态按 CLI 输出判「已连接/可用/状态异常」；授权 URL 只接受 host 为 `meeting.tencent.com` 的 https 链接；已连集合按此汇总 | `desktop/electron/native-connectors-core.ts` 函数 `parseTmeetAuthStatus`、`extractAuthorizationUrl`、`resolveConnectedConnectorIds` | 44 至 51、70 至 84、85 至 96、568 至 588 |
| 主进程二进制面：从 npm 包 `@tencentcloud/tmeet` 1.0.11 安装分平台 CLI，sha512 校验整包、分平台 sha256 校验运行文件，命令执行封装 `runTmeetCommand` | `desktop/electron/main.ts` 函数 `tmeetBinarySha256`、`installTmeetBinary`、`runTmeetCommand` | 3498、3573 至 3581、3620 至 3666、3677 |
| 状态与登录面：`getTmeetStatus` 跑 `auth status` 并解析；连接器状态分发与登录/登出 IPC 已注册 | 同上函数 `getTmeetStatus`，IPC `native-connector-tmeet-login` / `native-connector-tmeet-logout` | 3776 至 3792、9480、9491、9505 |
| 托管技能面：连接成功时把技能正文写到托管技能目录，正文给出 `meeting list/get/create/update/cancel` 命令形态、其他子命令提示、写操作先确认与「不得输出或读取腾讯会议本地凭证文件」 | 同上函数 `ensureTmeetSkill`（正文为内联字面量） | 3709 至 3741 |
| 提示面：原生连接器上下文块把腾讯会议标为已连接时指向 Skill 而非 MCP，未授权时引导去设置页扫码连接 | `agenticx/runtime/prompts/meta_agent.py` 函数 `_build_native_connectors_context` | 126 至 143 |
| 既有测试：状态解析 3 例与授权 URL 提取 2 例、提示块 1 例、wired 原生集合含 `tencent-meeting`、命令安全分级含 `tmeet meeting list/create` | `desktop/tests/native-connectors-core.test.ts`、`tests/test_native_connector_prompt.py`、`desktop/src/components/settings/connectors/connector-supply.test.ts`、`tests/test_command_safety.py` | core 测试 35 至 71；prompt 测试 16 至 37；supply 测试 15 至 17；safety 119 至 122 |
| 先例：同类托管技能构建器 `buildQqmailManagedSkill` 已是纯函数放在 `native-connectors-core.ts`，主进程只导入调用，且有桌面测试覆盖 | `desktop/electron/native-connectors-core.ts` 函数 `buildQqmailManagedSkill`；`desktop/electron/main.ts` 导入与调用 | core 593；main 219、6685 |
| 缺口：腾讯技能正文仍内联在主进程（不可被桌面单测导入），全文检索 `ensureTmeetSkill` 无测试引用；create 命令参数拼写（单数 `meeting`、必填 `--subject/--start/--end`、ISO 8601、无 `--duration`）、`--format json` 前缀、确认句与禁读句均无断言 | `desktop/electron/main.ts` 函数 `ensureTmeetSkill` | 3709 至 3767 |

腾讯会议结论：**exists**（原生连接器面：二进制安装校验、授权状态、扫码登录、托管技能执行面）；**missing**（技能生成体的离线纯函数钉死；模板行字面值在 parity 测试中只比 id/kind/auth）；**blocked**（真实段：`tmeet` 扫码授权后的真实会议查询与写操作）。

### 2.3 企查查：只有目录行，无原生执行面

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 目录行 `stub:qichacha`：mcp / mcp_oauth / crm / wired=true / create_via=mcp_url，`mcp_url` 为 `https://agent.qcc.com/mcp/company/stream` | `agenticx/runtime/connector_templates.json` | 403 至 410 |
| 桌面镜像同行：authFormHint=oauth_dcr、docsUrl 为官方指南页 | `desktop/src/components/settings/connectors/connector-supply.ts` 常量 `CONNECTOR_SUPPLY` 中 `stub:qichacha` 条目 | 619 至 628 |
| 既有覆盖：parity 测试断言两镜像 id/kind/auth 全等、mcp 行的 wired/mcp_url 等字段全等、mcp_oauth 必有 mcp_url 且 create_via=mcp_url；OAuth 名单测试含 `stub:qichacha` 并断言 auth/wired/kind/oauth_dcr 与 https 前缀（无精确 URL 字面断言） | `desktop/src/components/settings/connectors/connector-templates-parity.test.ts`、`mcp-oauth.test.ts` | parity 18 至 65；oauth 测试 37、41 至 56 |
| 全仓检索 `qichacha` 与「企查查」：代码命中只有以上两处目录行、图标资产、locale 文案、OAuth 名单与连接器助手技能说明的一句示例；无原生构建器、无 Python 工具、无技能正文、无工具名清单 | `agenticx/runtime/connector_templates.json`、`connector-supply.ts`、`agenticx/skills/connector-assistant/SKILL.md` 等 | SKILL.md 45（示例句） |
| 本地知识检索 `knowledge_search` 是本地 KB 工具，不是企查查企业信息面，不引用为本腿证据 | `agenticx/cli/agent_tools.py` 工具 `knowledge_search`（ED-085 面） | 9714 一带 |

企查查结论：**missing**（原生执行面不存在：无工具、无技能、无构建器，工具名与返回结构只能在真实连接后由服务端发现）；**exists**（仅目录面：双镜像行 + parity + OAuth 名单覆盖）；**blocked**（真实段：MCP OAuth 授权、服务可达、工具发现与一条企业查询回执）。按 D6，本腿离线段只做目录字面值钉死，不新建集成。

### 2.4 逐连接器裁决（离线腿完成后清单第 29 行能否划线）

| 连接器 | exists（已存在面） | missing（本条补的离线钉死） | blocked（真实账号段） | 离线腿完成后第 29 行 |
| --- | --- | --- | --- | --- |
| 微信 | IM 渠道往返面（适配器 + 边车全套路由） | 回退组合钉死、`/send` 门钉死 | 已绑定 iLink 账号的真实一来一回 | 不可划线（真实段缺位） |
| 腾讯会议 | 原生连接器面（安装/授权/技能执行） | 技能体抽取后逐字钉死、模板字面行 | tmeet 扫码授权后的真实调用 | 不可划线（真实段缺位） |
| 企查查 | 目录双镜像行 | 两行精确字面值 | OAuth 授权后的工具发现与查询回执 | 不可划线（真实段缺位，且无原生面） |

结论：离线腿全绿后，三腿各记 `offline_pin=passed`，第 29 行整行仍为黄色；任一腿写 `passed` 或划线均属不合格（见第 4 节）。

## 3. In scope / Out of scope

### In scope

- 微信腿：在 05-capabilities 根新建 `tests/ed029_wechat_send_fallback.check.py`，以假 httpx 客户端钉 `_post_sidecar_send` 的组合顺序、去重、失败续试、非 JSON 成功即停与载荷键名（键名与边车 `sendRequest` 的 json 标签逐一对应，只查 text 支）(见 5.1)。
- 微信腿：在 `packaging/wechat-sidecar/` 新建 `send_contract_test.go`，钉监控未跑时 `handleSend` 先于解码返回 503 与 `handleHealth` 恒 200（见 5.2）。
- 腾讯腿：把 `main.ts` 内联技能正文逐字抽为 `native-connectors-core.ts` 纯函数 `buildTmeetManagedSkill(binaryPath)`，`ensureTmeetSkill` 改为调用它；新建 `desktop/tests/ed029_tmeet_skill.test.ts` 钉正文（见 5.3、5.4）。这是本条唯一生产改动，抽取前后生成正文必须逐字节一致。
- 企查查腿与腾讯模板行：新建 `desktop/src/components/settings/connectors/ed029-connector-rows.test.ts`，钉两行在 JSON 与供给镜像两侧的精确字面值（见 5.4）。
- 复跑既有面并记账：`tests/test_gateway_wechat_ilink.py`、`tests/test_native_connector_prompt.py`、桌面 parity/OAuth/supply/core 测试、边车 `go test ./...`；交付记录按第 4 节逐腿填写。

### Out of scope

- 新建任何连接器实现：不新增微信渠道、不封装腾讯会议新命令、不建企查查查询工具或技能；不在模板目录新增行（包括不给微信补目录行），不改任何 `mcp_url`。
- ED-028 的飞书五类业务操作、企微面与端归属裁决；ED-086 的发信/建程/主动发消息与确认流程；ED-114 渠道链路；ED-027 策略面。本条不引用亦不改动其计划与证据。
- Go 侧改造：不给 `handleSend` 加监控替身注入点，不动 503 门之后的 400 校验支与三条发送支；不动 Python 适配器行为（回退语义、格式化、会话恢复一律原样）。
- 真实触达：不扫码、不绑定、不发真实微信消息、不调真实 `tmeet`、不连 `agent.qcc.com`、不做 OAuth 授权；第 2 节真实段三行恒 `blocked`。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端联验，也没有目标环境样本；三条真实段均未执行，不产生 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-029`。`plan` 为 `2026-12-16-ed-029-extra-connectors`。`command` 为第 7.1 节判定命令原文。
- `status` 表示清单第 29 行整体结论。本条结构上恒为 `blocked`：离线断言失败记 `failed`；收集失败、解释器或工具链缺失记 `blocked` 且任一腿记 `offline_pin=blocked`。三腿离线全过也只能把 `status` 保持 `blocked`，禁止写 `passed`。
- `reason` 固定四段，分号连接，顺序不变：`wechat=offline_pin:<passed|failed|blocked>,real_account:blocked`；`tencent=offline_pin:<passed|failed|blocked>,real_account:blocked`；`qichacha=offline_pin:<passed|failed|blocked>,real_account:blocked`；`sheet=yellow`。后三段的 `real_account:blocked` 与末段在本条永远是该值。单腿命令未跑通只影响本腿第一段，不连带改他腿。
- 清单第 29 行不能由离线测试划掉：真实段从未执行（绑定账号、扫码授权、OAuth 与工具发现均无证据），主规划第 3.2 节禁止以替身冒充实测，05-review 第 1 行口径下合成用例仍是线索而非验收。

本条沿用的既有字面值，不新造同义名：

- 投递 POST 路径：`/send`；载荷键：`text`、`context_token`、`recipient`（文件支另有 `file`、`filename`、`caption`，本条不发文件支）
- 边车响应：200 且 `ok=true` 为成功；监控未跑为 503 且解码后 `{"ok": false, "error": "monitor not running"}`；健康为 200 且 `{"ok": true}`
- 回退组合序：收件 group_id → session_id → sender，令牌 context_token → 空串
- 腾讯技能命令字面：`--format json meeting list`、`meeting get --meeting-code`、`meeting create --subject/--start/--end`、`meeting update --meeting-id`、`meeting cancel --meeting-id`
- 企查查端点字面：`https://agent.qcc.com/mcp/company/stream`；腾讯目录行字面：`native:tencent-meeting` / `oauth2` / `meeting` / `ui_native`

## 5. 改动清单

### 5.1 微信回退契约离线测试（预期零生产改动）

- 位置：只在 05-capabilities 仓库根新建 `tests/ed029_wechat_send_fallback.check.py`。文件名不是 `test_*.py`，默认套件不收它；显式路径加 `--import-mode=importlib` 可收集。文件头写明钉死对象与 `Author: Damon Li`，导入全部放文件顶部。假客户端手法与既有 `tests/test_gateway_wechat_ilink.py` 第 311 至 314 行同一做法（替换模块级 `httpx.AsyncClient`），不改既有测试。
- 改之前：`_post_sidecar_send` 回退循环零覆盖，组合顺序与失败语义无断言。
- 改之后：写入下面文件。期望值全部是独立字面量。断言不符时停工并回报，禁止改 `agenticx/gateway/adapters/wechat_ilink.py` 凑绿。

```python
#!/usr/bin/env python3
"""ED-029 WeChat iLink _post_sidecar_send fallback contract.

Pins recipient/token walk order, dedupe, continue-on-failure and
stop-on-success against fake sidecar responses. Payload keys mirror
packaging/wechat-sidecar/send.go sendRequest json tags (text branch).

Author: Damon Li
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from agenticx.gateway.adapters.wechat_ilink import WeChatILinkAdapter

_SIDECAR = "http://127.0.0.1:9999"
_SEND_URL = "http://127.0.0.1:9999/send"


class _Resp:
    def __init__(
        self,
        status_code: int,
        payload: dict[str, Any] | None = None,
        text: str = "",
    ) -> None:
        self.status_code = status_code
        self._payload = payload
        self.text = text or (
            json.dumps(payload) if payload is not None else "OK"
        )

    def json(self) -> dict[str, Any]:
        if self._payload is None:
            raise ValueError("not json")
        return self._payload


class _FakeClient:
    queue: list[_Resp] = []
    posts: list[tuple[str, dict[str, Any]]] = []

    def __init__(self, *args: object, **kwargs: object) -> None:
        pass

    async def __aenter__(self) -> "_FakeClient":
        return self

    async def __aexit__(self, *args: object) -> None:
        return None

    async def post(self, url: str, json: dict[str, Any]) -> _Resp:
        _FakeClient.posts.append((url, dict(json)))
        return _FakeClient.queue.pop(0)


def _install(
    monkeypatch: pytest.MonkeyPatch, queue: list[_Resp]
) -> WeChatILinkAdapter:
    _FakeClient.queue = list(queue)
    _FakeClient.posts = []
    monkeypatch.setattr(
        "agenticx.gateway.adapters.wechat_ilink.httpx.AsyncClient",
        _FakeClient,
    )
    return WeChatILinkAdapter(sidecar_url=_SIDECAR)


def _route_pairs() -> list[tuple[str, str]]:
    return [
        (payload["recipient"], payload["context_token"])
        for _url, payload in _FakeClient.posts
    ]


async def test_fallback_walks_recipients_then_tokens_and_stops_at_ok(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(
        monkeypatch,
        [_Resp(503, text="down"), _Resp(200, {"ok": False}), _Resp(200, {"ok": True})],
    )
    result = await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="ctx",
        sender="wx-user",
        session_id="sess-1",
        group_id="grp-1",
        timeout=5.0,
        kind="text",
    )
    assert result is None
    assert [url for url, _p in _FakeClient.posts] == [_SEND_URL] * 3
    assert _route_pairs() == [
        ("grp-1", "ctx"),
        ("grp-1", ""),
        ("sess-1", "ctx"),
    ]
    for _url, payload in _FakeClient.posts:
        assert set(payload) == {"text", "context_token", "recipient"}
        assert payload["text"] == "你好"
    assert _FakeClient.queue == []


async def test_fallback_dedupes_recipients_and_sends_empty_token_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(monkeypatch, [_Resp(200, {"ok": True})])
    await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="",
        sender="wx-user",
        session_id="wx-user",
        group_id="wx-user",
        timeout=5.0,
        kind="text",
    )
    assert _route_pairs() == [("wx-user", "")]


async def test_all_combos_failing_returns_none_without_raising(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(
        monkeypatch,
        [_Resp(503, text="down")] * 6,
    )
    result = await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="ctx",
        sender="wx-user",
        session_id="sess-1",
        group_id="grp-1",
        timeout=5.0,
        kind="text",
    )
    assert result is None
    assert _route_pairs() == [
        ("grp-1", "ctx"),
        ("grp-1", ""),
        ("sess-1", "ctx"),
        ("sess-1", ""),
        ("wx-user", "ctx"),
        ("wx-user", ""),
    ]


async def test_non_json_success_response_stops_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(monkeypatch, [_Resp(200)])
    await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="ctx",
        sender="wx-user",
        session_id="sess-1",
        group_id="grp-1",
        timeout=5.0,
        kind="text",
    )
    assert _route_pairs() == [("grp-1", "ctx")]
```

### 5.2 边车 `/send` 门与健康端点契约（预期零生产改动）

- 位置：只在 `packaging/wechat-sidecar/` 新建 `send_contract_test.go`，包名 `main`，与既有两份 Go 测试同包同风格。测试先调用 `stopMonitor()` 把全局状态定在未运行，再用 `httptest` 直调处理函数；断言一律解码 JSON 后比字段，不比原始字节。
- 改之前：`handleSend` 与 `handleHealth` 无测试；监控门排在解码之前的顺序无钉死。
- 改之后：写入下面文件。断言不符时停工回报，禁止改 `send.go` / `main.go` / `monitor.go` 凑绿。

```go
package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleSendMonitorGateBeforeDecode(t *testing.T) {
	stopMonitor()
	if isMonitorRunning() {
		t.Fatal("expected monitor stopped before gate test")
	}
	req := httptest.NewRequest(http.MethodPost, "/send", strings.NewReader("{invalid json"))
	rec := httptest.NewRecorder()
	handleSend(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
	var body sendResponse
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body.OK || body.Error != "monitor not running" {
		t.Fatalf("body = %+v, want ok=false error=monitor not running", body)
	}
}

func TestHandleHealthOK(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()
	handleHealth(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body map[string]any
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body["ok"] != true {
		t.Fatalf("body = %v, want ok=true", body)
	}
}
```

注：门之后的 400 支与三条发送支需要真实监控客户端，本条不注入替身、不改生产结构，该缺口记入实施记录，不在离线腿内关闭。

### 5.3 腾讯技能生成体抽取（唯一生产改动，行为逐字节不变）

- 位置：`desktop/electron/native-connectors-core.ts` 新增导出函数 `buildTmeetManagedSkill(binaryPath: string): string`（放在 `buildQqmailManagedSkill` 附近，沿用其引号转义写法）；`desktop/electron/main.ts` 函数 `ensureTmeetSkill` 删除内联字面量改为调用该函数，并加入第 219 行一带的导入清单。
- 改之前：正文是 `main.ts` 3718 至 3741 行的内联模板字面量，桌面单测无法导入。
- 改之后：纯函数返回与内联字面量逐字节相同的字符串；`ensureTmeetSkill` 的目录检查、临时目录写入与改名逻辑原样不动，只把 `const content = `...`` 换成 `const content = buildTmeetManagedSkill(binaryPath);`。实施时先把下述字面量从 `main.ts` 原文搬入（内层三反引号在 TS 源码中写作转义形 `\`\`\``），再以 `git show HEAD:desktop/electron/main.ts` 与新函数输出对照；输出与抽取前生成正文有一字节差异即停工回报，不许顺手改文案。函数体骨架如下（正文以主进程现行字面量为准，逐字搬运）：

```ts
export function buildTmeetManagedSkill(binaryPath: string): string {
  const quotedBinary = String(binaryPath || "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
  return `---
name: tencent-meeting
description: 使用腾讯会议官方 CLI 查询和管理会议、录制、纪要与参会报告。
---

# 腾讯会议

仅在用户要求操作腾讯会议时使用。通过 bash_exec 直接调用以下官方 CLI（本技能目录下无 cli.js 等脚本，勿调用 node）：

\`\`\`bash
# 查询待开始/进行中的会议
"${quotedBinary}" --format json meeting list

# 查询会议详情（按 meeting-id 或 meeting-code）
"${quotedBinary}" --format json meeting get --meeting-code "<会议号>"

# 创建会议（注意：子命令是单数 meeting；必填 --subject、--start、--end，均为 ISO 8601 格式，无 --duration 或 --start-time 参数）
"${quotedBinary}" --format json meeting create --subject "<会议主题>" --start "2026-10-17T21:00:00+08:00" --end "2026-10-17T22:00:00+08:00"

# 更新或取消会议
"${quotedBinary}" --format json meeting update --meeting-id "<id>" --subject "<新主题>" --start "2026-10-17T21:00:00+08:00" --end "2026-10-17T22:00:00+08:00"
"${quotedBinary}" --format json meeting cancel --meeting-id "<id>"
\`\`\`

其他子命令（\`record\`、\`report\`、\`contact\`、\`control\`）可先执行 \`"${quotedBinary}" <subcommand> --help\` 查看。读取操作可以直接执行；创建、更新、取消会议以及导出录制等写入或敏感操作，若用户尚未给出明确参数则先向用户展示参数并确认，若用户已在对话中明确给出主题与时间并要求立即创建则可直接执行。不得输出或读取腾讯会议本地凭证文件。若命令提示未登录，引导用户前往「设置 → 连接器 → 腾讯会议」扫码连接。
`;
}
```

### 5.4 两份桌面离线测试

`desktop/tests/ed029_tmeet_skill.test.ts`（钉 5.3 抽取后的正文）：

```ts
import { describe, expect, it } from "vitest";

import { buildTmeetManagedSkill } from "../electron/native-connectors-core";

const BIN = "/opt/tmeet/tmeet-macOS-AppleSilicon";

describe("buildTmeetManagedSkill (ED-029 pin)", () => {
  it("carries the meeting command forms verbatim", () => {
    const body = buildTmeetManagedSkill(BIN);
    expect(body).toContain(`"${BIN}" --format json meeting list`);
    expect(body).toContain("meeting get --meeting-code");
    expect(body).toContain("meeting update --meeting-id");
    expect(body).toContain("meeting cancel --meeting-id");
    expect(body).not.toContain("meetings create");
  });

  it("keeps create parameters as subject/start/end only", () => {
    const body = buildTmeetManagedSkill(BIN);
    const createLines = body
      .split("\n")
      .filter((line) => line.includes("--format json meeting create"));
    expect(createLines).toHaveLength(1);
    expect(createLines[0]).toContain("--subject");
    expect(createLines[0]).toContain("--start");
    expect(createLines[0]).toContain("--end");
    expect(createLines[0]).not.toContain("--duration");
    expect(createLines[0]).not.toContain("--start-time");
  });

  it("keeps confirmation and credential bans", () => {
    const body = buildTmeetManagedSkill(BIN);
    expect(body).toContain("先向用户展示参数并确认");
    expect(body).toContain("不得输出或读取腾讯会议本地凭证文件");
    expect(body).toContain("`record`");
    expect(body).toContain("`report`");
  });

  it("escapes quotes in the binary path", () => {
    const body = buildTmeetManagedSkill('/tmp/a"b');
    expect(body).toContain('a\\"b');
    expect(body).not.toContain('/tmp/a"b');
  });
});
```

`desktop/src/components/settings/connectors/ed029-connector-rows.test.ts`（钉两行双镜像字面值，读法与 parity 测试同款）：

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findSupplyById } from "./connector-supply";

type PyTemplate = { id: string; [key: string]: unknown };

describe("ED-029 connector row literals", () => {
  const raw = readFileSync(
    resolve(__dirname, "../../../../../agenticx/runtime/connector_templates.json"),
    "utf-8",
  );
  const py = (JSON.parse(raw) as { templates: PyTemplate[] }).templates;
  const byId = (id: string) => py.find((t) => t.id === id);

  it("pins the qichacha catalog row on the JSON side", () => {
    expect(byId("stub:qichacha")).toEqual({
      id: "stub:qichacha",
      kind: "mcp",
      name: "企查查",
      auth: "mcp_oauth",
      category: "crm",
      wired: true,
      create_via: "mcp_url",
      mcp_url: "https://agent.qcc.com/mcp/company/stream",
    });
  });

  it("pins the tencent-meeting catalog row on the JSON side", () => {
    expect(byId("native:tencent-meeting")).toEqual({
      id: "native:tencent-meeting",
      kind: "native",
      name: "腾讯会议",
      auth: "oauth2",
      category: "meeting",
      wired: true,
      create_via: "ui_native",
    });
  });

  it("pins the qichacha supply entry", () => {
    expect(findSupplyById("stub:qichacha")).toMatchObject({
      id: "stub:qichacha",
      kind: "mcp",
      auth: "mcp_oauth",
      wired: true,
      category: "crm",
      authFormHint: "oauth_dcr",
      mcpUrl: "https://agent.qcc.com/mcp/company/stream",
    });
  });

  it("pins the tencent-meeting supply entry", () => {
    expect(findSupplyById("native:tencent-meeting")).toMatchObject({
      id: "native:tencent-meeting",
      kind: "native",
      connectorId: "tencent-meeting",
      auth: "oauth2",
      wired: true,
      category: "meeting",
      authFormHint: "oauth_device",
    });
  });
});
```

### 5.5 生产路径保持原样（除 5.3 外零生产改动）

- 微信适配器、边车 Go 代码、两处目录行、桌面供给目录、提示块一律不改。本条不增加参数、不补微信目录行、不改回退顺序或错误口径；5.3 抽取只搬位置、不改一字，`ensureTmeetSkill` 的落盘逻辑不变。

## 6. FR / NFR / AC

- **FR-1 微信投递回退**：WHEN 边车对首组合返回 503、对次组合返回 `ok:false`、对第三组合返回 `ok:true`，THEN `_post_sidecar_send` 依次尝试 `(grp-1, ctx)`、`(grp-1, "")`、`(sess-1, ctx)` 后在首个成功停住，每发载荷键恰为 `{text, context_token, recipient}` 且 URL 为边车 `/send`；WHEN 三个收件候选同值且令牌为空，THEN 只发一次 `(同值, "")`；WHEN 全部组合返回 503，THEN 六组合全走完并返回 `None` 不抛错；WHEN 首发返回非 JSON 的 200，THEN 立即停住不再续试。
  - AC-1.1：`tests/ed029_wechat_send_fallback.check.py::test_fallback_walks_recipients_then_tokens_and_stops_at_ok` 与 `tests/ed029_wechat_send_fallback.check.py::test_all_combos_failing_returns_none_without_raising` 断言组合序列全文、载荷键集合与队列耗尽。
  - AC-1.2：`tests/ed029_wechat_send_fallback.check.py::test_fallback_dedupes_recipients_and_sends_empty_token_once` 与 `tests/ed029_wechat_send_fallback.check.py::test_non_json_success_response_stops_fallback` 断言去重单发与非 JSON 即停。
- **FR-2 边车发送门契约**：WHEN 监控未运行且向上游发送非法 JSON，THEN `handleSend` 在解码前返回 503 且解码后正文为 `ok=false`、`error="monitor not running"`；WHEN 请求健康端点，THEN 返回 200 且 `ok=true`。
  - AC-2.1：`packaging/wechat-sidecar/send_contract_test.go::TestHandleSendMonitorGateBeforeDecode` 断言 503 与字段全文，`packaging/wechat-sidecar/send_contract_test.go::TestHandleHealthOK` 断言 200 与 `ok=true`。
- **FR-3 腾讯技能体纯函数**：WHEN 以任一二进制路径调用 `buildTmeetManagedSkill`，THEN 正文含 `meeting list/get/create/update/cancel` 既有命令形态，create 行恰含 `--subject/--start/--end` 且不含 `--duration`/`--start-time` 参数，确认句与禁读句原文在场，路径中的引号被转义；且抽取后正文与抽取前内联字面量逐字节一致。
  - AC-3.1：`desktop/tests/ed029_tmeet_skill.test.ts` 四例断言上述子串、create 行过滤结果与转义；实施记录附抽取前后正文一致性核对（`git show` 对照或临时脚本比对结果）。
- **FR-4 目录字面行**：WHEN 读取两镜像的企查查行与腾讯会议行，THEN JSON 侧两行对象与第 5.4 节字面期望全等（含 `mcp_url` 与 `create_via`），供给侧两行关键字段与期望一致。
  - AC-4.1：`desktop/src/components/settings/connectors/ed029-connector-rows.test.ts` 四例断言两行全等与两行关键字段。
- **FR-5 逐连接器记账**：WHEN 离线腿收口写入 C-01 记录，THEN `reason` 按第 4 节四段逐腿分列，三腿 `real_account:blocked` 与 `sheet=yellow` 不变，`status` 不写 `passed`。
  - AC-5.1：独立复跑第 7.1 节判定命令退出 0 后，核对 `.rdflow/local/enterprise-delivery/ED-029/<commit>/result.json` 的 `status` 与 `reason` 字段原文与第 4 节逐字一致。
- **NFR-1 全程离线**：不连真实账号、不发网络请求、不预期失败、不跳过。`tests/conftest.py` 的既有自动夹具不改。
  - AC-NFR1.1：在 05-capabilities 根执行 `rg -n "pytest.skip|xfail|socket" tests/ed029_wechat_send_fallback.check.py packaging/wechat-sidecar/send_contract_test.go` 退出码为 1；判定命令输出含 `4 passed` 且不含 `skipped`。
- **NFR-2 差异范围**：改动只许落在第 9 节清单内；既有测试（parity、OAuth、supply、core、prompt、微信适配器）只复跑不修改。
  - AC-NFR2.1：在 05-capabilities 执行 `git status --short` 与 `git diff --name-only`，产品改动只有第 9 节六行，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 05-capabilities 仓库根目录执行。需要能导入该仓库（`cryptography`、`pydantic`、`httpx`、`pytest` 齐全）的 Python 3.12 或更高版本（`pyproject.toml` 要求 `>=3.10`；起草机已验证 Miniconda 的 Python 3.13 可完整导入并跑通第 5.1 节设计，实施机任选其一并在实施记录写明实际解释器）、Node 与桌面依赖已装、`go` 可用。不需要网络、模型凭据、Docker 或任何真实连接器账号。不要在 07-integration 里创建这些测试文件。

```bash
python3.12 -m pytest tests/ed029_wechat_send_fallback.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
python3.12 -m pytest tests/test_gateway_wechat_ilink.py tests/test_native_connector_prompt.py -q --no-cov -p no:cacheprovider
npm --prefix desktop run test -- tests/ed029_tmeet_skill.test.ts src/components/settings/connectors/ed029-connector-rows.test.ts src/components/settings/connectors/connector-templates-parity.test.ts src/components/settings/connectors/mcp-oauth.test.ts src/components/settings/connectors/connector-supply.test.ts tests/native-connectors-core.test.ts
go test ./...
```

第一条期望退出码 0 且 `4 passed` 无跳过；第二条既有回归全过；第三条桌面五份文件全过；第四条须在 `packaging/wechat-sidecar/` 目录执行，期望 `ok`（含原有 6 例与新增 2 例）。真实段三腿无命令，恒 `blocked`。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed029_wechat_send_fallback.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib && npm --prefix desktop run test -- tests/ed029_tmeet_skill.test.ts src/components/settings/connectors/ed029-connector-rows.test.ts && (cd packaging/wechat-sidecar && go test ./...)`
- 说明：在 05-capabilities 根目录执行。退出码为 0 表示三腿离线钉死成立，C-01 `reason` 三腿第一段记 `offline_pin=passed`；后段的 `real_account:blocked` 与 `sheet=yellow` 必须保持，`status` 保持 `blocked`，退出码 0 不表示清单第 29 行可以划线。收集用例不是 4 个、任一子命令非 0 或出现跳过，记对应腿 `offline_pin=blocked`；断言不符记 `offline_pin=failed` 且 `status=failed`，并按第 5 节停工条件处理，不改生产代码凑绿。验收人运行的就是这一条命令。

## 8. 回滚方式

删除四份新测试文件（`tests/ed029_wechat_send_fallback.check.py`、`packaging/wechat-sidecar/send_contract_test.go`、`desktop/tests/ed029_tmeet_skill.test.ts`、`desktop/src/components/settings/connectors/ed029-connector-rows.test.ts`），并把 `desktop/electron/native-connectors-core.ts` 与 `desktop/electron/main.ts` 回退到抽取前（内联字面量原样恢复），即回到本条实施前。本条预期没有接口、配置键或数据变更（抽取为纯搬移）。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 05-capabilities，路径相对该仓库根：

```text
tests/ed029_wechat_send_fallback.check.py
packaging/wechat-sidecar/send_contract_test.go
desktop/electron/native-connectors-core.ts
desktop/electron/main.ts
desktop/tests/ed029_tmeet_skill.test.ts
desktop/src/components/settings/connectors/ed029-connector-rows.test.ts
```

- 不得碰的文件或函数：`agenticx/gateway/adapters/wechat_ilink.py` 全部（含 `_post_sidecar_send`、`_send_reply`、`_send_file`、`build_wechat_chat_body`）；`packaging/wechat-sidecar/send.go`、`main.go`、`monitor.go`、`bind.go` 全部；`agenticx/runtime/connector_templates.json`；`desktop/src/components/settings/connectors/connector-supply.ts`；`agenticx/runtime/prompts/meta_agent.py` 的 `_build_native_connectors_context`；`ensureTmeetSkill` 的落盘逻辑本体（除把正文构造换成调用纯函数外）；既有测试 `tests/test_gateway_wechat_ilink.py`、`tests/test_native_connector_prompt.py`、`desktop/tests/native-connectors-core.test.ts`、parity/OAuth/supply 三份桌面测试；`pyproject.toml`、`desktop/package.json`；ED-028 与 ED-086 两份计划文件（在 07-integration 树）；`go.mod` / `go.sum`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 ED-028 / ED-086 的依赖分界

- ED-028（pending）：飞书五类业务操作的入口核对与端归属裁决归其范围；本条三腿均不依赖它的任何结论，也不为它补证据。企微登录态与企业共享连接面不在本条。
- ED-086：邮件/日程/消息用户操作与回执归其范围；本条微信腿的投递契约是机器人应答回程面，与 086 的用户主动发送分开记账，互不引用为已验。腾讯会议写操作的确认句沿用技能文本既有要求，不借本条新立确认流程。
- ED-114（渠道链路）与 ED-089（健康告警投递）：若后续引用微信消息面，归属仍在各自主计划；本条离线契约不构成对它们的验收。
