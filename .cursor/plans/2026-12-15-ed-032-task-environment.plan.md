# ed-032-task-environment

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

正常业务任务的环境绑定可逐任务核对：同一真实托管会话先后创建两项内容相同的后台任务时，每项任务都能关联到该会话创建时锁定的环境记录（环境标识、类型与配置快照），已配置出网名单对命令网络生效值的影响有实际观察，仅被记录而未被执行链消费的配置字段不冒充执行生效。

串行依赖（不得跳步）：**ED-031 先行**。本计划复用 ED-031 已验证的产品路径（真实会话创建、`bash_exec` 后台任务、创建顺序关联 prepare 与任务、终态事件与实际进程退出码对照、`ED031_FR5_RECORD` 同形记录输出），全部以 ED-031 的专项测试文件与记录格式为地基；ED-031 在实施树中未通过局部回归时本计划记 blocked，不另造任务链。ED-033 依赖本计划先交付环境绑定记录（见 ED-033 计划），本计划不等待 ED-033。

本计划中「环境绑定记录」冻结如下，实施时不得另行解释：

- **绑定发生点** = 会话创建。`POST /ma/v1/sessions` 按「请求指定环境优先、其次 Agent 默认环境、最后 `local`」解析环境标识，校验环境存在、已启用且类型为宿主支持的类型后，把环境标识锁进会话记录（`agenticx/managed/host/service.py:209-234`）。
- **绑定配置快照** = 该环境记录的 `type` 与 `config` 全量：云端配置含 `sandbox_backend`、`image`、`egress_allow_domains`、`idle_ttl_seconds`（`agenticx/managed/protocol.py:465-470` 的 `CloudEnvironmentConfig`）。
- **逐任务绑定记录** = 每项任务一条结构化记录（测试经终端 reporter 输出，字段见 FR-2），把任务标识与上述快照、该任务的实际准备结果、终态事件与实际退出码关联起来；会话锁定的环境在会话存续期内不变，两项任务的快照必须逐字相同。
- **执行生效的字段只有一条链**：已配置且非空的 `egress_allow_domains` 经会话出网策略转成命令网络值 `deny`，写入会话执行束的 `managed_command_network`，再影响每次任务的命令沙箱启动计划；名单为空时该值为 `inherit`。其余配置字段（`sandbox_backend`、`image`、`idle_ttl_seconds`）在本托管宿主的任务执行链中没有消费点（第 2 节有据），本计划只断言其快照记录，明确不声称执行生效。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节队列为 W1b「031 后 032、033」）。Wave 0 复核口径（`../wave0/02-review.md:5`，优先于 `../wave0/02.md` 原表）：清单单位是任务，多会话与环境绑定不足以证明逐任务对应，需同一会话下两次任务的实例、策略记录及回收结果；ED-032 暂不计入已有待验。本计划按该口径把「环境绑定」落实为可逐任务核对的运行态记录，而非仅文档声明。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 会话创建解析环境：请求 `environment_id` 优先，其次 Agent 的 `default_environment_id`，最后字面量 `local`；随后校验环境存在且已启用、类型被宿主支持，并以解析到的环境标识构造会话记录 | `agenticx/managed/host/service.py` 方法 `create_session`；`agenticx/managed/host/routes.py` 路由 `POST /sessions`（经服务层 `create_session`）与响应序列化函数 `session_to_wire` | service.py:195-245（解析在 209、写入记录在 234）；routes.py:145-150；`agenticx/managed/host/models.py:30-35` |
| 云端环境配置的冻结字段与取值域：`sandbox_backend` 限 `subprocess`/`docker`/`remote`（缺省 `docker`）、`image` 缺省空、`egress_allow_domains` 缺省空列表、`idle_ttl_seconds` 缺省 3600 且范围 60–86400；`config.type` 必须与环境 `type` 一致 | `agenticx/managed/protocol.py` 类 `CloudEnvironmentConfig`、`EnvironmentRecord` 及其校验器 | 465-496 |
| 内置默认环境 `local` 是云端类型，配置为 `sandbox_backend: subprocess`、其余云端字段取缺省（出网名单为空、空闲秒数 3600）；测试配置 `make_config` 把演示 Agent 的默认环境指向 `local`，并接受注入的企业策略参数 | `agenticx/managed/host/config.py` 函数 `default_environments`；`tests/managed/conftest.py` 函数 `make_config` | config.py:118-129；conftest.py:93-140（默认环境在 119） |
| 会话执行期持有该环境记录本身：`SessionActor.environment` 在构造时注入并保存，任务管理器按会话构造 | `agenticx/managed/host/actor.py` 类 `SessionActor` 的 `__init__` 与任务装配段 | 138-160、382-392 |
| 已配置出网名单的实际生效链：凭据扩展在回合开始时以会话环境配置构建 `SessionEgressPolicy`（名单取自环境云端配置的 `egress_allow_domains`，仅云端环境非空），宿主在应用装配时以 `egress_enforce=True` 安装该扩展；策略的命令网络值在名单非空且强制执行时为 `deny`、否则为 `inherit`；回合贡献把该值写入执行束会话的 `managed_command_network` | `agenticx/managed/credential_extension.py` 类 `CredentialExtension` 方法 `before_turn` 与函数 `_allow_domains`；`agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `command_network`、方法 `check`（名单为空时直接放行）；`agenticx/managed/host/app.py` 的 `install_credential_broker(..., egress_enforce=True)`；`agenticx/managed/host/actor.py` 方法 `_before_turn` | credential_extension.py:85-135、165-170；egress_policy.py:34-52、85-88；app.py:140-144；actor.py:506-526 |
| 命令网络值进入任务执行：每次后台任务都经 `_bash_exec_prepare` 调用 `_apply_command_sandbox`，后者读取会话的 `managed_command_network` 并把它作为网络模式传入 `build_command_sandbox_plan`，计划后端名随宿主为 `macos-sandbox-exec` 或 `linux-bubblewrap` | `agenticx/cli/agent_tools.py` 函数 `_managed_command_network`、`_apply_command_sandbox`、`_bash_exec_prepare`；`agenticx/runtime/command_sandbox.py` 函数 `build_command_sandbox_plan` | agent_tools.py:6170-6174、6177-6260（调用计划在 6223）、6262-6428；command_sandbox.py:187-200、342、367 |
| 仅记录、无执行消费的字段有据可查：在托管宿主代码范围内检索环境配置的 `sandbox_backend`、`image`、`idle_ttl_seconds`，除协议定义与内置默认环境的配置字面量外，没有任何任务链读取点；任务事件载荷与任务记录对外字段中也没有环境字段或沙箱后端字段 | `agenticx/managed/protocol.py` 类 `CloudEnvironmentConfig`；`agenticx/managed/host/config.py` 函数 `default_environments`；`agenticx/managed/host/tasks.py` 类 `TaskRecord` 的 `to_wire`、方法 `run_bash` | protocol.py:465-470；config.py:118-129；tasks.py:163-195、545-577 |
| ED-031 已验证同链的前置事实（本计划的地基，不重复立项）：同一真实会话两项内容相同的后台任务各有任务标识、实际进程、日志与终态事件，失败组同理；记录输出格式为每任务一条经终端reporter输出的结构化行，字段为会话与任务标识、相对日志路径、准备捕获的沙箱后端与启动程序、进程号、终态事件与状态、事件退出码与实际退出码 | `2026-12-15-ed-031-task-sandbox.plan.md` 第 5.1 节骨架与 FR-5；其实施文件 `tests/managed/ed031_session_task_instances.check.py`（在 ED-031 实施树中） | ED-031 计划 102-302、367-368 |
| 既有测试中自定义云端环境的构造先例：以文档形式给出带 `sandbox_backend` 与 `egress_allow_domains` 的云端环境并让 Agent 默认指向它 | `tests/managed/test_w4_vault_gate.py` 函数 `_document` | 76-115 |
| 既有测试中观察执行束会话属性的先例：中断用例之后取运行中管理者并读取 `actor.executor._bundle.session` | `tests/managed/test_session_tasks.py` 测试 `test_interrupt_cancels_tasks_and_no_wake`、`test_disabled_has_no_task_tools` | 534-535、617-618 |
| 本计划专项测试只以显式完整路径运行：pytest 默认收集模式为 `test_*.py`（整树入口 `tests`），与 ED-031 同口径命名为 `*.check.py`，无特定操作系统命令沙箱的日常套件不被拖累；实现依赖满足 `requires-python >=3.10` 的解释器与 `pytest`、`pytest-asyncio`、`httpx` | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15、234、303-304 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed032_task_environment_binding.check.py`：在 ED-031 同形驱动之上，构造一个测试专用的健康云端环境（标识、后端、镜像字符串、出网名单、空闲秒数全部写死在测试内，经 `EnvironmentRecord.model_validate` 构造后注入测试配置的环境表），以该环境标识创建真实会话，发出两项内容相同的后台任务，逐任务核对绑定记录并经终端reporter输出。文件含一个自定义环境用例与一个默认环境对照用例，以及与 ED-031 同形的最小辅助（建应用、发事件、等会话终态、包装捕获 `_bash_exec_prepare`、按创建顺序关联、复用 ED-031 的逐项核对逻辑）。
- 绑定记录的输出：每项任务在断言全部通过后输出一行 `ED032_BINDING_RECORD {JSON}`，只含本计划 FR-2 列出的十五个字段，不输出命令内容、环境变量、凭据或原始消息。
- 串行前置：实施第一步在本树显式路径复跑 ED-031 产品层专项文件（`tests/managed/ed031_session_task_instances.check.py`）；该文件不存在或未通过时记 blocked 并停工，不在本计划内复制其逻辑冒充前置已满足。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-031 产品层专项文件在本实施树不存在、或其显式路径复跑未通过时记 blocked；待补证位置为 ED-031 的实施交付（其计划 FR-5 的交付环境结论另计），不得把本计划的自定义环境新造任务链当作前置已满足。
- 门禁一（产品链前置）：复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done` 与 `test_interrupt_cancels_tasks_and_no_wake`；任一失败或收集错误，记 blocked。
- 门禁二（绑定面不可观察）：若会话创建响应、会话查询响应或运行中管理者的环境快照任一取不到环境标识或配置字段（路径先例：`app.state.ma.service._actors[("dev", session_id)]` 的 `environment` 与 `executor._bundle.session`），记 blocked；待补证位置是会话记录与执行束会话属性的暴露面，禁止虚构新字段或新接口绕行。
- 门禁三（无真实沙箱环境）：任一任务的准备捕获后端为空或为 `none` 时记 blocked；补齐操作系统命令沙箱后只以显式完整路径复跑本专项文件，不得改回默认收集名。
- 门禁四（仅记录字段被要求证明执行生效）：`sandbox_backend`、`image`、`idle_ttl_seconds` 在本托管宿主任务链中无消费点（第 2 节有据）。若验收口径要求证明这三者改变了任务实际执行（如真正按镜像或后端启动、按空闲秒数回收），本计划记 blocked 并回报；待补证位置是宿主任务执行链的消费点（另立子规划），禁止以配置快照冒充执行生效、禁止在本计划内新造消费逻辑。
- 门禁五（断言不符）：绑定解析、快照、命令网络生效值或终态任一断言不成立时记 failed，停工回报；禁止修改 `agenticx/managed/`、`agenticx/cli/agent_tools.py`、`agenticx/runtime/command_sandbox.py` 或 `agenticx/sandbox/` 任何文件来让断言变绿。

### Out of scope

- 不做漏洞发现、攻防、绕过类探测；不通过真实网络访问验证出网名单效果，只观察产品代码给出的命令网络生效值与准备捕获结果。
- 不延展策略判定：企业策略拒绝、命令沙箱不可用时的拒绝行为归 ED-033，本计划不立项、不预支其结论；本计划只记录已配置出网名单对命令网络值的生效结果。
- 不验证资源限额与最大并发、空闲到期回收的实际发生（ED-035）、就绪时延（ED-036）、镜像拉取或容器启动、后端切换的实际执行差异。
- 不改环境配置的默认值与取值域：测试内自定义环境只存在于测试配置，不改 `CloudEnvironmentConfig` 的缺省值、不改内置 `local` 环境、不改空名单的放行语义（该语义由 ED-033 的对照用例守护）。
- 不新增产品接口、不给会话或任务记录增加字段、不改事件载荷结构；绑定记录是测试侧对既有事实的关联输出，不是线上新接口。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（测试环境标识与镜像字符串为无害字面量，不指向任何真实交付物）、不自动提交推送合并部署、不以替身冒充实测（模型一环用产品自带脚本设施，其余全走产品代码）、不预建原生应用。
- 不写 `.rdflow/` 台账与 C-01/C-02/C-03 记录文件；不激活本计划；不实施时序之外的任何改动；不提交代码（实施阶段的提交按主规划逐次授权）。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分与 **C-03** 的环境记录部分，并为 C-02 后续联验提供任务与环境的原始事实。本计划不改变任何冻结字段、状态名、文件名或错误码，不新增接口。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节的显式路径命令是局部回归命令；整项记 `passed` 前提是交付环境以同一显式路径命令复跑退出 0、无跳过、且 FR-5 证据包齐全，该命令字符串写入 `command`。只有本机局部通过而无交付证据时整项记 `blocked`，`reason` 写明局部已通过、待交付环境证据；门禁零或门禁一至三命中记 `blocked`，断言不符记 `failed`。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：逐任务绑定记录中的会话与任务标识、终态状态是后续联验填写 `session_ref`、`task_ref`、`terminal_state` 的候选原始事实（进入记录文件时按契约用脱敏别名）；环境快照不是 C-02 字段，本计划不借道塞入。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：自定义测试环境只是局部回归的测试数据，绝不冒充实际交付环境填写 `runtime_ref`；整项签收时集成线须以实际交付环境的运行时与能力（须含可观察的命令沙箱后端名）填写本契约，本计划不预填任何交付环境值。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：创建会话请求字段 `environment_id`；会话记录字段 `environment_id`；云端配置字段 `sandbox_backend`、`image`、`egress_allow_domains`、`idle_ttl_seconds`；环境类型值 `cloud`；命令网络值 `deny`、`inherit`；任务事件类型 `session.task_created`、`session.task_completed` 与终态 `succeeded`；命令沙箱后端名 `macos-sandbox-exec`、`linux-bubblewrap`、`none`；ED-031 记录前缀风格 `ED031_FR5_RECORD`（本计划同形前缀为 `ED032_BINDING_RECORD`，仅测试输出标记，非产品接口）。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed032_task_environment_binding.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与 ED-031 专项文件同级，自动适用该目录 `conftest.py` 的两个自动夹具（`tests/managed/conftest.py:40-50`）。文件名后缀 `.check.py`，只以第 7 节显式完整路径运行，与 ED-031 同口径。
- 改之前：文件不存在；能证明环境绑定的只有会话创建的文档与代码静态事实，没有同一真实会话内两项任务的逐任务绑定记录，也没有对已配置出网名单在执行束上实际生效值的运行态观察。
- 改之后：文件包含测试环境构造、与 ED-031 同形的会话驱动（参数为环境标识）、共享逐项核对、两个用例。代码意图如下（实施时按此结构写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-031 chain reused; per-task environment binding records."""

from __future__ import annotations

import asyncio
import json
import re
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host import tasks as managed_tasks
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.protocol import EnvironmentRecord
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from tests.managed.conftest import make_config

TASK_ID_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
SAME_COMMAND_OK = "sleep 1; echo ed032-same"
CUSTOM_ENV_ID = "ed032-env"


def _custom_environment() -> EnvironmentRecord:
    return EnvironmentRecord.model_validate(
        {
            "id": CUSTOM_ENV_ID,
            "tenant_id": "dev",
            "name": "ED-032 test cloud environment",
            "type": "cloud",
            "config": {
                "type": "cloud",
                "sandbox_backend": "subprocess",
                "image": "python:3.11-slim",
                "egress_allow_domains": ["allowed.example"],
                "idle_ttl_seconds": 120,
            },
            "status": "active",
        }
    )


def _app(tmp_path: Path, factory: Any, *, extra_environments: dict[str, Any]):
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    if extra_environments:
        config.environments = {**config.environments, **extra_environments}
    return create_ma_app(config, llm_factory=factory)
```

