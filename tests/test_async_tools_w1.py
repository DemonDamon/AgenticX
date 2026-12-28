#!/usr/bin/env python3
"""W1 async tool dispatch tests (sub-plan 2026-12-10-async-tools-w1-foundation, FR-1..FR-6).

Covers: FR-3 state machine and config resolution, FR-1 disabled-switch sync
path, FR-2 non-blocking placeholder, FR-5 async events, FR-6 marker stripping.

Author: Damon Li
"""
from __future__ import annotations

import asyncio
import json
import re
import time

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.runtime.async_tasks import (
    AsyncTaskStore,
    AsyncTaskTransitionError,
    _resolve_async_tools_default_timeout,
    _resolve_async_tools_enabled,
    _resolve_async_tools_timeout,
    register_tool_timeout,
)


@pytest.fixture()
def store(tmp_path):
    return AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))


def _placeholder_call_id(text: str) -> str:
    """Extract call_id from either W2 placeholder shape."""
    match = re.search(r"(?:call_id| id)=([0-9a-fA-F_\-]+)", text)
    assert match, text
    return match.group(1)


def _create(store, call_id="call-1", **kw):
    return store.create(
        call_id=call_id,
        session_id="sess-1",
        tool_name="fake_slow_tool",
        tool_args_snapshot={"x": 1},
        **kw,
    )


class TestStateMachine:
    def test_create_defaults_pending_version_1(self, store):
        rec = _create(store)
        assert rec["status"] == "pending"
        assert rec["version"] == 1
        assert rec["call_id"] == "call-1"
        assert rec["session_id"] == "sess-1"
        assert store.get("call-1")["tool_name"] == "fake_slow_tool"
        assert store.get("nonexistent") is None

    def test_legal_transitions(self, store):
        _create(store)
        store.transition("call-1", "running")
        assert store.get("call-1")["status"] == "running"
        assert store.get("call-1")["version"] == 2
        store.transition("call-1", "succeeded", result_snapshot={"ok": True})
        rec = store.get("call-1")
        assert rec["status"] == "succeeded"
        assert rec["version"] == 3
        assert rec["result_snapshot"] == {"ok": True}

    def test_rejects_illegal_transition(self, store):
        """AC-3.1: running -> pending must raise async_call_invalid_transition."""
        _create(store)
        store.transition("call-1", "running")
        with pytest.raises(AsyncTaskTransitionError) as excinfo:
            store.transition("call-1", "pending")
        assert excinfo.value.code == "async_call_invalid_transition"
        rec = store.get("call-1")
        assert rec["status"] == "running"
        assert rec["version"] == 2

    def test_terminal_state_rejects_further_transition(self, store):
        _create(store)
        store.transition("call-1", "cancelled")
        with pytest.raises(AsyncTaskTransitionError):
            store.transition("call-1", "running")
        assert store.get("call-1")["status"] == "cancelled"

    def test_save_result_sets_succeeded(self, store):
        _create(store)
        store.transition("call-1", "running")
        store.save_result("call-1", {"output": "done"})
        rec = store.get("call-1")
        assert rec["status"] == "succeeded"
        assert rec["result_snapshot"] == {"output": "done"}
        assert rec["finished_at"]

    def test_list_active_only_unfinished(self, store):
        _create(store, "call-1")
        _create(store, "call-2")
        store.transition("call-1", "running")
        store.transition("call-2", "cancelled")
        active = store.list_active("sess-1")
        assert {r["call_id"] for r in active} == {"call-1"}
        assert store.list_active("other-session") == []


