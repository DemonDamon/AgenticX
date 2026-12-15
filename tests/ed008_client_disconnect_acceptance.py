#!/usr/bin/env python3
"""ED-008 dedicated client-disconnect acceptance entry point.

NOT a pytest case (not named ``test_*.py``). For each real kernel
(codex, opencode) this script starts a sentinel-file task over a
streaming HTTP response, closes the client stream mid-turn, and
then proves -- from an observational timing wrapper around the
adapter's turn entry that changes neither its return value nor its
scheduling -- that for the same session the turn was entered before
the disconnect and completed only after it, and that the result is
found again through the messages read surface afterwards.

Gate order is strict: a pure-environment stage checks ED-008's own
authorization/boundary/config variables using only the standard
library (no product import, no subprocess of any kind). Only after
every authorization is present may the script read the source tree,
probe kernel versions, or start a real task. The transport must
also prove itself unbuffered (first streamed line arrives before
turn completion); a buffered transport cannot prove disconnect
timing and is reported ``blocked`` -- this script never adds
protocol surface and never starts a service process.

Evidence level: this script drives the app in-process over ASGI,
so its rounds are in-process evidence only (``evidence_level`` is
emitted on every round line). A real client closing a real socket
is a different, site-level claim this script cannot make and never
starts a service to obtain. Even when every in-process round
passes, the verdict stays ``blocked`` (``inprocess_evidence_only``).

Exit codes: 1 = gates passed but a disconnect/reconnect assertion
failed; 2 = blocked (authorization, isolation, boundary, source,
preflight, buffered/missing-frame transport, drive error, or
in-process-only evidence). This script never exits 0.
Gate-termination lines are the only ones carrying ``turns_started=0``.

All stdout lines are JSON restricted to ``_ALLOWED_FIELDS``.
"""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import shutil
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Dict, Iterator, Mapping, Optional, Tuple

KERNELS: Tuple[str, ...] = ("codex", "opencode")

REQUIRED_ENV_ANY: Dict[str, Tuple[str, ...]] = {
    "codex": ("OPENAI_API_KEY", "CODEX_ACCESS_TOKEN"),
    "opencode": (
        "OPENCODE_AUTH_CONTENT",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "OPENCODE_API_KEY",
    ),
}

_ADAPTER_CLASS_BY_KERNEL: Dict[str, str] = {
    "codex": "CodexAdapter",
    "opencode": "OpenCodeAdapter",
}

_KNOWN_HARNESS_VALUES = frozenset(KERNELS + ("python-agent",))

_ALLOWED_FIELDS = frozenset(
    {
        "kernel",
        "stage",
        "result",
        "reason",
        "source_from_current_tree",
        "deployment_entry_is_studio",
        "binary_present",
        "version_ok",
        "env_present",
        "catalog_available",
        "config_present",
        "file_present",
        "sentinel_match",
        "harness",
        "harness_status",
        "native_thread_reported",
        "adapter_class",
        "disconnect_observed",
        "reconnect_found",
        "evidence_level",
        "turns_started",
        "bound",
    }
)

_STREAM_READ_TIMEOUT_SECONDS = 300.0


def _emit(record: Dict[str, Any]) -> None:
    safe = {k: v for k, v in record.items() if k in _ALLOWED_FIELDS}
    print(json.dumps(safe, ensure_ascii=False), flush=True)


def _blocked(reason: str, **extra: Any) -> int:
    record: Dict[str, Any] = {
        "stage": "preflight",
        "result": "blocked",
        "reason": reason,
        "turns_started": 0,
    }
    record.update(extra)
    _emit(record)
    return 2


def _check_env(env: Mapping[str, str]) -> Optional[str]:
    """Pure environment gate. No I/O, no imports, no subprocesses."""
    if str(env.get("ED008_REAL_KERNELS") or "") != "1":
        return "opt_in_missing"
    if str(env.get("ED008_TARGET_SERVICE") or "") != "studio":
        return "boundary_unconfirmed"
    if not str(env.get("ED008_ENV_ALIAS") or "").strip():
        return "config_missing"
    if not str(env.get("ED008_CHAT_PROVIDER") or "").strip():
        return "config_missing"
    if not str(env.get("ED008_CHAT_MODEL") or "").strip():
        return "config_missing"
    # Credential presence for BOTH kernels is part of the pure env
    # gate: a missing credential must block before any probe runs.
    for kernel in KERNELS:
        if not any(
            str(env.get(name) or "").strip()
            for name in REQUIRED_ENV_ANY.get(kernel, ())
        ):
            return "env_missing"
    return None


