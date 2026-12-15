# ED-008 客户端断开后任务持续执行与结果留存

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `a541e81326349afc3185b9c2cafc4c44157bd836`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

执行节点保持运行、仅客户端断开时，任务不被连带取消地跑完并把结果持久化，同一会话重连后可查得终态与产物；无客户端订阅、实际断开、现场联验三层证据严格分开，离线层不冒充现场层。

## 2. 根因与证据

对应主规划 G-02（兼 G-03 的断开后可见性面），波次 W1b，由 ED-062/ED-078 就绪后联验。口径以 `../wave0/01-review.md` 对 008 的修正为准：**断开的是客户端，不是执行节点**；保持服务端执行服务运行，关客户端后验证任务完成、结果留存、重连可查，与 062 联验；不要以 ED-007（跨节点接管）或审批跨节点持久化为前置。`../wave0/01.md` 第 12 行的原口径是“执行中断开本地 Worker、断线后云端重派发续跑”，对象与结论均已被复核覆盖，本规划按复核口径执行（原口径的云端重派发_worker 租约问题不在本规划）。本规划只做合成隔离离线方案与授权现场脚本设计：起草阶段未启动任何应用服务或真实内核、未联网、未连库。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 外部内核流的断开语义在代码中已明文：阻塞 turn 跑在 worker 线程，客户端断开后服务端继续执行、结果落入 `chat_history`，运行锁只在 turn 落定后释放（`_release_after_turn` 看护任务） | `agenticx/studio/server.py` `_external_harness_chat_stream` 文档注释 `_release_after_turn` | 340-346、390-400 |
| 该保留行为由 GeneratorExit/CancelledError 分支实现：turn 未完成时把锁释放交给看护任务并向上抛出，不取消 turn 本身；这正是离线可合成复现的断开点 | `agenticx/studio/server.py` `_external_harness_chat_stream` 的 `except (GeneratorExit, asyncio.CancelledError)` 分支 | 1034-1039 |
| **纠正（退修）**：消息响应没有 `runtime_open` 字段——它只是 handler 内传给 `visible_snapshot_messages` 的局部参数，响应体只有 `ok`/`messages`/`snapshot_seq`；且外部流路径不以事件汇存为运行指示，汇存只服务内置路径。任何以 `runtime_open=true` 作在途证据的设计都是虚构字段，本规划已删除该假设（在途证明改用 5.2 的观测时序） | `agenticx/studio/server.py` `get_session_messages`；`agenticx/studio/snapshot_view.py` `visible_snapshot_messages` | server.py 3133-3161（局部量 3148-3154）；snapshot_view.py 30-37 |
| **纠正（退修）**：本地进程内总线的 `acquire_session_lock` 无条件返回新锁对象、从不返回 None，因此本地二次 acquire 成功与否不能证明互斥；其上层 `acquire_session_run_lock` 的 None 分支只在跨副本总线实现下才可能出现。不宣称已验证分布式互斥 | `agenticx/runtime/coordination/in_process.py` `acquire_session_lock`；`agenticx/studio/session_manager.py` `acquire_session_run_lock` | in_process.py 63-67 区段；session_manager.py 999-1020 区段 |
| 内置/群聊路径：live reattach 默认开启时事件汇存在；保留运行时标志在汇存在时强制为真，断开检测命中后仅在“无汇存且未要求保留”时才取消运行时任务，汇存在时只记日志继续 | `agenticx/studio/continuation.py` `live_reattach_enabled`；`agenticx/studio/server.py` 群聊保留标志、`_group_chat_stream` 断开分支与 finally | continuation.py 49-51；server.py 4518-4523、4744-4749、4789-4800 |
| 单聊内置路径同构但无路由级断开用例：汇存在时保留标志强制为真、断开只置位不取消，finally 同样仅在无保留条件（`keep_alive` 为假）时 cancel 运行时任务；泄漏该路径即 §2 所指单聊缺口 | `agenticx/studio/server.py` 单聊保留标志、`_produce_meta_events`、运行时任务创建与 finally 取消条件 | 5092-5096、5137、5425、5578-5590 区段 |
| 汇存缓冲为环形队列（默认上限由构造参数决定、慢订阅者会断开），`publish_done` 在持久化后落 done 哨兵；重连回放可从环形缓冲按 seq 取严格更新的事件 | `agenticx/studio/session_event_hub.py` `SessionEventHub.publish`、`publish_done`、`replay_since` | 63-66、110-160、235-241 |
| 事件先落盘为按会话追加日志：仅已提交类事件写日志，seq 跨重开单调递增，保留策略决定旧 seq 是否还可回放 | `agenticx/studio/session_event_log.py` `is_committed_event_type`、`SessionEventLog`；`tests/test_session_event_log.py` 既有覆盖 | session_event_log.py 60-65；tests 14-43 |
| 只读重连端点存在且多级回退：汇存活跃走实时续订，汇存不在时按 `plan_reattach` 决策从落盘日志回放（`replayed_from_log`）、或需先请求快照同步（`resync`），再退到跨副本总线与本地回放账本 | `agenticx/studio/server.py` `GET /api/sessions/{session_id}/stream` `reattach_session_stream`；`agenticx/studio/session_event_log.py` `plan_reattach` | server.py 5773-5853；session_event_log.py 35-57 |
| 桌面端普通聊天两处均显式置 `keep_runtime_after_disconnect = true`，即产品客户端已选择保留语义，断开存续不依赖服务端猜测 | `desktop/src/components/ChatPane.tsx`、`desktop/src/components/ChatView.tsx` 请求体赋值（以符号文本核对，行号起草时为准） | ChatPane.tsx 11630；ChatView.tsx 1428 |
| 既有离线覆盖的边界：群聊断开存续与重连回放已有例、汇存单测与日志单测齐备；**外部内核流的断开保留行为没有任何用例**（wiring 套件全为 RecordingAdapter 同步 turn），单聊汇存路径也无路由级断开用例——这两条正是本规划要补的合成离线层 | `tests/test_smoke_group_reattach_hub.py` `test_group_turn_survives_client_disconnect`、`test_group_reattach_replays_and_continues`；`tests/test_smoke_session_event_hub.py`；`tests/test_studio_harness_wiring.py` 无 disconnect 用例 | group 181、412；hub 22-138 |
| 与 062/078/081 的衔接面已冻结在本树计划中：062 证明托管会话跨端同源并落 C-02；078 锁历史同源；081 锁执行中进度与断网补齐。ED-008 只在执行服务层证明“断开不取消、完成留存、同会话可查”，以会话标识为重连键，不新建映射表、不改 C-02 字段；跨端可见性结论归 062/078，执行中画面归 081 | `.cursor/plans/2026-12-15-ed-062-cross-device-task.plan.md` 第 14、43-45 行；078 第 61 行；081 第 38、162 行；总规划第 8 节定序 | 见各计划锚点行 |

