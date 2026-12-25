# ntw-03-project-groups-tree

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-20-near-team-workspace-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `d5e850fd3`，2026-12-21。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

把群聊从与项目平级的卡片收归为具体项目下的 1:N 讨论组（主群 + 任选班底成员拉起的小群/单聊），让项目助理看到同项目下所有群聊动态，并在左侧栏「空间」树展开展示每个项目及其历史群聊，同时把未归属存量群聊折叠收纳支持一键归入或升级。

## 2. 根因与证据

对应主规划 `G-06`（深化契约 `C-06`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 存量旧群聊在首页平铺为「个人项目 · 群聊」卡片，点击直接跳出项目空间 | `desktop/src/components/teams/ProjectSpaceHome.tsx` `visibleLegacyGroups` | 132–135、379–401 |
| `GroupChatConfig` 无 `team_id` / `group_kind`，一个项目只能挂单个 `group_id` | `agenticx/avatar/group_chat.py` `GroupChatConfig`、`create_group` | 36–50、111–132 |
| 元智能体提示词只注入当前群的 `work_items`，看不到同项目其他小群讨论 | `agenticx/runtime/prompts/meta_agent.py` `build_meta_agent_system_prompt` | 945–957 |
| 左侧栏 `SidebarSpaces` 只列出本地目录空间与企业项目，尚未展开个人项目及其群聊 | `desktop/src/components/sidebar/SidebarSpaces.tsx` `SidebarSpaces` | 75–123、260–355 |

## 3. In scope / Out of scope

### In scope

- `agenticx/avatar/group_chat.py`：`GroupChatConfig` 新增可选 `team_id`、`group_kind`。
- `agenticx/team/project_context.py`（新建）与 `agenticx/runtime/prompts/meta_agent.py`：同项目跨群聊只读上下文块（严格按 `team_id` 隔离）。
- `agenticx/studio/team_routes.py`：`GET/POST /api/teams/{team_id}/groups`、`POST /api/teams/{team_id}/groups/adopt`、`POST /api/teams/from-group`，并给主群补写 `team_id` 与 `group_kind="main"`。
- `tests/test_team_project_groups.py`（新建）：后端 1:N 拉群、归入、升级与跨群视野隔离测试。
- `desktop/src/components/teams/ProjectGroupsCard.tsx`（新建）与 `LegacyGroupsDrawer.tsx`（新建）及各自测试。
- `desktop/src/components/teams/ProjectSpaceHome.tsx` 与 `ProjectDialogueWorkbench.tsx` 总装接线。
- `desktop/src/components/sidebar/SidebarSpaces.tsx` 与 `SidebarSpaces.test.tsx`：左侧栏展开个人项目及其主群/小群。
- `desktop/src/store.ts`、`desktop/src/global.d.ts`、`desktop/src/utils/splash-preload-core.ts`、`desktop/src/components/AvatarSidebar.tsx`、`desktop/src/components/teams/api.ts`、`desktop/locales/{zh,en}/{sidebar,workspace}.json`。

### Out of scope

- 不改动 `agenticx/studio/server.py`、`enterprise/**`、`desktop/electron/**`。
- 不自动迁移或静默合并用户现有的未归属群聊，全部由用户显式点击「归入项目」或「升级为项目」。

## 4. 契约引用

完整实现主规划 **C-06**：

- `GroupChatConfig.team_id: str = ""`、`GroupChatConfig.group_kind: str = ""`（`"main"` | `"sub"`）。
- `GET /api/teams/{team_id}/groups` → `{"groups": [...]}`，主群排首位。
- `POST /api/teams/{team_id}/groups` body `{name?: string, avatar_ids: string[], actor?: string}` → `{"group": ...}`；`avatar_ids` 必须全部属于该项目的 `agent` 成员（否则 422 `invalid_team_payload`）；非创建者 403 `mentor_permission_denied`。
- `POST /api/teams/{team_id}/groups/adopt` body `{group_id: string, actor?: string}` → `{"group": ...}`；群不存在 404 `group_not_found`，已归属其他项目 409 `group_already_assigned`。
- `POST /api/teams/from-group` body `{group_id: string, name?: string, actor?: string}` → `{"team": ..., "group": ...}`；复制群内已有 `avatar_ids` 为项目数字专家成员并设 `group_kind="main"`。
- `build_project_context_block(group_id, *, team_registry=None, group_registry=None, sessions_root=None)`：严格按 `team_id` 隔离汇总同项目其他群聊近期消息与事项（上限 2000 字）。

## 5. 改动清单

### 5.1 后端（Subagent 1 · Muse Ember 1.1）

