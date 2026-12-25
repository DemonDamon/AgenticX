#!/usr/bin/env python3
"""Per-session SSE event hub: pub-sub + ring-buffer replay for live reattach.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import deque
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from agenticx.studio.session_event_log import EventLogRecord, SessionEventLog, is_committed_event_type

if TYPE_CHECKING:
    from agenticx.runtime.events import RuntimeEvent

_log = logging.getLogger(__name__)

DEFAULT_BUFFER_MAXLEN = 400
DEFAULT_SUBSCRIBER_QUEUE_MAXSIZE = 256
MAX_SUBSCRIBERS = 8


@dataclass(frozen=True)
class BufferedEvent:
    """One sequenced runtime event, or ``event=None`` when the run loop finished."""

    seq: int
    event: RuntimeEvent | None


class SessionEventHub:
    """In-memory pub-sub hub for a single chat session's runtime SSE events.

    When a coordination bus is attached (HA mode), every published event is
    also appended to the bus replay log so a client reconnecting to another
    replica can catch up. Token events are aggregated (flush every 50 tokens,
    250ms, on any non-token event, or at run end) to keep the log bounded.
    """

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
        self.session_id = session_id
        self.history_baseline = 0
        if event_log is not None:
            self._log = event_log
        elif sessions_root is not None:
            self._log = SessionEventLog(session_id, root=sessions_root)
        else:
            self._log = None
        self._buffer_maxlen = max(16, int(buffer_maxlen))
        self._subscriber_queue_maxsize = max(8, int(subscriber_queue_maxsize))
        self._seq = int(self._log.last_seq) if self._log is not None else 0
        self._buffer: deque[BufferedEvent] = deque(maxlen=self._buffer_maxlen)
        self._subscribers: dict[int, asyncio.Queue[BufferedEvent]] = {}
        self._next_sub_id = 0
        self._lock = asyncio.Lock()
        self._closed = False
        self._runtime_done = False
        self._producer_attached = False
        self._bus = coordination_bus
        self._bus_pending_tokens: list[str] = []
        self._bus_pending_agent_id = "meta"
        self._bus_pending_first_ts = 0.0
        self._active_group_members: dict[str, dict[str, Any]] = {}

    @property
    def current_seq(self) -> int:
        return self._seq

    @property
    def is_runtime_done(self) -> bool:
        return self._runtime_done

    @property
    def has_producer(self) -> bool:
        """True once a chat producer has owned this hub.

        Hubs minted by the async-event sink (``ensure_event_hub`` after
        the originating turn already published done) never get a
        producer: no runtime will ever publish done on them, so the
        interrupted-runtime wait must not block on them -- doing so
        wedges the session with permanent HTTP 409s after any tool
        that finishes after its turn ended.
        """
        return self._producer_attached

    def mark_producer_attached(self) -> None:
        self._producer_attached = True

    @property
    def is_closed(self) -> bool:
        return self._closed

    @property
    def is_active(self) -> bool:
        return not self._closed and not self._runtime_done

    def _update_group_member_snapshot_locked(self, event: RuntimeEvent) -> None:
        """Update the active group-member snapshot for one runtime event.

        Must be called with ``self._lock`` held. Tracks the latest
        still-running member state so a reattach client can recover
        progress frames that fell out of the ring buffer.
        """
        etype = str(event.type or "").strip()
        data = dict(event.data or {})
        agent_id = str(data.get("agent_id") or getattr(event, "agent_id", "") or "").strip()
        if not agent_id:
            return
        if etype in {"group_typing", "group_progress", "group_blocked", "group_clarification"}:
            if etype == "group_progress" and data.get("tool_phase") == "stopped":
                self._active_group_members.pop(agent_id, None)
            else:
                self._active_group_members[agent_id] = {
                    "event_type": etype,
                    "data": {**data, "agent_id": agent_id},
                }
        elif etype in {"group_reply", "group_skipped"}:
            self._active_group_members.pop(agent_id, None)

    def active_group_member_snapshots(self) -> list[dict[str, Any]]:
        """Return copies of the latest snapshot for each still-active member."""
        return [
            {"event_type": v["event_type"], "data": dict(v["data"])}
            for v in self._active_group_members.values()
        ]

    async def publish(self, event: RuntimeEvent) -> int:
        """Publish a runtime event; returns the assigned monotonic seq."""
        record = None
        async with self._lock:
            if self._closed or self._runtime_done:
                return self._seq
            self._seq += 1
            seq = self._seq
            buffered = BufferedEvent(seq=seq, event=event)
            self._buffer.append(buffered)
            self._update_group_member_snapshot_locked(event)
            self._fanout_locked(buffered)
            record = None
            if self._log is not None and is_committed_event_type(str(event.type)):
                record = EventLogRecord(
                    seq=seq,
                    type=str(event.type),
                    data=dict(event.data or {}),
                    ts=time.time(),
                )
        if record is not None and self._log is not None:
            self._log.append_now(record)
        await self._bus_append_event(event)
        return seq

    async def publish_done(self, *, persist: bool = True) -> int:
        """Signal that the runtime producer finished (sentinel for subscribers).

        The done flag is set (under lock, no awaits in between) BEFORE
        the bus flush: callers invoke this from a producer ``finally``
        that may itself be cancelled, and a flush hang must never veto
        the terminal marker — a hub stuck at not-done deadlocks the next
        turn's interrupted-runtime wait.
        """
        seq = self._seq
        async with self._lock:
            if self._closed or self._runtime_done:
                return seq
            self._runtime_done = True
            self._producer_attached = True
            self._active_group_members.clear()
            self._seq += 1
            seq = self._seq
            buffered = BufferedEvent(seq=seq, event=None)
            self._buffer.append(buffered)
            self._fanout_locked(buffered)
        if persist:
            await self._flush_bus_tokens()
            if self._log is not None:
                self._log.append_now(EventLogRecord(seq=seq, type="done", data={}, ts=time.time()))
        return seq

    # ── Coordination bus replay log (HA) ──

    async def _bus_append_event(self, event: RuntimeEvent) -> None:
        bus = self._bus
        if bus is None:
            return
        try:
            event_type = str(getattr(event, "type", ""))
            data = getattr(event, "data", None)
            agent_id = str(getattr(event, "agent_id", "meta") or "meta")
            if event_type == "token":
                text = str((data or {}).get("text", ""))
                if not self._bus_pending_tokens:
                    self._bus_pending_first_ts = time.monotonic()
                    self._bus_pending_agent_id = agent_id
                self._bus_pending_tokens.append(text)
                if (
                    len(self._bus_pending_tokens) >= 50
                    or (time.monotonic() - self._bus_pending_first_ts) >= 0.25
                ):
                    await self._flush_bus_tokens()
                return
            await self._flush_bus_tokens()
            await bus.event_append(
                self.session_id,
                {"type": event_type, "data": data, "agent_id": agent_id},
            )
        except Exception:
            _log.debug("bus event append failed session=%s", self.session_id, exc_info=True)

    async def _flush_bus_tokens(self) -> None:
        bus = self._bus
        if bus is None or not self._bus_pending_tokens:
            return
        text = "".join(self._bus_pending_tokens)
        agent_id = self._bus_pending_agent_id
        self._bus_pending_tokens = []
        try:
            await bus.event_append(
                self.session_id,
                {"type": "token", "data": {"text": text}, "agent_id": agent_id},
            )
        except Exception:
            _log.debug("bus token flush failed session=%s", self.session_id, exc_info=True)

    def _fanout_locked(self, buffered: BufferedEvent) -> None:
        dead: list[int] = []
        for sub_id, q in self._subscribers.items():
            try:
                q.put_nowait(buffered)
            except asyncio.QueueFull:
                _log.warning(
                    "[event_hub] dropping slow subscriber sub=%s session=%s",
                    sub_id,
                    self.session_id,
                )
                dead.append(sub_id)
        for sub_id in dead:
            self._subscribers.pop(sub_id, None)

    def subscribe(self) -> tuple[int, asyncio.Queue[BufferedEvent], int]:
        """Subscribe to live events. Returns (subscriber_id, queue, current_seq)."""
        if self._closed:
            raise RuntimeError("event hub is closed")
        if len(self._subscribers) >= MAX_SUBSCRIBERS:
            raise RuntimeError("too many subscribers for session event hub")
        sub_id = self._next_sub_id
        self._next_sub_id += 1
        q: asyncio.Queue[BufferedEvent] = asyncio.Queue(maxsize=self._subscriber_queue_maxsize)
        self._subscribers[sub_id] = q
        return sub_id, q, self._seq

    def unsubscribe(self, sub_id: int) -> None:
        self._subscribers.pop(sub_id, None)

    def replay_since(self, since_seq: int) -> list[BufferedEvent]:
        """Return buffered events with seq strictly greater than *since_seq*."""
        try:
            since = int(since_seq)
        except (TypeError, ValueError):
            since = 0
        return [b for b in self._buffer if b.seq > since]

    def oldest_buffered_seq(self) -> int | None:
        if not self._buffer:
            return None
        return self._buffer[0].seq

    def close(self) -> None:
        self._closed = True
        self._active_group_members.clear()
        self._subscribers.clear()
        self._buffer.clear()
