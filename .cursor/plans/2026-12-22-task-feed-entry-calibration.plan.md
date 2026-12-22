# task-feed-entry-calibration

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: single

**起草时核对过的仓库状态：** `feat/near-team-workspace` `378d1a84c`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

把统一任务源（`GET /api/teams/{team_id}/overview` 的 `tasks`）的入表口径对齐到「真干活才入表」：投影图不产行、纯文本问答运行中不冒充任务、已结束会话的图任务不再永久停在待确认。

## 2. 根因与证据

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 投影图 `gr_pres_*`（`meta.source="presence"`、`ephemeral=True`、只有 human/agent 节点）无 task 节点时走标题兜底，生成标题为「你」、状态 `review` 的永久假任务行 | `agenticx/team/task_feed.py` `normalize_graph_run` 标题兜底段；产生方 `agenticx/runtime/graph/social.py:58-83` | 338–347 |
| 离线复现（同一套聚合代码读真实落盘）：讨论组 2 个图运行中 1 个是投影图，主群 22 个中 1 个是投影图，均被归一为 `title="你", status="review"` | `GraphRunStore.list_by_group_id` + `normalize_graph_run` 实测输出 | — |
| 聊天行入表条件仅为会话 `execution_state == "running"`，与是否真实执行无关，问完即消失 | `agenticx/team/task_feed.py` `normalize_chat_session` 与 `_is_running` | 121 / 403–418 |
| 图行状态只看运行态与原始状态：会话已结束后 `status="open"` 的图永远落 `review` | `agenticx/team/task_feed.py` `normalize_graph_run` 状态段 | 349–356 |

## 3. In scope / Out of scope

### In scope

- `agenticx/team/task_feed.py`：
  - `normalize_graph_run` 改为可返回 `None`：`meta.ephemeral` 为真、`meta.source == "presence"`、或不存在 `kind == "task"` 节点时返回 `None`（无标题兜底产行）；`build_team_overview` 跳过 `None` 行且不把其 `session_id` 计入图去重集合。
  - `normalize_chat_session` 增加执行证据门槛：新增可选参数 `has_execution_evidence: bool = False`，为假直接返回 `None`（即使运行中）；证据由路由层按会话计算后传入（见下）。
  - 图行状态收敛：同会话存在于 `sessions_by_id` 且非运行中、归一后执行态为终态（`idle` / `interrupted` / `failed`，以路由传入的列表行 `execution_state` 已归一值为准）时，原始状态不在 done/stopped 集合的图行归一为 `done`（原始 `failed` 仍归 `stopped`，优先于该规则）；会话不存在时保持现有 `review`。
- `agenticx/studio/team_routes.py`：overview 路由组装时，对每个群下的运行中会话计算执行证据并以 `execution_evidence_by_session: dict[str, bool]` 传入 `build_team_overview`（新增可选参数，默认空）。证据口径任一成立：`~/.agenticx/sessions/<sid>/tool_call_observations.json` 存在且为非空列表，或同会话 `subagent_runs/` 目录下存在任一 `*.json`。会话根目录从 `session_manager._sessions_root` 取（与既有 reattach 代码同口径），读取失败或结构异常按无证据处理且不进 `degraded`。
- `tests/test_team_task_feed.py`：更新既有聊天行与图行用例口径并新增三组断言：投影图不产行（ephemeral / presence / 无 task 节点三种）、无执行证据的运行中会话不产行且有证据时产行、会话已终态时 open 图行收敛为 `done` 而原始 `failed` 仍为 `stopped`。

### Out of scope

- 不改图运行的产生路径（presence 图仍照常生成供投影使用，只是不再进任务提要）。
- 不改 workforce 的分解启发式（`_is_complex_multistep_task`）与规划器行为。
- 不改前端消费逻辑与任务行字段结构（`source/status` 取值集合不变）。

## 4. 契约引用

承接主规划 `2026-12-22-project-overview-task-feed-master` 的 C-01/C-02（字段与状态集合不变），本规划只收紧三类派生行的入表与状态条件：

- 投影图（ephemeral / presence / 无 task 节点）永不出现在 `tasks` 中。
- `chat_session` 行出现的前提从「运行中」收紧为「运行中且有执行证据」。
- 图行在会话已终态时必须收敛到 `done`/`stopped`，不得停留在 `review`；会话不存在时保持 `review`。

## 5. 改动清单

- `agenticx/team/task_feed.py`：`normalize_graph_run` 返回可空与状态收敛、`normalize_chat_session` 证据门槛、`build_team_overview` 的过滤与新参数。
- `agenticx/studio/team_routes.py`：overview 路由计算 `execution_evidence_by_session` 并传入。
- `tests/test_team_task_feed.py`：更新既有用例签名口径，新增三组口径断言，路由级证据组装至少一条用例（临时会话根目录写 observations 文件夹具）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 图运行是投影图或无 task 节点，THEN 它不出现在 overview 的 `tasks`、`running_tasks` 与 `stats` 计数中。
  - AC-1.1：`tests/test_team_task_feed.py` 以三类投影夹具断言归一返回 `None` 且总装后计数不含投影行。
- **FR-2**：WHEN 群会话运行中但没有任何工具调用/子运行证据，THEN 不产出 `chat_session` 任务行；有证据时照常产出，标题与负责人解析不变。
  - AC-2.1：纯函数用例断言无证据返回 `None`、有证据返回行；路由级用例以临时 observations 文件断言 overview 含该聊天行。
- **FR-3**：WHEN 图行所属会话已终态且图原始状态为 `open`，THEN 该行状态为 `done`；原始 `failed` 仍为 `stopped`；会话不存在时仍为 `review`。
  - AC-3.1：纯函数用例覆盖三种会话状态（运行中→`in_progress` 不变、终态→`done`、无会话→`review`）与原始 `failed` 例外。
- **NFR-1**：既有正式事项、Flow、workforce 图任务行字段与前端消费零回归。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_team_task_feed.py -q
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_team_task_feed.py tests/test_team_api.py tests/test_team_project_groups.py -q`

## 8. 回滚方式

按提交范围回退即可；无落盘结构变更，投影图本身不受影响。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/task_feed.py
agenticx/studio/team_routes.py
tests/test_team_task_feed.py
```

- 不得碰的文件或函数：投影图产生方 `agenticx/runtime/graph/social.py`、workforce 分解启发式、前端任何组件、既有三个源接口的响应结构。
- 清单以外的改动一律先问用户。
