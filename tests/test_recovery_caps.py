#!/usr/bin/env python3
"""Recovery capability bits and resume marking.

Author: Damon Li
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from agenticx.reliability.call_ledger import CallLedger, CallRecord
from agenticx.reliability.recovery_caps import (
    QueryView,
    ToolRecoveryCaps,
    execution_id_for,
    get_tool_recovery_caps,
    install_builtin_recovery_caps,
    recover_dispatched_on_resume,
    register_tool_recovery_caps,
    reset_tool_recovery_caps_for_tests,
    resolve_dispatched_call,
)
from agenticx.runtime.effect_guard import (
    LEDGER_FAIL_TEXT,
    ORPHAN_TEXT,
    REUSED_PREFIX,
)
from agenticx.runtime.interrupted_closers import (
    NOT_STARTED_CONTENT,
    OUTCOME_UNKNOWN_CONTENT,
)


def _record(state: str, **kwargs) -> CallRecord:
    return CallRecord(
        call_id="c1",
        canonical_key="k",
        tool_name="bash_exec",
        state=state,
        dispatched_at=1.0,
        **kwargs,
    )


def test_unregistered_caps_are_all_false() -> None:
    try:
        caps = get_tool_recovery_caps("not_a_real_tool")
        assert caps == ToolRecoveryCaps()
        assert get_tool_recovery_caps("bash_bg_start").lookup_by_id is True
        try:
            register_tool_recovery_caps("", ToolRecoveryCaps())
            raise AssertionError("empty name should fail")
        except ValueError:
            pass
    finally:
        reset_tool_recovery_caps_for_tests()
        install_builtin_recovery_caps()


def test_production_tree_does_not_register_caps() -> None:
    root = Path("agenticx")
    hits = []
    for path in root.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if "register_tool_recovery_caps(" in text:
            hits.append(str(path))
    assert hits == ["agenticx/reliability/recovery_caps.py"]


def test_resolve_decision_table() -> None:
    calls = {"query": 0, "start": 0}

    def query(_record: CallRecord) -> QueryView:
        calls["query"] += 1
        return QueryView(status="not_found")

    def start(_record: CallRecord) -> None:
        calls["start"] += 1

    done = resolve_dispatched_call(
        ToolRecoveryCaps(), _record("completed", result_payload="ok"), query, start
    )
    assert done.kind == "completed" and calls == {"query": 0, "start": 0}
    failed = resolve_dispatched_call(ToolRecoveryCaps(), _record("failed", error="x"), query, start)
    assert failed.kind == "failed"
    unknown = resolve_dispatched_call(ToolRecoveryCaps(), _record("dispatched"), query, start)
    assert unknown.reason == "not_queryable"
    still = resolve_dispatched_call(
        ToolRecoveryCaps(idempotent_start=True), _record("dispatched"), query, start
    )
    assert still.reason == "not_queryable" and calls["start"] == 0
    looked = resolve_dispatched_call(
        ToolRecoveryCaps(lookup_by_id=True), _record("dispatched"), query, start
    )
    assert looked.reason == "not_found" and calls["start"] == 0
    calls["query"] = 0

    def boom(_record: CallRecord) -> QueryView:
        raise OSError("down")

    err = resolve_dispatched_call(
        ToolRecoveryCaps(lookup_by_id=True), _record("dispatched"), boom, start
    )
    assert err.reason.startswith("query_error:OSError")

    def running(_record: CallRecord) -> QueryView:
        return QueryView(status="found", state="running")

    assert (
        resolve_dispatched_call(
            ToolRecoveryCaps(lookup_by_id=True), _record("dispatched"), running, start
        ).kind
        == "running"
    )
    assert calls["start"] == 0


def test_execution_id_is_stable_and_not_the_ledger_id() -> None:
    first = execution_id_for("sess", "turn", "call_0")
    assert first == execution_id_for("sess", "turn", "call_0")
    assert first != execution_id_for("sess", "other", "call_0")
    assert first == "exec_" + hashlib.sha256(b"sess\x00turn\x00call_0").hexdigest()[:32]
    assert len(first) == 37 and first.startswith("exec_")


def test_resume_marks_unqueryable_dispatch_unknown(tmp_path: Path) -> None:
    ledger = CallLedger("sess", root=tmp_path)
    ledger.record_dispatch("call_0:ab12cd34", "bash_exec", {"command": "echo hi"})
    ledger.close()
    written = recover_dispatched_on_resume(
        session_id="sess",
        turn_id="t1",
        pending_tool_calls=[{"id": "call_0", "type": "function"}],
        ledger_root=tmp_path,
    )
    assert written == 1
    loaded = CallLedger.load("sess", root=tmp_path)
    assert loaded.lookup("call_0:ab12cd34").state == "unknown"
    assert loaded.lookup("call_0:ab12cd34").unknown_reason == "not_queryable"
    assert (
        recover_dispatched_on_resume(
            session_id="sess",
            turn_id="t1",
            pending_tool_calls=[{"id": "call_0"}, {"id": "call_9"}],
            ledger_root=tmp_path,
        )
        == 0
    )


def test_resume_without_ledger_file_does_not_create_one(tmp_path: Path) -> None:
    written = recover_dispatched_on_resume(
        session_id="missing",
        turn_id="t",
        pending_tool_calls=[{"id": "call_0"}],
        ledger_root=tmp_path,
    )
    assert written == 0
    assert not (tmp_path / "missing" / "call_ledger.jsonl").exists()


@pytest.mark.parametrize("same_turn", [True, False])
def test_resume_records_confirmed_background_receipt_without_starting_again(
    tmp_path: Path, same_turn: bool,
) -> None:
    ledger = CallLedger("sess", root=tmp_path)
    execution_id = execution_id_for("sess", "turn", "call_0")
    ledger.record_dispatch(
        "call_0", "bash_bg_start", {"command": "echo hi"},
        execution_id=execution_id, tool_call_id="call_0",
    )
    ledger.close()
    queried = []

    def query(record):
        queried.append(record.execution_id)
        return QueryView(status="found", state="completed", result_payload="status=succeeded")

    results: dict[str, str] = {}
    assert recover_dispatched_on_resume(
        session_id="sess", turn_id="turn" if same_turn else "other", pending_tool_calls=[{"id": "call_0"}],
        ledger_root=tmp_path, query_fn=query, confirmed_results=results,
    ) == int(same_turn)
    recovered = CallLedger.load("sess", root=tmp_path).lookup("call_0")
    if not same_turn:
        assert not queried and not results
        assert recovered.state == "dispatched"
        return
    assert queried == [execution_id]
    assert recovered.state == "completed"
    assert recovered.result_payload == "status=succeeded"
    assert results == {"call_0": "status=succeeded"}


def test_resume_helper_does_not_touch_closer_module() -> None:
    assert ORPHAN_TEXT.startswith("未执行：同一操作在上次运行中已发出")
    assert REUSED_PREFIX == "[已复用中断前完成的结果，本次未重复执行]\n"
    assert LEDGER_FAIL_TEXT.startswith("未执行：执行外部操作前写入副作用账本失败")
    assert OUTCOME_UNKNOWN_CONTENT.startswith("[中断] 该工具调用已经发出")
    assert NOT_STARTED_CONTENT.startswith("[中断] 该工具调用在运行时中断前尚未开始执行")
