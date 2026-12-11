# W4 标准化与评测门禁（cancelled 事件冻结、owner_pid 对账、MCP 标记路径、场景评测集）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-10-async-tools

**起草时核对过的仓库状态：** feat/async-tools-w1 @ f92f380d7（W1+W2+W3 全部提交在分支上），2026-12-11。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

异步工具链路收口为可验收的标准化能力：cancelled 有独立事件名、重启对账不误杀他进程任务、MCP 工具可走标记异步路径、六个关键场景固化为评测门禁进默认测试命令。

## 2. 根因与证据

对应主规划差距：G-01（统一状态协议的收尾：cancelled 事件冻结）、G-05（对账契约补齐）。W3 审查留下的启用前置五项（多进程对账、重试幂等口径、cancelled 事件、ratio 缓存、场景竞态用例）中，本波处理前三项的可落地部分与场景固化；ratio 增量缓存与 pid 判活的进程语义只做最小实现，其余在第 3 节 Out of scope 诚实标注。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| cancelled 终态当前借道 `async_tool.failed` 事件，前端无法区分取消与失败；枚举只有四类 | `agenticx/runtime/events.py` 的 `EventType` | 33-46 区 |
| 发射点共四处借道 failed：`_run_async_task` 的 CancelledError 臂、CANCELLED: 文本臂、`cancel_async_task` 补发、治理协程 sweep 发射 | `agenticx/cli/agent_tools.py` 的 `_run_async_task` 与 `cancel_async_task`、`agenticx/studio/server.py` 的 `_async_task_governance_loop` | 13240/13360/1129 区 |
| `reconcile_orphans` 以本进程句柄集判定孤儿，多进程同盘互置对方活任务（W3 审查中-2 实测） | `agenticx/runtime/async_tasks.py` 的 `reconcile_orphans`、记录结构无 owner_pid | 569 区 |
| MCP 工具同步执行：`_tool_mcp_call_async` 按同步语义等待返回，无长任务轮询概念；标记机制（`_async`）对所有工具统一生效，MCP 只需标记即可进入异步路径 | `agenticx/cli/agent_tools.py` 的 `_tool_mcp_call_async` 与 `mcp_call` 分发点 | 8561 / 13878 |
| 场景测试目前分散在 w1/w2/w3 三文件，竞态与集成场景（sweep 后 submit、cancel 竞态、双实例对账）只有审查手工实测，无固化用例 | `tests/test_async_tools_w1.py`、`tests/test_async_tools_w2.py`、`tests/test_async_tools_w3.py` | 全文件 |

## 3. In scope / Out of scope

### In scope

- `agenticx/runtime/events.py`：新增 `ASYNC_TOOL_CANCELLED`；`agenticx/studio/server.py` 规范化集合加入该名。
- `agenticx/cli/agent_tools.py`：四处借道发射点改发 `async_tool.cancelled`（outcome=cancelled 时）；`_emit_async_tool_event` 分流规则扩展（started→回调，其余终态→sink，含 cancelled）。
- `agenticx/runtime/async_tasks.py`：create 写 `owner_pid=os.getpid()`；`reconcile_orphans` 改为仅处理 `owner_pid != 当前 pid 且 pid 已死` 的 running 记录（判活：`os.kill(pid, 0)` 抛 ProcessLookupError 视为已死，PermissionError 视为存活）；旧记录无 owner_pid 时按本进程外处理（保守：不动作，记 debug）。
- `agenticx/studio/server.py`：治理协程的 sweep 发射对 cancelled 记录改发 cancelled 事件（按 rec.status 选事件名）。
- 新增评测集 `tests/test_async_tools_eval.py`：六场景固化（同轮回填、跨轮恢复、裁剪后恢复、多任务并发回填互不串扰、sweep 竞态迟到 submit、cancel 竞态），全部走真实 `AgentRuntime`/`dispatch_tool_async` 链。
- 重试幂等口径文档冻结：子规划第 4 节明文 + `_run_async_task` 重试处代码注释（声明 `_async.max_retries` 的工具必须自证幂等；确认门在重试时可能重复弹出——已知限制，记录在案）。

### Out of scope

