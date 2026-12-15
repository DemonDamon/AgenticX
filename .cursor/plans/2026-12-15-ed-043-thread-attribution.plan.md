# ED-043 委派子线程事件归属与主线汇总

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `1efd4567fd299b22eebc6f95ecd71da20dde3c99`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

单个合成会话内的正常委派可按标识追溯：成员线程在主线事件中被创建、运行并以报告回主线，成员自己的事件在线程视图中带同一线程与成员标识，主智能体的最终回复确由该报告唤醒续写。

口径冻结如下，实施与验收时不得改名：

- **委派**：协调者在云端会话内经既有平台工具把一段无害文本任务派给成员 Agent；成员在同会话、同工作目录但独立上下文的线程中运行（协议既有定义），本计划不执行任何真实业务写入之外的副作用，成员脚本只回复带唯一标记的文本。
- **归属标识**：线程标识（新建线程的唯一标识）是串起创建、派发、成员事件、报告与线程列表的同一业务关联键；成员显示名在报告载荷中以发送方成员名出现，主线程以空（或主线程自身标识）区分。
- **汇总完成**：报告事件出现在主线最终回复之前，且主智能体产生最终回复的那次模型调用携带了以成员报告为内容的唤醒文本。
- **归属不等于授权**：线程归属只证明事件属于哪个成员线程，不证明成员只使用获授权限（复核口径）；权限面由既有成员工具限制测试另行登记，本计划不作权限结论外推。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-043 列入 W2 的 WT02 清单 `034–049、103`，联验调度 TC-12 含 043–046）。Wave 0 复核口径（`../wave0/02-review.md:9`，优先于原表）：线程归属不同于子智能体只使用获授权限，现有证据不足。原表验收口径为「主智能体派子智能体处理子任务，过程与结果按子智能体身份记录并回主线程汇总，错配 thread_id 调用被拒绝」（`../wave0/02.md` 的 ED-043 行）；本计划按本轮限定只做正向归属与汇总，错配探测不在范围内（其既有单测只作登记证据，见 FR-4）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 多智能体仅在云端环境且宿主开启线程开关时可建会话，建会话时对未开启、桌面工人环境与带凭据/资源挂载分别拒绝；协调者清单含主线程自体与至少一个成员 | `agenticx/managed/host/service.py` 方法 `create_session` 的多智能体门禁；`agenticx/managed/host/actor.py` 的线程装配条件（云端且开关开启才构造线程管理器） | service.py:199-228；actor.py:382-395 |
| 派发工具面真实存在：平台工具 `list_agents`、`send_to_agent` 由线程管理器安装到协调者的工具面，未知成员名返回业务错误文本而非静默建线程；线程上限有既有测试覆盖 | `agenticx/managed/host/threads.py` 类 `ThreadManager` 的安装、列表与派发处理 | 39-90、523-660 |
| 线程事件的对外形态固定：创建、派发、成员线程状态迁移与报告到达是主线可见的四类摘要事件，报告载荷带来源线程标识与成员名；成员完整活动走线程事件接口、不进会话主列表 | `agenticx/managed/host/threads.py` 的创建/派发/收口事件构造；`agenticx/managed/protocol.py` 的线程消息事件类型；`agenticx/managed/host/routes.py` 的线程列表、单线程与线程事件接口 | threads.py:419-420、489-515、812-813；protocol.py:390-400；routes.py:282-361 |
| 报告唤醒文本的形态已冻结：以成员报告为内容的唤醒文本包含成员名与线程标识两部分，成员的最终文本原样出现在其后；会话主列表中不出现成员的工具使用行 | `agenticx/managed/host/continuation.py` 函数 `wake_text`；`tests/managed/test_threads.py` 测试 `test_send_to_agent_runs_member_and_reports_back` 的行序断言 | continuation.py:114-126；test_threads.py:250-322 |
| 线程视图的归属来源在服务层折叠：线程列表由主线程行与折叠后的成员线程行组成，单线程查询按标识折叠命中、主线程以会话标识代入；成员事件接口按线程过滤返回 | `agenticx/managed/host/service.py` 方法 `list_threads`、`get_thread`、`thread_events`（以锚点复核为准）；`agenticx/managed/host/routes.py` 的线程事件路由 | service.py:299-321；routes.py:282-330 |
| 既有正向证据已覆盖大半链路：派发执行与报告返回、线程复用与新建、成员询问工具被拒与自定义工具隐藏、会话用量含成员、仅打断成员线程；本计划新增的只是归属标识的逐项串联断言，不复制其脚本 | `tests/managed/test_threads.py` 测试 `test_send_to_agent_runs_member_and_reports_back`、`test_reuse_latest_thread_and_new_thread`、`test_member_ask_tool_denied_and_custom_hidden`、`test_session_usage_includes_members`、`test_interrupt_member_thread_only`，及其协调者清单与脚本工厂装配（本计划只读登记这些既有脚本、不复跑：其中含错配标识、文件写入与权限拒绝面用例，不作本次正向证据） | 250、326、425、668、543 |
| 脚本工厂按角色分发是产品自带测试设施：协调者与每个成员角色各有独立脚本序列，主线程的调用记录可读到唤醒文本 | `agenticx/managed/testing.py` 类 `ThreadScriptFactory` 与角色键函数 `_script_role` | 120-139 |
| ED-042 仅作外部依赖：本计划只在单个合成会话内操作，跨会话结论不在本计划登记范围，其既有边界测试不在本计划复跑、不作替代验收 | `tests/test_session_boundary.py` 测试 `test_foreign_session_directory_is_rejected`（仅登记存在） | 18 |
| 专项只以显式完整路径运行（`*.check.py` 不匹配默认收集模式），解释器须满足 `requires-python >=3.10`；本计划轮次只读源码，不启动服务、不连网、不跑真实任务 | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed043_thread_attribution.check.py`，含单个合成协调会话的正常委派流（全部离线、临时根、无害文本成员）：协调者经既有平台工具向成员派发一段文本任务，逐段断言线程标识在创建、派发、线程列表、成员事件视图与报告事件之间的一致性、报告唤醒主线后最终回复的产生。成员脚本只回复带唯一标记的文本，不写文件、不执行工具。
- 复用既有正向证据：既有线程测试集只复跑取证（含其拒绝与权限面断言的登记结论），不复制其驱动脚本进本文件。
- 每段全部断言通过后经终端reporter输出一条归属记录（前缀 `ED043_THREAD_RECORD`，字段见 FR-1 至 FR-3），只含会话、线程与成员标识及计数，不含原始消息全文或凭据。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 成员授权范围：归属成立不证明成员只使用获授权限。成员可用工具面（询问类被拒、自定义工具隐藏等既有行为）是否即正式口径，须确认；确认前本计划不把归属通过写成权限通过（该面以既有测试登记为据）。
- D2 线程复用的确定性：同一成员第二次派发默认复用最新线程还是新建，由既有实现决定（复用最新为现行先例）；「每次派发必新线程」若为口径须另行冻结，本计划只按现行复用语义断言标识的来源与一致性。
- D3 成员事件的主线可见性：现行主列表只见摘要事件、成员完整活动只在线程视图。若交付口径要求主列表全量可见，须另行冻结；本计划按现行分工断言。
- D4 顾问线程：顾问角色的一次性线程与成员线程的归属字段是否同口径，须确认；本计划不纳入顾问样本。
- D5 报告丢失的处置：成员线程在报告到达前失效（宿主重启等）时的主线恢复语义（含虚构完成事件）仅有既有折叠逻辑登记，本计划只在后续轮次单列，不在本轮断言。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-031 至 ED-036、ED-047、ED-103、ED-034、ED-049 任一专项复跑失败时记 blocked；ED-042 仅外部依赖列示，不作运行门禁。
- 门禁一（产品链前置）：复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done`；失败记 blocked。
- 门禁二（归属面漂移）：若线程创建/派发/报告事件的标识字段或线程事件接口已变更，导致同一线程标识无法在四面之间串联，记 blocked 并按新锚点修订本计划；禁止以工具名或文本内容相似性冒充标识一致。
- 门禁三（权限面越界主张）：若实测中成员获得了超出既有测试所登记工具面的执行能力（询问类被执行、自定义工具可见等），记 failed 并停工回报其工具面；不得在本计划内放宽归属断言迁就。
- 门禁四（断言不符）：归属串联、报告唤醒位次、最终回复归属任一断言不成立时记 failed，停工回报首个不一致字段；禁止修改线程管理器、事件适配或脚本工厂来凑绿。

