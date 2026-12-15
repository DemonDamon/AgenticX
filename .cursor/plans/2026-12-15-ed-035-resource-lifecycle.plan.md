# ED-035 任务资源限额与空闲回收

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `c1467a7cb2e35e57b1bf6319b1d6421ea334a0d3`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

资源限额与空闲回收按三层分别核实而不是混为一谈：配置契约真实存在、执行链真实消费、可观测释放真实发生；已真实消费的限额先离线回归，尚无消费点的空闲回收在语义与落点确认前不冒充已实现，正常完成回收也绝不改名当作空闲回收。

三层口径冻结如下，实施与验收时不得互换：

- **配置层**：字段与取值域真实存在并能拒绝非法值（环境空闲秒数范围、沙箱模板资源字段校验、宿主任务上限缺省）。配置存在不等于被执行链使用。
- **实际执行层**：某一级限额在真实任务路径上改变了行为（拒绝新任务、到硬上限杀停并记失败终态、把资源参数写入后端启动配置）。已核实的消费点只有：托管宿主的并发任务数上限与硬运行时上限、Docker/微沙箱/远端后端的 CPU 与内存启动参数、subprocess 后端的执行超时。磁盘、最大进程数与空闲超时字段在当前代码中没有消费点（第 2 节有据）。
- **可观测释放层**：任务终态后进程已退出且被等待（退出码非空）、日志缓冲已关闭、日志文件存在；subprocess 后端的临时工作目录在实例停止时删除、Docker 容器的自动删除设置生效。这些是「正常完成/取消/超时」的释放证据，不得改名为「空闲到期回收」；空闲回收必须额外证明触发原因是空闲到期而不是任务自然结束（第 5.4 节的待确认设计）。

