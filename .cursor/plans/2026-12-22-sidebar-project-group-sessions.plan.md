# sidebar-project-group-sessions

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: single

**起草时核对过的仓库状态：** `feat/near-team-workspace` `3f969dcd5`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

侧栏「空间」区能直接看到每个项目群下面的聊天记录：个人项目树展开后，点群行旁的展开箭头列出该群最近会话，点会话直达；同时修复个人项目列表加载失败时被静默吞成空列表的问题。

## 2. 根因与证据

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 「空间」的会话行只来自手动指派映射 `session_space`；无映射的会话全部落进「任务」平铺列表 | `desktop/src/utils/sidebar-session-history.ts` `splitRowsBySpace`；映射唯一写入点 `desktop/src/components/ChatPane.tsx:11231`（空间行「+」新建时） | 481–497 |
| 用户真实落盘核对：`~/.agenticx/spaces.json` 仅有 1 个本地空间（`plans`）且 `session_space` 只有 2 条；后端 811 个会话中群聊会话 36 个，被映射进空间的 0 个 | `desktop/electron/local-spaces.ts` `readLocalSpaces` / `assignSessionToSpace` | 41–70 / 132–140 |
| 个人项目行展开后只渲染群名行（点击开群窗格），群下会话从未渲染 | `desktop/src/components/sidebar/SidebarSpaces.tsx` 个人项目分支 `projGroups.map` | 466–482 |
| 个人项目加载失败被静默重置为空列表且无重试，截图中「空间」计数只剩本地空间数 | `desktop/src/components/sidebar/SidebarSpaces.tsx` `reload` 中 `listTeams` catch 分支与计数口径（`spaces + personalProjects + projects`） | 169–189 / 125–130 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/utils/sidebar-session-history.ts`：新增纯函数 `buildSessionsByGroup(rows)`——只收 `avatar_id` 以 `group:` 开头且群 id 非空的行，按群 id 分桶，每桶按 `getSidebarSessionActivityTs` 倒序；不截断（截断与「还有 N 条」由 UI 层做）。导出预览上限常量 `SIDEBAR_GROUP_SESSION_PREVIEW_LIMIT = 8`。
- `desktop/src/components/sidebar/SidebarSessionHistory.tsx`：用 `filteredForBuckets` 计算 `sessionsByGroup` 并作为新 prop 传给 `SidebarSpaces`（筛选/搜索口径与现有任务列表一致，不另拉数据）。
- `desktop/src/components/sidebar/SidebarSpaces.tsx`：
  - Props 新增可选 `sessionsByGroup?: Record<string, SidebarSessionRow[]>`。
  - 群行拆两段：展开箭头小按钮（仅该群有会话时渲染）只切换 `expanded["groupSessions:<groupId>"]`；群名主按钮语义不变（打开群窗格）。
  - 展开后在群行下方缩进渲染该群最近会话：标题用既有 `sidebarSessionLabel(row)`、时间用既有相对时间格式化（照空间会话行现有渲染写法），点击调用既有 `onOpenSession(row)`；超过预览上限时尾行显示总数提示（不可点击文案）。
  - 个人项目加载：新增 `personalProjectsLoadFailed` 状态，`listTeams` 失败时置真并渲染「项目加载失败，点击重试」行（点击调用既有 `reload`）；失败且列表为空时每 5s 自动重试加载，成功后清除失败态。自己传入 `personalProjects` prop 的测试/嵌入场景不启用该逻辑。
- `desktop/src/utils/sidebar-session-history.test.ts`：`buildSessionsByGroup` 分桶、排序、忽略非群行与空群 id 的断言。
- `desktop/src/components/sidebar/SidebarSpaces.test.tsx`：群会话展开渲染与点击回调、加载失败提示行与点击重试恢复的断言更新。
- `desktop/locales/zh/workspace.json`、`desktop/locales/en/workspace.json`：新增 `spaces.expandGroupSessions`、`spaces.collapseGroupSessions`、`spaces.moreGroupSessions`（含数量占位）、`spaces.projectsLoadFailedRetry` 中英键（用 `tWorkspace` 消费，与 POV-02 的 `spaces.*` 口径一致）。

### Out of scope

- 不改本地文件夹空间的指派语义（`session_space` 仍只在空间行「+」新建时写入）。
- 不改「任务」平铺列表的排序、搜索与筛选口径；群会话在任务列表中继续照常出现（不去重、不隐藏）。
- 不改项目概览页与右侧面板（POV-01~03 已落地的统一任务源不受影响）。

## 4. 契约引用

实现用户 2026-12-22 诉求：空间区应展示所有项目的聊天/群聊记录。

- 分桶键与后端会话归属一致：`avatar_id = "group:<group_id>"`，桶键为去掉前缀的 `group_id`。
- 群行主按钮语义冻结：点击打开群窗格（现状不变）；展开箭头只切换会话列表；会话行点击走既有 `onOpenSession(row)`。
- 数据只来自上层已加载的会话列表并随其 5s 轮询一起更新，不新增接口、不新增轮询。

## 5. 改动清单

- `desktop/src/utils/sidebar-session-history.ts` + `sidebar-session-history.test.ts`：`buildSessionsByGroup` 与 `SIDEBAR_GROUP_SESSION_PREVIEW_LIMIT` 及单测。
- `desktop/src/components/sidebar/SidebarSessionHistory.tsx`：`sessionsByGroup` 计算与透传 prop。
- `desktop/src/components/sidebar/SidebarSpaces.tsx` + `SidebarSpaces.test.tsx`：群行两段点击、会话列表渲染、加载失败重试行与自动重试。
- `desktop/locales/zh/workspace.json`、`desktop/locales/en/workspace.json`：四个新文案键。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用户在侧栏展开某个人项目并点开某群的会话箭头，THEN 该群最近会话按活跃时间倒序出现在群行下方（最多预览 8 条，超出部分显示总数提示），点击任一会话直接打开该会话窗格。
  - AC-1.1：`sidebar-session-history.test.ts` 断言分桶与倒序；`SidebarSpaces.test.tsx` 断言箭头展开后会话行可见且点击触发 `onOpenSession`，群主行点击仍触发 `openGroupPane`。
- **FR-2**：WHEN 个人项目列表加载失败，THEN 空间区显示可点击的失败重试行，且系统每 5s 自动重试；恢复后项目行正常出现、失败行消失。
  - AC-2.1：`SidebarSpaces.test.tsx` 以 `listTeams` 首次 rejects、再次 resolves 为夹具，断言失败行可见、点击重试后项目行出现。
- **NFR-1**：本地文件夹空间、「任务」列表与项目概览行为零回归；自己传入 `personalProjects` 的旧调用方不受影响。

## 7. 测试命令

```bash
(cd desktop && npx vitest run src/utils/sidebar-session-history.test.ts src/components/sidebar/SidebarSpaces.test.tsx src/components/sidebar/SidebarSessionHistory.test.tsx)
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/utils/sidebar-session-history.test.ts src/components/sidebar/SidebarSpaces.test.tsx)`

## 8. 回滚方式

按提交范围回退即可；无落盘结构变更。展开状态沿用既有 `expanded` 记录（多一个 `groupSessions:` 前缀键），旧版本忽略未知键，无迁移成本。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/utils/sidebar-session-history.ts
desktop/src/utils/sidebar-session-history.test.ts
desktop/src/components/sidebar/SidebarSessionHistory.tsx
desktop/src/components/sidebar/SidebarSpaces.tsx
desktop/src/components/sidebar/SidebarSpaces.test.tsx
desktop/locales/zh/workspace.json
desktop/locales/en/workspace.json
```

- 不得碰的文件或函数：`ChatPane.tsx`、`WorkPanel.tsx`、本地空间 Electron 侧（`local-spaces.ts`）、项目概览/任务总览组件。
- 清单以外的改动一律先问用户。
