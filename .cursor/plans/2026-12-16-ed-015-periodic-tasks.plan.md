# ED-015 周期、间隔、单次定时任务与无人值守执行

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，提交 `8a19d53cdbf6eb68684c586bbe6a45a8c24fe389`，2026-12-16；源码树 `01-runtime` 分支 `feat/ed-runtime`，提交 `f780b57c9fd53c3aa5b963e77d7bec5102fd316d`，2026-12-16。起草时用 `diff -q` 核对过 `agenticx/studio/automation_scheduler.py`、`agenticx/runtime/automation_run_health.py`、`tests/test_ha_scheduler_leader.py` 三个文件在两棵树一致；其余锚点行号以 07-integration HEAD 为准，01-runtime 对应文件以同名锚点为准。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

用假时钟加假传输的一条离线合成测试，把已经存在的三频触发、无人值守确认门、失败自动暂停与恢复钉死为可复跑的证据：每日、间隔、单次任务到期即经 `automation:<task_id>` 专属会话无人值守执行，成功落 `success`，失败可见且连续三次或命中需处理标记时自动暂停、重新启用可清除暂停标记，启动时遗留的在途运行标记为 `interrupted`。不新增调度器，不改生产代码。清单原文「周期、间隔、单次定时任务与无人值守执行」保持黄色，目标机真实到期触发保持 blocked。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）。主规划第 8 节把 WT01 的 009–015 放在 W2 队列。本条是该队列里的 ED-015，只给已有调度面补离线回归。

复核文件 `../wave0/01-review.md` 已通读且优先于 `../wave0/01.md` 的分类。第 13 行写明：「015 先验周期、间隔、单次及无人值守，与 089 联验，不强加标准 cron。016 为中标后项，不能列为首波阻塞。」本条据此执行三点：只验周期、间隔、单次与无人值守；只把 ED-089 的渠道告警列为联验缺口，不在本条补投递；不新增标准 cron 表达式支持，也不把数据套件的 cron 匹配算成本条证据。`../wave0/01.md` 第 19 行把 ED-015 记为 B需补，依据是 `_should_run` 的 daily/interval/once 语义与 leader 单 firer 已实现、无标准 cron、时区仅 UTC 去重可靠。

```mermaid
flowchart LR
  create["schedule_task 建任务<br/>frequency 三型"] --> store["automation_tasks 存储<br/>load/save"]
  store --> mode["resolve_scheduler_mode<br/>electron 或 server"]
  mode -->|"server 模式"| stick["ServerAutomationScheduler.tick<br/>leader 门 + 分钟锁存"]
  mode -->|"electron 模式"| dtick["Desktop AutomationScheduler.tick"]
  stick --> http["POST /api/sessions<br/>avatar_id=automation:id"]
  http --> chat["POST /api/chat<br/>SSE done/error"]
  chat --> record["apply_run_outcome<br/>success/error/自动暂停"]
  dtick --> http
  chat --> gate["无人值守确认门<br/>低风险放行/受保护拒绝/澄清挂起哨兵"]
```

三项子主张的诚实结论先写在这里，全文都按这个结论收口：

