# W2 模型适配分工与回填恢复（call_id 对齐、submit_result 五步校验、同轮改写与跨轮恢复）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-10-async-tools

**起草时核对过的仓库状态：** feat/async-tools-w1 @ 95c0c4a98（W1 三次提交均在），2026-12-10。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

异步工具的终态结果真正进入模型上下文：`call_id` 与模型侧 `tool_call_id` 对齐；同轮完成时改写占位消息，跨轮完成（或占位已被裁剪）时经恢复摘要注入；结果回填走冻结的五步校验，重复回填不重复入上下文。

## 2. 根因与证据

对应主规划差距：G-03（上下文丢失补偿缺失）、G-04（多模型适配分工缺失）。W1 已落地的分发拦截、真值层、状态机、hub 投递是本波的输入（提交 57305b56c、b2cf97e4c、95c0c4a98），不重写。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| W1 的拦截入口：`_maybe_start_async_dispatch` 自行生成 uuid 作 call_id，与模型侧 tool_call_id 脱钩；占位文本携带该 uuid | `agenticx/cli/agent_tools.py` 的 `_maybe_start_async_dispatch` 与 `_run_async_task` | 13361 / 13240 起 |
| runtime 在构造 dispatch 参数时已注入 `__tool_call_id` 与 `__agent_id`，分发层可直接取用对齐（W1 已在净化时读 `__tool_call_id`） | `agenticx/runtime/agent_runtime.py` 的 `dispatch_arguments = {**arguments, "__tool_call_id": tool_call_id, "__agent_id": agent_id}` | 3488 |
| 主循环工具轮次由 `_LiveRoundIterator` 驱动，每轮循环头是回填扫描的统一插入点（LLM 调用在循环体内 5716/6855/8418 多点，扫描只放循环头一处） | `agenticx/runtime/agent_runtime.py` 的 `for round_idx in _LiveRoundIterator(...)` | 4937 附近 |
| tool 消息以 `role: tool` + `tool_call_id` + `name` + `content` 构造并同时写入 `agent_messages` 与 `chat_history`（后者带 `tool_status`），回填改写须同步三处视图的一致性（`_summarize_tool_calls_for_history` 决定历史摘要形态） | `agenticx/runtime/agent_runtime.py` 的 tool 消息构造点与 `_summarize_tool_calls_for_history` | 7271 起 / 1802 |
| 本地框架内没有任何模型能力声明数据源（无 capabilities 清单），适配器选择只能走配置表 | 核对范围 `agenticx/` 全仓 `capabilities` 搜索，仅命中无关同名符号，无模型能力注册表 | 2026-12-10 核对 |
| W1 终态只经 hub sink 给前端展示，真值层快照无人读回模型；占位被裁剪后晚到结果无恢复路径，与主规划 C-06 的恢复分支要求对不上 | `agenticx/cli/agent_tools.py` 的 `_run_async_task` 收尾；`agenticx/runtime/async_tasks.py` 无回填入口 | 13240 起 / 全文件 |

## 3. In scope / Out of scope

### In scope

- `agenticx/runtime/async_tasks.py`：新增 `submit_result(...)` 五步校验服务函数、`list_unconsumed_terminal(session_id)`、记录新增 `consumed_at`/`agent_id` 两字段的写入支持（已落入主规划 C-02 变更记录）。
- `agenticx/cli/agent_tools.py`：call_id 对齐 `__tool_call_id`；适配器选择与占位形态（直通/模拟两种文本）；`_run_async_task` 收尾改调 `submit_result`；模拟路径占位改写标记的生成。
- `agenticx/runtime/agent_runtime.py`：`_run_turn_inner` 循环头新增 `_collect_async_results` 扫描（同轮改写 + 跨轮恢复两分支）；这是 W1「主循环零改动」冻结的计划内解冻点，在此显式声明。
- 新增测试 `tests/test_async_tools_w2.py`，含真实 `AgentRuntime` 驱动的同轮回填与跨轮恢复用例。

### Out of scope

