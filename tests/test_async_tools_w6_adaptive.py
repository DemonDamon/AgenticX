#!/usr/bin/env python3
"""W6 adaptive-window tests (plan 2026-12-13-async-tools-w6-adaptive-window).

Covers per-tool patience overrides, learned near-miss grace extension
from recorded durations, and duration recording at both the sync and
promoted completion points.

Author: Damon Li
"""
from __future__ import annotations

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.runtime.async_tasks import (
    AsyncTaskStore,
    _resolve_effective_grace_seconds,
)


def _config(tmp_path, monkeypatch, *, patience=None, tool_patience=None):
    import agenticx.runtime.async_tasks as mod

    cfg = tmp_path / "config.yaml"
    lines = ["async_tools:"]
    if patience is not None:
        lines.append(f'  patience: "{patience}"')
    if tool_patience:
        lines.append("  tool_patience:")
        for name, value in tool_patience.items():
            lines.append(f'    {name}: "{value}"')
    cfg.write_text("\n".join(lines) + "\n", encoding="utf-8")
    monkeypatch.setattr(mod.ConfigManager, "GLOBAL_CONFIG_PATH", str(cfg))
    monkeypatch.setattr(mod.ConfigManager, "PROJECT_CONFIG_PATH", str(tmp_path / "nope2.yaml"))
    return cfg


def _seed_durations(monkeypatch, tmp_path, tool, seconds, count):
    import agenticx.runtime.async_tasks as tasks

    store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
    monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
    for _ in range(count):
        tasks.record_tool_duration(tool, seconds)
    return store


class TestEffectiveGracePrecedence:
    def test_override_wins_over_never_and_marker(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="never", tool_patience={"bash_exec": "10s"})
        assert _resolve_effective_grace_seconds("bash_exec", marked=True) == 10.0
        assert _resolve_effective_grace_seconds("bash_exec", marked=False) == 10.0

    def test_override_never_beats_global_patience(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="15s", tool_patience={"bash_exec": "never"})
        assert _resolve_effective_grace_seconds("bash_exec", marked=False) is None

    def test_global_never_suppresses_marker(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="never")
        assert _resolve_effective_grace_seconds("bash_exec", marked=True) is None

    def test_marker_zero_without_override(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="15s")
        assert _resolve_effective_grace_seconds("bash_exec", marked=True) == 0.0

    def test_invalid_override_ignored(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="15s", tool_patience={"bash_exec": "whenever"})
        assert _resolve_effective_grace_seconds("bash_exec", marked=False) == 15.0


class TestLearnedExtension:
    def test_extends_within_band(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="15s")
        _seed_durations(monkeypatch, tmp_path, "bash_exec", 18.0, 25)
        assert _resolve_effective_grace_seconds("bash_exec", marked=False) == pytest.approx(18.0)

    def test_no_extension_beyond_band(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="15s")
        _seed_durations(monkeypatch, tmp_path, "bash_exec", 100.0, 25)
        assert _resolve_effective_grace_seconds("bash_exec", marked=False) == 15.0

    def test_no_extension_below_min_samples(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="15s")
        _seed_durations(monkeypatch, tmp_path, "bash_exec", 18.0, 10)
        assert _resolve_effective_grace_seconds("bash_exec", marked=False) == 15.0

    def test_no_extension_for_marked_or_immediate(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="15s")
        _seed_durations(monkeypatch, tmp_path, "bash_exec", 18.0, 25)
        assert _resolve_effective_grace_seconds("bash_exec", marked=True) == 0.0

    def test_no_extension_when_immediate(self, tmp_path, monkeypatch):
        _config(tmp_path, monkeypatch, patience="immediate")
        _seed_durations(monkeypatch, tmp_path, "bash_exec", 18.0, 25)
        assert _resolve_effective_grace_seconds("bash_exec", marked=False) == 0.0


def _wire_dispatch(monkeypatch, tmp_path, *, patience=15.0, fake=None, tool_patience=None):
    import agenticx.cli.agent_tools as at
    import agenticx.runtime.async_tasks as tasks

    store = AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))
    monkeypatch.setattr(at, "_get_async_task_store", lambda: store)
    monkeypatch.setattr(tasks, "get_default_store", lambda: store, raising=False)
    monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
    monkeypatch.setattr(tasks, "_resolve_async_patience_seconds", lambda: patience)
    _config(tmp_path, monkeypatch, patience="15s", tool_patience=tool_patience)
    if fake is not None:
        monkeypatch.setattr(at, "_dispatch_tool_async_unredacted", fake)
    return store


