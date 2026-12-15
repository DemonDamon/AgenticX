"""ED-034 confirmation UI projection over the real session event path.

Reuses the ED-047 session driver (loaded, not copied) and asserts
the raw wire fields the desktop adapter consumes: the parked stop
reason's pending id set, the tool_use row's evaluated policy, the
resolution/tool-result/task event order per tool_use_id, and the
raw tool_result fields (text, is_error) themselves. No client-side
status mapping is reimplemented here; no real client is launched,
and portal surface and whole-item sign-off remain blocked.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest

# Load the ED-047 driver module (dotted filename) to reuse its
# session helpers instead of copying the drive script.
_SPEC = importlib.util.spec_from_file_location(
    "ed047_tool_approval_check",
    Path(__file__).with_name("ed047_tool_approval.check.py"),
)
assert _SPEC is not None and _SPEC.loader is not None
ed047 = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = ed047
_SPEC.loader.exec_module(ed047)

DENY_MESSAGE = "ed034 test denial"


def _emit(request: pytest.FixtureRequest, record: dict[str, Any]) -> None:
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED034_UI_RECORD " + json.dumps(record, sort_keys=True)
        )


def _positions(events: list[dict[str, Any]], event_type: str) -> dict[str, int]:
    return {
        row["id"]: index
        for index, row in enumerate(events)
        if row["type"] == event_type
    }


async def _parked_session(client: httpx.AsyncClient) -> tuple[str, dict[str, Any], dict[str, Any]]:
    session_id = await ed047._open_session(client)
    use = await ed047._wait_parked(client, session_id)
    session = (await client.get(f"/ma/v1/sessions/{session_id}")).json()
    return session_id, use, session


async def test_parked_projection_exposes_pending_tool_use(tmp_path, request):
    app = ed047._app(tmp_path, ed047._single_factory())
    await app.state.ma.startup()
    try:
        async with await ed047._client_for(app) as client:
            session_id, use, session = await _parked_session(client)
            parked_events = await ed047._events(client, session_id)
            task_created_at_park = sum(
                1 for r in parked_events if r["type"] == "session.task_created"
            )
            assert task_created_at_park == 0
            # Cleanup resolution so the parked session reaches idle.
            await ed047._resolve(
                client, session_id, use["id"], "deny", DENY_MESSAGE
            )
            await ed047._wait_idle(client, session_id)
    finally:
        await app.state.ma.shutdown()

    reason = session.get("stop_reason") or {}
    assert reason.get("type") == "requires_action"
    assert reason.get("event_ids") == [use["id"]]
    assert use.get("name") == "bash_exec"
    assert use.get("evaluated_policy") == "always_ask"
    assert isinstance(use.get("input"), dict)
    assert "command" in use["input"]
    _emit(
        request,
        {
            "session_id": session_id,
            "tool_use_id": use["id"],
            "stop_reason_type": reason.get("type"),
            "event_ids": reason.get("event_ids"),
            "evaluated_policy": use.get("evaluated_policy"),
            "task_created_count": task_created_at_park,
        },
    )


async def test_allow_resolution_projects_running_to_succeeded(tmp_path, request):
    app = ed047._app(tmp_path, ed047._single_factory())
    await app.state.ma.startup()
    try:
        async with await ed047._client_for(app) as client:
            session_id, use, _session = await _parked_session(client)
            await ed047._resolve(client, session_id, use["id"], "allow")
            snap = await ed047._snapshot(client, app, session_id)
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
    assert ed047.PROBE_MARKER in completed[0]["result"]["output"]
    assert snap["returncode_by_task"][task_id] == 0
    assert len(snap["listed"]) == 1

    # Event order per tool_use_id: pending use -> confirmation ->
    # task created; task completed after created. The relative order
    # of task_created vs the (running) tool_result is recorded as
    # observed, not preset.
    use_pos = _positions(events, "agent.tool_use")[use["id"]]
    confirm_pos = next(
        i
        for i, r in enumerate(events)
        if r["type"] == "user.tool_confirmation"
        and r.get("tool_use_id") == use["id"]
    )
    created_pos = next(
        i
        for i, r in enumerate(events)
        if r["type"] == "session.task_created" and r.get("task_id") == task_id
    )
    completed_pos = next(
        i
        for i, r in enumerate(events)
        if r["type"] == "session.task_completed" and r.get("task_id") == task_id
    )
    result_rows = [
        r
        for r in events
        if r["type"] == "agent.tool_result" and r.get("tool_use_id") == use["id"]
    ]
    assert len(result_rows) == 1
    result_pos = next(i for i, r in enumerate(events) if r is result_rows[0])
    assert use_pos < confirm_pos < created_pos < completed_pos
    assert confirm_pos < result_pos
    confirm_row = events[confirm_pos]
    assert confirm_row.get("result") == "allow"
    result_text = ed047._result_text_for_use(events, use["id"])
    # The running tool_result for this same call carries the actual
    # background task id in its task_id= line; no order between the
    # task_created event and this result is assumed beyond both
    # following the confirmation.
    assert f"task_id={task_id}" in result_text
    assert result_rows[0].get("is_error") is False
    _emit(
        request,
        {
            "session_id": session_id,
            "tool_use_id": use["id"],
            "decision": "allow",
            "task_id": task_id,
            "state": completed[0]["state"],
            "event_exit_code": completed[0]["result"]["exit_code"],
            "returncode": snap["returncode_by_task"][task_id],
            "result_is_error": result_rows[0].get("is_error"),
        },
    )


async def test_deny_and_interrupt_project_cancelled_state(tmp_path, request):
    async def _run(mode: str) -> dict[str, Any]:
        app = ed047._app(tmp_path / mode, ed047._single_factory())
        await app.state.ma.startup()
        try:
            async with await ed047._client_for(app) as client:
                session_id, use, _session = await _parked_session(client)
                if mode == "deny":
                    await ed047._resolve(
                        client,
                        session_id,
                        use["id"],
                        "deny",
                        DENY_MESSAGE,
                    )
                else:
                    await ed047._interrupt(client, session_id)
                snap = await ed047._snapshot(client, app, session_id)
        finally:
            await app.state.ma.shutdown()

        events = snap["events"]
        created = [r for r in events if r["type"] == "session.task_created"]
        completed = [r for r in events if r["type"] == "session.task_completed"]
        assert created == [] and completed == []
        assert snap["proc_count"] == 0
        assert snap["listed"] == []
        rows = [
            r
            for r in events
            if r["type"] == "agent.tool_result"
            and r.get("tool_use_id") == use["id"]
        ]
        assert len(rows) == 1
        row = rows[0]
        text = ed047._result_text_for_use(events, use["id"])
        if mode == "deny":
            assert "tool use denied by user" in text
            assert DENY_MESSAGE in text
        else:
            assert "interrupted while waiting for confirmation" in text
        # Raw wire fields only: cancellation rows carry is_error and
        # the CANCELLED: prefix themselves; no client-side status
        # mapping is reimplemented or claimed here.
        assert row.get("is_error") is True
        assert text.startswith("CANCELLED:")
        return {
            "session_id": session_id,
            "tool_use_id": use["id"],
            "mode": mode,
            "result_is_error": row.get("is_error"),
            "result_prefix": text[:12],
        }

    deny_record = await _run("deny")
    interrupt_record = await _run("interrupt")
    assert deny_record["result_prefix"].startswith("CANCELLED:")
    assert interrupt_record["result_prefix"].startswith("CANCELLED:")
    for record in (deny_record, interrupt_record):
        _emit(request, record)