class TestConfigResolution:
    def test_enabled_defaults_true(self, tmp_path, monkeypatch):
        import agenticx.runtime.async_tasks as mod

        monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(tmp_path / "nope.yaml"))
        monkeypatch.setattr(mod.ConfigManager, "PROJECT_CONFIG_PATH", str(tmp_path / "nope2.yaml"))
        assert _resolve_async_tools_enabled() is True

    def test_enabled_false_from_config(self, tmp_path, monkeypatch):
        import agenticx.runtime.async_tasks as mod

        cfg = tmp_path / "config.yaml"
        cfg.write_text("async_tools:\n  enabled: false\n", encoding="utf-8")
        monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(cfg))
        monkeypatch.setattr(mod.ConfigManager, "PROJECT_CONFIG_PATH", str(tmp_path / "nope2.yaml"))
        assert _resolve_async_tools_enabled() is False

    def test_enabled_true_from_config(self, tmp_path, monkeypatch):
        import agenticx.runtime.async_tasks as mod

        cfg = tmp_path / "config.yaml"
        cfg.write_text("async_tools:\n  enabled: true\n", encoding="utf-8")
        monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(cfg))
        monkeypatch.setattr(mod.ConfigManager, "PROJECT_CONFIG_PATH", str(tmp_path / "nope2.yaml"))
        assert _resolve_async_tools_enabled() is True

    def test_default_timeout_600(self, tmp_path, monkeypatch):
        import agenticx.runtime.async_tasks as mod

        monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(tmp_path / "nope.yaml"))
        monkeypatch.setattr(mod.ConfigManager, "PROJECT_CONFIG_PATH", str(tmp_path / "nope2.yaml"))
        assert _resolve_async_tools_default_timeout() == 600
        assert _resolve_async_tools_timeout("unknown_tool") == 600

    def test_tool_timeout_override(self, tmp_path, monkeypatch):
        import agenticx.runtime.async_tasks as mod

        monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(tmp_path / "nope.yaml"))
        monkeypatch.setattr(mod.ConfigManager, "PROJECT_CONFIG_PATH", str(tmp_path / "nope2.yaml"))
        register_tool_timeout("fake_slow_tool", 42)
        assert _resolve_async_tools_timeout("fake_slow_tool") == 42
        register_tool_timeout("fake_slow_tool", 0)
        assert _resolve_async_tools_timeout("fake_slow_tool") == 600


async def _fake_slow_unredacted(name, arguments, session, **_kwargs):
    await asyncio.sleep(2)
    return "fake-done"


def _patch_async_dispatch(monkeypatch, tmp_path, *, enabled: bool, marked: bool = True):
    """Wire the dispatch layer to a tmp store and toggle the async switch.

    The unredacted implementation is replaced with a controlled slow fake so
    blocking behaviour is measured at the interception layer, independent of
    any real tool's execution semantics.
    """
    import agenticx.cli.agent_tools as at
    import agenticx.runtime.async_tasks as tasks

    store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
    monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
    monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _fake_slow_unredacted)
    monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: enabled)
    registered = tasks.register_tool_timeout
    if marked:
        monkeypatch.setitem(
            at._ASYNC_TOOL_CONFIG,
            "bash_exec",
            {"long_running": True, "timeout_seconds": 30},
        )
    return store, registered


class _ApproveGate:
    async def request_confirm(self, question, context=None):
        return True


def _dispatch_slow(enabled_store):
    """Run one bash_exec sleep dispatch inside a single event loop."""
    import agenticx.cli.agent_tools as at

    session = StudioSession(session_id="sess-async-1")
    events: list[dict] = []

    async def _cb(payload):
        events.append(payload)

    async def _run():
        started = time.monotonic()
        result = await at.dispatch_tool_async(
            "bash_exec",
            {"command": "sleep 2 && echo done"},
            session,
            confirm_gate=_ApproveGate(),
            event_callback=_cb,
        )
        elapsed = time.monotonic() - started
        await asyncio.sleep(3)
        return result, elapsed

    result, elapsed = asyncio.run(_run())
    return result, elapsed, events


