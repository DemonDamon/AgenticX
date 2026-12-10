#!/usr/bin/env python3
"""Async tool task truth store (sub-plan 2026-12-10-async-tools-w1-foundation).

Implements master-plan contracts C-01/C-02/C-03: task records keyed by
call_id, state-machine validation, and JSON persistence independent of the
session transcript. Config resolution follows the studio
_resolve_max_tool_rounds convention (ConfigManager merges global/project
YAML; errors fall back to defaults).

Author: Damon Li
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import threading
from datetime import datetime, timedelta, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

from agenticx.cli.config_manager import ConfigManager

_log = logging.getLogger(__name__)


class AsyncTaskStatus(str, Enum):
    PENDING = "pending"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"
    TIMED_OUT = "timed_out"


_TERMINAL = frozenset(
    {AsyncTaskStatus.SUCCEEDED, AsyncTaskStatus.FAILED, AsyncTaskStatus.CANCELLED, AsyncTaskStatus.TIMED_OUT}
)

LEGAL_TRANSITIONS: Dict[AsyncTaskStatus, frozenset] = {
    AsyncTaskStatus.PENDING: frozenset({AsyncTaskStatus.RUNNING, AsyncTaskStatus.CANCELLED}),
    AsyncTaskStatus.RUNNING: frozenset(
        {AsyncTaskStatus.SUCCEEDED, AsyncTaskStatus.FAILED, AsyncTaskStatus.CANCELLED, AsyncTaskStatus.TIMED_OUT}
    ),
    AsyncTaskStatus.SUCCEEDED: frozenset(),
    AsyncTaskStatus.FAILED: frozenset(),
    AsyncTaskStatus.CANCELLED: frozenset(),
    AsyncTaskStatus.TIMED_OUT: frozenset(),
}


class AsyncTaskTransitionError(Exception):
    """Illegal state transition (contract C-03); code is fixed."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.code = "async_call_invalid_transition"


class AsyncTaskNotFoundError(Exception):
    def __init__(self, call_id: str) -> None:
        super().__init__(f"async task not found: {call_id}")
        self.code = "async_call_not_found"
        self.call_id = call_id


class AsyncTaskExistsError(Exception):
    """Duplicate create for an existing call_id (C-02 primary key)."""

    def __init__(self, call_id: str) -> None:
        super().__init__(f"async task already exists: {call_id}")
        self.code = "async_call_exists"
        self.call_id = call_id


#: Fields a transition may legitimately overwrite (identity fields are frozen).
_TRANSITION_WRITABLE_FIELDS = frozenset(
    {"result_snapshot", "error_code", "error_message", "progress_percent", "progress_message"}
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _merged_config() -> Dict[str, Any]:
    try:
        global_data = ConfigManager._load_yaml(Path(ConfigManager.GLOBAL_CONFIG_PATH))
        project_data = ConfigManager._load_yaml(Path(ConfigManager.PROJECT_CONFIG_PATH))
        return ConfigManager._deep_merge(global_data, project_data)
    except Exception:
        _log.warning("async_tools config unreadable; falling back to defaults", exc_info=True)
        return {}


def _resolve_async_tools_enabled() -> bool:
    """Global switch async_tools.enabled; default False (C-01)."""
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.enabled")
    except Exception:
        value = None
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"true", "1", "yes"} if value is not None else False


def _coerce_timeout_seconds(value: Any) -> Optional[int]:
    """Coerce a configured timeout to int seconds; None when unusable.

    Booleans are rejected explicitly (int(True) == 1 would silently turn a
    stray ``true`` into a one-second timeout).
    """
    if isinstance(value, bool) or value is None:
        return None
    try:
        seconds = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return seconds if seconds > 0 else None


def _resolve_async_tools_default_timeout() -> int:
    """Global default timeout in seconds; default 600."""
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.default_timeout_seconds")
    except Exception:
        value = None
    return _coerce_timeout_seconds(value) or 600


# ---------------------------------------------------------------------------
# Session event sinks (review high-1 fix)
#
# The per-call event queue in the main loop is discarded once the
# placeholder returns, so completed/failed events emitted from the
# background task never reach SSE through it. SessionManager registers a
# sink per session (backed by SessionEventHub.publish) and the dispatch
# layer emits through this registry instead; unregistered sessions are a
# safe no-op.
# ---------------------------------------------------------------------------

