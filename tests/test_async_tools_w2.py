#!/usr/bin/env python3
"""W2 adapter/recovery tests (sub-plan 2026-12-10-async-tools-w2-adapters-recovery).

Covers FR-1 call_id alignment, FR-2 submit_result five-step checks,
FR-5 adapter placeholder shapes (FP1), and FR-3/FR-4/FR-6 refill paths
(FP2, added below).

Author: Damon Li
"""
from __future__ import annotations

import pytest

from agenticx.cli.studio import StudioSession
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
