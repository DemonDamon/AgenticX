#!/usr/bin/env python3
"""ED-011 offline synthesis: clarification answer enters the output.

Layers kept separate:

- Same-turn resume (runtime level): a structured clarification
  answer delivered through the gate future becomes the real tool
  result; the fake model extracts this run's random marker FROM
  that return (never prefilled) and writes it to the report.
- Suspended wrap-up is NOT recovery: the unattended sentinel ends
  the turn with no output file; passing here proves only that the
  wrap-up is not mistaken for a resume.
- Simulated restart: a brand-new gate instance has an empty
  pending table, so resolve() returns False -- this simulates the
  post-restart memory state only; it is NOT a real process restart
  and a persisted prompt row alone proves nothing about resuming.
- Route level: the answer is delivered through POST /api/clarify
  over an in-process ASGI drive on the same event loop, and the
  answered state is re-read cold from disk afterwards.

Isolation: HOME / AGX_HOME are redirected per test via monkeypatch
into tmp_path (the test command also isolates the process homes);
no real account, credential, user data, service or network is used.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import re
import uuid
from pathlib import Path
from typing import Any, Dict, List

from agenticx.cli.studio import StudioSession
from agenticx.runtime import AgentRuntime, ConfirmGate
from agenticx.runtime.clarify import (
    AsyncClarifyGate,
    AutoSuspendClarifyGate,
)
from agenticx.studio import server as server_module
from agenticx.studio.server import _persist_clarification_prompt, create_studio_app
from agenticx.studio.session_manager import SessionManager


class _ApproveGate(ConfirmGate):
    async def request_confirm(
        self, question: str, context: Dict[str, Any] | None = None
    ) -> bool:
        return True


class _FakeResponse:
    def __init__(self, content: str = "", tool_calls: list | None = None) -> None:
        self.content = content
        self.tool_calls = tool_calls or []
        self.finish_reason = "tool_calls" if tool_calls else "stop"
        self.reasoning_content = ""


def _tool_call(call_id: str, name: str, arguments: Dict[str, Any]):
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)},
    }


def _session(workspace: Path) -> StudioSession:
    session = StudioSession()
    session.session_id = "ed011-session-1"
    session.workspace_dir = str(workspace)
    return session


def _tool_results(messages: Any) -> List[str]:
    results: List[str] = []
    for message in messages or []:
        if isinstance(message, dict) and message.get("role") == "tool":
            results.append(str(message.get("content") or ""))
    return results


_MARKER_RE = re.compile(r"ED011-MARKER-[0-9a-f]{12}")


class _ClarifyThenWriteFakeLLM:
    """1st invoke asks for clarification; later invokes branch on the
    REAL tool return: extract the marker from it, write the report."""

    def __init__(self) -> None:
        self.invoke_calls = 0
        self._emitted_write = False

    def invoke(self, messages: Any = None, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        results = _tool_results(messages)
        last = results[-1] if results else ""
        if "schema was not loaded" in last:
            # Lazy tool-schema gate: re-emit the previous call shape.
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-clarify-retry",
                        "request_clarification",
                        {
                            "prompt": "Which report marker should be used?",
                            "options": ["option-a", "option-b"],
                            "allow_free_text": True,
                        },
                    )
                ]
            )
        if not results:
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-clarify",
                        "request_clarification",
                        {
                            "prompt": "Which report marker should be used?",
                            "options": ["option-a", "option-b"],
                            "allow_free_text": True,
                        },
                    )
                ]
            )
        match = _MARKER_RE.search(last)
        if match and not self._emitted_write:
            self._emitted_write = True
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-write",
                        "file_write",
                        {
                            "path": "outputs/report.md",
                            "content": f"marker: {match.group(0)}\n",
                        },
                    )
                ]
            )
        return _FakeResponse(content="report complete")


def _isolated(monkeypatch, tmp_path: Path) -> Dict[str, Path]:
    home = tmp_path / "home"
    agx = tmp_path / "agx-home"
    home.mkdir(exist_ok=True)
    agx.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("AGX_HOME", str(agx))
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "ed011-test-token")
    return {"home": home, "agx": agx}


async def test_clarification_answer_enters_same_turn_output(
    tmp_path, monkeypatch
):
    _isolated(monkeypatch, tmp_path)
    workspace = tmp_path / "project"
    workspace.mkdir()
    marker = f"ED011-MARKER-{uuid.uuid4().hex[:12]}"
    gate = AsyncClarifyGate(timeout_seconds=30)
    llm = _ClarifyThenWriteFakeLLM()
    runtime = AgentRuntime(
        llm, _ApproveGate(), clarify_gate=gate, max_tool_rounds=6
    )
    session = _session(workspace)

    async def _consume() -> List[Dict[str, Any]]:
        events: List[Dict[str, Any]] = []
        async for event in runtime.run_turn("produce the report", session):
            events.append({"type": event.type, "data": event.data})
        return events

    task = asyncio.create_task(_consume())
    request_id = None
    for _ in range(300):
        if gate.last_request is not None:
            request_id = str(gate.last_request.get("id") or "")
            break
        await asyncio.sleep(0.02)
    assert request_id, "clarification request never became pending"
    answered = gate.resolve(
        request_id,
        {"answer_text": f"marker is {marker}", "selected_options": []},
    )
    assert answered is True
    events = await asyncio.wait_for(task, timeout=20)

    report = workspace / "outputs" / "report.md"
    assert report.is_file()
    assert marker in report.read_text(encoding="utf-8")
    assert llm.invoke_calls == 3
    clarify_calls = [
        e
        for e in events
        if e["type"] == "tool_call"
        and (e.get("data") or {}).get("name") == "request_clarification"
        and not (e.get("data") or {}).get("is_error")
    ]
    assert len(clarify_calls) == 1


async def test_suspended_wrapup_is_not_recovery(tmp_path, monkeypatch):
    _isolated(monkeypatch, tmp_path)
    workspace = tmp_path / "project"
    workspace.mkdir()
    gate = AutoSuspendClarifyGate()
    llm = _ClarifyThenWriteFakeLLM()
    runtime = AgentRuntime(
        llm, _ApproveGate(), clarify_gate=gate, max_tool_rounds=6
    )
    session = _session(workspace)

    events: List[Dict[str, Any]] = []
    async for event in runtime.run_turn("produce the report", session):
        events.append({"type": event.type, "data": event.data})

    # Suspended sentinel reached the model and it wrapped up WITHOUT
    # producing the artifact: wrap-up is not a resume.
    tool_texts = [
        str((e.get("data") or {}).get("result") or "")
        for e in events
        if e["type"] == "tool_result"
    ]
    assert any("[CLARIFICATION_PENDING]" in text for text in tool_texts)
    assert not (workspace / "outputs" / "report.md").exists()
    assert llm.invoke_calls == 2


def test_restart_answer_currently_misses_pending_gate(tmp_path, monkeypatch):
    """Simulated restart only: a NEW gate instance has no pending
    futures. This is not a real process restart, and the persisted
    row below is produced by the server's own persist helper from a
    real suspended event -- not a hand-written fixture row.
    """
    _isolated(monkeypatch, tmp_path)

    manager = SessionManager()
    sid = str(uuid.uuid4())
    managed = manager.create(session_id=sid)
    request_id = "ed011-restart-req-1"
    _persist_clarification_prompt(
        managed.studio_session,
        {
            "request_id": request_id,
            "id": request_id,
            "prompt": "Which marker?",
            "options": [],
            "allow_free_text": True,
        },
        suspended=True,
    )
    manager._persist_session_state(sid, managed.studio_session)

    fresh_gate = AsyncClarifyGate(timeout_seconds=30)
    assert (
        fresh_gate.resolve(
            request_id,
            {"answer_text": "late answer", "selected_options": []},
        )
        is False
    )

    # Cold reload: the pending row itself survives on disk, unanswered.
    fresh_manager = SessionManager()
    reloaded = fresh_manager.get(sid, touch=False)
    assert reloaded is not None
    rows = [
        row
        for row in (reloaded.studio_session.chat_history or [])
        if isinstance(row, dict)
        and (row.get("metadata") or {}).get("kind") == "clarification"
    ]
    assert len(rows) == 1
    meta = rows[0].get("metadata") or {}
    assert not meta.get("clarification_answered")


async def test_route_clarify_answer_resumes_and_persists(tmp_path, monkeypatch):
    _isolated(monkeypatch, tmp_path)

    marker = f"ED011-MARKER-{uuid.uuid4().hex[:12]}"
    llm = _ClarifyThenWriteFakeLLM()
    monkeypatch.setattr(
        server_module.ProviderResolver, "resolve", lambda **_kw: llm
    )

    app = create_studio_app()
    manager = app.state.session_manager
    sid = str(uuid.uuid4())
    managed = manager.create(session_id=sid)
    workspace = tmp_path / "project"
    workspace.mkdir()
    managed.studio_session.workspace_dir = str(workspace)
    managed.studio_session.taskspaces = [
        {
            "id": "default",
            "label": "default",
            "path": str(workspace),
            "mount_mode": "link",
        }
    ]
    managed.studio_session.active_taskspace_id = "default"
    # Isolate the orthogonal write-confirmation gate: auto-approve
    # recording stub so file_write is not parked on a confirm future.
    confirm_gate = managed.get_confirm_gate("meta")

    async def _approve(*_args: Any, **_kwargs: Any) -> bool:
        return True

    confirm_gate.request_confirm = _approve  # type: ignore[method-assign]

    async def _asgi_call(path: str, payload: dict):
        body = json.dumps(payload).encode()
        scope = {
            "type": "http",
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "query_string": b"",
            "root_path": "",
            "headers": [
                (b"host", b"testserver"),
                (b"content-type", b"application/json"),
                (b"x-agx-desktop-token", b"ed011-test-token"),
            ],
            "client": ("testclient", 50000),
            "server": ("testserver", 80),
        }
        sent: list[dict] = []
        state = {"body_sent": False}

        async def receive() -> dict:
            if not state["body_sent"]:
                state["body_sent"] = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await asyncio.Event().wait()

        async def send(message: dict) -> None:
            sent.append(message)

        task = asyncio.create_task(app(scope, receive, send))
        return task, sent

    chat_task, _chat_sent = await _asgi_call(
        "/api/chat", {"session_id": sid, "user_input": "produce the report"}
    )
    gate = managed.get_clarify_gate("meta")
    request_id = None
    for _ in range(300):
        last_request = getattr(gate, "last_request", None)
        if last_request is not None:
            request_id = str(last_request.get("id") or "")
            break
        await asyncio.sleep(0.02)
    assert request_id, "route turn never raised a clarification request"

    clarify_task, clarify_sent = await _asgi_call(
        "/api/clarify",
        {
            "session_id": sid,
            "request_id": request_id,
            "agent_id": "meta",
            "answer_text": f"marker is {marker}",
            "selected_options": [],
        },
    )
    await asyncio.wait_for(asyncio.shield(clarify_task), timeout=15)
    clarify_body = b"".join(m.get("body") or b"" for m in clarify_sent)
    assert b'"ok":true' in clarify_body

    await asyncio.wait_for(asyncio.shield(chat_task), timeout=20)
    # The route runtime resolves writes against the managed
    # taskspace mirror (under the isolated HOME), not workspace_dir.
    candidates = sorted(tmp_path.rglob("outputs/report.md"))
    assert len(candidates) == 1
    assert marker in candidates[0].read_text(encoding="utf-8")
    assert llm.invoke_calls == 3

    # Answered state persisted on THIS request's clarification row
    # (cold read, located by kind + request_id -- not any row).
    fresh = SessionManager()
    reloaded = fresh.get(sid, touch=False)
    assert reloaded is not None
    matched_rows = [
        row
        for row in (reloaded.studio_session.chat_history or [])
        if isinstance(row, dict)
        and (row.get("metadata") or {}).get("kind") == "clarification"
        and str(
            (row.get("metadata") or {}).get("request_id")
            or (row.get("metadata") or {}).get("id")
            or ""
        )
        == request_id
    ]
    assert len(matched_rows) == 1
    matched_meta = matched_rows[0].get("metadata") or {}
    assert matched_meta.get("clarification_answered") is True
    answer = matched_meta.get("clarification_answer") or {}
    assert answer.get("answer_text") == f"marker is {marker}"
