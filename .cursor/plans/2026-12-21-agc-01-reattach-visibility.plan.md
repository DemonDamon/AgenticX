# agc-01-reattach-visibility

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-21-async-group-chat-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `ba68a8050`，2026-12-21。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

补齐群聊 Live-Reattach 的实时过程可见性：重连流与前台流同样渲染 `group_typing`、`group_progress`、`group_token`、`group_blocked`、`group_clarification`、`group_reply`、`group_skipped`，并在 `SessionEventHub` 中保存活跃成员最新快照，彻底消除「后台运行中却一片空白」的黑箱现象。

## 2. 根因与证据

对应主规划 `G-01`（契约 `C-01`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 重连流仅处理 `group_reply`/`group_skipped`，直接丢弃 `group_typing`/`group_progress`/`group_token` 等过程事件 | `desktop/src/components/ChatPane.tsx` `reattachLiveStream` | 8425–8524 |
| `SessionEventHub` 仅维护环形缓冲区（400 条），未保留当前群聊各活跃成员的最新状态快照 | `agenticx/studio/session_event_hub.py` `SessionEventHub.publish` | 66–155 |
| `reattach_session_stream` 在 `replay_since` 后直接进入 live 等待，环形缓冲淘汰早期 `group_typing` 后重连看不到活跃成员 | `agenticx/studio/server.py` `reattach_session_stream` | 6015–6045 |

## 3. In scope / Out of scope

### In scope

- `agenticx/studio/session_event_hub.py`：`SessionEventHub` 维护 `_active_group_members` 快照，在 `publish()` 更新、`publish_done()` 清空，暴露 `active_group_member_snapshots()`。
- `agenticx/studio/server.py`：`reattach_session_stream` 仅在 `replay_since` 循环后精确插入未覆盖活跃成员的快照帧下发（无 `id:` 行，不破坏 `lastSeq` 游标）。
- `tests/test_group_reattach_visibility.py`（新建）：验证 `SessionEventHub` 活跃成员跟踪、环形缓冲溢出后重连首帧仍下发活跃成员快照、`group_reply`/`publish_done` 后清除快照。
- `desktop/src/utils/group-reattach-events.ts`（新建）与 `desktop/src/utils/group-reattach-events.test.ts`（新建）：纯函数解析与归一化群聊 SSE 事件（exhaustive `never` 检查）。
- `desktop/src/components/ChatPane.tsx`：仅在顶部 import 与 `reattachLiveStream`（第 8377–8525 行）接入群聊过程事件实时更新与结束清理，**绝不触碰文件其余位置**。
- `desktop/electron/main.ts`：将 `load-runtime-config` 返回的 `live_reattach_enabled` 默认值与后端 `continuation.py:51` 对齐为 `true`（未显式配置时生效，显式设为 `false` 仍可关闭）。

### Out of scope

- 不改动 `GroupChatRouter` 串行链式逻辑（归 W2 `agc-02`）。
- 不改动群聊发送队列与随时插话逻辑（归 W3 `agc-03`）。
- 不回退或修改 `desktop/src/components/ChatPane.tsx` 中已有的其他未提交改动。

## 4. 契约引用

实现主规划 **C-01**：

- `SessionEventHub.active_group_member_snapshots() -> list[dict[str, Any]]`：返回当前仍在运行/等待的群成员快照，包含 `event_type`（`group_typing` / `group_progress` / `group_blocked` / `group_clarification`）与对应 `data`。
- 收到 `group_reply`、`group_skipped` 时移除该 `agent_id` 快照；收到 `publish_done()` 时清空全部快照。
- 前端 `parseGroupReattachEvent(payload)` 返回严格的 discriminated union `GroupReattachAction | null`，`reattachLiveStream` 消费全部群聊事件类型，并在 `finally` 中同步清理 `groupTyping`、`groupActivityHint`、`groupStreamText`、`groupExpertActivities`。

## 5. 改动清单

### 5.1 后端（W1-Backend · Muse Ember 1.1）

- `agenticx/studio/session_event_hub.py`：`SessionEventHub.__init__`、`publish`、`publish_done`、新增 `active_group_member_snapshots`。
- `agenticx/studio/server.py`：`reattach_session_stream` 在 `hub.replay_since(since_seq)` 之后、live `while True` 之前精确补发未被回放覆盖的活跃成员快照帧。
- `tests/test_group_reattach_visibility.py`：完整单测与 FastAPI TestClient 端到端重连流测试。

### 5.2 前端（W1-Frontend · Muse Ember 1.1）

- `desktop/src/utils/group-reattach-events.ts` + `desktop/src/utils/group-reattach-events.test.ts`：纯函数解析、事件分类与状态转换测试。
- `desktop/src/components/ChatPane.tsx`：在 `reattachLiveStream` 消费 `group_typing`、`group_progress`、`group_token`、`group_blocked`、`group_clarification`、`group_reply`、`group_skipped`，并清理残留流式状态。

## 6. FR / NFR / AC

- **FR-1**：WHEN 群聊成员在后台运行且触发了超过环形缓冲长度的事件后客户端重连，THEN `GET /api/sessions/{sid}/stream` 在进入 live 等待前自动补发活跃成员最新进度快照帧。
  - AC-1.1：`tests/test_group_reattach_visibility.py::test_reattach_emits_active_member_snapshot_after_buffer_eviction` 断言溢出缓冲后重连仍收到 `group_progress` 快照且不篡改 `id:` 游标。
- **FR-2**：WHEN 群聊成员完成回复或整轮结束，THEN `SessionEventHub` 移除该成员或清空全部活跃快照，后续重连不会看到幽灵进度卡。
  - AC-2.1：`tests/test_group_reattach_visibility.py::test_snapshot_cleared_on_reply_and_done` 验证单成员 `group_reply`/`group_skipped` 仅清除该成员、`publish_done` 清空全部。
- **FR-3**：WHEN 桌面端通过 `reattachLiveStream` 订阅正在运行的群聊会话，THEN `group_typing`、`group_progress`、`group_token`、`group_blocked`、`group_clarification` 实时驱动 `GroupExpertActivityCard` 与 `groupStreamText`，收到 `group_reply`/`group_skipped` 清理对应成员状态并去抖落盘合并。
  - AC-3.1：`desktop/src/utils/group-reattach-events.test.ts` 覆盖全部 7 类群聊事件解析、非法载荷忽略与 `tool_phase` 重置流文本；`ChatPane` 中 `reattachLiveStream` 接入全部事件与 `finally` 清理。
- **NFR-1**：修改 `server.py` 后 `agx serve` 冷启动冒烟 `/api/session`、`/api/avatars`、`/api/sessions` 返回 HTTP 200；既有单智能体 live-reattach 行为零回归。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_group_reattach_visibility.py -q
(cd desktop && npx vitest run src/utils/group-reattach-events.test.ts)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_group_reattach_visibility.py -q && (cd desktop && npx vitest run src/utils/group-reattach-events.test.ts)`

## 8. 回滚方式

按提交范围回退 W1 改动，不涉及持久化格式或数据库变更。

## 9. 越界边界（no-scope-creep）

```text
agenticx/studio/session_event_hub.py
agenticx/studio/server.py
tests/test_group_reattach_visibility.py
desktop/src/utils/group-reattach-events.ts
desktop/src/utils/group-reattach-events.test.ts
desktop/src/components/ChatPane.tsx
desktop/electron/main.ts
```

- 不得碰的文件或函数：`agenticx/runtime/group_router.py`、`desktop/src/components/ChatPane.tsx` 中 `reattachLiveStream` 之外的任何既有逻辑。
- 清单以外的改动一律先问用户。
