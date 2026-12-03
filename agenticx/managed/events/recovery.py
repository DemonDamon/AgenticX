#!/usr/bin/env python3
"""Determine which recorded tool executions block automatic recovery.

Author: Damon Li
"""

from __future__ import annotations

from collections.abc import Iterable

from agenticx.managed.events.store import StoredEvent

_RESULT_KEYS = {
    "agent.tool_result": ("agent.tool_use", "tool_use_id"),
    "agent.mcp_tool_result": ("agent.mcp_tool_use", "mcp_tool_use_id"),
    "user.custom_tool_result": ("agent.custom_tool_use", "custom_tool_use_id"),
}
_USE_TYPES = frozenset(use for use, _ in _RESULT_KEYS.values())
TOOL_RECOVERY_EVENT_TYPES = sorted(_USE_TYPES | _RESULT_KEYS.keys())
REPLAY_BOUNDARY_EVENT_TYPES = [
    "user.message", "user.interrupt", "session.status_idle", "agent.message",
    "session.task_created", *TOOL_RECOVERY_EVENT_TYPES,
]


def unresolved_tool_event_ids(rows: Iterable[StoredEvent]) -> list[str]:
    pending: dict[tuple[str, str], None] = {}
    for row in rows:
        if row.type in _USE_TYPES:
            pending[(row.type, row.id)] = None
        elif row.type in _RESULT_KEYS:
            use_type, key = _RESULT_KEYS[row.type]
            use_id = row.payload.get(key)
            if isinstance(use_id, str):
                pending.pop((use_type, use_id), None)
    return [event_id for _, event_id in pending]


def safe_replay_cursor(rows: Iterable[StoredEvent]) -> int | None:
    """Return the cursor before an unfinished prompt with no dispatched tools."""
    cursor: int | None = None
    unsafe = False
    for row in rows:
        if row.type == "session.status_idle":
            cursor = None
            stop = row.payload.get("stop_reason")
            unsafe = isinstance(stop, dict) and stop.get("type") == "requires_action"
        elif row.type == "user.message":
            if cursor is None:
                cursor = row.seq - 1
            else:
                unsafe = True
        elif row.type in _USE_TYPES or row.type in {
            "session.task_created", "user.interrupt", "agent.message",
        }:
            unsafe = True
    return None if unsafe else cursor