### Out of scope

- 不做跨会话操作、不做错配标识探测、不构造任何越权或绕过场景；成员派发只经合法工具面与清单成员。
- 不验证成员权限范围的完整矩阵（D1）、线程复用的产品口径变更（D2）、顾问线程（D4）与报告丢失恢复（D5）。
- 不执行成员侧的文件写入、命令执行或联网工具；样本成员只回复文本。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（成员标识与标记为测试内字面量）、不自动提交推送合并部署、不以替身冒充实测（脚本替身只替代模型一环，线程装配、事件落库与接口返回均走产品代码）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02 提供线程标识事实。本计划不改变任何冻结字段、状态名或错误码。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑离线归属结论；整项记 `passed` 须交付环境含真实客户端线程视图的可见证据（FR-5）。任一标识串联断裂记 `failed`；缺交付证据或 D1–D5 有阻塞性未决记 `blocked`，不得以既有复跑通过改写。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：线程标识与成员报告事件可供跨端核对「同一委派在换端仍可追溯」；成员完整事件只在线程视图内，不借道拼进记录文件。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付结论绑定实际交付环境中多智能体已启用的真实会话；离线合成协调会话不得冒充 C-03 环境事实。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：工具名 `list_agents`、`send_to_agent`；事件类型 `session.thread_created`、`agent.thread_message_sent`、`session.thread_status_running`、`session.thread_status_idle`、`agent.thread_message_received`；报告载荷字段 `from_thread_id`、`from_agent_name`；唤醒文本前缀 `[report from member`；线程接口路径段 `threads`（以路由原样为准）。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed043_thread_attribution.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前八棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；既有线程测试已覆盖派发执行、复用、权限面与中断，但线程标识在创建、派发、列表、成员视图与报告之间的一致性没有逐字段串联断言。
- 改之后：文件包含协调者清单装配（沿用既有测试的清单构造形态、成员脚本只回文本）、真实会话驱动、归属核对与两个用例。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-043 thread attribution: delegate, attribute, report back."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, ThreadScriptFactory, tool_call

