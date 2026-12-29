# psa-03-project-settings-view

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-24-project-super-agent-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `aa0a5764f`（依赖 W1 `psa-01`），2026-12-24。

---

## 1. Goal

将项目顶栏切换器升级为带头像的下拉菜单（含底部固定「项目配置」快捷入口），并把项目配置页升级为清晰的四栏结构（项目概览含头像/名称行内编辑与成员总览、项目工作规范、代码仓库/本地目录、云端开发环境），与团队助理对话式改动双向实时同步。

## 2. 根因与证据

对应主规划 `G-03`（契约 `C-04`）。

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 项目工作台顶部切换为原生 `<select>`，无项目头像也无底部「项目配置」快捷入口 | `desktop/src/components/teams/PersonalProjectWorkspace.tsx` 顶栏切换器 | 275–330 |
| 设置页左侧仅 3 项（成员 / 规范与资源 / 管理），目标、规范、仓库、环境混在一张长页中且无头像编辑 | `desktop/src/components/teams/PersonalProjectWorkspace.tsx` `settingsNav` 与 `ProjectResourcesEditor.tsx` | 398–480 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/components/teams/ProjectSwitcherMenu.tsx`（新建）+ `ProjectSwitcherMenu.test.tsx`（新建）：
  - 自定义主题化下拉菜单：触发钮显示当前项目 `ProjectAvatar` + 项目名 + 下拉箭头；
  - 菜单项列出全部项目（头像 + 名称 + 选中标记），底部带分割线与固定「项目配置」操作按钮（点击直达 `settings`）；支持点击外部和 `Esc` 关闭。
- `desktop/src/components/teams/ProjectResourcesEditor.tsx`：
  - 新增可选 prop `section?: "all" | "norms" | "repos" | "env"`（默认 `"all"` 保持完全向后兼容）：
    - `"norms"`：项目目标（`description`）+ 项目工作规范（`norms`）；
    - `"repos"`：代码仓库 / 本地目录绑定（支持直接点选本地目录按钮）；
    - `"env"`：云端开发环境与变量（保留既有明文密钥拒绝校验）。
- `desktop/src/components/teams/PersonalProjectWorkspace.tsx`：
  - 顶栏项目切换器替换为 `<ProjectSwitcherMenu ... />`，在顶栏也可一键进入「团队助理」1:1 对话；
  - 设置页升级为 4 栏左侧固定导航：
    1. `overview`（**项目概览**）：顶部大 `ProjectAvatar`（可点击更换预设/上传新头像）+ 项目名称行内编辑铅笔按钮 + 团队助理名称配置（默认「团队助理」，可改为「团长」等）+ 成员与角色总览（复用 `TeamMembersPanel`）+ 底部危险区删除项目；
    2. `norms`（**项目工作规范**）：`<ProjectResourcesEditor section="norms" ... />`；
    3. `repos`（**代码仓库 / 目录**）：`<ProjectResourcesEditor section="repos" ... />`；
    4. `env`（**云端开发环境**）：`<ProjectResourcesEditor section="env" ... />`。
- `desktop/src/components/teams/project-space.test.tsx`：补充项目切换下拉与四栏配置页导航/头像与助理名编辑断言。

### Out of scope

- 不改动任何后端文件、不改动 `ChatPane.tsx` / `WorkPanel.tsx` / locale 文件。

## 4. 契约引用

实现主规划 **C-04**（项目切换下拉与四栏配置导航部分）。

## 5. 改动清单

- `desktop/src/components/teams/ProjectSwitcherMenu.tsx`（新建）
- `desktop/src/components/teams/ProjectSwitcherMenu.test.tsx`（新建）
- `desktop/src/components/teams/ProjectResourcesEditor.tsx`
- `desktop/src/components/teams/PersonalProjectWorkspace.tsx`
- `desktop/src/components/teams/project-space.test.tsx`

## 6. FR / NFR / AC

- **FR-1**：WHEN 点击顶栏项目切换器，THEN 展开带项目头像的列表与底部「项目配置」入口，点击项目切换当前工作台，点击「项目配置」直接进入设置视图。
  - AC-1.1：`ProjectSwitcherMenu.test.tsx` 断言项目列表头像/名称渲染、切换回调与「项目配置」入口回调。
- **FR-2**：WHEN 进入「项目配置」，THEN 左侧呈现「项目概览 / 项目工作规范 / 代码仓库 / 云端开发环境」4 项导航，项目概览支持更换项目头像、行内改名与修改团队助理名，并实时落盘同步。
  - AC-2.1：`project-space.test.tsx` 断言四栏导航切换正常、各分区展示对应内容且明文密钥校验无回归。
- **NFR-1**：既有 `ProjectResourcesEditor` 单元测试与全部项目空间测试零回归。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/components/teams/ProjectSwitcherMenu.test.tsx src/components/teams/project-resources-editor.test.tsx src/components/teams/project-space.test.tsx && npx vite build)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/components/teams/ProjectSwitcherMenu.test.tsx src/components/teams/project-resources-editor.test.tsx src/components/teams/project-space.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退即可，无数据结构破坏。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/components/teams/ProjectSwitcherMenu.tsx
desktop/src/components/teams/ProjectSwitcherMenu.test.tsx
desktop/src/components/teams/ProjectResourcesEditor.tsx
desktop/src/components/teams/PersonalProjectWorkspace.tsx
desktop/src/components/teams/project-space.test.tsx
```

- 不得碰的文件：`ChatPane.tsx`、`WorkPanel.tsx`、后端文件、locale 文件。
- 清单以外的改动一律先问用户。
