# ED-016 事件触发任务（外部事件 → 指定分身新会话）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与源码树 `01-runtime` 分支 `feat/ed-runtime`，两边提交都是 `343d98eb79af245f1dc4789dfda9e70bf2afeb85`，2026-12-16。01-runtime 已先在起草会话内 `git merge --ff-only integration/enterprise-delivery` 快进成功（无冲突、无编辑）。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

外部发来一条带共享密钥的 webhook POST（设计指定分身或缺省 Meta），系统先去重、再为指定分身新建一个会话、再以无人值守方式在该会话跑一轮普通对话，回复落回该会话的既有持久化里。不新增事件总线、不动工作流引擎，所有执行面复用自动化调度器已证明的「建会话 → `POST /api/chat` → 排空 SSE」组合。清单原文「事件触发任务」在离线切片通过后仍保持黄色；划线条件见第 4 节（切片加第 7.2 节真实回环一轮留痕）。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）方向：没有主规划条目为 ED-016 冻结事件触发接口，主规划第 8 节只把 016 列为中标后项（主规划第 119 行「中标后 016、023、030、050、067、071、098、099、116、117 不进入当前开发队列」）。起草指令说明用户已在 batch 3B 提前准入全部 9 条中标后项，本条据此起草，但仍不把 ED-016 列为首波阻塞。

复核文件 `../wave0/01-review.md` 已通读且优先于 `../wave0/01.md` 的分类。第 13 行写明：「016 为中标后项，不能列为首波阻塞。」本条据此执行两点：不让 ED-016 阻塞首波任何条目；只补「外部事件 → 新建会话执行 → 结果回写会话」这一条最小入口，不扩通用事件总线。`../wave0/01.md` 第 20 行把 ED-016 记为 C缺失，依据是 `EventDrivenTrigger.start` 仅置监听标志并留「应连接到事件总线或消息队列」注释、`handle_event` 仅内存回调、运行时 `EventType` 仅为出站 SSE 枚举、hooks 桥仅进程内生命周期事件；其下一步验收句是「外部事件发布 → 触发指定分身新会话执行 → 结果回写（现无入口可复验）」。本条的最小组合正是对这句的直接实现：入口就是 Studio 本地一条 webhook 路由。

```mermaid
flowchart LR
  ext["外部系统 POST<br/>/api/event-trigger/webhook"] --> auth{"共享密钥匹配?"}
  auth -->|"未设密钥或不匹配"| deny["403 webhook_disabled"]
  auth -->|"匹配"| valid{"prompt/avatar/event_id 合法?"}
  valid -->|"不合法"| bad["400 prompt_required 等"]
  valid -->|"合法"| dedupe{"event_id 已见?"}
  dedupe -->|"已见"| dup["200 duplicate=true<br/>返回原 session_id"]
  dedupe -->|"未见或无 event_id"| create["manager.create<br/>建会话并绑定分身"]
  create --> bg["后台任务 回环 POST /api/chat<br/>unattended_run=true"]
  bg --> persist["回复落回该会话持久化"]
  create --> ok["200 session_id"]
```

