# agc-03-nonblocking-group-input

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-21-async-group-chat-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `ba68a8050`（依赖 W1 与 W2），2026-12-21。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在群聊模式下彻底消除输入阻塞：无论群内有多少成员正在思考或执行工具（前台 SSE 或重连态），用户输入新消息点击发送后均立即走 `POST /api/chat`（`async_dispatch: true`）实时注入并上屏，不再卡入 `queuedMessages`，同时底部状态条以清晰的非阻塞提示告知活跃成员数与可随时继续发言。

## 2. 根因与证据

对应主规划 `G-03`（契约 `C-03`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 群聊无 `active_turn_id`，`trySteerFollowUp` 返回 `false` 后直接落入 `tryEnqueueFollowUp`，消息滞留本地 `queuedMessages` | `desktop/src/components/ChatPane.tsx` `sendChat` (`trySteerFollowUp` / `tryEnqueueFollowUp`) | 11370–11476 |
| 重连运行态底部条无区分展示「后台运行中」，强化了群聊被锁住的体验 | `desktop/src/components/ChatPane.tsx` 底部运行状态条 | 16595–16615 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/utils/group-nonblocking-send.ts`（新建）：纯函数判定与状态文案（`shouldUseGroupAsyncDispatch`、`extractGroupRunningAgentCount`、`formatGroupRunningStatusLabel`）。
- `desktop/src/utils/group-nonblocking-send.test.ts`（新建）：Vitest 单元测试。
- `desktop/src/components/ChatPane.tsx`：
  - `sendChat` 在 `trySteerFollowUp` 之前接入群聊非阻塞 `async_dispatch: true` 路径（乐观上屏用户气泡、清空输入框/引用/附件、若无本地活跃 SSE 则挂载 `reattachLiveStream(sid)`、失败回滚草稿并提示）。
  - 底部状态条在群聊运行中展示非阻塞活跃成员提示。

### Out of scope

- 不改动单聊（`meta` / 一对一分身）的 `trySteerFollowUp` 与 `tryEnqueueFollowUp`。
- 不改动任何后端文件（复用 W2 已实现的 `async_dispatch: true`）。
- 不回退或修改 `desktop/src/components/ChatPane.tsx` 中已有的其他未提交改动。

## 4. 契约引用

实现主规划 **C-03**：

- 群聊运行中常规用户输入调用 `POST /api/chat`（`async_dispatch: true`），携带与正常群聊发送一致的 `session_id`、`user_input`、`group_id`、`mentioned_avatar_ids`、`quoted_message_id`、`quoted_content`、`user_display_content`、`user_display_name`、`meta_leader_display_name`、`user_nickname`、`user_preference`、`image_inputs`、`context_files`、`client_turn_id`、`provider`、`model`、`active_taskspace_id`。
- 发送成功后立即清空输入并保持输入框可继续输入；若本地无活跃 SSE，确保 `reattachLiveStream(sid)` 已连接以接收新成员事件。
- 若请求失败（网络或非 2xx），恢复草稿并给出可读提示，不静默丢消息。

## 5. 改动清单

### 5.1 前端（W3-Frontend · Muse Ember 1.1）

- `desktop/src/utils/group-nonblocking-send.ts` + `desktop/src/utils/group-nonblocking-send.test.ts`：纯函数判定、活跃成员计数与状态条文案及测试。
- `desktop/src/components/ChatPane.tsx`：`sendChat` 接入群聊 `async_dispatch: true` 非阻塞插话与底部非阻塞状态文案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 群聊会话处于运行态且用户发送常规新消息，THEN `shouldUseGroupAsyncDispatch` 返回 `true`，`ChatPane` 通过 `POST /api/chat`（`async_dispatch: true`）立即并发派发并乐观渲染用户气泡，不进入 `queuedMessages`。
  - AC-1.1：`desktop/src/utils/group-nonblocking-send.test.ts` 覆盖群聊运行中返回 `true`、单聊/空闲/`continuation`/`queueDrain`/`forceSend` 返回 `false`。
- **FR-2**：WHEN 群聊会话处于运行态，THEN 底部状态条按活跃成员数展示非阻塞提示文案，单聊保持原有文案不变。
  - AC-2.1：`desktop/src/utils/group-nonblocking-send.test.ts` 覆盖 `extractGroupRunningAgentCount` 去重与 `waiting` 排除，及 `formatGroupRunningStatusLabel` 在 `0 / 1 / 3` 成员下的输出。
- **NFR-1**：单聊 `trySteerFollowUp` / `tryEnqueueFollowUp` 与 `ChatPane.tsx` 用户既有未提交改动零回归。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/utils/group-nonblocking-send.test.ts src/utils/group-reattach-events.test.ts src/components/messages/GroupExpertActivityCard.test.tsx)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/utils/group-nonblocking-send.test.ts src/utils/group-reattach-events.test.ts src/components/messages/GroupExpertActivityCard.test.tsx)`

## 8. 回滚方式

按提交范围回退 W3 前端改动即可恢复原有入队行为，无持久化格式变更。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/utils/group-nonblocking-send.ts
desktop/src/utils/group-nonblocking-send.test.ts
desktop/src/components/ChatPane.tsx
```

- 不得碰的文件或函数：后端代码、单聊 `trySteerFollowUp` / `tryEnqueueFollowUp`、`ChatPane.tsx` 中与群聊发送/运行状态条无关的任何既有逻辑。
- 清单以外的改动一律先问用户。