会话驱动与 ED-031 同形，只增加三处绑定观察：创建请求写明 `environment_id` 并断言创建响应回显同值；会话终态后经 `GET /ma/v1/sessions/{session_id}` 再取一次会话记录断言环境标识不变；在应用关停前从运行中管理者读取 `actor.environment` 快照与 `actor.executor._bundle.session.managed_command_network`，连同两项任务的事件、任务列表、实际进程登记与准备捕获一起快照返回。逐项核对与记录输出骨架如下：

```python
def _verify_bound_tasks(request, *, session_id, created_payload, fetched_payload,
                        env_snapshot, command_network, events, obs, captured):
    # Creation echo, fetched record and actor snapshot agree with each other
    # and with the requested custom environment, field by field.
    assert created_payload["environment_id"] == CUSTOM_ENV_ID
    assert fetched_payload["environment_id"] == CUSTOM_ENV_ID
    assert env_snapshot["id"] == CUSTOM_ENV_ID
    assert env_snapshot["type"] == "cloud"
    cfg = env_snapshot["config"]
    assert cfg["sandbox_backend"] == "subprocess"
    assert cfg["image"] == "python:3.11-slim"
    assert cfg["egress_allow_domains"] == ["allowed.example"]
    assert cfg["idle_ttl_seconds"] == 120
    assert command_network == "deny"

    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created) == 2 and len(completed) == 2
    task_ids = [r["task_id"] for r in created]  # creation order
    assert len(set(task_ids)) == 2
    assert all(TASK_ID_RE.match(t) for t in task_ids)
    assert {r["summary"] for r in created} == {SAME_COMMAND_OK}
    assert len(captured) == 2

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    pids = []
    for index, tid in enumerate(task_ids):
        prepare = captured[index]  # creation-order association, as in ED-031
        backend, argv0 = prepare["sandbox_backend"], prepare["argv0"]
        assert backend and backend != "none"
        assert argv0 and Path(argv0).name in {"sandbox-exec", "bwrap"}
        terminal = {r["task_id"]: r for r in completed}[tid]
        assert terminal["state"] == "succeeded"
        assert terminal["result"]["exit_code"] == 0
        assert "ed032-same" in terminal["result"]["output"]
        rel_log, abs_log = obs["log_by_task"][tid]
        assert rel_log == f".ma/tasks/{tid}.log" == created[index]["log_path"]
        assert abs_log.is_file()
        pid = obs["pid_by_task"][tid]
        assert pid is not None
        pids.append(pid)
        assert obs["returncode_by_task"][tid] == 0

        record = {
            "session_id": session_id,
            "environment_id": CUSTOM_ENV_ID,
            "environment_type": "cloud",
            "env_sandbox_backend": cfg["sandbox_backend"],
            "image": cfg["image"],
            "egress_allow_domains": cfg["egress_allow_domains"],
            "idle_ttl_seconds": cfg["idle_ttl_seconds"],
            "command_network": command_network,
            "task_id": tid,
            "log_path": rel_log,
            "prepare_sandbox_backend": backend,
            "argv0": argv0,
            "pid": pid,
            "state": terminal["state"],
            "event_exit_code": terminal["result"]["exit_code"],
            "returncode": obs["returncode_by_task"][tid],
        }
        assert all(v not in (None, "") for v in record.values())
        if reporter is not None:
            reporter.write_line(
                "ED032_BINDING_RECORD " + json.dumps(record, sort_keys=True)
            )

    assert len(set(pids)) == 2
    assert {r["task_id"] for r in obs["listed"]} == set(task_ids)
    assert all(r["session_id"] == session_id for r in obs["listed"])
```

