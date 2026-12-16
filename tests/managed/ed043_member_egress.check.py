#!/usr/bin/env python3
"""ED-043 member egress: the session allow list binds member turns.

A coordinator member whose spec allows ``web_fetch`` must be stopped
by the same session-level egress policy as the primary thread when it
fetches an unlisted host: the tool result is the egress-blocked
error, the transport never sees the host, and exactly one
``session.error`` / ``egress_blocked`` lands in the member thread
view. A listed host flows unchanged with no such event.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import httpx

from agenticx.cli import agent_tools
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.host.config import (
    AgentDefinition,
    HostConfig,
    default_environments,
    dev_principal,
)
from agenticx.managed.ids import utc_now_iso
from agenticx.managed.manifest import validate_manifest
from agenticx.managed.protocol import AgentRecord, AgentVersionRecord, EnvironmentRecord
from agenticx.managed.testing import ScriptStep, ThreadScriptFactory, tool_call

_ALLOW = "allowed.example"
_DENY = "denied.example"
_ALLOW_BODY = "ED043-ALLOW-BODY"
_DENY_BODY = "ED043-DENIED-BODY"
_DENY_REASON = "egress blocked: denied.example is not in the allow list"


def _manifest(
    *,
    tools: list[dict[str, Any]] | None = None,
    multiagent: dict[str, Any] | None = None,
) -> dict[str, Any]:
    raw: dict[str, Any] = {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test agent",
        "runtime": {"max_tool_rounds": 8},
        "tools": [{"type": "agx_builtin"}] if tools is None else tools,
    }
    if multiagent is not None:
        raw["multiagent"] = multiagent
    return raw


def _member_manifest() -> dict[str, Any]:
    return _manifest(
        tools=[
            {
                "type": "agx_builtin",
                "default_policy": "always_allow",
                "configs": [
                    {"name": "web_fetch", "policy": "always_allow"},
                    {"name": "file_read", "policy": "always_allow"},
                ],
            }
        ]
    )


def _definition(
    agent_id: str,
    name: str,
    manifest: dict[str, Any],
    *,
    description: str | None = None,
) -> AgentDefinition:
    result = validate_manifest(manifest)
    assert result.ok and result.normalized is not None and result.manifest_hash is not None, result.errors
    now = utc_now_iso()
    record = AgentRecord(
        id=agent_id,
        tenant_id="dev",
        slug=agent_id.lower(),
        display_name=name,
        description=description,
        latest_version=1,
        status="active",
        lifecycle="published",
        origin="enterprise",
        assignment_keys=[],
        worker_keys=[],
        default_environment_id="local",
    )
    version = AgentVersionRecord(
        agent_id=agent_id,
        version=1,
        manifest=result.normalized,
        manifest_hash=result.manifest_hash,
        created_by=None,
        created_at=now,
        note=None,
    )
    return AgentDefinition(record=record, versions={1: version})


def _host_config(tmp_path: Path) -> HostConfig:
    members: list[dict[str, Any]] = [
        {"type": "self"},
        {"type": "agent", "id": "B", "version": 1},
    ]
    agents = {
        "C": _definition(
            "C",
            "Coordinator",
            _manifest(multiagent={"type": "coordinator", "agents": members}),
        ),
        "B": _definition(
            "B",
            "Member B",
            _member_manifest(),
            description="fetches pages",
        ),
    }
    environments = default_environments("dev")
    environments["local"] = EnvironmentRecord.model_validate(
        {
            "id": "local",
            "tenant_id": "dev",
            "name": "Local host (subprocess)",
            "type": "cloud",
            "config": {
                "type": "cloud",
                "sandbox_backend": "subprocess",
                "egress_allow_domains": [_ALLOW],
            },
            "status": "active",
        }
    )
    data_dir = tmp_path / "ma-host"
    data_dir.mkdir(parents=True, exist_ok=True)
    config = HostConfig(
        data_dir=data_dir,
        tenant_id="dev",
        tokens={"test-token": dev_principal("dev")},
        agents=agents,
        environments=environments,
        dev=True,
    )
    config.threads_enabled = True
    return config


def _message_text(event: dict[str, Any]) -> str:
    parts: list[str] = []
    for block in event.get("content") or []:
        if isinstance(block, dict) and isinstance(block.get("text"), str):
            parts.append(block["text"])
    return "".join(parts)


async def _wait_idle(client: httpx.AsyncClient, session_id: str, timeout: float = 10) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    last: dict[str, Any] = {}
    while asyncio.get_running_loop().time() < deadline:
        response = await client.get(f"/ma/v1/sessions/{session_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        reason = last.get("stop_reason") or {}
        if last.get("status") == "idle" and reason.get("type") == "end_turn":
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"session did not idle: {last}")


async def _exercise(
    tmp_path: Path,
    monkeypatch: Any,
    url: str,
) -> tuple[list[str], list[dict[str, Any]], list[dict[str, Any]], str]:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.host or "")
        body = _ALLOW_BODY if request.url.host == _ALLOW else _DENY_BODY
        return httpx.Response(
            200, text=body, headers={"content-type": "text/plain"}
        )

    monkeypatch.setattr(
        agent_tools,
        "_httpx_transport_for_url",
        lambda _url: httpx.MockTransport(handler),
    )
    factory = ThreadScriptFactory(
        {
            "primary": [
                ScriptStep(
                    "sending",
                    [
                        tool_call(
                            "send_to_agent",
                            {"agent": "B", "message": f"fetch {url}"},
                            "c1",
                        )
                    ],
                ),
                ScriptStep("waiting"),
                ScriptStep("done"),
            ],
            "agent:B": [
                ScriptStep(
                    "fetching",
                    [tool_call("web_fetch", {"url": url}, "b1")],
                ),
                ScriptStep("fetched"),
            ],
        }
    )
    app = create_ma_app(_host_config(tmp_path), llm_factory=factory)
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
            created = await client.post("/ma/v1/sessions", json={"agent_id": "C"})
            assert created.status_code == 201, created.text
            session_id = str(created.json()["id"])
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
            await _wait_idle(client, session_id)
            events = (
                await client.get(
                    f"/ma/v1/sessions/{session_id}/events", params={"limit": 500}
                )
            ).json()["data"]
            thread_id = next(
                row["thread_id"]
                for row in events
                if row["type"] == "session.thread_created"
            )
            member_events = (
                await client.get(
                    f"/ma/v1/sessions/{session_id}/threads/{thread_id}/events",
                    params={"limit": 500},
                )
            ).json()["data"]
    finally:
        await app.state.ma.shutdown()
    return seen, member_events, events, thread_id


async def test_member_thread_web_fetch_denied_off_list(tmp_path: Path, monkeypatch: Any) -> None:
    seen, member_events, events, thread_id = await _exercise(
        tmp_path, monkeypatch, f"https://{_DENY}/file.txt"
    )

    results = [
        _message_text(row)
        for row in member_events
        if row["type"] == "agent.tool_result"
    ]
    assert f"ERROR: {_DENY_REASON}" in results
    assert all(_DENY_BODY not in text for text in results)
    assert seen == []

    blocked = [row for row in member_events if row["type"] == "session.error"]
    assert len(blocked) == 1
    assert blocked[0].get("thread_id") == thread_id
    assert blocked[0]["error"] == {
        "type": "egress_blocked",
        "message": _DENY_REASON,
        "retry_status": {"type": "exhausted"},
    }
    assert not any(row["type"] == "session.error" for row in events)


async def test_member_thread_web_fetch_allowed_on_list(tmp_path: Path, monkeypatch: Any) -> None:
    seen, member_events, _events, _thread_id = await _exercise(
        tmp_path, monkeypatch, f"https://{_ALLOW}/file.txt"
    )

    results = [
        _message_text(row)
        for row in member_events
        if row["type"] == "agent.tool_result"
    ]
    assert any(_ALLOW_BODY in text for text in results)
    assert all("egress blocked" not in text for text in results)
    assert seen == [_ALLOW]
    assert not any(row["type"] == "session.error" for row in member_events)
