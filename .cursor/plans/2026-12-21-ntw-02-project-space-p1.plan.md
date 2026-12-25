# ntw-02-project-space-p1

Planned-with: Gemini Neon
Suggested-Impl-Model: Gemini Neon
Plan-Kind: sub
Parent-Plan: 2026-12-20-near-team-workspace-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `c66af2c9c`，2026-12-21。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

把「团队空间」升级为统一的「项目空间」：进入默认展示个人项目与协作项目总览首页及醒目的 `+ 新建项目`，新建个人项目自动 1:1 绑定专属本机群聊，进入个人项目提供「对话 / 任务总览 / Agent Flow / 产物空间 / 项目配置」5-Tab 工作台。

## 2. 根因与证据

对应主规划 `G-04`、`G-06`。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 侧栏仍叫「团队空间」 | `desktop/locales/zh/sidebar.json` `nav.teams` | 8 |
| 顶部叠加两层 Tab，且自动跳入上次本机团队的 Flow 列表 | `desktop/src/components/teams/TeamSpaceView.tsx` `TeamSpaceView`、`LocalTeamWorkspace.loadList` | 67–146 |
| `Team` 无 `group_id`，新建本机团队不会创建群聊 | `agenticx/team/registry.py` `Team`、`create_team`；`agenticx/studio/team_routes.py` `create_team` | 84–99、456–495；112–128 |
| 群级事项、流程运行记录、团队产物接口均已存在但未收口进项目工作台 | `agenticx/studio/server.py` `/api/groups/{group_id}/work-items`、`agenticx/studio/flow_routes.py` `/api/flows/runs`、`agenticx/studio/artifact_routes.py` `/api/teams/{team_id}/artifacts` | 8752；79；58 |

## 3. In scope / Out of scope

### In scope

- `agenticx/team/registry.py`：`Team.group_id` 可选字段（为空时不输出到 `to_dict()`）、`create_team` / `update_team` 支持 `group_id`。
- `agenticx/studio/team_routes.py`：`POST /api/teams` 支持 `auto_create_group: true` 自动创建并绑定 1:1 本机群聊；新增 `POST /api/teams/{team_id}/ensure-group`；增删 agent 成员及重命名时同步对应群聊。
- `tests/test_team_project_binding.py`：后端 1:1 绑定、幂等 ensure-group、成员与名称同步及既有接口兼容测试。
- `desktop/locales/{zh,en}/{sidebar,workspace}.json`：侧栏文案「项目空间」/ `Projects` 及项目空间总览、5-Tab、任务总览、产物空间文案。
- `desktop/src/components/teams/api.ts`：`Team.group_id?: string`、`createTeam` 支持 `auto_create_group`、新增 `ensureTeamGroup`、`listTeamArtifacts`、`getTeamArtifactContent`。
- `desktop/src/components/teams/TeamSpaceView.tsx` + 拆分组件（`ProjectSpaceHome.tsx`、`PersonalProjectWorkspace.tsx`、`ProjectTasksBoard.tsx`、`ProjectArtifactsPanel.tsx`）：总览首页（全部 / 个人项目 / 协作项目 + 搜索 + `+ 新建项目` + 存量群聊兼容）与个人项目 5-Tab 工作台。
- `desktop/src/components/teams/SharedTeamWorkspace.tsx`：支持可选 `initialTeamId` 和 `onBackToOverview` 回调，使协作共享团队从总览进入后能一键回到项目空间首页。
- 更新既有侧栏与团队空间测试，新增项目空间总览、任务看板和产物空间测试。

### Out of scope

- 不改动 `agenticx/studio/server.py`、`enterprise/` 后端与数据库迁移。
- 不做 P2 的「对话内嵌右侧工牌工作台抽屉」和 P3 的「跨项目全局任务看板」「规范/仓库/云环境执行接线」。
- 不自动合并或上传任何本机团队、群聊或个人会话数据到企业云端。

## 4. 契约引用

实现主规划 **C-05**：

