"""ED-047 tool approval: park, allow once, deny, interrupt, re-ask.

Managed always-ask scenario only, over the real session event path:
a parked bash_exec call is resolved by tool_use_id, denial and
interrupt before approval are cancellations (not revocations), and
every later call re-parks (single-use only). Active revocation of a
granted permission has no proven product entry and stays blocked
outside this file.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
import json
import time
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

PROBE_COMMAND = "sleep 0.2; echo ed047-probe-ok"
PROBE_MARKER = "ed047-probe-ok"
DENY_MESSAGE = "ed047 test denial"


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [
            {
                "type": "agx_builtin",
                "default_policy": "always_allow",
                "configs": [{"name": "bash_exec", "policy": "always_ask"}],
            }
        ],
        "runtime": {"max_tool_rounds": 8},
    }


def _single_factory() -> PerSessionScriptFactory:
    return PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": PROBE_COMMAND, "run_in_background": True},
                        "c1",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )


class _Resp:
    def __init__(self, content: str, tool_calls: list[dict[str, Any]]):
        self.content = content
        self.tool_calls = tool_calls


class _AlternatingBashLLM:
    """Issue the probe bash call unless the last message is a tool result.

    Keyed on the trailing message rather than a call counter: only
    an explicit user "go" message issues the bash call. Tool results
    and background-task wake notifications (user-role system text)
    answer with plain text, so every bash call in these tests comes
    from an explicit user turn and parks deterministically.
    """

    def __init__(self) -> None:
        self.bash_calls = 0

    def invoke(self, messages: Any, **kwargs: Any) -> _Resp:
        def _text_of(msg: Any) -> str:
            if not isinstance(msg, dict):
                return ""
            content = msg.get("content")
            if isinstance(content, list):
                return "".join(
                    str(block.get("text", ""))
                    for block in content
                    if isinstance(block, dict)
                )
            return str(content or "")

        msgs = list(messages or [])
        # Explicit user turns are role=user messages whose text is
        # exactly "go" (the runtime also appends a system-role
        # "[user-goal-anchor] go" on every call, and background-task
        # wakes arrive as user-role notifications). Issue bash only
        # when a new explicit turn has not yet had its bash call.
        explicit_turns = sum(
            1
            for m in msgs
            if isinstance(m, dict)
            and m.get("role") == "user"
            and _text_of(m).strip() == "go"
        )
        if explicit_turns <= self.bash_calls:
            return _Resp("turn text", [])
        self.bash_calls += 1
        return _Resp(
            "",
            [
                tool_call(
                    "bash_exec",
                    {"command": PROBE_COMMAND, "run_in_background": True},
                    f"c{self.bash_calls}",
                )
            ],
        )

    def stream(self, *args: Any, **kwargs: Any):
        del args, kwargs
        return iter(())


async def _events(client: httpx.AsyncClient, session_id: str) -> list[dict[str, Any]]:
    response = await client.get(
        f"/ma/v1/sessions/{session_id}/events", params={"limit": 500}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _wait_idle(
    client: httpx.AsyncClient, session_id: str, timeout: float = 15
) -> None:
    deadline = time.monotonic() + timeout
    last: dict[str, Any] = {}
    while time.monotonic() < deadline:
        response = await client.get(f"/ma/v1/sessions/{session_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        reason = last.get("stop_reason") or {}
        if last.get("status") == "idle" and reason.get("type") == "end_turn":
            return
        await asyncio.sleep(0.05)
    rows = await _events(client, session_id)
    raise AssertionError(
        {
            "status": last.get("status"),
            "stop": (last.get("stop_reason") or {}).get("type"),
            "events": [row["type"] for row in rows],
        }
    )


async def _wait_parked(
    client: httpx.AsyncClient,
    session_id: str,
    *,
    timeout: float = 15,
    prior_task_created: int = 0,
) -> dict[str, Any]:
    """Return the pending tool_use row once the session parks on it."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        # Observe the parked state before reading the log so that a new
        # turn cannot park between a stale log read and the state read.
        response = await client.get(f"/ma/v1/sessions/{session_id}")
        assert response.status_code == 200
        reason = response.json().get("stop_reason") or {}
        events = await _events(client, session_id)
        uses = [
            r
            for r in events
            if r["type"] == "agent.tool_use" and r.get("name") == "bash_exec"
        ]
        if uses and reason.get("type") == "requires_action":
            # Still parked: no new task may exist before the resolution.
            created_now = [
                r for r in events if r["type"] == "session.task_created"
            ]
            assert len(created_now) == prior_task_created
            return uses[-1]
        await asyncio.sleep(0.05)
    raise AssertionError("session never parked on a bash_exec tool_use")