def _check_isolation(env: Mapping[str, str]) -> Optional[str]:
    """Newly-created empty temp roots only: pre-populated or shared
    directories (e.g. a real user home) are rejected before any
    product import. Filesystem existence/emptiness checks only."""
    home_text = str(env.get("HOME") or "")
    agx_text = str(env.get("AGX_HOME") or "")
    if not home_text or not agx_text:
        return "isolation_missing"
    home = Path(home_text)
    agx = Path(agx_text)
    if not home.is_dir() or not agx.is_dir():
        return "isolation_missing"
    try:
        if home.resolve() == agx.resolve():
            return "isolation_missing"
        if any(home.iterdir()) or any(agx.iterdir()):
            return "isolation_missing"
    except Exception:
        return "isolation_missing"
    return None


def _events(body: bytes | str) -> Iterator[Dict[str, Any]]:
    """Studio emits one JSON data line per SSE event."""
    raw = body if isinstance(body, str) else body.decode("utf-8", errors="replace")
    for line in raw.splitlines():
        if not line.startswith("data:"):
            continue
        payload_text = line[len("data:"):].strip()
        if not payload_text:
            continue
        try:
            payload = json.loads(payload_text)
        except ValueError:
            continue
        if isinstance(payload, dict):
            yield payload


def _has_terminal_frame(body: bytes | str) -> bool:
    return any(p.get("type") in ("final", "done") for p in _events(body))


def _is_valid_progress_frame(body: bytes | str) -> bool:
    for payload in _events(body):
        event_type = payload.get("type")
        data = payload.get("data")
        if not isinstance(data, dict):
            continue
        if event_type in ("tool_call", "tool_result") and (data.get("name") or data.get("tool_call_id")):
            return True
        text = data.get("text")
        if event_type in ("token", "text", "agent_message") and isinstance(text, str) and text.strip():
            return True
    return False


def _assess_timing(
    *,
    entered_at: Optional[float],
    disconnect_at: Optional[float],
    completed_at: Optional[float],
    first_event_at: Optional[float],
    saw_terminal_before_disconnect: bool,
    valid_frame_seen: bool,
    file_existed_at_disconnect: bool,
    inflight_at_disconnect: bool,
    drive_error: bool = False,
) -> Tuple[bool, Optional[str]]:
    """Return (observed, blocked_reason) for one round's timing.

    observed requires entered < disconnect < completed for the same
    session, no terminal line before disconnect, a consumed valid
    progress/text frame, the sentinel file still absent, and the
    adapter observably in-flight at disconnect delivery. Blocked
    reasons take precedence over timing: a drive exception/timeout,
    a buffered transport (first valid frame no earlier than
    completion), or no valid frame at all can never pass.
    """
    if drive_error:
        return False, "drive_error"
    buffered = bool(
        first_event_at is not None
        and completed_at is not None
        and first_event_at >= completed_at
    )
    if buffered:
        return False, "transport_buffered"
    if not valid_frame_seen:
        return False, "frame_missing"
    observed = bool(
        entered_at is not None
        and disconnect_at is not None
        and completed_at is not None
        and entered_at < disconnect_at < completed_at
        and not saw_terminal_before_disconnect
        and not file_existed_at_disconnect
        and inflight_at_disconnect
    )
    return observed, None


def _row_matches(row: Any, *, sentinel: str, kernel: str) -> bool:
    if not isinstance(row, dict) or row.get("role") != "assistant":
        return False
    if sentinel not in str(row.get("content") or ""):
        return False
    metadata = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
    return str(metadata.get("harness") or "") == kernel


def _poll_sentinel_row(
    fetch_rows: Any,
    *,
    sentinel: str,
    kernel: str,
    timeout_s: float,
    interval_s: float = 0.05,
) -> Optional[Dict[str, Any]]:
    """Bounded wait for THIS round's sentinel row.

    Adapter completion alone never ends the wait: persistence may
    lag the turn's return, and rows from earlier rounds (no sentinel
    match) never satisfy the predicate.
    """
    deadline = time.monotonic() + timeout_s
    while True:
        for row in reversed(list(fetch_rows() or [])):
            if _row_matches(row, sentinel=sentinel, kernel=kernel):
                return row
        if time.monotonic() >= deadline:
            return None
        time.sleep(interval_s)