- 不实现 provider 层原生协议直通（Anthropic `tool_result status: running` 原样发给模型 API、OpenAI `async: true` 字段透传）：那属于 `agenticx/llms/` 各 provider 的改造，W2 只冻结框架内适配器接口与占位形态，原生直通的实现排后续子规划逐个 provider 补。子规划第 4 节如实标注此边界，不冒充已直通。
- 不做水位三档投影（C-06 属 W3/S-03）、不做超时扫描与 GC（C-07 属 W3/S-04）、不做 MCP long-running 对齐（W4）。
- 不改 `agent_tools.py` 的拒绝链与确认门语义；回填文本不进入输出管道二次处理（快照落盘前已在 W1 净化）。
- 不新增第三方依赖；配置仍走 `~/.agenticx/config.yaml`。

## 4. 契约引用

实现主规划：C-04（适配器双路径，W2 只落框架内形态层）、C-05（回填五步校验与两分支，本波核心）、C-02 的 `consumed_at`/`agent_id` 两新字段（主规划第 10 节已记变更）。字段、状态名、错误码原样照抄主规划第 5 节。

W2 冻结细节（主规划未写、本子规划补全并受主规划约束）：

- call_id 来源优先级冻结：`arguments["__tool_call_id"]` 非空时用它，否则 uuid4 hex。理由：回填按 `tool_call_id` 在 messages 中定位占位行，对齐后定位键与模型侧一致。
- 适配器选择冻结为配置表驱动：`async_tools.native_models`（字符串列表，模型名精确匹配，缺省空列表即全部模拟）。配置文件此节缺失时等同空列表。模型名来源为已解析的模型标识（分发层从 runtime_tool_context 或 session 已有字段取，实施时核对确切字段，候选锚点见第 5 节改动 5.2；取不到时一律走模拟路径）。
- 两种占位文本冻结：
  - 直通形态（模型在 native 表内）：`[async_tool_running call_id=<id> tool=<name> status=running]`（与 W1 一致，W2 不改格式）
  - 模拟形态（表外模型）：`[async-tool-running id=<id> tool=<name> status=running; awaiting final result]`
  两种形态的共同点是前缀可被回填扫描用正则识别（`^\[async[-_]tool[-_]running `）。
- 回填完成的占位改写形态冻结：succeeded 时 content 改写为快照文本原文（W1 已净化）；failed/cancelled 时 content 改写为 `ERROR: <error_message>` 或 `CANCELLED: <error_message>`（与既有 tool 错误文本惯例一致）。
- 恢复注入形态冻结：新增一条消息 `{"role": "tool", "tool_call_id": <call_id>, "name": <tool_name>, "content": "[async_tool_recovered call_id=<id> tool=<name>]\n<工具名> 已在后台完成。参数摘要：<入参 JSON 前 300 字>\n结果：<快照或错误文本前 2000 字>"}`，同时写入 `agent_messages` 与 `chat_history`（后者 `tool_status` 按终态：succeeded→done、failed→error、cancelled→error）。
- `submit_result` 五步校验的错误码与 HTTP 语义按主规划 C-05 原样：`async_call_not_found`、`async_call_session_mismatch`、`async_call_conflict`（409）、`async_call_already_final`；框架内调用以异常或返回值承载，不经 HTTP。
- 真值层 `consumed_at` 仅在结果成功进入 messages（改写或恢复注入完成）后写入，由扫描方调用 `mark_consumed(call_id)` 设置；重复扫描靠它防重复注入。

## 5. 改动清单

### 5.1 `agenticx/runtime/async_tasks.py`：submit_result 五步校验与消费标记

