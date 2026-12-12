#!/usr/bin/env python3
"""W5 promotion tests (plan 2026-12-12-async-tools-w5-promotion).

Sync-first dispatch: unmarked tools run inline and are promoted to the
background only after outlasting the patience window. The long_running
marker is a grace=0 prior; patience=never suppresses promotion entirely.

Author: Damon Li
"""
from __future__ import annotations

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.runtime.async_tasks import (
    AsyncTaskStore,
    _resolve_async_patience_seconds,
)


def _wire(monkeypatch, tmp_path, *, enabled=True, patience=15.0, fake=None):
    import agenticx.cli.agent_tools as at
    import agenticx.runtime.async_tasks as tasks

    store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
    monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
    monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
    monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: enabled)
    monkeypatch.setattr(tasks, "_resolve_async_patience_seconds", lambda: patience)
    if fake is not None:
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", fake)
    return store


async def _wait_status(store, call_id, session_id, want, timeout=3.0):
    import asyncio

    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    rec = None
    while loop.time() < deadline:
        rec = store.get(call_id, session_id=session_id)
        if rec and rec.get("status") == want:
            return rec
        await asyncio.sleep(0.05)
    return rec


def _sleepy_fake(seconds, text="slow-done", counter=None):
    async def _fake(name, arguments, session, **_kw):
        import asyncio

        if counter is not None:
            counter["n"] = counter.get("n", 0) + 1
        await asyncio.sleep(seconds)
        return text

    return _fake


