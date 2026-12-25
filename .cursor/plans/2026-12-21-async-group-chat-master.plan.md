# async-group-chat-master

Planned-with: Gemini Neon
Suggested-Impl-Model: 本文件是主规划，不直接实施
Plan-Kind: master

**文档类型：** 主规划。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。子规划按第 9 节的要求单独成文，先放 `pending/`，校验通过后再移到规划根目录实施。

**依据：** 线上复现会话 `6cf540d2-8898-41e0-84ed-acac3c2105c7`（2026-12-21，磁盘落盘 `messages.json`、`events.jsonl`、`tool_call_observations.json`）及仓库源码核对基线 `ba68a8050`。

---

## 1. 判断：做不做

### 1.1 已经有的（不得重做）

| 能力 | 已落地位置（路径 + 符号） | 依据 |
| --- | --- | --- |
| 群聊路由与智能分配 | `agenticx/runtime/group_router.py` `GroupChatRouter`、`_run_intelligent_turn`、`GroupChatContext` | 既有微信式群聊与项目 1:N 群聊 |
| 会话事件总线与重连端点 | `agenticx/studio/session_manager.py` `SessionEventHub`、`ensure_event_hub`；`agenticx/studio/server.py` `group_event_hub` | 既有 live-reattach 底座 |
| 前端群聊折叠活动卡与流式气泡 | `desktop/src/components/ChatPane.tsx` `groupExpertActivities`、`GroupExpertActivityCard`、`groupStreamText` | 既有前台群聊展示组件 |
| 群级事项与项目跨群上下文 | `agenticx/runtime/work_items.py`；`agenticx/team/project_context.py` `build_project_context_block` | `ba68a8050` |

### 1.2 仍然缺的

| 编号 | 差距 | 证据（路径、符号、行号或复现方式） | 用户能感知的后果 |
| --- | --- | --- | --- |
| G-01 | Live-Reattach 丢弃全部群聊过程事件 | `desktop/src/components/ChatPane.tsx:8483-8495` `reattachLiveStream` 仅处理 `group_reply`/`group_skipped`，注释跳过 `group_typing`/`group_progress`/`group_token` | 会话进入「后台运行中」后长达数分钟没有任何思考/工具/流式 UI，误以为卡死 |
| G-02 | 链式 `@` 占用单条 SSE 串行死锁整轮对话 | `agenticx/studio/server.py:4727-4814` `_produce_group_events` 与 `group_router.py:3616` `run_group_turn` 在一次请求内串行跑完所有被 `@` 专家才发 `done` 与释放 `running` 态；会话 `6cf540d2` 第 3 轮耗时 5+ 分钟仍无 `done` | 组长回答完毕后群聊仍被后续接力锁死，用户误以为已结束却无法继续对话 |
| G-03 | 群聊不支持中途插话，用户消息被锁死在本地排队 | `desktop/src/components/ChatPane.tsx:11215-11292` `trySteerFollowUp` 查不到群聊 `active_turn_id` 退回 `tryEnqueueFollowUp`，必须等整条链 `done` 才发送 | 用户想追问「啥情况呢」或改方向时被迫排队数分钟发不出去 |
| G-04 | 缺乏成员级独立并发与定向停止控制 | `agenticx/studio/session_manager.py:867` `set_execution_state` 仅会话级单锁；停止按钮只能一刀切中断整个群聊 | 多位专家无法按职责并发推进，无法单独叫停某个卡住的成员 |

### 1.3 结论

做。分三波推进：
- **W1（立即止血 · 透明化）**：前后台共用一套群聊 SSE 消费状态机，补齐重连流对 `group_typing` / `group_progress` / `group_token` / `group_blocked` 的实时渲染与首帧活跃状态快照，彻底消灭「后台运行中一片空白」。
- **W2（核心架构 · 异步并发调度）**：引入 `GroupSessionDispatcher`，把链式 `@` 从单条阻塞式 SSE 改为按成员异步并发/限流执行，解除长链死锁，并支持按 `agent_id` 定向停止与最大接力深度保护。
- **W3（非阻塞群聊交互 · 随时插话）**：解除群聊输入排队锁，支持用户在任意成员运行期间立即发送新消息入群（持久落盘 + 事件广播 + 指向空闲成员时立即拉起、指向正忙成员时注入 steer），前端增加成员级定向停止与清晰状态条。