- 子主张 (a) 周期、间隔、单次真正触发：代码层成立。持久化任务的 `frequency` 三型在服务端与 Desktop 两侧各有一份分支对齐的判定实现，tick 到期后经 HTTP 建专属会话并发送 prompt；缺的是把「假时钟到期 → 假传输执行 → 落盘结果」串成一处的离线证据，以及 Electron 侧 tick 的运行态证据。
- 子主张 (b) 无人值守完成：门控层成立。自动化会话在服务端被判定为无人值守，低风险操作直接放行，受保护操作在停车关闭时立即拒绝、停车开启时有界等待后拒绝，澄清请求立即返回挂起哨兵不阻塞；缺的是真实模型轮次在无用户时的端到端完成证据。
- 子主张 (c) 失败可见可恢复：记录层成立。成功、失败、自动暂停、需处理暂停、启动中断都有持久化字段与纯函数实现，重新启用可清除暂停；缺的是经 tick 与假传输跑通后的落盘证据，以及 ED-089 的渠道投递闭环。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 工具面只有三型：`schedule_task` 的 `frequency_type` 枚举是 `daily`、`interval`、`once`；`interval` 用 `interval_hours`，`once` 用 `date`，`daily` 与 `once` 用 `time`；任务保存到磁盘，由 Desktop 调度器或服务端调度器执行，用户在侧栏「定时」区查看编辑 | `agenticx/cli/agent_tools.py` 工具定义 `schedule_task` | 2765 至 2830 |
| 建任务分支按三型组装 `frequency` 字典：间隔是 `{"type": "interval", "hours": interval_hours, "days": days}`，单次是 `{"type": "once", "time": time_str, "date": date_str}`，每日是 `{"type": "daily", "time": time_str, "days": days}`；任务对象插入列表头部后保存；不写入创建者会话的 `sessionId` | `agenticx/runtime/meta_tools.py` `dispatch_meta_tool_async` 中 `schedule_task` 分支 | 3865、3897 至 3906 |
| 建任务前有 MCP 可行性预检：会话为 `None` 时直接返回 `ok=False`、原因 `no_session`；无人值守调用工具面建任务必须先连上合适的爬虫 MCP，否则预检失败不落盘。本条离线切片不走这条工具分发路径，见第 3 节 Out of scope | 同上，函数 `_automation_task_mcp_preflight` | 1190 至 1206 |
| 持久化经存储后端：本地后端对应旧路径 `~/.agenticx/automation_tasks.json`，redis 后端跨副本共享；`load_automation_tasks` 与 `save_automation_tasks` 是 Python 侧与 Desktop 共用的同一份存储 | `agenticx/runtime/_automation_tasks_io.py` 函数 `load_automation_tasks`、`save_automation_tasks`，文件头说明 | 1 至 16、41 至 48 |
| 到期判定三型：`daily` 要求 `time` 等于当前时刻且星期在 `days` 内；`interval` 要求星期命中、`hours` 为正、`hour % hours == 0` 且分钟为 `:00`；`once` 要求 `date` 与 `time` 同时命中；未知型返回 `False`；`effectiveDateRange` 在判定前先过滤 | `agenticx/studio/automation_scheduler.py` 函数 `_should_run`、`_is_within_date_range` | 70 至 113 |
| Desktop 侧是同一语义的 TypeScript 移植：`AutomationFrequency` 联合只有 `daily`、`interval`、`once` 三型；`AutomationScheduler.shouldRun` 与服务端分支对齐；`tick` 用本地分钟键做同分钟锁存，`lastRunAt` 写 UTC ISO 后以分钟键前缀去重 | `desktop/electron/main.ts` 类型 `AutomationFrequency`、`AutomationTaskData`；类 `AutomationScheduler` 方法 `tick`、`shouldRun` | 855 至 882、1360 至 1425 |
| 模式选择：环境变量 `AGX_AUTOMATION_SCHEDULER` 优先，其次配置 `runtime.automation.scheduler`；HA 或存储后端为 redis 时默认 `server`，其余默认 `electron`；服务端只有在模式为 `server` 且环境变量 `AGX_SERVE_PORT` 非空时才真正启动调度器 | `agenticx/studio/automation_scheduler.py` 函数 `resolve_scheduler_mode`；`agenticx/studio/server.py` 启动段 | automation_scheduler.py 47 至 65；server.py 1994 至 2020 |
| Desktop 侧在配置为 `server` 时不启动 Electron 调度器，避免双触发；其余情况启动 Electron 调度器并立即 tick 一次，之后每 30 秒 tick | `desktop/electron/main.ts` 函数 `isServerAutomationScheduler` 与启动段；类 `AutomationScheduler.start` | 1492 至 1495、15012 至 15015、1336 至 1355 |
| tick 先过 leader 门：非 leader 直接返回空；首次 tick 把遗留的 `runningSince` 标记为中断；同分钟第二次 tick 经内存锁存直接返回；到期任务写 `lastRunAt` 与 `runningSince` 后异步执行并保存 | `agenticx/studio/automation_scheduler.py` 方法 `ServerAutomationScheduler.tick`，参数 `now` 可注入假时钟 | 164 至 205 |
| 执行走 HTTP 面：先以 `avatar_id=automation:<task_id>` 建会话并持久化 `sessionId`，再可选取任务工作区挂载，最后以 `mode="interactive"` 发送 prompt 并排空 SSE；SSE 出现 `done` 为成功，出现 `error` 取其文本为失败，超时默认 30 分钟 | 同上，方法 `_run_task_http`、`_drain_chat`、函数 `_resolve_chat_timeout_ms` | 242 至 330、383 至 390 |
| Desktop 执行面等价：`runAutomationTaskHttp` 建或复用自动化专属会话、校验会话与任务绑定、发送用户轮次，失败时对会话失效做一次重建重试；`executeTask` 结束后以 `trigger="schedule"` 记录结果并发出进度事件 | `desktop/electron/main.ts` 函数 `runAutomationTaskHttp`；类 `AutomationScheduler` 方法 `executeTask` | 1193 至 1328、1426 至 1488 |
| 无人值守判定：会话的当前 `avatar_id` 以 `automation:` 开头即为自动化会话；每轮 `turn_is_unattended` 取请求 `unattended_run` 或自动化会话为真，并传给确认门工厂与澄清门工厂 | `agenticx/studio/server.py` 变量 `is_automation_session`、`turn_is_unattended` | 3980、4111 |
| 无人值守确认门两条分支：停车开启时用 `ParkedApprovalConfirmGate` 包裹底层门，有界等待人工决定；停车关闭时直接用 `RiskAwareAutoConfirmGate(unattended=True)`；停车默认开启（缺省配置为 True），等待上限被钳制在 60 至 7200 秒 | `agenticx/studio/server.py` 函数 `_resolve_confirm_gate`；`agenticx/runtime/parked_approvals.py` 函数 `approval_parking_enabled`、`approval_timeout_seconds` | server.py 2302 至 2322；parked_approvals.py 140 至 185 |
| `RiskAwareAutoConfirmGate` 在无人值守时立即拒绝受保护操作并把决定记为 `blocked_unattended`，不创建可挂起的 future；低风险请求直接放行且清空 `last_request` | `agenticx/runtime/confirm.py` 类 `RiskAwareAutoConfirmGate` 方法 `request_confirm` | 322 至 361 |
| 澄清在无人值守不阻塞：`AutoSuspendClarifyGate.request_clarification` 立即返回 `{"__suspended__": True}`，由上层把问题落成待办后收尾 | `agenticx/runtime/clarify.py` 类 `AutoSuspendClarifyGate` | 134 至 156 |
| 拒绝原因可读：`blocked_unattended` 对应「无人值守运行不批准受保护操作」；停车超时对应「无人值守等待审批超时（X 分钟）」 | `agenticx/runtime/confirm.py` 函数 `confirm_denial_note` | 104 至 129 |
| 自动化会话禁止递归建任务：`schedule_task`、`list_scheduled_tasks`、`cancel_scheduled_task`、`delegate_to_avatar` 等工具从自动化会话的有效工具集中剔除 | `agenticx/studio/server.py` 自动化会话工具过滤段 | 5046 至 5055 |
| 失败记录与自动暂停：连续失败达 3 次自动暂停并写 `autoPausedReason` 为「连续失败 N 次，已自动暂停」；命中需处理标记时首次失败即暂停，原因前缀为「需要你处理：」；手动触发失败不计数也不暂停；成功清零计数并清除错误 | `agenticx/runtime/automation_run_health.py` 常量 `AUTO_PAUSE_FAILURE_THRESHOLD`、`NEEDS_USER_ACTION_MARKERS`；函数 `apply_run_outcome` | 24 至 44、70 至 107 |
| 需处理标记表只有六条，含「无人值守运行不批准受保护操作」「企业登录已失效」「invalid_api_key」「incorrect api key」「http 401」「http 403」；「无人值守等待审批超时」被故意排除，单次超时不立即暂停 | 同上，`NEEDS_USER_ACTION_MARKERS` 与文件头注释 | 8 至 36 |
| 启动中断与恢复：遗留 `runningSince` 在启动 tick 时记为 `interrupted` 并写固定中文提示，不增加失败计数、不改启用状态；用户重新启用任务时清除 `autoPausedReason`、`autoPausedAt` 并清零连续失败 | 同上，函数 `mark_interrupted_on_startup`、`apply_user_enable_toggle` | 110 至 130、133 至 151 |
| 服务端把每次运行结果经 `apply_run_outcome` 以 `trigger="schedule"` 落盘，错误文本截断到 500 字符，并清掉 `runningSince` 与已消失的 `lastRunError` | `agenticx/studio/automation_scheduler.py` 方法 `_record_run_result` | 360 至 380 |
| 已有单测只钉了判定层与纯函数层：`_should_run` 三型正反例、同分钟不重发、非 leader 不发、leader 选举接管、运行健康夹具参数化；tick 测试把 `_execute_task` 替换成记录函数，没有走真实 `_run_task_http` 与 SSE 排空，也没有断言无人值守门与落盘的暂停字段 | `tests/test_ha_scheduler_leader.py`；`tests/test_automation_run_health.py` 与夹具 | test_ha_scheduler_leader.py 65 至 170、211 至 255；test_automation_run_health.py 58 至 96 |
| `tests/runtime/test_meta_schedule_task.py` 名为 schedule_task，实际测的是进程内一次性 `TaskScheduler`，不是持久化定时任务；`agenticx/runtime/task_scheduler.py` 也是进程内立即执行的一次性任务模型，文件头自述 cron 是 future，未接持久化存储，本条不把它算定时证据 | `tests/runtime/test_meta_schedule_task.py`；`agenticx/runtime/task_scheduler.py` 文件头与类 `TaskScheduler` | test_meta_schedule_task.py 12 至 58；task_scheduler.py 1 至 10、43 至 90 |
| 标准 cron 只存在于数据套件：`cron_matches` 解析五段表达式，仅供 `DataJobScheduler` 使用；自动化面没有 cron 型。本条按复核口径不引入它，只钉未知型不触发的现状 | `agenticx/data_suite/jobs/scheduler.py` 函数 `cron_matches` | 25 至 55 |
| 已知时区坑：分钟键用本地时间分量，`lastRunAt` 存 UTC ISO，前缀去重只在 UTC 时区可靠；同一进程内还有分钟锁存兜底。本条只钉 UTC 语义下的同分钟不重发，非 UTC 行为列为开放决定，不在本条修 | `agenticx/studio/automation_scheduler.py` 文件头说明 | 9 至 14 |
| ED-089 联验缺口：定时任务已有运行健康与暂停标记，但向消息或邮箱渠道投递运行反馈的闭环未接线，依赖 ED-086 消息通道；TC-10 把 015 与 089 列为同一联验组 | `../wave0/05.md` ED-089 行；`../wave0/07.md` TC-10 行 | 05.md 22；07.md 38 |

