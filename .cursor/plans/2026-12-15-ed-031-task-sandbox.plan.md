# ed-031-task-sandbox

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在真实托管产品会话（`POST /ma/v1/sessions` 创建的会话）内先后创建两个内容完全相同的后台任务时，两项任务各自拿到不同的任务标识、不同的执行子进程实例与不同的日志文件，终态（成功或失败）落到该会话的事件记录中，且每个执行实例的退出码与自身终态事件一致、进程已结束。

上一版稿把测试自制的会话持有人等同于产品会话、把一次技能后端调用等同于任务，该定义没有产品入口映射支撑，本次修订作废。修订后只认下述有源码与既有测试支撑的产品映射，不新增任何接口或字段：

- **真实会话** = 经 `create_ma_app` 起的托管服务用 `POST /ma/v1/sessions` 创建的会话。创建响应含会话 `id` 与 `environment_id`；会话在云端环境且宿主配置 `tasks_enabled` 时才挂载后台任务管理器（`agenticx/managed/host/actor.py:382` 的 `tasks_on` 门禁）。测试中模型侧用既有测试替身 `PerSessionScriptFactory`（`agenticx/managed/testing.py:84`）按脚本发出两次真实工具调用 `bash_exec`，除模型一环外，会话创建、事件落库、任务执行、进程启动全部走产品代码，不自制会话对象冒充产品会话。
- **任务** = 会话内一次进入后台执行的 `bash_exec` 工具调用。`SessionTaskManager.run_bash`（`agenticx/managed/host/tasks.py:545`）为每项此类任务分配新 `task_id`（ULID，`tasks.py:615`），并向会话事件流写 `session.task_created`（`tasks.py:113` 的 `task_created_event`）与终态 `session.task_completed`（`tasks.py:137` 的 `task_completed_event`）。
- **执行实例** = 该任务实际启动的那个操作系统子进程，在源码中是 `_Proc.process`（`asyncio.subprocess.Process`，类 `_Proc` 在 `tasks.py:359`，进程创建在 `tasks.py:570` 的 `asyncio.create_subprocess_exec`），配合该次调用单独生成的命令沙箱启动计划（见第 2 节）。本机回归中实例唯一性用进程 `pid` 与每任务独立的日志路径区分，不用内容哈希区分；但 `pid` 差异与进程退出只是局部观察，整项签收的实例分配记录须同时含该次准备捕获的沙箱后端名与启动程序、并与本任务标识一一对应（见 FR-5），缺此对应关系不得签收。
- **终态回收证据** = 三项同时成立：终态事件 `session.task_completed` 已落库且载荷 `task_id` 与本任务相同；该 `_Proc.process.returncode` 已非 `None`（进程已退出且被等待回收）且等于终态事件里的退出码；任务日志文件 `.ma/tasks/<task_id>.log` 存在于该会话工作目录下。

两级验收口径（本计划的完成定义只有第二级，中途不得跳级）：本机或任一开发环境里上述证据成立，只算**局部生命周期回归通过**（第 7.1 节）。ED-031 整项签收必须另行在**实际交付环境**用同一产品路径复跑，并留齐每项任务的沙箱实例分配与终态回收记录（同一真实会话两项任务、含失败任务，字段清单见 FR-5 与 AC-5.1）。仅凭局部测试里两个不同 `pid` 与进程退出，不得记整项完成；交付环境记录缺失或不可核实时整项记 `blocked`。禁止用自制会话、技能后端调用、工厂直调、内容比对或其他自定义单位替代上述产品路径与记录字段。

