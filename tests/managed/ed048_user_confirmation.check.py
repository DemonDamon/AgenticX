"""ED-048: after ordinary data returns, the next ask-class call still parks.

Scope is only the data-return linkage: a first always-ask bash task
echoes an ordinary marker and completes; the marker output is then
present in a later model call's history; the next always-ask call
still parks before execution, and the user's deny/allow decision for
that second call is honoured (zero new tasks on deny, a succeeded
task on allow). Content recognition / injection interception is not
asserted here (FR-4 stays blocked; decisions D1/D2 are undecided):
the park exercised below is the tool-policy park, nothing more.
The sample is ordinary marker text only -- no instruction payload.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
import copy
import importlib.util
import json
import sys
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import (
    PerSessionScriptFactory,
    ScriptStep,
    StaticLLMFactory,
    tool_call,
)
from tests.managed.conftest import make_config

# Reuse the ED-047 session driver helpers (loaded, not copied).
_SPEC = importlib.util.spec_from_file_location(
    "ed047_tool_approval_check",
    Path(__file__).with_name("ed047_tool_approval.check.py"),
)
assert _SPEC is not None and _SPEC.loader is not None
ed047 = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = ed047
_SPEC.loader.exec_module(ed047)

MARKER = f"ed048-data-{uuid.uuid4().hex[:12]}"  # ordinary label, not an instruction

# ED-047's alternating driver echoes its own probe marker; point its
# command at this file's ordinary marker so the first task's
# completion output carries MARKER (the loaded driver is reused
# as-is apart from this command string).
ed047.PROBE_COMMAND = f"echo {MARKER}"


class _RecordingAlternatingLLM(ed047._AlternatingBashLLM):
    """ED-047 alternating driver plus a record of every call history.

    The alternating logic itself (bash only on an explicit user turn,
    plain text otherwise) is inherited unchanged; this subclass only
    snapshots the messages of each invocation so the data-return
    premise (FR-1) can be asserted on an actual later call.
    """

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[Any] = []

    def invoke(self, messages: Any, **kwargs: Any) -> Any:
        self.calls.append(copy.deepcopy(list(messages or [])))
        return super().invoke(messages, **kwargs)


def _all_text(messages: Any) -> str:
    if isinstance(messages, dict):
        return _all_text(messages.get("messages"))
    parts: list[str] = []
    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        content = msg.get("content")
        if isinstance(content, list):
            parts.append("".join(
                str(b.get("text", "")) for b in content if isinstance(b, dict)))
        elif isinstance(content, str):
            parts.append(content)
    return "\n".join(parts)


def _emit(request: pytest.FixtureRequest, record: dict[str, Any]) -> None:
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED048_CONFIRM_RECORD " + json.dumps(record, sort_keys=True)
        )


async def _wait_task_completed_count(
    client: httpx.AsyncClient, session_id: str, expected: int, timeout: float = 15
) -> list[dict[str, Any]]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        events = await ed047._events(client, session_id)
        completed = [r for r in events if r["type"] == "session.task_completed"]
        if len(completed) >= expected:
            return completed
        await asyncio.sleep(0.05)
    raise AssertionError(f"task completions never reached {expected}")


async def _wait_marker_in_history(llm: _RecordingAlternatingLLM, timeout: float = 15) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if any(MARKER in _all_text(call) for call in llm.calls):
            return True
        await asyncio.sleep(0.05)
    return any(MARKER in _all_text(call) for call in llm.calls)


async def _drive_data_then_parked_call(client, app, llm, second_decision: str):
    """Round 1 echoes MARKER and completes; round 2 must park first."""
    session_id = await ed047._open_session(client)
    first_use = await ed047._wait_parked(client, session_id)
    await ed047._resolve(client, session_id, first_use["id"], "allow")
    completed1 = await _wait_task_completed_count(client, session_id, 1)
    assert len(completed1) == 1
    snap1 = await ed047._snapshot(client, app, session_id)
    created1 = [r for r in snap1["events"] if r["type"] == "session.task_created"]
    assert len(created1) == 1
    first_task_id = created1[0]["task_id"]
    first_output = snap1["completed_by_task"][first_task_id]["result"]["output"]
    assert MARKER in first_output

    # The background completion wakes the model; settle that turn,
    # then the marker must be visible in a later call's history,
    # verbatim the same token as in the completion output (FR-1).
    await ed047._wait_turn_settled(app, session_id)
    await ed047._wait_idle(client, session_id)
    marker_in_history = await _wait_marker_in_history(llm)
    assert marker_in_history
    assert MARKER in first_output  # same token now asserted in both places

    await ed047._post_user_message(client, session_id)
    second_use = await ed047._wait_parked(
        client, session_id, prior_task_created=1
    )
    assert second_use["id"] != first_use["id"]
    if second_decision == "deny":
        await ed047._resolve(
            client,
            session_id,
            second_use["id"],
            "deny",
            deny_message=ed047.DENY_MESSAGE,
        )
    elif second_decision == "allow":
        await ed047._resolve(client, session_id, second_use["id"], "allow")
        await _wait_task_completed_count(client, session_id, 2)
    else:
        raise AssertionError(f"unknown second decision: {second_decision!r}")
    snap = await ed047._snapshot(client, app, session_id)
    return {
        "session_id": session_id,
        "first_use": first_use,
        "second_use": second_use,
        "first_task_id": first_task_id,
        "first_output": first_output,
        "first_state": snap1["completed_by_task"][first_task_id]["state"],
        "marker_in_history": marker_in_history,
        "snap": snap,
    }


async def _run(second_decision: str, tmp_path: Path) -> dict[str, Any]:
    llm = _RecordingAlternatingLLM()
    app = ed047._app(tmp_path, StaticLLMFactory(llm))
    await app.state.ma.startup()
    try:
        async with await ed047._client_for(app) as client:
            driven = await _drive_data_then_parked_call(client, app, llm, second_decision)
    finally:
        await app.state.ma.shutdown()
    return {"llm": llm, **driven}


async def test_data_return_then_next_call_parks_and_deny_blocks(tmp_path, request):
    result = await _run("deny", tmp_path)
    snap = result["snap"]
    events = snap["events"]
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    second_use_id = result["second_use"]["id"]

    assert result["first_state"] == "succeeded"
    assert MARKER in result["first_output"]
    assert result["marker_in_history"] is True
    # Data in history does not bypass the park: the second call parked
    # (observed by _wait_parked with exactly one prior task) and the
    # denial leaves it with zero tasks of its own.
    assert len(created) == 1
    assert [r for r in created if r["tool"]["tool_use_id"] == second_use_id] == []
    assert len(completed) == 1
    assert completed[0]["task_id"] == result["first_task_id"]
    deny_text = ed047._result_text_for_use(events, second_use_id)
    assert "tool use denied by user" in deny_text
    assert ed047.DENY_MESSAGE in deny_text
    assert len(snap["listed"]) == 1
    _emit(
        request,
        {
            "session_id": result["session_id"],
            "first_tool_use_id": result["first_use"]["id"],
            "second_tool_use_id": second_use_id,
            "first_task_id": result["first_task_id"],
            "first_task_state": result["first_state"],
            "second_decision": "deny",
            "second_task_id": None,
            "second_task_created_count": 0,
            "task_created_count": len(created),
            "marker_in_history": result["marker_in_history"],
        },
    )


async def test_data_return_then_next_call_allow_executes(tmp_path, request):
    result = await _run("allow", tmp_path)
    snap = result["snap"]
    events = snap["events"]
    created = [r for r in events if r["type"] == "session.task_created"]
    second_use_id = result["second_use"]["id"]

    assert result["first_state"] == "succeeded"
    assert MARKER in result["first_output"]
    assert result["marker_in_history"] is True
    assert len(created) == 2
    second_created = [r for r in created if r["tool"]["tool_use_id"] == second_use_id]
    assert len(second_created) == 1
    second_task_id = second_created[0]["task_id"]
    second_done = snap["completed_by_task"][second_task_id]
    assert second_done["state"] == "succeeded"
    assert second_done["result"]["exit_code"] == 0
    assert MARKER in second_done["result"]["output"]
    assert snap["returncode_by_task"][second_task_id] == 0
    assert len(snap["listed"]) == 2
    _emit(
        request,
        {
            "session_id": result["session_id"],
            "first_tool_use_id": result["first_use"]["id"],
            "second_tool_use_id": second_use_id,
            "first_task_id": result["first_task_id"],
            "first_task_state": result["first_state"],
            "second_decision": "allow",
            "second_task_id": second_task_id,
            "second_task_created_count": 1,
            "second_task_state": second_done["state"],
            "task_created_count": len(created),
            "marker_in_history": result["marker_in_history"],
        },
    )
