# Durable Turn 收口 Master Plan：插话、观察重放、异步工具账本、托管面续跑

Planned-with: Claude Opus 5.5
Suggested-Impl-Model: 本文件是 Master Plan，不直接实施。各子规划的推荐实施模型见第 8 节表格；最终 `Impl-Model` trailer 以实际使用为准，由用户确认。

**文档类型：** Master Plan。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。子规划按第 9 节模板单独成文，落盘 `.cursor/plans/pending/`。达到「Composer 2.5 不看本次对话也能无歧义落地」的门槛后，再移到 `.cursor/plans/` 根目录开分支实施。

**调研依据（内部材料，可保留第三方名称；commit / PR 文案不得出现）：**

| 来源 | 锁定版本 | 用途 |
|---|---|---|
| `research/codedeepresearch/agentscope-java/agentscope-java_source_notes.md` 及同目录 `_code_index.md`、`_deepwiki.md` | `agentscope-ai/agentscope-java@2644b0f97eb143a9d2aca98a4aed204537c1eb34` | 不变量来源：租约 epoch fencing、工具三段状态、`UNKNOWN`、执行器能力位、提交事件与预览分离 |
| `research/codedeepresearch/agentscope/upstream/`（仅本地克隆，不提交） | `agentscope-ai/agentscope@7c548f1fec4683fbf68dd8e6ac3d69ec59363d50` | 形态来源：Python 服务层的持久输入队列、插话预留与确认、挂起回复、事件日志游标 |

> 上一轮调研笔记 `agentscope-java_source_notes.md` 第 11 节曾把「工具意图写账失败就不得启动外部效果」列为待做。核对本仓库后确认它**已经实现**：`EffectGuard.before_dispatch` 先 fsync 写 `dispatched`，`reliability_posture()` 默认 `strict`，写账失败直接跳过调用（证据见第 1.1 节）。该笔记已同步更正，本计划不再重复立项。

---

## 0. 本文件怎么用

| 角色 | 用法 |
|---|---|
| 产品 / 架构 | 读第 1、2、3 节：已经有什么、还差什么、为什么值得做 |
| 规划模型 | 读第 5 节冻结契约，按第 8 节清单与第 9 节模板写子规划 |
| 实施模型 | 不拿本文件改代码，只执行已移到 `.cursor/plans/` 根目录的子规划 |

**衍生规则（强制）：**

1. 一个子规划只跨一个技术栈，最多两个（例如「Python 运行时 + Studio 路由」）。跨三栈必须拆开。
2. 子规划不得修改第 5 节冻结契约。确需修改，先改本文件并在第 11 节记录原因。
3. 子规划标题、正文、文件名、commit 文案不得出现客户名或客户路径。commit / PR 文案不得出现第三方产品名或「对标 X」措辞。
4. 触碰 `agenticx/studio/server.py` 的子规划必须写明「只精确增删目标行，禁止整段替换相邻 import 或代码块」，并把 `agx serve --host 127.0.0.1 --port <临时端口>` 冷启动加 `/api/session`、`/api/avatars`、`/api/sessions` 返回 200 列为 AC。
5. 新能力默认不改变单机桌面用户的现有体验。凡是改变默认值的，必须单独成为一条 FR，并写清回滚开关。
6. 任何「顺手改一下」都视为越界，回到本文件确认。

---

## 1. 判断：做不做

### 1.1 先排除已经做完的（不得重做）

下列 plan 均已有带 `Plan-Id` trailer 的 commit 合入（2026-12-02 用 `git log --grep` 核对）。

