"""ED-049 audit redaction traceability over real session/sandbox paths.

Ordinary-marker traceability only (no credential is simulated or
echoed): a unique business marker appears in the scripted reply and
in one echo task, and the sandbox audit JSONL is parsed line by
line and matched to this exact operation. Registered-secret
redaction inside session events has no non-credential seam here
and stays blocked.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
import uuid
from pathlib import Path
from typing import Any

import pytest

from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.sandbox import Sandbox, SandboxType
from agenticx.sandbox.audit import SandboxAuditTrail

# Load the ED-047 driver module (dotted filename) to reuse its
# session helpers instead of copying the drive script.
_SPEC = importlib.util.spec_from_file_location(
    "ed047_tool_approval_check",
    Path(__file__).with_name("ed047_tool_approval.check.py"),
)
assert _SPEC is not None and _SPEC.loader is not None
ed047 = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = ed047
_SPEC.loader.exec_module(ed047)

MARKER = f"ed049-ordinary-{uuid.uuid4().hex[:12]}"  # ordinary label, not a credential


def _emit(request: pytest.FixtureRequest, record: dict[str, Any]) -> None:
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED049_AUDIT_RECORD " + json.dumps(record, sort_keys=True)
        )


def _marker_factory() -> PerSessionScriptFactory:
    return PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {
                            "command": f"sleep 0.2; echo {MARKER}",
                            "run_in_background": True,
                        },
                        "c1",
                    )
                ],
            ),
            ScriptStep(f"seen {MARKER}"),
        ]
    )


async def test_session_events_trace_ordinary_marker(tmp_path, request):
    app = ed047._app(tmp_path, _marker_factory())
    await app.state.ma.startup()
    try:
        async with await ed047._client_for(app) as client:
            session_id = await ed047._open_session(client)
            use = await ed047._wait_parked(client, session_id)
            await ed047._resolve(client, session_id, use["id"], "allow")
            snap = await ed047._snapshot(client, app, session_id)

            events = snap["events"]
            created = [
                r for r in events if r["type"] == "session.task_created"
            ]
            completed = [
                r for r in events if r["type"] == "session.task_completed"
            ]
            assert len(created) == 1 and len(completed) == 1
            task_id = created[0]["task_id"]
            assert created[0]["tool"]["tool_use_id"] == use["id"]
            assert completed[0]["task_id"] == task_id
            assert completed[0]["state"] == "succeeded"
            assert MARKER in completed[0]["result"]["output"]
            assert snap["returncode_by_task"][task_id] == 0

            # Both display surfaces carry the marker for this task:
            # the scripted agent reply and the tool result.
            agent_messages = [
                r for r in events if r["type"] == "agent.message"
            ]
            assert MARKER in json.dumps(agent_messages, ensure_ascii=False)
            # The immediate (running) tool_result for this call carries
            # the task id line; the marker output itself is proven on
            # the completed event above.
            assert f"task_id={task_id}" in ed047._result_text_for_use(
                events, use["id"]
            )

            # Traceability fields on the rows the adapters consume.
            for row in events:
                assert row.get("seq") is not None, row["type"]
                assert row.get("created_at"), row["type"]
            tool_use_row = next(
                r for r in events if r["type"] == "agent.tool_use"
            )
            assert tool_use_row.get("name") == "bash_exec"

            actor = app.state.ma.service._actors[("dev", session_id)]
            proc = actor.executor.tasks._procs[task_id]
            log_path = proc.workdir / proc.relative_log
            assert log_path.is_file()
            log_text = log_path.read_text(encoding="utf-8")
            assert log_text.strip()
            assert MARKER in log_text
            assert log_path.name == f"{task_id}.log"
    finally:
        await app.state.ma.shutdown()

    _emit(
        request,
        {
            "session_id": session_id,
            "surface": "session_traceability",
            "task_id": task_id,
            "marker_in_events": True,
            "log_exists": True,
        },
    )
    _emit(
        request,
        {
            "surface": "session_redaction",
            "blocked_reason": "no_non_credential_seam",
        },
    )


async def test_sandbox_audit_entry_traceable_without_plaintext(tmp_path, request):
    code = f"print('{MARKER}')\nprint('ed049-audit-ok')"
    trail = SandboxAuditTrail(log_dir=str(tmp_path / "audit"))
    async with Sandbox.create(
        type=SandboxType.CODE_INTERPRETER, backend="subprocess", audit_trail=trail
    ) as sandbox:
        result = await sandbox.execute(code)
        assert result.success is True
        # The marker truly appears in the business output first;
        # only then does its absence from the audit file count.
        assert MARKER in result.stdout
        sandbox_id = sandbox.sandbox_id

    files = sorted((tmp_path / "audit").glob("*.jsonl"))
    assert files, "audit log file must exist"
    parsed = [
        json.loads(line)
        for f in files
        for line in f.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert parsed, "audit JSONL must be non-empty"
    expected_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()[:16]
    matched = [
        e
        for e in parsed
        if e.get("sandbox_id") == sandbox_id
        and e.get("operation") == "execute"
        and e.get("code_hash") == expected_hash
    ]
    assert matched, "this operation's audit entry must be present"
    for entry in matched:
        assert entry["timestamp"] > 0 and entry["exit_code"] == 0
    queried = [
        e
        for e in trail.query(sandbox_id=sandbox_id, operation="execute")
        if e.code_hash == expected_hash
    ]
    assert [
        (e.timestamp, e.operation, e.exit_code, e.code_hash) for e in queried
    ] == [
        (e["timestamp"], e["operation"], e["exit_code"], e["code_hash"])
        for e in matched
    ]
    raw = "".join(f.read_text(encoding="utf-8") for f in files)
    assert MARKER not in raw
    assert code.splitlines()[0] not in raw
    _emit(
        request,
        {
            "sandbox_id": sandbox_id,
            "surface": "sandbox_audit",
            "literal_leaked": False,
            "entry_count": len(matched),
        },
    )
