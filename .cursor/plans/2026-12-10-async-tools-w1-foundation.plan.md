# W1 基础异步调度闭环（标记、任务真值层、非阻塞执行）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-10-async-tools

**起草时核对过的仓库状态：** main @ fd137d157，2026-12-10。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

带 `long_running` 标记的慢工具改为非阻塞执行：分发层先返回一条含 `call_id` 的 running 占位结果让主循环继续，真值层独立记录任务状态，后台跑完把结果存回真值层；全局开关关闭时行为与改造前逐字一致。

## 2. 根因与证据

对应主规划差距：G-01（统一异步状态协议缺失）、G-02（独立任务真值层缺失）、G-06（部分：进度事件与基础审计）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 工具声明是 dict 数组，条目顶层 `type=function`、嵌套 `function.name/description/parameters`，无任何异步标记位 | `agenticx/cli/agent_tools.py` 的 `STUDIO_TOOLS` | 812 |
| 工具执行的统一分发口，签名 `(name, arguments, session, *, confirm_gate, event_callback, ...)`，返回 `str`；开头已有权限拒绝与预算拒绝的拦截先例 | `agenticx/cli/agent_tools.py` 的 `_dispatch_tool_async_unredacted` | 13215 |
| 工具结果以 `role: tool` 消息进主循环历史，主循环在 7271 行起的一组点位构造 tool 消息 | `agenticx/runtime/agent_runtime.py`（`run_turn` 4222、`_run_turn_inner` 4360，tool 消息构造 7271 起） | 4222 / 4360 / 7271 |
| 事件类型有现成枚举，`TOOL_CALL`/`TOOL_PROGRESS`/`TOOL_RESULT` 已存在，SSE 载荷由 `normalize_tool_sse_payload` 规范化并保证 `tool_call_id`/`id` 双字段 | `agenticx/runtime/events.py` 的 `EventType` 与 `normalize_tool_sse_payload` | 29（枚举）、17（规范化函数） |
| Studio 侧把 midturn item 转 SSE 有现成桥函数，新增事件类型只需加透传分支 | `agenticx/studio/server.py` 的 `_midturn_item_to_sse` | 432 |
| runtime 数值参数有现成配置解析惯例：函数解析 config 后以参数形式传给 `AgentRuntime`，本规划 C-01 开关仿此惯例 | `agenticx/studio/server.py` 对 `_resolve_max_tool_rounds(...)` 的三处调用 | 4485 / 4859 / 5990 |
| 会话轨迹以 JSON 文件落盘（`messages.json` 同级），真值层分文件落盘仿此惯例 | `agenticx/studio/session_manager.py` 的 `_save_messages_snapshot` | 2961 |
| `call_id` 在主循环以 `evt_data.setdefault("tool_call_id", tool_call_id)` 流转（8077），证明调用 ID 在事件层已有传递路径；框架内异步 `call_id` 由分发层生成 | `agenticx/runtime/agent_runtime.py` | 8077 |

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/runtime/async_tasks.py`：真值层存储（C-02 字段全集）、状态机校验（C-03）、全局开关与超时配置解析（C-01）。
- `agenticx/cli/agent_tools.py` 两处：`STUDIO_TOOLS` 条目的 `_async` 声明位（含剥离逻辑）；`_dispatch_tool_async_unredacted` 的标记拦截与非阻塞启动。
- `agenticx/runtime/events.py`：`EventType` 新增四个 async 值、规范化放行；`agenticx/studio/server.py` 的 `_midturn_item_to_sse` 加透传分支。
- 新增测试 `tests/test_async_tools_w1.py`；测试用假慢工具（不给任何生产工具打标记）。

### Out of scope

- 不修改主规划第 3.2 节非目标范围内的任何条目（托管循环、秒级工具异步化、跨会话编排一律不做）。
- 不给 `STUDIO_TOOLS` 中任何生产工具添加 `_async` 标记：哪个真实工具该标记，等 W2 适配器子规划逐个核对耗时证据后另行决定。
- 不动主循环：`run_turn`、`_run_turn_inner`、tool 消息构造点（7271 起）一律不碰。占位以普通 tool 结果字符串进入主循环，本波不处理「模型在占位后立刻继续推理」的完整回填闭环（C-05 属 W2）。
- 不做窗口裁剪后的恢复分支（C-05/C-06 属 W2/W3）。
- 不新增第三方依赖；真值层用标准库 JSON 文件，与 `sessions` 目录的落盘惯例一致。

## 4. 契约引用

实现主规划：C-01（慢工具声明）、C-02（真值层记录结构）、C-03（状态机）、C-04 的内部事件四类（`async_tool.started/progress/completed/failed`，站内模拟路径部分）、C-08 的基础部分（进度事件经现有 SSE 通道、迁移审计日志）。字段、状态名、错误码原样照抄主规划第 5 节，本子规划不改名、不增删字段。

W1 冻结细节（主规划未写、本子规划补全并受主规划约束）：

- 标记在 `STUDIO_TOOLS` 条目顶层同级声明为 `"_async": {"long_running": true, "timeout_seconds": 600}`；发送给模型的 schema 必须剥离 `_async`（FR-6）。
- 配置解析函数命名冻结为 `_resolve_async_tools_enabled()` 与 `_resolve_async_tools_timeout(tool_name)`，仿 `_resolve_max_tool_rounds` 惯例读 `~/.agenticx/config.yaml` 的 `async_tools` 节：`enabled`（bool，默认 false）、`default_timeout_seconds`（int，默认 600）。
- 占位结果文本格式冻结为：`[async_tool_running call_id=<id> tool=<name> status=running]`，供 W2 回填时用 `call_id` 与模型侧调用 ID 对齐。
- 真值层落盘路径冻结为 `~/.agenticx/async_tasks/<session_id>.json`（目录不存在时创建，与会话目录同级）。

## 5. 改动清单

### 5.1 新增 `agenticx/runtime/async_tasks.py`

- 位置：新文件。模块骨架：
  - `AsyncTaskStatus`（枚举，值域与 C-03 完全一致：`pending/running/succeeded/failed/cancelled/timed_out`）
  - `AsyncTaskStore`：`create(...)`（建记录，`version=1`）、`get(call_id)`（不存在返回 `None`）、`list_active(session_id)`（未终结任务）、`transition(call_id, to_status, **fields)`（C-03 校验 + `version` 自增 + 写审计行）、`save_result(call_id, result_snapshot)`（置 succeeded 并存快照）
  - 配置解析：`_resolve_async_tools_enabled()`、`_resolve_async_tools_timeout(tool_name)`，读 `~/.agenticx/config.yaml`（无文件或无该节时返回默认值，不抛错）
  - 写审计：每次 `transition` 追加一行到同目录 `audit.jsonl`，字段按 C-08 基础集合（`call_id/session_id/from_status/to_status/version/trigger/timestamp`），`trigger` 在 W1 固定为 `dispatch`（用户取消、扫描器触发在 W3 子规划接入）
- 改之前：无此文件（新模块）。
- 改之后：上述骨架。为什么单独新模块：真值层被分发层与事件层共同引用，落 `runtime/` 与 `tool_orchestrator.py`、`execution_journal.py` 同级是现有惯例；状态机校验函数独立可测（FR-3）。

### 5.2 `agenticx/cli/agent_tools.py`：`STUDIO_TOOLS` 的 `_async` 声明位与剥离

- 位置：`STUDIO_TOOLS` 数组（812 起），及数组下方的处理循环锚点 `for _td in STUDIO_TOOLS:`（12801 附近）。实施时先读这段循环确认 `_async` 的剥离点选在转运行时工具结构之前。
- 改之前：条目只有 `type` 与 `function`。
- 改之后：
  - 条目可带顶层 `"_async": {"long_running": bool, "timeout_seconds": int}`；解析成运行时工具结构时把 `_async` 提出为工具对象的属性，绝不进入发给模型的 schema 字典。
  - W1 不给任何生产工具条目加 `_async`（见 Out of scope）；测试里用内存构造的假工具条目携带标记验证剥离与拦截。

### 5.3 `agenticx/cli/agent_tools.py`：`_dispatch_tool_async_unredacted` 标记拦截

- 位置：函数体最开头（签名见证据表 13215；函数已自带权限拒绝、预算拒绝两个拦截先例，标记拦截排在它们之后、真实工具执行之前）。
- 改之前：没有标记拦截，进入函数即走原有拒绝链与工具执行。
- 改之后（伪代码，参数名以现有签名为准）：

```python
async def _dispatch_tool_async_unredacted(name, arguments, session, *, ...,
        _async_inner: bool = False) -> str:
    if not _async_inner and _is_long_running_tool(name) and _resolve_async_tools_enabled():
        call_id = uuid.uuid4().hex
        session_id = session 的 session_id  # 实施时用 session 对象已有属性，不新造
        store.create(call_id=call_id, session_id=session_id, tool_name=name,
                     tool_args_snapshot=arguments, status="running",
                     deadline_at=now + timeout)
        asyncio.create_task(_run_async_inner(name, arguments, session, call_id, **同名 kwargs))
        _emit_async_event("async_tool.started", call_id, session_id, name)
        return f"[async_tool_running call_id={call_id} tool={name} status=running]"
    # 以下为原有函数体，逐字不变，唯开头签名新增 _async_inner 参数
