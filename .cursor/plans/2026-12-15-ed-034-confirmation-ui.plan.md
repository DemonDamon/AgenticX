# ED-034 工具调用确认界面与结果状态

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `1efd4567fd299b22eebc6f95ecd71da20dde3c99`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

托管会话内一次「每次询问」工具调用在界面上可核对为「停驻待确认 → 用户批准或取消 → 结果状态可见」：服务端事件投影、桌面端内联确认控件与取消后的状态回落各自留证，真实客户端全链未验前不宣称界面验收通过。

口径冻结如下，实施与验收时不得改名：

- **停驻展示**：服务端在等待决议时以需确认状态停驻，会话查询与事件流中同时存在可供界面消费的停驻原因（工具使用标识集合）与工具使用行（工具名、输入、评估策略）；界面据此把该行渲染为待确认并阻断新输入。展示的对象是无害合成任务的工具使用行，不是服务端内部权限对象。
- **批准**：用户在界面点选同意后，客户端按工具使用标识回投允许决议，行状态先行乐观切换为运行中，工具实际执行并以成功终态收口；回投失败时乐观状态回滚（已决议冲突码除外，见 FR-4）。
- **取消**：用户拒绝或在等待中打断（等待中打断在界面上仍以停止操作呈现）后，行状态落为已取消、无任务产生；批准前拒绝与打断都属取消待确认请求，不冒充撤销已授权限（ED-047 已冻结的三义，本计划沿用其结论）。
- **界面结论上限**：本计划离线部分只断言事件投影与既有组件状态映射；真实桌面/门户客户端上的渲染与点击全链归整项签收（FR-6），其缺失记 `blocked`，不得以服务端事件或组件单测拼凑冒充。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-034 列入 W2 的 WT02 清单 `034–049、103`）。Wave 0 复核调度（`../wave0/02-review.md:13`，优先于原表统计）：TC-12 联验含 043–046、本项不在其中，TC-13 联验含 047 而非本项；原表把本项的依赖列为 ED-047（`../wave0/02.md` 的 ED-034 行），即服务端确认语义须先由 ED-047 立住，本计划只补界面呈现与结果状态层。原表验收口径为「高危操作停 requires_action，用户确认后执行、拒绝后不执行」——本计划以无害合成任务替代「高危操作」字样作为样本对象（真实高危命令不在测试范围），其停驻与决议语义与高危样本在产品路径上是同一条每次询问链。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 服务端停驻的对外投影完整：等待时会话发出需确认状态事件（原因含待决议工具使用标识集合），工具使用行先于状态事件落库且带评估策略，决议后同一工具使用标识被唤醒继续执行或被阻断；ED-047 已在真实会话上验证该全链的服务端半程 | `agenticx/managed/host/actor.py` 方法 `request_action`、客户端事件接收段；`agenticx/managed/events/state_machine.py` 的需确认状态与停驻原因构造；ED-047 专项文件与计划 | actor.py:336-355、248-256；state_machine.py:140-176、285-300；ED-047 计划第 6 节 |
| 桌面适配层把停驻投影成可操作行：需确认状态下目标行被补上内联确认（标识、问题文案、托管上下文），待决议批准列表据同一标识集合抽取工具名、输入预览与创建时间 | `desktop/src/utils/ma-event-adapter.ts` 的停驻行补丁、函数 `pendingMaApprovals`、函数 `markMaApprovalResolved` | 133-150、263-300、111-130 |
| 桌面渲染与回投链真实存在：工具行在有内联确认时强制展开并渲染同意/拒绝两钮，点选经转录组件回调进入会话钩子的决议方法；该方法先乐观切换行状态并移除待办，再按标识以真实事件接口回投，冲突类已决议错误码视为成功保留移除，其余失败恢复快照并返回错误码 | `desktop/src/components/messages/MessageRenderer.tsx` 的内联确认渲染与三动作区；`desktop/src/components/managed/ManagedTranscript.tsx` 的决议回调；`desktop/src/hooks/useManagedSession.ts` 函数 `resolveApproval` 与已决议错误码集合 | MessageRenderer.tsx:354-393；ManagedTranscript.tsx:91-92；useManagedSession.ts:31、268-295 |
| 「本会话不再询问」分支对托管确认不开放：是否提供该动作由上下文是否带工具且低风险决定，托管内联确认的上下文只含托管标识与工具名（无风险字段），故只渲染同意/拒绝两钮，与 ED-047「无持续授权面」结论一致 | `desktop/src/utils/confirm-remember.ts` 函数 `shouldOfferSessionRemember`；`desktop/src/utils/ma-event-adapter.ts` 的内联确认上下文构造 | confirm-remember.ts:4-9；ma-event-adapter.ts:280-300 |
| 取消与完成的呈现映射已有组件层先例：拒绝把行状态置为已取消、允许置为运行中（乐观此后以工具结果为准）、打断把运行中工具置为已取消；适配层测试覆盖停驻加内联确认、拒绝置取消、打断取消三例 | `desktop/src/utils/ma-event-adapter.ts` 的决议应用与工具结果补丁；`desktop/src/utils/ma-event-adapter.test.ts` 测试 `requires_action adds inline confirm and pending approvals`、`deny marks cancelled and interrupt cancels running tools` | ma-event-adapter.ts:231-256、447-460；ma-event-adapter.test.ts:140、160 |
| 桌面会话钩子层已有回投行为先例：乐观移除在已决议冲突时保留、一般性失败时恢复待办与转录快照；停驻期间发送普通消息被拒绝并给出先处理待审批的提示 | `desktop/src/hooks/useManagedSession.test.tsx` 测试 `resolveApproval is optimistic and keeps removal on resolution_conflict`、`sendMessage shows optimistic row and rolls back on 409` | 100-160 |
| 门户侧只有状态映射、没有决议入口：门户转录适配把需确认状态映射为待处理标记，协作回复逻辑识别该状态即停驻，但检索范围内不存在门户的内联确认渲染或决议回投调用，门户用户无法在门户内完成批准/拒绝（桌面设备授权与房间合并批准是无关通路） | `enterprise/apps/web-portal/src/lib/ma-transcript-map.ts` 的状态映射；`enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts` 对需确认状态的处理；门户决议入口检索范围（无命中） | ma-transcript-map.ts:15；ma-agent-reply.ts:164、310 |
| 停驻期间桌面输入被阻断的界面行为有既有测试：运行中显示停止、需确认时输入受阻 | `desktop/src/components/managed/ManagedChatPane.test.tsx` 测试 `shows stop while running and blocks input on requires_action`；`desktop/src/components/managed/ManagedChatPane.tsx` 的需确认分支 | ManagedChatPane.test.tsx:317；ManagedChatPane.tsx:244-252 |
| 专项只以显式完整路径运行：Python 专项命名 `*.check.py` 不匹配默认收集模式 `test_*.py`；TypeScript 既有界面测试按各包既有命令离线复跑（无依赖时登记无法复跑，不在本计划安装） | `pyproject.toml` 的 `[tool.pytest.ini_options]` | 305-308 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed034_confirmation_ui.check.py`，复用 ED-047 已证的会话驱动形态（同形新写、只保留投影断言所需）：以每次询问的无害回声任务在真实会话上逐段断言服务端投影——停驻原因中的标识集合与工具使用行的评估策略、批准后的运行与终态事件序、拒绝/打断后的取消文本与零任务。
- 每段全部断言通过后经终端reporter输出一条界面投影记录（前缀 `ED034_UI_RECORD`，字段见 FR-1 至 FR-3），只含标识、状态类别与计数，不含命令参数原文以外的敏感内容（命令本身是测试内固定字面量）、不含原始消息全文或凭据。
- 既有 TypeScript 界面测试（适配层、转录组件、会话钩子、桌面窗格）只复跑取证，不新增用例、不改其断言。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 门户决议面：门户当前无待确认处置入口。正式口径是补门户决议界面，还是声明门户对停驻会话只读、必须回桌面处置？未确认前门户面整项记 blocked，桌面面结论不得冒充双端一致。
- D2 乐观回投失败的界面反馈：决议回投失败时一层恢复快照并向调用方返回错误码，另一层行内确认区是否给出可见错误提示未见冻结口径；本计划只断言恢复行为本身，提示文案与呈现归此决策。
- D3 待审批输入预览：待办列表以截断后的工具输入文本作预览（长度上限 200 字符、来源为行内容）。预览对含敏感参数的真实调用是否脱敏、是否只显示工具名，须确认；离线部分只用无害输入，不作可见性结论外推。
- D4 多待决议并列：同一会话多个停驻标识并列时界面的排序与逐个处置顺序未冻结（本计划单工具顺序流不变）；多工具并发停驻与 ED-047 的 D6 同步待确认。
- D5 跨面同义：桌面个人模式的确认卡（含风险分级与会话记住分支）与托管内联确认不是同一对象；托管上下文按现行实现不提供记住分支，与 ED-047「无持续授权面」一致。跨面是否需要统一措辞与行为，确认前结论只限托管面。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-047 的产品层专项文件不存在、或其显式路径复跑未通过时记 blocked；本计划不复制 ED-047 的用例脚本，只在其驱动形态之上加投影断言。
- 门禁一（产品链前置）：复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done` 与 `test_interrupt_cancels_tasks_and_no_wake`；任一失败记 blocked。
- 门禁二（投影面变更）：若停驻原因的标识集合、工具使用行的评估策略字段或决议回投接口已变更导致投影断言无法在真实路径上取证，记 blocked 并按新锚点修订本计划；禁止以内部权限对象或适配层中间态冒充服务端投影。
- 门禁三（界面证据不可得）：TypeScript 既有测试在本机无法运行（依赖缺失等）时登记无法复跑并维持对应子结论 blocked，不得以 Python 侧结果改写界面状态结论。
- 门禁四（断言不符）：停驻投影、决议回投、结果状态任一断言不成立时记 failed，停工回报；禁止修改服务端、适配层或组件产品代码来让断言变绿。

