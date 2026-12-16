# ED-066 浏览器操控（打开网页、点击、读取内容）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `03-desktop` 分支 `feat/ed-desktop`，两边提交都是 `68263e31d8494a095f0cd63bcbd048f5dd2429d4`，2026-12-16。起草时先在 03-desktop 执行 `git merge --ff-only integration/enterprise-delivery`（`34dd6843d` 快进 11 个提交）再只读核对。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

用一条不连网的合成测试，把清单三动词在 Python 处理层 (`near_browser_*` handler) 的现有行为钉死：打开网页到达桥并回填会话档案号，读取内容分 `snapshot`（索引化交互元素）与 `extract_text`（可见文本）两路回传，点击按快照索引转发、非法索引在桥调用前拒绝；`type`/`press_key` 只测其 handler 转发与密码确认路由。不新增浏览器自动化栈，清单保持黄色，目标机可见浏览器一致性保持 blocked。

```mermaid
flowchart LR
  open["near_browser_open"] --> guard["url_guard 公网校验"]
  guard --> eguard["ED-041 egress guard（绑定时）"]
  eguard --> http["_tool_near_browser_http POST /v1/browser/act"]
  snap["near_browser_snapshot"] --> http
  click["near_browser_click(index)"] --> http
  typ["near_browser_type"] --> snapfirst["先 snapshot 查元素"]
  snapfirst -->|"is_password"| confirm["_confirm 确认门"]
  confirm -->|"拒绝"| cancelled["CANCELLED 不调桥"]
  confirm -->|"允许或非密码"| http
  http --> bridge["browser-bridge 双后端路由"]
  bridge --> embedded["内嵌 webview (WorkPanel)"]
  bridge --> extension["扩展 executor (真实 Chrome)"]
  http --> result["JSON 结果原样回传 / takeover 翻译"]
```

## 2. 根因与证据

对应主规划 G-03（桌面端侧，WT03）。主规划第 8 节把 WT03 的 063–066 放在 W2 队列。本条是该队列里的 ED-066（建议完成，清单原文「浏览器操控：打开网页、点击、读取内容」），只给已有操控面补 handler 层离线钉死，不实现 egress（ED-041 已于 `dc10536ca`/`8a19d53cd` 落地并集成，本条不重复其名单断言）。

复核文件 `../wave0/03-review.md` 已通读：全文没有点名 ED-066（第 1 行基线与第 5 至 11 行逐项修正均未提本条），因此本条按 `../wave0/03.md` ED-066 行执行，不自创口径。03.md 该行记为 A 已有待验：桥已有（open/snapshot/click/type），另有 browser-use MCP 路径；URL 守卫、登录态与页面兼容未验；期望「打开公开页面并 snapshot→click→type→extract，结果与可见浏览器一致，敏感字段需确认」。

