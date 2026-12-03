#!/usr/bin/env python3
"""Recovery capability bits and the dispatched-call decision.

Author: Damon Li
"""

from __future__ import annotations

import hashlib
import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Literal

from agenticx.reliability.call_ledger import CallLedger, CallRecord

logger = logging.getLogger(__name__)

_REGISTRY: dict[str, "ToolRecoveryCaps"] = {}
_LOCK = threading.Lock()


@dataclass(frozen=True)
class ToolRecoveryCaps:
    idempotent_start: bool = False
    lookup_by_id: bool = False
    cancellation: bool = False
    output: bool = False


@dataclass(frozen=True)
class QueryView:
    """What query_fn returns. status not_found ignores state."""

    status: Literal["found", "not_found"]
    state: Literal["completed", "failed", "running"] | None = None
    result_payload: str | None = None
    error: str | None = None


@dataclass(frozen=True)
class ResolveOutcome:
    kind: Literal["completed", "failed", "running", "unknown", "started"]
    reason: str
    result_payload: str | None = None


def execution_id_for(session_id: str, turn_id: str, tool_call_id: str) -> str:
    """exec_ + first 32 hex chars of sha256(utf-8 of the three strings joined by NUL)."""
    digest = hashlib.sha256(
        f"{session_id}\x00{turn_id}\x00{tool_call_id}".encode("utf-8")
    ).hexdigest()[:32]
    return "exec_" + digest


def register_tool_recovery_caps(tool_name: str, caps: ToolRecoveryCaps) -> None:
    name = str(tool_name or "").strip()
    if not name:
        raise ValueError("tool_name is required")
    if not isinstance(caps, ToolRecoveryCaps):
        raise TypeError("caps must be ToolRecoveryCaps")
    with _LOCK:
        _REGISTRY[name] = caps


def get_tool_recovery_caps(tool_name: str) -> ToolRecoveryCaps:
    with _LOCK:
        found = _REGISTRY.get(str(tool_name or ""))
    if found is None:
        return ToolRecoveryCaps()
    return found


def reset_tool_recovery_caps_for_tests() -> None:
    with _LOCK:
        _REGISTRY.clear()


def install_builtin_recovery_caps() -> None:
    """Keep sandbox commands unadvertised until the runtime wires their journal."""
    caps = ToolRecoveryCaps(
        idempotent_start=False,
        lookup_by_id=True,
        cancellation=True,
        output=True,
    )
    register_tool_recovery_caps("bash_bg_start", caps)


install_builtin_recovery_caps()


def resolve_dispatched_call(
    caps: ToolRecoveryCaps,
    record: CallRecord,
    query_fn: Callable[[CallRecord], QueryView],
    start_fn: Callable[[CallRecord], None],
) -> ResolveOutcome:
    if record.state == "completed":
        return ResolveOutcome(
            kind="completed", reason="terminal", result_payload=record.result_payload
        )
    if record.state == "failed":
        return ResolveOutcome(kind="failed", reason=record.error or "terminal")
    if not caps.lookup_by_id:
        return ResolveOutcome(kind="unknown", reason="not_queryable")
    try:
        view = query_fn(record)
    except Exception as exc:
        return ResolveOutcome(kind="unknown", reason=f"query_error:{type(exc).__name__}")
    if not isinstance(view, QueryView):
        return ResolveOutcome(kind="unknown", reason="query_invalid")
    if view.status == "found":
        if view.state == "completed":
            return ResolveOutcome(
                kind="completed", reason="query", result_payload=view.result_payload
            )
        if view.state == "failed":
            return ResolveOutcome(kind="failed", reason=view.error or "query")
        if view.state == "running":
            return ResolveOutcome(kind="running", reason="query")
        return ResolveOutcome(kind="unknown", reason="query_invalid")
    if view.status == "not_found":
        if not caps.idempotent_start:
            return ResolveOutcome(kind="unknown", reason="not_found")
        try:
            start_fn(record)
        except Exception as exc:
            return ResolveOutcome(kind="unknown", reason=f"start_error:{type(exc).__name__}")
        return ResolveOutcome(kind="started", reason="restarted")
    return ResolveOutcome(kind="unknown", reason="query_invalid")


def recover_dispatched_on_resume(
    *,
    session_id: str,
    turn_id: str,
    pending_tool_calls: list[dict[str, Any]],
    ledger_root: str | Path | None = None,
    query_fn: Callable[[CallRecord], QueryView] | None = None,
    confirmed_results: dict[str, str] | None = None,
) -> int:
    ledger = CallLedger(session_id, root=ledger_root)
    written = 0
    try:
        for item in pending_tool_calls:
            if not isinstance(item, dict):
                continue
            tool_call_id = str(item.get("id") or "").strip()
            if not tool_call_id:
                continue
            try:
                execution_id = execution_id_for(session_id, turn_id, tool_call_id)
                record = ledger.find_for_tool_call(
                    execution_id=execution_id, tool_call_id=tool_call_id
                )
                if record is None or (record.execution_id and record.execution_id != execution_id):
                    continue
                if record.state == "completed" and record.execution_id == execution_id and record.tool_name == "bash_bg_start":
                    if confirmed_results is not None and record.result_payload:
                        confirmed_results[tool_call_id] = record.result_payload
                    continue
                if record.state != "dispatched":
                    continue
                caps = get_tool_recovery_caps(record.tool_name)

                def _query(_record: CallRecord) -> QueryView:
                    if query_fn is not None:
                        return query_fn(_record)
                    raise RuntimeError("recovery query is not wired")

                def _start(_record: CallRecord) -> None:
                    raise RuntimeError("recovery start is not wired")

                outcome = resolve_dispatched_call(caps, record, _query, _start)
                if outcome.kind == "completed" and outcome.result_payload:
                    ledger.record_result(record.call_id, outcome.result_payload)
                    if confirmed_results is not None:
                        confirmed_results[tool_call_id] = outcome.result_payload
                    written += 1
                elif outcome.kind == "failed":
                    ledger.record_failure(record.call_id, outcome.reason)
                    written += 1
                elif outcome.kind != "running" and ledger.record_unknown(record.call_id, outcome.reason):
                    written += 1
            except Exception:
                logger.warning(
                    "resume recovery skipped tool_call_id=%s", tool_call_id, exc_info=True
                )
                continue
    finally:
        ledger.close()
    return written
