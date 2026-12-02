#!/usr/bin/env python3
"""Applied marks follow a successful context persist.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

from agenticx.reliability.call_ledger import CallLedger
from agenticx.runtime.agent_runtime import AgentRuntime
from agenticx.runtime.effect_guard import EffectGuard


def test_commit_applied_requires_successful_persist(tmp_path: Path) -> None:
    guard = EffectGuard("sess", root=str(tmp_path))
    decision = guard.before_dispatch(
        tool_call_id="call_1",
        tool_name="bash_exec",
        arguments={"command": "git push origin main"},
    )
    guard.after_result(decision.ledger_call_id, "ok", is_error=False)
    calls = {"n": 0}

    def good() -> bool:
        calls["n"] += 1
        return True

    runtime = AgentRuntime(object(), object(), mid_turn_persist=good)
    runtime.__dict__.setdefault("_effect_guards", {})[guard.session_id] = guard
    session = type("S", (), {"session_id": "sess"})()
    assert runtime._commit_applied_after_persist(session, decision.ledger_call_id, 3) is True
    assert calls["n"] == 1
    loaded = CallLedger.load("sess", root=tmp_path)
    assert loaded.lookup(decision.ledger_call_id).applied is True
    assert loaded.lookup(decision.ledger_call_id).applied_round == 3
    assert runtime._commit_applied_after_persist(session, decision.ledger_call_id, 3) is False

    def boom() -> bool:
        raise OSError("disk")

    other = EffectGuard("sess2", root=str(tmp_path))
    other_decision = other.before_dispatch(
        tool_call_id="call_2",
        tool_name="bash_exec",
        arguments={"command": "git push origin main"},
    )
    other.after_result(other_decision.ledger_call_id, "ok", is_error=False)
    failing = AgentRuntime(object(), object(), mid_turn_persist=boom)
    failing.__dict__.setdefault("_effect_guards", {})[other.session_id] = other
    other_session = type("S", (), {"session_id": "sess2"})()
    assert failing._commit_applied_after_persist(other_session, other_decision.ledger_call_id, 1) is False
    assert CallLedger.load("sess2", root=tmp_path).lookup(other_decision.ledger_call_id).applied is False

    def false_persist() -> bool:
        return False

    third = EffectGuard("sess3", root=str(tmp_path))
    third_decision = third.before_dispatch(
        tool_call_id="call_3",
        tool_name="bash_exec",
        arguments={"command": "git push origin main"},
    )
    third.after_result(third_decision.ledger_call_id, "ok", is_error=False)
    skipped = AgentRuntime(object(), object(), mid_turn_persist=false_persist)
    skipped.__dict__.setdefault("_effect_guards", {})[third.session_id] = third
    third_session = type("S", (), {"session_id": "sess3"})()
    assert skipped._commit_applied_after_persist(third_session, third_decision.ledger_call_id, 1) is False


def test_run_turn_call_site_is_after_context_append() -> None:
    text = Path("agenticx/runtime/agent_runtime.py").read_text(encoding="utf-8")
    marker = "DT-05: applied only after this tool message is in context and persist succeeds."
    index = text.index(marker)
    window = text[index - 2500 : index]
    assert "messages.append" in window
    assert "session.agent_messages.append" in window
    assert "session.chat_history.append" in window
    after = text[index : index + 400]
    assert "if _effect_ledger_id:" in after
    assert "_commit_applied_after_persist(" in after
    assert "_maybe_mid_turn_persist()" in after
    assert text.count("_commit_applied_after_persist(") == 2
