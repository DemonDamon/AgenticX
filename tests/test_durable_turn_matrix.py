#!/usr/bin/env python3
"""Contract checks for durable turns: admission, resync, journal, and fencing.

Author: Damon Li
"""

from __future__ import annotations

import os

import pytest

from agenticx.reliability.turn_admission import admit_client_turn
from agenticx.runtime.coordination.write_fence import lock_token_matches
from agenticx.runtime.execution_journal import (
    begin_execution,
    capture_start_identity,
    query_execution,
    write_launcher,
)
from agenticx.studio.message_identity import stamp_assistant_metadata
from agenticx.studio.session_event_log import plan_reattach
from agenticx.studio.snapshot_view import visible_snapshot_messages


def test_same_client_turn_is_duplicate_and_conflict_is_409(tmp_path) -> None:
    first = admit_client_turn(
        sessions_root=tmp_path,
        session_id="s1",
        client_turn_id="c1",
        input_digest="aaa",
        posture="strict",
    )
    again = admit_client_turn(
        sessions_root=tmp_path,
        session_id="s1",
        client_turn_id="c1",
        input_digest="aaa",
        posture="strict",
    )
    conflict = admit_client_turn(
        sessions_root=tmp_path,
        session_id="s1",
        client_turn_id="c1",
        input_digest="bbb",
        posture="strict",
    )
    assert again.duplicate is True
    assert again.turn_id == first.turn_id
    assert conflict.status_code == 409
    assert conflict.detail == "client_turn_id_conflict"


def test_resync_only_when_the_log_cannot_fill() -> None:
    assert plan_reattach(
        since_seq=2, retained_after_seq=5, last_seq=9, log_exists=True, hub_oldest=8
    ) == "resync"
    assert plan_reattach(
        since_seq=3, retained_after_seq=0, last_seq=9, log_exists=True, hub_oldest=8
    ) == "fill"
    assert plan_reattach(
        since_seq=4, retained_after_seq=0, last_seq=9, log_exists=True, hub_oldest=None
    ) == "log"


def test_open_turn_hides_unstamped_assistant_rows() -> None:
    rows = [
        {"role": "user", "content": "old"},
        {"role": "assistant", "content": "kept", "metadata": {"message_id": "msg_old"}},
        {"role": "assistant", "content": "hidden", "metadata": {"message_id": "msg_new"}},
        {"role": "assistant", "content": "shown", "metadata": {"message_id": "msg_done", "event_seq": 3}},
    ]
    visible = visible_snapshot_messages(rows, history_baseline=2, runtime_open=True)
    assert [row["content"] for row in visible] == ["old", "kept", "shown"]
    assert len(visible_snapshot_messages(rows, history_baseline=1, runtime_open=False)) == 4


def test_message_identity_shares_one_final_id() -> None:
    final = stamp_assistant_metadata({}, turn_id="t1", attempt=2, kind="final")
    interrupt = stamp_assistant_metadata({}, turn_id="t1", attempt=2, kind="interrupt")
    preface = stamp_assistant_metadata({}, turn_id="t1", attempt=2, kind="preface")
    assert final["message_id"] == interrupt["message_id"] == "msg_t1"
    assert preface["message_id"] == "msg_t1:2"
    assert final["revision"] == 1


def test_journal_does_not_treat_a_dead_pid_as_rerunnable(tmp_path) -> None:
    path = begin_execution(tmp_path, "exec_live", {"command": "sleep 1"})
    assert path is not None
    write_launcher(path, os.getpid())
    assert query_execution(tmp_path, "exec_live")["state"] == "running"
    identity = capture_start_identity(os.getpid())
    assert identity
    write_launcher(path, os.getpid(), start_identity="not-this-process")
    assert query_execution(tmp_path, "exec_live")["state"] == "unknown"


class _Lock:
    def __init__(self, current: str) -> None:
        self.current = current

    async def eval(self, _script: str, _count: int, _key: str, token: str) -> int:
        return 1 if token == self.current else 0


@pytest.mark.asyncio
async def test_write_fence_rejects_a_stale_epoch() -> None:
    assert await lock_token_matches(_Lock("owner:2"), "lock", "owner:2") is True
    assert await lock_token_matches(_Lock("owner:3"), "lock", "owner:2") is False
