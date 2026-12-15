# ed-005-task-resume

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `6b14b181cf8cf1b4e158a2040c3781506218b646`，2026-12-15；实施树为 `01-runtime`（`feat/ed-runtime`，同提交）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。2026-12-15 用户明确选择「自动重试」语义并授权把 `agenticx/runtime/agent_runtime.py` 纳入本规划：本节以下范围扩至第 5.3、5.4 节与第 9 节白名单，5.3 的停工门槛就此解除，改为圈定条件实施。同日独立复跑后追加两处边界收紧（仍在原两生产文件与原测试内）：标记写入只给仍属失败任务的现存检查点加标且不回填检查点、重试必须以实际续跑锚点与标记三元组（turn/run/round，缺失不作通配）一致为准；首轮崩溃（检查点 `round_idx=0`、重入轮次为 1）由仅默认崩溃恢复入口传入的显式标志覆盖，不以入账重放的轮次参数做判断。

---

## 1. Goal

单实例下真实进程被强杀后重启，同一会话从检查点轮次续跑，已完成步骤不重复执行、已发出但未得结果的工具调用不重发，并留下可复跑的跨进程回归测试。

## 2. 根因与证据

对应主规划 G-02（产品执行和恢复待实证）；基线核验见 `../wave0/01.md` ED-005 行与 `../wave0/01-review.md` 第 8 行（先验单实例中断恢复、已完成步骤不重复，再用双节点环境验 ED-007；调度选主测试不是任务迁移证明）。