_EVENT_SINKS: Dict[str, Callable[[Dict[str, Any]], Awaitable[None]]] = {}


def register_async_event_sink(
    session_id: str, sink: Callable[[Dict[str, Any]], Awaitable[None]]
) -> None:
    if session_id:
        _EVENT_SINKS[session_id] = sink


def unregister_async_event_sink(session_id: str) -> None:
    _EVENT_SINKS.pop(session_id, None)


async def emit_async_task_event(session_id: str, payload: Dict[str, Any]) -> None:
    sink = _EVENT_SINKS.get(session_id)
    if sink is None:
        return
    try:
        await sink(payload)
    except Exception:
        _log.debug("async task event sink delivery failed", exc_info=True)


_TOOL_TIMEOUT_OVERRIDES: Dict[str, int] = {}


def register_tool_timeout(tool_name: str, seconds: Any) -> None:
    """Register a per-tool timeout override; <= 0 clears the override."""
    try:
        value = int(seconds)
    except (TypeError, ValueError):
        return
    if value > 0:
        _TOOL_TIMEOUT_OVERRIDES[tool_name] = value
    else:
        _TOOL_TIMEOUT_OVERRIDES.pop(tool_name, None)


def _resolve_async_tools_timeout(tool_name: str) -> int:
    """Per-tool override wins; otherwise the global default (C-01)."""
    override = _TOOL_TIMEOUT_OVERRIDES.get(tool_name)
    if override and override > 0:
        return override
    return _resolve_async_tools_default_timeout()


