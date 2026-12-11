#!/usr/bin/env python3
"""W4 evaluation gate (sub-plan 2026-12-11-async-tools-w4-standardization).

FP1 covers: cancelled event freezing, owner_pid reconcile scoping.
FP2 adds the six end-to-end scenario gates.

Author: Damon Li
"""
from __future__ import annotations

import pytest

from agenticx.runtime.async_tasks import AsyncTaskStore


@pytest.fixture()
def store(tmp_path):
    return AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))


class _Gate:
    async def request_confirm(self, question, context=None):
        return True


def _wire(monkeypatch, tmp_path, fake_unredacted, *, session_touched=True):
    import agenticx.cli.agent_tools as at
    import agenticx.runtime.async_tasks as tasks

    store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
    monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
    monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
    monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", fake_unredacted)
    monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
    monkeypatch.setitem(
        at._ASYNC_TOOL_CONFIG,
        "bash_exec",
        {"long_running": True, "timeout_seconds": 60},
    )
    return store


class TestCancelledEvent:
    def test_cancelled_event_name(self, tmp_path, monkeypatch):
        """FR-1/AC-1.1: user cancel emits async_tool.cancelled, not failed."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession

        received: list[dict] = []

        async def _sink(payload):
            received.append(payload)

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(5)
            return "never"

        store = _wire(monkeypatch, tmp_path, _slow)
        session = StudioSession(session_id="sess-eval-1")
        tasks.register_async_event_sink("sess-eval-1", _sink)
        try:
            async def _run():
                await at.dispatch_tool_async(
                    "bash_exec", {"command": "x", "__tool_call_id": "ev-cx"}, session, confirm_gate=_Gate()
                )
                await at.cancel_async_task("ev-cx", session)
                await _asyncio.sleep(0.3)

            _asyncio.run(_run())
        finally:
            tasks.unregister_async_event_sink("sess-eval-1")
        assert store.get("ev-cx", session_id="sess-eval-1")["status"] == "cancelled"
        types = [str(e.get("type")) for e in received]
        assert "async_tool.cancelled" in types
        assert "async_tool.failed" not in types

    def test_tool_reported_cancel_event(self, tmp_path, monkeypatch):
        """FR-1: a tool returning CANCELLED: text emits the cancelled event."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession

        received: list[dict] = []

        async def _sink(payload):
            received.append(payload)

        async def _cancelled(name, arguments, session, **_kw):
            await _asyncio.sleep(0.1)
            return "CANCELLED: stopped by user"

        store = _wire(monkeypatch, tmp_path, _cancelled)
        session = StudioSession(session_id="sess-eval-2")
        tasks.register_async_event_sink("sess-eval-2", _sink)
        try:
            async def _run():
                await at.dispatch_tool_async(
                    "bash_exec", {"command": "x", "__tool_call_id": "ev-tc"}, session, confirm_gate=_Gate()
                )
                await _asyncio.sleep(0.5)

            _asyncio.run(_run())
        finally:
            tasks.unregister_async_event_sink("sess-eval-2")
        assert store.get("ev-tc", session_id="sess-eval-2")["status"] == "cancelled"
        types = [str(e.get("type")) for e in received]
        assert "async_tool.cancelled" in types


class TestOwnerPidReconcile:
    def test_reconcile_pid_scoping(self, store, monkeypatch):
        """FR-2/AC-2.1: only dead-owner running records are reconciled."""
        import os

        import agenticx.runtime.async_tasks as tasks

        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)

        def _running(call_id, owner_pid):
            rec = store.create(
                call_id=call_id,
                session_id="sess-eval-pid",
                tool_name="fake_slow_tool",
                tool_args_snapshot={},
                timeout_seconds=600,
            )
            store.transition(call_id, "running", session_id="sess-eval-pid")
            records = store._load_session("sess-eval-pid")
            records[call_id]["owner_pid"] = owner_pid
            store._save_session("sess-eval-pid", records)
            return rec

        dead_pid = 999_999
        _running("dead-owner", dead_pid)
        _running("self-owner", os.getpid())
        _running("no-owner", None)

        handled = store.reconcile_orphans(set())
        assert handled == ["dead-owner"]
        assert store.get("dead-owner", session_id="sess-eval-pid")["status"] == "failed"
        assert store.get("dead-owner", session_id="sess-eval-pid")["error_code"] == "async_call_worker_lost"
        assert store.get("self-owner", session_id="sess-eval-pid")["status"] == "running"
        assert store.get("no-owner", session_id="sess-eval-pid")["status"] == "running"

    def test_create_records_owner_pid(self, store):
        rec = store.create(
            call_id="pid-1",
            session_id="sess-eval-pid2",
            tool_name="fake_slow_tool",
            tool_args_snapshot={},
        )
        import os

        assert rec["owner_pid"] == os.getpid()