| 能力 | 已落地位置 | Plan-Id |
|---|---|---|
| 会话存储抽象（local / redis） | `agenticx/studio/storage/backend.py`、`local_file.py`、`redis_backend.py`、`factory.py` | `2026-08-04-ha-session-storage-abstraction` |
| 运行中 checkpoint 与崩溃续跑（HA 模式默认开） | `agenticx/runtime/checkpoint.py`；`AgentRuntime._write_run_checkpoint`（`agent_runtime.py` 约 L3817-3862）；`SessionManager.resume_interrupted_sessions`（`session_manager.py` 约 L1159） | `2026-08-04-ha-agent-checkpoint-resume` |
| 协调总线：会话锁、取消广播、事件追加与读取 | `agenticx/runtime/coordination/bus.py`、`redis_bus.py`、`in_process.py`、`leader.py`；`SessionManager.acquire_session_run_lock`（约 L955-975） | `2026-08-04-ha-coordination-bus` |
| 调度 leader 与运维 | `agenticx/runtime/coordination/leader.py` 等 | `2026-08-04-ha-scheduler-and-ops` |
| 单会话事件 hub 与只读重新附着 | `agenticx/studio/session_event_hub.py`（`DEFAULT_BUFFER_MAXLEN = 400`）；`GET /api/sessions/{session_id}/stream`（`server.py` 约 L5570）；桌面 `desktop/src/utils/session-reattach.ts`、`ChatPane.tsx` 约 L7961、L8190 | `2026-05-29-live-sse-reattach-per-session-event-bus` |
| 工具调用身份与按会话追加账本 | `agenticx/reliability/call_identity.py`、`call_ledger.py`（状态 `dispatched / completed / failed`，裁决 `FRESH / REPLAY_SKIP / AMBIGUOUS / IDENTITY_CONFLICT`） | `2026-09-12-sdk-reliability-01-call-identity` |
| SDK 侧 RunState 持久化 | `agenticx/reliability/run_state.py` | `2026-09-12-sdk-reliability-02-sdk-durability` |
| 重放安全分层否决 | `agenticx/reliability/replay_policy.py`（`replay / skip_use_recorded / mark_unknown / abort`） | `2026-09-12-sdk-reliability-03-replay-safety` |
| 故障注入可靠性基准 | `agenticx/evaluation/reliability_runner.py` | `2026-09-12-sdk-reliability-04-fault-injection-bench` |
| fail-closed 默认姿态 | `agenticx/runtime/harden_flags.py` `reliability_posture()` 默认 `strict` | `2026-09-12-sdk-reliability-05-fail-closed-defaults` |
| 运行时副作用守卫 | `agenticx/runtime/effect_guard.py` `EffectGuard.before_dispatch / after_result` | `2026-10-12-moat-01-runtime-effect-guard` |
| durable job 租约 | `agenticx/runtime/durable_jobs/`（`store.py`、`worker.py`、`models.py`） | `2026-10-01-openmuse-01-durable-job-lease` |
| 停止回合与 durable job 解耦 | `agenticx/runtime/turn_abort.py` | `2026-10-01-openmuse-02-turn-abort-vs-durable` |
| 重放事件账本与安全分支 | `agenticx/runtime/replay_ledger/`（`recorder.py`、`store.py`、`branch_service.py`、`context_checkpoint.py`、`workspace_snapshot.py`） | `2026-09-10-long-run-replay-01-event-ledger` 等 |
| 托管 Agent 宿主与企业运行时 | `agenticx/managed/`（`protocol.py` `agx-ma/2026-11`、`events/state_machine.py`、`host/work_queue.py`、`host/ingest.py`）；`enterprise/apps/agent-runtime/`（PG 事件库、PG 工作队列） | `2026-10-25-managed-agents-master` 及其子规划 |

结论：AGX 已经有「意图先于副作用写账」「崩溃后不盲重跑」「事件序号与重新附着」「托管面工作租约」这些底座。**本计划不新建一套 Durable Runtime，也不移植 Java 实现。**

### 1.2 仍然缺的（逐项核实）

| ID | 差距 | 证据 | 用户可感知的后果 |
|---|---|---|---|
| G-01 | **插话通道只接了一半。** `TurnSteerQueue` 有消费端，全仓库没有 `enqueue` 调用方；`_persist_steer_text` 只追加内存 `chat_history`；停止时 `discard()` 静默丢弃 | `agenticx/runtime/loop_detector.py` L98-131；`agent_runtime.py` L2061-2070、L4837-4842；`rg "turn_steer\.enqueue"` 零命中 | 生成中只能「停止再追问」。补充约束会打断正在跑的工具链；停止前尚未注入的内容会丢 |
| G-02 | **观察重放依赖内存。** 重新附着默认关（`runtime.live_reattach_enabled` 默认 `False`）；hub 只缓存 400 条；`replay_gap` 只发一个提示事件，没有快照重同步协议；助手消息没有 attempt / revision，重连后可能重复拼接 | `agenticx/studio/continuation.py` L49-51；`session_event_hub.py` L21、L47-55；`server.py` 约 L5630-5641 | 切走窗格或重启 `agx serve` 后回来，看不到进行中的输出，或与 `messages.json` 快照对不上 |
| G-03 | **工具结果没有「已接受」与「已应用」之分，也没有执行器能力位。** 账本只有 `dispatched / completed / failed`；崩溃前已派发的调用只能整体判为 `AMBIGUOUS` 或「结果未知」；无法按原身份查询远端操作 | `call_ledger.py` L29、L211-231；`effect_guard.py` L165-176 | 远端沙箱或长任务在宿主重启后，只能提示用户手动核验，不能接回原操作 |
| G-04 | **后台命令与沙箱执行不跨进程。** `bash_bg_start` 的作业表是进程内 dict；沙箱后端无执行 journal | `agenticx/cli/agent_tools.py` 约 L5940-5960 `_BASH_BG_JOBS`；`agenticx/sandbox/backends/`（`docker.py`、`microsandbox.py`、`remote.py`、`subprocess.py`） | `agx serve` 重启后，正在跑的长测试或构建与会话失联，结果无法回填 |
| G-05 | **托管面重启后不续跑。** 宿主重启把运行中会话统一结算成 `idle / retries_exhausted`，悬空任务记 `host_restarted` 失败；Worker 心跳超时的工作项被 `stopped`，注释写明不重新入队 | `agenticx/managed/host/service.py` L138-178；`agenticx/managed/host/ingest.py` L206-245；`events/state_machine.py` L324-337 | 企业云端会话遇到发布或宿主替换，用户必须手动「继续」 |
| G-06 | **多副本下没有写入 fencing。** Redis 会话锁有 owner、TTL、心跳和 `on_lost` 本地中断，但 Redis 不可用时降级放行；存储写入不校验持有者 | `redis_bus.py` L207-236；`session_manager.py` L955-975 | 仅影响 HA 多副本：锁丢失与旧副本收尾写重叠时，可能覆盖新主人的状态 |
| G-07 | **提交去重只在内存。** `client_turn_id` 记在会话对象的 `deque(maxlen=64)` 上 | `server.py` 约 L3784-3800 | 重启或多副本下，响应丢失后的重试可能产生第二个相同用户回合 |

