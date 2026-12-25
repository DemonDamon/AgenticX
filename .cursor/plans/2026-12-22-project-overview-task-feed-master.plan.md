# project-overview-task-feed-master

Planned-with: Gemini Neon
Suggested-Impl-Model: 本文件是主规划，不直接实施
Plan-Kind: master

**文档类型：** 主规划。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。子规划按第 9 节的要求单独成文，先放 `pending/`，校验通过后再移到规划根目录实施。

**依据：** 用户复现会话 `a2b19a1b-a415-4276-b14f-fe6d8d066fc3`（2026-12-22）：用户在讨论组发「新建一个简单的任务 chengfeng…」，游承峰已实际执行（`todo_write` / 搜索 / 爬取），但项目「游戏开发工作室」任务总览为空；以及用户对成员右侧面板的参照反馈与「点具体项目直接展示项目情况」的要求。

---

## 1. 判断：做不做

### 1.1 已经有的（不得重做）

| 能力 | 已落地位置（路径 + 符号） | 依据 |
| --- | --- | --- |
| 群级正式事项与验收 | `agenticx/runtime/work_items.py` `WorkItemStore.list_items`；`GET /api/groups/{group_id}/work-items`（`agenticx/studio/server.py:8880`） | 已有看板/表格与 accept/pause/resume |
| 项目 1:N 群 | `GET /api/teams/{team_id}/groups`（`agenticx/studio/team_routes.py:252`，主群在前、子群在后）；`listTeamGroups`（`desktop/src/components/teams/api.ts:209`） | 主群 + 讨论组已建模 |
| 项目产物空间 | `ArtifactRegistry.list_artifacts`（`agenticx/team/artifacts.py:204`）；`GET /api/teams/{team_id}/artifacts`；前端 `listTeamArtifacts`（`api.ts:248`） | 已有产物面板 `ProjectArtifactsPanel` |
| Flow 运行历史 | `FlowStore.list_runs(team_id)`（`agenticx/studio/flow_routes.py:88`）；前端 `listFlowRuns`（`flows/api.ts:126`） | 任务总览已合并 Flow 运行 |
| 图运行（workforce） | `GraphRunStore.list_by_group_id`（`agenticx/runtime/graph/store.py:97`）；`GET /api/graph/runs` 按会话查 | 群聊派活已生成图任务节点 |
| 会话运行态 | `SessionManager.list_sessions`（`agenticx/studio/session_manager.py:1715`）含 `execution_state`；`GroupSessionDispatcher.active_snapshot`（`agenticx/studio/group_dispatcher.py`） | 已能回答「谁在运行」 |

### 1.2 仍然缺的

| 编号 | 差距 | 证据（路径、符号、行号或复现方式） | 用户能感知的后果 |
| --- | --- | --- | --- |
| G-01 | 群聊里发起的任务不登记为事项，任务总览看不见 | `GROUP_MEMBER_BLOCKED_TOOLS` 含 `work_item_upsert`（`agenticx/runtime/group_router.py:636-644`），成员只能 `todo_write`；`ProjectTasksBoard` 只读 `team.group_id` 主群事项（`ProjectTasksBoard.tsx:110-112`）；复现会话两个群的 `work-items` 接口均返回 `[]`，而图运行 `gr_976393baca324f7c` 已建任务节点 | 用户发了任务、成员正在干，项目页却显示「还没有事项或流程运行记录」 |
| G-02 | 任务总览只汇总项目主群，项目下子群（讨论组）任务不可见 | `ProjectTasksBoard` 与 `GlobalTasksBoard`、`ProjectDialogueWorkbench` 均只传 `team.group_id`；项目实际有主群 `6ba8e8a2d340` 与讨论组 `fd6d94990e83` 两个群 | 讨论组干的活不进项目账本 |
| G-03 | 点侧栏具体项目只是展开子群树，不展示项目情况 | `SidebarSpaces.tsx:410-444` 项目行整行 `onClick={toggleSpace}`；右上角箭头 `setMainView("teams")` 只跳项目列表主页（`SidebarSpaces.test.tsx:159-180` 断言即如此）；个人项目无全局打开具体项目的导航状态（`TeamSpaceView` 内部 `activeView`） | 用户点「游戏开发工作室」期望看项目全貌，却只看到两个群名 |
| G-04 | 缺少成员/群视角的「最近任务、最近产物」右侧上下文 | 群聊右侧工作面板只展示本群正式事项（`WorkPanel.tsx:1456,3302`）与本会话产物路径；无「由我发起」筛选与跨群最近任务列表 | 发起人找不到自己发过的任务在哪个群、做到哪一步 |