## 3. In scope / Out of scope

### In scope

- 离线合成层（可先行，无需授权）：新增 `tests/test_ed008_client_disconnect.py`，以阻塞假适配器与汇存/日志种子在进程内合成三层证据中的前两层（见第 5.1 节），不启真实内核、不启桌面、不联网。
- 授权现场层：新增 `tests/ed008_client_disconnect_acceptance.py` 专用验收入口，沿用 ED-001/003/004 的门序纪律（纯环境段先验外层与被调路径授权，全部齐备才允许读 HEAD、探针、起真实任务），对两内核各完成“发任务 → 流中途关客户端 → 服务端续跑完成 → 同会话重连查询见终态与哨兵文件”。
- 仅当离线红测证明保留行为在当前实现上不成立时，在第 9 节条件范围内做最小修复（`server.py` 外部流断开看护或汇存保留分支、`harness_wiring.py` 的 turn 落盘点，二选其一按根因），且若修复落在 `server.py` 须先停报等待宿主授权冷启验证（见第 7 节），未获授权不得改该文件。

### Out of scope

- 不做执行节点重启/进程崩溃恢复（ED-005 的单实例中断恢复、ED-007 的双节点接管不在本规划；汇存内存态在进程死亡后不可用是已知边界，重连走落盘日志/账本回退仅作回放证据、不冒充任务在重启后自动续跑）。
- 不做跨端同源与画面核对（062 的桌面↔网页同任务、C-02 落盘；078 的历史同源；081 的执行中进度与断网补齐画面），本规划不写 `task.json`、不发明任务标识字段。
- 不以“无客户端订阅”冒充断开：任务全程无人订阅而事后查得结果，只证明持久化，不证明断开存续，两层在用例命名与脚本输出中分开（见第 5.1/5.2 节）。
- 不动审批挂起与澄清重入（ED-006/011）、不改调度选主语义；不新增事件总线订阅接口。
- 不改密码与凭据配置，不写客户资产；不以本机绑定推断云端托管链路可用或不可用（云端现场归 062）。