class TestDispatchInterception:
    def test_marked_tool_returns_running_placeholder_without_blocking(self, tmp_path, monkeypatch):
        """AC-2.1: marked slow tool returns placeholder fast; store ends succeeded."""
        store, _ = _patch_async_dispatch(monkeypatch, tmp_path, enabled=True)
        result, elapsed, _events = _dispatch_slow(store)
        assert elapsed < 0.5
        assert result.startswith(("[async_tool_running ", "[async-tool-running "))
        assert "tool=bash_exec" in result
        assert "status=running" in result

        call_id = _placeholder_call_id(result)
        rec = store.get(call_id)
        assert rec is not None
        assert rec["status"] == "succeeded"
        assert rec["result_snapshot"] == "fake-done"

    def test_disabled_switch_keeps_sync_path(self, tmp_path, monkeypatch):
        """AC-1.1: switch off -> sync path, no store record."""
        store, _ = _patch_async_dispatch(monkeypatch, tmp_path, enabled=False)
        result, elapsed, _events = _dispatch_slow(store)
        assert result == "fake-done"
        assert elapsed >= 1.5
        assert store.list_active("sess-async-1") == []
        assert not (tmp_path / "async_tasks" / "sess-async-1.json").exists()

    def test_async_events_emitted(self, tmp_path, monkeypatch):
        """AC-5.1 (routed): started via callback, completed via hub sink."""
        import agenticx.runtime.async_tasks as tasks

        store, _ = _patch_async_dispatch(monkeypatch, tmp_path, enabled=True)
        sink_events: list[dict] = []

        async def _sink(payload):
            sink_events.append(payload)

        tasks.register_async_event_sink("sess-async-1", _sink)
        try:
            _result, _elapsed, events = _dispatch_slow(store)
        finally:
            tasks.unregister_async_event_sink("sess-async-1")
        callback_types = [str(e.get("type")) for e in events]
        assert "async_tool.started" in callback_types
        assert "async_tool.completed" not in callback_types
        sink_types = [str(e.get("type")) for e in sink_events]
        assert "async_tool.completed" in sink_types
        for evt in events + sink_events:
            data = evt.get("data") or {}
            assert data.get("call_id")
            assert data.get("session_id") == "sess-async-1"
            assert data.get("tool_name") == "bash_exec"
            assert isinstance(data.get("version"), int)


class TestMarkerStripping:
    def test_extract_strips_marker(self):
        """AC-6.1: _async popped from the schema dict and collected by name."""
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.agent_tools import _extract_async_tool_config

        saved_timeouts = dict(tasks._TOOL_TIMEOUT_OVERRIDES)
        try:
            tools = [
                {
                    "type": "function",
                    "function": {"name": "fake_tool"},
                    "_async": {"long_running": True, "timeout_seconds": 42},
                },
                {"type": "function", "function": {"name": "plain_tool"}},
            ]
            cfg = _extract_async_tool_config(tools)
            assert cfg["fake_tool"] == {"long_running": True, "timeout_seconds": 42}
            assert "_async" not in json.dumps(tools)
        finally:
            tasks._TOOL_TIMEOUT_OVERRIDES.clear()
            tasks._TOOL_TIMEOUT_OVERRIDES.update(saved_timeouts)

    def test_real_studio_tools_have_no_marker_leak(self):
        from agenticx.cli.agent_tools import STUDIO_TOOLS

        assert "_async" not in json.dumps(STUDIO_TOOLS)


class _FakeResponse:
    def __init__(self, content: str, tool_calls):
        self.content = content
        self.tool_calls = tool_calls


class _ToolThenFinalLLM:
    def __init__(self) -> None:
        self.calls = 0

    def invoke(self, *_args, **_kwargs):
        self.calls += 1
        if self.calls == 1:
            return _FakeResponse(
                "need tool",
                [
                    {
                        "id": "call-1",
                        "type": "function",
                        "function": {"name": "bash_exec", "arguments": {"command": "sleep 2"}},
                    }
                ],
            )
        return _FakeResponse("done", [])

    def stream(self, *_args, **_kwargs):
        yield "done"


async def _collect(runtime, session, text):
    items = []
    async for event in runtime.run_turn(text, session):
        items.append({"type": event.type, "data": event.data, "agent_id": event.agent_id})
    return items