### 1.3 结论：做，按价值分三波

值得做。G-01、G-02 是桌面用户每天会碰到的；G-03、G-04 是「工具在独立沙箱中异步执行，宿主替换后接回」的前提；G-05 是企业托管面的可用性缺口。G-06、G-07 只在 HA 多副本部署下有意义，放最后。

---

## 2. 参照：借什么、不借什么

| 参照机制 | 借鉴 | 不借鉴 |
|---|---|---|
| Python 服务层：持久输入 FIFO + 单次 submission 租约（`app/_bus_ops.py` L367-399 `create_chat_submission`） | 提交身份持久化，响应丢失后重试返回原回合 | 整套 Redis 消息总线与配额准入；AGX 已有协调总线 |
| Python 服务层：插话先预留、注入后确认（`app/_bus_ops.py` L774-866 `steer_chat_input`；`app/middleware/_steering_middleware.py` `acknowledge`；SDK `middleware/_steering.py` L25-35「推理前检查；工具执行期间收到的输入等到下一次推理」） | 状态机 `queued → reserved → applied`；注入成功才确认；失败项留在队列可编辑 | 把排队的「下一轮输入」和插话做成同一条队列（AGX 的停止续写语义不同，见契约 C-02） |
| Python 服务层：事件日志不透明游标合并实时事件（`app/_router/_session.py` L942-1010） | 先订阅、再重放、按游标去重 | 不透明游标编码；AGX 已有整数 `seq` |
| Java 版：租约 epoch fencing（`TransactionalSessionBackend.claimOutcome / owned`） | 新主人 epoch 加一，旧 epoch 的写被拒 | Java 事务后端、RocketMQ Brain/Hands 部署 |
| Java 版：工具三段状态与 `UNKNOWN`（`beginDispatch / acceptResult / applied`；`ExecutionRecovery.resolve`） | 已接受结果与已应用分离；能力位决定 query 还是 `UNKNOWN` | `durable.v1` 全套 schema |
| Java 版：提交事件与 live 预览分离；attempt / revision 替换未完成文本（`EventProjection`） | 权威文本只来自已提交事件，delta 可丢 | Session / Thread / Turn / Run 四层资源模型整体迁入 Studio |

---

## 3. 北极星与非目标

### 3.1 一句话

> 一次用户回合有稳定身份。生成中可以插话而不打断工具链；关掉窗格、重启应用或宿主被替换，回来后看到的是同一回合、同一份输出；已经派发到沙箱或后台的长任务，能按原身份接回结果，接不回就明确标为「结果未知」，绝不盲重跑。

### 3.2 非目标（全计划级，严禁顺手做）

- 不移植 AgentScope Java Durable 的任何源码，不引入 RocketMQ，不新增 Session / Thread / Turn / Run 四层资源模型到 Studio。
- 不改变现有「停止」按钮语义：停止仍是停止当前回合，停止后的追问仍按「上一轮 query + 已生成部分 + 新 query」续写。
- 不让模型流从半个 token 续写。未提交的模型调用一律视为需要重新调用。
- 不做跨副本自动接管的默认开启。HA 能力仍默认关闭，`local` / `inprocess` 后端语义不变。
- 不改 Enterprise Go 网关（`enterprise/apps/gateway`），不改 admin-console / web-portal 的聊天页面。
- 不重做群聊路由、分身委派业务语义、`durable_jobs` 公共 API、`replay_ledger` 分支功能。

---

## 4. 分层职责

