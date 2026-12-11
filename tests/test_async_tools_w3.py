#!/usr/bin/env python3
"""W3 governance tests (sub-plan 2026-12-11-async-tools-w3-governance).

FP1 covers the truth-store governance methods: sweep expiry, orphan
reconcile, terminal GC.
FP2 (dispatch handles / cancel / retry) cases live in TestDispatchGovernance.

Author: Damon Li
"""
from __future__ import annotations

import pytest

from agenticx.runtime.async_tasks import AsyncTaskStore


@pytest.fixture()
def store(tmp_path):
    return AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))


def _make(store, call_id, *, status="pending", deadline_past=False, finished_past=False):
    store.create(
        call_id=call_id,
        session_id="sess-gov-1",
        tool_name="fake_slow_tool",
        tool_args_snapshot={},
        timeout_seconds=600,
    )
    if status != "pending":
        store.transition(call_id, "running", session_id="sess-gov-1")
        if status != "running":
            store.transition(call_id, status, session_id="sess-gov-1")
    records = store._load_session("sess-gov-1")
    rec = records[call_id]
    if deadline_past:
        rec["deadline_at"] = "2000-01-01T00:00:00+00:00"
    if finished_past:
        rec["finished_at"] = "2000-01-01T00:00:00+00:00"
    records[call_id] = rec
    store._save_session("sess-gov-1", records)
    return rec


class TestGovernanceStore:
    def test_sweep_expires_overdue_tasks(self, store):
        """FR-1/AC-1.1: overdue pending and running both land timed_out."""
        _make(store, "call-p", deadline_past=True)
        _make(store, "call-r", status="running", deadline_past=True)
        _make(store, "call-live", status="running")
        expired = store.sweep_expired()
        assert {cid for cid, _sid in expired} == {"call-p", "call-r"}
        assert store.get("call-p")["status"] == "timed_out"
        assert store.get("call-p")["error_code"] == "async_call_timeout"
        assert store.get("call-r")["status"] == "timed_out"
        assert store.get("call-live")["status"] == "running"

    def test_reconcile_orphans(self, store, monkeypatch):
        """FR-4/AC-4.1: running without a live handle becomes worker_lost."""
        import agenticx.runtime.async_tasks as tasks

        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        _make(store, "call-orphan", status="running")
        _make(store, "call-alive", status="running")
        # W4: reconcile only touches records whose owner pid is dead;
        # simulate a prior process by stamping a dead pid on the orphan.
        records = store._load_session("sess-gov-1")
        records["call-orphan"]["owner_pid"] = 999_999
        store._save_session("sess-gov-1", records)
        handled = store.reconcile_orphans({"call-alive"})
        assert handled == ["call-orphan"]
        rec = store.get("call-orphan")
        assert rec["status"] == "failed"
        assert rec["error_code"] == "async_call_worker_lost"
        assert store.get("call-alive")["status"] == "running"

    def test_gc_terminal_purges_expired(self, store):
        """FR-5/AC-5.1: only expired terminal records are purged."""
        _make(store, "call-old", status="succeeded", finished_past=True)
        _make(store, "call-fresh", status="succeeded")
        _make(store, "call-live", status="running")
        purged = store.gc_terminal()
        assert purged == 1
        assert store.get("call-old") is None
        assert store.get("call-fresh") is not None
        assert store.get("call-live") is not None
        import json as _json
        import os

        rows = [_json.loads(line) for line in open(os.path.join(store._base_dir, "audit.jsonl"), encoding="utf-8")]
        assert any(r.get("to_status") == "purged" for r in rows)


class _Gate:
    async def request_confirm(self, question, context=None):
        return True


def _wire_governance(monkeypatch, tmp_path, fake_unredacted, *, max_retries=0):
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
        {"long_running": True, "timeout_seconds": 60, "max_retries": max_retries},
    )
    if max_retries:
        monkeypatch.setitem(tasks._TOOL_MAX_RETRIES, "bash_exec", max_retries)
    return store