MARKER = f"ed043-member-{uuid.uuid4().hex[:12]}"


class _Resp:
    def __init__(self, content: str, tool_calls: list[dict[str, Any]]):
        self.content = content
        self.tool_calls = tool_calls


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


class _ReportingPrimaryLLM:
    """Primary role: delegate first, then answer only after the report.

    The final reply is produced only when a message already carries
    the member report wake text (member name + this MARKER in the
    conversation); a preset closing line never substitutes for that
    citation. The runtime appends whatever history this call sees,
    so the wake assertion in the test reads the recorded calls.
    """

    def __init__(self) -> None:
        self.calls: list[list[dict[str, Any]]] = []
        self._sent = False

    def invoke(self, messages: Any, **kwargs: Any) -> _Resp:
        self.calls.append(list(messages or []))
        seen = _all_text(messages)
        if "[report from member" in seen and MARKER in seen:
            return _Resp(f"summary {MARKER}", [])
        if not self._sent:
            self._sent = True
            return _Resp("", [tool_call(
                "send_to_agent",
                {"agent": "B", "message": f"report {MARKER}"}, "c1")])
        return _Resp("waiting", [])

    def stream(self, *args: Any, **kwargs: Any):
        del args, kwargs
        return iter(())


class _ReportingFactory(ThreadScriptFactory):
    def create(self, *, provider: str, model: str, context: Any):
        if context.thread_id is None:
            return _ReportingPrimaryLLM()
        return super().create(provider=provider, model=model, context=context)


