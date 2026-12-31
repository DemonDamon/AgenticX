#!/usr/bin/env python3
"""Desktop edge node client: default off, policy deny, write confirm.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from agenticx.cli.config_manager import ConfigManager
from agenticx.runtime.enterprise_edge_node import (
    EnterpriseEdgeNode,
    edge_enabled,
    sanitize_share_payload,
)


def _isolate_config(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(ConfigManager, "GLOBAL_CONFIG_PATH", tmp_path / "config.yaml")
    monkeypatch.setattr(ConfigManager, "PROJECT_CONFIG_PATH", tmp_path / "project.yaml")
    ConfigManager._invalidate_yaml_cache(None)


def _login(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _isolate_config(monkeypatch, tmp_path)
    ConfigManager.set_value("enterprise.enabled", True)
    ConfigManager.set_value("enterprise.token", "agx-pat-test")
    ConfigManager.set_value("enterprise.base_url", "http://enterprise.test")


class _FakeHTTP:
    def __init__(self) -> None:
        self.gets = 0
        self.posts: list[tuple[str, dict[str, Any]]] = []

    async def get(self, url: str, **kwargs: Any) -> Any:
        self.gets += 1
        raise AssertionError(f"unexpected GET {url}")

    async def post(self, url: str, **kwargs: Any) -> Any:
        self.posts.append((url, kwargs))
        raise AssertionError(f"unexpected POST {url}")


class _FakeMCP:
    def __init__(self) -> None:
        self.calls = 0

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> str:
        self.calls += 1
        return f"ran:{name}"


@pytest.mark.asyncio
async def test_edge_disabled_does_not_connect(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _login(monkeypatch, tmp_path)
    assert edge_enabled() is False
    http = _FakeHTTP()
    node = EnterpriseEdgeNode(http=http, mcp_factory=lambda _cfg: _FakeMCP())
    await node.run_once()
    assert http.gets == 0


@pytest.mark.asyncio
async def test_denied_tool_is_not_executed(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _login(monkeypatch, tmp_path)
    ConfigManager.set_value("enterprise.edge.enabled", True)
    ConfigManager.set_value(
        "enterprise.agent_action_policy",
        {"denied_tools": ["mcp:write_file"]},
    )
    mcp = _FakeMCP()
    node = EnterpriseEdgeNode(http=_FakeHTTP(), mcp_factory=lambda _cfg: mcp)
    result = await node.handle_tool_call(
        {
            "request_id": "01JREQUESTIDXXXXXXXXXXXXXX",
            "tool": "write_file",
            "arguments": {"path": "a.txt"},
            "write": True,
        }
    )
    assert mcp.calls == 0
    assert result["ok"] is False
    assert "denied" in str(result.get("content") or "").lower() or result.get("code") == "enterprise_policy_denied"


@pytest.mark.asyncio
async def test_write_tool_waits_for_confirm(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _login(monkeypatch, tmp_path)
    ConfigManager.set_value("enterprise.edge.enabled", True)
    mcp = _FakeMCP()
    node = EnterpriseEdgeNode(http=_FakeHTTP(), mcp_factory=lambda _cfg: mcp)
    pending = node.handle_tool_call(
        {
            "request_id": "01JWRITECONFIRMXXXXXXXXXXX",
            "tool": "write_file",
            "arguments": {"path": "a.txt", "content": "x"},
            "write": True,
        }
    )
    task = __import__("asyncio").create_task(pending)
    await __import__("asyncio").sleep(0.05)
    assert mcp.calls == 0
    assert node.pending_confirms()
    node.resolve_confirm("01JWRITECONFIRMXXXXXXXXXXX", True)
    result = await task
    assert mcp.calls == 1
    assert result["ok"] is True


def test_sanitize_share_payload_strips_secrets() -> None:
    cleaned = sanitize_share_payload(
        {
            "local_name": "files",
            "command": "/usr/bin/secret",
            "env": {"TOKEN": "abc"},
            "cwd": "/tmp",
            "tools": [{"name": "read_file", "description": "r", "inputSchema": {}}],
        }
    )
    blob = str(cleaned)
    assert "command" not in cleaned
    assert "env" not in cleaned
    assert "cwd" not in cleaned
    assert "/usr/bin/secret" not in blob
    assert "TOKEN" not in blob
