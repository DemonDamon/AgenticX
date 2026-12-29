# task-tab-w1-agent-loop-and-files

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: single

**起草时核对过的仓库状态：** `feat/near-team-workspace` `2e2d197e1`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。`WorkPanel.tsx` 存在用户既有 9 个未提交 hunk，实施必须逐行保全。

---

## 1. Goal

1. 修复未完成图任务被误判为「已完成」的状态 Bug；
2. 后端新增只读 `GET /api/sessions/{session_id}/task-bundle` 接口，返回会话真实的 `tool_call_observations.json` 执行步骤与工作区/任务空间文件列表；
3. 将右侧 `WorkPanel` 任务详情升级为**顶部独立可关闭 Tab（`WorkPanelTabKind = "task"`）**，呈现完整的单任务对话视图：发起方 → 专家来源标、可折叠指令气泡、真实 Agent Loop 耗时与工具步骤、Markdown 正文（运行中实时刷新、中断态清晰提示）、右上角可滑出的右侧「文件」面板，以及底部直接追问输入框。

## 2. 根因与证据

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `normalize_graph_run` 将 `idle/interrupted/failed` 全部收敛为 `done`，导致中断未产出回复且节点仍为 `ready` 的 `chengfeng` 被标成绿色「已完成」 | `agenticx/team/task_feed.py` `normalize_graph_run` | 352–365 |
| `WorkPanel` 已有 `previewTabs` / `scratchChats` 多 Tab 顶栏机制，但任务详情此前塞在「最近任务」手风琴内部，视野窄、看不到完整 Agent Loop、无法侧看文件也不能就地追问 | `desktop/src/components/work-panel/WorkPanel.tsx` `WorkPanelTabKind` / `previewTabs` / `selectedPanelTask` | 681–691 / 3368–3430 / 3628 |
| 会话级 `tool_call_observations.json` 与 `taskspaces/<sid>/default` 文件列表尚未向任务详情暴露只读读取端点 | `agenticx/studio/server.py` `list_taskspace_workspaces` 附近 | 8350–8365 |

## 3. In scope / Out of scope

### In scope

- **后端（W1-Backend）**：
  - `agenticx/team/task_feed.py`：`normalize_graph_run` 修复状态判断：
    - `session` 运行中 → `"in_progress"`；
    - `raw_status in _GRAPH_DONE` → `"done"`；
    - `raw_status in _GRAPH_STOPPED` → `"stopped"`；
    - `session` 的 `execution_state in {"interrupted", "failed"}` → `"stopped"`（绝不标 `done`）；
    - `session` 的 `execution_state == "idle"`：仅当所有 `kind == "task"` 节点状态均在 `{"done", "completed", "succeeded"}` 时标 `"done"`，否则（例如节点仍是 `"ready"` / `"running"` / `"pending"`）标 **`"stopped"`**（已中断/未完成）；
    - 无会话时保持 `"review"`。
  - `agenticx/studio/server.py`：在 `list_taskspace_workspaces` 附近精确新增只读路由 `GET /api/sessions/{session_id}/task-bundle`（校验 `_check_token`）：
    - `execution_state`：该会话当前归一状态；
    - `observations`：读取 `~/.agenticx/sessions/<sid>/tool_call_observations.json`（基于 `manager._sessions_root`），返回安全列表（每项保留 `timestamp`, `tool_name`, `result_summary`, `success`, `elapsed_ms`, `turn_index`）；
    - `files`：扫描该会话关联的 `taskspaces` 目录（默认 `~/.agenticx/taskspaces/<sid>/default` + `manager.list_taskspaces(sid)` 中的本地目录，单根最多扫描 150 个非隐藏/非 `node_modules` 文件，按修改时间倒序，返回 `{ name, path, relative_path, size, modified_at, is_dir }`）。
    - 不改 `server.py` 顶层 import 与既有路由；改完须用隔离临时 `HOME` 执行 `agx serve` 冷启动冒烟。
  - `tests/test_team_task_feed.py` + `tests/test_session_task_bundle.py`（新建）：覆盖状态修复（中断/节点仍 `ready` 均标 `stopped`，全节点 `completed` 标 `done`）与 `task-bundle` 观测/文件返回测试。