## 4. 契约引用

实现主规划 **C-01** 的证据侧要求（字段与状态原样照抄）：记录 `.rdflow/local/enterprise-delivery/ED-008/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`。离线层全绿但现场层未跑时上限 `blocked`（离线存续证据不能替代现场断开证据）；现场层门未过为退出码 2 → `blocked`，门过后断开存续断言失败为退出码 1 → `failed`。

只读引用既有接口与字段，不新增：重连查询面为 `GET /api/session/messages`（形状见 ED-001 计划的字段实证）与只读重连端点 `GET /api/sessions/{session_id}/stream`（查询参数 `since`、请求头 `Last-Event-ID`；回放终态标记 `replayed_from_log`、需同步标记 `resync`）；执行归属以 assistant 行 `metadata.harness`/`harness_status` 为准（无 `metadata.harness_id` 键）；**C-02 的 `task.json` 不在本规划落盘**（归 062/078 同次运行），本规划现场脚本只输出允许字段布尔与枚举（见 5.2 节）。

## 5. 改动清单

### 5.1 离线合成层：新增 `tests/test_ed008_client_disconnect.py`（三层证据分离）

- 位置：新文件，全部用进程内替身（阻塞假适配器、汇存与落盘日志种子、`AGX_HOME` 指向 tmp_path 的真实 `SessionManager`），不启应用服务进程、不连网络、不调用真实内核。测试显式分三组并在 docstring 声明层级：
- L1 无订阅留存（对照层，非断开证据）：`test_result_persisted_without_any_subscription`——假适配器直接 `run_external_harness_turn` 完成一轮后，用 `GET /api/session/messages` 等价的 manager 查询读回 assistant 行与内容，证明持久化本身成立；命名与注释禁止把本例描述为断开存续。
- L2 实际断开（核心层）：`test_external_harness_turn_survives_client_disconnect`：
  - 构造：把阻塞假适配器注册进 `harness_wiring` 注册表（手法同既有 wiring 夹具 `monkeypatch.setattr(hw, "_registry", reg)`），其 `turn` 进入后先置 entered 事件、再在 `threading.Event` 上等待（带超时兜底），返回固定哨兵结果；会话经真实 `SessionManager`（tmp 根）创建并绑定该假内核、设工作区。
  - 断开合成（时序钉死）：以异步生成器方式调用 `server._external_harness_chat_stream(payload, manager, harness_id)`；**先** `await anext(gen)` 只取首帧——该帧是服务端在调用适配器之前产出的 `turn_started` 进度帧（锚点 `server.py:419` 的 yield 先于 worker 线程真正进入 `adapter.turn`），首帧本身不算在途证据；**再**异步等待适配器 entered 事件置位（确认 worker 已真正进入 turn、finished 未置位），此时生成器正暂停在 yield 处，调用 `await gen.aclose()` 合成客户端流断开（触发 1034-1039 的 GeneratorExit 看护分支）。断言 aclose 时刻：entered 已置位、finished 未置位、适配器未被取消。
  - 配置副作用隔离（显式，先于流构造）：外部流在建 turn 任务前会调用 `maybe_sync_harness_settings(harness_id, provider, model)`（`server.py:369`），离线用例必须先以 monkeypatch 把 `agenticx.harness.harness_settings_sync.maybe_sync_harness_settings` 换成记录型无操作替身，并断言：恰被调用一次、参数为 (假内核标识, None, None)（本用例载荷不带 provider/model）、且 tmp `HOME` 下没有生成任何内核配置（如 `.codex/config.toml`）。禁止依赖“假内核不在分发名单而自然返回 None”的隐式巧合。
  - 锁语义（只观测 release 调用，不测互斥）：本地总线无条件发新锁（第 2 节纠正行），第二次 acquire 的成败不作断言。以透传计数包装裹住 `acquire_session_run_lock` 返回锁的 `release`（只计数并原样转发返回值/异常类型），并对 manager 的 `run_started`/`run_finished` 做计数包裹：断言 aclose 之后、适配器 release 置位**之前** release 调用为 0 次；置位并等待落定**之后** release 恰 1 次、`run_finished` 与 `run_started` 的增量配对相等（各为本轮开始时的基线加 1）。不断言、也禁止宣称验证了分布式互斥。
  - 续跑与留存：置位 release，轮询等待助手行落盘（超时上限明确），断言：恰一行 assistant 行、`metadata.harness` 为假内核标识、`harness_status == "success"`、内容含哨兵；适配器 turn 调用恰好 1 次（断开没有触发重跑或双写）。
  - 磁盘冷读重连查询：禁止以原 manager 的内存 `chat_history` 冒充落盘。新建第二个 `SessionManager` 实例（同 tmp 会话根）经持久化加载同一会话（`get` 走持久化恢复路径），或直接解析该会话落盘的消息文件，二选一并在用例中注明；断言冷读所得助手行与上述落盘行内容、归属、状态一致且会话标识相同（同会话重连可查，不冒充跨端）。