结论：三频触发、无人值守门控、失败暂停恢复在代码层都已存在。本条只新增一条离线合成测试把三件事串起来钉死，生产代码保持不动。Desktop 的 Electron tick、真实时钟到期、真实模型轮次与渠道投递留给目标机 captured 与 ED-089 联验，本条测试不能代替它们。

## 3. In scope / Out of scope

### In scope

- 在 01-runtime 仓库根新增 `tests/ed015_periodic_tasks.check.py`。它隔离存储目录到临时路径，用假 leader 与假 `now` 驱动真实 `ServerAutomationScheduler.tick`，用 `httpx.MockTransport` 替换调度器的 `_http_client` 缝隙，验证建会话请求形状、SSE 成功与失败收尾、落盘健康字段（见 5.1）。
- 钉死三组到期：每日任务在假时刻命中时触发；间隔任务只在整点边界触发；单次任务在目标日期触发且次日同刻不再触发。同分钟重复 tick 不重发，未知型（含 `cron` 型）不触发。
- 钉死无人值守门：低风险放行、受保护立即拒绝且拒绝说明为固定文案、澄清立即返回挂起哨兵；自动化建会话请求带 `automation:<task_id>` 前缀的 `avatar_id`。
- 钉死失败可见与恢复：SSE 错误文本落为 `lastRunError`，连续三次失败自动暂停，命中需处理标记首次失败即暂停，重新启用清除暂停标记，遗留 `runningSince` 在首次 tick 记为 `interrupted` 且不增加失败计数。
- 交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`sheet` 保持 `yellow`，`target_capture` 保持 `blocked`（见第 4 节）。