诚实结论先写在这里，全文按此收口：**不需要新事件总线**。`workflow_engine` 的事件触发器连底层 `TriggerService.trigger_workflow` 都只是打日志，是工作流子系统的空桩，与 Studio 会话面无关，本条不接它；Studio 侧已有四件可直接组合的现成机器——changeplane webhook 的「环境变量密钥 + 头比对 + 未设密钥恒 403」入站形态、自动化调度器的「回环建会话加发 chat 排空」执行形态、chat 入口的 `client_turn_id` 二次去重、以及 `IdempotencyStore` 的 `set_if_absent` 去重原语。本条只新增一条路由模块把四者串起来，外加在 Studio 装配处两处锚点改动。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `EventDrivenTrigger` 是空桩：`start` 仅置 `listening=True` 并打日志，第 464 行注释写明「这里应该连接到事件总线或消息队列」未实现；`handle_event` 仅当 `listening` 且已 `set_service` 时 `asyncio.create_task(service.trigger_workflow(...))`，无鉴权、无去重、无结果回写 | `agenticx/core/workflow_engine.py` 类 `EventDrivenTrigger` 方法 `start`、`handle_event` | 444 至 477 |
| 该桩的底层同样是空的：`TriggerService.trigger_workflow` 只有一行日志，注释写明「这里应该调用 WorkflowEngine 来执行工作流」；`BaseTrigger` 仅保存 `workflow_name/service` 并要求子类实现 `start/stop` | 同上，类 `TriggerService` 方法 `trigger_workflow`；类 `BaseTrigger` | 348 至 350、353 至 370 |
| 既有事件触发器测试只钉了标志位：`test_start_stop_listening` 断言 `start/stop` 后 `listening` 真假；`test_handle_event` 把 `trigger_workflow` 换成 `AsyncMock` 回调后只断言 `trigger.listening is True`，不断言回调参数、无订阅断言 | `tests/test_m7_workflow_engine.py` 类 `TestEventDrivenTrigger` | 358 至 390 |
| 运行时 `EventType` 是出站 SSE 事件名枚举（`tool_call`、`final`、`error`、`subagent_started` 等），没有入站事件类型、没有订阅接口 | `agenticx/runtime/events.py` 类 `EventType`、数据类 `RuntimeEvent` | 35 至 67、70 至 99 |
| hooks 桥只覆盖进程内生命周期：`LegacyEventBridgeHook` 把 `on_agent_start/before_tool_call/after_tool_call/on_agent_end` 转成旧全局钩子总线的 `agent start/stop`、`tool before_call/after_call` 事件 | `agenticx/runtime/hooks/legacy_event_bridge_hook.py` 类 `LegacyEventBridgeHook` | 8 至 83 |
| 历史遗留 webhook 路由只挂在非 Studio 的旧服务上：`register_webhook_routes` 注册 `/hooks/wake` 与 `/hooks/agent`，令牌取 `Authorization: Bearer`、`x-agenticx-token` 头或 body `token` 字段并用普通不等比较；缺省处理器仅发钩子总线 `command wake/agent` 事件，不建会话；其挂载点在 `AgenticXServer`，不在 Studio 的 `create_studio_app` | `agenticx/server/webhook.py` 函数 `_extract_token`、`register_webhook_routes`；`agenticx/server/server.py` 挂载段 | webhook.py 20 至 88；server.py 338 至 365 |
| Studio 内已有一条同形态入站 webhook 可作鉴权模板：密钥来自环境变量 `AGENTICX_CHANGEPLANE_WEBHOOK_SECRET`，呈现值取 `X-AgenticX-Webhook-Secret` 头或 `Authorization: Bearer`，用 `hmac.compare_digest` 比对且长度不等直接失败；未设密钥或不匹配恒返回 403 `webhook_disabled`，非法 JSON 或非对象 body 返回 400 `invalid_body`；该路由在 `create_studio_app` 内以 `mount_changeplane_routes(app)` 挂载 | `agenticx/studio/changeplane_routes.py` 函数 `_webhook_secret`、`_presented_secret`、`_secrets_match`、路由 `changeplane_webhook`、`mount_changeplane_routes`；`agenticx/studio/server.py` 挂载行 | changeplane_routes.py 20 至 70；server.py 2148 至 2149 |
| 上述模板的既有测试用裸 `FastAPI()` 加 `TestClient`：未设密钥时 POST 得 403 且 `reason=webhook_disabled`；设密钥后错密钥 403、对密钥 200 | `tests/test_smoke_changeplane.py` 函数 `test_webhook_http_disabled_without_secret`、`test_webhook_http_accepts_matching_secret` | 278 至 317 |
| 旧服务 webhook 的既有测试同样用裸应用加假处理器：无令牌 401、`Bearer` 对令牌的 `/hooks/agent` 200 且处理器收到 body、缺 `message` 时 400；证明「路由加注入处理器」的测试缝隙已存在，本条沿用同一缝隙 | `tests/test_smoke_openclaw_hooks_system.py` 函数 `test_webhook_routes_auth_and_execution` | 130 至 167 |
| IM 网关是另一独立应用的入站面，不在 Studio 内：`/webhook/feishu`、`/webhook/wecom`、`/webhook/dingtalk`、`/webhook/slack`、`/webhook/telegram`、`/webhook/qqbot` 各自解析后 `asyncio.create_task(router.route(msg, adapter))` 并立即回执；Slack 适配器把 `client_msg_id`（缺失时回落 `ts`）规范成 `message_id` | `agenticx/gateway/app.py` 各 `webhook_*` 路由；`agenticx/gateway/adapters/slack.py` 消息规范化行 | app.py 211 至 334；slack.py 77 |
| Studio 建会话面的最小子集：路由先以 `avatar_id` 查注册表取缺省 provider/model 与工作区，再 `manager.create(provider, model)`、`apply_session_workspace_dir`（带分身工作区或缺省）、`apply_avatar_binding(avatar_id, avatar_name)`，最后写 `session_name` 并返回 `session_id/avatar_id/session_name/created_at` | `agenticx/studio/server.py` 路由 `create_session`；`agenticx/studio/session_manager.py` 方法 `create`、`apply_session_workspace_dir`、`apply_avatar_binding` | server.py 7537 至 7626；session_manager.py 775 至 796、4330 至 4362、4377 至 4392 |
| 分身注册表按 id 读配置：`get_avatar(avatar_id)` 直接以该 id 拼路径读 YAML 配置并返回含 `name/default_provider/default_model/workspace_dir` 的对象，查不到返回 `None`；因此外部传入的 `avatar_id` 必须先做字符白名单校验，禁止 `:` 前缀名与路径穿越 | `agenticx/avatar/registry.py` 类 `AvatarRegistry` 方法 `_config_path`、`get_avatar` | 160 至 171、288 至 289 |
| 自动化执行的证明形态就是本条执行的形态：文件头自述执行面复用与 Desktop 相同的 HTTP 面，即 `POST /api/sessions`（`avatar_id=automation:<task_id>`）后 `POST /api/chat` 并排空 SSE；`_run_task_http` 先建会话并回写任务的 `sessionId`，再以 `mode="interactive"` 发 prompt；`_drain_chat` 以 `done` 为成功、`error` 取文本为失败、30 分钟默认超时 | `agenticx/studio/automation_scheduler.py` 文件头说明、方法 `_run_task_http`、`_drain_chat`、函数 `_resolve_chat_timeout_ms` | 17 至 19、241 至 329、383 至 390 |
| 回环客户端的既有构造：以同步传输时对 localhost 绕代理，回环地址由环境变量 `AGX_SERVE_PORT` 拼 `http://127.0.0.1:<port>`，如设桌面令牌则加 `x-agx-desktop-token` 头；本条的后台跑轮次照抄此构造，不自创地址发现 | 同上方法 `_http_client`；`agenticx/studio/server.py` 服务端调度器启动段 | automation_scheduler.py 208 至 220；server.py 2007 至 2017 |
| 自动化会话隔离靠 `automation:` 前缀在服务端多处分支：当前会话 `avatar_id` 以 `automation:` 开头即判自动化会话；每轮 `turn_is_unattended` 取 `unattended_run` 或自动化会话为真并传入确认门与澄清门；自动化会话的有效工具集剔除 `schedule_task/list_scheduled_tasks/cancel_scheduled_task/delegate_to_avatar/wb_bridge_*/work_item_upsert`；系统提示只在「是分身会话且是自动化会话」时换成自动化执行器提示，任务 id 由前缀后段切出并拼 `~/.agenticx/crontask/<task_id>` | `agenticx/studio/server.py` 变量 `is_automation_session`、`turn_is_unattended`、工具过滤段、提示选择段；函数 `_build_automation_runner_system_prompt` | server.py 1694 至 1760、3980、4111、4963、5045 至 5058、5195 至 5200 |
| 无人值守不依赖前缀：`ChatRequest.unattended_run` 字段的既有注释写明该轮由自动/被监督执行驱动、无人回答受保护确认；为真即令 `turn_is_unattended` 为真，第二条聊天路径同样以 `payload.unattended_run` 并入无人值守判定并传给确认门、澄清门与运行时。普通分身会话只要带此标志即可走无人值守门控，无需借 `automation:` 前缀（但工具剔除不随之而来，见第 10 节开放决定） | `agenticx/studio/protocols.py` 类 `ChatRequest` 字段 `unattended_run`、`client_turn_id`；`agenticx/studio/server.py` 两处无人值守判定 | protocols.py 50 至 62；server.py 4111、4581、4926、6085 至 6107 |
| chat 入口自带一层去重：`_ctid` 取请求 `client_turn_id`，对该会话维护有界最近集合（`deque(maxlen=64)`）并以输入摘要加 `admit_client_turn` 判定；重复 POST 直接回 `done` 加 `{"duplicate": true, "turn_id": ...}` 不再落第二条用户轮次 | `agenticx/studio/server.py` `chat` 入口去重段 | 3901 至 3940 |
| 去重原语现成：同步内存 `IdempotencyStore.set_if_absent` 返回「是否首次写入」、默认 TTL 300 秒、上限 10000 条；Redis 版以 `SET NX EX` 原子占位、连不上时回落内存版；统一助手 `_store_get/_store_set_if_absent/_store_delete/_store_set` 同时处理同步与异步两种存储 | `agenticx/server/resilience.py` 类 `IdempotencyStore`、`RedisIdempotencyStore`、函数 `get_idempotency_store` 与四助手 | 26 至 75、79 至 135、170 至 217 |
| Studio 全局门卫决定新路由必须进豁免集：`_desktop_auth_guard` 中间件对未在 `_AUTH_EXEMPT_PATHS`（现仅 `/api/health`、`/api/ready`）内的路径，在已设 `AGX_DESKTOP_TOKEN` 时要求 `x-agx-desktop-token` 并以 `secrets.compare_digest` 比对，不符回 401；路由内 `_check_token` 是同一判定的路由级副本。本条路由只有自有密钥、外部调用方不应持有桌面令牌，故须把新路径加入豁免集，并由路由自己的恒定时间比对与「未设密钥恒 403」兜底 | `agenticx/studio/server.py` 变量 `_AUTH_EXEMPT_PATHS`、中间件 `_desktop_auth_guard`、函数 `_check_token`、路由注册簇 | 2150、2170 至 2180、2411 至 2444 |
| 注册簇的既有形态是函数内注入 `manager` 加 `check_token` 后逐个注册子路由（`register_steer_routes`、`register_voice_endpoints` 等）；`manager`、`avatar_registry`、`desktop_token` 均在该簇之前定义。本条照此在簇内加一行注入式注册 | 同上注册簇；`register_steer_routes` 签名 | server.py 2191 至 2198、2419 至 2444；steer_routes.py 63 至 71 |
| ED-015 离线证据已证明自动化组合可测：`ServerAutomationScheduler` 以 `httpx.MockTransport` 假传输驱动真实 `_run_task_http`，断言建会话请求体为 `avatar_id=automation:<task_id>`、chat 请求体仅 `session_id/user_input/mode=interactive` 三键、SSE `done` 后落盘 `success`。本条测试沿用同一假传输缝隙，只把断言对象换成新模块 | `tests/ed015_periodic_tasks.check.py` 假传输构造与首条用例 | 87 至 187 |

起草时在 01-runtime 的一次性进程内做过四组进程内探针（脚本只活在该进程，没有改仓库文件、没有联网、没有调用模型）：

