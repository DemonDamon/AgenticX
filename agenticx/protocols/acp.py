#!/usr/bin/env python3
"""ACP (Agent Client Protocol) agent endpoint: JSON-RPC 2.0 over NDJSON stdio.

Minimal honest surface: ``initialize``, ``session/new``, ``session/prompt``
and the ``session/cancel`` notification. The handler is transport-free —
feed it one parsed JSON-RPC message, get back the outbound messages in
wire order. ``run_acp_stdio`` adapts any async line reader/writer
(production: process stdin/stdout; tests: fake streams).

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from typing import Any, Awaitable, Callable, Dict, List, Optional

from ..core.task import Task

# (session_id=..., cwd=..., text=...) -> final reply text
PromptRunner = Callable[..., Awaitable[str]]

_PROTOCOL_VERSION = 1
_INVALID_REQUEST = -32600
_METHOD_NOT_FOUND = -32601
_INVALID_PARAMS = -32602
_INTERNAL_ERROR = -32603
_PARSE_ERROR = -32700


def _result(msg_id: Any, result: Any) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def _error(msg_id: Any, code: int, message: str) -> Dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": code, "message": message},
    }


class AcpAgentHandler:
    """Transport-free ACP agent dispatcher over an injected prompt runner."""

    def __init__(
        self,
        runner: PromptRunner,
        *,
        agent_name: str = "AgenticX",
        agent_title: str = "AgenticX ACP Agent",
        agent_version: str = "1.0.0",
    ) -> None:
        self._runner = runner
        self._agent_name = agent_name
        self._agent_title = agent_title
        self._agent_version = agent_version
        self._sessions: Dict[str, Dict[str, Any]] = {}

    async def handle(self, message: Any) -> List[Dict[str, Any]]:
        if not isinstance(message, dict):
            return []
        method = message.get("method")
        if not isinstance(method, str) or not method:
            # Response-shaped or malformed: never answer a response.
            return []
        msg_id = message.get("id")
        is_request = "id" in message
        if message.get("jsonrpc") != "2.0":
            if is_request:
                return [_error(msg_id, _INVALID_REQUEST, "invalid request")]
            return []
        params = message.get("params")
        if not isinstance(params, dict):
            params = {}

        if method == "initialize":
            if not is_request:
                return []
            return [_result(msg_id, {
                "protocolVersion": _PROTOCOL_VERSION,
                "agentCapabilities": {
                    "loadSession": False,
                    "promptCapabilities": {
                        "image": False,
                        "audio": False,
                        "embeddedContext": False,
                    },
                    "mcpCapabilities": {"http": False, "sse": False},
                },
                "agentInfo": {
                    "name": self._agent_name,
                    "title": self._agent_title,
                    "version": self._agent_version,
                },
            })]

        if method == "session/new":
            if not is_request:
                return []
            cwd = params.get("cwd")
            if not isinstance(cwd, str) or not cwd:
                return [_error(msg_id, _INVALID_PARAMS, "missing cwd")]
            session_id = f"acp-{uuid.uuid4().hex}"
            self._sessions[session_id] = {
                "cwd": cwd, "cancel_requested": False,
            }
            return [_result(msg_id, {"sessionId": session_id})]

        if method == "session/prompt":
            if not is_request:
                return []
            session_id = params.get("sessionId")
            session = (
                self._sessions.get(session_id)
                if isinstance(session_id, str)
                else None
            )
            if session is None:
                return [_error(
                    msg_id, _INVALID_PARAMS, f"unknown session: {session_id}",
                )]
            blocks = params.get("prompt")
            if not isinstance(blocks, list):
                blocks = []
            texts = [
                block["text"]
                for block in blocks
                if isinstance(block, dict)
                and block.get("type") == "text"
                and isinstance(block.get("text"), str)
                and block.get("text")
            ]
            if not texts:
                return [_error(
                    msg_id, _INVALID_PARAMS, "prompt has no text content",
                )]
            session["cancel_requested"] = False
            try:
                reply = await self._runner(
                    session_id=session_id,
                    cwd=session["cwd"],
                    text="\n".join(texts),
                )
            except Exception as exc:
                return [_error(msg_id, _INTERNAL_ERROR, str(exc))]
            outbound: List[Dict[str, Any]] = []
            if reply:
                outbound.append({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": reply},
                        },
                    },
                })
            outbound.append(_result(msg_id, {"stopReason": "end_turn"}))
            return outbound

        if method == "session/cancel":
            session_id = params.get("sessionId")
            session = (
                self._sessions.get(session_id)
                if isinstance(session_id, str)
                else None
            )
            if session is not None:
                session["cancel_requested"] = True
            return []

        if is_request:
            return [_error(
                msg_id, _METHOD_NOT_FOUND, f"method not found: {method}",
            )]
        # Unknown notifications (including "initialized") are dropped.
        return []


async def run_acp_stdio(
    handler: AcpAgentHandler,
    read_line: Callable[[], Awaitable[Optional[str]]],
    write_line: Callable[[str], Awaitable[None]],
) -> None:
    """NDJSON loop: one JSON value per line; EOF (None) ends the loop."""
    while True:
        line = await read_line()
        if line is None:
            return
        stripped = line.strip()
        if not stripped:
            continue
        try:
            message = json.loads(stripped)
        except ValueError:
            await write_line(json.dumps(_error(None, _PARSE_ERROR, "parse error")))
            continue
        for outbound in await handler.handle(message):
            await write_line(json.dumps(outbound))


def make_executor_prompt_runner(executor: Any, agent: Any) -> PromptRunner:
    """Adapt ``AgentExecutor.run`` to the ACP prompt-runner contract."""

    async def run_prompt(*, session_id: str, cwd: str, text: str) -> str:
        task = Task(
            description=text,
            expected_output="A helpful response to the user prompt.",
        )
        result = await asyncio.to_thread(executor.run, agent, task, session_id)
        if not isinstance(result, dict) or not result.get("success"):
            detail = result.get("error") if isinstance(result, dict) else None
            raise RuntimeError(str(detail or "agent run failed"))
        return str(result.get("result") or "")

    return run_prompt


def build_handler_from_config(
    provider: Optional[str] = None,
    model: Optional[str] = None,
) -> AcpAgentHandler:
    """Build a handler whose runner drives a real AgentExecutor.

    Provider imports stay function-local so importing the handler never
    pulls the whole provider zoo into stdio startup.
    """
    from ..core.agent import Agent
    from ..core.agent_executor import AgentExecutor
    from ..llms.provider_resolver import (
        ProviderResolver,
        effective_session_llm_names,
    )

    provider_name, model_name = effective_session_llm_names(provider, model)
    if not provider_name or not model_name:
        raise ValueError(
            "no default provider/model configured "
            "(set default_provider/active_model in ~/.agenticx/config.yaml "
            "or pass --provider/--model)"
        )
    llm = ProviderResolver.resolve(provider_name, model_name)
    agent = Agent.fast_construct(
        name="AgenticX ACP Agent",
        role="assistant",
        goal="Respond to prompts from ACP clients over the Agent Client Protocol.",
        organization_id="default",
    )
    executor = AgentExecutor(llm_provider=llm)
    return AcpAgentHandler(
        runner=make_executor_prompt_runner(executor, agent),
    )


def serve_stdio_for_process(
    handler: AcpAgentHandler,
    stdin: Any = None,
    stdout: Any = None,
) -> None:
    """Block serving one ACP process over stdin/stdout (stdout is the wire)."""
    stdin = stdin if stdin is not None else sys.stdin
    stdout = stdout if stdout is not None else sys.stdout

    async def read_line() -> Optional[str]:
        line = await asyncio.to_thread(stdin.readline)
        return line if line else None

    async def write_line(line: str) -> None:
        def _write() -> None:
            stdout.write(line + "\n")
            stdout.flush()

        await asyncio.to_thread(_write)

    asyncio.run(run_acp_stdio(handler, read_line, write_line))
