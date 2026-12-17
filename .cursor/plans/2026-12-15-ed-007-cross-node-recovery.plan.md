# ED-007 跨节点故障恢复

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树（07-integration）分支 `integration/enterprise-delivery` 与源码树（01-runtime，`feat/ed-runtime` 已 `git merge --ff-only` 到同一提交）同为提交 `5a11a104a8f188a1b542a713388a261ed0b32800`，2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

执行节点故障时，在线任务自动迁到其他节点续跑：持有回合的节点死亡后，另一台仍在运行的节点无需重启即经既有会话锁租约与共享检查点接管该回合，在下一轮续跑且不重执行已派发未答的工具；双幸存者并发接管至多一个真正续跑。真实双机/真 Redis 证据不在离线条内宣称，记 blocked 待现场。

## 2. 根因与证据

对应主规划 G-02（产品执行和恢复待实证）。口径以 `../wave0/01.md` ED-007 行（B需补：跨节点恢复要素齐备但均为 fakeredis/单测证据，无双进程双节点真实切换复验）与 `../wave0/01-review.md` 第 5 行优先：005 先验单实例中断恢复，再用双节点环境验 007 的实际任务自动接管；「调度选主测试不是任务迁移证明」。静态考证结论：接管所需的锁租约、共享检查点与启动续跑真实存在（`coordination/bus.py:5-8` 已写明「持有者崩溃经 TTL 释放锁，另一副本可接管，见 Plan B 续跑」），缺的不是新控制面，而是三处精确机制：热备节点无周期触发、续跑入口未先抢会话锁、跨节点候选发现依赖本机 session 索引（见下表第 5–7 行）。本条只补前两处最小实现，第三处记 blocked，不得新造索引面冒充已通。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 会话锁租约接管真实存在：`SET NX PX` + 心跳续租（GET 比对后 `PEXPIRE`，非 Lua，残余race 已注释）+ epoch token 写栅栏；持有者停心跳后租约过期，另一客户端才可重抢 | `agenticx/runtime/coordination/redis_bus.py` 的 `RedisBus`、`acquire_session_lock`、`RedisSessionLock._heartbeat_loop/renew`；`coordination/write_fence.py` 的 `FencedWriteError/bind_session_fence` | 162、219、86 至 103、21、25 |
| 既有锁接管证据是双客户端共一个 FakeServer 的离线合成：取消心跳模拟持有者崩溃，TTL 前他方抢锁为 None、过期后可抢 | `tests/test_ha_coordination_bus.py` 的 `_make_redis_pair`、`test_redis_lock_lease_takeover` | 33 至 45、122 至 137 |
| leader 选主只证明自动化调度单 firer，不是任务迁移：`LeaderGate` 在 `__leader_automation__` 锁上竞选，`ServerAutomationScheduler.tick` 非 leader 直接返回；崩 leader 后幸存者接管的双 gate 合成已绿 | `agenticx/runtime/coordination/leader.py` 的 `LeaderGate`（`_campaign_loop/am_i_leader`）；`agenticx/studio/automation_scheduler.py` 的 `tick`；`tests/test_ha_scheduler_leader.py` 的 `test_leader_election_single_firer_and_takeover` | 25、70、164 至 166、211 至 244 |
| 检查点在 HA 模式可跨副本共享：经存储后端的 agent_state 通道落盘（Redis 后端键 `sess:{sid}:agent_state`、栅栏 SET），`_redis_ha_mode` 以 `AGX_HA_MODE=redis` 或 `AGX_STORAGE_BACKEND=redis` 判定；HA 下续跑锚只认检查点、不认本机 replay ledger | `agenticx/runtime/checkpoint.py` 的 `CheckpointStore`、`_redis_ha_mode`、`load_resume_anchor`、`resume_interrupted_enabled`（HA 默认开、否则默认关）；`agenticx/studio/storage/redis_backend.py` 的 `RedisSessionStorage`；`agenticx/studio/storage/factory.py` 后端选择 | 62、153 至 157、160 至 176、130 至 150、54、79 至 82 |
| 缺口一（热备触发缺失）：续跑只有一个调用点——服务启动时在 lifespan 里 `create_task(manager.resume_interrupted_sessions())`；已在运行的幸存节点没有任何周期扫描，同节点死亡后任务要等幸存者重启才续跑 | `agenticx/studio/server.py` 启动续跑块（全仓唯一调用点）；`agenticx/studio/session_manager.py` 的 `resume_interrupted_sessions/scan_interrupted_sessions` | 2026 至 2029、1227、1175 |
| 缺口二（续跑入口未抢锁）：`resume_interrupted_sessions` 全程不调既有 `acquire_session_run_lock`，防重仅靠进程内 `_resume_attempted_sids`（每进程一份）与写栅栏；双幸存者同时进入 runner 有双跑窗口。`scan_interrupted_sessions` 还会把本机活回合的 `running` 翻成 `interrupted`，扫掠不得盲调它 | `session_manager.py` 的 `acquire_session_run_lock`（新回合用）、续跑主体与 `_resume_single_session`（sanitize 后在 `round_idx+1` 重入、关闭未答工具、不重执行）、`_retry_marker_candidates` | 1000 至 1022、1227 至 1406、1463 |
| 缺口三（候选发现未共享，blocked）：扫描行源是本机 SQLite session 索引（`~/.agenticx/memory/sessions.sqlite`），`CheckpointStore` 只有按 sid 的 `load` 无枚举，Redis 侧亦无检查点索引键；两节点不同 HOME 时幸存者根本枚举不到死者的搁浅 sid | `agenticx/memory/session_store.py` 的默认路径与 `_list_latest_sessions_sync`；`checkpoint.py` 的 `CheckpointStore.load`；`redis_backend.py` 的 `_session_key` | 35、963、103、140 |
| durable_jobs 的跨「节点」再认领只在同一 SQLite 文件成立：CAS `claim` 接受排队/已调度或租约过期者，`heartbeat` 丢租即 abort；双实例共一文件即双 worker，异机异盘不共享 | `agenticx/runtime/durable_jobs/store.py` 的 `DurableJobStore`（默认 `~/.agenticx/durable_jobs.sqlite`）、`claim/list_claimable/heartbeat`；`tests/test_durable_jobs_lease.py` 的过期再认领与心跳丢失用例 | 57、28、179、158、237；86、112 |
| 企业 Worker 是「云端下发、本机执行」：`run_once` 先设备级 heartbeat 再 claim，长任务 `_execute` 期间无心跳续租，`_complete/_fail` 收尾；节点中途死亡后云端何时超时重派不在本树（服务端在门户面） | `agenticx/runtime/enterprise_worker.py` 的 `EnterpriseWorker`、`run_once/_heartbeat/_claim/_execute/_complete/_fail`；`tests/test_enterprise_worker.py` 的 heartbeat/claim 用例（假 HTTP） | 367、448、708、729、744；240、263 |