串行依赖：ED-031（任务链与终态观察）→ ED-032（环境绑定记录）→ ED-033（拒绝形态）→ 本计划。ED-036 的就绪时延统计不作为本计划前置（复核口径明示）。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-035 列入 W2 的 WT02 清单 `034–049、103`）。Wave 0 复核口径（`../wave0/02-review.md:7`，优先于 `../wave0/02.md` 原表）：除回收还要验证资源限额；ED-036 单列就绪时延统计，不作为 035 开工前置。原表口径（`../wave0/02.md:8`）要求空闲到期后的实例、进程与工作资源释放及再开会话可重建，但当时只有配置与手册、无回收断言；本计划在新基线下重新核实后确认：空闲字段的消费点仍然不存在，故空闲回收本体列为待确认架构项（第 5.4 节），可先行的离线部分只限已真实消费的限额与配置校验。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 环境空闲秒数只有配置契约、没有任何执行消费：字段范围 60–86400、缺省 3600 定义在云端环境配置类中；在托管宿主与企业运行时的全部代码中检索该字段名，仅命中协议定义、内置默认环境的一处字面量（企业侧控制面缺省值）与手册一行说明，任务与会话执行链无一处读取 | `agenticx/managed/protocol.py` 类 `CloudEnvironmentConfig`；`enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 的缺省环境配置；`docs/managed-agent/manual.md` 的环境配置表 | protocol.py:465-470；control_plane.py:442-445；manual.md:287 |
| 沙箱模板的资源与闲置字段只有部分被校验：`cpu`、`memory_mb`、`timeout_seconds` 有正值校验，`disk_mb`、`idle_timeout_seconds`、进程数等其余字段无校验规则进入校验函数的错误清单 | `agenticx/sandbox/template.py` 类 `SandboxTemplate` 字段区与方法 `validate` | 44-60、205-235 |
| CPU 与内存参数只在三类后端被写入启动配置：Docker 后端把内存上限与 Nano CPU 数写入容器配置（SDK 路径）或 `--memory`/`--cpus` 命令行参数（CLI 路径），容器名与自动删除设置同处生成；微沙箱与远端后端把内存与 CPU 写入各自启动请求 | `agenticx/sandbox/backends/docker.py` 类 `DockerSandbox` 方法 `_start_with_sdk`、`_start_with_cli` 及自动删除字段；`agenticx/sandbox/backends/microsandbox.py` 方法 `start`；`agenticx/sandbox/backends/remote.py` 方法 `_create_remote_sandbox` | docker.py:72、83、106-109、163-184、215-216、224；microsandbox.py:205-206；remote.py:100-104 |
| subprocess 后端不消费 CPU、内存、磁盘与闲置字段：启动只建临时目录并写入环境（仅注入本实例标识），执行只消费超时（显式超时优先、其次模板超时）；其进程报表里的内存值来自系统进程统计而非限额执行 | `agenticx/sandbox/backends/subprocess.py` 类 `SubprocessSandbox` 方法 `start`、`execute`、`stop` | 89-112、123-145、173-179 |
| 托管宿主的任务级限额是真实消费且已配置化：宿主配置项 `tasks_enabled`、`task_foreground_seconds`（缺省 60）、`task_max_runtime_seconds`（缺省 3600）、`max_running_tasks`（缺省 8）；硬上限由字段换算函数钳制到 1–86400 秒 | `agenticx/managed/host/config.py` 类 `HostConfig`；`agenticx/managed/host/tasks.py` 函数 `_hard_timeout` | config.py:90、102-106；tasks.py:374-386 |
| 并发上限的拒绝形态在执行点上：新任务登记前若运行中任务数已达上限，直接返回错误文本并不启动进程、不建任务记录；运行中任务的硬超时到期则由监视任务发出终止信号并以失败终态收口；既有单测已在任务管理器层覆盖两者（上限为 1 时第二次拒绝、硬上限 0.6 秒时超时失败终态、显式短超时直接杀停） | `agenticx/managed/host/tasks.py` 类 `SessionTaskManager` 方法 `run_bash`（登记前查上限在转后台分支）、方法 `_watch`；`tests/managed/test_session_tasks.py` 测试 `test_running_task_limit`、`test_background_task_timeout_fails`、`test_explicit_short_timeout_kills` | tasks.py:545-577、610-620、706-720；test_session_tasks.py:248-294 |
| 运行中任务的既有保护只有「会话不提前空闲」一层：回合续跑登记使会话在后台任务未终态时保持运行（既有真实会话测试断言闲置事件晚于任务完成）；显式关闭或中断时才统一取消全部运行任务并记 `session_closed`/`interrupted` 类错误；没有任何以空闲时长触发回收的检查点 | `agenticx/managed/host/continuation.py` 类 `TurnContinuation` 的待办登记面；`agenticx/managed/host/tasks.py` 方法 `close`、`cancel_all`；`tests/managed/test_session_tasks.py` 测试 `test_session_stays_running_until_task_done` | continuation.py:31-67；tasks.py:847-860；test_session_tasks.py:443-498 |
| 终态后的登记保留现状：任务正常终态只关闭日志缓冲并置位完成事件，任务登记与进程对象登记仍保留在内存字典中供列表/查询折叠读取，仅未完成登记的回滚路径会弹出登记——因此「进程已释放」与「登记已释放」是两回事，不得混称 | `agenticx/managed/host/tasks.py` 类 `SessionTaskManager` 方法 `_emit`（关缓冲与终态登记）、方法 `_drop_unarmed`（唯一弹出登记处）、方法 `_load_folded` | 801-848、689-704、860-879 |
| 正常完成路径上的可观测释放已有前置证据（不得改名复用为空闲回收证据）：上下文管理器退出即停止实例，subprocess 临时目录随停止删除，Docker 容器在自动删除开启时随停止删除；ED-031/032 已在真实会话上断言进程退出码、日志文件与准备捕获 | `agenticx/sandbox/base.py` 类 `SandboxBase` 方法 `__aexit__`；`agenticx/sandbox/backends/subprocess.py` 方法 `stop`；`agenticx/sandbox/backends/docker.py` 方法 `stop` 与自动删除字段；`2026-12-15-ed-031-task-sandbox.plan.md` 第 6 节 | base.py:259-264；subprocess.py:123-145；docker.py:83、250-300 |
| 企业运行时同样没有会话空闲回收消费点：检索该侧代码中与空闲有关的查询只命中会话状态语义（闲置、需确认）与一条缺省环境字面量，无按空闲时长扫描、驱逐或回收会话的任务 | `enterprise/apps/agent-runtime/ma_agent_runtime/` 的会话状态、事件存储与控制面文件（空闲检索范围） | 见检索范围（无消费点命中） |
| 专项测试只以显式完整路径运行：默认收集模式为 `test_*.py`，本文件与前三棒同口径命名 `*.check.py`；解释器须满足 `requires-python >=3.10` | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15 |

## 3. In scope / Out of scope

### In scope

- 新增专项测试文件 `tests/managed/ed035_resource_lifecycle.check.py`，只含离线可先行的三组正常业务核对（全部在临时根内运行，不访问网络、不启动真实容器、不制造资源耗尽）：
  1. 配置契约校验：环境空闲秒数下界/上界/缺省值，以及模板资源字段的校验错误清单（只测已校验字段；未校验字段的现状作为产品缺口记录，不在测试里替产品补规则）。
  2. 宿主任务限额的会话级真实消费：并发上限拒绝与硬运行时上限杀停终态（短时 `sleep` 任务，量级与既有单测相同）。
  3. Docker 后端资源参数映射：以假 SDK 客户端记录启动配置，只断言内存上限、CPU 数、自动删除与镜像字段的写入，不启动真实容器。
- 每组通过后经终端reporter输出结构化记录（前缀与字段见第 6 节 FR-2/FR-3/FR-4），字段只含标识、类别、阈值与计数类事实，不含命令输出、参数原文或任何环境变量值。
- 空闲回收本体先落**待确认决策表**（第 5.4 节 D1–D6）与现状证据（无消费点检索结果），不写回收实现、不写回收行为测试；决策确认后另行修订本计划再实施（见 FR-5）。

### 待确认决策（未确认前对应部分 blocked，不得在实施中自行拍板）

- D1 消费点落位：空闲回收的检查者放在托管宿主的会话执行器/任务管理器、独立回收任务，还是企业运行时？落点决定时钟来源、会话可见性与重启语义。
- D2 空闲计时口径：从何时起算（会话进入闲置终态、最后一次事件、最后一次任务终态），什么活动会重置计时，多会话互不影响的实现依据。
- D3 时长下界与可控时钟：环境字段下界为 60 秒，离线测试如何以可控时钟注入推进时间而不缩短生产下界；生产触发精度（扫描间隔）与到期语义（到期即回收还是惰性检查）。
- D4 运行中保护：存在运行中后台任务或待处理续跑时禁止回收（本计划推荐：推迟回收并在终态后重新计时，绝不以空闲为由杀停运行中任务）；显式关闭仍走既有统一取消路径。是否允许「空闲且无运行任务才回收」以外的任何变体，须确认。
- D5 释放深度：回收须达到哪一层可观测释放——进程退出、日志缓冲关闭、临时目录/容器删除、内存登记弹出、会话执行者资源释放，逐层确认；现状终态保留登记的做法是否接受为回收后仍保留的查询面，须明确。
- D6 重启与记录语义：回收后同一会话标识能否复活、还是必须新建会话；回收是否产生新事件类型（名称与载荷须另行冻结，本计划不预造名字）、回收后任务列表接口的可见性。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-031、ED-032、ED-033 的产品层专项文件任一不存在或显式路径复跑未通过时记 blocked。
- 门禁一（产品链前置）：复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done` 与 `test_running_task_limit`；任一失败记 blocked。
- 门禁二（限额消费点变更）：若并发上限、硬上限制、Docker 参数写入任一锚点已移动或被移除导致离线核对无法在真实路径上取证，记 blocked；待补证位置是对应执行点（`tasks.py` 的 `run_bash`/`_watch`、`docker.py` 的 `_start_with_sdk`），禁止以配置快照冒充消费。
- 门禁三（空闲语义未确认）：D1–D6 任一项未确认时，空闲回收部分记 blocked；只允许实施第 5.1–5.3 节离线部分。禁止以正常完成、显式关闭或超时杀停的证据冒充空闲回收，禁止在本棒内新造回收事件或时钟接口。
- 门禁四（真实环境依赖）：操作系统命令沙箱不存在、或 Docker 假客户端注入路径变更时记 blocked；不得以启动真实容器、真实负载或占用真实资源的方式替代离线核对。
- 门禁五（断言不符）：任一离线断言不成立时记 failed，停工回报；禁止修改产品代码、模板缺省值或配置取值域来让断言变绿。

