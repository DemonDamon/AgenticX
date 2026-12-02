#!/usr/bin/env python3
"""Three-phase call ledger: unknown, applied, and legacy replay.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from agenticx.reliability.call_identity import canonical_call_key
from agenticx.reliability.call_ledger import CallLedger, Verdict
from agenticx.reliability.recovery_caps import execution_id_for
from agenticx.runtime import effect_guard
from agenticx.runtime.effect_guard import ORPHAN_TEXT, EffectGuard


def _line(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"


def test_legacy_fixture_loads_identically(tmp_path: Path) -> None:
    key = canonical_call_key("echo", {"text": "hi"})
    rows = [
        {
            "v": 1,
            "op": "dispatch",
            "call_id": "ok",
            "canonical_key": key,
            "tool_name": "echo",
            "state": "dispatched",
            "dispatched_at": 1.0,
            "arguments": {"text": "hi"},
        },
        {
            "v": 1,
            "op": "result",
            "call_id": "ok",
            "state": "completed",
            "result_digest": "abc",
            "result_payload": "OK",
        },
        {
            "v": 1,
            "op": "dispatch",
            "call_id": "bad",
            "canonical_key": key,
            "tool_name": "echo",
            "state": "dispatched",
            "dispatched_at": 2.0,
            "arguments": {"text": "hi"},
        },
        {"v": 1, "op": "failure", "call_id": "bad", "state": "failed", "error": "boom"},
        {"v": 1, "op": "reconciled", "call_id": "bad", "note": "consumed"},
    ]
    path = tmp_path / "legacy" / "call_ledger.jsonl"
    path.parent.mkdir()
    raw = "".join(_line(row) for row in rows)
    path.write_text(raw, encoding="utf-8")
    ledger = CallLedger.load("legacy", root=tmp_path)
    ok = ledger.lookup("ok")
    assert ok is not None
    assert ok.state == "completed"
    assert ok.result_payload == "OK"
    assert ok.applied is False
    assert ok.execution_id is None
    replay = ledger.reconcile("ok", "echo", {"text": "hi"})
    assert replay.verdict == Verdict.REPLAY_SKIP
    assert replay.replay_result == "OK"
    bad = ledger.lookup("bad")
    assert bad is not None and bad.state == "failed" and bad.reconciled is True
    assert ledger.reconcile("bad", "echo", {"text": "hi"}).verdict == Verdict.FRESH
    assert path.read_text(encoding="utf-8") == raw


def test_unknown_op_name_is_ignored_and_replay_does_not_raise(tmp_path: Path) -> None:
    ledger = CallLedger("future", root=tmp_path)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    ledger.close()
    path = tmp_path / "future" / "call_ledger.jsonl"
    with path.open("a", encoding="utf-8") as handle:
        handle.write(_line({"v": 1, "op": "future_op", "call_id": "c1", "extra": 1}))
    loaded = CallLedger.load("future", root=tmp_path)
    assert loaded.lookup("c1").state == "dispatched"
    assert loaded.lookup("c1").applied is False
    assert loaded._apply_line({"op": "future_op", "call_id": "c1"}) is False


def test_new_ops_roundtrip_and_do_not_bump_schema(tmp_path: Path) -> None:
    ledger = CallLedger("round", root=tmp_path)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    ledger.record_result("c1", "OK")
    assert ledger.mark_applied("c1", 4) is True
    ledger.close()
    loaded = CallLedger.load("round", root=tmp_path)
    rec = loaded.lookup("c1")
    assert rec.applied is True and rec.applied_round == 4
    verdict = loaded.reconcile("c1", "echo", {"text": "hi"})
    assert verdict.verdict == Verdict.AMBIGUOUS and verdict.replay_result is None
    assert loaded.may_apply("c1") is False
    for line in (tmp_path / "round" / "call_ledger.jsonl").read_text().splitlines():
        assert json.loads(line)["v"] == 1


def test_unknown_reconcile_is_ambiguous_until_result(tmp_path: Path) -> None:
    ledger = CallLedger("unk", root=tmp_path)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    before = (tmp_path / "unk" / "call_ledger.jsonl").read_text().count("\n")
    assert ledger.record_unknown("c1", "not_queryable") is True
    assert ledger.lookup("c1").state == "unknown"
    assert "c1" not in ledger.pending_call_ids()
    assert ledger.reconcile("c1", "echo", {"text": "hi"}).verdict == Verdict.AMBIGUOUS
    assert ledger.record_unknown("c1", "again") is False
    after = (tmp_path / "unk" / "call_ledger.jsonl").read_text().count("\n")
    assert after == before + 1
    ledger.record_result("c1", "later")
    rec = ledger.lookup("c1")
    assert rec.state == "completed" and rec.unknown_reason is None and rec.applied is False
    assert ledger.reconcile("c1", "echo", {"text": "hi"}).verdict == Verdict.REPLAY_SKIP


def test_unknown_does_not_downgrade_completed(tmp_path: Path) -> None:
    ledger = CallLedger("keep", root=tmp_path)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    ledger.record_result("c1", "OK")
    ledger.close()
    path = tmp_path / "keep" / "call_ledger.jsonl"
    with path.open("a", encoding="utf-8") as handle:
        handle.write(_line({"v": 1, "op": "unknown", "call_id": "c1", "reason": "late"}))
    loaded = CallLedger.load("keep", root=tmp_path)
    assert loaded.lookup("c1").state == "completed"
    assert loaded.lookup("c1").result_payload == "OK"


def test_record_unknown_rejects_empty_reason(tmp_path: Path) -> None:
    ledger = CallLedger("empty", root=tmp_path)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    with pytest.raises(ValueError):
        ledger.record_unknown("c1", "  ")


def test_mark_applied_is_idempotent_and_blocks_replay_skip(tmp_path: Path) -> None:
    ledger = CallLedger("apply", root=tmp_path)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    ledger.record_result("c1", "OK")
    assert ledger.may_apply("c1") is True
    assert ledger.reconcile("c1", "echo", {"text": "hi"}).verdict == Verdict.REPLAY_SKIP
    assert ledger.mark_applied("c1", 2) is True
    assert ledger.mark_applied("c1", 9) is False
    ledger.close()
    loaded = CallLedger.load("apply", root=tmp_path)
    assert loaded.lookup("c1").applied_round == 2
    assert loaded.may_apply("c1") is False
    verdict = loaded.reconcile("c1", "echo", {"text": "hi"})
    assert verdict.verdict == Verdict.AMBIGUOUS and verdict.replay_result is None
    ledger.record_dispatch("c2", "echo", {"text": "hi"})
    assert ledger.mark_applied("c2", True) is False
    assert ledger.lookup("c2").state == "dispatched"


def test_failed_stays_fresh_even_if_applied(tmp_path: Path) -> None:
    ledger = CallLedger("fail", root=tmp_path)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    ledger.record_failure("c1", "boom")
    assert ledger.mark_applied("c1", 1) is True
    assert ledger.reconcile("c1", "echo", {"text": "hi"}).verdict == Verdict.FRESH
    assert ledger.may_apply("c1") is False


def test_oversized_completed_stays_ambiguous(tmp_path: Path) -> None:
    ledger = CallLedger("big", root=tmp_path, max_inline_result_bytes=8)
    ledger.record_dispatch("c1", "echo", {"text": "hi"})
    ledger.record_result("c1", "x" * 100)
    verdict = ledger.reconcile("c1", "echo", {"text": "hi"})
    assert verdict.verdict == Verdict.AMBIGUOUS
    assert ledger.lookup("c1").result_payload is None


def test_unknown_prior_uses_same_orphan_text(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    guard = EffectGuard("orphan", root=str(tmp_path))
    decision = guard.before_dispatch(
        tool_call_id="call_0",
        tool_name="bash_exec",
        arguments={"command": "git push origin main"},
        execution_id=execution_id_for("orphan", "t1", "call_0"),
    )
    assert decision.ledger_call_id
    guard._ledger.record_unknown(decision.ledger_call_id, "not_queryable")
    monkeypatch.setattr(effect_guard, "PROCESS_START_TS", __import__("time").time() + 1)
    again = EffectGuard("orphan", root=str(tmp_path))
    blocked = again.before_dispatch(
        tool_call_id="call_0",
        tool_name="bash_exec",
        arguments={"command": "git push origin main"},
    )
    assert blocked.action == "prefilled"
    assert blocked.text == ORPHAN_TEXT
    fresh = again.before_dispatch(
        tool_call_id="call_0",
        tool_name="bash_exec",
        arguments={"command": "git push origin main"},
    )
    assert fresh.action == "dispatch"
    assert fresh.ledger_call_id
    stored = again._ledger.lookup(decision.ledger_call_id)
    assert stored.execution_id == execution_id_for("orphan", "t1", "call_0")
    assert stored.call_id.startswith("call_0:")
    assert stored.call_id != stored.execution_id