class TestPromotion:
    def test_fast_tool_stays_sync(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        store = _wire(monkeypatch, tmp_path, patience=5.0, fake=_sleepy_fake(0.05, "quick-done"))
        session = StudioSession(session_id="sess-w5-fast")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "true", "__tool_call_id": "call-fast"}, session
            )

        result = asyncio.run(_run())
        assert "quick-done" in result
        assert store.list_active("sess-w5-fast") == []
        assert store.get("call-fast", session_id="sess-w5-fast") is None

    def test_slow_tool_promotes_after_grace(self, tmp_path, monkeypatch):
        import asyncio
        import time

        import agenticx.cli.agent_tools as at

        store = _wire(monkeypatch, tmp_path, patience=0.2, fake=_sleepy_fake(0.6))
        session = StudioSession(session_id="sess-w5-slow")

        async def _run():
            t0 = time.monotonic()
            result = await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "call-slow"}, session
            )
            elapsed = time.monotonic() - t0
            rec = await _wait_status(store, "call-slow", "sess-w5-slow", "succeeded")
            return result, elapsed, rec

        result, elapsed, rec = asyncio.run(_run())
        assert elapsed < 0.5
        assert "call-slow" in result and "running" in result
        assert rec is not None and rec["status"] == "succeeded"
        assert "slow-done" in str(rec.get("result_snapshot") or "")

    def test_never_patience_disables_promotion_and_marker(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        store = _wire(monkeypatch, tmp_path, patience=None, fake=_sleepy_fake(0.3, "sync-done"))
        monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 30})
        session = StudioSession(session_id="sess-w5-never")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "call-never"}, session
            )

        result = asyncio.run(_run())
        assert "sync-done" in result
        assert store.get("call-never", session_id="sess-w5-never") is None

    def test_immediate_patience_promotes_unmarked_tool(self, tmp_path, monkeypatch):
        import asyncio
        import time

        import agenticx.cli.agent_tools as at

        store = _wire(monkeypatch, tmp_path, patience=0.0, fake=_sleepy_fake(0.5))
        session = StudioSession(session_id="sess-w5-imm")

        async def _run():
            t0 = time.monotonic()
            result = await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "call-imm"}, session
            )
            elapsed = time.monotonic() - t0
            rec = await _wait_status(store, "call-imm", "sess-w5-imm", "succeeded")
            return result, elapsed, rec

        result, elapsed, rec = asyncio.run(_run())
        assert elapsed < 0.3
        assert "call-imm" in result and "running" in result
        assert rec is not None and rec["status"] == "succeeded"

    def test_master_switch_off_stays_sync(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        store = _wire(
            monkeypatch, tmp_path, enabled=False, patience=0.1, fake=_sleepy_fake(0.25, "off-done")
        )
        session = StudioSession(session_id="sess-w5-off")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "call-off"}, session
            )

        result = asyncio.run(_run())
        assert "off-done" in result
        assert store.get("call-off", session_id="sess-w5-off") is None

    def test_duplicate_dispatch_reuses_promoted_task(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        counter = {"n": 0}
        store = _wire(monkeypatch, tmp_path, patience=0.15, fake=_sleepy_fake(0.8, counter=counter))
        session = StudioSession(session_id="sess-w5-dup")

        async def _run():
            first = await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 5", "__tool_call_id": "call-dup"}, session
            )
            second = await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 5", "__tool_call_id": "call-dup-2"}, session
            )
            rec = await _wait_status(store, "call-dup", "sess-w5-dup", "succeeded")
            return first, second, rec

        first, second, rec = asyncio.run(_run())
        assert "call-dup" in first and "call-dup" in second
        assert counter["n"] == 1
        assert rec is not None and rec["status"] == "succeeded"

    def test_exception_within_grace_propagates_like_sync(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        async def _boom(name, arguments, session, **_kw):
            await asyncio.sleep(0.05)
            raise RuntimeError("boom-sync")

        store = _wire(monkeypatch, tmp_path, patience=5.0, fake=_boom)
        session = StudioSession(session_id="sess-w5-exc")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "x", "__tool_call_id": "call-exc"}, session
            )

        with pytest.raises(RuntimeError, match="boom-sync"):
            asyncio.run(_run())
        assert store.get("call-exc", session_id="sess-w5-exc") is None

    def test_promoted_exception_lands_failed(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        async def _late_boom(name, arguments, session, **_kw):
            await asyncio.sleep(0.3)
            raise RuntimeError("boom-late")

        store = _wire(monkeypatch, tmp_path, patience=0.1, fake=_late_boom)
        session = StudioSession(session_id="sess-w5-late")

        async def _run():
            result = await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "call-late"}, session
            )
            rec = await _wait_status(store, "call-late", "sess-w5-late", "failed")
            return result, rec

        result, rec = asyncio.run(_run())
        assert "call-late" in result and "running" in result
        assert rec is not None and rec["status"] == "failed"
        assert rec.get("error_code") == "async_tool_exception"

    def test_cancel_during_grace_promotes_and_preserves_result(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        store = _wire(monkeypatch, tmp_path, patience=5.0, fake=_sleepy_fake(0.5, "late-done"))
        session = StudioSession(session_id="sess-w5-cancel")

        async def _run():
            task = asyncio.create_task(
                at.dispatch_tool_async(
                    "bash_exec", {"command": "sleep 1", "__tool_call_id": "call-cancel"}, session
                )
            )
            await asyncio.sleep(0.15)
            task.cancel()
            cancelled = False
            try:
                await task
            except asyncio.CancelledError:
                cancelled = True
            rec = await _wait_status(store, "call-cancel", "sess-w5-cancel", "succeeded")
            return cancelled, rec

        cancelled, rec = asyncio.run(_run())
        assert cancelled is True
        assert rec is not None and rec["status"] == "succeeded"
        assert "late-done" in str(rec.get("result_snapshot") or "")

    def test_confirm_wait_excluded_from_grace(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        class _SlowGate:
            def __init__(self):
                self._pending = {}

            async def request_confirm(self, question, context=None):
                fut = asyncio.get_running_loop().create_future()
                self._pending["r1"] = fut
                try:
                    await asyncio.sleep(0.45)
                    return True
                finally:
                    self._pending.pop("r1", None)

        async def _gated(name, arguments, session, confirm_gate=None, **_kw):
            await confirm_gate.request_confirm("ok?")
            await asyncio.sleep(0.05)
            return "approved-done"

        store = _wire(monkeypatch, tmp_path, patience=0.2, fake=_gated)
        session = StudioSession(session_id="sess-w5-gate")
        gate = _SlowGate()

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec",
                {"command": "risky", "__tool_call_id": "call-gate"},
                session,
                confirm_gate=gate,
            )

        result = asyncio.run(_run())
        assert "approved-done" in result
        assert store.get("call-gate", session_id="sess-w5-gate") is None


class TestPatienceResolution:
    def _resolve_with(self, tmp_path, monkeypatch, text):
        import agenticx.runtime.async_tasks as mod

        cfg = tmp_path / "config.yaml"
        if text is None:
            monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(tmp_path / "nope.yaml"))
        else:
            cfg.write_text(text, encoding="utf-8")
            monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(cfg))
        monkeypatch.setattr(mod.ConfigManager, "PROJECT_CONFIG_PATH", str(tmp_path / "nope2.yaml"))
        return _resolve_async_patience_seconds()

    def test_absent_defaults_15s(self, tmp_path, monkeypatch):
        assert self._resolve_with(tmp_path, monkeypatch, None) == 15.0

    def test_enum_values(self, tmp_path, monkeypatch):
        assert self._resolve_with(tmp_path, monkeypatch, 'async_tools:\n  patience: "immediate"\n') == 0.0
        assert self._resolve_with(tmp_path, monkeypatch, 'async_tools:\n  patience: "10s"\n') == 10.0
        assert self._resolve_with(tmp_path, monkeypatch, 'async_tools:\n  patience: "30s"\n') == 30.0
        assert self._resolve_with(tmp_path, monkeypatch, 'async_tools:\n  patience: "never"\n') is None

    def test_invalid_falls_back_15s(self, tmp_path, monkeypatch):
        assert self._resolve_with(tmp_path, monkeypatch, 'async_tools:\n  patience: "whenever"\n') == 15.0