def _factory() -> ThreadScriptFactory:
    return _ReportingFactory(
        {"agent:B": [ScriptStep(f"member result {MARKER}")]}
    )
```

归属核对骨架（在会话终态后按同一线程标识逐项对账）：

```python
async def test_delegation_thread_attribution_and_report_back(tmp_path, request):
    app = _app_with_coordinator(tmp_path, _factory())  # ED-032-style test-local env
    await app.state.ma.startup()
    try:
        async with await _client_for(app) as client:
            session_id = await _open_session(client, agent_id="C")
            await _wait_idle(client, session_id)
            events = await _events(client, session_id)
            threads = (await client.get(f"/ma/v1/sessions/{session_id}/threads")).json()["data"]
            member_rows = [t for t in threads
                           if not t.get("is_primary")
                           and (t.get("agent") or {}).get("agent_id") == "B"]
            assert len(member_rows) == 1, "exactly one member thread row"
            thread_id = member_rows[0]["id"]
            assert member_rows[0]["parent_thread_id"] == session_id

            created = next(r for r in events if r["type"] == "session.thread_created")
            assert created.get("thread_id") == thread_id
            assert created["agent"]["agent_id"] == "B"
            assert created["agent"]["name"] == "Member B"
            # Two sent rows exist with opposite directions; select by
            # their real fields, never by order alone.
            out_sent = next(r for r in events
                            if r["type"] == "agent.thread_message_sent"
                            and r.get("to_thread_id") == thread_id)
            assert out_sent.get("thread_id") is None
            assert out_sent.get("to_agent_name") == "Member B"
            received = next(r for r in events if r["type"] == "agent.thread_message_received")
            assert received.get("thread_id") is None
            assert received.get("from_thread_id") == thread_id
            assert received.get("from_agent_name") == "Member B"

            # The send_to_agent tool result for the primary call:
            # delivered flag and the same thread_id it was sent to.
            send_use = next(r for r in events
                            if r["type"] == "agent.tool_use"
                            and r.get("name") == "send_to_agent")
            send_result = json.loads(_result_text_for_use(events, send_use["id"]))
            assert send_result["delivered"] is True
            assert send_result["thread_id"] == thread_id

            member_events = (await client.get(
                f"/ma/v1/sessions/{session_id}/threads/{thread_id}/events",
                params={"limit": 500})).json()["data"]
            assert member_events
            assert all(r.get("thread_id") == thread_id for r in member_events)
            assert any(MARKER in _message_text(r) for r in member_events
                       if r["type"] == "agent.message")
            assert not [r for r in events
                        if r["type"] == "agent.tool_use" and r.get("thread_id")]
            # Final primary reply is the marker-carrying summary the
            # reporting LLM produced only after seeing the wake with
            # member name, this thread id and MARKER; it must come
            # after the received report in event order.
            done_pos = next(i for i, r in enumerate(events)
                            if r["type"] == "agent.message"
                            and _message_text(r) == f"summary {MARKER}")
            assert events.index(received) < done_pos
            wake_call = primary_llm.calls[-1]
            wake_text = _all_text(wake_call)
            assert f"[report from member Member B (thread {thread_id})]" in wake_text
            assert MARKER in wake_text
    finally:
        await app.state.ma.shutdown()
    _emit(request, {"session_id": session_id, "thread_id": thread_id,
                    "surface": "thread_attribution", "marker_seen": True})