恢复链路本身已存在，缺的是真实跨进程证据：现有测试全部在同一进程内用模拟存储或注入的假运行器完成，真实强杀后重启续跑没有覆盖。另有一处两层叠加的失败掩盖风险（第 5.2、5.3 节）：运行时在续跑重入时先覆写检查点、以 ERROR 事件正常耗尽时仍清除检查点，而默认运行器又恒报成功——第一层不在本规划现有白名单内，证据链见下表末三行，处置是设停工门槛（第 9 节），不擅自改运行时。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 检查点模型与本地文件存储已落地：`AgentCheckpoint` 含 `session_id/turn_id/run_id/round_idx/status/pending_tool_calls/confirm_state`，`CheckpointStore.save/load/clear` 走存储后端的 agent-state 通道；本地后端落 `<sessions_root>/<sid>/agent_state.json`，原子写 | `agenticx/runtime/checkpoint.py` `AgentCheckpoint`、`CheckpointStore.save/load/clear`；`agenticx/studio/storage/local_file.py` `LocalFileBackend.save_agent_state_sync` | 48、62、79-128、139-141 |
| 每轮检查点在运行时写入：入口写 `round_idx=start_round-1`，轮顶写上一轮，工具分发前写 `pending_tool_calls=list(tool_calls)` | `agenticx/runtime/agent_runtime.py` `run_turn` 外层、`_run_turn_inner` 轮顶、`_write_run_checkpoint`、工具分发前三处调用点 | 4149-4196、4568、5281、7019-7023 |
| 重入入口先覆写检查点：`run_turn` 在进入内层循环前以 `round_idx=start_round-1` 写检查点，未传 `pending_tool_calls` 时按参数默认值落空列表——原中断检查点的 `turn_id/run_id/round_idx` 保留（`resume_turn_id` 与账本当前运行号供值），`pending_tool_calls` 被入口版替换 | `agenticx/runtime/agent_runtime.py` `run_turn` 入口段与 `_write_run_checkpoint` 的 `pending_tool_calls` 默认摘录 | 4567-4568、4154-4157、4185-4187 |
| ERROR 事件正常耗尽仍清除：内层生成器无异常耗尽即在生成点后置 `normal_end=True`；ERROR 事件只置 `saw_error`（用户停止文案另置 `saw_stop`），finally 里 `normal_end and saw_error` 时记账本 `failed`，但清除条件是 `normal_end or saw_final or saw_stream_interruption` 三者任一成立即 `store.clear`——ERROR 无 FINAL 且非停止时照样清除；抛异常穿出时 `normal_end` 保持假，不清除 | `agenticx/runtime/agent_runtime.py` `run_turn` 的 `saw_final/saw_error/saw_stop` 采集段、`normal_end=True` 生成点、finally 收尾段 | 4541-4544、4574-4581、4591-4592、4609-4627 |
| 续跑开关默认在单机关闭：环境变量 `AGX_RESUME_INTERRUPTED` > 配置 `runtime.resume_interrupted` > 默认值（仅 HA/redis 模式为 True，单机为 False） | `agenticx/runtime/checkpoint.py` `resume_interrupted_enabled`、`_redis_ha_mode` | 130-157 |
| 续跑锚点两路：HA 模式读检查点存储；单机优先用回放账本投影开放运行（`project_resume_anchor`），投影为空回退检查点；`AGX_RESUME_FROM_LEDGER=0` 恢复纯检查点路径 | `agenticx/runtime/checkpoint.py` `load_resume_anchor`；`agenticx/runtime/replay_ledger/resume_anchor.py` `project_resume_anchor` | 160-189、83-159 |
| 启动扫描把摘要里 `execution_state=running` 且无完成回复的会话标 `interrupted` 并落盘，已完成回复的归一化为 `idle`；行选取只认 `running`——首次尝试在同一次调用内被返回，尝试失败后摘要已是 `interrupted`，下一次启动扫描不再检出（2026-12-15 跨进程实测：异常路径检查点逐字段保留、阶段 C 仍 `resumed=[]`，卡点在此落盘翻转） | `agenticx/studio/session_manager.py` `scan_interrupted_sessions`、`_iter_running_session_rows_for_scan` | 1171-1221 |
| 测试阶段实测（同一提交、真实子进程强杀）：成功续跑通过；`llm_error` 路径账本序列为 `run_resumed → round_started(2) → error → run_completed` 且运行状态 `failed`，stderr 为重试耗尽文案，无停止文案、无流中断 detector——纯 `normal_end` 触发清除；检查点存储的 `load` 只读 `checkpoint` 键，同文档多放一个兄弟键不影响现行读写 | `agenticx/studio/session_manager.py` `_default_resume_runner`、`agenticx/runtime/checkpoint.py` `CheckpointStore.load` | 1430-1446、103-118 |
| 续跑编排：开关关闭直接返回空；有锚点且非 `completed` 才进入单会话恢复；成功后清除检查点并置 `idle`，失败置 `interrupted` | `agenticx/studio/session_manager.py` `resume_interrupted_sessions`、`_resume_single_session` | 1223-1370 |
| 未配对工具调用先合成关闭行再消毒：已发出无结果标「结果未知」（文案禁止直接重试写入类操作、先核验外部状态），未配对且不在已发出集合标「未开始」；关闭后过 `_sanitize_context_messages` 保证配对合法 | `agenticx/runtime/interrupted_closers.py` `close_interrupted_tool_calls`、`NOT_STARTED_CONTENT`、`OUTCOME_UNKNOWN_CONTENT`；`session_manager.py` 1299-1355 | 14-25、37-114 |
| 默认续跑运行器是生产路径：`ProviderResolver.resolve` 取模型，`RESUME_SYSTEM_HINT` 作输入，`resume_start_round=round_idx+1`，事件转发会话事件中心，沿用原 `run_id/turn_id` | `agenticx/studio/session_manager.py` `_default_resume_runner` | 1389-1446 |
| 服务启动时仅开关开启才创建后台续跑任务，启动不阻塞 | `agenticx/studio/server.py` 启动段（`resume_task = asyncio.create_task(manager.resume_interrupted_sessions())`） | 2022-2032 |
| 服务侧两处运行时构造均注入 `checkpoint_store=CheckpointStore()`，单机进程内运行即写检查点 | `agenticx/studio/server.py` 两处运行时构造 | 4952、6096 |
| 现有证据为同进程模拟：`_redis_store` 用 fakeredis、`_RecordingStore` 计次保存、`_fake_runner` 注入续跑入口，三者都不经过真实进程边界与真实文件重启 | `tests/test_ha_checkpoint_resume.py` `_redis_store`、`_RecordingStore`、`test_resume_from_checkpoint` | 50-58、175-191、329-406 |
| 账本锚点与关闭行已有同进程单测：已发出无结果计入 pending、确认未答投影为 `awaiting_confirm`、有缺口的运行不投影，以及关闭行配对合法性 | `tests/test_replay_ledger_resume_anchor.py`、`tests/test_ledger_resume_recovery.py`、`tests/test_smoke_interrupted_closers.py` | 多处（实施时以函数名为准） |
| 已有强杀进程测试验的是「入账去重」不是检查点续跑：子进程经 `/api/chat` 入账后被强杀，重启后同 `client_turn_id` 返回 `duplicate`；该测试未设 `AGX_RESUME_INTERRUPTED`，不断言检查点恢复 | `tests/test_durable_turn_process.py` `test_studio_acceptance_survives_sigkill` | 24-96 |
| 跨进程子脚本范式已存在：父进程以 `subprocess.Popen` 拉起子脚本脚本，读到 `READY` 后 `os.kill(SIGKILL)` 再验磁盘状态 | `tests/test_durable_turn_faults.py` `test_killed_process_does_not_run_the_command_again` 与 `_KILL_WRITER` | 417-470 |
| 失败掩盖第二层（会话层）：默认运行器逐事件转发后恒 `return True`；单会话恢复据此再清一次检查点、置 `idle` 并持久化。失败分支只在内存置 `interrupted`，不回写摘要、不重存锚点；摘要盘上仍为 `running`（核心快照持久化不写摘要运行态），下一次启动扫描只认 `running` 行，锚点却已被运行时清掉——重试无锚点可续（`resume_interrupted_sessions` 对无锚点会话直接跳过）| `agenticx/studio/session_manager.py` `_default_resume_runner` 末尾、`_resume_single_session` 成功/失败分支、`incremental_persist` 与 `_persist_core_snapshots` | 1430-1446、1361-1370、1448-1459、2809-2821 |
| 账本在失败收尾时关闭运行：finally 中 `saw_final` 记 `completed`、`normal_end and saw_error` 记 `failed`、其余记 `interrupted` 并关运行；锚点投影只认最新且仍开放的运行，关掉即无投影，单机续跑改走检查点回退 | `agenticx/runtime/agent_runtime.py` finally 记账段；`agenticx/runtime/replay_ledger/resume_anchor.py` `find_open_run`；`agenticx/runtime/checkpoint.py` `load_resume_anchor` 回退段 | 4609-4616、40-56、176-189 |