范围收窄声明：上述产品链不经过 `agenticx.sandbox` 的 `Sandbox.create` 工厂（其实际调用方只有执行器缓存、技能后端、代码解释器三处，见第 2 节），因此本计划的产品层局部结论只针对托管会话后台任务链上的操作系统子进程实例与命令沙箱计划，整项签收以 FR-5 的交付环境记录为准。若验收口径要求 `Sandbox` 对象级实例标识，本计划不覆盖，按第 3 节修订门禁记 blocked，不得在本计划内虚构映射。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-031 归入 WT02、G-02、W1a、无前置依赖）。Wave 0 复核（`../wave0/02-review.md:5`，相对本计划所在集成工作目录）定下的口径是：清单单位是任务，需要同一会话下两次任务的实例与回收结果。本次修订进一步把「同一会话」落实为托管产品会话、把「实例」落实为任务实际启动的子进程，依据为下表源码与既有真实会话测试。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 宿主默认 `tasks_enabled=False`；仅当配置开启且会话环境类型为 `cloud` 时构造 `SessionTaskManager`，并在执行器束（bundle）就绪时调用其 `install` 把会话的 `bash_exec` 工具替换为 `run_bash` | `agenticx/managed/host/config.py` 类 `HostConfig` 字段 `tasks_enabled`；`agenticx/managed/host/actor.py` `tasks_on` 门禁、`SessionTaskManager(...)` 构造、`self.tasks.install(self._bundle, self.platform)`；`agenticx/managed/host/tasks.py` 方法 `install` 及其中 `managed_tool_overrides = {"bash_exec": self.run_bash}` | config.py:102；actor.py:382、387-392、484；tasks.py:502-513 |
| 默认环境 `local` 类型为 `cloud`，其配置写明 `sandbox_backend: subprocess`；测试配置 `make_config` 把 Agent 默认环境指向 `local` | `agenticx/managed/host/config.py` 函数 `default_environments`；`tests/managed/conftest.py` 函数 `make_config` | config.py:118-129；conftest.py:93、119 |
| `run_bash` 先调用 `_bash_exec_prepare` 生成本次执行的启动载荷，再用 `asyncio.create_subprocess_exec` 以该载荷启动子进程（`start_new_session=True`），进程对象连同缓冲与等待任务封装为 `_Proc` 存入按任务登记的字典 | `agenticx/managed/host/tasks.py` 类 `SessionTaskManager` 方法 `run_bash`；类 `_Proc` 字段 `process`；字段 `_procs: dict[str, _Proc]` | tasks.py:545-577；359-368；469 |
| 每次 `run_bash` 调用都独立走一遍命令沙箱准备：`_bash_exec_prepare` 内部调用 `_apply_command_sandbox`，后者每次调用 `build_command_sandbox_plan` 生成新的 `CommandSandboxPlan`（含本次的 `argv`、`env` 与后端名），结果写入 `_BashPrepared.sandbox_backend` | `agenticx/cli/agent_tools.py` 类 `_BashPrepared` 字段 `sandbox_backend`；函数 `_apply_command_sandbox`、`_bash_exec_prepare` 及其返回处；`agenticx/runtime/command_sandbox.py` 类 `CommandSandboxPlan`、函数 `build_command_sandbox_plan`、后端名 `macos-sandbox-exec` 与 `linux-bubblewrap` | agent_tools.py:5935-5944、6177、6223、6262、6419-6426；command_sandbox.py:96、187、342、367 |
| 任务转入后台时分配新 ULID 作 `task_id`，登记记录里写会话标识 `session_id=self._actor.session_id` 与日志相对路径 `.ma/tasks/<task_id>.log`，随后追加 `session.task_created` 事件（载荷含 `task_id`、`tool`、`summary`、`log_path`） | `agenticx/managed/host/tasks.py` 方法 `_remember_running`、`_arm_background`、`task_created_event` | tasks.py:641-660（`task_id` 分配在 615、`session_id` 在 653、日志相对路径在 648）、665-681、113-135 |
| 子进程自然退出后由监视任务 `_watch` 收口：退出码为 0 写 `succeeded`，非 0 写 `failed` 且错误类型 `exit_code`，超时写 `failed` 且错误类型 `timeout`；收口时先关闭日志缓冲（`_emit` 内 `proc.buffer.close()`），再追加 `session.task_completed` 事件（载荷含 `task_id`、`state`、`result.exit_code`、`error`），并置位该任务的完成事件 | `agenticx/managed/host/tasks.py` 方法 `_watch`、`_emit_natural`、`_emit`、`task_completed_event` | tasks.py:706、724-754、801-848（关缓冲在 828、追加事件在 838、置位完成在 845）、137-160 |
| 任务终态可经产品接口复核：会话任务列表与单任务查询都按会话读取记录，记录的 `session_id`、`task_id`、`state`、`log_path` 与事件流一致 | `agenticx/managed/host/routes.py` 路由 `GET /sessions/{session_id}/tasks`、`GET /sessions/{session_id}/tasks/{task_id}`；`agenticx/managed/host/service.py` 方法 `list_tasks`、`get_task` | routes.py:251-275；service.py:465-491 |
| 既有测试已用真实创建路径跑通该链：辅助函数以 `tasks_enabled=True` 的配置建应用，测试 `POST /ma/v1/sessions` 建会话、`user.message` 触发脚本模型发出 `bash_exec`，断言任务创建/完成事件顺序与会话保持运行到任务完成；中断用例直接从运行中的管理者取出实际 `_Proc.process` 并断言其 `returncode` 非空；另有先例用包装透传方式替换 `tasks._bash_exec_prepare` 读取每次准备结果且不改变行为 | `tests/managed/test_session_tasks.py` 函数 `_app`、测试 `test_session_stays_running_until_task_done`、`test_interrupt_cancels_tasks_and_no_wake`（取进程在 535 行）、`test_task_events_do_not_contain_env` 的包装写法（350 行） | test_session_tasks.py:436-441、443-498、501-545、339-355 |
| 模型替身是产品自带的测试设施，不是本计划新造：`tool_call` 造工具调用载荷，`PerSessionScriptFactory` 按脚本逐会话给出脚本模型 | `agenticx/managed/testing.py` 函数 `tool_call`、类 `PerSessionScriptFactory`、类 `ScriptStep` | testing.py:24、84-99、19 |
| 与本链无关的工厂对象证据边界：`Sandbox.create` 的实际产品调用方只有 `ToolExecutor._ensure_sandbox`（执行器级缓存）、`SandboxSkillBackend.execute`（技能级一次性调用）、`CodeInterpreterSandbox.start`（状态保持型解释器）三处；托管任务链一处都不经过，`TaskRecord` 的对外字段里也没有沙箱后端名或进程号字段 | `agenticx/tools/executor.py` 方法 `_ensure_sandbox`；`agenticx/tools/skill_execution_backend.py` 类 `SandboxSkillBackend`；`agenticx/sandbox/code_interpreter.py` 类 `CodeInterpreterSandbox`；`agenticx/managed/host/tasks.py` 类 `TaskRecord` 的 `to_wire` | executor.py:652-677；skill_execution_backend.py:201-218；code_interpreter.py:130-159；tasks.py:163-195 |
| subprocess 组件层的回收契约仍然真实存在（每实例唯一 ID、退出上下文即停、临时目录清理），但它只证明组件，不证明产品任务链 | `agenticx/sandbox/base.py` 类 `SandboxBase` 方法 `_generate_id`、`__aexit__`；`agenticx/sandbox/backends/subprocess.py` 类 `SubprocessSandbox` 方法 `start`、`stop` | base.py:102-104、259-264；subprocess.py:89-112、123-145 |
| 起草时只读探针（提交 `cb6470c`、`python3.12`、真实 `create_ma_app`+脚本模型）：同一会话两项内容相同的后台任务 `sleep 1; echo ed031-same` 均 `succeeded`，得到两个不同 `task_id`、两个不同进程 `pid`、两份不同日志路径，两次准备捕获的沙箱后端均为 `macos-sandbox-exec` 且启动程序为 `/usr/bin/sandbox-exec`；内容相同的两项失败任务 `sleep 1; exit 3` 均以 `failed` 终态收口、错误类型 `exit_code`、事件退出码与实际进程 `returncode` 均为 3、进程号不同，任务列表接口返回两项记录且会话标识均等于该会话 | 探针构造与第 5 节产品测试文件同形，实施以测试断言为准 | 不适用（运行证据） |
| 本计划两份专项测试依赖特定操作系统命令沙箱（macOS 的 `sandbox-exec` 或 Linux 的 `bwrap`），无该环境的日常整树套件不应被其拖累：pytest 配置的默认收集文件模式只有 `test_*.py`，显式给出文件路径运行时不受该模式过滤，故专项文件命名为 `*.check.py` 并只以显式路径运行，函数名仍以 `test_` 开头以便显式运行时被收集 | `pyproject.toml` 的 `[tool.pytest.ini_options]` 中 `testpaths` 与 `python_files` | 305-308 |
| 解释器版本要求为 `>=3.10`；起草机系统 `python3` 为 3.9，导入产品包直接失败退出码 1；`python3.12`（3.12.12）导入与执行正常 | `pyproject.toml` 字段 `requires-python` | 15 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed031_session_task_instances.check.py`：经真实 `create_ma_app` 应用以 HTTP 方式创建托管会话，用 `PerSessionScriptFactory` 脚本发出两次 `bash_exec` 后台工具调用（两次命令内容一字相同，参数均带 `run_in_background: true`），等待会话回到终态后，逐项核对创建/完成事件、任务列表接口、实际 `_Proc.process` 的进程号与退出码、日志文件与准备捕获的沙箱后端。文件含一个成功用例与一个失败用例（函数名见第 6 节），以及复制既有测试套路的最小辅助函数（建应用、发事件、等会话终态、包装捕获 `_bash_exec_prepare` 结果）。文件名故意不匹配默认收集模式 `test_*.py`（`pyproject.toml:306`），只允许以第 7 节的显式完整路径运行；无操作系统命令沙箱环境的日常整树套件不会收集该文件，不被其拖累。
- 保留组件层专项测试文件 `tests/ed031_task_sandbox_lifecycle.check.py`，内容收窄为两个工厂层用例（正常完成回收、代码失败回收），文件头明示其仅为组件证据，同样只以显式完整路径运行。上一版两份文件中的自制会话持有人与技能后端调用内容删除，不再保留。
- 整项签收证据（验收活动，非新增测试代码）：在实际交付环境以同一产品路径、同一显式路径命令复跑产品层专项文件，并按 FR-5 的字段清单留存每项任务的分配与终态回收记录。该复跑与本机局部回归同命令同路径，区别只在运行环境与证据留存，禁止另造交付环境专用入口或字段。
- 包装捕获只做透传观察：以既有测试同款方式包装 `agenticx.managed.host.tasks._bash_exec_prepare`（引用源头在 `tasks.py:20`），原样调用原函数，只记录返回载荷的 `sandbox_backend` 与 `argv[0]`，不改写载荷、不改写任何产品代码。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁一（产品链前置）：实施前先复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done` 与 `test_interrupt_cancels_tasks_and_no_wake`；任一失败或收集错误，说明产品链在本环境不可用，记 blocked，禁止改用组件层测试冒充产品验收。
- 门禁二（实际实例不可观察）：若实施时取实际进程的路径（`app.state.ma.service._actors[("dev", session_id)]` 的 `executor.tasks._procs[task_id]`，先例在 `tests/managed/test_session_tasks.py:534-535`）已变更而抛错，记 blocked；待补证位置为 `agenticx/managed/host/tasks.py` 的 `_procs` 暴露面或 `agenticx/managed/host/service.py` 的 `_task_view`，须另立子规划决定是否给任务记录增加实例引用字段，本计划禁止虚构新字段或新接口绕行。
- 门禁三（无真实沙箱环境）：若捕获到的任一 `sandbox_backend` 为 `none`（操作系统命令沙箱不可用且流程回落为无隔离启动），记 blocked；补证位置是目标机补齐 `/usr/bin/sandbox-exec`（macOS）或 `bwrap`（Linux）后，只以第 7 节显式完整路径命令复跑本专项文件（不得为此把专项文件改回默认收集名 `test_*.py`），不得以无隔离执行记通过。
- 门禁四（验收口径不符）：若验收人要求 `agenticx.sandbox.Sandbox` 对象级实例标识而非操作系统子进程实例，本计划产品链不覆盖，记 blocked 并回报；须先改主规划口径或另立子规划把 `Sandbox` 后端接入 `SessionTaskManager`，本计划不预建该映射。
- 门禁五（断言不符）：产品链可用且环境真实、但第 6 节断言不成立时记 failed，停工回报，由验收人决定另立修复子规划；禁止在本计划范围内修改 `agenticx/managed/`、`agenticx/cli/agent_tools.py`、`agenticx/runtime/command_sandbox.py` 或 `agenticx/sandbox/` 任何文件来让断言变绿。
- 门禁六（整项签收证据缺失）：本机局部回归通过不满足整项签收。整项签收必须核对实际交付环境按 FR-5 字段留存的记录组（同会话两项成功任务一组、两项失败任务一组，每项任务的任务标识、日志路径、准备捕获的沙箱后端与启动程序、进程号、终态事件、实际退出码齐全且互相对应）。只有不同 `pid` 与进程退出、或任一字段缺失、或记录并非实际交付环境的产品路径产物时，整项记 blocked；禁止以自制会话、技能后端调用、工厂直调、内容比对或仅进程层观察等自定义替代单位绕行本门禁。