```

装配上沿用既有测试的协调者清单形态：宿主线程开关置位、云端默认环境、成员名恰为 `Member B`、成员无工具脚本只回文本。为什么这样写：同一线程标识在五个面（创建事件、两类派发方向的发送事件、线程列表、成员事件视图、报告事件）逐项相等，才构成归属证据；任一面缺失或不一致即在该面失败，不以工具名或文本相似性兜底。唤醒文本的形态与成员最终文本的到达由 ED-047 同款调用记录核对（本文件只断言报告事件早于最终回复且成员标记在报告载荷中，不重复其唤醒语义断言）。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得自制线程或绕过平台工具面；成员脚本只回文本，不执行工具、不写文件。
- 不构造任何归属外的探测：不以错配标识调成员视图、不跨会话取数；归属断言只用本会话内的合法标识。
- 全部断言通过后才输出归属记录（前缀 `ED043_THREAD_RECORD`），字段见 FR-1 至 FR-3，不含原始消息全文或凭据。

## 6. FR / NFR / AC

- **FR-1（委派建立与归属标识）**：单会话委派的线程标识可串联，WHEN 协调者经合法工具面向成员派发一段文本任务，THEN 创建事件、派发事件与线程列表中该成员线程的标识三处相等且成员行可按成员标识唯一命中，派发工具结果为已投递。
  - AC-1.1：专项文件 `tests/managed/ed043_thread_attribution.check.py` 中的测试函数 `test_delegation_thread_attribution_and_report_back`，断言点为三处标识相等、列表成员行唯一、投递结果真值；运行命令 `python3.12 -m pytest tests/managed/ed043_thread_attribution.check.py::test_delegation_thread_attribution_and_report_back -q --import-mode=importlib` 退出码为 0。
- **FR-2（成员事件视图归属）**：成员活动只在线程视图内并带同一归属，WHEN 以创建得到的线程标识读取成员事件视图，THEN 返回行非空、每行 `thread_id` 恰等于该标识（不接受空归属混入）、成员最终文本（含唯一标记）在视图内可见，主会话事件流中无带线程标识的工具使用行。
  - AC-2.1：同一测试函数，断言点为成员视图的非空与逐行 `thread_id` 精确相等、标记可见、主列表无线程工具行；运行命令 `python3.12 -m pytest tests/managed/ed043_thread_attribution.check.py::test_delegation_thread_attribution_and_report_back -q --import-mode=importlib`。
- **FR-3（结果汇总到主线程）**：成员报告在最终回复之前到达主线，WHEN 成员线程终态后报告送达，THEN 报告事件的来源线程与成员名与 FR-1 标识一致、其在事件序列中位于主智能体最终回复之前、主智能体随后的模型调用所见唤醒文本同时含成员名、该线程标识与成员最终标记，最终回复为携带该标记的汇总句且只在该唤醒之后产生（不以预置收尾句冒充引用）。
  - AC-3.1：同一测试函数，断言点为报告标识双字段、事件位置序、唤醒文本前缀与标记包含；运行命令 `python3.12 -m pytest tests/managed/ed043_thread_attribution.check.py::test_delegation_thread_attribution_and_report_back -q --import-mode=importlib`。
- **FR-4（既有覆盖仅读登记，不运行）**：既有线程脚本只登记不复跑，WHEN 核对既有线程测试集的覆盖面，THEN 逐项登记其名称与覆盖面（派发回报、复用最新/新建与错配拒绝、成员询问被拒与自定义隐藏、用量含成员、仅打断成员）；其中含错配标识探测、文件写入与权限拒绝面的用例一律只读登记、绝不运行，其结论不计入本计划任何通过项。成员无工具脚本只证明本次归属链不依赖工具，不证明工具隔离（隔离语义以登记的既有权限面测试为据、待 D1 确认）。
  - AC-4.1：运行 `rg -n "async def test_" tests/managed/test_threads.py`（在仓库根目录、只读检索）应命中上述五组用例名并逐项登记其覆盖面与「不运行」状态，本条不执行其中任何用例；登记清单与 FR-1 至 FR-3 的结论分开表述。
- **FR-5（整项签收，实际交付环境）**：整项完成须在实际交付环境以真实协调会话走通派发→归属可见→报告汇总全链，WHEN 验收人在交付环境以真机完成一次成员委派，THEN 线程标识在界面与接口两侧一致、成员结果经报告回到主线并被最终回复引用；缺交付证据或 D1–D5 任一阻塞性未决时整项记 `blocked`。
  - AC-5.1：现场条件齐备后在交付环境由验收人执行真实多智能体会话并留双侧记录；离线合成会话与既有复跑结果不得改写该结论。缺任一侧证据时记 `blocked`。
- **NFR-1**：全部工作只用单个合成会话与无害文本响应，不做跨会话或错配标识探测，不连网、不启服务、不跑真实任务；缺线程装配条件、缺串行前置或归属面不可核时必须非零或记 blocked，不得以权限面结论冒充归属结论、反之亦然。运行口径统一为 `python3.12` 加 `--import-mode=importlib` 显式路径，并在临时 `HOME`/`AGX_HOME` 下运行，不以其他解释器版本的成败作门禁。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed043_thread_attribution.check.py` 应退出码 1（无命中）；以第 7.1 节局部命令在 `python3.12 --import-mode=importlib` 与临时 `HOME`/`AGX_HOME` 口径下复跑应退出码为 0 且无跳过；串行前置以 ED-031 至 ED-036、ED-103、ED-047、ED-034、ED-049 产品层显式命令复跑留证（见第 7 节），任一失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径复跑 ED-031、ED-032、ED-033、ED-035、ED-036、ED-103、ED-047、ED-034、ED-049 九份专项文件；任一失败按门禁零停工。ED-042 仅外部依赖列示，不运行其跨会话用例、不作替代验收（见 FR-4）。运行环境统一为 `python3.12` 加 `--import-mode=importlib`，并以临时目录作 `HOME` 与 `AGX_HOME` 前置（实施时先创建临时目录，再以 `HOME=<临时目录> AGX_HOME=<临时目录>` 前缀执行下列命令）。
- 解释器满足 `requires-python >=3.10`；依赖与同目录既有托管测试相同（`pytest`、`pytest-asyncio`、`httpx`），经 ASGI 直连应用，不需真实端口、数据库或模型凭据（脚本替身按角色分发）。
- 多智能体会话须在云端环境且宿主线程开关开启（测试内配置置位）；样本成员只回复文本，不写文件、不执行命令。
- 显式路径口径与前八棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed047_tool_approval.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed049_audit_redaction.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed043_thread_attribution.check.py -q --import-mode=importlib
```

前九条为串行前置与门禁证据，第十条为本计划局部判定；整项签收按 FR-5 在交付环境以真实多智能体会话另行全链复核。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed043_thread_attribution.check.py -q --import-mode=importlib`
  退出码为 0 且无跳过时，仅记离线归属局部通过；FR-4 为只读登记结论（不运行既有线程脚本），不计入通过项。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。本机通过不标记整项完成。
- 整项签收：须在实际交付环境以真实多智能体会话完成 FR-5 全链且 D1–D5 无阻塞性未决时方记整项完成；缺交付证据时记 `blocked`。禁止以单测、静态配置或主线程文本拼凑冒充双侧归属全链。

## 8. 回滚方式

本计划不改生产代码与任何开关缺省，回滚即删除新增专项文件 `tests/managed/ed043_thread_attribution.check.py`；测试内合成标识与标记随进程结束消失，无残留线程或文件。触发任一门禁时停工回报。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed043_thread_attribution.check.py
```

- 不得碰的文件或函数：`agenticx/managed/host/threads.py` 全部；`agenticx/managed/host/actor.py` 的线程装配与续跑段；`agenticx/managed/host/continuation.py` 的唤醒文本；`agenticx/managed/host/service.py` 的线程折叠与列表；`agenticx/managed/host/routes.py` 的线程路由；`agenticx/managed/testing.py` 的脚本工厂；`tests/managed/test_threads.py` 全部；ED-031 至 ED-036、ED-047、ED-103、ED-034、ED-049 的专项测试文件；主规划与前九棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