已有与缺口分界：检查点写入、账本锚点投影、关闭行合成、消毒、按轮续跑、成功清除、开关语义均已实现且有测试（上表前段行；真实跨进程成功续跑已由新增用例实测通过）。剩余缺口两项：其一，fakeredis 与计数存储证据被误读为真实恢复证据的风险（01-review 已纠正口径）；其二，失败续跑不可自动重试，须三处合修——运行时重入 ERROR 清除（5.3，已授权）、会话层恒真返回（5.2）、失败后摘要已被扫描翻转为 `interrupted` 使下一次启动无法检出（5.4 以绑定恢复任务身份的持久化标记窄检出）。

## 3. In scope / Out of scope

### In scope

- 新增 `tests/test_ed005_task_resume_process.py`：父进程拉起同一脚本的三个阶段（阶段 A 强杀前运行、阶段 B 重启后按模式续跑、阶段 C 以正常模式重试续跑），共享同一临时 HOME/`AGX_HOME` 与磁盘存储根（本地文件后端、`SessionStore` 的 SQLite、回放账本目录、`agent_messages.json`），验强杀重启后续跑、不重复执行与失败后可重试（改动清单 5.1）。
- 条件性最小修复 `agenticx/studio/session_manager.py` `_default_resume_runner`：仅当 FR-4 的 ERROR 复现用例证实续跑以 ERROR 收尾时把恒真返回值改成看 FINAL 的判定（只修上报口径：上层不再误置 `idle`、不再重复清除已清的键）；未证实则不动生产代码（改动清单 5.2）。
- 运行时清除条件圈定修正 `agenticx/runtime/agent_runtime.py` `run_turn` finally（用户已授权扩围；仅重入 ERROR 无 FINAL 非停止非流中断时跳过清除，改动清单 5.3）。
- 重试标记与窄检出 `agenticx/studio/session_manager.py`：续跑失败后把绑定 `turn_id/run_id` 的失败标记与最新检查点同文档持久化；下一次启动且开关开启时，仅检出摘要为 `interrupted` 且标记与现存检查点身份一致的会话，每次启动至多尝试一次（改动清单 5.4）。禁止泛扫所有 `interrupted` 加锚点的会话。

### Out of scope

- ED-007 双节点接管、真 Redis 跨副本共享、选主接管：全部归 ED-007/ED-125，本规划不建双节点环境，不以 fakeredis 冒充真 Redis。
- 改续跑默认开关：单机默认关闭是既定语义（`test_resume_disabled_by_default` 锁定），开启方式是环境变量或配置，本规划只在测试子进程内显式开启，不翻转默认值（主规划非目标：不改无关默认值）。
- 挂起审批跨进程重入（ED-006）、挂起澄清跨进程唤醒（ED-011）、云端任务重派发（ED-008）：不在本规划。
- 客户端断开与结果留存（ED-008/ED-062 联验）、三端任务关联核对（ED-062）：不在本规划；本规划只证本机单实例进程边界。
- 改检查点字段、改账本事件、改关闭行文案、改服务端启动逻辑、改桌面与企业前端：不在本规划。
- 运行时正常任务与用户停止的检查点语义：正常轮次（`resume_start_round==1`，含服务端已入账轮次的同号重放路径，该路径只传 `resume_turn_id` 不传续跑轮次）以 ERROR 收尾仍清除检查点；用户停止（`saw_stop`）仍清除；有 FINAL 仍清除；流中断仍清除。本规划连同 5.3 的上报范围都不改变这些语义。
- 在会话层把续跑前的旧检查点快照回写存储来冒充「保留可恢复状态」：不做。旧快照的轮次与未决工具列表不反映续跑轮内已发生的进展，且会与运行时已关账本的运行记录冲突，恢复判定必须以磁盘上现存检查点加上下文实测为准。
- 复制客户资产、自动提交推送合并部署：不在本规划（主规划 3.2）。

## 4. 契约引用

实现主规划 C-02（对齐任务，仅针对跨端联验的记录口径部分：终态无则不得报成功）、C-01（交付记录）。

C-02 字段原样照抄：记录旁文件 `task.json`，`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。本规划不新增线上字段或接口，测试中以测试会话标识、`run_id/turn_id` 和账本事件序号作脱敏别名比对，终态口径与账本运行状态（`completed`）一致；不得把「进程重启后脚本退出码为 0」当成任务终态。

C-01 字段原样照抄：仅本地 `.rdflow/local/enterprise-delivery/ED-005/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`status` 取 `blocked|failed|passed`；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。该记录由验证人在独立复跑时写入，本规划实施范围（第 9 节）不含 `.rdflow/`，不改线上台账文件。C-03 不适用：本规划不验目标环境与模型调用配置。

## 5. 改动清单

### 5.1 `tests/test_ed005_task_resume_process.py`（新增）

- 位置：新文件；父进程测试函数 `test_sigkill_restart_resumes_without_reexecuting_tools`、`test_resume_exception_keeps_recoverable_checkpoint`、`test_resume_error_exhaustion_keeps_recoverable_checkpoint`；子脚本字符串 `_CHILD_PHASE_A` 与阶段 B/C 共用的 `_CHILD_RESUME_SCRIPT`（以环境变量 `ED005_RESUME_MODE` 取 `final`/`resolve_raise`/`llm_error` 三值分支），范式照 `tests/test_durable_turn_faults.py:458-470` 的 `_KILL_WRITER`（环境变量传根目录、`PYTHONPATH` 指仓库根、打印 `READY` 后阻塞、父进程强杀）。
- 子进程环境铁律：`HOME=<tmp_path>/home`、`AGX_HOME=<tmp_path>/.agenticx`、`ED005_ROOT=<tmp_path>` 三者同指本次测试临时根（真实家目录路径不受子进程任何默认回退触碰）；清除以 `_API_KEY`/`_ACCESS_TOKEN` 结尾的变量；续跑开关只在阶段 B/C 显式设 `AGX_RESUME_INTERRUPTED=1`。超时回收只对本测试亲生并持有的 `subprocess.Popen` 句柄操作：`finally` 中对每个自建子进程依次 `poll()` 检查、`terminate()`、`wait(timeout=10)`、仍存活才 `kill()` 再 `wait(timeout=10)`；禁止按进程名清扫、禁止向进程组广播信号、禁止收割非本测试拉起的任何进程。
- 阶段 A（强杀前进程）改之后（伪代码，存储与会话全走生产类，禁止计数替身存储）：