### 1.3 结论

做。分三波推进：
- **W1（统一任务源 · 账本）**：新增项目级统一任务提要接口，聚合全部群的正式事项、Flow 运行、图运行与运行中聊天会话，冻结统一行结构；任务总览改读统一源，不再只看主群。
- **W2（项目概览 · 落点）**：侧栏项目行点击拆分（箭头只展开、项目名直达项目概览、右上角箭头打开同一具体项目），项目工作台新增「概览」首屏，展示群组情况、正在运行、最近任务、最近产物。
- **W3（右侧上下文 · 发起人视角）**：群聊右侧工作面板补「最近任务（由我发起/全部）+ 最近产物」，与项目概览共用同一统一任务源，不另造数据。

## 2. 参照：借什么、不借什么

| 参照来源 | 借鉴 | 不借鉴 |
| --- | --- | --- |
| 用户提供的成员右侧面板截图（2026-12-22）：身份卡 + 工作详情/能力配置页签 +「由我发起」筛选 + 最近任务 + 最近产物 | 「发起即入列」的任务心智；按发起人筛选；任务与产物同屏；空状态明确引导 | 不复制其视觉皮肤；不把官方精选成员卡搬到 Near 本地分身上；页签只复用现有分身设置入口 |
| Near 现有项目空间五页签（对话/任务总览/Agent Flow/产物空间/项目配置） | 概览只新增首屏页签，既有四页签与深链（`initialTab`）全部保留 | 不重排既有页签顺序；从任务总览入口进入仍落任务页 |

## 3. 北极星与非目标

### 3.1 一句话

> 用户在任何群里发起的任务，项目概览和右侧面板立刻可见它由谁发起、谁在干、进行到哪一步、产出过什么。

### 3.2 非目标（全计划有效，不得顺手做）

- 不改变正式事项（`WorkItem`）的验收语义与 `accept/pause/resume` 权限：正式事项仍只能由用户在任务页验收，成员不能自验收。
- 不要求群成员获得 `work_item_upsert` 工具；聊天任务靠服务端统一提要派生呈现，不靠成员自觉登记。
- 不改 `messages.json`、图运行 `run.json`、事项 `work_items.json` 的既有落盘格式，只读聚合。
- 不动企业协作（tenant）项目的打开路径；本规划只覆盖个人项目（`scope=local`）侧栏行与项目工作台。
- 不重做产物空间本身；概览与右侧面板只展示最近产物索引并能跳回产物空间/来源会话。

## 4. 分层职责

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| `agenticx/team/task_feed.py`（新增） | 纯聚合：把事项、Flow 运行、图运行、聊天会话四类原始行归一成统一任务行；去重、状态归一、排序、统计 | 不读文件系统、不调 LLM、不做 HTTP |
| `agenticx/studio/team_routes.py` 项目概览路由 | 按 `team_id` 汇总全部群的四类源数据后调用纯聚合，返回 `GET /api/teams/{team_id}/overview` | 不改任何源存储；源读失败按分区降级为空列表并在 `degraded` 中声明，不伪造空账本 |
| Desktop 项目工作台 | 新增「概览」页签消费概览接口；任务总览改读统一任务行（正式事项动作仍调原接口） | 不在前端逐群拼装四类源、不用 `.catch(() => [])` 掩盖分区失败 |
| Desktop 侧栏与全局导航 | 项目行三段点击语义：箭头展开、项目名打开具体项目概览、右上角箭头打开同一项目 | 不改协作项目的 `openProject` 路径 |
| Desktop 群聊右侧工作面板 | 按当前群过滤概览的最近任务/最近产物；「由我发起 / 全部」筛选 | 不新造任务登记入口 |

