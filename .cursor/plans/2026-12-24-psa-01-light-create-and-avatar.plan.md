# psa-01-light-create-and-avatar

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-24-project-super-agent-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `aa0a5764f`，2026-12-24。

---

## 1. Goal

将「新建项目」精简为 2 秒极简体验（顶部头像预览 + 8 款本地预设头像 + 自定义上传 + 单个项目名称输入框 `0/20` + 取消/确定），后端 `Team` 持久化 `avatar_url` 与默认 `assistant.name = "团队助理"`，并在项目卡片、侧栏树与项目头统一展示项目头像。

## 2. 根因与证据

对应主规划 `G-01`（契约 `C-01`、`C-04`）。

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 新建项目弹窗强制展示个人/协作大卡片、名称、项目目标与工作规范多段表单 | `desktop/src/components/teams/ProjectSpaceHome.tsx` `createOpen` Modal | 515–635 |
| `Team` 数据类尚无 `avatar_url` 字段，`create_team`/`update_team` 拒绝未知键 | `agenticx/team/registry.py` `Team` / `create_team` / `update_team` | 83–109 / 459–545 |

## 3. In scope / Out of scope

### In scope

- **后端**：
  - `agenticx/team/registry.py`：
    - `Team` 新增可选 `avatar_url: str = ""`（`to_dict()` 中非空才输出或直接输出空串均可，兼容旧 `team.yaml`）。
    - 新增常量 `DEFAULT_ASSISTANT_NAME = "团队助理"`；`create_team` 接受可选 `avatar_url: Any = ""`（字符串校验，限长 512KB），若 `assistant` 为空自动初始化 `{"name": DEFAULT_ASSISTANT_NAME}`；`update_team` 允许更新 `"avatar_url"`。
    - `update_assistant`（或 `assistant` 字段校验）允许保留/更新 `name`（非空字符串 <= 32 字）与 `session_id`（字符串）。
  - `agenticx/studio/team_routes.py`：`POST /api/teams` 透传 `avatar_url` 字段。
  - `tests/test_team_api.py`：补 `avatar_url` 创建/更新与默认 `assistant.name == "团队助理"` 测试。
- **前端**：
  - `desktop/src/components/teams/project-avatars.ts`（新建）+ `ProjectAvatar.tsx`（新建）：
    - 内置 8 款精美本地预设头像（纯 SVG data URL / 柔和天空、山峦、几何光球、极简建筑等，零外部网络请求，在深色/暗灰/浅色主题下均锐利）；
    - `ProjectAvatar` 组件：渲染 `preset:<id>`、`data:image/...` 或常规 URL，为空时按 `teamId`/`name` 稳定映射一款默认预设；支持 `sm / md / lg` 三档尺寸。
  - `desktop/src/components/teams/api.ts`：`Team` 类型新增 `avatar_url?: string`，`TeamAssistantConfig` 新增 `name?: string; session_id?: string`，`createTeam` / `updateTeam` 支持 `avatar_url`。
  - `desktop/src/components/teams/ProjectSpaceHome.tsx`：
    - 重做新建项目弹窗：顶部居中大尺寸 `ProjectAvatar` 预览（`88×88` 圆角方形）；下方单个圆角名称输入框带右侧 `0/20` 实时字数计数（默认 `maxLength=20`）；下方 8 款预设头像网格（选中态高亮边框）+ 1 个本地自定义上传按钮（相机图标，`<input type="file" accept="image/*">` 转为压缩/原始 data URL）；企业已登录时在下方保留紧凑一行 `个人项目 / 协作项目` 分段切换；底部「取消」紧靠「确定」左侧；**彻底移除建项弹窗中的「项目目标」与「工作规范」输入框**！
    - 项目卡片列表左侧展示 `ProjectAvatar`。
  - `desktop/src/components/sidebar/SidebarSpaces.tsx`：个人项目行左侧用小号 `ProjectAvatar`（有 `avatarUrl` 时替换默认文件夹图标，无时兼容显示）。
  - `desktop/src/components/teams/project-space.test.tsx` + `desktop/src/components/teams/project-avatars.test.ts`（新建）：验证极简新建弹窗无目标/规范字段、头像选择与 `avatar_url` 透传、字数 `0/20` 展示。

### Out of scope

- 不在 W1 实现 `team-pm:<id>` 会话与项目管理工具（归 W2 `psa-02`）。
- 不在 W1 改造设置页四栏导航（归 W3 `psa-03`）。
- 不触碰 `ChatPane.tsx` 与 `WorkPanel.tsx`。

## 4. 契约引用

实现主规划 **C-01** 与 **C-04**（头像预设部分）。

## 5. 改动清单

- 后端：`agenticx/team/registry.py`、`agenticx/studio/team_routes.py`、`tests/test_team_api.py`。
- 前端：`desktop/src/components/teams/project-avatars.ts`、`desktop/src/components/teams/ProjectAvatar.tsx`、`desktop/src/components/teams/project-avatars.test.ts`、`desktop/src/components/teams/api.ts`、`desktop/src/components/teams/ProjectSpaceHome.tsx`、`desktop/src/components/sidebar/SidebarSpaces.tsx`、`desktop/src/components/teams/project-space.test.tsx`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 创建或更新项目传入 `avatar_url`，THEN 后端持久化到 `team.yaml` 并在列表/详情中返回，且新建项目默认初始化 `assistant.name == "团队助理"`。
  - AC-1.1：`tests/test_team_api.py` 断言 `POST /api/teams` 默认带 `assistant.name == "团队助理"`、`avatar_url` 读写与超限拒绝。
- **FR-2**：WHEN 打开「新建项目」弹窗，THEN 仅展示头像预览、预设网格+上传按钮、单行名称输入（含 `0/20` 计数）与取消/确定，不再要求填写项目目标与工作规范；提交时透传所选 `avatar_url`。
  - AC-2.1：`project-space.test.tsx` 与 `project-avatars.test.ts` 断言新建弹窗提交携带 `avatar_url`、无目标/规范输入项、8 款预设有效。
- **NFR-1**：旧项目 `team.yaml` 无 `avatar_url` 时 100% 兼容并自动呈现稳定默认头像。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_team_api.py tests/test_team_project_groups.py -q
(cd desktop && npx vitest run src/components/teams/project-avatars.test.ts src/components/teams/project-space.test.tsx src/components/sidebar/SidebarSpaces.test.tsx && npx vite build)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_api.py tests/test_team_project_groups.py -q && (cd desktop && npx vitest run src/components/teams/project-avatars.test.ts src/components/teams/project-space.test.tsx src/components/sidebar/SidebarSpaces.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退；`avatar_url` 为可选字段，不破坏存量 `team.yaml`。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/registry.py
agenticx/studio/team_routes.py
tests/test_team_api.py
desktop/src/components/teams/project-avatars.ts
desktop/src/components/teams/ProjectAvatar.tsx
desktop/src/components/teams/project-avatars.test.ts
desktop/src/components/teams/api.ts
desktop/src/components/teams/ProjectSpaceHome.tsx
desktop/src/components/sidebar/SidebarSpaces.tsx
desktop/src/components/teams/project-space.test.tsx
```

- 不得碰的文件：`ChatPane.tsx`、`WorkPanel.tsx`、`server.py`、locale 文件。
- 清单以外的改动一律先问用户。