结论：本条只做两件生产改动——给续跑加「先抢会话锁」的入口门（复用 `acquire_session_run_lock`），并在服务 lifespan 加周期扫掠调用既有续跑候选逻辑（幸存者不重启即接管）；不新增 leader、不碰选主与调度。候选发现依赖共享 session 索引（本条合成以同 tmp 索引/同 sessions_root 模拟共享卷拓扑）是显式前提，Redis-only 拓扑下的跨节点发现与真双机证据整段 blocked。

## 3. In scope / Out of scope

### In scope

- 扫掠入口（见 5.1）：`SessionManager` 新增一次扫掠方法，先按既有行源与 retry-marker 取候选、跳过本机活回合，再逐 sid 抢会话锁（抢到才进既有 `_resume_single_session`），抢不到或本机开关关闭即跳过。
- 周期触发（见 5.2）：`server.py` lifespan 在既有启动续跑块旁加后台扫掠任务，开关与启动续跑共用 `resume_interrupted_enabled()`，间隔由环境变量可调。
- 离线合成迁移证据（见 5.3）：双 manager/双 bus/双检查点存储共一个 FakeServer 与同一 tmp session 索引，杀「节点 A」不释放锁，节点 B 不重启扫掠接管；含锁存活不接管、双幸存者只跑一个、本机活回合不误伤、开关关闭不续跑四组。
- durable_jobs 同库双实例再认领钉死（见 5.4，预期零生产改动）与企业 Worker 既有 claim 路径引用（见 5.5 分账，不冒充节点迁移）。

### Out of scope