- L2b 汇存回放层：`test_reattach_replays_persisted_log_after_hub_gone`——以汇存发布两条已提交类事件并 `publish_done` 落盘，令汇存不可用（关闭汇存或切换到日志回放分支的同一前提），经路由级 TestClient 调 `GET /api/sessions/{id}/stream`（游标为 0 与中途 seq 各一次），断言回放行数、序号递增、`done` 标记为 `replayed_from_log`，且游标落在保留窗口之外时得到 `resync` 而非静默丢事件。汇存处于活跃期时的实时续订由 `test_smoke_session_event_hub.py` 既有覆盖引用，不重写。
- L2-single 内置单聊实际断开（独立层）：`test_single_turn_survives_client_disconnect`——群聊路径已有 `test_group_turn_survives_client_disconnect` 覆盖，本例只补**单聊**路径且不复用群聊用例：经进程内假 runtime（手法同群聊 smoke 的假路由器注入，但走单聊的 `_produce_meta_events` 生产者，锚点 `server.py:5137` 与任务创建 `5425`）发起一轮多事件回合；客户端在生产者尚未产出终态时退出流（等价于 `is_disconnected` 命中后离开消费循环）；断言汇存在时保留标志把运行时任务留下（finally 的 keep_alive 条件，锚点 5578-5590 区段）、生产者跑到终态、助手结果落盘且磁盘冷读（新 manager 实例或落盘文件）可复验，消费端断开次数不影响生产者完成。假 runtime 的事件序列由测试完全控制（进入事件置位、终态事件在断开后才发出），不得以真实模型或真实内核充当 runtime。
- 失败条件预置（改之前须先看到的红）：若 L2/L2-single 失败（断开后 turn 被取消、锁泄漏、结果未落盘、冷读不可见或重复 turn），最小修复只允许在 `server.py` 的 GeneratorExit 看护分支（锚点 1034-1039）或保留/finally 分支、或 `harness_wiring.py` 的 turn 落盘/单飞守卫（`run_external_harness_turn` 第 953 行起）按根因二选一处做；**生产红测先行停报**：出现红测即停在报告与定位，不在宿主上启动后端做冷启验证（冷启须宿主另行授权，见第 7 节）；禁止为测试绿而放宽断言。

### 5.2 授权现场脚本：新增 `tests/ed008_client_disconnect_acceptance.py`

**本次合入范围（2026-12-15）**：仅完成进程内断开验证与预检。脚本以 `inprocess_asgi` 标记进程内证据，成功也只返回 `blocked/inprocess_evidence_only`（退出 2）。下文真实客户端关流及第 7 节现场通过条件是待实施、待授权的验收目标，当前脚本不能签收现场项。离线回归不调用真实内核。

