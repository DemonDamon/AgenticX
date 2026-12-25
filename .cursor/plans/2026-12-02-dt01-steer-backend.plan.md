# DT-01：插话持久队列、运行时边界注入、Studio API 与 SSE 事件

Planned-with: Grok 4.7
Suggested-Impl-Model: GPT-5.6
Parent-Plan: 2026-12-02-durable-turn-master

**文档类型：** 子规划。只实施总计划 C-02 / G-01。不改总计划第 5 节的文件名、字段名、状态名、事件名、HTTP 路径与错误码。

**起草时核对过的仓库：** `/Users/damon/myWork/AgenticX`，2026-12-02。下文行号是这次读文件时的行号。实施时若目标行已漂移，以锚点代码为准，不要按过期行号大段替换。

---

## 1. Goal

生成中的插话写入 `steer_inputs.jsonl`，在「上一轮工具结果已经全部进入模型上下文、下一次模型请求发出之前」注入为一条 user 消息；注入并写入 `messages.json` 成功才标 `applied`，注入前回合结束则标 `returned`，校验失败标 `failed`。

---

## 2. 根因与证据

对应总计划 **G-01**。消费端已接上，没有任何生产端调用 `enqueue`；停止时未注入的文本被静默清空；落盘只改内存里的一个列表。

| 事实 | 路径与锚点 | 这次读到的行号 |
|---|---|---|
| `TurnSteerQueue` 只有内存列表。`enqueue` 追加字符串，`discard` 是 `self._pending.clear()`，`drain(persist)` 在 `persist` 返回假或抛错时把该条留在 `_pending` | `agenticx/runtime/loop_detector.py` `class TurnSteerQueue` | L98-L131 |
| 全仓库没有 `turn_steer.enqueue(` 调用方。`rg "turn_steer\.enqueue"` 零命中。唯一的生产调用是下面两处 `discard` 和一处 `drain` | 同上 + `agent_runtime.py` | — |
| `_persist_steer_text` 只往 `session.chat_history` 追加；`chat_history` 不是 list 时才退到 `agent_messages`。metadata 只有 `{"source":"steer"}`。不写 `steer_id`、`applied_round`，不调用 `messages.json` | `agenticx/runtime/agent_runtime.py` `_persist_steer_text` | L2061-L2070 |
| `from agenticx.runtime.loop_detector import LoopDetector, TurnSteerQueue` | 同文件 | L74 |
| `self.turn_steer = TurnSteerQueue()` | `AgentRuntime.__init__` | L3619 |
| `self._current_turn_id: str = ""` | 同 `__init__` | L3608 |
| 每个 `run_turn` 在进入内层生成器之前赋值：`resume_turn_id` 非空则用它，否则 `checkpoint_store.new_turn_id()`，再没有 store 则 `uuid.uuid4().hex` | `AgentRuntime.run_turn` | L4121-L4123 |
| 新回合重置：`self.turn_steer.discard()`。此时 `_current_turn_id` **已经是本回合的新 id**（L4121 在 `_run_turn_inner` 之前） | `AgentRuntime._run_turn_inner` 开头 | L4245 |
| 轮次边界的停止：`if await _check_should_stop(): self.turn_steer.discard()` 然后 yield `STOP_MESSAGE` 并 `return` | 同函数，`for round_idx` 循环体最前 | L4837-L4840 |
| 注入点：`for steered in self.turn_steer.drain(lambda text: _persist_steer_text(session, text)): messages.append({"role":"user","content":steered})`。位于停止检查之后、`_write_run_checkpoint` 与 `ROUND_START` 之前 | 同循环 | L4841-L4842；checkpoint L4844；`ROUND_START` L4864 |
| 模型上下文在本轮稍后从 `agent_messages` 的新增尾部再拷一次 | 同循环 `if len(session.agent_messages) > synced_session_message_count` | L4909-L4913 |
| 发给 provider 之前会丢掉 metadata 等非协议字段 | `_strip_non_llm_message_fields` 定义 L1844；调用点 | L5147 |
| 工具配对修复函数。user 行会原样保留。本计划不改它，测试用它做断言 | `_sanitize_context_messages` | L1859-L1971 |
| 一条助手 `tool_calls` 在本轮工具循环开始前就写入 `messages` | `assistant_tool_message = {"role":"assistant",...}` 然后 `messages.append` | L7013-L7018 |
| 「并行」只打日志。`partition_tool_calls` 的结果没有传给 `execute_batches`。真正执行是顺序 `for call in tool_calls` | import L64；日志 L7060-L7065；循环 L7067。`execute_batches` 在 `agenticx/runtime/tool_orchestrator.py` L75，运行时主循环不调用它 | — |
| 每个工具结果追加到 `messages` 和 `session.agent_messages` 之后，把 `synced_session_message_count` 设成当前 `len(session.agent_messages)` | 工具循环尾部 | `messages.append` 工具行 L8100-L8106；`agent_messages.append` L8108-L8115；计数器 L8116 |
| 停止并 `return` 的其它位置 **不** 调用 `discard()` | 见第 5 节差异 3 | L5476-L5488、L5626-L5637、L6727-L6739、L7068-L7070、L7867-L7883 |
| `STOP_MESSAGE = "已中断当前生成"`。禁止改这个字符串 | 模块常量 | L551 |
| Studio 的 `AgentRuntime` 是 `chat()` 里的局部变量，**没有** `managed.runtime` | `agenticx/studio/server.py` `runtime = AgentRuntime(` | L4795-L4808 |
| 回合进行中 `execution_state` 先被写成 `"running"` | `manager.set_execution_state(payload.session_id, "running")` | L4715 |
| 结束时 `_finalize_chat_runtime` → `manager.set_execution_state(session_id, end_state)` | `server.py` | L1409 |
| 主 SSE：`live_reattach_enabled()` 为真才 `ensure_event_hub`，否则事件进局部 `event_queue` | `use_event_hub = live_reattach_enabled()` | L4717-L4719；发布 L5185-L5189 |
| 重新附着默认关 | `agenticx/studio/continuation.py` `live_reattach_enabled` → `runtime.live_reattach_enabled` 默认 `False` | L49-L51 |
| SSE 序列化不看枚举，只把 `RuntimeEvent.type` 放进 `SseEvent` | `_runtime_event_to_sse_lines` | `server.py` L1120-L1135 |
| `SseEvent` 只有 `type: str` 与 `data: dict` | `agenticx/studio/protocols.py` | L124-L126 |
| `SessionEventHub.publish` 在 hub 已关闭或 `runtime_done` 时直接返回，不入缓冲 | `agenticx/studio/session_event_hub.py` | L82-L93 |
| `ManagedSession` 字段到 `event_hub` 为止，没有运行时指针，也没有插话队列 | `agenticx/studio/session_manager.py` `class ManagedSession` | L405-L425 |
| `request_interrupt` 只把 session id 放进 `_interrupt_requests` | 同文件 | L918-L930 |
| `should_interrupt` | 同文件 | L990-L992 |
| `acquire_session_run_lock` | 同文件 | L952-L976 |
| 中途落盘回调丢掉了布尔返回值 | `server.py` `_mid_turn_persist_cb` | L4786-L4787 |
| 崩溃续跑的回调同样丢掉返回值 | `session_manager.py` `_default_resume_runner` 内 `_persist_cb` | L1298-L1299 |
| `incremental_persist` → `_persist_core_snapshots`：先 `messages.json`（`chat_history`），再 `agent_messages.json`。任一步抛错则返回 `False` | `incremental_persist` L1333-L1344；`_persist_core_snapshots` L2685-L2717 | — |
| 会话目录是 `SessionManager._sessions_root`，默认 `os.path.join(expanduser("~"), ".agenticx", "sessions")`，**不是** `agx_home()` | `__init__` | L674 |
| `messages.json` 路径 | `_messages_path` | L2882-L2883 |
| `CallLedger` 的 fsync 追加是要抄的样子：`mkdir`、`open(..., "a")`、`write(line+"\n")`、`flush`、`os.fsync`，整段在 `threading.RLock` 里。文件是 `<root>/<session_id>/call_ledger.jsonl`，`root` 默认 `agx_home()/ "sessions"` | `agenticx/reliability/call_ledger.py` `_append`；路径 | L300-L308；L89-L92 |
| `agx_home()` | `agenticx/utils/agx_home.py` | L123-L125 |
| 现有回归：未绑定文件的队列，`persist` 失败留在队列，`discard()` 后不再注入 | `tests/test_loop_detector.py` `test_steer_persist_failure_and_stop_drop` | L200-L211 |
| `client_turn_id` 仍是内存 `deque(maxlen=64)`。本计划不改它（那是 C-01 / DT-08） | `server.py` `chat` | L3786-L3800 |
| 路由都定义在 `create_studio_app()` 里面。已有外置注册函数的先例 | `register_run_replay_routes(...)` | L2328-L2333 |
| 鉴权 | `_check_token` | L2320-L2324。`AGX_DESKTOP_TOKEN` 为空则放行 |