```python
# 子进程脚本 _CHILD_PHASE_A，环境变量 ED005_ROOT 指向 tmp_path 下的存储根
root = Path(os.environ["ED005_ROOT"])
manager = SessionManager()
manager._session_store = SessionStore(root / "sessions.sqlite")
manager._sessions_root = str(root / "sessions")
managed = manager.create(session_id="ed005-sigkill-1")
manager._session_store._save_session_summary_sync(sid, "完成两步任务",
    {"execution_state": "running", "created_at": 1.0, "updated_at": 1.0})
runtime = AgentRuntime(StubLLM([call_c1, call_c2]), managed.confirm_gate,
    checkpoint_store=CheckpointStore(), mid_turn_persist=lambda: manager.incremental_persist(sid),
    run_recorder=recorder_for_session(manager, sid, agent_id="meta"))
agent_runtime.dispatch_tool_async = marker_dispatch  # 见下方说明

async def marker_dispatch(name, args, ...):
    append_line(root / "tool_calls.jsonl", {"call_id": current_call_id})
    if current_call_id == "c2":
        manager.incremental_persist(sid)   # 检查点已在分发前写入（agent_runtime.py:7019）
        print("READY", flush=True)
        await asyncio.sleep(3600)          # 阻塞在此，等待父进程强杀
    return "ok"

async for _ in runtime.run_turn("完成两步任务", managed.studio_session, tools=[TODO_WRITE_SPEC]):
    pass
```

其中 `StubLLM` 照 `tests/test_ha_checkpoint_resume.py:134-167` 的 `_TwoToolRoundsThenFinal` 口径（第 1、2 次调用各返回一个 `todo_write` 调用 `c1/c2`，此后不再被调用，因为进程被杀）；`dispatch_tool_async` 的替身口径照 `tests/test_agent_runtime.py:324-328` 在子脚本内对 `agent_runtime.dispatch_tool_async` 赋值。模型替身与工具分发替身只存在于测试子进程内并在文件头注明：被验对象（检查点存储、会话存储、账本、续跑编排）无一处替身。

- 父进程在读到 `READY` 后先快照磁盘真实状态再强杀，断言（强杀前可观测证据）：`agent_state.json` 含 `checkpoint.round_idx == 1` 且 `pending_tool_calls[0].id == "c2"`；`tool_calls.jsonl` 两行（`c1`、`c2` 各一次）；账本最近运行状态为开放（未收尾）。随后 `os.kill(child.pid, signal.SIGKILL)`，`child.wait(timeout=10)`，断言退出码 `-signal.SIGKILL`（照 `tests/test_durable_turn_process.py:78-79`）。
- 阶段 B（重启后进程）改之后（伪代码，续跑入口不注入任何运行器）：

```python
# 子进程脚本 _CHILD_RESUME_SCRIPT，ED005_RESUME_MODE 区分三分支；ED005_ROOT 与阶段 A 相同
mode = os.environ["ED005_RESUME_MODE"]
if mode == "resolve_raise":
    def _boom(cls, **kw): raise RuntimeError("resolver boom")
    ProviderResolver.resolve = classmethod(_boom)
else:
    llm = FinalOnlyStubLLM(record_file) if mode == "final" else RaisingStubLLM()
    ProviderResolver.resolve = classmethod(lambda cls, **kw: llm)
agent_runtime.dispatch_tool_async = marker_dispatch  # 只追加标记行并返回 ok
manager = SessionManager()  # 同阶段 A 口径重接同一 sessions.sqlite 与 sessions 目录
resumed = await manager.resume_interrupted_sessions()
print("ED005_RESULT " + json.dumps({"resumed": resumed}))
```

三分支语义分工必须分开：`resolve_raise` 在运行时之外抛异常（默认运行器取模型即上抛，会话层捕获置失败，运行时从未进入，原始检查点原样保留）；`llm_error` 让替身模型首次调用抛 `RuntimeError`，运行时将其收敛为 ERROR 事件并正常耗尽生成器（不穿出异常）；`final` 为正常续跑（阶段 C 重试同样用此分支）。`FinalOnlyStubLLM` 第一次调用即返回纯文本终答并把收到的 `messages` 原样写入记录文件。阶段 B/C 用默认运行器 `_default_resume_runner`，其内部 `ProviderResolver.resolve` 在子进程内被指向替身——这是模型传输层替身，续跑编排、检查点读写、关闭行、消毒、账本续接全部走生产代码；禁止传 `runtime_runner=` 或自建计数检查点存储。阶段 B 失败分支结束后，父进程不杀临时根：同一测试函数内以新子进程再跑阶段 C（`ED005_RESUME_MODE=final`），断言重试被启动扫描重新检出、恢复完成且工具标记不增——重试成立与否以阶段 C 输出为准，不以「键还在」为准。