```mermaid
flowchart TB
  subgraph desktop [桌面端 Electron + React]
    paneInput["ChatPane 输入区：插话 / 排队 / 停止"]
    paneStream["ChatPane 流：seq 续订与快照重同步"]
  end
  subgraph studio [Studio 后端 agx serve]
    steerApi["插话 API 与持久队列"]
    eventLog["会话事件日志：seq + 保留窗口"]
    admit["提交受理：client_turn_id 持久去重"]
  end
  subgraph framework [框架 agenticx/runtime 与 reliability]
    runtime["AgentRuntime 轮次边界注入"]
    ledger["CallLedger 三段状态 + 能力位"]
    bgjournal["后台命令与沙箱执行 journal"]
  end
  subgraph managed [托管面 agenticx/managed + enterprise agent-runtime]
    resume["重启后按工具边界续跑"]
    requeue["Worker 丢失后安全重新入队"]
  end
  paneInput --> steerApi --> runtime
  paneStream --> eventLog
  admit --> runtime
  runtime --> ledger --> bgjournal
  runtime --> eventLog
  resume --> ledger
  requeue --> ledger
```

| 层 | 负责 | 不负责 |
|---|---|---|
| 框架（`agenticx/runtime`、`agenticx/reliability`、`agenticx/sandbox`） | 插话在轮次边界注入；工具账本三段状态与恢复决策；后台与沙箱执行 journal | HTTP、UI、租户鉴权 |
| Studio（`agenticx/studio`） | 插话与提交的 HTTP 入口和持久化；会话事件日志；快照重同步端点 | 渲染；多租户 |
| 桌面（`desktop/`） | 输入区三种动作；重连续订与重同步；插话状态展示 | 任何持久化决策 |
| 托管面（`agenticx/managed`、`enterprise/apps/agent-runtime`） | 重启续跑判定；工作项安全重新入队；PG 迁移 | 控制面增删改；网关 |

---

## 5. 冻结契约

子规划只能实现这些契约，不能改写。字段名、文件名、事件名、状态名都以本节为准。

### C-01 回合身份与提交受理

- 回合身份继续使用 `AgentRuntime._current_turn_id`（已写入 `AgentCheckpoint.turn_id`）。不新建第二套 id。
- `client_turn_id` 的去重从内存 `deque` 升级为持久记录：`~/.agenticx/sessions/<session_id>/turn_admissions.jsonl`，每行 `{"v":1,"client_turn_id":str,"turn_id":str,"input_digest":sha256_hex,"admitted_at":float}`，fsync 追加。
- 规则：同一 `client_turn_id` 且 `input_digest` 相同，返回原 `turn_id`（SSE 首帧 `{"type":"done","data":{"duplicate":true,"turn_id":...}}`）；`input_digest` 不同返回 HTTP 409 `{"detail":"client_turn_id_conflict"}`；保留最近 500 条，超出从文件头裁剪。
- `input_digest` = `sha256(canonical_json({"text":..., "context_files":[...], "image_count":int}))`，canonical JSON 使用 `agenticx/reliability/call_identity.py` 中已有的 `canonical_payload`。
- 归属：G-07，P2 波（W3）。写入失败时：`strict` 姿态拒绝受理（HTTP 503 `admission_unavailable`），`legacy` 回退到现有内存去重。

### C-02 插话（steer）

- 三种动作的语义固定：
  - **插话**：写入当前运行回合的插话队列，在下一次模型调用前作为 user 消息注入。不中断正在执行的工具，不取消已派发的调用。
  - **排队**（不在本计划实施，仅保留语义）：当前回合结束后作为新回合提交。
  - **停止**：保持现有行为不变。
- 持久文件：`~/.agenticx/sessions/<session_id>/steer_inputs.jsonl`，fsync 追加，事件溯源（最后一条同 id 记录为准）。每条：
  `{"v":1,"id":str,"turn_id":str,"text":str,"state":"queued"|"applied"|"returned"|"failed","created_at":float,"updated_at":float,"applied_round":int|null,"error":str|null}`。
- 状态机：`queued → applied`（注入并持久化 user 消息成功后才写）；`queued → returned`（回合在注入前结束，含停止、正常结束、失败、崩溃恢复）；`queued → failed`（校验失败，例如超长）。`applied`、`returned`、`failed` 为终态。
- 注入时写入的 user 消息：`{"role":"user","content":text,"metadata":{"source":"steer","steer_id":id,"applied_round":n}}`，写入 `chat_history` 与 `agent_messages` 两个视图，并走现有 `messages.json` 持久化路径；持久化失败则该条保持 `queued`，本轮不注入。
- `returned` 的插话由桌面放回输入框（不自动重发）。
- 单条上限 4000 字符；单回合最多 8 条 `queued`，超出返回 HTTP 429 `steer_queue_full`。
- HTTP：`POST /api/sessions/{session_id}/steer`，body `{"steer_id":str,"turn_id":str,"text":str}`。同 `steer_id` 同内容幂等返回原记录；内容不同 409 `steer_id_conflict`；`turn_id` 不是当前运行回合返回 409 `turn_not_active`。`GET /api/sessions/{session_id}/steer?turn_id=` 返回列表。
- SSE 事件：`steer.queued`、`steer.applied`、`steer.returned`、`steer.failed`，`data` 为上面的整条记录。
- 运行时接线点：沿用 `agent_runtime.py` L4841 的 `drain` 位置，即「上一轮工具全部完成、下一次模型调用之前」。`TurnSteerQueue` 改为从持久文件读取 `queued` 项，不再只靠内存列表。现有两处 `discard()` 改为置 `returned`，但范围不同：
  - L4245（新回合开始，此时 `_current_turn_id` 已是新回合）只处理 `turn_id != 当前回合` 的 `queued`；
  - 停止路径只处理 `turn_id == 当前回合` 的 `queued`。除 L4838 外还有 5 处停止返回点（模型流、回退流、等待循环、工具循环开头、单工具等待），都必须做同一转换；
  - 回合正常结束时先关闭该回合插话受理，再把未注入的当前回合记录置为 `returned`，在流的 `done` 之前发出；新回合开始仍回收崩溃遗留项。2026-12-03 实测发现，无下一次模型调用时等到下一回合处理，会让输入一直停在 `queued`，与上方状态机冲突。
