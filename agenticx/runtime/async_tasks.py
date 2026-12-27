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
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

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


class AsyncTaskSessionMismatchError(Exception):
    """submit_result session_id does not match the record (C-05 step 2)."""

    def __init__(self, call_id: str) -> None:
        super().__init__(f"async task session mismatch: {call_id}")
        self.code = "async_call_session_mismatch"
        self.call_id = call_id


class AsyncTaskConflictError(Exception):
    """Conflicting terminal submission for an already-final task (C-05)."""

    def __init__(self, call_id: str) -> None:
        super().__init__(f"async task submission conflict: {call_id}")
        self.code = "async_call_conflict"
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


def _resolve_async_native_models() -> List[str]:
    """Model names that speak the native async protocol (C-04); default none."""
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.native_models")
    except Exception:
        value = None
    if isinstance(value, (list, tuple)):
        return [str(item) for item in value if str(item).strip()]
    return []


def _pid_is_self(pid: Any) -> bool:
    try:
        return int(pid) == os.getpid()  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return False


def _pid_alive(pid: Any) -> bool:
    """Best-effort liveness probe; uncertainty counts as alive.

    Unparseable or out-of-range values are treated as alive so a corrupt
    record is never reconciled on a guess.
    """
    try:
        numeric = int(pid)  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return True
    if numeric <= 0 or numeric > 2**31 - 1:
        return True
    try:
        os.kill(numeric, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return True
    return True


def _resolve_sweep_interval_seconds() -> int:
    """Governance sweep period (W3/C-07); default 30, clamped to >= 1."""
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.sweep_interval_seconds")
    except Exception:
        value = None
    seconds = _coerce_timeout_seconds(value)
    return seconds if seconds is not None else 30


def _resolve_retention_days() -> int:
    """Terminal record retention in days (W3/C-07); default 7."""
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.retention_days")
    except Exception:
        value = None
    coerced = _coerce_timeout_seconds(value)
    return coerced if coerced is not None else 7


_TOOL_MAX_RETRIES: Dict[str, int] = {}


def register_tool_max_retries(tool_name: str, value: Any) -> None:
    """Register a tool's declared retry budget, clamped to 0..3 (W3/C-07)."""
    if isinstance(value, bool):
        return
    try:
        retries = int(value)
    except (TypeError, ValueError):
        return
    _TOOL_MAX_RETRIES[tool_name] = max(0, min(3, retries))


def _resolve_max_retries(tool_name: str) -> int:
    return _TOOL_MAX_RETRIES.get(tool_name, 0)


def _resolve_watermark_config() -> tuple[bool, float, float]:
    """Watermark downgrade config (W3/C-06): (enabled, warn, downgrade).

    Defaults (True, 0.7, 0.85). Invalid values (non-numeric, out of
    range, or downgrade <= warn) fall back to the whole default triple.
    """
    merged = _merged_config()
    try:
        enabled_val = ConfigManager._get_nested(merged, "async_tools.watermark.enabled")
        warn_val = ConfigManager._get_nested(merged, "async_tools.watermark.warn_threshold")
        down_val = ConfigManager._get_nested(merged, "async_tools.watermark.downgrade_threshold")
    except Exception:
        enabled_val = warn_val = down_val = None
    if isinstance(enabled_val, bool):
        enabled = enabled_val
    elif enabled_val is None:
        enabled = True
    else:
        enabled = str(enabled_val).strip().lower() in {"true", "1", "yes"}
    warn = _coerce_watermark_value(warn_val)
    down = _coerce_watermark_value(down_val)
    if warn is None or down is None or not (0 < warn < down < 1):
        return (enabled, 0.7, 0.85)
    return (enabled, warn, down)


def _coerce_watermark_value(value: Any) -> Optional[float]:
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return number if 0 < number < 1 else None


def _resolve_async_tools_enabled() -> bool:
    """Global switch async_tools.enabled; default True when unset.

    Default-on is safe today: dispatch only intercepts tools carrying an
    explicit ``long_running`` marker, and no production tool is marked
    yet, so enabling the switch changes nothing until a tool opts in.
    An explicit ``false`` in config remains the full rollback to the
    synchronous path; the Desktop settings toggle writes that explicit
    value so end users never hand-edit YAML.
    """
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.enabled")
    except Exception:
        value = None
    if isinstance(value, bool):
        return value
    if value is None:
        return True
    return str(value).strip().lower() in {"true", "1", "yes"}


_ASYNC_PATIENCE_SECONDS: Dict[str, float] = {
    "immediate": 0.0,
    "10s": 10.0,
    "15s": 15.0,
    "30s": 30.0,
}


def _resolve_async_patience_seconds() -> Optional[float]:
    """Patience window before promotion (W5): async_tools.patience.

    Returns grace seconds for sync-then-promote dispatch: ``0.0`` means
    promote immediately, a positive float is the blocking budget, and
    ``None`` ("never") means never promote -- everything stays on the
    synchronous path, including tools carrying a ``long_running``
    prior marker. Absent or invalid values fall back to the 15s
    standard window. The window counts execution time only; time
    spent awaiting a confirm/clarify gate is excluded by the caller.
    """
    try:
        value = ConfigManager._get_nested(_merged_config(), "async_tools.patience")
    except Exception:
        value = None
    if value is None:
        return 15.0
    key = str(value).strip().lower()
    if key == "never":
        return None
    return _ASYNC_PATIENCE_SECONDS.get(key, 15.0)


# ---------------------------------------------------------------------------
# W6 adaptive window: per-tool duration stats + effective grace resolution
# ---------------------------------------------------------------------------

_TOOL_DURATION_STATS_FILENAME = "tool_duration_stats.json"
_TOOL_DURATION_SAMPLE_CAP = 200
_TOOL_DURATION_MIN_SAMPLES = 20
_TOOL_DURATION_STATS_CACHE: Dict[str, Any] = {}


def _tool_duration_stats_path() -> str:
    return os.path.join(get_default_store()._base_dir, _TOOL_DURATION_STATS_FILENAME)


def _load_tool_duration_stats() -> Dict[str, Any]:
    """Load {tool_name: [durations]} sidecar stats, mtime-cached per path."""
    path = _tool_duration_stats_path()
    try:
        mtime_ns = os.stat(path).st_mtime_ns
    except OSError:
        return {}
    cached = _TOOL_DURATION_STATS_CACHE.get(path)
    if cached is not None and cached[0] == mtime_ns:
        return cached[1]
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:
        return {}
    tools = data.get("tools") if isinstance(data, dict) else None
    result = tools if isinstance(tools, dict) else {}
    _TOOL_DURATION_STATS_CACHE[path] = (mtime_ns, result)
    return result


def _load_tool_durations(tool_name: str) -> List[float]:
    raw = _load_tool_duration_stats().get(tool_name) or []
    durations: List[float] = []
    for value in raw:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            durations.append(float(value))
    return durations


def record_tool_duration(tool_name: str, seconds: float) -> None:
    """Append one observed execution duration per tool; never raises.

    Sidecar stats for the W6 learned grace extension. Writes are
    atomic (tmp + replace) and best-effort: any failure is logged at
    debug and swallowed so dispatch behavior never depends on stats.
    """
    try:
        name = str(tool_name or "").strip()
        value = float(seconds)
        if not name or not (value > 0) or value != value:
            return
        path = _tool_duration_stats_path()
        tools = dict(_load_tool_duration_stats())
        durations = list(tools.get(name) or [])
        durations.append(round(value, 3))
        tools[name] = durations[-_TOOL_DURATION_SAMPLE_CAP:]
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp_path = f"{path}.tmp-{os.getpid()}"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump({"version": 1, "tools": tools}, fh)
        os.replace(tmp_path, path)
        _TOOL_DURATION_STATS_CACHE[path] = (os.stat(path).st_mtime_ns, tools)
    except Exception:
        _log.debug("tool duration stats record failed", exc_info=True)


def _percentile90(values: List[float]) -> float:
    ordered = sorted(values)
    idx = min(len(ordered) - 1, int(0.9 * len(ordered)))
    return ordered[idx]


def _resolve_tool_patience_override(tool_name: str) -> tuple[bool, Optional[float]]:
    """Per-tool patience override (W6): (found, seconds|None-for-never).

    Invalid override values are treated as absent so the global
    patience below still applies.
    """
    try:
        raw = ConfigManager._get_nested(_merged_config(), "async_tools.tool_patience")
    except Exception:
        raw = None
    if not isinstance(raw, dict) or tool_name not in raw:
        return (False, None)
    key = str(raw.get(tool_name)).strip().lower()
    if key == "never":
        return (True, None)
    if key in _ASYNC_PATIENCE_SECONDS:
        return (True, _ASYNC_PATIENCE_SECONDS[key])
    return (False, None)


def _resolve_effective_grace_seconds(tool_name: str, *, marked: bool) -> Optional[float]:
    """Effective promotion grace for one dispatch (W6 precedence).

    Order: per-tool override > global patience=never > marker prior
    (0.0) > learned near-miss extension > global patience window.
    ``None`` means never promote (pure synchronous path). The master
    ``async_tools.enabled`` switch is checked by the caller first.
    """
    found, override = _resolve_tool_patience_override(tool_name)
    if found:
        return override
    patience = _resolve_async_patience_seconds()
    if patience is None:
        return None
    if marked:
        return 0.0
    if patience > 0:
        durations = _load_tool_durations(tool_name)
        if len(durations) >= _TOOL_DURATION_MIN_SAMPLES:
            p90 = _percentile90(durations)
            if patience < p90 <= patience * 1.5:
                return p90
    return patience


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

    def _find(self, call_id: str, *, session_hint: Optional[str] = None) -> tuple[str, Dict[str, Any]]:
        # W1 scans session files to locate the record (record set is small;
        # W3 governance adds an index if needed). Review high-2: when the
        # caller knows the session, check that file first so the same
        # aligned tool_call_id in two sessions never cross-wires.
        if session_hint:
            hint_records = self._load_session(session_hint)
            if call_id in hint_records:
                return session_hint, hint_records
        for session_id in self._all_session_ids():
            if session_id == session_hint:
                continue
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
        agent_id: Optional[str] = None,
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
            "consumed_at": None,
            "agent_id": agent_id,
            "owner_pid": os.getpid(),
        }
        with self._lock:
            records = self._load_session(session_id)
            if call_id in records:
                raise AsyncTaskExistsError(call_id)
            records[call_id] = rec
            self._save_session(session_id, records)
        return dict(rec)

    def get(self, call_id: str, *, session_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        with self._lock:
            try:
                _, records = self._find(call_id, session_hint=session_id)
            except AsyncTaskNotFoundError:
                return None
            return dict(records[call_id])

    def list_active(self, session_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            records = self._load_session(session_id)
        terminal_values = {s.value for s in _TERMINAL}
        return [dict(rec) for rec in records.values() if rec.get("status") not in terminal_values]

    def list_unconsumed_terminal(self, session_id: str) -> List[Dict[str, Any]]:
        """Terminal records whose result has not been consumed yet (W2 refill scan)."""
        with self._lock:
            records = self._load_session(session_id)
        terminal_values = {s.value for s in _TERMINAL}
        return [
            dict(rec)
            for rec in records.values()
            if rec.get("status") in terminal_values and not rec.get("consumed_at")
        ]

    def mark_consumed(
        self, call_id: str, *, trigger: str = "refill", session_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """Mark a terminal result as consumed by the context refill.

        Not a state transition: version stays put so submit_result
        idempotency comparisons remain stable (W2 refill marker).
        session_id scopes the lookup so the same aligned call_id in two
        sessions never stamps the wrong record (review N-B).
        """
        with self._lock:
            session_id, records = self._find(call_id, session_hint=session_id)
            rec = records[call_id]
            if rec.get("consumed_at"):
                return dict(rec)
            rec["consumed_at"] = _now_iso()
            rec["updated_at"] = rec["consumed_at"]
            records[call_id] = rec
            self._save_session(session_id, records)
            self._append_audit(rec.get("status"), rec, trigger)
            return dict(rec)

    # ---------- governance (W3/C-07) ----------

    def _all_session_ids(self) -> List[str]:
        try:
            names = sorted(os.listdir(self._base_dir))
        except OSError:
            return []
        # The adaptive-window sidecar shares this directory but its JSON
        # schema is not a session's call-id-to-record mapping.
        return [
            name[: -len(".json")]
            for name in names
            if name.endswith(".json") and name != _TOOL_DURATION_STATS_FILENAME
        ]

    @staticmethod
    def _parse_ts(value: Any) -> Optional[datetime]:
        try:
            parsed = datetime.fromisoformat(str(value))
        except (TypeError, ValueError):
            return None
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)

    def _govern_file(
        self,
        session_id: str,
        mutate: Callable[[Dict[str, Dict[str, Any]]], Dict[str, Optional[str]]],
        trigger: str,
        *,
        audit_to_status: Optional[str] = None,
    ) -> List[str]:
        """Apply a mutation to one session file, then audit after save.

        mutate returns {call_id: from_status}; audit rows are written only
        after the file is durably saved, with the real pre-transition
        status (review low-1/low-2).
        """
        with self._lock:
            records = self._load_session(session_id)
            changed = mutate(records)
            if changed:
                self._save_session(session_id, records)
                for call_id, from_status in changed.items():
                    rec = records.get(call_id)
                    if rec is not None:
                        self._append_audit(from_status, rec, trigger, to_status=audit_to_status)
                    elif audit_to_status == "purged":
                        stub = {
                            "call_id": call_id,
                            "session_id": session_id,
                            "status": from_status,
                            "version": None,
                        }
                        self._append_audit(from_status, stub, trigger, to_status="purged")
            return list(changed.keys())

    def sweep_expired(self, now: Optional[datetime] = None) -> List[Tuple[str, str]]:
        """Expire pending/running records past deadline_at (C-07).

        Returns (call_id, session_id) pairs for the expired records.
        """
        moment = now or datetime.now(timezone.utc)
        expired: List[Tuple[str, str]] = []

        def _mutate(records: Dict[str, Dict[str, Any]]) -> Dict[str, Optional[str]]:
            done: Dict[str, Optional[str]] = {}
            for call_id, rec in records.items():
                if rec.get("status") not in ("pending", "running"):
                    continue
                deadline = self._parse_ts(rec.get("deadline_at"))
                if deadline is None or deadline >= moment:
                    continue
                done[call_id] = str(rec.get("status"))
                rec["status"] = AsyncTaskStatus.TIMED_OUT.value
                rec["error_code"] = "async_call_timeout"
                rec["error_message"] = "deadline exceeded"
                rec["version"] = int(rec.get("version") or 1) + 1
                rec["updated_at"] = moment.isoformat()
                rec["finished_at"] = rec["updated_at"]
            return done

        for sid in self._all_session_ids():
            try:
                expired.extend((cid, sid) for cid in self._govern_file(sid, _mutate, "sweep"))
            except Exception:
                _log.warning("async sweep failed for session %s", sid, exc_info=True)
        return expired

    def gc_terminal(self, now: Optional[datetime] = None, retention_days: Optional[int] = None) -> int:
        """Purge terminal records older than the retention window (C-07)."""
        moment = now or datetime.now(timezone.utc)
        days = retention_days if retention_days is not None else _resolve_retention_days()
        cutoff = moment - timedelta(days=days)

        def _mutate(records: Dict[str, Dict[str, Any]]) -> Dict[str, Optional[str]]:
            done: Dict[str, Optional[str]] = {}
            for call_id in list(records.keys()):
                rec = records[call_id]
                if rec.get("status") not in _TERMINAL_VALUES:
                    continue
                finished = self._parse_ts(rec.get("finished_at"))
                if finished is None or finished >= cutoff:
                    continue
                done[call_id] = str(rec.get("status"))
                del records[call_id]
            return done

        total = 0
        for sid in self._all_session_ids():
            try:
                total += len(self._govern_file(sid, _mutate, "gc", audit_to_status="purged"))
            except Exception:
                _log.warning("async gc failed for session %s", sid, exc_info=True)
        return total

    def reconcile_orphans(self, alive_call_ids: Any) -> List[str]:
        """Fail running records with no live handle after restart (C-07).

        No-op while the async switch is off (review medium-2): a disabled
        deployment must not have its records rewritten at boot.
        """
        if not _resolve_async_tools_enabled():
            return []
        alive = {str(c) for c in (alive_call_ids or set())}
        handled: List[str] = []

        def _mutate(records: Dict[str, Dict[str, Any]]) -> Dict[str, Optional[str]]:
            done: Dict[str, Optional[str]] = {}
            for call_id, rec in records.items():
                if rec.get("status") != "running" or call_id in alive:
                    continue
                # W4/C-02 owner_pid scoping: only reconcile records whose
                # owning process is gone; unknown/self owners stay untouched
                # so multi-process deployments cannot kill each other's work.
                owner_pid = rec.get("owner_pid")
                if owner_pid is None or _pid_is_self(owner_pid) or _pid_alive(owner_pid):
                    continue
                done[call_id] = str(rec.get("status"))
                rec["status"] = AsyncTaskStatus.FAILED.value
                rec["error_code"] = "async_call_worker_lost"
                rec["error_message"] = "worker lost before completion"
                rec["version"] = int(rec.get("version") or 1) + 1
                rec["updated_at"] = _now_iso()
                rec["finished_at"] = rec["updated_at"]
            return done

        for sid in self._all_session_ids():
            try:
                handled.extend(self._govern_file(sid, _mutate, "reconcile"))
            except Exception:
                _log.warning("async reconcile failed for session %s", sid, exc_info=True)
        return handled

    def cancel_task(self, call_id: str, session_id: Optional[str] = None) -> Dict[str, Any]:
        """State-side cancellation (handle-side lives in agent_tools, W3).

        Validates existence and session ownership, idempotently returns
        terminal records, otherwise transitions to cancelled.
        """
        rec = self.get(call_id, session_id=session_id)
        if rec is None:
            raise AsyncTaskNotFoundError(call_id)
        if session_id is not None and str(rec.get("session_id") or "") != str(session_id):
            raise AsyncTaskSessionMismatchError(call_id)
        if str(rec.get("status") or "") in _TERMINAL_VALUES:
            return rec
        return self.transition(
            call_id,
            "cancelled",
            trigger="cancel",
            session_id=session_id,
            error_code="user_cancelled",
            error_message="cancelled by user",
        )

    def transition(
        self,
        call_id: str,
        to_status: Any,
        *,
        trigger: str = "dispatch",
        session_id: Optional[str] = None,
        **fields: Any,
    ) -> Dict[str, Any]:
        target = to_status if isinstance(to_status, AsyncTaskStatus) else AsyncTaskStatus(str(to_status))
        with self._lock:
            found_session, records = self._find(call_id, session_hint=session_id)
            session_id = found_session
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
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self.transition(
            call_id,
            AsyncTaskStatus.SUCCEEDED,
            trigger=trigger,
            session_id=session_id,
            result_snapshot=result_snapshot,
        )


_TERMINAL_VALUES = frozenset(s.value for s in _TERMINAL)


def submit_result(
    store: AsyncTaskStore,
    *,
    call_id: str,
    session_id: str,
    outcome: str,
    result_snapshot: Any = None,
    error_code: Optional[str] = None,
    error_message: Optional[str] = None,
    version: Optional[int] = None,
) -> Dict[str, Any]:
    """Validated terminal submission (master-plan C-05, five steps).

    1. unknown call_id -> async_call_not_found
    2. session mismatch -> async_call_session_mismatch
    3. stale version -> async_call_conflict (409 semantics)
    4. already terminal: identical submission is idempotent, any
       different payload is a conflict
    5. otherwise migrate to the outcome terminal state
    """
    hint_records = store._load_session(session_id)
    if call_id in hint_records:
        rec: Optional[Dict[str, Any]] = dict(hint_records[call_id])
    else:
        rec = store.get(call_id)
    if rec is None:
        raise AsyncTaskNotFoundError(call_id)
    if str(rec.get("session_id") or "") != str(session_id or ""):
        raise AsyncTaskSessionMismatchError(call_id)
    if version is not None and int(version) < int(rec.get("version") or 1):
        raise AsyncTaskConflictError(call_id)
    status = str(rec.get("status") or "")
    if status in _TERMINAL_VALUES:
        identical = (
            outcome == status == "succeeded"
            and rec.get("result_snapshot") == result_snapshot
        ) or (
            outcome == status in ("failed", "cancelled")
            and rec.get("error_code") == error_code
            and rec.get("error_message") == error_message
        )
        if identical:
            return rec
        raise AsyncTaskConflictError(call_id)
    if outcome == "succeeded":
        return store.save_result(call_id, result_snapshot, trigger="dispatch", session_id=session_id)
    fields: Dict[str, Any] = {}
    if error_code is not None:
        fields["error_code"] = error_code
    if error_message is not None:
        fields["error_message"] = error_message
    return store.transition(call_id, outcome, trigger="dispatch", session_id=session_id, **fields)


_DEFAULT_STORE: Optional[AsyncTaskStore] = None
_DEFAULT_STORE_LOCK = threading.Lock()


def get_default_store() -> AsyncTaskStore:
    """Process-wide singleton store (dispatch layer and runtime refill scan)."""
    global _DEFAULT_STORE
    if _DEFAULT_STORE is None:
        with _DEFAULT_STORE_LOCK:
            if _DEFAULT_STORE is None:
                _DEFAULT_STORE = AsyncTaskStore()
    return _DEFAULT_STORE