`_check_should_stop`（L4232-L4241）在 `chat()` 里被设为 `manager.should_interrupt(session_id)`，断线时还有 `request.is_disconnected()`（L5121-L5126）。本计划不改这个判断。

---

## 3. In scope / Out of scope

### In scope

- 新模块 `agenticx/runtime/steer_store.py`。
- `TurnSteerQueue` 在**未绑定** store 时行为与现在一致；绑定 store 后从 `steer_inputs.jsonl` 读 `queued`。
- `AgentRuntime.run_turn` / `_run_turn_inner` 里列出的注入点、`returned` 发射点、`_active_turn_id` 的设置与清除。
- 新文件 `agenticx/studio/steer_routes.py`，以及 `server.py` 里的一行 import、一行注册、三处不超过 4 行的插入。
- `ManagedSession.steer_sse_queue`。
- 两处 mid-turn persist 回调改为返回 `incremental_persist` 的布尔值。
- 续跑入口在调用 `run_turn` 之前补上 `_session_manager` / `_session_id`，让 store 与 `messages.json` 落在同一个 `_sessions_root`。
- 本文件第 7 节列出的测试。

### Out of scope

- 桌面 UI（DT-02）：输入区「插话」按钮、气泡状态、把 `returned` 填回输入框。
- 「排队」（当前回合结束后自动成为下一回合）以及总计划第 10 节那一行。不新增状态 `reserved`。
- 停止按钮语义：`request_interrupt`、`should_interrupt`、`STOP_MESSAGE`、`turn_abort.py`、durable job 取消，都不改。停止仍然停止当前回合。
- 群聊路由。不要改 `server.py` 里 `group_use_event_hub` / `GroupChatRouter` 那段（约 L4369 起）。群聊回合不会设置 `_active_turn_id` 以外的新行为；群聊进行中调用本 API，因为 `_active_turn_id` 为空或 `execution_state` 不是本回合，返回 409 `turn_not_active`。
- 外部 harness 分支（`is_external_harness`，约 L3814）。不改。
- Enterprise：`enterprise/`、Go 网关、admin-console、web-portal。
- C-01 `turn_admissions.jsonl`、C-03 `events.jsonl`、C-04 及以后。不要改 `call_ledger.py`、`EventType` 枚举、`live_reattach_enabled` 的默认值。
- `execute_batches` / 真正的并行工具调度。现在主循环是顺序的；验收只要求「插话出现在本轮全部 tool 结果之后」，不要顺手把工具改成并行。
- 重做 `_sanitize_context_messages`、`_chat_history_append_deduped`、`_strip_non_llm_message_fields`。

---

## 4. 契约引用

实现总计划 **C-02**，原文约束如下，名称一个都不改。

三种动作里本计划只做「插话」和「停止时不要丢文本」。排队不实施。停止本身的行为不变。

持久文件：`~/.agenticx/sessions/<session_id>/steer_inputs.jsonl`（默认根就是这个；若进程把 `SessionManager._sessions_root` 指到别处，文件必须跟该会话的 `messages.json` 同目录，见差异 6）。fsync 追加。同一 `id` 最后一条为准。每条：

```json
{"v":1,"id":"<str>","turn_id":"<str>","text":"<str>","state":"queued|applied|returned|failed","created_at":0.0,"updated_at":0.0,"applied_round":null,"error":null}
```

`state` 只能是 `queued`、`applied`、`returned`、`failed`。`applied_round` 是 `int` 或 JSON `null`。`error` 是 `str` 或 JSON `null`。

状态机：

- `queued → applied`：user 消息已经写入两个视图 **并且** `messages.json` 持久化成功之后才写。
- `queued → returned`：回合在注入前结束（停止、正常结束、失败、崩溃恢复）。
- `queued → failed`：校验失败（超长、空白）。
- `applied`、`returned`、`failed` 是终态。禁止从终态写回 `queued`。

注入的 user 消息，`chat_history` 与 `agent_messages` 各一份，形状固定：

```json
{"role":"user","content":"<text>","metadata":{"source":"steer","steer_id":"<id>","applied_round":0}}
```

持久化失败则该条保持 `queued`，本轮不注入，两个视图里都不要留下这行。

单条上限 4000 个 Python 字符（`len(text)`，不是字节）。同一 `turn_id` 上 `state==queued` 最多 8 条。第 9 条新 id 返回 HTTP 429，body 为 `{"detail":"steer_queue_full"}`。不写 jsonl。

HTTP：

- `POST /api/sessions/{session_id}/steer`，body `{"steer_id":str,"turn_id":str,"text":str}`。
- 同 `steer_id` 且文本相同：200，body 就是那条记录（最后一条），不另开新状态。
- 同 `steer_id` 文本不同：409 `{"detail":"steer_id_conflict"}`，不追加。
- `turn_id` 不是当前运行回合：409 `{"detail":"turn_not_active"}`。
- `GET /api/sessions/{session_id}/steer?turn_id=` 返回列表。query 可空。

SSE：`steer.queued`、`steer.applied`、`steer.returned`、`steer.failed`。`data` 是上面的整条记录（含 `v`）。不要加进 `EventType` 枚举；`RuntimeEvent.type` 直接用这四个字符串。`_runtime_event_to_sse_lines` 不用改。

运行时接线点仍是现在的 `drain` 位置。两处已有 `discard()` 改为把仍为 `queued` 的项置 `returned`，不静默清空。

### 契约里没写死、本计划据此落地的选择

这些选择不改 C-02 的名字。实施时按这里做，不要另起一套。

1. **L4245 与 L4838 的范围不同。** L4121 已经把 `_current_turn_id` 设成新回合。若 L4245 把所有 `queued` 都标 `returned`，会把「刚刚被接受、turn_id 已经是新回合」的插话清掉。因此：
   - L4245（`scope="other"`）：`turn_id != 当前 _current_turn_id` 的 `queued` → `returned`。这覆盖正常结束、失败、崩溃后残留、未知 turn。当前回合自己的 `queued` 留着。
   - 停止路径（`scope="current"`）：`turn_id == 当前 _current_turn_id` 的 `queued` → `returned`。
   - 当前 `_current_turn_id` 为空时，两个 scope 都返回空列表，不把文件里的全部 `queued` 标掉。
