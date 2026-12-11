#!/usr/bin/env python3
"""W3 governance tests (sub-plan 2026-12-11-async-tools-w3-governance).

FP1 covers the truth-store governance methods: sweep expiry, orphan
reconcile, terminal GC.
FP2 (dispatch handles / cancel / retry) cases live in TestDispatchGovernance.

Author: Damon Li
"""
from __future__ import annotations

import pytest

from agenticx.runtime.async_tasks import AsyncTaskStore


@pytest.fixture()
def store(tmp_path):
    return AsyncTaskStore(base_dir=str(tmp_path / "async_tasks"))


def _make(store, call_id, *, status="pending", deadline_past=False, finished_past=False):
    store.create(
        call_id=call_id,
        session_id="sess-gov-1",
        tool_name="fake_slow_tool",
        tool_args_snapshot={},
        timeout_seconds=600,
    )
    if status != "pending":
        store.transition(call_id, "running", session_id="sess-gov-1")
        if status != "running":
            store.transition(call_id, status, session_id="sess-gov-1")
    records = store._load_session("sess-gov-1")
    rec = records[call_id]
    if deadline_past:
        rec["deadline_at"] = "2000-01-01T00:00:00+00:00"
    if finished_past:
        rec["finished_at"] = "2000-01-01T00:00:00+00:00"
    records[call_id] = rec
    store._save_session("sess-gov-1", records)
    return rec


class TestGovernanceStore:
    def test_sweep_expires_overdue_tasks(self, store):
        """FR-1/AC-1.1: overdue pending and running both land timed_out."""
        _make(store, "call-p", deadline_past=True)
        _make(store, "call-r", status="running", deadline_past=True)
        _make(store, "call-live", status="running")
        expired = store.sweep_expired()
        assert set(expired) == {"call-p", "call-r"}
        assert store.get("call-p")["status"] == "timed_out"
        assert store.get("call-p")["error_code"] == "async_call_timeout"
        assert store.get("call-r")["status"] == "timed_out"
        assert store.get("call-live")["status"] == "running"

    def test_reconcile_orphans(self, store):
        """FR-4/AC-4.1: running without a live handle becomes worker_lost."""
        _make(store, "call-orphan", status="running")
        _make(store, "call-alive", status="running")
        handled = store.reconcile_orphans({"call-alive"})
        assert handled == ["call-orphan"]
        rec = store.get("call-orphan")
        assert rec["status"] == "failed"
        assert rec["error_code"] == "async_call_worker_lost"
        assert store.get("call-alive")["status"] == "running"

    def test_gc_terminal_purges_expired(self, store):
        """FR-5/AC-5.1: only expired terminal records are purged."""
        _make(store, "call-old", status="succeeded", finished_past=True)
        _make(store, "call-fresh", status="succeeded")
        _make(store, "call-live", status="running")
        purged = store.gc_terminal()
        assert purged == 1
        assert store.get("call-old") is None
        assert store.get("call-fresh") is not None
        assert store.get("call-live") is not None
        import json as _json
        import os

        rows = [_json.loads(line) for line in open(os.path.join(store._base_dir, "audit.jsonl"), encoding="utf-8")]
        assert any(r.get("to_status") == "purged" for r in rows)