两个用例：用例一以自定义环境标识建会话、发两项相同命令的后台任务，调用上列核对并期望 `command_network == "deny"`（名单非空的执行生效观察）；用例二不指定环境（回落到默认 `local`），断言创建回显与查询记录的环境标识为 `local`、快照出网名单为空、命令网络生效值为 `inherit`，两项任务同样逐项核对成功后输出同形绑定记录（若核对函数按期望参数化，环境字段随用例变化，但字段集合不变）。为什么这样写：绑定不是单点声明，必须在创建回显、会话记录、运行中管理者快照三处一致且逐任务重复出现，执行生效只认执行束上的命令网络值这一实际消费点；镜像、空闲秒数等无消费点字段只出现在快照与记录中，断言措辞不得越界声称其改变了执行。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得自制会话对象或绕过 `POST /ma/v1/sessions`；唯一允许的包装是 ED-031 同款对 `_bash_exec_prepare` 的透传观察。
- 自定义环境只注入测试配置的环境表；不得修改内置 `local` 环境、不得改任何产品代码常量；镜像字符串仅是记录字段，测试不拉取镜像、不访问网络。
- 观察实际进程与执行束会话属性必须在应用关停前完成并快照；关停后只对快照断言。
- 文件名保持 `*.check.py` 且只显式路径运行；同一显式路径命令在交付环境复跑是整项签收的唯一产品层复跑方式（FR-5）。

