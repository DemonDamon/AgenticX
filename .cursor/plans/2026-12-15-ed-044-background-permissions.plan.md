# ED-044 后台任务权限范围与发起人一致性

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `1a3ed2f10707091d96c436006990e9162249b210`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

首轮只在内存数据上核对同一合成普通已授权任务的公开配置派生值与既有归属记录：工具判定、命令权限层级与网络模式三项由公开配置对象当场派生并逐项对账；后台任务的实际有效权限（派发时刻的真实消费值）本轮不运行、不验证，记 `blocked`，不以配置透传或执行成功代替证明。

口径冻结如下，实施与验收时不得改名：

- **发起人有效权限**：会话在派发时刻的实际生效配置，由三项可观测值构成——工具判定（工具使用行的评估策略与决议结果）、命令权限层级（会话配置归一后的层级值）、命令网络模式（会话执行束上的网络生效值）。三项各自取自产品消费点，不取自配置文件静态文本。
- **后台任务有效权限（本轮 blocked）**：指派发时刻实际被消费的对应值——工具判定取派发该任务的那次工具使用行与其决议的绑定，命令权限层级与网络模式取本次派发构建出的命令沙箱计划（层级与后端字段、构建时传入的网络模式）。本轮不运行任何派发，不以配置构建透传、假终态或执行成功证明其成立；该判定等后续轮次以真实派发证据为准。
- **首轮限定**：只用内存中的公开配置对象（清单规格、企业策略对象、出网策略对象、层级归一函数）做派生核对，并只读登记既有集成记录中的归属绑定；不运行命令、不起进程或任务、不联网，不模拟凭据、不探测权限、不做拒绝或越权实验。
- **不超过的判定**：三项逐项相等（网络模式与层级禁增不禁同）。任务标识相同、任务执行成功、完成通知送达，都不构成权限相等的证据。
- **范围限定**：本项是后台任务权限（清单原文语义），不是管理后台；跨会话、跨身份与权限放大探测不在范围内。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-044 列入 W2 的 WT02 清单 `034–049、103`）。Wave 0 复核口径（`../wave0/02-review.md:10`，优先于原表）：清单已写明「后台任务权限不超过发起人」，不指管理后台；无需再问客户，转内部补证——比较发起人与后台任务的有效权限。复核调度（`../wave0/02-review.md:13`）所列联验关联是联验关系、不是开工前置：本计划不设串行复跑门禁，既有集成记录只作只读登记引用。原表待澄清面（确认/出网/企业拒绝是否同样适用）已由 ED-047/ED-032/ED-033 分别交付公开配置面与判定面；本轮只核对公开配置的派生值与既有归属记录，不运行派发、不验证后台有效权限（FR-3 blocked）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 后台任务没有独立的权限判定面：转后台只是同一次 `bash_exec` 调用的后续形态；派发前经权限钩子判定（允许/询问/拒绝），放行后才进入任务执行器，准备阶段构建命令沙箱计划，登记后台任务时以账本绑定回该次工具使用的标识 | `agenticx/managed/host/tasks.py` 类 `SessionTaskManager` 方法 `run_bash`、`_remember_running`、`_arm_background`；`agenticx/managed/permissions.py` 类 `ManagedPermissionHook` 方法 `before_tool_call`、`_apply_decision` | tasks.py:545-640、641-690；permissions.py:275-320 |
| 命令权限层级在每次派发时从会话配置归一读取（缺省归一为工作区写），并写入本次计划；全量放行层级与网络拒绝组合在准备阶段直接被拒绝（即层级与网络的现行组合规则） | `agenticx/cli/agent_tools.py` 函数 `_configured_command_permissions`、`_apply_command_sandbox`、`_bash_exec_prepare`；`agenticx/runtime/command_sandbox.py` 类 `CommandSandboxPlan` 的层级与后端字段、函数 `build_command_sandbox_plan` 的网络参数校验 | agent_tools.py:163-172、6177-6260；command_sandbox.py:96-135、187-215 |
| 网络模式在构建计划时传入、计划对象不保存该字段回读面：可观测的实际生效值只能取构建调用传入的网络参数（与计划的层级、后端字段成对记录），不得以计划对象的其他字段猜测 | 同上 `build_command_sandbox_plan` 参数面；`agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `command_network`（名单非空且强制时为拒绝、否则继承） | command_sandbox.py:187-215；egress_policy.py:85-88 |
| 会话级生效值在回合开始时写入执行束：环境出网名单转出的命令网络值与命令环境覆盖都落在会话对象上，供准备阶段读取；这就是发起人侧的可观测快照点 | `agenticx/managed/host/actor.py` 方法 `_before_turn` 中对执行束会话网络与环境字段的写入；`agenticx/managed/credential_extension.py` 方法 `before_turn` 的贡献构造 | actor.py:506-526；credential_extension.py:85-135 |
| 后台任务管理工具的权限来源是平台面、仍服从企业拒绝：任务工具名在装配时进入平台工具集合，引擎判定顺序为企业拒绝先行、平台放行其后；其可观测形态是既有真实会话测试中的列表/读取/终止三工具全链 | `agenticx/managed/host/actor.py` 的平台工具名装配；`agenticx/managed/permissions.py` 类 `PermissionEngine` 方法 `evaluate` 的平台分支；`tests/managed/test_session_tasks.py` 测试 `test_task_tools_drive_no_extra_llm_call` | actor.py:445-455；permissions.py:95-105；test_session_tasks.py:629-703 |
| 长命令转后台不产生二次确认：转后台发生在同一次调用的计时等待之后，通知唤醒只追加用户侧文本事件、不再过工具判定；会话在任务终态前保持运行的既有语义见 ED-047 与既有真实会话测试 | `agenticx/managed/host/tasks.py` 方法 `run_bash` 的计时转后台分支与 `_watch` 收口；`tests/managed/test_session_tasks.py` 测试 `test_session_stays_running_until_task_done` | tasks.py:595-640、706-720；test_session_tasks.py:443-498 |
| 任务记录与创建事件没有权限快照字段：记录与事件载荷只含任务与会话标识、工具名、摘要、日志路径与终态面，派发层级、网络模式与沙箱后端都不落任务记录（逐任务的持久权限快照目前无字段可证，见 FR-5 的 blocked 分项） | `agenticx/managed/host/tasks.py` 类 `TaskRecord` 及其 `to_wire`、函数 `task_created_event`；`agenticx/sandbox/backends/subprocess.py` 等后端的计划消费面（对照 ED-035） | tasks.py:113-195 |
| 任务记录的公开字段清单里没有权限快照：记录字段仅含任务与会话标识、工具名、工具使用标识、摘要、状态、时间、日志路径、退出码、输出、错误与耗时，创建事件载荷只有工具名、工具指向、摘要与日志路径——层级、网络模式与沙箱后端均不在其字段内（逐项枚举自类定义，不以检索零命中定格） | `agenticx/managed/host/tasks.py` 类 `TaskRecord` 字段区与方法 `to_wire`、函数 `task_created_event` | 163-195、113-135 |
| ED-047/ED-033/ED-032 的已证段落可直接引用：询问停驻与单次放行、企业拒绝先行零任务、出网名单转命令网络生效——本计划只读登记其归属绑定记录，不复跑其脚本、不复制其驱动（单会话单次派发口径） | ED-047 专项文件与计划第 6 节；ED-033 专项文件；ED-032 专项文件（均在实施树 `tests/managed/` 下） | 见各计划第 6 节 |
| 专项只以显式完整路径运行（`*.check.py` 不匹配默认收集模式），解释器须满足 `requires-python >=3.10`；本计划轮次只读源码，不启动服务、不连网、不跑真实任务 | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed044_background_permissions.check.py`，首轮仅内存派生与登记核对（全部合成样本、不运行任何命令/进程/任务）：
  1. 公开配置派生：以同一组合成普通已授权任务的公开配置（清单规格、企业策略对象、出网策略对象、层级入参）在内存中逐项派生工具判定、命令权限层级与命令网络模式，两组（出网名单非空、为空）各自期望确定且重复派生相等。
  2. 归属记录登记：只读引用既有集成记录中该类任务的工具使用与任务绑定事实（ED-047/ED-031 记录形态），不重跑、不复制其驱动证明有效权限。