class TestDispatchGovernance:
    def test_cancel_running_task(self, tmp_path, monkeypatch):
        """FR-2/AC-2.1: handle cancel lands cancelled; idempotent after."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(5)
            return "done"

        store = _wire_governance(monkeypatch, tmp_path, _slow)
        session = StudioSession(session_id="sess-gov-2")

        async def _run():
            result = await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "cancel-1"}, session, confirm_gate=_Gate()
            )
            assert "cancel-1" in result
            rec = await at.cancel_async_task("cancel-1", session)
            await _asyncio.sleep(0.3)
            return rec

        _asyncio.run(_run())
        final = store.get("cancel-1", session_id="sess-gov-2")
        assert final["status"] == "cancelled"

    def test_cancel_unknown_and_mismatch(self, tmp_path, monkeypatch):
        """FR-2: unknown id and foreign session raise the frozen codes."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(0.2)
            return "done"

        store = _wire_governance(monkeypatch, tmp_path, _slow)
        sess_a = StudioSession(session_id="sess-gov-3a")
        sess_b = StudioSession(session_id="sess-gov-3b")

        async def _run():
            await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "own-1"}, sess_a, confirm_gate=_Gate()
            )

        _asyncio.run(_run())
        with pytest.raises(Exception) as unknown:
            _asyncio.run(at.cancel_async_task("ghost-1", sess_a))
        assert unknown.value.code == "async_call_not_found"
        with pytest.raises(Exception) as mismatch:
            _asyncio.run(at.cancel_async_task("own-1", sess_b))
        assert mismatch.value.code == "async_call_session_mismatch"

    def test_transient_failure_retries_same_call(self, tmp_path, monkeypatch):
        """FR-3/AC-3.1: whitelisted transient errors retry on the same call_id."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession

        calls = {"n": 0}

        async def _flaky(name, arguments, session, **_kw):
            calls["n"] += 1
            if calls["n"] < 3:
                raise TimeoutError("timed out")
            return "finally-ok"

        store = _wire_governance(monkeypatch, tmp_path, _flaky, max_retries=2)
        session = StudioSession(session_id="sess-gov-4")

        async def _run():
            await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "retry-1"}, session, confirm_gate=_Gate()
            )
            await _asyncio.sleep(0.5)

        _asyncio.run(_run())
        assert calls["n"] == 3
        rec = store.get("retry-1", session_id="sess-gov-4")
        assert rec["status"] == "succeeded"
        assert rec["result_snapshot"] == "finally-ok"

    def test_business_failure_not_retried(self, tmp_path, monkeypatch):
        """FR-3: ERROR: text failures execute exactly once."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession

        calls = {"n": 0}

        async def _err(name, arguments, session, **_kw):
            calls["n"] += 1
            return "ERROR: bad input"

        store = _wire_governance(monkeypatch, tmp_path, _err, max_retries=3)
        session = StudioSession(session_id="sess-gov-5")

        async def _run():
            await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "biz-1"}, session, confirm_gate=_Gate()
            )
            await _asyncio.sleep(0.5)

        _asyncio.run(_run())
        assert calls["n"] == 1
        assert store.get("biz-1", session_id="sess-gov-5")["status"] == "failed"

    def test_caller_context_recorded(self, tmp_path, monkeypatch):
        """FR-6/AC-6.1: caller_context carries session and agent."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession

        async def _quick(name, arguments, session, **_kw):
            await _asyncio.sleep(0.1)
            return "done"

        store = _wire_governance(monkeypatch, tmp_path, _quick)
        session = StudioSession(session_id="sess-gov-6")

        async def _run():
            await at.dispatch_tool_async(
                "bash_exec",
                {"command": "x", "__tool_call_id": "ctx-1", "__agent_id": "avatar-9"},
                session,
                confirm_gate=_Gate(),
            )
            await _asyncio.sleep(0.3)

        _asyncio.run(_run())
        rec = store.get("ctx-1", session_id="sess-gov-6")
        assert rec["caller_context"] == {"session_id": "sess-gov-6", "agent_id": "avatar-9"}


def _seed_placeholder(store, session_id="sess-wm-1", call_id="wm-1"):
    """Create a running task plus placeholder rows in all three views."""
    from agenticx.cli.studio import StudioSession

    session = StudioSession(session_id=session_id)
    store.create(
        call_id=call_id,
        session_id=session_id,
        tool_name="bash_exec",
        tool_args_snapshot={"command": "sleep 30"},
        timeout_seconds=600,
    )
    store.transition(call_id, "running", session_id=session_id)
    placeholder = f"[async-tool-running id={call_id} tool=bash_exec status=running; awaiting final result]"
    messages = [
        {"role": "user", "content": "go"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": call_id, "function": {"name": "bash_exec"}}]},
        {"role": "tool", "tool_call_id": call_id, "name": "bash_exec", "content": placeholder},
    ]
    session.agent_messages = [dict(m) for m in messages]
    session.chat_history = [dict(m) for m in messages]
    return session, messages


def _patch_ratio(monkeypatch, ratio):
    from agenticx.runtime import AgentRuntime

    monkeypatch.setattr(AgentRuntime, "_watermark_ratio", lambda self, m, s: ratio)


class TestWatermark:
    def test_watermark_downgrades_to_card(self, tmp_path, monkeypatch):
        """FR-1: warn-level ratio rewrites placeholders to the card form."""
        store = _wire_governance(
            monkeypatch, tmp_path, _slow_placeholder, max_retries=0
        )
        from agenticx.runtime import AgentRuntime

        _patch_ratio(monkeypatch, 0.75)
        session, messages = _seed_placeholder(store)
        runtime = AgentRuntime(_GateLLM(), _Gate())
        runtime._collect_async_results(session, messages)
        row = next(m for m in messages if m.get("tool_call_id") == "wm-1")
        assert row["content"] == "[async-tool-card id=wm-1 tool=bash_exec status=running]"
        chat_row = next(r for r in session.chat_history if r.get("tool_call_id") == "wm-1")
        assert chat_row["content"] == row["content"]

    def test_watermark_downgrades_to_one_line(self, tmp_path, monkeypatch):
        """FR-2: critical ratio collapses placeholders to one line."""
        store = _wire_governance(monkeypatch, tmp_path, _slow_placeholder)
        from agenticx.runtime import AgentRuntime

        _patch_ratio(monkeypatch, 0.9)
        session, messages = _seed_placeholder(store)
        runtime = AgentRuntime(_GateLLM(), _Gate())
        runtime._collect_async_results(session, messages)
        row = next(m for m in messages if m.get("tool_call_id") == "wm-1")
        assert row["content"] == "[async-tool-pending id=wm-1 status=running]"

    def test_downgrade_is_one_way(self, tmp_path, monkeypatch):
        """FR-2: a later low ratio does not restore the placeholder shape."""
        store = _wire_governance(monkeypatch, tmp_path, _slow_placeholder)
        from agenticx.runtime import AgentRuntime

        session, messages = _seed_placeholder(store)
        runtime = AgentRuntime(_GateLLM(), _Gate())
        _patch_ratio(monkeypatch, 0.9)
        runtime._collect_async_results(session, messages)
        _patch_ratio(monkeypatch, 0.1)
        runtime._collect_async_results(session, messages)
        row = next(m for m in messages if m.get("tool_call_id") == "wm-1")
        assert row["content"] == "[async-tool-pending id=wm-1 status=running]"

    def test_refill_matches_downgraded_placeholder(self, tmp_path, monkeypatch):
        """FR-3: terminal refill still matches a downgraded placeholder."""
        store = _wire_governance(monkeypatch, tmp_path, _slow_placeholder)
        from agenticx.runtime import AgentRuntime

        _patch_ratio(monkeypatch, 0.9)
        session, messages = _seed_placeholder(store)
        runtime = AgentRuntime(_GateLLM(), _Gate())
        runtime._collect_async_results(session, messages)
        row = next(m for m in messages if m.get("tool_call_id") == "wm-1")
        assert row["content"].startswith("[async-tool-pending ")

        store.save_result("wm-1", "late-result", session_id="sess-wm-1")
        _patch_ratio(monkeypatch, 0.1)
        runtime._collect_async_results(session, messages)
        assert row["content"] == "late-result"

    def test_watermark_disabled_keeps_shape(self, tmp_path, monkeypatch):
        """FR-4: watermark.enabled=false keeps the original placeholder."""
        store = _wire_governance(monkeypatch, tmp_path, _slow_placeholder)
        import agenticx.runtime.async_tasks as tasks
        from agenticx.runtime import AgentRuntime

        monkeypatch.setattr(tasks, "_resolve_watermark_config", lambda: (False, 0.7, 0.85))
        _patch_ratio(monkeypatch, 0.95)
        session, messages = _seed_placeholder(store)
        runtime = AgentRuntime(_GateLLM(), _Gate())
        runtime._collect_async_results(session, messages)
        row = next(m for m in messages if m.get("tool_call_id") == "wm-1")
        assert row["content"].startswith("[async-tool-running ")


async def _slow_placeholder(name, arguments, session, **_kw):
    import asyncio as _asyncio

    await _asyncio.sleep(0.1)
    return "done"


class TestReviewFixW3:
    """Regression cases from the independent W3 review (mediums)."""

    def test_sweep_audit_from_status(self, store):
        """Low-1: sweep audit rows carry the pre-transition status."""
        _make(store, "call-r", status="running", deadline_past=True)
        store.sweep_expired()
        import json as _json
        import os

        rows = [_json.loads(line) for line in open(os.path.join(store._base_dir, "audit.jsonl"), encoding="utf-8")]
        sweep_rows = [r for r in rows if r.get("trigger") == "sweep"]
        assert sweep_rows
        assert sweep_rows[-1]["from_status"] == "running"
        assert sweep_rows[-1]["to_status"] == "timed_out"

    def test_reconcile_respects_disabled_switch(self, store, monkeypatch):
        """Medium-2: reconcile is a no-op while the async switch is off."""
        import agenticx.runtime.async_tasks as tasks

        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: False)
        _make(store, "call-orphan", status="running")
        assert store.reconcile_orphans(set()) == []
        assert store.get("call-orphan")["status"] == "running"

    def test_cancel_error_code(self, store):
        """Low-3: user cancellation carries a stable error code."""
        _make(store, "call-c", status="running")
        rec = store.cancel_task("call-c", session_id="sess-gov-1")
        assert rec["status"] == "cancelled"
        assert rec["error_code"] == "user_cancelled"

    def test_sweep_then_late_submit_emits_no_completed(self, tmp_path, monkeypatch):
        """Medium-1: a late success after sweep-timeout must not emit completed."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession

        received: list[dict] = []

        async def _sink(payload):
            received.append(payload)

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(0.3)
            return "late-ok"

        store = _wire_governance(monkeypatch, tmp_path, _slow)
        session = StudioSession(session_id="sess-gov-7")
        tasks.register_async_event_sink("sess-gov-7", _sink)
        try:
            async def _run():
                await at.dispatch_tool_async(
                    "bash_exec", {"command": "x", "__tool_call_id": "late-1"}, session, confirm_gate=_Gate()
                )
                await _asyncio.sleep(0.1)
                # Force expiry while the tool still runs, then cancel the handle
                # the way the governance loop now does.
                records = store._load_session("sess-gov-7")
                records["late-1"]["deadline_at"] = "2000-01-01T00:00:00+00:00"
                store._save_session("sess-gov-7", records)
                expired = store.sweep_expired()
                at.cancel_async_handle("late-1")
                await _asyncio.sleep(0.6)
                return expired

            expired = _asyncio.run(_run())
        finally:
            tasks.unregister_async_event_sink("sess-gov-7")
        assert expired == [("late-1", "sess-gov-7")]
        rec = store.get("late-1", session_id="sess-gov-7")
        assert rec["status"] == "timed_out"
        types = [str(e.get("type")) for e in received]
        assert "async_tool.completed" not in types

    def test_cancel_emits_failed_event(self, tmp_path, monkeypatch):
        """Medium-1: a successful cancel emits a terminal failed event."""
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

        store = _wire_governance(monkeypatch, tmp_path, _slow)
        session = StudioSession(session_id="sess-gov-8")
        tasks.register_async_event_sink("sess-gov-8", _sink)
        try:
            async def _run():
                await at.dispatch_tool_async(
                    "bash_exec", {"command": "x", "__tool_call_id": "cx-1"}, session, confirm_gate=_Gate()
                )
                await at.cancel_async_task("cx-1", session)
                await _asyncio.sleep(0.3)

            _asyncio.run(_run())
        finally:
            tasks.unregister_async_event_sink("sess-gov-8")
        assert store.get("cx-1", session_id="sess-gov-8")["status"] == "cancelled"
        # W4 froze the dedicated cancelled event name (was failed borrow).
        assert any(e.get("type") == "async_tool.cancelled" for e in received)


class _GateLLM:
    def invoke(self, *a, **k):
        class _Resp:
            content = "done"
            tool_calls: list = []

        return _Resp()

    def stream(self, *a, **k):
        yield "done"
