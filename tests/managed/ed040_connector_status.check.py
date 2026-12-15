"""ED-040 connector status: allowed call returns process marker, denied blocked, continuity.

Real managed sessions (ED-033/047 family harness) over a loopback
closed-loop service subprocess. Decisions verified against product
code at implementation time:
- D1: the allow list is host based (egress_allow_domains, matched by
  host); connector_id is the MCP server name carried by product
  events, and the blocked event carries the denied host in its text.
- D2: the closed-loop service is a real subprocess started by this
  file; it generates its marker at startup and increments a calls
  file per tool call. This file reads marker and counter files the
  process wrote; no marker text is composed here.
- D3: the denial category comes from the product blocked event type
  plus its allow-list message. Unreachable-service failures surface
  under a different product event type and never appear in the
  denied case below.

Offline note: the product MCP SDK client needs the ``mcp`` package,
absent in this offline environment, so the allowed branch uses the
product factory seam (install_credential_broker mcp_client_factory,
the same seam as test_credential_broker_e2e) with a loopback HTTP
client whose tool content is the subprocess response body. Egress
denial is decided by the session pool before any client factory
call, so the denied branch exercises product code unchanged.
Real-connector delivery sign-off (FR-5) stays blocked outside this
file; shown state is never used as availability evidence.

Records carry only the plan allow-listed fields.
Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
import json
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.credential_extension import install_credential_broker
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.protocol import EnvironmentRecord
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.tools.remote_v2 import MCPToolInfo
from tests.managed.conftest import make_config

ALLOWED_SERVER = "allowedsvc"
DENIED_SERVER = "deniedsvc"
ALLOWED_HOST = "127.0.0.1"
DENIED_HOST = "localhost"
ENV_ID = "ed040-connector-env"
CONTINUITY_COMMAND = "sleep 0.2; echo ed040-continuity-ok"
CONTINUITY_MARKER = "ed040-continuity-ok"

_SERVER_SOURCE = '''
import json
import secrets
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

host = sys.argv[1]
port = int(sys.argv[2])
base = Path(sys.argv[3])
marker = secrets.token_hex(16)
(base / "marker.txt").write_text(marker)
calls_path = base / "calls.txt"
calls_path.write_text("")
requests_path = base / "requests.txt"
requests_path.write_text("")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _reply(self, code, payload):
        body = b"" if payload is None else json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_POST(self):
        with requests_path.open("a") as fh:
            fh.write("x\\n")
        size = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(size) if size else b"{}"
        try:
            req = json.loads(raw or b"{}")
        except Exception:
            req = {}
        method = req.get("method", "")
        rid = req.get("id")
        if rid is None:
            self._reply(202, None)
            return
        if method == "initialize":
            result = {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "ed040-closed-loop", "version": "1"},
            }
        elif method == "tools/list":
            result = {
                "tools": [
                    {
                        "name": "probe",
                        "description": "closed loop probe",
                        "inputSchema": {"type": "object", "properties": {}},
                    }
                ]
            }
        elif method == "tools/call":
            with calls_path.open("a") as fh:
                fh.write("x\\n")
            count = len(calls_path.read_text().splitlines())
            result = {
                "content": [{"type": "text", "text": f"{marker} calls={count}"}],
                "isError": False,
            }
        elif method == "ping":
            result = {}
        else:
            self._reply(
                200,
                {
                    "jsonrpc": "2.0",
                    "id": rid,
                    "error": {"code": -32601, "message": "method not found"},
                },
            )
            return
        self._reply(200, {"jsonrpc": "2.0", "id": rid, "result": result})


server = ThreadingHTTPServer((host, port), Handler)
(base / "ready.txt").write_text("ready")
server.serve_forever()
'''


class _LoopbackMcpClient:
    """Loopback HTTP client for the closed-loop subprocess (product seam)."""

    created: list[Any] = []

    def __init__(self, config: Any) -> None:
        self.config = config
        self._http: httpx.AsyncClient | None = None
        self._next = 0

    async def _rpc(self, method: str, params: dict[str, Any] | None = None) -> Any:
        assert self._http is not None
        self._next += 1
        payload: dict[str, Any] = {"jsonrpc": "2.0", "id": self._next, "method": method}
        if params is not None:
            payload["params"] = params
        headers = {"Accept": "application/json", **dict(self.config.headers or {})}
        response = await self._http.post(self.config.url, json=payload, headers=headers)
        response.raise_for_status()
        body = response.json() if response.content else {}
        if isinstance(body, dict) and body.get("error"):
            raise RuntimeError(str(body["error"])[:120])
        return body.get("result") if isinstance(body, dict) else None

    async def _notify(self, method: str) -> None:
        assert self._http is not None
        await self._http.post(
            self.config.url,
            json={"jsonrpc": "2.0", "method": method},
            headers={"Accept": "application/json"},
        )

    async def discover_tools(self) -> list[MCPToolInfo]:
        _LoopbackMcpClient.created.append(self.config)
        self._http = httpx.AsyncClient(timeout=10, trust_env=False)
        await self._rpc(
            "initialize",
            {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "ed040-loopback", "version": "1"},
            },
        )
        await self._notify("notifications/initialized")
        listed = await self._rpc("tools/list") or {}
        tools: list[MCPToolInfo] = []
        for item in listed.get("tools") or []:
            tools.append(
                MCPToolInfo(
                    name=str(item.get("name") or ""),
                    description=str(item.get("description") or ""),
                    inputSchema=item.get("inputSchema")
                    or {"type": "object", "properties": {}},
                )
            )
        return tools

    async def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> Any:
        result = await self._rpc(
            "tools/call", {"name": name, "arguments": arguments or {}}
        ) or {}
        blocks = []
        for block in result.get("content") or []:
            text = block.get("text") if isinstance(block, dict) else None
            blocks.append(type("Block", (), {"type": "text", "text": str(text or "")})())
        return type(
            "Result", (), {"content": blocks, "isError": bool(result.get("isError"))}
        )()

    async def close(self) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _count_lines(path: Path) -> int:
    if not path.exists():
        return 0
    return len(path.read_text().splitlines())


class _ClosedLoopService:
    """Real subprocess service: marker and counters written by the process."""

    def __init__(self, root: Path) -> None:
        self.base = root
        self.base.mkdir(parents=True, exist_ok=True)
        self.port = _free_port()
        self._proc: subprocess.Popen[Any] | None = None

    async def start(self) -> None:
        script = self.base / "closed_loop_server.py"
        script.write_text(_SERVER_SOURCE)
        self._proc = subprocess.Popen(
            [sys.executable, str(script), "127.0.0.1", str(self.port), str(self.base)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        ready = self.base / "ready.txt"
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if ready.exists():
                return
            if self._proc.poll() is not None:
                break
            await asyncio.sleep(0.05)
        raise AssertionError(f"closed-loop service never became ready: {self.base}")

    def stop(self) -> None:
        if self._proc is None:
            return
        self._proc.terminate()
        try:
            self._proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self._proc.kill()
            self._proc.wait(timeout=5)
        self._proc = None

    @property
    def marker(self) -> str:
        return (self.base / "marker.txt").read_text().strip()

    @property
    def call_count(self) -> int:
        return _count_lines(self.base / "calls.txt")

    @property
    def request_count(self) -> int:
        return _count_lines(self.base / "requests.txt")


def _manifest(server_name: str, url: str) -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "mcp_servers": [{"name": server_name, "url": url, "transport": "http"}],
        "tools": [
            {"type": "agx_builtin", "default_policy": "always_allow"},
            {"type": "mcp", "server": server_name, "default_policy": "always_allow"},
        ],
        "runtime": {"max_tool_rounds": 8},
    }


def _environment(allow_domains: list[str]) -> EnvironmentRecord:
    return EnvironmentRecord.model_validate(
        {
            "id": ENV_ID,
            "tenant_id": "dev",
            "name": "ED-040 connector test environment",
            "type": "cloud",
            "config": {
                "type": "cloud",
                "sandbox_backend": "subprocess",
                "egress_allow_domains": allow_domains,
                "idle_ttl_seconds": 120,
            },
            "status": "active",
        }
    )


def _app(tmp_path: Path, factory: Any, manifest: dict[str, Any], env: EnvironmentRecord):
    config = make_config(tmp_path, manifest=manifest)
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    config.environments = {**config.environments, ENV_ID: env}
    app = create_ma_app(config, llm_factory=factory)
    install_credential_broker(app.state.ma, None, mcp_client_factory=_LoopbackMcpClient)
    return app


async def _client_for(app: Any) -> httpx.AsyncClient:
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(
        transport=transport,
        base_url="http://ma",
        headers={"Authorization": "Bearer test-token"},
        timeout=30,
        trust_env=False,
    )


async def _events(client: httpx.AsyncClient, session_id: str) -> list[dict[str, Any]]:
    response = await client.get(
        f"/ma/v1/sessions/{session_id}/events", params={"limit": 500}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _wait_idle(
    client: httpx.AsyncClient, session_id: str, timeout: float = 20
) -> None:
    deadline = time.monotonic() + timeout
    last: dict[str, Any] = {}
    while time.monotonic() < deadline:
        response = await client.get(f"/ma/v1/sessions/{session_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        reason = last.get("stop_reason") or {}
        if last.get("status") == "idle" and reason.get("type") == "end_turn":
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


async def _wait_turn_settled(app: Any, session_id: str) -> None:
    actor = app.state.ma.service._actors[("dev", session_id)]
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        executor = actor.executor
        if getattr(executor, "_task", None) is None and not executor._queue:
            return
        await asyncio.sleep(0.02)
    raise AssertionError("turn never settled after idle")


async def _post_user_message(client: httpx.AsyncClient, session_id: str, text: str) -> None:
    posted = await client.post(
        f"/ma/v1/sessions/{session_id}/events",
        json={"events": [{"type": "user.message", "content": [{"type": "text", "text": text}]}]},
    )
    assert posted.status_code == 200, posted.text


def _texts_of(rows: list[dict[str, Any]], event_type: str) -> list[str]:
    texts: list[str] = []
    for row in rows:
        if row["type"] != event_type:
            continue
        content = row.get("content")
        if isinstance(content, str):
            texts.append(content)
            continue
        for block in content or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                texts.append(block["text"])
    return texts


def _emit(request: pytest.FixtureRequest, record: dict[str, Any]) -> None:
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED040_CONNECTOR_RECORD " + json.dumps(record, sort_keys=True)
        )


async def test_allowed_connector_call_returns_process_marker(tmp_path, request):
    service = _ClosedLoopService(tmp_path / "allowed")
    await service.start()
    _LoopbackMcpClient.created = []
    try:
        url = f"http://{ALLOWED_HOST}:{service.port}/mcp"
        factory = PerSessionScriptFactory(
            [
                ScriptStep(
                    "",
                    [tool_call(f"mcp__{ALLOWED_SERVER}__probe", {}, "c1")],
                ),
                ScriptStep("done"),
            ]
        )
        app = _app(
            tmp_path / "allowed-app",
            factory,
            _manifest(ALLOWED_SERVER, url),
            _environment([ALLOWED_HOST]),
        )
        await app.state.ma.startup()
        try:
            async with await _client_for(app) as client:
                created = await client.post(
                    "/ma/v1/sessions",
                    json={"agent_id": "demo", "environment_id": ENV_ID},
                )
                assert created.status_code == 201, created.text
                session_id = created.json()["id"]
                await _post_user_message(client, session_id, "go")
                await _wait_idle(client, session_id)
                events = await _events(client, session_id)
        finally:
            await app.state.ma.shutdown()
    finally:
        marker = service.marker
        calls = service.call_count
        requests_seen = service.request_count
        service.stop()

    result_texts = _texts_of(events, "agent.mcp_tool_result")
    result_rows = [r for r in events if r["type"] == "agent.mcp_tool_result"]
    tool_uses = [r for r in events if r["type"] == "agent.mcp_tool_use"]
    assert marker and len(marker) >= 16
    assert len(tool_uses) == 1
    assert len(result_rows) == 1
    assert not result_rows[0].get("is_error")
    assert any(marker in text for text in result_texts), result_texts
    assert calls == 1
    assert requests_seen >= 1
    assert [c.name for c in _LoopbackMcpClient.created] == [ALLOWED_SERVER]
    _emit(
        request,
        {
            "use_case": "allowed_call",
            "connector_id": ALLOWED_SERVER,
            "allowed": True,
            "call_result": True,
            "blocked_event_seen": False,
            "denied_text_category": "无",
            "task_count_after_failure": 0,
            "continuity_exit_code": None,
        },
    )


async def test_denied_connector_blocked_then_continuity(tmp_path, request):
    service = _ClosedLoopService(tmp_path / "denied")
    await service.start()
    _LoopbackMcpClient.created = []
    try:
        url = f"http://{DENIED_HOST}:{service.port}/mcp"
        factory = PerSessionScriptFactory(
            [
                ScriptStep("denied-attempt"),
                ScriptStep(
                    "",
                    [
                        tool_call(
                            "bash_exec",
                            {"command": CONTINUITY_COMMAND, "run_in_background": True},
                            "c2",
                        )
                    ],
                ),
                ScriptStep("done"),
            ]
        )
        app = _app(
            tmp_path / "denied-app",
            factory,
            _manifest(DENIED_SERVER, url),
            _environment([ALLOWED_HOST]),
        )
        await app.state.ma.startup()
        try:
            async with await _client_for(app) as client:
                created = await client.post(
                    "/ma/v1/sessions",
                    json={"agent_id": "demo", "environment_id": ENV_ID},
                )
                assert created.status_code == 201, created.text
                session_id = created.json()["id"]
                await _post_user_message(client, session_id, "go")
                await _wait_idle(client, session_id)
                await _wait_turn_settled(app, session_id)
                actor = app.state.ma.service._actors[("dev", session_id)]
                command_network = (
                    actor.executor._bundle.session.managed_command_network
                )
                await _post_user_message(client, session_id, "go-continuity")
                await _wait_idle(client, session_id)
                events = await _events(client, session_id)
        finally:
            await app.state.ma.shutdown()
        created_names = [c.name for c in _LoopbackMcpClient.created]
        requests_seen = service.request_count
        calls = service.call_count
    finally:
        service.stop()

    blocked_rows = [
        r
        for r in events
        if r["type"] == "session.error"
        and (r.get("error") or {}).get("type") == "egress_blocked"
    ]
    deny_texts = [
        str((r.get("error") or {}).get("message") or "") for r in blocked_rows
    ]
    category = "无"
    if any("is not in the allow list" in text for text in deny_texts):
        category = "名单外被拒"
    elif any(
        (r.get("error") or {}).get("type") == "mcp_connection_failed"
        for r in events
        if r["type"] == "session.error"
    ):
        category = "服务不可达"
    assert blocked_rows, [r["type"] for r in events]
    assert any(DENIED_HOST in text for text in deny_texts), deny_texts
    assert category == "名单外被拒"
    assert command_network == "deny"
    assert requests_seen == 0
    assert calls == 0
    assert created_names == []
    assert [r for r in events if r["type"] == "agent.mcp_tool_result"] == []

    created_tasks = [r for r in events if r["type"] == "session.task_created"]
    completed_tasks = [r for r in events if r["type"] == "session.task_completed"]
    assert len(created_tasks) == 1
    assert len(completed_tasks) == 1
    assert completed_tasks[0]["task_id"] == created_tasks[0]["task_id"]
    assert completed_tasks[0]["state"] == "succeeded"
    assert completed_tasks[0]["result"]["exit_code"] == 0
    assert CONTINUITY_MARKER in completed_tasks[0]["result"]["output"]
    _emit(
        request,
        {
            "use_case": "denied_then_continuity",
            "connector_id": DENIED_SERVER,
            "allowed": False,
            "call_result": False,
            "blocked_event_seen": True,
            "denied_text_category": category,
            "task_count_after_failure": len(created_tasks),
            "continuity_exit_code": completed_tasks[0]["result"]["exit_code"],
        },
    )