1. 现有 `EventDrivenTrigger`：`start()` 前 `listening=False`，`start()` 后为 `True`；给它 `set_service` 一个假服务后 `handle_event({"event_id": "e1", "prompt": "hello"})` 确实回调了假服务的 `trigger_workflow("wf1", {...})`。即内存回调本身能通，但它绑的是工作流名、回的是日志桩、没有任何订阅或鉴权面。
2. 历史遗留 webhook（裸应用加假处理器）：无令牌 POST `/hooks/agent` 得 401；`Authorization: Bearer tok` 得 200 且处理器收到 body；缺 `message` 得 400。与 `test_smoke_openclaw_hooks_system.py` 的既有断言一致。
3. changeplane 入站 webhook（裸应用）：删掉密钥环境变量时 POST 得 403 `{"ok": false, "reason": "webhook_disabled", "items": []}`；设密钥后错密钥仍是同一 403。证明「未设恒关、错键恒关」照抄即可。
4. 去重原语与自动化组合：`IdempotencyStore.set_if_absent("ed016:e1", "sess-1")` 首次 `True`、二次 `False`、`get` 仍为 `sess-1`；用 `httpx.MockTransport` 驱动真实 `ServerAutomationScheduler._run_task_http`（任务 `{"id": "ev1", "prompt": "ED016-PROBE-PROMPT", "name": "probe"}`）得 `ok=True`、空错误、会话 `sess-ev-1`，记录到的两条请求依次是 `/api/sessions` 体 `{"avatar_id": "automation:ev1", "name": "probe"}` 与 `/api/chat` 体 `{"session_id": "sess-ev-1", "user_input": "ED016-PROBE-PROMPT", "mode": "interactive"}`。

结论：最小组合在既有机器上成立，不需要新总线。本条只新增一个 Studio 路由模块（鉴权、校验、去重、建会话编排、回环跑轮、排空）加 Studio 装配处两处锚点改动；`workflow_engine`、`runtime/events.py`、hooks 桥、IM 网关全部保持不动。

## 3. In scope / Out of scope

### In scope

- 在 01-runtime 新增 `agenticx/studio/event_trigger_routes.py`：一条 `POST /api/event-trigger/webhook` 路由（共享密钥鉴权，未设密钥恒 403）、纯函数 `build_event_prompt`、依赖注入的分发器 `EventTriggerDispatcher`（去重、建会话、后台跑轮）、生产接线助手 `make_manager_create_session` 与 `make_loopback_run_turn`（见 5.1）。
- 在 `agenticx/studio/server.py` 只动两处锚点：把新路径加入 `_AUTH_EXEMPT_PATHS`，在路由注册簇内加一行注入式注册。两处都只加行、不重排既有块（见 5.2）。
- 在 01-runtime 新增离线合成测试 `tests/ed016_event_trigger.check.py`：裸应用路由鉴权、直接分发器的 prompt 形状与后台跑轮、重复 `event_id` 去重、非法入参拒绝、回环跑轮的无头 chat 请求形状、假 manager 的建会话绑定，以及全应用门卫豁免但路由恒关的断言（见 5.3）。
- 交付记录把离线通过和清单划线分开写：离线命令通过只更新 `offline_pin`；`sheet` 保持 `yellow`，真实回环留痕保持 `blocked`，直到第 7.2 节那一轮真实调用留痕完成后才可划线（见第 4 节）。

### Out of scope

