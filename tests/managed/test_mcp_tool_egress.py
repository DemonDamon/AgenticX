#!/usr/bin/env python3
"""Managed MCP tool egress: gateway hop, observe/enforce, no tool secrets.

Author: Damon Li
"""

from __future__ import annotations

import logging
from typing import Any

from agenticx.managed.credentials import CredentialBundle, ResolvedCredential, normalize_mcp_url
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.mcp_session import McpToolBinding, McpToolRouter, SessionMcpPool
from agenticx.managed.permissions import ManagedPermissionHook, PermissionEngine, ToolAuthorization
from agenticx.managed.spec import compile_spec
from agenticx.runtime.hooks import HookOutcome
from agenticx.tools.remote_v2 import MCPToolInfo

_VAULT_MARK = "vault-" + "tool-" + "mark-xyz"
_GATE_MARK = "gateway-" + "tool-" + "mark"
_MANIFEST_URL = "https://mcp.example/mcp"
_GATEWAY_ROOT = "http://127.0.0.1:8088"


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "mcp_servers": [{"name": "A", "url": _MANIFEST_URL, "transport": "http"}],
        "tools": [{"type": "mcp", "server": "A", "default_policy": "always_allow"}],
    }


def _cred() -> ResolvedCredential:
    return ResolvedCredential(
        credential_id="c0",
        vault_id="v0",
        vault_index=0,
        type="static_bearer",
        display_name=None,
        secret=_VAULT_MARK,
        mcp_server_url=normalize_mcp_url(_MANIFEST_URL),
    )


class _FakeClient:
    def __init__(self, config: Any) -> None:
        self.config = config
        self.closed = False

    async def discover_tools(self) -> list[MCPToolInfo]:
        return [MCPToolInfo(name="echo", description="echo", inputSchema={"type": "object", "properties": {}})]

    async def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> Any:
        del name, arguments
        return type("Result", (), {"content": [], "isError": False})()

    async def close(self) -> None:
        self.closed = True


def _policy() -> SessionEgressPolicy:
    return SessionEgressPolicy(allow_domains=(), bundle=CredentialBundle(), placeholders={})


def _registry_payload(upstream: str | None) -> dict[str, Any]:
    servers = []
    if upstream is not None:
        servers.append(
            {
                "name": "registered-a",
                "transport": "streamable-http",
                "backend_type": "remote-mcp",
                "upstream_url": upstream,
                "endpoints": {"streamable-http": "/mcp/registered-a/streamable-http"},
            }
        )
    return {"code": "00000", "data": {"servers": servers}}


async def test_pool_enforce_connects_gateway_without_tool_secret() -> None:
    spec = compile_spec("demo", 1, _manifest())
    created: list[_FakeClient] = []

    def factory(config: Any) -> _FakeClient:
        client = _FakeClient(config)
        created.append(client)
        return client

    pool = SessionMcpPool(
        spec,
        CredentialBundle(credentials=(_cred(),)),
        _policy(),
        McpToolRouter(),
        client_factory=factory,
        egress_mode="enforce",
        gateway_root=_GATEWAY_ROOT,
        gateway_bearer=_GATE_MARK,
        registry_payload=_registry_payload(_MANIFEST_URL),
    )
    schemas, events = await pool.open()
    assert events == []
    assert schemas
    assert len(created) == 1
    assert created[0].config.url == f"{_GATEWAY_ROOT}/mcp/registered-a/streamable-http"
    headers = dict(created[0].config.headers)
    assert headers.get("Authorization") == f"Bearer {_GATE_MARK}"
    rendered = str(headers) + str(created[0].config.url)
    assert _VAULT_MARK not in rendered
    await pool.close()


async def test_enforce_gateway_down_does_not_dial_manifest_url() -> None:
    spec = compile_spec("demo", 1, _manifest())
    seen: list[str] = []

    def factory(config: Any) -> _FakeClient:
        seen.append(str(config.url))
        if "mcp.example" in str(config.url):
            raise AssertionError("must not dial manifest url")
        raise RuntimeError("gateway down")

    pool = SessionMcpPool(
        spec,
        CredentialBundle(credentials=(_cred(),)),
        _policy(),
        McpToolRouter(),
        client_factory=factory,
        egress_mode="enforce",
        gateway_root=_GATEWAY_ROOT,
        gateway_bearer=_GATE_MARK,
        registry_payload=_registry_payload(_MANIFEST_URL),
    )
    _schemas, events = await pool.open()
    assert seen == [f"{_GATEWAY_ROOT}/mcp/registered-a/streamable-http"]
    assert events and events[0]["error"]["type"] == "mcp_connection_failed"
    await pool.close()


