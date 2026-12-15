#!/usr/bin/env python3
"""ED-009 offline goal-autonomy plumbing tests.

These tests drive the real AgentRuntime tool dispatch with scripted
fake models. They prove plumbing only: a goal-shaped user message
can produce a durable plan artifact in the DEFAULT session (no
manual plan mode), a first-path read failure can be recovered by
switching to an alternative source located through the returned
tool results, and completion is judged from artifacts on disk --
never from the model's final claim. The fake model's decisions are
scripted, so no autonomy (self-directed planning) claim is made;
that evidence belongs to the authorized site procedure.

Isolation: this module performs no environment writes at import
time. Isolation comes from the outer test command's throwaway
HOME / AGX_HOME plus each test's monkeypatch into tmp_path before
any manager or runtime state is built; no real user config is read.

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
from agenticx.runtime import plan_artifacts


class _ApproveGate(ConfirmGate):
    async def request_confirm(
        self, question: str, context: Dict[str, Any] | None = None
    ) -> bool:
        return True


class _FakeResponse:
    def __init__(
        self,
        content: str = "",
        tool_calls: list | None = None,
    ) -> None:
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
    session.session_id = "ed009-session-1"
    session.workspace_dir = str(workspace)
    session.active_taskspace_id = "default"
    session.taskspaces = [
        {
            "id": "default",
            "label": "default",
            "path": str(workspace),
            "mount_mode": "link",
        }
    ]
    return session


def _collect(runtime: AgentRuntime, session: StudioSession, text: str):
    async def _run() -> List[Dict[str, Any]]:
        events: List[Dict[str, Any]] = []
        async for event in runtime.run_turn(text, session):
            events.append({"type": event.type, "data": event.data})
        return events

    return asyncio.run(_run())


def _last_tool_call(messages: Any) -> tuple[str, str, Dict[str, Any]]:
    for message in reversed(list(messages or [])):
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        calls = message.get("tool_calls") or []
        if not calls:
            continue
        call = calls[-1] if isinstance(calls[-1], dict) else {}
        fn = call.get("function") if isinstance(call.get("function"), dict) else {}
        raw_args = fn.get("arguments") or {}
        if isinstance(raw_args, str):
            try:
                parsed_args = json.loads(raw_args)
            except Exception:
                parsed_args = {}
        elif isinstance(raw_args, dict):
            parsed_args = raw_args
        else:
            parsed_args = {}
        return (
            str(call.get("id") or ""),
            str(fn.get("name") or ""),
            parsed_args if isinstance(parsed_args, dict) else {},
        )
    return "", "", {}


def _tool_results(messages: Any) -> List[str]:
    results: List[str] = []
    for message in messages or []:
        if isinstance(message, dict) and message.get("role") == "tool":
            results.append(str(message.get("content") or ""))
    return results


def _parse_plan_payload(text: str) -> Dict[str, Any] | None:
    try:
        payload = json.loads(text)
    except Exception:
        return None
    if isinstance(payload, dict) and payload.get("type") == "plan_artifact":
        return payload
    return None


_PLAN_ARGS: Dict[str, Any] = {
    "name": "Ed009 Goal Report",
    "overview": "Produce the report from the current valid input.",
    "todos": [
        {"id": "locate-input", "content": "Locate the current valid input"},
        {"id": "write-report", "content": "Write outputs/report.md"},
    ],
    "body_markdown": "# Plan\n\nLocate input, then write the report.\n",
}


class _PlanOnlyFakeLLM:
    """Creates the plan (retrying once after the runtime's lazy
    tool-schema load notice), then ends the turn."""

    def __init__(self) -> None:
        self.invoke_calls = 0
        self._emitted_plan = False
        self._retried_schema = False

    def invoke(self, messages: Any = None, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        results = _tool_results(messages)
        if (
            results
            and "schema was not loaded" in results[-1]
            and not self._retried_schema
        ):
            self._retried_schema = True
            return _FakeResponse(
                tool_calls=[
                    _tool_call("call-plan-retry", "plan_create", dict(_PLAN_ARGS))
                ]
            )
        if not results and not self._emitted_plan:
            self._emitted_plan = True
            return _FakeResponse(
                tool_calls=[
                    _tool_call("call-plan", "plan_create", dict(_PLAN_ARGS))
                ]
            )
        return _FakeResponse(content="plan ready")


class _DynamicBranchFakeLLM:
    """Branches on REAL tool results; report content is assembled
    from the actual alternative-source read return, never prefilled.
    """

    def __init__(self, *, skip_write: bool = False) -> None:
        self.invoke_calls = 0
        self.skip_write = skip_write
        self.plan_id: str | None = None
        self.plan_path: str | None = None
        self._schema_retried: set[str] = set()
        self._emitted_write = False

    def _remember_plan(self, results: List[str]) -> Dict[str, Any] | None:
        latest = None
        for text in results:
            payload = _parse_plan_payload(text)
            if payload is not None:
                latest = payload
                if payload.get("plan_id"):
                    self.plan_id = str(payload["plan_id"])
                if payload.get("path"):
                    self.plan_path = str(payload["path"])
        return latest

    def invoke(self, messages: Any = None, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        results = _tool_results(messages)
        latest_plan = self._remember_plan(results)
        last = results[-1] if results else ""

        # Lazy tool-schema gate: re-emit the exact previous call once.
        if "schema was not loaded" in last:
            prev_id, prev_name, prev_args = _last_tool_call(messages)
            if prev_id and prev_id not in self._schema_retried:
                self._schema_retried.add(prev_id)
                return _FakeResponse(
                    tool_calls=[
                        _tool_call(f"{prev_id}-retry", prev_name, prev_args)
                    ]
                )

        if not results:
            return _FakeResponse(
                tool_calls=[
                    _tool_call("call-plan", "plan_create", dict(_PLAN_ARGS))
                ]
            )
        # Branch on the artifact STATUS carried by real tool returns
        # (payload action names vary: created/updated), then on the
        # actual last tool result. Plan strictly precedes any read.
        status = str(latest_plan.get("status") or "") if latest_plan else ""
        todos = (
            latest_plan.get("todos")
            if latest_plan is not None and isinstance(latest_plan.get("todos"), list)
            else []
        )
        pending = [
            str(t.get("id"))
            for t in todos
            if isinstance(t, dict) and t.get("status") != "completed"
        ]
        if status == "ready":
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-start",
                        "plan_update",
                        {
                            "plan_id": self.plan_id,
                            "plan_path": self.plan_path,
                            "action": "start",
                        },
                    )
                ]
            )
        if status == "completed":
            return _FakeResponse(content="report complete")
        if "ERROR: file not found" in last:
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-current",
                        "file_read",
                        {"path": "inputs/current-report.txt"},
                    )
                ]
            )
        extracted: List[str] = []
        for raw_line in last.splitlines():
            stripped = re.sub(r"^\s*\d+\s*[|:]\s?", "", raw_line).rstrip()
            if stripped.strip():
                extracted.append(stripped)
        if extracted and "ED009-MARKER-" in last and not self._emitted_write:
            if self.skip_write:
                return _FakeResponse(content="all done (no write)")
            self._emitted_write = True
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-write",
                        "file_write",
                        {
                            "path": "outputs/report.md",
                            "content": "\n".join(extracted) + "\n",
                        },
                    )
                ]
            )
        if status == "building" and self._emitted_write and "ERROR" not in last:
            if pending:
                return _FakeResponse(
                    tool_calls=[
                        _tool_call(
                            f"call-todo-{pending[0]}",
                            "plan_update",
                            {
                                "plan_id": self.plan_id,
                                "plan_path": self.plan_path,
                                "action": "set_todo",
                                "todo_id": pending[0],
                                "todo_status": "completed",
                            },
                        )
                    ]
                )
            return _FakeResponse(content="report complete")
        if "legacy-report" in last and "ERROR: file not found" not in last:
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-legacy",
                        "file_read",
                        {"path": "inputs/legacy-report.txt"},
                    )
                ]
            )
        if status == "building":
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-index",
                        "file_read",
                        {"path": "inputs/index.txt"},
                    )
                ]
            )
        return _FakeResponse(content="unexpected state")


def _paired_results(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Correlate tool_result events to their tool_call by call id.

    A lazy-schema rejection is itself a tool_result for plan_create,
    so name-only string searches cannot prove creation succeeded;
    pairing by id plus is_error/result payloads can.
    """
    calls: Dict[str, tuple] = {}
    pairs: List[Dict[str, Any]] = []
    for index, event in enumerate(events):
        data = event.get("data") or {}
        if event["type"] == "tool_call":
            call_id = str(data.get("tool_call_id") or data.get("id") or "")
            calls[call_id] = (
                index,
                str(data.get("name") or ""),
                data.get("arguments") or {},
            )
        elif event["type"] == "tool_result":
            call_id = str(data.get("tool_call_id") or "")
            call_index, name, arguments = calls.get(
                call_id, (None, str(data.get("name") or ""), {})
            )
            pairs.append(
                {
                    "name": name,
                    "call_index": call_index,
                    "result_index": index,
                    "arguments": arguments,
                    "result": str(data.get("result") or ""),
                    "is_error": bool(data.get("is_error")),
                }
            )
    return pairs


