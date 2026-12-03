#!/usr/bin/env python3
"""Full-history snapshot filtering and the committed seq watermark.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any

from agenticx.studio.session_event_log import SessionEventLog


def _message_id(row: dict[str, Any]) -> str:
    meta = row.get("metadata")
    if isinstance(meta, dict) and meta.get("message_id"):
        return str(meta.get("message_id"))
    if row.get("message_id"):
        return str(row.get("message_id"))
    return ""


def _event_seq(row: dict[str, Any]) -> object:
    meta = row.get("metadata")
    if isinstance(meta, dict) and "event_seq" in meta:
        return meta.get("event_seq")
    return row.get("event_seq")


def visible_snapshot_messages(
    messages: list[dict[str, Any]],
    *,
    history_baseline: int,
    runtime_open: bool,
) -> list[dict[str, Any]]:
    """Hide in-flight assistant rows that have an id but no committed seq."""
    if not runtime_open:
        return list(messages)
    baseline = max(0, int(history_baseline))
    visible: list[dict[str, Any]] = []
    for index, row in enumerate(messages):
        if not isinstance(row, dict):
            visible.append(row)
            continue
        if (
            index >= baseline
            and str(row.get("role") or "") == "assistant"
            and _message_id(row)
            and _event_seq(row) in (None, "")
        ):
            continue
        visible.append(row)
    return visible


def snapshot_seq_for(session_id: str, sessions_root: str) -> int:
    log = SessionEventLog(session_id, root=sessions_root)
    return int(log.last_seq or 0)