- 侧栏 `nav.teams` 展示为「项目空间」/ `Projects`，内部 `mainView` 保持 `"teams"`。
- `Team.group_id: str = ""`；`Team.to_dict()` 仅当 `self.group_id` 非空时包含 `"group_id"`，保证 `tests/test_team_registry.py` 与 `tests/test_team_api.py` 既有精确键断言 100% 兼容。
- `POST /api/teams` 接受可选 `auto_create_group: bool`（默认 `false`）和 `group_id: str`（默认 `""`）。当 `auto_create_group` 为 `true` 且 `scope == "local"` 且 `app.state.group_registry` 可用且 `group_id` 为空时，自动创建同名 `GroupChatConfig(routing="intelligent")` 并写入 `team.group_id`。
- `POST /api/teams/{team_id}/ensure-group`（body 可选 `{actor}`）：仅团队创建者（403 `mentor_permission_denied`）；团队不存在返回 404 `team_not_found`；若 `team.group_id` 已指向存在的群聊则幂等返回 `{"team": ..., "group": ...}`；否则新建群聊（带上已有 agent 成员的 `avatar_id`），持久化 `team.group_id` 并返回。
- 个人项目 5-Tab：`dialogue`（对话）、`tasks`（任务总览：看板 / 表格双视图，真实数据来自 `/api/groups/{group_id}/work-items` + `/api/flows/runs?team_id=...`）、`flows`（Agent Flow）、`artifacts`（产物空间：`/api/teams/{team_id}/artifacts` + `/content`）、`settings`（项目配置：左分栏）。

## 5. 改动清单

### 5.1 `agenticx/team/registry.py`

- 位置：`class Team`、`TeamRegistry.create_team`、`TeamRegistry.update_team`
- 改之前：`Team` 无 `group_id`，`update_team` 允许字段仅 5 个。
- 改之后：`Team` 新增 `group_id: str = ""`，`to_dict()` 仅在非空时保留 `"group_id"`；`create_team` 支持 `group_id: Any = ""`；`update_team` `allowed` 增加 `"group_id"`。

### 5.2 `agenticx/studio/team_routes.py`

- 位置：`create_team`、`update_team`、`create_team_member`、`delete_team_member`，新增 `ensure_team_group`
- 改之前：与 `app.state.group_registry` 无联动。
- 改之后：`POST /api/teams` 处理 `auto_create_group`；`POST /api/teams/{team_id}/ensure-group` 幂等补建群聊；成员增删和改名同步 `GroupChatConfig`。

### 5.3 `desktop/locales/{zh,en}/{sidebar,workspace}.json`

- 位置：`sidebar.json` `nav.teams`、`workspace.json` `teams.projectSpace.*`
- 改之前：侧栏为「团队空间」/`Teams`，无项目空间总览与 5-Tab 文案。
- 改之后：侧栏为「项目空间」/`Projects`，补齐中英文项目空间文案且满足 `team-space-i18n.test.ts` 与 `flows-i18n.test.ts` 校验。

### 5.4 `desktop/src/components/teams/`

- `api.ts`：扩展 `Team` 类型与 `createTeam` 参数，新增 `ensureTeamGroup`、`listTeamArtifacts`、`getTeamArtifactContent`。
- `ProjectSpaceHome.tsx`：统一项目总览首页（全部 / 个人项目 / 协作项目筛选、搜索、`+ 新建项目` 弹窗、个人项目 + 存量本机群聊 + 协作项目 + 共享团队卡片网格）。
- `ProjectTasksBoard.tsx`：项目内任务总览（真实聚合群事项 + Flow 运行记录，看板 4 列 / 表格双视图、搜索、事项验收/暂停/恢复）。
- `ProjectArtifactsPanel.tsx`：项目内产物空间（真实调用团队产物接口、搜索、点击预览正文）。
- `PersonalProjectWorkspace.tsx`：单行上下文顶栏（`← 项目空间` + 项目下拉切换 + 5-Tab）与 5 个真实面板挂载。
- `SharedTeamWorkspace.tsx`：增加可选 `initialTeamId?: string` 与 `onBack?: () => void`，便于从总览直接进入指定协作共享团队并返回。
- `TeamSpaceView.tsx`：作为「项目空间」根容器，在总览首页、个人项目工作台与协作共享团队工作台之间切换，默认停留在总览首页。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用户在后端创建带 `auto_create_group: true` 的本机团队，THEN 自动创建同名 `GroupChatConfig` 并持久化 `team.group_id`；后续增删 agent 成员与重命名同步更新该群聊；既有不传该字段的调用保持原有返回键不变。
  - AC-1.1：`tests/test_team_project_binding.py::test_auto_create_group_and_sync_members_and_rename` 验证建队绑定 `group_id`、加/删 agent 同步 `avatar_ids`、改名同步群名；`tests/test_team_api.py` 与 `tests/test_team_registry.py` 全绿。