### Out of scope

- 不做漏洞发现、攻防、绕过类测试；不验证跨任务文件互不可见等隔离攻防口径（后续条目范围，如 ED-042）。
- 不延展权限策略：不验证谁有权创建任务、不验证策略绑定（ED-032）、不验证默认拒绝（ED-033）、不验证管理员下发（ED-103）。`../wave0/02-review.md:13` 把 031–033、035、047、103 列为联验组合，本计划只交付 031 自身的产品链生命周期证据，联验在后续波次按主规划执行。测试中 `bash_exec` 的确认门只沿用既有测试套路的放行替身（`test_session_tasks.py` 的 `_AllowGate` 同形），不断言其策略语义。
- 不验证资源限额与最大并发（ED-035）、空闲回收 TTL（ED-035）、就绪时延（ED-036）、任务取消与中断唤醒语义（既有测试已覆盖，不在本计划重复立项）。
- 不改 `SandboxSkillBackend`、`ToolExecutor` 缓存语义、`CodeInterpreterSandbox` 状态语义；不新增产品接口、不给 `TaskRecord` 增加字段、不改事件载荷结构。
- 组件层通过不代替产品验收：仅组件测试通过而产品层测试缺失、被跳过或失败时，本计划一律记未完成。本机产品层局部回归通过同样不代替整项签收，整项结论以门禁六与 FR-5 的交付环境记录为准。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测（模型一环用产品自带脚本设施，会话与执行均走产品代码，实例与日志均为真实运行产物）、不预建原生应用。
- 不写 `.rdflow/` 台账、不写 C-01 的 `result.json`、不写 C-02 的 `task.json`、不写 C-03 的 `environment.json`（留待集成线按契约落盘）；不激活本计划；不提交代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02、C-03 的后续联验提供可被引用的运行事实。本计划不改变任何冻结字段、状态名、文件名或错误码，不新增接口。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节的显式路径产品层命令是局部回归命令，整项签收时集成线须把实际交付环境复跑的同一命令（在交付环境实际使用的解释器与路径字符串原样抄录）写入 `command`，且仅在该复跑退出 0、无跳过、且 FR-5 证据包齐全时才可记 `passed`；只有本机或开发环境局部回归退出 0 而无交付环境证据时，整项按门禁六记 `blocked`（`reason` 写明局部已通过、待交付环境证据），不得因局部通过记 `passed`。产品链不可用或环境缺失按第 3 节门禁记 `blocked`，断言不符记 `failed`；组件层命令退出 0 从不构成 C-01 的通过依据，连同局部产品回归一并只作支撑材料。

