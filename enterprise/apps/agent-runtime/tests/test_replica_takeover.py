#!/usr/bin/env python3
"""Two runtime assemblies sharing one SQLite file: idle takeover and startup sweep.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import create_engine, update

from agenticx.managed.ids import new_ulid

from fakes import FakeAdminConsole, FakeGateway
from ma_agent_runtime.app import build_app
from ma_agent_runtime.config import Settings
from ma_agent_runtime.db import split_database_url
from ma_agent_runtime.tables import ma_sessions, metadata
from test_app_e2e import _agent_bundle, _texts, _wait_idle


def _settings(tmp_path: Path, gateway: FakeGateway, home_name: str) -> Settings:
    home = (tmp_path / home_name).resolve()
    database = tmp_path / "shared-ma.db"
    return Settings(
        database_url=f"sqlite:///{database}",
        internal_token="it",
        admin_url="http://admin.test",
        gateway_url=gateway.base_url + "/v1",
        gateway_token="agx-pat-gw",  # gitleaks:allow
        home=home,
        command_sandbox="best_effort",
        allow_sqlite=True,
        desktop_worker_enabled=False,
        implicit_local_env=True,
        credentials_enabled=False,
        memory_enabled=False,
    )


def _prepare_db(database_url: str) -> None:
    urls = split_database_url(database_url)
    engine = create_engine(urls.sync_url, connect_args=urls.sync_connect_args)
    metadata.create_all(engine)
    engine.dispose()


def _fake_admin(agent_id: str, tenant: str, user_id: str) -> FakeAdminConsole:
    return FakeAdminConsole(
        agents={agent_id: _agent_bundle(agent_id, tenant)},
        pats={
            "agx-pat-svc": {
                "active": True,
                "tenant_id": tenant,
                "user_id": "SVCUSER000000000000000000",
                "scopes": [
                    "ma:sessions:read",
                    "ma:sessions:write",
                    "ma:sessions:on_behalf",
                    "ma:agents:read",
                ],
                "token_id": "1",
            }
        },
        user_scopes={
            (tenant, user_id): [
                "ma:sessions:read",
                "ma:sessions:write",
                "ma:sessions:on_behalf",
            ]
        },
    )


async def _boot_one(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    home_name: str,
    script: list[dict[str, Any]],
    fake: FakeAdminConsole,
    prepare: bool,
) -> tuple[Any, Any, FakeGateway]:
    import httpx

    gateway = FakeGateway(script)
    gateway.start()
    home = (tmp_path / home_name).resolve()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("MA_RUNTIME_HOME", str(home))
    monkeypatch.setenv("AGX_EFFECT_GUARD", "0")
    settings = _settings(tmp_path, gateway, home_name)
    if prepare:
        _prepare_db(settings.database_url)
    app = build_app(settings, admin_transport=fake.transport, scrub_env=False)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://rt")
    await app.state.ma.startup()
    return app, client, gateway


async def test_idle_session_continues_on_second_runtime(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tenant = "T"
    user_id = new_ulid()
    agent_id = new_ulid()
    fake = _fake_admin(agent_id, tenant, user_id)
    headers = {
        "Authorization": "Bearer agx-pat-svc",
        "X-AgenticX-On-Behalf-Of": user_id,
    }
    app_a, client_a, gw_a = await _boot_one(
        tmp_path,
        monkeypatch,
        home_name="home-a",
        script=[{"text": "round-one-from-a"}],
        fake=fake,
        prepare=True,
    )
    try:
        created = await client_a.post(
            "/ma/v1/sessions",
            headers=headers,
            json={"agent_id": agent_id, "source": "portal"},
        )
        assert created.status_code == 201, created.text
        sid = created.json()["id"]
        posted = await client_a.post(
            f"/ma/v1/sessions/{sid}/events",
            headers=headers,
            json={"events": [{"type": "user.message", "content": [{"type": "text", "text": "第一轮"}]}]},
        )
        assert posted.status_code == 200, posted.text
        idle = await _wait_idle(client_a, sid, headers)
        assert idle["status"] == "idle"
    finally:
        await client_a.aclose()
        await app_a.state.ma.shutdown()
        gw_a.close()

    app_b, client_b, gw_b = await _boot_one(
        tmp_path,
        monkeypatch,
        home_name="home-b",
        script=[{"text": "round-two-from-b"}],
        fake=fake,
        prepare=False,
    )
    try:
        loaded = await client_b.get(f"/ma/v1/sessions/{sid}", headers=headers)
        assert loaded.status_code == 200, loaded.text
        assert loaded.json()["status"] == "idle"
        posted = await client_b.post(
            f"/ma/v1/sessions/{sid}/events",
            headers=headers,
            json={"events": [{"type": "user.message", "content": [{"type": "text", "text": "第二轮"}]}]},
        )
        assert posted.status_code == 200, posted.text
        await _wait_idle(client_b, sid, headers)
        events = (await client_b.get(f"/ma/v1/sessions/{sid}/events", headers=headers)).json()["data"]
        texts = _texts(events)
        assert "round-one-from-a" in texts
        assert "round-two-from-b" in texts
    finally:
        await client_b.aclose()
        await app_b.state.ma.shutdown()
        gw_b.close()


async def test_second_startup_recovers_running_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tenant = "T"
    user_id = new_ulid()
    agent_id = new_ulid()
    fake = _fake_admin(agent_id, tenant, user_id)
    headers = {
        "Authorization": "Bearer agx-pat-svc",
        "X-AgenticX-On-Behalf-Of": user_id,
    }
    app_a, client_a, gw_a = await _boot_one(
        tmp_path,
        monkeypatch,
        home_name="home-a",
        script=[{"text": "unused"}],
        fake=fake,
        prepare=True,
    )
    try:
        created = await client_a.post(
            "/ma/v1/sessions",
            headers=headers,
            json={"agent_id": agent_id, "source": "portal"},
        )
        assert created.status_code == 201, created.text
        sid = created.json()["id"]
        urls = split_database_url(_settings(tmp_path, gw_a, "home-a").database_url)
        engine = create_engine(urls.sync_url, connect_args=urls.sync_connect_args)
        with engine.begin() as conn:
            conn.execute(update(ma_sessions).where(ma_sessions.c.id == sid).values(status="running"))
        engine.dispose()
    finally:
        await client_a.aclose()
        await app_a.state.ma.shutdown()
        gw_a.close()

    app_b, client_b, gw_b = await _boot_one(
        tmp_path,
        monkeypatch,
        home_name="home-b",
        script=[{"text": "unused"}],
        fake=fake,
        prepare=False,
    )
    try:
        loaded = await client_b.get(f"/ma/v1/sessions/{sid}", headers=headers)
        assert loaded.status_code == 200, loaded.text
        assert loaded.json()["status"] != "running"
    finally:
        await client_b.aclose()
        await app_b.state.ma.shutdown()
        gw_b.close()
