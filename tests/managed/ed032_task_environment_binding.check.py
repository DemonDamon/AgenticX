"""ED-031 chain reused; per-task environment binding records.

Two identical background tasks in one real managed session are each
associated, in creation order, with the environment bound at session
creation (creation echo, fetched session record and the running
actor's environment snapshot), the command-network value that the
configured egress list actually produces for this session, their own
prepare capture, log file and actual process. Each task then emits
one ED032_BINDING_RECORD line with only the fields this plan
requires. Record-only environment fields (image, idle TTL, the
environment's sandbox_backend label) are snapshot values, never
claimed as execution effects.

Run explicitly by path only; not part of default collection.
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
from agenticx.managed.protocol import EnvironmentRecord
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from tests.managed.conftest import make_config

TASK_ID_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
SAME_COMMAND_OK = "sleep 1; echo ed032-same"
CUSTOM_ENV_ID = "ed032-env"
SANDBOX_ARGV0_NAMES = {"sandbox-exec", "bwrap"}


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def _custom_environment() -> EnvironmentRecord:
    return EnvironmentRecord.model_validate(
        {
            "id": CUSTOM_ENV_ID,
            "tenant_id": "dev",
            "name": "ED-032 test cloud environment",
            "type": "cloud",
            "config": {
                "type": "cloud",
                "sandbox_backend": "subprocess",
                "image": "python:3.11-slim",
                "egress_allow_domains": ["allowed.example"],
                "idle_ttl_seconds": 120,
            },
            "status": "active",
        }
    )


def _app(tmp_path: Path, factory: Any, *, extra_environments: dict[str, Any]):
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    if extra_environments:
        config.environments = {**config.environments, **extra_environments}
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
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    extra_environments: dict[str, Any],
    environment_id: str | None,
):
    captured = _capture_prepares(monkeypatch)
    factory = PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": SAME_COMMAND_OK, "run_in_background": True},
                        "c1",
                    )
                ],
            ),
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": SAME_COMMAND_OK, "run_in_background": True},
                        "c2",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )
    app = _app(tmp_path, factory, extra_environments=extra_environments)
    await app.state.ma.startup()
    observations: dict[str, Any] = {}
    created_payload: dict[str, Any] = {}
    fetched_payload: dict[str, Any] = {}
    env_snapshot: dict[str, Any] = {}
    command_network: Any = None
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            body: dict[str, Any] = {"agent_id": "demo"}
            if environment_id is not None:
                body["environment_id"] = environment_id
            created = await client.post("/ma/v1/sessions", json=body)
            assert created.status_code == 201, created.text
            created_payload = created.json()
            session_id = created_payload["id"]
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
            fetched = await client.get(f"/ma/v1/sessions/{session_id}")
            assert fetched.status_code == 200, fetched.text
            fetched_payload = fetched.json()
            events = await _events(client, session_id)
            listed = await client.get(f"/ma/v1/sessions/{session_id}/tasks")
            assert listed.status_code == 200, listed.text
            actor = app.state.ma.service._actors[("dev", session_id)]
            procs = actor.executor.tasks._procs
            env_snapshot = actor.environment.model_dump(mode="json")
            command_network = actor.executor._bundle.session.managed_command_network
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
    return (
        session_id,
        created_payload,
        fetched_payload,
        env_snapshot,
        command_network,
        events,
        observations,
        captured,
    )


def _verify_bound_tasks(
    request: pytest.FixtureRequest,
    *,
    session_id: str,
    created_payload: dict[str, Any],
    fetched_payload: dict[str, Any],
    env_snapshot: dict[str, Any],
    command_network: Any,
    events: list[dict[str, Any]],
    obs: dict[str, Any],
    captured: list[dict[str, Any]],
    expected_environment_id: str,
    expected_config: dict[str, Any],
    expected_command_network: str,
) -> None:
    # Creation echo, fetched record and actor snapshot agree with each
    # other and with the requested environment, field by field.
    assert created_payload["environment_id"] == expected_environment_id
    assert fetched_payload["environment_id"] == expected_environment_id
    assert env_snapshot["id"] == expected_environment_id
    assert env_snapshot["type"] == "cloud"
    cfg = env_snapshot["config"]
    assert cfg["sandbox_backend"] == expected_config["sandbox_backend"]
    assert cfg["image"] == expected_config["image"]
    assert cfg["egress_allow_domains"] == expected_config["egress_allow_domains"]
    assert cfg["idle_ttl_seconds"] == expected_config["idle_ttl_seconds"]
    assert command_network == expected_command_network

    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created) == 2 and len(completed) == 2
    task_ids = [r["task_id"] for r in created]  # creation order
    assert len(set(task_ids)) == 2
    assert all(TASK_ID_RE.match(t) for t in task_ids)
    assert {r["summary"] for r in created} == {SAME_COMMAND_OK}
    assert len(captured) == 2

    completed_ids = [r["task_id"] for r in completed]
    assert len(completed_ids) == len(set(completed_ids)) == 2
    assert set(completed_ids) == set(task_ids)
    # Per-task order in the original event sequence: each task's own
    # created event precedes its own completed event. No ordering is
    # asserted between the two tasks' completions.
    created_pos = {
        r["task_id"]: i
        for i, r in enumerate(events)
        if r["type"] == "session.task_created"
    }
    completed_pos = {
        r["task_id"]: i
        for i, r in enumerate(events)
        if r["type"] == "session.task_completed"
    }
    assert len(created_pos) == 2 and len(completed_pos) == 2
    for tid in task_ids:
        assert created_pos[tid] < completed_pos[tid]

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    records: list[dict[str, Any]] = []
    pids: list[Any] = []
    for index, tid in enumerate(task_ids):
        prepare = captured[index]  # creation-order association, as in ED-031
        backend, argv0 = prepare["sandbox_backend"], prepare["argv0"]
        assert backend and backend != "none"
        assert argv0 and Path(argv0).name in SANDBOX_ARGV0_NAMES
        terminal = {r["task_id"]: r for r in completed}[tid]
        assert terminal["state"] == "succeeded"
        assert terminal["result"]["exit_code"] == 0
        assert "ed032-same" in terminal["result"]["output"]
        rel_log, abs_log = obs["log_by_task"][tid]
        assert rel_log == f".ma/tasks/{tid}.log" == created[index]["log_path"]
        assert abs_log.is_file()
        pid = obs["pid_by_task"][tid]
        assert pid is not None
        pids.append(pid)
        assert obs["returncode_by_task"][tid] == 0

        record = {
            "session_id": session_id,
            "environment_id": expected_environment_id,
            "environment_type": "cloud",
            "env_sandbox_backend": cfg["sandbox_backend"],
            "image": cfg["image"],
            "egress_allow_domains": cfg["egress_allow_domains"],
            "idle_ttl_seconds": cfg["idle_ttl_seconds"],
            "command_network": command_network,
            "task_id": tid,
            "log_path": rel_log,
            "prepare_sandbox_backend": backend,
            "argv0": argv0,
            "pid": pid,
            "state": terminal["state"],
            "event_exit_code": terminal["result"]["exit_code"],
            "returncode": obs["returncode_by_task"][tid],
        }
        # Completeness: every field present; only the record-only image
        # field may legitimately be null (default local environment).
        assert set(record) == {
            "session_id",
            "environment_id",
            "environment_type",
            "env_sandbox_backend",
            "image",
            "egress_allow_domains",
            "idle_ttl_seconds",
            "command_network",
            "task_id",
            "log_path",
            "prepare_sandbox_backend",
            "argv0",
            "pid",
            "state",
            "event_exit_code",
            "returncode",
        }
        for key, value in record.items():
            if key == "image":
                continue
            assert value not in (None, ""), key
        records.append(record)

    assert len(set(pids)) == 2
    assert len(obs["listed"]) == 2
    assert {r["task_id"] for r in obs["listed"]} == set(task_ids)
    assert all(r["session_id"] == session_id for r in obs["listed"])
    assert all(r["state"] == "succeeded" for r in obs["listed"])

    # Emit records only after every assertion above has passed.
    if reporter is not None:
        for record in records:
            reporter.write_line(
                "ED032_BINDING_RECORD " + json.dumps(record, sort_keys=True)
            )


async def test_custom_environment_binding_recorded_per_task(
    tmp_path, monkeypatch, request
):
    env = _custom_environment()
    (
        session_id,
        created_payload,
        fetched_payload,
        env_snapshot,
        command_network,
        events,
        obs,
        captured,
    ) = await _drive_two_tasks(
        tmp_path,
        monkeypatch,
        extra_environments={CUSTOM_ENV_ID: env},
        environment_id=CUSTOM_ENV_ID,
    )
    _verify_bound_tasks(
        request,
        session_id=session_id,
        created_payload=created_payload,
        fetched_payload=fetched_payload,
        env_snapshot=env_snapshot,
        command_network=command_network,
        events=events,
        obs=obs,
        captured=captured,
        expected_environment_id=CUSTOM_ENV_ID,
        expected_config={
            "sandbox_backend": "subprocess",
            "image": "python:3.11-slim",
            "egress_allow_domains": ["allowed.example"],
            "idle_ttl_seconds": 120,
        },
        expected_command_network="deny",
    )


async def test_default_environment_binding_recorded_per_task(
    tmp_path, monkeypatch, request
):
    (
        session_id,
        created_payload,
        fetched_payload,
        env_snapshot,
        command_network,
        events,
        obs,
        captured,
    ) = await _drive_two_tasks(
        tmp_path,
        monkeypatch,
        extra_environments={},
        environment_id=None,
    )
    _verify_bound_tasks(
        request,
        session_id=session_id,
        created_payload=created_payload,
        fetched_payload=fetched_payload,
        env_snapshot=env_snapshot,
        command_network=command_network,
        events=events,
        obs=obs,
        captured=captured,
        expected_environment_id="local",
        expected_config={
            "sandbox_backend": "subprocess",
            "image": None,
            "egress_allow_domains": [],
            "idle_ttl_seconds": 3600,
        },
        expected_command_network="inherit",
    )