- 位置：新增模块级函数 `submit_result(store, *, call_id, session_id, result_snapshot=None, error_code=None, error_message=None, version=None)`，及 `AsyncTaskStore.list_unconsumed_terminal(session_id)`、`mark_consumed(call_id)`、`set_agent_id` 写入支持（create 已有 caller_context，agent_id 走新参数）。
- 改之前：无回填入口；`_run_async_task` 收尾直接调 `save_result`/`transition`。
- 改之后：
  - `submit_result` 五步：①查记录，不存在抛带 `code="async_call_not_found"` 的异常（复用 `AsyncTaskNotFoundError`）；②记录 `session_id` 与入参不一致，抛 `code="async_call_session_mismatch"`（新建 `AsyncTaskSessionMismatchError`）；③记录已终态：`result_snapshot` 与既有快照一致则幂等返回既有记录（不重复写）、不一致抛 `code="async_call_conflict"`（`AsyncTaskConflictError`，HTTP 409 语义）；④终态与入参 `version` 小于记录 `version` 抛 `async_call_conflict`；⑤迁移：succeeded→`save_result`，有 error_code→`transition(failed, ...)`，cancelled 语义→`transition(cancelled, ...)`。异常类沿用 W1 已有两类并新增两类，code 与主规划冻结值一致。
  - `list_unconsumed_terminal(session_id)`：读该会话文件，返回终态（succeeded/failed/cancelled/timed_out）且 `consumed_at` 为空的记录列表（W2 的 timed_out 暂不产生，由 W3 扫描器写入，扫描时自然兼容）。
  - `mark_consumed(call_id)`：锁内设 `consumed_at=now`、`version` 不变（消费标记非迁移，不触发状态机与版本递增——在代码里显式注记该例外）。
  - `create` 新增可选参数 `agent_id`，写入记录新字段；W1 旧记录缺该字段时读出为 `None`，回填文本 agent 归属缺省 `meta`。

### 5.2 `agenticx/cli/agent_tools.py`：call_id 对齐与适配器占位形态

- 位置：`_maybe_start_async_dispatch`（13361 起）与 `_run_async_task`（13240 起），锚点为既有的 `call_id = uuid.uuid4().hex` 一行与 `store.create(...)` 调用。
- 改之前：call_id 无条件 uuid；占位文本固定一种格式；收尾直调 `save_result`/`_finalize_async_task`。
- 改之后：
  - call_id：`call_id = str(arguments.get("__tool_call_id") or "") if isinstance(arguments, dict) else ""`，为空才 `uuid.uuid4().hex`。
  - 适配器选择：新增 `_is_native_async_model()` 读 `async_tools.native_models` 配置（仿 `_resolve_async_tools_enabled` 读 config.yaml 的同节文件）并与当前模型名精确匹配；模型名取不到时返回 False。当前模型名的确切来源实施时在 `runtime_tool_context` 与 session 字段中核对（候选：`runtime_tool_context` 的 model 属性、`session` 的 model 字段；核对顺序按此序，取到第一个非空即用）。
  - 占位文本按第 4 节两种冻结形态生成（直通用 W1 原格式，模拟用新格式），其余启动逻辑（建记录、transition running、started 事件、强引用回收）逐字保留。
  - 收尾：成功臂改调 `submit_result(...)`（含 session_id 校验与快照净化后值）；ERROR:/CANCELLED: 分类的 error 文本在 submit 前同样经 `_sanitize_async_result` 净化（堵审查指出的「error_message 明文落盘」残留）；`_finalize_async_task` 保留为 submit 失败时的兜底，error_code 改走 submit 的分类码。
  - started 事件 payload 的 `agent_id` 改取记录的 `agent_id` 字段（create 时传入 `__agent_id`）。

### 5.3 `agenticx/runtime/agent_runtime.py`：_collect_async_results 轮首扫描

