# project-shell-sidebar-master

Planned-with: Gemini Neon
Suggested-Impl-Model: 本文件是主规划，不直接实施
Plan-Kind: master

**文档类型：** 主规划。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。实施以两个子规划为准。

**依据：** 用户 2026-12-24 交互评审确认：
1. 全局左侧边栏中，每个项目展开后应只展示对应的群聊（去掉第 3 层历史会话嵌套，避免窄栏严重截断）；
2. 进入具体项目后，提供专属三栏工作空间：左栏自上而下为「项目头切换器 → 1 行工作台入口 → 置顶团队助理（Super Agent）→ 群聊（叠头像 + 谁说了什么 + 运行态 + `+`）→ 私聊（项目专家 1:1 + 时间/预览 + `+`）→ 底部下沉专家团队花名册」，中间就地切换真实聊天窗格或工作台页面，右侧保留 `WorkPanel` 任务 Tab 与文件抽屉。

---

## 1. 判断：做不做

### 1.1 已经有的（不得重做）

| 能力 | 已落地位置（路径 + 符号） | 依据 |
| --- | --- | --- |
| 项目头像与极简建项 | `desktop/src/components/teams/ProjectAvatar.tsx`、`ProjectSpaceHome.tsx` | `43739b7e1` |
| 每项目专属团队助理 1:1 会话 | `agenticx/team/project_manager.py`、`POST /api/teams/{id}/assistant/session`、`usePaneNavigation.ts` `openTeamAssistantPane` | `43739b7e1` |
| 带头像项目切换下拉与四栏项目配置 | `desktop/src/components/teams/ProjectSwitcherMenu.tsx`、`PersonalProjectWorkspace.tsx` | `43739b7e1` |
| 单实例保活 `PaneManager` | `desktop/src/App.tsx:2808-2823`、`desktop/src/components/PaneManager.tsx` | 既有隐藏保活机制，切视图不丢草稿与 SSE |

### 1.2 仍然缺的

| 编号 | 差距 | 证据 | 用户能感知的后果 |
| --- | --- | --- | --- |
| G-01 | 全局侧栏个人项目下嵌套 3 层（项目→群聊→历史会话），窄栏截断严重 | `desktop/src/components/sidebar/SidebarSpaces.tsx` `groupSessions:` 分支 | 群名与会话名只剩 4–5 个字，视觉拥挤 |
| G-02 | 进入具体项目后缺少「工作台 / 置顶 Super Agent / 群聊 / 私聊 / 花名册」专属左栏，且点击聊天会被弹回全局视图 | `PersonalProjectWorkspace.tsx` 与 `TeamSpaceView.tsx` | 进项目看概览、聊群或聊团队助理时上下文断裂 |
| G-03 | 项目概览接口缺少群聊与私聊的「最后一条谁说了什么」预览摘要 | `agenticx/team/task_feed.py` `build_team_overview` | 侧栏群聊/私聊行无法展示最新动态与时间 |

### 1.3 结论

做。分两波交付：
- **W1（全局侧栏瘦身 + 后端消息预览摘要）**：精简全局侧栏项目树只展示群聊（2 层）；后端 `overview` 补齐群聊/团队助理/专家私聊的最新一句预览与时间。
- **W2（项目专属三栏工作空间）**：新增 `ProjectShellSidebar` 与 `PaneManager(focusedOnly)` 协作，实现项目内「工作台 / 置顶团队助理 / 群聊 / 私聊 / 花名册 / 项目配置」一站式就地切换，不跳出项目且保证全局唯一 `PaneManager` 实例（零重复 SSE）。

## 2. 参照：借什么、不借什么

| 参照来源 | 借鉴 | 不借鉴 |
| --- | --- | --- |
| 用户提供的项目通讯录原型（2026-12-24） | 群聊作为会话类型与私聊并列；叠头像+运行点+「谁说了什么」预览；工作台收成顶部 1 行；Super Agent 置顶；专家团队下沉为花名册 | 不做重型跨端未读计数同步（本地仅展示运行态与轻量提示）；不破坏 Near 全局多窗格自由分屏能力 |

## 3. 北极星与非目标

### 3.1 一句话

> 全局侧栏只留「项目 → 群聊」两层清爽入口；点进项目就是完整的专属三栏空间，在项目内即可无缝切换工作台、团队助理、群聊、专家私聊与花名册。

### 3.2 非目标（全计划有效，不得顺手做）

- 不复制第二套 `<ChatPane>` 实例，必须复用唯一 `<PaneManager>` 保证 SSE、草稿与确认弹窗零冲突。
- 不触碰 `ChatPane.tsx` 和 `WorkPanel.tsx` 中用户既有的未提交改动。
- 不改动企业协作项目的页面布局。

## 4. 分层职责

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| `agenticx/team/task_feed.py` & `team_routes.py` | 读各群/团队助理/专家最新会话的 `messages_tail.json`，补 `last_preview` / `last_sender` / `last_activity_ts` | 不扫描完整大历史文件 |
| `SidebarSpaces.tsx` | 全局侧栏个人项目仅展开群聊（2 层），去掉第 3 层历史会话与全局栏内的助理行 | 不承载项目内私聊与花名册 |
| `ProjectShellSidebar.tsx` + `PersonalProjectWorkspace.tsx` + `App.tsx` + `PaneManager.tsx` | 项目内三栏壳层：左栏 252px 通讯录、右侧单实例 `PaneManager(focusedOnly)` 或工作台/花名册/配置页 | 不另造聊天发送/流式引擎 |

