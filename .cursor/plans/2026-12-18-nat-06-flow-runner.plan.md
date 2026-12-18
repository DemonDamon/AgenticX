# Near 团队能力补齐 06：流程运行状态机与人工确认门

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `4833843b0`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

保存在团队目录下的 Agent Flow 可以在 Studio 里启动为一次运行：运行按定义逐节点执行；到 `human_confirm` 节点必须停在 `waiting_human`，没有人决策就不前进；条件判定为假或人工拒绝时记录一条退回并只重跑退回路径上的节点；`artifact_out` 节点把上游输出写成文件并登记进团队产物空间。运行记录每次状态变化都落盘，进程中断后留下的旧运行在下次启动时标记为 `failed`。

## 2. 根因与证据

对应主规划差距 G4（协作步骤不能沉淀为多角色流程）与 G5（流程运行没有人工确认、条件退回和产物落盘），实现冻结契约 C-05 全部与 C-06 的落盘部分。定义层校验（C-04）已由 `2026-12-18-nat-05-flow-definition-v11.plan.md` 落地在 TypeScript 侧，本子规划不重做定义语义，只在 Python 侧补一份等价的校验与规范化。

### 2.1 现状事实

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 定义校验只有 TypeScript 实现：`export function validateWorkflowDefinition(input: unknown): WorkflowDefinitionValidation`、`function validateV11Definition(input: Record<string, unknown>)`；常量 `WORKFLOW_NODE_MAX = 20`、`WORKFLOW_INSTRUCTION_MAX = 4000`、`WORKFLOW_CONFIG_TEXT_MAX = 2000`、`NODE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/`；Python 包无法直接 import | `enterprise/packages/config/src/workflow-definition.ts` | 118-123、150、383 |
| Python 包 `agenticx/flow/` 已存在，但只有事件驱动的 Flow 基类、装饰器与执行计划：`from .base import (FlowMeta, Flow,)`、`from .execution_plan_manager import (PlanStorageProtocol, InMemoryPlanStorage, FilePlanStorage, PlanEvent, ExecutionPlanManager,)`；没有定义校验、运行器、团队归属 | `agenticx/flow/__init__.py`（同目录 `base.py`、`decorators.py`、`execution_plan.py`、`execution_plan_manager.py`、`state.py`、`types.py`） | 43-100 |
| 团队与成员落盘：`TEAM_CONFIG_FILE = "team.yaml"`、`MEMBERS_CONFIG_FILE = "members.yaml"`；`def _teams_root() -> Path: return lazy_home_path(__name__, "TEAMS_ROOT", "teams")`；原子写 `def _atomic_write_text(path: Path, text: str) -> None`（临时文件加 `os.replace`） | `agenticx/team/registry.py`：`_teams_root`、`_atomic_write_text` | 26-27、33-35、332-342 |
| 团队创建者字段 `created_by: str = DEFAULT_ACTOR`；`DEFAULT_ACTOR = "local-owner"`；`def _normalize_actor(actor: Any) -> str` | 同上：`Team`、`_normalize_actor` | 28、49-53、92 |
| 成员字段 `member_id`、`member_kind`、`avatar_id`、`role_key`、`card`；成员 id 在本机生成 `member_id=uuid.uuid4().hex[:12]`，但随 `members.yaml` 保存在团队目录里；agent 成员必须带 `avatar_id`（`if member_kind == "agent" and not clean_avatar_id:`） | 同上：`TeamMember`、`create_member` | 107-131、612-613、636 |
| 数字专家 id 在本机生成且落在团队目录之外：`avatar_id = uuid.uuid4().hex[:12]`，目录为 `~/.agenticx/avatars/<id>/`；配置字段 `system_prompt`、`default_provider`、`default_model` | `agenticx/avatar/registry.py`：模块头注释、`AvatarConfig`、`create_avatar` | 4、115、122-123、317 |
| 团队删除是整目录删除 `shutil.rmtree(team_dir)` | `agenticx/team/registry.py`：`delete_team` | 546-554 |
| 路由注册方式：`def register_team_routes(app: FastAPI, *, registry: TeamRegistry, check_token: Callable[[Optional[str]], None]) -> None:`，函数体内逐个 `@app.get` / `@app.post`；操作者解析 `def _resolve_actor(payload: dict \| None, query_actor: str \| None) -> str:`；错误转换 `def _team_http_error(exc: TeamRegistryError) -> HTTPException`；开关 `def team_space_enabled() -> bool:`（读 `AGX_TEAM_SPACE`） | `agenticx/studio/team_routes.py` | 39-41、44-51、54-75、78-84 |
| 注册点：`from agenticx.studio.team_routes import register_team_routes, team_space_enabled`，`if team_space_enabled():` 分支里 `app.state.team_registry = team_registry` 与 `register_team_routes(app, registry=team_registry, check_token=_check_token)` | `agenticx/studio/server.py` | 2505-2512 |
| 令牌校验：`def _check_token(x_agx_desktop_token: str \| None) -> None:`，未配置 `AGX_DESKTOP_TOKEN` 时直接放行；路由形参 `x_agx_desktop_token: str \| None = Header(default=None)` | `agenticx/studio/server.py`、`agenticx/studio/team_routes.py` | 2457-2461、88-90 |
| 应用状态写法：`app.state.avatar_registry = avatar_registry`；路由里读取 `getattr(app.state, "avatar_registry", None)` | `agenticx/studio/server.py`、`agenticx/studio/team_routes.py` | 2240、206 |
| 启动钩子写法：`app = FastAPI(title="AgenticX Studio Service", version="0.1.0", lifespan=_studio_lifespan)`；钩子里的启动恢复先例 `_recovered_n = recover_interrupted_proposals()`（实现 `def recover_interrupted_proposals(*, db_path: Path \| str \| None = None) -> int:`） | `agenticx/studio/server.py`、`agenticx/runtime/action_proposals/service.py` | 1823-1824、1833-1844、2192；371-381 |
| 后台线程登记写法：`self._build_threads: dict[str, threading.Thread] = {}`，加锁查重后 `thread = threading.Thread(target=_build, name=f"code-index-{key}", daemon=True)`、`self._build_threads[key] = thread`、`thread.start()`，线程在 `finally` 里 `self._build_threads.pop(key, None)` | `agenticx/code_index/manager.py` | 84、208-210、228-236 |
| 带超时的阻塞调用写法：在工作线程里调用，等待方 `while worker.is_alive():` 里 `worker.join(0.25)` 并检查取消标记 | `agenticx/brain/wiki_compiler.py`：`_invoke_llm_cancellable` | 153-180 |
| 子智能体的失控保护：`SpawnConfig`（`max_spawn_depth: int = 2`、`max_concurrent: int = 8`、`run_timeout_seconds: int = 600`）；并发拒绝 `if active >= max_concurrent:` 返回 `max_concurrency_reached`；超时判定 `if context.run_timeout_seconds > 0 and (time.time() - started_at) > context.run_timeout_seconds:` | `agenticx/runtime/team_manager.py`：`SpawnConfig`、spawn、`_should_stop` | 100-107、671-679、1753-1761 |
| 「审批收件箱」现状：`@app.get("/api/approvals/pending")` 读取 `from agenticx.runtime.parked_approvals import list_pending`；后者是进程内存登记表 `_items: Dict[str, ParkedApproval] = {}`，记录字段 `request_id, session_id, agent_id, question, tool, risk, protected_reason, label, created_at, expires_at`，用于无人值守运行里的工具调用确认 | `agenticx/studio/server.py`、`agenticx/runtime/parked_approvals.py`：`ParkedApproval`、`register`、`list_pending` | 3763-3770；24-39、43-44、47-50、61-83 |
| SDK 单轮模型调用入口：`llm = ProviderResolver.resolve(provider_name=provider_name, model=model_name)`，`resp = llm.invoke(messages)`，取 `resp.content`；签名 `def resolve(cls, provider_name: Optional[str] = None, model: Optional[str] = None) -> BaseLLMProvider` 与 `def invoke(self, prompt: Union[str, List[Dict]], **kwargs: Any) -> LLMResponse` | `agenticx/brain/wiki_compiler.py`：`_invoke_llm`；`agenticx/llms/provider_resolver.py`：`ProviderResolver.resolve`；`agenticx/llms/base.py`：`BaseLLMProvider.invoke` | 141-151；256-260；28 |
| 读数字专家配置跑对话的入口：`avatar_cfg = avatar_registry.get_avatar(avatar_id) if avatar_id else None`，随后取 `avatar_cfg.default_provider`、`avatar_cfg.default_model`、`avatar_cfg.workspace_dir` | `agenticx/studio/event_trigger_routes.py`：`make_manager_create_session` | 172-205 |
| 带工具的完整一轮对话入口（本规划不接）：`runtime = AgentRuntime(llm, SyncConfirmGate(), max_tool_rounds=MAX_TOOL_ROUNDS)` 后 `async for event in runtime.run_turn(user_input, session):`，取 `EventType.FINAL` 的 `event.data.get("text")`；`SyncConfirmGate` 用阻塞的 `input()` 等人输入，子智能体改用 `RiskAwareAutoConfirmGate(unattended=True)` | `agenticx/cli/agent_loop.py`：`run_agent_loop`；`agenticx/runtime/agent_runtime.py`：`AgentRuntime.run_turn`；`agenticx/runtime/confirm.py`：`SyncConfirmGate`；`agenticx/runtime/team_manager.py`：`confirm_gate_factory` | 53-81；4502-4523；173-178；216-218 |
| 测试基线：`tests/test_team_api.py` 与 `tests/test_team_assistant_api.py` 共 18 个用例通过（8.14 秒）；夹具写法 `@pytest.fixture() def team_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):` 里设置 `AGX_HOME`、清除 `AGX_TEAM_SPACE` 与 `AGX_DESKTOP_TOKEN`、`app = create_studio_app()`、`client = TestClient(app)` | `tests/test_team_api.py`、`tests/test_team_assistant_api.py` | 35-43 |

### 2.2 「审批收件箱」能否复用

不复用，理由有三条。第一，`ParkedApproval` 的必填字段是 `session_id`、`tool`、`risk`、`expires_at`，描述的是「某个会话里的一次工具调用要不要放行」，人工确认门没有会话、没有工具、也不设等待超时，这些字段填不出来。第二，它是进程内存表（`_items`），进程重启即丢，而 C-05 要求运行停在 `waiting_human` 后仍然可被读取和决策，必须落盘。第三，它的接口只有「列出待办」，没有带退回语义的决策。本规划把决策结果记在运行记录里（`node_runs[节点 id].decision` 与 `returns`），不新增第二套审批界面或审批路由；把 `waiting_human` 的运行汇入现有 `/api/approvals/pending` 列表留给入口层子规划，见第 3 节 Out of scope。

### 2.3 起草时的基线