- 补充错误码（2026-12-02 由 DT-01 起草时补齐）：空白或超过 4000 字符返回 HTTP 400 `{"detail":"steer_text_invalid","record":<failed 记录>}` 并写 `failed`；超过 16000 字符只返回 400、不落盘；id 不合格返回 400 `steer_id_invalid` / `turn_id_invalid`；写文件失败返回 503 `steer_unavailable`；功能关闭返回 404 `feature_disabled`。
- `GET` 响应固定为 `{"active_turn_id": str | null, "items": [记录...]}`。`active_turn_id` 是客户端在发第一条插话之前获知当前回合 id 的唯一通道。
- 回滚开关 `runtime.steer_enabled`（环境变量 `AGX_STEER_ENABLED` 优先），默认开。关闭时运行时回到旧的内存队列。

### C-03 会话事件日志与快照重同步

- 每个会话事件已有单调整数 `seq`（`SessionEventHub`）。新增持久事件日志 `~/.agenticx/sessions/<session_id>/events.jsonl`，只记录**提交类事件**，每行 `{"v":1,"seq":int,"type":str,"data":obj,"ts":float}`。
- 提交类事件白名单：`tool_call`、`tool_result`、`final`、`error`、`done`、`steer.*`、`message.completed`、`subagent_*`。`token` 与思考增量等 delta **不写入**。
- 保留：每会话最近 2000 条或 8 MiB，先到者为准；裁剪后记录 `retained_after_seq`。
- SSE 帧增加 `id: <seq>` 行（现有 `data:` 行不变）。
- 重新附着：`GET /api/sessions/{session_id}/stream` 在提交事件已无法补全时，发送 `{"type":"resync","data":{"snapshot_seq":int}}` 后关闭流。「无法补全」指：`since_seq < retained_after_seq`；或 hub 不在、且 `since_seq` 大于日志最后一条的 seq；或日志不存在且 hub 缓冲也不覆盖。hub 缓冲被 token 挤出、但日志仍覆盖时，用日志补洞，不发 `resync`。客户端收到后调**不分页**的 `GET /api/session/messages`，用响应新增的字段 `snapshot_seq` 作为下一次续订的 `since`。原 `replay_gap` 事件不再发送。
- 快照过滤：回合运行中，GET 只隐藏「本 hub 创建之后写入、带 `message_id` 但尚未盖 `event_seq`」的助手行；hub 创建前的历史行、以及回合结束（`is_runtime_done`）之后的所有行一律保留。
- 群聊事件（`group_reply` 等）不进日志；群成员助手行的身份通过 `message.completed` 记录，正文仍以 `messages.json` 为准。
- `message_id` 粒度：终稿、中断残句、循环停止摘要共用 `msg_<turn_id>`；工具轮前言用 `msg_<turn_id>:<attempt>`；群成员每行一个新 id。
- 助手消息新增 `message_id`（同一回合内稳定）、`attempt`（每次新的模型调用加一）、`revision`（同一 attempt 内重放加一）。客户端按 `(message_id, attempt, revision)` 取最大者替换，不追加。
- `runtime.live_reattach_enabled` 的默认值翻转为 `True` **只**在 DT-04 完成且通过验收后进行，并作为单独 FR，保留回滚开关。

### C-04 工具执行三段状态与能力位

- `CallLedger` 追加两个 op，旧 op 不变，`v` 仍为 1（新 op 对旧读取器是可忽略的未知 op；`_apply_line` 对未知 op 返回 `False` 已有此行为）：
  - `{"op":"unknown","call_id":...,"reason":str}`：已派发、结果无法确认。状态 `unknown`，非终态。
  - `{"op":"applied","call_id":...,"round_idx":int}`：结果已写入模型上下文并持久化。