- `agenticx/team/project_context.py` + `agenticx/runtime/prompts/meta_agent.py` + `agenticx/studio/team_routes.py` + `tests/test_team_project_groups.py`。

### 5.2 前端项目内 1:N 群聊与旧群折叠收纳（Subagent 2 · Muse Ember 1.1）

- `desktop/src/components/teams/ProjectGroupsCard.tsx` + `project-groups-card.test.tsx` + `LegacyGroupsDrawer.tsx` + `legacy-groups-drawer.test.tsx`。

### 5.3 前端左侧栏项目树（Subagent 3 · Muse Ember 1.1）

- `desktop/src/components/sidebar/SidebarSpaces.tsx` + `SidebarSpaces.test.tsx`。

### 5.4 总装与验收（Gemini Neon）

- `ProjectSpaceHome.tsx` 改挂 `LegacyGroupsDrawer`（不再平铺旧群聊为项目卡片）；`ProjectDialogueWorkbench.tsx` 挂入 `ProjectGroupsCard`；跑全量测试与视觉截图验证。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用户在个人项目内勾选 1~N 个班底成员发起讨论，THEN 创建归属该项目的 `sub` 群聊并可随时切换；勾选非本项目成员时后端返回 422。
  - AC-1.1：`tests/test_team_project_groups.py` 验证 `POST /api/teams/{id}/groups` 正常创建与越界成员 422；`project-groups-card.test.tsx` 验证勾选成员发起讨论并触发 `openGroupPane`。
- **FR-2**：WHEN 项目内某群聊触发项目助理（Meta-Agent）推理，THEN 系统提示词注入同项目其他群聊的近期动态与事项，且绝不泄露其他项目内容。
  - AC-2.1：`tests/test_team_project_groups.py` 验证同项目跨群消息出现在 `build_project_context_block` 与 `build_meta_agent_system_prompt` 中，而另一项目的群消息完全不可见。
- **FR-3**：WHEN 项目空间首页存在未归属的存量本机群聊，THEN 首页网格不再平铺它们，而是默认折叠在底部「未归属的历史群聊」，支持一键归入已有项目或升级为独立个人项目。
  - AC-3.1：`legacy-groups-drawer.test.tsx` 与 `project-space.test.tsx` 验证默认折叠、展开后调用 `adoptGroupToTeam` / `promoteGroupToTeam` 并更新视图；`tests/test_team_project_groups.py` 验证后端 `adopt`（含 409 冲突）和 `from-group`（复制成员）。
- **FR-4**：WHEN 左侧栏「空间」展开时，THEN 显示个人项目节点，展开项目可直接点击进入其主群与历史讨论组。
  - AC-4.1：`SidebarSpaces.test.tsx` 验证渲染个人项目节点、展开显示主群与子讨论组、点击调用 `openGroupPane`，且 Studio `/api/teams` 不可用时不影响原有目录空间。
- **NFR-1**：所有既有群聊、团队和侧栏测试零回归；中英文键完全对齐。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_team_registry.py tests/test_team_api.py tests/test_team_project_binding.py tests/test_team_project_groups.py tests/test_flow_team_context.py -q
(cd desktop && npx vitest run src/components/teams src/components/sidebar/SidebarSpaces.test.tsx src/components/AvatarSidebar.test.tsx)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_registry.py tests/test_team_api.py tests/test_team_project_binding.py tests/test_team_project_groups.py tests/test_flow_team_context.py -q && (cd desktop && npx vitest run src/components/teams src/components/sidebar/SidebarSpaces.test.tsx src/components/AvatarSidebar.test.tsx)`

## 8. 回滚方式

按提交范围回退本子规划改动；`GroupChatConfig.team_id` 与 `group_kind` 为可选字段，既有 `group.yaml` 与 `team.yaml` 无损兼容。

## 9. 越界边界（no-scope-creep）

```text
agenticx/avatar/group_chat.py
agenticx/team/project_context.py
agenticx/runtime/prompts/meta_agent.py
agenticx/studio/team_routes.py
tests/test_team_project_groups.py
desktop/src/store.ts
desktop/src/global.d.ts
desktop/src/utils/splash-preload-core.ts
desktop/src/components/AvatarSidebar.tsx
desktop/src/components/sidebar/SidebarSpaces*.tsx
desktop/src/components/teams/**
desktop/locales/*/sidebar.json
desktop/locales/*/workspace.json
```

- 不得碰的文件或函数：`agenticx/studio/server.py`、`enterprise/**`、`desktop/electron/**`、`desktop/src/index.css`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