## 5. 冻结契约

子规划只能实现这些契约，不能改写。字段名、文件名、状态名都以本节为准。确实要改，先改这里，并在第 10 节记下原因。

### C-01 统一任务行（UnifiedTaskRow）

`GET /api/teams/{team_id}/overview` 返回 `tasks: UnifiedTaskRow[]`，每行字段固定：

- `kind: "task"`、`source: "work_item" | "flow_run" | "graph_run" | "chat_session"`、`id: string`（源内唯一 id）、`title: string`。
- `status: "in_progress" | "review" | "done" | "stopped"`（界面列归一值）、`raw_status: string`（源原始状态）。
- `initiator_kind: "human" | "agent" | "system"`、`initiator_id: string`、`initiator_name: string`。
- `owner_kind: "human" | "avatar" | "meta"`、`owner_id: string`、`owner_name: string`。
- `group_id: string`、`group_name: string`、`group_kind: "main" | "sub" | ""`。
- `session_id: string`（无则 `""`）、`created_at_ts: number`（秒）、`updated_at_ts: number`（秒）。
- `artifact_paths: string[]`、`source_preview: string`。

派生规则冻结：
- `work_item`：`WorkItem.to_dict()` 直映射；`initiator = human/我`（本地桌面端 token 发起）；状态按现有看板映射（`open/in_progress→in_progress`、`submitted→review`、`accepted→done`、`paused/cancelled→stopped`）。
- `flow_run`：`FlowStore.list_runs(team_id)`；`initiator` 取运行 `created_by`（`local-owner` 归一为 `human/我`）；状态 `running→in_progress`、`waiting_human→review`、`succeeded→done`、其余→`stopped`；`group_id` 置空字符串、`group_kind` 置 `""`。
- `graph_run`：各群 `GraphRunStore.list_by_group_id`；标题取首个 `kind=task` 节点 `label` 首行、`【任务名称】` 前缀可解析则只留名称部分；`owner` 取该节点 `agent_id`；`initiator=human/我`（workforce 派活源自用户消息）；同 `session_id` 与 `chat_session` 行合并只保留 `graph_run` 行（去重键 `session_id`）。
- `chat_session`：在该项目群下且（`execution_state == "running"` 或存在图运行或最近用户消息后仍无助手终答）的会话；标题取 `session_name`，为空取首条用户消息前 60 字；`owner` 取调度器活跃成员，无活跃则取最后发言成员；无图运行的已结束普通聊天会话**不**进任务列表（避免把闲聊变成任务）。

### C-02 项目概览响应

`GET /api/teams/{team_id}/overview?limit=30`（`limit` 上限 100）返回：

- `ok: true`、`team: {id, name, description, norms, group_id, scope}`。
- `groups: [{group_id, name, group_kind, avatar_ids, running_agents: [{agent_id, avatar_name}], running_session_ids}]`，主群在前。
- `tasks: UnifiedTaskRow[]`（按 `updated_at_ts` 倒序）、`running_tasks: UnifiedTaskRow[]`（`tasks` 中 `status == "in_progress"` 的子集，前端可直接过滤，后端同时给出便于右侧面板低成本并行请求）。
- `recent_artifacts: [{artifact_id, path, title, mime, source_kind, source_run, source_member, source_session, created_at_ts}]`：项目已登记产物（`ArtifactRegistry.list_artifacts`）与事项 `artifact_paths` 去重合并，按时间倒序上限 12。
- `stats: {member_count, group_count, task_count, in_progress_count, review_count, done_count, artifact_count}`。
- `degraded: string[]`：源读取失败或部分不可用的分区名（如 `"work_items" | "flow_runs" | "graph_runs" | "sessions" | "artifacts"`）；全量正常时为空数组。接口整体失败（如团队不存在）仍返回 HTTP 404 `team_not_found`，不得用空概览掩盖。

