#!/usr/bin/env python3
"""AGW-02: create_session checks agent assignment_keys via injected resolver.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from agenticx.managed.builder import ManagedAgentBuilder
from agenticx.managed.errors import MAError
from agenticx.managed.events import EventBroadcaster, EventLog
from agenticx.managed.events.sqlite_store import SqliteEventStore
from agenticx.managed.host.config import HostConfig, Principal, default_environments
from agenticx.managed.host.models import CreateSessionRequest
from agenticx.managed.host.service import SessionService
from agenticx.managed.protocol import AgentRecord, AgentVersionRecord

TENANT = "T"
AGENT = "01JBX000000000000000000099"
USER = "01JBX000000000000000000001"


def _agent(assignment_keys: list[str]) -> AgentRecord:
    return AgentRecord.model_validate(
        {
            "id": AGENT,
            "tenant_id": TENANT,
            "slug": "assistant",
            "display_name": "助理",
            "latest_version": 1,
            "status": "active",
            "lifecycle": "published",
            "origin": "enterprise",
            "assignment_keys": assignment_keys,
            "worker_keys": [],
        }
    )


class _Registry:
    def __init__(self, record: AgentRecord) -> None:
        self.record = record
        self.environments = default_environments(TENANT)

    async def get_agent(self, tenant_id: str, agent_id: str) -> AgentRecord | None:
        return self.record if agent_id == AGENT else None

    async def get_version(self, tenant_id: str, agent_id: str, version: Any) -> AgentVersionRecord:
        return AgentVersionRecord.model_validate(
            {
                "agent_id": AGENT,
                "version": 1,
                "manifest": {
                    "schema": "agx.agent/v1",
                    "model": "fake/scripted",
                    "system": "you are a test agent",
                    "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
                },
                "manifest_hash": "hash-1",
                "created_at": "2026-12-30T00:00:00.000Z",
            }
        )

    async def get_environment(self, tenant_id: str, environment_id: str) -> Any:
        return self.environments.get(environment_id)


def _service(tmp_path: Path, record: AgentRecord, resolver: Any = ...) -> SessionService:
    store = SqliteEventStore(tmp_path / "ma.sqlite3")
    kwargs: dict[str, Any] = {}
    if resolver is not ...:
        kwargs["assignment_keys_resolver"] = resolver
    return SessionService(
        config=HostConfig(data_dir=tmp_path, tenant_id=TENANT),
        event_log=EventLog(store, EventBroadcaster()),
        registry=_Registry(record),
        builder=ManagedAgentBuilder(llm_factory=_UnusedFactory(), workdir_root=tmp_path),
        **kwargs,
    )


class _UnusedFactory:
    def create(self, **kwargs: Any) -> Any:  # pragma: no cover - never called here
        raise AssertionError("llm factory must not be used by create_session")


def _principal(scopes: frozenset[str] | None = None) -> Principal:
    return Principal(
        tenant_id=TENANT,
        user_id=USER,
        scopes=scopes or frozenset({"ma:sessions:write"}),
    )


def _request() -> CreateSessionRequest:
    return CreateSessionRequest(agent_id=AGENT)


async def _resolver_denied(principal: Principal) -> frozenset[str] | None:
    return frozenset({"all", "someone-else"})


async def _resolver_visible(principal: Principal) -> frozenset[str] | None:
    return frozenset({"all", "dept:d1"})


async def _resolver_unknown(principal: Principal) -> frozenset[str] | None:
    return None


@pytest.mark.asyncio
async def test_create_session_denied_when_agent_not_visible(tmp_path: Path) -> None:
    service = _service(tmp_path, _agent(["dept:d1"]), resolver=_resolver_denied)
    with pytest.raises(MAError) as excinfo:
        await service.create_session(_principal(), _request())
    assert excinfo.value.code == "agent_not_found"
    sessions = await service.store.list_sessions(TENANT, agent_id=None, limit=10)
    assert sessions == []


@pytest.mark.asyncio
async def test_create_session_allowed_without_resolver(tmp_path: Path) -> None:
    service = _service(tmp_path, _agent(["dept:d1"]))
    record = await service.create_session(_principal(), _request())
    assert record.agent_id == AGENT


@pytest.mark.asyncio
async def test_create_session_allowed_when_visible(tmp_path: Path) -> None:
    service = _service(tmp_path, _agent(["dept:d1"]), resolver=_resolver_visible)
    record = await service.create_session(_principal(), _request())
    assert record.agent_id == AGENT


@pytest.mark.asyncio
async def test_create_session_allowed_for_admin(tmp_path: Path) -> None:
    service = _service(tmp_path, _agent(["dept:d1"]), resolver=_resolver_denied)
    record = await service.create_session(
        _principal(frozenset({"ma:admin"})), _request()
    )
    assert record.agent_id == AGENT


@pytest.mark.asyncio
async def test_create_session_denied_when_keys_unknown(tmp_path: Path) -> None:
    service = _service(tmp_path, _agent(["all"]), resolver=_resolver_unknown)
    with pytest.raises(MAError) as excinfo:
        await service.create_session(_principal(), _request())
    assert excinfo.value.code == "agent_not_found"


class _FakeControlClient:
    def __init__(self, body: dict[str, Any] | None) -> None:
        self.body = body

    async def user_authorization(self, tenant_id: str, user_id: str) -> dict[str, Any] | None:
        return self.body


@pytest.mark.asyncio
async def test_assignment_keys_for_returns_none_for_unknown_user() -> None:
    from ma_agent_runtime.control_plane import PatIntrospectionAuthenticator

    authenticator = PatIntrospectionAuthenticator(_FakeControlClient(None), cache_seconds=60)
    assert await authenticator.assignment_keys_for_principal(_principal()) is None

    missing_field = PatIntrospectionAuthenticator(
        _FakeControlClient({"tenant_id": TENANT, "user_id": USER, "scopes": []}),
        cache_seconds=60,
    )
    assert await missing_field.assignment_keys_for_principal(_principal()) is None

    present = PatIntrospectionAuthenticator(
        _FakeControlClient(
            {
                "tenant_id": TENANT,
                "user_id": USER,
                "scopes": [],
                "assignment_keys": ["all", "dept:d1"],
            }
        ),
        cache_seconds=60,
    )
    assert await present.assignment_keys_for_principal(_principal()) == frozenset(
        {"all", "dept:d1"}
    )
