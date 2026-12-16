# ED-054 任务继承工作空间的上下文与记忆

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 考证树 `07-integration` 分支 `integration/enterprise-delivery`，提交 `6c7054436b5a862e32f8114198364a65633b86ba`，2026-12-16；实施树 `01-runtime` 分支 `feat/ed-runtime`，提交 `cb175900107256c5de826c797384767b0134e138`，是考证提交的祖先（其后仅空间改名三提交，`agenticx/studio/server.py` 与 `agenticx/studio/session_manager.py` 有纯增行，本文锚点函数未改）。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换；开工前先把 01-runtime 同步到考证提交并逐锚点复核。

---

## 1. Goal

用一个不联网、不调模型的合成测试文件，把「任务继承工作空间的上下文与记忆」拆成三条运行时声称逐条钉死或钉成现状：(a) `context_files` 与 `taskspaces` 绑定；(b) 长期记忆召回；(c) 跨工作区不泄漏。已成立的（Meta 提示注入、委派的数据层同步、新会话不自动拉取）钉为通过；缺失的（委派/子智能体提示不含上下文正文与记忆、门户只带最近 30 条、分叉丢附加工作区）钉为当前行为并记 blocked。本条零生产改动，清单行「任务继承工作空间的上下文与记忆」保持黄色。

## 2. 根因与证据

对应主规划 G-03、G-04（ED-054 在 W2 的 WT04 队列）。先纠正一处映射：ED-054 不在 `../wave0/02.md`（该文件只覆盖 ED-031~049、103），在 `../wave0/04.md` 第 5 行，等级 B需补，摘要为「房间/项目内仅继承最近 30 条房间消息，未见跨会话长期记忆在共享空间新建会话时继承注入」。`../wave0/02-review.md` 未点名 ED-054；实际管辖本条的复核是 `../wave0/04-review.md` 第 9 行：「按空间验证技能与连接器共享、新任务继承上下文与记忆、空间改名后重开续用及删除」，其第 1 行说明复核优先于原表统计。本条按 04-review 执行，02-review 只作相邻背景，不作开工条件。

