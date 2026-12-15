#!/usr/bin/env python3
"""ED-010 offline synthesis: LLM retry classification & budgets.

Covers only the exact gaps left by tests/test_llm_retry.py: the
async variant, per-category budget independence across a mixed
error sequence, exhaustion identity/backoff accounting, env budget
parsing, and the round-level call point (the retry layer wraps
llm.invoke only -- tool dispatch must happen exactly once and its
result must survive into the retried request).

All sleeps are counting doubles; no network, real provider, real
config or service is touched. HOME / AGX_HOME are redirected per
test via monkeypatch; the outer command provides throwaway roots.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any, Dict, List

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.cli.agent_tools import dispatch_tool_async as _real_dispatch
from agenticx.runtime import AgentRuntime, ConfirmGate
from agenticx.runtime.llm_retry import LLMRetryPolicy


def _status_error(code: int, message: str = "upstream failed") -> RuntimeError:
    error = RuntimeError(message)
    error.status_code = code  # type: ignore[attr-defined]
    return error


def _no_sleep(monkeypatch) -> List[float]:
    sleeps: List[float] = []
    monkeypatch.setattr(
        "agenticx.runtime.llm_retry.time.sleep", lambda s: sleeps.append(s)
    )
    return sleeps


def test_async_variant_budget_parity(monkeypatch):
    monkeypatch.setenv("AGX_LLM_RETRY_RATE_LIMIT", "2")
    sleeps: List[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr("agenticx.runtime.llm_retry.asyncio.sleep", fake_sleep)
    policy = LLMRetryPolicy(base_delay=0)
    attempts = 0

    async def limited():
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            raise _status_error(429, "HTTP 429")
        return "ok"

    result = asyncio.run(policy.call_with_retry(limited))
    assert result == "ok"
    assert attempts == 3
    assert len(sleeps) == 2


def test_mixed_category_budgets_are_independent(monkeypatch):
    monkeypatch.setenv("AGX_LLM_RETRY_RATE_LIMIT", "2")
    monkeypatch.setenv("AGX_LLM_RETRY_SERVER_ERROR", "2")
    _no_sleep(monkeypatch)
    policy = LLMRetryPolicy(base_delay=0)

    sequence = [_status_error(429), _status_error(429), _status_error(503)]
    calls = 0

    def mixed():
        nonlocal calls
        calls += 1
        if sequence:
            raise sequence.pop(0)
        return "ok"

    # 429 budget (2 retries) does not consume the 503 budget: the
    # third failure switches category and must still be retried.
    assert policy.call_sync_with_retry(mixed) == "ok"
    assert calls == 4

    # Exhausting one category in its own call does not poison the
    # next call on the same policy object (counters are per-call).
    monkeypatch.setenv("AGX_LLM_RETRY_SERVER_ERROR", "1")
    exhausted_policy = LLMRetryPolicy(base_delay=0)
    server_calls = 0

    def always_503():
        nonlocal server_calls
        server_calls += 1
        raise _status_error(503)

    with pytest.raises(RuntimeError):
        exhausted_policy.call_sync_with_retry(always_503)
    assert server_calls == 2

    rate_calls = 0

    def one_429_then_ok():
        nonlocal rate_calls
        rate_calls += 1
        if rate_calls == 1:
            raise _status_error(429)
        return "ok"

    assert exhausted_policy.call_sync_with_retry(one_429_then_ok) == "ok"
    assert rate_calls == 2


def test_exhaustion_reraises_original_and_sleeps_only_between_attempts(
    monkeypatch,
):
    monkeypatch.setenv("AGX_LLM_RETRY_SERVER_ERROR", "1")
    sleeps = _no_sleep(monkeypatch)
    events: List[Dict[str, Any]] = []
    policy = LLMRetryPolicy(base_delay=0, on_retry=events.append)
    original = _status_error(503, "HTTP 503")
    attempts = 0

    def always_fail():
        nonlocal attempts
        attempts += 1
        raise original

    with pytest.raises(RuntimeError) as excinfo:
        policy.call_sync_with_retry(always_fail)
    assert excinfo.value is original
    assert attempts == 2
    assert len(sleeps) == 1
    assert len(events) == 1
    assert events[0]["attempt"] == 1
    assert events[0]["category"] == "server_error"
    assert events[0]["max_retries"] == 1


def test_env_budget_parsing_fallback_and_clamp(monkeypatch):
    sleeps = _no_sleep(monkeypatch)
    monkeypatch.setenv("AGX_LLM_RETRY_RATE_LIMIT", "not-a-number")
    policy = LLMRetryPolicy(base_delay=0)
    attempts = 0

    def fail_thrice_then_ok():
        nonlocal attempts
        attempts += 1
        if attempts < 4:
            raise _status_error(429)
        return "ok"

    # Invalid value falls back to the default rate-limit budget of 3.
    assert policy.call_sync_with_retry(fail_thrice_then_ok) == "ok"
    assert attempts == 4
    assert len(sleeps) == 3

    monkeypatch.setenv("AGX_LLM_RETRY_RATE_LIMIT", "-5")
    clamped = LLMRetryPolicy(base_delay=0)
    clamped_calls = 0
    original = _status_error(429)

    def always_429():
        nonlocal clamped_calls
        clamped_calls += 1
        raise original

    with pytest.raises(RuntimeError) as excinfo:
        clamped.call_sync_with_retry(always_429)
    assert excinfo.value is original
    assert clamped_calls == 1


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


def _tool_result_texts(messages: Any) -> List[str]:
    texts: List[str] = []
    for message in messages or []:
        if isinstance(message, dict) and message.get("role") == "tool":
            assert message.get("tool_call_id") == "call-write-1"
            texts.append(str(message.get("content") or ""))
    return texts


class _ToolThen503ThenTextLLM:
    """Call 1: file_write. Call 2: structured 503. Call 3: final text."""

    def __init__(self) -> None:
        self.invoke_calls = 0
        self.seen_tool_texts: List[List[str]] = []

    def invoke(self, messages: Any = None, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        self.seen_tool_texts.append(_tool_result_texts(messages))
        if self.invoke_calls == 1:
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-write-1",
                        "file_write",
                        {
                            "path": "outputs/report.md",
                            "content": "ED010-REPORT\n",
                        },
                    )
                ]
            )
        if self.invoke_calls == 2:
            raise _status_error(503, "HTTP 503")
        return _FakeResponse(content="done")


def _round_session(workspace: Path) -> StudioSession:
    session = StudioSession()
    session.session_id = "ed010-session-1"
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


def test_llm_retry_never_redispatches_tools(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setenv("AGX_LLM_RETRY_SERVER_ERROR", "2")
    _no_sleep(monkeypatch)
    workspace = tmp_path / "project"
    workspace.mkdir()

    # Passthrough dispatch spy: counts ACTUAL dispatches while the
    # real tool still performs the write.
    dispatch_log: list[tuple[str, str]] = []

    async def _spy_dispatch(name: str, *args: Any, **kwargs: Any):
        result = await _real_dispatch(name, *args, **kwargs)
        dispatch_log.append((name, str(result)))
        return result

    monkeypatch.setattr(
        "agenticx.runtime.agent_runtime.dispatch_tool_async", _spy_dispatch
    )

    llm = _ToolThen503ThenTextLLM()
    runtime = AgentRuntime(llm, _ApproveGate(), max_tool_rounds=6)
    session = _round_session(workspace)
    events = _collect(runtime, session, "write the report")

    assert llm.invoke_calls == 3
    # Both post-write requests (the 503 attempt and its retry) each
    # saw exactly one identical, non-empty tool result.
    assert len(llm.seen_tool_texts) == 3
    assert llm.seen_tool_texts[0] == []
    assert len(llm.seen_tool_texts[1]) == 1
    assert len(llm.seen_tool_texts[2]) == 1
    assert llm.seen_tool_texts[1][0].strip()
    assert llm.seen_tool_texts[1] == llm.seen_tool_texts[2]
    assert "OK: wrote" in llm.seen_tool_texts[1][0]
    # Actual dispatch count (beyond event counting): exactly one
    # successful file_write reached the real dispatcher.
    successful_writes = [
        result
        for name, result in dispatch_log
        if name == "file_write" and "OK: wrote" in result
    ]
    assert len(successful_writes) == 1
    # Final done, and no error terminal anywhere in the turn.
    finals = [e for e in events if e["type"] == "final"]
    assert len(finals) == 1
    assert (finals[0].get("data") or {}).get("text") == "done"
    assert not [
        e
        for e in events
        if e["type"] == "error" or (e.get("data") or {}).get("is_error")
    ]
    # Dispatch counted by call id: exactly one file_write dispatch.
    write_calls = [
        e
        for e in events
        if e["type"] == "tool_call"
        and (e.get("data") or {}).get("tool_call_id") == "call-write-1"
    ]
    write_results = [
        e
        for e in events
        if e["type"] == "tool_result"
        and (e.get("data") or {}).get("tool_call_id") == "call-write-1"
        and not (e.get("data") or {}).get("is_error")
    ]
    assert len(write_calls) == 1
    assert len(write_results) == 1
    report = workspace / "outputs" / "report.md"
    assert report.is_file()
    assert report.read_text(encoding="utf-8") == "ED010-REPORT\n"


class _Always401LLM:
    def __init__(self) -> None:
        self.invoke_calls = 0

    def invoke(self, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        raise _status_error(401, "HTTP 401")


def test_nonretryable_llm_error_dispatches_no_tool(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    _no_sleep(monkeypatch)
    workspace = tmp_path / "project"
    workspace.mkdir()

    # Passthrough dispatch spy: any real dispatch would be counted.
    dispatch_log: list[str] = []

    async def _spy_dispatch(name: str, *args: Any, **kwargs: Any):
        dispatch_log.append(name)
        return await _real_dispatch(name, *args, **kwargs)

    monkeypatch.setattr(
        "agenticx.runtime.agent_runtime.dispatch_tool_async", _spy_dispatch
    )

    llm = _Always401LLM()
    runtime = AgentRuntime(llm, _ApproveGate(), max_tool_rounds=4)
    session = _round_session(workspace)
    events = _collect(runtime, session, "write the report")

    assert llm.invoke_calls == 1
    assert not (workspace / "outputs" / "report.md").exists()
    assert dispatch_log == []
    # Precisely the auth failure terminal: one auth error event, no
    # success final, and zero tool activity of any kind.
    errors = [e for e in events if e["type"] == "error"]
    assert len(errors) == 1
    error_data = errors[0].get("data") or {}
    assert error_data.get("detector") == "auth"
    assert error_data.get("retryable") is False
    assert "鉴权失败" in str(error_data.get("text") or "")
    assert not [e for e in events if e["type"] == "final"]
    assert not [
        e for e in events if e["type"] in ("tool_call", "tool_result", "tool_error")
    ]