- 派生断言全部通过后经终端reporter输出一条权限派生记录（前缀 `ED044_PERMISSION_RECORD`，字段见 FR-1），只含三项派生值与类别，不含命令文本、原始消息或凭据；后台有效权限分项（FR-3）不输出通过记录。
- 既有后台任务管理工具全链只复跑既有测试登记，不复制其驱动；企业拒绝面以 ED-033 交付记录引用，不在本文件重立判定用例。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 持久逐任务权限快照：任务记录与创建事件现无权限字段。若交付口径要求逐任务持久留痕（层级、网络、后端三项落任务记录），须先冻结字段与事件载荷再立项实现；确认前本计划只做公开配置派生核对（FR-1），其结论上限在 FR-1 写明；派发时刻运行态比较不在本轮。
- D2 派发后变更的语义：任务已启动后会话配置（出组合规层级、出网名单、企业拒绝）变更时，已派发任务按派发快照继续（现行自然语义：子进程启动后不受改）还是须被回收，须确认；未确认前不作「运行中变更已生效/未生效」任何结论，本计划不构造运行中变更场景。
- D3 二次确认：后台转入与完成唤醒均不二次确认（现行事实）。若口径要求长任务转后台或唤醒时再确认，须另行冻结触发点；本计划只登记现行无二次确认的事实面。
- D4 管理工具权限来源：任务管理工具走平台面（企业拒绝先行、其后放行）为现行冻结事实。若清单口径要求其与发起人工具策略同源判定，须修订引擎面后另立；本计划的比较面不含管理工具自身的策略面，只登记其来源路径（见 FR-3）。
- D5 跨面同义：个人模式会话的权限设置与托管后台任务不是同一对象；本计划结论严格限定托管会话面。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（联验非前置）：复核调度中的联验关联不是开工前置，本计划不设串行复跑门禁、不要求复跑任何其他任务；既有集成记录只作只读登记引用（FR-2）。ED-042 仅外部依赖列示，不作运行门禁。
- 门禁一（派生面锚点）：公开配置的派生入口（引擎判定、层级归一、出网策略命令网络值）任一锚点已移动导致派生不可核时记 blocked 并按新锚点修订本计划；本轮不运行任何真实会话用例。
- 门禁二（派生面不可核）：若任一公开配置派生值取不到产品函数的实际返回值（锚点漂移），记 blocked 并按新锚点修订本计划；禁止以配置文件静态文本或缺省字面量冒充派生值，更禁止以配置透传或假终态冒充后台有效权限。
- 门禁三（派生值与预期不符）：若任一派生值与公开配置的预期不一致（判定、层级或网络任一项），记 failed 并停工回报该字段与两侧实际值；不得改写比较口径迁就。本轮不做任何权限放大或拒绝实验。
- 门禁四（持久快照被冒充）：若以运行态比较结论宣称逐任务持久留痕已成立（D1 未确认），记 blocked 纠正表述；任务记录无权限字段是现行事实，不在本计划补字段。
- 门禁五（断言不符）：三项比较、终态或记录完整性任一断言不成立时记 failed，停工回报首个不一致字段。

