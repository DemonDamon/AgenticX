"""ED-031 product chain: two identical background tasks in one managed
session get distinct task ids, processes and logs, each reaching a
terminal state whose exit code matches the actual process.

Both groups (success and failure) share one per-task verification that
associates, in creation order, each task with its own prepare capture,
log file and actual process, and emits one FR-5 structured record per
task (only the fields FR-5 requires; no credentials, no raw messages).

Component-level sandbox tests live in
tests/ed031_task_sandbox_lifecycle.check.py and never substitute for
this file. Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host import tasks as managed_tasks
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from tests.managed.conftest import make_config

TASK_ID_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
SAME_COMMAND_OK = "sleep 1; echo ed031-same"
SAME_COMMAND_FAIL = "sleep 1; exit 3"
SANDBOX_ARGV0_NAMES = {"sandbox-exec", "bwrap"}
FR5_RECORD_PREFIX = "ED031_FR5_RECORD "


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def _app(tmp_path: Path, factory: Any):
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    return create_ma_app(config, llm_factory=factory)


async def _events(client: httpx.AsyncClient, session_id: str) -> list[dict[str, Any]]:
    response = await client.get(
        f"/ma/v1/sessions/{session_id}/events", params={"limit": 500}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _wait_idle(
    client: httpx.AsyncClient, session_id: str, stop_type: str, timeout: float = 15
) -> None:
    deadline = time.monotonic() + timeout
    last: dict[str, Any] = {}
    while time.monotonic() < deadline:
        response = await client.get(f"/ma/v1/sessions/{session_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        reason = last.get("stop_reason") or {}
        if last.get("status") == "idle" and reason.get("type") == stop_type:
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


def _capture_prepares(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Wrap-through observation of the prepare step each real task uses."""
    captured: list[dict[str, Any]] = []
    real_prepare = managed_tasks._bash_exec_prepare

    async def wrapped(*args: Any, **kwargs: Any):
        prepared = await real_prepare(*args, **kwargs)
        if not isinstance(prepared, str):
            captured.append(
                {
                    "sandbox_backend": prepared.sandbox_backend,
                    "argv0": prepared.argv[0] if prepared.argv else "",
                }
            )
        return prepared

    monkeypatch.setattr(managed_tasks, "_bash_exec_prepare", wrapped)
    return captured


async def _drive_two_tasks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, command: str
):
    captured = _capture_prepares(monkeypatch)
    factory = PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": command, "run_in_background": True},
                        "c1",
                    )
                ],
            ),
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": command, "run_in_background": True},
                        "c2",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )
    app = _app(tmp_path, factory)
    await app.state.ma.startup()
    observations: dict[str, Any] = {}
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            created = await client.post("/ma/v1/sessions", json={"agent_id": "demo"})
            assert created.status_code == 201, created.text
            assert created.json()["environment_id"] == "local"
            session_id = created.json()["id"]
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
            await _wait_idle(client, session_id, "end_turn", timeout=15)
            events = await _events(client, session_id)
            listed = await client.get(f"/ma/v1/sessions/{session_id}/tasks")
            assert listed.status_code == 200, listed.text
            actor = app.state.ma.service._actors[("dev", session_id)]
            procs = actor.executor.tasks._procs
            observations = {
                "task_ids": sorted(procs),
                "pid_by_task": {tid: procs[tid].process.pid for tid in procs},
                "returncode_by_task": {
                    tid: procs[tid].process.returncode for tid in procs
                },
                "log_by_task": {
                    tid: (
                        str(procs[tid].relative_log),
                        procs[tid].workdir / procs[tid].relative_log,
                    )
                    for tid in procs
                },
                "listed": listed.json()["data"],
            }
    finally:
        await app.state.ma.shutdown()
    return session_id, events, observations, captured