- 通用发布订阅总线、Redis 订阅、新事件类型注册表。`workflow_engine.EventDrivenTrigger` 与 `TriggerService.trigger_workflow` 的空桩保持原样，本条不把 webhook 接进工作流引擎。
- 云端或企业侧 webhook 接收面、IM 网关任何改动。`agenticx/gateway/app.py` 与各适配器、`agenticx/server/webhook.py` 的旧服务路由都不在本条。
- 回放与跨重启保证。去重以进程内存储为缺省（TTL 300 秒）、聊天层 `client_turn_id` 只对同一新会话防同轮重复；重启后重发同一 `event_id` 不保证去重，属已知限制（见第 10 节）。
- 出站回执。webhook 只回 `session_id` 供调用方自查该会话结果；不向调用方配置的回调地址回 POST 结果，不把回复推回 IM 渠道。
- 桌面 UI、设置面板、桌面令牌以外的分发配置。是否允许触发、密钥如何下发、哪个分身可被触发，都不做图形界面；分发器不持有任何订阅者名单，能持密钥并指名分身者即可触发。
- 工具层强制隔离。事件会话用真实分身 id 加 `unattended_run=true`，不借 `automation:` 前缀的工具剔除；`schedule_task` 家族在分身会话仍在工具集内（`delegate_to_avatar` 已在分身会话被剔除），事件 prompt 明示禁止建任务，强制剔除留待开放决定（见第 10 节）。
- 订阅登记、触发器增删改查、历史触发记录落盘展示、每触发器独立密钥或独立模型覆盖。首版只有一个全局环境变量密钥、一个路径、prompt 由调用方给出。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条实现 C-01 的记账口径，并新增一组 Studio 本地接口字面量（主规划没有为事件触发冻结接口，本节即其冻结处；实施时不得改名）。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-016`。`plan` 为 `2026-12-16-ed-016-event-trigger`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「事件触发任务」，不是离线命令本身。离线命令退出 0 且输出为 9 通过且无跳过时，`reason` 第一段记 `offline_pin=passed`，但后两段必须仍是 `target_capture=blocked;sheet=yellow`、`status` 仍为 `blocked`。第 7.2 节的真实回环一轮（真实令牌、真实模型、真实落盘会话）留痕完成后，才允许把 `target_capture` 与 `sheet` 改为完成态并把 `status` 写 `passed`；那一轮不需要目标机，因为本条能力面就是本机 Studio。解释器、pytest 或收集失败同样是 `blocked`/`offline_pin=blocked`。断言不符是 `failed`/`offline_pin=failed`，并按第 5 节停工条件处理。

清单项不能只由离线测试划掉，原因与 ED-015、ED-038 同口径：

1. 主规划第 3.2 节禁止以替身冒充实测。本条离线测试用假建会话、假跑轮与内存传输复现同一组合，没有真实模型轮次与真实回环 HTTP。
2. 本条是新生产代码而非纯钉死：离线测试证的是编排与请求形状，真实 `agx serve` 下的装配、门卫豁免、后台回环与模型轮次仍需第 7.2 节留痕。
3. `01-review.md` 第 1 行口径要求复核结论优先，`01.md` 的线索不等于验收。

本条冻结的接口字面量（新造同义名以本节为唯一出处）：

- 路径：`POST /api/event-trigger/webhook`
- 密钥环境变量：`AGENTICX_EVENT_TRIGGER_WEBHOOK_SECRET`。呈现头沿用 changeplane 的 `X-AgenticX-Webhook-Secret`，或 `Authorization: Bearer <密钥>`。
- 请求体字段：`prompt`（必填，非空字符串，最长 20000 字）、`avatar_id`（可选，缺省空即 Meta；非空须匹配 `[A-Za-z0-9][A-Za-z0-9_-]{0,127}`，即拒绝 `automation:`/`group:` 前缀名与任何路径字符）、`event_id`（可选，缺省不去重，最长 200 字）、其余字段原样进 prompt 的载荷段（排序 JSON、截断 8000 字）。
- 成功响应（200）：`{"ok": true, "duplicate": false, "session_id": "<新会话 id>", "event_id": "<回显或空>"}`
- 重复响应（200）：`{"ok": true, "duplicate": true, "session_id": "<占位时先前会话 id，未完成占位写为空>", "event_id": "<回显>"}`
- 鉴权失败（403）：`{"ok": false, "reason": "webhook_disabled"}`（未设密钥与密钥不匹配共用此形状，与 changeplane 的失败码同名）。
- 请求体非法（400）：`{"ok": false, "reason": "invalid_body"}`（非 JSON 或非对象）、`prompt_required`、`prompt_too_long`、`avatar_id_invalid`、`event_id_invalid`、`avatar_not_found`（命名了不存在的分身）。
- 分发异常（500）：`{"ok": false, "reason": "dispatch_failed"}`，仅在建会话抛出非校验异常时出现。
- 建会话请求 id：`avatar_id` 为真实分身 id 或空；会话 `name` 为 `event:<event_id>`，无 `event_id` 时为 `event:trigger`。
- 轮次 prompt 首行：`[event-trigger] event_id=<event_id 或 -> avatar_id=<avatar_id 或 meta>`，次行为调用方 `prompt` 原文，其后可选载荷段。聊天层 `client_turn_id` 为 `event:<event_id>`（无 `event_id` 时不传该键），去重键为 `ed016:<event_id>`。
- 回环 chat 请求体四基键：`session_id`、`user_input`（即上述 prompt）、`mode=interactive`、`unattended_run=true`，另有 `client_turn_id` 时加第五键。
- 本条沿用的既有字面量：`webhook_disabled`、头名 `X-AgenticX-Webhook-Secret`、`automation:` 前缀（仅作禁止示例出现）、拒绝理由 `avatar_not_found` 不与既有同名冲突（路由层新码，见本节）。

## 5. 改动清单

### 5.1 新增 Studio 事件触发路由模块

- 位置：在 01-runtime 仓库根新建 `agenticx/studio/event_trigger_routes.py`。模块头说明写明「无事件总线、复用四件既有机器」与四条编排，写 `Author: Damon Li`。导入全部放在文件顶部（含 `httpx`、`_resolve_chat_timeout_ms` 与 resilience 四助手），禁止函数内导入。
- 改之前：Studio 内只有 changeplane 一条自有密钥入站 webhook，且其载荷处理与会话无关；没有任何「外部事件 → 新建指定分身会话 → 无人值守轮次」入口。
- 改之后：写入下面这个文件。它只做编排，建会话与跑轮均为注入缝隙，真实接线在 5.2 的装配行完成；离线测试注入假缝隙即可全覆盖。

```python
#!/usr/bin/env python3
"""Studio-local event trigger: authenticated webhook -> new session turn.

No event bus is introduced. The composition reuses existing machinery:
shared-secret auth (changeplane_routes shape), session creation
(manager.create + workspace + avatar binding, as in POST /api/sessions),
a loopback POST /api/chat drained like the automation scheduler, and the
idempotency store for duplicate deliveries. The turn runs unattended and
its result persists in the created session through the normal chat path.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import re
from typing import Any, Awaitable, Callable

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from agenticx.server.resilience import (
    _store_delete,
    _store_get,
    _store_set,
    _store_set_if_absent,
    get_idempotency_store,
)
from agenticx.studio.automation_scheduler import _resolve_chat_timeout_ms

logger = logging.getLogger(__name__)

SECRET_ENV = "AGENTICX_EVENT_TRIGGER_WEBHOOK_SECRET"
ROUTE_PATH = "/api/event-trigger/webhook"
_DEDUPE_PREFIX = "ed016:"
_PENDING = "__PENDING__"
_MAX_PROMPT_CHARS = 20000
_MAX_EVENT_ID_CHARS = 200
_AVATAR_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}\Z")

CreateSession = Callable[[dict[str, Any]], str]
RunTurn = Callable[[str, str, str], Awaitable[None]]


def build_event_prompt(body: dict[str, Any]) -> str:
    event_id = str(body.get("event_id") or "").strip()
    avatar_id = str(body.get("avatar_id") or "").strip()
    prompt = str(body.get("prompt") or "").strip()
    extra = {
        key: value
        for key, value in body.items()
        if key not in ("prompt", "event_id", "avatar_id")
    }
    lines = [
        f"[event-trigger] event_id={event_id or '-'} avatar_id={avatar_id or 'meta'}",
        prompt,
    ]
    if extra:
        lines.append("--- event payload ---")
        lines.append(
            json.dumps(extra, ensure_ascii=False, sort_keys=True)[:8000]
        )
    return "\n".join(lines)


class EventTriggerDispatcher:
    """Dedupe -> create session -> background turn. Seams injected for tests."""

    def __init__(
        self,
        *,
        create_session: CreateSession,
        run_turn: RunTurn,
        idem_store: Any = None,
    ) -> None:
        self._create_session = create_session
        self._run_turn = run_turn
        self._idem = idem_store
        self._tasks: set[asyncio.Task[None]] = set()

    def _store(self) -> Any:
        if self._idem is None:
            self._idem = get_idempotency_store()
        return self._idem

    async def dispatch(self, body: dict[str, Any]) -> dict[str, Any]:
        prompt_text = str(body.get("prompt") or "").strip()
        if not prompt_text:
            raise ValueError("prompt_required")
        if len(prompt_text) > _MAX_PROMPT_CHARS:
            raise ValueError("prompt_too_long")
        event_id = str(body.get("event_id") or "").strip()
        if len(event_id) > _MAX_EVENT_ID_CHARS:
            raise ValueError("event_id_invalid")
        avatar_id = str(body.get("avatar_id") or "").strip()
        if avatar_id and not _AVATAR_ID_RE.match(avatar_id):
            raise ValueError("avatar_id_invalid")
        prompt = build_event_prompt(body)
        key = f"{_DEDUPE_PREFIX}{event_id}" if event_id else ""
        claimed = False
        if key:
            if not await _store_set_if_absent(self._store(), key, _PENDING):
                prior = await _store_get(self._store(), key)
                session_id = (
                    prior
                    if isinstance(prior, str) and prior != _PENDING
                    else ""
                )
                return {
                    "ok": True,
                    "duplicate": True,
                    "session_id": session_id,
                    "event_id": event_id,
                }
            claimed = True
        try:
            session_id = self._create_session(
                {
                    "avatar_id": avatar_id,
                    "name": f"event:{event_id}" if event_id else "event:trigger",
                    "prompt": prompt,
                }
            )
        except Exception:
            if claimed:
                await _store_delete(self._store(), key)
            raise
        if key:
            await _store_set(self._store(), key, session_id)
        client_turn_id = f"event:{event_id}" if event_id else ""
        task = asyncio.create_task(
            self._run_turn(session_id, prompt, client_turn_id)
        )
        self._tasks.add(task)

        def _done(done: asyncio.Task[None], sid: str = session_id) -> None:
            self._tasks.discard(done)
            if not done.cancelled() and done.exception() is not None:
                logger.warning(
                    "event trigger turn failed session=%s error=%s",
                    sid,
                    done.exception(),
                )

        task.add_done_callback(_done)
        return {
            "ok": True,
            "duplicate": False,
            "session_id": session_id,
            "event_id": event_id,
        }


def make_manager_create_session(manager: Any, avatar_registry: Any) -> CreateSession:
    """Mirror POST /api/sessions' binding subset without mode/inherit handling."""

    def create_session(payload: dict[str, Any]) -> str:
        avatar_id = str(payload.get("avatar_id") or "").strip() or None
        avatar_cfg = avatar_registry.get_avatar(avatar_id) if avatar_id else None
        if avatar_id and avatar_cfg is None:
            raise ValueError("avatar_not_found")
        provider = (
            avatar_cfg.default_provider
            if avatar_cfg and avatar_cfg.default_provider
            else None
        )
        model = (
            avatar_cfg.default_model
            if avatar_cfg and avatar_cfg.default_model
            else None
        )
        managed = manager.create(provider=provider, model=model)
        if avatar_cfg and avatar_cfg.workspace_dir:
            manager.apply_session_workspace_dir(
                managed, avatar_workspace_dir=avatar_cfg.workspace_dir
            )
        else:
            manager.apply_session_workspace_dir(managed)
        manager.apply_avatar_binding(
            managed,
            avatar_id=avatar_id,
            avatar_name=avatar_cfg.name if avatar_cfg else None,
        )
        managed.session_name = str(payload.get("name") or "").strip() or None
        return managed.session_id

    return create_session


