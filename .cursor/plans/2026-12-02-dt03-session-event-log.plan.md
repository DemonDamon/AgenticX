# DT-03 提交类事件持久日志、SSE id、resync、snapshot_seq、助手消息 attempt/revision

Planned-with: Grok 4.7
Suggested-Impl-Model: Grok 4.7
Parent-Plan: 2026-12-02-durable-turn-master

实施前把本文件移到 `.cursor/plans/2026-12-02-dt03-session-event-log.plan.md`，再按该路径开分支。本文件只实现冻结契约 C-03。不改 Master Plan，不改契约字段名。

## 1. Goal

为每个会话增加只含提交类事件的持久日志 `events.jsonl`，让 `seq` 在 `agx serve` 重启后不从 0 重新开始；重新附着在游标被裁剪或内存缓冲补不上时发出 `resync` 并关闭流；`GET /api/session/messages` 带上 `snapshot_seq`；助手气泡带上稳定的 `message_id` / `attempt` / `revision`。默认不打开 `runtime.live_reattach_enabled`。

## 2. 根因与证据

对应 Master Plan 第 1.2 节 **G-02**。起草时在仓库里核对过的事实：

| 事实 | 位置 |
|---|---|
| 重新附着默认关 | `agenticx/studio/continuation.py` `live_reattach_enabled` L49-51，默认 `get_runtime_value("runtime.live_reattach_enabled", False)` |
| Hub 只在内存里留 400 条，`seq` 从 0 起 | `agenticx/studio/session_event_hub.py` `DEFAULT_BUFFER_MAXLEN = 400`（L21）；`SessionEventHub.__init__` 把 `self._seq = 0`（L54）；`BufferedEvent.seq`（L26-31） |
| `publish` 在锁内 `self._seq += 1` 后写入 deque 并 fanout，然后才 `_bus_append_event` | `publish` L82-93；`_bus_append_event` L111-137。token 在总线上按 50 条或 250ms 聚合，**不是**本计划的日志 |
| `publish_done` 写入 `event=None` 的哨兵，**不**调用 `_bus_append_event` | L95-107 |
| `subscribe` 返回 `(sub_id, queue, current_seq)`，与 `publish` **不共用锁** | L169-179 |
| `replay_since` 为 `seq > since`；`oldest_buffered_seq` 为 deque 左端 | L184-195 |
| 协调总线的 `event_append` / `event_read` / `event_trim` 是另一条内存或 Redis 日志，重启后 in-process 实现为空 | `agenticx/runtime/coordination/bus.py` L67-83；`in_process.py` L80-110（`itertools.count(1)`，deque maxlen 1000）；`redis_bus.py` L315-376。本计划不改这三处 |
| 实况 SSE 的 `data:` 行由 `_runtime_event_to_sse_lines` 生成 | `agenticx/studio/server.py` L1120-1143。`SseEvent` 只有 `type` 与 `data`（`agenticx/studio/protocols.py` L124-126） |
| Hub 重放已经在 `data:` 之前加 `id: {seq}` | `_buffered_event_to_sse_lines` L1151-1160。非哨兵事件走 `_runtime_event_to_sse_lines`，所以 `data:` 字节与无 id 的序列化相同 |
| 主聊天与群聊的 **live** 循环在哨兵上绕过了这个 helper，`done` 没有 `id:` | 主路径 `server.py` L5244-5246；群聊 L4615-4617。超时且队列已空时的合成 `done`（L5240-5242、L4611-4613）没有 `BufferedEvent`，本计划不给它编新 seq |
| `/api/chat` 只有 `live_reattach_enabled()` 为真才建 hub | L4717-4725。为真时 L5185-5187 `publish`，L5231-5248 订阅后用 `_buffered_event_to_sse_lines`。为假时 L5276 只走 `_runtime_event_to_sse_lines`，**没有 seq、没有 id** |
| 群聊同样看这个开关 | L4377-4398 `_emit_group_event` |
| 重新附着入口 | `GET /api/sessions/{session_id}/stream` `reattach_session_stream` L5570-5676。`since` / `Last-Event-ID` 由 `_parse_sse_since_seq` L1270-1284 解析成 `>= 0` 的 int。Hub 不在时走 `bus.event_read`（L5599-5624）或 `done` / `not_running`。Hub 在时先 `subscribe` 再 `replay_since`，并用 `seq <= sub_seq` 去掉重放与 live 的重叠（L5627-5671）。缺口只发 `replay_gap`（L5631-5641），**不关闭流** |
| 消息接口今天没有 `snapshot_seq` | `get_session_messages` L3029-3051。无分页时 `manager.get_messages`（`session_manager.py` L1970-1973） |
| API 归一化会丢掉未列出的顶层字段 | `_normalize_messages` L3078-3125 白名单拷贝。`metadata` 原样保留（L3123-3125）。不改这里的话，`message_id` 即使写进 `chat_history` 也不会出现在 GET 响应里 |
| 助手终稿在发出 `final` **之前**写入 `chat_history` | `AgentRuntime._finish_terminal_reply` `agent_runtime.py` L3933-4088，行 L3999-4055。`agent_messages` 刻意不带运行时 metadata（L3888、L3915） |
| 中断残句有两个写入点 | 运行时 `_finalize_cancelled_prefix` L3893-3931（`metadata.source = "interrupted-partial"` 且 `interrupted: True`）；服务端 `_finalize_partial_assistant_if_needed` `server.py` L1297-1327，若历史里已有 `interrupted is True` 则不再写 |
| 同一轮里的新模型调用 | 轮次循环 `for round_idx in _LiveRoundIterator` L4786；流式入口 `if callable(stream_with_tools)` L5189；流失败后的 `llm.invoke` L5534-5552；超时用 `continue` 回到循环顶部（L5919-5937）；循环停止摘要另起 `self.llm.stream` L8225-8274 |
| 工具轮可见前言是另一条 assistant 行 | L7025-7058 `_mid_row`，`metadata.turn_terminal = False`，然后才 yield `tool_call`（约 L7088） |
| 去重合并不会拷贝未知顶层键 | `_merge_assistant_history_row` L201-226；`_chat_history_append_deduped` L229-265 |
| Hub 的创建点只有一处生产调用 | `SessionManager.ensure_event_hub` L843-850。上一只 hub 已 `close` 或 `is_runtime_done` 时会 **新建** hub，因此新 hub 必须自己从文件尾读 `seq`，不能继承进程内旧计数 |
| 会话目录 | `SessionManager._sessions_root` 默认 `~/.agenticx/sessions`（约 L674）。测试可以改这个属性。日志必须用同一个 root，不能在 hub 单测里写到用户主目录 |
| 真实事件名 | `EventType` `agenticx/runtime/events.py` L29-55。没有 `tool_start`。`done` 不是 `EventType`，是哨兵合成的 SSE。`message.completed` 与 `steer.*` 今天没有发射点 |
| 桌面只作参照，本计划不改 | `desktop/src/utils/session-reattach.ts` `parseSseFrame` L18-36：认 `id:` 与 `data:`，`data:` 行单独 JSON 解析。`ChatPane.tsx` 读开关约 L7961，重附着 fetch 约 L8190，按 `\n\n` 切帧。`tests/test_smoke_group_reattach_hub.py` `_extract_events` L20-29 **只解析 `data: ` 行**，忽略 `id:` |

G-02 的用户可见后果：切走窗格或重启 `agx serve` 后，400 条内存缓冲和 in-process 总线都没了；`replay_gap` 只是提示，客户端无法用一份快照对齐，重连后可能把同一段助手文本再拼一次。

## 3. In scope / Out of scope

### In scope

- 新模块 `agenticx/studio/session_event_log.py`。
- `SessionEventHub.publish` / `publish_done` / `__init__` 接上该日志，并从文件尾恢复 `seq`。
- `ensure_event_hub` 把 `sessions_root=self._sessions_root` 传进 hub。
- 重新附着：游标补不上时发 `resync` 后关闭；补得上时先日志、再 hub，按 `seq` 去重。
- 主路径与群聊 live 循环里，哨兵 `done` 改走 `_buffered_event_to_sse_lines`。
- 无分页的 `GET /api/session/messages` 增加 `snapshot_seq`，并按下面的顺序过滤尚未盖章的助手行。分页响应只额外带同一个整数，不改分页窗口算法。
- 助手 `chat_history` 行写入 `message_id` / `attempt` / `revision`，并在 hub 路径上发 `message.completed`。
- `_normalize_messages` 把这三个字段拷进 API。内部字段 `event_seq` 不进 API。
- 新测试与 `server.py` 冷启动 smoke。

### Out of scope

