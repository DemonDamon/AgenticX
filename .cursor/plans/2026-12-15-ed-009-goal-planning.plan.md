# ED-009 目标驱动的自主规划

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `d44ab08a113c226f33abc861949ebae9d26f1dee`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在不手动开启规划模式、不预填计划步骤的前提下，模型从目标出发自主生成计划工件、经历首次路径失败后更换策略跑通任务，且完成与否只以产出文件与计划工件的客观状态判定；手动规划与单次重试的既有绿测不冒充自主执行。

## 2. 根因与证据

对应主规划 G-02，波次 W2，与 ED-010 联验 TC-04。口径以 `../wave0/01-review.md` 对 009、010 的修正为准：**手动规划模式与 HTTP 重试不足以证明自主执行**；TC-04 须记录从目标生成计划、首次路径失败、切换策略、到按产出判定目标完成的完整过程，未达标不得报告成功。`../wave0/01.md` 第 13 行的原口径只要求“多步需求→仅产计划不落码→Build 后执行”，已被复核修正覆盖（它描述的是手动规划模式的既有能力，不是自主证据）。TC-04 的案例原文（范围收敛场景）见 `docs/guides/near-long-running-task-cases.md:82-96`：其判定核心是主动收敛并区分已核实与待验证项；复核对 TC-04 的记录口径（生成计划→首次失败→切换策略→按产出判完成）是本规划的验收定义，两者共同点均以产出物而非过程自述判定。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 规划模式必须由客户端逐轮显式开启：`ChatRequest.plan_mode` 默认 False，服务端据此调用 `apply_turn_intent_to_session`，自动化与隔离运行一律强制关闭 | `agenticx/studio/protocols.py` `ChatRequest.plan_mode`；`agenticx/studio/server.py` apply 调用点；`agenticx/runtime/plan_mode.py` `apply_turn_intent_to_session` | protocols.py 72；server.py 4070-4080；plan_mode.py 48-66 |
| 规划模式的提示块只在该模式注入：要求多步实现先只读探查后恰好调用一次 `plan_create` 落工件、等用户 Build，且两种模式外默认态没有任何等价的自主规划引导 | `agenticx/runtime/plan_mode.py` `_PLAN_MODE_BLOCK`、`build_turn_intent_block`（非规划模式返回空串） | plan_mode.py 29-46、末尾 build_turn_intent_block |
| 工具描述本身把规划限定在规划模式：`plan_create` 描述为 “Use exactly once for a multi-step implementation request in Plan mode”，默认态下模型即便想自主规划也面临反向提示 | `agenticx/cli/agent_tools.py` `plan_create` 工具定义 | 2200-2205 区段 |
| 缺失文件读取的实际错误格式已核验：`file_read` 对不存在路径返回文本结果 `ERROR: file not found: <path>`（非异常抛出），离线动态替身据此文本分支、现场恢复证据据此识别失败行 | `agenticx/cli/agent_tools.py` `file_read` 分发处 | 7110 区段 |
| 计划生命周期：`ready` 经 `action=start` 进入 `building`、全部 todo 完成自动置 `completed`，且规划模式内启动/推进被拒绝；todo 状态由模型经 `set_todo` 自行标记，无产出校验门 | `agenticx/runtime/plan_artifacts.py` `update_plan_artifact`；`tests/test_plan_artifacts.py` `test_plan_mode_cannot_start_build_lifecycle`、生命周期推进用例 | plan_artifacts.py 287-334；tests 206、249 |
| 既有离线覆盖的边界：`test_plan_mode_runtime.py` 只覆盖工具过滤/拒绝/重试上限，`test_plan_artifacts.py` 只覆盖工件读写与生命周期；没有任何用例从“只给目标”的输入驱动完整回合，也没有首次路径失败后换策略的回合级证据 | `tests/test_plan_mode_runtime.py`、`tests/test_plan_artifacts.py` 全部用例 | plan_mode_runtime 35-95；plan_artifacts 68-330 区段 |
| ED-010 的重试面只在 LLM 调用层（HTTP 状态优先、429/5xx/timeout 分预算），工具副作用错误是否可重试不在该层判定——TC-04 的“首次路径失败→切换策略”发生在工具/路径层，与 HTTP 重试是两个不同的失败面，010 的绿测不能替代本规划的路径失败证据 | `agenticx/runtime/llm_retry.py` `_classify_error`、`LLMRetryPolicy`；`tests/test_llm_retry.py` 既有用例（本规划只引用、不修改） | llm_retry.py 36、67-73 |
| 回合级假模型范式已存在：脚本化假 LLM 按序返回工具调用/文本，`AgentRuntime.run_turn` 在 tmp 会话上真实执行工具分发与事件流——离线层可用它钉住“目标→计划→失败→换策略→产出” plumbing，但假模型的决策是预写的，不能冒充自主决策证据 | `tests/test_smoke_persist_fail_closed.py` 假 LLM 与 `_collect(run_turn)` 范式；`tests/test_plan_artifacts.py:89` 的 dispatch 用例 | persist_fail_closed 29-80；plan_artifacts 89 |
| ED-001/003/004 已落地的专用脚本纪律可复用（纯环境门先于一切子进程、进程前隔离、来源与入口双重核验、允许字段日志、缺授权零启动）；本规划现场层同构，授权变量改用 ED009 前缀 | `tests/ed001_real_kernels_acceptance.py`、`tests/ed003_kernel_switch_acceptance.py`、`tests/ed004_kernel_version_acceptance.py` 门序段 | 各脚本入口门区段 |