## 2. 参照：借什么、不借什么

| 参照来源（调研证据编号） | 借鉴 | 不借鉴 |
| --- | --- | --- |
| 实时多智能体群聊交互范式（用户 2026-12-21 反馈） | 人类随时插话永不锁输入框；每位成员思考/工具/流式全透明；组长派活后多成员异步并发执行并向群时间线汇报 | 不抛弃 Near 既有的微信式群聊气泡、折叠进度卡、群级事项验收与项目 1:N 归属 |

## 3. 北极星与非目标

### 3.1 一句话

> 在群聊里，人类随时可以发消息、改方向、点名任何成员；每个正在干活的专家无论前台还是重连后都实时透明可见，彼此异步并发推进、互不阻塞输入框。

### 3.2 非目标（全计划有效，不得顺手做）

- 不重写单智能体（Meta-Agent / 单分身）的 `AgentRuntime` 主循环与 steer 协议。
- 不替换 `GroupChatContext` 的 `messages.json` 持久化格式，保持存量历史会话 100% 可读。
- 不引入外部消息中间件（Redis / Kafka / Celery），全部在 Studio 进程内基于 `asyncio` 与 `SessionEventHub` 实现。
- 不自动扩大企业协作房间权限，本规划只覆盖 Near 本地 Studio 群聊（`avatar_id = "group:<id>"`）。

## 4. 分层职责

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| `SessionEventHub` | 持久化有序事件流、维护当前群聊各活跃成员的最新状态快照（`active_members`）、支持多订阅者实时推送与断点续传 | 不做路由判断，不直接调用 LLM |
| `GroupSessionDispatcher`（新增） | 管理单个群会话内多成员异步协程、并发上限（默认 3）、同 `avatar_id` 串行互斥、链式 `@` 深度限制（上限 2）、成员级取消信号与中途插话入队 | 不负责前端渲染，不改写角色人设 |
| `GroupChatRouter` | 目标选择、单成员执行（`_run_one_target`）、提及解析、事项/项目上下文注入 | 不再在一个长循环里无限串行持有整个群会话的 HTTP SSE |
| Desktop `ChatPane` | 通过统一的群聊事件消费器驱动 `GroupExpertActivityCard` 与 `groupStreamText`；群聊模式下永不把人类发言锁在长时间本地队列；支持单成员停止 | 不在前端伪造专家状态，不绕过后端持久化 |

## 5. 冻结契约

子规划只能实现这些契约，不能改写。字段名、文件名、事件名、状态名、错误码都以本节为准。确实要改，先改这里，并在第 10 节记下原因。

### C-01 群聊事件前后台同构与重连快照

- 抽出纯函数/共享分发模块 `desktop/src/utils/group-sse-handler.ts`（或同类纯逻辑层），前台 SSE 与 `reattachLiveStream` **必须调用同一套事件处理函数**，统一消费：`group_typing`、`group_progress`、`group_token`、`group_blocked`、`group_clarification`、`group_jev_pending`、`group_jev_decision`、`group_reply`、`group_skipped`、`group_user_message`。
- `SessionEventHub` 为群会话维护 `active_group_members: dict[str, dict]`（记录 `agent_id`, `avatar_name`, `avatar_url`, `phase`, `tool_name`, `tool_detail`, `updated_at`）；新订阅者重连时（`GET /api/sessions/{session_id}/stream` 或 `reattach`），若存在活跃成员且无对应历史事件，先推送 `group_progress` / `group_typing` 状态快照帧，确保用户切回窗格 0 延迟看到谁在干活。
- 归属差距：G-01。回滚开关：无，纯 Bug 修复与状态机统一，靠回退提交。

### C-02 群聊异步调度器（`GroupSessionDispatcher`）

