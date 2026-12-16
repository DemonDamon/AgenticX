#!/usr/bin/env python3
"""ED-030: A2A two-end round trip pin + minimal ACP agent endpoint.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest

from agenticx.core.agent_executor import AgentExecutor
from agenticx.llms.base import BaseLLMProvider
from agenticx.llms.response import LLMResponse
from agenticx.protocols import (
    A2AClient,
    A2AWebServiceWrapper,
    AgentCard,
    InMemoryTaskStore,
)
from agenticx.protocols.acp import (
    AcpAgentHandler,
    build_handler_from_config,
    run_acp_stdio,
)
from agenticx.protocols.client import A2ATaskError
from agenticx.tools.base import BaseTool

_PROXY_VARS = (
    "http_proxy", "https_proxy", "all_proxy",
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
)


def _clear_proxy_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in _PROXY_VARS:
        monkeypatch.delenv(name, raising=False)


class _MockLLM(BaseLLMProvider):
    """Correct stub: model field plus all four abstract methods."""

    def invoke(self, prompt: Any, **kwargs: Any) -> LLMResponse:
        return LLMResponse(
            content="mock", token_usage={"total_tokens": 1},
            cost=0.0, model_name="mock-model",
        )

    async def ainvoke(self, prompt: Any, **kwargs: Any) -> LLMResponse:
        return self.invoke(prompt)

    def stream(self, prompt: Any, **kwargs: Any):
        yield "mock"

    async def astream(self, prompt: Any, **kwargs: Any):
        yield "mock"


class _EchoTool(BaseTool):
    def __init__(self) -> None:
        super().__init__(name="echo_skill", description="Echo the input text")

    async def _arun(self, **kwargs: Any) -> str:
        return f"echo:{kwargs.get('input', '')}"

    async def arun(self, **kwargs: Any) -> str:
        return await self._arun(**kwargs)

    def _run(self, **kwargs: Any) -> str:
        return f"echo:{kwargs.get('input', '')}"


def _server_b() -> tuple[A2AWebServiceWrapper, InMemoryTaskStore]:
    executor = AgentExecutor(
        llm_provider=_MockLLM(model="mock-model"), tools=[_EchoTool()]
    )
    store = InMemoryTaskStore()
    wrapper = A2AWebServiceWrapper(
        agent_executor=executor,
        task_store=store,
        agent_id="server-b",
        agent_name="Server B",
        agent_description="stub B",
        base_url="http://a2a-b.test",
    )
    return wrapper, store


async def _a2a_client(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[A2AClient, InMemoryTaskStore]:
    _clear_proxy_env(monkeypatch)
    wrapper, store = _server_b()
    transport = httpx.ASGITransport(app=wrapper.app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://a2a-b.test"
    ) as probe:
        card_resp = await probe.get("/.well-known/agent.json")
        assert card_resp.status_code == 200
        card = AgentCard(**card_resp.json())
    client = A2AClient(card, timeout=10.0, max_retries=0)
    await client.http_client.aclose()
    client.http_client = httpx.AsyncClient(transport=transport, timeout=10.0)
    return client, store


async def test_a2a_card_discovery_via_fake_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _store = await _a2a_client(monkeypatch)
    try:
        assert client.target_agent_card.agent_id == "server-b"
        assert client.target_agent_card.name == "Server B"
        assert client.get_available_skills() == {
            "echo_skill": "Echo the input text"
        }
    finally:
        await client.close()


async def test_a2a_two_end_round_trip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, store = await _a2a_client(monkeypatch)
    try:
        created = await client.create_task(
            issuer_agent_id="agent-a",
            skill_name="echo_skill",
            parameters={"input": "hello-ed030"},
        )
        assert created.status == "pending"
        done = await client.wait_for_completion(
            created.task_id, polling_interval=0.01, max_wait_time=10.0
        )
        assert done.status == "completed"
        assert done.result == "echo:hello-ed030"
        assert done.error is None
        stored = await store.get_task(created.task_id)
        assert stored is not None
        assert stored.status == "completed"
        assert stored.result == "echo:hello-ed030"
        assert stored.issuer_agent_id == "agent-a"
        assert stored.target_agent_id == "server-b"
    finally:
        await client.close()


async def test_a2a_unknown_skill_fails_server_side(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_proxy_env(monkeypatch)
    wrapper, _store = _server_b()
    transport = httpx.ASGITransport(app=wrapper.app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://a2a-b.test"
    ) as c:
        posted = await c.post(
            "/tasks",
            json={
                "issuer_agent_id": "agent-a",
                "skill_name": "no_such_skill",
                "parameters": {},
            },
        )
        assert posted.status_code == 202
        assert posted.json()["status"] == "pending"
        task_id = posted.json()["task_id"]
        body = posted.json()
        for _ in range(200):
            body = (await c.get(f"/tasks/{task_id}")).json()
            if body["status"] in ("completed", "failed"):
                break
            await asyncio.sleep(0.01)
        assert body["status"] == "failed"
        assert body["error"] == "Skill 'no_such_skill' not found in agent tools"
        assert body["result"] is None


async def test_a2a_unknown_task_404_and_client_unknown_skill(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_proxy_env(monkeypatch)
    wrapper, _store = _server_b()
    transport = httpx.ASGITransport(app=wrapper.app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://a2a-b.test"
    ) as c:
        missing = await c.get("/tasks/00000000-0000-0000-0000-000000000000")
        assert missing.status_code == 404

    client, _store2 = await _a2a_client(monkeypatch)
    try:
        with pytest.raises(A2ATaskError) as caught:
            await client.create_task(
                issuer_agent_id="agent-a",
                skill_name="nope",
                parameters={},
            )
        assert str(caught.value) == "Skill 'nope' not found in target agent"
    finally:
        await client.close()


async def _stub_runner(*, session_id: str, cwd: str, text: str) -> str:
    return f"reply:{text}"


def _handler() -> AcpAgentHandler:
    return AcpAgentHandler(runner=_stub_runner)


def _request(msg_id: Any, method: str, params: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": msg_id, "method": method, "params": params}


async def test_acp_initialize_returns_agent_info() -> None:
    handler = _handler()
    out = await handler.handle(_request(1, "initialize", {
        "protocolVersion": 1,
        "clientCapabilities": {},
        "clientInfo": {"name": "probe-client", "version": "0"},
    }))
    assert out == [{
        "jsonrpc": "2.0",
        "id": 1,
        "result": {
            "protocolVersion": 1,
            "agentCapabilities": {
                "loadSession": False,
                "promptCapabilities": {
                    "image": False, "audio": False, "embeddedContext": False,
                },
                "mcpCapabilities": {"http": False, "sse": False},
            },
            "agentInfo": {
                "name": "AgenticX",
                "title": "AgenticX ACP Agent",
                "version": "1.0.0",
            },
        },
    }]


async def test_acp_session_new_and_prompt_round_trip() -> None:
    handler = _handler()
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    assert len(new_out) == 1
    assert new_out[0]["jsonrpc"] == "2.0"
    assert new_out[0]["id"] == 2
    session_id = new_out[0]["result"]["sessionId"]
    assert isinstance(session_id, str) and session_id.startswith("acp-")

    prompt_out = await handler.handle(_request(3, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "hello-acp"}],
    }))
    assert prompt_out == [
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": "reply:hello-acp"},
                },
            },
        },
        {"jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"}},
    ]


async def test_acp_prompt_unknown_session_errors() -> None:
    handler = _handler()
    out = await handler.handle(_request(4, "session/prompt", {
        "sessionId": "no-such",
        "prompt": [{"type": "text", "text": "hi"}],
    }))
    assert out == [{
        "jsonrpc": "2.0", "id": 4,
        "error": {"code": -32602, "message": "unknown session: no-such"},
    }]


async def test_acp_unknown_method_errors() -> None:
    handler = _handler()
    out = await handler.handle(_request(9, "session/load", {"sessionId": "x"}))
    assert out == [{
        "jsonrpc": "2.0", "id": 9,
        "error": {"code": -32601, "message": "method not found: session/load"},
    }]


async def test_acp_prompt_without_text_errors() -> None:
    handler = _handler()
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    out = await handler.handle(_request(5, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "image", "mimeType": "image/png", "data": "AA=="}],
    }))
    assert out == [{
        "jsonrpc": "2.0", "id": 5,
        "error": {"code": -32602, "message": "prompt has no text content"},
    }]


async def test_acp_runner_failure_is_internal_error() -> None:
    async def boom(*, session_id: str, cwd: str, text: str) -> str:
        raise RuntimeError("executor exploded")

    handler = AcpAgentHandler(runner=boom)
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    out = await handler.handle(_request(6, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "hi"}],
    }))
    assert out == [{
        "jsonrpc": "2.0", "id": 6,
        "error": {"code": -32603, "message": "executor exploded"},
    }]


async def test_acp_cancel_notification_has_no_reply() -> None:
    handler = _handler()
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    out = await handler.handle({
        "jsonrpc": "2.0", "method": "session/cancel",
        "params": {"sessionId": session_id},
    })
    assert out == []
    # Minimal slice: cancel does not close the session; a later prompt works.
    prompt_out = await handler.handle(_request(7, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "again"}],
    }))
    assert prompt_out[-1] == {
        "jsonrpc": "2.0", "id": 7, "result": {"stopReason": "end_turn"},
    }


async def test_acp_stdio_fake_streams() -> None:
    handler = _handler()
    incoming: asyncio.Queue[str | None] = asyncio.Queue()
    written: list[str] = []

    async def read_line() -> str | None:
        return await incoming.get()

    async def write_line(line: str) -> None:
        written.append(line)

    async def wait_written(count: int) -> list[dict[str, Any]]:
        for _ in range(200):
            if len(written) >= count:
                return [json.loads(x) for x in written]
            await asyncio.sleep(0.01)
        raise AssertionError(f"expected {count} lines, got {written}")

    serve = asyncio.create_task(run_acp_stdio(handler, read_line, write_line))
    try:
        await incoming.put(json.dumps(_request(1, "initialize", {
            "protocolVersion": 1, "clientCapabilities": {},
            "clientInfo": {"name": "probe-client", "version": "0"},
        })))
        await incoming.put("")  # blank lines are skipped
        await incoming.put(json.dumps(_request(2, "session/new", {
            "cwd": "/tmp/ed030-work", "mcpServers": [],
        })))
        rows = await wait_written(2)
        session_id = rows[1]["result"]["sessionId"]
        await incoming.put(json.dumps(_request(3, "session/prompt", {
            "sessionId": session_id,
            "prompt": [{"type": "text", "text": "hello-acp"}],
        })))
        await incoming.put("{not-json")
        rows = await wait_written(5)
        assert rows[2]["method"] == "session/update"
        assert rows[2]["params"]["update"]["content"] == {
            "type": "text", "text": "reply:hello-acp",
        }
        assert rows[3] == {
            "jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"},
        }
        assert rows[4] == {
            "jsonrpc": "2.0", "id": None,
            "error": {"code": -32700, "message": "parse error"},
        }
    finally:
        await incoming.put(None)
        await asyncio.wait_for(serve, timeout=5.0)


async def test_acp_build_handler_from_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import agenticx.core.agent_executor as executor_module
    import agenticx.llms.provider_resolver as resolver

    seen: dict[str, Any] = {}

    class _FakeExecutor:
        def __init__(self, llm_provider: Any = None) -> None:
            seen["llm_provider"] = llm_provider

        def run(self, agent: Any, task: Any, session_key: Any = None) -> dict[str, Any]:
            seen["task_description"] = task.description
            return {"success": True, "result": f"cfg:{task.description}"}

    def _resolve(provider: str, model: str) -> Any:
        seen["resolved"] = (provider, model)
        return _MockLLM(model="mock-model")

    monkeypatch.setattr(
        resolver, "effective_session_llm_names",
        lambda provider, model: ("stub-provider", "stub-model"),
    )
    monkeypatch.setattr(
        resolver.ProviderResolver, "resolve", staticmethod(_resolve),
    )
    # build_handler_from_config lazy-imports AgentExecutor from its source
    # module at call time, so patching the source attribute is the pin point.
    monkeypatch.setattr(executor_module, "AgentExecutor", _FakeExecutor)

    handler = build_handler_from_config()
    assert isinstance(handler, AcpAgentHandler)
    assert seen["resolved"] == ("stub-provider", "stub-model")
    assert isinstance(seen["llm_provider"], _MockLLM)

    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    prompt_out = await handler.handle(_request(3, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "hello-config"}],
    }))
    assert prompt_out[0]["params"]["update"]["content"] == {
        "type": "text", "text": "cfg:hello-config",
    }
    assert prompt_out[-1] == {
        "jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"},
    }
    assert seen["task_description"] == "hello-config"


async def test_acp_build_handler_missing_config_fails_fast(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import agenticx.llms.provider_resolver as resolver

    monkeypatch.setattr(
        resolver, "effective_session_llm_names",
        lambda provider, model: ("", ""),
    )
    with pytest.raises(ValueError, match="no default provider/model"):
        build_handler_from_config()