def make_loopback_run_turn(
    *,
    transport: Any = None,
    serve_port: str | None = None,
    desktop_token: str | None = None,
) -> RunTurn:
    """POST /api/chat on loopback and drain SSE, mirroring _drain_chat."""

    async def run_turn(
        session_id: str, prompt: str, client_turn_id: str = ""
    ) -> None:
        port = (
            serve_port
            if serve_port is not None
            else os.environ.get("AGX_SERVE_PORT", "")
        ).strip()
        if not port:
            raise RuntimeError("serve_port_unavailable")
        token = (
            desktop_token
            if desktop_token is not None
            else os.environ.get("AGX_DESKTOP_TOKEN", "")
        ).strip()
        headers = {"Content-Type": "application/json"}
        if token:
            headers["x-agx-desktop-token"] = token
        body: dict[str, Any] = {
            "session_id": session_id,
            "user_input": prompt,
            "mode": "interactive",
            "unattended_run": True,
        }
        if client_turn_id:
            body["client_turn_id"] = client_turn_id[:200]
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}",
            headers=headers,
            transport=transport or httpx.AsyncHTTPTransport(),
            timeout=httpx.Timeout(None, connect=10.0),
        ) as client:
            error_text = ""
            saw_done = False

            async def _drain() -> None:
                nonlocal error_text, saw_done
                async with client.stream(
                    "POST", "/api/chat", json=body
                ) as resp:
                    if resp.status_code != 200:
                        raw = (
                            await resp.aread()
                        ).decode("utf-8", "replace")[:240]
                        error_text = f"HTTP {resp.status_code}: {raw}"
                        return
                    async for line in resp.aiter_lines():
                        line = line.strip()
                        if not line.startswith("data:"):
                            continue
                        try:
                            payload = json.loads(line[5:].strip())
                        except Exception:
                            continue
                        ptype = str(payload.get("type") or "")
                        if ptype == "error":
                            data = payload.get("data") or {}
                            error_text = str(
                                data.get("text")
                                or data.get("error")
                                or "执行失败"
                            )
                        elif ptype == "done":
                            saw_done = True
                            return

            await asyncio.wait_for(
                _drain(), timeout=_resolve_chat_timeout_ms() / 1000
            )
            if error_text:
                raise RuntimeError(error_text[:500])
            if not saw_done:
                raise RuntimeError("stream_not_done")

    return run_turn