- 位置：`_run_turn_inner` 的 `for round_idx in _LiveRoundIterator(...)` 循环体开头（4937 附近第一行），新增模块级函数 `_collect_async_results(self, window)` 或方法（实施时按该类既有 helper 风格选方法），在循环头调用一次。
- 改之前：每轮直接组装 messages 调 LLM；异步终态无人回填（W1 限制）。
- 改之后（伪代码）：
  ```python
  for round_idx in _LiveRoundIterator(...):
      _collect_async_results(session_id, messages, agent_messages, chat_history)  # 开关关时整段 no-op
      ...原循环体逐字保留...
  ```
  - `_collect_async_results` 流程：①开关关闭直接返回（复用 `_resolve_async_tools_enabled`）；②`store.list_unconsumed_terminal(session_id)` 取终态未消费；③逐条：先在 `messages` 与 `session.agent_messages` 中找 `tool_call_id == call_id` 且 content 以占位前缀开头的行——找到则按第 4 节形态改写 content（两处视图同步改写，`chat_history` 对应行同步更新 `tool_status`）；找不到则按恢复形态构造新消息追加三处；④全部成功后 `mark_consumed(call_id)` 并写审计行（trigger=`refill`）。
  - 同轮与跨轮统一走同一函数：同轮时占位行还在 messages 里走改写分支；跨轮/被裁时走恢复分支。轮首扫描天然覆盖两种时序。
  - 扫描异常（真值层损坏等）不得中断主循环：整段 try 包裹，失败记 warning 后继续原轮次（真值层有损坏隔离备份机制，扫描到空列表是安全降级）。
  - `agent_messages`/`chat_history` 三视图定位口径：以 `tool_call_id` 字段为键逐行匹配（与既有 tool 消息构造一致），找不到的视图不强行插入（仅 `messages` 找不到才走恢复追加，恢复时三视图都写）。

### 5.3 实施注记（2026-12-10，审查实测后修正恢复形态）

- 恢复注入形态由 tool 行改为 user 包装：`<async_tool_recovered call_id=<id> tool=<name>>...\n</async_tool_recovered>`（rounds_extended 同惯例）。原因：孤儿 tool 行在 LLM 调用前的 `_sanitize_context_messages` 被整体丢弃（其 docstring 明文只保留被 assistant tool_calls 声明的 tool 行），tool 形态的恢复行模型永远看不到（审查高-1 实测）。三视图（messages/agent_messages/chat_history）统一存 user 形态。
- 恢复判定只看 messages 是否命中占位行（子代理审查高-3）：命中任一会话视图只做同步改写，不构成送达，不得因此抑制恢复与 mark_consumed。
- mark_consumed 前先查三视图是否已有同 call_id 的恢复行（中-3 幂等守卫）；单条记录 refill 失败按条隔离，不挡其余记录与主循环。
- call_id 对齐引入的撞名问题（审查高-2）：真值层查找支持 session 限定优先（submit_result 首查入参会话文件、transition 增 session_id 定位参数）；分发层 create/transition 冲突时回退 uuid 键并记 warning，异常不逃出分发层。

### 5.4 不改动确认

- `agenticx/studio/session_manager.py`、`agenticx/studio/session_event_log.py`、`agenticx/studio/server.py`：零改动（W1 的 hub 注册与 committed 接入已够用）。
- `agenticx/runtime/events.py`：零改动。
- `agenticx/llms/` 全部 provider：零改动（原生直通按第 3 节边界不在本波）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 分发参数带非空 `__tool_call_id`，THEN 真值层 `call_id` 等于它；缺失时 uuid 兜底。占位文本携带的 call_id 与之相同。
  - AC-1.1：`tests/test_async_tools_w2.py::test_call_id_aligns_with_tool_call_id`，构造带 `__tool_call_id=toolu_1` 的 dispatch，断言占位文本含 `call_id=toolu_1` 且 `store.get("toolu_1")` 非空。
- **FR-2**：WHEN `submit_result` 被调用，THEN 按 C-05 五步顺序校验：不存在→`async_call_not_found`；会话不一致→`async_call_session_mismatch`；已终态且快照不同→`async_call_conflict`；已终态快照相同→幂等返回不重复写；合法终态→按分类落 succeeded/failed/cancelled。
  - AC-2.1：`tests/test_async_tools_w2.py::test_submit_result_five_step_checks`，逐分支构造并断言异常码与记录状态；幂等重复 submit 两次断言 version 只增一次、快照不变。