def _env_present(kernel: str) -> bool:
    return any(
        str(os.environ.get(name) or "").strip()
        for name in REQUIRED_ENV_ANY.get(kernel, ())
    )


def _check_source_origin() -> Tuple[bool, bool]:
    interpreter_ok = sys.version_info >= (3, 10)
    repo_root = Path(__file__).resolve().parent.parent
    root_text = str(repo_root)
    if root_text not in sys.path:
        sys.path.insert(0, root_text)
    try:
        import agenticx  # deferred: only after the env gate in main
    except Exception:
        return False, interpreter_ok
    module_file = getattr(agenticx, "__file__", "") or ""
    if not module_file:
        return False, interpreter_ok
    try:
        resolved = Path(module_file).resolve()
        package_root = (repo_root / "agenticx").resolve()
        inside = resolved == package_root or package_root in resolved.parents
    except Exception:
        return False, interpreter_ok
    return inside, interpreter_ok


def _entry_is_studio(app: Any) -> bool:
    try:
        paths = {getattr(route, "path", "") for route in app.routes}
    except Exception:
        return False
    return "/api/harnesses" in paths and "/api/chat" in paths


def _run_kernel_round(
    app: Any,
    client: Any,
    manager: Any,
    *,
    kernel: str,
    provider: str,
    model: str,
    headers: Dict[str, str],
    known_statuses: Any,
    workspace: Path,
) -> Tuple[Dict[str, Any], Dict[str, Any], bool, bool]:
    """One real disconnect round for ``kernel``.

    Returns (disconnect_record, reconnect_record, passed, blocked).
    The adapter turn entry is wrapped with a pure timing recorder:
    it records monotonic entry/exit instants for this session and
    delegates to the original bound method unchanged.
    """
    disconnect_record: Dict[str, Any] = {
        "kernel": kernel,
        "stage": "disconnect",
        "result": "failed",
        "reason": "internal_error",
        "disconnect_observed": False,
    }
    reconnect_record: Dict[str, Any] = {
        "kernel": kernel,
        "stage": "reconnect",
        "result": "failed",
        "reason": "internal_error",
        "reconnect_found": False,
        "file_present": False,
        "sentinel_match": False,
        "harness": "other",
        "harness_status": "other",
        "native_thread_reported": False,
        "bound": False,
    }

    created = client.get("/api/session", headers=headers)
    if created.status_code != 200:
        return disconnect_record, reconnect_record, False, False
    sid = str((created.json() or {}).get("session_id") or "")
    if not sid:
        return disconnect_record, reconnect_record, False, False
    managed = manager.get(sid, touch=False)
    if managed is None:
        return disconnect_record, reconnect_record, False, False
    workspace.mkdir(parents=True, exist_ok=True)
    managed.studio_session.workspace_dir = str(workspace)
    if manager.set_session_harness(sid, harness_id=kernel) is not True:
        reconnect_record["reason"] = "attribution_mismatch"
        return disconnect_record, reconnect_record, False, False
    manager.set_session_model(sid, provider=provider, model=model)
    reconnect_record["bound"] = True

    from agenticx.studio.harness_wiring import harness_registry

    adapter = harness_registry().require(kernel)
    timing: Dict[str, Optional[float]] = {"entered": None, "completed": None}
    original_turn = adapter.turn

    def timed_turn(session_id: Any, request: Any) -> Any:
        timing["entered"] = time.monotonic()
        try:
            return original_turn(session_id, request)
        finally:
            timing["completed"] = time.monotonic()

    sentinel = f"ED008-{kernel}-{uuid.uuid4().hex[:12]}"
    fname = f"ed008-{kernel}.txt"
    prompt = (
        f"请在当前工作目录新建文件 {fname}，文件内容只有一行：{sentinel}。"
        f"完成后只回复该哨兵字符串。"
    )

    # Controllable non-buffered in-process ASGI transport: every
    # send() is delivered to this driver the moment the server
    # yields it, and the disconnect is recorded at the moment the
    # server-side receive() actually returns it -- never at the
    # client's intent to disconnect.
    async def _drive() -> Dict[str, Any]:
        body = json.dumps(
            {
                "session_id": sid,
                "user_input": prompt,
                "provider": provider,
                "model": model,
            }
        ).encode()
        scope = {
            "type": "http",
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/api/chat",
            "query_string": b"",
            "root_path": "",
            "headers": [
                (b"host", b"testserver"),
                (b"content-type", b"application/json"),
                (
                    b"x-agx-desktop-token",
                    str(headers.get("x-agx-desktop-token") or "").encode(),
                ),
            ],
            "client": ("testclient", 50000),
            "server": ("testserver", 80),
        }
        disconnects: asyncio.Queue = asyncio.Queue()
        sent: list = []
        state: Dict[str, Any] = {
            "first_event_at": None,
            "valid_frame_at": None,
            "server_disconnect_at": None,
            "sent_at_disconnect": None,
            "file_existed_at_disconnect": True,
            "inflight_at_disconnect": False,
            "drive_error": False,
            "body_sent": False,
        }
        target_path = workspace / fname

        async def receive() -> Dict[str, Any]:
            if not state["body_sent"]:
                state["body_sent"] = True
                return {
                    "type": "http.request",
                    "body": body,
                    "more_body": False,
                }
            message = await disconnects.get()
            if message.get("type") == "http.disconnect":
                state["server_disconnect_at"] = time.monotonic()
                state["sent_at_disconnect"] = len(sent)
                state["file_existed_at_disconnect"] = target_path.exists()
                state["inflight_at_disconnect"] = bool(
                    timing["entered"] is not None
                    and timing["completed"] is None
                )
                state["saw_terminal_before_disconnect"] = any(
                    _has_terminal_frame(m.get("body") or b"")
                    for _ts, m in sent
                )
            return message

        async def send(message: Dict[str, Any]) -> None:
            ts = time.monotonic()
            sent.append((ts, message))
            if state["valid_frame_at"] is None and _is_valid_progress_frame(
                message.get("body") or b""
            ):
                state["valid_frame_at"] = ts

        task = asyncio.create_task(app(scope, receive, send))
        try:
            # Disconnect only after BOTH halves of the in-flight proof:
            # the worker entered the turn AND a valid progress/text
            # frame was actually consumed. Head-of-line response
            # headers, empty chunks and heartbeats never count.
            entered_deadline = time.monotonic() + 60
            while not task.done():
                if (
                    timing["entered"] is not None
                    and state["valid_frame_at"] is not None
                ):
                    break
                if time.monotonic() > entered_deadline:
                    state["drive_error"] = True
                    break
                await asyncio.sleep(0.02)
            state["first_event_at"] = state["valid_frame_at"]
            if not task.done():
                await disconnects.put({"type": "http.disconnect"})
            try:
                await asyncio.wait_for(
                    asyncio.shield(task), timeout=30
                )
            except Exception:
                state["drive_error"] = True
            # Keep this loop alive until the sentinel row lands:
            # closing it now would cancel the server-side watcher.
            def _fetch_current() -> Any:
                current = manager.get(sid, touch=False)
                if current is None:
                    return []
                return list(current.studio_session.chat_history or [])

            await asyncio.to_thread(
                _poll_sentinel_row,
                _fetch_current,
                sentinel=sentinel,
                kernel=kernel,
                timeout_s=_STREAM_READ_TIMEOUT_SECONDS,
                interval_s=0.1,
            )
            return state
        finally:
            if not task.done():
                task.cancel()
                try:
                    await task
                except BaseException:
                    pass

    adapter.turn = timed_turn  # type: ignore[method-assign]
    try:
        drive_state = asyncio.run(_drive())
    except Exception:
        # Category only (timeout vs internal); never the text.
        disconnect_record["reason"] = "turn_error"
        return disconnect_record, reconnect_record, False, False
    finally:
        # Restore the original bound method exactly.
        try:
            del adapter.turn  # type: ignore[attr-defined]
        except Exception:
            pass

    # Bounded wait for THIS round's sentinel row on the read surface;
    # adapter completion alone never ends the wait, and rows from
    # earlier rounds never satisfy the predicate.
    def _fetch_rows_via_route() -> Any:
        resp = client.get(
            "/api/session/messages",
            headers=headers,
            params={"session_id": sid},
        )
        if resp.status_code != 200:
            return []
        return (resp.json() or {}).get("messages") or []

    assistant = (
        _poll_sentinel_row(
            _fetch_rows_via_route,
            sentinel=sentinel,
            kernel=kernel,
            timeout_s=30.0,
            interval_s=0.1,
        )
        or {}
    )

    entered_at = timing["entered"]
    completed_at = timing["completed"]
    first_event_at = drive_state.get("first_event_at")
    disconnect_at = drive_state.get("server_disconnect_at")
    saw_terminal = bool(drive_state.get("saw_terminal_before_disconnect"))
    observed, blocked_reason = _assess_timing(
        entered_at=entered_at,
        disconnect_at=disconnect_at,
        completed_at=completed_at,
        first_event_at=first_event_at,
        saw_terminal_before_disconnect=saw_terminal,
        valid_frame_seen=drive_state.get("valid_frame_at") is not None,
        file_existed_at_disconnect=bool(
            drive_state.get("file_existed_at_disconnect", True)
        ),
        inflight_at_disconnect=bool(
            drive_state.get("inflight_at_disconnect", False)
        ),
        drive_error=bool(drive_state.get("drive_error", False)),
    )
    disconnect_record["disconnect_observed"] = observed
    disconnect_record["evidence_level"] = "inprocess_asgi"
    reconnect_record["evidence_level"] = "inprocess_asgi"
    if blocked_reason is not None:
        disconnect_record["result"] = "blocked"
        disconnect_record["reason"] = blocked_reason
        reconnect_record["result"] = "blocked"
        reconnect_record["reason"] = blocked_reason
        return disconnect_record, reconnect_record, False, True
    if not observed:
        disconnect_record["reason"] = "disconnect_not_observed"
        return disconnect_record, reconnect_record, False, False
    disconnect_record["result"] = "passed"
    disconnect_record["reason"] = "passed"

    metadata = assistant.get("metadata") if isinstance(assistant, dict) else None
    if not isinstance(metadata, dict):
        metadata = {}
    harness_value = str(metadata.get("harness") or "")
    reconnect_record["harness"] = (
        harness_value if harness_value in _KNOWN_HARNESS_VALUES else "other"
    )
    status_value = str(metadata.get("harness_status") or "")
    reconnect_record["harness_status"] = (
        status_value if status_value in known_statuses else "other"
    )
    native = metadata.get("native_thread_id")
    reconnect_record["native_thread_reported"] = bool(
        isinstance(native, str) and native.strip()
    )
    target = workspace / fname
    reconnect_record["file_present"] = target.is_file()
    if reconnect_record["file_present"]:
        try:
            reconnect_record["sentinel_match"] = (
                target.read_text(encoding="utf-8").strip() == sentinel
            )
        except Exception:
            reconnect_record["sentinel_match"] = False
    found = bool(
        assistant
        and reconnect_record["sentinel_match"]
        and reconnect_record["harness"] == kernel
        and reconnect_record["harness_status"] == "success"
        and sentinel in str(assistant.get("content") or "")
    )
    reconnect_record["reconnect_found"] = found
    if found:
        reconnect_record["result"] = "passed"
        reconnect_record["reason"] = "passed"
    else:
        reconnect_record["reason"] = (
            "sentinel_missing"
            if not reconnect_record["file_present"]
            or not reconnect_record["sentinel_match"]
            else "attribution_mismatch"
        )
    return disconnect_record, reconnect_record, found, False