class AsyncTaskStore:
    """Per-session JSON task store. Files live at <base_dir>/<session_id>.json.

    The lock guards one instance in one process: share a single instance per
    base_dir (the dispatch layer's _get_async_task_store does); multiple
    instances over the same directory are not mutually exclusive.
    """

    def __init__(self, base_dir: Optional[str] = None) -> None:
        self._base_dir = base_dir or os.path.join(os.path.expanduser("~"), ".agenticx", "async_tasks")
        self._lock = threading.Lock()

    # ---------- internal io ----------

    def _session_path(self, session_id: str) -> str:
        # Path(...).name strips any directory components so a crafted
        # session_id cannot escape the base directory.
        safe = Path(str(session_id)).name or str(session_id)
        return os.path.join(self._base_dir, f"{safe}.json")

    def _load_session(self, session_id: str) -> Dict[str, Dict[str, Any]]:
        path = self._session_path(session_id)
        if not os.path.exists(path):
            return {}
        try:
            with open(path, encoding="utf-8") as fh:
                data = json.load(fh)
            return data if isinstance(data, dict) else {}
        except json.JSONDecodeError:
            # Never silently treat corruption as empty: move the bytes
            # aside for forensics (move also stops repeat scan cost and
            # lets later writes start from a clean file).
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
            backup = f"{path}.corrupt-{stamp}"
            try:
                shutil.move(path, backup)
                _log.warning("async task store corrupt; quarantined to %s", backup)
            except OSError:
                _log.warning("async task store corrupt; quarantine failed", exc_info=True)
            return {}
        except OSError:
            return {}

    def _save_session(self, session_id: str, records: Dict[str, Dict[str, Any]]) -> None:
        # Atomic write: a crash mid-write must not truncate the only copy.
        os.makedirs(self._base_dir, exist_ok=True)
        target = self._session_path(session_id)
        tmp_path = f"{target}.tmp-{os.getpid()}"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(records, fh, ensure_ascii=False, indent=1)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)

    def _append_audit(
        self, from_status: Optional[str], rec: Dict[str, Any], trigger: str, *, to_status: Optional[str] = None
    ) -> None:
        os.makedirs(self._base_dir, exist_ok=True)
        row = {
            "call_id": rec.get("call_id"),
            "session_id": rec.get("session_id"),
            "from_status": from_status,
            "to_status": to_status if to_status is not None else rec.get("status"),
            "version": rec.get("version"),
            "trigger": trigger,
            "timestamp": _now_iso(),
        }
        try:
            with open(os.path.join(self._base_dir, "audit.jsonl"), "a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
        except OSError:
            # Audit failure must never mask the transition outcome itself.
            _log.warning("async task audit write failed", exc_info=True)

    def _find(self, call_id: str) -> tuple[str, Dict[str, Any]]:
        # W1 scans session files to locate the record (record set is small;
        # W3 governance adds an index if needed).
        try:
            names = sorted(os.listdir(self._base_dir))
        except OSError:
            names = []
        for name in names:
            if not name.endswith(".json"):
                continue
            session_id = name[: -len(".json")]
            records = self._load_session(session_id)
            if call_id in records:
                return session_id, records
        raise AsyncTaskNotFoundError(call_id)

    # ---------- public API ----------

    def create(
        self,
        *,
        call_id: str,
        session_id: str,
        tool_name: str,
        tool_args_snapshot: Optional[Dict[str, Any]] = None,
        timeout_seconds: Optional[int] = None,
        caller_context: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        if not str(call_id or "").strip() or not str(session_id or "").strip() or not str(tool_name or "").strip():
            raise ValueError("call_id, session_id and tool_name must be non-empty")
        coerced_timeout = _coerce_timeout_seconds(timeout_seconds)
        if coerced_timeout is None:
            coerced_timeout = _resolve_async_tools_timeout(tool_name)
        timeout_seconds = coerced_timeout
        created_at = datetime.now(timezone.utc)
        rec: Dict[str, Any] = {
            "call_id": call_id,
            "session_id": session_id,
            "tool_name": tool_name,
            "tool_args_snapshot": tool_args_snapshot or {},
            "status": AsyncTaskStatus.PENDING.value,
            "progress_percent": None,
            "progress_message": None,
            "result_snapshot": None,
            "error_code": None,
            "error_message": None,
            "created_at": created_at.isoformat(),
            "updated_at": created_at.isoformat(),
            "started_at": None,
            "finished_at": None,
            "deadline_at": (created_at + timedelta(seconds=int(timeout_seconds))).isoformat(),
            "caller_context": caller_context,
            "version": 1,
            "callback_ref": None,
        }
        with self._lock:
            records = self._load_session(session_id)
            if call_id in records:
                raise AsyncTaskExistsError(call_id)
            records[call_id] = rec
            self._save_session(session_id, records)
        return dict(rec)

    def get(self, call_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            try:
                _, records = self._find(call_id)
            except AsyncTaskNotFoundError:
                return None
            return dict(records[call_id])

    def list_active(self, session_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            records = self._load_session(session_id)
        terminal_values = {s.value for s in _TERMINAL}
        return [dict(rec) for rec in records.values() if rec.get("status") not in terminal_values]

    def transition(
        self,
        call_id: str,
        to_status: Any,
        *,
        trigger: str = "dispatch",
        **fields: Any,
    ) -> Dict[str, Any]:
        target = to_status if isinstance(to_status, AsyncTaskStatus) else AsyncTaskStatus(str(to_status))
        with self._lock:
            session_id, records = self._find(call_id)
            rec = records[call_id]
            current = AsyncTaskStatus(str(rec.get("status")))
            if target not in LEGAL_TRANSITIONS.get(current, frozenset()):
                # C-03: rejected transitions are audited before raising.
                self._append_audit(current.value, rec, trigger, to_status=target.value)
                raise AsyncTaskTransitionError(
                    f"illegal async task transition {current.value} -> {target.value} for {call_id}"
                )
            unknown_fields = set(fields) - _TRANSITION_WRITABLE_FIELDS
            if unknown_fields:
                raise TypeError(f"transition fields not writable: {sorted(unknown_fields)}")
            for key, value in fields.items():
                rec[key] = value
            rec["status"] = target.value
            rec["version"] = int(rec.get("version") or 1) + 1
            rec["updated_at"] = _now_iso()
            if target is AsyncTaskStatus.RUNNING and not rec.get("started_at"):
                rec["started_at"] = rec["updated_at"]
            if target in _TERMINAL:
                rec["finished_at"] = rec["updated_at"]
            records[call_id] = rec
            self._save_session(session_id, records)
            self._append_audit(current.value, rec, trigger)
            return dict(rec)

    def save_result(
        self,
        call_id: str,
        result_snapshot: Any,
        *,
        trigger: str = "dispatch",
    ) -> Dict[str, Any]:
        return self.transition(
            call_id, AsyncTaskStatus.SUCCEEDED, trigger=trigger, result_snapshot=result_snapshot
        )