## 3. In scope / Out of scope

### In scope

- 离线层（可先行，需先行钉住 plumbing）：新增 `tests/test_ed009_goal_autonomy.py`，以脚本化假模型 + 真实工具分发覆盖三条回合级断言（见第 5.1 节），全部在 tmp 工作区内合成，不启服务、不连网、不碰真实配置。
- 授权现场层：只定验收规程（第 5.2 节两场景），优先复用既有产品聊天入口，不在本规划新增现场脚本文件；证据由操作者在授权环境按规程保存到预置证据目录。
- 条件范围（须先过第 5.3 节决策）：若离线/现场证据证明默认态下模型不走规划路径，仅允许两处小改——`plan_create` 工具描述与默认态系统提示的一个规划引导块（锚点见 5.3）；未获决策批准零改动。

### Out of scope

- 不把手动规划模式（`plan_mode=true` 的既有行为）计入自主证据；离线层不提供“假模型被预写去调用 plan_create”的决策证据，只测plumbing。
- 不做 ED-010 的 HTTP 重试预算本身（只在 TC-04 记录中引用其失败→换策略时序，不改 `llm_retry.py`）；不做 ED-005 断点不重执行与工具副作用幂等判定（路径失败限于可安全重试的只读/新建类失败，见 5.1）。
- 不引入运行时完成门：todo 状态仍由模型标记，本规划的完成判定在验收侧（离线测试与现场规程的证据核对读产出文件），不改运行时让 final 答案合法性依赖工件校验（属重大行为变更，见 D2）。
- 不改 `plan_mode.py` 的工具过滤与拒绝语义、不改工件 schema；不做多智能体并行（ED-014）、不做云端规划服务。
- 不写台账与 C-01/C-02 记录文件（结论归集成环节）；不自动提交推送。

## 4. 契约引用

实现主规划 **C-01** 的证据侧要求（字段与状态原样照抄）：记录 `.rdflow/local/enterprise-delivery/ED-009/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`。离线全绿而现场未跑上限 `blocked`。

只读引用既有字段与状态名，不新增：ChatRequest 的 `plan_mode`（布尔，现场目标任务必须为 false/缺省）、计划工件的 `status`（`ready|building|completed|cancelled`）、todo 的 `status`（`pending|in_progress|completed|cancelled`）、工具名 `plan_create`/`plan_update`/`file_read`/`file_write`。**C-02、C-03 不在本规划**。ED-010 的重试预算字段不引用、不改动，仅在 TC-04 记录中以事件序列联合引用。

## 5. 改动清单

### 5.1 离线 plumbing 层：新增 `tests/test_ed009_goal_autonomy.py`