**C-02 对齐任务（原文照抄，本计划不产生 `task.json`，仅供后续联验引用）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：真实会话的会话标识、两项任务的任务标识、各自终态与日志路径是后续联验填 `session_ref`、`task_ref`、`terminal_state`、`artifact_refs` 的候选原始事实（标识进记录文件时按契约用脱敏别名）；本计划不定义线上字段、不调用本条之外的新接口。

**C-03 目标环境（原文照抄，本计划不产生 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划的局部回归运行环境为本机托管服务的默认云端环境 `local`（配置中 `sandbox_backend` 为 `subprocess`，`agenticx/managed/host/config.py:126`）叠加操作系统命令沙箱（捕获到的后端名为 `macos-sandbox-exec` 或 `linux-bubblewrap`）；该本机环境只支撑局部回归结论，不得冒充实际交付环境填写 C-03。整项签收时集成线记录 C-03 须以实际交付环境的 `runtime_ref`、`version`、`platform` 与含命令沙箱后端名的 `capabilities` 为准；命令沙箱后端为 `none` 时按门禁三记 blocked，不得用组件层环境或本机环境冒充真实任务链的交付环境。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：事件类型 `session.task_created`、`session.task_completed`；终态 `succeeded`、`failed`、`cancelled`（`agenticx/managed/host/tasks.py` 的 `TaskState`，行号 40）；任务标识字段 `task_id`、会话标识字段 `session_id`、日志路径字段 `log_path`；工具名 `bash_exec` 及后台参数 `run_in_background`；命令沙箱后端名 `macos-sandbox-exec`、`linux-bubblewrap`、`none`；组件层状态值 `running`、`stopped`（`agenticx/sandbox/types.py` 类 `SandboxStatus`，行号 29-47）。

## 5. 改动清单

### 5.1 新增产品层专项文件 `tests/managed/ed031_session_task_instances.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与既有 `tests/managed/test_session_tasks.py` 同级，自动适用该目录 `conftest.py` 的两个自动夹具（隔离项目配置、关闭效果账本写入，`tests/managed/conftest.py:40-50`）。文件名后缀为 `.check.py` 而非 `test_*.py`，故意不匹配 `pyproject.toml:306` 的默认收集模式：日常 `pytest tests/` 整树运行不会收集本文件，无操作系统命令沙箱的环境跑日常套件不受影响；本文件只允许以第 7 节写出完整显式路径的命令运行，文件内测试函数名仍以 `test_` 开头以便显式运行时被收集，目录不变故 `conftest.py` 自动夹具仍适用。文件头为模块 docstring加顶层导入；配置构造沿用既有套路：`make_config(tmp_path, manifest=...)` 后置位 `tasks_enabled=True`、`task_foreground_seconds=0.3`，再 `create_ma_app(config, llm_factory=factory)`（先例 `tests/managed/test_session_tasks.py:369-376、436-441`）。
- 改之前：文件不存在；既有用例只覆盖单任务的成功、超时、限流与中断，没有同一真实会话内两项内容相同任务的实例区分与终态退出码对照，没有对每次任务实际使用的命令沙箱后端的捕获。
- 改之后：文件包含两段任务命令常量、建应用与会话驱动辅助、沙箱后端捕获包装、成功用例与失败用例。代码意图如下（实施时按此结构写实，导入路径、函数名与命令常量不得改动）：