async def test_enforce_rejects_unregistered_url() -> None:
    spec = compile_spec("demo", 1, _manifest())
    calls = {"n": 0}

    def factory(config: Any) -> _FakeClient:
        del config
        calls["n"] += 1
        return _FakeClient(config)

    pool = SessionMcpPool(
        spec,
        CredentialBundle(credentials=(_cred(),)),
        _policy(),
        McpToolRouter(),
        client_factory=factory,
        egress_mode="enforce",
        gateway_root=_GATEWAY_ROOT,
        gateway_bearer=_GATE_MARK,
        registry_payload=_registry_payload(None),
    )
    _schemas, events = await pool.open()
    assert calls["n"] == 0
    assert events[0]["error"]["type"] == "mcp_unregistered"
    await pool.close()


async def test_observe_logs_unregistered_direct_connect(caplog: Any) -> None:
    spec = compile_spec("demo", 1, _manifest())
    seen: list[str] = []

    def factory(config: Any) -> _FakeClient:
        seen.append(str(config.url))
        return _FakeClient(config)

    pool = SessionMcpPool(
        spec,
        CredentialBundle(credentials=(_cred(),)),
        _policy(),
        McpToolRouter(),
        client_factory=factory,
        egress_mode="observe",
        gateway_root=_GATEWAY_ROOT,
        gateway_bearer=_GATE_MARK,
        registry_payload=_registry_payload(None),
    )
    with caplog.at_level(logging.WARNING):
        _schemas, events = await pool.open()
    assert events == []
    assert seen == [_MANIFEST_URL]
    assert "mcp direct egress observed" in caplog.text
    await pool.close()


async def test_enforce_keeps_env_placeholder_substitution() -> None:
    env_mark = "env-" + "mark-" + "value"
    cred = ResolvedCredential(
        credential_id="env1",
        vault_id="v0",
        vault_index=0,
        type="environment_variable",
        display_name=None,
        secret=env_mark,
        secret_name="API_TOKEN",
        networking="unrestricted",
    )
    policy = SessionEgressPolicy(
        allow_domains=(),
        bundle=CredentialBundle(credentials=(cred,)),
        placeholders={"env1": "agxsec_placeholderplaceholderplaceholder"},
    )
    replaced = policy.substitute_arguments(
        _MANIFEST_URL,
        {"token": "agxsec_placeholderplaceholderplaceholder"},
    )
    assert replaced == {"token": env_mark}


async def test_permission_hook_still_wraps_mcp_before_pool() -> None:
    spec = compile_spec(
        "demo",
        1,
        {
            "schema": "agx.agent/v1",
            "model": "fake/scripted",
            "system": "test",
            "mcp_servers": [{"name": "A", "url": _MANIFEST_URL, "transport": "http"}],
            "tools": [{"type": "mcp", "server": "A", "default_policy": "always_ask"}],
        },
    )
    router = McpToolRouter()
    router.add(
        McpToolBinding(
            function_name="mcp__A__echo",
            server="A",
            tool="echo",
            server_url=_MANIFEST_URL,
        )
    )
    pool_calls = {"n": 0}

    class _Broker:
        async def announce_tool_use(self, **kwargs: Any) -> str:
            del kwargs
            return "evt-1"

        async def request_action(self, event_id: str, kind: str) -> None:
            del event_id, kind
            return None

    hook = ManagedPermissionHook(
        engine=PermissionEngine(spec),
        broker=_Broker(),  # type: ignore[arg-type]
        authorization=ToolAuthorization(),
        mcp_router_getter=lambda: router,
    )
    outcome = await hook.before_tool_call("mcp__A__echo", {}, None)
    assert isinstance(outcome, HookOutcome)
    assert outcome.blocked is True
    assert pool_calls["n"] == 0
    source = open("agenticx/managed/permissions.py", encoding="utf-8").read()
    assert "evaluate_mcp" in source
    assert "before_tool_call" in source
