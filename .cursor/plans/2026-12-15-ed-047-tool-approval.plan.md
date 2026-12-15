# ED-047 工具调用确认与授权撤销

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `4db2b3400fd733345b79815b3b18b2078bdf0475`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

托管会话内一次「每次询问」的工具调用先停在待确认状态，用户允许一次才执行该次调用，用户在批准前拒绝或打断则取消该次调用且不留任务；三种前序（允许、拒绝、打断）之后同类调用都重新询问，只证明确认单次有效。本计划结论严格限定于托管每次询问场景。

口径冻结如下，实施与验收时不得改名：

- **触发确认的工具**：清单策略为每次询问（或经企业询问规则升级为询问）的内置工具调用，本计划只用无害本地工具 `bash_exec`（固定回声标记的短命令）作样本，与 ED-031–036 同一产品会话链。
- **停驻（parked）**：权限钩子在工具执行前发出工具使用事件并等待用户确认决议；会话状态为需确认、工具未执行、无任务登记——这是「确认前不产生副作用」的可观察时刻。
- **允许一次（allow once）**：用户以正确的工具使用标识提交允许决议后，仅该次调用被放行并实际执行；放行不构成后续调用的授权。
- **三者独立，不得混称「撤销」**：①批准前拒绝与批准前打断是**取消**一次待确认请求（拒绝带理由、打断作废等待），此时从未授予过权限，不存在可撤销的对象；②下一次调用重新询问只证明确认**单次有效**（允许、拒绝、打断三种前序后都必须重新停驻，FR-4 逐一断言）；③**主动撤销已授权限**须有真实产品入口才成立，本计划仅把它单列为待证项（FR-6，目前未证、记 blocked）。内部自动清理（每次调用前清槽）、用户拒绝与 `revoke()` 单元测试都不得替代第③项。
- **持续授权的缺席即是结论**：托管路径没有「记住选择」类持久授权面（决策 D1）；任何把一次允许延续到下一次调用的实现或说法，都须按失败处理。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-047 列入 W2 的 WT02 清单 `034–049、103`，且 TC-12/TC-13 联验均含本项）。Wave 0 复核调度（`../wave0/02-review.md:13`，优先于原表统计）：先核对 031/032 的任务、实例与策略标识，再核对 033 的策略判定；与 103 联验管理员下发。策略判定面已由 ED-033 交付，本计划只补确认交互面，不重复判定矩阵。原表对本项的既有线索为授权单测两项与原文口径「授权授予后执行、撤销后拒绝，高危操作默认询问；用户批准一次敏感操作后本次执行，撤销授权后同类操作再次被拦」（`../wave0/02.md` 的 ED-047 行，原文照录、不在此改写）。本计划只在映射层澄清：该口径在托管路径上只能落实为第 1 节的①②两项（批准前取消、再次询问证单次有效）；其③「主动撤销已授权限」所需的产品入口目前未证，单列 FR-6 blocked，不得以①②或内部清理冒充③。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 询问判定先于执行：引擎对每次询问类工具给出询问决定（清单询问或企业询问升级），其余依次为企业拒绝、未列拒绝、先行后询问；自定义工具在引擎层直接放行、不进入确认面 | `agenticx/managed/permissions.py` 类 `PermissionEngine` 方法 `evaluate` | 79-130（询问分支在 111-124） |
| 停驻与放行/阻断在同一钩子内完成：每次调用前先自动清理既有授权槽（内部清槽，非用户发起的主动撤销）；判定为询问时等待用户决议，允许才重新授予该工具的授权并继续执行，拒绝或无决议（中断作废）返回阻断结果与取消文本 | `agenticx/managed/permissions.py` 类 `ManagedPermissionHook` 方法 `before_tool_call`、`_apply_decision`，函数 `_ask_block_reason` | 275-320（撤销在 280、授予在 319）、323-331 |
| 授权槽是单槽瞬时结构并只在单次调用执行窗口内供嵌套确认复用：授权对象一次只保存一个工具名，调用开始即清空，允许后写入本次工具名；会话内确认门只读该槽判断本次嵌套确认是否放行，从不发出线上提示 | `agenticx/managed/permissions.py` 类 `ToolAuthorization`、类 `ManagedConfirmGate` | 197-215、218-255 |
| 主动撤销入口未证：`revoke` 的定义与唯一调用点都在权限钩子内部（每次调用开始时清槽，属自动清理），托管面与用户端检索未见任何供用户撤销已授权限的接口或界面入口（桌面设置中的撤销是凭据层操作，与工具授权槽无关） | `agenticx/managed/permissions.py` 类 `ToolAuthorization` 方法 `revoke`、类 `ManagedPermissionHook` 方法 `before_tool_call`；管理面撤销检索范围（托管路由、桌面与门户源码） | permissions.py:206、280；检索范围见 FR-6 |
| 等待的挂起与唤醒全在会话执行器内：等待在会话锁下登记等待者、发出需确认状态并返回，决议经客户端事件按工具使用标识匹配后唤醒；打断（`user.interrupt`）作废等待并使决议为无，故对应取消文本；等待中无超时字段 | `agenticx/managed/host/actor.py` 类 `SessionActor` 方法 `request_action`（挂起段）、客户端事件接收段对确认决议的标识收集；`agenticx/managed/actions.py` 类 `ActionBroker` 协议对等待的定义 | actor.py:336-355、248-256；actions.py:42-50 |
| 确认决议的线上形态固定：事件类型 `user.tool_confirmation`，字段为被确认的工具使用标识、结果允许/拒绝、可选拒绝理由；允许时携带拒绝理由会被协议校验拒绝（作为合法业务输入边界记录，不作探测用例） | `agenticx/managed/protocol.py` 类 `UserToolConfirmation` 及其校验器 | 181-191 |
| 运行时集成层已有四项先例且均在钩子/假代理层验证：允许后执行、拒绝后阻断、等待中打断取消、每次调用都重新询问（无粘性允许）；其驱动填入的是预置决议而非真实会话事件流，本计划要在真实会话 HTTP 路径上补齐停驻可观察时刻与决议回投 | `tests/managed/test_permission_runtime_integration.py` 测试 `test_always_ask_allow_executes_tool`、`test_always_ask_deny_blocks_tool`、`test_interrupt_while_waiting_returns_cancelled`、`test_no_sticky_allow_each_call_asks` 与其假代理装配 | 187、216、253、276 |
| 界面侧的停驻状态真实存在：桌面端在需确认状态下阻断输入框，门户侧同样以该状态驱动回复；但向用户展示哪个工具使用事件、按钮如何组装决议，各端实现不一，本计划只把它列为待确认的界面证据面（决策 D4），不以渲染断言代替服务端语义 | `desktop/src/components/managed/ManagedChatPane.tsx` 的需确认分支；`enterprise/apps/web-portal/src/lib/ma-transcript-map.ts` 的状态映射；`desktop/src/components/managed/ManagedTranscript.test.tsx` 的状态用例 | ManagedChatPane.tsx:244-252；ma-transcript-map.ts:15；ManagedTranscript.test.tsx:82、110 |
| 个人模式另有确认门与权限设置面（「每次询问/白名单放行/全部自动执行」等桌面设置），其授权持久语义与托管路径不是同一对象；本计划不越界宣称两面同义，个人模式的跨面口径列为决策 D5 | `agenticx/runtime/confirm.py` 的确认门接口（托管侧由 `ManagedConfirmGate` 替换实现）；桌面设置文案在语言包中的权限分组 | confirm.py（接口面）；desktop 语言包权限分组（检索范围） |
| 专项只以显式完整路径运行（`*.check.py` 不匹配默认收集模式），解释器须满足 `requires-python >=3.10`；本计划轮次只读源码，不启动服务、不连网、不登录真实账号 | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed047_tool_approval.check.py`（真实会话路径，合成业务流程）：清单策略为每次询问的 `bash_exec` 经脚本模型在两轮中各发出固定无害回声命令，逐轮观察停驻、回投决议（允许一次、拒绝带理由、等待中打断），并在允许、拒绝、打断三类前序之后各自断言同类调用再次请求时重新停驻。每轮全部断言通过后经终端reporter输出一条审批记录（前缀与字段见 FR-1 至 FR-4），不含命令参数细节原文以外的敏感内容（命令本身是测试内固定字面量）、不含原始消息全文或凭据。
- 复用既有先例：引擎单测与钩子集成测试只复跑取证，不新增其断言面；会话驱动、事件轮询、任务与进程快照沿用 ED-031–033 同形辅助。
- 界面停驻状态只以既有桌面测试复跑登记为界面证据面，不新增界面断言（见 FR-5 的上限说明）。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 持续授权形态：托管路径是否存在跨调用/跨回合/永久的「记住选择」面，记忆范围与撤销入口为何。若产品要求记住选择，须先冻结其存储、范围与撤销语义再立项；当前事实是没有此面（单槽瞬时授权），一次允许后再次询问是现行正确行为，不得改判为缺陷或擅自实现记忆。与之配对的**主动撤销已授权限入口**同样未证（FR-6 单列 blocked）：退出当前等待的拒绝/打断、每次调用前的自动清槽、内部 `revoke()` 单测均不得替代该入口的证据。
- D2 等待超时：停驻等待目前无超时字段，只能靠决议或打断退出。是否引入超时、超时后按拒绝还是按中断呈现，须确认；确认前不设等待期限断言。
- D3 拒绝理由的展示与长度界：拒绝理由原样进入工具结果并回流模型上下文，其长度上限、前端展示与脱敏要求未见冻结口径；本计划只断言其业务子串存在，不校验长度政策。
- D4 界面决议组装：各端（桌面、门户）由哪个组件把停驻工具使用事件渲染为可操作确认、决议标识如何取自事件，须以现行实现为准逐项核对；实现不一致处记为界面缺口，不在本计划内统一。
- D5 跨面同义：个人模式的权限设置（含放行白名单与全部自动）与托管确认是否同名异义、是否需要一致语义，待产品口径确认；本计划结论严格限定托管路径。
- D6 多工具并发停驻：同一回合多个询问工具并行到多个工具使用标识时停驻集合与逐个决议的顺序，原文未定；本计划只用单工具顺序流，多工具并发待确认后另立。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-031 至 ED-036 任一产品层专项文件不存在、或显式路径复跑未通过时记 blocked；ED-034 的确认停驻语义与 ED-045 的判定优先级不在本计划重立。
- 门禁一（产品链前置）：复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done` 与 `test_interrupt_cancels_tasks_and_no_wake`；任一失败记 blocked。
- 门禁二（停驻不可观察）：若会话在决议前已执行工具、或停驻状态与工具使用标识在事件流中不可核（路径先例：`app.state.ma.service._actors` 与会话查询接口的停驻原因字段），记 blocked；待补证位置是钩子的等待段与会话状态机，禁止以最终结果倒推停驻存在。
- 门禁三（决议关联漂移）：若决议的工具使用标识匹配方式或工具结果的阻断文本已变更，记 blocked 并按新锚点修订本计划；禁止在测试中按工具名模糊匹配冒充逐次关联。
- 门禁四（持久授权被误判）：若实测发现一次允许后同类调用不再询问，记 failed（与 D1 的现行事实冲突）并停工回报，不得改写预期迁就实现；反之亦然，任何「记住选择」的新增面须先确认 D1 再立项。把批准前拒绝/打断、每次调用前的自动清槽或内部 `revoke()` 单测表述为「主动撤销已授权限」入口的，记 blocked（对应 FR-6 未证项），不得据此宣称撤销能力成立。
- 门禁五（断言不符）：拒绝、打断、再次询问任一断言不成立时记 failed，停工回报；禁止修改权限引擎、钩子或确认门产品代码来让断言变绿。