- Master Plan 第 3.2 节里与本子规划相关的条目：不移植外部 Durable 运行时，不引入新的 Session / Thread / Turn / Run 资源模型；不改「停止」语义；不从半个 token 续写模型流；不默认开启跨副本接管；不改 Enterprise Go 网关与 admin-console / web-portal；不重做群聊路由、分身委派、`durable_jobs` 公共 API、`replay_ledger`。
- 不改 `desktop/`。桌面续订、`resync` 的 UI 处理、按 `(message_id, attempt, revision)` 替换气泡，都属于 DT-04。
- 不把 `runtime.live_reattach_enabled` 的默认值改成 `True`。那是 DT-04 的单独 FR。
- 不改 `agenticx/runtime/coordination/bus.py`、`in_process.py`、`redis_bus.py`，也不改 hub 里现有的 `_bus_append_event` / `_flush_bus_tokens`。HA 总线仍可聚合 token；持久日志不写 token。两套日志允许不一致。
- 不实现插话状态机。`steer.*` 只保留白名单前缀，等 DT-01 发射。
- 不改 `agent_messages`。那里必须保持 provider 可直接发送的形状。
- 不改 `_runtime_event_to_sse_lines` 的 JSON 内容。现有 `final` / `tool_call` / `token` 的 `data:` 行保持字节不变。
- 不改分页函数 `get_messages_page` 的窗口计算。

## 4. 契约引用

以下为 Master Plan C-03 原文，字段名不得改：

- 每个会话事件已有单调整数 `seq`（`SessionEventHub`）。新增持久事件日志 `~/.agenticx/sessions/<session_id>/events.jsonl`，只记录**提交类事件**，每行 `{"v":1,"seq":int,"type":str,"data":obj,"ts":float}`。
- 提交类事件白名单：`tool_call`、`tool_result`、`final`、`error`、`done`、`steer.*`、`message.completed`、`subagent_*`。`token` 与思考增量等 delta **不写入**。
- 保留：每会话最近 2000 条或 8 MiB，先到者为准；裁剪后记录 `retained_after_seq`。
- SSE 帧增加 `id: <seq>` 行（现有 `data:` 行不变）。
- 重新附着：`GET /api/sessions/{session_id}/stream` 在 `since_seq < retained_after_seq` 或 hub 缓冲已不覆盖时，发送 `{"type":"resync","data":{"snapshot_seq":int}}` 后关闭流。客户端收到后调 `GET /api/session/messages`，用响应新增的字段 `snapshot_seq` 作为下一次续订的 `since`。
- 助手消息新增 `message_id`（同一回合内稳定）、`attempt`（每次新的模型调用加一）、`revision`（同一 attempt 内重放加一）。客户端按 `(message_id, attempt, revision)` 取最大者替换，不追加。
- `runtime.live_reattach_enabled` 的默认值翻转为 `True` **只**在 DT-04 完成且通过验收后进行，并作为单独 FR，保留回滚开关。

`retained_after_seq` 的含义按字面实现：**已丢弃的最后一条的 `seq`**。保留下来的事件都满足 `seq > retained_after_seq`。从未裁剪时该值为 `0`。它不放进 `events.jsonl` 的事件行（那会冒充一条事件），落在旁边的 `events.meta.json`：`{"v":1,"retained_after_seq":int}`。这是该字段的存放位置，不是新的契约名。用 `agenticx.utils.atomic_writer.atomic_write_json` 写 meta 文件。

8 MiB = `8 * 1024 * 1024` 字节，按每行 UTF-8 加换行符累计。2000 与 8 MiB 谁先到谁触发裁剪。

`ts` 用 `time.time()` 的 wall clock 浮点，不用 `monotonic`。`v` 恒为 `1`。读到 `v != 1`、缺 `seq` 或 JSON 损坏的行就跳过。

### 4.1 白名单与真实事件名（不改契约）

判定函数放在 `session_event_log.py`，hub 与测试都用它：

```python
COMMITTED_EXACT = frozenset({
    "tool_call",
    "tool_result",
    "final",
    "error",
    "done",
    "message.completed",
})

def is_committed_event_type(event_type: str) -> bool:
    name = str(event_type or "")
    if name in COMMITTED_EXACT:
        return True
    if name.startswith("steer.") or name.startswith("subagent_"):
        return True
    return False
```

| 契约名 | 代码里的真实名字 | 本计划 |
|---|---|---|
| `tool_call` | `EventType.TOOL_CALL == "tool_call"` | 原样写入。没有 `tool_start` |
| `tool_result` | `EventType.TOOL_RESULT == "tool_result"` | 原样写入 |
| `final` | `EventType.FINAL == "final"` | 原样写入。`data` 仍是 `RuntimeEvent.data`，不往里面加 `message_id` |
| `error` | `EventType.ERROR == "error"` | 原样写入 |
| `done` | 不是 `EventType`。`publish_done` 的 `BufferedEvent.event is None`，SSE 为 `{"type":"done","data":{}}` | 日志行 `type="done"`、`data={}` |
| `steer.*` | 今天没有发射点 | 前缀匹配。本计划不制造插话事件 |
| `message.completed` | 今天没有发射点 | 仅在 hub 已存在时，由服务端在助手行落盘后补发。见第 6 节 |
| `subagent_*` | `subagent_started` / `subagent_progress` / `subagent_checkpoint` / `subagent_paused` / `subagent_completed` / `subagent_error` | 前缀匹配，原样写入 |

明确不写入（即便 hub 仍给它们分配 `seq`，文件里出现空洞是预期的）：

| 真实 `type` | 原因 |
|---|---|
| `token` | 契约点名的 delta。思考增量也走 `token`（`agent_runtime.py` L5296-5324，正文在 `<think>` 标签里） |
| `tool_call_delta` | 工具参数流，delta |
| `tool_progress` | 进度，不是提交 |
| `content_block` | 图片块起止。不在白名单。图片结果仍在 `tool_result` 与消息 `blocks` 里 |
| `round_start` / `round_end` / `compaction` / `context_stats` / `stall` | 不在白名单 |
| `confirm_required` / `confirm_response` | 不在白名单 |
| `clarification_required` / `clarification_response` / `clarification_suspended` | 不在白名单。澄清卡已有自己的 `chat_history` 写入 |
| `group_reply` / `group_skipped` / `group_typing` / `group_token` / `group_progress` / `group_clarification` / `group_jev_decision` / `group_jev_pending` / `group_blocked` / `workforce.*` / `graph.*` | **不在白名单，前缀也不是 `subagent_`**。不写入。群助手行的身份走 `message.completed`，正文仍在 `messages.json` |

`replay_gap` 不再发送。桌面没有解析它（`ChatPane.tsx` L8229 只是注释），现有测试也没有断言它。

契约写的是「`since_seq < retained_after_seq` **或** hub 缓冲已不覆盖」就 `resync`。若按字面执行，hub 的 400 条环形缓冲一旦被 token 挤出，即使 `events.jsonl` 仍保存全部提交事件，也会关掉流。那样日志无法补洞。本计划按下面的判定实现，**不改契约原文**：

1. `since_seq < retained_after_seq` → 发 `resync` 并 `return`。`since_seq == 0` 且已经裁剪过（`retained_after_seq > 0`）也走这里，避免客户端以为自己从 0 重放却静默缺了被裁掉的提交。
2. hub 缓冲盖不住（`oldest is not None and since_seq > 0 and since_seq < oldest - 1`，与今天 L5632-5636 同一不等式），但 `since_seq >= retained_after_seq` → **不** `resync`。用日志补 `since_seq < seq < oldest` 的提交事件，再用 hub 补 `seq >= oldest`。这是「缓冲不覆盖但日志覆盖」。
3. hub 不在（重启后、或本进程没有这只 hub），且 `since_seq > log.last_seq`（客户端游标停在没落盘的 token seq 上）→ `resync` 并关闭。否则若日志里还有 `seq > since_seq` 的行，重放这些行后发送一条 `done`（`reason` 为 `replayed_from_log`），不进入总线。
4. 日志文件不存在且 hub 不在时，保留今天的 `bus.event_read` 分支（L5605-5623）和 `not_running`。不要删。

`resync` 的 `data:` 行必须走现有序列化，不要手写无空格 JSON：

```python
evt = SseEvent(type="resync", data={"snapshot_seq": int(snapshot_seq)})
yield f"id: {int(snapshot_seq)}\n"
yield f"data: {json.dumps(evt.model_dump(), ensure_ascii=False)}\n\n"
```

契约示例没有空格；仓库里其它帧有空格。跟仓库。`resync` 不入日志，不占用新的 hub `seq`。`id` 用当时的 `snapshot_seq`，这样桌面 `parseSseFrame` 把 `lastSeq` 停在快照水位上。客户端下一次 `since` **以 GET 响应里的 `snapshot_seq` 为准**，不以这一帧里可能稍旧的值为准。