| 检查 | 基线结果 |
| --- | --- |
| `/opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov` | 18 passed |
| 在 `agenticx/flow/` 与 `agenticx/team/` 下搜索 `validate_workflow_definition`、`FlowRun`、`human_confirm` | 没有任何定义 |
| Node 26.8.1 直接 import `enterprise/packages/config/src/workflow-definition.ts` 并调用 `validateWorkflowDefinition` | 可用（stderr 有一条 `MODULE_TYPELESS_PACKAGE_JSON` 警告，不影响结果） |

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/flow/definition.py`：纯函数校验与规范化 `validate_workflow_definition`，与 TypeScript 实现给出同样的接受或拒绝结论；团队级第二步校验 `check_team_flow`。
- 新增 `agenticx/flow/predicate.py`：`condition.predicate` 的文法、解析与确定性求值。
- 新增 `agenticx/flow/store.py`：Flow 与 FlowRun 的数据类、错误类、团队目录下的落盘读写。
- 新增 `agenticx/flow/executor.py`：可注入的执行器接口与默认适配器。
- 新增 `agenticx/flow/runner.py`：FlowRun 状态机、人工确认门、条件退回、产物汇总、超时与尝试次数上限、中断恢复。
- 新增 `agenticx/team/artifacts.py`：产物登记与去重（C-06 的落盘部分）。
- 新增 `agenticx/studio/flow_routes.py`：`/api/flows*` 路由。
- 修改 `agenticx/studio/server.py`：在团队路由注册块里追加一次 `register_flow_routes` 调用（唯一一处改动）。
- 新增测试：`tests/test_flow_definition.py`、`tests/test_flow_artifacts.py`、`tests/test_flow_runner.py`、`tests/test_flow_api.py`。

### Out of scope

- 不改 `enterprise/` 下任何文件，不改 `workflow-definition.ts`；云端执行器接入同一状态机留给后续子规划。
- 不做画布、自然语言生成草稿、试跑界面（`nat-07`）；不做定时运行（`nat-08`）。
- 不做产物空间的列表、上传、读取、追溯接口（C-06 的 API 部分，`nat-09`）；本规划只提供登记、去重与读取索引的 Python 函数。
- 不实现 `human_confirm.on_timeout` 的等待超时：三个取值都不改变行为，运行一直等到有人决策或被取消（原因见 4.2 的 D8）。
- 不把 `waiting_human` 的运行汇入现有 `/api/approvals/pending` 列表，也不新增审批界面；不新建审批体系。
- 不接带工具的 `AgentRuntime.run_turn`：默认执行器只做一步不带工具的模型调用（原因见 4.2 的 D10）；真实模型调用的联调不在本规划内。
- 不做进程退出前等待运行线程结束的优雅排空；不做跨进程文件锁。
- 不做支配分析：退回路径可能经默认出边或 `branch: "true"` 的边直接到达人工确认节点之后的节点，不必重过确认。这是已知限制，运行器按图执行，不额外拦截。
- `path_template` 与 `title_template` 展开时不做 URL 解码；展开后的路径必须重新通过相对路径规则校验（仍然落在产物目录内，路径段不得为空、不得为 `.` 或 `..`），不通过时该节点以 `failed` 结束。
- 不做飞书群绑定与进展卡（`nat-11`），只保证运行记录带齐 `team_id`、`run_id`、`artifact_refs`。
- 不修改 `agenticx/flow/__init__.py` 的导出列表，不修改 `agenticx/team/` 下的已有文件。
- 不替换数字专家、专家群聊、子智能体与企业房间（主规划非目标）；不新建网关、权限体系或团队平台服务。

## 4. 契约引用

实现主规划 `C-05 FlowRun 状态机`，原样照抄：

- 状态：`running` | `waiting_human` | `succeeded` | `failed` | `returned` | `cancelled`。
- `human_confirm` 节点必须挂起为 `waiting_human`，不存在跳过配置；决策接口：`POST /api/flows/runs/{run_id}/decision`（body `{approved: bool, comment?}`），未挂起或重复决策 → 409 `flow_run_not_waiting`。
- `condition` 判定为假时触发 `return` 分支并记录退回节点，不重跑其他已通过分支。
- `artifact_out` 汇总节点产物写入产物空间并回填 `artifact_refs`。
- 本机执行入口（Studio）与云端执行器（enterprise `agent-executor` / `agent-workflows`）共用同一状态名与请求/响应字段；首版本机实现落 Studio。

实现 `C-06 ArtifactSpace` 中被 C-05 依赖的落盘部分，原样照抄：

- 记录字段：`team_id, artifact_id, path, title, mime, digest, version, source_kind（session | flow_run | upload）, source_run, source_member, created_at`。
- 落盘：`~/.agenticx/teams/<team_id>/artifacts/`（索引 `index.json`）；同名同 digest 去重，内容变化生成新 `version`。

沿用 `C-02` 的错误码与操作者约定：团队不存在 404 `team_not_found`；无权限 403 `mentor_permission_denied`；非法字段 422；操作者由请求体或查询参数 `actor` 传入，缺省 `"local-owner"`。

主规划验收门波 3 中属于本规划的一句：FlowRun 人工节点不可绕过（无 decision 不前进）、批准继续、拒绝退回补证据、artifact_out 落空间测试通过。

### 4.1 本子规划新增、未在主规划冻结的约定

接口根路径 `/api/flows`，全部接口先 `check_token`，只在 `AGX_TEAM_SPACE` 开启时注册：

| 方法与路径 | 入参 | 成功响应 |
| --- | --- | --- |
| `GET /api/flows` | 查询参数 `team_id`（必填） | `{flows: [...]}` |
| `POST /api/flows` | 请求体 `{team_id, name, definition, description?, actor?}` | `{flow: {...}}` |
| `GET /api/flows/{flow_id}` | 查询参数 `team_id`（必填） | `{flow: {...}}` |
| `PATCH /api/flows/{flow_id}` | 请求体 `{team_id, name?, description?, definition?, actor?}`，`name`、`description`、`definition` 至少一项 | `{flow: {...}}` |
| `DELETE /api/flows/{flow_id}` | 查询参数 `team_id`（必填）、`actor?` | `{ok: true}` |
| `POST /api/flows/{flow_id}/runs` | 请求体 `{team_id, actor?}` | `{run: {...}}`，`status` 为 `running` |
| `GET /api/flows/{flow_id}/runs` | 查询参数 `team_id`（必填） | `{runs: [...]}`，按 `created_at` 倒序 |
| `GET /api/flows/runs` | 查询参数 `team_id`（必填） | `{runs: [...]}`，按 `created_at` 倒序 |
| `GET /api/flows/runs/{run_id}` | 无 | `{run: {...}}` |
| `POST /api/flows/runs/{run_id}/decision` | 请求体 `{approved, comment?, actor?}` | `{run: {...}}` |
| `POST /api/flows/runs/{run_id}/cancel` | 请求体 `{actor?}` | `{run: {...}}`，`status` 为 `cancelled` |

Flow 对象的键与顺序（共 8 个）：`flow_id, team_id, name, description, definition, created_by, created_at, updated_at`，其中 `definition` 是规范化后的定义（`version`、`nodes`、`edges`）。

运行记录对象（也是接口响应里的 `run`）的键与顺序（共 14 个）：

- `run_id`、`team_id`、`flow_id`、`flow_version`（定义的 `version`，取 `"1.0.0"` 或 `"1.1.0"`）、`status`、`current_node_id`。
- `definition`：启动时的规范化定义快照，保证运行中途修改或删除 flow 不影响进行中的运行。
- `node_runs`：以节点 id 为键的对象，节点第一次进入时创建；每个值是 `{status, attempts, output_summary, started_at, ended_at, decision}`。`status` 取 `running` | `succeeded` | `rejected` | `failed` | `cancelled`；`attempts` 是进入该节点的次数；`output_summary` 是输出摘要（文本节点取输出前 500 个字符，`condition` 取 `"true"` 或 `"false"`，`human_confirm` 取 `"approved"` 或 `"rejected"`，`artifact_out` 取 `artifact_id`）；`started_at`、`ended_at` 是最近一次尝试的开始与结束时间；`decision` 只对 `human_confirm` 节点有值，形状 `{approved, comment, actor, at}`，其余节点与未决策时为 `null`。
- `artifact_refs`：列表，元素形状 `{artifact_id, node_id, path, title}`。
- `returns`：退回记录列表，元素形状 `{from_node_id, to_node_id, reason, comment, at}`；`reason` 取 `"rejected"`（人工拒绝）或 `"condition_false"`（条件为假）；`to_node_id` 在「拒绝且没有退回边」时为 `null`；条件为假的记录 `comment` 为空串。
- `error`：成功、退回、取消时为 `null`；失败时为 `{code, message, node_id}`。
- `created_by`、`created_at`、`updated_at`。

`current_node_id` 的取值：运行中是正在执行的节点；`waiting_human` 时是该人工确认节点；`succeeded` 与 `returned` 时为 `null`；`failed` 与 `cancelled` 时是出事或被取消时所在的节点。

错误码（C-05 已冻结的 `flow_run_not_waiting` 照抄，其余为本规划新增）：

| HTTP | `detail` | 触发条件 |
| --- | --- | --- |
| 404 | `team_not_found` | 任何带 `team_id` 的操作，团队不存在 |
| 404 | `flow_not_found` | flow 不存在 |
| 404 | `flow_run_not_found` | 运行不存在 |
| 403 | `mentor_permission_denied` | 无权限（见 4.2 的 D6） |
| 409 | `flow_run_not_waiting` | 对非 `waiting_human` 的运行决策，或重复决策 |
| 409 | `flow_run_not_active` | 取消已经结束的运行（`succeeded`、`failed`、`returned`、`cancelled`） |
| 409 | `flow_run_limit_reached` | 同时执行的运行数已到上限 8 |
| 422 | 对象 `{"code": <错误码>, "errors": [<消息>, ...]}` | 请求或定义不合法；`code` 取 `invalid_flow_payload`、`invalid_flow_definition`、`invalid_flow_predicate`、`invalid_flow_template`、`flow_agent_member_not_found` |
| 500 | `flow_storage_corrupt` | flow 文件或运行记录文件读不出来 |

### 4.2 本子规划定下的取舍

| 编号 | 取舍 | 原因 |
| --- | --- | --- |
| D1 | Flow 与运行记录落在团队目录：定义 `~/.agenticx/teams/<team_id>/flows/<flow_id>.yaml`，运行 `~/.agenticx/teams/<team_id>/flow_runs/<run_id>.json`；都通过 `TeamRegistry.root` 解析（随 `AGX_HOME`），写文件复用 `registry._atomic_write_text` | 团队是主键；团队删除时整目录随之删除，不留孤儿文件 |
| D2 | 校验分两层。第一层 `validate_workflow_definition` 是纯函数，规则与 `workflow-definition.ts` 逐条等价，不读环境、不做 I/O、不抛错。第二层 `check_team_flow` 只在 Python 侧存在，在保存 flow 与启动运行时调用：检查 `predicate` 文法、模板占位符白名单、`role_step.agent_id` 指向的成员 | 第一层保证两份语言实现结论一致；文法与成员引用是运行期规则，TypeScript 侧不掌握团队目录，放进第一层会让两份实现结论不同 |
| D3 | `role_step.agent_id` 的含义是团队成员的 `member_id`，且该成员必须是 agent 成员 | `member_id` 随 `members.yaml` 保存在团队目录内，团队打包导出时跟着走；`avatar_id` 是 `AvatarRegistry.create_avatar` 在本机生成的目录名，换一台机器导入团队时会重新生成，不稳定 |
| D4 | 执行器接口 `NodeExecutor.execute(request: NodeExecutionRequest) -> str`，同步调用，`prompt` 与 `role_step` 各调用一次 | 状态机不直接依赖模型；单元测试用假执行器 |
| D5 | `predicate` 文法写死（见 5.2）：`<引用> <操作符> <字面量>` 或 `<引用> non_empty`；引用只允许 `last.output` 与 `<节点 id>.output`；操作符只允许 `contains`、`not_contains`、`==`、`!=`、`non_empty`；字面量只允许不带转义的双引号字符串 | 判定必须确定、不调用模型；文法小到可以用一条正则写死 |
| D6 | 权限：新建、修改、删除 flow 与启动运行只允许团队创建者；决策允许该节点的 `approver` 或团队创建者；取消允许团队创建者或该运行的 `created_by`。决策接口的检查顺序固定为「运行不存在 404 → 无权限 403 → 未挂起或重复决策 409」 | 与 C-02「团队管理员可改设置，普通成员只读」一致；先鉴权再判状态，不向无权限者暴露运行状态 |
| D7 | 人工确认的落点：批准沿默认出边继续；拒绝且有 `branch: "return"` 的边时沿退回边回到目标节点、记一条退回并继续运行；拒绝且没有退回边时记一条 `to_node_id` 为 `null` 的退回并以 `returned` 结束 | 照 C-05 与主会话定下的语义；`allow_return=false` 的节点不允许有退回边，所以这类节点被拒绝后一律以 `returned` 结束 |
| D8 | `human_confirm.on_timeout` 三个取值在本规划里都不改变行为：运行停在 `waiting_human` 直到被决策或取消 | C-05 只规定「必须挂起」，没有规定等待多久；首版不引入等待计时器，避免出现无人值守时自动失败的路径 |
| D9 | 条件为假的落点：记一条 `{from_node_id: 条件节点, to_node_id: false_target, reason: "condition_false"}`，沿 `branch: "false"` 的边继续；其它节点的状态与尝试次数不动 | 照 C-05「记录退回节点，不重跑其他已通过分支」 |
| D10 | 默认执行器 `AvatarStepExecutor` 只做一步不带工具的模型调用：按 `agent_id` 找到成员，取成员工牌的 `prompt` 作系统提示，取成员绑定数字专家的 `default_provider`、`default_model`，调用 `ProviderResolver.resolve(...).invoke(messages)` | 与 `wiki_compiler._invoke_llm` 是同一条入口，依赖最少、可在后台线程里同步调用；带工具的 `AgentRuntime.run_turn` 需要 `StudioSession`、确认门与事件循环，且确认门在后台线程里没有人可以应答 |
| D11 | 运行方式：启动接口创建运行记录后在守护线程里执行并立即返回；每次节点状态变化先落盘再执行下一步；人工决策后在新的守护线程里继续；同一次运行同一时刻只有一个执行线程；同时执行的运行数上限 8 | 接口不被模型调用阻塞；状态以磁盘上的记录为准 |
| D12 | 单个节点执行超时 600 秒；同一节点在一次运行里的尝试次数上限 5；超限都以 `failed` 结束 | 数值对齐 `SpawnConfig.run_timeout_seconds = 600`；节点上限 20 乘以 5 次尝试，一次运行最多执行 100 个节点，防止 `false` 边与退回边造成无限循环 |
| D13 | 进程重启后留在 `running` 或 `waiting_human` 的旧运行，在注册路由时一次性标记为 `failed`，`error.code` 为 `flow_run_interrupted`，不尝试续跑 | 运行中的节点输出只在内存里，续跑无法保证正确；恢复放在注册路由时执行，`server.py` 的 `_studio_lifespan` 一行不改 |
| D14 | 产物模板占位符写成 `{{name}}`，`name` 只允许 `run_id`、`flow_id`、`date`（运行创建时间 `created_at` 的前 10 个字符，即 UTC 日期 `YYYY-MM-DD`）；展开后的路径必须仍满足相对路径规则 | 三个取值只含字母、数字与连字符，展开后不可能出现路径穿越；保存 flow 时就拒绝白名单之外或未闭合的占位符 |
| D15 | 产物版本：同一路径同一 `digest` 返回已有记录；同一路径不同 `digest` 新增一条记录，`version` 取该路径已有最大版本加 1，`artifact_id` 每条记录各自生成，文件内容覆盖为最新 | C-06 只要求去重与版本号；历史版本正文的保留方式由产物空间子规划决定 |

## 5. 改动清单

以下除 5.8 外都是新文件，「改之前」为空。

### 5.1 `agenticx/flow/definition.py`

- 位置：新文件。移植来源是 `enterprise/packages/config/src/workflow-definition.ts` 的 `validateWorkflowDefinition`（第 150 行）与 `validateV11Definition`（第 383 行）。
- 改之后（模块骨架）：

```python
WORKFLOW_NODE_MAX = 20
WORKFLOW_INSTRUCTION_MAX = 4000
WORKFLOW_CONFIG_TEXT_MAX = 2000
NODE_NAME_MAX = 64
ACTOR_TEXT_MAX = 64
NODE_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,63}\Z")
V11_NODE_TYPES = frozenset({"prompt", "role_step", "human_confirm", "condition", "artifact_out"})
HUMAN_CONFIRM_TIMEOUTS = frozenset({"wait", "fail", "return"})
EDGE_BRANCH_RANK = {"true": 1, "false": 2, "return": 3}
TEMPLATE_NAMES = frozenset({"run_id", "flow_id", "date"})
PLACEHOLDER_RE = re.compile(r"\{\{([a-z_]+)\}\}")
_JS_WS = "\t\n\x0b\x0c\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"  # 与 JS trim() 同一份空白字符集合

def validate_workflow_definition(input: Any) -> Dict[str, Any]:
    """返回 {"ok": True, "definition": {...}} 或 {"ok": False, "errors": [...]}；不抛错。"""

def _validate_v10(input: Dict[str, Any]) -> Dict[str, Any]: ...
def _validate_v11(input: Dict[str, Any]) -> Dict[str, Any]: ...
def _is_record(value: Any) -> bool: ...
def _js_trim(text: str) -> str: ...      # text.strip(_JS_WS)
def _js_len(text: str) -> int: ...       # len(text.encode("utf-16-le")) // 2
def _js_string(value: Any) -> str: ...   # None→"null"，bool→"true"/"false"，其余 str(value)
def _label(node_id: str, index: int) -> str: ...
def _read_instruction(config: Dict[str, Any], label: str, errors: List[str]) -> Optional[str]: ...
def _read_required_text(config, key: str, label: str, max_len: int, errors: List[str]) -> Optional[str]: ...
def _read_optional_text(config, key: str, label: str, max_len: int, errors: List[str]) -> Optional[str]: ...
def _read_node_ref(config, key: str, label: str, errors: List[str]) -> Optional[str]: ...
def _is_safe_path_template(value: str) -> bool: ...
def _edge_rank(branch: Optional[str]) -> int: ...

def check_team_flow(definition: Dict[str, Any], members: List[Any]) -> List[Tuple[str, str]]:
    """Python 专属的第二步校验，返回 (错误码, 消息) 列表；空列表表示通过。"""

def check_template(value: str, label: str) -> List[str]: ...
def expand_template(value: str, values: Dict[str, str]) -> str: ...
```

- `validate_workflow_definition` 的移植细则（保证与 TypeScript 结论一致）：
  1. 两个校验函数体按 `validateWorkflowDefinition` 与 `validateV11Definition` 逐段移植，不合并、不简化、不调整规则的先后次序；错误只在 `errors` 列表里累计，只有 `nodes` 不是数组、`edges` 不是数组两处立即返回。
  2. 「是对象」用 `isinstance(value, dict)`；「字符串」用 `isinstance(value, str)`；「布尔值」用 `isinstance(value, bool)`（Python 里 `bool` 是 `int` 的子类，判断其它类型时先排除 `bool`）。
  3. 所有长度判断用 `_js_len`（JavaScript 的 `.length` 按 UTF-16 码元计数），所有去首尾空白用 `_js_trim`。
  4. 节点 id 的判断固定写成 `NODE_ID_RE.match(value) is not None`；正则以 `\Z` 结尾而不是 `$`（实施时用一致性比对实测：JavaScript 的 `$` 不接受末尾换行符，Python 的 `$` 接受，用 `$` 会让 `"a\n"` 这类输入两边结论不同）。
  5. `label` 取节点 `id`，`id` 为空字符串时取 `#<下标>`；错误文案以 `节点 <label>`、`边 <source> -> <target>`、`工作流` 开头，逐条照抄 nat-05 第 5.2 节的表；类型取值等非字符串用 `_js_string` 转成文本。
  6. 边的唯一键是 `f"{source}->{target}#{branch or ''}"`；出边按起点分组（用 `dict`，保持首次出现顺序），同一组按 `_edge_rank` 升序稳定排序。
  7. 入口：前进入度为 0 的节点是入口候选；入口是「沿任意边可达集合覆盖全部入口候选」的候选；入口不是恰好一个时报 `工作流须恰有一个入口节点，实际 N 个`，N 取入口候选个数。
  8. 前进边闭合环路的检测用显式栈加三态标记（0 未访问、1 遍历中、2 已完成），不用递归。
  9. 规范化：节点顺序是从入口出发的先序深度优先（出边按 `_edge_rank` 升序），边按该节点顺序逐个起点输出；不带 `branch` 的边只有 `source`、`target` 两个键；规范化节点的键顺序为 `id`、`type`、`name`（给了才有）、`config`，`config` 的键顺序与缺省值照抄 nat-05 第 5.2 节第二步的表。
  10. 按提交 `3e854f3a0` 之后的 TypeScript 代码移植，包含评审修复后的三条规则：出边规则遍历全部节点，没有任何出边的节点同样检查（O4、O11）；`human_confirm` 同时配置 `allow_return=false` 与 `on_timeout=return` 时先报 `节点 <label> 的 allow_return=false 与 on_timeout=return 不能同时配置`；前进边闭合环路的检测先从入口遍历，再对每个仍未被访问到的节点各遍历一遍（G2）。移植前先读 `workflow-definition.ts` 的现行代码，不要凭 nat-05 plan 的旧文字移植。
- `check_team_flow` 的规则（输入是规范化后的定义与团队成员列表）：
  1. 对每个 `condition` 节点调用 `parse_predicate`：解析失败 → `("invalid_flow_predicate", f"节点 {id} 的 predicate 不符合文法，应形如 <引用> <操作符> <字面量>，操作符只能是 contains、not_contains、==、!=、non_empty")`；`<节点 id>.output` 引用的节点类型不是 `prompt` 或 `role_step` → `("invalid_flow_predicate", f"节点 {id} 的 predicate 引用了非 prompt 或 role_step 节点的输出：{被引用节点 id}")`。
  2. 对每个 `artifact_out` 节点的 `title_template`、`path_template` 调用 `check_template`，每条消息生成 `("invalid_flow_template", 消息)`。
  3. 对每个 `role_step` 节点，`agent_id` 不等于任何 `member_kind == "agent"` 的成员的 `member_id` → `("flow_agent_member_not_found", f"节点 {id} 的 agent_id 引用了团队里不存在的数字专家成员：{agent_id}")`。