```mermaid
flowchart LR
  meta["Studio Meta 会话"] -->|"提示含正文/工作区/记忆召回"| model["模型"]
  new["新建同分身会话"] -->|"仅默认工作区,无自动拉取"| iso["隔离成立,继承不成立"]
  fork["fork/continue-from"] -->|"拷 files+历史,丢附加 taskspaces"| partial["部分继承"]
  deleg["delegate_to_avatar"] -->|"数据已同步,提示仅路径提示"| dpart["数据继承,提示不继承"]
  spawn["spawn_subagent"] -->|"拷 files 键名+父摘要"| spart["键名继承,正文不继承"]
  portal["门户房间任务"] -->|"只带最近 30 条消息"| pblocked["blocked"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 先前线索核实：`sql-store.test.ts` 恰有 24 条 `it`，内容是房间/项目成员与租户门、设置回读、消息幂等与合并；对 `context_files`、`taskspace`、提示注入、记忆召回的断言为零（仅假客户端变量名含 `memory`）。它证明存储层隔离，不证明运行时继承，行未划掉是对的 | `enterprise/apps/web-portal/src/lib/collab-room/sql-store.test.ts`；另见同目录已存在的 `2026-12-15-ed-054-space-sharing.plan.md`（主题是空间技能清单回读，与本条编号撞车，见第 10 节待决） | 96 至 823（24 条） |
| 门户三条回复路径都只带最近 30 条：云端 `listMessages(limit:30)` 并 `slice(-30)`，桌面任务同，Meta 同；托管路径常量 30 并截尾。项目 `instructions` 字段只在创建落库与回读，回复链从不注入 | `lib/collab-room/agent-reply.ts` 的 `buildCloudAgentPrompt`、`buildDesktopTaskInput`、`enqueueDesktopWorkerTask`、`triggerCloudAgentReply`；`meta-reply.ts` 的 `buildMetaPrompt`、`triggerMetaReply`；`ma-agent-reply.ts` 的 `buildRoomContextText`；`types.ts` 的 `CollabProject.instructions` | agent-reply.ts 79、99、127、233；meta-reply.ts 48 至 50、146；ma-agent-reply.ts 18、67 至 70；types.ts 22 |
| 门户托管路径每次触发新建 MA 会话，会话创建只传智能体、标题与代表用户；MA 侧会话只有一个默认工作区任务空间，历史就是门户拼的那一段文本 | `lib/collab-room/ma-runtime-client.ts` 的 `createMaSession`；`ma-agent-reply.ts` 与 `ma-desktop-reply.ts` 的运行函数；`agenticx/managed/builder.py` 的 `build` | ma-runtime-client.ts 148 至 165；builder.py 127 |
| 本机桌面工人旧链：按「智能体:房间」复用本地 Studio 会话，续聊的历史留在本机；新建房间会话只传 `avatar_id`，不传继承源、不传工作区；喂给模型的下一步输入只是渲染后的最近消息 | `agenticx/runtime/enterprise_worker.py` 的 `_ensure_session`、`_run_task`、`_render_room_input` | 251 至 264、802 至 833 |
| Studio 新建会话：只有显式 `inherit_from_session_id` 才拷前一会话摘要、`context_files` 与子智能体结果草稿，不拷任务空间；工作目录优先级是显式传入、分身配置、默认 | `agenticx/studio/server.py` 的 `create_session` | 7524 至 7612（继承段 7550 至 7602） |
| 会话管理器新建只给本会话默认工作区，代码注释明示不拉全局清单；绑定分身也不拉；全局清单同步函数存在但全仓无生产调用方（仅既有测试调用） | `agenticx/studio/session_manager.py` 的 `create`、`apply_avatar_binding`、`_sync_taskspaces_with_global`、`_sync_all_sessions_from_global` | 775 至 796、4341 至 4355、4127 至 4171 |
| 分叉与续聊：拷工作目录、聊天史、智能体消息、上下文文件、草稿与产物，不拷托管层任务空间列表，附加目录丢失且默认目录指向新分叉自己的根；检查点分叉是例外，拷任务空间 | 同上，分叉三函数 | 2082 至 2100、2104 至 2158、2161 至 2196 |
| Meta 提示全量注入：工作区主体上下文（全局用户档与本主体身份/行为/长期记忆/今日记忆）、任务空间块、上下文文件正文块、按最近 5 条用户消息的记忆召回都在构建器内；跨会话摘要只在显式继承标记时注入，新会话保持干净 | `agenticx/runtime/prompts/meta_agent.py` 的 `_build_workspace_context_block`、`_build_memory_recall_context`、`_build_session_summary_context`、`_build_taskspaces_context`、`_build_context_files_block`、`build_meta_agent_system_prompt` | 182 至 229、398 至 480、482 至 530、563 至 609、866 至 1157 |
| 大提示走易失段：构建器以 `include_volatile=False` 把上述状态存入会话，运行时取成请求级会话上下文消息追加在历史之后；显式传入系统提示时运行时直接用该提示，不再调用默认构建器 | 同上构建器尾段；`agenticx/runtime/agent_runtime.py` 的 `run_turn` 会话上下文段 | meta_agent.py 1147 至 1157；agent_runtime.py 4708 至 4710、4972 至 4990 |
| 记忆召回的范围是主体（全局工作区加当前分身工作区），不是任务空间也不是门户项目；`USER.md` 只取全局基线；回合归档只回同一会话 | `agenticx/memory/recall.py` 的 `_filter_workspace_rows_for_subject`、`search_memory_for_chat`；`agenticx/memory/workspace_memory.py` 的 `search_turns_sync` | recall.py 34 至 57、194 至 226；workspace_memory.py 473 起 |
| Studio 分身直聊分支（桌面工人与分身窗格走此路）：提示只拼分身身份与工作目录，再追加任务空间块、技能块与上下文文件正文块；没有记忆召回段、没有主体工作区上下文块，与 Meta 分支不对齐 | `agenticx/studio/server.py` 的 `_build_avatar_direct_prompt` 与聊天路由分支；易失段只在 Meta 构建器与默认执行构建器存入 | server.py 4963、4974 至 5043、5196 至 5258；agent_runtime.py 1685 |
| 委派给分身：每个委派新建隔离会话；运行前把父会话任务空间克隆进会话与托管层、把父上下文文件合并进会话字典、继承沙箱策略，输入里附绝对路径提示（仅路径）；但委派系统提示是手拼的，只含分身身份与单一工作目录，不含上下文正文、任务空间列表与记忆召回；会话上也没有主体绑定标记 | `agenticx/runtime/meta_tools.py` 的 `_find_or_create_avatar_session`、`_run_delegation_in_avatar_session`、`_clone_taskspaces`、`_collect_path_hints` | 1888 至 1926、2076 至 2265（同步 2101 至 2129，提示 2170 至 2211，提示入参 2309 至 2318） |
| 临时子智能体：隔离会话拷父上下文文件字典与父工作目录，系统提示只列文件键名并可选附父对话最近摘要（上限 800 字）；不拷任务空间，提示不含正文与记忆召回 | `agenticx/runtime/team_manager.py` 的 `_build_isolated_session`、`_build_parent_context_summary`、`_build_subagent_system_prompt`、`_run_subagent` | 337 至 358、360 至 470、1547、1614 至 1622 |
| 既有测试已钉的面（本条只引用不重测）：任务空间按会话隔离、同分身两会话也不互串、绑定分身不拉全局、显式同步只同分身生效；记忆主体过滤、新会话召回同主体笔记而他主体落空、回合只同会话；跨会话摘要只在显式继承标记时注入；委派暂停态（源会话为空跑）。无人测委派/子智能体的上下文同步与提示内容、新会话不自动继承、分叉丢任务空间 | `tests/test_session_manager_persistence.py`、`tests/test_ed013_cross_session_memory.py`、`tests/test_smoke_trinity_session_summary.py`、`tests/test_smoke_delegation_paused.py` | 见各文件对应函数名（第 6 节逐条指） |
| 起草时进程内探针（临时 HOME、临时根、假运行时捕获提示与会话、未改仓库文件）：新会话仅默认工作区且上下文为空；分叉拷上下文与历史但附加目录丢失、默认路径与源不一致；显式同步同分身拉到、他分身拉不到、创建不自动拉；Meta 构建器三标记（正文、附加路径、记忆行）全在且召回入参带主体与会话；委派会话数据同步（任务空间克隆加分身目录、文件合并）、提示三标记全无、输入只有路径；子智能体文件字典已拷、提示只有键名与父摘要、任务空间属性缺席 | 同上各函数，进程内观测 | 见左列函数 |

结论（逐项判）：

- (a) 绑定继承：Meta 会话成立（正文与任务空间都进模型）；纯新建会话不自动继承（设计即隔离）；分叉部分成立（丢任务空间）；委派数据层成立、提示层不成立；子智能体键名层成立、正文与任务空间不成立；门户与托管面只有最近 30 条消息，不成立。
- (b) 长期记忆：Meta 会话成立且按主体过滤；委派、子智能体、分身直聊、门户四面均无召回注入，不成立。门户「源头写入长期偏好后于共享空间新会话引用、超 30 条仍可引用」的原验收句，按现代码必失败。
- (c) 隔离：任务空间按会话隔离成立；普通新会话不串台成立（靠不继承）；记忆按主体过滤成立。但同一分身在不同任务空间、不同门户项目之间共享同一主体记忆——「工作空间」一级的隔离未定义也未实现，见第 10 节待决，不在本条断言为通过。
- 既有 24 条存储测试只覆盖租户与成员门，不测上面任一提示面，本条不重复其结论，也不以其绿冒充继承成立。

## 3. In scope / Out of scope

### In scope

- 在 01-runtime 仓库根新增 `tests/ed054_context_inheritance.check.py`，用假运行时、假托管对象与内存临时根钉死第 6 节 FR-1 至 FR-6 的数据同步、Meta 提示注入与隔离三面（见 5.1）。
- 把 FR-7 的缺失面（委派/子智能体提示、分身直聊记忆、门户三路径、分叉任务空间）登记为 pinned-blocked：测试断言当前缺席形态，文本写明锚点与待决，不写假装通过的用例。
- 交付记录分段记账：离线钉死段可记通过，提示继承段与清单段保持 blocked/yellow（见第 4 节）。

### Out of scope

- 任何生产行为改动：不给委派/子智能体/分身直聊提示加上下文正文或记忆召回，不改分叉任务空间，不给门户接长期记忆或项目说明注入，不新增全局同步的生产调用。以上都是决策后的新条目，本条只钉现状。
- 门户存储层（ED-054 撞车计划的设置回读与成员可见性）、技能与连接器共享（ED-053）、空间改名与删除（ED-055）、双人共推（ED-056）、工作空间列表隔离键（ED-080）的代码与测试。
- 真实会话、真实模型、真实数据库、目标机留痕；宿主托管会话实跑。离线替身只验函数与数据形态，不冒充实测。
- 同一分身跨任务空间记忆是否应隔离的口径制定（第 10 节待决），及记忆存储改到工作空间维度的任何设计。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端联验任务，也没有目标环境样本。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-054`。`plan` 为 `2026-12-16-ed-054-context-inheritance`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「任务继承工作空间的上下文与记忆」整体，不是离线命令本身。本条这项保持 `blocked`：提示面缺失仍在（FR-3、FR-4 后半、FR-7），且无真实会话证据。完成判定退出码为 0、输出为全数通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。收集失败同样是 `blocked`；断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`prompt_inheritance=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`、或把 `sheet` 写成已划掉，这条记录就不合格。编号撞车未裁决前（第 10 节），同一 `id` 的另一份记录由协调方合并，本条不自创第二编号。