## 6. FR / NFR / AC

- **FR-1（本机局部回归）**：会话创建把环境绑定锁进记录，WHEN 以请求体写明自定义云端环境标识创建真实会话，THEN 创建响应与随后查询的会话记录中 `environment_id` 均为该标识，运行中管理者持有的环境快照的类型与四项云端配置字段与测试注入值逐字相同。
  - AC-1.1：专项文件 `tests/managed/ed032_task_environment_binding.check.py` 中的测试函数 `test_custom_environment_binding_recorded_per_task`，构造数据为测试内构造的云端环境（`sandbox_backend="subprocess"`、`image="python:3.11-slim"`、`egress_allow_domains=["allowed.example"]`、`idle_ttl_seconds=120`），断言点为三处一致的是环境标识（创建响应、查询会话记录、运行中管理者快照的 `id` 三处同值），四字段（`sandbox_backend`、`image`、`egress_allow_domains`、`idle_ttl_seconds`）只在运行中管理者快照与测试注入配置比对（会话记录本身不包含这四个字段，其记录仅含环境标识）；运行命令 `python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py::test_custom_environment_binding_recorded_per_task -q` 退出码为 0。
- **FR-2（本机局部回归）**：逐任务绑定记录可核对，WHEN 同一自定义环境会话内先后创建两项内容相同的后台任务，THEN 每项任务一条绑定记录均含会话与任务标识、环境标识与快照字段、命令网络生效值、相对日志路径、准备捕获的沙箱后端与启动程序、实际进程号、终态与事件及实际退出码，两项任务的任务标识、日志路径、进程号互不相同，记录按创建顺序输出且断言全过后才输出。
  - AC-2.1：同一测试函数 `test_custom_environment_binding_recorded_per_task`，断言点为两条创建/完成事件的顺序与唯一性、逐任务日志文件存在、实际进程退出码与事件退出码同为 0、进程号集合大小为 2、任务列表接口两项记录的会话标识与状态；运行后输出中 `ED032_BINDING_RECORD` 恰好 2 行且每行十六字段齐全非空；运行命令 `python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py::test_custom_environment_binding_recorded_per_task -q` 退出码为 0。
