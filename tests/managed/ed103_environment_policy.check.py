"""ED-103 admin environment policy delivery: saved -> received -> effective.

Offline synthetic business flow only: a recording fake transport and
a fake clock prove the runtime receive/TTL sequence, and one mutable
registry injected into the real host proves that a later session
consumes the updated snapshot while an earlier session does not.
No network, no real accounts, no services started.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.ids import new_ulid
from agenticx.managed.protocol import (
    AgentRecord,
    AgentVersionRecord,
    EnvironmentRecord,
)
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from tests.managed.conftest import make_config

# The enterprise runtime package lives outside the root test tree;
# insert its parent so its registry/client can be exercised in-process.
_RUNTIME_ROOT = Path(__file__).resolve().parents[2] / "enterprise" / "apps" / "agent-runtime"
if str(_RUNTIME_ROOT) not in sys.path:
    sys.path.insert(0, str(_RUNTIME_ROOT))

from ma_agent_runtime.control_plane import (  # noqa: E402
    AdminConsoleAgentRegistry,
    AdminConsoleClient,
)

ENV_ID = new_ulid()
UNKNOWN_ENV_ID = new_ulid()


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def _env_body(env_id: str, *, egress: list[str], backend: str = "subprocess") -> dict[str, Any]:
    return {
        "id": env_id,
        "tenant_id": "dev",
        "name": "ED-103 synthetic environment",
        "type": "cloud",
        "config": {
            "type": "cloud",
            "sandbox_backend": backend,
            "image": "python:3.11-slim",
            "egress_allow_domains": egress,
            "idle_ttl_seconds": 120,
        },
        "status": "active",
    }


class _FakeAdminTransport:
    """In-process stand-in for the internal environment read endpoint."""

    def __init__(self, environments: dict[str, dict[str, Any]]):
        self.environments = environments
        self.requests: list[str] = []

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(str(request.url))
        env_id = request.url.path.rstrip("/").rsplit("/", 1)[-1]
        body = self.environments.get(env_id)
        if body is None:
            return httpx.Response(404, json={})
        return httpx.Response(200, json={"environment": body})

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle_request)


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


async def test_runtime_receives_saved_environment_after_ttl():
    clock = {"now": 1000.0}
    env_id = new_ulid()
    fake = _FakeAdminTransport({env_id: _env_body(env_id, egress=[])})
    client = AdminConsoleClient(
        "http://admin.test", "internal", transport=fake.transport
    )
    registry = AdminConsoleAgentRegistry(
        client,
        cache_seconds=10,
        implicit_local_env=True,
        clock=lambda: clock["now"],
    )
    try:
        first = await registry.get_environment("dev", env_id)
        assert first is not None and first.config.egress_allow_domains == []
        assert len(fake.requests) == 1

        # Admin updates the saved configuration upstream.
        fake.environments[env_id] = _env_body(
            env_id, egress=["allowed.example"]
        )
        within_ttl = await registry.get_environment("dev", env_id)
        # Stale snapshot inside the TTL window, labelled as such by
        # the unchanged request count; never claimed as the latest.
        assert within_ttl.config.egress_allow_domains == []
        assert len(fake.requests) == 1

        clock["now"] += 11  # past the 10s TTL
        after_ttl = await registry.get_environment("dev", env_id)
        assert after_ttl.config.egress_allow_domains == ["allowed.example"]
        assert len(fake.requests) == 2
    finally:
        await client.aclose()


class _MutableRegistry:
    """AgentRegistry double whose environment snapshot can be swapped."""

    def __init__(
        self,
        agent_record: AgentRecord,
        version_record: AgentVersionRecord,
        environment: EnvironmentRecord,
    ):
        self._agent = agent_record
        self._version = version_record
        self._environment = environment

    async def get_agent(self, tenant_id: str, agent_id: str):
        if tenant_id != self._agent.tenant_id or agent_id != self._agent.id:
            return None
        return self._agent

    async def get_version(self, tenant_id: str, agent_id: str, version: Any):
        if await self.get_agent(tenant_id, agent_id) is None:
            return None
        return self._version

    async def get_environment(self, tenant_id: str, environment_id: str):
        if tenant_id != self._environment.tenant_id:
            return None
        return self._environment if environment_id == self._environment.id else None


def _agent_records(default_env_id: str) -> tuple[AgentRecord, AgentVersionRecord]:
    agent = AgentRecord.model_validate(
        {
            "id": "demo",
            "tenant_id": "dev",
            "slug": "demo",
            "display_name": "Demo",
            "description": None,
            "latest_version": 1,
            "status": "active",
            "lifecycle": "published",
            "origin": "enterprise",
            "assignment_keys": [],
            "worker_keys": [],
            "default_environment_id": default_env_id,
        }
    )
    version = AgentVersionRecord.model_validate(
        {
            "agent_id": "demo",
            "version": 1,
            "manifest": _manifest(),
            "manifest_hash": "sha256:ed103test",
            "created_by": None,
            "created_at": "2026-12-15T00:00:00.000Z",
            "note": None,
        }
    )
    return agent, version


async def _drive_one_task(client: httpx.AsyncClient, app: Any) -> dict[str, Any]:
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
    completed = [r for r in events if r["type"] == "session.task_completed"]
    assert len(completed) == 1
    actor = app.state.ma.service._actors[("dev", session_id)]
    procs = actor.executor.tasks._procs
    task_id = completed[0]["task_id"]
    return {
        "session_id": session_id,
        "environment_id": created.json()["environment_id"],
        "command_network": actor.executor._bundle.session.managed_command_network,
        "env_egress": list(actor.environment.config.egress_allow_domains),
        "task_id": task_id,
        "state": completed[0]["state"],
        "event_exit_code": completed[0]["result"]["exit_code"],
        "returncode": procs[task_id].process.returncode,
    }


async def test_new_session_consumes_updated_environment(
    tmp_path, monkeypatch, request
):
    # Session 1 binds the old snapshot (empty egress -> inherit) and
    # completes one background task under it.
    old_env = EnvironmentRecord.model_validate(_env_body(ENV_ID, egress=[]))
    agent_record, version_record = _agent_records(ENV_ID)
    registry = _MutableRegistry(agent_record, version_record, old_env)
    factory = PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {
                            "command": "sleep 0.2; echo ed103-task",
                            "run_in_background": True,
                        },
                        "c1",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    app = create_ma_app(config, llm_factory=factory, registry=registry)
    await app.state.ma.startup()
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            first = await _drive_one_task(client, app)
            assert first["environment_id"] == ENV_ID
            assert first["command_network"] == "inherit"
            assert first["env_egress"] == []
            assert first["state"] == "succeeded"
            assert first["event_exit_code"] == first["returncode"] == 0

            # Upstream config changes after session 1 already exists;
            # the same registry object now serves the new snapshot.
            registry._environment = EnvironmentRecord.model_validate(
                _env_body(ENV_ID, egress=["allowed.example"])
            )
            second = await _drive_one_task(client, app)
            assert second["environment_id"] == ENV_ID
            assert second["command_network"] == "deny"
            assert second["env_egress"] == ["allowed.example"]
            assert second["state"] == "succeeded"
            assert second["event_exit_code"] == second["returncode"] == 0
            assert second["session_id"] != first["session_id"]
            assert second["task_id"] != first["task_id"]

            # The first session's actor snapshot is unchanged (no refresh).
            actor1 = app.state.ma.service._actors[("dev", first["session_id"])]
            assert actor1.environment.config.egress_allow_domains == []
    finally:
        await app.state.ma.shutdown()

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED103_EFFECT_RECORD "
            + json.dumps(
                {
                    "session_id": second["session_id"],
                    "environment_id": second["environment_id"],
                    "command_network": second["command_network"],
                    "task_id": second["task_id"],
                    "state": second["state"],
                    "event_exit_code": second["event_exit_code"],
                    "returncode": second["returncode"],
                },
                sort_keys=True,
            )
        )


async def test_default_and_unknown_environment_binding(tmp_path, monkeypatch):
    env = EnvironmentRecord.model_validate(_env_body(ENV_ID, egress=[]))
    agent_record, version_record = _agent_records(ENV_ID)
    registry = _MutableRegistry(agent_record, version_record, env)
    factory = PerSessionScriptFactory([ScriptStep("hi")])
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    app = create_ma_app(config, llm_factory=factory, registry=registry)
    await app.state.ma.startup()
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            # No environment_id: binds the agent's default environment.
            created = await client.post(
                "/ma/v1/sessions", json={"agent_id": "demo"}
            )
            assert created.status_code == 201, created.text
            assert created.json()["environment_id"] == ENV_ID

            # Unknown environment: refused at creation, nothing bound.
            unknown = await client.post(
                "/ma/v1/sessions",
                json={"agent_id": "demo", "environment_id": UNKNOWN_ENV_ID},
            )
            assert unknown.status_code == 404, unknown.text
            assert (
                unknown.json()["error"]["code"] == "environment_not_found"
            ), unknown.text
    finally:
        await app.state.ma.shutdown()
