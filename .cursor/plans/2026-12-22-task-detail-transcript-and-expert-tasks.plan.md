# task-detail-transcript-and-expert-tasks

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: single

**起草时核对过的仓库状态：** `feat/near-team-workspace` `582c6f883`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。`WorkPanel.tsx` 存在用户既有 9 个未提交 hunk，实施必须保全。

---

## 1. Goal

全面升级项目任务的收录范围与右侧展示体验：
1. 归属于项目数字专家的独立执行会话与委派会话（不仅限群聊）只要有真实执行或委派记录即自动纳入项目任务列表；
2. 移除任务列表行里生硬的「图任务 / 正式事项 / 聊天任务」徽标胶囊，保留最前方的状态圆点并将专家头像与专家名称前置；
3. 右侧任务详情真实加载该任务的指令、执行过程/耗时与 Markdown 产出正文（不再只是干元数据与 UUID）。

## 2. 根因与证据

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 任务源仅匹配 `avatar_id.startswith("group:")`，项目专家的 1:1 与 `[委派]` 会话（如阮和鸣「黑悟空音效方案」会话 `c61dd645`）被全部忽略 | `agenticx/team/task_feed.py` `build_team_overview` 会话过滤循环；`agenticx/studio/team_routes.py` `execution_evidence_by_session` 仅扫 `running` 会话 | 606–620 / 452–490 |
| 三处任务列表在标题前/下展示「图任务」等技术来源徽标，且未展示专家头像与前置专家名 | `desktop/src/components/work-panel/WorkPanel.tsx:3830-3846`；`ProjectOverviewPanel.tsx:222-246`；`ProjectTasksBoard.tsx:345-400` | 3830 / 222 / 345 |
| 右侧任务详情只渲染快照元数据（原始 `open`、长 UUID、重复的「执行证据」三行），从未请求 `GET /api/session/messages` 或渲染助手正文 | `desktop/src/components/work-panel/WorkPanel.tsx` `selectedPanelTask` 渲染块 | 3628–3775 |

## 3. In scope / Out of scope

### In scope

- **后端（专家任务纳入）**：
  - `agenticx/team/task_feed.py`：
    - 新增 `normalize_expert_session(session, *, has_execution_evidence)`：识别属于项目专家成员的 1:1/委派会话，满足「委派标识（`[委派]` 标题前缀或 `parent_session_id` 非空）或有执行证据」时产出 `source: "expert_session"` 的 `UnifiedTaskRow`；标题清理 `[委派]` 前缀与意外落盘的 `<think>...</think>`（含未闭合 `<think>` 片段），状态映射 `running→in_progress, idle→done, interrupted/failed→stopped`。纯闲聊且无证据不入表。
    - `build_team_overview` 新增可选参数 `member_avatar_ids: Iterable[str] | None = None`，遍历 `sessions` 时除群会话外，对 `avatar_id in member_avatar_ids` 且未在 `graph_session_ids` 中的会话调用 `normalize_expert_session`。
  - `agenticx/studio/team_routes.py`：overview 路由收集项目 `agent` 成员的 `avatar_id` 集合传入 `build_team_overview`；扫描执行证据时同时覆盖运行中会话与属于项目专家成员的历史会话。
  - `tests/test_team_task_feed.py`：补专家委派/执行会话入表、纯闲聊不入表、`<think>` 标题清洗与状态映射测试。
- **前端（列表视觉升级 + 真实执行详情）**：
  - `desktop/src/components/teams/api.ts`：`UnifiedTaskRow.source` 联合新增 `"expert_session"`。
  - `desktop/src/utils/task-detail.ts` + `task-detail.test.ts`：`TaskDetailSource` 同步新增 `"expert_session"`；新增纯函数 `extractTaskTranscript(messages, ref, graphRun)`（提取指令、时间、最终助手 Markdown 产出并剥离 `<think>`、折叠过程步骤与耗时 `formatTaskElapsed`）。
  - `desktop/src/components/work-panel/TaskExecutionDetail.tsx`（新建）+ `TaskExecutionDetail.test.tsx`（新建）：在右侧面板呈现任务详情——顶栏（返回 + 状态点 + `ChatImAvatar` 头像 + 专家名 + 中文状态）、指令卡（`我 → 专家` + 超过 4 行折叠展开 + 时间）、默认折叠的执行过程/耗时条、真实 `ReactMarkdown + remarkGfm` 正文结果、产物可点击列表、底部「添加到当前对话 / 在所属会话继续 / 在事项区处理」动作。
  - `desktop/src/components/work-panel/WorkPanel.tsx`（仅叠加，保全用户既有 9 个未提交 hunk）：
    - 选中任务详情替换为渲染 `<TaskExecutionDetail ... />`（传入 `apiBase`、`apiToken`、预览回调与引用/续聊回调）；
    - 最近任务与本会话任务列表行移除「图任务」等技术来源徽标，改为「状态圆点 + `ChatImAvatar` 头像 + 专家名 + 标题」，悬停展示快捷「添加到对话」图标按钮。
  - `desktop/src/components/teams/ProjectOverviewPanel.tsx`、`desktop/src/components/teams/ProjectTasksBoard.tsx`、`desktop/src/components/teams/project-space.test.tsx`：移除「图任务」徽标胶囊，统一为「状态圆点 + `ChatImAvatar` 头像 + 专家名称 + 标题」（表格视图「来源」列改为「专家 / 负责人」或去掉生硬技术词），同步更新测试断言。