- **FR-3（本机局部回归）**：已配置出网名单的执行生效值可观察且未配置时不变，WHEN 自定义环境会话（名单非空）与默认环境会话（名单为空）各执行后台任务，THEN 前者的执行束命令网络值为 `deny`、后者的为 `inherit`，两者的准备捕获后端均非空、非 `none` 且启动程序为操作系统命令沙箱程序。
  - AC-3.1：同一文件中的测试函数 `test_custom_environment_binding_recorded_per_task` 与 `test_default_environment_binding_recorded_per_task`，断言点为关停前快照的命令网络生效值分别为 `deny` 与 `inherit`、两次任务准备捕获的后端与启动程序合法、默认环境用例的创建回显与查询记录环境标识为 `local` 且快照名单为空；运行命令 `python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q` 退出码为 0。
- **FR-4**：仅记录字段不冒充执行生效，WHEN 验收核对镜像、空闲秒数与环境沙箱后端字段，THEN 结论只登记为快照记录一致，明确标注三者在托管宿主任务链中无执行消费点；任何要求证明其改变实际执行的口径一律按门禁四记 blocked，不以快照通过改写为执行生效。
  - AC-4.1：同一专项文件两用例的快照断言只覆盖字段值一致性且记录中三字段齐全；同时运行 `rg -n "sandbox_backend|idle_ttl_seconds" agenticx/managed/host/tasks.py` 应无命中（记录任务链无该两字段消费点），两项结果一并留证；运行命令 `python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q` 退出码为 0，且结论措辞不越界（由验收人核对记录与回报文本）。