def _sleepy(seconds, text="done"):
    async def _fake(name, arguments, session, **_kw):
        import asyncio

        await asyncio.sleep(seconds)
        return text

    return _fake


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


class TestDurationRecording:
    def test_sync_completion_records_duration(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        _wire_dispatch(monkeypatch, tmp_path, patience=5.0, fake=_sleepy(0.05, "quick"))
        session = StudioSession(session_id="sess-w6-rec")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "true", "__tool_call_id": "c1"}, session
            )

        assert "quick" in asyncio.run(_run())
        durations = tasks._load_tool_durations("bash_exec")
        assert len(durations) == 1 and 0 < durations[0] < 0.5

    def test_gate_wait_excluded_from_recorded_duration(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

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
            return "approved"

        _wire_dispatch(monkeypatch, tmp_path, patience=0.2, fake=_gated)
        session = StudioSession(session_id="sess-w6-gate")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec",
                {"command": "risky", "__tool_call_id": "c2"},
                session,
                confirm_gate=_SlowGate(),
            )

        assert "approved" in asyncio.run(_run())
        durations = tasks._load_tool_durations("bash_exec")
        assert len(durations) == 1
        assert durations[0] < 0.35

    def test_promoted_completion_records_duration(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        store = _wire_dispatch(monkeypatch, tmp_path, patience=0.1, fake=_sleepy(0.35, "slow"))
        session = StudioSession(session_id="sess-w6-prom")

        async def _run():
            result = await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "c3"}, session
            )
            rec = await _wait_status(store, "c3", "sess-w6-prom", "succeeded")
            return result, rec

        result, rec = asyncio.run(_run())
        assert "running" in result
        assert rec is not None and rec["status"] == "succeeded"
        durations = tasks._load_tool_durations("bash_exec")
        assert len(durations) == 1 and durations[0] >= 0.3


class TestDurationStatsIsolation:
    def test_governance_skips_duration_stats(self, tmp_path, monkeypatch, caplog):
        from datetime import datetime, timedelta, timezone

        import agenticx.runtime.async_tasks as tasks

        store = _seed_durations(monkeypatch, tmp_path, "bash_exec", 18.0, 20)
        monkeypatch.setattr(tasks, "_resolve_async_tools_enabled", lambda: True)
        session_id = "sess-w6-governance"
        store.create(call_id="expires", session_id=session_id, tool_name="bash_exec", timeout_seconds=1)
        store.create(call_id="live", session_id=session_id, tool_name="bash_exec", timeout_seconds=600)
        store.transition("live", "running", session_id=session_id)
        now = datetime.now(timezone.utc) + timedelta(seconds=2)

        with caplog.at_level("WARNING", logger=tasks.__name__):
            assert store.reconcile_orphans(set()) == []
            assert store.sweep_expired(now=now) == [("expires", session_id)]
            assert store.gc_terminal(now=now + timedelta(days=8), retention_days=7) == 1
        assert store.get("expires", session_id=session_id) is None
        assert store.get("live", session_id=session_id)["status"] == "running"
        assert tasks._load_tool_durations("bash_exec") == [18.0] * 20
        assert not [record for record in caplog.records if record.name == tasks.__name__]

    @pytest.mark.parametrize("call_id", ["version", "tools"])
    def test_duration_metadata_is_not_a_task(self, tmp_path, monkeypatch, call_id):
        store = _seed_durations(monkeypatch, tmp_path, "bash_exec", 18.0, 1)
        assert store.get(call_id) is None
        store.create(call_id=call_id, session_id="sess-w6-real", tool_name="bash_exec", timeout_seconds=60)
        assert store.get(call_id)["session_id"] == "sess-w6-real"


