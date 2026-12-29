# psa-02-super-agent-chat

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-24-project-super-agent-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `aa0a5764f`（依赖 W1 `psa-01`），2026-12-24。`ChatPane.tsx` 存在用户 16 个未提交 hunk，实施必须逐行保全。

---

## 1. Goal

为每个个人项目配备可真实对话的专属 Super Agent（默认「团队助理」，可随时改名）：
1. 后端提供幂等的 `POST /api/teams/{team_id}/assistant/session` 创建/返回 `avatar_id = "team-pm:<team_id>"` 专属会话并写入开场欢迎与关联仓库引导卡；
2. `/api/chat` 为 `team-pm:<team_id>` 注入项目上下文与 3 个对话式项目管理工具（改目标/规范/改名、关联仓库/目录、扫描组队）；
3. 前端建项后直达团队助理 1:1 聊天（支持开场内嵌「关联代码仓库 / 本地目录」+「跳过」卡片），并在侧栏项目树置顶「团队助理 · Super Agent」。

## 2. 根因与证据

对应主规划 `G-02`（契约 `C-02`、`C-03`）。

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 新建项目成功后仅切到 `PersonalProjectWorkspace` 静态工牌页，没有直接进入可聊天的团队助理 1:1 会话 | `desktop/src/components/teams/TeamSpaceView.tsx` `onCreatedPersonal` | 55–59 |
| `server.py` `/api/chat` 未对 `team-pm:<team_id>` 注入项目上下文与项目管理工具 | `agenticx/studio/server.py` Meta-Agent 分支 `build_meta_agent_system_prompt` | 5407–5425 |

## 3. In scope / Out of scope

### In scope

- **后端（W2-Backend）**：
  - `agenticx/team/project_manager.py`（新建）：
    - `TEAM_PM_PREFIX = "team-pm:"`、`parse_team_pm_avatar_id(avatar_id) -> str | None`；
    - `PROJECT_MANAGER_TOOLS`：3 个严格锁定到当前会话 `team_id` 的 OpenAI function 工具定义：
      1. `project_update_profile`（`description?`, `norms?`, `assistant_name?`）
      2. `project_bind_repo`（`path`, `kind?`）
      3. `project_assemble_team`（`repo_path?`, `goal?`, `apply?`）
    - `dispatch_project_manager_tool(name, arguments, *, team_id, team_registry, avatar_registry, group_registry) -> str`；
    - `build_project_manager_prompt_block(team_id, *, team_registry, group_registry) -> str`（注入项目名称、目标、规范、已关联仓库、团队助理名、成员角色、项目群列表与对话式协助指引）；
    - `build_project_onboarding_messages(team, assistant_name) -> list[dict]`（生成项目经理开场问候消息，附 `metadata.project_onboarding`）。
  - `agenticx/studio/team_routes.py`：新增 `POST /api/teams/{team_id}/assistant/session`（幂等：复用已存且有效的 `team.assistant.session_id`，否则经 `app.state.session_manager` 创建 `avatar_id = f"team-pm:{team_id}"` 会话、写入开场消息、落盘 `session_id` 到 `team.assistant` 并返回）。
  - `agenticx/studio/server.py`（最小精准插入）：
    - 当 `active_avatar_id` 命中 `parse_team_pm_avatar_id` 时：
      - 在 Meta-Agent `sys_prompt` 末尾追加 `build_project_manager_prompt_block(...)`；
      - 工具集合追加 `PROJECT_MANAGER_TOOLS`；
    - 在 `agenticx/runtime/meta_tools.py` `dispatch_meta_tool` 中，当工具名属于 `PROJECT_MANAGER_TOOLS` 时从 `session.bound_avatar_id` / `session.avatar_id` 解析 `team_id` 并转发给 `dispatch_project_manager_tool`（绝不接受参数传 `team_id` 防越权！）。
  - `tests/test_project_manager.py`（新建）：覆盖 `team-pm:` 解析、3 个工具改目标/规范/改名/绑仓库/组队、跨项目防越权、以及 `POST /api/teams/{team_id}/assistant/session` 幂等性与开场消息测试。