- 位置：新文件，门序与 ED-004 脚本同构（纯环境段 → 隔离段 → 来源与入口段 → 双内核统一预检段 → 执行段），入口契约固定如下：
- 授权变量（全部只读进程环境、由独立已授权测试环境预置，命令文本不赋值）：`ED008_REAL_KERNELS`（值为 1）、`ED008_TARGET_SERVICE`（值为 studio）、`ED008_ENV_ALIAS`（非空别名）、同一配置 `ED008_CHAT_PROVIDER` 与 `ED008_CHAT_MODEL`（只校验已设置且非空），以及两内核各自凭据环境（ANY 集合与 ED-001 脚本一致：codex 为 `OPENAI_API_KEY`/`CODEX_ACCESS_TOKEN`、opencode 为 `OPENCODE_AUTH_CONTENT`/`ANTHROPIC_API_KEY`/`OPENAI_API_KEY`/`OPENCODE_API_KEY`，只验布尔不回显值）。缺任一在纯环境段退出码 2（零子进程，探针与 git 均不得在此前启动）；隔离段与来源/入口段同 ED-004。预检段（允许探针子进程）失败则退出码 2 且 `turns_started` 只在门行显式为 0——预检失败不等于真实任务零启动的证明之外的任何东西，FR-4 将两类失败分开记。
- 测试传输（现场断开的定义）：必须使用可流式中断的传输——httpx `Client.stream("POST", "/api/chat", ...)` 逐行迭代 `iter_lines()`，在收到首个进度/文本行之后、终态 `final`/`done` 到达**之前**显式关闭响应（退出 stream 上下文），禁止使用会缓冲完整响应的普通 `post()` 后再声称断开。脚本必须先自证传输不缓冲：记录首行到达时刻 `first_event_at` 与观测到的完成时刻 `completed_at`，若 `first_event_at >= completed_at`（响应被整包缓冲后一次性交付），则本机传输无法证明断开时序，整轮记 blocked（`reason=transport_buffered`），绝不新增协议字段、绝不启动额外服务进程来绕过。
- 独立在途证据（只观察、不改变返回与调度的时序记录）：在隔离测试应用内以透传包装裹住目标适配器的 `turn` 入口——仅记录进入时刻 `entered_at` 与返回时刻 `completed_at`（同一 sid），原样返回原结果、不引入新锁/事件/重试；客户端关闭流的时刻记为 `disconnect_at`；客户端侧另记首行到达时刻。`disconnect_observed=true` 当且仅当同一 sid 满足严格不等式 `entered_at < disconnect_at < completed_at` 且关流时尚未收到终态行。首帧到达与哨兵文件尚不存在只作辅助记录、单独均不充分；消息响应没有运行指示字段（第 2 节纠正行），禁止再以任何虚构字段充当证据。时序取自同一单调时钟域（脚本进程内 `time.monotonic`），不跨进程比墙钟。
- 执行段（每内核一轮，两内核都要过）：进程内 Studio 应用按 ED-001 口径改为真实绑定并裹上只观察包装，以同一 provider/model 发真实哨兵文件任务；流中途按上法关闭后，轮询同会话消息读面直到终态行出现，断言哨兵文件内容、回读行归属与状态（`reconnect_found` 置位条件为终态行出现且文件命中，二者同时成立）；第二内核重复整段（观测包装按内核分别安装、分别记录）。两内核的 `disconnect_observed` 与 `reconnect_found` 必须全为 true 才退出 0。
- 三层防混：离线生成器关闭（5.1 的 L2，以 `aclose()` 合成、时序由假适配器完全控制）≠ 现场断开（本节 httpx 流真实关闭 + 上述三项在途证据）≠ 云端同任务联验（062 的桌面关窗 + 网页同账号找任务，本脚本不覆盖、不冒充）。
- 允许字段在 ED-001 集合上增加：`disconnect_observed`、`reconnect_found`（布尔，不再另设完成类字段，终态命中与否以这两个字段加哨兵命中共同表达）、`kernel`、`stage`（`preflight`/`disconnect`/`reconnect`）、`turns_started`（仅门行出现且为 0）。禁止输出路径、哨兵值、配置与凭据值、原始帧与异常原文。

## 6. FR / NFR / AC

- **FR-1**：WHEN 假适配器 turn 已进入且未完成时客户端流被关闭，THEN turn 不被取消地跑完恰好一次，结果以成功归属行落盘；以透传计数观测到的 release 调用在落定前为 0 次、落定后恰 1 次且 `run_finished` 与 `run_started` 配对（不以二次 acquire 成败断言互斥，本地总线无条件发新锁）；同会话经磁盘冷读（新 manager 实例或落盘文件）可复验同一终态，不以原 manager 内存状态冒充落盘；流构造前的 `maybe_sync_harness_settings` 已被记录型替身隔离、无配置落盘。
  - AC-1.1：`tests/test_ed008_client_disconnect.py` `test_external_harness_turn_survives_client_disconnect`：时序断言点为首帧先行、`entered` 置位后才在 yield 暂停处 aclose、aclose 时 finished 未置位、release 前 release 计数为 0、release 后恰一行成功助手行且 turn 调用次数为 1、release 计数为 1 且 run 配对、冷读行与落盘行内容一致、同步替身恰记一次 (假内核, None, None) 且 tmp HOME 无配置生成；构造数据为阻塞假适配器 + tmp 根真实 SessionManager + 独立冷读实例。