### 4.2 `message_id` 怎么才「同一回合内稳定」

契约要求客户端按 `(message_id, attempt, revision)` 取最大者替换。同一个 `message_id` 的多行会折成一个气泡。一个回合里可以同时留下「工具轮前言」和「终稿」，这两条都不能折掉。因此：

- 终稿、中断残句、循环停止摘要，共用 `message_id = "msg_" + turn_id`。`turn_id` 就是 `AgentRuntime._current_turn_id`（`run_turn` L4121-4123，`uuid.uuid4().hex` 或 checkpoint 恢复来的 id）。重试抬高 `attempt`，不换 `message_id`。
- 工具轮前言（`_mid_row`，`turn_terminal is False`）用 `message_id = "msg_" + turn_id + ":" + str(attempt)`。它是该次模型调用的独立气泡。
- 群聊 `GroupChatContext.append_agent` 的每一行用 `message_id = "msg_" + uuid.uuid4().hex`，`attempt = 1`，`revision = 1`。一个群回合有多个说话人，不能共用一个 id，否则 DT-04 会把成员折成一条。这是对「同一回合内稳定」的落地解释：稳定的是 **这一条气泡**，写进 `messages.json` 之后不再变。

`attempt` 从 0 开始，每次真正发起模型调用前加一，第一条调用是 1。`revision` 按 `(message_id 所使用的那次 attempt)` 从 1 起，同一 attempt 上每再写一次助手行加一。

## 5. 改动清单

### 5.1 新文件 `agenticx/studio/session_event_log.py`

