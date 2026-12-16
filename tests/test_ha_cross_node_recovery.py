#!/usr/bin/env python3
"""ED-007 hot-standby sweep: one surviving replica takes over a dead peer.

Two SessionManager instances share one tmp session index, one
sessions_root and one local checkpoint root (shared-volume topology).
The coordination surface is a shared-state fake bus except the last
test, which uses two fakeredis-backed RedisBus clients.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

import pytest

from agenticx.memory.session_store import SessionStore
from agenticx.runtime.checkpoint import AgentCheckpoint, CheckpointStore
from agenticx.studio.session_manager import SessionManager
from agenticx.studio.storage.backend import SyncStorageFacade
from agenticx.studio.storage.local_file import LocalFileBackend

_INDEX = "shared-sessions.sqlite"
_ROOT = "sessions"
_CFG = "cfg"


def _seed(tmp_path: Path, sid: str, state: str = "running") -> None:
    store = SessionStore(tmp_path / _INDEX)
    session_dir = tmp_path / _ROOT / sid
    session_dir.mkdir(parents=True, exist_ok=True)
    (session_dir / "messages.json").write_text(
        json.dumps([{"role": "user", "content": "two step task"}], ensure_ascii=False),
        encoding="utf-8",
    )
    agent_messages = [
        {"role": "user", "content": "two step task"},
        {
            "role": "assistant",
            "content": " ",
            "tool_calls": [
                {"id": "c1", "type": "function",
                 "function": {"name": "todo_write", "arguments": "{}"}}
            ],
        },
        {"role": "tool", "tool_call_id": "c1", "name": "todo_write", "content": "ok"},
        {
            "role": "assistant",
            "content": " ",
            "tool_calls": [
                {"id": "c2", "type": "function",
                 "function": {"name": "todo_write", "arguments": "{}"}}
            ],
        },
    ]
    (session_dir / "agent_messages.json").write_text(
        json.dumps(agent_messages, ensure_ascii=False), encoding="utf-8"
    )
    store._save_session_summary_sync(
        sid, "two step task",
        {"execution_state": state, "created_at": 1.0, "updated_at": 1.0},
    )


def _checkpoint_store(tmp_path: Path) -> CheckpointStore:
    backend = LocalFileBackend(
        sessions_root=tmp_path / _ROOT, config_dir=tmp_path / _CFG
    )
    return CheckpointStore(SyncStorageFacade(backend))


def _write_marker(tmp_path: Path, sid: str, marker: dict[str, Any]) -> None:
    facade = SyncStorageFacade(
        LocalFileBackend(sessions_root=tmp_path / _ROOT, config_dir=tmp_path / _CFG)
    )
    doc = facade.load_agent_state(sid) or {}
    doc["resume_retry"] = marker
    facade.save_agent_state(sid, doc)


def _read_marker(tmp_path: Path, sid: str) -> dict[str, Any] | None:
    facade = SyncStorageFacade(
        LocalFileBackend(sessions_root=tmp_path / _ROOT, config_dir=tmp_path / _CFG)
    )
    doc = facade.load_agent_state(sid) or {}
    marker = doc.get("resume_retry")
    return marker if isinstance(marker, dict) else None


class _FakeLock:
    def __init__(self, bus: "_FakeBus", session_id: str, owner: str) -> None:
        self._bus = bus
        self.session_id = session_id
        self.owner = owner
        self.on_lost = None

    async def release(self) -> None:
        self._bus._release(self.session_id, self.owner)


class _FakeBus:
    """Two instances over one shared dict = two replicas, one lock service."""

    def __init__(self) -> None:
        self.owners: dict[str, str] = {}
        self.expires: dict[str, float] = {}

    async def acquire_session_lock(
        self, session_id: str, *, owner: str, ttl_ms: int = 30000
    ) -> _FakeLock | None:
        now = time.monotonic()
        held = self.owners.get(session_id)
        if held is not None and self.expires.get(session_id, 0.0) > now and held != owner:
            return None
        self.owners[session_id] = owner
        self.expires[session_id] = now + ttl_ms / 1000.0
        return _FakeLock(self, session_id, owner)

    def _release(self, session_id: str, owner: str) -> None:
        if self.owners.get(session_id) == owner:
            self.owners.pop(session_id, None)
            self.expires.pop(session_id, None)

    def expire(self, session_id: str) -> None:
        self.expires[session_id] = 0.0


def _manager(tmp_path: Path, bus: Any, instance_id: str) -> SessionManager:
    manager = SessionManager()
    manager._session_store = SessionStore(tmp_path / _INDEX)
    manager._sessions_root = str(tmp_path / _ROOT)
    manager._bus = bus
    manager._instance_id = instance_id
    return manager


def _pending_checkpoint(sid: str, turn: str, run: str, status: str = "in_progress") -> AgentCheckpoint:
    return AgentCheckpoint(
        session_id=sid,
        turn_id=turn,
        run_id=run,
        round_idx=2,
        status=status,  # type: ignore[arg-type]
        pending_tool_calls=[
            {"id": "c2", "type": "function",
             "function": {"name": "todo_write", "arguments": "{}"}}
        ],
    )


def _dangling(managed: Any) -> set[str]:
    tool_ids: set[str] = set()
    answered: set[str] = set()
    for msg in managed.studio_session.agent_messages:
        if msg.get("role") == "assistant":
            for call in msg.get("tool_calls") or []:
                tool_ids.add(str(call.get("id", "")))
        if msg.get("role") == "tool":
            answered.add(str(msg.get("tool_call_id", "")))
    return tool_ids - answered


def _runner(calls: list[dict[str, Any]], *, fail_for: tuple[str, ...] = (), hang: float = 0.0):
    async def _run(session_id: str, managed: Any, checkpoint: Any) -> bool:
        calls.append({
            "sid": session_id,
            "round_idx": checkpoint.round_idx,
            "status": checkpoint.status,
            "dangling": _dangling(managed),
        })
        if hang:
            await asyncio.sleep(hang)
        return session_id not in fail_for

    return _run


async def test_sweep_takes_over_after_peer_lock_expires(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-1"
    _seed(tmp_path, sid)
    store_a = _checkpoint_store(tmp_path)
    store_a.save(_pending_checkpoint(sid, "t1", "r1"))
    bus = _FakeBus()
    peer_lock = await bus.acquire_session_lock(sid, owner="node-a", ttl_ms=60000)
    assert peer_lock is not None
    mgr_b = _manager(tmp_path, bus, "node-b")
    calls: list[dict[str, Any]] = []
    store_b = _checkpoint_store(tmp_path)

    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store_b
    ) == []
    assert calls == []

    bus.expire(sid)
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store_b
    ) == [sid]
    assert len(calls) == 1
    assert calls[0]["round_idx"] == 2
    assert calls[0]["dangling"] == set()
    assert store_a.load(sid) is None
    managed = mgr_b.get(sid, touch=False)
    assert managed is not None and managed.execution_state == "idle"
    await peer_lock.release()


async def test_sweep_double_survivor_runs_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-2"
    _seed(tmp_path, sid)
    _checkpoint_store(tmp_path).save(_pending_checkpoint(sid, "t2", "r2"))
    bus = _FakeBus()
    mgr_b = _manager(tmp_path, bus, "node-b")
    mgr_c = _manager(tmp_path, bus, "node-c")
    calls: list[dict[str, Any]] = []
    runner = _runner(calls, hang=0.3)
    results = await asyncio.gather(
        mgr_b.recover_stranded_sessions_once(
            runtime_runner=runner, checkpoint_store=_checkpoint_store(tmp_path)
        ),
        mgr_c.recover_stranded_sessions_once(
            runtime_runner=runner, checkpoint_store=_checkpoint_store(tmp_path)
        ),
    )
    assert len(calls) == 1
    assert sorted(results[0] + results[1]) == [sid]


async def test_sweep_skips_locally_running_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-3"
    _seed(tmp_path, sid)
    store = _checkpoint_store(tmp_path)
    store.save(_pending_checkpoint(sid, "t3", "r3"))
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    managed = mgr_b.get(sid, touch=False)
    assert managed is not None
    managed.execution_state = "running"
    lock = await mgr_b.acquire_session_run_lock(sid)
    assert lock is not None
    calls: list[dict[str, Any]] = []
    try:
        assert await mgr_b.recover_stranded_sessions_once(
            runtime_runner=_runner(calls), checkpoint_store=store
        ) == []
        assert calls == []
        assert managed.execution_state == "running"
        assert store.load(sid) is not None
    finally:
        await lock.release()


async def test_sweep_skips_awaiting_confirm_checkpoint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-4"
    _seed(tmp_path, sid)
    store = _checkpoint_store(tmp_path)
    cp = _pending_checkpoint(sid, "t4", "r4", status="awaiting_confirm")
    cp.confirm_state = {"pending": [{"request_id": "req-1"}]}
    store.save(cp)
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store
    ) == []
    assert calls == []
    assert store.load(sid) is not None


async def test_sweep_disabled_by_switch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "0")
    sid = "ed007-sweep-5"
    _seed(tmp_path, sid)
    _checkpoint_store(tmp_path).save(_pending_checkpoint(sid, "t5", "r5"))
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=_checkpoint_store(tmp_path)
    ) == []
    assert calls == []


async def test_sweep_failure_marks_retry_and_continues_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    bad, good = "ed007-sweep-6bad", "ed007-sweep-6good"
    for sid, turn, run in ((bad, "t6b", "r6b"), (good, "t6g", "r6g")):
        _seed(tmp_path, sid, state="interrupted")
        _checkpoint_store(tmp_path).save(_pending_checkpoint(sid, turn, run))
        _write_marker(tmp_path, sid, {"turn_id": turn, "run_id": run, "round_idx": 2})
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    resumed = await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls, fail_for=(bad,)),
        checkpoint_store=_checkpoint_store(tmp_path),
    )
    assert resumed == [good]
    assert sorted(c["sid"] for c in calls) == sorted([bad, good])
    assert _read_marker(tmp_path, bad) == {"turn_id": "t6b", "run_id": "r6b", "round_idx": 2}
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls, fail_for=(bad,)),
        checkpoint_store=_checkpoint_store(tmp_path),
    ) == []
    assert len(calls) == 2


async def test_sweep_marker_identity_mismatch_skips(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    sid = "ed007-sweep-7"
    _seed(tmp_path, sid, state="interrupted")
    store = _checkpoint_store(tmp_path)
    store.save(_pending_checkpoint(sid, "t7", "r7"))
    _write_marker(tmp_path, sid, {"turn_id": "t7", "run_id": "r7", "round_idx": 9})
    mgr_b = _manager(tmp_path, _FakeBus(), "node-b")
    calls: list[dict[str, Any]] = []
    assert await mgr_b.recover_stranded_sessions_once(
        runtime_runner=_runner(calls), checkpoint_store=store
    ) == []
    assert calls == []
    assert store.load(sid) is not None


async def test_sweep_redis_takeover_when_fakeredis_available(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_RESUME_INTERRUPTED", "1")
    fakeredis = pytest.importorskip("fakeredis.aioredis")
    from agenticx.runtime.coordination.redis_bus import RedisBus
    from agenticx.server.redis_backend import RedisBackend
    from agenticx.studio.storage.redis_backend import RedisSessionStorage

    sid = "ed007-sweep-8"
    _seed(tmp_path, sid)
    server = fakeredis.FakeServer()
    buses, stores = [], []
    for _ in range(2):
        rb = RedisBackend(url="redis://test/0")
        rb._client = fakeredis.FakeRedis(server=server, decode_responses=True)
        rb._connected = True
        buses.append(RedisBus(redis_backend=rb))
        stores.append(CheckpointStore(SyncStorageFacade(RedisSessionStorage(redis_backend=rb))))
    stores[0].save(_pending_checkpoint(sid, "t8", "r8"))
    bus_a, bus_b = buses
    lock_a = await bus_a.acquire_session_lock(sid, owner="node-a", ttl_ms=400)
    assert lock_a is not None
    if lock_a._heartbeat_task is not None:
        lock_a._heartbeat_task.cancel()
    mgr_b = _manager(tmp_path, bus_b, "node-b")
    calls: list[dict[str, Any]] = []
    try:
        assert await mgr_b.recover_stranded_sessions_once(
            runtime_runner=_runner(calls), checkpoint_store=stores[1]
        ) == []
        await asyncio.sleep(0.6)
        assert await mgr_b.recover_stranded_sessions_once(
            runtime_runner=_runner(calls), checkpoint_store=stores[1]
        ) == [sid]
        assert len(calls) == 1
        assert stores[0].load(sid) is None
    finally:
        await bus_a.close()
        await bus_b.close()
