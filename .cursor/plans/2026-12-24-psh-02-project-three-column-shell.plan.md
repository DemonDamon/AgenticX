# psh-02-project-three-column-shell

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-24-project-shell-sidebar-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `43739b7e1`（依赖 W1 `psh-01`），2026-12-24。

---

## 1. Goal

将进入个人项目后的体验升级为专属三栏工作空间：左侧 252px 专属项目通讯录（项目切换器 + 1 行「工作台」入口 + 置顶「团队助理 · Super Agent」+ 叠头像「群聊」区与 `+` 新建讨论组 + 项目专家「私聊」区与 `+` 招人 + 底部下沉「专家团队 · 花名册」），右侧就地无缝切换真实单实例 `PaneManager` 对话或工作台/花名册/项目配置页面，永不跳出项目、永不重复挂载 `ChatPane`。

## 2. 根因与证据

对应主规划 `G-02`（契约 `C-03`）。

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| `App.tsx` 已常驻保活单一 `<PaneManager>`，但 `mainView === "teams"` 时整体隐藏它，导致从项目里点聊群或团队助理必须跳回 `mainView === "chat"` | `desktop/src/App.tsx` `PaneManager` 与 `TeamSpaceView` 渲染块 | 2808–2825 |
| `PersonalProjectWorkspace.tsx` 为顶部平铺 6 页签单栏页，缺少项目内通讯录左栏 | `desktop/src/components/teams/PersonalProjectWorkspace.tsx` | 150–450 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/store.ts`：
  - 新增瞬态状态 `projectShellChatActive: boolean`（默认 `false`，不持久化）与动作 `setProjectShellChatActive(active: boolean)`；
  - `setMainView` 切离 `"teams"` 时自动将 `projectShellChatActive` 重置为 `false`。
- `desktop/src/hooks/usePaneNavigation.ts`：
  - `openTeamAssistantPane`、`openGroupPane`、`openMetaOrAvatarPane` 新增可选尾参 `opts?: { stayInProjectShell?: boolean }`：
    - 为 `true` 时不调用 `setMainView("chat")`（保持在 `mainView === "teams"`），而是激活/新建目标窗格并调用 `setProjectShellChatActive(true)`；
    - 缺省/`false` 时保持既有行为 100% 不变。
- `desktop/src/components/PaneManager.tsx`：
  - 新增可选 prop `focusedOnly?: boolean`：为 `true` 时保持所有窗格 DOM 挂载（非当前窗格 `hidden`，绝不丢失草稿和 SSE），仅隐藏多窗格分屏/顶部标签条并让当前 `activePane` 全宽全高渲染。
- `desktop/src/components/teams/ProjectShellSidebar.tsx`（新建）+ `ProjectShellSidebar.test.tsx`（新建）：
  - 252px 宽项目专属左栏（适配 dark / dim / light 三态主题变量），自上而下 6 块：
    1. **头部**：`← 返回` 小按钮 + `<ProjectSwitcherMenu />`（带头像项目下拉 + 底部「项目配置」）；
    2. **`⊞ 工作台` 卡片入口**：1 行卡片，主标「工作台」，副标「概览 · 任务总览 · 产物空间 · Agent Flow」，点击切到工作台模式（高亮态）；
    3. **置顶区**：高辨识度置顶卡——`Bot` 头像块 + 团队助理名称（默认「团队助理」或自定义如「团长」）+ `Super Agent` 徽标 + `assistant_preview.preview` 摘要（缺省「跟进你的所有任务…」）+ 运行态指示点；
    4. **群聊区**（标题 `群聊 N` + 右侧 `+` 按钮快速新建讨论组）：
       - 每群一行：**叠头像组件**（取该群前 2–3 位专家 `ChatImAvatar` 轻叠）+ 群名 + `"发送人：最近一句预览"`（无预览时显示 `主群` / `讨论组` + 成员数）+ 运行中状态圆点；
       - 点击群行在项目内就地打开该群聊天；
    5. **私聊区**（标题 `私聊` + 右侧 `+` 按钮打开花名册/招人）：
       - 列出项目内 `agent` 成员（最多直展 6 位，按最近私聊时间排序），每行：`ChatImAvatar` + 专家名称 + 最新私聊预览或角色简介 + 右侧精简时间（如 `10:42`）；
       - 点击专家行在项目内就地打开与该专家的 1:1 私聊；
    6. **底部固定入口**：`[叠头像] 专家团队 · 花名册 (N) >`，点击右侧切到花名册管理页（成员列表 / 角色卡配置 / 一键组队）。
- `desktop/src/components/teams/PersonalProjectWorkspace.tsx` + `TeamSpaceView.tsx` + `App.tsx`：
  - `PersonalProjectWorkspace` 改造成三栏壳层模式：左侧固定渲染 `<ProjectShellSidebar ... />`（252px），右侧区域根据当前模式：
    - `mode === "chat"`（此时 `projectShellChatActive === true`）：右侧为透明占位/由 `App.tsx` 唯一 `<PaneManager focusedOnly />` 承接显示，不重复挂载 `ChatPane`！
    - `mode === "workbench"`：右侧显示清爽的 4 页签工作台（`概览 | 任务总览 | Agent Flow | 产物空间`）；
    - `mode === "roster"`：右侧显示团队花名册（`TeamMembersPanel` + 快捷招人/对话工作台组队入口）；
    - `mode === "settings"`：右侧显示 W3 已落地的四栏「项目配置」（项目概览 / 工作规范 / 代码仓库 / 云端开发环境）。
  - `App.tsx`（第 2808–2824 行）：在 `mainView === "teams" && projectShellChatActive` 时，将 `PaneManager` 以 `focusedOnly` 显示在 `TeamSpaceView` 左侧 252px 项目侧栏右侧（例如用 flex 并列或右侧绝对/网格槽位），确保 `PaneManager` 在 `mainView === "chat"` 与 `mainView === "teams"` 之间**永不卸载重挂**！
  - `TeamSpaceView.tsx`：
    - 新建项目完成（`onCreatedPersonal`）时，直接进入该项目三栏壳层并自动选中「团队助理」开启 1:1 聊天（`openTeamAssistantPane(created, { stayInProjectShell: true })`），用户立刻在左边看到新项目通讯录、右边直接看到团队助理开场问候与关联仓库卡片！
    - 切回 `home`（`onBack`）时自动重置 `setProjectShellChatActive(false)`。
- `desktop/src/components/teams/project-space.test.tsx`：同步覆盖项目内三栏左栏导航（工作台 / 团队助理 / 群聊 / 私聊 / 花名册 / 项目配置）与既有任务总览/配置测试。

### Out of scope

- 不改动任何后端文件、不触碰 `ChatPane.tsx`、`WorkPanel.tsx` 与 locale 文件。

## 4. 契约引用

实现主规划 **C-03**。

## 5. 改动清单

- `desktop/src/store.ts`
- `desktop/src/hooks/usePaneNavigation.ts`
- `desktop/src/components/PaneManager.tsx`
- `desktop/src/components/teams/ProjectShellSidebar.tsx`（新建）
- `desktop/src/components/teams/ProjectShellSidebar.test.tsx`（新建）
- `desktop/src/components/teams/PersonalProjectWorkspace.tsx`
- `desktop/src/components/teams/TeamSpaceView.tsx`
- `desktop/src/App.tsx`
- `desktop/src/components/teams/project-space.test.tsx`

## 6. FR / NFR / AC

- **FR-1**：WHEN 进入任一个人项目，THEN 左侧呈现 252px 专属项目通讯录（头部切换器、工作台入口、置顶团队助理、带叠头像与预览的群聊区、带预览与时间的私聊区、底部花名册入口）。
  - AC-1.1：`ProjectShellSidebar.test.tsx` 断言六大区块渲染、点击团队助理/群聊/私聊/工作台/花名册/项目配置均触发对应回调。
- **FR-2**：WHEN 在项目内点击「团队助理」、任一「群聊」或任一专家「私聊」，THEN 保持项目左栏常驻，右侧就地展示唯一 `<PaneManager focusedOnly />` 的对应聊天窗格；点击「工作台 / 花名册 / 项目配置」时平滑切回对应视图且不卸载 `PaneManager`。
  - AC-2.1：`project-space.test.tsx` 断言模式切换与 `projectShellChatActive` 状态流转正确；`npx vite build` 与 OXC 校验全绿。
- **NFR-1**：`mainView === "chat"` 全局普通多窗格模式零回归；不触碰 `ChatPane.tsx` 与 `WorkPanel.tsx`。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/components/teams/ProjectShellSidebar.test.tsx src/components/teams/project-space.test.tsx src/components/teams/ProjectSwitcherMenu.test.tsx src/components/sidebar/SidebarSpaces.test.tsx && npx vite build)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/components/teams/ProjectShellSidebar.test.tsx src/components/teams/project-space.test.tsx src/components/teams/ProjectSwitcherMenu.test.tsx src/components/sidebar/SidebarSpaces.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退即可；`projectShellChatActive` 为纯内存瞬态字段，无迁移成本。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/store.ts
desktop/src/hooks/usePaneNavigation.ts
desktop/src/components/PaneManager.tsx
desktop/src/components/teams/ProjectShellSidebar.tsx
desktop/src/components/teams/ProjectShellSidebar.test.tsx
desktop/src/components/teams/PersonalProjectWorkspace.tsx
desktop/src/components/teams/TeamSpaceView.tsx
desktop/src/App.tsx
desktop/src/components/teams/project-space.test.tsx
```

- 不得碰的文件：`ChatPane.tsx`、`WorkPanel.tsx`、后端任何文件、locale 文件。
- 清单以外的改动一律先问用户。
