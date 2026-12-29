# pov-02-project-overview-ui

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-22-project-overview-task-feed-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `7bc8c19f9`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

点侧栏具体项目直接展示该项目概览：拆分项目行三段点击、补全局导航打开具体项目、项目工作台新增「概览」首屏，并让任务总览改读统一任务源（全群可见）。

## 2. 根因与证据

对应主规划 `G-02`、`G-03`（契约 `C-03`、`C-04`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 项目行整行点击只切换展开，右上角箭头只跳项目列表主页 | `desktop/src/components/sidebar/SidebarSpaces.tsx` `toggleSpace` 与 `setMainView?.("teams")` | 410–444 |
| 对应测试把「只跳列表」固化为预期 | `desktop/src/components/sidebar/SidebarSpaces.test.tsx`「opens the project space from the hover action…」 | 159–180 |
| 团队空间当前打开哪个项目是 `TeamSpaceView` 组件内部状态，侧栏无法指定具体项目 | `desktop/src/components/teams/TeamSpaceView.tsx` `activeView`（`onOpenPersonal`、`onSelectTeam` 均落 `dialogue`） | 46–72 |
| 工作台页签无「概览」，且默认落对话 | `desktop/src/components/teams/PersonalProjectWorkspace.tsx` `PersonalProjectTab` 与 `initialTab = "dialogue"` | 54 / 78 |
| 任务总览只读主群正式事项，读失败被 `.catch(() => [])` 掩盖成真空 | `desktop/src/components/teams/ProjectTasksBoard.tsx` `load` | 106–122 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/store.ts`：新增过渡导航状态 `pendingTeamOpen: { team_id, tab, nonce } | null` 与动作 `openTeamSpace(team_id, tab)`（冻结字段名见契约 `C-03`）；动作同时 `setMainView("teams")` 并递增 `nonce`。
- `desktop/src/components/teams/TeamSpaceView.tsx`：订阅 `pendingTeamOpen`，`nonce` 变化时切到对应个人项目（`tab` 校验在 `overview/dialogue/tasks/flows/artifacts/settings` 内）；既有卡片打开与新建项目默认行为不变。
- `desktop/src/components/sidebar/SidebarSpaces.tsx`：项目行拆三段——展开箭头独立小按钮只 `toggleSpace`；图标+名称主按钮调用 `openTeamSpace(proj.id, "overview")` 并展开子树；右上角箭头改为打开同一项目 `overview`（`stopPropagation`）；空群行点击改为打开同一项目 `overview`；协作项目行不变。子群行 `openGroupPane` 不变。
- `desktop/src/components/sidebar/SidebarSpaces.test.tsx`：更新行为断言（主按钮打开具体项目概览、箭头只展开、子群仍打开窗格）。
- `desktop/src/components/teams/PersonalProjectWorkspace.tsx`：`PersonalProjectTab` 新增 `"overview"` 并置页签首位（`LayoutGrid` 图标），渲染新概览面板；其它页签与深链不变。
- `desktop/src/components/teams/ProjectOverviewPanel.tsx`（新建）：项目头（名称/简介/规范/四项统计）、群组情况卡（每群成员、运行中成员、进入按钮）、正在运行区（`running_tasks`）、最近任务区（`tasks` + 「由我发起/全部」本地筛选、来源徽标、点击按来源跳转：`session_id` 非空打开对应群会话窗格）、最近产物区（`recent_artifacts`，点击切到既有产物页签）；分区加载失败显示可见错误态与重试，不用空列表冒充，`degraded` 非空时分区头旁显示降级提示。
- `desktop/src/components/teams/api.ts`：新增 `getTeamOverview(apiToken, teamId, limit?)` 与 `TeamOverview`、`UnifiedTaskRow`、`OverviewGroup`、`OverviewArtifact` 类型（字段按主规划 `C-01`/`C-02`）。
- `desktop/src/components/teams/ProjectTasksBoard.tsx`：数据口径改读 overview 的 `tasks` 全量统一行（不再只查 `team.group_id`）；正式事项行保留验收/暂停/恢复（动作接口仍传行内 `group_id`）；非正式事项行只展示来源徽标与跳转按钮；手动新建仍建到主群（沿用现有 `team.group_id` 门槛，无主群时保持现有不可建提示）；搜索同时匹配统一行标题。
- `desktop/locales/zh/workspace.json`、`desktop/locales/en/workspace.json`：新增概览页签与概览分区、`spaces` 三段点击的筛选文案键（键名自拟但中英齐全）。
- `desktop/src/components/teams/project-space.test.tsx`：补侧栏打开具体项目、概览分区渲染、任务总览统一行与正式事项动作门槛的断言（在既有路由 mock 模式下增补）。

### Out of scope

- 不改协作项目（tenant/collab）的 `openProject` 与共享团队工作台。
- 不改 `ProjectSpaceHome` 卡片点击的既有落点（仍对话页）；新建项目落点不变。
- 不在概览页内嵌成员人设编辑；能力配置仍走既有设置入口。

## 4. 契约引用

实现主规划 **C-03** 与 **C-04**：

- 三段点击语义、`pendingTeamOpen` 字段名与 `openTeamSpace(team_id, tab)` 动作名、`overview` 页签默认落点规则，逐条按 `C-03`/`C-04`。
- 概览与任务总览消费主规划 `C-01`/`C-02` 的 `GET /api/teams/{team_id}/overview` 响应；接口失败时整页显示错误态可重试，接口 `degraded` 非空时写明降级分区，严禁 `.catch(() => [])` 静默变空账本。

## 5. 改动清单

### 5.1 导航与侧栏（POV-02 · Muse Ember 1.1）

- `desktop/src/store.ts`：`pendingTeamOpen` 状态 + `openTeamSpace` 动作（注意 zustand persist 的 partialize 不要把瞬态字段持久化；若全量持久化需核对排除方式）。
- `desktop/src/components/teams/TeamSpaceView.tsx`：消费 `pendingTeamOpen`（`nonce` 去重），切到个人项目并透传校验后的 `initialTab`。
- `desktop/src/components/sidebar/SidebarSpaces.tsx` + `SidebarSpaces.test.tsx`：三段点击拆分与断言更新；树展开状态键 `team:<id>` 不变。

### 5.2 概览与任务总览（POV-02 · Muse Ember 1.1）

- `desktop/src/components/teams/api.ts`：`getTeamOverview` 与新类型。
- `desktop/src/components/teams/PersonalProjectWorkspace.tsx`：页签类型、页签数组、概览渲染分支；对外回调（进入群、切页签）复用现有 `handleEnterGroupChat` / `setTab` 模式。
- `desktop/src/components/teams/ProjectOverviewPanel.tsx`（新建）：五区渲染与筛选、跳转、错误态。
- `desktop/src/components/teams/ProjectTasksBoard.tsx`：统一行渲染与正式动作门槛（仅 `source === "work_item"` 显示动作）。
- `desktop/locales/zh/workspace.json`、`desktop/locales/en/workspace.json`、`desktop/src/components/teams/project-space.test.tsx`：文案与测试。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用户在侧栏点击个人项目的名称/图标，THEN 子群树展开且主区打开该项目概览页（具体项目，不是列表）；点击箭头只展开/收起；点击右上角箭头打开同一项目概览。
  - AC-1.1：`SidebarSpaces.test.tsx` 断言主按钮触发 `openTeamSpace(id, "overview")`、箭头不触发导航、子群行仍触发 `openGroupPane`；`project-space.test.tsx` 断言概览页在具体项目打开时渲染项目名与群组卡。
- **FR-2**：WHEN 打开项目概览，THEN 五区（项目头统计、群组情况、正在运行、最近任务、最近产物）按 overview 接口渲染；接口降级/失败时显示可见状态，不显示伪造空账本。
  - AC-2.1：`project-space.test.tsx` 以路由 mock 返回含运行中任务与产物的 overview，断言运行中任务标题与群组名出现在概览页；再以 mock 的 `degraded: ["work_items"]` 断言降级提示可见。
- **FR-3**：WHEN 进入任务总览，THEN 同时看到主群与讨论组的正式事项、Flow 运行、图运行与聊天任务行；正式事项行保留验收/暂停/恢复，非正式行不渲染正式动作。
  - AC-3.1：`project-space.test.tsx` 以讨论组正式事项与一条运行中聊天任务为夹具，断言两行均渲染且仅正式事项行出现动作按钮，点击正式行验收仍调用原群动作接口。
- **NFR-1**：既有深链与入口落点不变（主页卡片仍对话页、新建项目仍对话页、任务页签深链仍可直达）。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/components/sidebar/SidebarSpaces.test.tsx src/components/teams/project-space.test.tsx)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/components/sidebar/SidebarSpaces.test.tsx src/components/teams/project-space.test.tsx)`

## 8. 回滚方式

侧栏点击语义、概览页签与任务总览口径可按提交整体回退；无后端落盘变更，`pendingTeamOpen` 为瞬态状态，回滚无迁移成本。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/store.ts
desktop/src/components/teams/TeamSpaceView.tsx
desktop/src/components/sidebar/SidebarSpaces.tsx
desktop/src/components/sidebar/SidebarSpaces.test.tsx
desktop/src/components/teams/PersonalProjectWorkspace.tsx
desktop/src/components/teams/ProjectOverviewPanel.tsx
desktop/src/components/teams/api.ts
desktop/src/components/teams/ProjectTasksBoard.tsx
desktop/src/components/teams/project-space.test.tsx
desktop/locales/zh/workspace.json
desktop/locales/en/workspace.json
```

- 不得碰的文件或函数：`ChatPane.tsx`（W3 专属）、`WorkPanel.tsx`（W3 专属）、协作项目打开路径、产物空间面板内部实现。
- 清单以外的改动一律先问用户。