2. **正常结束在 `done` 前归还未注入输入。** `AgentRuntime.run_turn` 消费完内层生成器后，先关闭 `_active_turn_id`，再用 `scope="current"` 发出 `steer.returned`；Studio 在外层生成器结束后发送 `done`。`SteerStore.accept` 拿到同一把队列锁后要重查目标回合是否运行，避免在归还之后持久化新的 `queued`。崩溃遗留项仍由下一次 `run_turn` 的 `scope="other"` 回收。验收：`tests/test_durable_turn_faults.py::test_steer_sent_during_generation_is_injected_once` 覆盖有工具时下一轮注入、直接终答时当轮归还；`tests/test_steer_store.py::test_admission_rechecks_activity_before_persisting` 覆盖归还之后不再接受新输入、重试旧 ID 得到已归还记录。
3. **停止还有 5 处 `return`，总计划只点了 L4838。** 工具执行期间到达的插话，要等下一轮 L4841 才会被注入。若停在工具循环里，L4838 已经过去了。这 5 处必须调用同一次 `scope="current"` 转换，否则「停止且尚未注入 → returned」不成立。不新增状态名。
4. **超长与空白的 HTTP。** C-02 只规定了 409 和 429，没规定 400。空白（strip 后空）或 `len > 4000`：追加一条 `state=failed` 的记录（`error` 为 `empty` 或 `too_long`），SSE `steer.failed`，HTTP 400，body `{"detail":"steer_text_invalid","record": <整条记录>}`。`len > 16000` 的文本视为滥用：不写 jsonl，HTTP 400，body 只有 `{"detail":"steer_text_invalid"}`，不发 SSE。
5. **id 形状。** `steer_id` 与 `turn_id` 必须匹配 `^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`（与 `require_safe_session_id` 的字符集同级）。不合格：400 `{"detail":"steer_id_invalid"}` 或 `{"detail":"turn_id_invalid"}`，不写文件。运行时自己生成的 `uuid.uuid4().hex` 符合这个正则。
6. **目录。** 契约写的是 `~/.agenticx/sessions/<session_id>/`。Studio 的 `messages.json` 实际在 `SessionManager._sessions_root`（默认正好是这个路径，L674）。`CallLedger` 默认却用 `agx_home()/sessions`。插话文件必须与该会话的 `messages.json` 同目录：Studio 路径用 `manager._sessions_root`；没有 manager 时才用 `agx_home()/sessions`。不要为了「跟 CallLedger 一样」去改会话根。
7. **GET 信封。** C-02 只说「返回列表」，没有 JSON 形状。固定为：

```json
{"active_turn_id":"<str 或 null>","items":[ <记录>, ... ]}
```

`items` 是每个 id 的最后一条，按 `created_at` 升序、再按 `id` 升序。带了 `turn_id` query 就只留这个 turn。`active_turn_id` 只有在 `execution_state=="running"` 且 `studio_session._active_turn_id` 非空时才是该字符串，否则 JSON `null`。这是调用方在第一条插话之前获知回合 id 的唯一通道；现有 SSE 不携带 `_current_turn_id`。不要改 `round_start` 的 payload。

8. **POST 成功** 用 200，body 就是记录本身，不包 `items`。第一次 `queued` 与幂等重放都是 200。只有新追加了 `queued` 行才发 `steer.queued`。幂等重放不重复发 SSE。
9. **写文件失败**（磁盘满、目录不可创建）：POST 返回 503 `{"detail":"steer_unavailable"}`。不发 SSE。这项不在 C-02 的错误码表里，对齐的是 C-01 的「写失败就不要假装受理」。
10. **功能关闭**：两个端点都是 404 `{"detail":"feature_disabled"}`。见第 9 节。
11. **会话不存在**：`manager.get(session_id)` 为 `None` 时，POST 与 GET 都是 404 `{"detail":"session not found"}`。不要为了 GET 去读一个从未创建的目录。
12. **比较文本** 用 strip 之后的字符串。`"  hi  "` 与 `"hi"` 算同一条。空串走 `failed/empty`，不走幂等 `queued`。

总计划第 2 节表格里上游状态机写过 `queued → reserved → applied`。C-02 **没有** `reserved`。不要实现 `reserved`。

---

## 5. 改动清单

### 5.1 新文件 `agenticx/runtime/steer_store.py`

文件头、绝对导入、英文 docstring、无函数内 import。不要 import `agent_runtime` 或 `server`。

```python
#!/usr/bin/env python3
"""Append-only per-session steer input log.

Event-sourced: the last JSONL record for an id wins. Callers in the
HTTP handler and the runtime loop share one process-local instance via
``open_steer_store``. The file format is frozen by contract C-02.

Author: Damon Li
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from agenticx.utils.agx_home import agx_home

logger = logging.getLogger(__name__)

STEER_TEXT_MAX = 4000
STEER_TEXT_REJECT_STORE_MAX = 16000
STEER_QUEUE_MAX = 8
_STEER_STATES = frozenset({"queued", "applied", "returned", "failed"})
_ID_RE_SOURCE = r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$"

SteerState = Literal["queued", "applied", "returned", "failed"]


class SteerStoreError(Exception):
    """The jsonl directory or append could not be completed."""


class SteerConflict(Exception):
    """Same id already exists with different text. ``record`` is the last row."""

    def __init__(self, record: "SteerRecord") -> None:
        super().__init__(record.id)
        self.record = record


class SteerQueueFull(Exception):
    """This turn already has ``STEER_QUEUE_MAX`` queued rows."""


@dataclass
class SteerRecord:
    id: str
    turn_id: str
    text: str
    state: SteerState
    created_at: float
    updated_at: float
    applied_round: int | None = None
    error: str | None = None
    v: int = 1

    def to_dict(self) -> dict[str, Any]:
        """C-02 object. Keys and nulls stay stable for SSE ``data``."""
        return {
            "v": 1,
            "id": self.id,
            "turn_id": self.turn_id,
            "text": self.text,
            "state": self.state,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "applied_round": self.applied_round,
            "error": self.error,
        }


def steer_id_ok(value: str) -> bool:
    """True when ``value`` matches the steer/turn id charset. Uses module-level ``_ID_RE``."""
```

`import re` 放在文件顶部，并写 `_ID_RE = re.compile(_ID_RE_SOURCE)`。`steer_id_ok` 只调用 `_ID_RE.fullmatch`。不要把 import 写进函数体。

```python
def steer_feature_enabled() -> bool:
    """Runtime flag. Default True when the key is absent.

    ``AGX_STEER_ENABLED`` wins: 0/false/off/no → False, 1/true/on/yes → True.
    Otherwise ``ConfigManager.get_value("runtime.steer_enabled")``.
    ``None`` means the key is missing and the feature stays on.
    A YAML boolean is honored. Strings use the same false-set as the env var.
    Config read failures stay on (True), so a broken yaml does not 404 the API.
    """


def open_steer_store(session_id: str, *, root: str | Path | None = None) -> "SteerStore":
    """Return the process-cached store for ``(root, session_id)``.

    The HTTP handler and ``AgentRuntime`` must use this, not two separate
    constructors, or one side will replay a stale snapshot.
    """


def reset_steer_store_cache() -> None:
    """Tests only. Close cached stores and drop them so the next open replays."""


class SteerStore:
    """Per-session ``steer_inputs.jsonl`` with an in-memory last-record index."""

    def __init__(self, session_id: str, *, root: str | Path | None = None) -> None:
        """Create ``<root>/<session_id>/steer_inputs.jsonl`` and replay it.

        ``root`` defaults to ``agx_home() / "sessions"``. Reject session ids
        containing empty, ``.``, ``..``, slash, or backslash (same rule as
        ``CallLedger._validate_session_id``). Replay is last-record-per-id.
        Skip blank lines, invalid JSON, non-dicts, ``v > 1``, and unknown
        ``state`` values; log a warning. Do not raise on a corrupt line.
        """

    def close(self) -> None:
        """Close the append handle. Safe to call twice."""

    def get(self, steer_id: str) -> SteerRecord | None:
        """Copy of the last record for this id, or None."""

    def list_records(self, turn_id: str | None = None) -> list[SteerRecord]:
        """Last record per id, optional turn filter, created_at then id order."""

    def queued_count(self, turn_id: str) -> int:
        """How many last-records are ``queued`` for this turn."""

    def accept(self, steer_id: str, turn_id: str, text: str) -> tuple[SteerRecord, bool]:
        """Append ``queued`` or return the existing row when id and text match.

        ``text`` must already be stripped, non-empty, and ``len <= 4000``.
        Second item of the tuple is True only when a new ``queued`` line was
        appended (caller emits ``steer.queued`` only then).

        Same id + same text + any state: return that record, append nothing,
        second value False.
        Same id + different text: raise ``SteerConflict``.
        New id while ``queued_count(turn_id) >= 8``: raise ``SteerQueueFull``.
        Disk failure: raise ``SteerStoreError`` and do not update the index.
        """

    def reject(
        self, steer_id: str, turn_id: str, text: str, error: str
    ) -> tuple[SteerRecord, bool]:
        """Append a terminal ``failed`` row. ``error`` is ``empty`` or ``too_long``.

        Same id + same text: return the existing row, second value False
        (do not emit another SSE).
        Same id + different text: raise ``SteerConflict``.
        Does not consume a queued slot.
        """

    def mark_applied(self, steer_id: str, applied_round: int) -> SteerRecord | None:
        """``queued`` → ``applied`` with ``applied_round``.

        Return None when the row is missing or no longer ``queued``
        (a stop won the race). Already ``applied`` with the same round:
        return that record and do not append a second line.
        """

    def return_turn(self, turn_id: str) -> list[SteerRecord]:
        """Every ``queued`` row for this turn becomes ``returned``.

        Empty ``turn_id`` returns ``[]``. Order matches ``list_records``.
        """

    def return_other_turns(self, active_turn_id: str) -> list[SteerRecord]:
        """``queued`` rows whose turn_id is not ``active_turn_id`` become ``returned``.

        Empty ``active_turn_id`` returns ``[]`` (do not sweep the file).
        Rows for ``active_turn_id`` stay ``queued``.
        """

    def queued_for(self, turn_id: str) -> list[SteerRecord]:
        """FIFO snapshot (created_at, id) of ``queued`` rows for this turn."""
```