- 新增 `agenticx/runtime/group_dispatcher.py`：`GroupSessionDispatcher` 按 `session_id` 托管在 `ManagedSession` 上，管理该群所有运行中的成员任务（`dict[str, MemberTask]`）。
- **并发与防死循环不变量**：
  - 同一群会话最多同时运行 `max_concurrent_members = 3` 个不同成员（环境变量 `AGX_GROUP_MAX_CONCURRENT` 可调，默认 3）。
  - 同一个 `avatar_id` 同一时刻最多 1 个执行中的任务；对该成员的新派活进入该成员的短队列或作为最新上下文合并。
  - 链式 `@` 接力深度 `chain_depth` 上限为 `2`（用户直发为 0，组长首次 `@` 为 1，被 `@` 成员再 `@` 一次为 2；深度达到上限后仅落盘文本，不再自动拉起新执行）。
- **HTTP 请求解耦**：`POST /api/chat` 收到群聊消息并完成用户消息落盘后，将首轮目标提交给 `GroupSessionDispatcher` 并订阅 `SessionEventHub`；当**本轮直达目标**完成或断开时释放前台绑定，由后台派生的链式专家任务继续经 `SessionEventHub` 实时推送进度与结果，全部活跃成员归零后才将 `execution_state` 置为 `"idle"`。
- 归属差距：G-02、G-04。回滚开关：环境变量 `AGX_GROUP_ASYNC_DISPATCH`（默认 `1`，置 `0` 立即回退原 `run_group_turn` 同步链式路径）。

### C-03 非阻塞群聊输入与随时插话

- 当 `avatar_id` 以 `"group:"` 开头且 `AGX_GROUP_ASYNC_DISPATCH=1` 时，`POST /api/chat` 允许在 `execution_state == "running"` 期间接收新的用户消息（不返回 409 冲突）：
  1. 立即通过 `GroupChatContext.append_user` + `incremental_persist` 落盘，并经 `SessionEventHub` 发布 `group_user_message` 事件（字段 `{content, sender_id, sender_name, client_msg_id, timestamp}`，前端按 `client_msg_id` 去重）。
  2. 若消息显式 `@` 了当前空闲的成员，立即并发拉起该成员；若 `@` 了当前正忙的成员或未 `@`（指向项目助理），将该新消息记入待处理上下文/steer，在当前工具轮次边界注入或紧接当前回复响应。
- 前端 `ChatPane` 在群聊模式下：当后台已有专家在跑时，发送按钮仍允许直接发出消息（不再强制锁进本地 `queuedMessages` 等待 5 分钟）；顶部/底部状态栏区分「某成员运行中」与「输入框就绪」。
- 归属差距：G-03。回滚开关：同 `AGX_GROUP_ASYNC_DISPATCH`。

### C-04 成员级定向停止接口

- 扩展现有停止接口 `POST /api/sessions/{session_id}/stop`（或 `/api/chat/stop`）接受可选参数 `agent_id?: string`：
  - 不传 `agent_id`：停止该群全部活跃成员并清空待接力队列（保持原有行为）。
  - 传入 `agent_id`：仅取消该成员的 `should_stop` 信号与协程，发布 `group_progress`（`tool_phase: "stopped"`）清理该成员活动卡，其余正在运行的成员不受影响。
- 前端 `GroupExpertActivityCard` 增加单成员「停止」小按钮，调用定向停止。
- 归属差距：G-04。回滚开关：无，向后兼容原停止接口。

## 6. 关键数据流

```mermaid
flowchart LR
  User["用户发消息（随时可发）"] --> ChatAPI["POST /api/chat"]
  ChatAPI --> Persist["立即落盘 messages.json + 发 group_user_message"]
  Persist --> Dispatcher["GroupSessionDispatcher（每群独立调度）"]
  Dispatcher -->|"并发上限 3 / 同成员互斥"| M1["Near（项目助理）"]
  Dispatcher -->|"chain_depth <= 2"| M2["专家 A（如游承峰）"]
  Dispatcher -->|"chain_depth <= 2"| M3["专家 B（如程基岩）"]
  M1 --> Hub["SessionEventHub（含活跃成员状态快照）"]
  M2 --> Hub
  M3 --> Hub
  Hub -->|"前台 SSE / 重连 Reattach 共用处理"| UI["ChatPane：实时折叠进度卡 + 流式气泡 + 单成员停止"]
```

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 多成员并发写 `messages.json` 导致覆盖或丢消息 | `GroupChatContext` 写入与 `incremental_persist` 统一加每会话异步锁，落盘采用原子写 |
| 专家之间互相 `@` 造成无限对话烧 Token | `chain_depth <= 2` 硬上限 + 同轮已响应去重 + 群级并发上限 3 + 随时可一键停止单成员或全群 |
| 前端前台 SSE 与重连 Reattach 同时消费导致重复气泡 | 按 `event seq` 单调游标与 `client_msg_id` / `group_reply` 落盘合并去重，前台与重连互斥持流 |
| 修改 `server.py` 破坏冷启动 | 仅精确增改目标行；每次改动后必跑 `agx serve` 冷启动冒烟 gate（`/api/session`、`/api/avatars`、`/api/sessions` 均 200） |