- **前端（W1-Frontend）**：
  - `desktop/src/utils/task-detail.ts` + `task-detail.test.ts`：
    - 扩展 `extractTaskTranscript` 支持真实 `observations` 参数（把每条 `tool_call_observations` 归一成 `{ toolName, summary, success, elapsedMs, timestamp }` 结构化步骤，并用观测总耗时或首末时间戳计算精确 `elapsedMs`）；
    - 新增 `formatTaskStatusLabel` 对中断态保持清晰中文（「已完成 / 进行中 / 待确认 / 已中断」）。
  - `desktop/src/components/work-panel/TaskExecutionDetail.tsx` + `TaskExecutionDetail.test.tsx`：
    - 升级为全高独立任务 Tab 视图（适配独立 Tab 容器，不再依赖折叠手风琴）：
      1. 顶栏：左侧状态点 + 任务标题；右侧「引用到主对话」图标钮 + **「文件」抽屉切换钮**（`FolderTree` / `Files` 图标）；
      2. 可切换的右侧分栏「文件」抽屉：展示 `task-bundle` 返回的文件列表（含关键词搜索过滤、空状态提示「该任务尚未生成文件」，点击文件直接走 `onOpenArtifact` 在工作台预览）；
      3. 来源标行：`[发起方头像] 发起方 → [专家头像] 专家名`（若为 Near/组长委派显示 `Near`，用户直发显示 `我`）；
      4. 指令气泡（超 4 行默认折叠 +「展示更多/收起」+ 时间戳）；
      5. 真实 Agent Loop 折叠条（`任务耗时 Xm Ys · N 次工具调用 >`），展开显示每步工具名、成功/失败圆点、耗时 ms 与紧凑结果摘要；
      6. Markdown 执行结果正文（运行中每 3 秒静默轮询刷新；中断且无终答时明确显示「任务在完成前已中断（已执行 N 步工具调用），可在下方继续」）；
      7. **底部直接追问输入框**：有 `sessionId` 且 `apiBase` 时，用户输入追问按 Enter / 点发送直接向 `POST ${apiBase}/api/chat`（群聊带 `async_dispatch: true` 与 `group_id`，单聊正常发送）续跑并立即刷新该任务 Tab！
  - `desktop/src/components/work-panel/WorkPanel.tsx`（仅叠加，保全用户既有 9 个未提交 hunk）：
    - `WorkPanelTabKind` 新增 `"task"`，新增 `taskTabs` / `activeTaskTabId` 状态与 `openTaskTab(ref)` / `closeTaskTab(id)`；
    - 顶部 Tab 条渲染 `taskTabs`（格式：`[状态点] 任务标题 ✕`，与 `previewTabs` / `scratchChats` 同样式）；
    - 点击「最近任务」/「本会话任务」行、或收到 `taskDetailRequest`（来自项目概览 / 任务总览 / 主对话胶囊）时，直接 `openTaskTab(ref)` 并切到 `activeKind = "task"`（不再把详情塞在「最近任务」手风琴内部！）；
    - `hasAnyTab`、`resolveFallbackKind` 与 body 渲染接入 `activeKind === "task"`，渲染全高 `<TaskExecutionDetail ... />`。

### Out of scope

- 主对话内行内任务胶囊（归 W2 `2026-12-22-task-tab-w2-inline-chat-pills.plan.md`）。
- 不修改 `ChatPane.tsx`、不修改 locale 文件、不修改用户既有未提交改动。

## 4. 契约引用

- `GET /api/sessions/{session_id}/task-bundle` 返回：`{ ok: true, session_id, execution_state, observations: [{ timestamp, tool_name, result_summary, success, elapsed_ms, turn_index }], files: [{ name, path, relative_path, size, modified_at, is_dir }] }`。
- `WorkPanelTabKind` 增加 `"task"`，所有 `switch (kind)` 保持 `never` 穷举。

## 5. 改动清单

- 后端：`agenticx/team/task_feed.py`、`agenticx/studio/server.py`、`tests/test_team_task_feed.py`、`tests/test_session_task_bundle.py`。
- 前端：`desktop/src/utils/task-detail.ts`、`desktop/src/utils/task-detail.test.ts`、`desktop/src/components/work-panel/TaskExecutionDetail.tsx`、`desktop/src/components/work-panel/TaskExecutionDetail.test.tsx`、`desktop/src/components/work-panel/WorkPanel.tsx`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 图任务所属会话被中断、失败，或会话已空闲但图任务节点仍停留在 `ready`/`running`，THEN `normalize_graph_run` 返回 `status="stopped"`，绝不标为 `"done"`；全任务节点已 `completed` 或图 `raw_status` 已终态时仍标 `"done"`。
  - AC-1.1：`tests/test_team_task_feed.py` 断言 `interrupted`、`failed` 及 `idle + ready` 节点均返回 `"stopped"`；全 `completed` 节点返回 `"done"`。
- **FR-2**：WHEN 客户端请求 `GET /api/sessions/{sid}/task-bundle`，THEN 返回该会话真实的 `observations` 数组与任务空间 `files` 数组。
  - AC-2.1：`tests/test_session_task_bundle.py` 验证观测 JSON 读取、文件扫描与不存在文件时的优雅空列表返回。
- **FR-3**：WHEN 用户点击任意任务，THEN `WorkPanel` 在顶部 Tab 条打开独立可关闭的任务 Tab，展示发起方 → 专家来源标、可折叠指令卡、真实工具调用耗时与步骤、Markdown 结果、右侧可切换「文件」抽屉与底部直接追问输入框。
  - AC-3.1：`TaskExecutionDetail.test.tsx` 与 `task-detail.test.ts` 断言真实观测步骤展示、文件抽屉开关与搜索、中断态提示、底部输入框发送请求。
- **NFR-1**：修改 `server.py` 后隔离临时 `HOME` 冷启动冒烟通过；`WorkPanel.tsx` 用户既有 9 个未提交 hunk 零缺失。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_team_task_feed.py tests/test_session_task_bundle.py -q
(cd desktop && npx vitest run src/utils/task-detail.test.ts src/components/work-panel/TaskExecutionDetail.test.tsx src/components/work-panel/WorkPanel.test.tsx && npx vite build)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_task_feed.py tests/test_session_task_bundle.py -q && (cd desktop && npx vitest run src/utils/task-detail.test.ts src/components/work-panel/TaskExecutionDetail.test.tsx src/components/work-panel/WorkPanel.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退；只读接口与纯 UI Tab 扩展无落盘结构变更。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/task_feed.py
agenticx/studio/server.py
tests/test_team_task_feed.py
tests/test_session_task_bundle.py
desktop/src/utils/task-detail.ts
desktop/src/utils/task-detail.test.ts
desktop/src/components/work-panel/TaskExecutionDetail.tsx
desktop/src/components/work-panel/TaskExecutionDetail.test.tsx
desktop/src/components/work-panel/WorkPanel.tsx
```

- 不得碰的文件或函数：`ChatPane.tsx`（归 W2）、locale 文件、`WorkPanel.tsx` 用户既有 9 个未提交 hunk。
- 清单以外的改动一律先问用户。
