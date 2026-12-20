#!/usr/bin/env python3
"""W2 adapter/recovery tests (sub-plan 2026-12-10-async-tools-w2-adapters-recovery).

Covers FR-1 call_id alignment, FR-2 submit_result five-step checks,
FR-5 adapter placeholder shapes (FP1), and FR-3/FR-4/FR-6 refill paths
(FP2, added below).

Author: Damon Li
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

import agenticx.cli.agent_tools as agent_tools
import agenticx.runtime.async_tasks as async_tasks
from agenticx.cli.studio import StudioSession
from agenticx.runtime import AgentRuntime
from agenticx.runtime.async_tasks import (
    AsyncTaskStore,
    submit_result,
)


@pytest.fixture()
def store(tmp_path):
    return AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))


def _running(store, call_id="call-1", session_id="sess-1", **kw):
    store.create(
        call_id=call_id,
        session_id=session_id,
        tool_name="fake_slow_tool",
        tool_args_snapshot={"x": 1},
        **kw,
    )
    return store.transition(call_id, "running")


class TestSubmitResult:
    def test_submit_not_found(self, store):
        with pytest.raises(Exception) as excinfo:
            submit_result(store, call_id="ghost", session_id="sess-1", outcome="succeeded")
        assert excinfo.value.code == "async_call_not_found"

    def test_submit_session_mismatch(self, store):
        _running(store)
        with pytest.raises(Exception) as excinfo:
            submit_result(store, call_id="call-1", session_id="other", outcome="succeeded")
        assert excinfo.value.code == "async_call_session_mismatch"
        assert store.get("call-1")["status"] == "running"

    def test_submit_conflict_on_different_snapshot(self, store):
        _running(store)
        submit_result(store, call_id="call-1", session_id="sess-1", outcome="succeeded", result_snapshot="v1")
        with pytest.raises(Exception) as excinfo:
            submit_result(store, call_id="call-1", session_id="sess-1", outcome="succeeded", result_snapshot="v2")
        assert excinfo.value.code == "async_call_conflict"
        assert store.get("call-1")["result_snapshot"] == "v1"

    def test_submit_idempotent_same_snapshot(self, store):
        _running(store)
        first = submit_result(
            store, call_id="call-1", session_id="sess-1", outcome="succeeded", result_snapshot="v1"
        )
        second = submit_result(
            store, call_id="call-1", session_id="sess-1", outcome="succeeded", result_snapshot="v1"
        )
        assert second["version"] == first["version"]
        assert second["status"] == "succeeded"

    def test_submit_failed_and_cancelled(self, store):
        _running(store)
        rec = submit_result(
            store, call_id="call-1", session_id="sess-1", outcome="failed",
            error_code="tool_returned_error", error_message="ERROR: x",
        )
        assert rec["status"] == "failed"
        assert rec["error_code"] == "tool_returned_error"

        _running(store, call_id="call-2")
        rec2 = submit_result(store, call_id="call-2", session_id="sess-1", outcome="cancelled")
        assert rec2["status"] == "cancelled"

    def test_list_unconsumed_and_mark_consumed(self, store):
        _running(store)
        submit_result(store, call_id="call-1", session_id="sess-1", outcome="succeeded", result_snapshot="v1")
        pending = store.list_unconsumed_terminal("sess-1")
        assert [r["call_id"] for r in pending] == ["call-1"]
        store.mark_consumed("call-1")
        assert store.list_unconsumed_terminal("sess-1") == []
        assert store.get("call-1")["consumed_at"]


class TestCallIdAlignment:
    def test_call_id_aligns_with_tool_call_id(self, tmp_path, monkeypatch):
        """FR-1/AC-1.1: __tool_call_id becomes the truth-store call_id."""
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        async def _fake_unredacted(name, arguments, session, **_kw):
            await asyncio.sleep(0.1)
            return "done"

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _fake_unredacted)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 30})

        session = StudioSession(session_id="sess-w2-1")

        async def _run():
            result = await at.dispatch_tool_async(
                "bash_exec",
                {"command": "true", "__tool_call_id": "toolu_1", "__agent_id": "meta"},
                session,
            )
            await asyncio.sleep(0.5)
            return result

        result = asyncio.run(_run())
        assert "toolu_1" in result
        rec = store.get("toolu_1")
        assert rec is not None
        assert rec["status"] == "succeeded"
        assert rec["agent_id"] == "meta"


class TestAdapterShape:
    def _dispatch_with_model(self, monkeypatch, tmp_path, model_name, native_models):
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        async def _fake_unredacted(name, arguments, session, **_kw):
            await asyncio.sleep(0.1)
            return "done"

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _fake_unredacted)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        monkeypatch.setattr(tasks, "_resolve_async_native_models", lambda: native_models)
        monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 30})

        session = StudioSession(session_id="sess-w2-2", model_name=model_name)

        async def _run():
            return await at.dispatch_tool_async("bash_exec", {"command": "true"}, session)

        return asyncio.run(_run())

    def test_native_model_uses_direct_placeholder(self, tmp_path, monkeypatch):
        result = self._dispatch_with_model(monkeypatch, tmp_path, "claude-x", ["claude-x"])
        assert result.startswith("[async_tool_running ")

    def test_unknown_model_uses_simulated_placeholder(self, tmp_path, monkeypatch):
        result = self._dispatch_with_model(monkeypatch, tmp_path, "some-other", ["claude-x"])
        assert result.startswith("[async-tool-running ")


class _Gate:
    async def request_confirm(self, question, context=None):
        return True


def _wire_refill(monkeypatch, tmp_path, *, enabled=True):
    """Wire store (both layers) + fake slow/fast dispatch for refill tests."""
    import asyncio as _asyncio

    import agenticx.cli.agent_tools as at
    import agenticx.runtime.async_tasks as tasks

    async def _fake_unredacted(name, arguments, session, **_kw):
        if name == "bash_exec":
            await _asyncio.sleep(0.3)
            return "fake-done"
        return "ok"

    store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
    monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
    monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
    monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _fake_unredacted)
    monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: enabled)
    monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 30})
    return store


class _ScriptedLLM:
    """Round 1: async tool; round 2: plain tool; round 3+: final. Captures messages."""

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
            return _Resp("go", [{"id": "toolu_1", "type": "function", "function": {"name": "bash_exec", "arguments": {"command": "sleep 0.3"}}}])
        if self.calls == 2:
            return _Resp("go2", [{"id": "toolu_2", "type": "function", "function": {"name": "plain_tool", "arguments": {}}}])
        return _Resp("done", [])

    def stream(self, *_args, **_kwargs):
        yield "done"


class TestPlaceholderGuidance:
    def test_placeholder_carries_no_rerun_guidance(self, tmp_path, monkeypatch):
        """E2E follow-up: simulated placeholder must tell the model not to re-run."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession

        async def _slow(name, arguments, session, **_kw):
            await _asyncio.sleep(0.2)
            return "done"

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _slow)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 30})
        session = StudioSession(session_id="sess-guide-1")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 5"}, session, confirm_gate=_Gate()
            )

        result = _asyncio.run(_run())
        assert "do not re-run" in result

    def test_duplicate_dispatch_reuses_running_task(self, tmp_path, monkeypatch):
        """E2E follow-up: same command re-issued reuses the running task."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession

        calls = {"n": 0}

        async def _counting_slow(name, arguments, session, **_kw):
            calls["n"] += 1
            await _asyncio.sleep(0.5)
            return "done"

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _counting_slow)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 30})
        session = StudioSession(session_id="sess-guide-2")

        async def _run():
            first = await at.dispatch_tool_async(
                "bash_exec",
                {"command": "sleep 5", "__tool_call_id": "call-aaa"},
                session,
                confirm_gate=_Gate(),
            )
            second = await at.dispatch_tool_async(
                "bash_exec",
                {"command": "sleep 5", "__tool_call_id": "call-bbb"},
                session,
                confirm_gate=_Gate(),
            )
            await _asyncio.sleep(0.8)
            return first, second

        first, second = _asyncio.run(_run())
        assert "call-aaa" in first
        assert "call-aaa" in second  # reused the still-running task
        assert calls["n"] == 1


class TestConfirmRouting:
    def test_confirm_required_reaches_hub_and_resumes(self, tmp_path, monkeypatch):
        """E2E follow-up: background confirm prompts ride the session sink.

        Mirrors the real _confirm ordering (register future, then emit);
        the sink stands in for SessionEventHub.publish.
        """
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime.confirm import AsyncConfirmGate

        gate = AsyncConfirmGate(timeout_seconds=30)
        sink_events: list[dict] = []
        callback_events: list[dict] = []

        async def _sink(payload):
            sink_events.append(payload)

        async def _confirming_tool(name, arguments, session, *, confirm_gate=None, event_callback=None, **_kw):
            task = _asyncio.create_task(
                gate.request_confirm("run sleep?", {"request_id": "req-1", "tool": name})
            )
            await _asyncio.sleep(0)
            await event_callback(
                {"type": "confirm_required", "data": {"id": "req-1", "question": "run sleep?", "context": {"tool": name}}}
            )
            approved = await task
            return "ran" if approved else "CANCELLED: user refused"

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
        monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", _confirming_tool)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 60})
        session = StudioSession(session_id="sess-confirm-1")
        tasks.register_async_event_sink("sess-confirm-1", _sink)

        async def _cb(payload):
            callback_events.append(payload)

        async def _run():
            result = await at.dispatch_tool_async(
                "bash_exec",
                {"command": "sleep 5", "__tool_call_id": "cf-1"},
                session,
                confirm_gate=gate,
                event_callback=_cb,
            )
            # Background task now waits on the gate; answer it like the UI would.
            for _ in range(100):
                if any(e.get("type") == "confirm_required" for e in sink_events):
                    break
                await _asyncio.sleep(0.05)
            assert any(e.get("type") == "confirm_required" for e in sink_events)
            gate.resolve("req-1", True)
            await _asyncio.sleep(0.5)
            return result

        try:
            placeholder = _asyncio.run(_run())
        finally:
            tasks.unregister_async_event_sink("sess-confirm-1")
        assert "cf-1" in placeholder
        rec = store.get("cf-1", session_id="sess-confirm-1")
        assert rec["status"] == "succeeded"
        assert rec["result_snapshot"] == "ran"
        assert not any(e.get("type") == "confirm_required" for e in callback_events)


class TestRefillViewSync:
    """Persistence-view parity: the model-visible rewrite must also land
    in the persisted views and the consumed marker must be set."""

    def _seed(self, store, session_id="sess-view-1", call_id="call_view"):
        store.create(
            call_id=call_id,
            session_id=session_id,
            tool_name="bash_exec",
            tool_args_snapshot={"command": "sleep 15"},
            timeout_seconds=600,
        )
        store.transition(call_id, "running", session_id=session_id)
        store.save_result(call_id, "exit_code=0 stdout: VIEW-MARKER stderr: (empty)", session_id=session_id)

    def test_recovery_branch_rewrites_view_rows(self, tmp_path, monkeypatch):
        """Assembled copy lost the placeholder row (sanitize dropped it):
        the persisted views must still be rewritten and consumed marked."""
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime import AgentRuntime

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        self._seed(store)

        session = StudioSession(session_id="sess-view-1")
        placeholder = (
            "[async-tool-running id=call_view tool=bash_exec status=running; "
            "awaiting final result — do not re-run this command, keep working "
            "on other tasks; the result will be delivered in a following turn]"
        )
        session.agent_messages = [
            {"role": "user", "content": "run sleep"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "call_view", "type": "function", "function": {"name": "bash_exec"}}]},
            {"role": "tool", "tool_call_id": "call_view", "name": "bash_exec", "content": placeholder},
            {"role": "assistant", "content": "still running"},
        ]
        session.chat_history = [dict(m) for m in session.agent_messages]
        # Assembled copy without the placeholder row (sanitize dropped it).
        messages = [dict(session.agent_messages[0]), dict(session.agent_messages[1]), dict(session.agent_messages[3])]

        runtime = AgentRuntime(_ScriptedLLM(), _Gate())
        runtime._collect_async_results(session, messages)

        rec = store.get("call_view", session_id="sess-view-1")
        assert rec["status"] == "succeeded"
        assert rec["consumed_at"], "consumed marker must be set"
        view_tool = [m for m in session.agent_messages if m.get("role") == "tool"]
        assert view_tool and "VIEW-MARKER" in str(view_tool[0].get("content") or "")
        chat_tool = [m for m in session.chat_history if m.get("role") == "tool"]
        assert chat_tool and "VIEW-MARKER" in str(chat_tool[0].get("content") or "")
        recovery_rows = [m for m in messages if "async_tool_recovered" in str(m.get("content") or "")]
        assert len(recovery_rows) == 1

    def test_in_messages_rewrite_still_syncs_views(self, tmp_path, monkeypatch):
        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime import AgentRuntime

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        self._seed(store, session_id="sess-view-2", call_id="call_view2")

        session = StudioSession(session_id="sess-view-2")
        placeholder = (
            "[async-tool-running id=call_view2 tool=bash_exec status=running; "
            "awaiting final result — do not re-run this command, keep working "
            "on other tasks; the result will be delivered in a following turn]"
        )
        rows = [
            {"role": "user", "content": "run sleep"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "call_view2", "type": "function", "function": {"name": "bash_exec"}}]},
            {"role": "tool", "tool_call_id": "call_view2", "name": "bash_exec", "content": placeholder},
        ]
        session.agent_messages = [dict(m) for m in rows]
        session.chat_history = [dict(m) for m in rows]
        messages = [dict(m) for m in rows]

        runtime = AgentRuntime(_ScriptedLLM(), _Gate())
        runtime._collect_async_results(session, messages)

        rec = store.get("call_view2", session_id="sess-view-2")
        assert rec["consumed_at"]
        assert "VIEW-MARKER" in str(session.agent_messages[2].get("content") or "")


class TestRefillMarkFailure:
    """A failing mark_consumed must not silently lose the delivery:
    the scan continues with other tasks, the failed one stays
    unconsumed (retry next turn), and a warning is logged."""

    def test_mark_failure_warns_and_next_task_still_delivered(self, tmp_path, monkeypatch, caplog):
        import logging

        import agenticx.runtime.async_tasks as tasks
        from agenticx.cli.studio import StudioSession
        from agenticx.runtime import AgentRuntime

        store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
        monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)

        def _seed(session_id, call_id):
            store.create(call_id=call_id, session_id=session_id, tool_name="bash_exec",
                         tool_args_snapshot={"command": "true"}, timeout_seconds=600)
            store.transition(call_id, "running", session_id=session_id)
            store.save_result(call_id, "exit_code=0 stdout: OK", session_id=session_id)

        _seed("sess-mark-1", "call_bad")
        _seed("sess-mark-1", "call_good")

        real_mark = store.mark_consumed

        def _flaky_mark(call_id, session_id=None):
            if call_id == "call_bad":
                raise RuntimeError("disk full")
            return real_mark(call_id, session_id=session_id)

        monkeypatch.setattr(store, "mark_consumed", _flaky_mark)

        session = StudioSession(session_id="sess-mark-1")
        messages: list[dict] = [{"role": "user", "content": "go"}]
        runtime = AgentRuntime(_ScriptedLLM(), _Gate())
        with caplog.at_level(logging.WARNING, logger="agenticx.runtime.agent_runtime"):
            runtime._collect_async_results(session, messages)

        bad = store.get("call_bad", session_id="sess-mark-1")
        good = store.get("call_good", session_id="sess-mark-1")
        assert not bad["consumed_at"], "failed mark leaves task unconsumed for retry"
        assert good["consumed_at"], "later tasks still delivered"
        assert "async refill for one task failed" in caplog.text


class TestRefill:
    @pytest.mark.parametrize("result", ["found evidence", "No search results found.", "ERROR: offline", None])
    def test_late_search_resumes_without_user_input(self, tmp_path, monkeypatch, result):
        store = _wire_refill(monkeypatch, tmp_path)
        monkeypatch.setattr(async_tasks, "_resolve_effective_grace_seconds", lambda *a, **kw: 0.01)
        release = asyncio.Event()
        stop = asyncio.Event()
        seen = []

        async def search(*args, **kwargs):
            await release.wait()
            return result

        def invoke(*args, **kwargs):
            seen.append([dict(m) for m in (kwargs.get("messages") or args[0])])
            if len(seen) == 1:
                return SimpleNamespace(content="", tool_calls=[{
                    "id": "late-search", "type": "function",
                    "function": {"name": "web_search", "arguments": {"query": "test"}},
                }])
            if any("status=running" in str(m["content"]) for m in seen[-1] if m["role"] == "tool"):
                return SimpleNamespace(content="稍等，搜完我再回复。", tool_calls=[])
            return SimpleNamespace(content="检索已结束。", tool_calls=[])

        monkeypatch.setattr(agent_tools, "_dispatch_tool_async_unredacted", search)
        llm = _ScriptedLLM()
        llm.invoke = invoke
        session = StudioSession(session_id="late-search-session")
        runtime = AgentRuntime(llm, _Gate())

        async def collect():
            events = []
            async for event in runtime.run_turn("search", session, should_stop=stop.is_set):
                events.append(event)
                if event.type == "tool_progress" and store.get("late-search"):
                    if result is None:
                        stop.set()
                    else:
                        release.set()
            return events

        events = asyncio.run(asyncio.wait_for(collect(), 5))
        assert not any("async-tool-running" in str(e.data) for e in events)
        if result is None:
            assert stop.is_set()
            assert len(seen) == 1
            assert not any(e.type == "final" for e in events)
            return
        assert [e.data["text"].strip() for e in events if e.type == "final"] == ["检索已结束。"]
        assert len(seen) == 2
        outputs = [e.data["result"] for e in events if e.type == "tool_result"]
        assert len(outputs) == 1 and result in outputs[0]
        assert any(result in str(m["content"]) for m in seen[-1] if m["role"] == "tool")
        assert store.get("late-search")["consumed_at"]
        assert not any("稍等" in str(m["content"]) for m in session.chat_history)

    def test_same_turn_refill_rewrites_placeholder(self, tmp_path, monkeypatch):
        """FR-3/AC-3.1: a later round sees the final result in the tool row."""
        import asyncio as _asyncio
        import time as _time

        from agenticx.runtime import AgentRuntime

        store = _wire_refill(monkeypatch, tmp_path, enabled=True)
        llm = _ScriptedLLM()
        original_invoke = llm.invoke

        def _slow_second(*a, **k):
            if llm.calls == 1:
                _time.sleep(0.5)
            return original_invoke(*a, **k)

        llm.invoke = _slow_second  # type: ignore[method-assign]
        runtime = AgentRuntime(llm, _Gate())
        session = StudioSession(session_id="sess-refill-1")

        async def _collect():
            return [e async for e in runtime.run_turn("go", session)]

        _asyncio.run(_collect())
        tool_rows = [row for row in session.chat_history if row.get("role") == "tool"]
        async_rows = [r for r in tool_rows if r.get("tool_call_id") == "toolu_1"]
        assert async_rows, tool_rows
        assert async_rows[-1]["content"] == "fake-done"
        # The model itself must have seen the result on a later round.
        seen_contents = [str(m.get("content") or "") for call in llm.seen for m in call]
        assert any("fake-done" in c for c in seen_contents)
        rec = store.get("toolu_1")
        assert rec["status"] == "succeeded"
        assert rec["consumed_at"]

    def test_cross_turn_recovery_injects_once(self, tmp_path, monkeypatch):
        """FR-4/AC-4.1: placeholder pruned -> recovery message once, not twice."""
        import asyncio as _asyncio

        from agenticx.runtime import AgentRuntime

        store = _wire_refill(monkeypatch, tmp_path, enabled=True)
        runtime_llm = _ScriptedLLM()
        runtime = AgentRuntime(runtime_llm, _Gate())
        session = StudioSession(session_id="sess-refill-2")

        async def _run(text):
            return [e async for e in runtime.run_turn(text, session)]

        async def _all():
            await _run("go")
            for _ in range(100):
                rec = store.get("toolu_1")
                if rec and rec["status"] == "succeeded":
                    break
                await _asyncio.sleep(0.05)
            assert store.get("toolu_1")["status"] == "succeeded"

            # Simulate context pruning: drop the placeholder rows everywhere.
            for view in (session.agent_messages, session.chat_history):
                view[:] = [r for r in view if not (r.get("role") == "tool" and r.get("tool_call_id") == "toolu_1")]

            await _run("continue")
            recovered = [r for r in session.chat_history if "async_tool_recovered" in str(r.get("content") or "")]
            assert not recovered
            assert store.get("toolu_1")["consumed_at"]
            # And the model must actually receive it (survive sanitization), once.
            seen_last = [str(m.get("content") or "") for m in runtime_llm.seen[-1]]
            assert any("async_tool_recovered" in c and "fake-done" in c for c in seen_last)
            assert sum(1 for c in seen_last if "async_tool_recovered" in c) == 1

            await _run("again")
            recovered2 = [r for r in session.chat_history if "async_tool_recovered" in str(r.get("content") or "")]
            assert not recovered2
            assert not any("async_tool_recovered" in str(m.get("content")) for m in runtime_llm.seen[-1])

        _asyncio.run(_all())

    def test_duplicate_call_id_falls_back(self, tmp_path, monkeypatch):
        """High-2: duplicate aligned call_id must not crash the dispatch."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at

        store = _wire_refill(monkeypatch, tmp_path, enabled=True)
        session = StudioSession(session_id="sess-dup-1")

        async def _dispatch_twice():
            first = await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "dup-1"}, session,
                confirm_gate=_Gate(),
            )
            second = await at.dispatch_tool_async(
                "bash_exec", {"command": "y", "__tool_call_id": "dup-1"}, session,
                confirm_gate=_Gate(),
            )
            await _asyncio.sleep(1)
            return first, second

        first, second = _asyncio.run(_dispatch_twice())
        assert "dup-1" in first
        assert "dup-1" not in second  # fell back to a fresh uuid key
        assert store.get("dup-1") is not None

    def test_cross_session_same_call_id(self, tmp_path, monkeypatch):
        """High-2: same tool_call_id in two sessions must not cross-wire."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at

        store = _wire_refill(monkeypatch, tmp_path, enabled=True)
        sess_a = StudioSession(session_id="sess-xa")
        sess_b = StudioSession(session_id="sess-xb")

        async def _both():
            ra = await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "shared-1"}, sess_a,
                confirm_gate=_Gate(),
            )
            rb = await at.dispatch_tool_async(
                "bash_exec", {"command": "y", "__tool_call_id": "shared-1"}, sess_b,
                confirm_gate=_Gate(),
            )
            await _asyncio.sleep(1)
            return ra, rb

        ra, rb = _asyncio.run(_both())
        assert "shared-1" in ra
        assert "shared-1" in rb
        assert store._load_session("sess-xa")["shared-1"]["status"] == "succeeded"
        assert store._load_session("sess-xb")["shared-1"]["status"] == "succeeded"

    def test_mark_consumed_scoped_to_session(self, tmp_path, monkeypatch):
        """Review N-B: mark_consumed must not stamp the other session's record."""
        import asyncio as _asyncio

        import agenticx.cli.agent_tools as at

        store = _wire_refill(monkeypatch, tmp_path, enabled=True)
        sess_a = StudioSession(session_id="sess-ma")
        sess_b = StudioSession(session_id="sess-mb")

        async def _both():
            await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "shared-m"}, sess_a, confirm_gate=_Gate()
            )
            await at.dispatch_tool_async(
                "bash_exec", {"command": "y", "__tool_call_id": "shared-m"}, sess_b, confirm_gate=_Gate()
            )
            await _asyncio.sleep(1)

        _asyncio.run(_both())
        assert store._load_session("sess-ma")["shared-m"]["status"] == "succeeded"
        assert store._load_session("sess-mb")["shared-m"]["status"] == "succeeded"

        from agenticx.runtime import AgentRuntime

        runtime = AgentRuntime(_ScriptedLLM(), _Gate())

        async def _scan_b():
            messages: list[dict] = []
            runtime._collect_async_results(sess_b, messages)
            return messages

        messages = _asyncio.run(_scan_b())
        assert store._load_session("sess-mb")["shared-m"]["consumed_at"]
        assert not store._load_session("sess-ma")["shared-m"]["consumed_at"]
        # Exactly one recovery payload reaches the model-bound list.
        recovered = [m for m in messages if "async_tool_recovered" in str(m.get("content") or "")]
        assert len(recovered) == 1

    def test_disabled_refill_noop(self, tmp_path, monkeypatch):
        """FR-6/AC-6.1: switch off -> no refill scan, sync behaviour."""
        import asyncio as _asyncio

        from agenticx.runtime import AgentRuntime

        _wire_refill(monkeypatch, tmp_path, enabled=False)
        runtime = AgentRuntime(_ScriptedLLM(), _Gate())
        session = StudioSession(session_id="sess-refill-3")

        async def _run(text):
            return [e async for e in runtime.run_turn(text, session)]

        _asyncio.run(_run("go"))
        assert not [r for r in session.chat_history if "async_tool_recovered" in str(r.get("content") or "")]