同号在先子规划 `.cursor/plans/2026-12-15-ed-066-browser-interaction.plan.md`（03-desktop 已提交，实施提交 `a411320e6`）覆盖的是桌面 JS 生成/解析/过滤层（`browser-agent-actions.ts` 纯函数与合同测试 `browser-agent-actions-contract.test.ts`），并明示 handler 侧只读引用、不在本项改动。本条补它没覆盖的 handler 层，两份计划的分工与收口见第 3 节「待用户决定」。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 七个工具的登记面：`near_browser_open`（描述写明用户可见每次导航、优先于 browser-use MCP、open 后先 snapshot）、`near_browser_snapshot`（回 index/tag/text/is_password）、`near_browser_click`（index 必填）、`near_browser_type`（密码字段需一次用户确认）、`near_browser_press_key`、`near_browser_extract_text`（可选 query 只留命中行）、`near_browser_screenshot` | `agenticx/cli/agent_tools.py` 常量 `NEAR_BROWSER_TOOLS` | 3480 至 3622（各工具名 3486、3510、3525、3546、3573、3590、3610） |
| 工具默认合并，开关是 `browser_control.enabled`（未设或 true 为开，读不到配置也默认开）；关时 `merge_near_browser_tools_into` 原样返回。分发在 `dispatch_tool_async` 按名直调各 handler | 同上，函数 `browser_control_config_enabled`、`merge_near_browser_tools_into`、`dispatch_tool_async` | 3634 至 3668；14324 至 14338 |
| 统一传输：缺桥地址/令牌回 `ERROR: {MISSING_BRIDGE_ERROR}`（含 `browser_bridge.port` 字样）；无会话回 `ERROR: near_browser tools require an active Studio session`；POST `{base}/v1/browser/act`，body 为 `session_id+action+payload`，Authorization Bearer；连不上时错误文案建议改用 browser-use MCP；401/403 与 >=400 分别回鉴权/状态错误。响应经 `_format_near_browser_result`：`error=="human_takeover"` 时整条回「用户已接管浏览器，请停止自动操作并询问用户下一步。」 | 同上，函数 `_tool_near_browser_http`、`_format_near_browser_result`、常量 `_NEAR_BROWSER_HUMAN_TAKEOVER` | 4010 至 4060；3994 至 4008；3630 |
| `open` handler：缺 url 本地回 `ERROR: near_browser_open requires parameter url`；先 `validate_public_http_url`（失败回 `ERROR: {message}`），再（ED-041 已集成）`current_egress_guard()` 绑定时 `check` 拒绝回 `ERROR: {denial}`；然后绑定会话 `profile_id` 并以 `{"url": 净化后 URL, "profile_id": ...}` 调桥 `open`（timeout 30s），结果经 `_near_browser_attach_profile_id` 补/保留 `profile_id` | 同上，函数 `_tool_near_browser_open`、`_near_browser_attach_profile_id` | 4087 至 4126；4063 至 4084 |
| 公网守卫只放 http/https、端口 80/443、无嵌入凭据；后缀命中 `localhost/local/internal/home/lan` 或任一 DNS 答案非公网即拒；文件头自述只是 SSRF 基线 | `agenticx/tools/near_browser/url_guard.py` 函数 `validate_public_http_url`、`is_public_ip` | 170 至 256；50 至 69 |
| `snapshot` handler 无参数直调桥 `snapshot`（20s）。`click` handler 只在本地校验索引：`_near_browser_index` 对 bool/None/不可转 int 一律回 None，缺索引回 `ERROR: near_browser_click requires integer parameter index`，合法才转发 `click {"index": n}`。Python 层不做确认、不预查快照（与 type 不同） | 同上，函数 `_tool_near_browser_snapshot`、`_tool_near_browser_click`、`_near_browser_index` | 4129 至 4138；3984 至 3991 |
| `type` handler 先调桥 `snapshot`：回 takeover 文案或 `ERROR:` 时原样短路；在返回元素中按 index 找不到回 `ERROR: index not found in latest snapshot; call near_browser_snapshot first`；目标 `is_password is True` 时经 `_confirm`（问题含预览截断，context `{"tool": "near_browser_type", "risk": "computer_use"}`），拒绝回 `_cancelled("应用内浏览器密码输入未执行", ...)`；非密码元素不问确认；最后转发 `type {"index","text","submit"}` | 同上，函数 `_tool_near_browser_type`、`_confirm`、`_cancelled` | 4141 至 4190；4430 起；4234 至 4242 |
| `press_key` 缺 key 本地回 `ERROR: near_browser_press_key requires parameter key`，合法转发 `press_key {"key"}`。`extract_text` 有 query 才带 `{"query"}`，无 query 发空 payload。读取过滤（命中行、24000 上限）发生在桥后执行端，不在 Python handler | 同上，函数 `_tool_near_browser_press_key`、`_tool_near_browser_extract_text` | 4193 至 4205 |
| 桥是双后端路由，agent 侧契约不变：HTTP POST `/v1/browser/act`（loopback + Bearer），动作集七个，超时 open/screenshot 30s 其余 20s；`AGX_BROWSER_BACKEND` 为 embedded/extension/auto（默认 auto，心跳在线走扩展、离线回落内嵌），`AGX_EXT_STUB=1` 时扩展走 stub 执行器。两条转发消息都只挑 `url/index/text/key/submit/query` 等字段，不带 Python 侧的 `profile_id`，档案号只在 handler 回填结果时出现 | `desktop/electron/browser-bridge.ts` 常量 `ACTIONS`、`timeoutMsFor`、`startNearBrowserBridge` 内路由段 | 20 至 28；126 至 128；742；扩展腿 946 至 991，内嵌腿 1000 至 1038 |
| 内嵌执行端：WorkPanel 注册 controller，`execGuest` 在 click/type/press_key 前先重跑索引脚本再执行动作脚本（索引新鲜）；`open` 走 `openWebReferenceInBrowser`（同 URL 复用 tab，否则新 tab 并切到浏览器面），返回 `{ok,url}`；`extractText` 在 guest 脚本结果与主进程跨 frame 提取之间取更长者。地址栏同步只认 `http(s)://` 前缀，无名单裁决 | `desktop/src/components/work-panel/WorkPanel.tsx` 函数 `RemoteBrowserPane`、`loadWebviewUrl`、controller 注册段 `registerBrowserAgentController` | 248；228 至 238；2320 至 2387（open 2333 至 2338，extract 2342 至 2365） |
| 内嵌动作脚本与解析纯函数：索引脚本枚举 `a[href],button,input,textarea,select,[role=button],[contenteditable=true]` 并写 `data-near-agent-idx`；click/type 按该属性定位，找不到回 `stale_index`；type 用原生 value setter + input/change 事件，submit 时 Enter 三键 + `form.requestSubmit()`；`filterExtractedText` 做查询命中（≤80 行）与 24000 截断；`parseBrowserAgentResult` 保真 ok/url/title/elements/text 并对畸形输入回 `{ok:false}` | `desktop/src/components/work-panel/browser-agent-actions.ts` 常量 `BROWSER_AGENT_INDEX_JS`、`BROWSER_AGENT_COLLECT_TEXT_FN`，函数 `browserAgentClickJs`、`browserAgentTypeJs`、`browserAgentPressKeyJs`、`browserAgentExtractJs`、`filterExtractedText`、`parseBrowserAgentResult` | 30 至 68；71 至 105；107 至 205；207 至 215；231 至 262 |
| 人工接管只在内嵌注册表：`isBrowserHumanTakeover(sessionId)` 为真时所有动作回 `{ok:false,error:"human_takeover"}`，Python 侧再翻成中文整句。扩展执行器无对应接管面 | `desktop/src/components/work-panel/browser-agent-registry.ts` 函数 `runAction`、`ensureBrowserAgentIpc`、`setBrowserHumanTakeover` | 154 至 186；189 至 288（接管拦截 210 至 216） |
| 扩展执行端（真实 Chrome）：`executeAction` 先跑 `preActionHook` 再分发七动作。`open` judged by target URL，其余 judged by active tab URL；敏感域命中回 `{ok:false,error:"blocked: sensitive domain",blocked:true,domain,category}`（企业下发名单终局不可解除，内置银行/支付/邮箱/政府名单可由选项页放行，未列主机放行）。高风险确认卡只触发三类：密码框 type、表单 submit/表单内 button click、表单内焦点 Enter；卡 30s 无响应按拒绝，卡注入失败也按拒绝，拒绝回 `error:"user_declined"` | `extension/src/executor/index.js` 函数 `preActionHook`、`executeAction`、`dispatchAction`；`extension/src/safety/domains.js` 函数 `agxSensitiveDomainVerdict`、`agxMatchSensitiveDomain`、`agxMatchEnterpriseDenyDomain`；`extension/src/safety/confirm.js` 函数 `agxConfirmRequired`、`agxRunConfirmCard` | index.js 29 至 130；domains.js 44 至 71、196 至 210；confirm.js 22、117 至 180 |
| 扩展三动词实现：`open` 精确 URL 复用已有 tab 否则 `tabs.create`，等 `status:complete`（28s 预算）回 `{ok,url,title,tab_id,backend:"extension"}`；`snapshot` 采集可见交互元素（上限 400，元素带 index/tag/type/text≤120/placeholder/href/value_len/is_password/in_form/role/aria_label/rect）并写入 `chrome.storage.session` 缓存；`click/type` 先以缓存校验索引，页面侧深查 open shadow root 定位后 focus+click / 原生 setter 写入；`extract_text` 递归 open shadow root + 同源 iframe 文本，行规范化后按 query 留命中行（≤80），上限 24000 | `extension/src/executor/open.js` 函数 `executeOpen`；`extension/src/executor/snapshot.js` 函数 `executeSnapshot`；`extension/src/executor/collector.js` 函数 `agxPageSnapshotCollector`、`agxPageExtractCollector`；`extension/src/executor/interact.js` 函数 `executeClick`、`executeType`、`executePressKey`；`extension/src/executor/extract.js` 函数 `executeExtractText` | open.js 11 至 46；snapshot.js 16 至 36；collector.js 24 至 149；interact.js 116 至 172；extract.js 6 至 17 |
| browser-use MCP 是另一条外部面：工具名（`browser_navigate`/`browser_get_state`/`browser_click`/`retry_with_browser_use_agent`）只在示例文档与上游子进程里，本仓无其工具定义，agent 经通用 `mcp_connect`+`mcp_call` 调用；启动需 `uvx` 与 Chromium，agent 模式另需内层 LLM 密钥；Studio 永不自动连接它（`server.py` 过滤 `browser-use`），handler 工具描述明示优先 near_browser。本条离线切片够不着该子进程，记 blocked，不为其造假桥充数 | `examples/browser-use-mcp.md`；`agenticx/studio/server.py` 自动连接过滤段；`agenticx/cli/agent_tools.py` 的 `_tool_near_browser_http` 连不上文案 | browser-use-mcp.md 56、63、70；server.py 2370 至 2376；agent_tools.py 4046 |
| 既有覆盖分层：handler 层有缺桥全工具冒烟、click 缺索引、同分身档案稳定性、私网桥前拒绝、open 回档案号，以及 ED-041 的五条 open 出网用例；桥路由有 `browser-bridge-extension-backend.test.ts`（扩展转发/auto 回落/超时/offline/status/真实 NM unix socket）；内嵌 registry 有接管拒绝、冷启动 open fallback、`no_browser_pane` 与 mock controller 的 open→snapshot→type→extract 行走；JS 生成/解析/过滤由在先 ED-066 计划的合同测试覆盖。没有一条在同一文件里钉 handler 层三动词的转发与门禁路由；扩展 executor 无单测文件（`extension/` 下只有清单与源码） | `tests/test_smoke_near_browser_tools.py`、`tests/test_near_browser_url_guard.py`、`tests/ed041_browser_egress.check.py`、`desktop/tests/browser-bridge-extension-backend.test.ts`、`desktop/src/components/work-panel/browser-agent-actions.test.ts`、`desktop/src/components/work-panel/browser-agent-actions-contract.test.ts` | smoke 34 至 80；url_guard 129 至 204；ed041 107 至 190；extension-backend 75 至 259；actions.test 96 至 224 |
| 起草时在 03-desktop 的一次性进程里以假桥（进程内替换 `_tool_near_browser_http` 与 `_confirm`，未改仓库文件，`HOME`/`AGX_SESSIONS_ROOT` 指临时目录）实测 handler 层：open 到达桥一次且结果补 `profile_id`；snapshot 原样回两元素；click 合法转发 `{"index":1}`、缺索引与 bool 索引回同一 ERROR 且桥零调用；密码 type 在确认拒绝时只发 snapshot、回 `CANCELLED: 应用内浏览器密码输入未执行（用户拒绝）`，确认问题为「将在应用内浏览器密码框输入（预览 'sec…'）— 是否继续？」且 context 为 `{"tool":"near_browser_type","risk":"computer_use"}`，允许时追加 type 调用；非密码 type 不问确认；陈旧索引回 `ERROR: index not found...`；extract 的 query 原样转发；press_key 缺 key 本地拒绝、Enter 转发；`_format_near_browser_result` 把 `human_takeover` 翻为接管整句。另以 node 直调 `domains.js` 纯匹配：`www.icbc.com.cn`→banking、`www.gov.cn`→gov、`fakeicbc.com.cn`→null、企业名单父域命中子域 | 同上现有函数，进程内观测 | 见左列函数 |

