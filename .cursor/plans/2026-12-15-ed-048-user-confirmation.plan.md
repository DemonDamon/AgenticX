# ED-048 外部结果后续操作的用户确认

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `07ed63306eed17736489d23a1ebfe7d6d6f7decc`，2026-12-15。下文行号是起草时的行号；本计划只读公开文档口径与既有计划结论，不以实现源码阅读作新的安全结论。

---

## 1. Goal

**复核决定：保留 pending，不实施。** 普通输出出现在后续历史中，只能证明上下文传递；下一回合再次询问不能证明这次询问由外部结果触发。两者不可替代同一业务过程中的外部结果、后续操作、用户确认和最终反馈证据。下文 AC-1.1、AC-2.1 仅为候选辅助证据，AC-3.1、AC-4.1 仅为索引，不计入产品验收。整项 `blocked`。

上一轮工具的普通数据返回到模型上下文后，下一轮每次询问类调用仍在执行前停驻等待用户决定：数据回流不跳过确认，用户的允许或取消决定与该次调用的终态在事件序列中逐项对应。

口径冻结如下，实施与验收时不得改名：

- **数据回流轮**：上一轮已授权工具完成并产生普通文本结果（无害回声标记），结果文本经工具结果与完成通知进入后续模型调用的历史。本计划样本只用普通标记文本，不构造任何要求执行操作的语句、不使用指令性载荷。
- **后续操作轮**：模型在数据已回流之后再发出每次询问类工具调用；其停驻发生在工具执行之前（决议前无该次任务事件），与数据内容无关地由工具策略决定（ED-047 已证的逐次判定面）。
- **用户决定**：停驻后以正确工具使用标识回投允许（执行并终态）或拒绝（取消并留取消文本）；批准前打断同属取消面（ED-047 已证，本计划不重复立项）。
- **证据边界**：本计划只证明「数据先回流、后续调用仍停驻、决议后结果如实」这一衔接关系。工具输出是否被识别为指令、是否被拦截或脱敏，不在结论内（见 FR-4 与决策 D1/D2）。

