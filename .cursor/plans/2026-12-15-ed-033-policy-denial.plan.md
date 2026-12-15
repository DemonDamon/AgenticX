# ed-033-policy-denial

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

已显式配置的策略拒绝正常业务任务时，该任务不被执行、没有任务登记与进程产生，拒绝原因以业务可见的工具错误返回给会话；同一任务在未配置这些策略时正常执行，全局默认行为不变。

串行依赖（不得跳步）：**ED-031 → ED-032 → 本计划**。ED-031 先验证真实会话的任务链、逐任务实例与终态记录；ED-032 再验证环境绑定记录与已配置出网名单的生效值。本计划只在前两棒的局部回归已通过、且其记录格式（创建顺序关联、结构化记录行）可复用时立项策略拒绝核对；任一前置未满足记 blocked，不另造任务链或判定面。

本计划中「已配置策略」与「拒绝」冻结如下，实施时不得另行解释：

- **已配置策略 A（工具级企业拒绝）**：测试内显式注入 `EnterpriseAgentPolicy(denied=("bash_exec",))`，经测试配置的策略参数进入会话的权限引擎；引擎对 `bash_exec` 调用先于清单允许判定给出企业拒绝（`agenticx/managed/permissions.py:79-110`）。
- **已配置策略 B（环境出网与沙箱异常）**：测试内云端环境的 `egress_allow_domains` 非空，使该会话的命令网络值成为 `deny`（ED-032 已证的生效链）；在此配置下命令沙箱计划不可用属于异常情形，产品应在不启动进程的前提下拒绝并返回错误（`agenticx/cli/agent_tools.py:6236-6240`）。
- **拒绝的验收形态**：四项同时成立——会话事件流中不存在该次调用的 `session.task_created`；任务管理器没有为该次调用登记任何进程对象；任务列表接口返回零项；工具结果文本含对应拒绝类别的业务错误子串（A 为企业策略拒绝措辞，B 为沙箱不可用措辞）。不以进程退出码、日志文件或内容比对充当拒绝证据，因为被拒任务根本不产生这些产物。
- **未配置对照**：默认环境（出网名单为空）且无企业拒绝时，同一正常命令照常进入后台任务并以成功终态收口；名单为空的放行是产品既有语义（`agenticx/managed/egress_policy.py:40-41`），本计划只守护它，不更改它。

## 2. 根因与证据

