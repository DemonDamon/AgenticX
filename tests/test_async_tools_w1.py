#!/usr/bin/env python3
"""W1 async tool dispatch tests (sub-plan 2026-12-10-async-tools-w1-foundation, FR-1..FR-6).

Covers: FR-3 state machine and config resolution, FR-1 disabled-switch sync
path, FR-2 non-blocking placeholder, FR-5 async events, FR-6 marker stripping.

Author: Damon Li
"""
from __future__ import annotations

import asyncio
import json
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
    def test_enabled_defaults_false(self, tmp_path, monkeypatch):
        import agenticx.runtime.async_tasks as mod

        monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(tmp_path / "nope.yaml"))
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
        assert result.startswith("[async_tool_running call_id=")
        assert "tool=bash_exec" in result
        assert "status=running" in result

        call_id = result.split("call_id=", 1)[1].split()[0].rstrip("]")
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
        """AC-5.1: started/completed events reach event_callback with contract fields."""
        store, _ = _patch_async_dispatch(monkeypatch, tmp_path, enabled=True)
        _result, _elapsed, events = _dispatch_slow(store)
        types = [str(e.get("type")) for e in events]
        assert "async_tool.started" in types
        assert "async_tool.completed" in types
        for evt in events:
            data = evt.get("data") or {}
            assert data.get("call_id")
            assert data.get("session_id") == "sess-async-1"
            assert data.get("tool_name") == "bash_exec"
            assert isinstance(data.get("version"), int)


class TestMarkerStripping:
    def test_extract_strips_marker(self):
        """AC-6.1: _async popped from the schema dict and collected by name."""
        from agenticx.cli.agent_tools import _extract_async_tool_config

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
        assert tool_rows[-1]["content"].startswith("[async_tool_running call_id=")
        types = [e["type"] for e in events]
        assert EventType.TOOL_RESULT.value in types
        assert EventType.FINAL.value in types