- **FR-5（整项签收，实际交付环境，串行第二棒）**：ED-032 整项完成必须在实际交付环境用同一产品路径核实绑定记录，WHEN 在交付环境经同一入口以已配置的云端环境创建会话并完成与 FR-1 至 FR-3 同形的两项成功任务运行，THEN 每项任务的记录含 FR-2 的十六字段且环境快照、命令网络生效值、准备捕获、终态与实际退出码互相对应，两项任务的会话内标识互异；记录缺任一字段、环境并非交付环境实际配置、或只有快照而无任务终态对应关系时，整项记 `blocked`。ED-033 的开工以本条在本机局部层先行通过、交付层证据另行补齐为序（串行依赖写明于回报），不得跳过本棒直接立项策略判定。
  - AC-5.1：在实际交付环境以与本机相同的显式完整路径运行 `python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q`（解释器与命令字符串以交付环境实际为准并写入 C-01 的 `command`），退出码为 0 且无跳过；逐项核对输出的 `ED032_BINDING_RECORD` 行数、十六字段完整性与环境快照和交付环境实际配置的一致性。缺命令输出、缺字段或环境非交付实际配置时记 `blocked`。
- **NFR-1**：缺真实任务链、缺串行前置或缺环境必须非零并记 blocked，不得以跳过、组件通过或只凭本机局部通过冒充整项通过。包括门禁零至三与门禁六（本计划的交付证据门禁同 ED-031 口径）命中的任一情形；专项文件禁止跳过或预期失败装饰。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed032_task_environment_binding.check.py` 应退出码 1（无命中）；以系统 `python3`（3.9）运行第 7.1 节局部命令的同形命令 `python3 -m pytest tests/managed/ed032_task_environment_binding.check.py -q` 应退出码非 0；运行 ED-031 产品层显式命令 `python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q` 应退出码为 0（串行前置证据），任一不符按对应门禁记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：在仓库根目录以 `python3.12` 显式路径复跑 ED-031 产品层专项文件 `tests/managed/ed031_session_task_instances.check.py`；该文件不存在或失败时按门禁零停工，不进入本计划实施。
- 解释器满足 `requires-python >=3.10`（本机用 `python3.12`）；依赖 `pytest`、`pytest-asyncio`、`httpx`（与同目录既有托管测试相同），经 ASGI 直连应用，不需真实端口、外部服务或模型凭据。
- 操作系统命令沙箱必须存在（`/usr/bin/sandbox-exec` 或 `bwrap`），捕获后端为 `none` 按门禁三记 blocked；测试只在临时目录内建配置与会话工作区，自定义环境仅注入测试配置，不写真实用户目录，不访问网络，不拉取镜像。
- 显式路径口径与 ED-031 相同：本专项文件名 `*.check.py` 不匹配默认收集模式 `test_*.py`，只以写出完整路径的命令运行，函数名以 `test_` 开头。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q
python3.12 -m pytest tests/managed/test_session_tasks.py::test_session_stays_running_until_task_done tests/managed/test_session_tasks.py::test_interrupt_cancels_tasks_and_no_wake -q
```