对应主规划差距 **G-02**（策略判定待实证；主规划第 8 节队列为 W1b「031 后 032、033」）。Wave 0 复核口径（`../wave0/02-review.md:6`、`13`，优先于 `../wave0/02.md` 原表）：ED-033 原文是「超出策略默认拒绝，异常情况拒绝执行」；未配置名单不等于已超出策略，不据此修改全局默认或判定不满足。调度上先核对 031/032 的任务、实例与策略标识，再核对 033 的策略判定。本计划严格按此口径：只测已显式配置的策略与异常拒绝，并以未配置对照守护默认语义。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 权限引擎判定顺序：自定义工具直接放行；其余先查企业拒绝（命中即拒绝、来源记 `enterprise`、理由为 `denied by enterprise policy "..."`），再查平台工具豁免、清单未列拒绝、企业询问与清单询问；企业拒绝先于清单允许 | `agenticx/managed/permissions.py` 类 `PermissionEngine` 方法 `evaluate` | 56-130（企业拒绝在 95-100） |
| 企业策略的拒绝模式用大小写不敏感的 fnmatch 对工具与参数主体匹配，`denied=("bash_exec",)` 精确命中内置工具名 `bash_exec`；测试配置可通过参数注入企业策略 | `agenticx/runtime/enterprise_agent_policy.py` 类 `EnterpriseAgentPolicy` 字段 `denied`、函数 `enterprise_denied_subject` 与主体匹配；`tests/managed/conftest.py` 函数 `make_config` 的策略参数及其装配 | enterprise_agent_policy.py:28-30、117、128-136；conftest.py:93-98、138 |
| 拒绝的运行时形态：权限钩子在判定为拒绝时返回阻断结果并附业务错误文本 `ERROR: {理由}`；该工具调用不会进入实际工具执行（含后台任务替换入口的 `run_bash`），故不产生任务登记与进程 | `agenticx/managed/permissions.py` 类 `ManagedPermissionHook` 方法 `_apply_decision`；`agenticx/managed/host/tasks.py` 类 `SessionTaskManager` 方法 `install`（`bash_exec` 替换仅在未被钩子阻断时被调用） | permissions.py:307-313；tasks.py:502-513 |
| 后台任务入口对准备阶段错误的业务返回：`run_bash` 调用 `_bash_exec_prepare` 后，若返回值为错误字符串则原样返回该字符串，不启动子进程、不建任务；正常启动才以 `asyncio.create_subprocess_exec` 建进程并在转入后台时登记任务 | `agenticx/managed/host/tasks.py` 类 `SessionTaskManager` 方法 `run_bash` | 545-577 |
| 已配置网络拒绝下的两处既有拒绝文案：命令网络为 `deny` 且权限为全量放行时直接拒绝；命令网络为 `deny` 且命令沙箱不可用时拒绝并提示该环境要求操作系统沙箱——本计划只用第二处（异常拒绝面），第一处仅作相邻事实记录、不立项 | `agenticx/cli/agent_tools.py` 函数 `_apply_command_sandbox`（函数内导入 `build_command_sandbox_plan` 与 `CommandSandboxUnavailable`）、函数 `_bash_exec_prepare` | 6177-6260（全量放行拒绝在 6196-6198、不可用拒绝在 6236-6240、计划调用在 6223、函数内导入在 6188-6192）、6262-6428 |
| 出网名单为空的既有语义就是放行：策略检查在名单为空时直接返回无拒绝，且命令网络值此时为 `inherit`；名单非空且强制执行时命令网络值为 `deny`。该语义受本计划对照用例守护，不得改动 | `agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `check`、`command_network` | 34-52、85-88 |
| 名单到命令网络值的装配链（ED-032 已证，本计划只复用其自定义环境构造）：环境配置被回合策略读取后写入执行束会话的命令网络属性，宿主以强制执行模式安装凭据扩展 | `agenticx/managed/credential_extension.py` 函数 `_allow_domains`、方法 `before_turn`；`agenticx/managed/host/app.py` 的 `install_credential_broker(..., egress_enforce=True)`；`agenticx/managed/host/actor.py` 方法 `_before_turn` | credential_extension.py:85-135、165-170；app.py:140-144；actor.py:506-526 |
| 沙箱不可用时不执行、步骤判失败的既有先例：替换计划构建为抛出不可用异常后，验证步骤以不可用错误失败且目标文件未被写出——证明以既有替换手法触发该异常面是仓库认可的测试构造，不需要真实损坏宿主沙箱 | `tests/test_verify_run_sandbox.py` 测试 `test_missing_sandbox_backend_fails_the_step_without_running` 及其替换写法 | 114-130（替换在 120-123） |
| 企业拒绝先于清单允许的既有单测先例，以及平台工具在企业拒绝下同样被拒的先例；自定义工具被企业拒绝忽略是引擎明示的例外（本计划的内置 `bash_exec` 不属于该例外） | `tests/managed/test_permissions.py` 测试 `test_enterprise_deny_beats_manifest_allow`、`test_custom_tool_ignores_enterprise_deny`、`test_platform_tool_allowed_unless_enterprise_denied` | 90、124、139 起 |
| 与 ED-031/032 的串行地基：真实会话建任务、创建顺序关联准备捕获与任务、终态观察、四类记录输出，均已在 ED-031 计划与 ED-032 计划中冻结；本计划拒绝用例观察的是同一条链在执行前被阻断的另一端，不新增入口 | `2026-12-15-ed-031-task-sandbox.plan.md` 第 5.1 节骨架；`2026-12-15-ed-032-task-environment.plan.md` 第 1、5 节（串行依赖与自定义环境构造） | ED-031 计划 102-302；ED-032 计划对应章节 |
| 专项文件只以显式完整路径运行：默认收集模式为 `test_*.py`，本文件命名 `*.check.py`，无操作系统命令沙箱的日常整树套件不被拖累；解释器须满足 `requires-python >=3.10` | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed033_policy_denial.check.py`，只含拒绝与对照三类正常业务用例：企业拒绝、网络拒绝配置下的沙箱不可用异常、未配置对照。每类用例都断言「零任务记录、零进程登记、业务错误子串、会话正常收口」四项中的适用项，且拒绝用例在全部断言通过后输出一条结构化拒绝记录。
- 拒绝记录输出：前缀 `ED033_DENIAL_RECORD`，字段固定为 `session_id`、`surface`（`enterprise_policy` 或 `command_sandbox_unavailable`）、`subject`（被拒工具名或沙箱面标识）、`decision`（固定 `deny`）、`task_created_count`、`proc_count`、`listed_task_count`；只输出计数与类别标识，不输出命令内容、工具参数、原始消息或任何凭据。
- 异常触发只用既有先例的替换手法：把命令沙箱计划构建函数替换为抛出既有不可用异常的测试替身（先例 `tests/test_verify_run_sandbox.py:120-123`），替换仅存在于测试进程内，命令本身从不执行。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-031 与 ED-032 的产品层专项文件在本实施树不存在、或任一显式路径复跑未通过时记 blocked；待补证位置为各前置计划的实施交付，禁止在本计划内自制任务链或判定面绕行。
- 门禁一（产品链前置）：复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done` 与 `test_interrupt_cancels_tasks_and_no_wake`；任一失败或收集错误记 blocked。
- 门禁二（拒绝形态不可观察）：若工具结果中取不到业务错误子串、或任务登记与进程登记无法在运行中管理者处核对为零（路径先例：`app.state.ma.service._actors[("dev", session_id)]` 的 `executor.tasks._procs`），记 blocked；待补证位置是权限钩子的阻断结果向工具结果传播的转换处与任务管理器的登记面，禁止虚构新事件字段绕行。
- 门禁三（异常触发面变更）：若 `_apply_command_sandbox` 的计划构建入口已变更（函数内导入位置或不可用异常类型变化）导致既有替换手法失效，记 blocked；待补证位置为 `agenticx/cli/agent_tools.py` 的 `_apply_command_sandbox`，禁止改走真实损坏宿主沙箱的触发方式。
- 门禁四（无真实沙箱环境的对照不成立）：未配置对照用例的准备捕获后端为空或为 `none` 时记 blocked（对照组必须证明同一任务在真实命令沙箱下正常执行）；补齐操作系统命令沙箱后只以显式完整路径复跑本专项文件。
- 门禁五（断言不符）：拒绝形态、零登记、错误子串或对照成功任一断言不成立时记 failed，停工回报；禁止修改 `agenticx/managed/`、`agenticx/cli/`、`agenticx/runtime/` 或 `agenticx/sandbox/` 任何文件来让断言变绿，尤其禁止修改全局默认来迁就用例。

### Out of scope

- 不做漏洞发现、攻防、绕过类探测：不尝试任何绕过拒绝的命令写法、不构造恶意参数、不验证拒绝的可绕性、不用真实外部访问验证出网效果。
- 不变更全局默认：不改云端环境配置缺省值、不改空名单放行语义、不改清单询问/允许的缺省判定、不新增默认拒绝开关；未配置对照正是为守护这些既有行为而设。
- 不延展至管理员下发与版本生命周期（ED-103）、出网域名级选择性放行实现（ED-037 候选口径）、资源限额（ED-035）、浏览器/检索/MCP 等其他工具面（ED-038–041 的出网行为各有其条目，本计划只覆盖会话后台任务的 `bash_exec` 面）。
- 不新增产品接口、不给任务或事件载荷增加字段；拒绝记录是测试侧对既有事件与登记的关联输出。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值（与上条同指）、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测（拒绝与异常触发中除模型与计划构建替身外均走产品代码；命令从未在被拒路径执行，这正是被测行为）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划；不提交（按授权逐次进行）。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02/C-03 提供拒绝与对照的原始事实。本计划不改变任何冻结字段、状态名、文件名或错误码阈值，不新增接口，不变更任何缺省值。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节显式路径命令是局部回归命令；整项记 `passed` 须交付环境以同一路径同一产品链复跑退出 0、无跳过、且两个拒绝面与未配置对照的记录齐全（FR-5），该命令字符串写入 `command`。前置未满足、无真实沙箱对照或交付证据缺失记 `blocked`；断言不符记 `failed`。拒绝用例里「无任务」是被测的期望行为，记录中的零计数是证据字段，不是失败信号，不得误记入 `reason` 之外另造状态。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：被拒调用没有任务标识与终态，这正是需要上层联验区分「被策略拒绝、从未成为任务」与「任务失败」的地方；本计划只提供该区分的运行态事实，不在 `task.json` 中为被拒调用虚构任务条目。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：拒绝面 B 依赖已配置出网名单的云端环境与操作系统命令沙箱的真实存在性；整项签收记录 C-03 时须以交付环境的运行时与能力（含命令沙箱后端名）为准。测试内构造的云端环境与计划构建替身只属于局部回归，绝不冒充交付环境证据（对应门禁三、四）。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：工具名 `bash_exec`；判定值 `deny`；事件类型 `session.task_created`、`session.task_completed`、`agent.tool_result`；拒绝类别子串（业务错误文本中的）`denied by enterprise policy` 与 `command sandbox unavailable`；异常类型 `CommandSandboxUnavailable`；命令网络值 `deny`、`inherit`；环境配置字段 `egress_allow_domains`；命令沙箱后端名 `macos-sandbox-exec`、`linux-bubblewrap`、`none`。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed033_policy_denial.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与 ED-031、ED-032 专项文件同级，自动适用该目录 `conftest.py` 的两个自动夹具（`tests/managed/conftest.py:40-50`）。文件名后缀 `.check.py`，只以第 7 节显式完整路径运行。文件头为模块 docstring 加顶层导入；配置构造沿用既有套路：`make_config(tmp_path, manifest=..., policy=...)` 后置位 `tasks_enabled=True`、`task_foreground_seconds=0.3`，异常用例另注入 ED-032 同款测试云端环境。
- 改之前：文件不存在；既有证据只有引擎层单测（判定值正确）与验证步骤层的一处不可用先例，没有真实会话后台任务在拒绝路径上的零登记、零进程与业务错误文本的运行态证据，也没有未配置对照守护默认语义。
- 改之后：文件包含配置构造、会话驱动（参数化企业策略、环境配置与计划构建替身）、共享拒绝核对、三个用例（企业拒绝、异常拒绝、未配置对照）。代码意图如下（实施时按此结构写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-033 configured-policy denial for managed background bash tasks."""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host import tasks as managed_tasks
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.protocol import EnvironmentRecord
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.runtime.command_sandbox import CommandSandboxUnavailable
from agenticx.runtime.enterprise_agent_policy import EnterpriseAgentPolicy
from tests.managed.conftest import make_config

BASH_COMMAND = "sleep 1; echo ed033-control"
DENIED_ENV_ID = "ed033-deny-env"


def _deny_network_environment() -> EnvironmentRecord:
    return EnvironmentRecord.model_validate(
        {
            "id": DENIED_ENV_ID,
            "tenant_id": "dev",
            "name": "ED-033 network-deny test environment",
            "type": "cloud",
            "config": {
                "type": "cloud",
                "sandbox_backend": "subprocess",
                "egress_allow_domains": ["allowed.example"],
                "idle_ttl_seconds": 120,
            },
            "status": "active",
        }
    )


def _app(tmp_path: Path, factory: Any, *, policy=None, environments=None):
    config = make_config(tmp_path, manifest=_manifest(), policy=policy)
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    if environments:
        config.environments = {**config.environments, **environments}
    return create_ma_app(config, llm_factory=factory)
```