### Out of scope

- 不做真实负载、不制造资源耗尽、不压测、不以大内存/大磁盘任务验证上限触发；限额核对只用计数与短超时两类无害构造。
- 不做联网、登录、外部环境验证；不删除任何真实数据与目录（临时根内由夹具生成的目录除外）；不写代码改动产品逻辑（本计划仅规划测试，空闲回收实现须待确认后另立修订）。
- 不验证就绪时延统计（ED-036）、完整配额治理（企业侧租户级配额展示等相邻条目）、出网策略（ED-033 已覆盖面）、任务取消与中断唤醒语义（既有测试已覆盖、仅引用其保护结论）。
- 不改任何缺省限额数值（空闲 3600、模板缺省、宿主并发 8 与硬上限 3600）的产品取值；测试仅在测试进程内注入小阈值。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测（离线假客户端只用于参数映射这一层，其结论上限在 FR-4 写明）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02/C-03 提供限额与回收的原始事实。本计划不改变任何冻结字段、状态名、错误码或配置取值域。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节显式路径命令是局部回归命令；整项记 `passed` 须交付环境含空闲回收在内的全量证据（FR-6），只凭离线限额组通过不得记整项通过（空闲本体未确认时记 `blocked`，`reason` 写明已验层级与待确认编号）。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：限额拒绝与超时终态的会话/任务标识是联验候选原始事实；空闲回收若产生新事件类型，须先在本计划外冻结其名称与载荷再谈记录格式，本计划不预造字段。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：空闲回收与后端限额的整项证据以实际交付环境为准；离线假客户端映射与校验结论不得冒充交付环境能力。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：环境空闲字段 `idle_ttl_seconds`；模板字段 `cpu`、`memory_mb`、`disk_mb`、`timeout_seconds`、`idle_timeout_seconds`、`startup_timeout_seconds`；宿主配置字段 `task_foreground_seconds`、`task_max_runtime_seconds`、`max_running_tasks`；错误类别文本 `too many background tasks`、错误类型 `timeout`；终态 `succeeded`、`failed`、`cancelled`；Docker 后端参数名 `mem_limit`、`nano_cpus`、`auto_remove`。