async def _resolve(
    client: httpx.AsyncClient,
    session_id: str,
    tool_use_id: str,
    result: str,
    deny_message: str | None = None,
) -> None:
    event: dict[str, Any] = {
        "type": "user.tool_confirmation",
        "tool_use_id": tool_use_id,
        "result": result,
    }
    if deny_message is not None:
        event["deny_message"] = deny_message
    posted = await client.post(
        f"/ma/v1/sessions/{session_id}/events", json={"events": [event]}
    )
    assert posted.status_code == 200, posted.text


async def _interrupt(client: httpx.AsyncClient, session_id: str) -> None:
    posted = await client.post(
        f"/ma/v1/sessions/{session_id}/events",
        json={"events": [{"type": "user.interrupt"}]},
    )
    assert posted.status_code == 200, posted.text


async def _post_user_message(client: httpx.AsyncClient, session_id: str) -> None:
    posted = await client.post(
        f"/ma/v1/sessions/{session_id}/events",
        json={
            "events": [
                {
                    "type": "user.message",
                    "content": [{"type": "text", "text": "go"}],
                }
            ]
        },
    )
    assert posted.status_code == 200, posted.text


def _result_text_for_use(events: list[dict[str, Any]], tool_use_id: str) -> str:
    texts: list[str] = []
    for row in events:
        if row["type"] != "agent.tool_result":
            continue
        if row.get("tool_use_id") != tool_use_id:
            continue
        for block in row.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                texts.append(block["text"])
    return "".join(texts)


def _emit(request: pytest.FixtureRequest, record: dict[str, Any]) -> None:
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED047_APPROVAL_RECORD " + json.dumps(record, sort_keys=True)
        )


async def _open_session(client: httpx.AsyncClient) -> str:
    created = await client.post("/ma/v1/sessions", json={"agent_id": "demo"})
    assert created.status_code == 201, created.text
    session_id = created.json()["id"]
    await _post_user_message(client, session_id)
    return session_id


async def _snapshot(
    client: httpx.AsyncClient, app: Any, session_id: str
) -> dict[str, Any]:
    await _wait_idle(client, session_id)
    events = await _events(client, session_id)
    listed = await client.get(f"/ma/v1/sessions/{session_id}/tasks")
    assert listed.status_code == 200, listed.text
    actor = app.state.ma.service._actors[("dev", session_id)]
    procs = actor.executor.tasks._procs
    completed = [r for r in events if r["type"] == "session.task_completed"]
    return {
        "events": events,
        "listed": listed.json()["data"],
        "proc_count": len(procs),
        "completed_by_task": {r["task_id"]: r for r in completed},
        "returncode_by_task": {
            tid: procs[tid].process.returncode for tid in procs
        },
    }


def _app(tmp_path: Path, factory: Any):
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    return create_ma_app(config, llm_factory=factory)


async def _client_for(app: Any):
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(
        transport=transport,
        base_url="http://ma",
        headers={"Authorization": "Bearer test-token"},
        timeout=30,
        trust_env=False,
    )