- **前端（W2-Frontend）**：
  - `desktop/src/components/teams/api.ts`：新增 `ensureTeamAssistantSession(apiToken, teamId)`。
  - `desktop/src/hooks/usePaneNavigation.ts`：新增 `openTeamAssistantPane(team: { id: string; name: string; avatar_url?: string; assistant?: { name?: string; session_id?: string } })`——调用 `ensureTeamAssistantSession` 拿到 `session_id` 与 `assistant_name`，以 `avatarId = "team-pm:<team.id>"` 打开/聚焦专属 1:1 聊天窗格并切到 `mainView: "chat"`！
  - `desktop/src/components/teams/TeamSpaceView.tsx`：`onCreatedPersonal` 创建成功后直接调用 `openTeamAssistantPane(created)` 进入与团队助理的 1:1 对话（不再停留在静态页）！
  - `desktop/src/components/sidebar/SidebarSpaces.tsx`：在每个个人项目展开后的群列表最上方，置顶渲染「`[头像] 团队助理  Super Agent`」行（若自定义了 `assistant.name` 则显示自定义名如「团长」），点击调用 `openTeamAssistantPane(proj)`！
  - `desktop/src/components/messages/ProjectOnboardingCard.tsx`（新建）+ `ProjectOnboardingCard.test.tsx`（新建）：当 `ChatPane` 渲染含 `metadata.project_onboarding` 的开场消息时，在气泡下方呈现干净的交互动作卡——「关联代码仓库 / 本地目录」（调用 `chooseDirectory` 选目录并调用 `updateTeam` 追加 `repo_bindings`，成功后展示已关联状态并向团队助理发一条确认消息触发组队建议）+「跳过」按钮！
  - `desktop/src/components/ChatPane.tsx`（精准叠加，保全 16 个用户基线 hunk）：渲染 `ProjectOnboardingCard` 并处理 `team-pm:` 窗格顶栏身份显示（显示团队助理名与 `Super Agent` 标识，不误标为普通分身）。

### Out of scope

- 不在 W2 改四栏「项目配置」页面（归 W3 `psa-03`）。
- 不修改 `WorkPanel.tsx` 与 locale 文件。

## 4. 契约引用

实现主规划 **C-02** 与 **C-03**。

## 5. 改动清单

- 后端：`agenticx/team/project_manager.py`、`agenticx/runtime/meta_tools.py`、`agenticx/studio/team_routes.py`、`agenticx/studio/server.py`、`tests/test_project_manager.py`。
- 前端：`desktop/src/components/teams/api.ts`、`desktop/src/hooks/usePaneNavigation.ts`、`desktop/src/components/teams/TeamSpaceView.tsx`、`desktop/src/components/sidebar/SidebarSpaces.tsx`、`desktop/src/components/messages/ProjectOnboardingCard.tsx`、`desktop/src/components/messages/ProjectOnboardingCard.test.tsx`、`desktop/src/components/ChatPane.tsx`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 调用 `POST /api/teams/{team_id}/assistant/session`，THEN 首次创建 `team-pm:<team_id>` 专属会话并写入开场引导消息，再次调用幂等返回同一会话 ID。
  - AC-1.1：`tests/test_project_manager.py` 断言首次 `created=True`、开场消息含 `project_onboarding`、二次调用返回同 `session_id` 且 `created=False`。
- **FR-2**：WHEN 团队助理调用 `project_update_profile`、`project_bind_repo` 或 `project_assemble_team`，THEN 严格只修改当前会话绑定的 `team_id` 并持久化到 `team.yaml`，对普通会话调用明确拒绝。
  - AC-2.1：`tests/test_project_manager.py` 断言 3 个工具落盘成功、普通非 `team-pm:` 会话被拒绝。
- **FR-3**：WHEN 新建项目完成或点击侧栏项目树置顶的「团队助理 · Super Agent」，THEN 直接打开该项目的团队助理 1:1 聊天窗格，展示开场气泡与「关联代码仓库 / 本地目录」+「跳过」操作卡。
  - AC-3.1：`ProjectOnboardingCard.test.tsx` 与 `SidebarSpaces.test.tsx` 断言卡片关联/跳过动作与侧栏置顶项点击回调。
- **NFR-1**：修改 `server.py` 后隔离临时 `HOME` 冷启动冒烟通过；`ChatPane.tsx` 用户既有 16 个未提交 hunk 零缺失。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_project_manager.py tests/test_team_api.py -q
(cd desktop && npx vitest run src/components/messages/ProjectOnboardingCard.test.tsx src/components/sidebar/SidebarSpaces.test.tsx src/components/teams/project-space.test.tsx && npx vite build)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_project_manager.py tests/test_team_api.py -q && (cd desktop && npx vitest run src/components/messages/ProjectOnboardingCard.test.tsx src/components/sidebar/SidebarSpaces.test.tsx src/components/teams/project-space.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退；`team-pm:<id>` 会话独立隔离，不影响普通历史会话。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/project_manager.py
agenticx/runtime/meta_tools.py
agenticx/studio/team_routes.py
agenticx/studio/server.py
tests/test_project_manager.py
desktop/src/components/teams/api.ts
desktop/src/hooks/usePaneNavigation.ts
desktop/src/components/teams/TeamSpaceView.tsx
desktop/src/components/sidebar/SidebarSpaces.tsx
desktop/src/components/sidebar/SidebarSpaces.test.tsx
desktop/src/components/messages/ProjectOnboardingCard.tsx
desktop/src/components/messages/ProjectOnboardingCard.test.tsx
desktop/src/components/ChatPane.tsx
```

- 不得碰的文件：`WorkPanel.tsx`、locale 文件、`ChatPane.tsx` 用户既有 16 个未提交 hunk。
- 清单以外的改动一律先问用户。