结论：清单三动词在产品里都有真实入口，且内嵌与扩展双后端都实现（open/click/snapshot/extract_text），差在门禁覆盖面不对等（见第 2 节分工表）与读取粒度（snapshot 只给交互元素、extract 只给可见文本，无整页结构/HTML 读取动词）。本条只把 handler 层的转发、索引校验与密码确认路由钉死，生产代码保持不动。页面内真实执行与「与可见浏览器一致」仍属目标机取证，本条不得宣称划线。

## 3. In scope / Out of scope

### In scope

- 在 03-desktop 仓库根新增 `tests/ed066_browser_control.check.py`。它以进程内假桥调用 `_tool_near_browser_open`/`_snapshot`/`_click`/`_type`/`_press_key`/`_extract_text`，替换 `_confirm` 为记录型假门（见 5.1），覆盖 open、读（snapshot+extract_text）、click 三个清单动词与 type/press_key 的 handler 路由。
- 钉死五组结果：open 到达桥且缺 url 桥零调用；snapshot 原样回元素、extract_text 转发 query 并回可见文本；click 合法索引转发、缺/bool/字符串索引桥零调用；type 密码元素先确认（拒→不调 type 桥，允→调）、非密码不问确认、陈旧索引报错；press_key 缺 key 拒绝、Enter 转发（见第 6 节）。
- 交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`target_capture` 保持 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。

