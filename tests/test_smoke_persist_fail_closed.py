#!/usr/bin/env python3
"""Smoke tests for persist-before-side-effect fail-closed (G-002).

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Dict, List

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.runtime import AgentRuntime, ConfirmGate, EventType
from agenticx.runtime.agent_runtime import _sanitize_context_messages
from agenticx.runtime.checkpoint import CheckpointStore
from agenticx.runtime.coordination.write_fence import FencedWriteError
from agenticx.studio.storage.backend import SyncStorageFacade


class _ApproveGate(ConfirmGate):
    async def request_confirm(self, question: str, context: Dict[str, Any] | None = None) -> bool:
        return True


class _FakeResponse:
    def __init__(self, content: str = "done", tool_calls: list | None = None) -> None:
        self.content = content
        self.tool_calls = tool_calls or []
        self.finish_reason = "stop"
        self.reasoning_content = ""


class _TextThenDone:
    def __init__(self) -> None:
        self.invoke_calls = 0

    def invoke(self, *_args, **_kwargs):
        self.invoke_calls += 1
        return _FakeResponse("全部完成")


class _OneToolThenDone:
    def __init__(self) -> None:
        self.invoke_calls = 0

    def invoke(self, *_args, **_kwargs):
        self.invoke_calls += 1
        if self.invoke_calls == 1:
            return _FakeResponse(
                " ",
                [
                    {
                        "id": "call-1",
                        "type": "function",
                        "function": {
                            "name": "todo_write",
                            "arguments": json.dumps(
                                {"todos": [{"content": "step", "status": "pending"}]}
                            ),
                        },
                    }
                ],
            )
        return _FakeResponse("全部完成")


def _collect(runtime: AgentRuntime, session: StudioSession, text: str = "go") -> List[Dict[str, Any]]:
    async def _run() -> List[Dict[str, Any]]:
        events: List[Dict[str, Any]] = []
        async for event in runtime.run_turn(text, session):
            events.append({"type": event.type, "data": event.data})
        return events

    return asyncio.run(_run())


def test_persist_fail_blocks_llm(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_PERSIST_FAIL_CLOSED", "1")

    def _boom() -> None:
        raise OSError("disk full")

    llm = _TextThenDone()
    runtime = AgentRuntime(llm, _ApproveGate(), mid_turn_persist=_boom, max_tool_rounds=3)
    session = StudioSession()
    events = _collect(runtime, session)
    assert llm.invoke_calls == 0
    assert any(
        e["type"] == EventType.ERROR.value and e["data"].get("detector") == "persist_fail_closed"
        for e in events
    )


def test_persist_fail_skips_tool_and_keeps_pairing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_PERSIST_FAIL_CLOSED", "1")
    persist_calls = {"n": 0}
    dispatch_calls = {"n": 0}

    def _persist() -> None:
        persist_calls["n"] += 1
        if persist_calls["n"] >= 3:
            raise OSError("disk full")

    async def _fake_dispatch(*_args, **_kwargs):
        dispatch_calls["n"] += 1
        return "should-not-run"

    monkeypatch.setattr("agenticx.runtime.agent_runtime.dispatch_tool_async", _fake_dispatch)
    llm = _OneToolThenDone()
    runtime = AgentRuntime(llm, _ApproveGate(), mid_turn_persist=_persist, max_tool_rounds=4)
    session = StudioSession()
    _collect(runtime, session)
    assert dispatch_calls["n"] == 0
    sanitized = _sanitize_context_messages(session.agent_messages)
    ids = set()
    answered = set()
    for msg in sanitized:
        if msg.get("role") == "assistant":
            for call in msg.get("tool_calls") or []:
                ids.add(str(call.get("id", "")))
        if msg.get("role") == "tool":
            answered.add(str(msg.get("tool_call_id", "")))
    assert "call-1" in ids
    assert ids <= answered


def test_persist_fail_flag_off_still_runs(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("AGX_PERSIST_FAIL_CLOSED", "0")
    caplog.set_level(logging.ERROR)

    def _boom() -> None:
        raise OSError("disk full")

    llm = _OneToolThenDone()
    runtime = AgentRuntime(llm, _ApproveGate(), mid_turn_persist=_boom, max_tool_rounds=4)
    session = StudioSession()
    events = _collect(runtime, session)
    assert llm.invoke_calls >= 1
    assert any(e["type"] == EventType.TOOL_RESULT.value for e in events)
    assert "persist before" in caplog.text


def test_persist_counters_only_reset_on_success(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_PERSIST_FAIL_CLOSED", "0")
    ok_runtime = AgentRuntime(_TextThenDone(), _ApproveGate(), mid_turn_persist=lambda: None)
    before = ok_runtime._last_persist_time
    ok, _detail = ok_runtime._persist_or_abort("llm_request")
    assert ok is True
    assert ok_runtime._last_persist_time >= before

    def _boom() -> None:
        raise OSError("disk full")

    fail_runtime = AgentRuntime(_TextThenDone(), _ApproveGate(), mid_turn_persist=_boom)
    fail_runtime._persist_tool_count = 1
    fail_runtime._tools_since_persist = 3
    fail_runtime._maybe_mid_turn_persist()
    assert fail_runtime._tools_since_persist == 3


@pytest.mark.parametrize("stage", ["entry", "pending_tool", "clear"])
def test_fenced_checkpoint_is_not_an_ordinary_save_failure(stage, monkeypatch) -> None:
    attempts: list[str] = []
    dispatches: list[str] = []

    class Storage:
        def save_agent_state_sync(self, _session_id, state):
            checkpoint = state.get("checkpoint")
            phase = "clear" if not checkpoint else (
                "pending_tool" if checkpoint["pending_tool_calls"] else "entry"
            )
            attempts.append(phase)
            if phase == stage:
                raise FencedWriteError("lost ownership")

    async def dispatch(name, *_args, **_kwargs):
        dispatches.append(name)
        return "ok"

    monkeypatch.setattr("agenticx.runtime.agent_runtime.dispatch_tool_async", dispatch)
    store = CheckpointStore(SyncStorageFacade(Storage()))
    session = StudioSession()
    session.session_id = "fenced-checkpoint"
    llm = _TextThenDone() if stage == "clear" else _OneToolThenDone()
    runtime = AgentRuntime(llm, _ApproveGate(), checkpoint_store=store, max_tool_rounds=4)

    with pytest.raises(FencedWriteError, match="lost ownership"):
        _collect(runtime, session)

    assert store.save_failures == 0
    assert llm.invoke_calls == (0 if stage == "entry" else 1)
    assert attempts[-1] == stage
    assert attempts.count("clear") == (1 if stage == "clear" else 0)
    assert dispatches == []
    assert session._active_turn_id == ""


@pytest.mark.parametrize("stage", ["user_message", "llm_request", "tool_dispatch", "final"])
@pytest.mark.parametrize("fail_closed", ["0", "1"])
def test_fenced_persist_stops_turn_without_retry(stage, fail_closed, monkeypatch) -> None:
    monkeypatch.setenv("AGX_PERSIST_FAIL_CLOSED", fail_closed)
    persist_calls = 0
    dispatched = []

    def persist() -> None:
        nonlocal persist_calls
        persist_calls += 1
        if persist_calls == fail_at:
            raise FencedWriteError("lost ownership")

    async def dispatch(name, *_args, **_kwargs):
        dispatched.append(name)
        return "ok"

    monkeypatch.setattr("agenticx.runtime.agent_runtime.dispatch_tool_async", dispatch)
    fail_at = {"user_message": 1, "llm_request": 2, "tool_dispatch": 3, "final": 3}[stage]
    llm = _OneToolThenDone() if stage == "tool_dispatch" else _TextThenDone()
    runtime = AgentRuntime(llm, _ApproveGate(), mid_turn_persist=persist, max_tool_rounds=4)
    session = StudioSession()

    with pytest.raises(FencedWriteError, match="lost ownership"):
        _collect(runtime, session)

    assert persist_calls == fail_at
    assert llm.invoke_calls == (1 if stage in {"tool_dispatch", "final"} else 0)
    assert dispatched == []
    assert session._active_turn_id == ""
