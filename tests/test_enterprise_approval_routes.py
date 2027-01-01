#!/usr/bin/env python3
"""HTTP tests for the local enterprise approval proxy.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from agenticx.cli.config_manager import ConfigManager
from agenticx.studio.enterprise_worker_routes import register_enterprise_worker_routes


PAT = "agx-pat-fixture"
INTERNAL = "internal-fixture"


def _isolate(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(ConfigManager, "GLOBAL_CONFIG_PATH", tmp_path / "config.yaml")
    monkeypatch.setattr(ConfigManager, "PROJECT_CONFIG_PATH", tmp_path / "project.yaml")
    ConfigManager._invalidate_yaml_cache(None)
    ConfigManager.set_value("enterprise.enabled", True)
    ConfigManager.set_value("enterprise.token", PAT)
    ConfigManager.set_value("enterprise.base_url", "http://enterprise.test")
    ConfigManager.set_value("enterprise.admin_url", "http://admin.test")
    monkeypatch.setenv("GATEWAY_INTERNAL_TOKEN", INTERNAL)


def _client(check=None) -> TestClient:
    app = FastAPI()
    register_enterprise_worker_routes(app, check or (lambda _token: None))
    return TestClient(app)


class _FakeResponse:
    def __init__(self, status_code: int, payload: dict[str, Any]):
        self.status_code = status_code
        self._payload = payload
        self.text = str(payload)

    def json(self) -> dict[str, Any]:
        return self._payload


def test_list_returns_visible_tickets_without_pat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate(monkeypatch, tmp_path)
    captured: dict[str, Any] = {}

    def fake_get(url: str, headers: dict[str, str] | None = None, timeout: float = 0, trust_env: bool = True):
        captured["url"] = url
        captured["headers"] = headers or {}
        captured["trust_env"] = trust_env
        return _FakeResponse(
            200,
            {
                "code": "00000",
                "data": {
                    "tickets": [
                        {
                            "id": "tick-1",
                            "resourceValue": "demo/echo",
                            "paramsSha256": "a" * 64,
                            "status": "pending",
                            "expiresAt": "2027-01-01T00:15:00.000Z",
                        }
                    ],
                    "actor": {"userId": "approver", "canApprove": True},
                },
            },
        )

    monkeypatch.setattr("httpx.get", fake_get)
    response = _client().get("/api/enterprise-approval-tickets")
    assert response.status_code == 200
    body = response.json()
    assert body["tickets"][0]["id"] == "tick-1"
    assert PAT not in response.text
    assert INTERNAL not in response.text
    assert captured["url"] == "http://admin.test/api/internal/desktop/approval-tickets"
    assert captured["headers"]["Authorization"] == f"Bearer {INTERNAL}"
    assert captured["headers"]["x-agx-pat"] == PAT
    assert captured["trust_env"] is False


def test_decide_forwards_reject(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate(monkeypatch, tmp_path)
    captured: dict[str, Any] = {}

    def fake_post(
        url: str,
        headers: dict[str, str] | None = None,
        json: dict[str, Any] | None = None,
        timeout: float = 0,
        trust_env: bool = True,
    ):
        captured["url"] = url
        captured["headers"] = headers or {}
        captured["json"] = json
        return _FakeResponse(200, {"code": "00000", "data": {"ticket": {"id": "tick-1", "status": "rejected"}}})

    monkeypatch.setattr("httpx.post", fake_post)
    response = _client().post("/api/enterprise-approval-tickets/tick-1", json={"decision": "reject"})
    assert response.status_code == 200
    assert captured["url"] == "http://admin.test/api/internal/desktop/approval-tickets/tick-1"
    assert captured["json"] == {"decision": "reject"}
    assert captured["headers"]["x-agx-pat"] == PAT
    assert PAT not in response.text


def test_list_requires_enterprise_login(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate(monkeypatch, tmp_path)
    ConfigManager.set_value("enterprise.token", "")
    ConfigManager._invalidate_yaml_cache(None)
    response = _client().get("/api/enterprise-approval-tickets")
    assert response.status_code == 409
    assert response.json()["detail"] == "enterprise_login_required"


def test_list_requires_admin_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate(monkeypatch, tmp_path)
    ConfigManager.set_value("enterprise.admin_url", "")
    ConfigManager._invalidate_yaml_cache(None)
    response = _client().get("/api/enterprise-approval-tickets")
    assert response.status_code == 409
    assert response.json()["detail"] == "enterprise_admin_unconfigured"


def test_desktop_token_checked_before_proxy(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _isolate(monkeypatch, tmp_path)
    called = {"n": 0}

    def fake_get(*_args: Any, **_kwargs: Any):
        called["n"] += 1
        return _FakeResponse(200, {"data": {"tickets": []}})

    monkeypatch.setattr("httpx.get", fake_get)

    def deny(_token: str | None) -> None:
        raise HTTPException(status_code=401, detail="unauthorized")

    response = _client(deny).get("/api/enterprise-approval-tickets")
    assert response.status_code == 401
    assert called["n"] == 0