### 待用户决定（不在本条，默认不做）

- 两份 ED-066 子规划的收口方式：本条（handler 层）与在先 `2026-12-15-ed-066-browser-interaction`（桌面 JS 生成/解析/过滤层）同号同清单行。激活时须定为同号分层双文件并在 C-01 中分段记账，还是合一为一份；本条起草时默认分层、不改在先计划。其第 2 节/NFR-1 与第 9 节把密码/敏感字段专项排除在 JS 层之外，本条 handler 层的密码确认路由是否同受该排除约束，须在收口时一并确认；本条先如实钉 handler 现有路由并在此标明，不静默越界。
- 内嵌与扩展的门禁不对等是否升格对齐：敏感域/企业拒绝名单、click-submit 与表单内 Enter 确认卡只在扩展端；人工接管只在内嵌端。升格属产品决策，本条不替任何一端拍板。
- `profile_id` 只在 handler 侧落盘并回填结果，桥转发给两后端时被丢弃，会话档案隔离并未真正到达执行端。是否补路由或改名口径，另行成文，本条只在证据中记明。
- browser-use MCP 页面导航的管控与取证口径：上游子进程工具不在本仓代码内，离线切片记 blocked；目标机取证若用该路径，须先定 allowed_domains 与内层模型密钥来源。

### Out of scope