- `check_template(value, label)` 的规则：`names = PLACEHOLDER_RE.findall(value)`；每个不在 `TEMPLATE_NAMES` 里的名字生成消息 `f"{label} 含白名单之外的占位符：{{{name}}}"`；把所有合法占位符替换为空串后仍含 `{{` 或 `}}` 时追加消息 `f"{label} 有未闭合的占位符"`；返回消息列表。
- `expand_template(value, values)`：`PLACEHOLDER_RE.sub(lambda m: values[m.group(1)], value)`；调用方保证已经通过 `check_template`。

原因：Python 侧必须在保存与启动 flow 时得到与 TypeScript 相同的接受或拒绝结论；文法、模板与成员引用是运行期规则，放在第二层，不改变第一层的结论。

### 5.2 `agenticx/flow/predicate.py`

- 位置：新文件。
- 改之后（模块骨架）：

```python
PREDICATE_RE = re.compile(
    r'(?P<ref>last\.output|[a-z][a-z0-9_-]{0,63}\.output)'
    r'(?: +(?P<op>not_contains|contains|==|!=) +(?P<literal>"[^"\n]*")'
    r'| +(?P<unary>non_empty))'
)
ALLOWED_OPERATORS = ("contains", "not_contains", "==", "!=", "non_empty")

class PredicateSyntaxError(ValueError):
    code = "invalid_flow_predicate"

class PredicateReferenceError(ValueError):
    code = "flow_predicate_reference_unresolved"

@dataclass(frozen=True)
class Predicate:
    ref: str        # "last.output" 或 "<节点 id>.output"
    operator: str   # ALLOWED_OPERATORS 之一
    literal: str    # 去掉两侧双引号；non_empty 时为空串

def parse_predicate(predicate: str) -> Predicate:
    """文法非法时抛 PredicateSyntaxError。"""

def evaluate_predicate(predicate: Predicate, resolve_ref: Callable[[str], str]) -> bool:
    """resolve_ref 返回被引用节点的最新文本输出，取不到时抛 PredicateReferenceError。"""
```

- 文法（写死）：
  1. 整体：先去掉首尾空白，再用 `PREDICATE_RE.fullmatch` 匹配，不匹配即非法。
  2. 引用：`last.output`，或「合法节点 id（`NODE_ID_RE`）加 `.output`」。
  3. 两种形式：`<引用> <操作符> <字面量>`，其中操作符是 `contains`、`not_contains`、`==`、`!=` 之一；或 `<引用> non_empty`。
  4. 记号之间是一个或多个空格（U+0020），不允许制表符与换行。
  5. 字面量：以 `"` 开始、以 `"` 结束，中间不能出现 `"` 与换行，不支持转义序列，内容原样使用（不去掉首尾空白）。
  6. 正则里 `not_contains` 写在 `contains` 之前，保证 `not_contains` 不会被拆成别的记号。
- 求值规则（写死，不调用模型）：
  1. `value = resolve_ref(pred.ref)`。`last.output` 表示本次运行里最近一个执行成功并产出文本的 `prompt` 或 `role_step` 节点的输出；`<节点 id>.output` 表示该节点最近一次成功的输出。取不到时抛 `PredicateReferenceError(f"predicate 引用的输出不存在：{pred.ref}")`。
  2. `contains`：`pred.literal in value`；`not_contains`：`pred.literal not in value`；`==`：`value == pred.literal`；`!=`：`value != pred.literal`；`non_empty`：`value.strip() != ""`。比较区分大小写，任何一侧都不去掉首尾空白。

原因：条件判定必须可重复、可在单元测试里穷举；文法非法的 flow 在保存时就被拒绝。

### 5.3 `agenticx/flow/store.py`

- 位置：新文件。
- 改之后（模块骨架）：

```python
FLOWS_DIR_NAME = "flows"
FLOW_RUNS_DIR_NAME = "flow_runs"
FLOW_NAME_MAX = 64
FLOW_COMMENT_MAX = 2000

class FlowError(Exception):
    code = "flow_error"

class FlowValidationError(FlowError):
    def __init__(self, code: str, errors: List[str]) -> None: ...   # self.code = code; self.errors = errors

class FlowNotFoundError(FlowError):
    def __init__(self, code: str) -> None: ...                     # "flow_not_found" 或 "flow_run_not_found"

class FlowPermissionDeniedError(FlowError):
    code = "mentor_permission_denied"

class FlowRunNotWaitingError(FlowError):
    code = "flow_run_not_waiting"

class FlowRunNotActiveError(FlowError):
    code = "flow_run_not_active"

class FlowRunLimitError(FlowError):
    code = "flow_run_limit_reached"

class FlowStorageCorruptError(FlowError):
    code = "flow_storage_corrupt"

@dataclass
class FlowRecord:
    flow_id: str; team_id: str; name: str; description: str; definition: Dict[str, Any]
    created_by: str; created_at: str; updated_at: str
    def to_dict(self) -> Dict[str, Any]: ...

@dataclass
class NodeRun:
    status: str = "running"
    attempts: int = 0
    output_summary: str = ""
    started_at: str = ""
    ended_at: str = ""
    decision: Optional[Dict[str, Any]] = None
    def to_dict(self) -> Dict[str, Any]: ...

@dataclass
class FlowRun:
    run_id: str; team_id: str; flow_id: str; flow_version: str; status: str
    current_node_id: Optional[str]; definition: Dict[str, Any]
    node_runs: Dict[str, NodeRun]; artifact_refs: List[Dict[str, Any]]; returns: List[Dict[str, Any]]
    error: Optional[Dict[str, Any]]; created_by: str; created_at: str; updated_at: str
    def to_dict(self) -> Dict[str, Any]: ...
    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "FlowRun": ...

class FlowStore:
    def __init__(self, registry: TeamRegistry) -> None: ...      # self.registry = registry; self.root = registry.root
    def list_flows(self, team_id: str) -> List[FlowRecord]: ...
    def create_flow(self, team_id: str, *, name: Any, definition: Any,
                    description: Any = "", actor: str = DEFAULT_ACTOR) -> FlowRecord: ...
    def get_flow(self, team_id: str, flow_id: str) -> FlowRecord: ...
    def update_flow(self, team_id: str, flow_id: str, patch: Dict[str, Any], *,
                    actor: str = DEFAULT_ACTOR) -> FlowRecord: ...
    def delete_flow(self, team_id: str, flow_id: str, *, actor: str = DEFAULT_ACTOR) -> None: ...
    def create_run(self, team_id: str, flow_id: str, *, actor: str = DEFAULT_ACTOR) -> FlowRun: ...
    def list_runs(self, team_id: str, flow_id: Optional[str] = None) -> List[FlowRun]: ...
    def get_run(self, run_id: str) -> FlowRun: ...
    def save_run(self, run: FlowRun) -> None: ...
    def iter_run_files(self) -> Iterator[Tuple[str, Path]]: ...    # (team_id, 文件路径)，供中断恢复扫描
    def _validate_and_check(self, team_id: str, definition: Any) -> Dict[str, Any]: ...
```

- 规则：
  1. 所有带 `team_id` 的方法第一句调用 `self.registry._require_team(team_id)`（团队不存在抛 `TeamNotFoundError`，其 `code` 为 `team_not_found`）。
  2. `_validate_and_check`：`result = validate_workflow_definition(definition)`，`ok` 为假时抛 `FlowValidationError("invalid_flow_definition", result["errors"])`；随后 `problems = check_team_flow(result["definition"], self.registry.list_members(team_id))`，非空时抛 `FlowValidationError(problems[0][0], [message for _code, message in problems])`。
  3. `create_flow`：`actor` 经 `registry._normalize_actor` 规范化；`name` 必须是去首尾空白后 1 至 64 字的字符串，否则 `FlowValidationError("invalid_flow_payload", ["name must be a non-empty string of at most 64 characters"])`；`description` 不是字符串时抛 `["description must be a string"]`；`flow_id` 取 `uuid.uuid4().hex[:12]`；时间戳用 `registry._now_iso()`；文件内容是 `yaml.safe_dump(record.to_dict(), sort_keys=False, allow_unicode=True)`，经 `registry._atomic_write_text` 写入 `<root>/<team_id>/flows/<flow_id>.yaml`。
  4. `update_flow`：`actor` 必须等于 `team.created_by`，否则抛 `FlowPermissionDeniedError`；`patch` 的键只能是 `name`、`description`、`definition`，出现其它键时抛 `FlowValidationError("invalid_flow_payload", [f"unknown field: {按键名排序的第一个键}"])`，空补丁抛 `["no fields to update"]`；给了 `definition` 就重新执行 `_validate_and_check`。
  5. `delete_flow`：`actor` 必须等于 `team.created_by`；文件不存在抛 `FlowNotFoundError("flow_not_found")`；只删除定义文件，不删除也不中断该 flow 的运行记录。
  6. `create_run`：读取 flow（不存在抛 `flow_not_found`）；`actor` 必须等于 `team.created_by`，否则抛 `FlowPermissionDeniedError`；对 flow 当前的定义重新执行 `_validate_and_check`（成员在保存 flow 之后被删除时在这里拒绝）；生成 `run_id = uuid.uuid4().hex[:12]`；初始记录为 `status="running"`、`current_node_id=definition["nodes"][0]["id"]`（规范化后的首节点即入口）、`node_runs={}`、`artifact_refs=[]`、`returns=[]`、`error=None`、`definition` 为快照、`flow_version=definition["version"]`、`created_by=actor`；写入后返回。
  7. `list_runs` 只读取 `<root>/<team_id>/flow_runs/*.json`，跳过文件名不匹配 `registry._SAFE_ID_RE` 的文件，按 `created_at` 倒序、再按 `run_id` 排序。
  8. `get_run(run_id)`：`run_id` 不匹配 `registry._SAFE_ID_RE` 时直接抛 `FlowNotFoundError("flow_run_not_found")`；否则遍历 `self.root` 下的团队目录，读取 `<team_id>/flow_runs/<run_id>.json`；读不到抛 `FlowNotFoundError("flow_run_not_found")`。
  9. 读取 flow 文件：`yaml.safe_load` 失败、结果不是字典、缺 `definition` 时抛 `FlowStorageCorruptError`；读取运行记录：`json.loads` 失败，或缺 `run_id`、`status`、`team_id`、`definition` 中任何一个时抛 `FlowStorageCorruptError`。
  10. `save_run`：把 `updated_at` 更新为当前时间，再用 `registry._atomic_write_text(path, json.dumps(run.to_dict(), ensure_ascii=False, indent=2))` 写入。

原因：团队目录是唯一存储位置；校验在写入之前完成，磁盘上的 flow 文件只保存规范化结果。

### 5.4 `agenticx/flow/executor.py`

- 位置：新文件。
- 改之后（模块骨架）：

```python
STEP_SYSTEM_PROMPT = "你是团队流程中的一个执行步骤，只输出本步骤的结果，不要解释过程。"

@dataclass(frozen=True)
class NodeExecutionRequest:
    team_id: str
    run_id: str
    flow_id: str
    node_id: str
    node_type: str                              # "prompt" 或 "role_step"
    instruction: str
    input_texts: Tuple[Tuple[str, str], ...]    # [(标签, 文本)]，标签是节点 id 或 "last"
    agent_id: str = ""                          # role_step 的 agent_id（成员 member_id）
    output_contract: str = ""

class NodeExecutor(Protocol):
    def execute(self, request: NodeExecutionRequest) -> str: ...

class NodeExecutionError(RuntimeError):
    def __init__(self, code: str, message: str) -> None: ...    # self.code = code

def build_step_messages(request: NodeExecutionRequest, system_prompt: str) -> List[Dict[str, str]]: ...

class AvatarStepExecutor:
    def __init__(self, registry: TeamRegistry, avatar_registry: Any = None,
                 llm_resolver: Callable[..., Any] = ProviderResolver.resolve) -> None: ...
    def execute(self, request: NodeExecutionRequest) -> str: ...
    def _find_agent_member(self, team_id: str, agent_id: str) -> TeamMember: ...
```

- `build_step_messages` 的输出固定为两条消息：
  1. `{"role": "system", "content": system_prompt}`。
  2. `{"role": "user", "content": 用户文本}`。用户文本按固定格式拼接：第一行 `指令：`，第二行 `request.instruction`；`request.input_texts` 非空时追加一个空行、一行 `输入：`，然后每个输入各占两行 `[<标签>]` 与文本；`request.output_contract` 非空时追加一个空行、一行 `输出要求：`、一行 `output_contract`。行之间用 `\n` 连接。
- `AvatarStepExecutor.execute` 的调用顺序：
  1. `role_step`：`member = self._find_agent_member(request.team_id, request.agent_id)`（在 `registry.list_members` 里找 `member_id` 相等且 `member_kind == "agent"` 的成员，找不到抛 `NodeExecutionError("flow_agent_member_not_found", f"节点 {request.node_id} 的 agent_id 引用了不存在的数字专家成员：{request.agent_id}")`）；`system_prompt = str(member.card.get("prompt") or "")`；`avatar = self.avatar_registry.get_avatar(member.avatar_id)`，`avatar_registry` 为空或返回 `None` 时 `provider_name`、`model` 都取 `None`（走配置里的默认模型），否则取 `avatar.default_provider or None` 与 `avatar.default_model or None`。
  2. `prompt`：`system_prompt = STEP_SYSTEM_PROMPT`，`provider_name = model = None`。
  3. `llm = self.llm_resolver(provider_name=provider_name, model=model)`；`resp = llm.invoke(build_step_messages(request, system_prompt))`；返回 `str(getattr(resp, "content", resp) or "")`。
- `llm_resolver` 的默认值写成模块导入时绑定的 `ProviderResolver.resolve`（`from agenticx.llms.provider_resolver import ProviderResolver`），测试注入假函数。

原因：执行与模型调用解耦；默认适配器只依赖 `ProviderResolver.resolve` 与 `BaseLLMProvider.invoke` 这两个已在仓库里使用的入口。

### 5.5 `agenticx/flow/runner.py`

- 位置：新文件。
- 改之后（模块骨架）：

```python
FLOW_NODE_TIMEOUT_SECONDS = 600
FLOW_NODE_MAX_ATTEMPTS = 5
FLOW_MAX_ACTIVE_RUNS = 8
OUTPUT_SUMMARY_MAX = 500
ACTIVE_STATUSES = frozenset({"running", "waiting_human"})
TERMINAL_STATUSES = frozenset({"succeeded", "failed", "returned", "cancelled"})

class FlowRunner:
    def __init__(self, store: FlowStore, executor: NodeExecutor, artifacts: ArtifactRegistry, *,
                 node_timeout_seconds: float = FLOW_NODE_TIMEOUT_SECONDS,
                 node_max_attempts: int = FLOW_NODE_MAX_ATTEMPTS,
                 max_active_runs: int = FLOW_MAX_ACTIVE_RUNS) -> None: ...
        # self._state_lock = threading.Lock()，保护下面四个字典
        # self._workers: Dict[str, threading.Thread]
        # self._run_locks: Dict[str, threading.RLock]
        # self._cancel_events: Dict[str, threading.Event]
        # self._outputs: Dict[str, Dict[str, Any]]  # run_id → {"texts": {节点 id: 文本}, "last": 节点 id 或 ""}

    def start(self, *, team_id: str, flow_id: str, actor: str) -> FlowRun: ...
    def decide(self, run_id: str, *, approved: bool, comment: str, actor: str) -> FlowRun: ...
    def cancel(self, run_id: str) -> FlowRun: ...
    def recover_interrupted_runs(self) -> int: ...
    def active_count(self) -> int: ...
    def wait_for_status(self, run_id: str, statuses, timeout: float = 5.0) -> FlowRun: ...  # 每 0.05 秒读一次，超时抛 AssertionError

    def _run_lock(self, run_id: str) -> threading.RLock: ...
    def _spawn(self, run_id: str) -> bool: ...        # 调用方已持有该 run 的锁
    def _execute(self, run_id: str) -> None: ...     # 工作线程入口
    def _run_node(self, run: FlowRun, node: Dict[str, Any]) -> Dict[str, Any]: ...
    def _build_request(self, run: FlowRun, node: Dict[str, Any]) -> NodeExecutionRequest: ...
    def _call_executor(self, run: FlowRun, node: Dict[str, Any]) -> str: ...
    def _next_node_id(self, run: FlowRun, node_id: str, branch: Optional[str]) -> Optional[str]: ...
    def _fail(self, run: FlowRun, code: str, message: str, node_id: str) -> None: ...
    def _register_artifact(self, run: FlowRun, node: Dict[str, Any]) -> Dict[str, Any]: ...
    def _cleanup_outputs(self, run_id: str) -> None: ...
```