## 5. 改动清单

### 5.1 配置契约离线校验（无执行）

- 位置：新增专项文件 `tests/managed/ed035_resource_lifecycle.check.py` 的纯函数用例组，不建应用、不起进程。
- 改之前：文件不存在；取值域只散见协议字段约束与模板校验函数，无集中回归。
- 改之后：两组断言——其一，云端环境配置的空闲秒数在 59 与 86401 时构造失败、在 60 与 86400 与缺省（3600）时构造成功且字段值精确；其二，模板校验对 `cpu=0`、`memory_mb=0`、`timeout_seconds=0` 分别返回含既有英文错误串的错误清单、对全缺省合法模板返回空清单。为什么这样写：先把「配置层真实存在」锁死，后续执行层结论才不会把配置缺省误当生效证据；未被校验的字段只记录现状，不断言其应被拒绝。

```python
def test_environment_idle_ttl_bounds():
    base = {"type": "cloud", "sandbox_backend": "subprocess"}
    assert CloudEnvironmentConfig(**base).idle_ttl_seconds == 3600
    assert CloudEnvironmentConfig(**{**base, "idle_ttl_seconds": 60}).idle_ttl_seconds == 60
    assert CloudEnvironmentConfig(**{**base, "idle_ttl_seconds": 86400}).idle_ttl_seconds == 86400
    for bad in (59, 86401):
        with pytest.raises(ValidationError):
            CloudEnvironmentConfig(**{**base, "idle_ttl_seconds": bad})


def test_sandbox_template_resource_validation():
    assert SandboxTemplate(name="ok").validate() == []
    assert "CPU must be positive" in SandboxTemplate(name="x", cpu=0).validate()
    assert "Memory must be positive" in SandboxTemplate(name="x", memory_mb=0).validate()
    assert "Timeout must be positive" in SandboxTemplate(name="x", timeout_seconds=0).validate()
```

### 5.2 宿主任务限额的会话级真实消费

- 位置：同一专项文件的真实会话用例，与 ED-031/032 同形驱动（`create_ma_app` + 脚本模型 + 显式路径），配置在测试进程内注入：`config.max_running_tasks = 1` 与 `config.task_max_runtime_seconds = 0.6`。
- 改之前：上限与硬超时只有任务管理器单测层的先例，没有真实会话内两项任务的限额拒绝/杀停记录。
- 改之后：两个用例——并发上限用例先后发两项短 `sleep` 后台任务，第一项登记成功、第二项在登记前被拒（工具结果含上限拒绝措辞、无第二项任务事件），第一项终态成功；硬上限用例发一项长于上限的短睡任务，终态为失败且错误类型为 `timeout`、实际进程退出码非零。两用例全部断言通过后各输出一条记录（前缀 `ED035_LIMIT_RECORD`，字段见 FR-2 与 FR-3）。

