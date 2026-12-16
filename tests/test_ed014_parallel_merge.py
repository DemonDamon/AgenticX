#!/usr/bin/env python3
"""ED-014: parallel spawn, per-agent summaries, same-path and same-file semantics.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.runtime import agent_runtime as runtime_module
from agenticx.runtime.events import EventType
from agenticx.runtime.team_manager import (
    AgentTeamManager,
    SpawnConfig,
    SubAgentContext,
    SubAgentStatus,
)

_SUFFIXES = ("ALPHA", "BETA", "GAMMA", "DELTA", "FAIL", "OK")
_CTX = "ED014-CTX-MARKER"
_PARENT = "ED014-PARENT"
_WS = "ED014-WS"
_BOOM = "ED014-BOOM"


class _Resp:
    def __init__(self, content: str, tool_calls=None) -> None:
        self.content = content
        self.tool_calls = tool_calls or []


def _call(call_id: str, name: str, arguments: dict) -> dict:
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": arguments},
    }


def _new_state(mode: str = "tool") -> dict[str, Any]:
    return {
        "lock": threading.Lock(),
        "counts": {},
        "seen": {"ctx": set(), "parent": set(), "ws": set()},
        "mode": mode,
        "shared_path": "",
        "write_path": "",
    }


def _detect(blob: str) -> str:
    for suffix in _SUFFIXES:
        if f"ED014-{suffix}" in blob:
            return suffix
    return "UNKNOWN"


class _MarkerLLM:
    """Invoke-only fake LLM keyed by the task marker in the prompt blob."""

    def __init__(self, state: dict[str, Any]) -> None:
        self.state = state

    def invoke(self, *args: Any, **_kwargs: Any):
        blob = str(args) + str(_kwargs)
        marker = _detect(blob)
        state = self.state
        with state["lock"]:
            for key, needle in (("ctx", _CTX), ("parent", _PARENT), ("ws", _WS)):
                if needle in blob:
                    state["seen"][key].add(marker)
            state["counts"][marker] = state["counts"].get(marker, 0) + 1
            n = state["counts"][marker]
        if marker == "FAIL":
            raise RuntimeError(_BOOM)
        if n == 1 and state["mode"] == "write":
            content = f"ED014-WRITE-{marker}\n" + ("x" * 8000) + f"\nEND-{marker}"
            return _Resp(
                "need write",
                [
                    _call(
                        f"call-{marker}-w1",
                        "file_write",
                        {"path": state["write_path"], "content": content},
                    )
                ],
            )
        if n == 1:
            return _Resp(
                "need tool",
                [_call(f"call-{marker}-1", "list_files", {"path": ".", "limit": 1})],
            )
        final = f"ED014-DONE-{marker}"
        if state.get("shared_path") and marker in ("GAMMA", "DELTA"):
            final += f" produced {state['shared_path']}"
        return _Resp(final)


def _base(tmp_path: Path) -> StudioSession:
    base = StudioSession(workspace_dir=str(tmp_path))
    base.context_files = {"@file:note": _CTX}
    base.chat_history = [{"role": "user", "content": f"parent asks {_PARENT}"}]
    setattr(base, "taskspaces", [{"path": str(tmp_path), "label": _WS}])
    return base


def _manager(base, state, sink, tmp_path: Path) -> AgentTeamManager:
    return AgentTeamManager(
        llm_factory=lambda: _MarkerLLM(state),
        base_session=base,
        summary_sink=sink,
        spawn_config=SpawnConfig(max_concurrent=4, mode="run", cleanup="keep"),
    )


def _server_sink(base: StudioSession, calls: list):
    """Verbatim test double of the production sink in agenticx/studio/server.py."""

    async def sink(summary: str, context) -> None:
        aid = context.agent_id
        name = context.name
        status = context.status.value
        calls.append({"agent_id": aid, "name": name, "status": status, "summary": summary})
        pending = base.scratchpad.get("__pending_subagent_summaries__", [])
        if not isinstance(pending, list):
            pending = []
        pending.append(f"[subagent_summary] [{name}] (ID: {aid}) 状态={status}\n{summary}")
        base.scratchpad["__pending_subagent_summaries__"] = pending[-50:]
        base.chat_history.append(
            {
                "role": "assistant",
                "content": f"子智能体汇总:\n[{name}] (ID: {aid}) 状态={status}\n{summary}",
            }
        )
        base.scratchpad[f"subagent_result::{aid}"] = (
            f"[{name}] 状态={status}, 摘要: {(summary or '(无)')[:500]}"
        )

    return sink


def _recording_sink(calls: list):
    async def sink(summary: str, context) -> None:
        calls.append(
            {
                "agent_id": context.agent_id,
                "name": context.name,
                "status": context.status.value,
                "summary": summary,
            }
        )

    return sink


async def _wait_sink(calls: list, expected: int, timeout: float = 20.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if len(calls) >= expected:
            return True
        await asyncio.sleep(0.05)
    return False


async def _wait_tasks(manager: AgentTeamManager, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while manager._tasks and time.time() < deadline:
        await asyncio.sleep(0.05)


def _barrier_dispatch(rec: dict, parties: int):
    async def dispatch(*_args: Any, **_kwargs: Any) -> str:
        if rec["event"] is None:
            rec["event"] = asyncio.Event()
        rec["entered"] += 1
        rec["current"] += 1
        rec["max"] = max(rec["max"], rec["current"])
        if rec["entered"] >= parties:
            rec["ok"] = True
            rec["event"].set()
        try:
            await asyncio.wait_for(rec["event"].wait(), timeout=4)
        except asyncio.TimeoutError:
            pass
        await asyncio.sleep(0.05)
        rec["current"] -= 1
        return "ok"

    return dispatch


def test_ed014_parallel_spawn_collects_per_agent_summaries(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = _base(tmp_path)
    state = _new_state()
    calls: list = []
    events: list = []

    async def _emit(event) -> None:
        events.append(event)

    rec: dict[str, Any] = {"entered": 0, "current": 0, "max": 0, "ok": False, "event": None}
    monkeypatch.setattr(runtime_module, "dispatch_tool_async", _barrier_dispatch(rec, 2))

    async def _run() -> None:
        manager = AgentTeamManager(
            llm_factory=lambda: _MarkerLLM(state),
            base_session=base,
            event_emitter=_emit,
            summary_sink=_server_sink(base, calls),
            spawn_config=SpawnConfig(max_concurrent=4, mode="run", cleanup="keep"),
        )
        ra = await manager.spawn_subagent(
            name="PA", role="worker", task="ED014-ALPHA first task"
        )
        rb = await manager.spawn_subagent(
            name="PB", role="worker", task="ED014-BETA second task"
        )
        assert ra["ok"] is True and rb["ok"] is True
        assert await _wait_sink(calls, 2, timeout=20)
        await _wait_tasks(manager)
        assert rec["ok"] is True
        assert rec["max"] == 2
        assert rec["entered"] == 2
        by_id = {c["agent_id"]: c for c in calls}
        assert set(by_id) == {ra["agent_id"], rb["agent_id"]}
        assert Counter(c["agent_id"] for c in calls) == {
            ra["agent_id"]: 1,
            rb["agent_id"]: 1,
        }
        assert "已完成" in by_id[ra["agent_id"]]["summary"]
        assert "ED014-DONE-ALPHA" in by_id[ra["agent_id"]]["summary"]
        assert "ED014-DONE-BETA" not in by_id[ra["agent_id"]]["summary"]
        assert "已完成" in by_id[rb["agent_id"]]["summary"]
        assert "ED014-DONE-BETA" in by_id[rb["agent_id"]]["summary"]
        assert "ED014-DONE-ALPHA" not in by_id[rb["agent_id"]]["summary"]
        key_a = f"subagent_result::{ra['agent_id']}"
        key_b = f"subagent_result::{rb['agent_id']}"
        assert key_a != key_b
        assert "PA" in str(base.scratchpad.get(key_a, ""))
        assert "PB" in str(base.scratchpad.get(key_b, ""))
        pending = base.scratchpad.get("__pending_subagent_summaries__", [])
        assert len(pending) == 2
        first_lines = {str(p).splitlines()[0] for p in pending}
        assert first_lines == {
            f"[subagent_summary] [PA] (ID: {ra['agent_id']}) 状态=completed",
            f"[subagent_summary] [PB] (ID: {rb['agent_id']}) 状态=completed",
        }
        hist = [
            m.get("content", "")
            for m in base.chat_history
            if "子智能体汇总" in str(m.get("content", ""))
        ]
        assert len(hist) == 2
        completed = [
            e.data.get("agent_id")
            for e in events
            if getattr(e, "type", "") == EventType.SUBAGENT_COMPLETED.value
        ]
        assert Counter(completed) == {ra["agent_id"]: 1, rb["agent_id"]: 1}
        assert manager.get_status(ra["agent_id"])["subagent"]["status"] == "completed"
        assert manager.get_status(rb["agent_id"])["subagent"]["status"] == "completed"
        for seen_key in ("ctx", "parent", "ws"):
            assert {"ALPHA", "BETA"} <= state["seen"][seen_key]
        manager.shutdown_now()

    asyncio.run(_run())


def test_ed014_partial_failure_isolated_and_terminal_after_retry(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("AGX_SUBAGENT_MAX_ESCALATION", raising=False)
    base = _base(tmp_path)
    state = _new_state()
    calls: list = []

    async def _run() -> None:
        manager = _manager(base, state, _recording_sink(calls), tmp_path)
        r_fail = await manager.spawn_subagent(
            name="PFail", role="worker", task="ED014-FAIL doomed task"
        )
        r_ok = await manager.spawn_subagent(
            name="POk", role="worker", task="ED014-OK benign task"
        )
        assert r_fail["ok"] is True and r_ok["ok"] is True
        assert await _wait_sink(calls, 2, timeout=30)
        await _wait_tasks(manager)
        st_fail = manager.get_status(r_fail["agent_id"])["subagent"]
        st_ok = manager.get_status(r_ok["agent_id"])["subagent"]
        assert st_fail["status"] == "failed"
        assert _BOOM in (st_fail.get("error_text") or "")
        assert "Circuit-breaker" in (st_fail.get("error_text") or "")
        assert "执行失败" in (st_fail.get("result_summary") or "")
        assert _BOOM in (st_fail.get("result_summary") or "")
        assert "Circuit-breaker" not in (st_fail.get("result_summary") or "")
        assert st_ok["status"] == "completed"
        assert "ED014-DONE-OK" in (st_ok.get("result_summary") or "")
        assert Counter(c["agent_id"] for c in calls) == {
            r_fail["agent_id"]: 1,
            r_ok["agent_id"]: 1,
        }
        assert state["counts"].get("FAIL") == 2
        manager.shutdown_now()

    asyncio.run(_run())


def test_ed014_same_output_path_reported_by_both_without_conflict(tmp_path: Path) -> None:
    shared = tmp_path / "shared.txt"
    shared.write_text("ED014-SHARED\n", encoding="utf-8")
    base = _base(tmp_path)
    state = _new_state()
    state["shared_path"] = str(shared)
    calls: list = []

    async def _run() -> None:
        manager = _manager(base, state, _recording_sink(calls), tmp_path)
        ids = {}
        for suffix in ("GAMMA", "DELTA"):
            result = await manager.spawn_subagent(
                name=f"P{suffix}", role="worker", task=f"ED014-{suffix} mention task"
            )
            assert result["ok"] is True
            ids[suffix] = result["agent_id"]
        assert await _wait_sink(calls, 2, timeout=20)
        await _wait_tasks(manager)
        for suffix, aid in ids.items():
            row = manager.get_status(aid)["subagent"]
            assert row["status"] == "completed"
            assert row.get("error_text", "") == ""
            assert str(shared) in (row.get("result_summary") or "")
            assert row.get("output_files") == []
            scratch = str(base.scratchpad.get(f"subagent_result::{aid}", ""))
            assert str(shared) in scratch
            assert "产出文件" in scratch
            assert row.get("result_file") and Path(row["result_file"]).exists()
        manager.shutdown_now()

    asyncio.run(_run())


def test_ed014_merge_helpers_dedup_and_archive_and_global_arbitration(
    tmp_path: Path,
) -> None:
    manager = AgentTeamManager(
        llm_factory=lambda: _MarkerLLM(_new_state()), base_session=_base(tmp_path)
    )
    ctx = SubAgentContext(
        agent_id="sa-help1",
        name="Helper",
        role="worker",
        task="t",
        status=SubAgentStatus.COMPLETED,
        result_summary="SUMMARY",
        output_files=["/x/b.txt", "", "/x/c.txt"],
        artifacts={Path("/x/a.txt"): "1", Path("/x/b.txt"): "2"},
    )
    try:
        assert manager._merge_output_files(ctx) == ["/x/a.txt", "/x/b.txt", "/x/c.txt"]
        ctx.agent_messages = [{"role": "user", "content": "x"}]
        ctx.context_files = {"k": "v"}
        ctx.attachments = {"a": "b"}
        manager._archive_context(ctx)
        snap = manager._archived_agents["sa-help1"]
        assert snap.agent_messages == []
        assert snap.artifacts == {}
        assert snap.context_files == {}
        assert snap.attachments == {}
        assert snap.result_summary == "SUMMARY"
        assert snap.output_files == ["/x/b.txt", "", "/x/c.txt"]
        assert snap is not ctx
    finally:
        manager.shutdown_now()

    async def _run() -> None:
        m_running = AgentTeamManager(
            llm_factory=lambda: _MarkerLLM(_new_state()),
            base_session=_base(tmp_path),
            owner_session_id="sess-ed014",
        )
        m_done = AgentTeamManager(
            llm_factory=lambda: _MarkerLLM(_new_state()),
            base_session=_base(tmp_path),
            owner_session_id="sess-ed014",
        )
        try:
            running_ctx = SubAgentContext(
                agent_id="sa-dup1",
                name="RunnerOld",
                role="worker",
                task="t",
                status=SubAgentStatus.RUNNING,
                updated_at=1000.0,
            )
            done_ctx = SubAgentContext(
                agent_id="sa-dup1",
                name="DoneNew",
                role="worker",
                task="t",
                status=SubAgentStatus.COMPLETED,
                updated_at=2000.0,
            )
            m_running._agents["sa-dup1"] = running_ctx
            m_done._agents["sa-dup1"] = done_ctx
            rows = [
                r
                for r in AgentTeamManager.collect_global_statuses(session_id="sess-ed014")
                if r.get("agent_id") == "sa-dup1"
            ]
            assert len(rows) == 1
            assert rows[0]["name"] == "RunnerOld"
            assert rows[0]["status"] == "running"
            other = [
                r
                for r in AgentTeamManager.collect_global_statuses(session_id="sess-other")
                if r.get("agent_id") == "sa-dup1"
            ]
            assert other == []
        finally:
            m_running.shutdown_now()
            m_done.shutdown_now()

    asyncio.run(_run())


def test_ed014_same_file_concurrent_writes_last_writer_wins(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    write_path = str(tmp_path / "race.txt")
    state = _new_state(mode="write")
    state["write_path"] = write_path
    base = _base(tmp_path)
    calls: list = []
    original_dispatch = runtime_module.dispatch_tool_async
    rec: dict[str, Any] = {"entered": 0, "current": 0, "max": 0, "event": None}

    async def gated_dispatch(*args: Any, **kwargs: Any):
        if rec["event"] is None:
            rec["event"] = asyncio.Event()
        rec["entered"] += 1
        rec["current"] += 1
        rec["max"] = max(rec["max"], rec["current"])
        if rec["entered"] >= 2:
            rec["event"].set()
        try:
            await asyncio.wait_for(rec["event"].wait(), timeout=5)
        except asyncio.TimeoutError:
            pass
        try:
            return await original_dispatch(*args, **kwargs)
        finally:
            rec["current"] -= 1

    monkeypatch.setattr(runtime_module, "dispatch_tool_async", gated_dispatch)

    async def _run() -> None:
        manager = _manager(base, state, _recording_sink(calls), tmp_path)
        ids = {}
        for suffix in ("ALPHA", "BETA"):
            result = await manager.spawn_subagent(
                name=f"W{suffix}", role="worker", task=f"ED014-{suffix} write task"
            )
            assert result["ok"] is True
            ids[suffix] = result["agent_id"]
        assert await _wait_sink(calls, 2, timeout=30)
        await _wait_tasks(manager)
        assert rec["entered"] == 2
        assert rec["max"] == 2
        expected_path = str(Path(write_path).resolve())
        for aid in ids.values():
            row = manager.get_status(aid)["subagent"]
            assert row["status"] == "completed"
            assert row.get("error_text", "") == ""
            assert row.get("output_files") == [expected_path]
        alpha_full = "ED014-WRITE-ALPHA\n" + ("x" * 8000) + "\nEND-ALPHA"
        beta_full = "ED014-WRITE-BETA\n" + ("x" * 8000) + "\nEND-BETA"
        content = Path(write_path).read_text(encoding="utf-8")
        assert content in (alpha_full, beta_full)
        assert Counter(c["agent_id"] for c in calls) == {
            ids["ALPHA"]: 1,
            ids["BETA"]: 1,
        }
        manager.shutdown_now()

    asyncio.run(_run())
