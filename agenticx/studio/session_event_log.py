#!/usr/bin/env python3
"""Append-only committed-event log for one chat session.

Author: Damon Li
"""

from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agenticx.studio.path_guard import safe_join_under

_log = logging.getLogger(__name__)

MAX_EVENTS = 2000
MAX_BYTES = 8 * 1024 * 1024
COMMITTED_EXACT = frozenset(
    {"tool_call", "tool_result", "final", "error", "done", "message.completed"}
)


def _safe_session_id(value: str) -> str:
    text = str(value or "").strip()
    if not text or text in {".", ".."} or "/" in text or "\\" in text or ".." in text:
        raise ValueError(f"invalid session_id: {value!r}")
    return text


def plan_reattach(
    *,
    since_seq: int,
    retained_after_seq: int,
    last_seq: int,
    log_exists: bool,
    hub_oldest: int | None,
) -> str:
    """Return resync, fill, log, or hub for one reattach cursor."""
    since = max(0, int(since_seq or 0))
    retained = max(0, int(retained_after_seq or 0))
    last = max(0, int(last_seq or 0))
    if since > 0 and since < retained:
        return "resync"
    hub_gap = hub_oldest is not None and since > 0 and since < int(hub_oldest) - 1
    log_covers = bool(log_exists) and retained <= since and last >= since
    if hub_gap:
        return "fill" if log_covers else "resync"
    if hub_oldest is None and since > last:
        return "resync"
    if hub_oldest is None and log_exists and last > since:
        return "log"
    return "hub"


def is_committed_event_type(event_type: str) -> bool:
    """Return True when this event is part of the durable session log."""
    name = str(event_type or "")
    if name in COMMITTED_EXACT:
        return True
    return name.startswith("steer.") or name.startswith("subagent_") or name.startswith("async_tool.")


@dataclass(frozen=True)
class EventLogRecord:
    seq: int
    type: str
    data: dict[str, Any]
    ts: float
    v: int = 1


class SessionEventLog:
    """JSONL of committed events plus events.meta.json for retained_after_seq."""

    def __init__(self, session_id: str, *, root: str | Path | None = None) -> None:
        self.session_id = str(session_id or "")
        self.root = Path(root) if root is not None else Path.home() / ".agenticx" / "sessions"
        self.path: Path | None = None
        self.meta_path: Path | None = None
        self.last_seq = 0
        self.retained_after_seq = 0
        self.max_events = MAX_EVENTS
        self.max_bytes = MAX_BYTES
        self._disabled = False
        try:
            sid = _safe_session_id(self.session_id)
        except ValueError:
            self._disabled = True
            return
        try:
            directory = safe_join_under(self.root, sid)
        except ValueError:
            self._disabled = True
            return
        self.path = directory / "events.jsonl"
        self.meta_path = directory / "events.meta.json"
        self.retained_after_seq = self._read_meta()
        self.last_seq = self._read_last_seq()

    def append_now(self, record: EventLogRecord) -> None:
        if self._disabled or self.path is None or not is_committed_event_type(record.type):
            return
        if record.seq <= self.last_seq:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(
            {
                "v": 1,
                "seq": record.seq,
                "type": record.type,
                "data": dict(record.data or {}),
                "ts": record.ts,
            },
            ensure_ascii=False,
        )
        with self.path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")
            handle.flush()
            if record.type in {"final", "done"}:
                os.fsync(handle.fileno())
        self.last_seq = record.seq
        self.trim_now()

    def read_after(self, since_seq: int) -> list[EventLogRecord]:
        if self.path is None or not self.path.exists():
            return []
        rows: list[EventLogRecord] = []
        for line in self.path.read_text(encoding="utf-8").split("\n"):
            if not line.strip():
                continue
            try:
                data = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(data, dict) or int(data.get("v", 1) or 1) != 1:
                continue
            seq = data.get("seq")
            if not isinstance(seq, int) or seq <= int(since_seq):
                continue
            rows.append(
                EventLogRecord(
                    seq=seq,
                    type=str(data.get("type") or ""),
                    data=dict(data.get("data") or {}),
                    ts=float(data.get("ts") or 0.0),
                )
            )
        return rows

    def trim_now(self) -> None:
        if self.path is None or not self.path.exists():
            return
        raw = self.path.read_text(encoding="utf-8")
        # JSONL records are LF-delimited; Unicode separators inside JSON are payload.
        lines = [line for line in raw.split("\n") if line.strip()]
        encoded = raw.encode("utf-8")
        if len(lines) <= self.max_events and len(encoded) <= self.max_bytes:
            return
        kept = lines
        while kept and (len(kept) > self.max_events or len(("\n".join(kept) + "\n").encode()) > self.max_bytes):
            dropped = kept.pop(0)
            try:
                seq = int(json.loads(dropped).get("seq") or 0)
            except (json.JSONDecodeError, TypeError, ValueError):
                seq = 0
            self.retained_after_seq = max(self.retained_after_seq, seq)
        text = ("\n".join(kept) + "\n") if kept else ""
        self.path.write_text(text, encoding="utf-8")
        if self.meta_path is not None:
            self.meta_path.write_text(
                json.dumps({"v": 1, "retained_after_seq": self.retained_after_seq}),
                encoding="utf-8",
            )

    def _read_meta(self) -> int:
        if self.meta_path is None or not self.meta_path.exists():
            return 0
        try:
            data = json.loads(self.meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return 0
        return int(data.get("retained_after_seq") or 0) if isinstance(data, dict) else 0

    def _read_last_seq(self) -> int:
        if self.path is None or not self.path.exists():
            return 0
        last = 0
        for line in self.path.read_text(encoding="utf-8").split("\n"):
            try:
                seq = int(json.loads(line).get("seq") or 0)
            except (json.JSONDecodeError, TypeError, ValueError):
                continue
            last = max(last, seq)
        return last