class TestReviewFixes:
    """Regression cases from the independent review of 57305b56cf.

    High-1: completed/failed events must reach the session hub sink, not
    only the discarded per-call queue. High-2: finalization failures must
    not strand a task in running. Mediums: audit on rejected transitions,
    duplicate create, error-string classification, corrupt-file handling,
    synchronized result sanitization.
    """

    def _patch_with_fake(self, monkeypatch, tmp_path, fake_result="fake-done"):
        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        async def _fake_unredacted(name, arguments, session, **_kwargs):
            await asyncio.sleep(0.2)
            if isinstance(fake_result, Exception):
                raise fake_result
            return fake_result

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _fake_unredacted)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        monkeypatch.setitem(
            at._ASYNC_TOOL_CONFIG,
            "bash_exec",
            {"long_running": True, "timeout_seconds": 30},
        )
        return store

    def _run_dispatch_and_wait(self, sink_events):
        import agenticx.cli.agent_tools as at

        session = StudioSession(session_id="sess-fix-1")

        async def _run():
            result = await at.dispatch_tool_async(
                "bash_exec",
                {"command": "sleep 0.2"},
                session,
                confirm_gate=_ApproveGate(),
            )
            await asyncio.sleep(1)
            return result

        return asyncio.run(_run())

    def test_completed_event_reaches_hub_sink(self, tmp_path, monkeypatch):
        """High-1: the session hub sink receives async_tool.completed."""
        import agenticx.runtime.async_tasks as tasks

        store = self._patch_with_fake(monkeypatch, tmp_path)
        received: list[dict] = []

        async def _sink(payload):
            received.append(payload)

        tasks.register_async_event_sink("sess-fix-1", _sink)
        try:
            result = self._run_dispatch_and_wait(received)
        finally:
            tasks.unregister_async_event_sink("sess-fix-1")
        assert result.startswith(("[async_tool_running ", "[async-tool-running "))
        types = [str(e.get("type")) for e in received]
        assert "async_tool.completed" in types
        done = next(e for e in received if e.get("type") == "async_tool.completed")
        assert done["data"]["session_id"] == "sess-fix-1"
        assert done["data"]["tool_name"] == "bash_exec"
        call_id = _placeholder_call_id(result)
        assert store.get(call_id)["status"] == "succeeded"

    def test_error_string_classified_failed(self, tmp_path, monkeypatch):
        """Medium-5: an ERROR:-prefixed tool result is failed, not succeeded."""
        import agenticx.runtime.async_tasks as tasks

        store = self._patch_with_fake(monkeypatch, tmp_path, fake_result="ERROR: nope")
        received: list[dict] = []

        async def _sink(payload):
            received.append(payload)

        tasks.register_async_event_sink("sess-fix-1", _sink)
        try:
            result = self._run_dispatch_and_wait(received)
        finally:
            tasks.unregister_async_event_sink("sess-fix-1")
        call_id = _placeholder_call_id(result)
        rec = store.get(call_id)
        assert rec["status"] == "failed"
        assert rec["error_code"] == "tool_returned_error"
        assert any(e.get("type") == "async_tool.failed" for e in received)

    def test_raising_tool_classified_failed_with_sink_event(self, tmp_path, monkeypatch):
        """High-2 companion: a raising tool lands failed with an event."""
        import agenticx.runtime.async_tasks as tasks

        store = self._patch_with_fake(monkeypatch, tmp_path, fake_result=RuntimeError("boom"))
        received: list[dict] = []

        async def _sink(payload):
            received.append(payload)

        tasks.register_async_event_sink("sess-fix-1", _sink)
        try:
            result = self._run_dispatch_and_wait(received)
        finally:
            tasks.unregister_async_event_sink("sess-fix-1")
        call_id = _placeholder_call_id(result)
        rec = store.get(call_id)
        assert rec["status"] == "failed"
        assert rec["error_code"] == "async_tool_exception"
        assert "boom" in (rec["error_message"] or "")

    def test_finalize_failure_not_stranded_running(self, tmp_path, monkeypatch):
        """High-2: if save_result raises, the task is still finalized as failed."""
        store = self._patch_with_fake(monkeypatch, tmp_path)

        def _exploding_save(call_id, result_snapshot, **_kw):
            raise OSError("disk full")

        monkeypatch.setattr(store, "save_result", _exploding_save)
        result = self._run_dispatch_and_wait([])
        call_id = _placeholder_call_id(result)
        rec = store.get(call_id)
        assert rec["status"] == "failed"

    def test_result_sanitized_before_store(self, tmp_path, monkeypatch):
        """Medium-4: the same sanitizers as the sync path run before save."""
        import agenticx.cli.agent_tools as at

        store = self._patch_with_fake(monkeypatch, tmp_path, fake_result="raw-secret-text")
        calls: list[str] = []

        def _fake_redact(text, **_kw):
            calls.append("redact")
            return "REDACTED-OUTPUT"

        def _fake_sanitize(name, text, **_kw):
            calls.append("sanitize")
            return text

        monkeypatch.setattr(at, "redact_text", _fake_redact)
        monkeypatch.setattr(at.studio_safety, "sanitize_output", _fake_sanitize)
        result = self._run_dispatch_and_wait([])
        call_id = _placeholder_call_id(result)
        assert calls == ["redact", "sanitize"]
        assert store.get(call_id)["result_snapshot"] == "REDACTED-OUTPUT"

    def test_audit_written_on_rejected_transition(self, store):
        """Medium-1: rejected transitions append an audit row (C-03)."""
        import json as _json
        import os

        _create(store)
        with pytest.raises(AsyncTaskTransitionError):
            store.transition("call-1", "succeeded")
        audit_path = os.path.join(store._base_dir, "audit.jsonl")
        rows = [_json.loads(line) for line in open(audit_path, encoding="utf-8")]
        rejected = [r for r in rows if r["to_status"] == "succeeded"]
        assert rejected
        assert rejected[-1]["from_status"] == "pending"

    def test_duplicate_create_rejected(self, store):
        """Medium-6: re-creating an existing call_id must not clobber it."""
        _create(store)
        with pytest.raises(Exception) as excinfo:
            _create(store)
        assert getattr(excinfo.value, "code", "") == "async_call_exists"
        assert store.get("call-1")["status"] == "pending"
        assert store.get("call-1")["version"] == 1

    def test_corrupt_file_not_wiped(self, tmp_path, store):
        """Medium-2: a corrupt session file is backed up, never silently wiped."""
        import glob as _glob
        import os

        sess_file = tmp_path / "async_tasks" / "sess-1.json"
        sess_file.parent.mkdir(parents=True, exist_ok=True)
        sess_file.write_text("{broken json", encoding="utf-8")
        assert store.get("call-1") is None
        backups = _glob.glob(str(tmp_path / "async_tasks" / "sess-1.json.corrupt-*"))
        assert backups
        _create(store, "call-9")
        assert _glob.glob(str(tmp_path / "async_tasks" / "sess-1.json.corrupt-*"))

    def test_unreadable_session_is_not_replaced(self, tmp_path, store, monkeypatch):
        import builtins
        import errno

        _create(store)
        store.transition("call-1", "running")
        store.save_result("call-1", {"ok": True})
        sess_file = tmp_path / "async_tasks" / "sess-1.json"
        before = sess_file.read_bytes()
        real_open = builtins.open

        def failing_read(path, mode="r", *args, **kwargs):
            if str(path) == str(sess_file) and mode == "r":
                raise OSError(errno.EIO, "injected read failure")
            return real_open(path, mode, *args, **kwargs)

        with monkeypatch.context() as mp:
            mp.setattr(builtins, "open", failing_read)
            with pytest.raises(OSError, match="injected read failure"):
                _create(store, "call-2")

        assert sess_file.read_bytes() == before
        assert store.get("call-1")["result_snapshot"] == {"ok": True}
        _create(store, "call-2")
        assert store.get("call-1")["status"] == "succeeded"
        assert store.get("call-2")["status"] == "pending"

    def test_failed_quarantine_preserves_corrupt_session(self, tmp_path, store, monkeypatch):
        import shutil

        sess_file = tmp_path / "async_tasks" / "sess-1.json"
        sess_file.parent.mkdir(parents=True)
        original = b"{broken json"
        sess_file.write_bytes(original)

        def failing_move(*args, **kwargs):
            raise OSError("injected quarantine failure")

        with monkeypatch.context() as mp:
            mp.setattr(shutil, "move", failing_move)
            with pytest.raises(OSError, match="injected quarantine failure"):
                _create(store, "call-2")

        assert sess_file.read_bytes() == original
        _create(store, "call-2")
        backups = list(sess_file.parent.glob("sess-1.json.corrupt-*"))
        assert len(backups) == 1
        assert backups[0].read_bytes() == original
        assert store.get("call-2")["status"] == "pending"

    def test_transition_field_whitelist(self, store):
        """Low-3: identity fields cannot be overwritten via transition fields."""
        _create(store)
        with pytest.raises((TypeError, ValueError)):
            store.transition("call-1", "running", tool_name="hijacked")
        assert store.get("call-1")["tool_name"] == "fake_slow_tool"
        # session_id is a legitimate locator parameter (not a writable
        # field): targeting the owning session works and never reassigns
        # the record.
        store.transition("call-1", "running", session_id="sess-1")
        assert store.get("call-1")["session_id"] == "sess-1"

    def test_empty_session_id_rejected(self, store):
        """Low-4: empty session_id must not create a shared bucket file."""
        with pytest.raises(ValueError):
            store.create(
                call_id="call-x",
                session_id="",
                tool_name="fake_slow_tool",
                tool_args_snapshot={},
            )

    def test_terminal_event_after_hub_close_still_delivered(self, tmp_path, monkeypatch):
        """Review N-1 variant B: terminal event after turn-end hub close.

        The sink must re-ensure the hub on every emit (hubs are per-turn
        and get closed/replaced between turns) instead of capturing a
        stale hub instance; unregister only happens on session delete.
        """
        from agenticx.studio.session_manager import _make_async_hub_sink

        published: list = []
        ensure_calls: list[str] = []

        class _FakeHub:
            def __init__(self, closed):
                self.closed = closed

            async def publish(self, event):
                published.append(event)
                return len(published)

        class _FakeManager:
            def __init__(self):
                self._hub = _FakeHub(closed=True)
                self._ensure_count = 0

            def ensure_event_hub(self, session_id):
                ensure_calls.append(session_id)
                self._ensure_count += 1
                if self._ensure_count == 1:
                    return self._hub
                self._hub = _FakeHub(closed=False)
                return self._hub

        manager = _FakeManager()
        sink = _make_async_hub_sink(manager, "sess-fix-1")
        payload = {
            "type": "async_tool.completed",
            "data": {"call_id": "c1", "session_id": "sess-fix-1", "tool_name": "bash_exec", "version": 3, "agent_id": "avatar-x"},
        }
        asyncio.run(sink(payload))
        assert published, "terminal event must be republished through a revived hub"
        assert published[0].type == "async_tool.completed"
        assert published[0].data["agent_id"] == "avatar-x"
        assert ensure_calls == ["sess-fix-1"]


class TestMainLoopIntegration:
    def test_placeholder_enters_tool_message_and_turn_completes(self, tmp_path, monkeypatch):
        """AC-4.1: the placeholder lands as an ordinary tool message; the turn finishes."""
        from agenticx.runtime import AgentRuntime
        from agenticx.runtime.events import EventType

        _patch_async_dispatch(monkeypatch, tmp_path, enabled=True)
        runtime = AgentRuntime(_ToolThenFinalLLM(), _ApproveGate())
        session = StudioSession(session_id="sess-async-1")
        events = asyncio.run(_collect(runtime, session, "do it"))

        tool_rows = [row for row in session.chat_history if row.get("role") == "tool"]
        assert tool_rows
        assert tool_rows[-1]["content"].startswith(("[async_tool_running ", "[async-tool-running "))
        types = [e["type"] for e in events]
        assert EventType.TOOL_RESULT.value in types
        assert EventType.FINAL.value in types