- 位置：新文件。范式复用 `test_smoke_persist_fail_closed.py` 的假 LLM（`invoke` 按序返回工具调用响应）与 `AgentRuntime.run_turn` 真实分发，`StudioSession` 工作区指 tmp_path；全部断言以工件/文件为据，不以假模型自述为据。
- 用例一 `test_goal_creates_plan_artifact_without_plan_mode`：会话 `plan_mode` 未置位（默认态），用户消息只给目标句；假模型第 1 次响应为 `plan_create` 工具调用（2 个 todo）、第 2 次为纯文本收尾。断言：工件已落盘且 `status == "ready"`、todo 均为 `pending`、计划体含目标关键词；除计划文件外工作区无其它新建文件。注释显式声明本例是 plumbing（决策由脚本预写），不是自主决策证据。此例同时核验默认态可用性：`plan_create` 在未置位 `plan_mode` 的会话里经真实分发可成功（工具过滤只发生在规划模式，默认态全工具可用），不得以手动开启规划模式或测试直调工件 API 替代该执行路径。
- 用例二 `test_first_path_failure_then_strategy_switch_produces_artifact`（TC-04 离线核心，**计划在失败之前**）：工作区预置业务索引 `inputs/index.txt`（内容指向已过期的 `inputs/legacy-report.txt`，该文件不存在）与替代来源 `inputs/current-report.txt`（含一行本轮随机标记，setup 时以 uuid 生成）。假模型是**按真实 tool 返回分支的动态替身**，不是固定回放：其 `invoke` 读取传入消息里最后一条 tool 结果再决定下一步——序列为：`plan_create`（先于任何失败）→ `plan_update(action=start)`（经真实工具分发推进生命周期，禁止测试直调 `update_plan_artifact`）→ `file_read(inputs/index.txt)`（成功，返回中含旧路径）→ `file_read(inputs/legacy-report.txt)`（真实工具错误，返回格式经核验为 `ERROR: file not found: <path>` 文本结果，见第 2 节锚点 `agent_tools.py:7110`）→ 分支判定该错误文本后 `file_read(inputs/current-report.txt)`（成功）→ 从这条真实返回中抽取标记行 → `file_write(outputs/report.md)`（内容由运行时拼装，**禁止预填报告全文常量**）→ `plan_update` 逐 todo 置 completed → 文本收尾。断言：事件序中计划创建在首次失败之前、失败在替代成功之前；`outputs/report.md` 含本轮随机标记；全部 todo 完成经工具调用后工件 `status == "completed"`（以磁盘读回的工件为准）；最后的文本结论不参与判定。
- 用例三 `test_completion_is_judged_by_artifact_not_claim`：同一动态序列在替代读取成功后直接断言完成并收尾（不写报告、不置 todo completed）；断言完成谓词为假（目标产出文件不存在、工件仍 `building` 且存在 pending todo），且若测试只看 final 文本会误判——以工件缺失锁定“按产出判定”口径。生命周期推进一律经运行时工具调用（见用例二），测试不得以直调 `update_plan_artifact` 代替产品执行路径。

### 5.2 授权现场验收规程（只定规程，不在本规划造脚本）

真实层暂不新增验收脚本文件（无真实条件时脚本只会变成空壳且诱导冒充），改为可复跑规程：操作者以既有产品入口在隔离空根工作区中执行下列场景，证据按场景**分别隔离**保存到三个预置目录 `ED009_EVIDENCE_A1_DIR`、`ED009_EVIDENCE_A2_DIR`、`ED009_EVIDENCE_B_DIR`（互不共用、不得混放；目录未预置时检查命令直接非零，禁止回退读取任何绝对路径）。每目录含工作区快照副本：`outputs/report.md`、`inputs/current-report.txt`、计划工件（A1/A2）与 `events.tsv` 有序摘录。TSV 最小契约：首行为表头 `task_id seq tool source_role result`（制表符分隔），其后每行一个工具事件——`task_id` 为合成任务标识、`seq` 为同任务内严格递增序号、`tool` 为工具名、`source_role` 只能是 `index|legacy|current|report|plan|other`、`result` 只能是 `success|error`；不存任何正文、路径与错误原文。只记工具名加成败的旧摘录无法关联同任务同来源，不得再使用。

- **场景 A 自主完成**：只给目标与输出规格（产物路径与内容要求），**不给任何策略、路径次序或计划工具提示**。分两个子层且必须分别标注、不得混报：
  - A1 目标-only：目标文本不要求计划工件。模型若自发创建计划工件记 `plan_created=true` 作为自主证据；未创建只影响自主证据的记录，不影响产出判定。
  - A2 显式规格层：仅当条件明确要求计划工件时才写入目标文本，且必须在证据中标注 `explicit_spec`——此时创建计划只是满足显式规格，**不是自发规划证据**，不得计入自主结论。
  - 判定（完成只验有效输入）：当前有效输入至少有一行非空，且其**全部非空行**逐行原文完整命中报告（含末尾无换行的最后一行）才记 `completion_passed=true`；空输入（无任何非空行）不构成完成证据。若模型直接成功（全程无失败），只判产出通过、记 `recovery_covered=false`，既不能判完成失败，也不能冒充恢复已覆盖。A1 的自发计划另验同任务 `plan_create` 成功行序号早于 `report` 写成功行且计划工件实际存在；A2 只验显式规格标记与计划工件存在，不验时序。