锁与追加，照抄 `CallLedger._append`（`call_ledger.py` L300-L308），不要改那个文件：

- 一把 `threading.RLock` 保护 `_records`、文件句柄和每次状态转换。
- 行编码：`json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"`。
- `self._dir.mkdir(parents=True, exist_ok=True)`，`open(self._path, "a", encoding="utf-8")`，`flush()`，`os.fsync(fileno)`。
- 先 fsync 成功，再更新 `_records`。fsync 抛错则索引保持原样，异常包成 `SteerStoreError`。
- 追加期间不要调用 `messages.json` 回调，也不要 `await`。HTTP 层用 `asyncio.to_thread` 包住 `accept` / `reject`。
- 进程缓存：`_CACHE: dict[tuple[str, str], SteerStore]`，key 是 `(str(Path(root).resolve()), session_id)`。`open_steer_store` 在一把模块级锁里查找。`reset_steer_store_cache` 先 `close()` 再清空。测试模拟重启必须先 `reset_steer_store_cache()`，再 `SteerStore(...)` 或再次 `open_steer_store`。

`accept` 在锁内完成「读计数 + 追加」。两个线程同时抢第 8 条时，只有一个成功。

记录里的 `created_at`：新 id 用 `time.time()`。同一 id 的后续行沿用第一条的 `created_at`，只更新 `updated_at`。回放时也以该 id 第一条里出现的 `created_at` 为准；若某行缺了它，用该行的 `updated_at`，再没有则用 `0.0`。

### 5.2 `agenticx/runtime/loop_detector.py` `TurnSteerQueue`（L98-L131）

未绑定 store 时，`enqueue` / `discard` / `drain` 的内存语义保持不变，这样 `tests/test_loop_detector.py::test_steer_persist_failure_and_stop_drop` 不用改。

在 `__init__` 里增加 `self._store = None` 与 `self._turn_id_fn = lambda: ""`。不要改 `LoopDetector`。

```python
def bind(self, store: Any, turn_id_fn: Any = None) -> None:
    """Attach a SteerStore. ``None`` restores the legacy memory queue.

    ``turn_id_fn`` returns the runtime's current turn id. Imported type is
    ``SteerStore | None`` via a top-level import of ``agenticx.runtime.steer_store``.
    ``loop_detector`` must not import ``agent_runtime``.
    """

@property
def store(self) -> Any:
    return self._store

def discard(self, *, scope: str = "current") -> list:
    """Legacy: clear ``_pending`` and return ``[]`` when no store is bound.

    Bound + scope ``current``: ``store.return_turn(turn_id)``.
    Bound + scope ``other``: ``store.return_other_turns(turn_id)``.
    Any other scope string: return ``[]`` and do not write.
    """

def drain_bound(self, persist) -> list:
    """Inject queued rows for the current turn only.

    ``persist(record) -> bool``. False or an exception leaves the row
    ``queued`` and omits it from the result. True: call
    ``store.mark_applied(record.id, record.applied_round)``. If that returns
    None, the row was returned while we persisted; caller must roll the
    message back (see ``_persist_steer_message``). Only records for which
    ``mark_applied`` returned a record are in the result, and the result
    items are those applied records (they carry ``state="applied"``).

    Do not read or write ``self._pending`` on this path.
    Snapshot ids with ``queued_for`` first, then process one id at a time
    so a concurrent ``return_turn`` can win between items.
    """
```

`drain(self, persist)` 保持现在的签名与内存实现。绑定了 store 时，运行时不要调用 `drain`，改调用 `drain_bound`。不要让 `drain` 在绑定 store 时偷偷改行为，否则旧测试的 lambda 会收到 `SteerRecord` 而不是 `str`。

`applied_round` 不放在 store 的 `queued` 行里。`drain_bound` 的调用方在调用 `persist` 之前把本轮的 `round_idx` 写到一个临时字段，或把 `round_idx` 作为 `persist` 的闭包。`mark_applied(steer_id, applied_round)` 收到的就是这个整数。

### 5.3 `agenticx/runtime/agent_runtime.py`

#### 5.3.1 保留 `_persist_steer_text`（L2061-L2070）

一个字都不改。它继续服务于未绑定 store 的 `drain`。

在它下面新增 `_persist_steer_message`。这是绑定路径唯一的落盘函数。

```python
def _persist_steer_message(runtime: Any, session: Any, record: Any, applied_round: int) -> bool:
    """Append the C-02 user row to both views and flush messages.json.

    Returns True only when ``runtime._mid_turn_persist()`` returns True.
    None, False, a missing callback, or an exception are all failures.
    On failure, delete exactly the rows this call appended (slice back to
    the previous lengths) so a later successful persist cannot write a
    steer that is still ``queued``. Do not use ``_chat_history_append_deduped``:
    identical visible text must still be stored, identity is ``steer_id``.
    """
```

行的形状：

```python
row = {
    "role": "user",
    "content": record.text,
    "metadata": {
        "source": "steer",
        "steer_id": record.id,
        "applied_round": int(applied_round),
    },
}
```

`chat_history.append(dict(row))` 与 `agent_messages.append(dict(row))` 各一份（两份独立 dict）。然后：

```python
callback = getattr(runtime, "_mid_turn_persist", None)
if not callable(callback):
    ok = False
else:
    ok = callback() is True
```

失败就 `del history[hist_len:]` 与 `del agent[agent_len:]`。不要在这个函数里改 `SteerStore`，也不要往本轮的 `messages` 列表 append。

为什么不往 `messages` append：L4909 会把 `agent_messages` 超出 `synced_session_message_count` 的尾部再拷进 `messages`。工具循环在每个结果之后把计数器设为当时的长度（L8116），所以下一轮开始时计数器等于「工具结果已经写入之后」的长度。`drain` 在 L4841，早于 L4909。只要本函数把 steer 行追加到 `agent_messages`，L4909 会在模型请求前拷入恰好一次。若 `drain` 再 `messages.append` 一次，同一轮会出现两条相同的 user 插话。

`mark_applied` 返回 `None` 时（停止已把该条标成 `returned`）：再执行一次同样的长度回滚，并再调用一次 `_mid_turn_persist`。若这次回调仍返回 `True`，磁盘上的 `messages.json` 会去掉这行。若这次回调失败，不要把该条放进本轮 `messages`，store 状态保持调用方看到的终态（已经是 `returned` 就不要改回 `queued`）。打一条 `logger.warning`。这种「jsonl 已是 returned、messages.json 回滚失败」只在停机与 fsync 同时失败时出现，测试不强制复现，但代码必须走回滚。

#### 5.3.2 绑定 store：`AgentRuntime._bind_steer_store`

新方法，在 `run_turn` 里、L4121 赋值 `_current_turn_id` 之后、创建 `_run_turn_inner` 之前调用。

文件顶部 import 区，在 L74 `from agenticx.runtime.loop_detector import LoopDetector, TurnSteerQueue` 的下一行单独加一行，不要重排整个 import 块：

```python
from agenticx.runtime.steer_store import open_steer_store, steer_feature_enabled
```

方法本身（函数体内不得出现任何 import）：

```python
def _bind_steer_store(self, session: Any) -> None:
    """Bind the file queue for this turn, or unbind when the feature is off."""
```