```python
"""ED-031 product chain: two identical background tasks in one managed
session get distinct task ids, processes and logs, each reaching a
terminal state whose exit code matches the actual process.

Component-level sandbox tests live in
tests/ed031_task_sandbox_lifecycle.check.py and never substitute for
this file. Run explicitly by path only; not part of default collection.
"""
from __future__ import annotations

import asyncio
import re
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host import tasks as managed_tasks
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from tests.managed.conftest import make_config

TASK_ID_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
SAME_COMMAND_OK = "sleep 1; echo ed031-same"
SAME_COMMAND_FAIL = "sleep 1; exit 3"
```

会话驱动辅助（与既有测试 `test_session_tasks.py:410-441` 同形）：`_events` 经接口取会话事件；`_wait_idle` 轮询会话状态直到 `idle` 且停止原因为 `end_turn`，超时抛错并带最后状态与事件类型清单；`_drive_two_tasks` 完成下述骨架并返回会话标识、事件列表、任务列表数据、按任务标识索引的实际进程观察与捕获到的准备结果：

```python
def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def _app(tmp_path: Path, factory: Any):
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    return create_ma_app(config, llm_factory=factory)


def _capture_prepares(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Wrap-through observation of the prepare step each real task uses."""
    captured: list[dict[str, Any]] = []
    real_prepare = managed_tasks._bash_exec_prepare

    async def wrapped(*args: Any, **kwargs: Any):
        prepared = await real_prepare(*args, **kwargs)
        if not isinstance(prepared, str):
            captured.append(
                {
                    "sandbox_backend": prepared.sandbox_backend,
                    "argv0": prepared.argv[0] if prepared.argv else "",
                }
            )
        return prepared

    monkeypatch.setattr(managed_tasks, "_bash_exec_prepare", wrapped)
    return captured


async def _drive_two_tasks(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, command: str):
    captured = _capture_prepares(monkeypatch)
    factory = PerSessionScriptFactory(
        [
            ScriptStep("", [tool_call("bash_exec", {"command": command, "run_in_background": True}, "c1")]),
            ScriptStep("", [tool_call("bash_exec", {"command": command, "run_in_background": True}, "c2")]),
            ScriptStep("done"),
        ]
    )
    app = _app(tmp_path, factory)
    await app.state.ma.startup()
    observations: dict[str, Any] = {}
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            created = await client.post("/ma/v1/sessions", json={"agent_id": "demo"})
            assert created.status_code == 201, created.text
            assert created.json()["environment_id"] == "local"
            session_id = created.json()["id"]
            posted = await client.post(
                f"/ma/v1/sessions/{session_id}/events",
                json={"events": [{"type": "user.message", "content": [{"type": "text", "text": "go"}]}]},
            )
            assert posted.status_code == 200, posted.text
            await _wait_idle(client, session_id, "end_turn", timeout=15)
            events = await _events(client, session_id)
            listed = await client.get(f"/ma/v1/sessions/{session_id}/tasks")
            assert listed.status_code == 200, listed.text
            actor = app.state.ma.service._actors[("dev", session_id)]
            procs = actor.executor.tasks._procs
            observations = {
                "task_ids": sorted(procs),
                "pid_by_task": {tid: procs[tid].process.pid for tid in procs},
                "returncode_by_task": {tid: procs[tid].process.returncode for tid in procs},
                "log_by_task": {
                    tid: (
                        str(procs[tid].relative_log),
                        procs[tid].workdir / procs[tid].relative_log,
                    )
                    for tid in procs
                },
                "listed": listed.json()["data"],
            }
    finally:
        await app.state.ma.shutdown()
    return session_id, events, observations, captured
```

成功用例与失败用例只在命令常量与终态断言上不同，骨架如下（两用例均先调 `_drive_two_tasks`，再对返回事实逐项断言）：

```python
async def test_same_session_identical_tasks_distinct_instances_terminal_recycle(tmp_path, monkeypatch):
    session_id, events, obs, captured = await _drive_two_tasks(
        tmp_path, monkeypatch, SAME_COMMAND_OK
    )
    created = [row for row in events if row["type"] == "session.task_created"]
    completed = [row for row in events if row["type"] == "session.task_completed"]
    assert len(created) == 2 and len(completed) == 2
    task_ids = [row["task_id"] for row in created]
    assert len(set(task_ids)) == 2
    assert all(TASK_ID_RE.match(tid) for tid in task_ids)
    assert {row["summary"] for row in created} == {SAME_COMMAND_OK}
    for row in created:
        assert row["log_path"] == f".ma/tasks/{row['task_id']}.log"
    by_task = {row["task_id"]: row for row in completed}
    assert set(by_task) == set(task_ids)
    for tid in task_ids:
        assert by_task[tid]["state"] == "succeeded"
        assert by_task[tid]["result"]["exit_code"] == 0
        assert "ed031-same" in by_task[tid]["result"]["output"]
        assert obs["returncode_by_task"][tid] == 0
        assert obs["pid_by_task"][tid] is not None
        rel_log, abs_log = obs["log_by_task"][tid]
        assert rel_log == f".ma/tasks/{tid}.log"
        assert abs_log.is_file()
    assert len(set(obs["pid_by_task"].values())) == 2
    assert {row["task_id"] for row in obs["listed"]} == set(task_ids)
    assert all(row["session_id"] == session_id for row in obs["listed"])
    assert all(row["state"] == "succeeded" for row in obs["listed"])
    assert len(captured) == 2
    assert all(item["sandbox_backend"] != "none" for item in captured)
    assert all(item["argv0"] for item in captured)


async def test_same_session_failed_tasks_instances_observed_recycled(tmp_path, monkeypatch):
    session_id, events, obs, captured = await _drive_two_tasks(
        tmp_path, monkeypatch, SAME_COMMAND_FAIL
    )
    created = [row for row in events if row["type"] == "session.task_created"]
    completed = [row for row in events if row["type"] == "session.task_completed"]
    assert len(created) == 2 and len(completed) == 2
    task_ids = [row["task_id"] for row in created]
    assert len(set(task_ids)) == 2
    assert {row["summary"] for row in created} == {SAME_COMMAND_FAIL}
    by_task = {row["task_id"]: row for row in completed}
    assert set(by_task) == set(task_ids)
    for tid in task_ids:
        assert by_task[tid]["state"] == "failed"
        assert by_task[tid]["error"]["type"] == "exit_code"
        assert by_task[tid]["result"]["exit_code"] == 3
        assert obs["returncode_by_task"][tid] == 3
        assert obs["pid_by_task"][tid] is not None
    assert len(set(obs["pid_by_task"].values())) == 2
    assert {row["task_id"] for row in obs["listed"]} == set(task_ids)
    assert all(row["session_id"] == session_id for row in obs["listed"])
    assert all(row["state"] == "failed" for row in obs["listed"])
    assert len(captured) == 2
    assert all(item["sandbox_backend"] != "none" for item in captured)
```

