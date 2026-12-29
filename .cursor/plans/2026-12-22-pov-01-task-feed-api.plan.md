# pov-01-task-feed-api

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-22-project-overview-task-feed-master

**起草时核对过的仓库状态：** `feat/near-team-workspace` `7bc8c19f9`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

新增项目级统一任务提要：一个只读接口把项目全部群的正式事项、Flow 运行、图运行与运行中聊天会话归一成同一行结构，彻底解决「聊天里发了任务，项目账本里查不到」。

## 2. 根因与证据

对应主规划 `G-01`、`G-02`（契约 `C-01`、`C-02`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 群成员被禁止调用 `work_item_upsert`，聊天任务不会登记成正式事项 | `agenticx/runtime/group_router.py` `GROUP_MEMBER_BLOCKED_TOOLS` | 636–653 |
| 复现会话所在讨论组无事项文件，图运行 `gr_976393baca324f7c` 已生成任务节点（chengfeng / Noca 调研） | `~/.agenticx/graph_runs/gr_976393baca324f7c/run.json`；`~/.agenticx/groups/fd6d94990e83/` 目录无 `work_items.json` | — |
| 正式事项只挂群维度，项目维度无汇总接口；`list_sessions` 已给出 `avatar_id=group:<gid>` 与归一后的 `execution_state` | `agenticx/studio/server.py:8880` `list_work_items`；`agenticx/studio/session_manager.py:1715` `list_sessions` | 8880–8890 / 1715–1760 |
| 图运行已有按群列举的现成存储接口 | `agenticx/runtime/graph/store.py` `GraphRunStore.list_by_group_id` | 97–117 |
| Flow 运行已有按项目列举接口，运行记录含 `created_by` 与 `artifact_refs` | `agenticx/studio/flow_routes.py:79-88`；`agenticx/flow/store.py:118-140` `FlowRun.to_dict` | 79–88 / 118–140 |

## 3. In scope / Out of scope

### In scope

- `agenticx/team/task_feed.py`（新建）：纯聚合函数，不读文件系统。
  - `normalize_work_item(item: dict, *, group: dict) -> dict`、`normalize_flow_run(run: dict) -> dict`、`normalize_graph_run(run: dict, *, group: dict, sessions_by_id: dict) -> dict`、`normalize_chat_session(session: dict, *, group: dict, active_agents: ...) -> dict | None`。
  - `build_team_overview(*, team: dict, groups: list[dict], work_items_by_group: dict[str, list[dict]], flow_runs: list[dict], graph_runs_by_group: dict[str, list[dict]], sessions: list[dict], artifacts: list[dict], degraded: list[str], limit: int) -> dict`：按主规划 `C-01`/`C-02` 拼装 `groups` 摘要、`tasks`（图行与同会话聊天行按 `session_id` 去重，保留图行）、`running_tasks` 子集、`recent_artifacts`（登记产物与事项 `artifact_paths` 按路径去重）、`stats`。
  - 时间戳归一辅助：ISO 字符串（含 `Z`）与 epoch 秒统一转 `*_ts` 浮点秒；无法解析置 `0.0`。
- `agenticx/studio/team_routes.py`：在 `register_team_routes` 内新增 `GET /api/teams/{team_id}/overview`（锚点：`list_team_groups` 路由附近）；从 `app.state` 读取 `session_manager`、`group_dispatchers`、`artifact_registry`、`group_registry`，缺失则向 `degraded` 记分区名后降级；事项走 `get_work_item_store().list_items(gid)`，图运行走 `get_default_store().list_by_group_id(gid)`，Flow 运行走 `FlowStore(registry).list_runs(team_id)`，会话走 `run_in_persist_pool(session_manager.list_sessions, None)` 后按群过滤；负责人/活跃成员名称用 `app.state.avatar_registry` 解析，失败回落 id 原样。
- `tests/test_team_task_feed.py`（新建）：纯聚合单测 + 路由级测试。

### Out of scope

- 不修改 `work_item_upsert` 的屏蔽规则，不给群成员新增登记工具。
- 不写任何源存储（事项、图运行、Flow 运行、会话、产物索引一律只读）。
- 不改既有 `GET /api/groups/{group_id}/work-items`、`GET /api/graph/runs`、`GET /api/flows/runs` 的响应结构。

## 4. 契约引用

实现主规划 **C-01** 与 **C-02**：

- `GET /api/teams/{team_id}/overview?limit=30` 响应形状逐字段按 `C-02`；统一任务行逐字段按 `C-01`，含四类 `source`、去重规则与状态归一表。
- `chat_session` 行只对「运行中，或有同会话图运行，或最近一条用户消息后会话仍为 `running`」的会话生成；已结束的纯闲聊会话不进任务列表。
- 源分区读取异常时接口仍返回 200 + 对应分区空列表 + `degraded` 含分区名；团队不存在仍返回 404 `team_not_found`。

## 5. 改动清单

### 5.1 纯聚合（POV-01 · Muse Ember 1.1）

- `agenticx/team/task_feed.py`：四类 `normalize_*`、`build_team_overview`、时间戳与状态归一小函数；文件头 `Author: Damon Li`，注释纯英文。
- `tests/test_team_task_feed.py`：覆盖四类行归一、图/聊天同会话去重、排序与上限、`stats` 计数、事项产物与登记产物按路径去重、已结束闲聊会话不入表、ISO 时间转 epoch。

### 5.2 路由（POV-01 · Muse Ember 1.1）

- `agenticx/studio/team_routes.py`：新增 overview 路由；仅加路由与必要的顶部 import，不改 `register_team_routes` 签名（依赖经 `app.state` 读取）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 项目下任一群存在正式事项或 Flow 运行，THEN overview 的 `tasks` 中出现两类对应行，且状态、负责人、所属群按 `C-01` 归一正确。
  - AC-1.1：`tests/test_team_task_feed.py` 断言 `work_item` 与 `flow_run` 两行字段完整、状态映射正确、`group_kind` 主群/子群正确。
- **FR-2**：WHEN 群聊派生图运行且会话仍在运行（如复现会话 chengfeng 任务），THEN overview 只出现一行 `graph_run` 任务（不与 `chat_session` 行重复），且出现在 `running_tasks` 中。
  - AC-2.1：`tests/test_team_task_feed.py` 以同 `session_id` 的图运行 + 运行中会话为夹具，断言去重后行数、标题解析（`【任务名称】chengfeng` 只留名称）、运行态。
- **FR-3**：WHEN 某源分区读取失败，THEN 接口返回 200 且 `degraded` 声明该分区，其余分区数据照常返回；团队不存在返回 404。
  - AC-3.1：`tests/test_team_task_feed.py` 路由级测试覆盖正常拼装、单分区降级、404 三种情形（用 monkeypatch 让某存储抛错）。

- **NFR-1**：聚合为纯函数可脱离文件系统单测；既有事项/图/Flow 接口与群聊回归零影响。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_team_task_feed.py tests/test_group_async_dispatcher.py tests/test_group_reattach_visibility.py -q
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_task_feed.py -q`

## 8. 回滚方式

删除新增路由与 `task_feed.py` 即可，前端在未切换消费前不受影响；无落盘格式变更。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/task_feed.py
agenticx/studio/team_routes.py
tests/test_team_task_feed.py
```

- 不得碰的文件或函数：`agenticx/runtime/group_router.py` 工具屏蔽表、`WorkItemStore` 写路径、既有三个源接口的响应结构。
- 清单以外的改动一律先问用户。