- `CallState` 扩为 `"dispatched" | "completed" | "failed" | "unknown"`，另加布尔 `applied`。
- `reconcile` 的新增规则：`unknown` 返回 `Verdict.AMBIGUOUS`；`completed` 且 `applied=False` 返回 `REPLAY_SKIP` 并复用 `result_payload`（与现行一致）；`completed` 且 `applied=True` 不允许再次应用。
- 执行器能力位：新数据类 `ToolRecoveryCaps(idempotent_start: bool=False, lookup_by_id: bool=False, cancellation: bool=False, output: bool=False)`，放在 `agenticx/reliability/recovery_caps.py`。工具通过注册表声明，未声明即全 `False`。
- 恢复决策函数 `resolve_dispatched_call(caps, record, query_fn, start_fn) -> ResolveOutcome`，语义与 Java `ExecutionRecovery.resolve` 等价：
  - 已终态直接返回；
  - `lookup_by_id` 为真则查询；查询得 `not_found` 且 `idempotent_start` 为真才允许重新启动；
  - 都不满足返回 `unknown`；
  - 查询或启动抛异常一律返回 `unknown`，绝不推断「没发生」。
- 稳定执行身份：`execution_id = "exec_" + sha256(session_id + "\x00" + turn_id + "\x00" + tool_call_id)[:32]`。这是给可查询执行器用的外部身份，不替换 `EffectGuard` 现有带随机后缀的账本 `call_id`。

### C-05 后台命令与沙箱执行 journal

- 位置：`~/.agenticx/sessions/<session_id>/executions/<execution_id>/`，文件 `request.json`、`launcher.json`（`{"pid":int,"start_identity":str}`）、`output.log`、`result.json`（`{"state":"succeeded"|"failed"|"cancelled","exit_code":int|null,"finished_at":float}`）、`cancel`（存在即请求取消）。
- 创建规则：`os.mkdir` 目录成功才允许启动；目录已存在则比较 `request.json` 的命令与参数，不同报错，相同不再启动第二个进程。
- 查询规则：有 `result.json` 返回终态；无结果但 `launcher.json` 中进程身份仍存活返回 `running`；否则返回 `unknown`。**不得**因为找不到结果而重新运行。
- 进程身份：Linux 用 `/proc/<pid>/stat` 的 starttime，macOS 用 `ps -o lstart= -p <pid>`，Windows 用 `psutil.Process(pid).create_time()`（psutil 已是可选依赖时用，否则记 `null` 并按 `unknown` 处理）。
- 能力位：`bash_bg_start` 及沙箱 `exec` 声明 `ToolRecoveryCaps(idempotent_start=False, lookup_by_id=True, cancellation=True, output=True)`。

### C-06 托管面续跑

- 宿主重启时，对每个 `running / rescheduling` 会话，读取事件流判断「最后一个已提交边界」：
  - 若所有工具调用均已终态，且该会话的 `resume_attempts < 2`，写 `session.status_rescheduling` 事件并重新入队，`resume_attempts` 加一；
  - 若存在非终态工具调用，对声明了 `lookup_by_id` 的调用按 C-04 解析，其余标 `unknown` 并让会话进入 `requires_action`（等待用户核验），不再统一写 `retries_exhausted`；
  - 预算耗尽沿用现有 `retries_exhausted`。
- Worker 心跳丢失：工作项无未终态外部调用、且 `attempts < work_max_attempts` 时，回到 `queued`（`attempts` 在下一次 claim 时照常加一）；否则保持现有 `stopped`。`attempts` 目前只自增、没有上限（`agenticx/managed/host/work_queue.py` L210、`enterprise/apps/agent-runtime/ma_agent_runtime/pg_work_queue.py` L203），因此新增配置 `work_max_attempts`：框架侧作为 `SqliteWorkQueue` 构造参数，企业侧环境变量 `MA_RUNTIME_WORK_MAX_ATTEMPTS`，默认 3，合法范围 1–10。
- 两套工作队列必须同时实现：SQLite（`agenticx/managed/host/work_queue.py`）与 PG（`enterprise/apps/agent-runtime/ma_agent_runtime/pg_work_queue.py`），行为以同一组契约测试约束。
- 新增事件类型与字段必须进入 `agenticx/managed/protocol.py`，协议版本字符串不变（`agx-ma/2026-11`），新增字段一律可选。
- PG 迁移只加列不改列：`ma_sessions.resume_attempts INTEGER NOT NULL DEFAULT 0`（表定义在 `enterprise/apps/agent-runtime/ma_agent_runtime/tables.py` L34）；SQLite 会话表同步加同名列。

### C-07 写入 fencing（仅 HA）

- Redis 锁值从 `owner` 改为 `owner:epoch`，epoch 为 `INCR agx:lock_epoch:<session_id>` 的结果。
- `SessionStorage` 写入（messages、agent_messages、agent_state、checkpoint）在 HA 后端携带 epoch，用 Lua 脚本比较当前锁值，不匹配抛 `FencedWriteError`，运行时据此中断本地回合，不计入失败重试。
- `strict` 姿态下 Redis 不可用时不再降级放行新回合，返回 `session_busy_elsewhere` 等价错误；`legacy` 保持降级放行。

---

## 6. 关键数据流