### Out of scope

- 新的调度器、标准 cron 表达式、新的 `frequency` 类型、时区修复。`_should_run`、`tick`、`AutoSuspendClarifyGate`、`apply_run_outcome` 的现有行为都不改；未知型不触发只钉现状。
- Desktop Electron 侧 `AutomationScheduler.tick` 与 `runAutomationTaskHttp` 的运行证据。它们与服务端是分支对齐的移植，但 Python 离线测试测不到 TypeScript；Electron 实火留给目标机 captured，归 03-desktop 的后续验证。
- 经工具面 `schedule_task` 建任务的分发路径。建任务前置需要带爬虫 MCP 的真实会话，无会话或无合适策略都会被预检拦下；本条以 `save_automation_tasks` 落盘与 meta_tools 组装的同一 `frequency` 字面量钉存储到触发的链路，工具分发路径只做源码核对。
- 真实等待、真实时钟、真实模型调用、真实网络、真实目标机。调度器的 30 秒 tick 间隔、30 分钟聊天超时都不在本条等待；假时钟只驱动到期判定。
- 停车审批的等待与恢复全链路（ED-006 与 ED-011）。服务端在停车开启时会用 `ParkedApprovalConfirmGate` 有界等待，它是进程内状态；本条只钉停车关闭分支的 `RiskAwareAutoConfirmGate(unattended=True)` 立即拒绝语义。
- 向消息或邮箱渠道投递告警（ED-089 与 ED-086）。本条只钉任务记录内的可见字段，不接渠道。
- 非 UTC 时区的去重行为修复、大任务量下的 tick 性能、leader 选举本身。这些已有各自的单测或属于开放决定，本条不重复测。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。目标机真实到期触发与 ED-089 渠道联验仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-015`。`plan` 为 `2026-12-16-ed-015-periodic-tasks`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「周期、间隔、单次定时任务与无人值守执行」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 8 通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`，也不得把 `sheet` 写成已划掉。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有四条：

1. 表内验收要的是运行态留痕：真实时钟到达时刻后任务自动执行，并能在无人值守时完成。本条用假时钟与内存传输复现同一 tick 与同一 HTTP 面，没有目标机上的真实到期与真实模型轮次。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. 默认模式是 electron 而非 server：一台没有 HA 的目标机上实际触发方是 Electron 的 `AutomationScheduler`，本条测的是其 Python 移植；移植一致不等于 Electron 已实火。
4. 复核要求与 ED-089 联验，而渠道投递闭环未接线，失败告警的渠道侧仍缺。

本条沿用的既有字符串，不新造同义名：

