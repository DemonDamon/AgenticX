# 全局侧栏项目快捷入口（替代群聊展开行）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1（小范围导航接线，当前会话内实施）

## 背景与目标

PR #549 合并后，项目内三栏壳（图 2：`ProjectShellSidebar` + 工作台/聊天区）已经承载助理对话、群聊、专家私聊与花名册；但全局侧栏（图 3：`SidebarSpaces` 个人项目行）展开后仍逐行列出项目群聊，与项目壳重复、且无法直达任务/Flow/产物页。

本轮目标：全局侧栏个人项目展开行改为快捷入口，点击后在右侧项目壳内打开对应内容；历史的助理/群聊/私聊继续只在项目壳左栏呈现（不回改全局侧栏树）。

## 需求

- FR-1：`SidebarSpaces` 个人项目展开后只呈现四个快捷入口（顺序固定）：团队助理、任务总览、Agent Flow、产物空间；不再呈现群聊行、主群/讨论组徽标或「暂无项目群聊」空行，项目无群聊时快捷入口同样可用。
- FR-2：点击「团队助理」在右侧项目壳内打开该项目专属助理 1:1 会话（走既有 `dialogue` + `autoOpenAssistant` 意图，保持单实例 `PaneManager` 的 `stayInProjectShell` 链路）；助理名已自定义时入口文案显示自定义名（如「团长」），否则显示「团队助理」。
- FR-3：点击「任务总览 / Agent Flow / 产物空间」分别在右侧工作台打开 `tasks / flows / artifacts` 页签；`FLOW_CANVAS_ENTRY_ENABLED` 为 false 时不呈现 Agent Flow 入口（避免落到空白页）。
- FR-4：同一项目已在项目壳内时，再次点击同一快捷入口仍重新应用意图（pending nonce 递增并以 nonce 参与工作区 key，重复点击可回到对应页签/助理会话），不因 tab 字符串未变化而无反应。
- FR-5：项目行本体与 hover 打开按钮行为不变：仍打开项目概览并展开快捷入口树；展开箭头仅切换树、不触发导航。
- NFR-1：不修改工作区内既有未提交的新建任务相关文件（`ChatPane.tsx`、`WorkPanel.tsx`、`destination-rail.*`、`fresh-task-workspace.*`、`index.css`），不改后端接口与项目壳内部列表逻辑。

## 精确落点

1. `desktop/src/components/sidebar/SidebarSpaces.tsx`
   - 删除个人项目群聊展开分支（约 498–530 行 `projGroups` 渲染）、`projectGroupsFor` / `isMainProjectGroup`（约 90–106 行）及不再使用的 `groups` store 订阅与 `MessageSquare` 图标；根除第二级群聊行。
   - 新增快捷入口数组渲染：助理（`Bot`，文案 `proj.assistantName?.trim() || t("spaces.assistant")`，点击 `openTeamSpace(proj.id, "dialogue", { autoOpenAssistant: true })`）；任务总览（`Kanban`，`openTeamSpace(proj.id, "tasks")`）；Agent Flow（`Workflow`，仅 `FLOW_CANVAS_ENTRY_ENABLED` 时呈现，点击 `openTeamSpace(proj.id, "flows")`）；产物空间（`FolderOpen`，`openTeamSpace(proj.id, "artifacts")`）。
   - 展开箭头 aria 文案改为 sidebar 命名空间新键 `spaces.expandProject` / `spaces.collapseProject`。
2. `desktop/src/store.ts`
   - `pendingTeamOpen` 增加可选字段 `auto_open_assistant?: boolean`（约 782 行类型、1467 行初值不变）；`openTeamSpace` 签名扩展为 `(team_id, tab, opts?: { autoOpenAssistant?: boolean })`（783、3594 行附近），写入 pending 时透传；`tab !== "chat"` 时仍复位 `projectShellChatActive` 的既有逻辑不变。
3. `desktop/src/components/teams/TeamSpaceView.tsx`
   - `ActiveView` personal 变体增加 `autoOpenAssistant?: boolean` 与 `openNonce?: number`（11–15 行）；pending 消费 effect（56–64 行）透传 `auto_open_assistant` 与 `nonce`；`PersonalProjectWorkspace` 的 `key` 改为 `${teamId}:${openNonce ?? 0}`，保证重复快捷点击重新应用意图（22、96–110 行附近）。
