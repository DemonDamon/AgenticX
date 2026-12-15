#!/usr/bin/env python3
"""ED-008 offline synthesis: client disconnect must not cancel execution.

Evidence layers are kept strictly separate:

- L1 (control): a turn completes with NO client subscription at all
  and its result is readable afterwards. This proves persistence
  only -- it is NOT disconnect evidence.
- L2 (actual disconnect, external harness): the SSE generator is
  closed mid-turn (aclose at a yield point after the worker entered
  the adapter); the turn must still finish exactly once, the run
  lock release must be observed exactly once after settling (and
  zero times before), and the result must cold-read from disk.
- L2-single (actual disconnect, builtin single chat): a fake
  runtime LLM blocks mid-turn; the client stream is exited before
  the terminal event; the producer must still finish and persist.
- L2b (reattach replay): after the in-memory hub is gone, the
  read-only reattach endpoint replays the persisted event log.

Isolation: HOME / AGX_HOME are redirected to tmp_path before any
SessionManager or Studio app is constructed in these tests; the
module-level boot fallback guards import-time readers. No real
kernel, service, network, credential file or user configuration is
touched. The external-stream config sync hook is replaced with a
recording no-op so no kernel configuration can be written.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

# Boot isolation: set before the agenticx imports below so any
# import-time home resolution lands in throwaway directories. The
# per-test fixtures tighten this further with monkeypatch + tmp_path.
_BOOT_HOME = tempfile.mkdtemp(prefix="ed008-home-")
_BOOT_AGX = tempfile.mkdtemp(prefix="ed008-agx-")
os.environ.setdefault("HOME", _BOOT_HOME)
os.environ.setdefault("AGX_HOME", _BOOT_AGX)

from fastapi.testclient import TestClient

from agenticx.harness.adapter import HarnessAdapter
from agenticx.harness.adapters.codex import CodexAdapter
from agenticx.harness.adapters.opencode import OpenCodeAdapter
from agenticx.harness.handoff import HandoffStore
from agenticx.harness.registry import HarnessRegistry
from agenticx.harness.types import (
    TURN_STATUS_SUCCESS,
    HarnessCapabilities,
    TurnRequest,
    TurnResult,
)
from agenticx.runtime.events import RuntimeEvent
from agenticx.studio.protocols import ChatRequest
from agenticx.studio.session_manager import SessionManager


def _isolated_env(monkeypatch, tmp_path: Path) -> Dict[str, Path]:
    home = tmp_path / "home"
    agx = tmp_path / "agx-home"
    home.mkdir(exist_ok=True)
    agx.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("AGX_HOME", str(agx))
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "ed008-test-token")
    monkeypatch.delenv("AGX_CODEX_EXECUTABLE", raising=False)
    monkeypatch.delenv("AGX_OPENCODE_EXECUTABLE", raising=False)
    monkeypatch.delenv("AGX_CODEX_TRANSPORT", raising=False)
    return {"home": home, "agx": agx}


def _wire_blocking_adapter(monkeypatch, tmp_path: Path, adapter) -> None:
    import agenticx.studio.harness_wiring as hw
    from agenticx.harness.handoff import HandoffEngine

    registry = HarnessRegistry()
    registry.register(adapter)
    engine = HandoffEngine(registry, HandoffStore(str(tmp_path / "handoffs")))
    monkeypatch.setattr(hw, "_registry", registry)
    monkeypatch.setattr(hw, "_engine", engine)
    monkeypatch.setattr(hw, "_inflight_turns", {})


class BlockingAdapter(HarnessAdapter):
    """Fake harness whose turn blocks until released by the test."""

    def __init__(self, harness_id: str = "codex") -> None:
        self.harness_id = harness_id
        self.display_name = harness_id.title()
        self.description = "blocking fake"
        self._sessions: Dict[str, Dict[str, Any]] = {}
        self._counter = 0
        self.entered = threading.Event()
        self.release = threading.Event()
        self.finished = threading.Event()
        self.turn_calls = 0

    def capabilities(self) -> HarnessCapabilities:
        return HarnessCapabilities(
            permission=False,
            pty=False,
            streaming=False,
            turn_snapshots=False,
            idempotency=False,
            resume=True,
        )

    def spawn(self, cwd: str, *, options: Optional[Dict[str, Any]] = None):
        self._counter += 1
        sid = str(uuid.uuid4())
        self._sessions[sid] = {
            "session_id": sid,
            "cwd": cwd,
            "state": "idle",
            "options": dict(options or {}),
            "native_thread_id": f"fake-native-{self._counter}",
        }
        return dict(self._sessions[sid])

    def turn(self, session_id: str, request: TurnRequest) -> TurnResult:
        self.turn_calls += 1
        self.entered.set()
        self.release.wait(timeout=15)
        self.finished.set()
        session = self._sessions[session_id]
        return TurnResult(
            harness=self.harness_id,
            session_id=session_id,
            status=TURN_STATUS_SUCCESS,
            result_text="ED008-EXTERNAL-DONE",
            tail="",
            detail={"native_thread_id": session.get("native_thread_id")},
        )

    def stop(self, session_id: str) -> bool:
        return self._sessions.pop(session_id, None) is not None

    def available(self) -> bool:
        return True

    def describe(self, session_id: str) -> Optional[Dict[str, Any]]:
        return self._sessions.get(session_id)

    def list_sessions(self) -> List[Dict[str, Any]]:
        return list(self._sessions.values())

    def adopt_thread(self, session_id: str, native_thread_id: str) -> None:
        if session_id in self._sessions:
            self._sessions[session_id]["native_thread_id"] = native_thread_id


def _install_lock_counters(manager: SessionManager) -> Dict[str, int]:
    counts = {"release": 0, "started": 0, "finished": 0}
    real_acquire = manager.acquire_session_run_lock

    async def counting_acquire(session_id: str):
        lock = await real_acquire(session_id)
        if lock is not None:
            orig_release = lock.release

            async def counting_release(*args: Any, **kwargs: Any):
                counts["release"] += 1
                return await orig_release(*args, **kwargs)

            lock.release = counting_release  # type: ignore[method-assign]
        return lock

    real_started = manager.run_started
    real_finished = manager.run_finished

    def counting_started() -> None:
        counts["started"] += 1
        return real_started()

    def counting_finished() -> None:
        counts["finished"] += 1
        return real_finished()

    manager.acquire_session_run_lock = counting_acquire  # type: ignore[method-assign]
    manager.run_started = counting_started  # type: ignore[method-assign]
    manager.run_finished = counting_finished  # type: ignore[method-assign]
    return counts


def _assistant_rows(managed) -> List[Dict[str, Any]]:
    history = list(getattr(managed.studio_session, "chat_history", None) or [])
    return [
        row
        for row in history
        if isinstance(row, dict) and row.get("role") == "assistant"
    ]


def _cold_read_rows(sid: str) -> List[Dict[str, Any]]:
    """Fresh manager over the same tmp HOME: persistence-only read."""
    fresh = SessionManager()
    managed = fresh.get(sid, touch=False)
    assert managed is not None, "cold manager must load the persisted session"
    messages_path = Path(fresh._sessions_root) / sid / "messages.json"
    assert messages_path.is_file(), "messages.json must exist on disk"
    return _assistant_rows(managed)


async def test_external_harness_turn_survives_client_disconnect(
    tmp_path, monkeypatch
):
    _isolated_env(monkeypatch, tmp_path)
    from agenticx.studio import server as server_module

    # Explicit isolation of the config-sync side effect at server.py:369.
    sync_calls: list[tuple] = []

    def _record_sync(*args: Any) -> None:
        sync_calls.append(tuple(args))

    monkeypatch.setattr(
        "agenticx.harness.harness_settings_sync.maybe_sync_harness_settings",
        _record_sync,
    )

    adapter = BlockingAdapter("codex")
    _wire_blocking_adapter(monkeypatch, tmp_path, adapter)

    manager = SessionManager()
    counts = _install_lock_counters(manager)
    sid = str(uuid.uuid4())
    managed = manager.create(session_id=sid)
    workspace = tmp_path / "ws"
    workspace.mkdir()
    managed.studio_session.workspace_dir = str(workspace)
    assert manager.set_session_harness(sid, harness_id="codex") is True

    payload = ChatRequest(session_id=sid, user_input="do the ed008 task")
    gen = server_module._external_harness_chat_stream(payload, manager, "codex")

    first = await asyncio.wait_for(gen.__anext__(), timeout=10)
    # First frame is the pre-turn progress heartbeat, NOT in-flight proof.
    assert "turn_started" in first

    # Wait until the worker thread has truly entered adapter.turn.
    for _ in range(200):
        if adapter.entered.is_set():
            break
        await asyncio.sleep(0.05)
    assert adapter.entered.is_set()
    assert not adapter.finished.is_set()
    assert counts["release"] == 0

    # Client disconnect: close the generator at its yield point.
    await gen.aclose()
    assert not adapter.finished.is_set()
    assert counts["release"] == 0, "lock must not release before settle"

    adapter.release.set()
    deadline = time.time() + 15
    rows: List[Dict[str, Any]] = []
    while time.time() < deadline:
        rows = _assistant_rows(manager.get(sid))
        if rows:
            break
        await asyncio.sleep(0.05)
    assert adapter.finished.is_set()
    assert len(rows) == 1
    assert rows[0]["content"] == "ED008-EXTERNAL-DONE"
    meta = rows[0].get("metadata") or {}
    assert meta.get("harness") == "codex"
    assert meta.get("harness_status") == "success"
    assert adapter.turn_calls == 1
    assert counts["release"] == 1
    assert counts["finished"] == counts["started"] == 1

    cold = _cold_read_rows(sid)
    assert len(cold) == 1
    assert cold[0]["content"] == "ED008-EXTERNAL-DONE"

    # Config-sync isolation evidence: exactly one recorded call with
    # empty provider/model, and no kernel config written under HOME.
    assert sync_calls == [("codex", None, None)]
    assert not (tmp_path / "home" / ".codex" / "config.toml").exists()


def test_result_persisted_without_any_subscription(tmp_path, monkeypatch):
    """L1 control layer: persistence only, NOT disconnect evidence."""
    _isolated_env(monkeypatch, tmp_path)
    import agenticx.studio.harness_wiring as hw

    adapter = BlockingAdapter("codex")
    adapter.release.set()
    _wire_blocking_adapter(monkeypatch, tmp_path, adapter)

    manager = SessionManager()
    sid = str(uuid.uuid4())
    managed = manager.create(session_id=sid)
    workspace = tmp_path / "ws"
    workspace.mkdir()
    managed.studio_session.workspace_dir = str(workspace)
    assert manager.set_session_harness(sid, harness_id="codex") is True

    result = hw.run_external_harness_turn(manager, sid, "plain task")
    assert result.ok
    cold = _cold_read_rows(sid)
    assert len(cold) == 1
    assert cold[0]["content"] == "ED008-EXTERNAL-DONE"


class _BlockingFakeResponse:
    def __init__(self, content: str = "ED008-SINGLE-DONE") -> None:
        self.content = content
        self.tool_calls: list = []
        self.finish_reason = "stop"
        self.reasoning_content = ""


class _BlockingFakeLLM:
    def __init__(self) -> None:
        self.invoke_calls = 0
        self.entered = threading.Event()
        self.release = threading.Event()
        self.finished = threading.Event()

    def invoke(self, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        self.entered.set()
        if not self.release.wait(timeout=10):
            raise TimeoutError("fake llm release timeout")
        self.finished.set()
        return _BlockingFakeResponse()


async def test_single_turn_survives_client_disconnect(tmp_path, monkeypatch):
    _isolated_env(monkeypatch, tmp_path)
    from agenticx.studio import server as server_module
    from agenticx.studio.server import create_studio_app

    fake_llm = _BlockingFakeLLM()
    monkeypatch.setattr(
        server_module.ProviderResolver,
        "resolve",
        lambda **_kwargs: fake_llm,
    )

    app = create_studio_app()
    manager = app.state.session_manager
    sid = str(uuid.uuid4())
    manager.create(session_id=sid)

    # Real incremental ASGI transport (no buffered TestClient stream):
    # request body first, then the disconnect event is delivered
    # through the same receive channel the server polls.
    body = json.dumps(
        {"session_id": sid, "user_input": "single chat task"}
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
            (b"x-agx-desktop-token", b"ed008-test-token"),
        ],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }
    disconnects: asyncio.Queue = asyncio.Queue()
    sent: list[dict] = []
    body_sent = False
    server_saw_disconnect_at: list[float] = []

    async def receive() -> dict:
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        message = await disconnects.get()
        if message.get("type") == "http.disconnect":
            server_saw_disconnect_at.append(time.monotonic())
        return message

    async def send(message: dict) -> None:
        sent.append(message)

    task = asyncio.create_task(app(scope, receive, send))  # type: ignore[arg-type]
    try:
        # Wait until the fake runtime has truly entered invoke();
        # a first streamed frame alone would not prove this.
        for _ in range(300):
            if fake_llm.entered.is_set():
                break
            await asyncio.sleep(0.05)
        assert fake_llm.entered.is_set()
        assert not fake_llm.finished.is_set()
        assert not any(
            b"ED008-SINGLE-DONE" in (m.get("body") or b"") for m in sent
        ), "no terminal content may exist before disconnect"

        await disconnects.put({"type": "http.disconnect"})
        # Server response stream ends after observing the disconnect,
        # while the producer is still blocked inside invoke().
        await asyncio.wait_for(asyncio.shield(task), timeout=15)
        assert server_saw_disconnect_at, "server never observed disconnect"
        assert not fake_llm.finished.is_set(), (
            "turn finished before release: disconnect was not mid-turn"
        )
        fake_llm.release.set()

        deadline = time.monotonic() + 15
        found = False
        while time.monotonic() < deadline:
            managed = manager.get(sid, touch=False)
            rows = _assistant_rows(managed) if managed is not None else []
            if any(
                "ED008-SINGLE-DONE" in str(r.get("content") or "")
                for r in rows
            ):
                found = True
                break
            await asyncio.sleep(0.05)
        assert found
    finally:
        fake_llm.release.set()
        if not task.done():
            task.cancel()
            try:
                await task
            except BaseException:
                pass
    assert fake_llm.invoke_calls == 1

    cold = _cold_read_rows(sid)
    assert any(
        "ED008-SINGLE-DONE" in str(r.get("content") or "") for r in cold
    )


def test_reattach_replays_persisted_log_after_hub_gone(tmp_path, monkeypatch):
    _isolated_env(monkeypatch, tmp_path)
    from agenticx.studio.server import create_studio_app

    app = create_studio_app()
    manager = app.state.session_manager
    headers = {"x-agx-desktop-token": "ed008-test-token"}
    client = TestClient(app)
    sid = client.get("/api/session", headers=headers).json()["session_id"]

    hub = manager.ensure_event_hub(sid)

    async def _seed() -> None:
        await hub.publish(
            RuntimeEvent(type="subagent_started", data={"idx": 1})
        )
        await hub.publish(
            RuntimeEvent(type="subagent_completed", data={"idx": 2})
        )
        await hub.publish_done()

    asyncio.run(_seed())
    # Closing the hub idles the session; reattach must fall back to log.
    manager.set_execution_state(sid, "idle")

    with client.stream(
        "GET",
        f"/api/sessions/{sid}/stream",
        headers=headers,
        params={"since": "0"},
    ) as resp:
        assert resp.status_code == 200
        body = "".join(resp.iter_text())
    assert "replayed_from_log" in body
    assert '"idx": 1' in body and '"idx": 2' in body

    with client.stream(
        "GET",
        f"/api/sessions/{sid}/stream",
        headers=headers,
        params={"since": "9999"},
    ) as resp:
        assert resp.status_code == 200
        resync_body = "".join(resp.iter_text())
    assert '"type": "resync"' in resync_body or '"type":"resync"' in resync_body


def test_acceptance_script_without_optin_starts_nothing(
    tmp_path, monkeypatch, capsys
):
    import importlib.util

    path = Path(__file__).resolve().parent / "ed008_client_disconnect_acceptance.py"
    spec = importlib.util.spec_from_file_location("ed008_acceptance", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    ran: list[str] = []
    monkeypatch.setattr(
        module, "_run_kernel_round", lambda *a, **k: ran.append("x") or 0
    )
    for key in (
        "ED008_REAL_KERNELS",
        "ED008_TARGET_SERVICE",
        "ED008_ENV_ALIAS",
        "ED008_CHAT_PROVIDER",
        "ED008_CHAT_MODEL",
    ):
        monkeypatch.delenv(key, raising=False)
    assert module.main() == 2
    assert ran == []
    out = capsys.readouterr().out
    rows = [json.loads(line) for line in out.splitlines() if line.strip()]
    assert rows and rows[-1].get("turns_started") == 0


def _load_script_module():
    path = Path(__file__).resolve().parent / "ed008_client_disconnect_acceptance.py"
    spec = importlib.util.spec_from_file_location("ed008_script", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _full_script_env(tmp_path) -> dict:
    return {
        "ED008_REAL_KERNELS": "1",
        "ED008_TARGET_SERVICE": "studio",
        "ED008_ENV_ALIAS": "alias-x",
        "ED008_CHAT_PROVIDER": "provider-x",
        "ED008_CHAT_MODEL": "model-x",
        "HOME": str(tmp_path / "home"),
        "AGX_HOME": str(tmp_path / "agx"),
        "OPENAI_API_KEY": "dummy-presence-only",
    }


def test_script_env_gate_missing_cred_starts_no_probe_or_round(
    tmp_path, monkeypatch
):
    module = _load_script_module()
    for name, value in _full_script_env(tmp_path).items():
        monkeypatch.setenv(name, value)
    (tmp_path / "home").mkdir(exist_ok=True)
    (tmp_path / "agx").mkdir(exist_ok=True)
    for cred in (
        "OPENAI_API_KEY",
        "CODEX_ACCESS_TOKEN",
        "ANTHROPIC_API_KEY",
        "OPENCODE_AUTH_CONTENT",
        "OPENCODE_API_KEY",
    ):
        monkeypatch.delenv(cred, raising=False)
    assert module._check_env(dict(os.environ)) == "env_missing"

    probe_calls: list[str] = []
    monkeypatch.setattr(
        CodexAdapter,
        "kernel_version",
        lambda self: probe_calls.append("codex") or "0.167.0",
    )
    monkeypatch.setattr(
        OpenCodeAdapter,
        "kernel_version",
        lambda self: probe_calls.append("opencode") or "1.18.20",
    )
    round_calls: list[str] = []
    monkeypatch.setattr(
        module, "_run_kernel_round", lambda *a, **k: round_calls.append("x") or 0
    )
    assert module.main() == 2
    assert probe_calls == []
    assert round_calls == []


def test_script_isolation_requires_new_empty_roots(tmp_path, monkeypatch):
    module = _load_script_module()
    home = tmp_path / "home"
    agx = tmp_path / "agx"
    home.mkdir()
    agx.mkdir()
    env = {"HOME": str(home), "AGX_HOME": str(agx)}
    assert module._check_isolation(env) is None
    (home / "occupied").write_text("x", encoding="utf-8")
    assert module._check_isolation(env) == "isolation_missing"
    (home / "occupied").unlink()
    same = {"HOME": str(home), "AGX_HOME": str(home)}
    assert module._check_isolation(same) == "isolation_missing"
    missing = {"HOME": str(tmp_path / "nope"), "AGX_HOME": str(agx)}
    assert module._check_isolation(missing) == "isolation_missing"


def test_assess_timing_matrix():
    module = _load_script_module()
    assess = module._assess_timing
    base = dict(
        entered_at=1.0,
        disconnect_at=2.0,
        completed_at=3.0,
        first_event_at=1.5,
        saw_terminal_before_disconnect=False,
        valid_frame_seen=True,
        file_existed_at_disconnect=False,
        inflight_at_disconnect=True,
        drive_error=False,
    )
    # entered < disconnect < completed, valid frame before completion.
    assert assess(**base) == (True, None)
    # Disconnect recorded before the turn actually entered: client
    # intent alone is not observation.
    assert assess(**{**base, "entered_at": 2.0, "disconnect_at": 1.0}) == (
        False,
        None,
    )
    # Buffered transport: valid frame only arrives at completion.
    assert assess(**{**base, "first_event_at": 3.5}) == (
        False,
        "transport_buffered",
    )
    # Terminal already delivered before disconnect: not mid-turn.
    assert assess(**{**base, "saw_terminal_before_disconnect": True}) == (
        False,
        None,
    )
    # No valid progress/text frame was consumed before disconnecting.
    assert assess(**{**base, "valid_frame_seen": False}) == (
        False,
        "frame_missing",
    )
    # Sentinel file already existed at disconnect: not in-flight proof.
    assert assess(**{**base, "file_existed_at_disconnect": True}) == (
        False,
        None,
    )
    # Adapter was not actually in-flight when disconnect delivered.
    assert assess(**{**base, "inflight_at_disconnect": False}) == (
        False,
        None,
    )
    # Drive exception/timeout overrides every timing claim.
    assert assess(**{**base, "drive_error": True}) == (False, "drive_error")


def test_is_valid_progress_frame_cases():
    module = _load_script_module()
    check = module._is_valid_progress_frame
    # Response-start headers / empty chunks are not SSE frames.
    assert check(b"") is False
    assert check(b"data: \n\n") is False
    # Heartbeats alone do not count as progress/text evidence.
    assert (
        check(b'data: {"type": "harness_progress", "harness": "codex"}\n\n')
        is False
    )
    # Real progress/text payloads count.
    assert (
        check(b'data: {"type": "token", "data": {"text": "hi"}}\n\n') is True
    )
    assert (
        check(
            b'data: {"type": "tool_call", "data": {"name": "write"}}\n\n'
        )
        is True
    )
    assert check(b'event: token\ndata: {"type": "text"}\n\n') is False
    assert not check(b'data: {"type":"token","data":{"text":" "}}\n\n')
    assert not check(b'data: {"type":"final","data":{"text":"answer"}}\n\n')
    assert not module._has_terminal_frame(b'data: {"type":"tool_result","data":{"status":"done"}}\n\n')
    assert module._has_terminal_frame(b'data: {"type":"final","data":{"text":"answer"}}\n\n')
    # A terminal-only chunk is not progress evidence either.
    assert check(b'data: {"type": "done", "data": {}}\n\n') is False
    assert check(b"not sse at all") is False


def test_poll_sentinel_row_waits_past_old_rows_and_completion():
    module = _load_script_module()
    old_row = {
        "role": "assistant",
        "content": "previous round answer",
        "metadata": {"harness": "codex", "harness_status": "success"},
    }
    sentinel_row = {
        "role": "assistant",
        "content": "ED008-codex-abc123",
        "metadata": {"harness": "codex", "harness_status": "success"},
    }
    calls = {"n": 0}

    def fetch():
        calls["n"] += 1
        if calls["n"] < 3:
            return [old_row]
        return [old_row, sentinel_row]

    row = module._poll_sentinel_row(
        fetch,
        sentinel="ED008-codex-abc123",
        kernel="codex",
        timeout_s=2.0,
        interval_s=0.01,
    )
    assert row is sentinel_row
    assert calls["n"] >= 3

    def never():
        return [old_row]

    assert (
        module._poll_sentinel_row(
            never,
            sentinel="ED008-codex-abc123",
            kernel="codex",
            timeout_s=0.05,
            interval_s=0.01,
        )
        is None
    )
