# W3 生命周期治理与安全收口（超时扫描、取消、重试分级、僵尸 GC、崩溃对账）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-10-async-tools

**起草时核对过的仓库状态：** feat/async-tools-w1 @ d4dc51e91（W1+W2 全部提交在分支上），2026-12-11。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

异步任务的生命周期完整收敛：超时自动终态、用户可取消、瞬时失败按白名单有限重试、僵尸记录定期回收、进程重启时在途任务对账落终态；`caller_context` 权限快照真实接入，所有治理动作全程审计。

## 2. 根因与证据

对应主规划差距：G-05（长周期任务范式缺失，本波只完成治理面）、G-06（异步安全与可观测补齐）。W1/W2 已落地的真值层、状态机、回填链是输入，不重写。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 真值层记录已有 `deadline_at`（create 时按超时合成）、状态机与审计，但无任何过期判定、取消入口、重试或 GC；`pending` 超时同样无人处理 | `agenticx/runtime/async_tasks.py` 的 `AsyncTaskStore.create` 与文件尾常量区 | 283 / 全文件 |
| 后台任务只有集合强引用（`_ASYNC_BACKGROUND_TASKS`），无 call_id→Task 索引，取消无从下手；`_run_async_task` 已有 CancelledError 落终态分支可复用 | `agenticx/cli/agent_tools.py` 的 `_ASYNC_BACKGROUND_TASKS`、`_async_bg_done`、`_run_async_task` | 13242 区 |
| Studio 有 lifespan 后台任务先例（GC 循环、resume、MCP autoconnect 均在此拉起），扫描协程挂同一处是既有惯例 | `agenticx/studio/server.py` 的 `_studio_lifespan` | 1738 |
| 健康探针有周期协程的现成写法（间隔、取消、日志口径）可参照 | `agenticx/runtime/health_probe.py` | 全文件 |
| `caller_context` 字段存在但 W1/W2 的 create 调用未填（恒为 None），审计行 trigger 目前只有 dispatch/refill 两值 | `agenticx/cli/agent_tools.py` 的 `_maybe_start_async_dispatch` 的 `store.create(...)` 调用 | 13390 区 |

## 3. In scope / Out of scope

### In scope

- `agenticx/runtime/async_tasks.py`：`sweep_expired(now)`、`gc_terminal(now)`、`cancel_task(call_id, session_id)`、`reconcile_orphans(alive_call_ids)`、治理配置解析（sweep_interval_seconds、retention_days、max_retries 默认值）。
- `agenticx/cli/agent_tools.py`：call_id→Task 句柄索引；`cancel_async_task(call_id, session)` 服务函数；`_run_async_task` 内瞬时失败有限重试（白名单见第 4 节）；create 时填 `caller_context`。
- `agenticx/studio/server.py`：`_studio_lifespan` 内拉起扫描协程并随 lifespan 取消（仅加拉起与取消两行及协程定义导入）。
- 新增测试 `tests/test_async_tools_w3.py`（治理与取消路径）。

### Out of scope

- 不做水位投影（S-03 子规划，C-06）。
- 不实现 `async_tool.progress` 事件的产出：工具层当前不回报进度百分比，进度事件继续占位（枚举已在，发送点待工具侧进度上报能力，登记为已知边界，不在本波伪造）。
- 不启用任何生产工具标记、不打开 `async_tools.enabled` 默认值（仍默认关）。
- 不动回填扫描与适配形态逻辑（W2 已冻结）。
- 不引入独立守护进程或外部调度器；扫描只是进程内协程。

## 4. 契约引用

实现主规划：C-07（超时、取消、重试分级、僵尸回收、崩溃对账）、C-08 补齐（caller_context 实接、审计 trigger 全量：本次新增 `sweep`、`cancel`、`reconcile`、`gc` 四个 trigger 值）。字段、状态名、错误码原样照抄主规划第 5 节；新增错误码仅 `async_call_worker_lost`（主规划 C-07 已冻结此码）。

W3 冻结细节（主规划未写、本子规划补全并受主规划约束）：

