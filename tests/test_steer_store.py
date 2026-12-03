#!/usr/bin/env python3
"""Steer input log: replay, idempotency, and return scopes.

Author: Damon Li
"""

from __future__ import annotations

import threading
from pathlib import Path

import pytest

from agenticx.runtime.steer_store import (
    SteerConflict,
    SteerQueueFull,
    SteerStore,
    reset_steer_store_cache,
)


def test_replay_last_record_wins_and_fsync(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls = {"n": 0}
    real = __import__("os").fsync

    def spy(fd: int) -> None:
        calls["n"] += 1
        real(fd)

    monkeypatch.setattr("agenticx.runtime.steer_store.os.fsync", spy)
    store = SteerStore("sess_steer_1", root=tmp_path)
    record, created = store.accept("st_1", "turn_a", "hello")
    assert created and record.state == "queued" and record.applied_round is None
    store.mark_applied("st_1", 2)
    store.close()
    reset_steer_store_cache()
    loaded = SteerStore("sess_steer_1", root=tmp_path)
    assert loaded.get("st_1").state == "applied"
    assert loaded.get("st_1").applied_round == 2
    text = (tmp_path / "sess_steer_1" / "steer_inputs.jsonl").read_text(encoding="utf-8")
    assert text.endswith("\n") and text.count("\n") == 2
    assert calls["n"] >= 2


def test_idempotent_conflict_and_queue_cap(tmp_path: Path) -> None:
    store = SteerStore("cap", root=tmp_path)
    _, first = store.accept("st_1", "turn_b", "hello")
    _, second = store.accept("st_1", "turn_b", "hello")
    assert first and not second
    with pytest.raises(SteerConflict):
        store.accept("st_1", "turn_b", "other")
    for index in range(2, 9):
        store.accept(f"st_{index}", "turn_b", f"line-{index}")
    with pytest.raises(SteerQueueFull):
        store.accept("st_overflow", "turn_b", "overflow")
    store.accept("other", "turn_c", "ok")
    store.mark_applied("st_2", 1)
    store.accept("st_after", "turn_b", "after")


def test_return_scopes_and_failed_terminal(tmp_path: Path) -> None:
    store = SteerStore("ret", root=tmp_path)
    store.accept("old", "turn_old", "a")
    store.accept("new", "turn_new", "b")
    returned = store.return_other_turns("turn_new")
    assert [item.id for item in returned] == ["old"]
    assert store.get("new").state == "queued"
    assert store.return_other_turns("") == []
    store.return_turn("turn_new")
    assert store.mark_applied("new", 1) is None
    record, created = store.reject("st_bad", "turn_new", "", "empty")
    assert created and record.state == "failed" and record.error == "empty"
    _, again = store.reject("st_bad", "turn_new", "", "empty")
    assert again is False


def test_concurrent_eighth_slot(tmp_path: Path) -> None:
    store = SteerStore("race", root=tmp_path)
    for index in range(7):
        store.accept(f"seed_{index}", "turn", f"s{index}")
    barrier = threading.Barrier(2)
    results: list[str] = []

    def attempt(name: str) -> None:
        barrier.wait()
        try:
            store.accept(name, "turn", name)
            results.append("ok")
        except SteerQueueFull:
            results.append("full")

    threads = [threading.Thread(target=attempt, args=(name,)) for name in ("a", "b")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(results) == ["full", "ok"]
    assert store.queued_count("turn") == 8


def test_admission_rechecks_activity_before_persisting(tmp_path: Path) -> None:
    store = SteerStore("late", root=tmp_path)
    with pytest.raises(RuntimeError, match="turn_not_active"):
        store.accept("late", "turn", "message", is_active=lambda: False)
    assert store.list_records() == []
    store.accept("accepted", "turn", "message")
    store.return_turn("turn")
    row, created = store.accept("accepted", "turn", "message", is_active=lambda: False)
    assert not created and row.state == "returned"