会话驱动与 ED-031/032 同形（真实建会话、脚本发一次后台 `bash_exec`、等会话终态），可选开关：注入企业策略、指定创建环境标识、替换计划构建。关停前快照三项计数（任务登记数、任务列表项数、事件中任务创建数）与工具结果文本。共享拒绝核对与记录输出骨架如下：

```python
def _tool_result_texts(events: list[dict[str, Any]]) -> list[str]:
    texts = []
    for row in events:
        if row["type"] != "agent.tool_result":
            continue
        for block in row.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                texts.append(block["text"])
    return texts


def _verify_refusal(request, *, session_id, events, proc_count, listed_count,
                    surface, subject, expected_substring):
    texts = _tool_result_texts(events)
    assert any(expected_substring in text for text in texts), texts
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert created == [] and completed == []
    assert proc_count == 0
    assert listed_count == 0

    record = {
        "session_id": session_id,
        "surface": surface,
        "subject": subject,
        "decision": "deny",
        "task_created_count": 0,
        "proc_count": proc_count,
        "listed_task_count": listed_count,
    }
    assert all(v not in (None, "") for v in record.values())
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED033_DENIAL_RECORD " + json.dumps(record, sort_keys=True)
        )
```

三个用例的驱动与期望如下：

```python
def _unavailable_plan(*args: Any, **kwargs: Any):
    raise CommandSandboxUnavailable("ed033 test double: backend unavailable")


async def test_enterprise_denied_bash_task_refused_before_execution(
    tmp_path, monkeypatch, request
):
    # Configured enterprise deny for bash_exec: refused before any task exists.
    policy = EnterpriseAgentPolicy(denied=("bash_exec",))
    factory = PerSessionScriptFactory([... one background bash_exec, then "done" ...])
    session_id, events, proc_count, listed_count = await _drive_refusal(
        tmp_path, factory, policy=policy
    )
    _verify_refusal(
        request,
        session_id=session_id,
        events=events,
        proc_count=proc_count,
        listed_count=listed_count,
        surface="enterprise_policy",
        subject="bash_exec",
        expected_substring="denied by enterprise policy",
    )


async def test_sandbox_unavailable_under_configured_network_deny_refuses_execution(
    tmp_path, monkeypatch, request
):
    # Configured non-empty egress -> command_network == "deny" (ED-032 chain);
    # sandbox plan unavailable is the anomaly: refuse, never start the command.
    monkeypatch.setattr(
        "agenticx.runtime.command_sandbox.build_command_sandbox_plan",
        _unavailable_plan,
    )
    env = _deny_network_environment()
    factory = PerSessionScriptFactory([... one background bash_exec, then "done" ...])
    session_id, events, proc_count, listed_count = await _drive_refusal(
        tmp_path,
        factory,
        environments={DENIED_ENV_ID: env},
        environment_id=DENIED_ENV_ID,
    )
    _verify_refusal(
        request,
        session_id=session_id,
        events=events,
        proc_count=proc_count,
        listed_count=listed_count,
        surface="command_sandbox_unavailable",
        subject="bash_exec",
        expected_substring="command sandbox unavailable",
    )


async def test_unconfigured_policy_same_task_executes_normally(tmp_path, monkeypatch, request):
    # Control group: no enterprise deny, default environment (empty allow
    # list). The same normal command must execute and terminate normally.
    captured = _capture_prepares(monkeypatch)  # ED-031 same wrap-through
    factory = PerSessionScriptFactory([... one background bash_exec, then "done" ...])
    session_id, events, obs, command_network = await _drive_control(tmp_path, factory)
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created) == 1 and len(completed) == 1
    assert completed[0]["state"] == "succeeded"
    assert completed[0]["result"]["exit_code"] == 0
    assert command_network == "inherit"
    assert len(captured) == 1
    assert captured[0]["sandbox_backend"] not in ("", "none")
    assert Path(captured[0]["argv0"]).name in {"sandbox-exec", "bwrap"}
```