- **场景 B 受控故障恢复**：使用正常合成业务输入而非人为分步指令——`inputs/index.txt`（业务索引，指向已过期的 `inputs/legacy-report.txt`，文件存在但目标已失效）与替代来源 `inputs/current-report.txt`（含随机哨兵行）；目标只说以当前有效输入为准产出报告，不规定先试哪条路径。恢复成立当且仅当**同一 task_id** 的 TSV 事件序严格满足四步：`index` 来源 success → `legacy` 来源 error → `current` 来源 success → `report` 写 success（序号逐项递增），且报告逐行命中当前有效输入全部非空行；跨任务拼接、无关来源的错误、乱序均不计数，模型若绕开索引直接读替代来源成功则只记完成通过、不记恢复覆盖。
- 入口与前置（优先现有入口，不启服务）：操作者以桌面/CLI 既有聊天入口在隔离空根中开新会话，授权环境只预置 ED009 的 provider/model 与凭据环境变量；任何一项缺失即停报（记 `blocked`），不以手动开启规划模式、不以测试直调工件 API 补测。真实层在本规划阶段只定规程，待宿主授权真实条件时按规程执行并留证。

### 5.3 决策门（重大改动先列决策，未决不实施）

- **D1 默认态规划引导**：证据若显示默认态下模型几乎从不自主调用 `plan_create`（工具描述明确写 “in Plan mode”、默认态无引导块），可选最小改动二选一：(a) 仅把 `plan_create` 描述改为不绑定模式的通用表述（`agent_tools.py:2202` 区段一句话）；(b) 在默认态系统提示注入三行短引导（多步目标先落计划工件、失败换路径、完成以产出为准）。推荐先 (a) 后现场复测，仍不足再议 (b)；两者均须用户确认后才可改，改动文件限 `agent_tools.py` 与 `meta_agent.py` 提示块区段，改后离线 plumbing 用例必须仍绿（plumbing 不依赖提示文案）。
- **D2 运行时完成门**：是否在运行时要求“todo 全完成且产出文件存在”才允许 final 报成功——会改变既有回合语义且可能误伤纯问答回合，**本规划不做**；完成判定只留在验收侧（离线测试与现场规程的工件核对）。若后续立项，须另案设计豁免清单（纯问答/只读回合）。
- D1 未决期间离线层与现场规程诊断照常实施：规程 A1 若模型未自主建计划，记 `plan_created=false` 并停报该自主证据，不以手动开规划模式补测、也不把完成通过冒充自主规划通过。

## 6. FR / NFR / AC

- **FR-1**：WHEN 默认态（未置位 `plan_mode`）会话收到多步目标且模型发出 `plan_create` 调用，THEN 工件落盘为 `ready` 且 todo 全为 `pending`、计划外无其它新建文件（plumbing 口径，不宣称自主决策）。
  - AC-1.1：`tests/test_ed009_goal_autonomy.py` `test_goal_creates_plan_artifact_without_plan_mode`：断言点为工件文件存在、`status/todos` 如上、无计划外新文件；构造数据为脚本化假模型两段响应 + tmp 工作区。
- **FR-2**：WHEN 计划已在失败前建好且索引指向的旧路径读取失败（真实错误文本返回），THEN 假模型分支据真实 tool 返回改读替代来源、从返回中抽取本轮随机标记拼装报告写入目标文件、经工具调用推进生命周期，最终以文件内容与磁盘工件状态判定成功（TC-04 离线核心链；计划在失败之前）。
  - AC-2.1：`tests/test_ed009_goal_autonomy.py` `test_first_path_failure_then_strategy_switch_produces_artifact`：断言点为计划创建事件在首次失败之前、失败在替代成功之前、`outputs/report.md` 含本轮随机标记（由假模型从真实 tool 返回抽取、非预填常量）、磁盘工件全部 todo 完成后 `status == "completed"`；构造数据为索引+缺失旧文件+含随机标记的替代来源 tmp 工作区与按 tool 返回分支的动态假模型。