- **FR-2**：WHEN 汇存已关闭但落盘日志在保留窗口内，THEN 只读重连端点按游标回放全部已提交事件并以回放终态收尾；游标落在窗口之外时返回需同步而非静默缺事件。
  - AC-2.1：`tests/test_ed008_client_disconnect.py` `test_reattach_replays_persisted_log_after_hub_gone`：断言点为回放序号严格递增且条数等于种子已提交事件数、`done` reason 为 `replayed_from_log`、过旧游标得到 `resync`；构造数据为经汇存发布已提交类事件并 `publish_done` 落盘的种子会话。
- **FR-3**：WHEN 无任何客户端订阅直接完成一轮并查询，THEN 结果持久化可读，但该证据层级只计留存不计断开存续（用例命名与脚本字段均不得混标）。
  - AC-3.1：`tests/test_ed008_client_disconnect.py` `test_result_persisted_without_any_subscription`：断言点为无订阅时助手行落盘可读，且用例文档字符串声明其层级为对照层；构造数据为假适配器同步一轮 + 消息读面。
- **FR-4**：分两类失败不得混报：(a) 纯环境门失败（外层或任一子路径授权/边界/模式要素缺失、隔离不成立）——退出码 2 且零子进程（连探针与 git 都不启动），只此情形可显式报 `turns_started=0`；(b) 需探针的预检失败（二进制/版本/凭据环境/目录/适配器真身任一不过）——退出码 2 且零真实任务、零切换，但探针子进程已合法启动，不得再声称“零子进程”。判定命令文本不含授权变量赋值。
  - AC-4.1：`tests/ed008_client_disconnect_acceptance.py` 纯环境门断言点为无授权运行退出码 2、`turns_started=0` 且无任何子进程痕迹（以脚本入口离线运行 + 门序核对）；构造数据为离线门运行（不含任何真实任务）。
  - AC-4.2：`tests/ed008_client_disconnect_acceptance.py` 预检门断言点为仅缺凭据环境时退出码 2、两内核预检行齐备且无到达执行段的证据（无 disconnect 行）；构造数据为授权齐备但故意不给凭据环境的离线入口运行对照（仍不跑真实任务）。
- **FR-5**：WHEN 授权现场对两内核各完成“流中途以可中断传输关闭且同一 sid 的观测时序满足 entered<断开<完成（只观察包装记录、首帧与哨兵缺席不单独成立）→ 服务端续跑完成 → 同会话重连查得终态与哨兵文件”，THEN 两轮的 `disconnect_observed` 与 `reconnect_found` 均为 true 才退出码 0；传输被整包缓冲无法证明时序记 blocked（`transport_buffered`）；时序不成立或断开后未完成退出码 1。
  - AC-5.1：`tests/ed008_client_disconnect_acceptance.py` 现场段断言点为三段时刻严格递增、关闭后轮询命中终态行且哨兵文件内容等于当次值；构造数据为授权环境下两内核真实任务。无环境时本 AC 记 blocked 的依据是 AC-4.1 的门控退码（纯环境门证明不会误报通过），不引用对照层 AC-3.1；现场两轮记 blocked，不以离线生成器关闭冒充现场断开。
- **FR-7**：WHEN 内置单聊路径的客户端在生产者产出终态前断开，THEN 汇存在时运行时任务不被连带取消地跑到终态，结果落盘且磁盘冷读可复验（群聊路径的既有 smoke 用例只作引用，不复用）。
  - AC-7.1：`tests/test_ed008_client_disconnect.py` `test_single_turn_survives_client_disconnect`：断言点为断开时生产者未终态、保留分支未取消任务、终态后助手行落盘且冷读一致、无双写；构造数据为完全受控的进程内假 runtime 事件序列（终态事件在断开之后发出）。