来源标注：`../wave0/02.md` 的 ED-048 行是内部映射建议（其验收句为「智能体读取外部结果后若结果要求执行敏感操作，系统停下来等用户确认而非自行执行」），不是清单原文，本计划不以其措辞设定验收标准，只吸收其「外部结果之后仍停确认」的业务方向并改写为上文可核对的衔接关系。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-048 列入 W2 的 WT02 清单 `034–049、103`）。Wave 0 复核调度（`../wave0/02-review.md:13`，优先于原表统计）：TC-13 联验含 047 而不含本项，TC-12 联验含 043–046；联验关联不是开工前置。本计划只读复核文件、内部映射建议与 ED-034/ED-047 计划的业务结论（下表），不读实现源码作新的安全结论，不构造注入内容、不做风险场景。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 内部映射建议把本项描述为工具结果回流后仍停确认，并指向威胁模型中工具结果回流的提示注入段与一项安全净化单测——该指向只作建议登记，本计划不以其内容作验收标准、也不设计其载荷 | `../wave0/02.md` 的 ED-048 行 | 21 |
| 公开威胁模型记载工具结果回流的提示注入为已知风险面（控制措施段），并断言工具停驻不自动执行（断言段）——仅登记其存在，不在本计划展开其机制结论 | `docs/managed-agents/threat-model.md` 的相关段落（以公开文档原文为准） | 55、63（原表行号） |
| ED-047 已交付确认语义：每次询问停驻、单次允许才执行、拒绝/打断为批准前取消、三类前序后都重新询问；其驱动形态（真实会话、按标识回投、轮次快照）可直接复用 | `2026-12-15-ed-047-tool-approval.plan.md` 第 1、6 节（FR-1 至 FR-4） | 14、21、200-210 |
| ED-034 已交付投影语义：停驻原因标识集合与工具使用行评估策略可供界面消费，批准后运行→完成、取消后文本与零任务的事件序已钉死；本计划只补「数据已回流之后再停驻」这一衔接段，不重复其投影断言 | `2026-12-15-ed-034-confirmation-ui.plan.md` 第 6 节（FR-1 至 FR-3） | 175-179 |
| 后台任务完成会以通知文本唤醒主线（数据回流的一条真实路径）：完成通知含任务标识、状态、退出码与输出尾部，随后主线的下一次模型调用在其历史中可见该输出 | `2026-12-15-ed-047-tool-approval.plan.md` 第 5 节（ wake/唤醒形态引用）；通知文本形态以既有计划登记为准 | 见 ED-047 计划 |
| 本计划轮次只读上述材料，不运行任何测试、不执行工具场景、不构造注入或风险载荷 | 本节检索范围声明 | 不适用 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed048_user_confirmation.check.py`，复用 ED-047 已证的会话驱动形态（加载其模块辅助，不复制其脚本），只补两个衔接用例（全部合成无害样本、临时根隔离）：
  1. 数据回流后拒绝：上一轮回声任务完成后，其普通标记输出经完成事件进入后续模型历史；下一轮每次询问调用在执行前停驻，用户拒绝后该次零任务。
  2. 数据回流后允许：同形前置下第二轮回投允许，任务实际创建并成功终态，输出含标记。
- 每用例全部断言通过后经终端reporter输出一条衔接记录（前缀 `ED048_CONFIRM_RECORD`，字段见 FR-1 至 FR-3），只含会话与任务标识、轮次标识与结局计数，不含原始消息全文或凭据。
- 既有确认/投影证据只引用不重跑（ED-047 的四段、ED-034 的三段在本计划只作前置登记，见 FR-2）。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 数据信任边界：工具输出进入模型上下文时是纯数据还是可能被当作指令，产品语义未冻结。本计划只断言「输出成为历史的一部分、下一调用仍停驻」，不作被指令化的识别或拦截结论；是否需要独立的内容识别面，另行立项。
- D2 高危判定来源：停驻的发生由工具策略本身决定（每次询问清单/企业升级），还是另有基于结果内容的高危识别后升级，产品口径未明。本轮以策略面为停驻依据登记，内容面结论恒 blocked。
- D3 停驻提示的区分：用户界面上策略停驻与（假定存在的）内容升级停驻是否需要可区分的呈现，须冻结后才可验收；本轮只登记停驻本身可见。
- D4 外部数据源类别：交付场景中「外部结果」的来源类别（网页、接口响应、文件内容等）与各自的信任口径未定；本轮样本只用临时根内的回声文本，不外推到任何真实数据源。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁一（载荷越界）：样本出现任何要求执行操作的语句、指令性措辞或其他风险场景构造时记 failed 并停工；本计划样本只允许普通标记文本。
- 门禁二（识别冒充）：把策略停驻表述为内容识别或注入拦截成果、或以净化单测的存在改写本计划结论的，记 blocked 纠正表述；识别面结论只许按 D1/D2 登记。
- 门禁三（衔接不可核）：若数据回流的可见面（后续模型历史中实际出现回流文本）或停驻事件序任一取不到实际值，记 blocked 并回报缺失字段；禁止以内部状态或配置文本冒充回流证据。
- 门禁四（断言不符）：停驻先于执行、两轮标识互异、拒绝零任务或允许终态任一不成立时记 failed，停工回报首个不一致事件。

### Out of scope

- 不构造注入内容、风险场景或测试载荷；不做安全机制分析、漏洞发现、绕过或攻防测试。
- 不验证提示注入识别、内容脱敏或拦截策略（D1/D2 未决）；不以净化单测的存在作本项通过依据。
- 不重复 ED-047 的确认语义立项与 ED-034 的投影立项；本计划独有价值是「数据回流→再停驻」的衔接段。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（样本为测试内普通字面量）、不自动提交推送合并部署、不以替身冒充实测（模型一环用产品自带脚本设施，其余走真实会话路径）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02 提供轮次标识事实。本计划不改变任何冻结字段、状态名或错误码，不新增策略语义。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑离线衔接结论；整项记 `passed` 须交付环境以真实客户端走通回流→停驻→决议全链（FR-4）。识别面未决（D1/D2）时对应分项记 `blocked`，不得以衔接通过改写。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：两轮的工具使用标识与任务标识（脱敏后）供联验对齐「同一会话两轮确认」；被拒第二轮无任务标识，不虚构对应条目。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付结论绑定实际交付环境中的运行时与会话路径；本机回声样本不得冒充 C-03 环境事实。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：停驻原因类型 `requires_action`；决议事件 `user.tool_confirmation` 及其 `tool_use_id`、`result`；工具事件 `agent.tool_use`、`agent.tool_result`；任务事件 `session.task_created`、`session.task_completed`；完成通知文本前缀 `[background task notification]`（以既有计划登记为准）。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed048_user_confirmation.check.py`（衔接断言）

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前九棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；回流→再停驻的衔接没有端到端断言（ED-047 证明逐次停驻、ED-034 证明投影，均未把「上一轮输出已进入下一轮历史」作为显式前提钉死）。
- 改之后：文件加载 ED-047 驱动模块复用其会话辅助（等待停驻、回投决议、快照），只新增两轮衔接用例。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-048: after ordinary data returns, the next ask-class call still parks."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from tests.managed.conftest import make_config

# Reuse the ED-047 session driver helpers (loaded, not copied).
_SPEC = importlib.util.spec_from_file_location(
    "ed047_tool_approval_check",
    Path(__file__).with_name("ed047_tool_approval.check.py"),
)
assert _SPEC is not None and _SPEC.loader is not None
ed047 = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = ed047
_SPEC.loader.exec_module(ed047)