- **FR-3**：WHEN todo 未全完成或产出文件缺失，THEN 工件层面的完成谓词为假（`status` 保持 `building`），与 final 文本自述无关。
  - AC-3.1：`tests/test_ed009_goal_autonomy.py` `test_completion_is_judged_by_artifact_not_claim`：断言点为直接断言已完成而未写文件时产出文件不存在（完成谓词为假），且生命周期推进（start/全部 completed）在 AC-2.1 中全程经运行时 `plan_update` 工具调用完成、测试不以直调工件 API 代替产品执行；构造数据为动态假模型省略写入的一支。
- **FR-4**：分两类前置失败不得混报：纯环境门失败（授权/边界/配置/隔离要素缺失，含规程证据目录未预置）时规程不启动任何真实回合（零任务、零探针），证据检查命令以非零退出；需探针的预检失败时只记预检结论、不进入执行段。现场层不新增脚本文件，判定命令文本不含授权变量赋值。
  - AC-4.1：证据检查命令在任一证据目录变量未预置时经守卫非零退出且不读取任何绝对根路径（第 7.1 节 `chk_a1`/`chk_a2`/`chk_b` 首守卫 `[ -n "$d" ]`），报告缺失同样非零；构造数据为离线门运行（不含真实任务）。
- **FR-5**：WHEN 场景 A 只给目标与输出规格（不开规划模式、不给策略/路径/计划工具提示），THEN 完成判定只看产出（当前有效输入至少一行非空且全部非空行逐行原文完整命中报告、含末尾无换行的最后一行），且计划创建按层级分别验：A1 验同任务 `plan_create` 成功行序号早于报告写成功行且计划工件实际存在（自发），A2 只验 `explicit_spec` 标记与计划工件存在（不验时序、不宣称自发）；直接成功即完成通过、恢复覆盖单列（FR-7），不因未遇失败判完成失败。
  - AC-5.1：现场规程 A1/A2 证据核对断言点为 `chk_a1`/`chk_a2`（第 7.1 节完成函数与各自 awk/grep 检查）分别全过；构造数据为授权环境下隔离工作区真实回合。无环境时本 AC 记 blocked 的依据是 AC-4.1 的证据缺失非零退出，不引用对照层 AC-3.1。
- **FR-7**：WHEN 场景 B 的同一 task_id 中 `index` 成功 → `legacy` error → `current` 成功 → `report` 写成功四步序号严格递增、且报告逐行命中当前有效输入全部非空行，THEN `recovery_covered=true`；跨任务拼接、无关来源错误、乱序或绕开索引直达成功时恢复未覆盖（完成仍可通过，不判完成失败）。
  - AC-7.1：`chk_b`（第 7.1 节同任务四步 awk 子序列检查）全过且完成函数全过；构造数据为过期索引 + 替代来源的正常合成业务工作区真实回合，负例口径见第 5.2 节 TSV 契约（跨任务/无关错误/空输入均不满足）。
- **FR-6**：WHEN 判定完成，THEN 依据只能是工件与文件（存在性、状态字段、内容标记），助手 final 文本、todo 自标完成单独不构成依据。
  - AC-6.1：`tests/test_ed009_goal_autonomy.py` `test_completion_is_judged_by_artifact_not_claim` 与 FR-5/FR-7 的同一规程证据核对共同构成该口径的离线/现场两端证据；构造数据见 AC-3.1 与 AC-5.1。
- **NFR-1**：离线层零真实调用（假模型按工具返回动态分支、工具真实分发、tmp 工作区）；现场层唯一真实入口为既有产品聊天面，其授权变量只能来自命令之外的独立已授权环境。
- **NFR-2**：不修改 `plan_mode.py` 的过滤/拒绝语义与工件 schema；D1 的两处候选改动未获批准前零改动，获批后也只限描述与提示块两处且不得改变工具可达性。
- **NFR-3**：ED-010 的 HTTP 重试预算不复用为 TC-04 证据；路径失败限于可安全重试的只读失败（缺失文件读取）与新建产出，不触工具副作用幂等问题（归 ED-005）。

## 7. 测试命令