## 8. 子规划清单

推荐实施模型按「够用且最省」档位预填，开工前需经用户确认。

| 子规划 | 文件名（先放 `pending/`） | 内容 | 差距 | 波次 | 依赖 | 规划模型 | 推荐实施模型（待用户确认） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S-01 | `2026-12-21-agc-01-reattach-visibility.plan.md` | 前后台群聊 SSE 消费统一 + `SessionEventHub` 群成员活跃快照 | G-01 | W1 | 无 | Gemini Neon | Muse Ember 1.1（前后端中低风险接线，性价比最高） |
| S-02 | `2026-12-21-agc-02-group-dispatcher.plan.md` | `GroupSessionDispatcher` 并发/限流/深度上限 + 成员级定向停止后端 | G-02、G-04 | W2 | S-01 | Gemini Neon | 强推理档或 Muse Ember 1.1（并发状态机，需严格单测） |
| S-03 | `2026-12-21-agc-03-nonblocking-input-ui.plan.md` | 群聊非阻塞随时插话 + 前端单成员停止按钮与状态栏收口 | G-03、G-04 | W3 | S-02 | Gemini Neon | Muse Ember 1.1（前端状态与交互改造） |

**合入顺序：** W1 → W2 → W3 顺序合入；W1 即可立即解决用户截图中的「后台运行中完全看不到进展」痛点。

**起草节奏：** 待用户确认模型与验收人后，先起草并实施 W1 子规划，合入验收后再按落地接口起草 W2。

### 验收门

| 波次 | 进入下一波的条件 | 验证人 |
| --- | --- | --- |
| W1 | 群聊重连 vitest + `SessionEventHub` 快照 pytest 全绿 + `agx serve` 冷启动冒烟通过 | Gemini Neon / script |
| W2 | 并发上限、同成员互斥、链式深度保护、`agent_id` 定向停止 pytest 全绿 + `AGX_GROUP_ASYNC_DISPATCH=0` 回退测试通过 | Gemini Neon / script |
| W3 | 群聊运行中直接发消息立即入群（不锁排队）端到端测试 + 单成员停止前端测试全绿 + 实机群聊回归验证 | Gemini Neon / human |

## 9. 子规划必须包含的内容

1. 标题，随后四行：`Planned-with`、`Suggested-Impl-Model`、`Plan-Kind: sub`、`Parent-Plan: 2026-12-21-async-group-chat-master`。
2. Goal：一句话。
3. 根因与证据：对应的 G-编号，实际读过的文件路径、符号、行号。
4. In scope / Out of scope：Out of scope 至少包含第 3.2 节里相关的条目。
5. 契约引用：实现哪些 C-编号，字段原样照抄。
6. 改动清单：文件路径、函数或类名、锚点代码、改之前和改之后。
7. FR / NFR / AC：每条 FR 至少一条 `AC-<FR 号>.<序号>`，写明测试文件、测试函数、断言点。
8. 测试命令：能直接复制运行。
9. 完成判定：一条命令，退出码为 0 就算这份子规划做完了。验证人运行的就是这一条。
10. 回滚方式。
11. 越界边界：不得碰的文件或函数。

一个子规划最多跨两个技术栈。跨三个就拆开。

## 10. 变更记录

| 日期 | 变更 | 原因 |
| --- | --- | --- |
| 2026-12-21 | 初稿 | 基于会话 `6cf540d2-8898-41e0-84ed-acac3c2105c7` 根因排查，规划非阻塞实时多智能体群聊架构 |