### Out of scope

- 不做攻击、规避、漏洞发现与权限探测：不构造错配标识回投、不尝试让未决调用被执行、不验证拒绝的可绕性。
- 不执行任何真实敏感操作：样本命令只做临时目录内回声，确认对象为无害合成工具调用；不连网、不登录、不使用真实账号或数据。
- 不实现「记住选择」、不引入确认超时、不统一桌面与托管语义（D1/D2/D5 确认前）。
- 不验证企业拒绝与每次询问的优先级矩阵（ED-045）、不验证自定义工具跳过确认的例外语义（引擎明示例外，仅在证据表登记）、不验证多工具并发停驻（D6）。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（拒绝理由样本为测试内字面量）、不自动提交推送合并部署、不以替身冒充实测（决议回投走真实会话事件接口，脚本模型只替代模型一环）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02 提供确认标识与轮次事实。本计划不改变任何冻结字段、状态名或错误码。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑托管路径离线结论；整项记 `passed` 须交付环境含真实界面确认在内的全链证据（FR-5）。决策未确认项涉及的结论逐项记 `blocked`，不得以服务端语义通过改写界面与持久授权结论。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：停驻工具使用标识、决议事件与任务标识（允许后产生）是跨端核对「同一确认在换端仍可决议」的原始事实；被拒绝的调用无任务标识，不得在记录中虚构终态一一对应关系。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付结论须绑定实际交付环境的运行时与界面端实现；离线合成会话与既有界面状态用例不得冒充交付界面证据。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：决议事件 `user.tool_confirmation` 及其字段 `tool_use_id`、`result`、`deny_message`；停驻状态原因类型 `requires_action`；工具事件 `agent.tool_use`、`agent.tool_result`；判定值 `allow`、`deny`；阻断文本类别子串（业务错误文本中的）`tool use denied by user`、`interrupted while waiting for confirmation`；中断事件 `user.interrupt`。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed047_tool_approval.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前六棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；确认语义只有引擎单测与钩子集成层先例，真实会话 HTTP 路径上「停驻可观察—回投决议—再次询问」没有端到端断言。
- 改之后：文件包含会话驱动（参数为决议序列）、停驻等待辅助、决议回投辅助与四个用例。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-047 tool approval: park, allow once, deny, interrupt, re-ask."""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from tests.managed.conftest import make_config

PROBE_COMMAND = "sleep 0.2; echo ed047-probe-ok"
PROBE_MARKER = "ed047-probe-ok"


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


def _factory() -> PerSessionScriptFactory:
    return PerSessionScriptFactory(
        [
            ScriptStep("", [tool_call("bash_exec", {"command": PROBE_COMMAND, "run_in_background": True}, "c1")]),
            ScriptStep("first done"),
            ScriptStep("", [tool_call("bash_exec", {"command": PROBE_COMMAND, "run_in_background": True}, "c2")]),
            ScriptStep("second done"),
        ]
    )
```

停驻观察与决议回投辅助（沿用 ED-031 同形轮询，新增停驻谓词）：

```python
async def _wait_parked(client, session_id, *, timeout: float = 15) -> dict[str, Any]:
    """Return the pending tool_use row once the session parks on it."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        events = await _events(client, session_id)
        uses = [r for r in events if r["type"] == "agent.tool_use" and r.get("name") == "bash_exec"]
        session = (await client.get(f"/ma/v1/sessions/{session_id}")).json()
        reason = session.get("stop_reason") or {}
        if uses and reason.get("type") == "requires_action":
            # still parked: no task may exist before the resolution
            assert not [r for r in events if r["type"] == "session.task_created"]
            return uses[-1]
        await asyncio.sleep(0.05)
    raise AssertionError("session never parked on a bash_exec tool_use")


