#!/usr/bin/env python3
"""Committed session event log.

Author: Damon Li
"""

from pathlib import Path

import pytest

from agenticx.runtime.events import RuntimeEvent
from agenticx.studio.session_event_hub import SessionEventHub
from agenticx.studio.session_event_log import SessionEventLog, is_committed_event_type


def test_append_roundtrip_and_token_skipped(tmp_path: Path) -> None:
    log = SessionEventLog("sess-1", root=tmp_path)
    log.append_now(
        __import__("agenticx.studio.session_event_log", fromlist=["EventLogRecord"]).EventLogRecord(
            seq=3, type="tool_call", data={"name": "bash"}, ts=1.5
        )
    )
    assert is_committed_event_type("token") is False
    assert is_committed_event_type("steer.queued") is True
    text = (tmp_path / "sess-1" / "events.jsonl").read_text(encoding="utf-8")
    assert '"seq": 3' in text or '"seq":3' in text


def test_seq_survives_reopen(tmp_path: Path) -> None:
    import asyncio

    log = SessionEventLog("sess-1", root=tmp_path)
    from agenticx.studio.session_event_log import EventLogRecord

    log.append_now(EventLogRecord(seq=9, type="final", data={"text": "ok"}, ts=1))
    hub = SessionEventHub("sess-1", sessions_root=str(tmp_path))
    assert hub.current_seq == 9
    seq = asyncio.run(
        hub.publish(RuntimeEvent(type="tool_result", data={"name": "bash", "result": "ok"}, agent_id="meta"))
    )
    assert seq == 10
    assert SessionEventLog("sess-1", root=tmp_path).last_seq == 10


def test_retention_count(tmp_path: Path) -> None:
    from agenticx.studio.session_event_log import EventLogRecord

    log = SessionEventLog("sess-1", root=tmp_path)
    log.max_events = 2
    for seq in (1, 2, 3):
        log.append_now(EventLogRecord(seq=seq, type="tool_result", data={"name": "t"}, ts=seq))
    assert log.retained_after_seq == 1
    seqs = [row.seq for row in log.read_after(0)]
    assert seqs == [2, 3]


@pytest.mark.parametrize("separator", ["\u0085", "\u2028", "\u2029"])
async def test_unicode_payload_survives_reopen_and_sequence_resume(
    tmp_path: Path, separator: str
) -> None:
    text = f"first{separator}second"
    hub = SessionEventHub("unicode-replay", sessions_root=str(tmp_path))
    seq = await hub.publish(RuntimeEvent(type="final", data={"text": text}, agent_id="meta"))
    assert seq == 1

    reopened = SessionEventLog("unicode-replay", root=tmp_path)
    assert [(row.seq, row.data["text"]) for row in reopened.read_after(0)] == [(1, text)]
    resumed = SessionEventHub("unicode-replay", sessions_root=str(tmp_path))
    assert resumed.current_seq == 1
    assert await resumed.publish(
        RuntimeEvent(type="tool_result", data={"name": "test"}, agent_id="meta")
    ) == 2


@pytest.mark.parametrize("separator", ["\u0085", "\u2028", "\u2029"])
def test_unicode_payload_counts_as_one_event_during_retention(
    tmp_path: Path, separator: str
) -> None:
    from agenticx.studio.session_event_log import EventLogRecord

    log = SessionEventLog("unicode-retention", root=tmp_path)
    log.max_events = 2
    text = f"first{separator}second"
    log.append_now(EventLogRecord(seq=1, type="tool_result", data={"text": "old"}, ts=1))
    log.append_now(EventLogRecord(seq=2, type="final", data={"text": text}, ts=2))
    assert log.retained_after_seq == 0
    log.append_now(EventLogRecord(seq=3, type="tool_result", data={"text": "new"}, ts=3))

    reopened = SessionEventLog("unicode-retention", root=tmp_path)
    assert reopened.retained_after_seq == 1
    assert [(row.seq, row.data["text"]) for row in reopened.read_after(0)] == [
        (2, text), (3, "new")
    ]