鉴权走既有 `_check_token`（`check_token` 回调）。路由注册在 `register_team_routes` 内，复用既有 `registry.get_team` 与 `app.state.group_registry`；`session_manager` 与 `group_dispatchers`、产物注册表均从 `app.state` 在请求时读取，缺失时按 `degraded` 降级，不新增注册签名参数。

### C-03 侧栏项目行三段点击

- 展开箭头（独立小按钮）：仅切换该项目子群树展开/收起，不打开任何页面。
- 项目图标/名称（行主按钮）：展开子群树并触发全局导航打开该具体个人项目，初始页签为新增的 `overview`。
- 右上角箭头（悬停按钮）：打开同一具体个人项目 `overview`（`stopPropagation`，不得跳项目列表主页）。
- 协作项目行保持现状（`openProject`）。
- 全局导航新增过渡状态（store 内）：`pendingTeamOpen: {team_id: string, tab: string, nonce: number} | null` 与 `openTeamSpace(team_id, tab)` 动作（同时 `setMainView("teams")`）；`TeamSpaceView` 消费后切到对应个人项目并按 `nonce` 去重。字段名为冻结契约，前端各子规划不得另名。
- 子群行（主群/讨论组）点击语义不变：打开该群会话窗格。
- 无群项目的空群行点击：打开该项目 `overview`（不再跳列表页）。

### C-04 项目概览页与右侧面板共用同一任务源

- `PersonalProjectTab` 新增 `"overview"` 并置于页签首位；仅侧栏点击（C-03）默认落 `overview`，项目主页卡片与既有深链入口保持原默认（对话/任务），新建项目仍落对话。
- 概览页分区：项目头（名称/简介/规范 + 四项统计）、群组情况（每群成员、运行中成员、可进入）、正在运行（`running_tasks`）、最近任务（`tasks`，支持「由我发起/全部」筛选）、最近产物（`recent_artifacts`，可跳产物空间）。
- 任务总览页改读 `overview.tasks` 全量统一行：正式事项行保留验收/暂停/恢复动作（仍调原群接口，`group_id` 取行内字段而不是只用主群）；非正式事项行只展示状态与来源跳转，不渲染正式动作按钮。
- 群聊右侧工作面板「最近任务」按当前 `group_id` 过滤同一 `tasks`，产物区展示 `recent_artifacts` 中 `source_session == 当前会话` 或同群事项产物的子集；筛选状态本地保存，不写后端。

## 6. 子规划清单与推荐实施模型

| 子规划文件 | 波次 | 模型 | 理由 |
| --- | --- | --- | --- |
| `2026-12-22-pov-01-task-feed-api.plan.md` | W1 | Muse Ember 1.1 | 纯聚合逻辑 + 单个只读路由，规则密集但范围小，适合中档实施模型配强测试 |
| `2026-12-22-pov-02-project-overview-ui.plan.md` | W2 | Muse Ember 1.1 | 侧栏点击拆分、全局导航、概览页与任务总览切换，跨文件联动面最大，需要同一模型一气贯通 |
| `2026-12-22-pov-03-context-panel-feed.plan.md` | W3 | Muse Ember 1.1 | 只在既有右侧工作面板加两个分区，复用 W1 接口与 W2 组件，范围最小 |

## 7. 波次与依赖