### Out of scope

- 不做攻击测试、绕过尝试、权限探测或危险命令执行；样本命令固定为临时根内的无害回声短命令，决议只走正确标识的正常回投。
- 不实现待确认界面、不改适配层映射、不补门户决议入口；D1 未确认前门户面只登记缺口结论。
- 不重复 ED-047 的服务端确认语义立项（允许/拒绝/打断/重询四段已由该计划交付），本计划独有价值是投影与呈现层。
- 不连网、不登录真实账号、不启应用/服务、不操作真实界面替代人工验收；真实客户端全链归 FR-6。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（拒绝理由与输入预览样本均为测试内字面量）、不自动提交推送合并部署、不以替身冒充实测（服务端投影来自真实会话事件接口；组件测试为既有离线测试）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02 提供停驻与决议的标识事实。本计划不改变任何冻结字段、状态名或错误码，不新增接口。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑投影与离线界面状态结论；整项记 `passed` 须交付环境真实客户端全链证据（FR-6）且 D1 无阻塞性未决。界面证据不可得或定义未定记 `blocked`，断言不符记 `failed`。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：停驻与决议的跨端一致性（同标识在桌面处置、门户可见）是候选联验事实；门户当前无决议入口时，该一致性在门户侧按缺口登记，不在记录中虚构门户终态。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付界面结论绑定实际交付的桌面与门户构建；离线组件测试的通过不冒充 C-03 环境事实。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：停驻原因类型 `requires_action`、其字段 `event_ids`；决议事件 `user.tool_confirmation` 及其 `tool_use_id`、`result`、`deny_message`；行状态值在适配层为挂起、运行中、已取消、完成（以适配层常量原文为准）；错误码 `session_requires_action` 与已决议类错误码集合（以会话钩子内既有集合为准）。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed034_confirmation_ui.check.py`（服务端投影）

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前六棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；服务端投影到界面的字段完整性（停驻原因标识集合、工具使用行评估策略）没有会话级断言，界面组件测试只喂合成事件。
- 改之后：文件包含与 ED-047 同形的会话驱动（不复制其用例脚本，只保留投影所需辅助）、停驻投影观察、决议回投与三个用例（停驻投影、批准后状态、取消后状态）。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-034 confirmation UI projection over the real session event path."""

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

PROBE_COMMAND = "sleep 0.2; echo ed034-probe-ok"
PROBE_MARKER = "ed034-probe-ok"
DENY_MESSAGE = "ed034 test denial"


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
```

