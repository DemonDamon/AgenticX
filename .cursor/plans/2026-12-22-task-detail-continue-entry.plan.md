# task-detail-continue-entry

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: single

**起草时核对过的仓库状态：** `feat/near-team-workspace` `b24493536`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。注意 `ChatPane.tsx` 与 `WorkPanel.tsx` 均有用户既有未提交改动，实施前必须快照 baseline diff 并逐 hunk 保全（只允许新增 hunk）。

---

## 1. Goal

让任务在右侧工作台可读可续：任意任务行点击先开任务执行详情（状态、负责人、关联会话、执行证据、产物），并能「添加到当前对话」或「在所属会话继续」；1:1 专家会话的右侧摘要也能看到本会话发起的任务。

## 2. 根因与证据

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 概览/任务总览的任务行点击直接打开所属群窗格，没有任务详情层 | `desktop/src/components/teams/ProjectOverviewPanel.tsx` 任务行处理（`enterOverviewGroup` / `onOpenGroup`） | 137–178 |
| 右侧「最近任务」行点击仅切换窗格/跳任务页签，没有详情与入对话动作 | `desktop/src/components/work-panel/WorkPanel.tsx` 最近任务分区（POV-03 落地）与 `panel-task-feed.ts` 纯函数 | — |
| 1:1（非群聊）窗格的摘要区没有「本会话任务」分区；群聊才有最近任务分区 | `WorkPanel.tsx` 摘要区 `workitems`/`recentTasks` 分区均以 `isGroupPane` 为门槛 | 3296–3450（实施时锚点为准） |
| 跨窗格引用注入已有现成机制：引用芯片 `QuoteTarget` 与 `pane.pendingQuote` 消费 effect | `desktop/src/components/ChatPane.tsx` `QuoteTarget` 定义与 pendingQuote 消费 | 3813–3864 |
| 按会话开窗格的现成模式是 `addPane + setPaneSessionId` 惰性绑定 | `desktop/src/hooks/usePaneNavigation.ts` `openGroupPane` 内部 `bindGroupPaneSession` | 144–210 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/utils/task-detail.ts`（新建）：`TaskDetailRef` 类型（`source/id/title/status/rawStatus/ownerKind/ownerId/ownerName/initiatorName/groupId/groupName/groupKind/sessionId/artifactPaths/createdAtTs/updatedAtTs`，由 `UnifiedTaskRow` 映射的工厂 `taskRefFromRow`）、纯函数 `buildTaskQuoteBody(ref)`（标题、来源、状态、负责人、会话短 id、产物清单拼成引用正文）。不依赖 React/store。
- `desktop/src/store.ts`：新增瞬态 `pendingTaskDetail: { ref: TaskDetailRef; nonce: number } | null` 与动作 `openTaskDetail(ref)`（同时确保视图切到可消费它的上下文，触发方式对齐既有 `openTeamSpace` 的做法：只递增 nonce，不强制切视图，由目标窗格消费）。
- `desktop/src/components/work-panel/panel-task-feed.ts`：新增本会话任务行构建纯函数 `buildSessionTaskRows({ graphRuns, subAgents, todo })`——图运行过滤投影图（`meta.ephemeral` / `meta.source === "presence"` / 无 `kind === "task"` 节点）后取 task 节点 label 为标题；委派行取 subAgent 任务名/目标名；todo 仅在图或委派任一非空时作为汇总行出现。输出统一为面板内部行类型（含 `key/title/statusLabel/meta`）。
- `desktop/src/components/work-panel/WorkPanel.tsx`（仅叠加，保全基线 hunk）：
  - 「最近任务」分区升级为列表/详情双态：选中任务后分区内显示详情（标题、来源与状态徽标、发起人/负责人、所属群、关联会话、执行证据条目——图任务的节点进度、委派记录、正式事项产物路径）、返回列表按钮；数据优先用行快照 `TaskDetailRef`，证据条目由本窗格已有数据（图详情按 ref 拉取、subAgents、产物路径）补齐，拉不到时只显示快照字段不报错刷屏。
  - 新增「本会话任务」分区（非群聊窗格）：数据来自按当前 `sessionId` 拉取的图运行详情（`GET /api/graph/runs?session_id=` 列表 + 按 `run_id` 拉详情取节点，过滤投影图同口径）、既有 `subAgents` 与既有 `sessionTodo`，经 `buildSessionTaskRows` 组装；点击同样进详情双态。
  - 详情底部动作：`添加到当前对话`（回调 ChatPane 的引用注入并聚焦输入框）、`在所属会话继续`（回调 ChatPane 打开/聚焦来源会话并注入引用；不可达时禁用并给提示态）。正式事项详情附「在事项区处理」入口展开既有事项分区。
  - 消费 store 的 `pendingTaskDetail`：ref 的 `sessionId` 或 `groupId` 与当前窗格匹配时自动打开详情（nonce 去重）。
- `desktop/src/components/ChatPane.tsx`（仅叠加，保全基线 hunk）：给 `WorkPanel` 传新回调 props——`onQuoteTask(ref)`（构造最小 `Message` 调既有 `addQuoteTarget` 并聚焦 composer）、`onContinueTaskSession(ref)`（已有同会话窗格则激活并 `pendingQuote` 注入引用；否则用 `addPane + setPaneSessionId` 模式创建/打开来源会话窗格再注入；群任务用 `group:<id>` 作 avatarId）；并把 store 的 `pendingTaskDetail` 以 prop 透传给 WorkPanel 消费。
- `desktop/src/components/teams/ProjectOverviewPanel.tsx`、`desktop/src/components/teams/ProjectTasksBoard.tsx`：任务行点击行为调整——先 `openTaskDetail(taskRefFromRow(row))`，再走既有打开所属群逻辑（正式事项的动作按钮区域保持原动作且阻止冒泡到行点击）。WorkPanel 最近任务行点击改为开详情（不再直接跳页签）。
- `desktop/src/components/work-panel/WorkPanel.test.tsx`：`buildSessionTaskRows` 与详情引用正文的纯函数断言（投影过滤、todo 门槛、引用正文关键行齐全）。

### Out of scope

- 不做跨会话的「在任务详情里直接发消息执行」：继续对话仍回到来源会话窗格发送（与当前多窗格模型一致）。
- 不改任务行字段结构与 overview 接口；详情证据只读已有接口与窗格内既有数据。
- 不动侧栏会话行点击（仍直达会话）；详情从会话窗格内的本会话任务分区进入。

## 4. 契约引用

承接用户 2026-12-22 诉求与主规划 `2026-12-22-project-overview-task-feed-master` 的 C-04（右侧面板与项目概览共用同一任务源）：

- 任务详情的权威行仍是 overview 的 `UnifiedTaskRow`（`task_feed` 刚校准的入表口径不变）；本规划只加展示层与跳转动作，不新增后端接口（图详情复用既有 `GET /api/graph/runs/{run_id}`）。
- 「添加到对话」的载体是既有引用芯片机制（`QuoteTarget` / `pendingQuote`），正文由 `buildTaskQuoteBody` 纯函数生成，单测锁定。

## 5. 改动清单

- `desktop/src/utils/task-detail.ts`（新建）+ `desktop/src/utils/task-detail.test.ts`（新建）：引用类型、行映射、引用正文与单测。
- `desktop/src/store.ts`：`pendingTaskDetail` 状态与 `openTaskDetail` 动作（不持久化）。
- `desktop/src/components/work-panel/panel-task-feed.ts`：`buildSessionTaskRows`。
- `desktop/src/components/work-panel/WorkPanel.tsx` + `WorkPanel.test.tsx`：详情双态、本会话任务分区、pending 消费、纯函数测试补强。
- `desktop/src/components/ChatPane.tsx`：新回调 props 的实现与透传（只叠加）。
- `desktop/src/components/teams/ProjectOverviewPanel.tsx`、`desktop/src/components/teams/ProjectTasksBoard.tsx`：行点击改为先开详情。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用户在项目概览、任务总览或右侧最近任务点击任一任务行，THEN 右侧工作台打开该任务详情（标题、来源、状态、负责人、关联会话、证据与产物可见），页面不被整页切走。
  - AC-1.1：`WorkPanel.test.tsx` 纯函数层断言详情引用正文与行映射完整；组件层断言选中任务后详情关键字段渲染（有现成挂载模式时优先补组件断言，成本过高则以纯函数 + tsc/构建兜底并在汇报说明）。
- **FR-2**：WHEN 用户在详情点击「添加到当前对话」，THEN 当前窗格输入框上方出现该任务的引用芯片，发送后模型在上下文中看到任务标题、状态与产物清单。
  - AC-2.1：`task-detail.test.ts` 断言引用正文含标题/状态/负责人/产物路径四要素。
- **FR-3**：WHEN 用户在 1:1 专家会话打开右侧摘要区，THEN「本会话任务」分区列出该会话的图任务与委派记录（投影图被过滤，纯文本问答无行），点击同样进入详情。
  - AC-3.1：`WorkPanel.test.tsx` 以夹具断言投影图被过滤、无证据时 todo 不单独成行、有委派时行出现。
- **NFR-1**：`ChatPane.tsx`、`WorkPanel.tsx` 的既有未提交 hunk 逐 hunk 保全；任务总览正式事项动作与概览既有跳转回归不变。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/utils/task-detail.test.ts src/components/work-panel/WorkPanel.test.tsx src/components/teams/project-space.test.tsx)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/utils/task-detail.test.ts src/components/work-panel/WorkPanel.test.tsx src/components/teams/project-space.test.tsx)`

## 8. 回滚方式

按提交范围回退；`pendingTaskDetail` 为瞬态状态，无迁移成本。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/utils/task-detail.ts
desktop/src/utils/task-detail.test.ts
desktop/src/store.ts
desktop/src/components/work-panel/panel-task-feed.ts
desktop/src/components/work-panel/WorkPanel.tsx
desktop/src/components/work-panel/WorkPanel.test.tsx
desktop/src/components/ChatPane.tsx
desktop/src/components/teams/ProjectOverviewPanel.tsx
desktop/src/components/teams/ProjectTasksBoard.tsx
```

- 不得碰的文件或函数：locale 文件（新文案一律走带 `defaultValue` 的 t 或本地常量，与 POV-03 口径一致）、后端任何文件、侧栏组件、既有未提交 hunk。
- 清单以外的改动一律先问用户。
