"""ED-043 thread attribution: delegate, attribute, report back.

Single synthetic coordinator session over the real event path: the
primary delegates one text task, the member thread answers with a
runtime-generated ordinary marker, and the primary summary is only
produced after the report wake carrying member name, thread id and
that marker. No tools are executed by the member; attribution is
asserted field by field across created/sent/list/member-view/report.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import uuid
from pathlib import Path
from typing import Any

import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.host.config import (
    AgentDefinition,
    HostConfig,
    default_environments,
    dev_principal,
)
from agenticx.managed.ids import utc_now_iso
from agenticx.managed.manifest import validate_manifest
from agenticx.managed.protocol import AgentRecord, AgentVersionRecord
from agenticx.managed.testing import (
    ScriptStep,
    ThreadScriptFactory,
    tool_call,
)

# Reuse the ED-047 session driver helpers (loaded, not copied).
_SPEC = importlib.util.spec_from_file_location(
    "ed047_tool_approval_check",
    Path(__file__).with_name("ed047_tool_approval.check.py"),
)
assert _SPEC is not None and _SPEC.loader is not None
ed047 = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = ed047
_SPEC.loader.exec_module(ed047)

class _Resp:
    def __init__(self, content: str, tool_calls: list[dict[str, Any]]):
        self.content = content
        self.tool_calls = tool_calls


def _all_text(messages: Any) -> str:
    parts: list[str] = []
    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        content = msg.get("content")
        if isinstance(content, list):
            parts.append(
                "".join(
                    str(b.get("text", ""))
                    for b in content
                    if isinstance(b, dict)
                )
            )
        elif isinstance(content, str):
            parts.append(content)
    return "\n".join(parts)


REPORT_RE = re.compile(
    r"\[report from member (?P<name>[^\]]+?) \(thread (?P<tid>[^)]+)\)\]\n(?P<body>.*)",
    re.DOTALL,
)


def _report_in(messages: list[dict[str, Any]]) -> re.Match[str] | None:
    for message in messages:
        match = REPORT_RE.search(_all_text([message]))
        if match and match.group("body").strip():
            return match
    return None


class _ReportingPrimaryLLM:
    """Primary role: delegate first, then answer only after the report.

    The final reply is produced only when a message already carries
    the member report wake text (member name + marker in the
    conversation); a preset closing line never substitutes for that
    citation. The runtime appends whatever history this call sees,
    so the wake assertion in the test reads the recorded calls.
    """

    def __init__(self) -> None:
        self.calls: list[list[dict[str, Any]]] = []
        self._sent = False

    def invoke(self, messages: Any, **kwargs: Any) -> _Resp:
        self.calls.append(list(messages or []))
        # The primary holds no expected marker: it extracts the
        # trailing token from this call's single report wake body.
        # Without a report body it can only delegate or wait.
        report = _report_in(self.calls[-1])
        if report:
            token = report.group("body").strip().splitlines()[0].split()[-1]
            return _Resp(f"summary {token}", [])
        if not self._sent:
            self._sent = True
            return _Resp(
                "",
                [
                    tool_call(
                        "send_to_agent",
                        {"agent": "B", "message": "please report your result"},
                        "c1",
                    )
                ],
            )
        return _Resp("waiting", [])

    def stream(self, *args: Any, **kwargs: Any):
        del args, kwargs
        return iter(())


class _ReportingFactory(ThreadScriptFactory):
    def __init__(self, scripts: dict[str, list[ScriptStep]]) -> None:
        super().__init__(scripts)
        self.primary: _ReportingPrimaryLLM | None = None

    def create(self, *, provider: str, model: str, context: Any):
        if context.thread_id is None:
            if self.primary is None:
                self.primary = _ReportingPrimaryLLM()
            return self.primary
        return super().create(provider=provider, model=model, context=context)


def _factory(marker: str) -> _ReportingFactory:
    return _ReportingFactory(
        {"agent:B": [ScriptStep(f"member result {marker}")]}
    )


def _manifest(*, multiagent: dict[str, Any] | None = None) -> dict[str, Any]:
    raw: dict[str, Any] = {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test agent",
        "runtime": {"max_tool_rounds": 8},
        "tools": [{"type": "agx_builtin"}],
    }
    if multiagent is not None:
        raw["multiagent"] = multiagent
    return raw


def _definition(
    agent_id: str, name: str, manifest: dict[str, Any], *, status: str = "active"
) -> AgentDefinition:
    result = validate_manifest(manifest)
    assert result.ok and result.normalized is not None and result.manifest_hash
    now = utc_now_iso()
    record = AgentRecord(
        id=agent_id,
        tenant_id="dev",
        slug=agent_id.lower(),
        display_name=name,
        description=None,
        latest_version=1,
        status=status,  # type: ignore[arg-type]
        lifecycle="published",
        origin="enterprise",
        assignment_keys=[],
        worker_keys=[],
        default_environment_id="local",
    )
    version = AgentVersionRecord(
        agent_id=agent_id,
        version=1,
        manifest=result.normalized,
        manifest_hash=result.manifest_hash,
        created_by=None,
        created_at=now,
        note=None,
    )
    return AgentDefinition(record=record, versions={1: version})


def _coordinator_config(tmp_path: Path) -> HostConfig:
    members = [
        {"type": "self"},
        {"type": "agent", "id": "B", "version": 1},
    ]
    agents = {
        "C": _definition(
            "C",
            "Coordinator",
            _manifest(multiagent={"type": "coordinator", "agents": members}),
        ),
        "B": _definition("B", "Member B", _manifest()),
    }
    data_dir = tmp_path / "ma-host"
    data_dir.mkdir(parents=True, exist_ok=True)
    config = HostConfig(
        data_dir=data_dir,
        tenant_id="dev",
        tokens={"test-token": dev_principal("dev")},
        agents=agents,
        environments=default_environments("dev"),
        dev=True,
    )
    config.threads_enabled = True
    return config


def _message_text(row: dict[str, Any]) -> str:
    texts = []
    for block in row.get("content") or []:
        if isinstance(block, dict) and isinstance(block.get("text"), str):
            texts.append(block["text"])
    return "".join(texts)


async def test_delegation_thread_attribution_and_report_back(tmp_path, request):
    # Generated locally and handed only to the member script; the
    # primary model never holds this expected value.
    marker = f"ed043-member-{uuid.uuid4().hex[:12]}"
    factory = _factory(marker)
    app = create_ma_app(_coordinator_config(tmp_path), llm_factory=factory)
    await app.state.ma.startup()
    try:
        async with await ed047._client_for(app) as client:
            created_resp = await client.post(
                "/ma/v1/sessions", json={"agent_id": "C"}
            )
            assert created_resp.status_code == 201, created_resp.text
            session_id = created_resp.json()["id"]
            posted = await client.post(
                f"/ma/v1/sessions/{session_id}/events",
                json={
                    "events": [
                        {
                            "type": "user.message",
                            "content": [{"type": "text", "text": "go"}],
                        }
                    ]
                },
            )
            assert posted.status_code == 200, posted.text
            await ed047._wait_idle(client, session_id)
            events = await ed047._events(client, session_id)
            threads = (
                await client.get(f"/ma/v1/sessions/{session_id}/threads")
            ).json()["data"]
            member_rows = [
                t
                for t in threads
                if not t.get("is_primary")
                and (t.get("agent") or {}).get("agent_id") == "B"
            ]
            assert len(member_rows) == 1, "exactly one member thread row"
            thread_id = member_rows[0]["id"]
            assert member_rows[0]["parent_thread_id"] == session_id

            created = next(
                r for r in events if r["type"] == "session.thread_created"
            )
            assert created.get("thread_id") == thread_id
            assert created.get("parent_thread_id") is None
            assert created["agent"]["agent_id"] == "B"
            assert created["agent"]["name"] == "Member B"
            # Two sent rows exist with opposite directions; select by
            # their real fields, never by order alone.
            out_sent = next(
                r
                for r in events
                if r["type"] == "agent.thread_message_sent"
                and r.get("to_thread_id") == thread_id
            )
            assert out_sent.get("thread_id") is None
            assert out_sent.get("to_agent_name") == "Member B"
            assert marker not in _message_text(out_sent)
            # The opposite-direction sent row is visible only inside
            # the member view (main list filters thread events), so
            # select it from the member view by its real fields.
            member_events = (
                await client.get(
                    f"/ma/v1/sessions/{session_id}/threads/{thread_id}/events",
                    params={"limit": 500},
                )
            ).json()["data"]
            member_sent = next(
                r
                for r in member_events
                if r["type"] == "agent.thread_message_sent"
                and r.get("thread_id") == thread_id
            )
            assert member_sent.get("to_thread_id") is None
            assert member_sent.get("to_agent_name") == "coordinator"
            assert _message_text(member_sent) == f"member result {marker}"
            received = next(
                r
                for r in events
                if r["type"] == "agent.thread_message_received"
                and r.get("from_thread_id") == thread_id
            )
            assert received.get("thread_id") is None
            assert received.get("from_agent_name") == "Member B"
            assert _message_text(received) == _message_text(member_sent)

            # The send_to_agent tool result for the primary call:
            # delivered flag and the same thread_id it was sent to.
            send_use = next(
                r
                for r in events
                if r["type"] == "agent.tool_use"
                and r.get("name") == "send_to_agent"
            )
            send_result = json.loads(
                ed047._result_text_for_use(events, send_use["id"])
            )
            assert send_result["delivered"] is True
            assert send_result["thread_id"] == thread_id

            assert member_events
            assert all(
                r.get("thread_id") == thread_id for r in member_events
            )
            assert any(
                marker in _message_text(r)
                for r in member_events
                if r["type"] == "agent.message"
            )
            assert not [
                r
                for r in events
                if r["type"] == "agent.tool_use" and r.get("thread_id")
            ]
            # Final primary reply is the marker-carrying summary the
            # reporting LLM produced only after seeing the wake with
            # member name, this thread id and marker; it must come
            # after the received report in event order.
            # The primary's earlier calls must not contain the
            # marker anywhere: only the wake record introduces it.
            primary = factory.primary
            assert primary is not None and primary.calls
            assert all(marker not in _all_text(call) for call in primary.calls[:-1])

            wake_match = _report_in(primary.calls[-1])
            assert wake_match is not None
            assert wake_match.group("name") == "Member B"
            assert wake_match.group("tid") == thread_id
            extracted_body = (wake_match.group("body") or "").strip()
            assert extracted_body.splitlines()[0].strip() == (
                f"member result {marker}"
            )
            extracted_token = extracted_body.splitlines()[0].split()[-1]

            done_pos = next(
                i
                for i, r in enumerate(events)
                if r["type"] == "agent.message"
                and _message_text(r) == f"summary {extracted_token}"
            )
            assert events.index(received) < done_pos
            assert extracted_token == marker
    finally:
        await app.state.ma.shutdown()
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED043_THREAD_RECORD "
            + json.dumps(
                {
                    "session_id": session_id,
                    "thread_id": thread_id,
                    "surface": "thread_attribution",
                    "marker_seen": True,
                },
                sort_keys=True,
            )
        )