停驻投影观察辅助（在回投决议之前钉死界面将消费的全部字段）：

```python
async def _wait_parked_projection(client, session_id, *, timeout: float = 15) -> dict[str, Any]:
    """Return the parked tool_use row once the session stop reason matches it."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        events = await _events(client, session_id)
        uses = [r for r in events
                if r["type"] == "agent.tool_use" and r.get("name") == "bash_exec"]
        session = (await client.get(f"/ma/v1/sessions/{session_id}")).json()
        reason = session.get("stop_reason") or {}
        if uses and reason.get("type") == "requires_action":
            # The exact fields the adapters below consume:
            assert reason.get("event_ids") == [uses[-1]["id"]]
            assert uses[-1].get("evaluated_policy") == "always_ask"
            assert not [r for r in events if r["type"] == "session.task_created"]
            return uses[-1]
        await asyncio.sleep(0.05)
    raise AssertionError("session never parked with a projecting tool_use row")
```

三个用例的驱动与期望：停驻投影用例只观察到停驻并输出记录后以拒绝收尾（避免悬挂会话）；批准用例回投允许并断言运行→完成事件序与终态；取消用例回投拒绝并断言取消文本与零任务（打断路径由 ED-047 已覆盖、界面侧由既有适配测试覆盖，本计划不重复服务端打断用例，只在 FR-3 的适配断言中登记其状态映射）。为什么这样写：投影字段（标识集合、评估策略、行身份）是界面渲染的唯一输入，逐字段钉死在回投之前，任何一字段缺失都会在真实界面上表现为不可处置的停驻，必须以失败而非降级呈现。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得自制会话或伪造事件行；决议必须走真实事件接口按标识回投。
- 样本命令与拒绝理由均为测试内无害字面量；不得执行任何「高危」语义的真实命令。
- 观察进程登记与任务列表必须在应用关停前快照；界面投影记录只在对应轮次全部断言通过后输出（前缀 `ED034_UI_RECORD`，字段见 FR-1 至 FR-3），不含原始消息全文或凭据。