逻辑：

- `steer_feature_enabled()` 为假：`self.turn_steer.bind(None)`，返回。
- session id：`str(getattr(session, "session_id", "") or "").strip()`，空则用 `getattr(session, "_session_id", "")`。仍空：`bind(None)`，返回。不要对空 id 创建文件。
- root：`manager = getattr(session, "_session_manager", None)`，`root = getattr(manager, "_sessions_root", None)`。没有则 `agx_home() / "sessions"`。
- `store = open_steer_store(session_id, root=root)`。
- `self.turn_steer.bind(store, lambda: self._current_turn_id)`。

#### 5.3.3 让 API 读得到当前回合 id

`run_turn` 在 L4123 之后立刻：

```python
setattr(session, "_active_turn_id", self._current_turn_id)
```

`run_turn` 的 `finally`（L4189，已经会 `aclose` 内层生成器）里，在现有逻辑之外追加，不要删 recorder / checkpoint 的清理：

```python
if getattr(session, "_active_turn_id", None) == self._current_turn_id:
    session._active_turn_id = ""
```

比较相等再清，避免上一个回合的 `finally` 迟到时擦掉下一个回合的 id。不要把这个属性写进 `messages.json` 或 session summary。它只是实例属性。

#### 5.3.4 `returned` 事件助手

```python
def _steer_terminal_events(self, *, scope: str, agent_id: str) -> list[RuntimeEvent]:
    """Mark queued rows returned and build SSE events. Empty when nothing changed."""
    records = self.turn_steer.discard(scope=scope)
    return [
        RuntimeEvent(type="steer.returned", data=record.to_dict(), agent_id=agent_id)
        for record in records
        if hasattr(record, "to_dict")
    ]
```

未绑定 store 时 `discard` 返回 `[]`，没有事件。`data` 必须是 `to_dict()`，此时 `state` 已经是 `returned`，`applied_round` 仍为 `null`，`error` 仍为 `null`。

#### 5.3.5 L4245 新回合重置

前：

```python
        self.token_budget.reset_turn()
        self.loop_detector.reset()
        self.turn_steer.discard()
        self._forced_budget_compact_this_turn = False
```

后（只替换 `discard` 那一行，上下两行保持不动）：

```python
        self.token_budget.reset_turn()
        self.loop_detector.reset()
        for _steer_evt in self._steer_terminal_events(scope="other", agent_id=agent_id):
            yield _steer_evt
        self._forced_budget_compact_this_turn = False
```

`agent_id` 是 `_run_turn_inner` 的参数。这里可以 `yield`，因为函数已经是 async generator。

#### 5.3.6 L4837 轮次边界的停止与注入

前：

```python
            if await _check_should_stop():
                self.turn_steer.discard()
                yield RuntimeEvent(type=EventType.ERROR.value, data={"text": STOP_MESSAGE}, agent_id=agent_id)
                return
            for steered in self.turn_steer.drain(lambda text: _persist_steer_text(session, text)):
                messages.append({"role": "user", "content": steered})
```

后：

```python
            if await _check_should_stop():
                for _steer_evt in self._steer_terminal_events(scope="current", agent_id=agent_id):
                    yield _steer_evt
                yield RuntimeEvent(type=EventType.ERROR.value, data={"text": STOP_MESSAGE}, agent_id=agent_id)
                return
            if self.turn_steer.store is not None:
                def _persist_bound(record: Any, _round: int = round_idx) -> bool:
                    return _persist_steer_message(self, session, record, _round)

                for applied in self.turn_steer.drain_bound(_persist_bound):
                    yield RuntimeEvent(
                        type="steer.applied",
                        data=applied.to_dict(),
                        agent_id=agent_id,
                    )
            else:
                for steered in self.turn_steer.drain(
                    lambda text: _persist_steer_text(session, text)
                ):
                    messages.append({"role": "user", "content": steered})
```

`_persist_bound` 不要写成函数内 import。`round_idx` 来自 `for round_idx in _LiveRoundIterator`。绑定路径 **不要** `messages.append`。未绑定路径保持今天的 `messages.append`，否则旧行为变了。

`steer.applied` 的 yield 在 `_write_run_checkpoint`（L4844）和 `ROUND_START`（L4864）之前。测试不要要求 `round_start` 早于 `steer.applied`。

#### 5.3.7 其余停止 `return`：只插入 yield，不改停止动作

每一处都在现有的 `yield RuntimeEvent(... STOP_MESSAGE ...)` **之前**插入：

```python
                        for _steer_evt in self._steer_terminal_events(scope="current", agent_id=agent_id):
                            yield _steer_evt
```

缩进与该处现有 `yield` 对齐。不要删 `return`，不要改 `STOP_MESSAGE`，不要改 cancel。

| 锚点 | 行号 | 插入时不要动的既有语句 |
|---|---|---|
| 主模型流 `except _StreamWatchdogUserStop` | L5476-L5488 | 保留 `_finalize_cancelled_prefix(...)`，插在它之后、STOP yield 之前 |
| `invoke_task` 等待循环里 `if await _check_should_stop()` | L5626-L5637 | 保留 `invoke_task.cancel()` 和 `await invoke_task`，插在 STOP yield 之前 |
| 回退流 `except _StreamWatchdogUserStop` | L6727-L6739 | 同样保留 `_finalize_cancelled_prefix` |
| `for call in tool_calls` 开头的停止 | L7068-L7070 | 该处今天没有 discard。插在 STOP yield 之前 |
| 单个工具等待循环 `cancel_turn_scoped_dispatch` 之后 | L7867-L7883 | 保留 `cancel_turn_scoped_dispatch` 和 `iter_content_block_end_events` 的 yield。STOP yield 之前再发 `steer.returned` |

不要在 `asyncio.TimeoutError`（L6740 附近）或普通模型错误上调用这个助手。那不是用户停止。

### 5.4 `messages.json` 回调必须把布尔值交出来

`server.py` L4786-L4787，只改这个内部函数的两行：

```python
        def _mid_turn_persist_cb() -> bool:
            return bool(manager.incremental_persist(payload.session_id))
```

`session_manager.py` `_default_resume_runner` L1298-L1299 同样：

```python
        def _persist_cb() -> bool:
            return bool(self.incremental_persist(session_id))
```

`_maybe_mid_turn_persist`（L3744）继续忽略返回值。不要改它。`_persist_steer_message` 只把严格的 `True` 当成成功；`bool(None)` 不会出现，因为这两个回调现在返回 `bool`。

同一函数 `_default_resume_runner` 在 `runtime = AgentRuntime(...)` 之后、`async for event in runtime.run_turn` 之前加两行：

```python
        setattr(session, "_session_manager", self)
        setattr(session, "_session_id", session_id)
```

这样续跑使用的 store 根与 `incremental_persist` 相同。不要在续跑路径上新做一套 SSE 队列。续跑已有的 `hub.publish`（L1326）会带走运行时 yield 的 `steer.applied` / `steer.returned`。HTTP 发出的 `steer.queued` 在 hub 存在时也走 hub；hub 不存在时只保证 jsonl，不额外造队列。

### 5.5 `ManagedSession` 增加一个字段

`session_manager.py` L425 `event_hub: SessionEventHub | None = None` 下面加一行，不要重排其它字段：

```python
    steer_sse_queue: Any = None
```

`Any` 已经在该文件 L22 导入。这个字段只在「本回合没有 event hub」时指向 `chat()` 的 `event_queue`，让 POST 把 `steer.queued` / `steer.failed` 推进当前这条 SSE。

### 5.6 `server.py`：只加注册，外加三处短插入

禁止整段替换 import 或相邻代码。改完后 `git diff -- agenticx/studio/server.py` 里不得出现 `GroupChatRegistry` 那一行被删或被改。`from agenticx.avatar.group_chat import GroupChatRegistry`（现 L43）必须原样还在。不要对这个文件跑会重排整个 import 块的格式化；如果格式化工具移动了新 import，只能挪那一行，然后重新看 diff。

**插入 1，import，放在 L75 之后**（远离 L43 的 avatar import）：

现有行：

```python
from agenticx.runtime.events import EventType, RuntimeEvent, normalize_tool_sse_payload
```