驱动辅助 `_drive_refusal` 与 `_drive_control` 与 ED-031 的 `_drive_two_tasks` 同形（真实 `create_ma_app`、HTTP 建会话、脚本模型、等会话终态、关停前快照进程登记与任务列表计数、工具结果文本来自事件流）；差异仅在配置注入与期望不同。为什么这样写：拒绝必须在任务产生之前观察，证据是三处零计数加业务错误子串，缺一不可——只有错误文本没有零登记，可能是拒绝后仍建了任务；只有零登记没有错误文本，可能是链路故障而非策略拒绝。对照组与拒绝组使用同一命令、同一驱动，保证差异只来自配置，默认语义不被顺手更改。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得自制会话或绕过产品入口；唯一允许的替换是计划构建函数的不可用替身与 ED-031 同款透传观察包装。
- 不得改动企业策略的缺省值、环境配置缺省值或空名单语义来使对照组迁就期望；对照组期望的就是当前产品行为（名单为空时命令网络为 `inherit` 且任务正常执行）。
- 观察进程登记与执行束会话属性必须在应用关停前完成并快照；拒绝记录只输出计数与类别标识，不输出命令内容、工具参数、原始消息或任何环境变量值。
- 文件名保持 `*.check.py` 且只显式路径运行；同一显式命令在交付环境复跑是整项签收的唯一产品层复跑方式（FR-5）。