模块顶层只允许绝对导入。**禁止**导入 `session_manager` 或 `session_event_hub`（`session_manager.py` L375 导入 `SessionEventHub`，hub 又会导入本模块，任何方向都会成环）。也不要用函数内 import 绕开这个环。会话 id 校验在本模块自己实现一个私有函数 `_safe_session_id(value: str) -> str`，规则照抄 `agenticx/reliability/call_ledger.py` `_validate_session_id`（L62-72）：去空白后为空、等于 `.` / `..`、含 `/`、`\`、`..` 时抛 `ValueError`。

```python
#!/usr/bin/env python3
"""Append-only committed-event log for one chat session.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agenticx.utils.atomic_writer import atomic_write_json

_log = logging.getLogger(__name__)

MAX_EVENTS = 2000
MAX_BYTES = 8 * 1024 * 1024
FLUSH_INTERVAL_S = 0.2
FLUSH_BATCH = 20
FORCE_FSYNC_TYPES = frozenset({"final", "done"})

COMMITTED_EXACT = frozenset({
    "tool_call", "tool_result", "final", "error", "done", "message.completed",
})


def is_committed_event_type(event_type: str) -> bool:
    """Return True when C-03 says this event is durable."""
    name = str(event_type or "")
    if name in COMMITTED_EXACT:
        return True
    return name.startswith("steer.") or name.startswith("subagent_")


@dataclass(frozen=True)
class EventLogRecord:
    seq: int
    type: str
    data: dict[str, Any]
    ts: float
    v: int = 1


class SessionEventLog:
    """JSONL of committed events plus a side meta file for retained_after_seq.

    Disk layout (root defaults to ~/.agenticx/sessions):
      <root>/<session_id>/events.jsonl
      <root>/<session_id>/events.meta.json

    seq gaps are normal: token events consume hub seq and are not written.
    last_seq is the greatest seq of a valid line, not a dense counter.
    """

    def __init__(
        self,
        session_id: str,
        *,
        root: str | Path | None = None,
        max_events: int = MAX_EVENTS,
        max_bytes: int = MAX_BYTES,
        flush_interval_s: float = FLUSH_INTERVAL_S,
        flush_batch: int = FLUSH_BATCH,
    ) -> None:
        self.session_id = str(session_id or "")
        self.root = Path(root) if root is not None else Path.home() / ".agenticx" / "sessions"
        self.max_events = max(1, int(max_events))
        self.max_bytes = max(1, int(max_bytes))
        self.flush_interval_s = float(flush_interval_s)
        self.flush_batch = max(1, int(flush_batch))
        self._lock = threading.Lock()
        self._pending: list[EventLogRecord] = []
        self._pending_started = 0.0
        self._timer: asyncio.TimerHandle | None = None
        self._disabled = False
        self.path: Path | None = None
        self.meta_path: Path | None = None
        self.last_seq = 0
        self.retained_after_seq = 0
        self._open()

    def _open(self) -> None:
        """Resolve paths. Refuse unsafe ids; do not create files yet."""
        try:
            sid = _safe_session_id(self.session_id)
        except ValueError:
            _log.warning("event log disabled for unsafe session id")
            self._disabled = True
            return
        directory = self.root / sid
        self.path = directory / "events.jsonl"
        self.meta_path = directory / "events.meta.json"
        self.retained_after_seq = self._read_retained_after_seq()
        self.last_seq = self._read_last_seq()

    def append_now(self, record: EventLogRecord) -> None:
        """Queue one committed record. fsync before return when type is final or done.

        Caller must already have filtered with is_committed_event_type.
        Records must arrive in increasing seq order. A seq <= last_seq is
        dropped (logged) so a restarted hub cannot duplicate a line.
        """

    def flush_sync(self, *, force_fsync: bool) -> None:
        """Write the pending batch. os.fsync only when force_fsync is True or a rewrite happened."""

    async def append(self, record: EventLogRecord) -> None:
        """Async wrapper. publish() awaits this so the next event cannot pass it."""
        self.append_now(record)

    def read_after(self, since_seq: int) -> list[EventLogRecord]:
        """Committed records with seq > since_seq, in file order. Skips corrupt lines."""

    def covers(self, since_seq: int) -> bool:
        """True when since_seq >= retained_after_seq (nothing the client needs was trimmed)."""
        return int(since_seq) >= int(self.retained_after_seq)

    def trim_now(self) -> None:
        """Apply max_events / max_bytes to the file now. _flush_locked calls this too.

        Public so tests can lower max_events on an existing log and trim it
        without publishing more events.
        """
```

`append_now` 的行为，按这个顺序，不要再发明开关：

1. `_disabled` 或 `record.type` 不在白名单：直接返回，不创建文件。
2. 持有 `self._lock`。若 `record.seq <= self.last_seq`：打 warning 并丢弃。
3. 追加到 `self._pending`。第一条时记下 `time.monotonic()`。
4. 若 `len(pending) >= flush_batch`，或 `record.type in FORCE_FSYNC_TYPES`，或距离第一条已超过 `flush_interval_s`：在锁内调用 `_flush_locked`。
5. `final` / `done` 的 `_flush_locked(force_fsync=True)` 必须在 `append_now` 返回前完成，这样 `await hub.publish(final_event)` 返回时，该行已经 `os.fsync`。
6. 未达批量且不是 `final`/`done`：若当前线程有正在运行的事件循环，且 `self._timer is None`，`loop.call_later(flush_interval_s, self._on_timer)`。回调里 `flush_sync(force_fsync=False)`，把不足 20 条的批次写出（只 `fh.flush()`，不 `fsync`），然后把 `_timer` 置回 `None`。没有事件循环时（纯同步单测）不武装计时器；测试要看盘上的字节时调用 `flush_sync`。

`_flush_locked`：

- 把 pending 编成行：`json.dumps({"v":1,"seq":...,"type":...,"data":...,"ts":...}, ensure_ascii=False) + "\n"`。`data` 是写入时的 dict 浅拷贝，不要排序 key。
- `mkdir(parents=True)` 后以 `"a"` 打开，写入，`fh.flush()`。`force_fsync` 时 `os.fsync(fh.fileno())`。
- 更新 `self.last_seq` 为这批最后一条的 `seq`。清空 pending。
- 然后调用 `trim_now()` 的同一段逻辑（在已持锁时调用内部 `_trim_locked()`，`trim_now` 只是加锁后调用它）：若行数 `> max_events` 或文件字节 `> max_bytes`：整文件读入（上限就是 8 MiB 量级），从头部丢行，直到两条都满足。`retained_after_seq = max(旧值, 被丢弃行里最大的 seq)`。用临时文件写回 `events.jsonl`，`os.replace`，再 `fsync` 目录项所在文件。接着 `atomic_write_json(self.meta_path, {"v": 1, "retained_after_seq": self.retained_after_seq})`。裁剪是少数路径，允许 fsync。
- 损坏的尾行（上次崩溃写了一半）在读取时跳过。`_read_last_seq` 先 `seek` 到末尾 64 KiB；若窗口里没有完整记录（最后一行本身大于 64 KiB），再整文件扫描。不要因为尾窗失败就把 `last_seq` 当成 0。

`read_after` 在锁外读文件即可，但要容忍并发 append：读到半行就跳过。测试不依赖「读的同时正在写」。

### 5.2 `session_event_hub.py`：构造、publish、publish_done

文件头 import 区增加两行（加在 L17 `TYPE_CHECKING` 之前，不要改 RuntimeEvent 的 TYPE_CHECKING 块）：

```python
from agenticx.studio.session_event_log import (
    EventLogRecord,
    SessionEventLog,
    is_committed_event_type,
)
```

`__init__`（现在 L43-64）增加两个关键字参数，默认都是 `None`：

```python
def __init__(
    self,
    session_id: str,
    *,
    buffer_maxlen: int = DEFAULT_BUFFER_MAXLEN,
    subscriber_queue_maxsize: int = DEFAULT_SUBSCRIBER_QUEUE_MAXSIZE,
    coordination_bus=None,
    sessions_root: str | None = None,
    event_log: SessionEventLog | None = None,
) -> None:
```

- `event_log is not None`：用它。
- 否则 `sessions_root is not None`：`SessionEventLog(session_id, root=sessions_root)`。
- **两者都是 None：不创建会写 `~/.agenticx` 的日志。** `self._log = None`，`self._seq` 仍为 0。这是为了 `tests/test_smoke_session_event_hub.py` 里 `SessionEventHub("s1")` 不污染用户目录，并保持「第一条 seq 是 1」。
- 有日志时：`self._seq = int(self._log.last_seq)`。文件里最后一条是 9，则 `current_seq == 9`，下一次 `publish` 得到 10。不要在每次 `publish` 时重读文件。

`publish`（L82-93）在锁内分配 seq、入 deque、fanout 之后 **释放锁**，再写日志，避免 fsync 堵住订阅。单生产者是 `await hub.publish(...)`，所以下一次 publish 不会超车：

```python
async def publish(self, event: RuntimeEvent, *, history: list | None = None) -> int:
    async with self._lock:
        if self._closed or self._runtime_done:
            return self._seq
        self._seq += 1
        seq = self._seq
        buffered = BufferedEvent(seq=seq, event=event)
        self._buffer.append(buffered)
        self._fanout_locked(buffered)
        record = None
        if self._log is not None and is_committed_event_type(str(event.type)):
            record = EventLogRecord(
                seq=seq,
                type=str(event.type),
                data=dict(event.data or {}),
                ts=time.time(),
            )
            if history is not None and str(event.type) == "message.completed":
                _stamp_event_seq(history, seq, str((event.data or {}).get("message_id") or ""))
    if record is not None and self._log is not None:
        await self._log.append(record)
    await self._bus_append_event(event)  # 现有调用，不要改函数体
    return seq
```

`_stamp_event_seq`：从 `history` 尾部往前找 `role == "assistant"` 且 `message_id` 相等的行；若还没有 int 型 `event_seq`，写成 `seq`。已有则不动（第一次盖章赢）。找不到就返回。这个函数放在 `session_event_log.py`，hub 调用它。

`publish_done`（L95-107）：锁内分配哨兵 seq 并 fanout 后，若有日志，`await self._log.append(EventLogRecord(seq=seq, type="done", data={}, ts=time.time()))`。`done` 在 `FORCE_FSYNC_TYPES` 里，返回前 fsync。不要把它也塞进 `_bus_append_event`。

`close`（L197-200）：在 `self._closed = True` 之后，若 `self._log is not None`，调用 `self._log.flush_sync(force_fsync=False)`，把不足一批的提交事件写出。不要在 `close` 里 fsync 每一次普通关闭；`final`/`done` 已经强制过。

新增方法，给服务端补发身份事件：

```python
async def publish_message_completed(self, history: list, *, agent_id: str) -> int | None:
    """Emit message.completed once per (message_id, attempt, revision).

    No-op when the tail assistant row has no message_id or was already announced.
    Only called when a hub exists, so the default non-hub SSE stream gains nothing.
    """
```

尾部助手行的键 `(message_id, attempt, revision)` 记在 `self._announced: set[tuple[str, int, int]]`。已存在则返回 `None`。否则 `publish` 一条 `RuntimeEvent(type="message.completed", data={"message_id", "attempt", "revision", "role": "assistant", "content": 该行 content}, agent_id=agent_id)`，`history=history`。`content` 用行里的字符串，供快照漏掉这行时重放能还原正文。不要把 `event_seq` 放进 `data`。

### 5.3 `session_manager.py` `ensure_event_hub` L849

只替换这一处构造，并在同一个 `if` 分支里加一行 baseline。前后行不要动；复用已有 hub 时不改 baseline。

```python
managed.event_hub = SessionEventHub(
    session_id,
    coordination_bus=self._bus,
    sessions_root=self._sessions_root,
)
managed.event_hub.history_baseline = len(
    getattr(managed.studio_session, "chat_history", None) or []
)
```

### 5.4 快照水位：`snapshot_for_session`

放在 `session_event_log.py`。参数是 duck-typed 的 `manager`，不要注解成 `SessionManager`，避免顶层导入。

```python
def filter_snapshot_rows(rows: list[dict], anchor: int, *, baseline: int) -> list[dict]:
    """Drop in-flight assistant rows that are not yet tied to a seq <= anchor.

    Only rows at index >= baseline can be in flight. baseline is the
    chat_history length when this hub was created; everything before it
    belongs to earlier turns and is always kept, stamped or not.
    Rows without message_id are always kept.
    """
    kept: list[dict] = []
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            continue
        if (
            index >= int(baseline)
            and str(row.get("role") or "") == "assistant"
            and str(row.get("message_id") or "")
        ):
            seq = row.get("event_seq")
            if not isinstance(seq, int) or seq > int(anchor):
                continue
        kept.append(row)
    return kept


async def snapshot_for_session(manager: Any, session_id: str) -> tuple[list[dict], int]:
    """Return (normalized_messages, snapshot_seq).

    Subscribe-before-snapshot is implemented as: hold hub._lock (the same lock
    publish uses to assign seq and stamp event_seq), copy chat_history, then
    filter. A row appended before publish has no event_seq yet, so it is
    excluded; its committing event has seq > anchor and will be replayed.
    A row stamped under the lock has event_seq <= anchor and is included, so
    it is not replayed when the client passes since=snapshot_seq.
    """
```

**为什么需要 `baseline` 与「结束后不过滤」两条规则（评审补充，必须实现）：**

- DT-03 合入后，运行时无论开关如何都会给助手行盖 `message_id`，但只有 hub 存在时才会盖 `event_seq`。用户先在开关关闭时聊了几轮、再打开开关，这些旧行都有 `message_id`、没有 `event_seq`。若不加 `baseline`，下一回合运行期间的 GET 会把它们全部藏掉。
- `set_execution_state("interrupted")` 会保留 hub（`session_manager.py` L832-841 的 `preserve_interrupted_hub`），所以「回合已结束、hub 仍挂在 managed 上」是常态。`publish` 在 `runtime_done` 之后直接返回、不再盖章（`session_event_hub.py` L82-93）。服务端 `_finalize_partial_assistant_if_needed` 在回合结束后才写残句，这一行永远拿不到 `event_seq`。所以 hub 的 `is_runtime_done` 为真时不做过滤。

`SessionEventHub.__init__` 增加属性 `self.history_baseline: int = 0`。`ensure_event_hub` 在**新建** hub 之后（只在新建分支，不在复用分支）写入：

```python
managed.event_hub.history_baseline = len(getattr(managed.studio_session, "chat_history", None) or [])
```

无 hub、hub 已 `close`、或 hub `is_runtime_done`：`SessionEventLog(session_id, root=Path(manager._sessions_root))`，`flush_sync(force_fsync=False)`，`snapshot_seq = max(log.last_seq, hub.current_seq if hub is not None else 0)`，消息走 `manager.get_messages(session_id)`，**不调用** `filter_snapshot_rows`（已经没有 live 竞争）。

有 hub、未 `close`、且 `not hub.is_runtime_done`（用 `manager.get(session_id, touch=False).event_hub` 取，不要用 `get_event_hub`）：

```python
hub = managed.event_hub
async with hub._lock:
    anchor = int(hub._seq)
    raw = []
    for item in list(getattr(managed.studio_session, "chat_history", None) or []):
        if isinstance(item, dict):
            raw.append(dict(item))  # 浅拷贝，event_seq 是顶层键
visible = filter_snapshot_rows(raw, anchor, baseline=hub.history_baseline)
messages = manager._normalize_messages_for_api(session_id, visible)
return messages, anchor
```

为什么不会丢、也不会重：

```mermaid
sequenceDiagram
  participant R as AgentRuntime
  participant H as Hub锁
  participant G as GET messages
  R->>R: append 助手行（尚无 event_seq）
  G->>H: 取得锁，anchor = 当前 seq
  G->>G: 该行无 event_seq，从快照剔除
  G-->>G: snapshot_seq = anchor
  H->>H: publish 分配 seq = anchor+1 并盖章
  Note over G,H: 客户端用 since=anchor 重放，会看到这一条，快照里没有它
```

另一侧：GET 在 publish 盖章之后才拿锁，则 `event_seq <= anchor`，行在快照里，`since=anchor` 的重放条件是 `seq > anchor`，不会再送这一条。

`event_seq` 会随 `chat_history` 进 `messages.json`。`_normalize_messages` 不拷贝它，所以 API 里没有。桌面 `mapLoadedSessionMessage` 只读已知字段，多出来的键不会被本计划处理；不要为此改桌面。

分页分支不要调用 `snapshot_for_session` 的过滤。只调用下面的水位函数，避免改 `get_messages_page`：

```python
async def read_snapshot_seq(manager: Any, session_id: str) -> int:
    """hub._seq under the publish lock, else the log tail. No message filtering."""
```

DT-04 的重同步必须调用 **不带** `tail_rounds` / `before_index` 的 GET。分页响应里的 `snapshot_seq` 只是同一个整数，窗口里仍可能短暂含未盖章行。本计划用 AC 锁死无分页路径。

### 5.5 `server.py`：只加目标行

**导入。** 在 L119 `from agenticx.studio.session_event_hub import BufferedEvent` 的下一行加一行，不要替换 L111-127 整段：

```python
from agenticx.studio.session_event_log import read_snapshot_seq, snapshot_for_session
```

**GET `/api/session/messages`（L3041-3051）。** 两支返回都加 `snapshot_seq`：

```python
if tail_rounds is None and before_index is None:
    messages, snapshot_seq = await snapshot_for_session(manager, session_id)
    return {"ok": True, "messages": messages, "snapshot_seq": snapshot_seq}
snapshot_seq = await read_snapshot_seq(manager, session_id)
page = manager.get_messages_page(...)
return {"ok": True, "snapshot_seq": snapshot_seq, **page}
```

`page` 今天没有 `snapshot_seq` 这个键。不要改 `get_messages_page` 的形参。

**主路径哨兵（L5244-5246）与群聊哨兵（L4615-4617）。** 现在是手写无 id 的 `done`。改成：

```python
if buffered.event is None:
    for line in _buffered_event_to_sse_lines(buffered):
        yield line
    break
```

`_buffered_event_to_sse_lines` 在 `event is None` 时（L1153-1157）产出的 `data:` 行就是今天的 `data: {"type":"done","data":{}}\n\n`，前面多 `id: {seq}\n`。超时且队列已空的那两处（L5240-5242、L4611-4613）保持原样，它们没有 seq。

**主路径 publish 之后补身份事件。** L5186-5187 现在是：

```python
await _track_runtime_event(event)
await event_hub.publish(event)
```

改成把 `history` 传入，并在其后调用一次补发。`publish` 的新参数是关键字，旧的总线测试不传 `history`：

```python
await _track_runtime_event(event)
await event_hub.publish(event, history=session.chat_history)
await event_hub.publish_message_completed(
    session.chat_history,
    agent_id=str(getattr(event, "agent_id", "") or "meta"),
)
```

只加在 `event_hub is not None` 的分支。L5188-5189 的 `event_queue.put` 分支不要加。这样默认关闭重附着时，SSE 不多一帧。

群聊 `_emit_group_event`（L4388-4399）在 `group_event_hub.publish(...)` 返回后同样调用 `publish_message_completed`。`group_reply` 本身不入日志；助手行若已由 `append_agent` 写上三个字段，这一帧会把它们记下来。

**重新附着 `_reattach_stream`（L5598 起）。** 不要重写整个 endpoint。在函数开头按 session 构造 `SessionEventLog(sid, root=Path(manager._sessions_root))`。然后：

Hub 不在或 `not hub.is_active` 时，在现有 `bus.event_read` **之前**插入日志分支：

```python
log = SessionEventLog(sid, root=Path(manager._sessions_root))
since_seq = _parse_sse_since_seq(last_event_id, since)
if log.path is not None and (log.last_seq > 0 or log.retained_after_seq > 0):
    if since_seq < log.retained_after_seq or since_seq > log.last_seq:
        snap = await read_snapshot_seq(manager, sid)
        evt = SseEvent(type="resync", data={"snapshot_seq": int(snap)})
        yield f"id: {int(snap)}\n"
        yield f"data: {json.dumps(evt.model_dump(), ensure_ascii=False)}\n\n"
        return
    for rec in log.read_after(since_seq):
        for line in _log_record_to_sse_lines(rec):
            yield line
    yield 'data: {"type":"done","data":{"reason":"replayed_from_log"}}\n\n'
    return
# 下面保持今天的 bus.event_read 与 not_running，一行都不要改语义
```

`_log_record_to_sse_lines` 放在 `server.py` 里 `_buffered_event_to_sse_lines` 下面，大约 L1160 之后。它把记录还原成 `BufferedEvent` 再调用 **同一个** helper，这样 `data:` 字节与 live hub 重放一致：

```python
def _log_record_to_sse_lines(rec: EventLogRecord) -> list[str]:
    if rec.type == "done":
        return _buffered_event_to_sse_lines(BufferedEvent(seq=rec.seq, event=None))
    agent_id = str((rec.data or {}).get("agent_id") or "meta")
    event = RuntimeEvent(type=rec.type, data=dict(rec.data or {}), agent_id=agent_id)
    return _buffered_event_to_sse_lines(BufferedEvent(seq=rec.seq, event=event))
```

`final` 若 `data` 里带 `usage_metadata`，helper 会像今天一样再吐一条 `token_usage`。日志里存的是 publish 时的 `RuntimeEvent.data` 浅拷贝，不是已经 pop 过的 SSE dict。

Hub **在**且 `is_active` 时，保留「先 subscribe，再重放 `(since, sub_seq]`，live 只送 `seq > sub_seq`」的注释和结构（L5627-5671）。把 L5631-5641 的 `replay_gap` 换成：

```python
since_seq = _parse_sse_since_seq(last_event_id, since)
sub_id, sub_q, sub_seq = hub.subscribe()
try:
    if since_seq < log.retained_after_seq:
        snap = await read_snapshot_seq(manager, sid)
        evt = SseEvent(type="resync", data={"snapshot_seq": int(snap)})
        yield f"id: {int(snap)}\n"
        yield f"data: {json.dumps(evt.model_dump(), ensure_ascii=False)}\n\n"
        return
    oldest = hub.oldest_buffered_seq()
    hub_covers = oldest is None or since_seq == 0 or since_seq >= oldest - 1
    emitted: set[int] = set()
    if not hub_covers:
        # 日志补洞：只取还没进 hub 缓冲的提交事件。seq >= oldest 的留给 hub，避免重复。
        for rec in log.read_after(since_seq):
            if oldest is not None and rec.seq >= oldest:
                break
            if rec.seq > sub_seq:
                break
            emitted.add(rec.seq)
            for line in _log_record_to_sse_lines(rec):
                yield line
    done_in_replay = False
    for buffered in hub.replay_since(since_seq):
        if buffered.seq > sub_seq or buffered.seq in emitted:
            break if buffered.seq > sub_seq else continue
        emitted.add(buffered.seq)
        for line in _buffered_event_to_sse_lines(buffered):
            yield line
        if buffered.event is None:
            done_in_replay = True
            break
    if done_in_replay:
        return
    while True:
        ...
        if buffered.seq <= sub_seq or buffered.seq in emitted:
            continue
        emitted.add(buffered.seq)
        for line in _buffered_event_to_sse_lines(buffered):
            yield line
```

`break if ... else continue` 只是意图。实施时写成普通 if。live 循环里今天已有 `buffered.seq <= sub_seq: continue`（L5666-5668），在那条判断上再加 `or buffered.seq in emitted`。

`since_seq == 0` 且 `retained_after_seq == 0`：不 resync，行为与今天「从缓冲头重放」一致。

### 5.6 助手身份：`agent_runtime.py`

在 `AgentRuntime.__init__` 末尾（约 L3639 `_rounds_relaxed = False` 之后）增加：

```python
self._assistant_message_id = ""
self._assistant_attempt = 0
self._revision_by_attempt: dict[int, int] = {}
```

`run_turn` 在 L4121-4123 写完 `_current_turn_id` 之后立刻：

```python
self._assistant_message_id = "msg_" + str(self._current_turn_id)
self._assistant_attempt = 0
self._revision_by_attempt = {}
setattr(session, "_dt03_message_id", self._assistant_message_id)
setattr(session, "_dt03_attempt", 0)
```

`_dt03_*` 只放在 session 实例上，给 `server.py` 的残句兜底读。不要写进 `scratchpad`（会进模型上下文，也会持久化）。

新增三个方法，放在 `_append_terminal_assistant` 之前：

```python
def _begin_assistant_attempt(self, session: Any) -> int:
    """Count one real model invocation. First call in a turn returns 1."""
    self._assistant_attempt += 1
    self._revision_by_attempt.setdefault(self._assistant_attempt, 0)
    setattr(session, "_dt03_message_id", self._assistant_message_id)
    setattr(session, "_dt03_attempt", self._assistant_attempt)
    return self._assistant_attempt

def _stamp_assistant_row(self, row: dict[str, Any], *, terminal: bool) -> None:
    """Fill message_id, attempt, revision. Does not touch agent_messages."""
    attempt = max(1, int(self._assistant_attempt or 1))
    if terminal:
        message_id = self._assistant_message_id or ("msg_" + str(self._current_turn_id or "unknown"))
    else:
        message_id = f"{self._assistant_message_id}:{attempt}"
    revision = int(self._revision_by_attempt.get(attempt, 0)) + 1
    self._revision_by_attempt[attempt] = revision
    row["message_id"] = message_id
    row["attempt"] = attempt
    row["revision"] = revision
```

调用点，只改这些行里的 dict，不要重排周围控制流：

| 位置 | terminal | 说明 |
|---|---|---|
| L5189 `if callable(stream_with_tools):` 之前 | — | `self._begin_assistant_attempt(session)`。流式成功则本轮只有这一次 |
| L5534 `if not used_stream_path:` 的函数体开头、`llm.invoke` 之前 | — | 再 `_begin_assistant_attempt(session)`。流式抛错且没有 `used_stream_path = True` 时，invoke 是另一次模型调用。流式成功不会进入这个分支 |
| L8217 `summary_text = ""` 之前、`self.llm.stream` 之前 | — | 循环停止摘要是另一次模型调用，再 bump 一次 |
| `_finish_terminal_reply` 的 `hist` dict（L3999-4003）在 `_chat_history_append_deduped` 之前 | `True` | `self._stamp_assistant_row(hist, terminal=True)` |
| `_finalize_cancelled_prefix` 写入 `chat_history` 的 dict（L3921-3929） | `True` | 与终稿同一个 `message_id` |
| `_append_terminal_assistant` 的 `message` dict（L3875-3882） | `True` | 合成终稿同样盖章 |
| L7033 `_mid_row` 在 append 之前 | `False` | 前言用带 attempt 后缀的 id |

`_merge_assistant_history_row`（L201-226）增加三行：若 `row` 有 `message_id`，写入 `existing["message_id"]`；`attempt` 取较大的 int；`revision` 取较大的 int。否则同内容去重会把身份丢掉。不要改它「内容相同就合并」的条件。

`agent_messages.append(...)` 的那些 dict **不要**加这三个字段。AC 会读最后一条 `agent_messages` 断言没有 `message_id`。

### 5.7 `server.py` `_finalize_partial_assistant_if_needed` L1320-1326

运行时已经写过 `interrupted: True` 时，这个函数 L1314-1315 会返回，不会写第二行。只有运行时没写时才落到这里。盖章用 session 上的身份，revision 固定为该 attempt 的下一次。不要新建一套 id：

```python
message_id = str(getattr(session, "_dt03_message_id", "") or "").strip()
attempt = int(getattr(session, "_dt03_attempt", 0) or 0)
if not message_id:
    message_id = "msg_partial"
    attempt = max(1, attempt)
attempt = max(1, attempt or 1)
session.chat_history.append({
    "role": "assistant",
    "content": partial_meta_text,
    "metadata": {"source": "interrupted-partial"},
    "message_id": message_id,
    "attempt": attempt,
    "revision": 1,
})
```

若历史尾部已经有相同 `message_id` 且 `attempt` 相同，`revision` 用那一行的 `revision + 1`，而不是恒为 1。这覆盖「同一 attempt 内第二次落盘」。

### 5.8 `group_context.py` `append_agent` L99-110

文件顶增加 `import uuid`。在 `row` 构造末尾、`append` 之前：

```python
row["message_id"] = "msg_" + uuid.uuid4().hex
row["attempt"] = 1
row["revision"] = 1
```

不改 `recent()`，不改路由。

### 5.9 `session_manager.py` `_normalize_messages` L3123-3125 之后

只在 `role == "assistant"` 时拷贝。放在 `metadata` 拷贝之后，这样旧数据若把字段误放在 metadata 里也能读到，但写入点只写顶层：

```python
if role == "assistant":
    mid = str(item.get("message_id") or "").strip()
    if not mid and isinstance(raw_meta, dict):
        mid = str(raw_meta.get("message_id") or "").strip()
    if mid:
        row["message_id"] = mid
    for key in ("attempt", "revision"):
        raw_n = item.get(key)
        if raw_n is None and isinstance(raw_meta, dict):
            raw_n = raw_meta.get(key)
        try:
            if raw_n is not None and str(raw_n) != "":
                row[key] = max(1, int(raw_n))
        except (TypeError, ValueError):
            continue
```

不要拷贝 `event_seq`。不要改 `id` 字段（L3079 那个 `id` 经常是空字符串，它不是 `message_id`）。

### 5.10 冷启动

改过 `server.py` 之后必须本地起一次服务。见第 7 节 AC-12。失败就先看 import 有没有误删，不要靠读 diff 认为启动没问题。

## 6. FR / NFR / AC

### FR-1 提交事件落盘

日志路径是 `<sessions_root>/<session_id>/events.jsonl`。生产 root 是 `~/.agenticx/sessions`。每行可被 `json.loads`，含且仅依赖键 `v`、`seq`、`type`、`data`、`ts`。

- AC-1 `tests/test_session_event_log.py::test_append_roundtrip_schema`
  - fixture：`tmp_path`，`SessionEventLog("sess-1", root=tmp_path)`。
  - `append_now` 一条 `tool_call`，`seq=3`，`data={"name":"bash","arguments":{"cmd":"pwd"}}`，`ts=1.5`，再 `flush_sync(force_fsync=True)`。
  - 断言文件是 `tmp_path/sess-1/events.jsonl`，恰好一行；`v==1`，`seq==3`，`type=="tool_call"`，`data["name"]=="bash"`，`ts==1.5`。

### FR-2 seq 跨重启连续

- AC-2 `tests/test_session_event_log.py::test_seq_survives_reopen`
  - 先写入 seq 4 的 `tool_call` 与 seq 9 的 `final`（`final` 会 fsync）。
  - 新建 `SessionEventLog` 与 `SessionEventHub("sess-1", sessions_root=tmp_path)`。
  - 断言 `log.last_seq == 9`，`hub.current_seq == 9`。
  - `await hub.publish(RuntimeEvent(type="tool_result", data={"name":"bash","result":"ok"}, agent_id="meta"))` 返回 10。
  - 再 `flush`，新日志实例 `last_seq == 10`。文件里的 seq 集合是 `{4, 9, 10}`，没有 0，也没有 1。

### FR-3 裁剪与 retained_after_seq

- AC-3a `tests/test_session_event_log.py::test_retention_count_sets_retained_after_seq`
  - `max_events=2`，`max_bytes` 很大。依次写入 seq 1、2、3 的 `tool_result`（每条 `data={"name":"t","result":"r"}`），每次 `flush_sync(force_fsync=True)`。
  - 断言文件只剩 2 行，seq 为 2 和 3；`retained_after_seq == 1`；`events.meta.json` 里同值。
  - 新实例读到同样的 `retained_after_seq`。
- AC-3b `tests/test_session_event_log.py::test_retention_bytes_sets_retained_after_seq`
  - `max_events=1000`，`max_bytes=400`。写入 6 条 `tool_result`，`data={"result": "x" * 80}`，seq 从 1 到 6。
  - 断言文件字节数 `<= 400`，`retained_after_seq >= 1`，剩余行的最小 seq `> retained_after_seq`。

### FR-4 delta 不落盘

- AC-4 `tests/test_session_event_log.py::test_token_and_deltas_never_written`
  - hub 使用 `event_log=SessionEventLog("s", root=tmp_path)`。
  - 依次 publish：`token` 文本 `"hi"`、`tool_call_delta`、`tool_progress`、`content_block`、`thinking`（任意 data）、然后一条 `tool_call`。
  - `flush_sync(force_fsync=True)`。
  - 断言文件只有 1 行且 `type=="tool_call"`。`is_committed_event_type("token")` 为 False；`is_committed_event_type("subagent_completed")` 与 `is_committed_event_type("steer.queued")` 为 True；`is_committed_event_type("group_reply")` 为 False。

### FR-5 批量 flush 与 final/done fsync

- AC-5 `tests/test_session_event_log.py::test_batch_flush_and_final_fsync`
  - monkeypatch `os.fsync` 计数。
  - 写入 19 条 `tool_call`（不足 20，且没有计时器）。断言 `fsync` 次数为 0，且不调用 `flush_sync` 时文件不存在或为空。
  - 第 20 条 `tool_call` 后文件有 20 行，`fsync` 仍为 0（只 `flush` 到内核缓冲；测试进程内重开文件必须能读到这 20 行）。
  - 再写 `type="final"`。断言 `fsync` 次数 `>= 1`，重开文件能读到 `final`。
  - 另起一个 log，只写 `done`，断言同样 `fsync >= 1`。

### FR-6 SSE `id:` 不改变 `data:` 字节

- AC-6 `tests/test_studio_reattach_resync.py::test_data_line_byte_compatible`
  - 构造 `RuntimeEvent(type="tool_call", data={"name":"bash","arguments":{"cmd":"pwd"},"tool_call_id":"c1"}, agent_id="meta")`。
  - `plain = "".join(_runtime_event_to_sse_lines(event))`。
  - `framed = "".join(_buffered_event_to_sse_lines(BufferedEvent(seq=7, event=event)))`。
  - 断言 `framed` 以 `"id: 7\n"` 开头，且 `framed[len("id: 7\n"):] == plain`。
  - 对 `type="token", data={"text":"hi"}` 做同样断言。
  - 哨兵：`_buffered_event_to_sse_lines(BufferedEvent(seq=8, event=None))` 的第二条是 `'data: {"type":"done","data":{}}\n\n'`。

### FR-7 过期 since 得到 resync；重叠不重复

- AC-7a `tests/test_studio_reattach_resync.py::test_stale_since_emits_resync_and_closes`
  - `create_studio_app()`，`monkeypatch` `live_reattach_enabled` 为 `lambda: True`。`GET /api/session` 取 `session_id`。把 `manager._sessions_root` 指到 `tmp_path` **之前**若 session 已建在默认目录，则改为直接 `SessionEventLog` 写到该 manager 的 `_sessions_root`（不要假设能中途搬家）。做法：先 `monkeypatch` 一个新建的 `SessionManager` 不现实。实施时用 httpx ASGI，与 `tests/test_smoke_group_reattach_hub.py` 相同，session 建好后取 `Path(manager._sessions_root) / session_id`。
  - `manager.set_execution_state(session_id, "running")`，`hub = manager.ensure_event_hub(session_id)`。
  - fixture 固定为三步：
    1. `await hub.publish(...)` 三条 `tool_call`，seq 为 1、2、3；`hub._log.flush_sync(force_fsync=True)`。
    2. `hub._log.max_events = 2`，`hub._log.trim_now()`。
    3. 断言 `hub._log.retained_after_seq == 1`。
  - `GET /api/sessions/{id}/stream?since=0`，因为 `0 < retained_after_seq`。
  - 读完整 body。断言有且仅有一条 `data:` JSON，`type=="resync"`，`data["snapshot_seq"]` 是 int 且 `>= 3`（三条都已 publish）。断言没有 `tool_call`，没有 `replay_gap`。
- AC-7b `tests/test_studio_reattach_resync.py::test_replay_and_live_do_not_duplicate_seq`
  - 同一 app，flag 打开，`set_execution_state running`，hub publish 一条 `tool_call`（seq 1）与一条 `final`（seq 2，`data={"text":"ok"}`）。
  - 后台 task：`sleep(0.05)` 后 publish `tool_result` seq 3，再 `publish_done`。
  - `GET .../stream?since=1`。
  - 用与 `_extract_events` 相同的规则另解析 `id:` 行。断言 `final` 出现 1 次，`tool_result` 出现 1 次，`tool_call` 出现 0 次（since=1 已消费 seq 1），`done` 出现 1 次。id 序列严格递增且无重复。
- AC-7c `tests/test_studio_reattach_resync.py::test_log_fills_hub_gap_without_resync`
  - 直接构造 `SessionEventHub(session, sessions_root=tmp_path, buffer_maxlen=16)`。先 publish 30 条 `tool_call`（缓冲只留最后 16 条），`oldest > 1`。
  - 不通过 HTTP 也可以单测 hub+一个小的纯函数。HTTP 层：把这个 hub 塞进 `managed.event_hub`，`execution_state` 保持 `running`（`set_execution_state("running")` 不会 clear hub，见 L832-841）。
  - `since` 取 `oldest - 2`（大于 `retained_after_seq`，小于 `oldest - 1`）。
  - 断言响应里 **没有** `resync`，且日志里 `seq == oldest - 2` 的那条 `tool_call` 若其 seq `> since` 则会在 body 里出现 **一次**。hub 缓冲内的 seq 也各出现一次。没有重复 id。

### FR-8 snapshot_seq 与不重不漏

- AC-8 `tests/test_studio_reattach_resync.py::test_snapshot_then_resume_no_loss_no_dup`
  - flag 打开。建 session。`set_execution_state(running)`，`hub = ensure_event_hub`。
  - 在 `studio_session.chat_history` 追加助手行：`role=assistant`，`content="hello"`，`message_id="msg_turn1"`，`attempt=1`，`revision=1`。先 **不要** 盖 `event_seq`。
  - `GET /api/session/messages?session_id=`。断言 `snapshot_seq == hub.current_seq`（此时为 0），且返回的 messages **不含** `msg_turn1`（未盖章，在飞行中）。
  - `await hub.publish(RuntimeEvent(type="message.completed", data={"message_id":"msg_turn1","attempt":1,"revision":1,"role":"assistant","content":"hello"}, agent_id="meta"), history=session.chat_history)`。
  - 再 GET。断言该行出现，`message_id=="msg_turn1"`，`attempt==1`，`revision==1`，响应里 **没有** `event_seq`。`snapshot_seq == 1`。
  - `GET .../stream?since=<snapshot_seq>`。断言 body 里没有第二条 `message.completed`（seq 1 不大于 since）。
  - 再 publish 一条 `tool_result`。用新的 `snapshot_seq` 作为 since 去订阅，断言 `tool_result` 出现一次，`message.completed` 的 content `"hello"` 不再出现。
- AC-8b `tests/test_studio_reattach_resync.py::test_snapshot_keeps_rows_before_baseline_and_after_done`
  - hub 创建**之前**，在 `chat_history` 放一行 assistant：`message_id="msg_old"`、`attempt=1`、`revision=1`，没有 `event_seq`（模拟开关关闭时写下的旧行）。
  - `set_execution_state(running)`，`ensure_event_hub`，断言 `hub.history_baseline == 1`。
  - 再追加一行未盖章的 `msg_new`。GET 无分页：含 `msg_old`，不含 `msg_new`。
  - `await hub.publish_done()`；再追加一行 `msg_partial`（模拟回合结束后写的残句，无 `event_seq`）。GET：`msg_old`、`msg_new`、`msg_partial` 三行都在。
  - `set_execution_state(session_id, "interrupted")` 后 hub 仍在 managed 上，再 GET 结果不变。

### FR-9 助手消息 attempt / revision

- AC-9 `tests/test_assistant_message_identity.py`
  - `test_attempt_increments_per_model_call`：构造一个假的 `AgentRuntime`（不需要真 LLM）。调用 `_begin_assistant_attempt` 两次。断言第二次返回 2。`_stamp_assistant_row({}, terminal=True)` 两次（中间不再 begin）得到同一个 `message_id`（先把 `_assistant_message_id` 设为 `msg_abc`，`_current_turn_id` 设为 `abc`），`attempt` 都是 2，`revision` 分别是 1 和 2。
  - `test_preface_id_differs_from_terminal`：begin 一次后，前言行 `message_id == "msg_abc:1"`，终稿行 `message_id == "msg_abc"`。
  - `test_agent_messages_not_stamped`：读 `_finish_terminal_reply` 的实现不现实。改测一个小路径：调用 `_append_terminal_assistant` 需要 session。用 `types.SimpleNamespace(agent_messages=[], chat_history=[])`，`is_system_trigger=False`，文本 `"hi"`。断言 `chat_history[-1]["message_id"]` 以 `msg_` 开头，`agent_messages[-1]` 没有 `message_id` 键。调用前要 `_begin_assistant_attempt` 且设置 `_assistant_message_id`。
  - `test_normalize_keeps_identity_and_drops_event_seq`：`SessionManager._normalize_messages` 传入一行 assistant，带三个字段和 `event_seq=4`。断言输出有三个字段，没有 `event_seq`。旧行没有这些字段时，输出也不要凭空造 `message_id`。

服务端残句与运行时残句不双写，已有逻辑保证。补一条：

- AC-9b `tests/test_assistant_message_identity.py::test_server_partial_reuses_runtime_id`
  - `SimpleNamespace(chat_history=[])`，设 `_dt03_message_id="msg_abc"`，`_dt03_attempt=2`。
  - 调 `_finalize_partial_assistant_if_needed(session, "半句", saw_final=False)`。
  - 断言追加了一行，`message_id=="msg_abc"`，`attempt==2`，`revision==1`，`metadata["source"]=="interrupted-partial"`。
  - 先在 history 里放一行 assistant 且 `metadata.interrupted is True`，再调用，断言返回 False 且长度不变。

### FR-10 默认关闭重附着时不多 SSE 帧

- AC-10 `tests/test_studio_reattach_resync.py::test_live_reattach_default_stays_false`
  - monkeypatch `agenticx.studio.continuation.get_runtime_value`，记录传入的 `default` 并返回它。
  - 调 `live_reattach_enabled()`。断言路径是 `runtime.live_reattach_enabled`，默认值是 `False`，返回值是 `False`。

不在本计划里用真实 `/api/chat` 打模型。默认路径「不经 hub 则不写日志」由构造保证：`use_event_hub = live_reattach_enabled()`（L4717）为假时 `event_hub is None`，不会 `publish`。

### FR-11 群助手行有自己的 id

- AC-11 `tests/test_assistant_message_identity.py::test_group_append_agent_stamps_unique_ids`
  - `GroupChatContext` 需要一个带 `chat_history` 的 session（看 `append_agent` 使用的 `_history()`，约 L90 附近的 helper）。对同一 session 调用两次 `append_agent`。
  - 断言两行 `attempt==1`、`revision==1`，两个 `message_id` 都以 `msg_` 开头且彼此不同。

### FR-12 server.py 冷启动

- AC-12 手工命令，写在第 7 节。三个 URL 最终都是 HTTP 200。若 401，从进程写入的 `~/.agenticx/serve.token` 读令牌，带请求头 `x-agx-desktop-token` 再请求一次。不要把令牌打进日志或计划。进程必须在断言后杀掉。`/api/session`、`/api/avatars`、`/api/sessions` 缺一不可。

### NFR-1 token 路径不碰磁盘

- AC-N1 `tests/test_session_event_log.py::test_thousand_tokens_add_no_bytes`
  - hub + `tmp_path` 日志。`monkeypatch` 把 `hub._log.append` 与 `os.fsync` 换成计数器。循环 `await hub.publish` 1000 次 `type="token"`，`data={"text":"x"}`。
  - 断言 `append` 调用 0 次、`fsync` 调用 0 次，`events.jsonl` 不存在或大小为 0。
  - 用调用计数而不是耗时做回归门，避免 CI 机器快慢导致误报。

### NFR-2 现有 hub 单测保持绿色

- AC-N2 跑 `tests/test_smoke_session_event_hub.py` 与 `tests/test_smoke_group_reattach_hub.py`。前者不传 `sessions_root`，第一条 seq 仍是 1。后者 `_extract_events` 仍能看到 `group_reply` 与 `done`，因为 `id:` 行被忽略、`data:` 行未改。

## 7. 测试命令

```bash
pytest tests/test_session_event_log.py tests/test_studio_reattach_resync.py tests/test_assistant_message_identity.py tests/test_smoke_session_event_hub.py tests/test_smoke_group_reattach_hub.py -q
```

冷启动（改过 `server.py` 才跑；令牌只放在 shell 变量里）：

```bash
PORT=$(python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
agx serve --host 127.0.0.1 --port "$PORT" &
echo $! > /tmp/agx-dt03-serve.pid
python - <<'PY'
import os, time, urllib.request
from pathlib import Path
port = os.environ["PORT"]
token = ""
deadline = time.time() + 30
while time.time() < deadline:
    p = Path.home() / ".agenticx" / "serve.token"
    if p.exists():
        token = p.read_text(encoding="utf-8").strip()
        break
    time.sleep(0.2)
for path in ("/api/session", "/api/avatars", "/api/sessions"):
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        headers={"x-agx-desktop-token": token} if token else {},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        assert resp.status == 200, path
print("smoke ok")
PY
kill "$(cat /tmp/agx-dt03-serve.pid)"
```

把 `PORT` export 给这段 Python，或在同一 shell 里用 `"$PORT"`。实施者把 `os.environ["PORT"]` 换成已导出的值即可。

## 8. 回滚方式

没有新的配置开关。回滚就是 revert 本计划列出的文件。已写到会话目录的 `events.jsonl` 与 `events.meta.json` 对旧进程是死文件，不会被读。`messages.json` 里多出来的 `message_id` / `attempt` / `revision` / `event_seq` 旧服务端会忽略；若必须清掉，只清这些键，不要删消息。

不要用把 `runtime.live_reattach_enabled` 设回 False 来「回滚本计划」：它的默认本来就是 False，本计划也不改它。关掉它只会停止建 hub，从而停止写新日志，已经写上的助手字段还在。

## 9. no-scope-creep 边界

不得修改：

- `desktop/**`
- `agenticx/studio/continuation.py` 里 `live_reattach_enabled` 的默认值（L49-51）
- `agenticx/runtime/coordination/bus.py`、`in_process.py`、`redis_bus.py`
- `SessionEventHub._bus_append_event` 与 `_flush_bus_tokens` 的函数体
- `agenticx/runtime/replay_ledger/**`、`agenticx/reliability/call_ledger.py`、`effect_guard.py`
- `TurnSteerQueue`、`loop_detector.py`、任何插话 HTTP
- `enterprise/**`
- `agent_messages` 的字段集合
- `GroupChatRouter` 的选人与发言逻辑；`group_context.py` 只许在 `append_agent` 的 row 上加三个键，并在文件顶加 `import uuid`
- `_runtime_event_to_sse_lines` 的数据内容
- `get_messages_page` 及其 tail 窗口
- `server.py` 里除第 5.5 节点名的行以外的任何 import 块。禁止整段替换 L1-L150 或 L111-L127

`publish` 增加关键字参数 `history` 时，默认 `None`。现有调用 `await hub.publish(event)` 与 `tests/test_ha_coordination_bus.py` 里对 hub 的用法必须保持可运行。

## 10. 实施顺序与契约差异（不要自行「修正」契约）

顺序：先 `session_event_log.py` 与 `test_session_event_log.py`，再 hub 接线并确认 `test_smoke_session_event_hub.py` 仍绿，再 runtime 盖章与 `test_assistant_message_identity.py`，最后 `server.py` 的定点插入、`test_studio_reattach_resync.py`、冷启动。

已核对、但不改 C-03 原文的差异：

1. **`tool_call` 与代码同名**，没有 `tool_start`。不要重命名事件。
2. **`done` 不是 RuntimeEvent**，是 `publish_done` 的空哨兵。日志用 `type="done"`。
3. **`message.completed` 与 `steer.*` 今天不存在。** 本计划只发射前者，且仅在 hub 路径。不发射 `steer.*`。
4. **`group_reply` 等群事件不在白名单。** 不入 `events.jsonl`。身份走 `message.completed`，正文留在 `messages.json`。若以后要把 `group_reply` 列进白名单，先改 Master Plan 第 11 节。
5. **`content_block` / `clarification_*` / `confirm_*` 不入日志。** 澄清卡与确认卡已有自己的消息行。
6. **SSE `id:` 在 hub 重放路径已经存在**（`server.py` L1151-1160）。默认关闭重附着时的 `/api/chat` 仍然没有 `id:`。本计划不给那条路径加 id，否则会在 DT-04 之前改变默认桌面流。
7. **live 循环的哨兵 `done` 今天没有 id**（L5244、L4615），与 helper 不一致。本计划让哨兵走 helper。超时兜底的那条无 seq `done` 保持原样。
8. **「缓冲不覆盖就 resync」若按字面执行，日志补不了 token 挤出的洞。** 本计划只在 `since_seq < retained_after_seq`，或重启后游标高于 `last_seq`，或日志本身补不上时 resync；日志盖得住则重放。这是实施解释，不是契约改名。
9. **一个回合里的多条可见助手气泡不能共用一个 `message_id`**，否则替换规则会吃掉工具轮前言。终稿与残句共用 `msg_<turn_id>`；前言带 `:<attempt>`；群成员各用新 id。
10. **`retained_after_seq` 存在 `events.meta.json`**，不存在事件行里。
11. **GET 的无分页路径才做「先锁再拷贝再滤未盖章行」。** 分页只多一个整数。DT-04 必须用无分页 GET 做重同步。
12. **`agent_messages` 不加这三个字段。** API 的 `id` 也不是 `message_id`。
