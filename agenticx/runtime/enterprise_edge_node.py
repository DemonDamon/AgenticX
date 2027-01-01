#!/usr/bin/env python3
"""Desktop edge node: outbound SSE to the enterprise gateway and local stdio MCP.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional
from urllib.parse import quote

import httpx

from agenticx.cli.config_manager import ConfigManager
from agenticx.managed.templates.data_suite.write_guards import tool_requires_write_enable
from agenticx.runtime.enterprise_agent_policy import (
    enterprise_ask_subject,
    enterprise_denied_subject,
    load_enterprise_agent_policy,
)
from agenticx.runtime.enterprise_worker import (
    _login_settings,
    _ma_gateway_url,
    _parse_sse_block,
)
from agenticx.utils.agx_home import agx_home

logger = logging.getLogger(__name__)

_FORBIDDEN = {
    "command",
    "args",
    "env",
    "cwd",
    "headers",
    "url",
    "path",
    "token",
    "secret",
    "authorization",
}
CONFIRM_TIMEOUT_S = 240
DISABLED_SLEEP_S = 5
RECONNECT_BACKOFF_S = (1, 2, 5, 10)
DEFAULT_SHARE_HOURS = 8
MAX_SHARE_HOURS = 7 * 24
DISCOVER_TIMEOUT_S = 8
DISCOVER_CACHE_S = 20


def edge_enabled() -> bool:
    try:
        if ConfigManager.get_value("enterprise.enabled") is not True:
            return False
        token = ConfigManager.get_value("enterprise.token")
        base = ConfigManager.get_value("enterprise.base_url")
        if not isinstance(token, str) or not token.strip():
            return False
        if not isinstance(base, str) or not base.strip():
            return False
        return ConfigManager.get_value("enterprise.edge.enabled") is True
    except Exception:
        return False


def _gateway_root(base_url: str) -> str:
    gateway = _ma_gateway_url(base_url)
    if gateway.endswith("/v1"):
        return gateway[: -len("/v1")]
    return gateway.rstrip("/")


def sanitize_share_payload(raw: dict[str, Any]) -> dict[str, Any]:
    cleaned: dict[str, Any] = {}
    for key, value in raw.items():
        if str(key).strip().lower() in _FORBIDDEN:
            continue
        if key == "tools" and isinstance(value, list):
            tools = []
            for item in value:
                if not isinstance(item, dict):
                    continue
                tools.append(
                    {
                        "name": str(item.get("name") or ""),
                        "description": str(item.get("description") or ""),
                        "inputSchema": item.get("inputSchema") or item.get("input_schema") or {},
                        "write": bool(item.get("write")),
                    }
                )
            cleaned["tools"] = tools
            continue
        cleaned[key] = value
    return cleaned


def sanitize_shares(raw_shares: Any) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    if not isinstance(raw_shares, list):
        return cleaned
    for item in raw_shares:
        if not isinstance(item, dict):
            continue
        share = sanitize_share_payload(item)
        local = str(share.get("local_name") or share.get("name") or "").strip()
        if not local:
            continue
        share["local_name"] = local
        share.pop("name", None)
        cleaned.append(share)
    return cleaned


def _parse_expires_at(raw: str) -> datetime:
    text = raw.strip()
    if text.endswith("Z"):
        text = text[: -1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        raise ValueError("expires_at must include a timezone")
    return parsed.astimezone(timezone.utc)


def validate_share_expires_at(raw: Optional[str]) -> str:
    now = datetime.now(timezone.utc)
    text = str(raw or "").strip()
    if not text:
        return (now + timedelta(hours=DEFAULT_SHARE_HOURS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    parsed = _parse_expires_at(text)
    if parsed > now + timedelta(hours=MAX_SHARE_HOURS):
        raise ValueError("edge:expiry_too_long")
    return parsed.strftime("%Y-%m-%dT%H:%M:%SZ")


def _stdio_mcp_servers() -> list[tuple[str, dict[str, Any]]]:
    mcp_path = agx_home() / "mcp.json"
    try:
        payload = json.loads(mcp_path.read_text(encoding="utf-8"))
    except Exception:
        return []
    servers = payload.get("mcpServers") if isinstance(payload, dict) else None
    if not isinstance(servers, dict):
        return []
    found: list[tuple[str, dict[str, Any]]] = []
    for name, raw in servers.items():
        local = str(name or "").strip()
        if not local or not isinstance(raw, dict):
            continue
        if not raw.get("command") or raw.get("url"):
            continue
        found.append((local, raw))
    return found


def _tool_name_and_description(tool: Any) -> tuple[str, str]:
    if isinstance(tool, dict):
        return str(tool.get("name") or "").strip(), str(tool.get("description") or "")
    return str(getattr(tool, "name", "") or "").strip(), str(getattr(tool, "description", "") or "")


async def _discover_server_tools(
    local_name: str,
    raw: dict[str, Any],
    mcp_factory: Optional[Callable[[dict[str, Any]], Any]],
) -> list[dict[str, Any]]:
    client: Any
    owned = False
    if mcp_factory is not None:
        client = mcp_factory(raw)
    else:
        from agenticx.tools.remote_v2 import MCPClientV2, MCPServerConfig

        config = MCPServerConfig(
            name=local_name,
            command=str(raw.get("command")),
            args=list(raw.get("args") or []),
            env=dict(raw.get("env") or {}),
            cwd=raw.get("cwd"),
        )
        client = MCPClientV2(config)
        owned = True
    discover = getattr(client, "discover_tools", None)
    if discover is None:
        return []
    try:
        tools = await asyncio.wait_for(discover(), timeout=DISCOVER_TIMEOUT_S)
    except Exception:
        logger.debug("edge tool discovery failed for %s", local_name)
        return []
    finally:
        if owned:
            close = getattr(client, "close", None) or getattr(client, "aclose", None)
            if close is not None:
                try:
                    result = close()
                    if asyncio.iscoroutine(result):
                        await result
                except Exception:
                    logger.debug("edge discovery close failed")
    listed: list[dict[str, Any]] = []
    for tool in tools or []:
        name, description = _tool_name_and_description(tool)
        if not name:
            continue
        listed.append(
            {
                "name": name,
                "write": bool(tool_requires_write_enable(name, description=description)),
                "local_name": local_name,
            }
        )
    return listed


async def discover_shareable_tools(
    *,
    mcp_factory: Optional[Callable[[dict[str, Any]], Any]] = None,
) -> list[dict[str, Any]]:
    servers = _stdio_mcp_servers()
    if not servers:
        return []
    groups = await asyncio.gather(
        *[_discover_server_tools(name, raw, mcp_factory) for name, raw in servers]
    )
    tools: list[dict[str, Any]] = []
    for group in groups:
        tools.extend(group)
    return tools


def _share_config() -> dict[str, Any]:
    try:
        raw = ConfigManager.get_value("enterprise.edge")
    except Exception:
        return {}
    return raw if isinstance(raw, dict) else {}


def _device_id() -> str:
    path = agx_home() / "enterprise_worker" / "device.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        device_id = str(payload.get("device_id") or "")
        if device_id:
            return device_id
    except Exception:
        pass
    device_id = f"near-{uuid.uuid4().hex}"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"device_id": device_id}), encoding="utf-8")
    return device_id


class EnterpriseEdgeNode:
    """Holds the outbound gateway session and local MCP clients."""

    def __init__(
        self,
        *,
        http: Any = None,
        mcp_factory: Optional[Callable[[dict[str, Any]], Any]] = None,
    ) -> None:
        self._http = http
        self._mcp_factory = mcp_factory
        self._clients: dict[str, Any] = {}
        self._pending: dict[str, asyncio.Future[bool]] = {}
        self._nonce = ""
        self._connected = False
        self._last_error = ""
        self._seen_requests: set[str] = set()
        self._discover_cache: tuple[float, list[dict[str, Any]]] | None = None

    def status(self) -> dict[str, Any]:
        cfg = _share_config()
        shares = cfg.get("shares") if isinstance(cfg.get("shares"), list) else []
        return {
            "enabled": edge_enabled(),
            "connected": self._connected,
            "device_id": _device_id() if edge_enabled() or _login_settings() else "",
            "caller_scope": str(cfg.get("caller_scope") or "self"),
            "expires_at": str(cfg.get("expires_at") or ""),
            "shares": shares,
            "pending": self.pending_confirms(),
            "last_error": self._last_error,
            "available_tools": [],
        }

    async def status_payload(self) -> dict[str, Any]:
        payload = self.status()
        payload["available_tools"] = await self.available_tools()
        return payload

    async def available_tools(self) -> list[dict[str, Any]]:
        now = asyncio.get_running_loop().time()
        cached = self._discover_cache
        if cached is not None and now - cached[0] < DISCOVER_CACHE_S:
            return [dict(item) for item in cached[1]]
        tools = await discover_shareable_tools(mcp_factory=self._mcp_factory)
        self._discover_cache = (now, tools)
        return [dict(item) for item in tools]

    async def republish(self) -> None:
        if not self._connected or not self._nonce:
            return
        settings = _login_settings()
        if settings is None:
            return
        token, base = settings
        await self._register(token, _gateway_root(base), _device_id())

    def pending_confirms(self) -> list[dict[str, Any]]:
        out = []
        for request_id, fut in self._pending.items():
            if fut.done():
                continue
            out.append({"request_id": request_id})
        return out

    def resolve_confirm(self, request_id: str, approved: bool) -> bool:
        fut = self._pending.get(request_id)
        if fut is None or fut.done():
            return False
        fut.set_result(bool(approved))
        return True

    async def run_once(self) -> None:
        if not edge_enabled():
            return
        settings = _login_settings()
        if settings is None:
            return
        token, base = settings
        await self._connect_once(token, base)

    async def run_forever(self) -> None:
        attempt = 0
        while True:
            try:
                if not edge_enabled():
                    self._connected = False
                    await self._close_clients()
                    await asyncio.sleep(DISABLED_SLEEP_S)
                    continue
                settings = _login_settings()
                if settings is None:
                    await asyncio.sleep(DISABLED_SLEEP_S)
                    continue
                await self._connect_once(settings[0], settings[1])
                attempt = 0
            except asyncio.CancelledError:
                await self.disconnect()
                raise
            except Exception as exc:
                self._connected = False
                self._last_error = str(exc)[:200]
                delay = RECONNECT_BACKOFF_S[min(attempt, len(RECONNECT_BACKOFF_S) - 1)]
                attempt += 1
                await asyncio.sleep(delay)

    async def disconnect(self) -> None:
        settings = _login_settings()
        if settings and self._nonce:
            token, base = settings
            root = _gateway_root(base)
            try:
                client = await self._client()
                await client.post(
                    f"{root}/edge/v1/disconnect",
                    headers={"Authorization": f"Bearer {token}"},
                    json={"device_id": _device_id(), "session_nonce": self._nonce},
                    timeout=10,
                )
            except Exception:
                logger.debug("edge disconnect post failed")
        self._connected = False
        self._nonce = ""
        await self._close_clients()
        for fut in list(self._pending.values()):
            if not fut.done():
                fut.set_result(False)
        self._pending.clear()

    async def handle_tool_call(self, event: dict[str, Any]) -> dict[str, Any]:
        request_id = str(event.get("request_id") or "")
        tool = str(event.get("tool") or "")
        arguments = event.get("arguments") if isinstance(event.get("arguments"), dict) else {}
        write = bool(event.get("write")) or tool_requires_write_enable(tool)
        policy = load_enterprise_agent_policy()
        denied = enterprise_denied_subject("mcp_call", {"tool_name": tool}, policy)
        if denied:
            return {
                "ok": False,
                "is_error": True,
                "code": "enterprise_policy_denied",
                "content": f"denied by enterprise policy {denied}",
            }
        needs_confirm = write or bool(enterprise_ask_subject("mcp_call", {"tool_name": tool}, policy))
        if needs_confirm:
            approved = await self._wait_confirm(request_id)
            if not approved:
                return {
                    "ok": False,
                    "is_error": True,
                    "code": "edge:confirm_timeout",
                    "content": "edge:confirm_denied",
                }
        client = await self._client_for_tool(tool)
        if client is None:
            return {"ok": False, "is_error": True, "content": "edge:tool_unavailable"}
        try:
            content = await client.call_tool(tool, arguments)
        except Exception as exc:
            return {"ok": False, "is_error": True, "content": str(exc)[:500]}
        return {"ok": True, "is_error": False, "content": str(content)}

    async def _wait_confirm(self, request_id: str) -> bool:
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[bool] = loop.create_future()
        self._pending[request_id] = fut
        try:
            return await asyncio.wait_for(fut, timeout=CONFIRM_TIMEOUT_S)
        except asyncio.TimeoutError:
            return False
        finally:
            self._pending.pop(request_id, None)

    async def _connect_once(self, token: str, base: str) -> None:
        root = _gateway_root(base)
        device_id = _device_id()
        client = await self._client()
        url = f"{root}/edge/v1/connect?device_id={quote(device_id)}"
        async with client.stream(
            "GET",
            url,
            headers={"Authorization": f"Bearer {token}", "Accept": "text/event-stream"},
            timeout=None,
        ) as response:
            if response.status_code >= 400:
                raise RuntimeError(f"edge connect failed: {response.status_code}")
            self._connected = True
            buffer = ""
            async for chunk in response.aiter_text():
                buffer += chunk
                while "\n\n" in buffer:
                    block, buffer = buffer.split("\n\n", 1)
                    event = _parse_sse_block(block)
                    if not event:
                        continue
                    await self._on_event(token, root, device_id, event)

    async def _on_event(self, token: str, root: str, device_id: str, event: dict[str, Any]) -> None:
        kind = str(event.get("type") or "")
        if kind == "hello":
            self._nonce = str(event.get("session_nonce") or "")
            await self._register(token, root, device_id)
            return
        if kind == "cancel":
            request_id = str(event.get("request_id") or "")
            fut = self._pending.get(request_id)
            if fut is not None and not fut.done():
                fut.set_result(False)
            return
        if kind != "tool_call":
            return
        request_id = str(event.get("request_id") or "")
        if request_id in self._seen_requests:
            return
        self._seen_requests.add(request_id)
        result = await self.handle_tool_call(event)
        client = await self._client()
        await client.post(
            f"{root}/edge/v1/result",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "device_id": device_id,
                "session_nonce": self._nonce,
                "request_id": request_id,
                "ok": bool(result.get("ok")),
                "content": str(result.get("content") or ""),
                "is_error": bool(result.get("is_error")),
            },
            timeout=30,
        )

    async def _register(self, token: str, root: str, device_id: str) -> None:
        cfg = _share_config()
        shares_cfg = cfg.get("shares") if isinstance(cfg.get("shares"), list) else []
        expires = str(cfg.get("expires_at") or "")
        if not expires:
            expires = (datetime.now(timezone.utc) + timedelta(hours=8)).strftime("%Y-%m-%dT%H:%M:%SZ")
        scope = str(cfg.get("caller_scope") or "self")
        shares = []
        for item in shares_cfg:
            if not isinstance(item, dict):
                continue
            local = str(item.get("local_name") or item.get("name") or "").strip()
            if not local:
                continue
            tools = item.get("tools") if isinstance(item.get("tools"), list) else []
            if not tools:
                discovered = await self.available_tools()
                tools = [
                    {"name": tool["name"], "write": bool(tool.get("write"))}
                    for tool in discovered
                    if str(tool.get("local_name") or "") == local
                ]
            shares.append(
                sanitize_share_payload(
                    {
                        "kind": "mcp",
                        "local_name": local,
                        "caller_scope": str(item.get("caller_scope") or scope),
                        "expires_at": str(item.get("expires_at") or expires),
                        "tools": tools,
                    }
                )
            )
        client = await self._client()
        await client.post(
            f"{root}/edge/v1/register",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "device_id": device_id,
                "session_nonce": self._nonce,
                "display_name": device_id,
                "shares": shares,
            },
            timeout=15,
        )

    async def _client_for_tool(self, tool: str) -> Any:
        if self._mcp_factory is not None and not self._clients:
            self._clients["default"] = self._mcp_factory({})
        if "default" in self._clients:
            return self._clients["default"]
        await self._ensure_stdio_clients()
        for client in self._clients.values():
            return client
        return None

    async def _ensure_stdio_clients(self) -> None:
        if self._clients:
            return
        mcp_path = agx_home() / "mcp.json"
        try:
            payload = json.loads(mcp_path.read_text(encoding="utf-8"))
        except Exception:
            return
        servers = payload.get("mcpServers") if isinstance(payload, dict) else None
        if not isinstance(servers, dict):
            return
        cfg = _share_config()
        wanted = {
            str(item.get("local_name") or item.get("name") or "")
            for item in (cfg.get("shares") or [])
            if isinstance(item, dict)
        }
        from agenticx.tools.remote_v2 import MCPClientV2, MCPServerConfig

        for name, raw in servers.items():
            if wanted and name not in wanted:
                continue
            if not isinstance(raw, dict) or not raw.get("command") or raw.get("url"):
                continue
            config = MCPServerConfig(name=name, command=str(raw.get("command")), args=list(raw.get("args") or []), env=dict(raw.get("env") or {}), cwd=raw.get("cwd"))
            client = MCPClientV2(config) if self._mcp_factory is None else self._mcp_factory(raw)
            self._clients[name] = client

    async def _close_clients(self) -> None:
        for client in list(self._clients.values()):
            close = getattr(client, "close", None) or getattr(client, "aclose", None)
            if close is None:
                continue
            try:
                result = close()
                if asyncio.iscoroutine(result):
                    await result
            except Exception:
                logger.debug("edge mcp close failed")
        self._clients.clear()

    async def _client(self) -> Any:
        if self._http is not None:
            return self._http
        self._http = httpx.AsyncClient()
        return self._http