4. `desktop/locales/zh/sidebar.json` 与 `desktop/locales/en/sidebar.json`
   - `spaces` 节新增 `assistant`（团队助理 / Team assistant）、`tasks`（任务总览 / Task overview）、`flows`（Agent Flow）、`artifacts`（产物空间 / Artifacts）、`expandProject`（展开项目快捷入口 / Expand project shortcuts）、`collapseProject`（收起项目快捷入口 / Collapse project shortcuts）。既有 `mainGroup/subGroup/noProjectGroups` 键保留不删（其他快照/兼容面不扩散修改）。

## 验收标准

- AC-1：`SidebarSpaces.test.tsx` 覆盖展开只见四快捷入口、不见群名（含 store 中有群聊时）、助理自定义名文案、四入口点击分别以正确参数调用 `openTeamSpace`、项目行本体仍打开 overview、箭头不导航；`agentFlow` 开关关闭时无 Agent Flow 入口（mock `flow-flags`）。
- AC-2：`team-space-view.test.tsx` 覆盖 pending 意图：`tab:"dialogue"` + `auto_open_assistant:true` 落地为项目壳聊天槽（`project-shell-chat-slot`），`tab:"tasks"` 落地工作台任务页签 pressed。
- AC-3：定向 Vitest（`SidebarSpaces`、`team-space-view`）通过；对 `server.py` 无改动（本轮零后端改动，无需冷启动冒烟）。

## 范围边界

- In scope：全局侧栏个人项目展开区、pending 打开意图透传、双语 sidebar 文案、对应测试。
- Out of scope：项目壳左栏列表逻辑（群聊/私聊/助理呈现方式）、历史会话面板过滤、工作台页签本身、任何后端改动、既有未提交新建任务文件。

## 追加（2026-12-25 评审反馈）

- FR-6：全局侧栏「任务」历史列表不再呈现项目域会话：每项目团队助理（`avatar_id = team-pm:<team_id>`）与已归属个人项目的群聊（`avatar_id = group:<id>` 且该群 `teamId` 非空）一律排除，只在项目壳内呈现；自由群聊、专家 1:1、元智能体与 automation 会话保持全局呈现。筛选菜单不再提供项目群聊选项；若持久化的筛选值指向项目域身份，回落为「全部」而非空列表。
- AC-4：`sidebar-session-history.test.ts` 覆盖团队助理行与项目群行被排除、自由群聊/元智能体/专家/自动化行保留。
- 落点：`desktop/src/utils/sidebar-session-history.ts` 新增 `isProjectScopedSidebarRow` / `excludeProjectScopedSidebarRows`；`desktop/src/components/sidebar/SidebarSessionHistory.tsx` 在 `sessionsWithHints` 生成处排除项目域行、`filterOptions` 跳过项目群聊、筛选值经 `effectiveAvatarFilter` 回落。

## 追加二（2026-12-25 评审反馈）：「空间」更名「项目」与本地目录空间下线

- FR-7：侧栏分组标题「空间」改为「项目」（中英 locale `spaces.title`）；本地目录空间整体下线展示——`SidebarSpaces` 不再渲染目录空间行、右键菜单与「新建空间」按钮，头部计数只统计个人项目与云端项目；`SidebarSessionHistory` 不再按空间分流会话（取消 `splitRowsBySpace` 分流与空间映射加载），原空间绑定会话回归全局「任务」列表。
- NFR-2：Electron 本地空间存储/IPC 与新建任务的空间绑定代码保留不动（仅下线侧栏展示），`~/.agenticx/spaces.json` 数据不删除。
- AC-5：`SidebarSpaces.test.tsx` 覆盖标题为「项目」、计数不含本地空间、无目录空间行与「新建空间」入口、个人项目快捷入口行为不变。
- 落点：`desktop/locales/{zh,en}/sidebar.json` 的 `spaces.title`；`desktop/src/components/sidebar/SidebarSpaces.tsx` 删除本地空间渲染与创建/菜单逻辑及相关 props；`desktop/src/components/sidebar/SidebarSessionHistory.tsx` 移除空间分流与传参。