为什么这样分：杀进程点选在「分发已发生、结果未落盘」窗口——检查点在分发前写入（7019-7023），父进程快照后强杀，三方状态（检查点 pending、磁盘消息尾随悬空 `c2`、工具已分发标记）同时真实存在，与生产崩溃窗口同构。

### 5.2 `agenticx/studio/session_manager.py`（条件性修改，先复现再改；只修上报口径，不解决检查点保留）

- 位置：`_default_resume_runner`，锚点代码（1450 行附近的循环头与尾）：

```python
        async for event in runtime.run_turn(
            RESUME_SYSTEM_HINT, session, resume_start_round=start_round, ...
        ):
            if hub is not None:
                try:
                    await hub.publish(event)
                except Exception:
                    pass
        return True
```

- 改之前：循环无条件走完即恒 `return True`，上层 `_resume_single_session` 据此 `store.clear(session_id)` 并置 `idle`、持久化（1361-1369）。
- 改之后（仅 FR-4 复现成立时）：

```python
        saw_final = False
        async for event in runtime.run_turn(...):
            if str(getattr(event, "type", "")) == "final":
                saw_final = True
            ...
        return saw_final
```

边界必须写明：「final」为 `EventType.FINAL.value`（`tests/test_ha_checkpoint_resume.py:213` 以该值判定终答事件）。本改只让上层失败分支成立（不误置 `idle`、摘要结论不冒充成功），检查点在运行时 finally 里已被清除的事实不因它改变——ERROR 子情形的锚点保留靠 5.3。在 FR-4 复现证实前本节不动任何生产代码；仅抛异常子情形（FR-3）本来就走失败分支，复现结论写进测试文件头注释。

### 5.3 `agenticx/runtime/agent_runtime.py`（2026-12-15 用户授权扩围后实施；只改进圈定条件，不动其他分支）

- 位置：`run_turn` 的 finally 清除点（4626-4627），锚点代码：

```python
            if not fenced and store is not None and session_id and (normal_end or saw_final or saw_stream_interruption):
                store.clear(session_id)
```

- 最小修正（一处条件）：仅当本次调用是崩溃重入、且 `saw_error` 为真、`saw_final` 为假、`saw_stop` 为假、`saw_stream_interruption` 为假时，跳过本次 `store.clear(session_id)`。崩溃重入的判定只有两个窄来源，任一成立：`resume_start_round > 1`（只有默认续跑运行器传续跑轮次），或默认崩溃恢复入口显式传入的专用标志 `resume_reentry=True`（`run_turn` 新增参数，默认值假，只有 `_default_resume_runner` 传真）。不得以 `resume_turn_id` 做判定：服务端入账重放路径也传该参数（轮次仍为 1 且无标志，必须不纳入，普通首轮 ERROR 照常清除）。首轮崩溃（原检查点 `round_idx=0`）重入轮次为 1，靠标志覆盖。其余分支（正常任务、用户停止、FINAL、流中断、已抛异常穿出）清除或不清除行为逐条不变。流中断排除项不可省略：流中断事件同为 ERROR 类型且置 `saw_error`，不排除就会误留本应清除的检查点。账本已按 `failed` 关运行不动、入口覆写检查点不动，下一次启动靠保留的检查点回退锚点续跑（FR-4 阶段 C 实测这条路，须以阶段 C 真实续跑成功为准）。
- 为何不用会话层回写旧锚点替代：续跑轮内已推进的轮次与工具进展只存在于运行时每轮写下的检查点与已持久化消息里；跳过清除保留的是最新一轮检查点，会话层回写续跑前快照会把进展倒退到重入前一刻，与运行时已关账本的运行记录冲突。恢复判定以磁盘现存锚点能否带上下文重入为准，不以回写动作本身为准。
- 停工动作（授权前历史口径，2026-12-15 扩围后改为直接实施）：FR-4 的 `llm_error` 复现已成立；用户已选择自动重试并授权本文件入白名单，按上条圈定条件实施，实施后以阶段 C 实测与负例为准。超出本条条件集（如需改账本关账、入口覆写或正常任务清除）的任何发现仍先停报。

### 5.4 `agenticx/studio/session_manager.py` 重试标记与窄检出（与 5.2 同文件，授权扩围一并实施）