- 真 Redis、真实双机/双容器、`kill -9` 后端到端迁移（离线条外，5.5 现场协议，记 blocked 前不得宣称）。
- Redis 检查点索引/共享 session 索引改造（缺口三，须另立存储面计划；本条共享卷前提见第 4 节）。
- 挂起确认/澄清的跨节点唤醒（ED-006/011 各归其条；本条只接管 `in_progress` 检查点回合）。
- 自动化调度、leader 选主、cron 语义（ED-015 面，本条只引用其证据分账）。
- 企业服务端任务租约超时与节点死亡重派（门户面，不在本树 §9 范围内）。
- durable_jobs 换共享存储后端（Redis/PG 版 store 另立条，本条同库证据不外推）。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；阶段记录只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-007`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 必须分段写明四项结论：锁接管与热备扫掠、检查点续跑语义、durable 同库再认领、企业派发跨节点分项；任一分项未验整条上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。现场双机时 `session_ref` 为会话脱敏别名、`task_ref` 为节点别名对（死节点别名→接管节点别名），`event_refs` 按序记录检查点落盘、锁过期、幸存者抢锁、续跑轮次、FINAL 与检查点清零的证据引用；离线合成不写 C-02、不以假 sid 冒充节点别名。
- 现状与验收分账口径：现状只记录代码事实——锁租约可接管、检查点 HA 可共享、启动续跑存在、扫掠触发与续跑抢锁缺失、durable 同库可再认领、企业 claim 为设备心跳加一次性认领。验收要求另行判定——「自动迁到其他节点」成立须同时有：幸存者未重启、同回合在幸存者续跑至 FINAL、已派发未答工具未重执行、双幸存者至多一个 runner。选主单 firer 绿、启动续跑绿、单机检查点往返绿、fakeredis 双客户端绿均不得单独记为迁移成立。
- 前提与待决面（本条内生效）：① 拓扑前提——候选发现需两节点共享 session 索引与 sessions_root（共享卷），Redis-only 共享（异 HOME）枚举不到死者 sid，记缺口三 blocked，须另立索引面计划，不在本条补键设计；② 扫掠间隔默认值由实施在 5.2 按既有环境变量口径定（建议 15 秒）并回填本节，运维可覆盖；③ 启动续跑路径本条不改（只给新增扫掠加锁门），双节点同时启动同扫一 sid 的竞态残余风险如实登记、由写栅栏与 retry-marker 语义兜底，不得宣称已消除；④ 企业服务端任务租约时长与重派语义待门户面考证，本条不预设。

## 5. 改动清单

### 5.1 扫掠入口与续跑抢锁门（生产改动，`agenticx/studio/session_manager.py`）

- 位置：`SessionManager.resume_interrupted_sessions`（1227）与 `acquire_session_run_lock`（1000）之间新增方法 `recover_stranded_sessions_once`。
- 签名定死：`async def recover_stranded_sessions_once(self, *, runtime_runner=None, checkpoint_store=None) -> list[str]`，转发给既有 `_resume_single_session(sid, checkpoint, store, runtime_runner=runtime_runner)`（1305）；默认存储为 `CheckpointStore()`（与 1253 同口径），测试经 `checkpoint_store` 参数注入双实例共享的假存储（镜像 `load_resume_anchor` 的 `checkpoint_store` 注入参，`checkpoint.py:163`）。
- 改之后（伪代码，候选与翻转语义复用既有方法，不新造存储 API）：

```python
if not resume_interrupted_enabled():
    return []
store = checkpoint_store or CheckpointStore()
candidates = ordered_union(
    [sid for row in self._iter_running_session_rows_for_scan() ...],   # 1210，peer 仍 running
    self._retry_marker_candidates(store),                              # 1463，interrupted+marker
)
resumed = []
for sid in candidates:
    if sid in self._resume_attempted_sids:
        continue
    managed = self.get(sid, touch=False)
    if managed is not None and managed.execution_state == "running":
        continue          # 本机活回合：同 owner 重入锁会假成功（redis_bus.py:238），必须先跳
    checkpoint = load_resume_anchor(sid, sessions_root=self._sessions_root, checkpoint_store=store)
    if checkpoint is None or checkpoint.status == "completed":
        continue
    lock = await self.acquire_session_run_lock(sid)
    if lock is None:
        continue          # peer 仍持锁（租约未过期）或他方已抢：本轮不接管
    self._resume_attempted_sids.add(sid)
    try:
        ok = await self._resume_single_session(sid, checkpoint, store, runtime_runner=runtime_runner)
    except Exception:
        _log.exception("recovery sweep resume failed session=%s", sid)
        ok = False
    finally:
        await lock.release()
    if ok:
        resumed.append(sid)