清单项不能由本条离线测试划掉，原因有四条：

1. 表内验收要在共享空间新会话首轮引用源头写入的长期偏好，且超 30 条历史仍可引用。现代码在门户与委派面没有这条注入，本条测试如实钉成缺席，不替它造绿。
2. 主规划第 3.2 节禁止以替身冒充实测；本条全程假运行时。
3. `04-review.md` 第 1 行写明原表只是静态复核，合成测试仍是新线索而非现场证据。
4. 同一分身跨工作区的记忆范围未裁决；裁决前无法宣称隔离成立。

本条沿用的既有字符串，不新造同义名：

- 上下文正文标记：`ED054CTX-A-CONTENT`
- 记忆召回节标题：`相关历史记忆（自动召回）`
- 记忆行标记：`ED054MEMORY-MARKER`
- 父摘要标记：`ED054PARENT-SUMMARY-MARKER`
- 上下文键：`@file:note-a`
- 显式继承标记：`[context_inherited]`
- 跨会话摘要节标题：`其他会话摘要（跨会话延续）`（节标题以实现为准，只断言其缺席，不复制全文）

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 01-runtime 仓库根新建 `tests/ed054_context_inheritance.check.py`。文件名不是 `test_*.py`，默认套件不会收它；显式路径加 `--import-mode=importlib` 才收集。07-integration 只放本计划，不放测试文件。文件头模块说明写明三条声称与 blocked 分界，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：委派同步、子智能体提示、新会话不自动继承、分叉丢任务空间四面无用例；既有委派测试的源会话为空（`tests/test_smoke_delegation_paused.py` 全程不传 `source_session`），不测同步。
- 改之后：写入下面这个文件。期望值全部独立字面量（路径以 `tmp_path` 现算，不写死机器路径）。假运行时只捕获入参与提示并立刻返回终态事件，不起网络、不调模型。会话管理器用既有测试的手法覆盖存储根到临时目录，不得改其构造语义。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/runtime/meta_tools.py`、`agenticx/runtime/team_manager.py`、`agenticx/runtime/prompts/meta_agent.py`、`agenticx/studio/session_manager.py`、`agenticx/studio/server.py`、`agenticx/memory/recall.py` 或任何门户文件。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-054 runtime claim: workspace context/memory inheritance (offline pin).

Data-level sync, Meta prompt injection and isolation-by-non-inheritance
are pinned as current behaviour. Prompt-level inheritance for delegation,
spawned subagents, avatar-direct chat and the portal room paths is
asserted absent on purpose and stays blocked; see the ED-054 plan.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import types
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.memory.session_store import SessionStore
from agenticx.runtime import meta_tools
from agenticx.runtime.events import EventType, RuntimeEvent
from agenticx.runtime.prompts.meta_agent import (
    _session_has_explicit_context_inheritance,
    build_meta_agent_system_prompt,
)
from agenticx.runtime.team_manager import AgentTeamManager, SubAgentContext
from agenticx.studio.session_manager import SessionManager

_CTX = "ED054CTX-A-CONTENT"
_MEM = "ED054MEMORY-MARKER"
_SUM = "ED054PARENT-SUMMARY-MARKER"
_KEY = "@file:note-a"
_OWN_KEY = "@file:own"
_OWN = "OWN-CONTENT"


def _manager(tmp_path: Path) -> SessionManager:
    manager = SessionManager()
    manager._session_store = SessionStore(tmp_path / "sessions.sqlite")
    manager._sessions_root = str(tmp_path / "sessions")
    manager._taskspaces_root = str(tmp_path / "taskspaces")
    return manager


def _seed_session(manager: SessionManager, tmp_path: Path) -> tuple[Any, str]:
    managed = manager.create(session_id="ed054-a")
    managed.avatar_id = "avatar-a"
    managed.studio_session.context_files = {_KEY: _CTX}
    managed.studio_session.chat_history = [{"role": "user", "content": "hi-a"}]
    attached = tmp_path / "attached-a"
    attached.mkdir(parents=True, exist_ok=True)
    manager.add_taskspace("ed054-a", path=str(attached), label="ATT-A")
    manager.persist("ed054-a")
    return managed, str(attached.resolve())


class _FakeTeam:
    async def _emit(self, event: RuntimeEvent) -> None:
        return None


def _run_delegation(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    source: Any,
) -> tuple[dict[str, Any], Any, Any]:
    captured: dict[str, Any] = {}

    class CapturingRuntime:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        async def run_turn(self, *args: Any, **kwargs: Any):
            session = args[1]
            captured["input"] = str(args[0])
            captured["system_prompt"] = str(kwargs.get("system_prompt") or "")
            captured["session_context_files"] = dict(
                getattr(session, "context_files", {}) or {}
            )
            captured["session_taskspaces"] = list(
                getattr(session, "taskspaces", []) or []
            )
            yield RuntimeEvent(
                type=EventType.FINAL.value, data={"text": "done"}, agent_id="d1"
            )

    monkeypatch.setattr(
        meta_tools,
        "ProviderResolver",
        types.SimpleNamespace(resolve=lambda **_: object()),
    )
    import agenticx.runtime.agent_runtime as agent_runtime_module

    monkeypatch.setattr(agent_runtime_module, "AgentRuntime", CapturingRuntime)

    avatar_session = types.SimpleNamespace(
        workspace_dir="",
        provider_name="openai",
        model_name="gpt-4o-mini",
        agent_messages=[],
        chat_history=[],
        artifacts={},
        context_files={_OWN_KEY: _OWN},
        taskspaces=[
            {"id": "default", "label": "fresh", "path": str(tmp_path / "fresh-default")}
        ],
    )
    avatar_managed = types.SimpleNamespace(
        studio_session=avatar_session,
        session_id="avatar-sess-1",
        avatar_id="avatar-a",
        avatar_name="Coder",
        taskspaces=[],
        _delegation_info=None,
        get_confirm_gate=lambda _x: object(),
        get_or_create_team=lambda **_k: object(),
    )
    avatar_config = types.SimpleNamespace(
        id="avatar-a",
        name="Coder",
        role="Engineer",
        system_prompt="",
        default_provider="openai",
        default_model="gpt-4o-mini",
        workspace_dir="/tmp/ed054-avatar-ws",
    )
    asyncio.run(
        meta_tools._run_delegation_in_avatar_session(
            avatar_managed=avatar_managed,
            avatar_config=avatar_config,
            task="do it",
            meta_scratchpad={},
            delegation_id="d1",
            session_manager=types.SimpleNamespace(persist=lambda _sid: None),
            cancel_event=asyncio.Event(),
            meta_team_manager=_FakeTeam(),
            source_session=source,
        )
    )
    return captured, avatar_managed, avatar_session


def _source(tmp_path: Path, attached: str) -> types.SimpleNamespace:
    return types.SimpleNamespace(
        taskspaces=[
            {"id": "default", "label": "WS-A", "path": str(tmp_path / "ws-a")},
            {"id": "ts-attached", "label": "ATT", "path": attached},
        ],
        context_files={_KEY: _CTX},
        workspace_dir=str(tmp_path / "ws-a"),
        command_permissions=None,
        path_rules=None,
    )


def test_meta_prompt_injects_context_taskspaces_and_scoped_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: dict[str, Any] = {}

    def fake_recall(*_args: Any, **kwargs: Any) -> types.SimpleNamespace:
        seen.update(kwargs)
        return types.SimpleNamespace(
            matches=[{"text": _MEM, "source": "workspace"}]
        )

    monkeypatch.setattr(
        "agenticx.memory.recall.search_memory_for_chat_sync", fake_recall
    )
    session = StudioSession(
        provider_name="openai",
        model_name="gpt-4o-mini",
        workspace_dir=str(tmp_path / "ws-a"),
    )
    session.session_id = "ed054-sess-new"
    session.context_files = {_KEY: _CTX}
    session.chat_history = [
        {"role": "user", "content": "ED054QUERY about the attached note"}
    ]
    setattr(session, "bound_avatar_id", "avatar-a")
    attached = str(tmp_path / "ws-attached")
    prompt = build_meta_agent_system_prompt(
        session,
        taskspaces=[
            {"id": "default", "label": "WS-A", "path": str(tmp_path / "ws-a")},
            {"id": "ts-attached", "label": "ATT", "path": attached},
        ],
    )
    assert _CTX in prompt
    assert attached in prompt
    assert _MEM in prompt
    assert seen.get("avatar_id") == "avatar-a"
    assert seen.get("session_id") == "ed054-sess-new"
    assert _session_has_explicit_context_inheritance(session) is False
    assert "[context_inherited]" not in prompt
    assert "其他会话摘要" not in prompt


def test_delegation_syncs_taskspaces_and_context_files_at_data_level(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    attached = str(tmp_path / "ws-attached")
    captured, managed, session = _run_delegation(
        monkeypatch, tmp_path, _source(tmp_path, attached)
    )
    paths = [row["path"] for row in captured["session_taskspaces"]]
    assert paths[0] == str(tmp_path / "ws-a")
    assert attached in paths
    assert any(str(p).endswith("ed054-avatar-ws") for p in paths)
    assert [row["path"] for row in managed.taskspaces] == paths
    assert captured["session_context_files"] == {_OWN_KEY: _OWN, _KEY: _CTX}
    assert attached in captured["input"]
    assert _KEY in captured["input"]

    empty = types.SimpleNamespace(
        taskspaces=[], context_files={}, workspace_dir="",
        command_permissions=None, path_rules=None,
    )
    captured2, _managed2, _session2 = _run_delegation(monkeypatch, tmp_path, empty)
    paths2 = [row["path"] for row in captured2["session_taskspaces"]]
    assert attached not in paths2
    assert _CTX not in captured2["session_context_files"].values()


def test_delegation_prompt_pins_absent_context_content_and_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    attached = str(tmp_path / "ws-attached")
    captured, _managed, _session = _run_delegation(
        monkeypatch, tmp_path, _source(tmp_path, attached)
    )
    prompt = captured["system_prompt"]
    assert _CTX not in prompt
    assert attached not in prompt
    assert "相关历史记忆" not in prompt
    assert _CTX not in captured["input"]


def test_spawn_child_copies_context_files_keys_and_parent_summary_only(
    tmp_path: Path,
) -> None:
    attached = str(tmp_path / "ws-attached")
    base = StudioSession(
        provider_name="openai",
        model_name="gpt-4o-mini",
        workspace_dir=str(tmp_path / "ws-a"),
    )
    base.context_files = {_KEY: _CTX}
    base.chat_history = [{"role": "user", "content": _SUM}]
    base.scratchpad = {}
    setattr(
        base,
        "taskspaces",
        [{"id": "ts-attached", "label": "ATT", "path": attached}],
    )
    manager = object.__new__(AgentTeamManager)
    manager.base_session = base
    child = manager._build_isolated_session()
    context = SubAgentContext(
        agent_id="sa-x", name="w", role="worker", task="t",
        context_files=dict(base.context_files), inherit_parent_context=True,
    )
    prompt = manager._build_subagent_system_prompt(context, child)
    assert child.context_files == {_KEY: _CTX}
    assert _KEY in prompt
    assert _SUM in prompt
    assert _CTX not in prompt
    assert attached not in prompt
    assert "相关历史记忆" not in prompt
    assert attached not in str(getattr(child, "taskspaces", []))

    other = StudioSession(
        provider_name="openai",
        model_name="gpt-4o-mini",
        workspace_dir=str(tmp_path / "ws-b"),
    )
    manager.base_session = other
    child2 = manager._build_isolated_session()
    assert child2.context_files == {}


def test_new_same_avatar_session_does_not_auto_inherit(tmp_path: Path) -> None:
    manager = _manager(tmp_path)
    _a, attached = _seed_session(manager, tmp_path)
    fresh = manager.create(session_id="ed054-b")
    fresh.avatar_id = "avatar-a"
    rows = manager.list_taskspaces("ed054-b")
    assert attached not in [row["path"] for row in rows]
    assert [row["id"] for row in rows] == ["default"]
    assert fresh.studio_session.context_files == {}


def test_fork_copies_context_files_but_loses_attached_taskspaces(
    tmp_path: Path,
) -> None:
    manager = _manager(tmp_path)
    source, attached = _seed_session(manager, tmp_path)
    source_default = manager.list_taskspaces("ed054-a")[0]["path"]
    source_ws = str(source.studio_session.workspace_dir)
    forked = manager.fork_session("ed054-a")
    assert forked is not None
    assert forked.studio_session.context_files == {_KEY: _CTX}
    assert forked.studio_session.chat_history == [
        {"role": "user", "content": "hi-a"}
    ]
    assert str(forked.studio_session.workspace_dir) == source_ws
    fork_paths = [row["path"] for row in (forked.taskspaces or [])]
    assert attached not in fork_paths
    assert fork_paths[0] != source_default


def test_global_taskspace_sync_is_explicit_and_avatar_scoped(
    tmp_path: Path,
) -> None:
    manager = _manager(tmp_path)
    same = manager.create(session_id="ed054-b")
    same.avatar_id = "avatar-a"
    global_dir = tmp_path / "global-a"
    global_dir.mkdir(parents=True, exist_ok=True)
    manager._save_global_taskspaces(
        [{"id": "ts-g", "label": "G", "path": str(global_dir)}],
        scope_key="avatar:avatar-a",
    )
    resolved = str(global_dir.resolve())
    assert resolved not in [
        row["path"] for row in manager.list_taskspaces("ed054-b")
    ]
    manager._sync_taskspaces_with_global(same)
    assert resolved in [row["path"] for row in manager.list_taskspaces("ed054-b")]

    other = manager.create(session_id="ed054-c")
    other.avatar_id = "avatar-b"
    manager._sync_taskspaces_with_global(other)
    assert resolved not in [
        row["path"] for row in manager.list_taskspaces("ed054-c")
    ]

    meta = manager.create(session_id="ed054-meta")
    manager._sync_taskspaces_with_global(meta)
    assert resolved not in [
        row["path"] for row in manager.list_taskspaces("ed054-meta")
    ]
```

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `meta_tools._run_delegation_in_avatar_session`、`team_manager._build_subagent_system_prompt`、`meta_agent.build_meta_agent_system_prompt`、`session_manager` 的创建/分叉/同步三面、`server.create_session` 与聊天提示分支、`memory/recall.py`，不修改任何门户文件。
- 改之前：Meta 面注入三件齐全；委派与子智能体只同步数据不注入正文；新会话不自动继承；分叉丢附加任务空间。
- 改之后：仍是这样。本条不加参数、不加提示段、不补生产调用方。上面断言缺席的用例就是为将来修复留的门：谁改提示面，必须先更新本计划结论再改断言。