为什么这样写：会话与任务都经产品 HTTP 入口和产品事件流建立，任务标识取终态事件载荷而非测试自造；执行实例直接从管理者正在登记的 `_procs` 里按任务标识取出实际进程对象核对，与终态事件退出码对照，失败路径同样观察实际进程而非另起工厂对象；两项任务命令逐字相同，区分依据只有任务标识、进程号、日志路径与逐次捕获的沙箱后端，内容本身不参与归属判定。

实施时的硬性约束：

- 不得给产品层文件内任何用例加跳过或预期失败装饰；不得把会话建立、事件读取或进程观察换成自制对象或工厂直调--唯一允许的包装是上文对 `_bash_exec_prepare` 的透传观察（先例 `tests/managed/test_session_tasks.py:339-355`）。
- 模型的确认门替身沿用既有测试的放行写法（同文件 `_AllowGate` 同形：确认放行、服务模式为真），仅保证脚本工具调用能进入产品执行路径，不对许可语义作任何断言。
- 观察实际进程必须在应用关停前完成（在 `_drive_two_tasks` 的 `try` 块内读取 `pid`、`returncode`、日志路径快照），关停后只对快照断言。
- 两条命令在会话工作目录内执行（`sleep` 与 `echo`/`exit` 为正常业务命令），不读写工作目录外路径，不访问网络，不依赖预置环境状态；唯一外部前提是操作系统命令沙箱存在，缺失按门禁三处理。
- 文件名必须保持 `*.check.py` 后缀且运行必须显式写出完整路径（第 7 节命令），不得改回 `test_*.py` 默认收集名、不得以整树默认收集方式运行本文件；同一显式路径命令在实际交付环境复跑是整项签收的唯一产品层复跑方式（FR-5），不得另造交付环境专用文件名或入口。

### 5.2 保留组件层专项文件 `tests/ed031_task_sandbox_lifecycle.check.py`

- 位置：仓库根目录 `tests/` 下新建文件，后缀 `.check.py`，与 5.1 同理只以显式完整路径运行、不进入整树默认收集。文件头明示组件证据定位：仅证明 `agenticx.sandbox` subprocess 后端自身的实例创建与回收契约，产品层局部回归以 5.1 文件为准，整项签收以 FR-5 为准。
- 改之前：文件不存在（上一版稿的同名文件内容作废，本次按收窄范围重写）。
- 改之后：只含两个工厂层用例，无会话持有人类、无技能后端调用、无内容哈希归属逻辑：

```python
"""ED-031 component evidence only: subprocess sandbox instance lifecycle.

Product-level local regression lives in
tests/managed/ed031_session_task_instances.check.py; passing this file
alone never satisfies ED-031, and passing that file locally still
requires delivery-environment evidence for whole-item sign-off.
Run explicitly by path only; not part of default collection.
"""
from pathlib import Path

import pytest

from agenticx.sandbox import Sandbox, SandboxType
from agenticx.sandbox.types import SandboxStatus


@pytest.mark.asyncio
async def test_component_instance_recycled_after_normal_completion():
    records = []
    for marker in ("ed031-first", "ed031-second"):
        sandbox = Sandbox.create(type=SandboxType.CODE_INTERPRETER, backend="subprocess")
        async with sandbox:
            assert sandbox.status == SandboxStatus.RUNNING
            working_dir = Path(sandbox.working_dir)
            assert working_dir.exists()
            result = await sandbox.execute(f"print('{marker}')")
            assert result.success is True
            records.append((sandbox.sandbox_id, working_dir, sandbox))
        assert records[-1][2].status == SandboxStatus.STOPPED
        assert not records[-1][1].exists()
    assert records[0][0] != records[1][0]
    assert records[0][1] != records[1][1]


@pytest.mark.asyncio
async def test_component_instance_recycled_after_code_failure():
    sandbox = Sandbox.create(type=SandboxType.CODE_INTERPRETER, backend="subprocess")
    async with sandbox:
        working_dir = Path(sandbox.working_dir)
        result = await sandbox.execute("raise ValueError('ed031-boom')")
        assert result.success is False
        assert result.exit_code != 0
    assert sandbox.status == SandboxStatus.STOPPED
    assert not working_dir.exists()
```

## 6. FR / NFR / AC

- **FR-1（本机局部回归）**：真实托管会话内两项内容相同的后台任务各自得到不同执行实例，WHEN 同一会话经产品入口先后创建两项命令逐字相同的后台任务，THEN 两项任务的任务标识不同、实际进程号不同、日志路径不同，且每次任务实际使用的命令沙箱后端均不是无隔离回落值。本条只支撑局部结论，不单独支撑整项签收。
  - AC-1.1：产品测试文件 `tests/managed/ed031_session_task_instances.check.py` 中的测试函数 `test_same_session_identical_tasks_distinct_instances_terminal_recycle`，构造数据为同一真实会话内两次 `SAME_COMMAND_OK` 后台调用，断言点为两条创建事件的 `summary` 集合等于单元素命令常量、任务标识集合大小为 2 且均符合 ULID 形态、实际进程号集合大小为 2、日志相对路径分别为 `.ma/tasks/<task_id>.log`、捕获的两次准备结果后端均不为 `none` 且启动程序非空；运行命令 `python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py::test_same_session_identical_tasks_distinct_instances_terminal_recycle -q` 退出码为 0。