def _presented_secret(request: Request) -> str:
    header = str(request.headers.get("X-AgenticX-Webhook-Secret") or "").strip()
    if header:
        return header
    auth = str(request.headers.get("Authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return ""


def _secrets_match(expected: str, presented: str) -> bool:
    if not expected or not presented:
        return False
    if len(expected) != len(presented):
        return False
    return hmac.compare_digest(expected, presented)


def register_event_trigger_routes(
    app: FastAPI,
    *,
    dispatcher: EventTriggerDispatcher,
    secret_env: str = SECRET_ENV,
) -> None:
    """Register POST /api/event-trigger/webhook. Fail closed without a secret."""

    @app.post(ROUTE_PATH)
    async def event_trigger_webhook(request: Request) -> JSONResponse:
        secret = str(os.environ.get(secret_env) or "").strip()
        if not secret or not _secrets_match(secret, _presented_secret(request)):
            return JSONResponse(
                {"ok": False, "reason": "webhook_disabled"}, status_code=403
            )
        try:
            body: Any = await request.json()
        except Exception:
            return JSONResponse(
                {"ok": False, "reason": "invalid_body"}, status_code=400
            )
        if not isinstance(body, dict):
            return JSONResponse(
                {"ok": False, "reason": "invalid_body"}, status_code=400
            )
        try:
            result = await dispatcher.dispatch(body)
        except ValueError as exc:
            return JSONResponse(
                {"ok": False, "reason": str(exc)}, status_code=400
            )
        except Exception:
            logger.exception("event trigger dispatch failed")
            return JSONResponse(
                {"ok": False, "reason": "dispatch_failed"}, status_code=500
            )
        return JSONResponse(
            {
                "ok": True,
                "duplicate": bool(result.get("duplicate")),
                "session_id": str(result.get("session_id") or ""),
                "event_id": str(result.get("event_id") or ""),
            }
        )
```

实施注意点：`_store_set_if_absent` 传入的字符串哨兵在 Redis 版存储里会被 JSON 编码、在内存版里原样保存，重复响应里对哨兵的处理已在代码内写明不要改；占位成功后建会话抛错必须删键放行重试，占位删键已有代码不要删；后台任务异常只记日志不回滚响应，会话与已发出的轮次以落盘为准。`RunTurn` 的三参签名在测试假实现中是三参，生产回环实现第三参带缺省值，两边可互换。

### 5.2 Studio 装配两处锚点

- 位置：只改 `agenticx/studio/server.py` 两处，均为加行，不整段替换相邻块（`create_studio_app` 顶部导入区与冷启动面按仓库护栏不得整块替换）。
- 改之前：`_AUTH_EXEMPT_PATHS` 只有健康与就绪两条路径；路由注册簇注册 steer/voice/memory 图等子路由，但没有事件触发路由。changeplane 路由虽在第 2148 至 2149 行挂载，仍须穿过同一全局门卫。
- 改之后：

第一处，第 2150 行变量定义改为在同一集合字面量内多一条路径，并紧邻加一行注释说明「本路径由路由自有密钥恒定时间比对兜底，未设密钥恒 403」：

```python
    # /api/event-trigger/webhook 由路由自有密钥兜底（未设密钥恒 403），不走桌面令牌。
    _AUTH_EXEMPT_PATHS = {"/api/health", "/api/ready", "/api/event-trigger/webhook"}
```

第二处，在路由注册簇的 `register_steer_routes(app, manager=manager, check_token=_check_token)` 一行之后紧邻插入下列三行导入加一行注册（`manager`、`avatar_registry`、`desktop_token` 均已在该簇之前定义；回环跑轮在真正发轮时才读环境变量端口与桌面令牌）：

```python
    from agenticx.studio.event_trigger_routes import (
        EventTriggerDispatcher,
        make_loopback_run_turn,
        make_manager_create_session,
        register_event_trigger_routes,
    )
    register_event_trigger_routes(
        app,
        dispatcher=EventTriggerDispatcher(
            create_session=make_manager_create_session(manager, avatar_registry),
            run_turn=make_loopback_run_turn(),
        ),
    )
```

改后为什么这样改：豁免只针对这一条路径且路由恒关兜底，不削弱其余 Studio 面；注册放在既有注簇内与 steer 等路由同形态；分发器只在装配处组装一次。`server.py` 改动后必须按仓库护栏跑冷启动冒烟（见第 7.2 节），不得只跑离线测试就宣称完成。

### 5.3 新增离线合成测试

- 位置：只在 01-runtime 仓库根新建 `tests/ed016_event_trigger.check.py`。文件名不是 `test_*.py`，默认套件不会收它；显式路径加 `--import-mode=importlib` 才收集。07-integration 不新增这个测试文件。文件头模块说明写明组合缝隙，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。`test_smoke_changeplane.py` 只钉 changeplane 的密钥门，`ed015_periodic_tasks.check.py` 只钉自动化组合，没有一处用例把 webhook 鉴权、新分发器与无人值守回环形状串在一起。
- 改之后：写入下面这个文件。期望值全部是独立字面量。路由用例走裸 `FastAPI()` 加 `TestClient` 并注入假建会话与假跑轮；分发器直测在同一事件循环内排空后台任务；回环跑轮以 `httpx.MockTransport` 替换传输缝隙（该缝隙由 `make_loopback_run_turn(transport=...)` 参数提供，生产缺省为真实异步传输）；门卫用例调用真实 `create_studio_app()`，只验「无自有密钥时回 403 而非门卫 401、且普通会话面仍被门卫拦」。

```python
#!/usr/bin/env python3
"""ED-016: webhook -> dedupe -> new avatar session -> unattended turn.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.server.resilience import IdempotencyStore
from agenticx.studio.event_trigger_routes import (
    ROUTE_PATH,
    SECRET_ENV,
    EventTriggerDispatcher,
    build_event_prompt,
    make_loopback_run_turn,
    make_manager_create_session,
    register_event_trigger_routes,
)

_BODY: dict[str, Any] = {
    "event_id": "evt-1",
    "avatar_id": "avatar-1",
    "prompt": "ED016-EVENT-PROMPT",
    "source": "probe",
    "seq": 7,
}
_BUILT = (
    "[event-trigger] event_id=evt-1 avatar_id=avatar-1\n"
    "ED016-EVENT-PROMPT\n"
    "--- event payload ---\n"
    '{"seq": 7, "source": "probe"}'
)
_DONE = b'data: {"type":"done","data":{}}\n\n'


class _FakeCreate:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.n = 0

    def __call__(self, payload: dict[str, Any]) -> str:
        self.calls.append(dict(payload))
        self.n += 1
        return f"sess-ev-{self.n}"


class _FakeRun:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str]] = []

    async def __call__(
        self, session_id: str, prompt: str, client_turn_id: str = ""
    ) -> None:
        self.calls.append((session_id, prompt, client_turn_id))


def _dispatcher(create: _FakeCreate, run: _FakeRun) -> EventTriggerDispatcher:
    return EventTriggerDispatcher(
        create_session=create,
        run_turn=run,  # type: ignore[arg-type]
        idem_store=IdempotencyStore(ttl_seconds=60),
    )


def _bare_client(
    monkeypatch: pytest.MonkeyPatch,
    dispatcher: EventTriggerDispatcher,
    secret: str | None,
) -> TestClient:
    if secret is None:
        monkeypatch.delenv(SECRET_ENV, raising=False)
    else:
        monkeypatch.setenv(SECRET_ENV, secret)
    app = FastAPI()
    register_event_trigger_routes(app, dispatcher=dispatcher)
    return TestClient(app)


def _wait_until(predicate: Any) -> None:
    for _ in range(200):
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition never met")


def test_build_event_prompt_defaults_meta() -> None:
    assert build_event_prompt({"prompt": "ED016-META"}) == (
        "[event-trigger] event_id=- avatar_id=meta\nED016-META"
    )


def test_webhook_disabled_without_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    create, run = _FakeCreate(), _FakeRun()
    client = _bare_client(monkeypatch, _dispatcher(create, run), None)
    resp = client.post(ROUTE_PATH, json=_BODY)
    assert resp.status_code == 403
    assert resp.json() == {"ok": False, "reason": "webhook_disabled"}
    assert create.calls == []
    assert run.calls == []


def test_webhook_bad_secret_rejected_good_secret_accepted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    create, run = _FakeCreate(), _FakeRun()
    client = _bare_client(monkeypatch, _dispatcher(create, run), "ev-secret")
    bad = client.post(
        ROUTE_PATH, json=_BODY, headers={"X-AgenticX-Webhook-Secret": "nope"}
    )
    assert bad.status_code == 403
    assert bad.json() == {"ok": False, "reason": "webhook_disabled"}
    assert create.calls == []

    ok = client.post(
        ROUTE_PATH,
        json=_BODY,
        headers={"X-AgenticX-Webhook-Secret": "ev-secret"},
    )
    assert ok.status_code == 200
    assert ok.json() == {
        "ok": True,
        "duplicate": False,
        "session_id": "sess-ev-1",
        "event_id": "evt-1",
    }
    assert create.calls == [
        {"avatar_id": "avatar-1", "name": "event:evt-1", "prompt": _BUILT}
    ]
    _wait_until(lambda: run.calls)
    assert run.calls == [("sess-ev-1", _BUILT, "event:evt-1")]


async def test_dispatch_builds_prompt_and_runs_turn() -> None:
    create, run = _FakeCreate(), _FakeRun()
    dispatcher = _dispatcher(create, run)
    result = await dispatcher.dispatch(dict(_BODY))
    assert result == {
        "ok": True,
        "duplicate": False,
        "session_id": "sess-ev-1",
        "event_id": "evt-1",
    }
    await asyncio.gather(*list(dispatcher._tasks))
    assert create.calls == [
        {"avatar_id": "avatar-1", "name": "event:evt-1", "prompt": _BUILT}
    ]
    assert run.calls == [("sess-ev-1", _BUILT, "event:evt-1")]


async def test_duplicate_event_id_dedupes() -> None:
    create, run = _FakeCreate(), _FakeRun()
    dispatcher = _dispatcher(create, run)
    first = await dispatcher.dispatch(dict(_BODY))
    second = await dispatcher.dispatch(dict(_BODY))
    await asyncio.gather(*list(dispatcher._tasks))
    assert first["session_id"] == "sess-ev-1"
    assert second == {
        "ok": True,
        "duplicate": True,
        "session_id": "sess-ev-1",
        "event_id": "evt-1",
    }
    assert create.n == 1
    assert len(run.calls) == 1


async def test_dispatch_rejects_missing_prompt_and_prefixed_avatar() -> None:
    dispatcher = _dispatcher(_FakeCreate(), _FakeRun())
    with pytest.raises(ValueError, match="prompt_required"):
        await dispatcher.dispatch({"avatar_id": "avatar-1"})
    with pytest.raises(ValueError, match="avatar_id_invalid"):
        await dispatcher.dispatch(
            {"prompt": "p", "avatar_id": "automation:forge"}
        )
    with pytest.raises(ValueError, match="avatar_id_invalid"):
        await dispatcher.dispatch({"prompt": "p", "avatar_id": "../escape"})


async def test_loopback_run_turn_posts_unattended_chat() -> None:
    seen: list[tuple[str, Any, str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(
            (
                request.url.path,
                json.loads(request.content.decode("utf-8")),
                request.headers.get("x-agx-desktop-token"),
            )
        )
        return httpx.Response(
            200,
            content=_DONE,
            headers={"content-type": "text/event-stream"},
        )

    run_turn = make_loopback_run_turn(
        transport=httpx.MockTransport(handler),
        serve_port="9999",
        desktop_token="dtok",
    )
    await run_turn("sess-ev-9", "PROMPT", "event:evt-9")
    assert seen == [
        (
            "/api/chat",
            {
                "session_id": "sess-ev-9",
                "user_input": "PROMPT",
                "mode": "interactive",
                "unattended_run": True,
                "client_turn_id": "event:evt-9",
            },
            "dtok",
        )
    ]


class _FakeCfg:
    default_provider = "prov-x"
    default_model = "model-x"
    workspace_dir = "/tmp/ws-x"
    name = "Avatar X"


class _FakeManaged:
    session_id = "sess-fake-1"
    session_name: str | None = None


class _FakeManager:
    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.managed = _FakeManaged()

    def create(self, provider: Any = None, model: Any = None) -> _FakeManaged:
        self.calls.append(("create", provider, model))
        return self.managed

    def apply_session_workspace_dir(
        self, managed: _FakeManaged, avatar_workspace_dir: Any = None
    ) -> None:
        self.calls.append(("workspace", avatar_workspace_dir))

    def apply_avatar_binding(
        self,
        managed: _FakeManaged,
        avatar_id: Any = None,
        avatar_name: Any = None,
    ) -> None:
        self.calls.append(("bind", avatar_id, avatar_name))


class _FakeRegistry:
    def get_avatar(self, avatar_id: str) -> Any:
        return _FakeCfg() if avatar_id == "avatar-1" else None


def test_manager_create_session_binds_designated_avatar() -> None:
    manager = _FakeManager()
    create_session = make_manager_create_session(manager, _FakeRegistry())
    sid = create_session(
        {"avatar_id": "avatar-1", "name": "event:evt-1", "prompt": _BUILT}
    )
    assert sid == "sess-fake-1"
    assert manager.calls == [
        ("create", "prov-x", "model-x"),
        ("workspace", "/tmp/ws-x"),
        ("bind", "avatar-1", "Avatar X"),
    ]
    assert manager.managed.session_name == "event:evt-1"
    with pytest.raises(ValueError, match="avatar_not_found"):
        create_session({"avatar_id": "ghost-1", "name": "event:x", "prompt": "p"})


def test_studio_guard_exempts_event_path_but_route_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from agenticx.studio.server import create_studio_app

    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "dtok")
    monkeypatch.setenv("AGX_SERVE_BIND", "127.0.0.1")
    monkeypatch.delenv(SECRET_ENV, raising=False)
    client = TestClient(create_studio_app())
    resp = client.post(
        ROUTE_PATH, json={"prompt": "x"}, headers={"Host": "127.0.0.1"}
    )
    assert resp.status_code == 403
    assert resp.json()["reason"] == "webhook_disabled"
    guarded = client.get("/api/sessions", headers={"Host": "127.0.0.1"})
    assert guarded.status_code == 401
```

实施注意点：门卫用例不进入 `with TestClient(...)` 上下文（不启动生命周期），只证明中间件放行与路由恒关；`create_studio_app()` 在该用例内调用是为了让门卫读取当时环境变量，测试文件顶部不要预建应用。分发器直测用 `dispatcher._tasks` 快照排空后台任务，正对应代码中任务集的既有字段名，改字段名时须同改测试。回环用例的期望头取小写名 `x-agx-desktop-token`，与 `httpx` 请求头规范化一致。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/studio/changeplane_routes.py`、`agenticx/studio/automation_scheduler.py`、`agenticx/server/resilience.py`、`agenticx/studio/session_manager.py`、`agenticx/avatar/registry.py` 或 `agenticx/core/workflow_engine.py`。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

### 5.4 不改的生产路径

- 位置：不修改 `agenticx/core/workflow_engine.py` 的 `EventDrivenTrigger` 与 `TriggerService`，不修改 `agenticx/runtime/events.py` 的 `EventType`，不修改 hooks 桥，不修改 IM 网关与旧服务 webhook。
- 改之前：事件触发面在工作流子系统是空桩，在 Studio 会话面没有入口。
- 改之后：仍是这样。本条不把工作流触发器接活，不新增事件类型，不把路由挂到网关应用上；事件只经 Studio 本地一条路由进入会话面。

## 6. FR / NFR / AC

- **FR-1**：WHEN 未设 `AGENTICX_EVENT_TRIGGER_WEBHOOK_SECRET`，THEN 对 `POST /api/event-trigger/webhook` 的任意请求恒回 403 `{"ok": false, "reason": "webhook_disabled"}` 且不建会话、不跑轮；WHEN 已设密钥但呈现密钥不匹配，THEN 结果同一；WHEN 呈现值经 `X-AgenticX-Webhook-Secret` 头匹配，THEN 进入校验与分发。
  - AC-1.1：`tests/ed016_event_trigger.check.py::test_webhook_disabled_without_secret` 删密钥后断言 403 字面响应且假建会话与假跑轮均无调用。
  - AC-1.2：`tests/ed016_event_trigger.check.py::test_webhook_bad_secret_rejected_good_secret_accepted` 断言错密钥 403 字面响应、对密钥 200 且响应体为 `ok/duplicate=false/session_id=sess-ev-1/event_id=evt-1`。
- **FR-2**：WHEN 对分发器传入含 `event_id=evt-1`、`avatar_id=avatar-1`、`prompt=ED016-EVENT-PROMPT` 与额外字段 `source=probe`、`seq=7` 的 body，THEN 建会话调用恰一次且载荷为 `avatar_id=avatar-1`、`name=event:evt-1`、prompt 等于首行 `[event-trigger] event_id=evt-1 avatar_id=avatar-1` 加 prompt 原文加载荷段 `{"seq": 7, "source": "probe"}` 的全文；后台跑轮恰一次且三参为该会话 id、同一全文、`event:evt-1`；分发结果为 `ok=true`、`duplicate=false`、同一会话 id。
  - AC-2.1：`tests/ed016_event_trigger.check.py::test_dispatch_builds_prompt_and_runs_turn` 断言上述建会话载荷、跑轮三参俱为字面量。
  - AC-2.2：`tests/ed016_event_trigger.check.py::test_build_event_prompt_defaults_meta` 断言无 `event_id/avatar_id` 时首行写 `event_id=- avatar_id=meta` 且不加载荷段。
- **FR-3**：WHEN 同一分发器对同一 `event_id` 第二次分发，THEN 返回 `duplicate=true` 并带第一轮同一 `session_id`，建会话次数保持 1、跑轮次数保持 1。
  - AC-3.1：`tests/ed016_event_trigger.check.py::test_duplicate_event_id_dedupes` 以注入的 `IdempotencyStore` 断言第二次响应字面量与两处调用计数。
- **FR-4**：WHEN body 缺 `prompt`，THEN 分发抛 `prompt_required`；WHEN `avatar_id` 为 `automation:forge` 或 `../escape`，THEN 抛 `avatar_id_invalid`。两者在路由层均成为 400 加同名 `reason`。
  - AC-4.1：`tests/ed016_event_trigger.check.py::test_dispatch_rejects_missing_prompt_and_prefixed_avatar` 断言三条抛错的字面消息。
- **FR-5**：WHEN 回环跑轮以注入传输被调用且参数为会话 `sess-ev-9`、prompt `PROMPT`、轮次键 `event:evt-9`、端口 `9999`、桌面令牌 `dtok`，THEN 只发出一条 `POST /api/chat`，其体恰为 `session_id=sess-ev-9`、`user_input=PROMPT`、`mode=interactive`、`unattended_run=true`、`client_turn_id=event:evt-9` 五键，头 `x-agx-desktop-token` 为 `dtok`；SSE 首帧为 `done` 时协程正常返回。
  - AC-5.1：`tests/ed016_event_trigger.check.py::test_loopback_run_turn_posts_unattended_chat` 以内存传输记录并断言路径、体全文与头字面量。
- **FR-6**：WHEN 生产建会话助手以假注册表（`avatar-1` 有缺省 provider/model/工作区/名字）与假 manager 被调用，THEN 调用顺序为以缺省 provider/model 建会话、带分身工作区设目录、绑定 id 与名字，写会话名为 `event:evt-1` 并返回其 id；WHEN 注册表查不到该 id，THEN 抛 `avatar_not_found` 且不建会话。
  - AC-6.1：`tests/ed016_event_trigger.check.py::test_manager_create_session_binds_designated_avatar` 断言调用序列字面量、`session_name` 与未知分身抛错。
- **FR-7**：WHEN 全应用已设桌面令牌且绑定回环、未设事件密钥，THEN 对新路径无任何令牌 POST 得路由层 403 `webhook_disabled`（不是门卫 401），且对普通 `/api/sessions` 无令牌 GET 仍得 401。
  - AC-7.1：`tests/ed016_event_trigger.check.py::test_studio_guard_exempts_event_path_but_route_fails_closed` 以真实 `create_studio_app()` 断言上述两个状态码与失败码。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启动真实服务、不调用真实模型；假传输只经 `make_loopback_run_turn(transport=...)` 缝隙注入，假建会话与假跑轮只经分发器构造注入。
  - AC-NFR1.1：在 01-runtime 根目录执行 `rg -n "pytest\\.skip|xfail|socket|urllib" tests/ed016_event_trigger.check.py`，退出码为 1。完成判定命令输出含 `9 passed` 且不含 `skipped`。
- **NFR-2**：差异只允许出现在第 9 节三条路径（新模块、`server.py` 两锚点、新测试文件），且只加在 01-runtime。既有 webhook、调度器、工作流与网关文件保持不动，无依赖清单变更。
  - AC-NFR2.1：在 01-runtime 执行 `git diff --name-only` 与 `git status --short`，产品改动只有第 9 节三条，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 01-runtime 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest。不需要网络、模型凭据、Docker 或桌面端。不要在 07-integration 里创建新模块或测试文件。

```bash
python3.12 -m pytest tests/ed016_event_trigger.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest\.skip|xfail|socket|urllib" tests/ed016_event_trigger.check.py
python3.12 -m pytest tests/test_studio_auth_guard.py tests/test_smoke_changeplane.py -q --no-cov -p no:cacheprovider --import-mode=importlib
```

第一条期望退出码 0，输出含 `9 passed`，不含 `skipped`。第二条期望退出码 1。第三条是门卫与同形态 webhook 的既有回归，期望退出码 0；它只作回归参照，不替代第一条。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed016_event_trigger.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：退出码为 0、输出为 9 通过且无跳过，表示离线切片成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。收集到的用例不是 9 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按第 5 节停工条件处理，不为变绿改本条范围外代码。验收人运行的就是这一条命令。

### 7.2 冷启动冒烟与真实回环留痕（划线前必做，不计入完成判定）

因本条改动了 `agenticx/studio/server.py`，按仓库护栏在 01-runtime 根目录另做两步，都不属于离线完成判定：

1. 冷启动冒烟：以临时端口启动本机服务（如 `agx serve --host 127.0.0.1 --port <temp_port>`），确认进程持续健康且 `/api/session`、`/api/avatars`、`/api/sessions` 三条核心路由返回 HTTP 200 后再停。
2. 真实回环一轮：在同一服务上设 `AGENTICX_EVENT_TRIGGER_WEBHOOK_SECRET`，以 `X-AgenticX-Webhook-Secret` 头 POST 一条含真实分身 id、`event_id` 与一句真实任务 prompt 的事件，取响应 `session_id` 后查该会话消息记录，须见以 `[event-trigger]` 开头的用户轮次与随后落盘的助手回复。这一轮的命令与响应是 `target_capture` 由 blocked 转完成态及清单划线的唯一证据，离线测试的 9 通过不能替代它。

## 8. 回滚方式

冒烟未设密钥即停用：删掉 `AGENTICX_EVENT_TRIGGER_WEBHOOK_SECRET` 后新路由恒回 403，不需要回滚提交即可关闭入口（已建会话与已跑轮次不受影响，如同普通会话）。代码级回退：删 `agenticx/studio/event_trigger_routes.py` 与 `tests/ed016_event_trigger.check.py`，并还原 `server.py` 第 2150 行集合与注册簇四行即回到实施前。本条无配置键新增、无数据迁移、无持久化格式变更；去重状态只在进程内存（或既有 Redis 后端），回退不产生孤儿数据，事件已建的会话按普通历史会话保留。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 01-runtime，路径相对该仓库根：

```text
agenticx/studio/event_trigger_routes.py
agenticx/studio/server.py
tests/ed016_event_trigger.check.py
```

- 不得碰的文件或函数：`agenticx/core/workflow_engine.py` 的 `EventDrivenTrigger`、`TriggerService`、`ScheduledTrigger`；`agenticx/runtime/events.py` 的 `EventType`；`agenticx/runtime/hooks/legacy_event_bridge_hook.py`；`agenticx/gateway/app.py` 与 `agenticx/gateway/adapters/*.py`；`agenticx/server/webhook.py` 与 `agenticx/server/resilience.py`；`agenticx/studio/changeplane_routes.py`；`agenticx/studio/automation_scheduler.py` 的 `_should_run`、`tick`、`_run_task_http`、`_drain_chat`、`_resolve_chat_timeout_ms`（只读复用，不改）；`agenticx/studio/session_manager.py` 的 `create`、`apply_session_workspace_dir`、`apply_avatar_binding`；`agenticx/avatar/registry.py` 的 `get_avatar`；`agenticx/studio/server.py` 中除第 2150 行集合与注册簇新增四行以外的任何段落（含 `_desktop_auth_guard` 本体、`_check_token`、`chat` 入口、自动化工具过滤与提示分支）；`tests/test_smoke_changeplane.py`；`tests/test_studio_auth_guard.py`；`tests/ed015_periodic_tasks.check.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 开放决定（实施前需人确认，不在本条内拍板）

- 鉴权模型：本条推荐自有环境变量密钥加头比对（照抄 changeplane）并把新路径加入门卫豁免集，理由是外部调用方不应持有可通吃整个 Studio 的桌面令牌。备选是直接要求桌面令牌（同意图调用方、零豁免改动），代价是令牌泄露面放大到全部会话接口。HMAC body 签名、每触发器独立密钥与密钥轮换均不在首版；选定前不得把新路径加入豁免集半途上线。
- 会话命名与分身形态：本条推荐真实分身 id 的普通新会话（`unattended_run=true` 取门控，完整分身人格提示，`name=event:<event_id>`）。备选一是借 `automation:<id>` 前缀白得无人值守与工具剔除，代价是执行器提示不是分身人格、会话在自动化分区且任务根落在 crontask；备选二是新设 `event:` 前缀，代价是服务端四处前缀分支都要扩到它（判定、工具过滤、提示选择、第二条聊天路径）。三选一须在实施前定版；本条代码按推荐项写，改选备选须先改本节、契约与测试字面量再动手。
- 工具强制隔离：真实分身会话只被剔除 `delegate_to_avatar`；`schedule_task` 家族与 `wb_bridge_*` 在事件轮仍可被模型调用，首版只靠 prompt 明示禁止。若要求硬隔离，须在第 5.2 节工具过滤段加事件会话条件，属本条范围外的 `server.py` 第三锚点，需单独确认后才可扩围。
- 去重口径：本条按调用方自带 `event_id` 才去重（TTL 缺省 300 秒、进程内存缺省、连 Redis 时跨副本），缺 `event_id` 则每次新建。是否改成必填 `event_id`、是否把 TTL 做成配置、是否落盘去重键以扛重启，都需人确认；本条不承诺重放保证，调用方重试风暴的幂等只在同进程窗口内成立，聊天层 `client_turn_id` 只兜同一新会话的同轮重复。
- 响应语义：本条在建会话后立即回 200 并把跑轮放后台，HTTP 响应不是终态、没有回调。是否改成同步等 `done` 再回（会占用 webhook 调用方连接并撞其超时）、或加可选回调地址，均需人确认；首版调用方按返回的 `session_id` 自行轮询会话即可。
- 载荷字段名：本条用 `prompt`（与自动化任务对象同名），不收旧服务的 `text/message` 别名。需要兼容某个既定发送方（其字段固定为 `text` 或 `message`）时先改本节与测试，再加别名，不在实现里静默双收。
- 回环端口不可用时的行为：库内或测试上下文里没有 `AGX_SERVE_PORT` 时，后台跑轮以 `serve_port_unavailable` 记日志而会话已建。是否要在分发时先判端口可用再建会话、或在无端口环境改走进程内直调，属部署形态决定；本条按自动化调度器同一回环形态写，嵌入式宿主另开条目。
- `Suggested-Impl-Model` 待用户指定：本条为新模块加两锚点加一条测试文件，实施模型由用户定，不在起草时编造。

## 决策记录（ED-016，协调方 2026-12-16 确认）

- 鉴权：自有环境变量共享密钥 + 豁免路径（changeplane 形态），未设密钥恒 403。
- 去重：调用方自带 event_id 才去重（既有 IdempotencyStore，进程内 TTL），不承诺重启回放。
- 会话形态：真实分身普通新会话，name=event:<event_id>，unattended_run=true；不借 automation: 前缀，不接 EventDrivenTrigger 桩。