### 5.3 blocked 面登记（只登记，不造用例）

以下子声称在本条记 blocked，证据是第 2 节锚点，离线结论不得越级：

- 委派提示与子智能体提示的上下文正文、任务空间列表、记忆召回（FR-3 与 FR-4 后半已钉缺席形态）。
- Studio 分身直聊提示的记忆召回与主体长期上下文（分支代码无对应调用；嵌套构建函数不可离线直测，本条不写源码扫描式假绿）。
- 门户云端、桌面工人旧链、托管三路径的长期记忆与项目说明注入（只有最近 30 条；`instructions` 从不进提示；创建托管会话不传工作区材料）。
- 分叉/续聊的附加任务空间继承（含默认目录不一致），以及普通新建会话按设计不自动继承全局任务空间、全局同步无生产调用方。
- 同一分身跨任务空间与跨门户项目的记忆范围（第 10 节待决裁决前不判泄漏也不判合规）。

## 6. FR / NFR / AC

- **FR-1**：WHEN Meta 会话带有上下文文件正文、传入含附加目录的任务空间列表且最近用户消息命中记忆召回，THEN 构建出的系统提示同时含正文标记、附加路径与记忆行标记，召回入参的范围是该会话绑定的分身与本会话 id；无显式继承标记的新会话提示不含跨会话摘要。
  - AC-1.1：`tests/ed054_context_inheritance.check.py::test_meta_prompt_injects_context_taskspaces_and_scoped_memory` 以独立字面量断言三标记在提示中、捕获的召回参数为 `avatar_id="avatar-a"` 与 `session_id="ed054-sess-new"`、继承门为假且提示无继承标记与跨会话摘要节标题。