- **FR-2（本机局部回归）**：成功任务形成可核对的终态回收证据，WHEN 两项相同内容任务都以退出码 0 结束，THEN 每项任务在该会话事件流中恰有一条终态为 `succeeded` 的完成事件，其退出码为 0、输出含任务回显，实际进程的退出码同为 0 且日志文件存在，任务列表接口返回的两项记录会话标识均为该会话且状态均为 `succeeded`。
  - AC-2.1：同一测试函数 `test_same_session_identical_tasks_distinct_instances_terminal_recycle`，断言点为按任务标识索引的完成事件状态与退出码、输出内容、实际进程退出码、会话工作目录下日志文件存在、任务列表接口记录的会话标识与状态集合；运行命令 `python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py::test_same_session_identical_tasks_distinct_instances_terminal_recycle -q` 退出码为 0。
- **FR-3（本机局部回归）**：失败任务在实际执行实例上观察到回收，WHEN 同一真实会话内两项内容相同的后台任务都以退出码 3 结束，THEN 每项任务的完成事件终态为 `failed`、错误类型为 `exit_code`、事件退出码为 3，且从任务登记中取出的实际进程退出码同为 3、进程号互不相同，任务列表接口中两项记录状态均为 `failed` 且会话标识均为该会话。
  - AC-3.1：测试函数 `test_same_session_failed_tasks_instances_observed_recycled`，构造数据为同一真实会话内两次 `SAME_COMMAND_FAIL` 后台调用，断言点为两条完成事件的终态、错误类型与退出码，实际进程退出码与进程号集合，任务列表接口记录的会话标识与状态；运行命令 `python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py::test_same_session_failed_tasks_instances_observed_recycled -q` 退出码为 0。
- **FR-4**：组件层证据保留但不冒充产品验收，WHEN 产品层用例不存在、被跳过或失败，THEN 即使 subprocess 组件用例全部通过，本计划仍记未完成；组件用例只证明沙箱组件自身的实例创建与回收契约。
  - AC-4.1：组件测试文件 `tests/ed031_task_sandbox_lifecycle.check.py` 中的测试函数 `test_component_instance_recycled_after_normal_completion` 与 `test_component_instance_recycled_after_code_failure`，断言点为工厂层实例退出上下文后状态为 `stopped`、临时工作目录不存在、先后两实例标识与目录不同、失败代码的结果为失败；运行命令 `python3.12 -m pytest tests/ed031_task_sandbox_lifecycle.check.py -q` 退出码为 0 时仅登记为组件证据，本机局部回归仍以第 7.1 节命令为准，整项签收以 FR-5 为准。
- **FR-5（整项签收，实际交付环境）**：ED-031 整项完成必须在实际交付环境用同一产品路径核实每任务独享沙箱实例的分配与终态回收，WHEN 在实际交付环境经同一产品入口（`POST /ma/v1/sessions` 建会话、`bash_exec` 后台任务、同一会话）完成与 FR-1 至 FR-3 同形的两组运行（一组两项内容相同的成功任务、一组两项内容相同的失败任务，均在各自同一真实会话内），THEN 每项任务都留有一条可核实记录且八类字段齐全并互相对应：会话标识 `session_id`、任务标识 `task_id`、日志路径 `log_path`、该次调用实际使用的命令沙箱准备结果（后端名 `sandbox_backend` 与启动程序 `argv0`，后端名不得为 `none`）、实际进程 `pid`、终态事件类型与状态（`session.task_completed` 的 `state`）、终态事件退出码、实际进程退出码（`returncode`，须非空且与终态事件退出码一致）；同组两项任务的任务标识、日志路径、进程号互不相同，准备捕获按同会话内工具调用发生顺序与创建事件顺序一一对应到任务。仅有不同 `pid` 与进程退出、或缺任一上列字段、或记录不来自实际交付环境的产品路径产物，均不构成整项签收，按门禁六记 `blocked`；禁止用自制会话、技能后端调用、工厂直调、内容比对或其他自定义验收单位替代本条。
  - AC-5.1：在实际交付环境以与本机相同的显式完整路径运行 `python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q`（解释器以交付环境满足 `requires-python >=3.10` 的实际命令为准，该命令字符串原样写入 C-01 的 `command` 字段），退出码为 0 且无跳过条目；同时逐组核对上列八类字段在证据中齐全且对应、两组内标识互异、失败组错误类型为 `exit_code` 且退出码为 3。缺命令输出、缺任一字段、后端为 `none` 或证据不来自交付环境同一产品路径时，整项记 `blocked`，仅本机局部通过不得改写该结论。