class TestDispatchOverridesAndLearning:
    def test_override_never_syncs_despite_short_global(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        store = _wire_dispatch(
            monkeypatch,
            tmp_path,
            patience=0.1,
            fake=_sleepy(0.3, "sync-done"),
            tool_patience={"bash_exec": "never"},
        )
        session = StudioSession(session_id="sess-w6-never")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "c4"}, session
            )

        assert "sync-done" in asyncio.run(_run())
        assert store.get("c4", session_id="sess-w6-never") is None
        # never still records a gate-excluded duration sample (W6)
        durations = tasks._load_tool_durations("bash_exec")
        assert len(durations) == 1 and durations[0] >= 0.25

    def test_override_never_cancel_hands_off_to_background(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        store = _wire_dispatch(
            monkeypatch,
            tmp_path,
            patience=0.1,
            fake=_sleepy(0.5, "late-done"),
            tool_patience={"bash_exec": "never"},
        )
        session = StudioSession(session_id="sess-w6-never-cancel")

        async def _run():
            task = asyncio.create_task(
                at.dispatch_tool_async(
                    "bash_exec", {"command": "sleep 1", "__tool_call_id": "c5"}, session
                )
            )
            await asyncio.sleep(0.15)
            task.cancel()
            cancelled = False
            try:
                await task
            except asyncio.CancelledError:
                cancelled = True
            rec = await _wait_status(store, "c5", "sess-w6-never-cancel", "succeeded")
            return cancelled, rec

        cancelled, rec = asyncio.run(_run())
        assert cancelled is True
        assert rec is not None and rec["status"] == "succeeded"
        assert "late-done" in str(rec.get("result_snapshot") or "")
        durations = tasks._load_tool_durations("bash_exec")
        assert len(durations) == 1 and durations[0] >= 0.4

    def test_override_immediate_promotes_despite_long_global(self, tmp_path, monkeypatch):
        import asyncio
        import time

        import agenticx.cli.agent_tools as at

        store = _wire_dispatch(
            monkeypatch,
            tmp_path,
            patience=30.0,
            fake=_sleepy(0.4, "late"),
            tool_patience={"bash_exec": "immediate"},
        )
        session = StudioSession(session_id="sess-w6-imm")

        async def _run():
            t0 = time.monotonic()
            result = await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "c5"}, session
            )
            elapsed = time.monotonic() - t0
            rec = await _wait_status(store, "c5", "sess-w6-imm", "succeeded")
            return result, elapsed, rec

        result, elapsed, rec = asyncio.run(_run())
        assert elapsed < 0.25 and "running" in result
        assert rec is not None and rec["status"] == "succeeded"

    def test_marked_tool_with_positive_override_uses_window(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at

        store = _wire_dispatch(
            monkeypatch,
            tmp_path,
            patience=15.0,
            fake=_sleepy(0.3, "windowed"),
            tool_patience={"bash_exec": "10s"},
        )
        monkeypatch.setitem(at._ASYNC_TOOL_CONFIG, "bash_exec", {"long_running": True, "timeout_seconds": 30})
        session = StudioSession(session_id="sess-w6-mark")

        async def _run():
            return await at.dispatch_tool_async(
                "bash_exec", {"command": "sleep 1", "__tool_call_id": "c6"}, session
            )

        result = asyncio.run(_run())
        assert "windowed" in result and "running" not in result
        assert store.get("c6", session_id="sess-w6-mark") is None

    def test_learned_extension_dispatch_sync_then_promote(self, tmp_path, monkeypatch):
        import asyncio

        import agenticx.cli.agent_tools as at
        import agenticx.runtime.async_tasks as tasks

        async def _by_args(name, arguments, session, **_kw):
            import asyncio as _asyncio

            secs = 0.18 if arguments.get("command") == "near" else 0.45
            await _asyncio.sleep(secs)
            return f"ran-{arguments.get('command')}"

        store = _wire_dispatch(monkeypatch, tmp_path, patience=0.2, fake=_by_args)
        for _ in range(30):
            tasks.record_tool_duration("bash_exec", 0.3)
        session = StudioSession(session_id="sess-w6-learn")

        async def _run():
            near = await at.dispatch_tool_async(
                "bash_exec", {"command": "near", "__tool_call_id": "c7"}, session
            )
            far = await at.dispatch_tool_async(
                "bash_exec", {"command": "far", "__tool_call_id": "c8"}, session
            )
            rec = await _wait_status(store, "c8", "sess-w6-learn", "succeeded")
            return near, far, rec

        near, far, rec = asyncio.run(_run())
        assert "ran-near" in near and "running" not in near
        assert "running" in far and "c8" in far
        assert rec is not None and rec["status"] == "succeeded"
