# pov-03-context-panel-feed

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-22-project-overview-task-feed-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `7bc8c19f9`，2026-12-22；且 `desktop/src/components/work-panel/WorkPanel.tsx` 存在用户既有未提交改动（以实施时 `git diff` 前后对比为准，必须保全）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

把统一任务源接到群聊右侧工作面板：用户在任意群对话框里能直接看到「我发起的最近任务」和该会话最近产物，不用切到项目空间才知道任务登记在哪里。

## 2. 根因与证据

对应主规划 `G-04`（契约 `C-04`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 右侧工作面板只展示本群正式事项，5 秒轮询 `fetchWorkItems(groupId…)` | `desktop/src/components/work-panel/WorkPanel.tsx` `reloadWorkItems` 与事项区渲染 | 1443–1460 / 3298–3304 |
| 本会话产物路径已有独立加载通道，但只到路径级、没有同群任务视角 | `desktop/src/components/work-panel/WorkPanel.tsx` `diskArtifactPaths` 加载 | 1373 / 1423–1442 |
| 复现任务（chengfeng 调研）在讨论组会话内执行，但本群正式事项为空，右侧面板无从显示 | `GET /api/groups/fd6d94990e83/work-items` 返回 `items: []`（2026-12-22 实测） | — |

## 3. In scope / Out of scope

### In scope

- `desktop/src/components/work-panel/WorkPanel.tsx`（仅叠加，不回退既有未提交改动）：
  - 新增手风琴分区 `recentTasks`（见下方 `summary-sections.ts`），在既有事项区之后、产物区之前渲染「最近任务」分区：仅群聊窗格且能解析到当前群的 `team_id` 时请求 W1 的 `GET /api/teams/{team_id}/overview?limit=30`（复用 POV-02 落地的 `getTeamOverview` 与类型，不另写请求）；按行内 `group_id === 当前群` 过滤；本地筛选「由我发起 / 全部」按 `initiator_kind === "human"` 过滤（筛选状态写在组件本地 state，不落盘）。
  - 每行展示：来源徽标（正式事项 / Flow / 图任务 / 聊天任务）、标题、状态点、负责人名；点击按 `session_id` 打开/定位对应群会话（复用既有打开群窗格的导航工具，无会话则跳项目任务页签，不静默无操作）。
  - 正式事项行复用现有 `GroupWorkItemList` 的动作能力；非正式行不渲染验收/暂停/恢复按钮。
  - 「最近产物」不新造分区：把 overview 的 `recent_artifacts` 中 `source_session === 当前 sessionId` 的路径、及当前群正式事项 `artifact_paths` 合并进既有产物分区的路径集合（去重），由既有 `SessionArtifactList` 与空状态文案统一渲染；既有 `diskArtifactPaths` 逻辑保持不变。
  - 刷新跟随既有摘要区打开状态与轮询节奏（与事项区同频 5s），不新增独立定时器。
- `desktop/src/components/work-panel/summary-sections.ts`：`SummarySectionId` 新增 `"recentTasks"`，同步 `COLLAPSED_SUMMARY_SECTIONS`、`contentDrivenOpenSections` 入参/返回与 `WorkPanel` 初始化对象；内容到达自动展开口径为「有最近任务行时展开（受 pinned 规则约束）」。
- `desktop/src/components/work-panel/panel-task-feed.ts`（新建）：纯函数 `filterPanelTasks(rows, groupId, scope)` 与 `collectPanelArtifactPaths(overview, groupId, sessionId)`，供面板渲染与单测共用，不引入 React。
- `desktop/src/components/work-panel/WorkPanel.test.tsx`（文件不存在则新建同名测试文件）：用纯函数夹具覆盖筛选口径、产物合并与空状态判定，另以组件级断言覆盖动作门槛（正式行有、非正式行无）。

### Out of scope

- 不修改 `WorkPanel.tsx` 既有官方未提交逻辑与其非摘要区行为；不改终端、文件、子智能体等既有页签。
- 不改 `ChatPane.tsx`（W2 已完成部分保持不动）。
- 不新增任务登记/新建入口；右侧面板只读展示，登记仍走任务总览页。

## 4. 契约引用

实现主规划 **C-04** 的右侧面板部分：

- 数据源唯一为 `GET /api/teams/{team_id}/overview`（主规划 `C-01`/`C-02` 字段）；筛选语义：「由我发起」=`initiator_kind === "human"`。
- 正式事项动作门槛：仅 `source === "work_item"` 渲染动作，和任务总览页（POV-02）完全一致。

## 5. 改动清单

### 5.1 右侧工作面板（POV-03 · Muse Ember 1.1）

- `desktop/src/components/work-panel/WorkPanel.tsx`：新增最近任务/最近产物两个分区及其数据加载与筛选；实施前先以 `git diff -- desktop/src/components/work-panel/WorkPanel.tsx` 记录既有未提交 hunk，完成后逐 hunk 核对保全，只允许新增 hunk。
- `desktop/src/components/work-panel/WorkPanel.test.tsx`：新增用例覆盖「由我发起」筛选、跨来源行渲染、正式行动作门槛、空状态文案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 群聊窗格打开右侧摘要区，THEN「最近任务」展示当前群的统一任务行（含运行中聊天任务），并可切换「由我发起」只看自己发起的任务。
  - AC-1.1：`WorkPanel.test.tsx` 以含一条讨论组运行中聊天任务和一条自己发起事项的 overview 夹具断言默认两行可见、切到「由我发起」后口径正确。
- **FR-2**：WHEN 当前会话产生过产物，THEN「最近产物」展示该会话产物路径；无产物时显示空状态文案且不报错。
  - AC-2.1：`WorkPanel.test.tsx` 断言有产物与空状态两种渲染。
- **NFR-1**：`WorkPanel.tsx` 既有未提交改动逐 hunk 保全；既有终端/文件/子智能体页签行为不变。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/components/work-panel/WorkPanel.test.tsx src/components/teams/project-space.test.tsx)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/components/work-panel/WorkPanel.test.tsx src/components/teams/project-space.test.tsx)`

## 8. 回滚方式

仅回退新增两个分区与对应测试即可；无状态迁移。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/components/work-panel/WorkPanel.tsx
desktop/src/components/work-panel/WorkPanel.test.tsx
desktop/src/components/work-panel/panel-task-feed.ts
desktop/src/components/work-panel/summary-sections.ts
```

- 不得碰的文件或函数：`WorkPanel.tsx` 中既有未提交逻辑、终端/文件/子智能体页签、`ChatPane.tsx`。
- 清单以外的改动一律先问用户。