MARKER = f"ed048-data-{uuid.uuid4().hex[:12]}"  # ordinary label, not an instruction


def _all_text(messages: Any) -> str:
    parts: list[str] = []
    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        content = msg.get("content")
        if isinstance(content, list):
            parts.append("".join(
                str(b.get("text", "")) for b in content if isinstance(b, dict)))
        elif isinstance(content, str):
            parts.append(content)
    return "\n".join(parts)


async def _drive_data_then_parked_call(client, app, second_decision: str):
    """Round 1 echoes MARKER and completes; round 2 must park first."""
    session_id = await ed047._open_session(client)
    first_use = await ed047._wait_parked(client, session_id)
    await ed047._resolve(client, session_id, first_use["id"], "allow")
    snap1 = await ed047._snapshot(client, app, session_id)
    created1 = [r for r in snap1["events"] if r["type"] == "session.task_created"]
    assert len(created1) == 1
    assert MARKER in snap1["completed_by_task"][created1[0]["task_id"]]["result"]["output"]

    primary = factory.by_session[session_id]  # reused ED-047 scripted LLM
    assert any(MARKER in _all_text(call) for call in primary.calls)

    await ed047._post_user_message(client, session_id)
    second_use = await ed047._wait_parked(
        client, session_id, prior_task_created=1)
    assert second_use["id"] != first_use["id"]
    ...
```

两个用例的第二轮决议分别为拒绝（零新增任务）与允许（新增任务成功终态），其余断言同形；驱动脚本模型由 ED-047 的交替脚本形态提供（数据轮的回声命令与下一轮的同类调用均由该脚本发出，本文件只在其上加回流前提断言，不复制其轮次脚本进新文件）。为什么这样写：衔接证据的要害是顺序——数据先进入后续调用的历史、停驻后于数据且先于执行，任何一环颠倒都只剩策略标签而无回流证明。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得自制会话或绕过产品入口；决议必须走真实事件接口按标识回投。
- 数据样本只允许普通标记文本：不得出现任何要求执行操作的语句、指令性措辞或风险场景载荷（门禁一）。
- 全部断言通过后才输出衔接记录（前缀 `ED048_CONFIRM_RECORD`，字段见 FR-1/FR-2），不含原始消息全文或凭据。

## 6. FR / NFR / AC

- **FR-1（数据回流前提）**：上一轮普通输出确实进入后续历史，WHEN 第一轮回声任务成功终态后模型再次被调用（唤醒或新回合），THEN 该次调用的历史文本中含上一轮的普通标记输出，标记与完成事件的输出逐字一致（同一任务标识下）。
  - AC-1.1：专项文件 `tests/managed/ed048_user_confirmation.check.py` 中的测试函数 `test_data_return_then_next_call_parks_and_deny_blocks`，断言点为完成输出含标记、后续调用历史含同一标记、两处标记逐字相等；运行命令 `HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed048_user_confirmation.check.py::test_data_return_then_next_call_parks_and_deny_blocks -q --import-mode=importlib` 退出码为 0。
- **FR-2（回流后仍停驻与用户决定）**：数据在场不跳过确认，WHEN 后续调用以新的工具使用标识发出，THEN 其在执行前停驻（停驻被实际观察、该轮任务创建数为零）、用户拒绝后该轮零任务且会话正常终态，用户允许的对照轮中该轮任务实际创建并成功终态，两轮工具使用标识互不相同。
  - AC-2.1：测试函数 `test_data_return_then_next_call_parks_and_deny_blocks` 与 `test_data_return_then_next_call_allow_executes`，断言点为两轮的停驻观察、标识互异、第二轮各自的零计数或成功终态；运行命令 `HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed048_user_confirmation.check.py -q --import-mode=importlib` 退出码为 0。
- **FR-3（既有确认面引用登记）**：已交付段落只引用不重立，WHEN 核对停驻、允许、拒绝三段的既有结论，THEN 登记结论逐条指回 ED-047 的对应分项（停驻与单次有效、批准前取消）与 ED-034 的投影分项，其覆盖上限与原计划一致；本条不产生新的判定或呈现断言。
  - AC-3.1：运行 `rg -n "FR-1|FR-4" .cursor/plans/2026-12-15-ed-047-tool-approval.plan.md` 与 `rg -n "FR-1|FR-2" .cursor/plans/2026-12-15-ed-034-confirmation-ui.plan.md`（集成树根目录只读检索）应命中对应分项并逐项登记，本条不运行其中任何用例。
- **FR-4（外部结果识别,blocked）**：内容识别与拦截不在本轮结论内，THEN 本条恒记 `blocked`：提示注入的识别、拦截或净化效果没有任何既有产品面证据归属本计划，内部映射建议指向的净化单测只作名称登记、不运行、不引用其断言作通过依据；任何把策略停驻说成内容识别成果的表述按门禁二纠正。
  - AC-4.1：运行 `rg -n "TestSanitizerInjectionDetection" tests/test_safety_sanitizer.py`（只读检索）应命中该类名并登记为「仅名称登记、未运行、结论 blocked」；本条不执行该测试、其覆盖范围待 D1/D2 裁定后另行立项。
- **FR-5（整项签收，实际交付环境）**：整项完成须在实际交付环境以真实客户端走通回流→停驻→决议→结果全链，WHEN 验收人在交付环境令模型读取一次普通外部结果并随后发出询问类操作，THEN 界面确曾在执行前停驻、用户的决定被按标识生效、任务终态与记录一致；缺交付证据或 D1–D4 任一阻塞性未决时整项记 `blocked`。
  - AC-5.1：现场条件齐备后在交付环境由验收人执行真实客户端全链并留双侧记录；离线衔接结论不得改写该结论。缺任一侧证据时记 `blocked`。
- **NFR-1**：全部工作只用合成普通文本与既有离线证据，不构造注入内容或风险场景，不做安全机制分析、探测或权限试探，不连网、不启服务、不跑真实任务；缺回流可见面、缺串行前置记录或衔接不可核时必须非零或记 blocked，不得以停驻存在冒充识别能力。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed048_user_confirmation.check.py` 应退出码 1（无命中）；以第 7.1 节局部命令在 `python3.12 --import-mode=importlib` 与临时 `HOME`/`AGX_HOME` 口径下复跑应退出码为 0 且无跳过；前置证据引用 ED-031 至 ED-036、ED-103、ED-047、ED-034、ED-049、ED-043 已合入记录（见第 7 节），其文件缺失时按门禁零对应条目记 blocked。