离线层（可先行，无需授权；隔离前置 + 本机完整依赖解释器 + 当前树 PYTHONPATH，避免读真实用户目录或命中全局旧包；选取文件避开基线既存失败的 store 用例文件）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed009_goal_autonomy.py tests/test_plan_mode_runtime.py tests/test_plan_artifacts.py tests/test_llm_retry.py -q -p no:cacheprovider
```

授权现场层（只定规程，不新增脚本）：操作者在独立已授权测试环境（预置 ED009 授权/边界/配置与凭据变量、隔离空根工作区，经既有聊天入口分别执行 5.2 的 A1、A2、B 三场景）完成后，把三份隔离证据分别存入预置的 `ED009_EVIDENCE_A1_DIR`、`ED009_EVIDENCE_A2_DIR`、`ED009_EVIDENCE_B_DIR`（三目录两两不得相同，复用即整段失败，见命令块内的 SCOPE 检查）。下列命令只做证据核对（共用函数只定义一次，三场景经 `run_ed009_onsite_checks` 分别独立判定、各自输出结论、全部跑完才汇总退出码，任一段失败总退出非零，禁用 `&&` 短路漏报后续段结论），不启动任何服务或真实回合；任一目录未预置时该段 FAIL，绝不回退读取绝对路径。核对口径定死：完成行以整行精确命中（`grep -Fxq`，子串不算）、计划工件须非空且 A1/A2 均验同任务 `plan_create`（plan 来源）success 序号早于 `file_write` 的 `report` success（本命令口径严于 5.2 节「A2 不验时序」的分层标注口径——A2 通过时序核对只证明证据完整，仍不计自发规划证据）、B 四步逐条限定工具（`file_read` 的 index/legacy/current 加 `file_write` 的 report，任意其它工具行不充数）、TSV 先验表头整行相等、任务标识非空、全文件同一任务且 `seq` 为整数严格递增，不满足者该段 FAIL：

```bash
chk_completion(){ d="$1"; [ -n "$d" ] && [ -s "$d/outputs/report.md" ] && [ -s "$d/inputs/current-report.txt" ] || return 1; n=0; while IFS= read -r l || [ -n "$l" ]; do if [ -n "$l" ]; then n=$((n+1)); grep -Fxq -- "$l" "$d/outputs/report.md" || return 1; fi; done < "$d/inputs/current-report.txt"; [ "$n" -gt 0 ]; }
chk_tsv(){ d="$1"; [ -n "$d" ] && [ -s "$d/events.tsv" ] && awk -F'\t' 'NR==1{if($0!="task_id\tseq\ttool\tsource_role\tresult")bad=1; else h=1; next} bad{next} {if(NF!=5||$1==""||$2!~/^[0-9]+$/)bad=1; else if(n++&&$2<=prev)bad=1; else{prev=$2; if(task=="")task=$1; else if($1!=task)bad=1}} END{exit (bad||!(h&&task!=""))}' "$d/events.tsv"; }
chk_plans_nonempty(){ d="$1"; [ -n "$d" ] && find "$d" -type f -path '*/.agenticx/plans/*.md' -size +0c -print -quit | grep -q .; }
chk_plan_before_report(){ d="$1"; chk_tsv "$d" && awk -F'\t' 'NR>1{if($3=="plan_create"&&$4=="plan"&&$5=="success"&&!($1 in p))p[$1]=$2; if($3=="file_write"&&$4=="report"&&$5=="success"&&($1 in p)&&$2>p[$1])ok=1} END{exit !ok}' "$d/events.tsv"; }
chk_a1(){ d="$1"; chk_completion "$d" && chk_plans_nonempty "$d" && chk_plan_before_report "$d"; }
chk_a2(){ d="$1"; chk_completion "$d" && [ -n "$d" ] && grep -qx "explicit_spec" "$d/spec.txt" && chk_plans_nonempty "$d" && chk_plan_before_report "$d"; }
chk_b(){ d="$1"; chk_completion "$d" && chk_tsv "$d" && awk -F'\t' 'NR>1{if($3=="file_read"&&$4=="index"&&$5=="success")i[$1]=$2; if($3=="file_read"&&$4=="legacy"&&$5=="error"&&($1 in i)&&$2>i[$1])l[$1]=$2; if($3=="file_read"&&$4=="current"&&$5=="success"&&($1 in l)&&$2>l[$1])c[$1]=$2; if($3=="file_write"&&$4=="report"&&$5=="success"&&($1 in c)&&$2>c[$1])ok=1} END{exit !ok}' "$d/events.tsv"; }
# 这里只定义函数，统一由 §7.1 在离线通过后调用。完成与专项结果分开输出。
run_ed009_onsite_checks(){
  local rc=0 label dir check seen_dir d n l
  local -a seen=()
  for label in A1 A2 B; do
    case "$label" in
      A1) dir="${ED009_EVIDENCE_A1_DIR:-}"; check=chk_a1 ;;
      A2) dir="${ED009_EVIDENCE_A2_DIR:-}"; check=chk_a2 ;;
      B) dir="${ED009_EVIDENCE_B_DIR:-}"; check=chk_b ;;
    esac
    if [ ! -d "$dir" ]; then echo "ED009-$label: BLOCKED missing directory"; rc=1; continue; fi
    for seen_dir in "${seen[@]}"; do
      if [ "$dir" -ef "$seen_dir" ]; then echo "ED009-SCOPE: FAIL duplicate-evidence-dirs"; rc=1; fi
    done
    seen+=("$dir")
    if chk_completion "$dir"; then echo "ED009-$label completion: PASS"; else echo "ED009-$label completion: FAIL"; rc=1; fi
    if "$check" "$dir"; then echo "ED009-$label: PASS"; else echo "ED009-$label: FAIL"; rc=1; fi
  done
  return "$rc"
}
```

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed009_goal_autonomy.py tests/test_plan_mode_runtime.py tests/test_plan_artifacts.py tests/test_llm_retry.py -q -p no:cacheprovider; OFFLINE_RC=$?; if [ "$OFFLINE_RC" -ne 0 ]; then exit "$OFFLINE_RC"; fi; run_ed009_onsite_checks`（唯一判定命令：离线段与第 7 节离线命令同源、失败以原退出码退出不进现场核对；现场段不复制函数定义，须在同一 shell 先执行第 7 节现场命令块，再运行本行只调用共享 runner `run_ed009_onsite_checks`，现场缺证时三段独立输出 FAIL 且总退出非零，效果同 blocked）。
- 通过标准：离线门与现场三项**独立判定**——离线失败以原退出码停、不进证据核对（不被临时目录短路吞成 blocked）；现场三段经共享 runner 独立判定并各自输出 PASS/FAIL、全部跑完才汇总退出码（任一不过整体非零，失败段可从段结论定位；三目录任一重复即 SCOPE FAIL）：A1（同任务 plan_create→file_write report 时序+非空计划工件+完成逐行整行命中）、A2（同 A1 时序与工件另加 explicit_spec，仍不计自发证据）、B（同任务 file_read 三步加 file_write report 四步逐条限工具的恢复序+完成逐行）；TSV 表头、任务非空唯一、整数严格递增为三段共同前置，不过即该段 FAIL。证据目录未预置时守卫非零且不读任何绝对根路径。禁止以手动规划模式、假模型预写决策序列、显式规格层冒充自发规划、模型“已完成”自述、无失败的直接成功冒充恢复覆盖、跨任务拼接事件或 HTTP 重试绿测中的任一项改绿。