- 会话前缀：`automation:`；测试会话名形如 `ed015-<task_id>-sess`
- 成功状态：`success`；失败状态：`error`；中断状态：`interrupted`
- 三连失败暂停理由：`连续失败 3 次，已自动暂停`
- 需处理暂停理由：`需要你处理：任务里有需要批准的操作`
- 受保护拒绝理由：`无人值守运行不批准受保护操作`
- 中断提示全文：`上次运行在完成前中断（应用退出或进程崩溃），其中的外部操作可能已部分执行。请先查看那次会话，再决定是否重跑。`
- 澄清哨兵：`__suspended__`
- 测试标记：`ED015-DAILY-PROMPT`、`ED015-FAIL`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 01-runtime 仓库根新建 `tests/ed015_periodic_tasks.check.py`。文件名不是 `test_*.py`，默认套件不会收它；显式路径加 `--import-mode=importlib` 才收集。07-integration 不新增这个测试文件。文件头模块说明写明三条钉死，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。已有单测分别钉了 `_should_run` 判定、tick 的到期列表与纯函数健康转换，但没有一条用例把假时钟 tick、真实 `_run_task_http` 请求形状、SSE 收尾、无人值守门与落盘健康字段串在一起。
- 改之后：写入下面这个文件。期望值全部是独立字面量。存储隔离沿用 `tests/test_ha_scheduler_leader.py` 的既有做法：把存储工厂的会话根与配置目录改到 `tmp_path`，删掉 `AGX_STORAGE_BACKEND`，调用 `reset_storage_backend_for_testing()`。假时钟用方法参数 `tick(now=...)` 注入，2026-08-05 是星期三。执行协程靠短轮询等待落盘状态，不等待调度器的 30 秒 tick，也不等 30 分钟超时。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/studio/automation_scheduler.py`、`agenticx/runtime/automation_run_health.py`、`agenticx/runtime/confirm.py`、`agenticx/runtime/clarify.py`、`agenticx/runtime/meta_tools.py` 或 `desktop/electron/main.ts`。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-015: daily/interval/once firing, unattended gates, failure pause.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.runtime._automation_tasks_io import (
    load_automation_tasks,
    save_automation_tasks,
)
from agenticx.runtime.automation_run_health import apply_user_enable_toggle
from agenticx.runtime.clarify import AutoSuspendClarifyGate
from agenticx.runtime.confirm import RiskAwareAutoConfirmGate, confirm_denial_note
from agenticx.studio.automation_scheduler import ServerAutomationScheduler

NOW = datetime(2026, 8, 5, 9, 30, 0)  # Wednesday
INTERVAL_NOW = datetime(2026, 8, 5, 10, 0, 0)
NEXT_DAY = datetime(2026, 8, 6, 9, 30, 0)
DONE_LINES = b'data: {"type":"done","data":{}}\n\n'
INTERRUPTED_TEXT = (
    "上次运行在完成前中断（应用退出或进程崩溃），其中的外部操作可能已部分执行。"
    "请先查看那次会话，再决定是否重跑。"
)


class _AlwaysLeader:
    async def am_i_leader(self) -> bool:
        return True

    async def start(self) -> None:
        return None

    async def stop(self) -> None:
        return None


def _isolate_storage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agenticx.studio.storage import factory as storage_factory

    monkeypatch.setattr(
        storage_factory,
        "_default_sessions_root",
        lambda: tmp_path / "sessions",
    )
    monkeypatch.setattr(
        storage_factory,
        "_default_config_dir",
        lambda: tmp_path / "cfg",
    )
    monkeypatch.delenv("AGX_STORAGE_BACKEND", raising=False)
    storage_factory.reset_storage_backend_for_testing()


def _task(
    task_id: str,
    *,
    frequency: dict[str, Any],
    prompt: str = "ED015-DAILY-PROMPT",
    **extra: Any,
) -> dict[str, Any]:
    task: dict[str, Any] = {
        "id": task_id,
        "name": task_id,
        "enabled": True,
        "frequency": frequency,
        "prompt": prompt,
    }
    task.update(extra)
    return task


def _scheduler(
    monkeypatch: pytest.MonkeyPatch,
    records: list[dict[str, Any]],
    chat_lines: bytes,
) -> ServerAutomationScheduler:
    def handler(request: httpx.Request) -> httpx.Response:
        body: Any = {}
        if request.content:
            body = json.loads(request.content.decode("utf-8"))
        records.append(
            {
                "method": request.method,
                "path": request.url.path,
                "body": body,
            }
        )
        if request.url.path == "/api/sessions":
            avatar_id = str(body.get("avatar_id") or "")
            suffix = avatar_id.split(":", 1)[-1]
            return httpx.Response(
                200, json={"session_id": f"ed015-{suffix}-sess"}
            )
        if request.url.path == "/api/chat":
            return httpx.Response(
                200,
                content=chat_lines,
                headers={"content-type": "text/event-stream"},
            )
        return httpx.Response(200, json={})

    scheduler = ServerAutomationScheduler(
        _AlwaysLeader(),  # type: ignore[arg-type]
        base_url="http://ed015.test",
        tick_interval=999,
    )
    monkeypatch.setattr(
        scheduler,
        "_http_client",
        lambda: httpx.AsyncClient(
            base_url="http://ed015.test",
            transport=httpx.MockTransport(handler),
        ),
    )
    return scheduler


async def _wait_status(task_id: str, want: str) -> dict[str, Any]:
    for _ in range(200):
        stored = {t["id"]: t for t in load_automation_tasks()}
        current = stored.get(task_id) or {}
        if current.get("lastRunStatus") == want:
            return current
        await asyncio.sleep(0.01)
    raise AssertionError(f"task {task_id} never reached status {want}")


def _chat_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [r for r in records if r["path"] == "/api/chat"]


async def test_daily_fires_and_records_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-daily",
                frequency={"type": "daily", "time": "09:30", "days": [3]},
            ),
            _task(
                "ed015-disabled",
                enabled=False,
                frequency={"type": "daily", "time": "09:30", "days": [3]},
            ),
            _task(
                "ed015-wrong-time",
                frequency={"type": "daily", "time": "10:00", "days": [3]},
            ),
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == ["ed015-daily"]
    assert await scheduler.tick(now=NOW) == []

    stored = await _wait_status("ed015-daily", "success")
    assert stored["consecutiveFailures"] == 0
    assert "lastRunError" not in stored
    assert "runningSince" not in stored
    assert stored["sessionId"] == "ed015-ed015-daily-sess"

    sessions = [r for r in records if r["path"] == "/api/sessions"]
    assert len(sessions) == 1
    assert sessions[0]["body"]["avatar_id"] == "automation:ed015-daily"
    chats = _chat_records(records)
    assert len(chats) == 1
    assert chats[0]["body"] == {
        "session_id": "ed015-ed015-daily-sess",
        "user_input": "ED015-DAILY-PROMPT",
        "mode": "interactive",
    }


async def test_interval_fires_only_on_hour_boundary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-interval",
                frequency={"type": "interval", "hours": 2, "days": [3]},
            ),
            _task(
                "ed015-interval-odd",
                frequency={"type": "interval", "hours": 3, "days": [3]},
            ),
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=INTERVAL_NOW) == ["ed015-interval"]
    stored = await _wait_status("ed015-interval", "success")
    assert stored["lastRunStatus"] == "success"
    untouched = {t["id"]: t for t in load_automation_tasks()}[
        "ed015-interval-odd"
    ]
    assert untouched.get("lastRunStatus") is None


async def test_once_fires_once_and_not_next_day(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-once",
                frequency={
                    "type": "once",
                    "date": "2026-08-05",
                    "time": "09:30",
                },
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == ["ed015-once"]
    await _wait_status("ed015-once", "success")
    assert await scheduler.tick(now=NEXT_DAY) == []
    assert len(_chat_records(records)) == 1


async def test_cron_type_never_fires(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-cron",
                frequency={"type": "cron", "expr": "* * * * *"},
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == []
    await asyncio.sleep(0.05)
    assert records == []


async def test_unattended_gate_blocks_protected_and_suspends_clarify() -> None:
    gate = RiskAwareAutoConfirmGate(unattended=True)
    assert await gate.request_confirm("q", {"risk": "low"}) is True
    assert gate.last_request is None

    decision = await gate.request_confirm(
        "q",
        {"risk": "high", "tool": "ed015_tool", "request_id": "ed015-req-1"},
    )
    assert decision is False
    assert (gate.last_request or {})["decision"] == "blocked_unattended"
    assert confirm_denial_note(gate, "ed015-req-1") == (
        "无人值守运行不批准受保护操作"
    )

    gate2 = AutoSuspendClarifyGate()
    assert await gate2.request_clarification("ED015?") == {
        "__suspended__": True
    }


async def test_third_failure_auto_pauses(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-fail",
                frequency={"type": "daily", "time": "09:30", "days": [3]},
                consecutiveFailures=2,
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(
        monkeypatch,
        records,
        b'data: {"type":"error","data":{"text":"ED015-FAIL"}}\n\n',
    )

    assert await scheduler.tick(now=NOW) == ["ed015-fail"]
    stored = await _wait_status("ed015-fail", "error")
    assert stored["lastRunError"] == "ED015-FAIL"
    assert stored["consecutiveFailures"] == 3
    assert stored["enabled"] is False
    assert stored["autoPausedReason"] == "连续失败 3 次，已自动暂停"
    assert stored["autoPausedAt"]


async def test_needs_user_action_pauses_and_reenable_recovers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-needs",
                frequency={"type": "daily", "time": "09:30", "days": [3]},
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(
        monkeypatch,
        records,
        'data: {"type":"error","data":{"text":"无人值守运行不批准受保护操作"}}\n\n'.encode(),
    )

    assert await scheduler.tick(now=NOW) == ["ed015-needs"]
    stored = await _wait_status("ed015-needs", "error")
    assert stored["consecutiveFailures"] == 1
    assert stored["enabled"] is False
    assert stored["autoPausedReason"] == "需要你处理：任务里有需要批准的操作"

    recovered = apply_user_enable_toggle(
        stored, {**stored, "enabled": True}
    )
    assert recovered["enabled"] is True
    assert recovered["consecutiveFailures"] == 0
    assert "autoPausedReason" not in recovered
    assert "autoPausedAt" not in recovered


async def test_leftover_running_since_marked_interrupted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-stuck",
                frequency={"type": "daily", "time": "23:59", "days": [3]},
                runningSince="2026-08-05T09:00:00.000Z",
                consecutiveFailures=1,
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == []
    stored = {t["id"]: t for t in load_automation_tasks()}["ed015-stuck"]
    assert stored["lastRunStatus"] == "interrupted"
    assert stored["lastRunError"] == INTERRUPTED_TEXT
    assert stored["consecutiveFailures"] == 1
    assert stored["enabled"] is True
    assert "runningSince" not in stored
```

