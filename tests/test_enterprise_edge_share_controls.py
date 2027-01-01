#!/usr/bin/env python3
"""Edge share discovery, register sanitizing, and expiry validation.

Author: Damon Li
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.cli.config_manager import ConfigManager
from agenticx.runtime import enterprise_edge_node as edge_node
from agenticx.runtime.enterprise_edge_node import EnterpriseEdgeNode, sanitize_share_payload
from agenticx.studio.enterprise_worker_routes import register_enterprise_worker_routes


def _isolate(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path))
    monkeypatch.setattr(ConfigManager, "GLOBAL_CONFIG_PATH", tmp_path / "config.yaml")
    monkeypatch.setattr(ConfigManager, "PROJECT_CONFIG_PATH", tmp_path / "project.yaml")
    ConfigManager._invalidate_yaml_cache(None)
    ConfigManager.set_value("enterprise.enabled", True)
    ConfigManager.set_value("enterprise.token", "agx-pat-test")
    ConfigManager.set_value("enterprise.base_url", "http://enterprise.test")


def _write_mcp(tmp_path: Path) -> None:
    (tmp_path / "mcp.json").write_text(
        json.dumps(
            {
                "mcpServers": {
                    "echo-fixture": {
                        "command": "/secret/bin/python",
                        "args": ["/secret/server.py"],
                        "env": {"TOKEN": "abc"},
                        "cwd": "/secret/work",
                    },
                    "remote-only": {"url": "https://example.test/mcp"},
                }
            }
        ),
        encoding="utf-8",
    )


class _FakeDiscoverMCP:
    def __init__(self, raw: dict[str, Any]) -> None:
        self.raw = raw
        self.closed = False

    async def discover_tools(self) -> list[Any]:
        return [
            SimpleNamespace(name="echo", description="Echo text"),
            SimpleNamespace(name="write_echo", description="Write echo"),
        ]

    async def close(self) -> None:
        self.closed = True


class _CaptureHTTP:
    def __init__(self) -> None:
        self.posts: list[tuple[str, dict[str, Any]]] = []

    async def post(self, url: str, **kwargs: Any) -> Any:
        self.posts.append((url, kwargs))
        return SimpleNamespace(status_code=200)


def _client(node: EnterpriseEdgeNode | None = None) -> TestClient:
    app = FastAPI()
    if node is not None:
        worker = SimpleNamespace(_edge_node=node)
        app.state.enterprise_worker = worker
    register_enterprise_worker_routes(app, lambda _token: None)
    return TestClient(app)


@pytest.mark.asyncio
async def test_discover_lists_stdio_tool_names_without_local_secrets(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _isolate(monkeypatch, tmp_path)
    _write_mcp(tmp_path)
    tools = await edge_node.discover_shareable_tools(mcp_factory=lambda raw: _FakeDiscoverMCP(raw))
    names = [item["name"] for item in tools]
    assert names == ["echo", "write_echo"]
    blob = json.dumps(tools)
    assert "/secret" not in blob
    assert "TOKEN" not in blob
    assert "command" not in blob
    assert "args" not in blob
    assert "cwd" not in blob
    assert "env" not in blob
    by_name = {item["name"]: item for item in tools}
    assert by_name["echo"]["write"] is False
    assert by_name["write_echo"]["write"] is True
    assert set(by_name["echo"]) <= {"name", "write", "local_name"}
    assert by_name["echo"]["local_name"] == "echo-fixture"


@pytest.mark.asyncio
async def test_status_includes_available_tools(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _isolate(monkeypatch, tmp_path)
    _write_mcp(tmp_path)
    node = EnterpriseEdgeNode(mcp_factory=lambda raw: _FakeDiscoverMCP(raw))
    response = _client(node).get("/api/enterprise-edge/status")
    assert response.status_code == 200
    body = response.json()
    assert "available_tools" in body
    names = [item["name"] for item in body["available_tools"]]
    assert names == ["echo", "write_echo"]
    dumped = json.dumps(body)
    assert "/secret/bin/python" not in dumped
    assert "/secret/server.py" not in dumped
    assert "TOKEN" not in dumped


def test_put_share_strips_forbidden_fields_and_persists_tools(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _isolate(monkeypatch, tmp_path)
    expires = (datetime.now(timezone.utc) + timedelta(hours=8)).strftime("%Y-%m-%dT%H:%M:%SZ")
    response = _client().put(
        "/api/enterprise-edge/share",
        json={
            "enabled": True,
            "caller_scope": "department",
            "expires_at": expires,
            "shares": [
                {
                    "local_name": "echo-fixture",
                    "command": "/secret/bin/python",
                    "args": ["/secret/server.py"],
                    "env": {"TOKEN": "abc"},
                    "cwd": "/secret/work",
                    "tools": [{"name": "echo", "write": False, "command": "nope"}],
                }
            ],
        },
    )
    assert response.status_code == 200
    stored = ConfigManager.get_value("enterprise.edge.shares")
    blob = json.dumps(stored)
    assert "command" not in blob
    assert "/secret" not in blob
    assert "TOKEN" not in blob
    assert stored[0]["local_name"] == "echo-fixture"
    assert stored[0]["tools"][0]["name"] == "echo"
    cleaned = sanitize_share_payload(
        {
            "local_name": "echo-fixture",
            "command": "/secret/bin/python",
            "args": ["/secret/server.py"],
            "env": {"TOKEN": "abc"},
            "cwd": "/secret/work",
            "tools": [{"name": "echo"}],
        }
    )
    assert "command" not in cleaned
    assert "args" not in cleaned
    assert "env" not in cleaned
    assert "cwd" not in cleaned


def test_put_share_rejects_expiry_beyond_seven_days(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _isolate(monkeypatch, tmp_path)
    too_long = (datetime.now(timezone.utc) + timedelta(days=8)).strftime("%Y-%m-%dT%H:%M:%SZ")
    response = _client().put("/api/enterprise-edge/share", json={"expires_at": too_long})
    assert response.status_code == 400
    assert ConfigManager.get_value("enterprise.edge.expires_at") in (None, "")


def test_validate_share_expires_at_defaults_to_eight_hours() -> None:
    before = datetime.now(timezone.utc)
    value = edge_node.validate_share_expires_at("")
    parsed = datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    delta = parsed - before
    assert timedelta(hours=7, minutes=50) <= delta <= timedelta(hours=8, minutes=10)


def test_validate_share_expires_at_rejects_beyond_seven_days() -> None:
    too_long = (datetime.now(timezone.utc) + timedelta(days=8)).strftime("%Y-%m-%dT%H:%M:%SZ")
    with pytest.raises(ValueError):
        edge_node.validate_share_expires_at(too_long)


@pytest.mark.asyncio
async def test_register_payload_omits_local_launch_fields(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _isolate(monkeypatch, tmp_path)
    ConfigManager.set_value("enterprise.edge.enabled", True)
    ConfigManager.set_value(
        "enterprise.edge.shares",
        [
            {
                "local_name": "echo-fixture",
                "command": "/secret/bin/python",
                "args": ["/secret/server.py"],
                "env": {"TOKEN": "abc"},
                "cwd": "/secret/work",
                "tools": [
                    {"name": "echo", "description": "Echo text", "write": False},
                    {"name": "write_echo", "description": "Write echo", "write": True},
                ],
            }
        ],
    )
    http = _CaptureHTTP()
    node = EnterpriseEdgeNode(http=http, mcp_factory=lambda _cfg: _FakeDiscoverMCP({}))
    node._nonce = "nonce-1"
    node._connected = True
    await node._register("agx-pat-test", "http://enterprise.test", "near-testdevice01")
    assert http.posts
    url, kwargs = http.posts[0]
    assert url.endswith("/edge/v1/register")
    payload = kwargs["json"]
    blob = json.dumps(payload)
    assert "command" not in blob
    assert "/secret" not in blob
    assert "TOKEN" not in blob
    assert "cwd" not in blob
    share = payload["shares"][0]
    assert share["local_name"] == "echo-fixture"
    assert [tool["name"] for tool in share["tools"]] == ["echo", "write_echo"]
    cleaned = sanitize_share_payload(share)
    assert cleaned["local_name"] == "echo-fixture"


@pytest.mark.asyncio
async def test_put_share_reregisters_when_connected(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _isolate(monkeypatch, tmp_path)
    ConfigManager.set_value("enterprise.edge.enabled", True)
    http = _CaptureHTTP()
    node = EnterpriseEdgeNode(http=http, mcp_factory=lambda _cfg: _FakeDiscoverMCP({}))
    node._nonce = "nonce-1"
    node._connected = True
    expires = (datetime.now(timezone.utc) + timedelta(hours=4)).strftime("%Y-%m-%dT%H:%M:%SZ")
    response = _client(node).put(
        "/api/enterprise-edge/share",
        json={
            "expires_at": expires,
            "shares": [
                {
                    "local_name": "echo-fixture",
                    "tools": [{"name": "echo", "write": False}],
                }
            ],
        },
    )
    assert response.status_code == 200
    assert any(url.endswith("/edge/v1/register") for url, _kwargs in http.posts)
    register = next(kwargs["json"] for url, kwargs in http.posts if url.endswith("/edge/v1/register"))
    assert register["shares"][0]["tools"][0]["name"] == "echo"
    assert response.json()["expires_at"] == expires
