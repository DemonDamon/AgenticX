# agc-02-async-group-dispatcher

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-21-async-group-chat-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `ba68a8050`（含 W1 未提交改动），2026-12-21。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

将群聊后端从「单 HTTP SSE 单任务串行锁死」升级为「会话级异步并发调度器（`GroupSessionDispatcher`）」：支持同一群聊会话下并发接收多条用户消息共享单一 `SessionEventHub`，全部活跃 run 清零后才关闭流并置回 `idle`，并补齐按成员独立停止（REST + Router + 前端成员卡片停止按钮）。

## 2. 根因与证据

对应主规划 `G-02`（契约 `C-02`）与 `G-04`（契约 `C-04`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 群聊分支每个请求独立创建 `_produce_group_events()` 任务，结束即 `publish_done()` + `set_execution_state("idle")` 关闭 hub | `agenticx/studio/server.py` `_produce_group_events` / `_group_chat_stream` | 4580–4890 |
| `GroupChatRouter` 仅接收整会话级 `should_stop`，无法只停单个成员而不中断其他并行成员 | `agenticx/runtime/group_router.py` `_run_one_target` / `run_group_turn` | 2131–2334, 3616–3695 |
| `GroupExpertActivityCard` 无成员级停止入口，只能整会话中断 | `desktop/src/components/messages/GroupExpertActivityCard.tsx` `GroupExpertActivityCard` | 20–125 |

## 3. In scope / Out of scope

### In scope

- `agenticx/studio/group_dispatcher.py`（新建）：`GroupRunHandle`、`GroupSessionDispatcher`、`GroupDispatcherRegistry`。
- `agenticx/studio/protocols.py`：`ChatRequest` 新增可选 `async_dispatch: Optional[bool] = False`。
- `agenticx/runtime/group_router.py`：`GroupChatRouter.__init__` 新增可选 `should_stop_agent: Callable[[str], Any] | None = None`；`run_group_turn` / `_iter_group_turn` 新增可选 `skip_user_append: bool = False`；`_run_one_target` 接入按成员停止检查。
- `agenticx/studio/server.py`：群聊分支接入 `GroupSessionDispatcher`、支持 `async_dispatch=True` 立即返回 `200 JSON`，新增 `POST /api/sessions/{session_id}/group/stop-agent` 与 `GET /api/sessions/{session_id}/group/active`，整会话中断时同步调用 `dispatcher.stop_all()`。
- `tests/test_group_async_dispatcher.py`（新建）：并发多轮调度、按成员独立停止、REST 路由与不重复写盘测试。
- `desktop/src/components/messages/GroupExpertActivityCard.tsx` + `GroupExpertActivityCard.test.tsx`：新增可选 `onStop?: () => void` 与成员停止按钮测试。
- `desktop/src/components/ChatPane.tsx`：向 `GroupExpertActivityCard` 传入 `onStop` 调用 `/api/sessions/{sid}/group/stop-agent`；前台 SSE 收到 `group_progress` 且 `tool_phase === "stopped"` 时立即清理该成员状态。

### Out of scope

- 不改动单聊（`meta` / 一对一分身）的 `/api/chat`、steer 与 queue 逻辑。
- 不改动群聊发送框拦截与底部状态条（归 W3 `agc-03`）。
- 不回退或修改 `desktop/src/components/ChatPane.tsx` 中已有的其他未提交改动。

## 4. 契约引用

实现主规划 **C-02** 与 **C-04**：

- **C-02**：`GroupSessionDispatcher` 维护同一 `session_id` 下多个并发 `GroupRunHandle`，仅在活跃 run 数降为 0 时触发 `on_all_idle`（`persist_async` → `publish_done()` → `set_execution_state("idle")`）；`POST /api/chat` 在 `async_dispatch=True` 时先落盘用户消息、异步提交 run 并立即返回 `200 JSON {"ok": true, "accepted": true, "run_id": ..., "session_id": ...}`。
- **C-04**：`POST /api/sessions/{session_id}/group/stop-agent`（body `{"agent_id": "..."}`）仅置位当前活跃 run 内对应 `agent_id` 的停止事件并通过 `SessionEventHub` 发布 `group_progress(tool_phase="stopped", content="已停止")`，不波及同会话其他成员，也不污染后续新 run 再次派给同一 `agent_id`；`GET /api/sessions/{session_id}/group/active` 返回当前活跃 run 与成员列表。

## 5. 改动清单

### 5.1 后端（W2-Backend · Muse Ember 1.1）

