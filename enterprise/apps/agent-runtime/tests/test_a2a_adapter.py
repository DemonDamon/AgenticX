"""A2A adapter maps hosted sessions onto A2A 1.0 task states."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from ma_agent_runtime.a2a_adapter import build_a2a_router, map_task_state


def test_maps_running_and_end_turn() -> None:
    assert map_task_state("running", None) == "TASK_STATE_WORKING"
    assert map_task_state("rescheduling", None) == "TASK_STATE_WORKING"
    assert map_task_state("idle", {"type": "end_turn"}) == "TASK_STATE_COMPLETED"
    assert map_task_state("idle", None, has_user_message=False) == "TASK_STATE_SUBMITTED"


def test_maps_requires_action() -> None:
    assert (
        map_task_state("idle", {"type": "requires_action", "event_ids": ["e1"]})
        == "TASK_STATE_INPUT_REQUIRED"
    )


def test_rejects_unknown_skill_id() -> None:
    state = _fake_state()
    app = FastAPI()
    app.include_router(build_a2a_router(state))
    client = TestClient(app)
    response = client.post(
        "/internal/a2a/v1",
        headers={
            "Authorization": "Bearer agx-pat-a",
            "A2A-Version": "1.0",
            "X-AgenticX-A2A-Agent-Id": "AGT1",
            "X-AgenticX-A2A-Agent-Slug": "helper",
        },
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "SendMessage",
            "params": {
                "message": {
                    "messageId": "m1",
                    "role": "ROLE_USER",
                    "parts": [{"text": "hi"}],
                    "metadata": {"skillId": "not-a-skill"},
                }
            },
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["error"]["code"] == -32602


class _FakeAuth:
    async def authenticate(self, token: str) -> Any:
        if token != "agx-pat-a":
            return None
        return SimpleNamespace(
            tenant_id="T",
            user_id="UA",
            scopes=["ma:sessions:read", "ma:sessions:write", "ma:admin"],
        )


class _FakeService:
    def __init__(self) -> None:
        self.sessions: dict[str, Any] = {}

    async def create_session(self, principal: Any, body: Any) -> Any:
        record = SimpleNamespace(
            id="01SESSIONAAAAAAAAAAAAAAA",
            tenant_id=principal.tenant_id,
            agent_id=body.agent_id,
            created_by_user_id=principal.user_id,
            status="idle",
            stop_reason=None,
            updated_at="2026-12-31T00:00:00Z",
        )
        self.sessions[record.id] = record
        return record

    async def get_session(self, principal: Any, session_id: str) -> Any:
        record = self.sessions[session_id]
        if record.created_by_user_id != principal.user_id and "ma:admin" not in principal.scopes:
            raise RuntimeError("not found")
        return record

    async def post_events(self, principal: Any, session_id: str, raw: Any) -> list[Any]:
        return []

    async def list_sessions(self, principal: Any, **kwargs: Any) -> list[Any]:
        return list(self.sessions.values())

    async def list_events(self, principal: Any, session_id: str, **kwargs: Any) -> tuple[list[Any], bool]:
        return [], False


def _fake_state() -> Any:
    registry = SimpleNamespace(
        get_agent=_get_agent,
    )
    return SimpleNamespace(
        authenticator=_FakeAuth(),
        service=_FakeService(),
        store=SimpleNamespace(),
        registry=registry,
        event_log=SimpleNamespace(broadcaster=SimpleNamespace(subscribe=lambda _sid: None)),
        config=SimpleNamespace(sse_ping_seconds=15),
    )


async def _get_agent(tenant_id: str, agent_id: str) -> Any:
    return SimpleNamespace(
        id=agent_id,
        capability_ids=["skill:chat"],
        display_name="Helper",
        status="active",
    )