- 重试白名单冻结为两类：① 异常类型属于 `asyncio.TimeoutError`、`TimeoutError`、`ConnectionError`（含子类）；② submit 兜底码 `async_store_finalize_failed` 不重试（存储问题不是工具瞬时失败）。其余一切失败（ERROR:/CANCELLED: 文本、校验拒绝、业务异常）不自动重试。每次重试复用同一 `call_id`，`version` 随每次迁移递增（已由状态机保证）；最大重试次数取工具声明 `_async.max_retries`（缺省 0 = 不重试，上限 3）。
- 超时判定冻结：`now > deadline_at` 且状态为 `pending` 或 `running` → 置 `timed_out`（error_code=`async_call_timeout`，error_message=`deadline exceeded`）。`pending` 同理（未启动不豁免）。
- 取消语义冻结：`cancel_task` 先查记录（不存在→`async_call_not_found`，会话不一致→`async_call_session_mismatch`）；已终态直接返回既有记录（幂等）；运行中先取消句柄任务（存在时），再由被取消任务的 CancelledError 臂落终态；句柄不存在（已在回填窗口）时直接 transition 到 `cancelled`。
- GC 冻结：终态且 `finished_at` 早于 `now - retention_days`（默认 7 天）的记录整条删除；运行中/pending 记录永不 GC；删除写审计行（trigger=`gc`，to_status=`purged` 仅审计用、不入状态枚举）。
- 对账冻结：进程启动时扫全部记录，`running` 且其 call_id 不在当前进程句柄索引中的→置 `failed`（error_code=`async_call_worker_lost`）；`pending` 且已过 `deadline_at` 的不在对账中处理（交给 sweep 的 pending 超时路径统一收敛）。

## 5. 改动清单

### 5.1 `agenticx/runtime/async_tasks.py`：治理四方法与配置解析

- 位置：新增 `AsyncTaskStore.sweep_expired(now)`、`gc_terminal(now, retention_days)`、`cancel_task(call_id, session_id)`、`reconcile_orphans(alive_call_ids)`；配置区新增 `_resolve_sweep_interval_seconds()`、`_resolve_retention_days()`、`_resolve_max_retries(tool_name)`（读 `async_tools.` 节，复用 `_get_nested` 惯例；retention 缺省 7、interval 缺省 30、max_retries 缺省 0 与上限 3 三处钳制）。

- 改之前：只有 create/get/transition/submit/list/mark_consumed。
- 改之后：
  - `sweep_expired`：锁内遍历 base_dir 全部会话文件（`_find` 同风格全扫），逐条对状态 pending/running 且 `now > deadline_at` 的记录 transition 到 `timed_out`（trigger=`sweep`，error_code=`async_call_timeout`）；返回被置超时的 call_id 列表（供调用方发事件/取消句柄）。
  - `cancel_task`：先委托给 agent_tools 的句柄取消（见 5.2，store 层只做状态面）：本方法只做记录面——校验存在与会话、已终态幂等返回、运行中置 `cancelled`（trigger=`cancel`）。句柄取消与状态落终态的顺序由 5.2 的服务函数编排。
  - `gc_terminal`：遍历全部会话文件，删终态且过保留期的记录；审计行 trigger=`gc`、to_status=`purged`；返回删除计数。
  - `reconcile_orphans(alive_call_ids)`：遍历全部文件，`running` 且 id ∉ alive → `failed`（trigger=`reconcile`，error_code=`async_call_worker_lost`）；返回处理 id 列表。
  - 全扫遍历统一走锁内 `_load_session`（已带损坏隔离），单文件失败不中断其余（逐文件 try）。

### 5.2 `agenticx/cli/agent_tools.py`：句柄索引、取消服务、重试、caller_context

- 位置：`_ASYNC_BACKGROUND_TASKS` 集合定义处（13242 区）、`_run_async_task`（13251 起）、`_maybe_start_async_dispatch` 的 `store.create` 调用（13390 区）。
- 改之前：只有集合强引用；收尾无重试；create 未填 caller_context。
- 改之后：
  - 新增 `_ASYNC_TASK_HANDLES: Dict[str, asyncio.Task]`，与集合并存：create_task 后 `handles[call_id] = bg_task`；`_async_bg_done` 内按 task 移除对应条目（done 回调的 task 对象为键反查或在闭包捕获 call_id）。
  - 新增 `cancel_async_task(call_id, session)` 服务函数：先在句柄索引取 task，存在则 `task.cancel()`（CancelledError 臂自然落 `cancelled` 终态）；再调 store 的状态面校验（不存在/会话不一致抛冻结码，已终态返回既有记录）；两步后返回最终记录。句柄不存在时直接走 store 状态面。
  - `_run_async_task` 内层执行包重试循环：`for attempt in range(max_retries + 1)`，仅当异常命中第 4 节白名单且 attempt 未耗尽时继续；每次失败事件不发终态事件（started 已发、终态发一次）；error 文本路径（ERROR:/CANCELLED:）不进重试循环。
  - create 调用补 `caller_context={"session_id": session_id, "agent_id": dispatch_agent_id or None}`。

### 5.3 `agenticx/studio/server.py`：lifespan 拉起扫描协程