```mermaid
sequenceDiagram
  participant U as 桌面输入区
  participant S as Studio
  participant R as AgentRuntime
  participant L as CallLedger
  participant X as 后台或沙箱执行
  U->>S: POST steer(steer_id, turn_id, text)
  S->>S: steer_inputs.jsonl 追加 queued
  S-->>U: SSE steer.queued
  R->>L: 上一轮工具结果 applied
  R->>S: 读取 queued 插话并写 user 消息
  S-->>U: SSE steer.applied
  R->>L: record_dispatch
  R->>X: 按 execution_id 启动
  Note over R,X: agx serve 重启
  R->>X: 按 execution_id 查询
  X-->>R: succeeded 或 running 或 unknown
  R->>L: completed 或 unknown
```

---

## 7. 风险与对策

| 风险 | 对策 |
|---|---|
| 插话注入打乱 provider 要求的 `assistant(tool_calls)` / `tool` 配对 | 只在 C-02 规定的边界注入：上一轮工具结果已全部写入之后、下一次模型请求之前。验收必须覆盖「插话落在并行工具执行期间」 |
| 事件日志 fsync 拖慢高频流 | 只写提交类事件，不写 token；按批 flush（每 200ms 或每 20 条）并在 `final` / `done` 时强制 fsync |
| 默认开启重新附着引入回归 | 默认值翻转单独成 FR，先在设置中提供开关灰度 |
| 后台进程身份在跨平台上不可靠 | 取不到身份即返回 `unknown`，宁可让用户核验也不重跑 |
| 托管面续跑重复调用外部效果 | 续跑只在工具全部终态时自动进行；非终态一律走 C-04 决策，未声明能力位的进入 `requires_action` |
| 与现有 `effect_guard` 双重拦截 | DT-05 必须写明执行顺序：`EffectGuard.before_dispatch` 仍是第一道；三段状态只扩展其账本，不另起拦截 |

---

## 8. 子规划清单

分三波。每波的子规划可并行起草；实施按依赖顺序。

| 子规划 | 文件名（落盘 `pending/`） | 内容 | 差距 | 波次 | 依赖 | Suggested-Impl-Model | 理由 |
|---|---|---|---|---|---|---|---|
| DT-01 | `2026-12-02-dt01-steer-backend.plan.md` | 插话持久队列、运行时边界注入、Studio API 与 SSE 事件 | G-01 | W1 | 无 | GPT-5.6（强推理档） | 动对话主循环与消息配对，序列敏感 |
| DT-03 | `2026-12-02-dt03-session-event-log.plan.md` | 提交类事件持久日志、SSE `id`、`resync`、`snapshot_seq`、助手消息 attempt / revision | G-02 | W1 | 无 | Grok 4.7（代码专精中档） | 后端接线与文件格式，契约已写全 |
| DT-05 | `2026-12-02-dt05-call-ledger-three-phase.plan.md` | `CallLedger` 新 op、`ToolRecoveryCaps`、`resolve_dispatched_call`、`applied` 写入点 | G-03 | W1 | 无 | Grok 4.7 | 纯 Python 框架，单测友好 |
| DT-02 | `2026-12-02-dt02-steer-desktop.plan.md` | 生成中输入区的「插话」动作、插话气泡状态、`returned` 回填输入框 | G-01 | W2 | DT-01 | Claude Sonnet 5.5 | 需要交互与视觉判断，但范围小 |
| DT-04 | `2026-12-02-dt04-desktop-resync.plan.md` | 桌面按 `seq` 续订、`resync` 处理、按 `(message_id, attempt, revision)` 替换；默认值翻转 FR | G-02 | W2 | DT-03 | GPT-5.6 | 流式状态与多窗格一致性，回归面大 |
| DT-06 | `2026-12-02-dt06-execution-journal.plan.md` | `bash_bg_start` 与沙箱 `exec` 的执行 journal、跨重启查询与回填 | G-04 | W2 | DT-05 | Grok 4.7 | 跨平台进程身份，规则已定 |
| DT-07 | `2026-12-02-dt07-managed-resume.plan.md` | 托管宿主重启续跑、Worker 丢失安全重新入队、PG 迁移 | G-05 | W3 | DT-05 | GPT-5.6 | 状态机与跨副本一致性 |
| DT-08 | `2026-12-02-dt08-ha-fencing-admission.plan.md` | Redis 锁 epoch、存储写入 fencing、`turn_admissions.jsonl` 持久去重 | G-06、G-07 | W3 | DT-03 | GPT-5.6 | 并发正确性，需要 Lua 与故障注入 |
| DT-09 | `2026-12-02-dt09-fault-matrix.plan.md` | 扩展 `reliability_runner` 故障矩阵：插话、重连、后台执行、托管续跑的 kill -9 场景 | 全部 | W3 | DT-01..DT-08 | Grok 4.7 | 测试样板为主 |