- 位置：`_resume_single_session` 失败分支（1369-1370 一带）、`resume_interrupted_sessions` 候选收集段（1243-1259 一带）、`SessionManager.__init__` 的实例字段段。
- 标记写法（失败时）：只对单次新读到的现存文档加标——读文档一次，现存 `checkpoint` 不存在或已完成则不写（绝不回填、绝不复活已清除状态）；现存检查点的 `turn_id/run_id` 必须与本次失败的检查点（续跑入参锚点）逐字相等（`run_id` 缺失按空字符串参与相等比较，缺失不作通配：一方有值一方缺失即不相等）才写；只往原样读回的文档上加 `resume_retry` 兄弟键（`turn_id/run_id/round_idx` 取自现存检查点，不改 `checkpoint` 值、不二次读回拼装），禁止把先读到的模型对象序列化回去覆盖可能更新的状态——失败前若新一轮次已写入检查点、或失败时检查点已清除，两种情形都不贴标、不复活。同文档兄弟键对现行 `CheckpointStore.load` 无影响（只读 `checkpoint` 键）；运行时下一次正常写入整文档替换时标记自动消失，新一轮检查点身份亦与标记不符，双保险。
- 窄检出（下一次启动）：开关开启时，在现有扫描结果外追加一类候选——摘要 `execution_state == "interrupted"`、同文档 `resume_retry.turn_id` 与现存检查点 `turn_id` 非空相等、`run_id` 两侧严格相等（缺失不作通配）、检查点状态非 `completed`。进入单会话恢复之前还须以实际续跑锚点复核：`load_resume_anchor` 返回的 `turn_id/run_id/round_idx` 必须与标记三元组逐项相等（`run_id` 缺失按空字符串相等，两侧缺失才算一致，一侧缺失即不一致），不一致直接跳过不计尝试——账本投影在标记所指检查点之前命中别的任务时必须在此挡下。无标记、身份不符、已完成、锚点不符一律不入。禁止把条件放宽为「所有 interrupted 加锚点」。
- 每启动至多一次：管理器实例持有已尝试会话集合，本次调用内每个会话至多进入单会话恢复一次；同进程内重复调用续跑入口不得对同一失败会话再次尝试。新进程实例集合为空，靠标记重新检出恰一次。
- 旧标记失效面：成功路径清整文档（标记消失）；新轮次入口写整文档替换（标记消失且身份不符）；用户停止与流中断的运行时清除使检查点为空（无标记可写、检出时无锚点）；已完成任务检查点为空。任一面成立时旧标记都不得让任务重跑。

## 6. FR / NFR / AC

- **FR-1**：WHEN 真实子进程完成一轮工具调用并分发第二轮后被 SIGKILL，THEN 新进程在 `AGX_RESUME_INTERRUPTED=1` 下于启动续跑入口恢复同会话，从 `checkpoint.round_idx + 1` 轮重入，检查点 `run_id/turn_id` 保持不变，续跑以终答收尾；恢复全程读写同一磁盘存储根，不经任何模拟存储。
  - AC-1.1：`tests/test_ed005_task_resume_process.py::test_sigkill_restart_resumes_without_reexecuting_tools`，断言父进程快照的 `pending_tool_calls[0].id == "c2"` 与 `round_idx == 1`、阶段 B 输出 `resumed == ["ed005-sigkill-1"]`、账本事件含 `run_resumed` 且出现轮次序号等于 2 的 `round_started`、末运行状态 `completed`；构造数据为阶段 A 脚本回放的两轮 `todo_write` 调用（`c1/c2`）与临时目录存储根。
- **FR-2**：WHEN 续跑重入，THEN 已有结果的 `c1` 工具行原样保留在上下文，悬空的 `c2` 得到「结果未知」关闭行（已发出集合判定）且配对合法，任何工具分发计数在重启后不增加——`c1` 与 `c2` 的标记行各保持一行（`c1` 已完成不重做，`c2` 已发出不重发）。
  - AC-2.1：`tests/test_ed005_task_resume_process.py::test_sigkill_restart_resumes_without_reexecuting_tools`，断言阶段 B 模型收到的消息中存在 `tool_call_id == "c2"` 且内容含 `OUTCOME_UNKNOWN_CONTENT` 首句的行、存在 `c1` 的真结果行、无任何 `tool_calls` 悬空（收集全部 assistant 的调用 id 与 tool 行 id 做集合差断言为空）、重启后 `tool_calls.jsonl` 仍为两行且调用 id 顺序为 `[c1, c2]`。
- **FR-3**（抛异常路径）：WHEN 续跑在运行时之外失败（阶段 B 以 `resolve_raise` 让模型解析上抛、运行时从未进入），THEN 原始检查点逐字保留、会话不冒充成功，且下一次启动仅凭 5.4 的同文档失败标记（身份与现存检查点一致）被窄检出并以阶段 C 真实续跑完成：`resumed` 首轮不含该会话，检查点可经 `CheckpointStore.load` 读回且 `turn_id/run_id/round_idx/pending_tool_calls` 与强杀前快照逐项相等，阶段 C 输出 `resumed == ["ed005-sigkill-1"]` 并以终答收尾，工具标记仍为 `[c1, c2]` 各一行。
  - AC-3.1：`tests/test_ed005_task_resume_process.py::test_resume_exception_keeps_recoverable_checkpoint`，阶段 B 模式 `resolve_raise`、阶段 C 模式 `final` 同临时根连跑，断言点：首轮 `resumed == []`；读回检查点四字段与快照相等（不只看键存在）；阶段 C 的 `resumed` 命中、模型收到消息配对无悬空调用、标记文件行序不变、成功后检查点 cleared 且摘要 `execution_state == "idle"`；该子情形不依赖 5.2/5.3 任何生产改动，现行代码应直接通过，不通过先报停查子进程环境与扫描口径，不顺手改运行语义。