- 位置：`_studio_lifespan`（1738）内既有后台任务拉起段（`gc.run_forever()` 附近）。
- 改之前：无 async 治理任务。
- 改之后：
  ```python
  async def _async_task_governance_loop() -> None:
      interval = _resolve_sweep_interval_seconds()  # 每轮重解析配置（与开关同口径）
      while True:
          try:
              store.sweep_expired(datetime.now(timezone.utc))
              store.gc_terminal(...)
          except Exception:
              logger.warning(...)
          await asyncio.sleep(interval)
  ```
  - 拉起：`task = asyncio.create_task(_async_task_governance_loop())`；lifespan 退出段 `task.cancel()`（与既有任务同段回收）。
  - 对账在协程首轮先执行一次 `reconcile_orphans(set(handles))` 再进循环。
  - 开关关时协程仍跑但 sweep 是空转（无记录即无事）；为免空转误解，协程内首行判 `_resolve_async_tools_enabled()`，关时仅 sleep 不扫盘。

### 5.4 不改动确认

- `agenticx/runtime/agent_runtime.py`：零改动（回填扫描的 timed_out 识别已兼容：终态文本走 ERROR 分支）。
- `agenticx/studio/session_manager.py`、`agenticx/runtime/events.py`：零改动。

## 6. FR / NFR / AC

- **FR-1**：WHEN 任务超过 `deadline_at`（pending 或 running），THEN sweep 将其置 `timed_out`（error_code=`async_call_timeout`）并写审计（trigger=`sweep`）。
  - AC-1.1：`tests/test_async_tools_w3.py::test_sweep_expires_overdue_tasks`，建 pending 与 running 两条记录、deadline 置于过去，跑 sweep 断言双双 timed_out 且审计含 sweep 行。
- **FR-2**：WHEN `cancel_async_task` 被调用，THEN 运行中任务被取消并落 `cancelled`；已终态幂等返回；未知 id 与会话不一致分别抛冻结码。
  - AC-2.1：`tests/test_async_tools_w3.py::test_cancel_running_task`（句柄真实取消路径断言终态 cancelled）与 `::test_cancel_unknown_and_mismatch`（两冻结码）。
- **FR-3**：WHEN 工具抛白名单瞬时异常且工具声明 `max_retries>=1`，THEN 同一 call_id 重试直至成功或次数耗尽；非白名单失败不重试。
  - AC-3.1：`tests/test_async_tools_w3.py::test_transient_failure_retries_same_call`（前两次 TimeoutError、第三次成功，断言 succeeded 且 version 递增 2 次）与 `::test_business_failure_not_retried`（ERROR: 文本只执行一次）。
- **FR-4**：WHEN 进程重启对账运行，THEN 无活句柄的 running 记录置 `failed`（`async_call_worker_lost`），有句柄的不动。
  - AC-4.1：`tests/test_async_tools_w3.py::test_reconcile_orphans`，构造 running 记录传入空 alive 集断言 failed，再传含该 id 的集合断言不动。
- **FR-5**：WHEN GC 运行，THEN 超保留期的终态记录被删且审计留痕（to_status=`purged`），未过期与运行中记录不受影响。
  - AC-5.1：`tests/test_async_tools_w3.py::test_gc_terminal_purges_expired`，三条记录（过期终态/未过期终态/运行中）断言仅第一条被删。
- **FR-6**：WHEN 任务创建，THEN `caller_context` 含真实 session_id 与 agent_id。
  - AC-6.1：`tests/test_async_tools_w3.py::test_caller_context_recorded`，dispatch 后断言记录的 caller_context 两键齐全。
- **NFR-1（零回归）**：W1+W2 套件全绿、基线 `tests/test_agent_runtime.py` 失败数不变；改 `server.py` 后冷启动冒烟三路由 200。
  - AC-N1.1：三条命令结果记录在案。

## 7. 测试命令

```bash
python3.12 -m pytest -o addopts='' tests/test_async_tools_w3.py tests/test_async_tools_w2.py tests/test_async_tools_w1.py -q
python3.12 -m pytest -o addopts='' tests/test_agent_runtime.py -q
```

期望：前者全绿；后者 43 passed / 2 failed 与基线一致。冒烟：`agx serve` 冷启动后带 `x-agx-desktop-token` 请求三路由期望均 200（动了 server.py 必跑）。

## 8. 回滚方式

- 配置开关 `async_tools.enabled=false`：扫描协程空转、拦截失效、全部回同步路径；治理改动随开关一同停用。
- 代码回退：本子规划两个功能点（真值层治理方法 / 分发层取消与重试）分别成提交，可独立回退；回退分发层后句柄索引消失、取消入口失效但真值层治理方法保留无害。

## 9. 越界边界（no-scope-creep）

- 不得修改 `agenticx/runtime/agent_runtime.py`（回填扫描已冻结于 W2）。
- 不得改 `async_tools.enabled` 默认值；不得给任何生产工具加 `_async` 标记。
- 不得伪造 `async_tool.progress` 事件（无进度上报能力时不发）。
- 不得引入外部调度器/守护进程；扫描协程只挂 studio lifespan。
- 清单以外的改动一律先问用户。