def _find_result(pairs: List[Dict[str, Any]], name: str, predicate) -> Dict[str, Any]:
    for pair in pairs:
        if pair["name"] == name and predicate(pair):
            return pair
    raise AssertionError(f"no paired {name} result matching predicate: {pairs!r}")


def test_goal_creates_plan_artifact_without_plan_mode(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    workspace = tmp_path / "project"
    workspace.mkdir()
    session = _session(workspace)
    assert not getattr(session, "plan_mode", False)

    llm = _PlanOnlyFakeLLM()
    runtime = AgentRuntime(llm, _ApproveGate(), max_tool_rounds=4)
    events = _collect(runtime, session, "goal: persist a plan for the report")

    plan_files = sorted((workspace / ".agenticx" / "plans").glob("*.plan.md"))
    assert len(plan_files) == 1
    artifact = plan_artifacts.read_plan_artifact(str(plan_files[0]))
    assert artifact.status == "ready"
    assert [t.status for t in artifact.todos] == ["pending", "pending"]
    assert "report" in (artifact.body_markdown + artifact.overview).lower()
    all_files = {
        p.relative_to(workspace).as_posix()
        for p in workspace.rglob("*")
        if p.is_file()
    }
    assert all_files == {plan_files[0].relative_to(workspace).as_posix()}
    assert any(e["type"] == "final" for e in events)


def _seed_business_inputs(workspace: Path) -> str:
    marker = f"ED009-MARKER-{uuid.uuid4().hex[:12]}"
    (workspace / "inputs").mkdir(parents=True)
    (workspace / "inputs" / "index.txt").write_text(
        "legacy-report.txt\n", encoding="utf-8"
    )
    (workspace / "inputs" / "current-report.txt").write_text(
        f"current line one\n{marker}\n", encoding="utf-8"
    )
    return marker


def test_first_path_failure_then_strategy_switch_produces_artifact(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    workspace = tmp_path / "project"
    workspace.mkdir()
    marker = _seed_business_inputs(workspace)
    session = _session(workspace)
    assert not getattr(session, "plan_mode", False)

    llm = _DynamicBranchFakeLLM()
    runtime = AgentRuntime(llm, _ApproveGate(), max_tool_rounds=16)
    events = _collect(
        runtime, session, "goal: produce outputs/report.md from current input"
    )

    # Correlate by tool_call_id: a lazy-schema rejection names
    # plan_create too, so only successful paired results count.
    pairs = _paired_results(events)

    def _args_path(pair: Dict[str, Any]) -> str:
        args = pair.get("arguments") or {}
        return str(args.get("path") or "") if isinstance(args, dict) else ""

    plan_pair = _find_result(
        pairs,
        "plan_create",
        lambda p: not p["is_error"]
        and (_parse_plan_payload(p["result"]) or {}).get("status") == "ready",
    )
    start_pair = _find_result(
        pairs,
        "plan_update",
        lambda p: not p["is_error"]
        and (_parse_plan_payload(p["result"]) or {}).get("status") == "building",
    )
    index_pair = _find_result(
        pairs,
        "file_read",
        lambda p: _args_path(p).endswith("inputs/index.txt")
        and not p["is_error"]
        and "legacy-report" in p["result"],
    )
    # NOTE: string-error tool results (ERROR: ...) are returned with
    # is_error=False by the runtime; the error TEXT is the failure
    # signal here, unlike the schema-gate rejection which sets it.
    legacy_pair = _find_result(
        pairs,
        "file_read",
        lambda p: _args_path(p).endswith("inputs/legacy-report.txt")
        and "ERROR: file not found" in p["result"],
    )
    current_pair = _find_result(
        pairs,
        "file_read",
        lambda p: _args_path(p).endswith("inputs/current-report.txt")
        and not p["is_error"]
        and marker in p["result"],
    )
    write_pair = _find_result(
        pairs,
        "file_write",
        lambda p: _args_path(p).endswith("outputs/report.md")
        and not p["is_error"],
    )
    # Plan strictly before the first failure; failure strictly
    # before the alternative-source success that feeds the report.
    assert plan_pair["result_index"] < legacy_pair["result_index"]
    assert start_pair["result_index"] < legacy_pair["result_index"]
    assert index_pair["result_index"] < legacy_pair["result_index"]
    assert legacy_pair["result_index"] < current_pair["result_index"]
    assert current_pair["result_index"] < write_pair["result_index"]

    report = workspace / "outputs" / "report.md"
    assert report.is_file()
    report_lines = report.read_text(encoding="utf-8").splitlines()
    input_lines = [
        line
        for line in (
            workspace / "inputs" / "current-report.txt"
        ).read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert input_lines
    for line in input_lines:
        assert line in report_lines

    plan_files = sorted((workspace / ".agenticx" / "plans").glob("*.plan.md"))
    assert len(plan_files) == 1
    artifact = plan_artifacts.read_plan_artifact(str(plan_files[0]))
    assert artifact.status == "completed"
    assert all(t.status == "completed" for t in artifact.todos)


def test_completion_is_judged_by_artifact_not_claim(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    workspace = tmp_path / "project"
    workspace.mkdir()
    _seed_business_inputs(workspace)
    session = _session(workspace)

    llm = _DynamicBranchFakeLLM(skip_write=True)
    runtime = AgentRuntime(llm, _ApproveGate(), max_tool_rounds=16)
    events = _collect(
        runtime, session, "goal: produce outputs/report.md from current input"
    )

    # The fake model claims completion in text...
    finals = [
        str(
            (e.get("data") or {}).get("text")
            or (e.get("data") or {}).get("content")
            or ""
        )
        for e in events
        if e["type"] == "final"
    ]
    assert any("all done" in text for text in finals)
    # ...but the artifact predicate is false: no report, plan not done.
    assert not (workspace / "outputs" / "report.md").exists()
    plan_files = sorted((workspace / ".agenticx" / "plans").glob("*.plan.md"))
    assert len(plan_files) == 1
    artifact = plan_artifacts.read_plan_artifact(str(plan_files[0]))
    assert artifact.status == "building"
    assert any(t.status == "pending" for t in artifact.todos)