```python
async def test_concurrent_task_limit_refuses_second_task(tmp_path, monkeypatch, request):
    # max_running_tasks=1: second background call is refused before registering.
    factory = PerSessionScriptFactory([
        ScriptStep("", [tool_call("bash_exec", {"command": "sleep 2", "run_in_background": True}, "c1")]),
        ScriptStep("", [tool_call("bash_exec", {"command": "sleep 2", "run_in_background": True}, "c2")]),
        ScriptStep("done"),
    ])
    session_id, events, obs = await _drive_with_limits(
        tmp_path, factory, max_running_tasks=1
    )
    created = [r for r in events if r["type"] == "session.task_created"]
    assert len(created) == 1
    assert any("too many background tasks (max 1)" in t
               for t in _tool_result_texts(events))
    assert obs["completed"][created[0]["task_id"]]["state"] == "succeeded"
    _emit_limit_record(request, session_id=session_id, surface="max_running_tasks",
                       limit=1, task_created_count=1, refused_count=1)


async def test_hard_runtime_cap_kills_and_fails_terminal(tmp_path, monkeypatch, request):
    # task_max_runtime_seconds=0.6: overlong task ends failed/timeout.
    factory = PerSessionScriptFactory([
        ScriptStep("", [tool_call("bash_exec", {"command": "sleep 5", "run_in_background": True}, "c1")]),
        ScriptStep("done"),
    ])
    session_id, events, obs = await _drive_with_limits(
        tmp_path, factory, task_max_runtime_seconds=0.6
    )
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(completed) == 1
    assert completed[0]["state"] == "failed"
    assert completed[0]["error"]["type"] == "timeout"
    assert obs["returncode_by_task"][completed[0]["task_id"]] not in (None, 0)
    _emit_limit_record(request, session_id=session_id, surface="task_max_runtime",
                       limit=0.6, task_created_count=1, refused_count=0)
```

### 5.3 Docker 后端资源参数映射（离线假客户端）

- 位置：同一专项文件的组件用例，通过替换后端模块的 SDK 客户端工厂为记录型假对象，直接驱动其 SDK 启动路径的参数组装段，不启动真实容器。
- 改之前：CPU/内存写入只存在于代码阅读结论，无回归断言；真实 Docker 环境不在离线范围。
- 改之后：构造模板 `cpu=2.0`、`memory_mb=4096` 的 Docker 沙箱对象，注入记录型假客户端后调用其 SDK 启动方法，断言被记录的启动配置含内存上限字面量、Nano CPU 数、自动删除设置与镜像字段；并断言容器名带本实例标识前缀。为什么这样写：映射是否真实写入启动配置是离线可证的执行层事实；容器真实启动与限额强制效果留待交付环境整项（FR-6），二者不得混记。

```python
async def test_docker_backend_maps_template_resource_limits(monkeypatch):
    recorded: dict[str, Any] = {}

    class _FakeContainers:
        def run(self, **kwargs: Any):
            recorded.update(kwargs)
            return SimpleNamespace(id="ed035fake0000")

    class _FakeDocker:
        @staticmethod
        def from_env():
            return SimpleNamespace(containers=_FakeContainers())

    backend_module = importlib.import_module("agenticx.sandbox.backends.docker")
    monkeypatch.setattr(backend_module, "docker", _FakeDocker)
    template = SandboxTemplate(name="ed035-limit", cpu=2.0, memory_mb=4096)
    sandbox = backend_module.DockerSandbox(template=template, image="python:3.11-slim")

    await sandbox._start_with_sdk()

    assert recorded["mem_limit"] == "4096m"
    assert recorded["nano_cpus"] == 2_000_000_000
    assert recorded["auto_remove"] is True
    assert recorded["image"] == "python:3.11-slim"
    assert recorded["name"].endswith(sandbox.sandbox_id)
```

### 5.4 空闲回收：现状与待确认设计（本轮不写行为测试）