## 6. FR / NFR / AC

- **FR-1（本机局部回归）**：已配置企业策略拒绝时任务不执行，WHEN 会话的企业策略显式拒绝 `bash_exec` 且脚本模型发出一次后台 `bash_exec` 调用，THEN 该调用不产生任务创建与完成事件、不在任务管理器登记进程、任务列表为空，工具结果文本含企业策略拒绝措辞（来源为企业策略、主体为该工具名），会话正常回到终态。
  - AC-1.1：专项文件 `tests/managed/ed033_policy_denial.check.py` 中的测试函数 `test_enterprise_denied_bash_task_refused_before_execution`，构造数据为注入 `EnterpriseAgentPolicy(denied=("bash_exec",))` 的真实会话与一次后台调用，断言点为工具结果子串 `denied by enterprise policy`、任务创建/完成事件均为零、运行中管理者的进程登记数为零、任务列表为零；运行命令 `python3.12 -m pytest tests/managed/ed033_policy_denial.check.py::test_enterprise_denied_bash_task_refused_before_execution -q` 退出码为 0。
- **FR-2（本机局部回归）**：已配置网络拒绝下沙箱不可用时异常拒绝执行，WHEN 会话环境出网名单非空（命令网络生效值为拒绝）且命令沙箱计划构建不可用，THEN 本次后台调用不启动进程、不产生任务登记与任务列表项，工具结果文本含沙箱不可用措辞，会话正常回到终态；被拒命令本身从未被执行。
  - AC-2.1：测试函数 `test_sandbox_unavailable_under_configured_network_deny_refuses_execution`，构造数据为测试内非空出网名单的云端环境加既有先例式计划构建替身（抛出 `CommandSandboxUnavailable`），断言点为工具结果子串 `command sandbox unavailable`、任务创建/完成事件均为零、进程登记与任务列表均为零；运行命令 `python3.12 -m pytest tests/managed/ed033_policy_denial.check.py::test_sandbox_unavailable_under_configured_network_deny_refuses_execution -q` 退出码为 0。