def main() -> int:
    # --- Stage 0: pure environment gate (zero subprocesses) ----------
    env_reason = _check_env(os.environ)
    if env_reason is not None:
        return _blocked(env_reason)
    provider = str(os.environ.get("ED008_CHAT_PROVIDER") or "").strip()
    model = str(os.environ.get("ED008_CHAT_MODEL") or "").strip()

    # --- Stage 1: isolation (newly-created empty temp roots only) ----
    if _check_isolation(os.environ) is not None:
        return _blocked("isolation_missing", source_from_current_tree=True)
    agx_home_text = str(os.environ.get("AGX_HOME") or "")
    if str(os.environ.get("AGX_CODEX_EXECUTABLE") or "").strip() or str(
        os.environ.get("AGX_OPENCODE_EXECUTABLE") or ""
    ).strip():
        return _blocked(
            "executable_override_present", source_from_current_tree=True
        )
    os.environ.pop("AGX_CODEX_TRANSPORT", None)

    # --- Stage 2: source origin (in-process import only) -------------
    source_ok, interpreter_ok = _check_source_origin()
    if not interpreter_ok:
        return _blocked(
            "interpreter_too_old", source_from_current_tree=bool(source_ok)
        )
    if not source_ok:
        return _blocked("source_origin_mismatch", source_from_current_tree=False)

    rounds_started = False
    try:
        # Product imports stay deferred until after every gate above:
        # importing them earlier would defeat the zero-subprocess
        # guarantee for unauthorized runs.
        if not str(os.environ.get("AGX_DESKTOP_TOKEN") or "").strip():
            os.environ["AGX_DESKTOP_TOKEN"] = secrets.token_hex(16)
        headers = {
            "x-agx-desktop-token": str(os.environ.get("AGX_DESKTOP_TOKEN") or "")
        }

        from fastapi.testclient import TestClient

        from agenticx.harness.adapters.codex import CodexAdapter
        from agenticx.harness.adapters.opencode import OpenCodeAdapter
        from agenticx.harness.registry import HarnessRegistry
        from agenticx.harness.types import TURN_STATUSES
        from agenticx.studio.server import create_studio_app

        app = create_studio_app()
        if not _entry_is_studio(app):
            return _blocked(
                "boundary_unconfirmed",
                source_from_current_tree=True,
                deployment_entry_is_studio=False,
            )
        client = TestClient(app)
        manager = app.state.session_manager

        # --- Stage 3: unified preflight (probes allowed from here) --
        registry = HarnessRegistry()
        registry.register(CodexAdapter())
        registry.register(OpenCodeAdapter())
        catalog_resp = client.get("/api/harnesses", headers=headers)
        catalog: Dict[str, Dict[str, Any]] = {}
        if catalog_resp.status_code == 200:
            for entry in (catalog_resp.json() or {}).get("harnesses") or []:
                if isinstance(entry, dict) and entry.get("harness_id"):
                    catalog[str(entry["harness_id"])] = entry

        first_reason: Optional[str] = None
        for kernel in KERNELS:
            adapter = registry.require(kernel)
            exe = shutil.which(adapter.executable())
            binary_present = exe is not None
            version_ok = bool(adapter.kernel_version()) if binary_present else False
            env_present = _env_present(kernel)
            entry = catalog.get(kernel) or {}
            catalog_available = bool(
                binary_present
                and entry.get("available") is True
                and entry.get("builtin") is False
            )
            if not binary_present:
                reason = "missing_binary"
            elif not version_ok:
                reason = "version_unidentified"
            elif not env_present:
                reason = "env_missing"
            elif not catalog_available:
                reason = "catalog_unavailable"
            else:
                reason = "passed"
            if reason != "passed" and first_reason is None:
                first_reason = reason
            _emit(
                {
                    "kernel": kernel,
                    "stage": "preflight",
                    "result": "passed" if reason == "passed" else "blocked",
                    "reason": reason,
                    "source_from_current_tree": True,
                    "deployment_entry_is_studio": True,
                    "config_present": True,
                    "binary_present": bool(binary_present),
                    "version_ok": bool(version_ok),
                    "env_present": bool(env_present),
                    "catalog_available": bool(catalog_available),
                    "adapter_class": type(adapter).__name__
                    if type(adapter).__name__
                    in ("CodexAdapter", "OpenCodeAdapter")
                    else "other",
                }
            )
        if first_reason is not None:
            return _blocked(
                first_reason,
                source_from_current_tree=True,
                deployment_entry_is_studio=True,
                config_present=True,
            )

        # --- Stage 4: real disconnect rounds, both must pass --------
        agx_home = Path(agx_home_text)
        for kernel in KERNELS:
            rounds_started = True
            disconnect_record, reconnect_record, passed, blocked = (
                _run_kernel_round(
                    app,
                    client,
                    manager,
                    kernel=kernel,
                    provider=provider,
                    model=model,
                    headers=headers,
                    known_statuses=TURN_STATUSES,
                    workspace=agx_home / "ed008-workspaces" / kernel,
                )
            )
            _emit(disconnect_record)
            _emit(reconnect_record)
            if blocked:
                return 2
            if not passed:
                return 1
        # In-process ASGI rounds can prove disconnect survival, but
        # they are not a real client closing a real socket: the
        # site-level verdict stays blocked and is never 0 from here.
        _emit(
            {
                "stage": "disconnect",
                "result": "blocked",
                "reason": "inprocess_evidence_only",
                "evidence_level": "inprocess_asgi",
            }
        )
        return 2
    except Exception:
        _emit(
            {
                "stage": "preflight",
                "result": "failed" if rounds_started else "blocked",
                "reason": "internal_error",
            }
        )
        return 1 if rounds_started else 2


if __name__ == "__main__":
    sys.exit(main())