- 现状（已核实）：环境空闲字段与模板空闲字段均无执行消费点；会话与任务执行链中没有按空闲时长扫描或回收的检查点；既存的「回收」只有三类已命名路径（自然完成停实例、显式关闭取消任务、超时杀停），均不以空闲为触发条件。
- 待确认设计（D1–D6，见第 3 节）：消费点落位、计时口径、可控时钟注入点、运行中保护、释放深度、重启与记录语义。确认后的预期离线形态是：以注入的单调时钟推进到到期点，断言保护条件、释放三层 observables 与回收后新任务可再启动——但在确认记录落入本计划修订节之前，禁止按此形态写测试或实现。
- 验收现场独立：交付环境的空闲验证须用该环境实际配置的短空闲值（不改产品下界时以可控时钟或经确认的测试口径执行），由验收人独立复跑并留记录（FR-6）；离线结论不替代现场结论。

## 6. FR / NFR / AC

- **FR-1（配置层，离线）**：配置契约的取值域真实存在，WHEN 以越界与边界值构造云端环境配置、并以零值构造模板资源字段，THEN 空闲秒数在 59 与 86401 时被拒绝、在 60 与 86400 以及缺省时精确成立，模板校验对三个已校验字段的零值分别给出既有错误串、对合法模板返回空清单。
  - AC-1.1：专项文件 `tests/managed/ed035_resource_lifecycle.check.py` 中的测试函数 `test_environment_idle_ttl_bounds` 与 `test_sandbox_template_resource_validation`，构造数据如第 5.1 节伪代码，断言点为构造成功/失败边界与错误清单内容；运行命令 `python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py::test_environment_idle_ttl_bounds tests/managed/ed035_resource_lifecycle.check.py::test_sandbox_template_resource_validation -q` 退出码为 0。
- **FR-2（执行层，离线会话级）**：并发任务数上限真实消费，WHEN 会话配置上限为 1 且同一真实会话内先后发出两项后台任务，THEN 第一项登记并成功终态，第二项在登记前被业务错误拒绝（错误文本含上限字面量）、不产生第二项任务事件，全部断言通过后输出一条限额记录。
  - AC-2.1：测试函数 `test_concurrent_task_limit_refuses_second_task`，断言点为创建事件恰一项、第二项工具结果上限拒绝子串、第一项终态成功、输出中 `ED035_LIMIT_RECORD` 一行且 `surface="max_running_tasks"`、三项计数为上限值与拒绝次数；运行命令 `python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py::test_concurrent_task_limit_refuses_second_task -q` 退出码为 0。
- **FR-3（执行层，离线会话级）**：硬运行时上限真实消费，WHEN 会话硬上限配置为 0.6 秒且一项后台任务运行时长超过上限，THEN 该任务以失败终态收口、错误类型为 `timeout`、实际进程退出码非零非空，全部断言通过后输出一条限额记录。
  - AC-3.1：测试函数 `test_hard_runtime_cap_kills_and_fails_terminal`，断言点为完成事件恰一项且状态/错误类型如上、实际进程退出码、输出中 `ED035_LIMIT_RECORD` 一行且 `surface="task_max_runtime"`；运行命令 `python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py::test_hard_runtime_cap_kills_and_fails_terminal -q` 退出码为 0。
- **FR-4（执行层映射，离线假客户端）**：Docker 后端把模板资源字段真实写入启动配置，WHEN 以 CPU 2.0、内存 4096 MB 的模板构造 Docker 沙箱并经假客户端驱动其启动参数组装，THEN 记录到的启动配置含内存上限字面量、Nano CPU 数、自动删除真值与镜像字段、容器名以该实例标识结尾；本条只证明映射层，不证明真实容器内限额强制效果。
  - AC-4.1：测试函数 `test_docker_backend_maps_template_resource_limits`，断言点为假客户端记录的四项启动配置与容器名后缀，构造数据为第 5.3 节模板与假客户端；运行命令 `python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py::test_docker_backend_maps_template_resource_limits -q` 退出码为 0。
- **FR-5（空闲回收，待确认前 blocked）**：空闲回收在语义与落点确认前不得宣称实现，WHEN 验收核对空闲秒数字段的执行消费，THEN 只能得出第 2 节的现状结论（无消费点、三类既有回收路径均非空闲触发），且 D1–D6 决策表在本计划中逐项有明确结论之前，空闲行为测试不予编写、整项空闲结论记 `blocked`。
  - AC-5.1：运行 `rg -n "idle_ttl_seconds|idle_timeout_seconds" agenticx/managed/host agenticx/sandbox/backends` 应只命中配置定义与缺省字面量、无任何回收检查点命中（实施时以当前锚点复核并把命中清单留证）；同时验收人核对第 3 节 D1–D6 是否已全部记录结论，任一未决即维持 blocked。两项核对均不通过测试代码冒充行为证据。