- **NFR-1**：缺真实任务链或缺环境必须非零并记 blocked，不得以跳过、组件通过、无隔离执行或只凭本机局部通过冒充整项通过。包括：解释器版本低于 `pyproject.toml` 声明的 `requires-python >=3.10`、缺少 `pytest` 或 `pytest-asyncio`、第 3 节门禁一至三与门禁六命中的任一情形。产品层专项文件内禁止出现任何跳过或预期失败装饰，任一环境或产品链触发都必须让第 7.1 节局部命令退出码非 0；门禁六触发（交付环境证据缺失）时局部命令可退出 0，但整项结论仍记 `blocked`，两者不得混写。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed031_session_task_instances.check.py` 应退出码 1（无命中）；再以系统 `python3`（3.9）运行第 7.1 节局部判定命令的同形命令 `python3 -m pytest tests/managed/ed031_session_task_instances.check.py -q` 应退出码非 0；产品链门禁一至三触发时另以第 3 节对应前置命令复跑留证，门禁六触发时以交付环境证据清单逐项核对留证（见 AC-5.1），两类输出留待集成线随 C-01 记录一并保存，本计划不在此预填结果。

## 7. 测试命令

运行前准备：

- 在仓库根目录（本集成工作树根）执行；解释器必须满足 `requires-python >=3.10`（`pyproject.toml:15`），本机使用 `python3.12`。系统默认 `python3` 为 3.9 时导入产品包直接失败、退出码非 0，那属于缺环境情形，按 NFR-1 记 blocked；验收人运行判定命令时若本机没有 `python3.12`，须以满足版本要求的解释器同命令复跑，并在 C-01 记录的 `command` 字段中写实际使用的命令字符串。
- 依赖：`pytest` 与 `pytest-asyncio`（`pyproject.toml:234`、`304` 已声明）；产品层测试还需既有测试套路依赖的 `httpx`（与同目录 `tests/managed/test_session_tasks.py` 相同），经 ASGI 传输直连应用，不需启动真实端口、不需外部服务、不需模型凭据（模型为脚本替身）。
- 环境门禁：操作系统命令沙箱必须存在（macOS 的 `/usr/bin/sandbox-exec` 或 Linux 的 `bwrap`）；捕获后端为 `none` 即按门禁三记 blocked。测试在临时目录内建托管配置与会话工作区（`make_config` 以 `tmp_path` 为根，`tests/managed/conftest.py:93-140`），不写真实用户目录，唯一向外启动的是被测任务进程本身。
- 显式路径运行（两份专项文件通用）：文件名 `*.check.py` 不匹配 pytest 配置的默认收集模式 `python_files = ["test_*.py"]` 与整树入口 `testpaths = ["tests"]`（`pyproject.toml:305-308`），日常整树默认运行不会收集它们，因此无操作系统命令沙箱的机器跑日常套件不被拖累；本节全部命令必须逐字写出完整文件路径（含 `::函数名` 的单项命令亦然），文件内函数仍以 `test_` 开头，显式运行时可被收集。目的目录不变：产品层文件仍在 `tests/managed/` 下，显式运行时该目录 `conftest.py` 的自动夹具照常生效。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/ed031_task_sandbox_lifecycle.check.py tests/sandbox/test_subprocess_backend.py tests/test_sandbox_audit.py -q
```

第二条是组件与对照回归：前者是本计划保留的组件证据，后两者是既有后端与审计测试；三者均不计入任何完成判定，产品层局部命令非 0 时第二条退出 0 不得改变结论。实施前置门禁一的复跑命令为 `python3.12 -m pytest tests/managed/test_session_tasks.py::test_session_stays_running_until_task_done tests/managed/test_session_tasks.py::test_interrupt_cancels_tasks_and_no_wake -q`，只作开工前提，不计入完成判定，该命令中的既有文件是默认收集名、与本计划两份专项文件的显式路径口径互不影响。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q`
  退出码为 0 且 pytest 报告无跳过条目时，仅记为本机（当前运行环境）的**局部生命周期回归通过**，到此为止；不得据此标记 ED-031 整项完成。退出码非 0 记局部回归未通过：环境或产品链不可用（解释器、依赖、门禁一至三）记 `blocked`，断言不符（含门禁五）记 `failed`；组件层命令退出 0 不得改写该结论。
- 整项签收（本计划真正的完成条件）：在实际交付环境以同一显式完整路径、同一产品路径复跑上条命令，退出码为 0 且无跳过，并按 FR-5 与 AC-5.1 的八类字段留齐证据（同会话两项成功任务一组、两项失败任务一组，每项任务的会话与任务标识、日志路径、沙箱准备捕获、实际进程号、终态事件与对应退出码齐全且互相对应）。其中不同 `pid` 与进程退出只是这八类字段中的两项，仅凭它们不足签收。交付环境命令、捕获或任一字段缺失、证据不可核实时，整项记 `blocked`；禁止以自制会话、技能调用、工厂直调、仅内容或进程比对等自定义替代验收单位绕过本条。验收人运行局部判定时只跑上条命令，不要改用第 7 节第二条代替。

## 8. 回滚方式

本计划不改生产代码，回滚即删除新增的两个测试文件 `tests/managed/ed031_session_task_instances.check.py` 与 `tests/ed031_task_sandbox_lifecycle.check.py`，仓库行为与回滚前一致，无配置开关、无数据迁移、无残留进程（测试的任务进程均由产品链自身在终态收口）。若实施触发第 3 节任一修订门禁，正确动作是停工并把触发证据回报验收人，由验收人决定补证位置或另立子规划；禁止在本计划范围内修改产品代码、虚构任务记录字段或新造会话入口来绕过门禁。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed031_session_task_instances.check.py
tests/ed031_task_sandbox_lifecycle.check.py
```

- 不得碰的文件或函数：`agenticx/managed/host/tasks.py` 全部（含 `SessionTaskManager.run_bash`、`_Proc`、`TaskRecord` 与事件构造）；`agenticx/managed/host/actor.py` 的任务装配段；`agenticx/managed/host/service.py` 的 `list_tasks`、`get_task` 与 `_task_view`；`agenticx/managed/host/routes.py` 任务路由；`agenticx/managed/host/config.py` 的 `HostConfig` 与 `default_environments`；`agenticx/cli/agent_tools.py` 的 `_bash_exec_prepare`、`_apply_command_sandbox` 与 `_BashPrepared`；`agenticx/runtime/command_sandbox.py` 全部；`agenticx/sandbox/` 全部；`agenticx/tools/skill_execution_backend.py` 与 `agenticx/tools/executor.py` 全部；既有测试 `tests/managed/test_session_tasks.py`、`tests/managed/conftest.py`、`tests/sandbox/test_subprocess_backend.py`、`tests/test_sandbox_audit.py`；主规划 `2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/` 台账、C-01/C-02/C-03 记录文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