实施注意点，写进测试文件头或实现时遵守：`tick(now=...)` 只用假时钟做到期判定，`lastRunAt` 仍由真实时钟写 UTC 时间戳，任何断言都不得比对它的字面值；同分钟不重发靠实例内存锁存，第二条断言必须在同一调度器实例上调用；`_task` 的 `enabled=False` 经 `**extra` 传入时注意它会覆盖默认的 `enabled=True`，实现时按上面的字面代码写，不要另行改写任务构造器。

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/studio/automation_scheduler.py` 的 `_should_run` 与 `tick`，不修改 `agenticx/runtime/automation_run_health.py` 的 `apply_run_outcome`，不修改 `agenticx/runtime/confirm.py` 与 `agenticx/runtime/clarify.py` 的门实现，不修改 `desktop/electron/main.ts` 的 `AutomationScheduler`。
- 改之前：三频判定、无人值守门、失败暂停与中断标记均已实现且各有判定层单测，只是没有一处离线用例把它们串起来。
- 改之后：仍是这样。本条不增加参数、不新增频率类型、不改默认模式、不把停车默认改成关闭。

## 6. FR / NFR / AC

- **FR-1**：WHEN 存储中有一条 `enabled=true`、星期三 09:30 命中的每日任务和一条单次任务，THEN 以 `now=2026-08-05 09:30` 调用 tick 时返回包含其 id 的列表，同一分钟再次 tick 返回空；WHEN 一条 `hours=2` 的间隔任务在 `now=2026-08-05 10:00` 被 tick，THEN 它被触发而 `hours=3` 的同日任务不被触发；WHEN 单次任务在次日 09:30 再次 tick，THEN 不再触发。
  - AC-1.1：`tests/ed015_periodic_tasks.check.py::test_daily_fires_and_records_success` 用假时钟与假传输断言 tick 返回值 `["ed015-daily"]`、同分钟第二次返回 `[]`、落盘 `lastRunStatus` 为 `success`。
  - AC-1.2：`tests/ed015_periodic_tasks.check.py::test_interval_fires_only_on_hour_boundary` 断言 10:00 时只触发 `hours=2` 任务，未触发任务无 `lastRunStatus`。
  - AC-1.3：`tests/ed015_periodic_tasks.check.py::test_once_fires_once_and_not_next_day` 断言目标日期触发成功、次日同刻 tick 返回 `[]` 且 chat 请求总数保持 1。
- **FR-2**：WHEN 任务频率是标准 cron 型 `{"type": "cron", "expr": "* * * * *"}`，THEN tick 不触发它且不发出任何 HTTP 请求。这是复核「不强加标准 cron」的现状钉死，不是新功能要求。
  - AC-2.1：`tests/ed015_periodic_tasks.check.py::test_cron_type_never_fires` 断言 tick 返回 `[]` 且记录列表为空。
- **FR-3**：WHEN 无人值守确认门收到低风险请求，THEN 立即放行且 `last_request` 为 `None`；WHEN 请求的风险为 `high` 且带 `request_id=ed015-req-1`，THEN 立即拒绝、决定为 `blocked_unattended`、拒绝说明为「无人值守运行不批准受保护操作」；WHEN 澄清门收到问题，THEN 立即返回 `{"__suspended__": True}`；WHEN 调度器执行建会话，THEN 请求体 `avatar_id` 为 `automation:<task_id>`，chat 请求体为会话 id、prompt 与 `mode="interactive"`。
  - AC-3.1：`tests/ed015_periodic_tasks.check.py::test_unattended_gate_blocks_protected_and_suspends_clarify` 断言上述三条门控结果的字面值。
  - AC-3.2：`tests/ed015_periodic_tasks.check.py::test_daily_fires_and_records_success` 断言 `/api/sessions` 与 `/api/chat` 的请求体字面值，以及落盘的 `sessionId`。
- **FR-4**：WHEN SSE 返回错误文本 `ED015-FAIL` 且任务原有 `consecutiveFailures=2`，THEN 落盘状态为 `error`、错误文本原样保存、计数变为 3、任务被停用、暂停理由为「连续失败 3 次，已自动暂停」且有暂停时间。
  - AC-4.1：`tests/ed015_periodic_tasks.check.py::test_third_failure_auto_pauses` 断言上述落盘字段的字面值。
- **FR-5**：WHEN SSE 错误文本命中「无人值守运行不批准受保护操作」，THEN 首次失败即停用任务、暂停理由为「需要你处理：任务里有需要批准的操作」、计数为 1；WHEN 对该暂停记录调用 `apply_user_enable_toggle` 并把 `enabled` 置为 True，THEN 暂停理由与暂停时间被清除、计数清零；WHEN 存储中有一条未到期的任务带遗留 `runningSince` 且计数为 1，THEN 首次 tick 后它被记为 `interrupted` 并写固定中断提示，计数与启用状态不变、`runningSince` 被清除。
  - AC-5.1：`tests/ed015_periodic_tasks.check.py::test_needs_user_action_pauses_and_reenable_recovers` 断言暂停与恢复后的字段字面值。
  - AC-5.2：`tests/ed015_periodic_tasks.check.py::test_leftover_running_since_marked_interrupted` 断言中断标记后的字段字面值。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启动真实服务、不调用真实模型、不等待 30 秒 tick 间隔或 30 分钟超时；假时钟只经 `tick(now=...)` 注入，假传输只经实例 `_http_client` 缝隙注入。
  - AC-NFR1.1：在 01-runtime 根目录执行 `rg -n "pytest.skip|xfail|socket|AGX_SERVE_PORT|create_studio_app" tests/ed015_periodic_tasks.check.py`，退出码为 1。完成判定命令的输出含 `8 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 01-runtime。生产模块、Desktop 调度器、既有调度测试保持不动。
  - AC-NFR2.1：在 01-runtime 执行 `git diff --name-only` 与 `git status --short`，产品改动只有 `tests/ed015_periodic_tasks.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 01-runtime 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest。不需要网络、模型凭据、Docker、Electron 或目标机。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/ed015_periodic_tasks.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket|AGX_SERVE_PORT|create_studio_app" tests/ed015_periodic_tasks.check.py
python3.12 -m pytest tests/test_ha_scheduler_leader.py tests/test_automation_run_health.py tests/runtime/test_task_scheduler.py -q --no-cov -p no:cacheprovider --import-mode=importlib
```

