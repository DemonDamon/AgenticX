"""ED-033 configured-policy denial for managed background bash tasks.

Configured enterprise deny and sandbox-unavailable-under-network-deny
both refuse the call before any task or process exists; the
unconfigured control shows the same normal command executing with
product defaults unchanged. Refusal records carry only counts and
category identifiers (no command text, parameters or raw messages).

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

from agenticx.managed.host import tasks as managed_tasks
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.protocol import EnvironmentRecord
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.runtime.command_sandbox import CommandSandboxUnavailable
from agenticx.runtime.enterprise_agent_policy import EnterpriseAgentPolicy
from tests.managed.conftest import make_config

BASH_COMMAND = "sleep 1; echo ed033-control"
DENIED_ENV_ID = "ed033-deny-env"


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def _deny_network_environment() -> EnvironmentRecord:
    return EnvironmentRecord.model_validate(
        {
            "id": DENIED_ENV_ID,
            "tenant_id": "dev",
            "name": "ED-033 network-deny test environment",
            "type": "cloud",
            "config": {
                "type": "cloud",
                "sandbox_backend": "subprocess",
                "egress_allow_domains": ["allowed.example"],
                "idle_ttl_seconds": 120,
            },
            "status": "active",
        }
    )


def _app(tmp_path: Path, factory: Any, *, policy=None, environments=None):
    config = make_config(tmp_path, manifest=_manifest(), policy=policy)
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    if environments:
        config.environments = {**config.environments, **environments}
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


def _tool_result_texts(events: list[dict[str, Any]]) -> list[str]:
    texts = []
    for row in events:
        if row["type"] != "agent.tool_result":
            continue
        for block in row.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                texts.append(block["text"])
    return texts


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


def _factory() -> PerSessionScriptFactory:
    return PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": BASH_COMMAND, "run_in_background": True},
                        "c1",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )


async def _drive(
    tmp_path: Path,
    factory: Any,
    *,
    policy: Any = None,
    environments: dict[str, Any] | None = None,
    environment_id: str | None = None,
):
    app = _app(tmp_path, factory, policy=policy, environments=environments)
    await app.state.ma.startup()
    snapshot: dict[str, Any] = {}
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
            snapshot = {
                "proc_count": len(actor.executor.tasks._procs),
                "listed_count": len(listed.json()["data"]),
                "listed": listed.json()["data"],
                "command_network": (
                    actor.executor._bundle.session.managed_command_network
                ),
            }
    finally:
        await app.state.ma.shutdown()
    return session_id, events, snapshot


async def _drive_refusal(
    tmp_path: Path,
    factory: Any,
    *,
    policy: Any = None,
    environments: dict[str, Any] | None = None,
    environment_id: str | None = None,
):
    session_id, events, snapshot = await _drive(
        tmp_path,
        factory,
        policy=policy,
        environments=environments,
        environment_id=environment_id,
    )
    return (
        session_id,
        events,
        snapshot["proc_count"],
        snapshot["listed_count"],
    )


def _verify_refusal(
    request: pytest.FixtureRequest,
    *,
    session_id: str,
    events: list[dict[str, Any]],
    proc_count: int,
    listed_count: int,
    surface: str,
    subject: str,
    expected_substring: str,
) -> None:
    texts = _tool_result_texts(events)
    assert any(expected_substring in text for text in texts), texts
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert created == [] and completed == []
    assert proc_count == 0
    assert listed_count == 0

    record = {
        "session_id": session_id,
        "surface": surface,
        "subject": subject,
        "decision": "deny",
        "task_created_count": 0,
        "proc_count": proc_count,
        "listed_task_count": listed_count,
    }
    assert all(v not in (None, "") for v in record.values())
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED033_DENIAL_RECORD " + json.dumps(record, sort_keys=True)
        )


def _unavailable_plan(*args: Any, **kwargs: Any):
    raise CommandSandboxUnavailable("ed033 test double: backend unavailable")


async def test_enterprise_denied_bash_task_refused_before_execution(
    tmp_path, monkeypatch, request
):
    # Configured enterprise deny for bash_exec: refused before any task exists.
    policy = EnterpriseAgentPolicy(denied=("bash_exec",))
    session_id, events, proc_count, listed_count = await _drive_refusal(
        tmp_path, _factory(), policy=policy
    )
    _verify_refusal(
        request,
        session_id=session_id,
        events=events,
        proc_count=proc_count,
        listed_count=listed_count,
        surface="enterprise_policy",
        subject="bash_exec",
        expected_substring="denied by enterprise policy",
    )


async def test_sandbox_unavailable_under_configured_network_deny_refuses_execution(
    tmp_path, monkeypatch, request
):
    # Configured non-empty egress -> command_network == "deny" (ED-032 chain);
    # sandbox plan unavailable is the anomaly: refuse, never start the command.
    monkeypatch.setattr(
        "agenticx.runtime.command_sandbox.build_command_sandbox_plan",
        _unavailable_plan,
    )
    env = _deny_network_environment()
    session_id, events, proc_count, listed_count = await _drive_refusal(
        tmp_path,
        _factory(),
        environments={DENIED_ENV_ID: env},
        environment_id=DENIED_ENV_ID,
    )
    _verify_refusal(
        request,
        session_id=session_id,
        events=events,
        proc_count=proc_count,
        listed_count=listed_count,
        surface="command_sandbox_unavailable",
        subject="bash_exec",
        expected_substring="command sandbox unavailable",
    )


async def test_unconfigured_policy_same_task_executes_normally(
    tmp_path, monkeypatch, request
):
    # Control group: no enterprise deny, default environment (empty allow
    # list). The same normal command must execute and terminate normally.
    captured = _capture_prepares(monkeypatch)  # ED-031 same wrap-through
    session_id, events, snapshot = await _drive(tmp_path, _factory())
    created = [r for r in events if r["type"] == "session.task_created"]
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created) == 1 and len(completed) == 1
    assert completed[0]["task_id"] == created[0]["task_id"]
    assert completed[0]["state"] == "succeeded"
    assert completed[0]["result"]["exit_code"] == 0
    assert "ed033-control" in completed[0]["result"]["output"]
    assert snapshot["command_network"] == "inherit"
    assert snapshot["listed_count"] == 1
    assert len(captured) == 1
    assert captured[0]["sandbox_backend"] not in ("", "none")
    assert Path(captured[0]["argv0"]).name in {"sandbox-exec", "bwrap"}
