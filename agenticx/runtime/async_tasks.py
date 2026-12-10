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
import os
import threading
from datetime import datetime, timedelta, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Dict, List, Optional

from agenticx.cli.config_manager import ConfigManager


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


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _merged_config() -> Dict[str, Any]:
    try:
        global_data = ConfigManager._load_yaml(Path(ConfigManager.GLOBAL_CONFIG_PATH))
        project_data = ConfigManager._load_yaml(Path(ConfigManager.PROJECT_CONFIG_PATH))
        return ConfigManager._deep_merge(global_data, project_data)
    except Exception:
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


def _resolve_async_tools_default_timeout() -> int:
    """Global default timeout in seconds; default 600."""
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.default_timeout_seconds")
    except Exception:
        value = None
    try:
        seconds = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 600
    return seconds if seconds > 0 else 600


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
    """Per-session JSON task store. Files live at <base_dir>/<session_id>.json."""

    def __init__(self, base_dir: Optional[str] = None) -> None:
        self._base_dir = base_dir or os.path.join(os.path.expanduser("~"), ".agenticx", "async_tasks")
        self._lock = threading.Lock()

    # ---------- internal io ----------

    def _session_path(self, session_id: str) -> str:
        return os.path.join(self._base_dir, f"{session_id}.json")

    def _load_session(self, session_id: str) -> Dict[str, Dict[str, Any]]:
        path = self._session_path(session_id)
        if not os.path.exists(path):
            return {}
        try:
            with open(path, encoding="utf-8") as fh:
                data = json.load(fh)
            return data if isinstance(data, dict) else {}
        except (OSError, json.JSONDecodeError):
            return {}

    def _save_session(self, session_id: str, records: Dict[str, Dict[str, Any]]) -> None:
        os.makedirs(self._base_dir, exist_ok=True)
        with open(self._session_path(session_id), "w", encoding="utf-8") as fh:
            json.dump(records, fh, ensure_ascii=False, indent=1)

    def _append_audit(self, from_status: Optional[str], rec: Dict[str, Any], trigger: str) -> None:
        os.makedirs(self._base_dir, exist_ok=True)
        row = {
            "call_id": rec.get("call_id"),
            "session_id": rec.get("session_id"),
            "from_status": from_status,
            "to_status": rec.get("status"),
            "version": rec.get("version"),
            "trigger": trigger,
            "timestamp": _now_iso(),
        }
        with open(os.path.join(self._base_dir, "audit.jsonl"), "a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")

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
        if timeout_seconds is None or timeout_seconds <= 0:
            timeout_seconds = _resolve_async_tools_timeout(tool_name)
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
            records[call_id] = rec
            self._save_session(session_id, records)
        return dict(rec)

    def get(self, call_id: str) -> Optional[Dict[str, Any]]:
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
                raise AsyncTaskTransitionError(
                    f"illegal async task transition {current.value} -> {target.value} for {call_id}"
                )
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