第一条期望退出码 0，输出含 `8 passed`，不含 `skipped`。第二条期望退出码 1。第三条是既有调度与健康套件的回归期望，退出码 0；它只作回归参照，不替代第一条。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed015_periodic_tasks.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 01-runtime 仓库根目录执行。退出码为 0、输出为 8 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「周期、间隔、单次定时任务与无人值守执行」可以划掉。收集到的用例不是 8 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 01-runtime 的 `tests/ed015_periodic_tasks.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 01-runtime，路径相对该仓库根：

```text
tests/ed015_periodic_tasks.check.py
```

- 不得碰的文件或函数：`agenticx/studio/automation_scheduler.py` 的 `_should_run`、`tick`、`_run_task_http`、`_drain_chat`、`_record_run_result`、`resolve_scheduler_mode`；`agenticx/runtime/automation_run_health.py` 的 `apply_run_outcome`、`mark_interrupted_on_startup`、`apply_user_enable_toggle`、`NEEDS_USER_ACTION_MARKERS`；`agenticx/runtime/confirm.py` 的 `RiskAwareAutoConfirmGate`、`ParkedApprovalConfirmGate`、`confirm_denial_note`；`agenticx/runtime/clarify.py` 的 `AutoSuspendClarifyGate`；`agenticx/runtime/parked_approvals.py`；`agenticx/runtime/meta_tools.py` 的 `schedule_task` 分支与 `_automation_task_mcp_preflight`；`agenticx/runtime/_automation_tasks_io.py`；`agenticx/data_suite/jobs/scheduler.py` 的 `cron_matches`；`desktop/electron/main.ts` 的 `AutomationScheduler`、`runAutomationTaskHttp`、`isServerAutomationScheduler`；`tests/test_ha_scheduler_leader.py`；`tests/test_automation_run_health.py`；`tests/runtime/test_meta_schedule_task.py`；`tests/runtime/test_task_scheduler.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 开放决定（实施前需人确认，不在本条内拍板）

- 目标机真实到期协议未定：目标机上用 electron 模式还是 server 模式实火、由谁在真实时钟到达到期时刻后留痕，都不在本条里定。
- 无人值守停车配置未定：目标环境 `unattended.approval_parking` 是否开启决定受保护操作是立即拒绝还是有界等待后拒绝；本条只钉停车关闭分支，停车分支归 ED-006 与 ED-011。
- 单次任务触发后仍保持 `enabled=true`：现状靠日期不命中防重发，是否改为触发后自动停用是产品决定；本条只钉次日不重发，不断言启用位应变。
- 非 UTC 时区去重未定：本地分钟键与 UTC `lastRunAt` 前缀只在 UTC 可靠这一现状，是接受为已知限制还是另开修复计划，需人确认；本条不修。
- ED-089 联验时机未定：失败告警进消息或邮箱渠道依赖 ED-086 通道何时接线；TC-10 的联验在本条离线切片之外。
- `Suggested-Impl-Model` 待用户指定：本条为单文件合成测试，实施模型由用户定，不在起草时编造。