```

  - `_run_async_inner` 以 `_async_inner=True` 回调本函数跑原路径，拿到结果字符串后调 `store.save_result(...)` 并 `_emit_async_event("async_tool.completed"/"failed", ...)`；禁止在 `_async_inner=True` 路径再次拦截（防递归）。
  - `event_callback` 既有参数复用为事件出口，不新造通道；进度百分比 W1 不采集（工具不回报进度时 `progress_percent=null`），只发 started/completed/failed 三类，`async_tool.progress` 事件类型先在枚举里占位、W2 起填充。
  - 为什么放分发口而不是主循环：分发口已是所有工具的统一入口且已有拦截先例；拦截后主循环拿到的仍是普通 `str` 占位结果，`run_turn` 与 tool 消息构造零改动，回归面最小。

### 5.4 `agenticx/runtime/events.py` 与 `agenticx/studio/server.py`：事件透传

- 位置：`events.py` 的 `EventType`（29，36 行附近加四值）与 `normalize_tool_sse_payload`（17 附近）；`server.py` 的 `_midturn_item_to_sse`（432）。
- 改之前：枚举无 async 值，midturn 桥不认识 async 事件，会被丢弃。
- 改之后：`EventType` 新增 `ASYNC_TOOL_STARTED="async_tool.started"`、`ASYNC_TOOL_PROGRESS="async_tool.progress"`、`ASYNC_TOOL_COMPLETED="async_tool.completed"`、`ASYNC_TOOL_FAILED="async_tool.failed"`；`normalize_tool_sse_payload` 对四类事件保证 `call_id`、`session_id`、`tool_name`、`version` 四字段透传（缺字段时补默认空串，不丢事件）；`_midturn_item_to_sse` 加分支原样转 SSE。
- 为什么：前端展示与审计（C-08）都挂这条现成链，新增类型是顺链扩展，不新造通道。

### 5.5 不改动确认

- `agenticx/runtime/agent_runtime.py`：零改动（主循环、tool 消息构造、7271 起点位全保留）。
- `agenticx/studio/session_manager.py`：零改动（`_save_messages_snapshot` 等会话存储不搬家，真值层是独立目录）。
- `agenticx/studio/server.py`：零改动（见实施注记）。

### 5.6 实施注记（2026-12-10，代码核查后修正 5.4 落点）

- 5.4 中 `server.py` 的 `_midturn_item_to_sse` 桥未改：核查后确认 async 事件走的是分发层 `event_callback` → 主循环 `pending_events` → `RuntimeEvent` 的既有链（`agent_runtime.py` 的 `_on_tool_event` 与等待循环），不经 midturn drain 队列，桥加分支会是死代码。`events.py` 的枚举与 `normalize_tool_sse_payload` 的 `call_id` 镜像照 5.4 实现。
- 拦截点实现细节：标记拦截放在 `dispatch_tool_async` 的输入安全校验之后、调用 `_dispatch_tool_async_unredacted` 之前；后台任务直接调 unredacted 实现（拒绝链、确认门在后台原样生效，占位先行返回）。最终结果只入真值层、不进模型上下文（C-05 回填属 W2）。
- 测试命令的环境注记：本机系统 `python3` 为 3.9（评测不了 `str | None` 标注），基线与本轮测试均用 `python3.12 -m pytest -o addopts=''` 运行；`agx serve` 冒烟需进程启动后再读取刷新的 `~/.agenticx/serve.token`，以 `x-agx-desktop-token` 头请求三路由。

## 6. FR / NFR / AC

- **FR-1**：WHEN `async_tools.enabled=false`（默认）或工具无 `_async` 标记，THEN 分发函数走原有路径，返回与改造前逐字一致。
  - AC-1.1：`tests/test_async_tools_w1.py::test_disabled_switch_keeps_sync_path`，构造假慢工具、开关关闭，断言结果为工具原样返回且真值层无记录。
- **FR-2**：WHEN 开关开启且工具带 `long_running=true`，THEN 分发立即返回占位文本（含 `call_id`、`tool` 名、`status=running`），工具本体在后台继续执行；主循环不等待。
  - AC-2.1：`tests/test_async_tools_w1.py::test_marked_tool_returns_running_placeholder_without_blocking`，假慢工具 `sleep(3)`，断言分发调用在 0.5 秒内返回且文本与第 4 节格式逐字匹配；随后断言真值层在后台任务结束后状态为 `succeeded` 且 `result_snapshot` 非空。
- **FR-3**：WHEN 状态机被要求非法迁移（如 `succeeded→running`、`pending→succeeded`），THEN 拒绝并抛 `async_call_invalid_transition`，记录状态与 `version` 不变。
  - AC-3.1：`tests/test_async_tools_w1.py::test_state_machine_rejects_illegal_transition`，先建 `running` 记录，再尝试迁移到 `pending`，断言抛错且记录未变；合法迁移 `pending→running→succeeded` 各一步另断言通过。
- **FR-4**：WHEN 假慢工具的占位结果进入主循环，THEN tool 消息内容即占位文本，主循环没有为等待而新增分支。
  - AC-4.1：复用 `tests/test_agent_runtime.py` 的现有循环测试构造，注入假慢工具（须同步核对该文件现有构造法），断言 tool 消息文本等于占位文本且轮次正常结束。
- **FR-5**：WHEN 后台任务启动/完成/失败，THEN 经 `event_callback` 发出对应 `async_tool.*` 事件，桥函数原样转成 SSE 行。
  - AC-5.1：`tests/test_async_tools_w1.py::test_async_events_pass_through_sse_bridge`，收集回调事件与 `_midturn_item_to_sse` 输出，断言事件名在四值内、关键四字段存在、SSE 行包含 `call_id`。
- **FR-6**：WHEN 工具结构被解析为发给模型的 schema，THEN 输出不含 `_async` 键。
  - AC-6.1：`tests/test_async_tools_w1.py::test_async_marker_not_in_model_schema`，用带 `_async` 的假条目构造，断言序列化后的 schema 文本不含 `_async` 且 `long_running` 属性可从工具对象读到。
- **NFR-1（零回归）**：改造文件 `agent_tools.py`、`events.py`、`server.py` 的既有测试全绿；冷启动冒烟按 `AGENTS.md` 红线执行（动 `server.py` 三处调用点邻近区域时必跑，见第 7 节）。
  - AC-N1.1：第 7 节测试命令输出退出码 0，且 `agx serve` 冷启动后 `/api/session`、`/api/avatars`、`/api/sessions` 均返回 HTTP 200。

## 7. 测试命令

在仓库根目录执行（运行前无需额外准备；假慢工具在测试模块内自带，不依赖外部服务）：

```bash
python3 -m pytest tests/test_async_tools_w1.py tests/test_agent_runtime.py -q
agx serve --host 127.0.0.1 --port 8791 &
sleep 5
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8791/api/session
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8791/api/avatars
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8791/api/sessions
kill %1
```

三条 curl 期望均为 `200`（`AGENTS.md` 冷启动冒烟红线）。若 `python3 -m pytest` 在当前环境不可用，实施时先报告环境问题，不在子规划外猜测试运行方式。

## 8. 回滚方式

- 配置开关 `async_tools.enabled=false`（默认值即 false）：分发拦截整体失效，所有工具立即回到原同步路径；真值层文件保留仅作排障数据。
- 若需回退代码：本子规划形成单个功能点提交（实现 + 测试），按提交号整体回退即可；新模块文件可直接删除，无迁移负担。

## 9. 越界边界（no-scope-creep）

- 不得修改 `agenticx/runtime/agent_runtime.py` 的任何函数（主循环、`_summarize_tool_calls_for_history` 1802、`_tool_call_function_name` 1741 均冻结）。
- 不得修改 `agenticx/studio/session_manager.py` 与 `desktop/` 任何文件。
- 不得给 `STUDIO_TOOLS` 中任何生产工具添加 `_async` 标记。
- 不得新造 SSE 通道或前端字段名；事件只能走第 5.4 节的现成桥。
- 不得引入第三方依赖；真值层只用标准库。
- 清单以外的改动一律先问用户。