- **FR-2**：WHEN 委派运行的源会话带默认加附加任务空间与上下文文件，THEN 分身会话的任务空间等于父克隆并追加分身工作目录、托管层同步同一列表、会话上下文文件合并父子双方、委派输入含附加路径与文件键；换空源会话的第二次委派不带第一次的附加路径与正文。
  - AC-2.1：同文件 `test_delegation_syncs_taskspaces_and_context_files_at_data_level` 以假运行时捕获断言上述数据面逐项相等且第二次运行两标记缺席。
- **FR-3**：WHEN 同一委派运行，THEN 委派系统提示与委派输入都不含上下文正文标记，系统提示不含附加路径且无记忆召回节（当前行为，blocked 子声称的钉死形态）。
  - AC-3.1：同文件 `test_delegation_prompt_pins_absent_context_content_and_memory` 断言正文标记在提示与输入中缺席、附加路径与记忆节标题在提示中缺席。本条通过只证明缺席形态被钉住，不证明继承成立。
- **FR-4**：WHEN 子智能体管理器以带上下文文件、附加任务空间与父对话标记的基础会话构建隔离会话并生成系统提示，THEN 子会话文件字典等于父字典、提示含文件键名与父摘要标记、不含正文标记与附加路径且无记忆节、子会话无附加任务空间属性；换空基础会话的子会话文件字典为空。
  - AC-4.1：同文件 `test_spawn_child_copies_context_files_keys_and_parent_summary_only` 以 `object.__new__` 构造管理器只调两个构建方法（不起子进程、不跑模型），断言上述在场与缺席两组。