- `start`：在 `self._state_lock` 内先判断 `len(self._workers) >= self.max_active_runs`，成立时抛 `FlowRunLimitError("flow_run_limit_reached")`；再 `run = self.store.create_run(team_id, flow_id, actor=actor)`；随后在同一把锁内调用 `self._spawn(run.run_id)`；返回 `run`。
- `_spawn(run_id)`：在 `self._state_lock` 内，`run_id` 已在 `self._workers` 里时返回 `False`；否则创建 `threading.Thread(target=self._execute, args=(run_id,), name=f"flow-run-{run_id}", daemon=True)`，登记后 `start()`，返回 `True`。
- `_execute(run_id)` 的主循环（每一步都在 `with self._run_lock(run_id):` 内完成）：
  1. `run = self.store.get_run(run_id)`；`run.status != "running"` 时返回。
  2. 取消标记已置位时：`run.status = "cancelled"`（`current_node_id` 保持当前节点），落盘，返回。
  3. `node` 是 `run.definition["nodes"]` 里 `id == run.current_node_id` 的节点；`node_run = run.node_runs.setdefault(node_id, NodeRun())`；`node_run.attempts >= self.node_max_attempts` 时调用 `_fail(run, "flow_node_attempts_exceeded", f"节点 {node_id} 的尝试次数超过上限 {self.node_max_attempts}", node_id)` 后返回。
  4. `node_run.attempts += 1`，`status = "running"`，`started_at = now`，`ended_at = ""`，落盘；释放锁。
  5. 在锁外执行 `outcome = self._run_node(run, node)`（耗时步骤；`_call_executor` 的等待循环每 0.25 秒检查一次取消标记与超时）。
  6. 重新加锁，重新读取 `run = self.store.get_run(run_id)`；`run.status != "running"`（执行期间被取消）时直接返回，丢弃本次结果。
  7. 把 `outcome` 应用到重新读取的 `run` 上；`run.status != "running"` 时，在落盘之前先在 `self._state_lock` 内执行 `self._workers.pop(run_id, None)`（保证决策接口在这次落盘之后一定能为新状态启动线程），终态时再调用 `_cleanup_outputs(run_id)`；落盘；返回。
  8. `run.status == "running"` 时循环回到第 1 步。
  9. `_execute` 整体包在 `try/except Exception` 里：异常只写日志（`logger.exception("flow_run worker failed run_id=%s", run_id)`），不向线程外抛；`finally` 里在 `self._state_lock` 内执行 `self._workers.pop(run_id, None)`。
- `_run_node` 按节点类型返回 `outcome`（一个字典）：
  1. `prompt`、`role_step`：`text = self._call_executor(run, node)`；`node_run.status = "succeeded"`、`output_summary = text[:OUTPUT_SUMMARY_MAX]`、`ended_at = now`；记录 `self._outputs[run_id]["texts"][node_id] = text` 与 `["last"] = node_id`；`outcome = {"next": self._next_node_id(run, node_id, None)}`。
  2. `human_confirm`：不做任何调用；`run.status = "waiting_human"`，`current_node_id` 保持为该节点；`outcome = {"stop": True}`。
  3. `condition`：`pred = parse_predicate(node["config"]["predicate"])`；`value = evaluate_predicate(pred, resolver)`，其中 `resolver` 按 5.2 的定义读取 `self._outputs[run_id]`；`node_run.status = "succeeded"`、`output_summary = "true"` 或 `"false"`、`ended_at = now`；为真时 `outcome = {"next": self._next_node_id(run, node_id, "true")}`；为假时 `run.returns.append({"from_node_id": node_id, "to_node_id": node["config"]["false_target"], "reason": "condition_false", "comment": "", "at": now})`，`outcome = {"next": self._next_node_id(run, node_id, "false")}`。
  4. `artifact_out`：`ref = self._register_artifact(run, node)`；`run.artifact_refs.append(ref)`；`node_run.status = "succeeded"`、`output_summary = ref["artifact_id"]`、`ended_at = now`；`outcome = {"next": self._next_node_id(run, node_id, None)}`。
  5. `outcome` 带 `stop` 时到此为止；否则 `outcome["next"]` 为 `None` 时 `run.status = "succeeded"`、`current_node_id = None`，不为 `None` 时 `run.current_node_id = outcome["next"]`。
  6. 节点执行抛出的任何异常都转成节点失败：`node_run.status = "failed"`、`ended_at = now`，再调用 `_fail`，失败码按异常类型取：`NodeExecutionError` 用它自带的 `code` 与消息；`PredicateReferenceError` 用 `flow_predicate_reference_unresolved`；`ArtifactPathError` 用 `flow_artifact_path_invalid`；`ArtifactStorageCorruptError` 与 `OSError` 用 `flow_artifact_write_failed`；其它异常用 `flow_node_failed`，消息为 `f"节点 {node_id} 执行失败：{异常文本}"`（异常文本截断到 500 个字符）。
- `_fail(run, code, message, node_id)`：`run.status = "failed"`，`run.current_node_id = node_id`，`run.error = {"code": code, "message": message, "node_id": node_id}`。
- `_build_request`：`instruction = node["config"]["instruction"]`；`input_texts` 先按 `node["config"].get("input_refs", [])` 的顺序列出各节点最新输出（标签为节点 id，该节点还没有输出时文本为空串），再在本次运行已有文本输出且最近输出的节点不在 `input_refs` 里时追加 `("last", 最近输出)`；`agent_id = node["config"].get("agent_id", "")`；`output_contract = node["config"].get("output_contract", "")`；`node_type = node["type"]`。
- `_call_executor`：把 `self.executor.execute(self._build_request(run, node))` 放进一个守护线程，等待循环每 0.25 秒检查一次：超过 `node_timeout_seconds` 时抛 `NodeExecutionError("flow_node_timeout", f"节点 {node_id} 执行超时（>{int(self.node_timeout_seconds)}s）")`；取消标记已置位时抛 `NodeExecutionError("flow_run_cancelled", "运行已取消")`（回到主循环第 6 步时运行已是 `cancelled`，结果被丢弃）。迟到的结果直接丢弃。
- `_next_node_id(run, node_id, branch)`：在 `run.definition["edges"]` 里找 `source == node_id` 且 `branch` 等于给定值的边（给定值为 `None` 时要求边没有 `branch` 键）；返回它的 `target`，找不到返回 `None`。
- `decide(run_id, approved, comment, actor)`，全程持有该 run 的锁：
  1. `run = self.store.get_run(run_id)`（不存在抛 `flow_run_not_found`）。
  2. `team = self.store.registry.get_team(run.team_id)`；`node` 是 `run.current_node_id` 对应的节点；`actor != node["config"]["approver"]` 且 `actor != team.created_by` 时抛 `FlowPermissionDeniedError`。
  3. `run.status != "waiting_human"` 时抛 `FlowRunNotWaitingError`。
  4. `len(self._workers) >= self.max_active_runs` 时抛 `FlowRunLimitError`（决策不落盘，运行保持 `waiting_human`）。
  5. `node_run = run.node_runs[node_id]`；`node_run.decision = {"approved": approved, "comment": comment, "actor": actor, "at": now}`；`ended_at = now`；`output_summary = "approved"` 或 `"rejected"`。
  6. 批准：`node_run.status = "succeeded"`；`run.status = "running"`；`current_node_id = self._next_node_id(run, node_id, None)`；为 `None` 时 `run.status = "succeeded"`、`current_node_id = None`。
  7. 拒绝：`node_run.status = "rejected"`；`target = self._next_node_id(run, node_id, "return")`；`target` 不为 `None` 时 `run.returns.append({"from_node_id": node_id, "to_node_id": target, "reason": "rejected", "comment": comment, "at": now})`，`run.status = "running"`，`current_node_id = target`；为 `None` 时追加同样的记录但 `to_node_id` 为 `None`，`run.status = "returned"`，`current_node_id = None`。
  8. 落盘；状态仍是 `running` 时调用 `self._spawn(run_id)`；`returned` 时调用 `_cleanup_outputs`；返回 `run`。
- `cancel(run_id)`，持有该 run 的锁：`run = self.store.get_run(run_id)`；`run.status` 在 `TERMINAL_STATUSES` 里时抛 `FlowRunNotActiveError`；`self._cancel_events[run_id].set()`；`run.status = "cancelled"`（`current_node_id` 保持当前节点）；若 `current_node_id` 对应的 `node_runs` 条目状态是 `running`，把它改成 `cancelled`；落盘；调用 `_cleanup_outputs`；返回 `run`。
- `recover_interrupted_runs`：遍历 `self.store.iter_run_files()`，解析失败的文件跳过并写警告日志；`status` 在 `ACTIVE_STATUSES` 里的记录改为 `status = "failed"`、`error = {"code": "flow_run_interrupted", "message": "进程中断，运行未完成", "node_id": run.current_node_id}`；落盘；返回改动的条数。
- `_register_artifact(run, node)`：
  1. `source = node["config"]["source_node"]`；`text = self._outputs[run_id]["texts"].get(source)`，取不到时抛 `NodeExecutionError("flow_artifact_source_missing", f"节点 {node_id} 的 source_node 还没有输出：{source}")`。
  2. `values = {"run_id": run.run_id, "flow_id": run.flow_id, "date": run.created_at[:10]}`；`path = expand_template(node["config"]["path_template"], values)`；`title = expand_template(node["config"]["title_template"], values)`。
  3. 调用 `self.artifacts.register_artifact(team_id=run.team_id, path=path, title=title, content=text, source_kind="flow_run", source_run=run.run_id, source_member=<source 节点是 role_step 时取它的 agent_id，否则取空串>)`。
  4. 返回 `{"artifact_id": record.artifact_id, "node_id": node_id, "path": record.path, "title": record.title}`。
- `_cleanup_outputs(run_id)`：在 `self._state_lock` 内 `self._outputs.pop(run_id, None)`。`_run_locks` 与 `_cancel_events` 在进程生命周期内保留，不清理。
- 加锁顺序固定为「先 run 锁、后 `_state_lock`」，任何代码路径都不得反过来。

原因：状态以磁盘上的运行记录为准，线程只负责推进；每个会出错的位置都有确定的失败码，接口层只做错误码转换。

### 5.6 `agenticx/team/artifacts.py`

- 位置：新文件。
- 改之后（模块骨架）：

```python
ARTIFACTS_DIR_NAME = "artifacts"
ARTIFACT_INDEX_FILE = "index.json"
SOURCE_KINDS = frozenset({"session", "flow_run", "upload"})
ARTIFACT_MIME_BY_SUFFIX = {".md": "text/markdown", ".txt": "text/plain",
                           ".json": "application/json", ".csv": "text/csv"}

class ArtifactPathError(ValueError):
    code = "flow_artifact_path_invalid"

class ArtifactStorageCorruptError(ValueError):
    code = "flow_storage_corrupt"

@dataclass
class ArtifactRecord:
    team_id: str; artifact_id: str; path: str; title: str; mime: str; digest: str
    version: int; source_kind: str; source_run: str; source_member: str; created_at: str
    def to_dict(self) -> Dict[str, Any]: ...

def validate_artifact_path(path: str) -> None: ...
def guess_mime(path: str) -> str: ...

class ArtifactRegistry:
    def __init__(self, root: Path) -> None: ...     # root 是团队根目录（与 TeamRegistry.root 相同）；self._lock = threading.Lock()
    def register_artifact(self, team_id: str, *, path: str, title: str, content: Union[str, bytes],
                          source_kind: str, source_run: str = "", source_member: str = "") -> ArtifactRecord: ...
    def list_artifacts(self, team_id: str) -> List[ArtifactRecord]: ...
    def _artifacts_dir(self, team_id: str) -> Path: ...
    def _index_path(self, team_id: str) -> Path: ...
    def _read_index(self, team_id: str) -> List[ArtifactRecord]: ...

def _atomic_write_bytes(path: Path, data: bytes) -> None: ...   # 写法照抄 registry._atomic_write_text，改写二进制
```

- `validate_artifact_path(path)`：`path` 不是字符串、为空串、以 `/` 开头、含反斜杠，或按 `/` 切开后存在空段、`.`、`..` 的任何一段，都抛 `ArtifactPathError(f"非法的产物路径：{str(path)[:200]}")`。
- `register_artifact` 的步骤（全程持有 `self._lock`）：
  1. `source_kind` 不在 `SOURCE_KINDS` 里时抛 `ValueError("source_kind must be session, flow_run or upload")`；调用 `validate_artifact_path(path)`。
  2. `content` 是 `str` 时按 UTF-8 编码成字节；`digest = hashlib.sha256(data).hexdigest()`。
  3. `records = self._read_index(team_id)`；`same = [r for r in records if r.path == path]`；`same` 里有 `digest` 相同的记录时直接返回那条记录，不写文件。
  4. 否则 `version = max([r.version for r in same], default=0) + 1`，`artifact_id = uuid.uuid4().hex[:12]`，`created_at = datetime.now(timezone.utc).isoformat()`，`mime = guess_mime(path)`。
  5. 目录 `self._artifacts_dir(team_id)` 与目标文件的父目录按 `mkdir(parents=True, exist_ok=True)` 创建；目标文件用 `_atomic_write_bytes` 写入。
  6. 索引文件内容为 `json.dumps({"artifacts": [r.to_dict() for r in records + [新记录]]}, ensure_ascii=False, indent=2)`，用 `_atomic_write_bytes` 写入 `index.json`。
- `list_artifacts(team_id)`：返回 `_read_index(team_id)` 的拷贝；`index.json` 不存在时返回空列表；索引不是对象、`artifacts` 不是列表、元素缺少 11 个字段中任何一个时抛 `ArtifactStorageCorruptError`。
- `guess_mime(path)`：按小写后缀查 `ARTIFACT_MIME_BY_SUFFIX`，查不到返回 `text/plain`。

原因：登记与去重是 `artifact_out` 的唯一依赖，放在团队包里，后续产物空间子规划直接在这个模块上加接口。

### 5.7 `agenticx/studio/flow_routes.py`

- 位置：新文件，放在 `agenticx/studio/team_routes.py` 旁边。
- 改之后（模块骨架）：

```python
def register_flow_routes(app: FastAPI, *, registry: TeamRegistry,
                         check_token: Callable[[Optional[str]], None]) -> None:
    """Attach /api/flows* routes. 只在 AGX_TEAM_SPACE 开启时由 server.py 调用。"""

def _flow_http_error(exc: Exception) -> HTTPException: ...
def _require_team(registry: TeamRegistry, team_id: str) -> Team: ...
def _check_comment(comment: Any) -> str: ...
```

- `register_flow_routes` 开头的装配（把对象挂在 `app.state` 上，写法与 `server.py` 第 2240 行的 `app.state.avatar_registry = avatar_registry` 相同）：

```python
    if getattr(app.state, "_flow_routes_registered", False):
        return
    app.state._flow_routes_registered = True

    from agenticx.flow.executor import AvatarStepExecutor
    from agenticx.flow.runner import FlowRunner
    from agenticx.flow.store import FlowStore
    from agenticx.team.artifacts import ArtifactRegistry

    store = FlowStore(registry)
    artifacts = ArtifactRegistry(registry.root)
    executor = AvatarStepExecutor(registry, avatar_registry=getattr(app.state, "avatar_registry", None))
    runner = FlowRunner(store, executor, artifacts)
    app.state.flow_store = store
    app.state.artifact_registry = artifacts
    app.state.flow_runner = runner
    runner.recover_interrupted_runs()
```

- 路由注册顺序固定为：先注册 `/api/flows/runs`、`/api/flows/runs/{run_id}`、`/api/flows/runs/{run_id}/decision`、`/api/flows/runs/{run_id}/cancel`，再注册 `/api/flows`、`/api/flows/{flow_id}`、`/api/flows/{flow_id}/runs`。原因：Starlette 按注册顺序匹配，`/api/flows/runs` 必须先于 `/api/flows/{flow_id}`，否则 `GET /api/flows/runs` 会被当成 `flow_id` 为 `runs`。
- 每个路由的函数体约定：第一句 `check_token(x_agx_desktop_token)`；形参 `x_agx_desktop_token: str | None = Header(default=None)`；操作者用 `from agenticx.studio.team_routes import _resolve_actor` 解析；带 `team_id` 的操作先调用 `_require_team(registry, team_id)`（团队不存在时 `raise HTTPException(status_code=404, detail="team_not_found")`）；凡是调用 `FlowStore`、`FlowRunner` 的代码都包在 `try: ... except (FlowError, TeamRegistryError) as exc: raise _flow_http_error(exc)` 里。
- `_flow_http_error(exc)` 的映射（`TeamRegistryError` 一律转给 `team_routes._team_http_error`）：

