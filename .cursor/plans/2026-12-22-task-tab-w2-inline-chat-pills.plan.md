# task-tab-w2-inline-chat-pills

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: single

**起草时核对过的仓库状态：** `feat/near-team-workspace` `2e2d197e1`（依赖 W1 `task-tab-w1-agent-loop-and-files`），2026-12-22。`ChatPane.tsx` 存在用户既有 13 个未提交 hunk，实施必须逐行保全。

---

## 1. Goal

在主对话消息流中呈现紧凑、直观的行内任务胶囊（`[专家头像] 专家名：任务标题 ●`）：当 Near 委派任务给数字专家或群聊派发真实任务时，用户直接在聊天里看到该胶囊，点击一键在右侧 `WorkPanel` 打开对应的独立任务 Tab 查看完整 Agent Loop 与文件。

## 2. 根因与证据

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| Near 单聊的委派点击当前跳到 `SubAgentCard` / `Spawns` 列表或被忙碌提示拦截，未联动右侧独立任务 Tab | `desktop/src/components/ChatPane.tsx` `openSubAgentDetailFromCluster` | 9877–9945 |
| 群聊里触发 workforce 图任务或专家委派时，主对话流中没有对应可点击的紧凑任务胶囊，用户不知道已建任务以及从哪看过程 | `desktop/src/components/ChatPane.tsx` 消息列表渲染段与 `desktop/src/components/messages/MessageRenderer.tsx` | 4319 / 10045 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/components/messages/InlineTaskPill.tsx`（新建）+ `InlineTaskPill.test.tsx`（新建）：
  - 紧凑圆角胶囊组件（对齐暗/灰/浅三态主题变量）：`[ChatImAvatar 小圆头像] <专家名>：<任务标题>  [状态圆点]`，右侧可选展示耗时/步数提示；点击触发 `onOpenTask(ref)`。
- `desktop/src/components/ChatPane.tsx`（仅叠加，保全用户既有 13 个未提交 hunk）：
  - 当单聊委派（`openSubAgentDetailFromCluster`）被点击且能解析出该运行记录（`avatarSessionId` / `sessionId` / `name` / `task` / `status`）时，不再被忙碌提示拦回或只开小折叠卡，而是直接构造 `TaskDetailRef` 调用 `openTaskDetail(ref)` 并确保右侧 `WorkPanel` 展开，立即切到对应的独立任务 Tab！
  - 在群聊消息列表下方/触发消息旁：对本群会话关联的真实任务（来自 `graph_runs` / 当前会话任务），在对应触发的用户消息下方渲染 `<InlineTaskPill ... />`，点击直接调用 `openTaskDetail(ref)` 并展开右侧 `WorkPanel` 独立任务 Tab！
- `desktop/src/components/subagent/SubAgentClusterCard.tsx`（可选最小增强，若单个已注册专家委派则保持清爽单行胶囊点击直达 `onOpenRun`）。

### Out of scope

- 不修改任何后端文件、不修改 `WorkPanel.tsx`（W1 已就绪）、不修改 locale 文件。
- 不破坏 `ChatPane.tsx` 中用户既有的 13 个未提交 hunk。

## 4. 契约引用

复用 W1 的 `store.openTaskDetail(ref)` → `WorkPanel` `taskDetailRequest` → `openTaskTab(ref)` 通道，点击行内任务胶囊自动展开右侧 `WorkPanel` 并聚焦对应的独立任务 Tab。

## 5. 改动清单

- `desktop/src/components/messages/InlineTaskPill.tsx`（新建）
- `desktop/src/components/messages/InlineTaskPill.test.tsx`（新建）
- `desktop/src/components/ChatPane.tsx`（精准叠加，保全用户 13 个未提交 hunk）

## 6. FR / NFR / AC

- **FR-1**：WHEN 主对话中存在派发给数字专家的任务，THEN 渲染紧凑的 `InlineTaskPill`（专家头像 + 专家名 + 任务标题 + 状态圆点），不含「图任务」技术标签。
  - AC-1.1：`InlineTaskPill.test.tsx` 断言头像、专家名、标题、状态点渲染与点击回调触发。
- **FR-2**：WHEN 用户点击单聊委派运行或群聊行内任务胶囊，THEN 自动展开右侧 `WorkPanel` 并以独立任务 Tab 打开对应任务（运行中同样可直接打开观看 Agent Loop，不再被弹窗拦截）。
  - AC-2.1：`ChatPane.tsx` 接入 `openTaskDetail(ref)` 与右侧面板展开逻辑，`npx vite build` 与相关测试全绿。
- **NFR-1**：`ChatPane.tsx` 用户既有 13 个未提交 hunk 零缺失。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/components/messages/InlineTaskPill.test.tsx src/components/work-panel/TaskExecutionDetail.test.tsx && npx vite build)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/components/messages/InlineTaskPill.test.tsx src/components/work-panel/TaskExecutionDetail.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退即可，无持久化变更。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/components/messages/InlineTaskPill.tsx
desktop/src/components/messages/InlineTaskPill.test.tsx
desktop/src/components/ChatPane.tsx
```

- 不得碰的文件或函数：后端文件、`WorkPanel.tsx`、locale 文件、`ChatPane.tsx` 用户既有 13 个未提交 hunk。
- 清单以外的改动一律先问用户。