三条依次为串行前置复跑、本计划局部回归、门禁一的开工前提；后两条的退出 0 只支撑局部结论，整项签收按 FR-5 在交付环境复跑同一显式路径命令并核对记录。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q`
  退出码为 0 且无跳过时，仅记本机局部生命周期回归通过；退出码非 0 时，环境或产品链不可用记 `blocked`，断言不符记 `failed`。本机通过不标记本计划整项完成。
- 整项签收：须在实际交付环境以同一显式完整路径、同一产品路径复跑上条命令，退出码为 0 且无跳过，并按 FR-5 核对逐任务绑定记录齐全对应。缺交付环境命令、记录或任一字段时整项记 `blocked`（`reason` 写明局部已通过、待交付环境证据）；仅有快照而无逐任务终态对应、或只有进程层观察，均不构成签收。ED-033 开工以本计划局部回归通过为串行前提，交付层证据不齐时 ED-033 的对应结论同样不得越级记通过。

## 8. 回滚方式

本计划不改生产代码，回滚即删除新增专项文件 `tests/managed/ed032_task_environment_binding.check.py`，仓库行为与回滚前一致，无配置开关、无数据迁移；测试配置内注入的自定义环境随测试文件一并消失，不影响内置环境与任何已持久化会话。触发门禁零至四时停工回报，不修改产品代码、任务记录字段或会话入口来绕过。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed032_task_environment_binding.check.py
```

- 不得碰的文件或函数：`agenticx/managed/protocol.py` 的 `CloudEnvironmentConfig` 与 `EnvironmentRecord`；`agenticx/managed/host/service.py` 的 `create_session`；`agenticx/managed/host/actor.py` 的任务装配与 `_before_turn`；`agenticx/managed/host/tasks.py` 全部；`agenticx/managed/host/config.py` 的 `default_environments`；`agenticx/managed/credential_extension.py` 的 `before_turn` 与 `_allow_domains`；`agenticx/managed/egress_policy.py` 全部；`agenticx/cli/agent_tools.py` 的 `_bash_exec_prepare` 与 `_apply_command_sandbox`；`agenticx/runtime/command_sandbox.py` 全部；`agenticx/sandbox/` 全部；ED-031 的两份专项测试文件；`tests/managed/test_session_tasks.py`、`tests/managed/conftest.py`、`tests/managed/test_w4_vault_gate.py`；主规划与 ED-031 计划、`2026-12-15-ed-033-policy-denial.plan.md`、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