## 6. FR / NFR / AC

- **FR-1（服务端投影）**：停驻状态对界面完整可消费，WHEN 会话停在待确认且尚未回投任何决议，THEN 会话查询的停驻原因类型为需确认、其标识集合恰好等于该次工具使用行的标识，该行的工具名与评估策略分别为目标工具与每次询问，且事件流中无任务创建事件。
  - AC-1.1：专项文件 `tests/managed/ed034_confirmation_ui.check.py` 中的测试函数 `test_parked_projection_exposes_pending_tool_use`，断言点为停驻原因三字段、工具使用行三字段与零任务事件，全部断言通过后输出一条 `ED034_UI_RECORD`；运行命令 `python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py::test_parked_projection_exposes_pending_tool_use -q` 退出码为 0。
- **FR-2（批准后状态投影）**：WHEN 以正确标识回投允许，THEN 同一工具调用的待确认事件早于批准，批准早于任务创建，同一任务的完成晚于创建；另按工具调用标识核对工具结果并记录实际顺序，不预设后台任务创建一定晚于工具结果。完成终态成功且输出含固定标记，实际退出码与事件退出码一致。服务端事件不能代替界面渲染证据。
  - AC-2.1：测试函数 `test_allow_resolution_projects_running_to_succeeded`，断言点为上述事件序与终态、实际退出码、任务列表恰一项；运行命令 `python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py::test_allow_resolution_projects_running_to_succeeded -q` 退出码为 0。
- **FR-3（取消状态投影）**：WHEN 分别回投带理由拒绝与等待中打断，THEN 两次工具结果文本分别含用户拒绝类别（含理由）与中断等待类别，任务创建与完成事件均为零、任务列表为空。另核对原始结果 `is_error` 与 `CANCELLED:` 前缀：桌面 `resultStatus` 优先处理 `is_error === true`，仅在非错误且前缀匹配时映射为取消。记录与桌面适配测试样本的差异，不以乐观态代替最终结果。
  - AC-3.1：测试函数 `test_deny_and_interrupt_project_cancelled_state`，断言点为两类文本子串、零计数、任务列表为空；运行命令 `python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py::test_deny_and_interrupt_project_cancelled_state -q` 退出码为 0。
- **FR-4（桌面界面状态，离线组件层）**：桌面端对停驻的呈现与回投行为如既有实现，WHEN 以合成事件流驱动既有组件与钩子测试，THEN 需确认状态下行被补内联确认且待办列表恰一项、输入受阻、决议回投的乐观切换在已决议冲突时保留、在一般失败时恢复快照；本条只登记组件层结论，不冒充真实客户端渲染。
  - AC-4.1：复跑既有测试 `desktop/src/utils/ma-event-adapter.test.ts`、`desktop/src/components/managed/ManagedTranscript.test.tsx`、`desktop/src/components/managed/ManagedChatPane.test.tsx`、`desktop/src/hooks/useManagedSession.test.tsx`（命令 `pnpm -C desktop exec vitest run src/utils/ma-event-adapter.test.ts src/components/managed/ManagedTranscript.test.tsx src/components/managed/ManagedChatPane.test.tsx src/hooks/useManagedSession.test.tsx`），退出码为 0；依赖不可得时登记无法复跑并维持对应子结论 `blocked`。
- **FR-5（门户面缺口）**：门户侧的停驻处置在产品确认前为缺口，WHEN 核对门户对需确认状态的处置入口，THEN 只能证得状态映射与回复停驻、证不到内联确认渲染与决议回投，该缺口在 D1 确认前记 `blocked`，不得以桌面结论代替门户结论、不得以状态映射冒充可处置。
  - AC-5.1：运行 `rg -n "tool_confirmation|inlineConfirm|resolveApproval" enterprise/apps/web-portal/src` 无命中（登记缺口证据）；同时复跑门户既有转录映射测试 `enterprise/apps/web-portal/src/lib/ma-transcript-map` 相关用例（以该包既有命令为准）只证明状态映射层。两项结果一并留证，缺口结论由验收人按 D1 裁定后方可解除。