- `agenticx/studio/group_dispatcher.py`：实现 `GroupRunHandle`、`GroupSessionDispatcher`、`GroupDispatcherRegistry`。
- `agenticx/studio/protocols.py`：`ChatRequest` 新增 `async_dispatch: Optional[bool] = False`。
- `agenticx/runtime/group_router.py`：`__init__` 支持 `should_stop_agent`，`run_group_turn` / `_iter_group_turn` 支持 `skip_user_append`，`_run_one_target` 接入 `_should_stop_for_agent`。
- `agenticx/studio/server.py`：群聊分支接入 `GroupSessionDispatcher`，新增 `POST /api/sessions/{session_id}/group/stop-agent`、`GET /api/sessions/{session_id}/group/active`，整会话中断联动 `stop_all()`。
- `tests/test_group_async_dispatcher.py`：TDD 覆盖并发调度、单成员停止隔离与路由契约。

### 5.2 前端（W2-Frontend · Muse Ember 1.1）

- `desktop/src/components/messages/GroupExpertActivityCard.tsx` + `GroupExpertActivityCard.test.tsx`：成员停止按钮与 Vitest 单测。
- `desktop/src/components/ChatPane.tsx`：`GroupExpertActivityCard` `onStop` 绑定与前台 SSE `tool_phase === "stopped"` 清理。

## 6. FR / NFR / AC

- **FR-1**：WHEN 同一群聊会话连续提交多条并发 run，THEN `GroupSessionDispatcher` 并行执行且仅在最后一个 run 结束时触发一次 `on_all_idle`。
  - AC-1.1：`tests/test_group_async_dispatcher.py::test_concurrent_runs_share_hub_and_idle_once` 验证快 run 先结束时不触发 `on_all_idle`，慢 run 结束后恰好触发 1 次。
- **FR-2**：WHEN 调用 `stop_agent(agent_id)` 停止指定成员，THEN 该成员在 `GroupChatRouter._run_one_target` 中立即优雅中止并下发 `group_progress(tool_phase="stopped")`，同会话其他运行中成员不受影响，且后续新 run 再次派给该成员正常执行。
  - AC-2.1：`tests/test_group_async_dispatcher.py::test_stop_single_agent_isolates_siblings_and_future_runs` 验证隔离性与后续可重用性。
- **FR-3**：WHEN 客户端向 `POST /api/chat` 传入 `async_dispatch=True` 或调用 `/group/stop-agent`、`/group/active`，THEN 接口按契约立即响应且不重复写入用户消息。
  - AC-3.1：`tests/test_group_async_dispatcher.py::test_async_dispatch_and_group_control_routes` 验证 3 个接口响应格式与历史记录不重复。
- **FR-4**：WHEN 群成员处于活跃工作态，THEN `GroupExpertActivityCard` 展示可点击的成员停止按钮，点击后仅停止该成员并清理其卡片。
  - AC-4.1：`desktop/src/components/messages/GroupExpertActivityCard.test.tsx` 验证按钮渲染、点击触发 `onStop`、`waiting` 状态不展示；`ChatPane.tsx` 绑定 `onStop` 与 `tool_phase === "stopped"` 处理。
- **NFR-1**：修改 `server.py` 后使用隔离临时 `HOME` 执行 `agx serve` 冷启动冒烟，`/api/session`、`/api/avatars`、`/api/sessions` 返回 HTTP 200，且不覆盖宿主 `~/.agenticx/serve.port`。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_group_async_dispatcher.py tests/test_group_reattach_visibility.py -q
(cd desktop && npx vitest run src/components/messages/GroupExpertActivityCard.test.tsx)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_group_async_dispatcher.py tests/test_group_reattach_visibility.py -q && (cd desktop && npx vitest run src/components/messages/GroupExpertActivityCard.test.tsx)`

## 8. 回滚方式

按提交范围回退 W2 改动，`async_dispatch` 默认为 `False` 且不改变持久化 schema，可无痛回滚。

## 9. 越界边界（no-scope-creep）

```text
agenticx/studio/group_dispatcher.py
agenticx/studio/protocols.py
agenticx/runtime/group_router.py
agenticx/studio/server.py
tests/test_group_async_dispatcher.py
desktop/src/components/messages/GroupExpertActivityCard.tsx
desktop/src/components/messages/GroupExpertActivityCard.test.tsx
desktop/src/components/ChatPane.tsx
```

- 不得碰的文件或函数：单聊 `POST /api/chat` 分支、`ChatPane.tsx` 中 `sendChat`（留给 W3）及用户既有未提交改动。
- 清单以外的改动一律先问用户。