在它的下一行加：

```python
from agenticx.studio.steer_routes import register_steer_routes
```

**插入 2，注册，紧挨 L2328 的 `register_run_replay_routes(...)` 调用结束之后**，此时 `_check_token` 已经定义：

```python
    register_steer_routes(app, manager=manager, check_token=_check_token)
```

**插入 3，`chat()` 里 `event_queue = asyncio.Queue()`（L4719）的下一行：**

```python
        managed.steer_sse_queue = None if event_hub is not None else event_queue
```

**插入 4，外层 `finally` 里 `manager.run_finished()`（L5299）的下一行：**

```python
                managed.steer_sse_queue = None
```

不要在群聊分支、不要在 `AgentRuntime(...)` 构造参数上加新关键字。不要把路由函数直接写进 `server.py` 的 `create_studio_app` 体内。那个函数太大，整段插入曾经误删过相邻 import。

`_mid_turn_persist_cb` 的返回值改动见 5.4，也算一处短编辑。

### 5.7 新文件 `agenticx/studio/steer_routes.py`

```python
#!/usr/bin/env python3
"""HTTP entry for contract C-02 steer inputs.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable

from fastapi import FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict

from agenticx.runtime.events import RuntimeEvent
from agenticx.runtime.steer_store import (
    STEER_TEXT_MAX,
    STEER_TEXT_REJECT_STORE_MAX,
    SteerConflict,
    SteerQueueFull,
    SteerStoreError,
    open_steer_store,
    steer_feature_enabled,
    steer_id_ok,
)
from agenticx.studio.session_manager import require_safe_session_id

logger = logging.getLogger(__name__)


class SteerPostBody(BaseModel):
    """Frozen POST body. Extra keys are ignored."""

    model_config = ConfigDict(extra="ignore")

    steer_id: str
    turn_id: str
    text: str


def register_steer_routes(
    app: FastAPI,
    *,
    manager: Any,
    check_token: Callable[[str | None], None],
) -> None:
    """Register POST and GET ``/api/sessions/{session_id}/steer``."""

    @app.post("/api/sessions/{session_id}/steer")
    async def post_steer(
        session_id: str,
        payload: SteerPostBody,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> Any:
        """Accept one steer for the running turn, or return the prior record."""

    @app.get("/api/sessions/{session_id}/steer")
    async def get_steer(
        session_id: str,
        turn_id: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict[str, Any]:
        """List last-records. ``turn_id`` query empty means all turns."""
```

`post_steer` 顺序，失败即返回，不要继续写文件：

1. `check_token(...)`。
2. `steer_feature_enabled()` 为假 → `HTTPException(404, "feature_disabled")`。FastAPI 会把它变成 `{"detail":"feature_disabled"}`。
3. `require_safe_session_id(session_id)`。`ValueError` → 400 `{"detail":"session id contains invalid characters"}`。不要自己拼路径。
4. `managed = manager.get(session_id, touch=False)`。`None` → 404 `session not found`。
5. `steer_id_ok(payload.steer_id)` 否则 400 `steer_id_invalid`。`steer_id_ok(payload.turn_id)` 否则 400 `turn_id_invalid`。
6. 当前回合：`execution_state == "running"` 且 `str(getattr(managed.studio_session, "_active_turn_id", "") or "") == payload.turn_id`。否则 409 `turn_not_active`。这个判断在长度校验之前，避免对一个已经结束的回合写入 `failed`。
7. `text = payload.text.strip()`。`store = open_steer_store(session_id, root=manager._sessions_root)`。
8. 若 `len(payload.text) > STEER_TEXT_REJECT_STORE_MAX`（用未 strip 的长度，防止用空白灌盘）：400 `steer_text_invalid`，不调用 store。
9. 若 `not text` 或 `len(text) > STEER_TEXT_MAX`：`await asyncio.to_thread(store.reject, steer_id, turn_id, text_or_raw, error)`。`error` 为 `empty` 或 `too_long`。超长时写入 store 的 `text` 仍是 strip 后的全文（已保证 ≤ 16000）。`SteerConflict` → 409 `steer_id_conflict`。`SteerStoreError` → 503 `steer_unavailable`。成功且第二返回值为 True 时发 `steer.failed`。响应是 `JSONResponse(status_code=400, content={"detail":"steer_text_invalid","record": record.to_dict()})`。幂等再次 POST 同样 400 与同一记录，第二次不发 SSE。
10. 否则 `await asyncio.to_thread(store.accept, ...)`。`SteerConflict` → 409。`SteerQueueFull` → 429 `steer_queue_full`。`SteerStoreError` → 503。第二返回值为 True 时发 `steer.queued`。返回 `record.to_dict()`，状态码 200。

`get_steer`：步骤 1–4 相同（含 feature flag 与 session 存在）。`turn_id` query 非空时必须 `steer_id_ok`，否则 400 `turn_id_invalid`。空 query 表示不过滤。`items = store.list_records(turn_id or None)`，每项 `to_dict()`。`active_turn_id` 规则见第 4 节第 7 条。GET 不发 SSE。

发 SSE 的函数放在本模块，不要写进 `server.py`：

```python
async def _publish_steer(managed: Any, event_type: str, record: dict[str, Any]) -> None:
    """Fan out one steer event to the hub or the live chat queue.

    Prefer ``managed.event_hub`` when it exists and is not closed and not
    ``is_runtime_done``. Otherwise ``put_nowait`` on ``managed.steer_sse_queue``
    when it is not None. Never publish to both. Swallow ``QueueFull`` and
    hub errors after logging; the jsonl write already succeeded.
    """
    event = RuntimeEvent(type=event_type, data=record, agent_id="meta")
```

`event_type` 只允许那四个字符串。hub 路径用 `await hub.publish(event)`。不要在持有 `SteerStore` 锁时调用本函数；`accept` / `reject` 在 `to_thread` 里返回之后再 publish。

---

## 6. 注入边界

```mermaid
sequenceDiagram
  participant API as POST steer
  participant File as steer_inputs.jsonl
  participant RLoop as AgentRuntime round loop
  participant Disk as messages.json
  participant Model as next model request
  API->>File: fsync queued
  API-->>API: SSE steer.queued
  Note over RLoop: 工具 for 循环把每条 tool 结果写入 messages 与 agent_messages
  RLoop->>RLoop: 下一轮开头 should_stop 为假
  RLoop->>Disk: drain_bound 写两个视图并 incremental_persist
  alt persist 返回 True
    RLoop->>File: fsync applied
    RLoop-->>RLoop: yield steer.applied
    Note over RLoop: L4909 把新的 agent_messages 尾部拷进 messages 一次
    RLoop->>Model: strip 后的消息，插话在全部 tool 结果之后
  else persist 不是 True
    RLoop->>RLoop: 回滚两个视图，记录保持 queued
  end
```

配对约束：插话 user 行不得出现在某条 `assistant.tool_calls` 与它的 `tool` 结果之间。实现手段只有「不要在 L7067 的 `for call` 里面、也不要在 L7867 的工具等待里读队列」。只在 L4841 读。L4909 负责把已落盘的 `agent_messages` 行带进本轮 `messages`。随后 L5147 的 `_strip_non_llm_message_fields` 会去掉 metadata，provider 只看到 `role` 与 `content`。

`applied_round` 等于注入发生的那个 `round_idx`（与随后的 `ROUND_START.data.round` 相同）。第一轮开始时如果队列里已经有本回合的 `queued`，会在第一次模型请求之前注入，`applied_round` 为 1。工具执行期间才到达的插话，要到下一轮，`applied_round` 为 2 或更大。

### 实施顺序

1. 写 `tests/test_steer_store.py` 与 `steer_store.py`，先让 store 测试绿。
2. 改 `TurnSteerQueue`，确认 `test_steer_persist_failure_and_stop_drop` 仍绿。
3. 写 `tests/test_runtime_steer_injection.py` 与 `agent_runtime.py` 的接线。
4. 写 `steer_routes.py`、`ManagedSession.steer_sse_queue`、`server.py` 的三处短插入与回调返回值。
5. 写 `tests/test_studio_steer_api.py`。
6. 跑第 8 节的命令，再做冷启动 smoke。