- **FR-5**：WHEN 同一分身新建第二个会话或分叉第一个会话，THEN 新会话只有自己的默认工作区且上下文文件为空（不自动继承）；分叉拷上下文文件、聊天史与工作目录，但附加任务空间缺席且默认路径不等于源默认路径（当前行为）。
  - AC-5.1：同文件 `test_new_same_avatar_session_does_not_auto_inherit` 与 `test_fork_copies_context_files_but_loses_attached_taskspaces` 以临时根中的合成行断言两组结果；期望独立于实现自产。
- **FR-6**：WHEN 全局任务空间清单已按某分身范围落盘，THEN 新建会话创建后不自动含该目录（显式同步前缺席），显式同步后同范围会话含该目录、异范围与元会话不含（机制存在、无生产调用方，blocked 登记见 5.3）。
  - AC-6.1：同文件 `test_global_taskspace_sync_is_explicit_and_avatar_scoped` 断言同步前缺席、同步后同分身在场且异分身与元缺席。验收口径：此断言只证明函数语义，不证明生产路径会调用它。
- **FR-7**：WHEN 门户房间产生新任务（云端、桌面工人、托管三路径）或 Studio 分身直聊，THEN 任务应继承工作区长期偏好且超过最近消息窗仍可引用（当前 blocked：门户只带最近 30 条且项目说明从不注入，分身直聊分支无记忆召回调用）。
  - AC-7.1：本项无离线通过用例。验收人以命令 `rg -n "instructions|memory|recall" enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts enterprise/apps/web-portal/src/lib/collab-room/meta-reply.ts enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts` 复核门户三路径无长期记忆注入调用（`instructions` 仅落库面命中）、并按第 2 节分身直聊锚点确认聊天分支无记忆召回调用，即记 blocked；禁止以 FR-1 的 Meta 面通过、存储层 24 条绿或单用户房间消息冒充本项成立。待提示面决策落地后另立实施条并以真实双会话证据验收。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不调模型、不启服务、不读写真实主目录（仓库 `tests/conftest.py` 的自动隔离已把主目录指向临时根）。
  - AC-NFR1.1：在 01-runtime 根目录执行 `rg -n "pytest.skip|xfail|socket|create_ma_app|urllib" tests/ed054_context_inheritance.check.py`，退出码为 1。完成判定命令输出含 `7 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 01-runtime。生产模块与既有测试保持不动。
  - AC-NFR2.1：在 01-runtime 执行 `git diff --name-only` 与 `git status --short`，产品改动只有 `tests/ed054_context_inheritance.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 01-runtime 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest（解释器要求见 `pyproject.toml`：`requires-python >=3.10`，`python_files` 只收 `test_*.py`，故文件用 `.check.py` 名并加 `--import-mode=importlib`）。不需要网络、模型凭据、Docker 或目标机。不要在 07-integration 里创建这个测试文件。开工前先同步 01-runtime 到第 2 节考证提交并复核锚点函数未变。