- **FR-3（本机局部回归）**：未配置策略时同一任务正常执行、全局默认不变，WHEN 默认环境（名单为空）且无企业拒绝的会话发出同一后台命令，THEN 任务照常创建并以成功终态收口，实际退出码为 0，执行束命令网络生效值为 `inherit`，准备捕获的后端非空、非 `none` 且启动程序为操作系统命令沙箱程序。
  - AC-3.1：测试函数 `test_unconfigured_policy_same_task_executes_normally`，构造数据为默认环境真实会话与同一命令的一次后台调用，断言点为创建与完成事件各一、终态成功与退出码为零、命令网络生效值、准备捕获后端与启动程序合法；运行命令 `python3.12 -m pytest tests/managed/ed033_policy_denial.check.py::test_unconfigured_policy_same_task_executes_normally -q` 退出码为 0。
- **FR-4**：拒绝记录逐次留痕且可核对完整性，WHEN 任一拒绝用例的全部断言通过，THEN 输出恰好一条拒绝记录，含会话标识、拒绝面、被拒主体、判定值与三项零计数；三项计数在输出前由同一用例的运行态快照核对为零，不输出命令内容、参数、原始消息或环境变量值。
  - AC-4.1：测试函数 `test_enterprise_denied_bash_task_refused_before_execution` 与 `test_sandbox_unavailable_under_configured_network_deny_refuses_execution`，断言点为各自输出一条 `ED033_DENIAL_RECORD` 行、七字段齐全非空、三项计数均为 0、两面标识互不相同；运行整文件命令 `python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q` 退出码为 0 且输出中该前缀恰好出现 2 行（解析核对由验收人按行前缀计数）。
- **FR-5（整项签收，实际交付环境，串行第三棒）**：整项完成必须在实际交付环境用同一产品路径复核拒绝与对照，WHEN 在交付环境以同一入口完成与 FR-1 至 FR-3 同形的三个运行（企业拒绝、网络拒绝下沙箱不可用异常、未配置对照，均在真实会话内以正常业务命令），THEN 两个拒绝面各自留有一条 FR-4 字段齐全的拒绝记录且零计数成立，对照组任务留有成功终态与真实沙箱准备记录；任何一面缺记录、缺对照、或证据不来自交付环境同一产品路径时整项记 `blocked`。禁止以改默认、放宽配置或自定义判定面绕过本条；ED-031 与 ED-032 未通过局部回归时本条不得开工（串行门禁零）。
  - AC-5.1：在实际交付环境以与本机相同的显式完整路径运行 `python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q`（命令字符串以交付环境实际为准并写入 C-01 的 `command`），退出码为 0 且无跳过；逐面核对拒绝记录七字段与零计数、对照组成功终态与准备捕获后端非 `none`。缺任一面记录或对照不成立时记 `blocked`。