---

## 7. FR / NFR / AC

### FR-1 持久队列

`SteerStore` 按 C-02 追加、回放、终态与 8 条上限工作。

**AC-1** `tests/test_steer_store.py::test_replay_last_record_wins_and_fsync`

- `tmp_path` 作 root，`session_id="sess_steer_1"`。
- `monkeypatch.setattr("agenticx.runtime.steer_store.os.fsync", spy)`，`spy` 记录被调用。
- `store.accept("st_1", "turn_a", "hello")` 返回的记录 `state=="queued"`，`v==1`，`applied_round is None`，`error is None`。
- `store.mark_applied("st_1", 2)` 后 `close()`，`reset_steer_store_cache()`。
- 新的 `SteerStore("sess_steer_1", root=tmp_path)`：`get("st_1").state=="applied"`，`applied_round==2`，`created_at` 与第一条相同。
- 文件文本以 `\n` 结尾，恰好 2 行。`fsync` 至少调用 2 次。
- 在文件中间插入一行 `not-json`，再 `SteerStore(...)` 仍能读到 `applied`，不抛异常。

**AC-2** `tests/test_steer_store.py::test_idempotent_conflict_and_queue_cap`

- 同一 id、同一文本 `accept` 两次：第二次元组第二项是 `False`，文件仍是 1 行。
- 同一 id、文本 `"other"`：`SteerConflict`，文件仍是 1 行。
- 8 个不同 id（`st_0` … `st_7`），同一 `turn_b`，文本 `f"line-{i}"`。第 9 个 `st_8` 抛 `SteerQueueFull`。
- 另一个 `turn_c` 的 `accept` 仍然成功（上限按 turn 计，不是按文件计）。
- `mark_applied` 掉一条之后，同一 turn 可以再 `accept` 一条新的（`queued` 计数降到 7）。

**AC-3** `tests/test_steer_store.py::test_return_scopes_and_failed_terminal`

- `turn_old` 一条、`turn_new` 一条，都是 `queued`。
- `return_other_turns("turn_new")` 只把 `turn_old` 变成 `returned`，`turn_new` 仍是 `queued`。
- `return_other_turns("")` 返回 `[]`，`turn_new` 仍是 `queued`。
- `return_turn("turn_new")` 把它变成 `returned`。
- 再 `mark_applied` 返回 `None`（终态不能再 `applied`）。
- `reject("st_bad", "turn_new", "", "empty")` 得到 `state=="failed"`，`error=="empty"`。再次 `reject` 同一 id 同一文本，第二项为 `False`。

**AC-4** `tests/test_steer_store.py::test_concurrent_eighth_slot`

- 预先 `accept` 7 条。两个线程同时 `accept` 不同的新 id。使用 `threading.Barrier(2)` 在 `accept` 调用前汇合。
- 断言恰好一个成功、一个 `SteerQueueFull`。结束后 `queued_count==8`。

### FR-2 只在轮次边界注入，并且走现有 messages 落盘

**AC-5** `tests/test_runtime_steer_injection.py::test_steer_during_tools_lands_after_both_tool_results`

夹具沿用 `tests/test_agent_runtime.py` 的风格：

- `StudioSession()`，`session.session_id = "sess_inj"`，`setattr(session, "_session_id", "sess_inj")`。
- 一个只有 `_sessions_root = str(tmp_path)` 的简易 manager 对象，`setattr(session, "_session_manager", manager)`。
- `runtime = AgentRuntime(llm, _ApproveGate())`。`runtime._mid_turn_persist` 设为：把 `session.chat_history` 与 `session.agent_messages` 用 `json.dumps` 写到 `tmp_path / "sess_inj" / "messages.json"` 与 `agent_messages.json`，返回 `True`。
- LLM：第一次 `invoke` 返回两条 tool call，`id` 为 `c1`、`c2`，`name` 都是 `bash_exec`，`arguments` 为 `{"command":"echo a"}` 与 `{"command":"echo b"}`。第二次 `invoke` 返回 content `"done"`、`tool_calls` 空，并且把收到的 `messages` 存到 `llm.seen`。
- `monkeypatch.setattr(agent_runtime_module, "dispatch_tool_async", fake)`。`fake` 在执行 `c1` 时调用 `open_steer_store("sess_inj", root=tmp_path).accept("st_mid", runtime._current_turn_id, "add a constraint")`，然后返回 `"ok-1"`。`c2` 返回 `"ok-2"`。不要在 `fake` 里往 `messages` 插 user 行。
- `asyncio.run` 收集 `runtime.run_turn("do it", session)`。
- 断言 `llm.seen` 的第二次请求里，`"add a constraint"` 恰好出现 1 次。
- 断言两条 `role=="tool"` 且 `tool_call_id` 为 `c1`、`c2` 的下标都小于这条 user 的下标。
- 断言不存在「user 行夹在 `assistant` 且带 `tool_calls` 的行和它的 tool 行之间」。做法：对 `llm.seen` 跑 `_sanitize_context_messages`，再跑 `_strip_non_llm_message_fields`；`c1` 与 `c2` 仍各有一条 tool 行，且它们的下标仍都在插话 user 之前。
- `session.chat_history` 与 `session.agent_messages` 各有一条 `metadata == {"source":"steer","steer_id":"st_mid","applied_round":2}`。
- `messages.json` 里同样有这条 metadata。
- 重新 `open_steer_store` 后 `get("st_mid").state=="applied"` 且 `applied_round==2`。
- 事件类型序列里，在第二次模型调用对应的输出之前出现过 `steer.applied`（收集到的事件里 `type=="steer.applied"` 的 `data["id"]=="st_mid"`）。

**AC-6** `tests/test_runtime_steer_injection.py::test_persist_false_keeps_queued_and_skips_model`

- 与 AC-5 相同的双工具 LLM，但 `_mid_turn_persist` 返回 `False`，并且不写文件。
- `fake` 仍在 `c1` 时 `accept`。
- 第二次 `invoke` 的 messages 不含 `"add a constraint"`。
- `chat_history` 与 `agent_messages` 都不含 `steer_id=="st_mid"`。
- store 里该条仍是 `queued`。
- 事件里没有 `steer.applied`。

### FR-3 停止与下一回合重置把未注入项标为 returned

**AC-7** `tests/test_runtime_steer_injection.py::test_stop_before_injection_emits_returned`

- `resume_turn_id="turn_stop_1"`。在 `run_turn` 之前 `open_steer_store(...).accept("st_stop", "turn_stop_1", "not yet")`，然后 `reset` 缓存与否都可以，只要运行时 `open_steer_store` 能读到这行（若测试与运行时各 new 一个实例，必须先 `reset_steer_store_cache()`，让 `run_turn` 重新回放）。
- `should_stop=lambda: True`。LLM 可以是永远不该被调用的对象；若被调用则测试失败（`invoke` 里 `raise AssertionError`）。L4837 在第一次模型请求之前。
- 事件里有 `type=="steer.returned"` 且 `data["state"]=="returned"`、`data["id"]=="st_stop"`，并且有 `data["text"]=="已中断当前生成"` 的 error 事件。`steer.returned` 的下标小于该 error。
- `chat_history` 不含 `"not yet"`。
- 新的 `SteerStore` 回放结果是 `returned`。

**AC-8** `tests/test_runtime_steer_injection.py::test_restart_returns_unknown_turn_on_next_reset`

- 用 `SteerStore` 写入 `accept("st_old", "turn_dead", "from before crash")`，`close()`，`reset_steer_store_cache()`。
- 新进程语义：再 `open_steer_store` 确认仍是 `queued`，再 `reset_steer_store_cache()`。
- `run_turn("next", session, resume_turn_id="turn_live")`，`should_stop` 恒为假，LLM 直接返回最终文本 `"ok"`、无 tool call。`_mid_turn_persist` 返回 `True`。
- 事件含 `steer.returned` 且 `data["id"]=="st_old"`、`data["turn_id"]=="turn_dead"`。
- `reset_steer_store_cache()` 后新 store 的 `get("st_old").state=="returned"`。
- 本回合没有把 `"from before crash"` 写入 `chat_history`。