### Out of scope

- 不改后端 `GET /api/session/messages` 或 `GET /api/graph/runs/{run_id}` 的既有响应格式。
- 不改 `ChatPane.tsx`、`WorkPanel.tsx` 中用户的既有未提交改动。
- 不改 locale 文件（新增前端文案用 `t(key, { defaultValue: "..." })`）。

## 4. 契约引用

扩展主规划 `2026-12-22-project-overview-task-feed-master` 的 C-01：
- `UnifiedTaskRow.source` 枚举扩展为 `"work_item" | "flow_run" | "graph_run" | "chat_session" | "expert_session"`。
- 专家会话入表仍严格遵守「真干活才入表」校准：仅委派会话或具备工具/子任务执行证据的会话入表。

## 5. 改动清单

- 后端：`agenticx/team/task_feed.py`、`agenticx/studio/team_routes.py`、`tests/test_team_task_feed.py`。
- 前端：`desktop/src/components/teams/api.ts`、`desktop/src/utils/task-detail.ts`、`desktop/src/utils/task-detail.test.ts`、`desktop/src/components/work-panel/TaskExecutionDetail.tsx`、`desktop/src/components/work-panel/TaskExecutionDetail.test.tsx`、`desktop/src/components/work-panel/WorkPanel.tsx`、`desktop/src/components/teams/ProjectOverviewPanel.tsx`、`desktop/src/components/teams/ProjectTasksBoard.tsx`、`desktop/src/components/teams/project-space.test.tsx`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 项目专家拥有委派会话或具备真实执行证据的 1:1 会话，THEN `GET /api/teams/{team_id}/overview` 将其归一化为 `source="expert_session"` 任务行并清洗 `[委派]` 与 `<think>` 标题杂质；无证据的普通单聊不入表。
  - AC-1.1：`tests/test_team_task_feed.py` 断言委派会话与有证据会话入表、纯闲聊忽略、`<think>` 标题清洗及 `running/idle/interrupted` 状态映射正确。
- **FR-2**：WHEN 展示项目任务列表（右侧面板、项目概览、任务总览），THEN 不再出现「图任务」等技术徽标胶囊，保留最前状态圆点并在标题前展示专家头像与专家名称。
  - AC-2.1：`project-space.test.tsx` 与 `TaskExecutionDetail.test.tsx` 断言列表与详情不出现「图任务」胶囊，专家名与状态点可见。
- **FR-3**：WHEN 点击任务打开右侧详情，THEN 真实拉取会话消息并渲染任务指令卡、默认折叠的耗时/步骤条与 Markdown 产出正文，且底部「添加到当前对话」「在所属会话继续」按钮可用。
  - AC-3.1：`task-detail.test.ts` 覆盖 `extractTaskTranscript`（指令、正文剥离 `<think>`、耗时与步骤）；`TaskExecutionDetail.test.tsx` 断言加载消息后真实渲染指令、Markdown 产出与底部按钮回调。
- **NFR-1**：`WorkPanel.tsx` 用户既有 9 个未提交 hunk 零缺失；全量相关 pytest/vitest 与 `vite build` 通过。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_team_task_feed.py tests/test_team_api.py tests/test_team_project_groups.py -q
(cd desktop && npx vitest run src/utils/task-detail.test.ts src/components/work-panel/TaskExecutionDetail.test.tsx src/components/work-panel/WorkPanel.test.tsx src/components/teams/project-space.test.tsx)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_task_feed.py -q && (cd desktop && npx vitest run src/utils/task-detail.test.ts src/components/work-panel/TaskExecutionDetail.test.tsx src/components/work-panel/WorkPanel.test.tsx src/components/teams/project-space.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退；新增 `expert_session` 为只读派生行，不改任何落盘文件。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/task_feed.py
agenticx/studio/team_routes.py
tests/test_team_task_feed.py
desktop/src/components/teams/api.ts
desktop/src/utils/task-detail.ts
desktop/src/utils/task-detail.test.ts
desktop/src/components/work-panel/TaskExecutionDetail.tsx
desktop/src/components/work-panel/TaskExecutionDetail.test.tsx
desktop/src/components/work-panel/WorkPanel.tsx
desktop/src/components/teams/ProjectOverviewPanel.tsx
desktop/src/components/teams/ProjectTasksBoard.tsx
desktop/src/components/teams/project-space.test.tsx
```

- 不得碰的文件或函数：`ChatPane.tsx`、`WorkPanel.tsx` 中用户既有未提交改动、后端消息/图接口响应格式、locale 文件。
- 清单以外的改动一律先问用户。