- 新的浏览器自动化栈、坐标/选择器点击、滚动、后退/前进/刷新、等待选择器、整页 HTML/结构树读取、跨源 iframe 读取。现有动词面只有按快照索引的 click/type 与两条读取路，本条不发明新动词。
- ED-041 的出网名单行为本身（已集成）。本条 open 用例只钉「合法公网 URL 到达桥与档案回填」，名单内/外与事件形状由 `tests/ed041_browser_egress.check.py` 负责，本条不重复断言。
- 页面内真实执行（真实 DOM 枚举、真实点击激活、真实输入、真实采集）与目标机可见一致性。扩展 executor 与内嵌脚本的执行语义没有离线入口之外的证据，本条不以假桥回包冒充执行通过。
- 扩展端敏感域/企业拒绝名单与确认卡的 JS 行为本身，内嵌 registry 的接管与冷启动 fallback，桥的后端路由/超时/审计。它们各有既有桌面测试（见第 2 节），本条不改也不重复钉。
- browser-use/Playwright MCP 子进程的页面操控、登录态、cookie 与目标站点兼容、URL 守卫的新规则。登录态说明只作证据记入，不在本条验证。
- `screenshot` 动词。清单三动词不含截图，本条不为其补用例（既有冒烟已覆盖缺桥路径）。
- 真实浏览器、真实 DNS、真实站点、Electron/桥进程、目标机页面留痕。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径，并与在先 ED-066 计划的 JS 层分段共用同一 `ED-066` 编号（收口方式见第 3 节待决定）。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。目标机可见浏览器取证仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-066`。`plan` 为 `2026-12-16-ed-066-browser-control`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「浏览器操控：打开网页、点击、读取内容」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 9 通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`（表示 handler 行为已经变了，先停工回报，不得改断言凑绿）。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有四条：

1. 表内验收要的是运行态留痕：真实打开公开页面后 snapshot→click→type→extract 且结果与可见浏览器一致。本条用假桥复现 handler 转发，没有目标机页面与可见浏览器对照。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. `03-review.md` 第 1 行写明该复核是静态核对、原表线索未实际验收；新的合成测试仍是线索。在先 ED-066 计划亦定执行面恒 blocked，本条与之同口径。
4. 登录态、站点兼容、内嵌/扩展执行端的真实行为都不在本条，下游须在目标机另行取证后才可谈划线。

本条沿用的既有字符串，不新造同义名：