**AC-9** `tests/test_loop_detector.py::test_steer_persist_failure_and_stop_drop` 保持通过，且不改这个测试的源码。

### FR-4 HTTP

**AC-10** `tests/test_studio_steer_api.py::test_post_and_get_contract`

夹具 `steer_client(tmp_path, monkeypatch)`：

- 在 `create_studio_app()` 之前 `monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))`，并 `monkeypatch.setattr("agenticx.memory.session_store.DEFAULT_SESSION_DB_PATH", tmp_path / "agx" / "sessions.sqlite")`。避免写入用户家目录的 sqlite。
- `monkeypatch.setenv("AGX_DESKTOP_TOKEN", "")`，这样 `_check_token` 放行。
- `app = create_studio_app()`，`manager = app.state.session_manager`，`manager._sessions_root = str(tmp_path / "sessions")`。
- `TestClient` 调 `GET /api/session` 拿到 `session_id`。
- 把 `managed.execution_state` 设为 `"running"`，`setattr(managed.studio_session, "_active_turn_id", "turn_http_1")`。
- `managed.steer_sse_queue = asyncio.Queue()`。

断言：

- POST `{"steer_id":"st_http","turn_id":"turn_http_1","text":"  hello  "}` → 200，`state=="queued"`，`text=="hello"`。
- 队列里有一条 `type=="steer.queued"`。
- 再 POST 同一 body → 200，同一 `id`，队列长度仍是 1（不重复 SSE）。
- POST 同一 id、`text` 为 `"different"` → 409，`detail=="steer_id_conflict"`。
- POST `turn_id` 为 `"turn_other"` → 409 `turn_not_active`。
- `execution_state="idle"` 时即使 `_active_turn_id` 还在，也是 409 `turn_not_active`。测完设回 `"running"`。
- 再成功塞 7 条（连第一条共 8 条）后，第 9 个新 id → 429 `steer_queue_full`。
- POST `text` 为 `"x"*4001` → 400，`detail=="steer_text_invalid"`，`record["state"]=="failed"`，`record["error"]=="too_long"`，队列里有 `steer.failed`。
- POST `text` 为 `"   "` → 400，`record["error"]=="empty"`。
- GET `?turn_id=turn_http_1` → `items` 里含 `st_http`，且不含其它 turn（另外 `accept` 一条 `turn_http_2` 进同一个 store 根）。
- GET 不带 query → `items` 同时含两个 turn。`active_turn_id=="turn_http_1"`。
- 未知 session id `missing_session_zz` → POST 与 GET 都是 404 `session not found`。

**AC-11** `tests/test_studio_steer_api.py::test_feature_disabled_is_404`

- `monkeypatch.setenv("AGX_STEER_ENABLED", "0")`。
- POST 与 GET 都是 404，`detail=="feature_disabled"`。
- `tmp_path` 下不存在 `steer_inputs.jsonl`。

### FR-5 关闭开关时运行时回到旧内存队列

**AC-12** `tests/test_runtime_steer_injection.py::test_flag_off_does_not_read_file`

- `monkeypatch.setenv("AGX_STEER_ENABLED", "0")`。
- 预先在 store 里 `accept` 一条本回合 `resume_turn_id` 的 `queued`。
- `run_turn` 正常结束。
- 该条仍是 `queued`（L4245 的 `scope=other` 因为 `bind(None)` 不会写文件）。
- 事件里没有 `steer.applied` / `steer.returned`。
- `chat_history` 不含该文本。

### FR-6 `server.py` 冷启动

**AC-13** `tests/test_studio_steer_api.py::test_create_app_core_routes_still_200`

- 使用 AC-10 的家目录隔离。
- `TestClient` 请求 `GET /api/session`、`GET /api/avatars`、`GET /api/sessions`，三个状态码都是 200。
- 源码断言不靠人眼：`Path("agenticx/studio/server.py").read_text()` 仍包含 `from agenticx.avatar.group_chat import GroupChatRegistry`。

**AC-14** 手工冷启动（实施者在本机跑，写入 PR / 完成说明，不必做成 pytest）：

```bash
PORT=$(python -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
env AGX_DESKTOP_TOKEN= agx serve --host 127.0.0.1 --port "$PORT"
```

另开终端，在进程已经监听之后：

```bash
curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT/api/session"
curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT/api/avatars"
curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT/api/sessions"
```

三个都是 `200`。然后停掉这个 `agx serve`。`AGX_DESKTOP_TOKEN` 置空是为了不跟当前 shell 里已导出的桌面令牌打架；不要把令牌写进日志。若 200 失败，先看进程有没有在 import 阶段崩掉，不要改无关路由。

### NFR

- **NFR-1** store 的变更与 fsync 都在 `threading.RLock` 内。HTTP 用 `asyncio.to_thread`。不要在持锁时调用 `incremental_persist` 或 `hub.publish`。
- **NFR-2** 不把 `steer.*` 写进 token 流的热路径。只有 POST 与轮次边界会 fsync 这个文件。
- **NFR-3** 不改 `STOP_MESSAGE`、不改 `request_interrupt`、不改工具取消与 durable job。
- **NFR-4** 新 Python 文件：英文注释、`Author: Damon Li`、绝对导入、无函数内 import。
- **NFR-5** `server.py` 的 diff 不得删除或改写 `GroupChatRegistry` import，不得整段替换 import 块。

---

## 8. 测试命令

```bash
python -m pytest \
  tests/test_steer_store.py \
  tests/test_runtime_steer_injection.py \
  tests/test_studio_steer_api.py \
  tests/test_loop_detector.py::test_steer_persist_failure_and_stop_drop \
  -q
```

回归（动了主循环，必须一起绿）：

```bash
python -m pytest tests/test_agent_runtime.py tests/test_runtime_interrupted_stream.py -q --tb=line
```

冷启动见 AC-14。

---

## 9. 回滚方式

配置键 `runtime.steer_enabled`，默认 **true**。

默认开的理由：桌面还没有调用方（DT-02 不在本计划）。开关打开时，没有 POST 则 jsonl 不存在，`drain_bound` 读到空列表，用户可见行为与今天相同。默认关掉会让已经写好的 API 在未改 yaml 的机器上全部 404，实施验收也无法在干净配置上跑通。回滚不需要发版回退代码：把 `~/.agenticx/config.yaml` 设为

```yaml
runtime:
  steer_enabled: false
```

或启动前 `AGX_STEER_ENABLED=0`。此时两个端点返回 404 `feature_disabled`，`AgentRuntime._bind_steer_store` 调用 `bind(None)`，主循环走原来的内存 `drain` / `discard`。已经写在磁盘上的 `steer_inputs.jsonl` 保留，不删除；再次打开开关后，下一次 `run_turn` 的 L4245 会把其中「不是本回合」的 `queued` 标成 `returned`。

代码回滚范围：删除 `agenticx/runtime/steer_store.py`、`agenticx/studio/steer_routes.py`，以及第 5 节点名的那些函数与行。不要回滚无关文件。

---

## 10. no-scope-creep 边界

不得修改：

- `desktop/` 全部。
- `enterprise/` 全部。
- `agenticx/reliability/call_ledger.py`（只许阅读 `_append`，不许改）。
- `agenticx/runtime/events.py` 的 `EventType`。
- `agenticx/runtime/turn_abort.py`、`agenticx/runtime/tool_orchestrator.py`。
- `agenticx/studio/continuation.py` 的 `live_reattach_enabled` 默认值。
- `agenticx/studio/server.py` 里除第 5.4 与第 5.6 列出的行以外的任何代码。尤其不要动 L43 的 `GroupChatRegistry` import、L3786 的 `client_turn_id` 去重、群聊分支、`acquire_session_run_lock` 的调用。
- `_sanitize_context_messages`、`_strip_non_llm_message_fields`、`_chat_history_append_deduped`、`_persist_steer_text` 的函数体。
- `LoopDetector` 的任何方法。
- 停止文案、确认门、澄清门、checkpoint 结构、`AgentCheckpoint` 字段。

不得新增：

- 状态 `reserved`。
- 端点以外的「排队下一回合」行为。
- 写进 `round_start` 的 `turn_id` 字段。
- 对 `messages` 列表在 store 路径上的第二次 append。