- W1 与 W2 前端可在契约冻结后并行开工：W2 只按 C-01/C-02 字段消费 `overview` 接口，接口未就绪时用固定夹具测试（`project-space.test.tsx` 的路由 mock 模式）。
- W3 依赖 W1 接口字段稳定（只需 `tasks`/`recent_artifacts` 两段），可在 W2 进行中并行，但不得与 W2 同时改 `ChatPane.tsx`；W3 只碰 `WorkPanel.tsx` 并须逐 hunk 保全既有未提交改动。
- 三波共同验收门：后端 `pytest` 新聚合测试 + 既有群聊/事项回归；前端 `vitest` 侧栏、项目空间、工作面板三组用例；隔离 `HOME` 冷启动冒烟；真实浏览器 E2E 复测复现会话场景（讨论组发任务 → 项目概览可见运行中任务 → 任务总览可见 → 右侧面板可见）。

### 7.1 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| `chat_session` 派生口径过宽，把闲聊会话误报成任务 | 任务总览被噪声淹没 | 派生条件冻结在 C-01（运行中/有图运行/未终答），已结束纯闲聊不入表，并有单测锁定 |
| overview 聚合跨群读四类源，单源损坏拖垮整页 | 项目概览白屏 | 分区降级 + `degraded` 明示，绝不用空列表冒充正常空账本 |
| `WorkPanel.tsx` 混有用户未提交改动 | 误覆盖用户工作 | W3 逐 hunk 保全，提交时用基线 diff 核对仅新增分区 |
| 全局导航瞬态字段被持久化导致重启后误打开项目 | 重启落点异常 | `pendingTeamOpen` 不进 persist（partialize 排除或仅内存态），并有重启后落点回归检查 |

回滚：三波均可按提交整体回退；无落盘格式变更，无数据迁移。

## 8. 验收门（主规划级）

| 波次 | 验收项 | 验证人 | 判定命令 / 方式 |
| --- | --- | --- | --- |
| W1 | overview 接口四类行归一、去重、降级与 404 语义正确 | 父 Agent（独立验收，不由实施子 Agent 自证） | `python -m pytest -o addopts='' tests/test_team_task_feed.py -q` |
| W2 | 侧栏三段点击、概览五区渲染、任务总览全群统一行与正式动作门槛正确 | 父 Agent（独立验收） | `(cd desktop && npx vitest run src/components/sidebar/SidebarSpaces.test.tsx src/components/teams/project-space.test.tsx)` |
| W3 | 右侧面板「由我发起」筛选与最近产物分区正确，且 `WorkPanel.tsx` 既有未提交改动保全 | 父 Agent（独立验收）+ 用户桌面实测 | `(cd desktop && npx vitest run src/components/work-panel/WorkPanel.test.tsx)` 后由用户重启桌面端实测复现路径 |
| 全波次 | 复现会话路径端到端成立：讨论组发任务 → 项目概览可见运行中任务 → 任务总览可见 → 右侧面板可见 | 父 Agent（Playwright E2E）+ 用户实测 | 隔离 `HOME` 冷启动冒烟 + 浏览器 E2E 四场景复测 |

- 在讨论组发「新建一个简单任务 chengfeng…」后，不点任何登记按钮，项目概览「正在运行」与最近任务中可见该任务，任务总览同源可见。
- 点击侧栏项目名直达该项目概览页；点击箭头只展开树；右上角箭头打开同一项目而非项目列表。
- 任务总览同时包含主群与讨论组的正式事项、Flow 运行、图运行和运行中聊天任务，正式事项的验收动作仍可用。
- 群聊右侧面板能按「由我发起」筛出当前用户发起的最近任务，并看到该会话最近产物；无数据时有明确空状态，不显示假数据。

## 9. 子规划编写要求

每个子规划顶部记录 `Planned-with`、`Suggested-Impl-Model`、`Plan-Kind: sub`、`Parent-Plan`，并包含：根因与证据、契约引用（本主规划的 C 编号）、改动清单（精确到文件与锚点）、逐条 FR/AC（写成 AC-1.1 形式）、测试命令、完成判定、回滚方式、越界边界（代码块一行一个允许文件）。

## 10. 契约变更记录

（空。实施中如须改 C-01~C-04，先改本节再改子规划。）
