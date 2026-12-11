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
        assert types.count("async_tool.cancelled") == 1
        assert "async_tool.failed" not in types

    def test_cross_session_terminal_events_both_delivered(self, tmp_path, monkeypatch):
        """Review residual: dedup key must include the owning session."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession

        received_a: list[dict] = []
        received_b: list[dict] = []

        async def _sink_a(payload):
            received_a.append(payload)

        async def _sink_b(payload):
            received_b.append(payload)

        async def _quick(name, arguments, session, **_kw):
            await _asyncio.sleep(0.1)
            return "done"

        _wire(monkeypatch, tmp_path, _quick)
        sess_a = StudioSession(session_id="sess-dedup-a")
        sess_b = StudioSession(session_id="sess-dedup-b")
        tasks.register_async_event_sink("sess-dedup-a", _sink_a)
        tasks.register_async_event_sink("sess-dedup-b", _sink_b)
        try:
            async def _run():
                await at.dispatch_tool_async(
                    "bash_exec", {"command": "x", "__tool_call_id": "shared-dedup"}, sess_a, confirm_gate=_Gate()
                )
                await _asyncio.sleep(0.4)
                await at.dispatch_tool_async(
                    "bash_exec", {"command": "y", "__tool_call_id": "shared-dedup"}, sess_b, confirm_gate=_Gate()
                )
                await _asyncio.sleep(0.4)

            _asyncio.run(_run())
        finally:
            tasks.unregister_async_event_sink("sess-dedup-a")
            tasks.unregister_async_event_sink("sess-dedup-b")
        assert any(e.get("type") == "async_tool.completed" for e in received_a)
        assert any(e.get("type") == "async_tool.completed" for e in received_b)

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


# ---------------------------------------------------------------------------
# FP2: end-to-end scenario gates (real AgentRuntime + dispatch chain).
# ---------------------------------------------------------------------------


class _ScriptedLLM:
    """Plays a fixed script: round1 async tool, round2 plain tool, then final."""

    def __init__(self, first_tool="bash_exec", first_call_id="ev-1", second_tool="plain_tool"):
        self.calls = 0
        self.seen: list[list] = []
        self._first_tool = first_tool
        self._first_call_id = first_call_id
        self._second_tool = second_tool

    def invoke(self, *args, **kwargs):
        self.calls += 1
        messages = kwargs.get("messages") or (args[0] if args else [])
        self.seen.append([dict(m) for m in messages])

        class _Resp:
            def __init__(self, content, tool_calls):
                self.content = content
                self.tool_calls = tool_calls

        if self.calls == 1:
            return _Resp("go", [{"id": self._first_call_id, "type": "function",
                                 "function": {"name": self._first_tool, "arguments": {"command": "sleep"}}}])
        if self.calls == 2 and self._second_tool:
            return _Resp("go2", [{"id": "ev-plain", "type": "function",
                                  "function": {"name": self._second_tool, "arguments": {}}}])
        return _Resp("done", [])

    def stream(self, *_args, **_kwargs):
        yield "done"


async def _wait_terminal(store, call_id, session_id, timeout=5.0):
    import asyncio as _asyncio
    import time as _time

    deadline = _time.time() + timeout
    while _time.time() < deadline:
        rec = store.get(call_id, session_id=session_id)
        if rec and rec["status"] in ("succeeded", "failed", "cancelled", "timed_out"):
            return rec
        await _asyncio.sleep(0.05)
    raise AssertionError(f"task {call_id} never reached terminal state")


class TestScenarios:
    def test_scenario_same_turn_refill(self, tmp_path, monkeypatch):
        """Scenario 1: completion inside the turn rewrites the placeholder."""
        import asyncio as _asyncio
        import time as _time

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime import AgentRuntime

        async def _slow(name, arguments, session, **_kw):
            if name == "bash_exec":
                await _asyncio.sleep(0.3)
                return "s1-result"
            return "ok"

        store = _wire(monkeypatch, tmp_path, _slow)
        llm = _ScriptedLLM(first_call_id="s1-call")

        def _slow_invoke(*a, **k):
            if llm.calls == 1:
                _time.sleep(0.5)
            return _ScriptedLLM.invoke(llm, *a, **k)

        llm.invoke = _slow_invoke  # type: ignore[method-assign]
        runtime = AgentRuntime(llm, _Gate())
        session = StudioSession(session_id="sess-s1")

        async def _run():
            return [e async for e in runtime.run_turn("go", session)]

        _asyncio.run(_run())
        seen_contents = [str(m.get("content") or "") for call in llm.seen for m in call]
        assert any("s1-result" in c for c in seen_contents)
        assert store.get("s1-call", session_id="sess-s1")["consumed_at"]

    def test_scenario_cross_turn_recovery(self, tmp_path, monkeypatch):
        """Scenario 2: completion after turn end recovers exactly once."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime import AgentRuntime

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(0.4)
            return "s2-late"

        store = _wire(monkeypatch, tmp_path, _slow)
        llm = _ScriptedLLM(first_call_id="s2-call", second_tool=None)
        runtime = AgentRuntime(llm, _Gate())
        session = StudioSession(session_id="sess-s2")

        async def _turn(text):
            return [e async for e in runtime.run_turn(text, session)]

        async def _all():
            await _turn("go")
            await _wait_terminal(store, "s2-call", "sess-s2")
            await _turn("continue")
            # Placeholder survived in history: refill rewrites that row
            # in place, so the model sees the bare result (no wrapper).
            seen = [str(m.get("content") or "") for m in llm.seen[-1]]
            assert any(c == "s2-late" for c in seen)

        _asyncio.run(_all())

    def test_scenario_pruned_recovery(self, tmp_path, monkeypatch):
        """Scenario 3: placeholder pruned from views still recovers once."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime import AgentRuntime

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(0.3)
            return "s3-result"

        store = _wire(monkeypatch, tmp_path, _slow)
        llm = _ScriptedLLM(first_call_id="s3-call", second_tool=None)
        runtime = AgentRuntime(llm, _Gate())
        session = StudioSession(session_id="sess-s3")

        async def _turn(text):
            return [e async for e in runtime.run_turn(text, session)]

        async def _all():
            await _turn("go")
            await _wait_terminal(store, "s3-call", "sess-s3")
            for view in (session.agent_messages, session.chat_history):
                view[:] = [r for r in view if not (r.get("role") == "tool" and r.get("tool_call_id") == "s3-call")]
            await _turn("continue")
            seen = [str(m.get("content") or "") for m in llm.seen[-1]]
            assert any("async_tool_recovered" in c and "s3-result" in c for c in seen)

        _asyncio.run(_all())

    def test_scenario_concurrent_no_crosswire(self, tmp_path, monkeypatch):
        """Scenario 4: two concurrent async tools refill to their own rows."""
        import asyncio as _asyncio
        import time as _time

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime import AgentRuntime

        async def _per_call(name, arguments, session, **_kw):
            tag = str(arguments.get("command") or "")
            await _asyncio.sleep(0.4 if "slow" in tag else 0.1)
            return f"result:{tag}"

        store = _wire(monkeypatch, tmp_path, _per_call)

        class _DualLLM:
            def __init__(self):
                self.calls = 0
                self.seen: list[list] = []

            def invoke(self, *args, **kwargs):
                self.calls += 1
                messages = kwargs.get("messages") or (args[0] if args else [])
                self.seen.append([dict(m) for m in messages])

                class _Resp:
                    def __init__(self, content, tool_calls):
                        self.content = content
                        self.tool_calls = tool_calls

                if self.calls == 1:
                    return _Resp("go", [
                        {"id": "s4-a", "type": "function", "function": {"name": "bash_exec", "arguments": {"command": "slow-A"}}},
                        {"id": "s4-b", "type": "function", "function": {"name": "bash_exec", "arguments": {"command": "fast-B"}}},
                    ])
                if self.calls == 2:
                    return _Resp("go2", [{"id": "ev-plain", "type": "function",
                                          "function": {"name": "plain_tool", "arguments": {}}}])
                return _Resp("done", [])

            def stream(self, *_a, **_k):
                yield "done"

        llm = _DualLLM()
        original_invoke = llm.invoke

        def _slow_second(*a, **k):
            if llm.calls == 1:
                _time.sleep(0.6)
            return original_invoke(*a, **k)

        llm.invoke = _slow_second  # type: ignore[method-assign]
        runtime = AgentRuntime(llm, _Gate())
        session = StudioSession(session_id="sess-s4")

        async def _run():
            return [e async for e in runtime.run_turn("go", session)]

        _asyncio.run(_run())
        rows = {r.get("tool_call_id"): r for r in session.chat_history if r.get("role") == "tool"}
        assert rows["s4-a"]["content"] == "result:slow-A"
        assert rows["s4-b"]["content"] == "result:fast-B"
        seen_contents = [str(m.get("content") or "") for call in llm.seen for m in call]
        assert "result:slow-A" in seen_contents and "result:fast-B" in seen_contents

    def test_scenario_sweep_race(self, tmp_path, monkeypatch):
        """Scenario 5: sweep wins the race; late success stays timed_out.

        Boundary note: this drives sweep_expired directly; the governance
        coroutine's handle-cancel + failed-emission path is covered by the
        W3 review measurements, not re-driven here.
        """
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession

        received: list[dict] = []

        async def _sink(payload):
            received.append(payload)

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(0.4)
            return "too-late"

        store = _wire(monkeypatch, tmp_path, _slow)
        session = StudioSession(session_id="sess-s5")
        tasks.register_async_event_sink("sess-s5", _sink)
        try:
            async def _run():
                await at.dispatch_tool_async(
                    "bash_exec", {"command": "x", "__tool_call_id": "s5-call"}, session, confirm_gate=_Gate()
                )
                await _asyncio.sleep(0.1)
                records = store._load_session("sess-s5")
                records["s5-call"]["deadline_at"] = "2000-01-01T00:00:00+00:00"
                store._save_session("sess-s5", records)
                store.sweep_expired()
                await _asyncio.sleep(0.8)

            _asyncio.run(_run())
        finally:
            tasks.unregister_async_event_sink("sess-s5")
        rec = store.get("s5-call", session_id="sess-s5")
        assert rec["status"] == "timed_out"
        types = [str(e.get("type")) for e in received]
        assert "async_tool.completed" not in types


    def test_marked_mcp_call_goes_async(self, tmp_path, monkeypatch):
        """FR-4: a marked mcp_call entry takes the async placeholder path."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        from agenticx.cli.studio import StudioSession

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(0.2)
            return "mcp-done"

        store = _wire(monkeypatch, tmp_path, _slow)
        monkeypatch.setitem(
            at._ASYNC_TOOL_CONFIG, "mcp_call", {"long_running": True, "timeout_seconds": 120}
        )
        session = StudioSession(session_id="sess-s7")

        async def _run():
            result = await at.dispatch_tool_async(
                "mcp_call", {"server": "s", "tool": "t"}, session, confirm_gate=_Gate()
            )
            await _asyncio.sleep(0.6)
            return result

        result = _asyncio.run(_run())
        assert "async" in result and "running" in result
        recs = store.list_unconsumed_terminal("sess-s7")
        # Terminal and unconsumed (no runtime refill in this direct-drive case)
        assert len(recs) == 1
        assert recs[0]["tool_name"] == "mcp_call"
        assert recs[0]["result_snapshot"] == "mcp-done"