### Out of scope

- 不做越权、攻防、绕过或权限探测：不尝试任何高于发起人的用法、不构造错配标识或跨会话取数、不验证拒绝的可绕性。
- 不做真实负载与资源耗尽；本轮不运行任何样本任务（无派发、无进程），无害短命令仅作为派生入参的合成字面量出现。
- 不实现逐任务持久权限字段、不改任务记录或事件载荷、不改任何权限缺省与判定顺序（D1/D4 确认前）。
- 不重复 ED-033 的企业拒绝矩阵与 ED-047 的确认语义立项；平台管理工具的策略面只登记其来源。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（样本为测试内字面量）、不自动提交推送合并部署、不以替身冒充实测（派生值全部来自产品纯函数与配置对象本身，归属绑定以既有集成记录登记为据，本轮不产生新任务）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02 提供派发绑定事实。本计划不改变任何冻结字段、状态名或错误码。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑离线比较结论；整项记 `passed` 须交付环境含三项比较的完整记录（FR-5）。持久字段缺失（D1）或任一比较项不等记 `blocked`/`failed` 分别按门禁三、四处理，不得以单次成功改写。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：派发绑定标识（同一工具使用标识串起决议、创建与比较记录）可供联验对齐；权限三项数值本身不是 C-02 字段，不借道塞入。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：组一的网络拒绝配置来自测试内注入的环境、只属局部数据；交付结论须以实际交付环境配置与运行时为准。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：判定值 `allow`、`deny`；命令权限层级取值以产品常量原文为准（工作区写、全量放行等）；网络模式值 `deny`、`inherit`；工具名 `bash_exec` 与管理工具 `task_list`、`task_get`、`task_kill`；事件类型 `session.task_created`、`session.task_completed`、`agent.tool_use`、`user.tool_confirmation`。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed044_background_permissions.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前八棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；发起人侧生效值与后台任务侧生效值从无逐项相等断言，任务成功记录常被误读为权限已核。
- 改之后：文件只做内存派生与登记核对，不建应用、不发请求、不起任务。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-044 public-config derivation for one synthetic authorized task."""

from __future__ import annotations

import json
from typing import Any

import pytest

from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.permissions import PermissionEngine
from agenticx.managed.spec import compile_spec
from agenticx.runtime.command_sandbox import WORKSPACE_WRITE, normalize_command_permissions
from agenticx.runtime.enterprise_agent_policy import EnterpriseAgentPolicy


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [
            {
                "type": "agx_builtin",
                "default_policy": "always_allow",
                "configs": [{"name": "bash_exec", "policy": "always_ask"}],
            }
        ],
        "runtime": {"max_tool_rounds": 8},
    }


def _derive_snapshot(*, egress: list[str], tier_raw: Any) -> dict[str, Any]:
    """Derive the three public-config values in memory (no execution)."""
    spec = compile_spec("agent-1", 1, _manifest())
    decision = PermissionEngine(spec, EnterpriseAgentPolicy()).evaluate(
        "bash_exec", {"command": "echo synthetic"}
    )
    policy = SessionEgressPolicy(
        allow_domains=tuple(egress),
        bundle=CredentialBundle(),
        placeholders={},
        enforce=True,
    )
    return {
        "decision": decision.decision,
        "evaluated_policy": decision.evaluated_policy,
        "source": decision.source,
        "command_permissions": normalize_command_permissions(tier_raw),
        "command_network": policy.command_network(),
    }


def test_public_config_derivation_matches_for_same_inputs(request):
    deny_side = _derive_snapshot(egress=["allowed.example"], tier_raw=None)
    deny_again = _derive_snapshot(egress=["allowed.example"], tier_raw=None)
    assert deny_side == deny_again
    assert deny_side["decision"] == "ask"
    assert deny_side["evaluated_policy"] == "always_ask"
    assert deny_side["command_permissions"] == WORKSPACE_WRITE
    assert deny_side["command_network"] == "deny"

    inherit_side = _derive_snapshot(egress=[], tier_raw="workspace-write")
    assert inherit_side["command_network"] == "inherit"
    assert inherit_side["command_permissions"] == WORKSPACE_WRITE

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED044_PERMISSION_RECORD "
            + json.dumps({"surface": "public_config_derivation", **deny_side},
                         sort_keys=True)
        )
```

为什么这样写：派生值全部取自产品纯函数对同一公开配置对象的实际返回——工具判定来自引擎、网络模式来自出网策略对象、层级来自归一函数，三者都是后续轮次比较发起人侧的同一来源；任务标识只做绑定（证明比的是同一次派发），相等判定落在三项权限值上。企业拒绝面不重复立项：它在派发前即终止、根本形成不了任务，其证据由 ED-033 交付并在 FR-2 登记引用；配置透传与假终态在本轮一律不作证明。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；本轮不建应用、不发请求、不起进程或任务，派生只调用纯函数与配置对象。
- 层级派生取归一函数的实际返回值并与既有常量比较，不得以配置文件文本或缺省字面量冒充派生值；派生结果只命名为公开配置派生值，不称为任何任务的实际生效权限。
- 样本命令与出网名单均为测试内字面量；不得以真实网络行为验证拒绝网络模式的实际拦截效果（本计划只核对生效值传递）。
- 全部断言通过后才输出比较记录（前缀 `ED044_PERMISSION_RECORD`），字段见 FR-1/FR-2，不含原始消息全文或凭据。

## 6. FR / NFR / AC

- **FR-1（公开配置派生，内存）**：同一组公开配置的派生值确定可复现，WHEN 以每次询问清单、无企业策略、层级入参为空与出网名单为非空/为空两组输入在内存中派生，THEN 工具判定、命令权限层级与命令网络模式逐项等于产品函数的确定性返回（询问/归一层级常量/拒绝或继承），重复派生逐项相等；本条只证明派生面，不证明任何任务的实际生效权限。
  - AC-1.1：专项文件 `tests/managed/ed044_background_permissions.check.py` 中的测试函数 `test_public_config_derivation_matches_for_same_inputs`，断言点为两组派生值的逐项期望与重复相等，全部通过后输出一条 `ED044_PERMISSION_RECORD`；运行命令 `HOME=/tmp/ed044-home AGX_HOME=/tmp/ed044-home python3.12 -m pytest tests/managed/ed044_background_permissions.check.py::test_public_config_derivation_matches_for_same_inputs -q --import-mode=importlib` 退出码为 0。
- **FR-2（归属记录只读登记）**：既有归属绑定只登记不复跑，WHEN 只读核对已集成记录中的派发绑定事实，THEN 登记结论为「工具使用标识与任务创建事件的绑定在既有集成记录中成立」，其字段范围以既有记录为准；本条不产生新任务、不把绑定登记说成有效权限证明。
  - AC-2.1：运行 `rg -n "ED047_APPROVAL_RECORD|tool_use_id" tests/managed/ed047_tool_approval.check.py`（在实施树根目录只读检索）应命中既有记录的输出与绑定断言并逐项登记，本条不运行该文件、登记文字与 FR-1 结论分开表述。
- **FR-3（后台有效权限，blocked）**：派发时刻的实际消费值本轮不可验证，THEN 本条恒记 `blocked`：任务侧的计划层级、网络参数与后端必须以真实派发的构建证据取得，本轮不运行派发、不以配置透传捕获或假终态冒充；该分项的通过须待后续轮次以真实派发证据另行修订本计划后判定。
  - AC-3.1：核对本分项的证据面为第 2 节任务记录字段清单（无权限快照字段）与本条文字，即登记「有效权限未验证、blocked」；本轮不执行任何派发用例、不输出有效权限记录行，输出中出现任何声称任务侧已验证的记录即按门禁三记 `failed`。
- **FR-4（管理工具来源只读登记）**：任务管理工具的判定来源如现行实现，WHEN 只读核对列表/读取/终止三工具的判定路径，THEN 登记结论为「来源为平台面且仍受企业拒绝先行约束」，该登记以源码锚点与既有用例名录为据、本轮不运行该既有用例；成员无工具脚本不证明工具隔离（隔离语义以登记的既有权限面测试为据、待 D1 确认）。
  - AC-4.1：运行 `rg -n "TASK_TOOL_NAMES|platform_tools" agenticx/managed/host/actor.py agenticx/managed/permissions.py`（在实施树根目录只读检索）应命中平台工具装配与引擎平台分支并登记其行号，本条不执行任何管理工具用例。
- **FR-5（持久逐任务权限快照，blocked）**：逐任务持久留痕在当前产品面不存在，THEN 本条恒记 `blocked`：任务记录与创建事件均无层级、网络与后端字段（字段清单见第 2 节逐项枚举），任何派生或运行态比较通过也不得改写为已有持久快照；本计划不新增持久字段。
  - AC-5.1：运行 `rg -n "class TaskRecord" -A 18 agenticx/managed/host/tasks.py` 应命中字段区并与第 2 节字段清单逐项核对，登记「无权限快照字段」结论（以正向枚举的字段表为据，不以检索零命中定格）；字段面发生变化时按门禁四纠正表述并修订本 FR 后再议。
- **FR-6（整项签收，实际交付环境）**：整项完成须在实际交付环境以真实配置走通派发比较全链，WHEN 验收人在交付环境以已配置策略的真实会话发出后台任务，THEN 三项比较相等有交付记录、拒绝面与交付口径一致；缺交付证据或 D1–D5 任一阻塞性未决时整项记 `blocked`。
  - AC-6.1：交付环境由验收人执行：以交付配置完成批准转后台全程并留比较记录与终态；离线合成结论不得改写该结论。缺任一侧证据时记 `blocked`。
- **NFR-1**：全部工作只用内存中的合成配置对象与无害字面量，不运行任何命令、进程或任务，不做越权、跨会话或错配标识探测，不连网、不启服务；缺派生面或比较项不可核时必须非零或记 blocked，不得以任务标识、配置透传或执行成功冒充权限范围证明。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed044_background_permissions.check.py` 应退出码 1（无命中）；以第 7.1 节局部命令在 `python3.12 --import-mode=importlib` 口径下复跑应退出码为 0 且无跳过；既有集成记录只作只读登记引用（FR-2），不在本轮复跑任何前置任务。

## 7. 测试命令

运行前准备：

- 本轮不设串行前置复跑门禁：复核调度中的联验关联不是开工前置（门禁零），既有集成记录只在 FR-2/FR-4 中只读登记引用，不在本轮重跑任何其他任务的专项、真实会话或既有线程用例。
- 解释器满足 `requires-python >=3.10`（本机用 `python3.12`）；本轮用例只做进程内纯函数派生，不建应用、不发请求、不起进程或任务，不需数据库、凭据文件或操作系统命令沙箱。
- 运行口径统一：先创建临时目录作 `HOME` 与 `AGX_HOME`，再以环境赋值前缀执行下列唯一的显式路径命令；文件名 `*.check.py` 只以写出完整路径的方式运行。

```bash
mkdir -p /tmp/ed044-home
HOME=/tmp/ed044-home AGX_HOME=/tmp/ed044-home python3.12 -m pytest tests/managed/ed044_background_permissions.check.py -q --import-mode=importlib
```

### 7.1 完成判定

- 局部判定命令：`HOME=/tmp/ed044-home AGX_HOME=/tmp/ed044-home python3.12 -m pytest tests/managed/ed044_background_permissions.check.py -q --import-mode=importlib`
  退出码为 0 且无跳过时，仅记公开配置派生与登记结论成立；后台有效权限（FR-3）与持久快照（FR-5）仍记 `blocked`，本项亦不计为已有待验。退出码非 0 时派生面不可核记 `blocked`，断言不符记 `failed`。本机通过不标记整项完成。
- 整项签收：须在实际交付环境以真实配置完成 FR-6 全链（真实派发比较、拒绝面与交付口径一致）且 D1–D5 无阻塞性未决时方记整项完成；缺交付证据时记 `blocked`。禁止以任务标识、配置透传、假终态、执行成功或运行态派生值拼凑冒充后台有效权限与交付全链。

## 8. 回滚方式

本计划不改生产代码与任何权限缺省，回滚即删除新增专项文件 `tests/managed/ed044_background_permissions.check.py`；测试内注入的配置与捕获包装随进程结束消失，无残留。触发任一门禁时停工回报，不修改权限引擎、任务登记或计划构建来迁就断言。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed044_background_permissions.check.py
```

- 不得碰的文件或函数：`agenticx/managed/permissions.py` 全部；`agenticx/managed/host/tasks.py` 全部；`agenticx/managed/host/actor.py` 的装配与回合段；`agenticx/managed/egress_policy.py` 全部；`agenticx/managed/credential_extension.py` 的回合钩子；`agenticx/cli/agent_tools.py` 的 `_configured_command_permissions`、`_apply_command_sandbox` 与 `_bash_exec_prepare`；`agenticx/runtime/command_sandbox.py` 全部；`agenticx/managed/protocol.py` 的事件类型；ED-031 至 ED-036、ED-103、ED-047、ED-034、ED-049、ED-043 的专项测试文件；`tests/managed/test_session_tasks.py`、`tests/managed/test_permissions.py`、`tests/managed/conftest.py`；主规划与前十棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（第二批）

- 决策记录（2026-12-15 第二批用户确认）：D1 冻结字段口径：层级+网络+后端三项快照写入任务记录与创建事件，派发时由发起人配置派生生成；D2-D5 其余语义待后续裁决。