- 不接 MCP 协议层长任务轮询（notifications/tasks）：MCP 服务端任务语义未落地，W4 只验证标记路径与状态映射表冻结（映射表写进第 4 节），协议轮询接入留后续版本。
- 不做 ratio 的增量缓存优化（W3 审查中-4 的性能维度保留，仅配置已按 turn 缓存）。
- 不给任何生产工具启动标记（含 mcp_call）：标记某工具是启用决策，需逐工具耗时证据，本波只验证机制可用。
- 不处理 S-06 远期长周期编排；不在本波动交付语义（轮后终态落盘 + 下轮回填口径不变）。

## 4. 契约引用

实现主规划：C-04（事件协议补 cancelled 一类，本节为冻结扩展，主规划第 10 节同步补登）、C-08（事件经既有通道）、C-02 的 `owner_pid` 字段（主规划第 10 节已记变更）。其余字段、状态名、错误码原样照抄主规划第 5 节。

W4 冻结细节（主规划未写、本子规划补全并受主规划约束）：

- 事件全集冻结为五类：`async_tool.started`（回调路）、`async_tool.progress`（占位不发送）、`async_tool.completed`、`async_tool.failed`、`async_tool.cancelled`（三类终态走 sink）。状态→事件映射冻结：succeeded→completed；failed/timed_out→failed；cancelled→cancelled。timed_out 借道 failed 不单设名（前端按 payload 的 status 字段区分，payload 已带任务终态）。
- MCP 状态映射冻结（供后续协议接入）：working/input_required→running；completed→succeeded；failed→failed；cancelled→cancelled。映射只在接入层做翻译，框架内状态名不随 MCP 变。
- 重试幂等口径冻结：声明 `_async.max_retries > 0` 的工具视为声明方保证重复执行安全（服务端已执行而客户端超时的场景由工具方自证幂等）；确认门在重试路径可能重复弹出，属已知限制，声明重试的工具应同时声明其确认语义可接受重复。
- 对账 pid 语义冻结：`owner_pid` 为创建进程 pid；reconcile 仅提交给「pid != 当前进程且信号探活确认死亡」的 running 记录；探活不确定（PermissionError=存活）一律不动作。旧记录无 owner_pid 视为归属未知，不动作。

## 5. 改动清单

### 5.1 事件冻结：枚举、发射点、规范化

- 位置：`agenticx/runtime/events.py` 的 `EventType`（33-46 区加 `ASYNC_TOOL_CANCELLED`）；`agenticx/studio/server.py` 的 `_runtime_event_to_sse_lines` 规范化类型元组（1129 区）加该名。
- 改之前：四类事件，cancelled 借道 failed。
- 改之后：五类；规范化集合五类齐全（committed 前缀 `async_tool.` 已覆盖落盘，无需改 log 层）。

### 5.2 发射点改发 cancelled

- 位置：`agenticx/cli/agent_tools.py` 的 `_run_async_task`（CancelledError 臂、CANCELLED: 文本臂）、`cancel_async_task` 的补发段；`agenticx/studio/server.py` 治理协程的过期发射段。
- 改之前：四处均发 `async_tool.failed`。
- 改之后：outcome 为 cancelled 的四处改发 `async_tool.cancelled`；sweep 发射按 rec.status 选名（timed_out→failed、cancelled→cancelled）落选其一由状态决定（sweep 只产 timed_out→failed，cancelled 由上面三处产）。`_emit_async_tool_event` 分流规则注释同步更新（started 回调、其余 sink）。

### 5.3 owner_pid 与对账契约

- 位置：`agenticx/runtime/async_tasks.py` 的 `create`（写 owner_pid）、`reconcile_orphans`（pid 探活过滤）。
- 改之前：记录无 owner_pid；reconcile 以本进程句柄集判定。
- 改之后：
  - create 写 `"owner_pid": os.getpid()`（字段恒有值；旧记录读出为 None 视为未知）。
  - `reconcile_orphans(alive_call_ids)` 改为双条件：`call_id ∉ alive` 且 `owner_pid is not None and owner_pid != os.getpid() and not _pid_alive(owner_pid)`；`_pid_alive` 用 `os.kill(pid, 0)`：ProcessLookupError→False，PermissionError→True，其余 OSError→True（保守不动作）。

