# ED-007 跨节点故障恢复（跟进：热备扫掠接管）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树（07-integration）分支 `integration/enterprise-delivery` 与源码树（01-runtime，`feat/ed-runtime` 起草时已 `git merge --ff-only integration/enterprise-delivery`）同为提交 `83ef89811a056dfaccfb8cdef1c93047755cd077`，2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。实施在 01-runtime 仓根进行。

本条是已激活的 `2026-12-15-ed-007-cross-node-recovery.plan.md` 的跟进实施计划：前条的范围决定（只补热备触发与续跑抢锁、候选发现共享索引记 blocked、挂起审批/澄清唤醒归 ED-006/ED-011、企业服务端重派不在本树）原样继承，不重新议价。前条实施未落地：HEAD 无 `recover_stranded_sessions_once`、无 `tests/test_ha_cross_node_recovery.py`（起草时考证确认），本条在当前代码上给出可无上下文执行的完整落点。`Planned-with` 按本次 `new-plan --plan-model` 命令填写，用户指定值原样保留。

---

## 1. Goal

执行节点死亡后，另一台仍在运行的幸存节点无需重启即在下一轮扫掠（默认 15 秒）接管搁浅回合：先以只读方式枚举候选、跳过本机活回合，再抢会话运行锁、校验 `in_progress` 检查点后经既有续跑主体在 `round_idx+1` 续跑，已派发未答工具只关闭标注不重执行；双幸存者并发接管至多一个真正续跑。共享卷拓扑（两节点共享 session 索引与 sessions_root）外的候选发现、真 Redis 双机切换与企业服务端重派保持 blocked，不冒充已通。

## 2. 根因与证据

对应主规划 G-02（产品执行和恢复待实证）。口径继承前条并以 `../wave0/01-review.md` 为先：该复核第 5 行要求「先验单实例中断恢复（ED-005），再用双节点环境验 007 的实际任务自动接管；调度选主测试不是任务迁移证明」；第 6 行把 ED-006（挂起审批）与 ED-011（澄清重入）定为与 007「交叉场景另记，不互为开工条件」。ED-005 已落地为真实跨进程 SIGKILL 后重启续跑（`tests/test_ed005_task_resume_process.py` 的 `test_sigkill_restart_resumes_without_reexecuting_tools`），走的是启动路径 `resume_interrupted_sessions`，单实例成立；本条缺口仍是前条考证的两处机制，外加起草探针新证的一处事实（启动路径双幸存者双跑，见下）。

起草时在 01-runtime 以进程内双假节点做了只读探针（脚本未入库、未改仓库文件、未连网、未起进程）：两节点是共享同一 tmp 目录的不同 `SessionManager` / `CheckpointStore` / `SessionStore` 实例。每台「节点」先在节点 A 状态上死亡（不在内存中保留任何对象），节点 B 只经磁盘与共享文件与 A 交接。观测结果逐项记入下表「探针」列。