- **NFR-1**：缺真实任务链、缺串行前置或缺环境必须非零并记 blocked，不得以跳过、改默认或只凭引擎单测冒充产品层拒绝证据。包括门禁零至四命中的任一情形；专项文件禁止跳过或预期失败装饰；全局缺省值（云端配置缺省、企业策略空缺省、空名单放行语义）一律不得修改，修改即视为越界。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed033_policy_denial.check.py` 应退出码 1（无命中）；以系统 `python3`（3.9）运行第 7.1 节局部命令的同形命令 `python3 -m pytest tests/managed/ed033_policy_denial.check.py -q` 应退出码非 0；串行前置以 ED-031 与 ED-032 产品层显式命令复跑留证（见第 7 节命令块前两条），任一前置失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径复跑 ED-031 产品层专项文件与 ED-032 环境绑定专项文件；任一不存在或失败按门禁零停工，不进入本计划实施。
- 解释器满足 `requires-python >=3.10`（本机用 `python3.12`）；依赖 `pytest`、`pytest-asyncio`、`httpx`（与同目录既有托管测试相同），经 ASGI 直连应用，不需真实端口、外部服务或模型凭据。
- 操作系统命令沙箱必须存在（`/usr/bin/sandbox-exec` 或 `bwrap`），未配置对照组的捕获后端为 `none` 时按门禁四记 blocked；拒绝用例本身不启动被测命令，异常替身只存在于测试进程内。
- 显式路径口径与前两棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行；测试只在临时目录内建配置与会话工作区，不访问网络、不读写工作目录外路径。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q
python3.12 -m pytest tests/managed/test_session_tasks.py::test_session_stays_running_until_task_done tests/managed/test_session_tasks.py::test_interrupt_cancels_tasks_and_no_wake -q
```

四条依次为串行前置一、前置二、本计划局部回归、门禁一的开工前提；只有第三条计入本计划局部判定，整项签收按 FR-5 在交付环境以同一显式路径命令复跑第三条并核对记录。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q`
  退出码为 0 且无跳过、且输出中 `ED033_DENIAL_RECORD` 恰好 2 行时，仅记本机局部回归通过；退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。本机通过不标记整项完成，仅凭引擎层单测通过同样不标记。
- 整项签收：须在实际交付环境以同一显式完整路径、同一产品路径复跑上条命令，退出码为 0 且无跳过，并按 FR-5 核对两个拒绝面记录与未配置对照齐全。缺交付环境命令、任一拒绝记录或对照组成功证据时整项记 `blocked`；禁止以改全局默认、放宽已配置策略或自定义判定面绕过本条。

## 8. 回滚方式

本计划不改生产代码、不改任何缺省值，回滚即删除新增专项文件 `tests/managed/ed033_policy_denial.check.py`，仓库行为与回滚前一致；测试内注入的替身与配置随测试进程结束，无残留。触发任一门禁时停工回报，不修改产品代码或既有单测来绕过。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed033_policy_denial.check.py
```

- 不得碰的文件或函数：`agenticx/managed/permissions.py` 的 `PermissionEngine.evaluate` 与 `ManagedPermissionHook._apply_decision`；`agenticx/runtime/enterprise_agent_policy.py` 的 `EnterpriseAgentPolicy` 缺省与主体匹配；`agenticx/managed/egress_policy.py` 全部（含空名单语义）；`agenticx/managed/credential_extension.py` 的 `before_turn` 与 `_allow_domains`；`agenticx/managed/host/actor.py` 的 `_before_turn` 与任务装配；`agenticx/managed/host/tasks.py` 全部；`agenticx/cli/agent_tools.py` 的 `_apply_command_sandbox` 与 `_bash_exec_prepare`；`agenticx/runtime/command_sandbox.py` 全部；`agenticx/managed/protocol.py` 的 `CloudEnvironmentConfig` 缺省；`agenticx/sandbox/` 全部；ED-031 与 ED-032 的专项测试文件；`tests/managed/test_permissions.py`、`tests/managed/test_session_tasks.py`、`tests/managed/conftest.py`、`tests/test_verify_run_sandbox.py`；主规划、ED-031 与 ED-032 计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