### 5.4 评测集 `tests/test_async_tools_eval.py`

- 位置：新文件。
- 内容（六场景，全部真实链路 `AgentRuntime` + `dispatch_tool_async`，假慢工具可控）：
  1. 同轮回填：工具在当前轮完成，下一轮 LLM 看到结果（断言 seen）。
  2. 跨轮恢复：占位还在但轮次结束，下一轮看到恢复行恰好一份。
  3. 裁剪后恢复：占位行被删，恢复行送达且只一次。
  4. 多任务并发：两个慢工具并行 dispatch，各自回填互不串扰（结果按 call_id 落对行）。
  5. sweep 竞态：deadline 过期后 sweep 置 timed_out，迟到成功 submit 不发 completed、状态保持 timed_out。
  6. cancel 竞态：工具执行中 cancel，终态 cancelled 且事件为 cancelled（不与失败混淆）。

### 5.5 不改动确认

- `agenticx/runtime/agent_runtime.py`：零改动（watermark 与 refill 逻辑本波不动）。
- `desktop/`、各 provider：零改动。

## 6. FR / NFR / AC

- **FR-1**：WHEN 任务以 cancelled 终结（取消路径或工具自报 CANCELLED），THEN 发射 `async_tool.cancelled` 事件且 payload 状态与之一致；failed/completed 语义不变。
  - AC-1.1：`tests/test_async_tools_eval.py::test_cancelled_event_name` 与 `::test_tool_reported_cancel_event`，两路分别断言 sink 收到 cancelled 事件、failed 事件不误发。
- **FR-2**：WHEN 对账运行，THEN 仅 owner_pid 已死且不在当前句柄集的 running 记录被置 worker_lost；本进程 pid 与未知 owner 的记录不动。
  - AC-2.1：`tests/test_async_tools_eval.py::test_reconcile_pid_scoping`，构造三条记录（他 pid 已死/他 pid 存活/无 pid）断言仅第一条被置 failed。
- **FR-3**：WHEN 评测集六场景跑完，THEN 全部通过且进入默认测试命令（第 7 节命令包含评测文件）。
  - AC-3.1：第 7 节命令输出全绿，含 w1/w2/w3/eval 四文件。
- **FR-4**：WHEN mcp_call 工具带 `_async` 标记（内存替身条目），THEN 走异步占位+回填全链（机制验证，不动生产条目）。
  - AC-4.1：`tests/test_async_tools_eval.py::test_marked_mcp_call_goes_async`，替身条目断言占位与终态回填，生产 STUDIO_TOOLS 无标记断言另行保留（W1 既有 `test_real_studio_tools_have_no_marker_leak`）。
- **NFR-1（零回归）**：基线 `tests/test_agent_runtime.py` 失败数不变；`server.py` 改动后冷启动冒烟三路由 200。
  - AC-N1.1：第 7 节命令与冒烟结果记录在案。

## 7. 测试命令

```bash
python3.12 -m pytest -o addopts='' tests/test_async_tools_eval.py tests/test_async_tools_w3.py tests/test_async_tools_w2.py tests/test_async_tools_w1.py -q
python3.12 -m pytest -o addopts='' tests/test_agent_runtime.py -q
```

期望：前者全绿；后者 43 passed / 2 failed 与基线一致。冒烟：`agx serve` 冷启动带 token 三路由均 200。

## 8. 回滚方式

- cancelled 事件改发可单独回退（发射点四处）；owner_pid 字段为新增可空兼容，旧代码读新记录忽略该字段，无回滚负担。
- 评测集为新增测试文件，回退不影响生产代码。

## 9. 越界边界（no-scope-creep）

- 不得给任何生产工具（含 mcp_call）添加 `_async` 标记；不得改 `async_tools.enabled` 默认值。
- 不得接入 MCP 协议层轮询或改 `_tool_mcp_call_async` 的同步语义。
- 不得改 W1–W3 已冻结的占位/回填/水位形态（cancelled 事件是唯一新增的协议面）。

## 10. 实施注记

- 启用任何生产工具标记前仍需用户单独拍板（逐工具耗时证据 + 本波评测集全绿 + 多进程部署形态确认），本波不触碰该开关。