```mermaid
flowchart LR
  A["节点 A 持会话锁<br/>写 in_progress 检查点"] --> crash["节点 A 死亡<br/>心跳停、租约过期"]
  crash --> sweep["节点 B 周期扫掠（本条新增）<br/>只读枚举候选"]
  sweep --> local{"本机活回合?"}
  local -->|"是"| skip1["跳过"]
  local -->|"否"| anchor{"检查点 in_progress?"}
  anchor -->|"awaiting_confirm"| skip2["跳过，归 ED-006"]
  anchor -->|"是"| lock{"抢会话锁"}
  lock -->|"抢不到"| skip3["跳过，留待下轮"]
  lock -->|"抢到"| resume["_resume_single_session<br/>round+1 续跑、关 pending"]
  resume --> fin["FINAL 后清检查点、idle、释锁"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 续跑只有一个生产调用点：服务启动时 lifespan 里 `create_task(manager.resume_interrupted_sessions())`；全仓无周期扫掠方法（探针断言 `hasattr(SessionManager, 'recover_stranded_sessions_once')` 为 False）。已运行的幸存节点在同节点死亡后没有任何触发，任务必须等幸存者重启才续跑 | `agenticx/studio/server.py` 启动续跑块（全仓唯一调用点）；`agenticx/studio/session_manager.py` 的 `resume_interrupted_sessions` | server.py 2026 至 2032；session_manager.py 1227 |
| 启动续跑全程不抢会话锁，双幸存者可双跑。防重只有进程内 `_resume_attempted_sids`（每进程一份）与写栅栏。探针（P3）：同一搁浅 sid 经 retry-marker 同时被两个 manager 的 `resume_interrupted_sessions` 并发进入，fake runner 被调用 2 次、两边都返回 `[sid]` | `session_manager.py` 的续跑主体（无 `acquire_session_run_lock` 调用）、`_resume_attempted_sids`、`acquire_session_run_lock`（新回合用） | 715、999 至 1022、1227 至 1300 |
| 会话锁租约接管真实存在：`SET NX PX` 加 epoch token，心跳三分之一 TTL 续租（GET 比对后 `PEXPIRE`，残余 race 已注释）；同 owner 重入会直接发锁（续跑入口必须先跳过本机活回合，否则同 owner 假成功） | `agenticx/runtime/coordination/redis_bus.py` 的 `RedisBus.acquire_session_lock`、`RedisSessionLock._heartbeat_loop/renew`（同 owner 重入分支） | 219、86 至 130、238 至 246 |
| 既有锁接管证据是双客户端共一个 FakeServer 的离线合成：取消心跳模拟持有者崩溃，TTL 前他方抢锁为 None、过期后可抢；本机活回合由同 owner 重入测试钉住 | `tests/test_ha_coordination_bus.py` 的 `_make_redis_pair`、`test_redis_lock_lease_takeover`、`test_redis_lock_reentrant_same_owner` | 33 至 45、122 至 137、140 |
| 检查点经存储后端 agent_state 通道落盘，HA 模式（`AGX_HA_MODE=redis` 或 `AGX_STORAGE_BACKEND=redis`）只认检查点、不认本机 replay ledger；本地模式落 `<sessions_root>/<sid>/agent_state.json`，Redis 模式键 `sess:{sid}:agent_state`。探针（P1）：节点 A 实例写入的检查点，节点 B 的独立存储实例读到 `round_idx=2`，B 经启动路径以 fake runner 续跑成功并清零、managed 回 `idle`，上下文无悬空 tool_calls | `agenticx/runtime/checkpoint.py` 的 `CheckpointStore`、`_redis_ha_mode`、`load_resume_anchor`；`agenticx/studio/storage/local_file.py` 的 `LocalFileBackend`；`agenticx/studio/storage/redis_backend.py` 的 `RedisSessionStorage` | checkpoint.py 62、79、103、153 至 190；local_file.py 57、134 至 139；redis_backend.py 262 至 267 |
| 交互确认可经检查点跨节点：每轮写检查点时导出确认门 pending（有 pending 则状态 `awaiting_confirm`），续跑时在重入前 `restore_state` 重建可解析的 future。探针（P4a）：节点 A 门的 `export_state` 交给全新节点 B 门 `restore_state` 后，B 的 `resolve(req, True)` 返回 True | `agenticx/runtime/checkpoint.py` 的 `AgentCheckpoint.confirm_state`；`agenticx/runtime/agent_runtime.py` 的 `_write_run_checkpoint`；`session_manager.py` 的 `_resume_single_session` 确认恢复段；`agenticx/runtime/confirm.py` 的 `AsyncConfirmGate.export_state/restore_state` | checkpoint.py 57；agent_runtime.py 4163 至 4188；session_manager.py 1315 至 1324；confirm.py 269 至 314 |
| 无人值守挂起审批不可跨节点：`parked_approvals` 是模块级字典，无落盘/枚举恢复 API；`ParkedApprovalConfirmGate.restore_state` 只恢复 delegate future，不重注册 parked 行，进程死后即不可见不可解（探针 P4b：注册后模拟进程死亡清表，`list_pending` 为空）。此面归 ED-006，不在本条补持久化 | `agenticx/runtime/parked_approvals.py` 的 `_items`、`register`；`agenticx/runtime/confirm.py` 的 `ParkedApprovalConfirmGate`（`restore_state` 仅委托） | parked_approvals.py 44 至 47；confirm.py 380、420 至 434、478 至 479 |
| 挂起澄清无检查点可续状态：`AgentCheckpoint` 只有 `confirm_state`、没有澄清字段；`AutoSuspendClarifyGate` 立即返回 `{"__suspended__": True}` 哨兵且不留 pending（探针 P4c）。跨节点唤醒归 ED-011 | `agenticx/runtime/checkpoint.py` 的 `AgentCheckpoint`；`agenticx/runtime/clarify.py` 的 `AutoSuspendClarifyGate` | checkpoint.py 48 至 60；clarify.py 134、154 |
| 候选发现未共享（blocked）：扫描行源是本机 SQLite 索引（默认 `~/.agenticx/memory/sessions.sqlite`），`CheckpointStore` 只有按 sid 的 load/save/clear、无枚举，Redis 侧亦无检查点索引键。探针（P7）：节点 B 用独立索引与 roots 时 `resume_interrupted_sessions` 返回 `[]`、runner 零调用；共享 tmp 索引/roots 时同一调用可续跑（P1）。两节点异 HOME 时幸存者枚举不到死者 sid | `agenticx/memory/session_store.py` 的默认路径与 `_list_latest_sessions_sync`；`session_manager.py` 的 `_iter_running_session_rows_for_scan`、`_retry_marker_candidates`；`checkpoint.py` 的 `CheckpointStore` | session_store.py 35、963；session_manager.py 1211、1463；checkpoint.py 79、103、120 |
| 盲调既有 `scan_interrupted_sessions` 会误伤本机活回合：它读到 `running` 行就翻成 `interrupted`（已完成回合归 `idle`）。探针（P2b）：本机 managed 为 running 时调用它会把该 sid 列入结果并翻转状态。扫掠不得调用它，候选只读、由本机过滤与锁门拦截 | `session_manager.py` 的 `scan_interrupted_sessions`、`_iter_running_session_rows_for_scan` | 1175 至 1209、1211 至 1224 |
| leader 选主只证明自动化单 firer，不是任务迁移：`LeaderGate` 在 `__leader_automation__` 锁上竞选，`tick` 非 leader 直接返回；崩 leader 后幸存者接管的双 gate 合成已绿。本条不新增 leader，互斥由逐 sid 会话锁承担 | `agenticx/runtime/coordination/leader.py` 的 `LeaderGate`；`agenticx/studio/automation_scheduler.py` 的 `tick` 与内部循环；`tests/test_ha_scheduler_leader.py` 的 `test_leader_election_single_firer_and_takeover` | leader.py 25、67；automation_scheduler.py 151 至 166；test 211 至 244 |
| durable_jobs 跨「节点」再认领在同一 SQLite 文件成立：CAS `claim` 接受排队/已调度或租约过期者，`heartbeat` 丢租即 abort 并回调。探针（P5）：双实例共一文件，A claim 后 B 立即 claim 为 None，时钟前进过期后 B 再认领且 lease 变化，A 旧 lease heartbeat 抛 `LostLeaseError` 并触发回调。异机异盘不共享同一文件 | `agenticx/runtime/durable_jobs/store.py` 的 `DurableJobStore`、`claim/list_claimable/heartbeat`；`tests/test_durable_jobs_lease.py` 的过期再认领与心跳丢失用例（单实例口径） | store.py 28、158、179、237；test 86、112 |
| 企业桌面 Worker 是「云端下发、本机执行」：`run_once` 先按设备级间隔 heartbeat 再 claim，长任务 `_execute` 期间无心跳续租。托管 MA Worker 有执行期心跳与丢租即停，但云端任务的租约超时与节点死亡重派在门户服务端，不在本树 | `agenticx/runtime/enterprise_worker.py` 的 `EnterpriseWorker.run_once/_heartbeat/_claim/_execute`；`agenticx/managed/worker/runner.py` 的 `_heartbeat_loop`；`tests/test_enterprise_worker.py` 的 heartbeat/claim 用例（假 HTTP） | enterprise_worker.py 448、465 至 490、708、729、744；runner.py 281 至 299；test 240、263 |
| 状态落点全图：会话索引在 SQLite（`~/.agenticx/memory/sessions.sqlite`）；`messages.json` / `agent_messages.json` / `agent_state.json` 在 `<sessions_root>/<sid>/`；taskspaces 清单在会话 metadata 且根目录 `~/.agenticx/taskspaces`；确认 pending 在检查点 `confirm_state`；parked 行与澄清挂起仅进程内。跨节点可移植的前提是共享 stocks：共享卷拓扑下索引与 roots 同源（探针 P1），Redis 共享下只检查点与锁可跨副本、候选枚举仍缺（探针 P7） | `session_manager.py` 的 `__init__`（`_sessions_root`/`_taskspaces_root`）与 taskspaces 恢复；`session_store.py` 默认路径；`local_file.py` 路径布局 | session_manager.py 704 至 706、2997；session_store.py 35；local_file.py 57 |
| 验证环境现状：当前 python3.12 环境未装 `fakeredis`（`pyproject.toml` dev extra 已声明 `fakeredis>=2.20,<3`），既有 Redis 用例按 `importorskip` 跳过。起草时复跑 `tests/test_ha_checkpoint_resume.py` 得 11 passed、1 skipped（redis 往返跳过），续跑核心（本地）绿。本条核心新用例不得依赖 fakeredis 才能测（见 5.3 假总线口径），Redis 租约子项缺包时记 blocked 而非绿 | `pyproject.toml` dev extra；`tests/test_ha_checkpoint_resume.py` 的 `_redis_store`；`tests/test_ha_coordination_bus.py` 的 `_make_redis_pair` | pyproject.toml 241；test 50 至 57；coordination test 33 至 45 |

结论：本条只做两件生产改动——给续跑加「先抢会话锁」的扫掠入口（复用 `acquire_session_run_lock`，新方法 `recover_stranded_sessions_once`），并在服务 lifespan 加周期扫掠调用它（幸存者不重启即接管）；外加 durable_jobs 双实例同库再认领钉死（预期零生产改动）。启动路径 `resume_interrupted_sessions` 不改（继承前条决定；其双跑窗口见登记的残余风险，由写栅栏与 retry-marker 兜底，不得宣称已消除）。候选发现依赖共享索引/共享卷是显式拓扑前提；Redis-only 发现、parked/clarify 跨节点唤醒、企业服务端重派与真双机证据整段 blocked。

## 3. In scope / Out of scope

### In scope

- 扫掠入口（见 5.1）：`SessionManager` 新增一次扫掠方法，先按既有行源与 retry-marker 只读取候选、跳过本机活回合与非 `in_progress` 检查点，再逐 sid 抢会话锁（抢到才进既有 `_resume_single_session`），抢不到、本机开关关闭或检查点不符即跳过；单 sid 失败不中断整轮。
- 周期触发（见 5.2）：`server.py` lifespan 在既有启动续跑块旁加后台扫掠循环，开关与启动续跑共用 `resume_interrupted_enabled()`，间隔由 `AGX_RECOVERY_SWEEP_INTERVAL_SEC` 可调（默认 15 秒）；关停时与启动续跑任务对称回收。
- 离线合成迁移证据（见 5.3）：双 manager 共用同一 tmp session 索引、同一 sessions_root 与本地检查点后端，节点 A 持锁模拟活回合、锁过期后节点 B 不重启扫掠接管；含锁存活不接管、双幸存者只跑一个、本机活回合不误伤、`awaiting_confirm` 不接管、开关关闭不续跑、失败留痕且同轮继续、marker 身份不符跳过八组，其中 Redis 租约一组以 fakeredis 双客户端验证（缺包跳过记 blocked）。
- durable_jobs 同库双实例再认领钉死（见 5.4，预期零生产改动）与企业派发分账（见 5.5，不冒充节点迁移）。

### Out of scope

- 真 Redis、真实双机/双容器、`kill -9` 后端到端迁移（离线条外，5.5 现场协议；记 blocked 前不得宣称）。
- Redis 检查点索引/共享 session 索引改造（候选发现面，须另立存储面计划；本条共享卷前提见第 4 节）。
- 挂起确认的 parked 行跨节点恢复（ED-006）、挂起澄清的跨节点唤醒（ED-011）；本条扫掠只接管 `in_progress` 检查点回合，`awaiting_confirm` 留给启动续跑与 ED-006。
- 给启动路径 `resume_interrupted_sessions` 加锁门（前条已决定不改；其双跑残余风险在本条登记，是否扩大修复范围是待决项，见 5.5 与第 4 节）。
- 自动化调度、leader 选主、cron 语义（只引用其循环形状与单 firer 证据分账，不改）。
- 企业服务端任务租约超时与节点死亡重派（门户面，不在本树）。
- durable_jobs 换共享存储后端（Redis/PG 版 store 另立条；本条同库证据不外推到异机）。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务）的记账口径，字段原样照抄主规划第 5 节；阶段记录只用脱敏别名，不回写线上数据：

- C-01 原文：「仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。」
- 本条填法：`id` 为 `ED-007`；`plan` 为 `2026-12-16-ed-007-cross-node-recovery`；`command` 为第 7.1 节判定命令原文。`status` 表示清单项「跨节点故障恢复」，不是离线命令本身：离线全绿时仍须保持 `blocked`（现场分项未验，见下）；断言不符记 `failed`。`reason` 固定四段、分号连接、顺序不变：`lock_and_sweep=passed|blocked|failed;checkpoint_resume=passed|blocked|failed;durable_same_db=passed|blocked|failed;enterprise_dispatch=blocked`。第三段只许在 5.4 双实例用例通过时写 `passed`；第一段写 `passed` 还须 Redis 租约子证据成立（5.3 第八组或既有 `test_redis_lock_lease_takeover` 在装有 fakeredis 的环境通过，跳过则本段记 `blocked`）；第二段写 `passed` 须 fake runner 观测到 round、悬空关闭与清零（见 5.3 第一组）。`enterprise_dispatch` 在本条永远是 `blocked`。谁把 `status` 写成 `passed` 或把清单划掉，这条记录就不合格。
- 清单项不能由离线合成划掉：表内验收要的是「执行节点故障时任务自动迁到其他节点」，本条探针已证当前代码在共享卷下缺热触发且启动路径可双跑；补扫掠后离线只证共享卷双 manager 拓扑，Redis-only 发现与真双机切换仍 blocked（主规划第 3.2 节禁止以替身冒充实测）。划线口径：产品能力（热备接管）在本条实施后仅部分成立（共享卷），清单原文无拓扑限定，故保持黄色；现场协议（5.5）完成或用户改写清单口径前不划线。
- C-02 不在本条离线面产出（无 `task.json`、不以假 sid 冒充节点别名）。现场双机时才写：`session_ref` 为会话脱敏别名、`task_ref` 为节点别名对（死节点别名→接管节点别名）、`event_refs` 按序记录检查点落盘、锁过期、幸存者抢锁、续跑轮次、FINAL 与检查点清零的证据引用；终态 `completed|failed|cancelled`，无终态不得报成功。
- 现状与验收分账口径：现状只记录代码事实——锁租约可接管、检查点可跨副本共享、启动续跑存在、热扫掠触发与扫掠抢锁缺失（本条补）、启动路径双跑窗口存在（登记残余）、候选发现依赖共享索引、durable 同库可再认领、企业 claim 为设备心跳加一次性认领。验收要求另行判定——「自动迁到其他节点」成立须同时有：幸存者未重启、同回合在幸存者续跑至 FINAL、已派发未答工具未重执行、双幸存者至多一个 runner。选主单 firer 绿、启动续跑绿、单机检查点往返绿、fakeredis 双客户端绿、假总线合成绿均不得单独记为迁移成立。
- 前提与待决面（本条内生效）：① 拓扑前提——候选发现需两节点共享 session 索引与 sessions_root（共享卷），Redis-only 共享（异 HOME）枚举不到死者 sid，记 blocked，须另立索引面计划，不在本条补键设计；② 扫掠间隔默认 15 秒（`AGX_RECOVERY_SWEEP_INTERVAL_SEC`，非法值回默认、小于 1 回 1），运维可覆盖，本条定死不再待决；③ 启动续跑路径本条不改（只给新增扫掠加锁门），双节点同时启动同扫一 sid 的竞态残余由写栅栏与 retry-marker 语义兜底，如实登记不宣称消除，是否扩围由用户待决（见 5.5）；④ 扫掠失败按既有「每进程每 sid 至多一次尝试」口径（`_resume_attempted_sids`），失败后同一存活进程不再热重试、留待下次启动经 marker 续跑，退避重试政策另议；⑤ 企业服务端任务租约时长与重派语义待门户面考证，本条不预设。

本条沿用的既有字符串，不新造同义名：开关环境变量 `AGX_RESUME_INTERRUPTED`、运行配置键 `runtime.resume_interrupted`、新间隔环境变量 `AGX_RECOVERY_SWEEP_INTERVAL_SEC`、检查点状态 `in_progress`/`awaiting_confirm`/`completed`、会话执行态 `running`/`interrupted`/`idle`、retry-marker 键 `resume_retry`、续跑提示 `RESUME_SYSTEM_HINT`（内容不改）。

## 5. 改动清单

### 5.1 扫掠入口与续跑抢锁门（生产改动，`agenticx/studio/session_manager.py`）

- 位置：`SessionManager.resume_interrupted_sessions`（1227 至 1300）之后、`_resume_single_session`（1304）之前新增方法 `recover_stranded_sessions_once`。签名定死：`async def recover_stranded_sessions_once(self, *, runtime_runner=None, checkpoint_store=None) -> list[str]`，转发给既有 `_resume_single_session(sid, checkpoint, store, runtime_runner=runtime_runner)`；默认存储为 `CheckpointStore()`（与启动路径 1253 同口径），测试经 `checkpoint_store` 参数注入双实例共享的本地存储（镜像 `load_resume_anchor` 的 `checkpoint_store` 注入参，checkpoint.py:163）。断言不符时停工并回报，禁止改 `_resume_single_session` 的 sanitize/关闭/清零语义、禁止改 `coordination/*`、`checkpoint.py`、`storage/*` 的任何文件（见第 9 节）。
- 改之前：幸存节点无扫掠入口；同节点死亡后搁浅回合只能等幸存者重启走启动续跑，且启动路径不抢锁（探针 P3 双跑）。
- 改之后：写入下面这个方法（完整代码，导入沿用方法内局部导入口径，与启动路径 1240 至 1244 一致，不动文件顶部导入块；`Callable`/`Awaitable`/`Any`/`ManagedSession` 均已在文件内可用）。

```python
    async def recover_stranded_sessions_once(
        self,
        *,
        runtime_runner: "Callable[[str, ManagedSession, Any], Awaitable[bool]] | None" = None,
        checkpoint_store: Any = None,
    ) -> list[str]:
        """Hot-standby sweep: take over peer-stranded turns without a restart.

        Candidates are read-only (never flipped by a blind scan): rows still
        marked ``running`` in the shared session index plus retry-marker
        sessions. A candidate resumes only when it is not running locally,
        its anchor checkpoint is ``in_progress`` (suspended confirm/clarify
        wakes belong to ED-006/ED-011), and this replica wins the session
        run lock. Gated by the same switch as startup resume.
        """
        from agenticx.runtime.checkpoint import (
            CheckpointStore,
            load_resume_anchor,
            resume_interrupted_enabled,
        )

        if not resume_interrupted_enabled():
            return []
        store = checkpoint_store or CheckpointStore()
        marker_sids = set(self._retry_marker_candidates(store))
        candidates: list[str] = []
        running_sids: set[str] = set()
        for row in self._iter_running_session_rows_for_scan():
            sid = str(row.get("session_id", "")).strip()
            if sid:
                running_sids.add(sid)
                if sid not in candidates:
                    candidates.append(sid)
        for sid in marker_sids:
            if sid not in candidates:
                candidates.append(sid)
        resumed: list[str] = []
        for sid in candidates:
            if sid in self._resume_attempted_sids:
                continue
            managed = self.get(sid, touch=False)
            if managed is None:
                continue
            if managed.execution_state == "running":
                continue
            checkpoint = load_resume_anchor(
                sid, sessions_root=self._sessions_root, checkpoint_store=store
            )
            if checkpoint is None or checkpoint.status != "in_progress":
                continue
            if sid in marker_sids and sid not in running_sids:
                marker = self._load_resume_retry_marker(store, sid)
                if marker is None:
                    continue
                if str(marker.get("turn_id") or "") != str(checkpoint.turn_id or ""):
                    continue
                if str(marker.get("run_id") or "") != str(checkpoint.run_id or ""):
                    continue
                if marker.get("round_idx") != checkpoint.round_idx:
                    continue
            lock = await self.acquire_session_run_lock(sid)
            if lock is None:
                continue
            self._resume_attempted_sids.add(sid)
            ok = False
            try:
                ok = await self._resume_single_session(
                    sid, checkpoint, store, runtime_runner=runtime_runner
                )
            except Exception:
                _log.exception("recovery sweep resume failed session=%s", sid)
            finally:
                await lock.release()
            if ok:
                resumed.append(sid)
        return resumed
```

- 有意不调用 `scan_interrupted_sessions`（1175 会把含本机活回合在内的 running 行翻成 interrupted，探针 P2b）；候选行源只读不翻转，被本机过滤、状态过滤与锁门拦下的行原样留待下轮。`runtime_runner` 注入参镜像启动路径 1230 既有缝，生产默认走 `_default_resume_runner`。锚点代码：`acquire_session_run_lock` 返回 None 的既有语义（999 至 1022），抢不到（含非 legacy 姿态 Redis 不可用时拒锁，redis_bus.py:228 至 237）即跳过，保守失败。失败时既有 `_resume_single_session` 已写 retry-marker（1405 至 1449），`_resume_attempted_sids` 的先行登记保证同进程不重复烧同一 sid（与启动路径同口径，见第 4 节前提④）。

### 5.2 周期扫掠后台任务（生产改动，`agenticx/studio/server.py`）

- 位置：模块级 helper 放在 `create_studio_app`（1793）之前；lifespan 内创建点在既有启动续跑块（2026 至 2032）之后、`enterprise_worker_task` 块（2034 起）之前；关停点在既有启动续跑任务回收块（2074 至 2082）之后。不开新 leader：互斥由逐 sid 会话锁承担，且不耦合自动化 gate 的创建条件（2000 至 2017，后者关时扫掠仍须可用）。
- 改之前：只有启动时一次性续跑；已运行的幸存节点无任何周期触发。
- 改之后：helper 全文与 lifespan 两处插入如下（循环体镜像自动化调度内部循环的容错口径，automation_scheduler.py:151 至 160：单轮异常只记日志后继续，`CancelledError` 透传；关停镜像 `LeaderGate.stop` 与启动续跑任务的回收口径，leader.py:57 至 65、server.py:2074 至 2082）。

```python
def _recovery_sweep_interval() -> float:
    try:
        raw = os.environ.get("AGX_RECOVERY_SWEEP_INTERVAL_SEC", "15")
        return max(1.0, float(raw or "15"))
    except ValueError:
        return 15.0


async def _recovery_sweep_loop(manager) -> None:
    while True:
        try:
            await manager.recover_stranded_sessions_once()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("recovery sweep iteration failed")
        await asyncio.sleep(_recovery_sweep_interval())
```

```python
        # ED-007 hot standby: sweep for peer-stranded turns so a surviving
        # replica takes over without a restart. Same switch as startup
        # resume; mutual exclusion is the per-session run lock.
        recovery_sweep_task = None
        try:
            from agenticx.runtime.checkpoint import resume_interrupted_enabled

            if resume_interrupted_enabled():
                recovery_sweep_task = asyncio.create_task(_recovery_sweep_loop(manager))
                app.state.recovery_sweep_task = recovery_sweep_task
        except Exception as exc:
            logger.debug("recovery sweep not started: %s", exc)
```

关停插入（紧跟启动续跑任务回收块之后、`enterprise_worker_task` 回收块之前）：

```python
        if recovery_sweep_task is not None and not recovery_sweep_task.done():
            recovery_sweep_task.cancel()
            try:
                await recovery_sweep_task
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                logger.debug("recovery sweep task shutdown error: %s", exc)
```

Note：扫掠方法每轮自查 `resume_interrupted_enabled()`，运行时关掉开关下一轮即停扫（循环本身继续空转至重启，接受此语义，不动态启停任务）。

### 5.3 离线合成迁移测试（新增 `tests/test_ha_cross_node_recovery.py`）

- 位置：新文件，01-runtime 仓根 `tests/` 下。文件头模块说明写组别与 `Author: Damon Li`，导入全部放在文件顶部。夹具口径：种子数据照抄 `tests/test_ha_checkpoint_resume.py:280-326` 的 `_seed_crashed_session`（两步任务消息、第二轮悬空 `c2`、summary 状态可参）；双 manager 均以裸 `SessionManager()` 构造后覆写 `_session_store`（同一 tmp sqlite 文件的两个 `SessionStore` 实例，共享卷模拟）、`_sessions_root`（同一字符串）、`_bus`（5.3 假总线或 RedisBus）、`_instance_id`（各异）；检查点以两个独立 `LocalFileBackend` 实例（同 sessions_root、同 config_dir）各包一个 `CheckpointStore`，经 `checkpoint_store` 注入扫掠。假总线只替身协调面（锁租约存储），会话/检查点/续跑全走生产类；Redis 租约本身由既有 `test_ha_coordination_bus.py` 与本组第八组 fakeredis 用例验证，假总线组通过不得记为 Redis 证据。
- 改之前：无此文件；热扫掠、锁门、双幸存者、本机误伤、状态边界五组行为无钉死。
- 改之后：写入下面完整文件（期望全部独立字面量；注：每组 async 用例自带 `monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")`，开关组改 `"0"`）。

```python
#!/usr/bin/env python3
"""ED-007 hot-standby sweep: one surviving replica takes over a dead peer.

Two SessionManager instances share one tmp session index, one
sessions_root and one local checkpoint root (shared-volume topology).
The coordination surface is a shared-state fake bus except the last
test, which uses two fakeredis-backed RedisBus clients.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

import pytest

from agenticx.memory.session_store import SessionStore
from agenticx.runtime.checkpoint import AgentCheckpoint, CheckpointStore
from agenticx.studio.session_manager import SessionManager
from agenticx.studio.storage.backend import SyncStorageFacade
from agenticx.studio.storage.local_file import LocalFileBackend

_INDEX = "shared-sessions.sqlite"
_ROOT = "sessions"
_CFG = "cfg"


def _seed(tmp_path: Path, sid: str, state: str = "running") -> None:
    store = SessionStore(tmp_path / _INDEX)
    session_dir = tmp_path / _ROOT / sid
    session_dir.mkdir(parents=True, exist_ok=True)
    (session_dir / "messages.json").write_text(
        json.dumps([{"role": "user", "content": "two step task"}], ensure_ascii=False),
        encoding="utf-8",
    )
    agent_messages = [
        {"role": "user", "content": "two step task"},
        {
            "role": "assistant",
            "content": " ",
            "tool_calls": [
                {"id": "c1", "type": "function",
                 "function": {"name": "todo_write", "arguments": "{}"}}
            ],
        },
        {"role": "tool", "tool_call_id": "c1", "name": "todo_write", "content": "ok"},
        {
            "role": "assistant",
            "content": " ",
            "tool_calls": [
                {"id": "c2", "type": "function",
                 "function": {"name": "todo_write", "arguments": "{}"}}
            ],
        },
    ]
    (session_dir / "agent_messages.json").write_text(
        json.dumps(agent_messages, ensure_ascii=False), encoding="utf-8"
    )
    store._save_session_summary_sync(
        sid, "two step task",
        {"execution_state": state, "created_at": 1.0, "updated_at": 1.0},
    )


def _checkpoint_store(tmp_path: Path) -> CheckpointStore:
    backend = LocalFileBackend(
        sessions_root=tmp_path / _ROOT, config_dir=tmp_path / _CFG
    )
    return CheckpointStore(SyncStorageFacade(backend))


def _write_marker(tmp_path: Path, sid: str, marker: dict[str, Any]) -> None:
    facade = SyncStorageFacade(
        LocalFileBackend(sessions_root=tmp_path / _ROOT, config_dir=tmp_path / _CFG)
    )
    doc = facade.load_agent_state(sid) or {}
    doc["resume_retry"] = marker
    facade.save_agent_state(sid, doc)


def _read_marker(tmp_path: Path, sid: str) -> dict[str, Any] | None:
    facade = SyncStorageFacade(
        LocalFileBackend(sessions_root=tmp_path / _ROOT, config_dir=tmp_path / _CFG)
    )
    doc = facade.load_agent_state(sid) or {}
    marker = doc.get("resume_retry")
    return marker if isinstance(marker, dict) else None


class _FakeLock:
    def __init__(self, bus: "_FakeBus", session_id: str, owner: str) -> None:
        self._bus = bus
        self.session_id = session_id
        self.owner = owner
        self.on_lost = None

    async def release(self) -> None:
        self._bus._release(self.session_id, self.owner)


class _FakeBus:
    """Two instances over one shared dict = two replicas, one lock service."""

    def __init__(self) -> None:
        self.owners: dict[str, str] = {}
        self.expires: dict[str, float] = {}

    async def acquire_session_lock(
        self, session_id: str, *, owner: str, ttl_ms: int = 30000
    ) -> _FakeLock | None:
        now = time.monotonic()
        held = self.owners.get(session_id)
        if held is not None and self.expires.get(session_id, 0.0) > now and held != owner:
            return None
        self.owners[session_id] = owner
        self.expires[session_id] = now + ttl_ms / 1000.0
        return _FakeLock(self, session_id, owner)

    def _release(self, session_id: str, owner: str) -> None:
        if self.owners.get(session_id) == owner:
            self.owners.pop(session_id, None)
            self.expires.pop(session_id, None)

    def expire(self, session_id: str) -> None:
        self.expires[session_id] = 0.0


def _manager(tmp_path: Path, bus: Any, instance_id: str) -> SessionManager:
    manager = SessionManager()
    manager._session_store = SessionStore(tmp_path / _INDEX)
    manager._sessions_root = str(tmp_path / _ROOT)
    manager._bus = bus
    manager._instance_id = instance_id
    return manager


def _pending_checkpoint(sid: str, turn: str, run: str, status: str = "in_progress") -> AgentCheckpoint:
    return AgentCheckpoint(
        session_id=sid,
        turn_id=turn,
        run_id=run,
        round_idx=2,
        status=status,  # type: ignore[arg-type]
        pending_tool_calls=[
            {"id": "c2", "type": "function",
             "function": {"name": "todo_write", "arguments": "{}"}}
        ],
    )


def _dangling(managed: Any) -> set[str]:
    tool_ids: set[str] = set()
    answered: set[str] = set()
    for msg in managed.studio_session.agent_messages:
        if msg.get("role") == "assistant":
            for call in msg.get("tool_calls") or []:
                tool_ids.add(str(call.get("id", "")))
        if msg.get("role") == "tool":
            answered.add(str(msg.get("tool_call_id", "")))
    return tool_ids - answered


def _runner(calls: list[dict[str, Any]], *, fail_for: tuple[str, ...] = (), hang: float = 0.0):
    async def _run(session_id: str, managed: Any, checkpoint: Any) -> bool:
        calls.append({
            "sid": session_id,
            "round_idx": checkpoint.round_idx,
            "status": checkpoint.status,
            "dangling": _dangling(managed),
        })
        if hang:
            await asyncio.sleep(hang)
        return session_id not in fail_for

    return _run


async def test_sweep_takes_over_after_peer_lock_expires(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-1"
    _seed(tmp_path, sid)
    store_a = _checkpoint_store(tmp_path)
    store_a.save(_pending_checkpoint(sid, "t1", "r1"))
    bus = _FakeBus()
    peer_lock = await bus.acquire_session_lock(sid, owner="node-a", ttl_ms=60000)
    assert peer_lock is not None
    mgr_b = _manager(tmp_path, bus, "node-b")
    calls: list[dict[str, Any]] = []
    store_b = _checkpoint_store(tmp_path)

    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store_b
    ) == []
    assert calls == []

    bus.expire(sid)
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store_b
    ) == [sid]
    assert len(calls) == 1
    assert calls[0]["round_idx"] == 2
    assert calls[0]["dangling"] == set()
    assert store_a.load(sid) is None
    managed = mgr_b.get(sid, touch=False)
    assert managed is not None and managed.execution_state == "idle"
    await peer_lock.release()


async def test_sweep_double_survivor_runs_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-2"
    _seed(tmp_path, sid)
    _checkpoint_store(tmp_path).save(_pending_checkpoint(sid, "t2", "r2"))
    bus = _FakeBus()
    mgr_b = _manager(tmp_path, bus, "node-b")
    mgr_c = _manager(tmp_path, bus, "node-c")
    calls: list[dict[str, Any]] = []
    runner = _runner(calls, hang=0.3)
    results = await asyncio.gather(
        mgr_b.recover_stranded_sessions_once(
            runtime_runner=runner, checkpoint_store=_checkpoint_store(tmp_path)
        ),
        mgr_c.recover_stranded_sessions_once(
            runtime_runner=runner, checkpoint_store=_checkpoint_store(tmp_path)
        ),
    )
    assert len(calls) == 1
    assert sorted(results[0] + results[1]) == [sid]


async def test_sweep_skips_locally_running_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-3"
    _seed(tmp_path, sid)
    store = _checkpoint_store(tmp_path)
    store.save(_pending_checkpoint(sid, "t3", "r3"))
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    managed = mgr_b.get(sid, touch=False)
    assert managed is not None
    managed.execution_state = "running"
    lock = await mgr_b.acquire_session_run_lock(sid)
    assert lock is not None
    calls: list[dict[str, Any]] = []
    try:
        assert await mgr_b.recover_stranded_sessions_once(
            runtime_runner=_runner(calls), checkpoint_store=store
        ) == []
        assert calls == []
        assert managed.execution_state == "running"
        assert store.load(sid) is not None
    finally:
        await lock.release()


async def test_sweep_skips_awaiting_confirm_checkpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-4"
    _seed(tmp_path, sid)
    store = _checkpoint_store(tmp_path)
    cp = _pending_checkpoint(sid, "t4", "r4", status="awaiting_confirm")
    cp.confirm_state = {"pending": [{"request_id": "req-1"}]}
    store.save(cp)
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store
    ) == []
    assert calls == []
    assert store.load(sid) is not None


async def test_sweep_disabled_by_switch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "0")
    sid = "ed007-sweep-5"
    _seed(tmp_path, sid)
    _checkpoint_store(tmp_path).save(_pending_checkpoint(sid, "t5", "r5"))
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=_checkpoint_store(tmp_path)
    ) == []
    assert calls == []


async def test_sweep_failure_marks_retry_and_continues_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    bad, good = "ed007-sweep-6bad", "ed007-sweep-6good"
    for sid, turn, run in ((bad, "t6b", "r6b"), (good, "t6g", "r6g")):
        _seed(tmp_path, sid, state="interrupted")
        _checkpoint_store(tmp_path).save(_pending_checkpoint(sid, turn, run))
        _write_marker(tmp_path, sid, {"turn_id": turn, "run_id": run, "round_idx": 2})
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    resumed = await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls, fail_for=(bad,)),
        checkpoint_store=_checkpoint_store(tmp_path),
    )
    assert resumed == [good]
    assert sorted(c["sid"] for c in calls) == sorted([bad, good])
    assert _read_marker(tmp_path, bad) == {"turn_id": "t6b", "run_id": "r6b", "round_idx": 2}
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls, fail_for=(bad,)),
        checkpoint_store=_checkpoint_store(tmp_path),
    ) == []
    assert len(calls) == 2


async def test_sweep_marker_identity_mismatch_skips(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-7"
    _seed(tmp_path, sid, state="interrupted")
    store = _checkpoint_store(tmp_path)
    store.save(_pending_checkpoint(sid, "t7", "r7"))
    _write_marker(tmp_path, sid, {"turn_id": "t7", "run_id": "r7", "round_idx": 9})
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store
    ) == []
    assert calls == []
    assert store.load(sid) is not None


async def test_sweep_redis_takeover_when_fakeredis_available(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    fakeredis = pytest.importorskip("fakeredis.aioredis")
    from agenticx.runtime.coordination.redis_bus import RedisBus
    from agenticx.server.redis_backend import RedisBackend
    from agenticx.studio.storage.redis_backend import RedisSessionStorage

    sid = "ed007-sweep-8"
    _seed(tmp_path, sid)
    server = fakeredis.FakeServer()
    buses, stores = [], []
    for _ in range(2):
        rb = RedisBackend(url="redis://test/0")
        rb._client = fakeredis.FakeRedis(server=server, decode_responses=True)
        rb._connected = True
        buses.append(RedisBus(redis_backend=rb))
        stores.append(CheckpointStore(SyncStorageFacade(RedisSessionStorage(redis_backend=rb))))
    stores[0].save(_pending_checkpoint(sid, "t8", "r8"))
    bus_a, bus_b = buses
    lock_a = await bus_a.acquire_session_lock(sid, owner="node-a", ttl_ms=400)
    assert lock_a is not None
    if lock_a._heartbeat_task is not None:
        lock_a._heartbeat_task.cancel()
    mgr_b = _manager(tmp_path, bus_b, "node-b")
    calls: list[dict[str, Any]] = []
    try:
        assert await mgr_b.recover_stranded_sessions_once(
            runtime_runner=_runner(calls), checkpoint_store=stores[1]
        ) == []
        await asyncio.sleep(0.6)
        assert await mgr_b.recover_stranded_sessions_once(
            runtime_runner=_runner(calls), checkpoint_store=stores[1]
        ) == [sid]
        assert len(calls) == 1
        assert stores[0].load(sid) is None
    finally:
        await bus_a.close()
        await bus_b.close()
```

- 同步等待只用既有短 TTL 加 `asyncio.sleep` 口径（第八组镜像 `test_ha_coordination_bus.py:122-137` 的 400ms/0.6s），其余组无真实时钟等待。期望全部独立字面量（sid 集见各组、round_idx=2、marker 三元组）。断言不符时停工并回报；禁止为让断言变绿修改 5.1/5.2 生产代码语义或放宽状态过滤。

### 5.4 durable_jobs 同库再认领钉死（补测试，预期零生产改动，`tests/test_durable_jobs_lease.py`）

- 位置：既有文件末尾新增用例。两实例 `DurableJobStore(db_path=同一 tmp 文件, clock=同一 FakeClock.now)`（夹具口径 20 至 43）：A 建 job 并 `claim(worker_id=w1, lease_seconds=10)`；B 立即 `claim(w2)` 为 None；`clock.advance(11)` 后 B 的 `list_claimable()` 含该 job 且 B `claim(w2)` 成功、新 `lease_id` 与首个不同；A 以旧 lease 调 `heartbeat(..., on_lost_lease=回调)` 触发回调并抛 `LostLeaseError`（口径镜像 112 至 131）。本节只证明「同一 SQLite 文件被第二 worker 再认领」；失败时只如实报 failed、不扩改 `store.py`。
- 改之后新增代码（原样追加在文件末尾；`Path`/`List`/`pytest`/`DurableJobStore`/`LostLeaseError` 均已在文件顶部导入）：

```python
def test_two_instances_same_file_reclaim_after_expiry(tmp_path: Path, clock: FakeClock) -> None:
    db_path = tmp_path / "two-node.sqlite"
    store_a = DurableJobStore(db_path=db_path, clock=clock.now)
    store_b = DurableJobStore(db_path=db_path, clock=clock.now)
    job = store_a.create(owner="o", kind="k", payload={})
    first = store_a.claim(job.id, worker_id="w1", lease_seconds=10.0)
    assert first is not None
    assert store_b.claim(job.id, worker_id="w2", lease_seconds=10.0) is None
    clock.advance(11.0)
    assert job.id in [j.id for j in store_b.list_claimable()]
    second = store_b.claim(job.id, worker_id="w2", lease_seconds=10.0)
    assert second is not None
    assert second.lease_id != first.lease_id
    aborted: List[str] = []
    with pytest.raises(LostLeaseError):
        store_a.heartbeat(
            job.id, lease_id=first.lease_id, lease_seconds=10.0,
            on_lost_lease=aborted.append,
        )
    assert aborted == [job.id]
```

### 5.5 企业派发分项、登记残余与现场协议（无仓库文件改动）

- 离线分账：`test_enterprise_worker.py:240/263` 已证设备心跳后 claim 与 claim→本机执行→complete；本条只引用该结论，其 C-01 `reason` 企业分项记「节点死亡中途重派未验、服务端租约不在本树」为 `enterprise_dispatch=blocked`，不新增冒充用例、不改 `enterprise_worker.py`。
- 登记残余（本条不修，禁冒充已消）：启动路径 `resume_interrupted_sessions` 不抢锁，双节点同时（重）启动同扫一 sid 可能双跑（探针 P3 已在单进程双 manager 下复现 2 次 runner 调用）；现有兜底是写栅栏（`FencedWriteError` 于检查点 save/clear）与 retry-marker 身份绑定，但挡不住两边已进入 runner 后的重复派发。是否把锁门扩进启动路径牵动 ED-005 既有语义（`tests/test_ed005_task_resume_process.py`），列为待决项由用户定夺，不在本条顺手改。
- 现场协议（5.3、5.4 全绿后才执行，证据落 `.rdflow/local/enterprise-delivery/ED-007/<当前完整提交SHA>/`，含 `task.json`、`onsite-evidence.md` 与双端日志）：真 Redis 同网两节点各以异 `instance_id` 起服务且共享 session 索引卷 → A 执行中 `kill -9` → 无人重启 B，B 在扫掠间隔内抢锁并续跑同 sid 至 FINAL、检查点清零、pending 工具 id 集合与 A 派发侧一致且副作用计数未增 → A 若短暂复活同扫不得双跑。证据正文须逐字包含机检标记 `ED-007` 与 `terminal_state` 各至少一次；无真环境时本分项记 blocked，不写 passed 记录。Redis-only 拓扑（异 HOME、只共享 Redis）下候选枚举不到死者 sid 亦记 blocked，须先立索引面计划，不得以本协议绕过。

## 6. FR / NFR / AC

- **FR-1**：WHEN 持锁节点死亡且租约过期、检查点在共享存储、幸存者未重启，THEN 幸存者扫掠接管该 sid 并在 `round_idx+1` 经既有主体续跑至成功清除检查点。
  - AC-1.1：`tests/test_ha_cross_node_recovery.py::test_sweep_takes_over_after_peer_lock_expires` 断言过期前扫掠为空、过期后返回 `[sid]`、fake runner 收到 round 2 且无悬空、清零与 `idle`；`::test_sweep_redis_takeover_when_fakeredis_available` 在装有 fakeredis 时以双 RedisBus 复验同一断言链（缺包 skip 时第一段记 blocked）。
- **FR-2**：WHEN 两幸存者并发扫掠或 peer 锁仍存活，THEN 至多一个 runner 真正进入续跑、存活期零接管。
  - AC-2.1：同文件 `::test_sweep_double_survivor_runs_once` 以 `asyncio.gather` 断言慢 runner 调用总数恰 1 且合并结果恰含 sid 一次；第一组前半断言租约存活期返回 `[]`。
- **FR-3**：WHEN 回合被异节点续跑，THEN 已完成轮次保留、已派发未答工具被关闭标注而非重执行。
  - AC-3.1：fake runner 内以 `_dangling` 断言工具调用与结果配平（无悬空）、检查点 pending 的 `c2` 已有对应 tool 结果行，且执行面只经注入的假 runner（无真实工具入口被调用）。
- **FR-4**：WHEN 候选 sid 正是本机活回合，THEN 扫掠跳过它、不翻转其状态、不消耗检查点。
  - AC-4.1：同文件 `::test_sweep_skips_locally_running_turn` 断言扫掠返回 `[]`、runner 零调用、managed 仍 `running`、检查点仍在。
- **FR-5**：WHEN 检查点状态为 `awaiting_confirm`，THEN 扫掠不接管（归启动续跑与 ED-006），检查点原样保留。
  - AC-5.1：同文件 `::test_sweep_skips_awaiting_confirm_checkpoint` 断言返回 `[]`、runner 零调用、`load(sid)` 非空。
- **FR-6**：WHEN durable job 的 worker 死亡使租约过期且新旧 worker 共用同一 SQLite 文件，THEN 新 worker 可再认领、旧 worker 心跳被 abort。
  - AC-6.1：`tests/test_durable_jobs_lease.py::test_two_instances_same_file_reclaim_after_expiry` 断言四点（存活期 None、过期可领且在 claimable 列表、lease 不同、旧心跳 abort 并回调）。
- **FR-7**：WHEN 扫掠中某 sid 续跑失败，THEN 同轮其余候选仍被处理、失败 sid 留 identity 匹配的 retry-marker 且同进程不再重复尝试；marker 身份不匹配时跳过续跑。
  - AC-7.1：同文件 `::test_sweep_failure_marks_retry_and_continues_round` 断言同轮成功另一 sid、marker 三元组逐字、第二扫该 sid runner 不再被调用；`::test_sweep_marker_identity_mismatch_skips` 断言 round 不符时零调用、检查点保留。
- **FR-8**：WHEN 企业 Worker 节点执行中途死亡，THEN 云端任务被超时重派到他节点且结果不丢（blocked：重派语义在门户服务端，本树无入口；托管 MA Worker 的执行期心跳只证丢租自停，不证重派）。
  - AC-8.1：C-01 `reason` 第四段恒记 `enterprise_dispatch=blocked`，并引 `enterprise_worker.py:744` 执行期无续租与既有 263 用例仅证本机收尾；5.5 现场以服务端重派证据验收前不得记 passed。
- **NFR-1**：不冒充面：选主绿、启动续跑绿、fakeredis 双客户端绿、同库再认领绿、假总线合成绿匀不得记为跨节点迁移成立；真 Redis 双机、Redis-only 候选发现、企业派发重派三项未验时整条上限 blocked。
  - AC-NFR1.1：验收逐分项核对证据层级（锁/检查点/热触发/真机），越级表述的证据记该分项 blocked；输出含清单划线动作即判记录不合格。
- **NFR-2**：不造面门：复用既有锁、检查点、续跑与开关，不新增 leader、索引键或存储格式；Redis 不可用时非 legacy 姿态抢锁为 None、扫掠零续跑（保守失败，口径 redis_bus.py:228 至 237）。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。
- **NFR-3**：扫掠容错：单 sid 失败不中断整轮（AC-7.1）、后台循环单轮异常不终止服务且间隔非法值回默认（循环体逐行镜像 automation 调度循环形状，5.2 代码审查项）、开关关闭时扫掠零续跑（`::test_sweep_disabled_by_switch`）、关停对称回收扫掠任务不阻塞既有 drain（5.2 关停插入与启动续跑回收块对称）。

## 7. 测试命令

运行前准备：工作目录为 01-runtime 仓根；用装有 dev extras 的 python3.12（`fakeredis>=2.20,<3` 见 pyproject.toml:241，缺包时 Redis 租约子项按既有口径 skip 并记 blocked，不得记绿）；先验导入指向本仓（`python3.12 -c "import agenticx; print(agenticx.__file__)"` 须在 01-runtime 内，否则加 `PYTHONPATH=<01-runtime 仓根>` 前缀跑同一命令）。全程离线：假总线/本地 tmp 文件与 fakeredis 假服务器，不连真实 Redis、不启服务、不需凭据。

```bash
python3.12 -m pytest tests/test_ha_cross_node_recovery.py tests/test_ha_coordination_bus.py tests/test_ha_checkpoint_resume.py tests/test_ha_scheduler_leader.py tests/test_durable_jobs_lease.py tests/test_enterprise_worker.py -q --no-cov -p no:cacheprovider
```

扩展回归（非完成门禁，仅供实施自检）：`python3.12 -m pytest tests/test_ed005_task_resume_process.py -q --no-cov -p no:cacheprovider`（子进程 SIGKILL 组较慢）；启动路径代码本条不改，故不列入判定命令。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/test_ha_cross_node_recovery.py tests/test_ha_coordination_bus.py tests/test_ha_checkpoint_resume.py tests/test_ha_scheduler_leader.py tests/test_durable_jobs_lease.py tests/test_enterprise_worker.py -q --no-cov -p no:cacheprovider`
- 说明：在 01-runtime 仓根执行。退出码为 0 且新文件前七组与 durable 新增用例全通过、无跳过，表示离线合成（热扫掠接管、双幸存者至多一个、续跑配平不重跑、本机误伤与状态边界、同库 durable 再认领）与既有回归面成立；fakeredis 缺包时仅允许 Redis 租约子项 skip 并把第一段记 blocked，出现其他 skip 记 blocked，任一断言不符记 failed。退出码 0 不表示整条 `passed`：C-01 `status` 保持 `blocked`，真 Redis/真双机、Redis-only 候选发现与企业派发重派三项仍 blocked，直至 5.5 现场核对完成才可按 C-01 记 `passed`。验收人运行的就是这一条命令。

## 8. 回滚方式

停用开关即停：`AGX_RESUME_INTERRUPTED=0` 使扫掠与启动续跑同时停用（既有解析口径 checkpoint.py:138 至 141），无需发版即可止血。代码回滚只需回退 5.1（`session_manager.py` 新增方法）与 5.2（`server.py` helper 与两处插入）两处提交并删除新增测试、回退 durable 新增用例；检查点数据格式（`AgentCheckpoint`）、锁键、存储键均未变更，无数据面回退。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符（实施在 01-runtime，路径相对该仓库根）：

```text
agenticx/studio/session_manager.py
agenticx/studio/server.py
tests/test_ha_cross_node_recovery.py
tests/test_durable_jobs_lease.py
```

- 不得碰的文件或函数：`agenticx/runtime/coordination/*`（redis_bus/leader/bus/write_fence 只复用，新回合锁语义不改）、`agenticx/runtime/checkpoint.py`（schema、`_redis_ha_mode` 与开关口径不动）、`agenticx/studio/storage/*` 与 `agenticx/memory/session_store.py`（索引面另立条）、`agenticx/studio/automation_scheduler.py`（选主/tick 不动）、`agenticx/runtime/durable_jobs/store.py`（预期零改动）、`agenticx/runtime/enterprise_worker.py`（零改动）、`agenticx/runtime/parked_approvals.py` 与 `agenticx/runtime/confirm.py`、`agenticx/runtime/clarify.py`（ED-006/ED-011 面零改动）、`agenticx/runtime/replay_ledger/*`、`session_manager.py` 的 `resume_interrupted_sessions`/`scan_interrupted_sessions`/`_resume_single_session`/`_default_resume_runner` 既有语义（只调用与相邻新增，不改写）、`server.py` 的启动续跑块与自动化创建块（只相邻新增）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 协调方定版（ED-007 跟进，2026-12-16）

- 启动路径不扩锁门（ED-005 语义原样保留，双跑残余登记）。awaiting_confirm 扫掠排除认可。
- 本机活回合预检用 get_if_loaded 只查驻留、锁门后才物化（计划原文 get() 预检已被探针证伪，为必要偏差）。
- 划线口径：共享卷双管理器互补续跑 + 抢锁防双跑成立即划线；Redis-only 发现、真双机 kill-9、parked/clarify 跨节点、企业服务端重派单列缺口。