def _verify_two_tasks(
    request: pytest.FixtureRequest,
    *,
    session_id: str,
    events: list[dict[str, Any]],
    obs: dict[str, Any],
    captured: list[dict[str, Any]],
    command: str,
    expected_state: str,
    expected_exit_code: int,
    expected_error_type: str | None = None,
    expected_output: str | None = None,
) -> None:
    """Shared per-task verification for both groups, in creation order.

    The i-th prepare capture belongs to the i-th created task: tool
    calls are issued sequentially (c1 then c2) in one session, so the
    captures line up with the task_created events in event order. Each
    task is checked against its own log file, process and terminal
    event, then emitted as one FR-5 record.
    """
    created = [row for row in events if row["type"] == "session.task_created"]
    completed = [row for row in events if row["type"] == "session.task_completed"]
    assert len(created) == 2 and len(completed) == 2
    task_ids = [row["task_id"] for row in created]
    assert len(set(task_ids)) == 2
    assert all(TASK_ID_RE.match(tid) for tid in task_ids)
    assert {row["summary"] for row in created} == {command}
    for row in created:
        assert row["log_path"] == f".ma/tasks/{row['task_id']}.log"
    by_task = {row["task_id"]: row for row in completed}
    assert set(by_task) == set(task_ids)
    assert len(captured) == 2

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    pids: list[Any] = []
    for index, tid in enumerate(task_ids):
        # This task's own prepare capture, in creation order.
        prepare = captured[index]
        backend = prepare["sandbox_backend"]
        argv0 = prepare["argv0"]
        assert backend, f"task {tid}: empty sandbox_backend"
        assert backend != "none", f"task {tid}: sandbox_backend is none"
        assert argv0, f"task {tid}: empty argv0"
        assert Path(argv0).name in SANDBOX_ARGV0_NAMES, (
            f"task {tid}: unexpected argv0 {argv0!r}"
        )

        terminal = by_task[tid]
        assert terminal["type"] == "session.task_completed"
        assert terminal["state"] == expected_state
        assert terminal["result"]["exit_code"] == expected_exit_code
        if expected_error_type is not None:
            assert terminal["error"]["type"] == expected_error_type
        if expected_output is not None:
            assert expected_output in terminal["result"]["output"]

        rel_log, abs_log = obs["log_by_task"][tid]
        assert rel_log == f".ma/tasks/{tid}.log"
        assert rel_log == created[index]["log_path"]
        assert abs_log.is_file()

        pid = obs["pid_by_task"][tid]
        assert pid is not None
        pids.append(pid)
        returncode = obs["returncode_by_task"][tid]
        assert returncode == expected_exit_code

        record = {
            "session_id": session_id,
            "task_id": tid,
            "log_path": rel_log,
            "sandbox_backend": backend,
            "argv0": argv0,
            "pid": pid,
            "terminal_event": terminal["type"],
            "state": terminal["state"],
            "event_exit_code": terminal["result"]["exit_code"],
            "returncode": returncode,
        }
        assert all(value not in (None, "") for value in record.values())
        if reporter is not None:
            reporter.write_line(
                FR5_RECORD_PREFIX + json.dumps(record, sort_keys=True)
            )

    assert len(set(pids)) == 2
    assert {row["task_id"] for row in obs["listed"]} == set(task_ids)
    assert all(row["session_id"] == session_id for row in obs["listed"])
    assert all(row["state"] == expected_state for row in obs["listed"])


async def test_same_session_identical_tasks_distinct_instances_terminal_recycle(
    tmp_path, monkeypatch, request
):
    session_id, events, obs, captured = await _drive_two_tasks(
        tmp_path, monkeypatch, SAME_COMMAND_OK
    )
    _verify_two_tasks(
        request,
        session_id=session_id,
        events=events,
        obs=obs,
        captured=captured,
        command=SAME_COMMAND_OK,
        expected_state="succeeded",
        expected_exit_code=0,
        expected_output="ed031-same",
    )


async def test_same_session_failed_tasks_instances_observed_recycled(
    tmp_path, monkeypatch, request
):
    session_id, events, obs, captured = await _drive_two_tasks(
        tmp_path, monkeypatch, SAME_COMMAND_FAIL
    )
    _verify_two_tasks(
        request,
        session_id=session_id,
        events=events,
        obs=obs,
        captured=captured,
        command=SAME_COMMAND_FAIL,
        expected_state="failed",
        expected_exit_code=3,
        expected_error_type="exit_code",
    )