- **FR-6（整项签收，实际交付环境）**：整项完成必须在实际交付环境复核限额与空闲回收全量，WHEN 在交付环境以同一产品路径运行并发上限、硬上限两组会话级用例并按第 5.4 节确认口径执行空闲到期场景，THEN 限额两组留有与本机同构的记录、空闲组留有到期触发（非自然完成）的回收记录与回收后新任务成功启动的记录，运行中任务在到期点未被误杀；缺任一组证据时整项记 `blocked`。
  - AC-6.1：在实际交付环境以与本机相同的显式完整路径运行 `python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q`（命令字符串以交付环境实际为准并写入 C-01 的 `command`），退出码为 0 且无跳过；逐组核对限额记录行、空闲触发原因记录与重启任务终态。离线可控时钟结论不得替代交付环境的空闲现场证据。
- **NFR-1**：离线部分不得制造真实负载或耗尽资源，不得访问网络或真实环境，不得删除任何真实数据；缺真实沙箱、缺串行前置或缺环境必须非零并记 blocked，不得以跳过、只凭配置记录或正常完成证据冒充空闲回收。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed035_resource_lifecycle.check.py` 应退出码 1（无命中）；以系统 `python3`（3.9）运行第 7.1 节局部命令的同形命令 `python3 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q` 应退出码非 0；串行前置以 ED-031、ED-032、ED-033 三份产品层显式命令复跑留证（见第 7 节），任一失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径复跑 ED-031、ED-032、ED-033 三份产品层专项文件；任一不存在或失败按门禁零停工。
- 解释器满足 `requires-python >=3.10`；依赖与同目录既有托管测试相同（`pytest`、`pytest-asyncio`、`httpx`），经 ASGI 直连应用；Docker 映射组只用假客户端，不需 Docker 守护进程。
- 操作系统命令沙箱须存在（会话级用例的任务确实经其启动）；本文件全部用例只在临时根内运行，短睡任务为无害构造，不写真实用户目录，不访问网络。
- 显式路径口径与前三棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q
python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q
python3.12 -m pytest tests/managed/test_session_tasks.py::test_session_stays_running_until_task_done tests/managed/test_session_tasks.py::test_running_task_limit -q
```

五条依次为串行前置三棒、本计划离线局部回归、门禁一的开工前提；只有第四条计入本计划局部判定，空闲回收本体在 D1–D6 确认前不进入任何命令的通过口径，整项签收按 FR-6 在交付环境复跑第四条并核对全量记录。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q`
  退出码为 0 且无跳过时，仅记离线部分（配置契约、两组会话级限额、Docker 映射）局部通过；空闲回收结论仍为 `blocked`（FR-5 未确认前）。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。
- 整项签收：须在实际交付环境以同一显式完整路径、同一产品路径复跑上条命令（含确认后空闲组）且全量记录齐全对应时，方记整项完成；缺空闲现场证据、缺任一限额组记录或触发原因不可核实时记 `blocked`。禁止以正常完成、显式取消或超时杀停的记录改名充当空闲回收证据。

## 8. 回滚方式

本计划不改生产代码与任何缺省数值，回滚即删除新增专项文件 `tests/managed/ed035_resource_lifecycle.check.py`；空闲回收在决策确认前没有实现代码需要回退。触发任一门禁时停工回报，不修改产品代码、配置取值域或既有单测来绕过。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed035_resource_lifecycle.check.py
```

- 不得碰的文件或函数：`agenticx/managed/protocol.py` 的 `CloudEnvironmentConfig`；`agenticx/managed/host/config.py` 的 `HostConfig` 缺省字段；`agenticx/managed/host/tasks.py` 全部（含上限登记、监视杀停与取消路径）；`agenticx/managed/host/actor.py` 与 `continuation.py` 的空闲/续跑语义；`agenticx/sandbox/template.py` 的字段缺省与 `validate`；`agenticx/sandbox/backends/docker.py`、`microsandbox.py`、`remote.py`、`subprocess.py` 全部；`agenticx/runtime/command_sandbox.py` 全部；`enterprise/apps/agent-runtime/` 全部；ED-031、ED-032、ED-033 的专项测试文件；`tests/managed/test_session_tasks.py`、`tests/managed/conftest.py`；主规划与前三棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