- **FR-3**：WHEN 工具在当前轮内完成且占位行仍在 messages 中，THEN 下一轮循环头扫描把占位 content 改写为最终结果（succeeded 原文 / failed 的 `ERROR:` 文本），`chat_history` 对应行同步，`consumed_at` 落盘。
  - AC-3.1：`tests/test_async_tools_w2.py::test_same_turn_refill_rewrites_placeholder`，真实 `AgentRuntime` + 假慢工具（同轮完成），断言第二轮 LLM 收到的 messages 中该 tool_call_id 行 content 为最终结果、占位前缀消失、`consumed_at` 非空。
- **FR-4**：WHEN 工具在轮次结束后完成，或占位行已被裁剪，THEN 下一轮 run_turn 的扫描走恢复分支：注入第 4 节冻结形态的恢复消息（三视图齐写），且只注入一次。
  - AC-4.1：`tests/test_async_tools_w2.py::test_cross_turn_recovery_injects_once`，第一轮工具未完成即结束轮次，第二轮启动前手工完成工具并删占位行，断言恢复消息出现且再次 run_turn 不重复注入（consumed 标记生效）。
- **FR-5**：WHEN 模型名精确命中 `async_tools.native_models`，THEN 占位走直通形态文本；未命中或配置缺失，THEN 走模拟形态文本。
  - AC-5.1：`tests/test_async_tools_w2.py::test_adapter_placeholder_shape`，两组配置各断言占位文本前缀形态、其余分发行为一致（任务照常建、终态照常落）。
- **FR-6**：WHEN `async_tools.enabled=false`，THEN 扫描整段 no-op、所有工具走 W1 同步路径，行为与 W1 后逐字一致。
  - AC-6.1：`tests/test_async_tools_w2.py::test_disabled_refill_noop`，开关关时跑一轮工具调用，断言无恢复消息注入、现有测试套件（`tests/test_agent_runtime.py`）零新增失败。
- **NFR-1（零回归）**：`tests/test_agent_runtime.py` 失败数与 W1 基线相同（2 个既有失败不新增）；冷启动冒烟三路由 200（本波改 `agent_runtime.py` 循环头，按 AGENTS.md 红线重跑）。
  - AC-N1.1：两条测试命令输出与冒烟结果如上记录在案。

## 7. 测试命令

在仓库根目录执行（假慢工具自带，不依赖外部服务；LLM 用测试内 fake）：

```bash
python3.12 -m pytest -o addopts='' tests/test_async_tools_w2.py tests/test_async_tools_w1.py -q
python3.12 -m pytest -o addopts='' tests/test_agent_runtime.py -q
```

期望：W2+W1 全绿；基线文件仍为 43 passed / 2 failed（与 main 一致）。冒烟（改主循环后必跑）：起 `agx serve` 冷启动，进程起来后读刷新的 `~/.agenticx/serve.token`，带 `x-agx-desktop-token` 头请求 `/api/session`、`/api/avatars`、`/api/sessions` 三路由期望均 200。

## 8. 回滚方式

- 配置开关 `async_tools.enabled=false`（W1 已有）：扫描与拦截整体失效，全部回同步路径，真值层文件留作排障数据。
- 代码回退：本子规划形成两个功能点提交（真值层回填能力 / 主循环扫描与适配形态），可按提交号独立回退；回退扫描提交后回填能力闲置但无害。

## 9. 越界边界（no-scope-creep）

- 不得修改 `agenticx/llms/` 任何 provider 文件（原生协议直通不在本波）。
- 不得修改 `agenticx/studio/session_manager.py`、`session_event_log.py`、`server.py`、`desktop/` 任何文件。
- 不得给任何生产工具添加 `_async` 标记（W2 只验证机制，标记仍留待后续逐个核对耗时证据）。
- 不得实现水位投影、超时扫描、GC、MCP 对齐（分属 W3/W4 子规划）。
- `_collect_async_results` 的 try 边界不得扩大：扫描失败只准降级为整轮跳过，禁止顺手改 `_run_turn_inner` 既有逻辑。
- 清单以外的改动一律先问用户。