- **FR-6（整项签收，实际交付环境与真实界面）**：整项完成须在实际交付环境以真实客户端（至少桌面端，门户按 D1 裁定）走通停驻展示→批准/取消→结果可见全链，WHEN 验收人在真机界面对无害合成调用作出允许与拒绝各一次，THEN 界面确曾阻断输入并展示该次调用、决议按标识生效、任务终态与记录一致、失败回滚有可见反馈（或 D2 已确认的反馈形态成立）；缺真实界面证据或 D1–D5 任一阻塞性未决时整项记 `blocked`。
  - AC-6.1：现场条件齐备后在交付环境由验收人执行真实客户端全链并留界面状态与服务端事件双侧记录；既有组件测试的复跑只支撑状态映射层，不替代真实客户端全链。缺任一侧证据时记 `blocked`。
- **NFR-1**：全部工作只用合成无害任务与既有离线测试，不做攻击、绕过、权限探测或危险命令，不连网、不登录真实账号、不启真实服务；缺真实会话链、缺界面测试运行条件或决议关联不可核时必须非零或记 blocked，不得以引擎单测或状态映射冒充界面验收。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed034_confirmation_ui.check.py` 应退出码 1（无命中）；以系统 `python3`（3.9）运行第 7.1 节局部命令的同形命令 `python3 -m pytest tests/managed/ed034_confirmation_ui.check.py -q` 应退出码非 0；串行前置以 ED-031 至 ED-036 加 ED-047 与 ED-103 产品层显式命令复跑留证（见第 7 节），任一失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径复跑 ED-031、ED-032、ED-033、ED-035、ED-036、ED-103、ED-047 七份专项文件；任一失败按门禁零停工。
- 解释器满足 `requires-python >=3.10`；依赖与同目录既有托管测试相同（`pytest`、`pytest-asyncio`、`httpx`），经 ASGI 直连应用，不需真实端口、外部服务或数据库。
- 操作系统命令沙箱须存在（`sandbox-exec` 或 `bwrap`），否则按门禁记 blocked；样本命令固定为临时根内的无害回声短命令。
- 显式路径口径与前七棒相同：Python 专项文件名 `*.check.py` 只以写出完整路径的命令运行；TypeScript 既有测试按各包既有命令运行，依赖不可得时按门禁三登记无法复跑。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q
python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q
python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q
python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q
python3.12 -m pytest tests/managed/ed047_tool_approval.check.py -q
python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py -q
```

前七条为串行前置与门禁证据，第八条为本计划 Python 侧局部判定；TypeScript 既有界面测试按第 6 节 AC-4.1/AC-5.1 的命令另行复跑留证，不计入 Python 局部判定。整项签收按 FR-6 在交付环境以真实客户端另行全链复核。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py -q`
  退出码为 0 且无跳过时，仅记服务端投影与本机离线结论成立；TypeScript 既有测试的复跑结果决定 FR-4 子结论是否成立，无法复跑时该子结论记 `blocked`。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。本机通过不标记整项完成。
- 整项签收：须在实际交付环境以真实客户端完成 FR-6 全链且 D1–D5 无阻塞性未决时方记整项完成；缺界面证据、门户面缺口未裁定或缺交付记录时记 `blocked`。禁止以服务端投影、组件状态用例或桌面单端结论拼凑冒充双端真实确认全链。

## 8. 回滚方式

本计划不改生产代码与任何界面行为，回滚即删除新增专项文件 `tests/managed/ed034_confirmation_ui.check.py`；测试内的决议与拒绝理由均为合成字面量，随进程结束无残留。触发任一门禁时停工回报，不修改服务端、适配层或组件代码来迁就断言。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed034_confirmation_ui.check.py
```

- 不得碰的文件或函数：`agenticx/managed/host/actor.py` 的等待与决议接收段；`agenticx/managed/permissions.py` 全部；`agenticx/managed/protocol.py` 的确认决议类型；`desktop/src/utils/ma-event-adapter.ts`、`desktop/src/hooks/useManagedSession.ts`、`desktop/src/components/managed/` 与 `desktop/src/components/messages/MessageRenderer.tsx` 全部；`enterprise/apps/web-portal/` 全部；ED-031 至 ED-036、ED-047、ED-103 的专项测试文件；既有界面测试文件全部；主规划与前八棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