- **FR-4**（ERROR 正常耗尽路径）：WHEN 续跑以 ERROR 事件无 FINAL 正常耗尽（阶段 B 模式 `llm_error`，生成器不抛异常穿出），THEN 运行时按 5.3 圈定条件保留最新检查点、会话层按 5.2 报失败并按 5.4 写绑定标记，下一次启动重试成功、不重做已完成与已发出步骤；本条以阶段 C 实测为准，不得以标记或键存在单点断言代替。
  - AC-4.1：`tests/test_ed005_task_resume_process.py::test_resume_error_exhaustion_keeps_recoverable_checkpoint`，阶段 B 模式 `llm_error`、阶段 C 模式 `final` 同临时根连跑，断言点：首轮 `resumed == []` 且执行状态为 `interrupted` 不是冒充成功态；检查点可经 `CheckpointStore.load` 读回且 `turn_id/run_id/round_idx` 与入口检查点一致（入口覆写已把 `pending_tool_calls` 清空，此处只锁轮次与身份，不锁该列表），同文档 `resume_retry` 三字段与读回检查点一致；阶段 C 被窄检出并真实续跑到 FINAL、`c2` 恰一条工具行（关闭行常量二选一，取决于失败轮是否已把关闭行落盘）、配对无悬空、标记行序 `[c1, c2]` 不变、成功后整文档清除无残留标记。断言在收集完三阶段观测后统一执行，不因中途失败提前丢弃后阶段观测。
  - AC-4.2：`tests/test_ed005_task_resume_process.py::test_resume_stop_and_stream_clear_checkpoint`，在真实子进程内以重入轮次分别跑用户停止（`should_stop` 恒真、目标文案为停止文案）与流中断（流式输出后断开、事件带流中断 detector），断言两情形事件收尾后检查点均被清除、无重试标记残留；同文件 `tests/test_ed005_task_resume_process.py::test_resume_error_at_first_round_retries_next_startup` 覆盖首轮崩溃（原检查点 `round_idx=0`）：强杀快照轮次为 0、普通 ERROR 无标志时清除、带崩溃重入标志时保留且下一次启动凭标记完成、工具标记单行不增；并复跑 `tests/test_ha_checkpoint_resume.py::test_checkpoint_written_per_round_and_cleared_on_final` 与 `tests/test_ha_checkpoint_resume.py::test_checkpoint_cleared_on_plain_text_turn`，断言正常轮次 FINAL/纯文本收尾仍清除检查点。普通任务、用户停止、流中断语义以本条为界。
- **FR-5**：WHEN 未设 `AGX_RESUME_INTERRUPTED` 且非 HA 模式，THEN 续跑入口直接返回空、不触碰已中断会话；WHEN 会话无检查点锚点，THEN 跳过不报错。两条开关语义不因本规划改变；5.4 的窄检出同样受开关 gate 约束，开关关闭时不检出、不写候选。
  - AC-5.1：复跑既有 `tests/test_ha_checkpoint_resume.py::test_resume_disabled_by_default` 与 `tests/test_ha_checkpoint_resume.py::test_resume_skips_sessions_without_checkpoint`，断言均为 `resumed == []` 且注入的运行器从未被调用。
- **FR-6**（标记身份绑定负例与每启动至多一次）：WHEN 盘上检查点已完成、标记与检查点身份不符、无标记、或标记对应的轮次已由新一轮任务取代，THEN 下一次启动不检出该会话、模型替身不被调用；同一进程内对同一失败会话重复调用续跑入口，THEN 至多真实尝试一次。
  - AC-6.1：`tests/test_ed005_task_resume_process.py::test_retry_marker_negative_cases`，在临时根种子盘（摘要 `interrupted`、真实检查点文件与标记文件）逐情形断言：身份相符的对照情形被检出恰一次；`turn_id` 不符、`run_id` 不符、检查点 `completed`、无标记四情形 `resumed == []` 且阶段模型记录文件不存在；新轮次情形以新检查点整文档覆写后断言同样不检出。
  - AC-6.2：`tests/test_ed005_task_resume_process.py::test_retry_marker_attempted_once_per_process`，同一子进程连续两次调用续跑入口（首次以 `llm_error` 失败并写标记），断言模型首调计数在第二次调用后不增加、标记仍在、检查点仍可读；随后新进程 `final` 模式检出并完成。
  - AC-6.3：`tests/test_ed005_task_resume_process.py::test_retry_marker_never_tags_other_turn`，子进程内以真实单会话恢复钩子分别构造「失败返回前已写入新一轮检查点」「失败返回前检查点已被清除」「新一轮写入后抛异常」三情形，断言现存检查点不被改写、不被复活、无 `resume_retry` 标记；同文件 `tests/test_ed005_task_resume_process.py::test_retry_anchor_mismatch_skips` 构造账本开放运行投影出另一任务锚点、以及检查点缺 `run_id` 而标记有值和标记缺 `run_id` 而检查点有值两情形，断言均不检出、模型替身不被调用。
- **NFR-1**：解释器与平台口径：测试命令一律用合规解释器 `python3.12`（第 7 节），新测试仅在 POSIX 平台跑必测用例（`sys.platform == "win32"` 时 `skip`，照 `tests/test_durable_turn_process.py:24` 口径），POSIX 必测被跳过一律不得记通过；子进程一律使用临时 `HOME` 与 `AGX_HOME`（5.1），读 `READY`、等待退出与回收均带超时（各 10 秒），超时只回收本测试亲生持有的子进程句柄（5.1），禁止按进程名清扫；全程无网络（子进程环境清除以 `_API_KEY/_ACCESS_TOKEN` 结尾的变量，照 `tests/test_durable_turn_process.py:37`）；新测试文件内禁止出现 fakeredis 与自建计数检查点存储的导入。
- **NFR-2**：本白名单内不改 `agenticx/runtime/checkpoint.py`、`agenticx/studio/server.py` 的任何代码；`agenticx/runtime/agent_runtime.py` 只允许按 5.3 经用户授权后的圈定条件修改，授权前一字不动。若实施中发现必须动 `server.py`，先停下报告（该文件顶层导入敏感，改后须按 AGENTS.md 冷启动冒烟，本规划不授权顺手修改）。

