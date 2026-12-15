"""ED-035 offline resource limits: config contract, session-level
concurrency/hard-runtime limits, and Docker backend parameter mapping.

Idle recycle is not covered here: its semantics are unconfirmed and
remain blocked (see the ED-035 plan, FR-5). Normal completion is
never presented as idle recycle.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
import importlib
import json
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.protocol import CloudEnvironmentConfig
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.sandbox.template import SandboxTemplate
from tests.managed.conftest import make_config


MAX_RUNNING_TASKS = 1
TASK_MAX_RUNTIME_SECONDS = 0.6


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def test_environment_idle_ttl_bounds():
    base = {"type": "cloud", "sandbox_backend": "subprocess"}
    assert CloudEnvironmentConfig(**base).idle_ttl_seconds == 3600
    assert (
        CloudEnvironmentConfig(**{**base, "idle_ttl_seconds": 60}).idle_ttl_seconds
        == 60
    )
    assert (
        CloudEnvironmentConfig(**{**base, "idle_ttl_seconds": 86400}).idle_ttl_seconds
        == 86400
    )
    for bad in (59, 86401):
        with pytest.raises(ValidationError):
            CloudEnvironmentConfig(**{**base, "idle_ttl_seconds": bad})


def test_sandbox_template_resource_validation():
    assert SandboxTemplate(name="ok").validate() == []
    assert "CPU must be positive" in SandboxTemplate(name="x", cpu=0).validate()
    assert "Memory must be positive" in SandboxTemplate(
        name="x", memory_mb=0
    ).validate()
    assert "Timeout must be positive" in SandboxTemplate(
        name="x", timeout_seconds=0
    ).validate()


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


def _tool_result_texts(events: list[dict[str, Any]]) -> list[str]:
    texts = []
    for row in events:
        if row["type"] != "agent.tool_result":
            continue
        for block in row.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                texts.append(block["text"])
    return texts


async def _drive_with_limits(
    tmp_path: Path,
    factory: Any,
    *,
    max_running_tasks: int | None = None,
    task_max_runtime_seconds: float | None = None,
):
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    if max_running_tasks is not None:
        config.max_running_tasks = max_running_tasks
    if task_max_runtime_seconds is not None:
        config.task_max_runtime_seconds = task_max_runtime_seconds
    app = create_ma_app(config, llm_factory=factory)
    await app.state.ma.startup()
    obs: dict[str, Any] = {}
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
            obs = {
                "pid_by_task": {tid: procs[tid].process.pid for tid in procs},
                "returncode_by_task": {
                    tid: procs[tid].process.returncode for tid in procs
                },
                "proc_count": len(procs),
                "listed": listed.json()["data"],
            }
    finally:
        await app.state.ma.shutdown()
    return session_id, events, obs


def _emit_limit_record(request: pytest.FixtureRequest, **fields: Any) -> None:
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED035_LIMIT_RECORD " + json.dumps(fields, sort_keys=True)
        )


async def test_concurrent_task_limit_refuses_second_task(
    tmp_path, monkeypatch, request
):
    # max_running_tasks=1: second background call is refused before registering.
    factory = PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": "sleep 2", "run_in_background": True},
                        "c1",
                    )
                ],
            ),
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": "sleep 2", "run_in_background": True},
                        "c2",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )
    session_id, events, obs = await _drive_with_limits(
        tmp_path, factory, max_running_tasks=MAX_RUNNING_TASKS
    )
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created) == 1
    assert len(completed) == 1
    first_id = created[0]["task_id"]
    assert completed[0]["task_id"] == first_id

    # Association by real tool-event ids: tool_result rows carry the
    # tool_use_id of their agent.tool_use row. The first bash_exec use
    # owns the created task; the second use is the refused one. The
    # refusal is counted, not assumed.
    tool_uses = [
        r
        for r in events
        if r["type"] == "agent.tool_use" and r.get("name") == "bash_exec"
    ]
    assert len(tool_uses) == 2
    result_text_by_use: dict[str, str] = {}
    for row in events:
        if row["type"] != "agent.tool_result":
            continue
        result_text_by_use[row["tool_use_id"]] = "".join(
            block.get("text", "")
            for block in (row.get("content") or [])
            if isinstance(block, dict) and isinstance(block.get("text"), str)
        )
    first_use_id = tool_uses[0]["id"]
    second_use_id = tool_uses[1]["id"]
    assert set(result_text_by_use) == {first_use_id, second_use_id}
    assert created[0]["tool"]["tool_use_id"] == first_use_id
    refusal = f"too many background tasks (max {MAX_RUNNING_TASKS})"
    refused_texts = [t for t in result_text_by_use.values() if refusal in t]
    assert len(refused_texts) == 1
    assert refusal in result_text_by_use[second_use_id]
    assert refusal not in result_text_by_use[first_use_id]
    assert f"task_id={first_id}" in result_text_by_use[first_use_id]

    assert completed[0]["state"] == "succeeded"
    assert completed[0]["result"]["exit_code"] == 0
    assert obs["proc_count"] == 1
    assert obs["returncode_by_task"][first_id] == 0
    assert len(obs["listed"]) == 1
    _emit_limit_record(
        request,
        session_id=session_id,
        surface="max_running_tasks",
        limit=MAX_RUNNING_TASKS,
        task_id=first_id,
        task_created_count=len(created),
        refused_count=len(refused_texts),
        state=completed[0]["state"],
        event_exit_code=completed[0]["result"]["exit_code"],
        returncode=obs["returncode_by_task"][first_id],
    )


async def test_hard_runtime_cap_kills_and_fails_terminal(
    tmp_path, monkeypatch, request
):
    # task_max_runtime_seconds=0.6: overlong task ends failed/timeout.
    factory = PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": "sleep 5", "run_in_background": True},
                        "c1",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )
    session_id, events, obs = await _drive_with_limits(
        tmp_path, factory, task_max_runtime_seconds=TASK_MAX_RUNTIME_SECONDS
    )
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created) == 1 and len(completed) == 1
    assert completed[0]["task_id"] == created[0]["task_id"]
    assert completed[0]["state"] == "failed"
    assert completed[0]["error"]["type"] == "timeout"
    returncode = obs["returncode_by_task"][created[0]["task_id"]]
    assert returncode not in (None, 0)
    assert completed[0]["result"]["exit_code"] == returncode
    refused_count = sum(
        1 for t in _tool_result_texts(events) if "too many background tasks" in t
    )
    assert refused_count == 0
    _emit_limit_record(
        request,
        session_id=session_id,
        surface="task_max_runtime",
        limit=TASK_MAX_RUNTIME_SECONDS,
        task_id=created[0]["task_id"],
        task_created_count=len(created),
        refused_count=refused_count,
        state=completed[0]["state"],
        event_exit_code=completed[0]["result"]["exit_code"],
        returncode=returncode,
    )


async def test_docker_backend_maps_template_resource_limits(monkeypatch):
    recorded: dict[str, Any] = {}

    class _FakeContainers:
        def run(self, **kwargs: Any):
            recorded.update(kwargs)
            return SimpleNamespace(id="ed035fake0000")

    class _FakeDocker:
        @staticmethod
        def from_env():
            return SimpleNamespace(containers=_FakeContainers())

    backend_module = importlib.import_module("agenticx.sandbox.backends.docker")
    # Offline mapping only: do not require a host Docker CLI or daemon.
    monkeypatch.setattr(backend_module, "DOCKER_CLI_AVAILABLE", True)
    monkeypatch.setattr(backend_module, "docker", _FakeDocker)
    template = SandboxTemplate(name="ed035-limit", cpu=2.0, memory_mb=4096)
    sandbox = backend_module.DockerSandbox(
        template=template, image="python:3.11-slim"
    )

    await sandbox._start_with_sdk()

    assert recorded["mem_limit"] == "4096m"
    assert recorded["nano_cpus"] == 2_000_000_000
    assert recorded["auto_remove"] is True
    assert recorded["image"] == "python:3.11-slim"
    assert recorded["name"].endswith(sandbox.sandbox_id)