async def test_allow_once_executes_parked_bash_task(tmp_path, request):
    app = _app(tmp_path, _single_factory())
    await app.state.ma.startup()
    try:
        async with await _client_for(app) as client:
            session_id = await _open_session(client)
            use = await _wait_parked(client, session_id)
            await _resolve(client, session_id, use["id"], "allow")
            snap = await _snapshot(client, app, session_id)
    finally:
        await app.state.ma.shutdown()

    events = snap["events"]
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created) == 1 and len(completed) == 1
    task_id = created[0]["task_id"]
    assert created[0]["tool"]["tool_use_id"] == use["id"]
    assert completed[0]["task_id"] == task_id
    assert completed[0]["state"] == "succeeded"
    assert completed[0]["result"]["exit_code"] == 0
    assert PROBE_MARKER in completed[0]["result"]["output"]
    assert snap["returncode_by_task"][task_id] == 0
    assert len(snap["listed"]) == 1
    _emit(
        request,
        {
            "session_id": session_id,
            "tool_use_id": use["id"],
            "decision": "allow",
            "task_id": task_id,
            "task_created_count": len(created),
            "state": completed[0]["state"],
            "event_exit_code": completed[0]["result"]["exit_code"],
            "returncode": snap["returncode_by_task"][task_id],
        },
    )


async def test_deny_blocks_parked_bash_task_without_task(tmp_path, request):
    app = _app(tmp_path, _single_factory())
    await app.state.ma.startup()
    try:
        async with await _client_for(app) as client:
            session_id = await _open_session(client)
            use = await _wait_parked(client, session_id)
            await _resolve(
                client, session_id, use["id"], "deny", deny_message=DENY_MESSAGE
            )
            snap = await _snapshot(client, app, session_id)
    finally:
        await app.state.ma.shutdown()

    events = snap["events"]
    text = _result_text_for_use(events, use["id"])
    assert "tool use denied by user" in text
    assert DENY_MESSAGE in text
    assert [r for r in events if r["type"] == "session.task_created"] == []
    assert [r for r in events if r["type"] == "session.task_completed"] == []
    assert snap["proc_count"] == 0
    assert snap["listed"] == []
    _emit(
        request,
        {
            "session_id": session_id,
            "tool_use_id": use["id"],
            "decision": "deny",
            "task_id": None,
            "task_created_count": 0,
            "state": None,
            "event_exit_code": None,
            "returncode": None,
        },
    )


async def test_interrupt_while_parked_cancels_without_task(tmp_path, request):
    app = _app(tmp_path, _single_factory())
    await app.state.ma.startup()
    try:
        async with await _client_for(app) as client:
            session_id = await _open_session(client)
            use = await _wait_parked(client, session_id)
            await _interrupt(client, session_id)
            snap = await _snapshot(client, app, session_id)
    finally:
        await app.state.ma.shutdown()

    events = snap["events"]
    text = _result_text_for_use(events, use["id"])
    assert "interrupted while waiting for confirmation" in text
    assert [r for r in events if r["type"] == "session.task_created"] == []
    assert [r for r in events if r["type"] == "session.task_completed"] == []
    assert snap["proc_count"] == 0
    assert snap["listed"] == []
    _emit(
        request,
        {
            "session_id": session_id,
            "tool_use_id": use["id"],
            "decision": "interrupt",
            "task_id": None,
            "task_created_count": 0,
            "state": None,
            "event_exit_code": None,
            "returncode": None,
        },
    )


async def _wait_turn_settled(app: Any, session_id: str) -> None:
    """Wait until no turn task is running and no message is queued.

    Posting the next user message while the previous turn task is in
    its final queue-check window can strand it in the queue, so the
    next turn is only posted after the executor is fully settled.
    """
    actor = app.state.ma.service._actors[("dev", session_id)]
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        executor = actor.executor
        if getattr(executor, "_task", None) is None and not executor._queue:
            return
        await asyncio.sleep(0.02)
    raise AssertionError("turn never settled after idle")