## 5. 冻结契约

### C-01 概览消息预览字段（`GET /api/teams/{team_id}/overview`）

在既有 C-02 响应上只做向后兼容字段扩展：
- `groups[*]` 新增可选字段：`last_sender: str`、`last_preview: str`（<= 80 字，剥离 `<think>`）、`last_activity_ts: float`。
- 顶层新增可选字段：
  - `assistant_preview: {"preview": str, "last_activity_ts": float, "running": bool}`
  - `member_previews: dict[str, {"preview": str, "last_activity_ts": float, "running": bool}]`（键为专家 `avatar_id`）

### C-02 全局侧栏项目树（2 层）

- 个人项目行三段点击不变（箭头展开/收起、项目名进入项目工作空间、右上角箭头同进该项目）。
- 展开后**只渲染该项目的群聊列表**（主群在前，讨论组在后），点击群行打开群聊；移除群行下的第 3 层历史会话展开箭头与会话子列表，也移除全局侧栏内的团队助理子行（团队助理在项目专属左栏置顶展示）。

### C-03 项目三栏壳层与单实例 `PaneManager` 协同

- `store.ts` 新增瞬态字段 `projectShellChatActive: boolean`（默认 `false`，不持久化）与 `setProjectShellChatActive(active: boolean)`；退出 `mainView === "teams"` 或切回项目列表主页时自动重置为 `false`。
- `usePaneNavigation.ts` 的 `openTeamAssistantPane`、`openGroupPane`、`openMetaOrAvatarPane` 新增可选参数 `opts?: { stayInProjectShell?: boolean }`：为 `true` 时激活目标窗格并置 `projectShellChatActive = true`，保持 `mainView === "teams"`；缺省为 `false` 保持既有全局行为。
- `App.tsx` 中当 `mainView === "teams"` 时，将 `<PaneManager focusedOnly={projectShellChatActive} ... />` 与 `TeamSpaceView` 通过布局协同（`PersonalProjectWorkspace` 在左栏固定 252px，`projectShellChatActive === true` 时右侧呈现 `PaneManager` 单窗格全高，否则呈现工作台/花名册/配置页）；全局始终只有一个 `PaneManager` 挂载。

## 6. 子规划清单与推荐实施模型

| 子规划文件 | 波次 | 模型 | 理由 |
| --- | --- | --- | --- |
| `2026-12-24-psh-01-sidebar-slim-and-previews.plan.md` | W1 | Muse Ember 1.1 | 后端 `messages_tail.json` 轻量摘要 + 全局侧栏 2 层瘦身，与 W2 零重叠 |
| `2026-12-24-psh-02-project-three-column-shell.plan.md` | W2 | Muse Ember 1.1 | 项目内左栏通讯录组件 + `App.tsx`/`PaneManager`/`PersonalProjectWorkspace` 单实例三栏协同 |

## 7. 波次与依赖

- W1-Backend 与 W1-Frontend 零文件重叠，可立即并行。
- W2 消费 W1-Backend 新增的预览字段（全部可选、缺省优雅回落），在 W1 验收后立即实施。

### 7.1 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| `App.tsx` 布局调整影响 `mainView === "chat"` 普通多窗格模式 | 全局聊天分屏异常 | 仅在 `mainView === "teams" && projectShellChatActive` 时启用 `focusedOnly` 和左侧留位；`mainView === "chat"` 保持原有 100% 宽度与多窗格行为 |
| 读取 `messages_tail.json` 异常导致 overview 变慢或失败 | 项目概览加载慢 | 每群/每专家仅读最近一条会话的 `messages_tail.json`（失败吞错回落空串，不进 `degraded`） |

回滚：两波均可按提交整体回退，无持久化格式变更。

## 8. 验收门（主规划级）

| 波次 | 验收项 | 验证人 | 判定命令 / 方式 |
| --- | --- | --- | --- |
| W1 | 全局侧栏项目下仅展示群聊（2 层）；`overview` 返回群聊/团队助理/专家私聊最新预览与时间 | 父 Agent（独立验收） | `python -m pytest -o addopts='' tests/test_team_task_feed.py -q` + `(cd desktop && npx vitest run src/components/sidebar/SidebarSpaces.test.tsx)` |
| W2 | 进入项目呈现左栏（工作台 / 置顶团队助理 / 群聊叠头像+预览 / 私聊 / 花名册），切聊不跳出项目、无重复 SSE，新建项目直达团队助理对话 | 父 Agent（独立验收）+ 用户桌面实测 | `(cd desktop && npx vitest run src/components/teams/ProjectShellSidebar.test.tsx src/components/teams/project-space.test.tsx && npx vite build)` + OXC 校验 |

## 9. 子规划编写要求

子规划标注 `Plan-Kind: sub` 与 `Parent-Plan: 2026-12-24-project-shell-sidebar-master`，写明根因、契约、改动清单、FR/AC、测试命令与越界边界。

## 10. 契约变更记录

（空。）