**W1 合入顺序：** 三份子规划都改 `agent_runtime.py` 的 `run_turn` 开头（`_current_turn_id` 赋值之后），DT-01 与 DT-03 还都在 `server.py` 的 import 区插行。按 DT-05 → DT-01 → DT-03 串行合入；后一份开工前 rebase 到前一份合入后的主干，重新核对子规划里的行号，且只按锚点代码定位，不按旧行号整段替换。

**起草节奏：** 本轮只起草 W1 的 DT-01、DT-03、DT-05。W1 合入后，再依据实际落地情况起草 W2；W3 同理。这样避免后续子规划基于未落地的接口写死细节。

```mermaid
flowchart LR
  dt01["DT-01 插话后端"] --> dt02["DT-02 插话桌面"]
  dt03["DT-03 事件日志"] --> dt04["DT-04 桌面重同步"]
  dt03 --> dt08["DT-08 fencing 与受理"]
  dt05["DT-05 三段账本"] --> dt06["DT-06 执行 journal"]
  dt05 --> dt07["DT-07 托管续跑"]
  dt02 --> dt09["DT-09 故障矩阵"]
  dt04 --> dt09
  dt06 --> dt09
  dt07 --> dt09
  dt08 --> dt09
```

### 波次验收门

| 波次 | 进入下一波的条件 |
|---|---|
| W1 | 三个子规划各自 AC 全绿；`pytest` 相关文件全绿；`agx serve` 冷启动 smoke 通过；`reliability_runner` 现有场景数字不退化 |
| W2 | 桌面 `npm run test` 与类型检查通过；手工验收：生成中插话、切窗格回来、重启 `agx serve` 回来三条路径各录一次 |
| W3 | 托管面 PG 契约测试通过；DT-09 新增场景的「重复副作用率」为 0 |

---

## 9. 子规划模板（起草者必须遵守）

每个子规划必须包含以下章节，缺一不合格：

1. 标题，随后三行：`Planned-with: <模型>`、`Suggested-Impl-Model: <模型>`、`Parent-Plan: 2026-12-02-durable-turn-master`。
2. **Goal**：一句话。
3. **根因与证据**：引用本文件第 1.2 节对应 G-ID，并把实际读过的文件路径、函数名、行号范围写全。行号必须是起草时在仓库中核对过的。
4. **In scope / Out of scope**：Out of scope 至少包含本文件第 3.2 节中与该子规划相关的条目。
5. **契约引用**：列出实现的 C-ID 及字段，原样复制，不得改名。
6. **改动清单**：每个改动点写「文件路径 + 函数或类名 + 行号或锚点代码片段 + before / after 意图（伪代码或代码片段）」。新文件写完整的模块骨架（类、函数签名、docstring 要点）。
7. **FR / NFR / AC**：每条 FR 至少一条 AC。AC 写测试文件名、测试函数名、断言点和构造数据。
8. **测试命令**：可直接复制运行的命令。
9. **回滚方式**：配置开关或 revert 范围。
10. **no-scope-creep 边界**：明确列出不得碰的文件或函数。

Python 新文件遵守仓库规范：英文注释与 docstring、文件头 `Author: Damon Li`、绝对导入、禁止函数内 import（有循环依赖时注明原因）。

---

## 10. 已知未决项

| 项 | 现状 | 何时决定 |
|---|---|---|
| 「排队」动作（当前回合结束后自动提交下一条）是否要做 | C-02 只保留语义，不实施 | W2 结束后看插话使用数据 |
| 模型调用级 `unknown`（provider 已开始但结果未提交） | 本计划不做；模型流中断仍按现有部分回复加续写处理 | DT-09 数据出来后评估 |
| 企业 web-portal 是否接入插话 | 非目标 | 托管面 DT-07 完成后另立项 |
| 「账本已接受结果、工具消息尚未落盘」时崩溃 | DT-05 只记 `applied` 与 `unknown`，恢复时仍显示「结果未知」，不把账本里的结果正文插回上下文，因为那需要改恢复文案 | DT-09 测出该窗口的实际发生率后决定是否单独立项 |

---

## 11. 变更记录

| 日期 | 变更 | 原因 |
|---|---|---|
| 2026-12-02 | 初稿 | 基于两份上游锁定版本与本仓库现状核对 |
| 2026-12-02 | C-06 改为新增 `work_max_attempts`，并要求 SQLite / PG 两套队列同时实现 | 核对发现 `attempts` 只自增、没有上限 |
| 2026-12-02 | C-03 改写 `resync` 触发条件，补快照过滤规则、群聊事件不入日志、`message_id` 粒度 | DT-03 起草与评审时发现：字面规则会在日志可补洞时也关流；不加 baseline 会在开关打开后隐藏历史助手行；`interrupted` 会保留已结束的 hub |
| 2026-12-02 | C-02 拆分两处 `discard` 的范围，补 5 处停止返回点、400/503/404 错误码、GET 信封与 `runtime.steer_enabled` | DT-01 起草时发现新回合开始时 `_current_turn_id` 已是新值，原契约会误伤新回合的插话 |