async def _run_chain(
    tmp_path: Path,
    chain: str,
    first_action: str,
    second_action: str,
) -> dict[str, Any]:
    """One two-call chain in a fresh app/session.

    first_action/second_action each: "allow" | "deny" | "interrupt".
    Only an explicit second user message should trigger the next call,
    never a background completion wake.
    """
    chain_root = tmp_path / chain
    chain_root.mkdir(parents=True, exist_ok=True)
    app = _app(chain_root, StaticLLMFactory(_AlternatingBashLLM()))
    await app.state.ma.startup()
    try:
        async with await _client_for(app) as client:
            session_id = await _open_session(client)
            first_use = await _wait_parked(client, session_id)
            if first_action == "allow":
                await _resolve(client, session_id, first_use["id"], "allow")
                await _wait_idle(client, session_id)
                await _wait_turn_settled(app, session_id)
                await _post_user_message(client, session_id)
                second_use = await _wait_parked(
                    client, session_id, prior_task_created=1
                )
            elif first_action == "deny":
                await _resolve(
                    client,
                    session_id,
                    first_use["id"],
                    "deny",
                    deny_message=DENY_MESSAGE,
                )
                await _wait_idle(client, session_id)
                await _wait_turn_settled(app, session_id)
                await _post_user_message(client, session_id)
                second_use = await _wait_parked(client, session_id)
            else:  # interrupt
                await _interrupt(client, session_id)
                await _wait_idle(client, session_id)
                await _wait_turn_settled(app, session_id)
                await _post_user_message(client, session_id)
                second_use = await _wait_parked(client, session_id)

            assert second_use["id"] != first_use["id"]
            if second_action == "allow":
                await _resolve(client, session_id, second_use["id"], "allow")
            elif second_action == "deny":
                await _resolve(
                    client,
                    session_id,
                    second_use["id"],
                    "deny",
                    deny_message=DENY_MESSAGE,
                )
            else:
                await _interrupt(client, session_id)
            snap = await _snapshot(client, app, session_id)
    finally:
        await app.state.ma.shutdown()

    events = snap["events"]
    created = [r for r in events if r["type"] == "session.task_created"]
    allowed_use = first_use if first_action == "allow" else second_use
    assert [r["tool"]["tool_use_id"] for r in created] == [allowed_use["id"]]
    assert set(snap["completed_by_task"]) == {created[0]["task_id"]}
    return {
        "chain": chain,
        "session_id": session_id,
        "first_tool_use_id": first_use["id"],
        "second_tool_use_id": second_use["id"],
        "second_decision": second_action,
        "task_created_count": len(created),
        "listed_count": len(snap["listed"]),
        "_events": events,
        "_snap": snap,
    }


async def test_reask_after_allow_deny_and_interrupt(tmp_path, request):
    records: list[dict[str, Any]] = []

    allow_chain = await _run_chain(
        tmp_path, "allow_then_deny", "allow", "deny"
    )
    events_a = allow_chain.pop("_events")
    snap_a = allow_chain.pop("_snap")
    assert allow_chain["task_created_count"] == 1
    first_task_a = snap_a["completed_by_task"]
    assert len(first_task_a) == 1
    only_a = next(iter(first_task_a.values()))
    assert only_a["state"] == "succeeded"
    assert "tool use denied by user" in _result_text_for_use(
        events_a, allow_chain["second_tool_use_id"]
    )
    records.append(allow_chain)

    deny_chain = await _run_chain(
        tmp_path, "deny_then_allow", "deny", "allow"
    )
    snap_b = deny_chain.pop("_snap")
    deny_chain.pop("_events")
    assert deny_chain["task_created_count"] == 1
    assert len(snap_b["completed_by_task"]) == 1
    only_b = next(iter(snap_b["completed_by_task"].values()))
    assert only_b["state"] == "succeeded"
    task_b = only_b["task_id"]
    assert snap_b["returncode_by_task"][task_b] == 0
    records.append(deny_chain)

    interrupt_chain = await _run_chain(
        tmp_path, "interrupt_then_allow", "interrupt", "allow"
    )
    snap_c = interrupt_chain.pop("_snap")
    interrupt_chain.pop("_events")
    assert interrupt_chain["task_created_count"] == 1
    assert len(snap_c["completed_by_task"]) == 1
    only_c = next(iter(snap_c["completed_by_task"].values()))
    assert only_c["state"] == "succeeded"
    task_c = only_c["task_id"]
    assert snap_c["returncode_by_task"][task_c] == 0
    records.append(interrupt_chain)

    assert len(records) == 3
    assert all(
        r["first_tool_use_id"] != r["second_tool_use_id"] for r in records
    )
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        for record in records:
            reporter.write_line(
                "ED047_APPROVAL_RECORD " + json.dumps(record, sort_keys=True)
            )