- **FR-2**：WHEN 对未绑定群聊的存量团队调用 `POST /api/teams/{team_id}/ensure-group`，THEN 团队创建者可幂等创建并绑定群聊（带上已有 agent 成员），非创建者返回 403。
  - AC-2.1：`tests/test_team_project_binding.py::test_ensure_group_is_idempotent_and_creator_only` 验证幂等返回同一 `group_id`、带入既有 agent、非创建者 403。
- **FR-3**：WHEN 用户点击侧栏「项目空间」，THEN 默认进入项目空间总览首页（不自动跳进 Flow 列表），能筛选 `全部 / 个人项目 / 协作项目`、搜索，并通过醒目的 `+ 新建项目` 创建个人项目（传 `auto_create_group: true`）或协作项目。
  - AC-3.1：`desktop/src/components/AvatarSidebar.test.tsx`、`team-space-sidebar-entry.test.tsx` 断言侧栏主导航显示「项目空间」且无重复「项目协作」；`team-space-view.test.tsx` 验证默认展示总览首页与 `+ 新建项目`，创建个人项目发送 `auto_create_group: true`。
- **FR-4**：WHEN 用户进入个人项目工作台，THEN 可在 `对话`、`任务总览`、`Agent Flow`、`产物空间`、`项目配置` 5 个 Tab 间切换，并看到真实事项+Flow 看板/表格、真实产物列表与预览、既有 Agent Flow 与成员配置，且可随时返回项目空间总览。
  - AC-4.1：`desktop/src/components/teams/project-space.test.tsx` 验证 5-Tab 切换、`对话` 一键进入群聊与存量项目 `ensure-group`、`任务总览` 看板/表格切换与事项验收、`产物空间` 拉取列表并预览正文、`项目配置` 成员与删除回归。
- **NFR-1**：不因企业未登录或 Studio 某子接口不可用而阻塞其他项目卡片；`FLOW_CANVAS_ENTRY_ENABLED=false` 时不渲染 `Agent Flow` Tab 且不请求 `/api/flows*`；中英文键完全对齐，无中文漏入英文包。

## 7. 测试命令

在仓库根目录执行（本机 Python 3.13 环境为 `python`）：

```bash
python -m pytest -o addopts='' tests/test_team_registry.py tests/test_team_api.py tests/test_team_project_binding.py tests/test_team_artifacts.py -q
(cd desktop && npx vitest run src/components/teams src/components/AvatarSidebar.test.tsx)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_registry.py tests/test_team_api.py tests/test_team_project_binding.py tests/test_team_artifacts.py -q && (cd desktop && npx vitest run src/components/teams src/components/AvatarSidebar.test.tsx)`

## 8. 回滚方式

关闭 `TEAM_SPACE_ENTRY_ENABLED` 可回退至原协作入口；或按提交回退 P1 文件，既有 `~/.agenticx/teams/`、`~/.agenticx/groups/` 与企业项目数据均无损保留。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/registry.py
agenticx/studio/team_routes.py
tests/test_team_project_binding.py
desktop/locales/*/sidebar.json
desktop/locales/*/workspace.json
desktop/src/components/AvatarSidebar.test.tsx
desktop/src/components/teams/**
```

- 不得碰的文件或函数：`agenticx/studio/server.py`、`enterprise/**`、`desktop/electron/**`、`desktop/src/components/ChatPane.tsx`、`desktop/src/index.css`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