return resumed
```

- 有意不调用 `scan_interrupted_sessions`（1175 会把含本机活回合在内的 running 行翻成 interrupted）；候选行源只读不翻转，被本机过滤与锁门拦下的行原样留待下轮。`runtime_runner` 注入参镜像 1230 既有缝，生产默认走 `_default_resume_runner`。锚点代码：`acquire_session_run_lock` 返回 None 的既有语义（1000 至 1022），不改 `coordination/*` 任何文件。

### 5.2 周期扫掠后台任务（生产改动，`agenticx/studio/server.py`）

- 位置：lifespan 内既有启动续跑块（2026 至 2029）之后、`enterprise_worker_task` 块（2033 起）之前。
- 改之后：同一开关下追加后台任务，循环体镜像自动化调度运行循环的容错口径（`automation_scheduler.py:155-160` 的 try/except 后 sleep），单轮异常只记 debug 不打死服务：

```python
if resume_interrupted_enabled():
    sweep_task = asyncio.create_task(_recovery_sweep_loop(manager))
    app.state.recovery_sweep_task = sweep_task
# _recovery_sweep_loop: while True: await manager.recover_stranded_sessions_once();
#   await asyncio.sleep(interval)  # AGX_RECOVERY_SWEEP_INTERVAL_SEC，float 解析失败回默认 15
```

- 关停：`yield` 后既有 drain 块（2049 起）前先 `cancel` 该任务并吞 `CancelledError`，镜像 `LeaderGate.stop` 的收口口径（`leader.py:57-65`）。不开新 leader：互斥由逐 sid 会话锁承担（双幸存者同扫至多一锁，与选主无关），且不耦合自动化 gate 的创建条件（2000 至 2017，后者关时扫掠仍须可用）。

### 5.3 离线合成迁移测试（新增 `tests/test_ha_cross_node_recovery.py`）

- 位置：新文件。夹具口径镜像既有两套：双 bus 共一 FakeServer 照抄 `test_ha_coordination_bus.py:33-45` 的 `_make_redis_pair`；双检查点存储共一 FakeServer 照抄并扩 `test_ha_checkpoint_resume.py:50-57` 的 `_redis_store`（两实例各持 `FakeRedis(server=同一FakeServer)` 的 `RedisBackend`，经 `SyncStorageFacade(RedisSessionStorage(...))` 包 `CheckpointStore`）；种子数据照抄 `_seed_crashed_session`（280 至 326：两步任务消息、第二轮悬空 `c2`、summary `running`)。
- 双 manager 构造定死：`SessionManager()` 各两份，`_session_store` 为同一 tmp 文件路径的两个 `SessionStore` 实例（共享卷模拟）、`_sessions_root` 同一字符串、`_bus` 分别为双 bus、`_instance_id` 各异（属性名以 `acquire_session_run_lock` 内 `self._instance_id` 为准，1000 至 1011）；`AGX_RESUME_INTERRUPTED=1`（既有口径，`test_ha_checkpoint_resume.py:330`）。
- 用例一（热备接管）：节点 A 经 `bus_a.acquire_session_lock(sid, ttl_ms=400)` 持锁模拟活回合，再取消其心跳任务且不释放（镜像 `test_ha_coordination_bus.py:122-137` 的崩溃模拟）；检查点以 `round_idx=2, status=in_progress, pending=[c2]` 存入共享假存储。B 在租约未过期时 `recover_stranded_sessions_once(runtime_runner=fake)` 返回 `[]` 且 fake 未调用；`asyncio.sleep(0.6)` 后再扫，返回 `[sid]`、fake 收到 `checkpoint.round_idx==2`，且 fake 内断言其 `managed.studio_session.agent_messages` 无悬空 tool_calls（镜像 365 至 377 的配平断言），成功后两节点存储的 `load(sid)` 均为 None、B 的 managed `execution_state == idle`。
- 用例二（双幸存者）：另播种 `sid2` 并令其锁过期，B、C 两 manager 以 `asyncio.gather` 并发扫掠，断言 fake runner 总调用次数恰为 1、两边返回合并恰含一个 sid。
- 用例三（本机活回合不误伤）：给 B 本地一个 `execution_state=running` 的 managed 且 B 持其锁，B 扫掠不调用该 sid 的 runner、不翻转其状态。
- 用例四（开关关闭）：`AGX_RESUME_INTERRUPTED=0` 时（口径镜像 `test_ha_checkpoint_resume.py:489`）扫掠返回 `[]`。
- 期望全部独立字面量（sid、round_idx、pending id）；同步等待只用既有短 TTL 加 `asyncio.sleep` 口径，不引真实时钟等待服务。

### 5.4 durable_jobs 同库再认领钉死（补测试，预期零生产改动，`tests/test_durable_jobs_lease.py`）

- 位置：既有文件末尾新增用例。两实例 `DurableJobStore(db_path=同一 tmp 文件, clock=同一 FakeClock.now)`（夹具口径 20 至 43）：A 建 job 并 `claim(worker_id=w1, lease_seconds=10)`；B 立即 `claim(w2)` 为 None；`clock.advance(11)` 后 B 的 `list_claimable()` 含该 job 且 B `claim(w2)` 成功、新 `lease_id` 与首个不同；A 以旧 lease 调 `heartbeat(..., on_lost_lease=回调)` 触发回调并抛 `LostLeaseError`（口径镜像 112 至 131）。
- 本节只证明「同一 SQLite 文件被第二 worker 再认领」；异盘无共享存储的跨机再认领不在本条，失败时只如实报 failed、不扩改 `store.py`。

### 5.5 企业派发分项与现场协议（无仓库文件改动）

- 离线分账：`test_enterprise_worker.py:240/263` 已证设备心跳后 claim 与 claim→本机执行→complete；本条只引用该结论，其 `reason` 分项记「节点死亡中途重派未验、服务端租约不在本树」为 blocked，不新增冒充用例、不改 `enterprise_worker.py`。
- 现场协议（5.3 与 5.4 全绿后才执行，证据落 `.rdflow/local/enterprise-delivery/ED-007/<当前完整提交SHA>/`，含 `task.json`、`onsite-evidence.md` 与双端日志）：真 Redis 同网两节点各以异 `instance_id` 起服务且共享 session 索引卷 → A 执行中 `kill -9` → 无人重启 B，B 在扫掠间隔内抢锁并续跑同 sid 至 FINAL、检查点清零、pending 工具 id 集合与 A 派发侧一致且副作用计数未增 → A 若短暂复活同扫不得双跑。证据正文须逐字包含机检标记 `ED-007` 与 `terminal_state` 各至少一次；无真环境时本分项记 blocked，不写 passed 记录。

## 6. FR / NFR / AC

- **FR-1**：WHEN 持锁节点死亡且租约过期、检查点在共享存储、幸存者未重启，THEN 幸存者扫掠接管该 sid 并在 `round_idx+1` 续跑至成功清除检查点。
  - AC-1.1：`tests/test_ha_cross_node_recovery.py` 用例一断言过期前扫掠为空、过期后返回 `[sid]` 且 fake runner 收到 round 2 检查点、清零与 idle；命令 `python3 -m pytest tests/test_ha_cross_node_recovery.py tests/test_ha_coordination_bus.py tests/test_ha_checkpoint_resume.py tests/test_ha_scheduler_leader.py tests/test_durable_jobs_lease.py tests/test_enterprise_worker.py -q`。
- **FR-2**：WHEN 两幸存者并发扫掠或 peer 锁仍存活，THEN 至多一个 runner 真正进入续跑、存活期零接管。
  - AC-2.1：同文件用例二断言 gather 后 runner 调用总数恰 1；用例一前半断言租约存活期返回 `[]`。
- **FR-3**：WHEN 回合被异节点续跑，THEN 已完成轮次保留、已派发未答工具被关闭标注而非重执行。
  - AC-3.1：fake runner 内断言上下文 tool_calls 与 tool 结果配平（无悬空）、pending 的 `c2` 已有对应 tool 结果行，且全程无真实工具执行入口被调用（runner 为注入假者，执行面以检查点 round 与配平为准）。
- **FR-4**：WHEN durable job 的 worker 死亡使租约过期且新旧 worker 共同一 SQLite 文件，THEN 新 worker 可再认领、旧 worker 心跳被 abort。
  - AC-4.1：`tests/test_durable_jobs_lease.py` 新增双实例用例按 5.4 断言四点（存活期 None、过期可领、lease 不同、旧心跳 abort）。
- **FR-5**：WHEN 企业 Worker 节点执行中途死亡，THEN 云端任务被超时重派到他节点且结果不丢（当前 blocked：重派语义在门户服务端，本树无入口）。
  - AC-5.1：本条 C-01 `reason` 企业分项记 blocked 并引 `enterprise_worker.py:744` 执行期无续租与既有 263 用例仅证本机收尾；5.5 现场以服务端重派证据验收前不得记 passed。
- **NFR-1**：不冒充面：选主绿、启动续跑绿、fakeredis 双客户端绿、同库再认领绿匀不得记为跨节点迁移成立；真 Redis/真双机/Redis-only 候选发现三项未验时整条上限 blocked。
  - AC-NFR1.1：验收逐分项核对证据层级（锁/检查点/热备触发/真机），越级表述的证据记该分项 blocked。
- **NFR-2**：不造面门：复用既有锁、检查点、续跑与开关，不新增 leader、索引键或存储格式；Redis 不可用时非 legacy 姿态抢锁为 None、扫掠零续跑（保守失败，口径 `redis_bus.py:228-237`)。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。
- **NFR-3**：扫掠容错：单 sid 失败不中断整轮、后台循环异常不终止服务、间隔非法值回默认；关停回收任务不阻塞既有 drain。
  - AC-NFR3.1：用例一的 fake runner 抛错分支断言该 sid 留有 retry-marker 口径的后续可扫状态（镜像既有失败标记语义，`session_manager.py:1405-1449`)，且同轮其余候选仍被处理。

## 7. 测试命令

运行前准备：工作目录为 01-runtime 仓根，离线全程 fakeredis 假服务器与 tmp 文件，不连真实 Redis、不启服务、不需凭据；`fakeredis` 为既有测试可选依赖（缺失时相关用例按既有口径 skip 并记 blocked，不得记绿）。

```bash
python3 -m pytest tests/test_ha_cross_node_recovery.py tests/test_ha_coordination_bus.py tests/test_ha_checkpoint_resume.py tests/test_ha_scheduler_leader.py tests/test_durable_jobs_lease.py tests/test_enterprise_worker.py -q
```

### 7.1 完成判定

- 判定命令：`python3 -m pytest tests/test_ha_cross_node_recovery.py tests/test_ha_coordination_bus.py tests/test_ha_checkpoint_resume.py tests/test_ha_scheduler_leader.py tests/test_durable_jobs_lease.py tests/test_enterprise_worker.py -q`
- 说明：本命令在 01-runtime 仓根执行。退出码为 0 只证明离线合成四分项（热备扫掠接管、双幸存者至多一个、续跑配平不重跑、同库 durable 再认领）与既有回归面成立；真 Redis/真双机、Redis-only 候选发现与企业派发重派三项仍 blocked，整条结论上限 `blocked` 并分段记账，直至 5.5 现场核对完成才可按 C-01 记 `passed`。

## 8. 回滚方式

停用开关即停：`AGX_RESUME_INTERRUPTED=0` 使扫掠与启动续跑同时停用（既有解析口径 `checkpoint.py:138-141`)，无需发版即可止血。代码回滚只需回退 5.1（`session_manager.py` 新增方法）与 5.2（`server.py` 后台任务块）两处提交并删除新增测试；检查点数据格式（`AgentCheckpoint`）、锁键、存储键均未变更，无数据面回退。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
agenticx/studio/session_manager.py
agenticx/studio/server.py
tests/test_ha_cross_node_recovery.py
tests/test_durable_jobs_lease.py
```

- 不得碰的文件或函数：`agenticx/runtime/coordination/*`（redis_bus/leader/bus/write_fence 只复用，新回合锁语义不改）、`agenticx/runtime/checkpoint.py`（schema、`_redis_ha_mode` 与开关口径不动）、`agenticx/studio/storage/*` 与 `agenticx/memory/session_store.py`（索引面缺口三另立条）、`agenticx/studio/automation_scheduler.py`（选主/tick 不动）、`agenticx/runtime/durable_jobs/store.py`（预期零改动）、`agenticx/runtime/enterprise_worker.py`（零改动）、`agenticx/runtime/replay_ledger/*`、ED-005 既有续跑主体语义（`_resume_single_session` 的 sanitize/关闭/清零口径只调用不改写）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