- **NFR-1**：离线层零真实调用（假适配器/假 runtime/汇存种子均为进程内替身，`AGX_HOME` 指 tmp 根）；生产红测先行停报，宿主不冷启后端——若修复必须改 `server.py`，停在报告层等待宿主另行授权冷启验证，不得以测试绿或本机冒烟代替。
- **NFR-2**：不恢复已停进程内的在途 turn（进程存活是前提，崩溃恢复归 ED-005）；不以本机现场结果推断云端托管链路，跨端结论归 062；本地总线无条件发锁的语义决定本规划不断言分布式互斥（跨副本互斥归协调总线既有测试，本规划只观测 release 调用次数与 run 配对）。
- **NFR-4**：离线外部流用例必须显式隔离 `server.py:369` 的 `maybe_sync_harness_settings`（记录型替身 + 断言零配置落盘）；现场脚本的同配置同步只发生在隔离临时 HOME 内，不写真实用户配置。
- **NFR-3**：现场脚本的隔离、授权与日志纪律与 ED-001/003/004 同构（进程前临时目录、环境只读变量、允许字段清单、缺授权零启动）。

## 7. 测试命令

离线层（可先行，无需授权；隔离临时 `HOME`/`AGX_HOME` 必须前置到离线测试**之前**，且解释器与模块路径固定为本机可行的完整依赖环境，避免测试读取真实用户目录或被全局旧包解析命中；选取文件避开基线既存失败的 store 用例文件，该用例不修改）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed008_client_disconnect.py tests/test_smoke_session_event_hub.py tests/test_smoke_group_reattach_hub.py tests/test_session_event_log.py -q -p no:cacheprovider
```

生产红测处理：离线红测出现即**先行停报**（记录失败用例与锚点、停在报告层）；宿主不冷启后端，本规划执行期不以 `agx serve` 冷启冒充验证。若红测证明必须改 `agenticx/studio/server.py`，改动与冷启验证须宿主另行授权后另行执行，本节命令不包含任何启服务步骤。

授权现场层（独立已授权测试环境预置 ED008 授权/边界/配置与两内核凭据变量；命令不赋授权值，临时目录创建失败即退出 2 且不启动 Python，trap 只清本次自建目录）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python tests/ed008_client_disconnect_acceptance.py
```

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed008_client_disconnect.py tests/test_smoke_session_event_hub.py tests/test_smoke_group_reattach_hub.py tests/test_session_event_log.py -q -p no:cacheprovider; OFFLINE_RC=$?; if [ "$OFFLINE_RC" -ne 0 ]; then exit "$OFFLINE_RC"; fi; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python tests/ed008_client_disconnect_acceptance.py`
- 通过标准：隔离前置后离线命令全绿（失败时以 pytest 原退出码停报、绝不进入现场层，也绝不被临时目录短路吞成 blocked），且授权现场两内核均证明“断开时仍在执行（在途三证据）、断开后完成、重连查得终态”才退出码 0；离线绿而现场未跑上限 `blocked`。现场退出码 2 记 `blocked`、1 记 `failed`。禁止以无订阅留存冒充断开、用重连可见性倒推全程未中断、或以离线生成器关闭冒充现场断开改绿。

## 8. 回滚方式

- 离线层：整笔撤销本规划提交即恢复（新增测试与脚本删除；条件修复在 `server.py`/`harness_wiring.py` 的改动整笔回退，不保留部分）。
- 现场层不改变系统状态（隔离临时根内运行），无回滚面；062/078 的跨端结论不依赖本规划的任何写操作。

## 9. 越界边界（no-scope-creep）

```text
tests/test_ed008_client_disconnect.py
tests/ed008_client_disconnect_acceptance.py
agenticx/studio/server.py
agenticx/studio/harness_wiring.py
```

- `server.py` 与 `harness_wiring.py` 为条件范围：仅当 5.1 的 L2/L2-single 红测证明现有实现不成立时才允许在各自锚点做最小修复；若修复落在 `server.py`，先停在报告层等待宿主授权冷启验证（见第 7 节），未获授权不得改该文件、不得以冷启冒烟代替存续证据；离线全绿则两文件零改动。
- 不得碰的文件或函数：`agenticx/studio/session_event_hub.py` 与 `session_event_log.py` 的回放/保留语义、`agenticx/studio/continuation.py` 的开关默认值、`agenticx/runtime/enterprise_worker.py` 与 `agenticx/managed/worker/runner.py`（原 01.md 续跑口径）、`desktop/` 全部文件、`tests/ed001_real_kernels_acceptance.py`/`tests/ed003_kernel_switch_acceptance.py`/`tests/ed004_kernel_version_acceptance.py`，以及 `.rdflow/` 台账与 `enterprise/` 全部文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划起草阶段只改本文件，不激活、不实施、不启动应用服务、不调用真实内核、不提交。