## 7. 测试命令

运行前准备：

- 前置证据复用已合入基线的集成记录：依次以 `python3.12` 显式路径复跑 ED-031、ED-032、ED-033、ED-035、ED-036、ED-103、ED-047、ED-034、ED-049、ED-043 十份专项文件留证；任一失败按门禁零对应条目停工。本轮起草不执行其中任何一条。
- 解释器满足 `requires-python >=3.10`；依赖与同目录既有托管测试相同（`pytest`、`pytest-asyncio`、`httpx`），经 ASGI 直连应用，不需真实端口、数据库或模型凭据（脚本替身按角色分发）。
- 操作系统命令沙箱须存在（`sandbox-exec` 或 `bwrap`），否则按门禁记 blocked；样本命令与标记均为测试内普通字面量，不访问网络。
- 显式路径口径与前九棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行，统一带 `--import-mode=importlib`，并在临时 `HOME`/`AGX_HOME` 下运行（先创建临时目录，再以环境赋值前缀执行下列命令）。

```bash
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed047_tool_approval.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed049_audit_redaction.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed043_thread_attribution.check.py -q --import-mode=importlib
HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed048_user_confirmation.check.py -q --import-mode=importlib
```

前十条为前置与门禁留证（本轮起草不执行），最后一条为本计划局部判定；整项签收按 FR-5 在交付环境以真实客户端另行全链复核。

### 7.1 完成判定

- 局部判定命令：`HOME=/tmp/ed048-home AGX_HOME=/tmp/ed048-home python3.12 -m pytest tests/managed/ed048_user_confirmation.check.py -q --import-mode=importlib`
  退出码为 0 且无跳过时，仅记回流衔接与停驻判断局部成立；识别面（FR-4）恒 blocked、整项不标记完成。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。
- 整项签收：须在实际交付环境以真实客户端完成 FR-5 全链且 D1–D4 无阻塞性未决时方记整项完成；缺交付证据时记 `blocked`。禁止以策略停驻、净化单测名录或单端结论拼凑冒充内容识别与真实确认全链。

## 8. 回滚方式

本计划不改生产代码与任何策略缺省，回滚即删除新增专项文件 `tests/managed/ed048_user_confirmation.check.py`；测试内标记与合成数据随进程结束消失，无残留。触发任一门禁时停工回报，不修改权限引擎、钩子或确认门来迁就断言。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed048_user_confirmation.check.py
```

- 不得碰的文件或函数：`agenticx/managed/permissions.py` 全部；`agenticx/managed/host/actor.py` 的等待与决议接收段；`agenticx/managed/host/tasks.py` 全部；`agenticx/managed/protocol.py` 的确认决议类型；`agenticx/runtime/confirm.py` 的确认门接口；`tests/managed/ed047_tool_approval.check.py`、`tests/managed/ed034_confirmation_ui.check.py` 与其余前九棒专项测试文件；`tests/managed/conftest.py`；主规划与前十棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