| 异常 | 结果 |
| --- | --- |
| `TeamRegistryError` | `return _team_http_error(exc)` |
| `FlowValidationError` | `HTTPException(status_code=422, detail={"code": exc.code, "errors": exc.errors})` |
| `FlowNotFoundError` | `HTTPException(status_code=404, detail=exc.code)` |
| `FlowPermissionDeniedError` | `HTTPException(status_code=403, detail=exc.code)` |
| `FlowRunNotWaitingError`、`FlowRunNotActiveError`、`FlowRunLimitError` | `HTTPException(status_code=409, detail=exc.code)` |
| `FlowStorageCorruptError` | `HTTPException(status_code=500, detail="flow_storage_corrupt")` |

- 各路由的要点：
  - `POST /api/flows`：请求体里除 `team_id`、`name`、`definition`、`description`、`actor` 之外出现别的键时抛 `FlowValidationError("invalid_flow_payload", [f"unknown field: {按键名排序的第一个键}"])`；缺少 `team_id`、`definition` 时分别是 `["team_id is required"]`、`["definition is required"]`；其余键去掉 `actor` 后交给 `store.create_flow`。
  - `PATCH /api/flows/{flow_id}`：`team_id` 从请求体取出并从补丁里去掉，其余键去掉 `actor` 后作为补丁交给 `store.update_flow`。
  - `POST /api/flows/{flow_id}/runs`：`team_id` 从请求体取出并校验团队，请求体缺 `team_id` 或请求体出现 `team_id`、`actor` 之外的键时抛 `FlowValidationError("invalid_flow_payload", ["team_id is required"])` 或 `["unknown field: <键名>"]`；`run = runner.start(team_id=team_id, flow_id=flow_id, actor=resolved_actor)`（权限在 `store.create_run` 里判断）；返回 `{"run": run.to_dict()}`。
  - `POST /api/flows/runs/{run_id}/decision`：请求体的键只能是 `approved`、`comment`、`actor`；`approved` 必须满足 `isinstance(approved, bool)`，`comment` 缺省为空串、必须是不超过 2000 字的字符串，不满足时抛 `FlowValidationError("invalid_flow_payload", ["approved must be a boolean"])` 或 `["comment must be a string of at most 2000 characters"]`（两项都不满足时两条消息都在列表里）；调用 `runner.decide(run_id, approved=..., comment=..., actor=resolved_actor)`。
  - `POST /api/flows/runs/{run_id}/cancel`：先 `run = store.get_run(run_id)`，再 `team = registry.get_team(run.team_id)`；`resolved_actor` 既不等于 `team.created_by` 也不等于 `run.created_by` 时抛 `FlowPermissionDeniedError`；调用 `runner.cancel(run_id)`。
  - `GET /api/flows/runs/{run_id}` 与两个列表接口直接返回 `store` 的结果，形状分别是 `{run: ...}` 与 `{runs: [...]}`。

原因：接口集合覆盖后续子规划要用的全部入口；令牌、开关、错误转换与团队路由保持同一套写法。

### 5.8 `agenticx/studio/server.py`

- 位置：`create_studio_app` 函数内，团队路由注册块（第 2505-2512 行）。锚点代码：

```python
    from agenticx.studio.team_routes import register_team_routes, team_space_enabled

    if team_space_enabled():
        from agenticx.team import TeamRegistry

        team_registry = TeamRegistry()
        app.state.team_registry = team_registry
        register_team_routes(app, registry=team_registry, check_token=_check_token)
```

- 改之前：`if team_space_enabled():` 分支在 `register_team_routes(app, registry=team_registry, check_token=_check_token)` 之后就结束。
- 改之后：在 `register_team_routes(app, registry=team_registry, check_token=_check_token)` 下面、同一个 `if` 分支内追加一段空行与两行代码：

```python
        from agenticx.studio.flow_routes import register_flow_routes

        register_flow_routes(app, registry=team_registry, check_token=_check_token)
```

- 原因：flow 路由与团队路由受同一个开关控制、共用同一个 `TeamRegistry`；只加一次调用，`_studio_lifespan` 与其它路由注册代码一行不改。中断恢复在 `register_flow_routes` 内执行（见 4.2 的 D13），所以不需要改启动钩子。

## 6. FR / NFR / AC

测试文件简称：`定义测试文件` 指 `tests/test_flow_definition.py`；`产物测试文件` 指 `tests/test_flow_artifacts.py`；`运行器测试文件` 指 `tests/test_flow_runner.py`；`接口测试文件` 指 `tests/test_flow_api.py`。下面的状态写成字典或 JSON 字面量时，`None` 表示 Python 的 `None`，`True`、`False` 表示布尔值。

`定义测试文件` 固定包含这些构造函数，构造数据直接借用 nat-05 第 6 节 AC 里的写法：`prompt(id, instruction="做点事", name=None)`、`role_step(id, config=None)`（默认 `agent_id` 为 `"reviewer"`、`instruction` 为 `"审一遍"`）、`human_confirm(id, config=None)`（默认 `approver` 为 `"mentor"`）、`condition(id, true_target, false_target, predicate="ok")`、`artifact_out(id, source_node)`（默认 `title_template` 为 `"报告"`、`path_template` 为 `"reports/out.md"`）、`edge(source, target, branch=None)`（`branch` 为 `None` 时不输出该键）；`errors_of(input)` 先断言 `ok` 为 `False`，再返回 `";".join(errors)`。

`运行器测试文件` 与 `接口测试文件` 共用的构造数据（写在各自文件里，内容相同）：

- 测试团队：`registry = TeamRegistry(root=tmp_path / "teams")`；`make_team(registry)` 创建名为「流程队」的团队和一个 agent 成员（`avatar_id` 为 `"av-reviewer"`、`role_key` 为 `"reviewer"`、`card` 的 `prompt` 为 `"你是评审"`），返回 `(team, member)`。下文流程里的 `reviewer_member` 在保存 flow 之前替换成 `member.member_id`。
- 流程 A：节点 `collect`（prompt，`instruction` 为 `"收集资料"`）、`check`（condition，`predicate` 为 `last.output contains "ready"`，`true_target` 为 `write`，`false_target` 为 `collect`）、`write`（role_step，`agent_id` 为 `reviewer_member`，`instruction` 为 `"撰写"`，`input_refs` 为 `["collect"]`，`output_contract` 为 `"markdown"`）、`gate`（human_confirm，`approver` 为 `"mentor"`，`summary` 为 `"请确认"`）、`save`（artifact_out，`title_template` 为 `"报告"`，`path_template` 为 `"reports/{{run_id}}.md"`，`source_node` 为 `write`）；边 `collect->check`、`check->write`（true）、`check->collect`（false）、`write->gate`、`gate->save`、`gate->write`（return）。
- 流程 B：节点 `draft`（prompt）、`gate`（human_confirm，`approver` 为 `"mentor"`）、`save`（prompt）；边 `draft->gate`、`gate->save`、`gate->draft`（return）。
- 流程 C：节点 `draft`（prompt）、`gate`（human_confirm，`approver` 为 `"mentor"`）；边 `draft->gate`。
- 流程 C2：与流程 C 相同，只把 `gate` 的 `config` 换成 `{"approver": "mentor", "allow_return": False, "on_timeout": "fail"}`。
- 流程 D：节点 `a`（prompt）、`q1`（condition，`predicate` 为 `a.output contains "go-left"`，`true_target` 为 `left`，`false_target` 为 `right`）、`left`（prompt）、`right`（prompt）、`q2`（condition，`predicate` 为 `last.output contains "ok"`，`true_target` 为 `out`，`false_target` 为 `right`）、`out`（prompt）；边 `a->q1`、`q1->left`（true）、`q1->right`（false）、`left->q2`、`right->q2`、`q2->out`（true）、`q2->right`（false）。
- 流程 E：节点 `a`（prompt）、`c`（condition，`predicate` 为 `last.output contains "never"`，`true_target` 为 `b`，`false_target` 为 `a`）、`b`（prompt）；边 `a->c`、`c->b`（true）、`c->a`（false）。
- 流程 F：节点 `slow`（prompt）、`end`（prompt）；边 `slow->end`。
- 流程 G：节点 `e`（prompt）、`c`（condition，`predicate` 为 `z.output non_empty`，`true_target` 为 `z`，`false_target` 为 `e`）、`z`（prompt）；边 `e->c`、`c->z`（true）、`c->e`（false）。
- 流程 H：节点 `start`（prompt）、`save`（artifact_out，`title_template` 为 `"t"`，`path_template` 为 `"out/{{run_id}}.md"`，`source_node` 为 `late`）、`late`（prompt）；边 `start->save`、`save->late`。
- 假执行器 `ScriptedExecutor(outputs=None)`：`outputs` 是「节点 id 到字符串或函数」的字典；值为函数时以「该节点此前被调用的次数加 1」为入参并取其返回值的字符串形式；`execute` 把每次的 `request` 追加到 `self.calls`；没有登记的节点返回 `"<节点 id> done"`。
- 阻塞执行器 `BlockingExecutor(gate_event, node_id="slow")`：`request.node_id` 等于 `node_id` 时在 `gate_event.wait()` 上阻塞，直到测试线程调用 `gate_event.set()`；其它节点返回 `"<节点 id> done"`。
- 运行器测试的装配：`store = FlowStore(registry)`、`artifacts = ArtifactRegistry(registry.root)`、`runner = FlowRunner(store, executor, artifacts, **kwargs)`；等待用 `runner.wait_for_status(run_id, {状态集合})`，需要等到某个节点进入 `running` 时用每 0.05 秒读一次 `store.get_run(run_id)` 的循环，等待上限都是 5 秒。
- 接口测试的夹具 `flow_client` 照抄 `tests/test_team_api.py` 的 `team_client`（设置 `AGX_HOME`、清除 `AGX_TEAM_SPACE` 与 `AGX_DESKTOP_TOKEN`、`create_studio_app()`、`TestClient(app)`）；`FlowRunner.executor` 是公开属性，接口测试在启动运行之前执行 `app.state.flow_runner.executor = ScriptedExecutor(...)`，保证任何测试都不触达真实模型；等待用每 0.05 秒请求一次 `GET /api/flows/runs/<run_id>` 的循环。

- **FR-1**：WHEN 调用 `validate_workflow_definition(input)`，THEN 接受与拒绝的结论、错误文案、规范化结果都与 `enterprise/packages/config/src/workflow-definition.ts` 的 `validateWorkflowDefinition` 相同；输入不是对象时返回 `工作流定义须为对象`；`version` 不是 `"1.0.0"` 或 `"1.1.0"` 时按 v1.0 规则校验并返回 `工作流定义版本不合法`。
  - AC-1.1：`定义测试文件` 的 `test_accepts_v11_graph_and_normalizes_defaults_and_order`：输入 nat-05 AC-11.1 的流程（即流程 A 把 `check` 的 `predicate` 换成 `"ok"`、`path_template` 换成 `"reports/out.md"`，`collect` 的指令为 `" 收集资料 "` 并带 `name: "收集"`，节点与边的输入顺序打乱）；断言 `definition` 等于 nat-05 AC-11.1 列出的规范化结果：`version` 为 `"1.1.0"`，节点顺序为 `collect`、`check`、`write`、`gate`、`save`，`collect` 的指令为 `"收集资料"`，`gate` 的 `config` 为 `{"approver": "mentor", "summary": "请确认", "allow_return": True, "on_timeout": "wait"}`，边依次为 `collect->check`、`check->write`（true）、`check->collect`（false）、`write->gate`、`gate->save`、`gate->write`（return），不带 `branch` 的边没有 `branch` 键。
  - AC-1.2：`定义测试文件` 的 `test_normalizes_order_deterministically`：输入 nat-05 AC-11.2 的两种节点与边顺序，断言两次结果相等且节点 id 顺序为 `["collect", "check", "write", "gate", "save"]`；再输入 nat-05 AC-11.3 的线性链（`prompt("a")`、`role_step("b")`、`artifact_out("c", "b")`，边按 `b->c`、`a->b` 给出），断言 `ok` 为 `True`、节点 id 顺序为 `["a", "b", "c"]`、边等于 `[{"source": "a", "target": "b"}, {"source": "b", "target": "c"}]`。
  - AC-1.3：`定义测试文件` 的 `test_rejects_versions_other_than_1_0_0_and_1_1_0`：对 AC-1.1 的流程依次把 `version` 换成 `"2.0.0"`、`"1.1"`、`"1.0"`、`"1.1.0 "`、`1`、`None`、删掉 `version` 键，断言 `errors_of` 包含 `工作流定义版本不合法`；`validate_workflow_definition([])` 与 `validate_workflow_definition("x")` 断言返回 `{"ok": False, "errors": ["工作流定义须为对象"]}`。
  - AC-1.4：`定义测试文件` 的 `test_rejects_wrong_node_counts_malformed_ids_and_types`：照抄 nat-05 AC-3.1、AC-3.2 的输入（`nodes: []`、21 个节点连成的链、20 个节点连成的链、`id` 依次为 `"Collect"`、`"1abc"`、`""`、`"a b"`、`"-abc"`、两个 `human_confirm("a")`、`nodes: "x"`、`type` 依次为 `"tool"`、`"agent"`、`"human_approval"`、`"approve"`）；断言 `errors_of` 包含 `工作流节点数量须为 1 至 20 个，实际 0 个`、`实际 21 个`、`节点 <label> 的 id 不合法`（`id` 为空时 `label` 为 `#0`）、`节点 id 重复：a`、`工作流节点须为数组`、`节点 a 的类型 <type> 不被支持`，20 个节点的链 `ok` 为 `True`。
  - AC-1.5：`定义测试文件` 的 `test_validates_prompt_and_role_step_config`：照抄 nat-05 AC-4.1 的输入（缺 `config`、`config: {}`、`prompt("a", "   ")`、长度恰为 4000 的指令、`agent_id` 缺省、`agent_id` 为 `"  "`、`instruction` 长度 4001、`input_refs` 为 `"b"`、`input_refs` 为 `["Ghost"]`、`input_refs` 为 `["b", "b"]`、`output_contract` 为 `" "`、`name` 为 `42`、`name` 长度 65）；断言 `errors_of` 包含 nat-05 AC-4.1 列出的每一条文案，长度恰为 4000 的指令 `ok` 为 `True`。
  - AC-1.6：`定义测试文件` 的 `test_validates_human_confirm_config_and_fills_defaults`：照抄 nat-05 AC-5.1 的输入，断言六条错误文案（`节点 gate 的 approver 须为字符串`、`节点 gate 的 approver 长度须为 1 至 64 字，实际 0 字`、`节点 gate 的 allow_return 须为布尔值`、`节点 gate 的 on_timeout 取值 approve 不被支持`、`节点 gate 的 summary 长度须为 1 至 2000 字，实际 2001 字`）与两条规范化结果（只给 `approver` 的单节点定义 `config` 等于 `{"approver": "mentor", "allow_return": True, "on_timeout": "wait"}`；`{"allow_return": False, "on_timeout": "fail"}` 原样保留）。
  - AC-1.7：`定义测试文件` 的 `test_validates_condition_and_artifact_out_config`：照抄 nat-05 AC-6.1、AC-6.2 的输入，断言 `errors_of` 包含 `节点 c 的 predicate 须为字符串`、`节点 c 的 true_target 须为合法的节点 id`、`节点 save 的 title_template 须为字符串`、`节点 save 的 path_template 须为字符串`，以及 `path_template` 依次为 `"/abs/out.md"`、`"reports//out.md"`、`"reports/./out.md"`、`"reports/../out.md"`、`"reports\\out.md"`、`"."` 时的文案 `节点 save 的 path_template 只能是相对路径，路径段不得为空、"." 或 ".."，不得含反斜杠`。
  - AC-1.8：`定义测试文件` 的 `test_rejects_malformed_edges`：照抄 nat-05 AC-7.1 与 AC-2.2 的输入（`edges: "x"`、`edges: [None]`、带 `condition` 的边、`branch: "maybe"`、指向未声明节点、自边、两条相同的边，以及 `"1.0.0"` 定义里带 `branch` 的边）；断言 `errors_of` 包含 `工作流边须为数组`、`工作流边[0]须为对象`、`边 a -> b 不支持 condition`、`边 a -> b 的 branch 取值 maybe 不被支持`、`边 a -> ghost 指向未声明的节点`、`边 a -> a 不允许自边`、`边 a -> b 重复`；`"1.0.0"` 定义里 `branch` 依次为 `"true"`、`"false"`、`"return"` 时 `errors` 恰好等于 `["边 a -> b 不支持 branch"]`。
  - AC-1.9：`定义测试文件` 的 `test_validates_out_edges_by_node_type`：照抄 nat-05 AC-8.1 至 AC-8.4 的输入，断言 `errors_of` 包含 `节点 a 最多只能有一条出边，实际 2 条`、`边 a -> b 不允许带 branch`、`边 c -> x 的 branch 须为 true 或 false`、`节点 c 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true 1 条、false 0 条`、`节点 c 的 branch 为 true 的出边指向 x，与 true_target y 不一致`、`节点 c 的 branch 为 false 的出边指向 y，与 false_target x 不一致`、`边 g -> b 的 branch 须为 return`、`节点 g 最多只能有一条默认出边，实际 2 条`、`节点 g 最多只能有一条退回边，实际 2 条`、`节点 g 配置了 allow_return=false，不允许退回边`、`节点 g 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边`；`human_confirm` 没有出边、只有一条退回边两种情况 `ok` 为 `True`。
  - AC-1.10：`定义测试文件` 的 `test_requires_references_to_declared_nodes`：照抄 nat-05 AC-9.1 的输入，断言 `errors_of` 包含 `节点 r 的 input_refs 引用了未声明的节点：ghost`、`节点 s 的 source_node 引用了未声明的节点：ghost`、`节点 c 的 true_target 引用了未声明的节点：ghost`、`节点 r 的 input_refs 不得引用节点自身：r`、`节点 s 的 source_node 不得引用节点自身：s`、`节点 c 的 false_target 不得引用节点自身：c`。
  - AC-1.11：`定义测试文件` 的 `test_requires_one_entry_reachability_and_no_forward_cycle`：照抄 nat-05 AC-10.1、AC-10.2 的输入，断言 `errors_of` 包含 `工作流须恰有一个入口节点，实际 2 个`、`工作流须恰有一个入口节点，实际 0 个`、`工作流有 2 个节点从入口不可达：x、y`、`工作流存在只由默认边或 branch 为 true 的边闭合的环路：b -> c -> b`、`工作流存在只由默认边或 branch 为 true 的边闭合的环路：a -> g -> a`；并断言 nat-05 AC-10.1 列出的五个合法流程（`a->g` 加 `g->a`（return）、`a->c` 加 `c->b`（true）、`c->a`（false）、菱形 `q->b`（true）、`q->c`（false）、`b->t`、`c->t`（规范化后节点 id 顺序为 `["q", "b", "t", "c"]`）、`draft->gate`、`gate->fix`（return）、`fix->gate`）`ok` 为 `True`。
  - AC-1.12：`定义测试文件` 的 `test_parity_with_typescript_validator_when_node_available`：把 AC-1.1 至 AC-1.11 用到的全部输入放进模块级列表 `PARITY_INPUTS`（接受与拒绝的输入都要有，至少 60 个），写成临时 JSON 文件；`shutil.which("node")` 为 `None` 时 `pytest.skip("node is not installed")`；否则在 `<仓库根目录>/enterprise/packages/config` 目录下运行 `node --input-type=module -e <脚本> <临时文件路径>`，脚本内容固定为：读取文件并 `JSON.parse`，对每个输入调用 `validateWorkflowDefinition`，输出 `JSON.stringify(cases.map((item) => validateWorkflowDefinition(item).ok))`；断言 TypeScript 输出的布尔列表与 `[validate_workflow_definition(item)["ok"] for item in PARITY_INPUTS]` 逐项相等。
  - AC-1.13：`定义测试文件` 的 `test_rejects_cases_closed_by_nat05_review`：照抄 nat-05 AC-10.3 与 AC-8.5 的全部输入（nat-05 评审修复后的规则，提交 `3e854f3a0`），断言 `errors_of` 包含 `工作流存在只由默认边或 branch 为 true 的边闭合的环路：x -> y -> x`、`节点 c 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true 0 条、false 0 条`、`节点 g 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边`、`节点 g 的 allow_return=false 与 on_timeout=return 不能同时配置`。