async def _resolve(client, session_id, tool_use_id: str, result: str, deny_message=None):
    event: dict[str, Any] = {
        "type": "user.tool_confirmation",
        "tool_use_id": tool_use_id,
        "result": result,
    }
    if deny_message is not None:
        event["deny_message"] = deny_message
    posted = await client.post(
        f"/ma/v1/sessions/{session_id}/events", json={"events": [event]}
    )
    assert posted.status_code == 200, posted.text
```

四个用例各自的驱动与期望（一轮或两轮，逐条断言见第 6 节）：允许轮次观察停驻后回投允许并等任务终态；拒绝轮次回投带理由的拒绝；打断轮次在停驻时回投 `user.interrupt`；重询轮次以三个独立会话分别走「允许后再次请求」「拒绝后再次请求」「打断后再次请求」三条前序链，每条都在第二次请求执行前实际观察到新的停驻与新的工具使用标识，此后才回投决议。每次回投使用的标识都逐字取自当轮停驻观察到的工具使用行，绝不凭工具名猜测（决议关联失败即是门禁三的失败信号）。为什么这样写：停驻时刻是「确认前零副作用」的唯一可观察窗口，必须在回投之前钉死；三类前序各自的再次询问断言（新工具使用标识、新的停驻原因事件）是单次授权语义的直接证据，不能以「第二次也成功了」替代，也不能只测允许后重询。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得自制会话或绕过产品入口；决议必须走真实事件接口按标识回投。
- 不构造任何真实敏感操作：命令固定为临时根内的回声短命令；拒绝理由为测试内无害字面量。
- 观察进程登记与任务列表必须在应用关停前快照；审批记录只在对应轮次全部断言通过后输出（前缀 `ED047_APPROVAL_RECORD`，字段见 FR-1 至 FR-4），不含原始消息全文与凭据。

## 6. FR / NFR / AC

- **FR-1（本机局部回归）**：允许一次后该次调用执行，WHEN 会话在停驻状态收到与停驻工具使用标识匹配的允许决议，THEN 该次调用的后台任务被创建并以成功终态收口、退出码与实际进程退出码一致且输出含固定标记，决议之前无任务事件，全部断言通过后输出一条审批记录。
  - AC-1.1：专项文件 `tests/managed/ed047_tool_approval.check.py` 中的测试函数 `test_allow_once_executes_parked_bash_task`，断言点为停驻时零任务事件、回投后任务创建与完成事件各一且标识关联、终态成功与标记输出、审批记录字段齐全；运行命令 `python3.12 -m pytest tests/managed/ed047_tool_approval.check.py::test_allow_once_executes_parked_bash_task -q` 退出码为 0。
- **FR-2（本机局部回归）**：带理由的拒绝阻断该次调用，WHEN 停驻时以正确标识回投拒绝决议并附测试用拒绝理由，THEN 工具结果文本含用户拒绝类别子串与该理由、任务创建与完成事件均为零、任务管理器无进程登记、任务列表为空，会话正常回到终态。
  - AC-2.1：测试函数 `test_deny_blocks_parked_bash_task_without_task`，断言点为上述四项零计数、拒绝子串与理由子串、会话终态；运行命令 `python3.12 -m pytest tests/managed/ed047_tool_approval.check.py::test_deny_blocks_parked_bash_task_without_task -q` 退出码为 0。
- **FR-3（本机局部回归）**：等待中打断作废该次调用，WHEN 会话停驻期间回投中断事件，THEN 工具结果含中断等待类别子串、任务创建与完成事件均为零、进程登记与任务列表为空，会话正常回到终态。
  - AC-3.1：测试函数 `test_interrupt_while_parked_cancels_without_task`，断言点为中断子串、上述零计数与终态；运行命令 `python3.12 -m pytest tests/managed/ed047_tool_approval.check.py::test_interrupt_while_parked_cancels_without_task -q` 退出码为 0。
- **FR-4（单次授权，三前序后都重询）**：确认只对当次调用有效，三类前序后都不沉淀，WHEN 以三个独立会话分别走「第一轮允许并完成→同会话第二轮再请求」「第一轮拒绝→第二轮再请求」「第一轮等待中打断→第二轮再请求」，THEN 每条链的第二轮都在执行前再次停驻（停驻被实际观察到、新工具使用标识与第一轮不同、新停驻原因事件产生），第二轮回投拒绝时第二轮零任务且第一轮终态记录不变（允许前序链），第二轮回投允许时第二轮任务实际创建并成功终态（拒绝与打断前序链）。再次询问只证明单次有效，不证明主动撤销能力（见 FR-6）。
  - AC-4.1：测试函数 `test_reask_after_allow_deny_and_interrupt`，断言点为三条链各自的两轮停驻观察、两轮标识互异、第二轮各自的零计数或成功终态、第一轮记录不变；运行命令 `python3.12 -m pytest tests/managed/ed047_tool_approval.check.py::test_reask_after_allow_deny_and_interrupt -q` 退出码为 0。
- **FR-5（整项签收，实际交付环境与真实界面）**：整项完成须在实际交付环境以真实客户端走通停驻展示→用户决议→任务终态全链，WHEN 验收人在交付界面对停驻调用作出允许与拒绝各一次，THEN 界面确曾阻断输入并展示该次调用、决议按标识生效、任务终态与记录一致，且无任何「记住选择」入口默默生效（或 D1 已确认的记忆面按其冻结语义生效）；缺真实界面证据或 D1–D5 任一阻塞性未决时整项记 `blocked`。
  - AC-5.1：交付环境由验收人执行：真实客户端发起询问类调用并留停驻界面状态、分别以允许与拒绝完成两轮、核对服务端事件序列与界面呈现一致；既有桌面状态用例的复跑（`pnpm -C desktop exec vitest run src/components/managed/ManagedTranscript.test.tsx`）只支撑界面状态映射这一层，不替代真实客户端全链。缺界面证据时记 `blocked`。
- **FR-6（主动撤销已授权限，入口未证，blocked）**：主动撤销须以真实产品入口为准，WHEN 验收核对「用户在授权之后主动撤销该授权、使后续同类请求被拒」这一独立能力，THEN 只有在产品路径上找到供用户发起撤销的真实接口或界面入口（及其作用对象、生效范围与记录形态）并以该入口实际操作后同类请求被拒时才可记通过；当前已知事实是该入口未证——授权槽的 `revoke` 定义与唯一调用点都在权限钩子内部、属每次调用前的自动清理，用户拒绝与打断只是批准前取消，下一次重新询问只是单次有效证据，三者均不得替代本条。入口未证前本条结论恒为 `blocked`，且不因 FR-1 至 FR-4 通过而改写。
  - AC-6.1：运行 `rg -n "def revoke|\\.revoke\\(\\)" agenticx/managed/permissions.py` 应只命中定义与钩子内调用两处（自动清理面）；再对管理面路由与用户端源码检索授权撤销入口（检索范围：托管路由、桌面与门户源码中以授权撤销为对象、区别于凭据撤销与页面状态撤销的入口），无命中即登记「入口未证」并维持 `blocked`；找到真实入口时须先修订本计划冻结其对象与记录字段，再以该入口实际操作补断言，不在本轮口径下直接判通过。
- **NFR-1**：全部工作只用合成业务流程与无害本地样本，不做攻击、规避、漏洞探测或权限试探，不连网、不登录真实账号、不启真实服务；缺真实会话链、缺串行前置或决议关联不可核时必须非零或记 blocked，不得以引擎单测冒充会话级确认证据。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed047_tool_approval.check.py` 应退出码 1（无命中）；以系统 `python3`（3.9）运行第 7.1 节局部命令的同形命令 `python3 -m pytest tests/managed/ed047_tool_approval.check.py -q` 应退出码非 0；串行前置以 ED-031 至 ED-036 加 ED-103 产品层显式命令复跑留证（见第 7 节），任一失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径复跑 ED-031、ED-032、ED-033、ED-035、ED-036、ED-103 六份专项文件；任一失败按门禁零停工。
- 解释器满足 `requires-python >=3.10`；依赖与同目录既有托管测试相同（`pytest`、`pytest-asyncio`、`httpx`），经 ASGI 直连应用，不需真实端口、外部服务、模型凭据或数据库。
- 操作系统命令沙箱须存在（`sandbox-exec` 或 `bwrap`），否则按门禁记 blocked；样本命令固定为临时根内的无害回声短命令，拒绝理由为测试内字面量。
- 显式路径口径与前六棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q
python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q
python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q
python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q
python3.12 -m pytest tests/managed/ed047_tool_approval.check.py -q
```

前六条为串行前置与门禁证据，第七条为本计划局部判定；整项签收按 FR-5 在交付环境以真实客户端另行全链复核。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed047_tool_approval.check.py -q`
  退出码为 0 且无跳过时，仅记托管路径离线局部通过（停驻、允许、拒绝、打断、三前序后再次询问各段）；此时可答清的只有「无持续授权面、确认单次有效」两点，主动撤销已授权限入口仍未证（FR-6，记 `blocked`），界面全链与跨面同义仍未证明。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。