## 7. 测试命令

运行前无外部准备：测试在临时目录自建存储根与临时 `HOME`/`AGX_HOME`，子进程从仓库根以 `subprocess.Popen([sys.executable, "-c", 脚本], env=...)` 拉起（解释器即第 7 节的合规解释器，子进程与父进程同版本），环境含 `PYTHONPATH=<仓库根>`、`ED005_ROOT=<tmp_path>`。解释器口径：`pyproject.toml` 要求 `requires-python >= 3.10`；起草机上裸 `python3` 为 3.9.6 不合规，禁用；一律使用本机可用的 `python3.12`（起草时核实为 Python 3.12.12，路径 `~/.local/bin/python3.12`）。在仓库根执行：

```bash
python3.12 -m pytest tests/test_ed005_task_resume_process.py -q -rs
python3.12 -m pytest tests/test_ha_checkpoint_resume.py tests/test_ledger_resume_recovery.py tests/test_smoke_interrupted_closers.py tests/test_replay_ledger_resume_anchor.py tests/test_durable_turn_process.py -q -rs
```

期望：第一条新增三条用例在 POSIX 平台全过、无一跳过（`-rs` 输出中不得出现本文件用例的 `SKIPPED`；在非 POSIX 平台的跳过不得记通过，交付记录按 C-01 记 `blocked`）；第二条既有五套件保持原状全过，其中 `tests/test_durable_turn_process.py` 的打包参数化用例在未设 `AGX_TEST_MACOS_SERVER` 时跳过属于既有口径，不计为本规划跳过。FR-4 的 `llm_error` 子情形已实测失败（运行时清检查点加恒真返回），5.2 至 5.4 落地后须以阶段 C 与 FR-6 负例全绿为准，不得删用例或放宽阶段 C 断言凑绿；失败时先看父进程保留的阶段快照断言（哪一步的磁盘状态与预期不符）。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/test_ed005_task_resume_process.py tests/test_ha_checkpoint_resume.py tests/test_ledger_resume_recovery.py tests/test_smoke_interrupted_closers.py tests/test_replay_ledger_resume_anchor.py -q -rs`，且输出中 `tests/test_ed005_task_resume_process.py` 无跳过记录、退出码为 0。

## 8. 回滚方式

三层独立回退，互不牵连：其一，行为回退——设 `AGX_RESUME_INTERRUPTED=0`（或删配置 `runtime.resume_interrupted` 并确保非 HA 模式），服务启动不再创建续跑任务、窄检出也不发生，行为与实施前一致，后端数据目录无需迁移；其二，代码回退——5.2（`_default_resume_runner` 返回值判定）、5.3（`run_turn` finally 圈定条件）、5.4（标记写入、窄检出与每启动至多一次集合）各自单独回滚，每处只限对应函数段，不得连带回退新增测试来掩盖失败，正常任务清除行为回退后与改动前逐字一致；其三，测试回退——删除 `tests/test_ed005_task_resume_process.py` 即恢复到实施前测试基线。数据兼容：检查点与账本文件格式零改动（5.3 只改清除时机、不改字段；5.4 的标记是同文档兄弟键，旧代码的 `load` 只读 `checkpoint` 键、旧代码的整文档写入会自然冲掉标记，回退后已生成的 `agent_state.json`/账本目录可被旧代码正常读取）。交付记录按 C-01 保留旧记录、重测另写新记录，退回前一已验版本。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/test_ed005_task_resume_process.py
agenticx/studio/session_manager.py
agenticx/runtime/agent_runtime.py
```

- 不得碰的文件或函数：`agenticx/runtime/checkpoint.py`（`AgentCheckpoint` 字段、`CheckpointStore` 语义、续跑开关默认值）、`agenticx/studio/server.py`（顶层导入与启动续跑触发段）、`agenticx/runtime/interrupted_closers.py`（关闭行文案与判定集合）、`agenticx/runtime/coordination/*` 与选主逻辑（ED-007）、`agenticx/studio/storage/*`（后端接线）、`desktop/` 与 `enterprise/` 任何文件。
- `agent_runtime.py` 只允许改 `run_turn` finally 的清除条件这一处（5.3 圈定谓词）与 `run_turn` 签名新增默认假的 `resume_reentry` 标志参数及其在 `_default_resume_runner` 的单点传值，不得改检查点写入三处调用点、不得改 `saw_stop`/`saw_stream_interruption` 采集、不得改账本关账分支、不得以 `resume_turn_id` 替代该标志；超出该处一律停工上报。
- `session_manager.py` 只允许改 `_default_resume_runner` 返回值判定与标志传值、`_resume_single_session` 失败分支的标记写入、`resume_interrupted_sessions` 的窄检出与每启动至多一次集合、`SessionManager.__init__` 的对应实例字段；窄检出谓词必须同时含摘要 `interrupted`、标记身份与现存检查点逐字一致、非 completed 三项且入恢复前复核实际锚点三元组，禁止泛扫所有 `interrupted` 加锚点的写法；标记写入只读一次现存文档并仅附加兄弟键，禁止用入参旧检查点对象回填 `checkpoint` 值，禁止二次读回拼装覆盖。
- `_default_resume_runner` 与运行时圈定条件的任何改动都必须以 FR-4 复现用例（已实测失败）的观测为前置证据；5.2 单独不构成 FR-4 通过证据，阶段 C 实测与 FR-6 负例为准。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