- open 缺参：`ERROR: near_browser_open requires parameter url`
- click 缺索引：`ERROR: near_browser_click requires integer parameter index`
- press_key 缺参：`ERROR: near_browser_press_key requires parameter key`
- type 陈旧索引：`ERROR: index not found in latest snapshot; call near_browser_snapshot first`
- type 密码取消：`CANCELLED: 应用内浏览器密码输入未执行（用户拒绝）`
- type 密码确认问题：`将在应用内浏览器密码框输入（预览 'sec…'）— 是否继续？`，context `{"tool": "near_browser_type", "risk": "computer_use"}`
- 接管整句：`用户已接管浏览器，请停止自动操作并询问用户下一步。`
- 桥动作名：`open`、`snapshot`、`click`、`type`、`press_key`、`extract_text`
- 页面：`https://allowed.example/page`；标记：标题 `ED066-TITLE`、按钮文本 `ED066-CLICK-ME`、正文 `ED066-VISIBLE-TEXT`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 03-desktop 仓库根新建 `tests/ed066_browser_control.check.py`。文件名不是 `test_*.py`，默认套件不会收它；07-integration 不新增这个测试文件。文件头模块说明写明钉死的五组行为，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。handler 层三动词的转发形状、索引校验与密码确认路由没有放在同一条 ED-066 用例里；`tests/test_smoke_near_browser_tools.py`、`tests/test_near_browser_url_guard.py`、`tests/ed041_browser_egress.check.py` 保持原样。
- 改之后：写入下面这个文件。期望值全部是独立字面量。桥用进程内假 `_tool_near_browser_http`（按动作回罐头 JSON 并记录调用），DNS 只替换 `url_guard._default_resolve` 为固定公网答案，确认门只替换 `agent_tools._confirm` 为记录型假门；不读真实桥配置、不启桥、不连网。`tests/conftest.py` 的 autouse 会把 `HOME` 指到临时目录；会话档案经 `AGX_SESSIONS_ROOT` 落到 pytest 的 `tmp_path`。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/cli/agent_tools.py` 的 `_tool_near_browser_open`、`_tool_near_browser_snapshot`、`_tool_near_browser_click`、`_tool_near_browser_type`、`_tool_near_browser_press_key`、`_tool_near_browser_extract_text`、`_tool_near_browser_http` 与 `_confirm`，禁止改 `agenticx/tools/near_browser/url_guard.py` 或 `profile.py`。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-066 browser control handlers: open, snapshot/read, click, type, press_key.

Pins the agent_tools handler layer with a fake bridge transport: each
verb forwards exactly one bridge action (open also binds a profile),
invalid arguments are refused before the bridge, and typing into a
password element is routed through the confirm gate first. Page-side
execution and visible-browser agreement are target-machine matters:
this file never claims them.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli import agent_tools
from agenticx.tools.near_browser import url_guard

_PAGE_URL = "https://allowed.example/page"
_TITLE = "ED066-TITLE"
_CLICK_TEXT = "ED066-CLICK-ME"
_BODY = "ED066-VISIBLE-TEXT"
_PUBLIC_ANSWER = "93.184.216.34"
_SNAPSHOT: dict[str, Any] = {
    "ok": True,
    "url": _PAGE_URL,
    "title": _TITLE,
    "elements": [
        {
            "index": 0,
            "tag": "input",
            "type": "password",
            "text": "",
            "placeholder": "",
            "href": "",
            "value_len": 0,
            "is_password": True,
        },
        {
            "index": 1,
            "tag": "button",
            "type": "button",
            "text": _CLICK_TEXT,
            "placeholder": "",
            "href": "",
            "value_len": 0,
            "is_password": False,
        },
    ],
    "backend": "extension",
}


class _Session:
    _session_id = "sess-ed066"
    session_id = "sess-ed066"


class _Gate:
    last_denial_note = ""


def _install(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> list[tuple[str, dict[str, Any], float]]:
    monkeypatch.setenv("AGX_SESSIONS_ROOT", str(tmp_path))
    monkeypatch.setattr(url_guard, "_default_resolve", lambda _h: [_PUBLIC_ANSWER])
    calls: list[tuple[str, dict[str, Any], float]] = []

    async def fake_http(
        _session: Any, action: str, payload: Any = None, *, timeout_sec: float
    ) -> str:
        body = dict(payload or {})
        calls.append((action, body, timeout_sec))
        if action == "open":
            return json.dumps(
                {
                    "ok": True,
                    "action": action,
                    "url": body.get("url"),
                    "title": _TITLE,
                    "tab_id": 7,
                    "backend": "extension",
                }
            )
        if action == "snapshot":
            return json.dumps(_SNAPSHOT)
        if action == "extract_text":
            return json.dumps(
                {
                    "ok": True,
                    "action": action,
                    "url": _PAGE_URL,
                    "title": _TITLE,
                    "text": f"{_BODY}\nsecond line",
                    "backend": "extension",
                }
            )
        return json.dumps(
            {
                "ok": True,
                "action": action,
                "url": _PAGE_URL,
                "title": _TITLE,
                "backend": "extension",
            }
        )

    monkeypatch.setattr(agent_tools, "_tool_near_browser_http", fake_http)
    return calls


def _patch_confirm(
    monkeypatch: pytest.MonkeyPatch, verdict: bool
) -> list[tuple[str, dict[str, Any]]]:
    seen: list[tuple[str, dict[str, Any]]] = []

    async def fake_confirm(
        question: str,
        *,
        confirm_gate: Any,
        context: Any = None,
        emit_event: Any = None,
        session: Any = None,
    ) -> bool:
        seen.append((question, dict(context or {})))
        return verdict

    monkeypatch.setattr(agent_tools, "_confirm", fake_confirm)
    return seen


async def test_open_reaches_bridge_and_attaches_profile_id(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_open({"url": _PAGE_URL}, _Session())
    profile_id = json.loads(result)["profile_id"]
    assert profile_id
    assert json.loads(result) == {
        "ok": True,
        "action": "open",
        "url": _PAGE_URL,
        "title": _TITLE,
        "tab_id": 7,
        "backend": "extension",
        "profile_id": profile_id,
    }
    assert calls == [("open", {"url": _PAGE_URL, "profile_id": profile_id}, 30.0)]


async def test_open_missing_url_blocked_before_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_open({}, _Session())
    assert result == "ERROR: near_browser_open requires parameter url"
    assert calls == []


async def test_snapshot_returns_indexed_elements_verbatim(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_snapshot({}, _Session())
    assert json.loads(result) == _SNAPSHOT
    assert json.loads(result)["elements"][1]["text"] == _CLICK_TEXT
    assert calls == [("snapshot", {}, 20.0)]


async def test_extract_text_forwards_query_and_returns_visible_text(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_extract_text(
        {"query": "VISIBLE"}, _Session()
    )
    assert json.loads(result)["text"] == f"{_BODY}\nsecond line"
    assert calls == [("extract_text", {"query": "VISIBLE"}, 20.0)]
    calls.clear()
    await agent_tools._tool_near_browser_extract_text({}, _Session())
    assert calls == [("extract_text", {}, 20.0)]


async def test_click_valid_index_forwards_to_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_click({"index": 1}, _Session())
    assert json.loads(result)["ok"] is True
    assert calls == [("click", {"index": 1}, 20.0)]


async def test_click_missing_or_bool_index_blocked_before_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    for arguments in ({}, {"index": True}, {"index": "x"}):
        result = await agent_tools._tool_near_browser_click(arguments, _Session())
        assert result == "ERROR: near_browser_click requires integer parameter index"
    assert calls == []


async def test_type_password_gate_denied_then_approved(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    denied_seen = _patch_confirm(monkeypatch, False)
    result = await agent_tools._tool_near_browser_type(
        {"index": 0, "text": "secret-long-value"}, _Session(), confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 应用内浏览器密码输入未执行（用户拒绝）"
    assert calls == [("snapshot", {}, 20.0)]
    assert denied_seen == [
        (
            "将在应用内浏览器密码框输入（预览 'sec…'）— 是否继续？",
            {"tool": "near_browser_type", "risk": "computer_use"},
        )
    ]
    calls.clear()
    _patch_confirm(monkeypatch, True)
    result = await agent_tools._tool_near_browser_type(
        {"index": 0, "text": "secret-long-value"}, _Session(), confirm_gate=_Gate()
    )
    assert json.loads(result)["ok"] is True
    assert calls == [
        ("snapshot", {}, 20.0),
        ("type", {"index": 0, "text": "secret-long-value", "submit": False}, 20.0),
    ]


async def test_type_plain_text_skips_confirm_and_stale_index_errors(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    seen = _patch_confirm(monkeypatch, False)
    result = await agent_tools._tool_near_browser_type(
        {"index": 1, "text": "hello"}, _Session(), confirm_gate=_Gate()
    )
    assert json.loads(result)["ok"] is True
    assert seen == []
    assert calls == [
        ("snapshot", {}, 20.0),
        ("type", {"index": 1, "text": "hello", "submit": False}, 20.0),
    ]
    calls.clear()
    result = await agent_tools._tool_near_browser_type(
        {"index": 99, "text": "x"}, _Session(), confirm_gate=_Gate()
    )
    assert result == "ERROR: index not found in latest snapshot; call near_browser_snapshot first"
    assert calls == [("snapshot", {}, 20.0)]


async def test_press_key_missing_and_enter_forwards(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_press_key({}, _Session())
    assert result == "ERROR: near_browser_press_key requires parameter key"
    assert calls == []
    result = await agent_tools._tool_near_browser_press_key({"key": "Enter"}, _Session())
    assert json.loads(result)["ok"] is True
    assert calls == [("press_key", {"key": "Enter"}, 20.0)]
```

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/cli/agent_tools.py` 的 `_tool_near_browser_open`、`_tool_near_browser_snapshot`、`_tool_near_browser_click`、`_tool_near_browser_type`、`_tool_near_browser_press_key`、`_tool_near_browser_extract_text`、`_tool_near_browser_http`，不修改 `desktop/electron/browser-bridge.ts` 与 `extension/src/**` 任何执行端文件。
- 改之前：handler 按参数校验后转发单个桥动作；type 对密码元素多走一层 handler 内确认；非法参数在桥调用前以 `ERROR:` 拒绝。
- 改之后：仍是这样。本条不给 click 加确认门或预查快照，不给读取加新动词，不把 `profile_id` 补路由进桥消息。

## 6. FR / NFR / AC

- **FR-1**：WHEN 会话存在且以假 DNS 答案 `93.184.216.34` 校验 `https://allowed.example/page`，THEN `_tool_near_browser_open` 向桥恰发一次 `open`（payload 为该 URL 与非空 `profile_id`，timeout 30.0），结果 JSON 为桥回包加同一 `profile_id`（含 `action=open`、`title=ED066-TITLE`、`tab_id=7`、`backend=extension`）；WHEN 缺 url，THEN 结果恰为 `ERROR: near_browser_open requires parameter url` 且桥零调用。
  - AC-1.1：`tests/ed066_browser_control.check.py::test_open_reaches_bridge_and_attaches_profile_id` 断言结果全文（`profile_id` 取桥参数回填比对）与单次桥调用参数。
  - AC-1.2：`tests/ed066_browser_control.check.py::test_open_missing_url_blocked_before_bridge` 断言错误全文与空调用表。
- **FR-2**：WHEN 假桥回罐头快照，THEN `_tool_near_browser_snapshot` 结果 JSON 与罐头对象逐字段相等（元素 1 的 text 为 `ED066-CLICK-ME`）且桥恰收到 `("snapshot", {}, 20.0)`；WHEN 以 `{"query": "VISIBLE"}` 调 `_tool_near_browser_extract_text`，THEN 桥收到 `("extract_text", {"query": "VISIBLE"}, 20.0)` 且结果 text 为 `ED066-VISIBLE-TEXT\nsecond line`；WHEN 无 query，THEN payload 为 `{}`。本条只钉转发与回传，命中过滤本身在执行端（在先 ED-066 JS 层与既有桌面测试覆盖）。
  - AC-2.1：`tests/ed066_browser_control.check.py::test_snapshot_returns_indexed_elements_verbatim` 断言结果全文、元素标记与单次调用。
  - AC-2.2：`tests/ed066_browser_control.check.py::test_extract_text_forwards_query_and_returns_visible_text` 断言带 query 与不带 query 两种 payload 及正文标记。
- **FR-3**：WHEN 以 `{"index": 1}` 调 `_tool_near_browser_click`，THEN 桥恰收到 `("click", {"index": 1}, 20.0)` 且结果 `ok` 为真；WHEN 参数为 `{}`、`{"index": true}` 或 `{"index": "x"}`，THEN 结果恰为 `ERROR: near_browser_click requires integer parameter index` 且三者桥零调用。handler 层对 click 不问确认、不预查快照，索引实效由执行端裁决。
  - AC-3.1：`tests/ed066_browser_control.check.py::test_click_valid_index_forwards_to_bridge` 断言 ok 与单次调用参数。
  - AC-3.2：`tests/ed066_browser_control.check.py::test_click_missing_or_bool_index_blocked_before_bridge` 断言三组错误全文与空调用表。
- **FR-4**：WHEN type 的目标元素 `is_password` 为真且假门拒绝，THEN 结果恰为 `CANCELLED: 应用内浏览器密码输入未执行（用户拒绝）`，桥只收到 snapshot 一次，假门收到问题「将在应用内浏览器密码框输入（预览 'sec…'）— 是否继续？」与 context `{"tool": "near_browser_type", "risk": "computer_use"}`；允许时桥追加 `type {"index":0,"text":"secret-long-value","submit":false}`。WHEN 目标为非密码元素，THEN 假门零调用且直接转发 type；WHEN index 不在快照中，THEN 结果恰为 `ERROR: index not found in latest snapshot; call near_browser_snapshot first` 且桥只收到 snapshot。
  - AC-4.1：`tests/ed066_browser_control.check.py::test_type_password_gate_denied_then_approved` 断言取消文案、桥调用序、确认问题与 context、允许后的 type 参数。
  - AC-4.2：`tests/ed066_browser_control.check.py::test_type_plain_text_skips_confirm_and_stale_index_errors` 断言假门零调用、type 参数、陈旧索引错误全文与单次 snapshot。
- **FR-5**：WHEN 缺 key 调 `_tool_near_browser_press_key`，THEN 结果恰为 `ERROR: near_browser_press_key requires parameter key` 且桥零调用；WHEN key 为 `Enter`，THEN 桥恰收到 `("press_key", {"key": "Enter"}, 20.0)` 且结果 `ok` 为真。各表单内确认（扩展端 press_enter_in_form）不在 handler 层，本条不断言。
  - AC-5.1：`tests/ed066_browser_control.check.py::test_press_key_missing_and_enter_forwards` 断言错误全文、空调用表与 Enter 的单次转发。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启桥/Electron/浏览器、不启动 browser-use 子进程、不以假桥回包冒充页面执行通过。
  - AC-NFR1.1：在 03-desktop 根目录执行 `rg -n "pytest.skip|xfail|socket|urllib|create_ma_app|playwright|subprocess" tests/ed066_browser_control.check.py`，退出码为 1。完成判定命令的输出含 `9 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 03-desktop。生产模块、既有浏览器测试、在先 ED-066 合同测试保持不动。
  - AC-NFR2.1：在 03-desktop 执行 `git diff --name-only` 与 `git status --short`，产品改动只有 `tests/ed066_browser_control.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 03-desktop 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest（系统 `python3` 是 3.9.6，不要用它；`asyncio_mode = "auto"` 由仓库 `pyproject.toml` 提供）。不需要网络、模型凭据、Docker、桥进程或真实浏览器。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/ed066_browser_control.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket|urllib|create_ma_app|playwright|subprocess" tests/ed066_browser_control.check.py
```

第一条期望退出码 0，输出含 `9 passed`，不含 `skipped`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed066_browser_control.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 03-desktop 仓库根目录执行。退出码为 0、输出为 9 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「浏览器操控：打开网页、点击、读取内容」可以划掉。收集到的用例不是 9 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码也不改断言。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 03-desktop 的 `tests/ed066_browser_control.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 03-desktop，路径相对该仓库根：

```text
tests/ed066_browser_control.check.py
```

- 不得碰的文件或函数：`agenticx/cli/agent_tools.py` 的 `_tool_near_browser_open`、`_tool_near_browser_snapshot`、`_tool_near_browser_click`、`_tool_near_browser_type`、`_tool_near_browser_press_key`、`_tool_near_browser_extract_text`、`_tool_near_browser_http`、`_tool_near_browser_screenshot`、`_near_browser_index`、`_format_near_browser_result`、`_confirm`、`browser_control_config_enabled`、`merge_near_browser_tools_into`；`agenticx/tools/near_browser/url_guard.py` 的 `validate_public_http_url`、`is_public_ip`、`assert_public_http_urls`；`agenticx/tools/near_browser/profile.py` 的 `get_or_create_browser_profile_id`；`agenticx/cli/browser_bridge_settings.py`；`agenticx/studio/server.py`；`desktop/electron/browser-bridge.ts`、`desktop/electron/nm-socket-server.ts`、`desktop/electron/preload.ts`；`desktop/src/components/work-panel/WorkPanel.tsx`、`browser-agent-actions.ts`、`browser-agent-actions.test.ts`、`browser-agent-actions-contract.test.ts`、`browser-agent-registry.ts`；`desktop/tests/browser-bridge-extension-backend.test.ts`、`desktop/tests/browser-bridge-safety-audit.test.ts`、`desktop/tests/enterprise-deny-distribution.test.ts`；`extension/src/**`；`tests/test_smoke_near_browser_tools.py`；`tests/test_near_browser_url_guard.py`；`tests/test_browser_use_preflight.py`；`tests/ed041_browser_egress.check.py`；`pyproject.toml`；在先计划文件 `.cursor/plans/2026-12-15-ed-066-browser-interaction.plan.md`（收口方式另定，见第 3 节待决定）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
