# psh-01-sidebar-slim-and-previews

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-24-project-shell-sidebar-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `43739b7e1`，2026-12-24。

---

## 1. Goal

1. 将全局左侧栏的个人项目树瘦身为清爽的 2 层（展开后只展示该项目下的群聊，去掉第 3 层历史会话嵌套与全局栏内助理行）；
2. 后端 `GET /api/teams/{team_id}/overview` 补齐群聊、团队助理与专家私聊的最新一句消息预览与时间戳，供项目专属三栏左侧通讯录直接消费。

## 2. 根因与证据

对应主规划 `G-01`、`G-03`（契约 `C-01`、`C-02`）。

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 全局侧栏项目下同时挂了团队助理行、群行与群下第 3 层历史会话子列表，导致窄栏文字严重截断 | `desktop/src/components/sidebar/SidebarSpaces.tsx` 个人项目展开子树 | 500–620 |
| `overview` 的 `groups` 项只有 `running_agents`，无 `last_sender`/`last_preview`/`last_activity_ts`，也无 `assistant_preview` 和 `member_previews` | `agenticx/team/task_feed.py` `build_team_overview` 与 `agenticx/studio/team_routes.py` | 555–585 / 450–540 |

## 3. In scope / Out of scope

### In scope

- **后端（W1-Backend）**：
  - `agenticx/team/task_feed.py`：
    - `build_team_overview` 新增可选参数 `group_previews: dict[str, dict] | None = None`、`assistant_preview: dict | None = None`、`member_previews: dict[str, dict] | None = None`；
    - 为每个 `groups` 摘要附加 `last_sender`、`last_preview`、`last_activity_ts`（缺省 `""` / `""` / `0.0`）；
    - 在返回顶层附加 `assistant_preview` 与 `member_previews`。
  - `agenticx/studio/team_routes.py`：
    - 新增轻量辅助 `_read_session_tail_preview(sessions_root, session_id)`：只读 `messages_tail.json`（回落 `messages.json` 尾部），取最后一条非空 `user`/`assistant` 消息，剥离 `<think>...</think>`，截断 80 字，返回 `{ sender, preview, ts }`；
    - overview 路由为每个项目群（取该群最近活跃会话）、团队助理（`team-pm:<team_id>` 最近会话）和项目专家（每个成员最近 1:1 会话）组装预览字典并传给 `build_team_overview`（解析异常静默回落空，不入 `degraded`）。
  - `tests/test_team_task_feed.py`：补群聊预览、团队助理预览与专家私聊预览及 `<think>` 剥离单测。
- **前端（W1-Frontend）**：
  - `desktop/src/components/teams/api.ts`：`OverviewGroup` 新增可选 `last_sender?: string; last_preview?: string; last_activity_ts?: number;`，`TeamOverview` 新增可选 `assistant_preview` 与 `member_previews`。
  - `desktop/src/components/sidebar/SidebarSpaces.tsx`：
    - 个人项目展开子树**只渲染 `projGroups` 群聊行**（主群 + 讨论组），每行恢复为干净单按钮（`MessageSquare` + 群名 + `主群/讨论组` 标识，点击 `openGroupPane(group)`）；
    - 移除群行左侧的第 3 层历史会话展开箭头与会话子列表；
    - 移除全局侧栏个人项目树内的「团队助理 · Super Agent」子行（改由项目专属左栏置顶展示）。
  - `desktop/src/components/sidebar/SidebarSpaces.test.tsx`：更新断言验证展开个人项目后只展示群聊行、不渲染第 3 层历史会话与全局栏内助理行。

### Out of scope

- 不改动 `SidebarSessionHistory.tsx`（保留 `sessionsByGroup` prop 兼容不破坏调用方，或仅在 `SidebarSpaces` 中标为可选忽略）。
- 不在 W1 做项目内三栏左栏（归 W2 `psh-02`）。
- 不触碰 `ChatPane.tsx`、`WorkPanel.tsx` 与 `server.py`。

## 4. 契约引用

实现主规划 **C-01** 与 **C-02**。

## 5. 改动清单

- 后端：`agenticx/team/task_feed.py`、`agenticx/studio/team_routes.py`、`tests/test_team_task_feed.py`。
- 前端：`desktop/src/components/teams/api.ts`、`desktop/src/components/sidebar/SidebarSpaces.tsx`、`desktop/src/components/sidebar/SidebarSpaces.test.tsx`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 调用 `GET /api/teams/{team_id}/overview`，THEN 返回每个群的 `last_sender`/`last_preview`/`last_activity_ts` 以及 `assistant_preview` 与 `member_previews`，且正文剥离 `<think>`。
  - AC-1.1：`tests/test_team_task_feed.py` 断言预览字段填充、`<think>` 剥离与无文件时优雅空默认。
- **FR-2**：WHEN 用户在全局侧栏展开任意个人项目，THEN 仅展示该项目下的群聊列表（2 层，主群在前、讨论组在后），不再出现第 3 层历史会话嵌套与冗余助理行。
  - AC-2.1：`SidebarSpaces.test.tsx` 断言展开后只出现主群/讨论组行、点击打开群窗格、不出现展开会话箭头。
- **NFR-1**：既有 `test_team_api.py`、`test_team_task_feed.py` 与侧栏其他本地空间/协作项目行为零回归。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_team_task_feed.py tests/test_team_api.py -q
(cd desktop && npx vitest run src/components/sidebar/SidebarSpaces.test.tsx && npx vite build)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_task_feed.py tests/test_team_api.py -q && (cd desktop && npx vitest run src/components/sidebar/SidebarSpaces.test.tsx && npx vite build)`

## 8. 回滚方式

按提交范围回退；新增预览字段全部可选，旧前端不受影响。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/task_feed.py
agenticx/studio/team_routes.py
tests/test_team_task_feed.py
desktop/src/components/teams/api.ts
desktop/src/components/sidebar/SidebarSpaces.tsx
desktop/src/components/sidebar/SidebarSpaces.test.tsx
```

- 不得碰的文件：`ChatPane.tsx`、`WorkPanel.tsx`、`server.py`、`App.tsx`、locale 文件。
- 清单以外的改动一律先问用户。