- **FR-2**：WHEN 保存或更新一个带 `condition` 节点的 flow，THEN `predicate` 必须符合 5.2 的文法，且 `<节点 id>.output` 引用的节点必须是 `prompt` 或 `role_step` 类型，否则拒绝并返回 `invalid_flow_predicate`；WHEN 运行到 `condition` 节点，THEN 按 5.2 的规则确定性求值，不调用模型。
  - AC-2.1：`定义测试文件` 的 `test_parse_predicate_accepts_grammar_and_rejects_other_forms`：`last.output contains "x"`、`last.output not_contains "x"`、`last.output == "x"`、`last.output != "x"`、`last.output non_empty`、`a.output contains "x"`、`a-b_1.output non_empty`、`  last.output  contains  "x"  ` 都能解析，断言 `Predicate` 的 `(ref, operator, literal)` 依次为 `("last.output", "contains", "x")`、`("last.output", "not_contains", "x")`、`("last.output", "==", "x")`、`("last.output", "!=", "x")`、`("last.output", "non_empty", "")`、`("a.output", "contains", "x")`、`("a-b_1.output", "non_empty", "")`、`("last.output", "contains", "x")`；`last.output includes "x"`、`last.output contains x`、`last.output contains 'x'`、`last.output contains`、`"x" contains last.output`、`last.output contains "a"b"`、`last.output contains "a\nb"`、`last.output == "x" and 1`、`last.outputs contains "x"`、`Ghost.output contains "x"`、`A.output contains "x"`、`last.output\tcontains "x"`、`last.output non_empty "x"`、`""` 都抛 `PredicateSyntaxError`。
  - AC-2.2：`定义测试文件` 的 `test_evaluate_predicate_operators`：`resolve_ref` 固定返回 `"draft ready v1"`，断言 `contains "ready"` 为 `True`、`contains "Ready"` 为 `False`、`not_contains "ready"` 为 `False`、`== "draft ready v1"` 为 `True`、`== "draft ready v1 "` 为 `False`、`!= "x"` 为 `True`、`non_empty` 为 `True`；`resolve_ref` 返回 `"   "` 时 `non_empty` 为 `False`；`resolve_ref` 抛 `PredicateReferenceError` 时求值原样抛出。
  - AC-2.3：`运行器测试文件` 的 `test_store_rejects_invalid_predicate_member_and_placeholder`：团队里只有成员 `reviewer_member`；对流程 A 依次做五种修改并调用 `store.create_flow(team.id, name=<互不相同的名字>, definition=...)`：`check` 的 `predicate` 为 `"ok"` → 抛 `FlowValidationError` 且 `code == "invalid_flow_predicate"`、`errors[0]` 包含 `节点 check`；`predicate` 为 `"save.output contains "x"``（`save` 是 `artifact_out`）→ `code == "invalid_flow_predicate"`；`predicate` 为 `"write.output contains "x"``（`write` 是 `role_step`）→ 不抛错；`write` 的 `agent_id` 为 `"ghost"` → `code == "flow_agent_member_not_found"`、`errors[0]` 包含 `ghost`；`save` 的 `path_template` 为 `"reports/{{title}}.md"` → `code == "invalid_flow_template"`、`errors[0]` 包含 `{{title}}`。另存一个 `path_template` 为 `"reports/{{run_id.md"` 的流程 A，`code == "invalid_flow_template"`、`errors[0]` 包含 `未闭合`。
  - AC-2.4：`定义测试文件` 的 `test_template_placeholders_whitelist`：`check_template("报告 {{date}}", "title_template")` 返回空列表；`check_template("reports/{{run_id}}/{{flow_id}}.md", "path_template")` 返回空列表；`check_template("reports/{{title}}.md", "path_template")` 返回 `["path_template 含白名单之外的占位符：{{title}}"]`；`check_template("reports/{{run_id.md", "path_template")` 返回 `["path_template 有未闭合的占位符"]`；`check_template("a}}b", "title_template")` 返回 `["title_template 有未闭合的占位符"]`；`expand_template("{{run_id}}-{{date}}.md", {"run_id": "r1", "date": "2026-12-18"})` 返回 `"r1-2026-12-18.md"`。

- **FR-3**：WHEN 调用 `ArtifactRegistry.register_artifact`，THEN 把内容写到 `teams/<team_id>/artifacts/<path>` 并在 `index.json` 登记 C-06 的 11 个字段；同一路径同一 `digest` 返回已有记录；同一路径不同 `digest` 新增一条 `version` 加 1 的记录；路径不满足相对路径规则时拒绝。
  - AC-3.1：`产物测试文件` 的 `test_register_artifact_writes_file_and_index`：`registry = ArtifactRegistry(tmp_path / "teams")`，调用 `register_artifact("team-1", path="reports/out.md", title="报告", content="v1", source_kind="flow_run", source_run="run-1", source_member="m-1")`；断言文件 `teams/team-1/artifacts/reports/out.md` 的内容为 `"v1"`，`index.json` 的 `artifacts` 长度为 1，记录的键集合等于 `{"team_id", "artifact_id", "path", "title", "mime", "digest", "version", "source_kind", "source_run", "source_member", "created_at"}`，`digest == hashlib.sha256(b"v1").hexdigest()`，`version == 1`，`mime == "text/markdown"`，`source_kind == "flow_run"`，`source_run == "run-1"`，`source_member == "m-1"`，`artifact_id` 匹配 `^[0-9a-f]{12}$`；`list_artifacts("team-1")` 返回同一条记录，`list_artifacts("team-2")` 返回空列表。
  - AC-3.2：`产物测试文件` 的 `test_same_path_same_digest_is_deduped_and_changed_content_bumps_version`：连续登记三次 `reports/out.md`，内容依次为 `"v1"`、`"v1"`、`"v2"`；断言第二次返回的 `artifact_id` 等于第一次，索引长度为 1；第三次返回新的 `artifact_id`、`version == 2`、`path` 不变，索引长度为 2，文件内容为 `"v2"`；`source_kind` 为 `"session"` 的登记同样参与去重。
  - AC-3.3：`产物测试文件` 的 `test_unsafe_artifact_path_is_rejected`：对 `"../x.md"`、`"/abs/x.md"`、`"reports/../../x.md"`、`"reports//x.md"`、`"reports\\x.md"`、`"."`、`""`、`None` 逐个调用 `register_artifact`，断言抛 `ArtifactPathError`，且 `teams/team-1/artifacts` 目录不存在；`source_kind` 为 `"other"` 时抛 `ValueError`。

- **FR-4**：WHEN 通过 `FlowStore` 保存、读取、修改、删除 flow，THEN flow 归属团队并落在 `teams/<team_id>/flows/<flow_id>.yaml`，文件里是规范化定义；团队不存在时抛 `TeamNotFoundError`；非团队创建者不能新建、修改、删除 flow；`role_step.agent_id` 不指向 agent 成员时拒绝保存。
  - AC-4.1：`运行器测试文件` 的 `test_store_flow_crud_persists_normalized_yaml`：`store.create_flow(team.id, name=" 周报流程 ", definition=<流程 A>)` 后断言 `store.get_flow(team.id, flow.flow_id)` 的 `name == "周报流程"`、`created_by == "local-owner"`、`definition["nodes"][0]["id"] == "collect"`、`definition["nodes"][0]["config"]["instruction"] == "收集资料"`；文件 `<root>/<team_id>/flows/<flow_id>.yaml` 存在且 `yaml.safe_load` 读回的结果等于 `flow.to_dict()`；`store.list_flows(team.id)` 长度为 1；`store.update_flow(team.id, flow.flow_id, {"name": "新名字"})` 后名字改变、`definition` 不变、`updated_at` 不等于 `created_at`；`store.delete_flow(team.id, flow.flow_id)` 后文件不存在，`store.get_flow` 抛 `FlowNotFoundError` 且 `code == "flow_not_found"`。
  - AC-4.2：`运行器测试文件` 的 `test_store_rejects_non_creator_and_unknown_fields`：`store.create_flow(team.id, name="x", definition=<流程 A>, actor="alice")`、`store.update_flow(..., {"name": "y"}, actor="alice")`、`store.delete_flow(..., actor="alice")` 都抛 `FlowPermissionDeniedError`；`store.update_flow(..., {"bogus": 1})` 抛 `FlowValidationError` 且 `errors == ["unknown field: bogus"]`；`store.update_flow(..., {})` 抛 `FlowValidationError` 且 `errors == ["no fields to update"]`；`store.create_flow(team.id, name="", definition=<流程 A>)` 的 `code == "invalid_flow_payload"`；`store.list_flows("missing")` 抛 `TeamNotFoundError`。
  - AC-4.3：`运行器测试文件` 的 `test_store_rejects_invalid_definition_with_messages`：`store.create_flow(team.id, name="坏定义", definition={"version": "1.1.0", "nodes": [], "edges": []})` 抛 `FlowValidationError` 且 `code == "invalid_flow_definition"`、`errors == ["工作流节点数量须为 1 至 20 个，实际 0 个"]`；`definition="x"` 的 `errors == ["工作流定义须为对象"]`。

- **FR-5**：WHEN 调用 `FlowRunner.start`，THEN 立即返回一条 `running` 状态的运行记录（带定义快照、`flow_version` 等于定义的 `version`、`created_by` 等于操作者）并已落盘，运行在后台线程里执行；非团队创建者启动时抛 `FlowPermissionDeniedError`；同时执行的运行数到上限时抛 `FlowRunLimitError`；同一次运行同一时刻只有一个执行线程。
  - AC-5.1：`运行器测试文件` 的 `test_start_creates_running_record_and_runs_in_background`：保存流程 F，`executor = BlockingExecutor(gate_event)`，`run = runner.start(team_id=team.id, flow_id=flow.flow_id, actor="local-owner")`；断言 `run.status == "running"`、`current_node_id == "slow"`、`flow_version == "1.1.0"`、`run.definition == flow.definition`、`created_by == "local-owner"`、`node_runs == {}`、`artifact_refs == []`、`returns == []`、`error is None`、`run_id` 匹配 `^[0-9a-f]{12}$`，`store.get_run(run.run_id).to_dict() == run.to_dict()`（已落盘），文件 `<root>/<team_id>/flow_runs/<run_id>.json` 存在；`runner.active_count() == 1`；`gate_event.set()` 后 `runner.wait_for_status(run.run_id, {"succeeded"})`，断言最终 `current_node_id is None`、`node_runs["slow"]["status"] == "succeeded"`、`node_runs["end"]["status"] == "succeeded"`、`runner.active_count() == 0`。
  - AC-5.2：`运行器测试文件` 的 `test_start_rechecks_members_and_rejects_non_creator`：保存流程 A 后 `runner.start(..., actor="alice")` 抛 `FlowPermissionDeniedError`；`registry.delete_member(team.id, reviewer_member)` 后 `runner.start(...)` 抛 `FlowValidationError` 且 `code == "flow_agent_member_not_found"`；`runner.start(team_id="missing", flow_id=flow.flow_id)` 抛 `TeamNotFoundError`；`runner.start(team_id=team.id, flow_id="ghost")` 抛 `FlowNotFoundError` 且 `code == "flow_not_found"`。
  - AC-5.3：`运行器测试文件` 的 `test_active_run_limit_and_single_worker_per_run`：`runner = FlowRunner(store, BlockingExecutor(gate_event), artifacts, max_active_runs=1)`，保存两份流程 F（名字分别为 `"f1"`、`"f2"`）；启动第一份后 `runner.active_count() == 1`，`runner._spawn(first.run_id)` 返回 `False`；启动第二份时抛 `FlowRunLimitError` 且 `code == "flow_run_limit_reached"`；`gate_event.set()` 并等到第一份 `succeeded` 后再启动第二份成功，`runner.active_count() == 1`。
  - AC-5.4：`接口测试文件` 的 `test_start_run_returns_full_record_and_runs_in_background`：经接口保存流程 A 并把 `app.state.flow_runner.executor` 换成 `ScriptedExecutor({"collect": "draft ready"})`；`POST /api/flows/<flow_id>/runs` 请求体 `{"team_id": "<team_id>"}`；断言响应码为 200、键集合为 `{"run"}`、`status == "running"`、`flow_version == "1.1.0"`、`current_node_id == "collect"`、`node_runs == {}`、`created_by == "local-owner"`、`definition` 等于保存时的 `definition`、`created_at` 与 `updated_at` 非空，`run` 的键集合等于 4.1 节列出的 14 个键；轮询 `GET /api/flows/runs/<run_id>` 直到 `waiting_human`（上限 5 秒），断言 `current_node_id == "gate"`、`node_runs` 里没有 `save`。请求体缺 `team_id` 或 `team_id` 为 `"missing"` 时断言响应码为 422（`detail["code"] == "invalid_flow_payload"`）与 404（`detail == "team_not_found"`）。

- **FR-6**：WHEN 执行 `prompt` 或 `role_step` 节点，THEN 通过注入的执行器执行一步并把文本输出记为节点结果（`output_summary` 取输出前 500 个字符，`attempts` 加 1，`started_at`、`ended_at` 被填写）；`role_step` 的 `input_texts` 按 `input_refs` 顺序列出被引用节点的输出，并在其后追加最近一次输出（标签 `last`）；`condition`、`human_confirm`、`artifact_out` 节点不经过执行器。
  - AC-6.1：`运行器测试文件` 的 `test_prompt_and_role_step_execute_through_injected_executor`：保存流程 A，`executor = ScriptedExecutor({"collect": lambda n: "draft v1" if n == 1 else "x" * 600, "write": "# 报告正文"})`，运行到 `waiting_human`；断言 `[call.node_id for call in executor.calls] == ["collect", "collect", "write"]`，`[call.node_type for call in executor.calls] == ["prompt", "prompt", "role_step"]`；`node_runs["collect"]["attempts"] == 2`、`node_runs["collect"]["output_summary"] == "x" * 500`、`started_at` 与 `ended_at` 非空且 `ended_at >= started_at`；`write` 那次调用的 `request.agent_id == reviewer_member`、`instruction == "撰写"`、`output_contract == "markdown"`、`input_texts == (("collect", "x" * 600),)`；`node_runs["write"]["output_summary"] == "# 报告正文"`。
  - AC-6.2：`运行器测试文件` 的 `test_avatar_step_executor_maps_member_and_avatar_to_messages`：`AvatarStepExecutor(registry, avatar_registry=<含 get_avatar 方法的假对象，对 "av-reviewer" 返回 default_provider 为 "p1"、default_model 为 "m1" 的对象>, llm_resolver=<记录入参并返回含 invoke 方法的假对象的函数>)`；对 `write` 节点的请求（`input_texts` 为 `(("collect", "资料"),)`）执行后断言解析器收到的入参是 `provider_name="p1"`、`model="m1"`，`invoke` 收到的消息等于 `[{"role": "system", "content": "你是评审"}, {"role": "user", "content": "指令：\n撰写\n\n输入：\n[collect]\n资料\n\n输出要求：\nmarkdown"}]`，返回值等于假对象的 `invoke` 返回的 `"模型输出"`；对 `prompt` 节点的请求（`instruction` 为 `"做点事"`、`input_texts` 为空、`output_contract` 为空）断言解析器收到 `provider_name=None`、`model=None`，消息等于 `[{"role": "system", "content": STEP_SYSTEM_PROMPT}, {"role": "user", "content": "指令：\n做点事"}]`；`agent_id` 为 `"ghost"` 的请求抛 `NodeExecutionError` 且 `code == "flow_agent_member_not_found"`；成员的 `avatar_id` 在假对象里查不到时解析器收到 `provider_name=None`、`model=None`。
  - AC-6.3：`运行器测试文件` 的 `test_executor_error_fails_the_node_and_the_run`：保存流程 F，`executor = FailingExecutor("slow", RuntimeError("boom"))`（`FailingExecutor(node_id, error)` 的 `execute` 对指定节点抛出给定的异常，其它节点返回 `"<节点 id> done"`）；运行到 `failed` 后断言 `status == "failed"`、`error == {"code": "flow_node_failed", "message": "节点 slow 执行失败：boom", "node_id": "slow"}`、`node_runs["slow"]["status"] == "failed"`、`current_node_id == "slow"`、`"end" not in node_runs`。

- **FR-7**：WHEN 运行到 `human_confirm` 节点，THEN 运行必须停在 `waiting_human`，没有任何配置可以让它跳过；没有人决策时运行不前进，`current_node_id` 保持在人工确认节点；操作者批准后运行沿默认出边继续。
  - AC-7.1：`运行器测试文件` 的 `test_gate_waits_until_decided_and_resumes_on_approve`：保存流程 B，`ScriptedExecutor()`，运行到 `waiting_human`；断言 `current_node_id == "gate"`、`node_runs["gate"]["status"] == "running"`、`"save" not in node_runs`、`runner.active_count() == 0`（等待期间没有执行线程）；`time.sleep(0.5)` 后重新读取，状态仍是 `waiting_human`、`node_runs` 里仍然没有 `save`。随后 `run = runner.decide(run.run_id, approved=True, comment="", actor="mentor")`，断言返回的 `status == "running"`；`runner.wait_for_status(run.run_id, {"succeeded"})` 后断言 `node_runs["gate"]["status"] == "succeeded"`、`output_summary == "approved"`、`decision == {"approved": True, "comment": "", "actor": "mentor", "at": <非空字符串>}`、`attempts == 1`；`node_runs["save"]["status"] == "succeeded"`，执行器收到的 `save` 请求的 `input_texts == (("last", "draft done"),)`；`current_node_id is None`。
  - AC-7.2：`运行器测试文件` 的 `test_gate_cannot_be_skipped_by_any_config`：保存流程 C2（`allow_return` 为 `False`、`on_timeout` 为 `"fail"`），运行到 `waiting_human` 后 `time.sleep(0.5)`，断言状态仍是 `waiting_human`、`error is None`；再保存一个 `on_timeout` 为 `"return"` 并带退回边的流程（流程 B 把 `gate` 的 `config` 换成 `{"approver": "mentor", "on_timeout": "return"}`），同样在 `time.sleep(0.5)` 后仍是 `waiting_human`、`returns == []`。
  - AC-7.3：`接口测试文件` 的 `test_gate_decision_api_approve_continue_and_errors`：经接口保存流程 B 并换上 `ScriptedExecutor()`，启动运行并等到 `waiting_human`；`POST /api/flows/runs/<run_id>/decision` 请求体 `{"approved": True, "actor": "alice"}`（`alice` 既不是 `approver` 也不是团队创建者）→ 403 且 `detail == "mentor_permission_denied"`，运行仍是 `waiting_human`；请求体 `{"approved": "yes", "actor": "mentor"}` → 422 且 `detail == {"code": "invalid_flow_payload", "errors": ["approved must be a boolean"]}`；请求体 `{"approved": True, "bogus": 1, "actor": "mentor"}` → 422 且 `detail["code"] == "invalid_flow_payload"`；请求体 `{"approved": True, "comment": "可以", "actor": "mentor"}` → 200，`run["status"] == "running"`，轮询到 `succeeded` 后 `node_runs["gate"]["decision"] == {"approved": True, "comment": "可以", "actor": "mentor", "at": <非空字符串>}`；对已结束的运行再次决策 → 409 且 `detail == "flow_run_not_waiting"`；`POST /api/flows/runs/missing/decision` 请求体 `{"approved": True}` → 404 且 `detail == "flow_run_not_found"`；团队创建者（`actor` 为 `"local-owner"`）在另一个停在 `waiting_human` 的运行上决策 → 200。
  - AC-7.4：`接口测试文件` 的 `test_gate_waits_without_decision_via_api`：经接口保存流程 B 并启动，等到 `waiting_human` 后 `time.sleep(0.5)`，再读一次断言状态仍是 `waiting_human`、`node_runs` 里没有 `save`、`artifact_refs == []`。

- **FR-8**：WHEN 操作者拒绝一个人工确认节点，THEN 有 `branch: "return"` 的边时沿退回边回到目标节点、追加一条 `reason` 为 `"rejected"` 的退回记录并继续运行，只有退回路径上的节点被重新执行；没有退回边时追加一条 `to_node_id` 为 `None` 的退回记录并以 `returned` 结束。决策只接受 `approved` 与可选 `comment`；操作者必须是该节点的 `approver` 或团队创建者，否则 403 `mentor_permission_denied`；重复决策或对非挂起运行决策 → 409 `flow_run_not_waiting`；运行不存在 → 404 `flow_run_not_found`。
  - AC-8.1：`运行器测试文件` 的 `test_reject_with_return_edge_goes_back_to_target_only`：保存流程 A，`ScriptedExecutor({"collect": "draft ready", "write": lambda n: f"报告 v{n}"})`，运行到 `waiting_human`；`runner.decide(run.run_id, approved=False, comment="补证据", actor="mentor")` 后 `runner.wait_for_status(run.run_id, {"waiting_human"})`（第二次停在 `gate`）；断言 `returns[-1] == {"from_node_id": "gate", "to_node_id": "write", "reason": "rejected", "comment": "补证据", "at": <非空字符串>}`，`node_runs["gate"]["status"] == "rejected"`、`decision["approved"] is False`、`attempts == 1`，`node_runs["write"]["attempts"] == 2`、`output_summary == "报告 v2"`，`node_runs["collect"]["attempts"] == 1`、`node_runs["check"]["attempts"] == 1`（已通过的其它分支不重跑）；再批准一次并等到 `succeeded`，断言产物文件内容为 `"报告 v2"`、`artifact_refs` 长度为 1。
  - AC-8.2：`运行器测试文件` 的 `test_reject_without_return_edge_ends_returned`：保存流程 C，运行到 `waiting_human`；`run = runner.decide(run.run_id, approved=False, comment="不要了", actor="mentor")`；断言 `run.status == "returned"`、`current_node_id is None`、`error is None`、`returns == [{"from_node_id": "gate", "to_node_id": None, "reason": "rejected", "comment": "不要了", "at": <非空字符串>}]`、`node_runs["gate"]["status"] == "rejected"`、`node_runs["gate"]["output_summary"] == "rejected"`；`runner.active_count() == 0`。
  - AC-8.3：`运行器测试文件` 的 `test_decision_requires_approver_or_creator_and_waiting_status`：保存两份流程 C（名字分别为 `"c1"`、`"c2"`）并各启动一次，都等到 `waiting_human`；对第一个运行 `runner.decide(run_id, approved=True, comment="", actor="alice")` 抛 `FlowPermissionDeniedError`，重新读取状态仍是 `waiting_human`、`node_runs["gate"]["decision"] is None`；`runner.decide(run_id, approved=True, comment="", actor="local-owner")`（团队创建者不是 `approver`）被接受并最终 `succeeded`；对已结束的它再决策抛 `FlowRunNotWaitingError` 且 `code == "flow_run_not_waiting"`；对第二个运行先批准一次后再决策一次，第二次抛 `FlowRunNotWaitingError`；`runner.decide("missing", approved=True, comment="", actor="mentor")` 抛 `FlowNotFoundError` 且 `code == "flow_run_not_found"`。
  - AC-8.4：`接口测试文件` 的 `test_reject_via_api_returns_or_goes_back`：经接口保存流程 C，启动并等到 `waiting_human`，`POST /api/flows/runs/<run_id>/decision` 请求体 `{"approved": False, "comment": "不要了", "actor": "mentor"}` → 200 且 `run["status"] == "returned"`、`run["returns"][0]["to_node_id"] is None`、`run["returns"][0]["reason"] == "rejected"`；再经接口保存流程 A（执行器输出同 AC-8.1），拒绝后读到 `running`，轮询到下一次 `waiting_human` 时 `run["returns"][-1]["to_node_id"] == "write"`、`run["node_runs"]["write"]["attempts"] == 2`、`run["node_runs"]["collect"]["attempts"] == 1`。

- **FR-9**：WHEN 执行 `condition` 节点，THEN 判定为真时沿 `branch: "true"` 的边继续且不记录退回；判定为假时追加一条 `{from_node_id: 条件节点, to_node_id: false_target, reason: "condition_false"}` 并沿 `branch: "false"` 的边继续，其它节点的状态与尝试次数不变；被引用的输出取不到时运行以 `flow_predicate_reference_unresolved` 失败。
  - AC-9.1：`运行器测试文件` 的 `test_condition_true_follows_true_edge_without_return_record`：保存流程 A，`ScriptedExecutor({"collect": "draft ready"})`，运行到 `waiting_human`；断言 `node_runs["check"]["output_summary"] == "true"`、`returns == []`、`node_runs["collect"]["attempts"] == 1`。
  - AC-9.2：`运行器测试文件` 的 `test_condition_false_records_return_and_continues`：保存流程 A，`ScriptedExecutor({"collect": lambda n: "draft v1" if n == 1 else "draft ready"})`，运行到 `waiting_human`；断言 `returns == [{"from_node_id": "check", "to_node_id": "collect", "reason": "condition_false", "comment": "", "at": <非空字符串>}]`，`node_runs["check"]["output_summary"] == "true"`（第二次判定的结果），`node_runs["collect"]["attempts"] == 2`，`node_runs["check"]["attempts"] == 2`。
  - AC-9.3：`运行器测试文件` 的 `test_condition_false_does_not_rerun_other_passed_branches`：保存流程 D，`ScriptedExecutor({"a": "go-left please", "left": "draft without marker", "right": "fixed ok"})`，运行到 `succeeded`；断言 `returns == [{"from_node_id": "q2", "to_node_id": "right", "reason": "condition_false", "comment": "", "at": <非空字符串>}]`，`node_runs` 的 `attempts` 为 `{"a": 1, "q1": 1, "left": 1, "right": 1, "q2": 2, "out": 1}`，`node_runs["left"]["status"] == "succeeded"`，`node_runs["out"]["status"] == "succeeded"`。
  - AC-9.4：`运行器测试文件` 的 `test_condition_with_unresolvable_reference_fails_the_run`：保存流程 G（`check_team_flow` 接受它，因为 `z` 是已声明的 `prompt` 节点），`ScriptedExecutor()`，运行到 `failed`；断言 `error == {"code": "flow_predicate_reference_unresolved", "message": "predicate 引用的输出不存在：z.output", "node_id": "c"}`、`node_runs["c"]["status"] == "failed"`、`current_node_id == "c"`、`"z" not in node_runs`。

- **FR-10**：WHEN 执行 `artifact_out` 节点，THEN 把 `source_node` 的最新输出按 5.5 的规则展开模板、写成文件并登记进团队产物空间，`artifact_refs` 追加一条 `{artifact_id, node_id, path, title}`；展开后的路径不满足相对路径规则、`source_node` 还没有输出、写文件失败时运行以对应的失败码结束。
  - AC-10.1：`运行器测试文件` 的 `test_artifact_out_registers_source_output_and_backfills_artifact_refs`：保存流程 A，`ScriptedExecutor({"collect": "draft ready", "write": "# 报告正文"})`，运行到 `waiting_human` 后批准一次并等到 `succeeded`；断言 `artifact_refs == [{"artifact_id": <索引里唯一记录的 artifact_id>, "node_id": "save", "path": f"reports/{run.run_id}.md", "title": "报告"}]`，`node_runs["save"]["output_summary"] == artifact_refs[0]["artifact_id"]`，文件 `<root>/<team_id>/artifacts/reports/<run_id>.md` 的内容为 `"# 报告正文"`，`index.json` 里该记录的 `source_run == run.run_id`、`source_member == reviewer_member`、`mime == "text/markdown"`、`title == "报告"`。
  - AC-10.2：`运行器测试文件` 的 `test_artifact_out_rejects_path_escaping_artifacts_dir`：保存流程 H，把 `path_template` 改成 `"out/{{run_id}}.md"`，并用 `monkeypatch.setattr("agenticx.flow.runner.expand_template", lambda value, values: "../escape.md")` 让展开结果逃出产物目录，`ScriptedExecutor()`，运行到 `failed`；断言 `error == {"code": "flow_artifact_path_invalid", "message": <以「非法的产物路径」开头的字符串>, "node_id": "save"}`，`<root>/<team_id>/artifacts/escape.md` 与 `<root>/<team_id>/escape.md` 都不存在，`artifact_refs == []`。
  - AC-10.3：`运行器测试文件` 的 `test_artifact_out_with_missing_source_output_fails_the_run`：保存流程 H（不替换 `expand_template`），`ScriptedExecutor()`，运行到 `failed`；断言 `error["code"] == "flow_artifact_source_missing"`、`error["node_id"] == "save"`、`error["message"] == "节点 save 的 source_node 还没有输出：late"`。

- **FR-11**：WHEN 取消一个 `running` 或 `waiting_human` 的运行，THEN 状态变为 `cancelled`，`current_node_id` 保持在取消时所在的节点，正在执行的节点结果被丢弃，后续节点不再执行；取消已结束的运行抛 `FlowRunNotActiveError`。
  - AC-11.1：`运行器测试文件` 的 `test_cancel_running_run_discards_late_result`：保存流程 F，`executor = BlockingExecutor(gate_event)`，启动后等到 `node_runs["slow"]["status"] == "running"`；`run = runner.cancel(run.run_id)`，断言 `run.status == "cancelled"`、`current_node_id == "slow"`、`node_runs["slow"]["status"] == "cancelled"`、`error is None`；`gate_event.set()` 后 `time.sleep(0.5)`，重新读取断言状态仍是 `cancelled`、`"end" not in node_runs`、`runner.active_count() == 0`。
  - AC-11.2：`运行器测试文件` 的 `test_cancel_waiting_run_and_reject_cancel_on_terminal_run`：保存流程 B，运行到 `waiting_human` 后 `runner.cancel(run.run_id)`，断言状态为 `cancelled`、`current_node_id == "gate"`；此后 `runner.decide(...)` 抛 `FlowRunNotWaitingError`，`runner.cancel` 再抛 `FlowRunNotActiveError` 且 `code == "flow_run_not_active"`；另保存流程 F 跑到 `succeeded` 后 `runner.cancel` 抛 `FlowRunNotActiveError`。
  - AC-11.3：`接口测试文件` 的 `test_cancel_api`：经接口保存流程 B 并启动，等到 `waiting_human`；`POST /api/flows/runs/<run_id>/cancel` 请求体 `{"actor": "alice"}`（既不是团队创建者也不是运行创建者）→ 403 且 `detail == "mentor_permission_denied"`；请求体 `{}` → 200 且 `run["status"] == "cancelled"`、`run["current_node_id"] == "gate"`；再取消一次 → 409 且 `detail == "flow_run_not_active"`；`POST /api/flows/runs/missing/cancel` 请求体 `{}` → 404 且 `detail == "flow_run_not_found"`。

- **FR-12**：WHEN 单个节点执行超过 600 秒，THEN 运行以 `failed` 结束，`error.code` 为 `flow_node_timeout`；WHEN 同一节点在一次运行里的进入次数达到 5 次后再次进入，THEN 运行以 `failed` 结束，`error.code` 为 `flow_node_attempts_exceeded`。
  - AC-12.1：`运行器测试文件` 的 `test_node_timeout_fails_the_run`：`runner = FlowRunner(store, BlockingExecutor(gate_event), artifacts, node_timeout_seconds=0.3)`，保存流程 F 并启动，`runner.wait_for_status(run.run_id, {"failed"})`；断言 `error == {"code": "flow_node_timeout", "message": "节点 slow 执行超时（>0s）", "node_id": "slow"}`、`node_runs["slow"]["status"] == "failed"`、`current_node_id == "slow"`；随后 `gate_event.set()` 并 `time.sleep(0.5)`，状态仍是 `failed`。
  - AC-12.2：`运行器测试文件` 的 `test_node_attempts_exhaustion_fails_the_run`：保存流程 E，`ScriptedExecutor({"a": "x"})`，运行到 `failed`；断言 `error == {"code": "flow_node_attempts_exceeded", "message": "节点 a 的尝试次数超过上限 5", "node_id": "a"}`、`node_runs["a"]["attempts"] == 5`、`node_runs["c"]["attempts"] == 5`、`len(returns) == 5`、`current_node_id == "a"`、`"b" not in node_runs`。

- **FR-13**：WHEN Studio 进程启动并注册 flow 路由，THEN 磁盘上处于 `running` 或 `waiting_human` 的旧运行被一次性标记为 `failed`，`error.code` 为 `flow_run_interrupted`；已结束的运行不变；读不出来的运行文件被跳过且不影响启动。
  - AC-13.1：`运行器测试文件` 的 `test_recover_marks_interrupted_runs_failed`：保存流程 A；`r1 = store.create_run(team.id, flow.flow_id)`（不启动，保持 `running`）；`r2 = store.create_run(...)` 后把 `r2.status` 改成 `"waiting_human"` 再 `store.save_run(r2)`；`r3` 同样创建后改成 `"succeeded"` 并保存；在 `<root>/<team_id>/flow_runs/` 下写入内容为 `"{"` 的 `bad.json`；新建 `FlowRunner(store, ScriptedExecutor(), artifacts)` 并调用 `recover_interrupted_runs()`，断言返回 `2`，`r1` 与 `r2` 的 `status == "failed"`、`error == {"code": "flow_run_interrupted", "message": "进程中断，运行未完成", "node_id": "collect"}`，`r3` 的 `status == "succeeded"`，`bad.json` 的内容未被改动，调用过程不抛异常。
  - AC-13.2：`接口测试文件` 的 `test_restart_marks_old_runs_failed_on_route_registration`：在第一个应用的 `AGX_HOME` 下经接口保存流程 B 并启动，等到 `waiting_human`；再经 `app.state.flow_store.create_run(team_id, flow_id)` 写入一条不启动的 `running` 记录；在同一个 `AGX_HOME` 下 `app2 = create_studio_app()`，用 `TestClient(app2)` 请求 `GET /api/flows/runs/<run_id>`，断言两条记录的 `status == "failed"`、`error["code"] == "flow_run_interrupted"`；断言 `getattr(app.state, "flow_runner", None)` 与 `app2.state.flow_runner` 是两个不同的对象。

- **FR-14**：WHEN `AGX_TEAM_SPACE` 关闭，THEN `/api/flows*` 不注册（返回 404）且 `app.state` 上没有 `flow_runner`；WHEN 配置了 `AGX_DESKTOP_TOKEN`，THEN 所有 `/api/flows*` 接口在令牌缺失或不匹配时返回 401；接口的错误码、响应形状、路由注册顺序按 4.1 节执行。
  - AC-14.1：`接口测试文件` 的 `test_flow_crud_via_api`：`POST /api/teams` 建队并 `POST /api/teams/<team_id>/members` 创建 agent 成员；`POST /api/flows` 请求体 `{"team_id": "<team_id>", "name": "周报流程", "definition": <流程 A>}` → 200，`flow` 的键集合等于 4.1 节列出的 8 个键，`flow["definition"]["nodes"][0]["id"] == "collect"`；`GET /api/flows?team_id=<team_id>` → 200 且 `flows` 长度为 1；`GET /api/flows/<flow_id>?team_id=<team_id>` → 200；`PATCH /api/flows/<flow_id>` 请求体 `{"team_id": "<team_id>", "name": "新名字"}` → 200 且名字改变；`PATCH` 请求体 `{"team_id": "<team_id>", "actor": "alice", "name": "x"}` → 403 且 `detail == "mentor_permission_denied"`；`DELETE /api/flows/<flow_id>?team_id=<team_id>&actor=alice` → 403；`DELETE /api/flows/<flow_id>?team_id=<team_id>` → 200 且响应为 `{"ok": True}`；此后 `GET /api/flows/<flow_id>?team_id=<team_id>` → 404 且 `detail == "flow_not_found"`。
  - AC-14.2：`接口测试文件` 的 `test_flow_validation_errors_via_api`：`GET /api/flows?team_id=missing`、`GET /api/flows/abc?team_id=missing`、`DELETE /api/flows/abc?team_id=missing` 都 → 404 且 `detail == "team_not_found"`；`POST /api/flows` 的请求体分别为 `{"team_id": "<team_id>", "name": "x", "definition": {"version": "1.1.0", "nodes": [], "edges": []}}`（→ `detail["code"] == "invalid_flow_definition"`、`detail["errors"] == ["工作流节点数量须为 1 至 20 个，实际 0 个"]`）、`{"team_id": "<team_id>", "name": "x", "bogus": 1}`（→ `invalid_flow_payload`）、缺 `definition`（→ `invalid_flow_payload`）、流程 A 把 `predicate` 改成 `"ok"`（→ `invalid_flow_predicate`）、流程 A 把 `agent_id` 改成 `"ghost"`（→ `flow_agent_member_not_found`），响应码都是 422，且每次请求后 `GET /api/flows?team_id=<team_id>` 的 `flows` 数量不增加。
  - AC-14.3：`接口测试文件` 的 `test_flow_routes_require_switch_and_token`：`AGX_TEAM_SPACE` 依次为 `"0"`、`"false"`、`" FALSE "` 时 `create_studio_app()` 后 `GET /api/flows` 与 `POST /api/flows` 请求体 `{}` 都返回 404，`getattr(app.state, "flow_runner", None) is None`，`GET /api/teams` 返回 404，`GET /api/groups` 返回 200；清除开关并设置 `AGX_DESKTOP_TOKEN` 为 `"secret-token"` 后，`GET /api/flows?team_id=x` 与 `POST /api/flows/runs/abc/decision` 请求体 `{"approved": True}` 在不带令牌时都返回 401，带错误令牌返回 401，带 `X-AGX-Desktop-Token: secret-token` 时 `GET /api/flows?team_id=x` 返回 404 且 `detail == "team_not_found"`。
  - AC-14.4：`接口测试文件` 的 `test_run_lists_and_get_via_api`：经接口保存流程 F（执行器为 `ScriptedExecutor()`），连续启动两次并都等到 `succeeded`；`GET /api/flows/runs?team_id=<team_id>` → 200 且 `runs` 长度为 2、第一条的 `created_at` 大于等于第二条；`GET /api/flows/<flow_id>/runs?team_id=<team_id>` → 200 且 `runs` 长度为 2；`GET /api/flows/runs?team_id=missing` → 404 且 `detail == "team_not_found"`；`GET /api/flows/runs/missing` → 404 且 `detail == "flow_run_not_found"`；`GET /api/flows/runs/<run_id>` → 200 且响应为 `{"run": <与列表元素相等的对象>}`。
  - AC-14.5：`接口测试文件` 的 `test_routes_do_not_shadow_each_other`：`GET /api/flows/runs?team_id=<team_id>` 返回 200 且响应键为 `{"runs"}`（证明没有被 `/api/flows/{flow_id}` 抢先匹配）；`GET /api/flows/runs?team_id=missing` 返回 404 且 `detail == "team_not_found"`；`GET /api/flows/{flow_id}?team_id=missing` 返回 404 且 `detail == "team_not_found"`。

- **NFR-1**：全部测试不触达真实模型：状态机测试只注入 `ScriptedExecutor`、`BlockingExecutor`、`FailingExecutor`；适配器测试注入假的 `avatar_registry` 与 `llm_resolver`。任何测试都不得实例化未注入 `llm_resolver` 的 `AvatarStepExecutor` 去执行节点。
- **NFR-2**：零新增依赖，不新增环境变量；只用标准库、`yaml`、`fastapi`（都已在仓库里使用）。工作线程里的未预期异常只写日志，不向线程外抛出；每次节点状态变化先落盘再执行下一步，写入都用临时文件加 `os.replace`。
- **NFR-3**：产物路径在写入前必须通过 `validate_artifact_path`；所有 `/api/flows*` 路由第一句执行令牌校验；错误消息只包含节点 id、字段名与取值长度，不回显指令正文与 `predicate`。

## 7. 测试命令

以下命令都在仓库根目录执行，运行前不需要额外准备（测试用 `tmp_path` 隔离 `AGX_HOME`，仓库根目录的 `tests/conftest.py` 还会把 `HOME` 重定向到临时目录）。起草时的环境：Python 3.13、pytest、PyYAML 6.0.3、FastAPI 0.135.3；Node 26.8.1（只被 AC-1.12 使用，没有安装时该用例跳过）。

本次改动新增的测试（4 个文件）：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_flow_definition.py tests/test_flow_artifacts.py tests/test_flow_runner.py tests/test_flow_api.py -q --no-cov
```

受 `server.py` 注册改动影响的既有测试（回归）：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov
```

起草时在未改动的代码上运行过第二条命令：18 passed。

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_flow_definition.py tests/test_flow_artifacts.py tests/test_flow_runner.py tests/test_flow_api.py tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov`

实施第一步先新增 `tests/test_flow_definition.py` 与 `tests/test_flow_artifacts.py`（此时判定命令因 `agenticx/flow/definition.py`、`agenticx/flow/predicate.py`、`agenticx/team/artifacts.py` 还不存在而导入失败），属于预期的先失败；三个模块落地后再写运行器与接口两个测试文件。

## 8. 回滚方式

- 开关：`AGX_TEAM_SPACE=0` 时 `server.py` 不注册 `/api/flows*`（与 `/api/teams*` 一起关闭，返回 404），`register_flow_routes` 不被调用，中断恢复也不会执行。已经写在团队目录下的 `flows/`、`flow_runs/`、`artifacts/` 保留在磁盘上，不被读取，也不影响其它功能。
- 提交范围：本规划对应一个提交，用 `git revert` 回退，共 12 个文件——新增的 `agenticx/flow/definition.py`、`agenticx/flow/predicate.py`、`agenticx/flow/store.py`、`agenticx/flow/executor.py`、`agenticx/flow/runner.py`、`agenticx/team/artifacts.py`、`agenticx/studio/flow_routes.py` 与 4 个测试文件被删除；`agenticx/studio/server.py` 只回退 5.8 追加的那一次调用。
- 回滚后没有数据迁移：flow 是 YAML 文件、运行记录与产物索引是 JSON 文件，回滚后它们留在团队目录里；重新启用本规划后，保存过的 flow 会被新的校验器重新校验后才允许启动。
- 两份实现的漂移风险：`agenticx/flow/definition.py` 是 `workflow-definition.ts` 的人工移植，nat-05 之后的规则变更如果只改了 TypeScript 一侧，两份实现会对同一个定义给出不同的结论。发现漂移时的处理顺序：先停用（`AGX_TEAM_SPACE=0`），再回退引入漂移的那次提交（nat-05 侧的规则变更提交，或本规划的提交）；回退本规划提交后 Python 侧不再有任何 flow 校验与运行入口，云端执行器目前对 `"1.1.0"` 定义返回 `unavailable`，所以漂移不会造成错误执行。AC-1.12 在安装了 Node 的机器上逐项比对两份实现的结论，是发现漂移的第一道检查。
- `on_timeout` 不生效、默认执行器不带工具这两项取舍如果需要改变，只涉及 `agenticx/flow/runner.py` 的 `human_confirm` 分支与 `agenticx/flow/executor.py` 的 `AvatarStepExecutor.execute`，不改接口与数据形状。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
agenticx/flow/definition.py
agenticx/flow/predicate.py
agenticx/flow/store.py
agenticx/flow/executor.py
agenticx/flow/runner.py
agenticx/team/artifacts.py
agenticx/studio/flow_routes.py
agenticx/studio/server.py
tests/test_flow_definition.py
tests/test_flow_artifacts.py
tests/test_flow_runner.py
tests/test_flow_api.py
```

- 不得碰的文件或函数：
  - `agenticx/studio/server.py` 里除 5.8 那一处之外的任何代码，特别是 `_studio_lifespan`、`_check_token`、`create_studio_app` 的其它路由注册语句。
  - `agenticx/flow/__init__.py`、`agenticx/flow/base.py`、`agenticx/flow/decorators.py`、`agenticx/flow/execution_plan.py`、`agenticx/flow/execution_plan_manager.py`、`agenticx/flow/state.py`、`agenticx/flow/types.py`。
  - `agenticx/team/` 下的已有文件：`__init__.py`、`registry.py`、`assistant.py`、`avatar_sync.py`（只允许 import 其中的 `_atomic_write_text`、`_now_iso`、`_normalize_actor`、`_require_team`、`_SAFE_ID_RE`，不修改它们）。
  - `agenticx/studio/team_routes.py`（只允许 import 其中的 `_resolve_actor` 与 `_team_http_error`，不修改）。
  - `agenticx/runtime/team_manager.py`、`agenticx/runtime/agent_runtime.py`、`agenticx/runtime/confirm.py`、`agenticx/runtime/parked_approvals.py`、`agenticx/runtime/action_proposals/`、`agenticx/avatar/registry.py`、`agenticx/llms/provider_resolver.py`、`agenticx/llms/base.py`。
  - `tests/test_team_api.py`、`tests/test_team_assistant_api.py`、`tests/test_team_registry.py`、`tests/test_team_assistant.py`、`tests/test_team_avatar_sync.py`。
  - `desktop/` 与 `enterprise/` 下的全部文件；主规划文件 `.cursor/plans/2026-12-18-near-agent-team-master.plan.md` 与其它子规划。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 实施记录（实施时与起草稿的差异，行为与设计决定一致）

- 节点 id 正则以 `\Z` 结尾（见 5.1 第 4 条）；一致性比对测试（AC-1.12）实施时实际比对 136 条输入，并修正了一处移植遗漏（`input_refs` 引用的登记）。
- `create_flow` 按 AC-4.2 与 D6 校验操作者是团队创建者（5.3 第 3 条的文字遗漏，按 AC 实现）。
- 对已结束且没有当前节点的运行调用决策接口时，跳过 `approver` 校验直接返回 409。
- 执行线程结束时只摘除自己的登记，避免误删决策后新启动的线程。
- `FlowStore` 增加 `read_run(path)` 供中断恢复使用；写文件前先创建 `flows/`、`flow_runs/` 目录。
- 测试写法上的调整（断言内容不变）：AC-6.1 的第二次输出改为 `"ready" + "x" * 594`；AC-8.1 对 `decide` 的返回值断言 `rejected` 与尝试次数；AC-10.2 改用边为 `start->late`、`late->save` 的变体；等待后台线程用 join 而不是 `sleep`。
- 首版不覆盖：`on_timeout` 的三个取值都不生效（运行一直等到有人决策或被取消）；默认执行器的节点不带工具；真实模型联调。
- 评审修复（2026-12-18）：`index.json` 定为产物目录的保留文件名，任何来源都不能用它写正文，否则会覆盖产物索引；`human_confirm` 节点被退回重入并再次挂起时，清空该节点上一轮的 `decision`，避免第二次等待期间显示过期的拒绝记录。
- 已知限制：进程重启后的运行恢复逻辑只看磁盘，假定同一个数据目录同一时刻只有一个应用实例在使用；退回路径可能经默认边直达人工确认之后的节点，本版不做支配分析。