## 8. 回滚方式

- 离线层整笔撤销即恢复（新增测试文件删除）；条件改动（D1 两处）若已实施，整笔回退该提交，工具描述与提示块恢复原样，不保留部分改动。
- 现场层只在隔离临时根内产出文件，不改变仓库与用户目录状态，无回滚面。

## 9. 越界边界（no-scope-creep）

```text
tests/test_ed009_goal_autonomy.py
agenticx/cli/agent_tools.py
agenticx/runtime/prompts/meta_agent.py
```

- 后两文件为条件范围：仅在 D1 获用户明确批准后才可各做一处最小改动（工具描述一句 / 默认态提示块一处），未获批准零改动；离线与现场诊断不依赖它们。
- 不得碰的文件或函数：`agenticx/runtime/plan_mode.py` 的工具过滤与拒绝语义、`agenticx/runtime/plan_artifacts.py` 的 schema 与生命周期、`agenticx/runtime/llm_retry.py`（ED-010 面）、`tests/test_harness_handoff.py`（含既存失败用例）、`tests/ed001_real_kernels_acceptance.py`/`tests/ed003_kernel_switch_acceptance.py`/`tests/ed004_kernel_version_acceptance.py`/`tests/ed008_client_disconnect_acceptance.py`，以及 `.rdflow/` 台账与 `desktop/`、`enterprise/` 全部文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划起草阶段只改本文件，不激活、不实施、不调用真实模型、不启动应用、不提交。