- 整项签收：须在实际交付环境以真实客户端完成 FR-5 全链、D1–D5 无阻塞性未决、且 FR-6 的主动撤销入口状态已明确（已证入口按其操作证据、或验收人确认该能力不在本项口径内）时方记整项完成；缺界面证据、发现默默持续授权、缺交付记录或撤销口径未决时记 `blocked`。禁止以引擎单测、假决议、界面状态用例、批准前拒绝/打断、自动清槽或内部单测拼凑冒充撤销能力与真实确认全链。

## 8. 回滚方式

本计划不改生产代码与任何权限缺省，回滚即删除新增专项文件 `tests/managed/ed047_tool_approval.check.py`；测试内的决议与拒绝理由均为合成字面量，随进程结束无残留。触发任一门禁时停工回报，不修改权限引擎、钩子或确认门来迁就断言。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed047_tool_approval.check.py
```

- 不得碰的文件或函数：`agenticx/managed/permissions.py` 的 `PermissionEngine.evaluate`、`ManagedPermissionHook` 与 `ToolAuthorization`、`ManagedConfirmGate`；`agenticx/managed/host/actor.py` 的等待与决议接收段；`agenticx/managed/actions.py` 的等待协议；`agenticx/managed/protocol.py` 的确认决议类型；`agenticx/runtime/confirm.py` 的确认门接口；`desktop/src/components/managed/` 与 `enterprise/apps/web-portal/` 全部；ED-031 至 ED-036 与 ED-103 的专项测试文件；`tests/managed/test_permission_runtime_integration.py`、`tests/managed/test_permissions.py`、`tests/managed/test_session_tasks.py`、`tests/managed/conftest.py`；主规划与前七棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