```bash
python3.12 -m pytest tests/ed054_context_inheritance.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket|create_ma_app|urllib" tests/ed054_context_inheritance.check.py
```

第一条期望退出码 0，输出含 `7 passed`，不含 `skipped`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed054_context_inheritance.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 01-runtime 仓库根目录执行。退出码为 0、输出为 7 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`；同一份 `reason` 的后两段必须仍是 `prompt_inheritance=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「任务继承工作空间的上下文与记忆」可以划掉。收集到的用例不是 7 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 01-runtime 的 `tests/ed054_context_inheritance.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 01-runtime，路径相对该仓库根：

```text
tests/ed054_context_inheritance.check.py
```

- 不得碰的文件或函数：`agenticx/runtime/meta_tools.py` 的 `_run_delegation_in_avatar_session`、`_clone_taskspaces`；`agenticx/runtime/team_manager.py` 的 `_build_isolated_session`、`_build_subagent_system_prompt`、`spawn_subagent`；`agenticx/runtime/prompts/meta_agent.py` 的 `build_meta_agent_system_prompt`、`_build_memory_recall_context`；`agenticx/studio/session_manager.py` 的 `create`、`fork_session`、`continue_session_from_message`、`_sync_taskspaces_with_global`；`agenticx/studio/server.py` 的 `create_session` 与聊天提示分支；`agenticx/memory/recall.py` 全部；`agenticx/runtime/enterprise_worker.py` 全部；门户 `enterprise/apps/web-portal/src/lib/collab-room/` 全部与 `worker-tasks/types.ts`；`tests/test_session_manager_persistence.py`、`tests/test_ed013_cross_session_memory.py`、`tests/test_smoke_delegation_paused.py`、`tests/test_smoke_trinity_session_summary.py`、`tests/test_verify_run_sandbox.py`；`pyproject.toml`；同目录既有计划 `2026-12-15-ed-054-space-sharing.plan.md`（只读引用，不在本条改）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 待决与编号说明

- 编号撞车：根目录已有 `2026-12-15-ed-054-space-sharing.plan.md`，主题为空间技能与连接器清单回读，且 `sql-store.test.ts` 的 24 条与其对应。按 `04.md` 第 5 行，ED-054 的表内主题是上下文与记忆继承。本条按表内主题立项，文件名为 `2026-12-16-ed-054-context-inheritance.plan.md`。两份计划共用 C-01 的 `id=ED-054` 前，须由协调方裁决归属（合并、改号或分段），本条不改对方计划、不另造编号。
- 记忆范围口径：现行记忆按主体（全局加分身）过滤，不按任务空间或门户项目过滤。同一分身跨两个工作空间时记忆互通，是设计还是泄漏，须用户裁决；裁决前 FR-7 与 (c) 的工作空间级部分记 blocked。
- 提示面是否补齐：委派、子智能体、分身直聊、门户四面是否补上下文正文与记忆召回、由谁补、补到什么程度，须另行决策立项。本条只钉现状，不替决策选答案。
- 全局任务空间同步是否接生产：函数无生产调用方。是删除死代码还是接新建会话（接则与现行「新建不拉取」的隔离设计冲突），须与上一条一起裁决。


## 决策记录（ED-054，用户 2026-12-16 确认）

- 记忆范围：按主体复用。不新建工作区级记忆隔离；委派、子智能体与分身直聊复用主对话同一套上下文正文/任务空间注入与主体记忆召回。
- 实施面：运行时三面提示接线 + 分叉/续聊保留附加任务空间（默认工作区仍按会话隔离）。门户面（仅最近 30 条、无长期记忆与项目说明注入）单列后续缺口，不在本条闭环。
- 同号区分：既有 ed-054-space-sharing 计划为技能清单回读面，本条以 context-inheritance 文件名区分，划线以本条运行时继承为准。
