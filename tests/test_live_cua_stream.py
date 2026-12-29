#!/usr/bin/env python3
"""Unit tests for change-gated frames, line action streaming, and context budget.

Author: Damon Li
"""

from __future__ import annotations

import sys
from pathlib import Path as _Path

# Prefer this worktree's package over an editable install of another checkout.
_ROOT = _Path(__file__).resolve().parents[1]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from pathlib import Path

from agenticx.tools.live_cua.context_budget import ContextEvent, RollingContextBudget
from agenticx.tools.live_cua.frame_gate import ChangeGate
from agenticx.tools.live_cua.stream_parser import (
    LineActionStreamParser,
    StreamGuard,
    try_local_bypass,
)


def test_change_gate_first_static_and_changed() -> None:
    """First frame is accepted, identical frames drop, changed frames advance generation."""
    gate = ChangeGate(mad_threshold=1.5, heartbeat_ms=2000, ring_capacity=8)
    static = [40] * 32
    changed = [200] * 32

    first = gate.evaluate("f1", static, timestamp_ms=0, payload_ref="p1")
    assert first.accepted is True
    assert first.reason == "first_frame"
    first_generation = first.generation_id

    dropped = gate.evaluate("f2", static, timestamp_ms=100, payload_ref="p2")
    assert dropped.accepted is False
    assert dropped.reason == "dropped_static"
    assert dropped.mad == 0.0
    assert dropped.generation_id == first_generation

    moved = gate.evaluate("f3", changed, timestamp_ms=200, payload_ref="p3")
    assert moved.accepted is True
    assert moved.reason == "changed"
    assert moved.mad > 1.5
    assert moved.generation_id == first_generation + 1


def test_change_gate_heartbeat_accepts_stale_static() -> None:
    """A static frame is accepted once the heartbeat interval elapses."""
    gate = ChangeGate(mad_threshold=1.5, heartbeat_ms=2000, ring_capacity=8)
    thumb = [12] * 16

    first = gate.evaluate("h1", thumb, timestamp_ms=0)
    assert first.reason == "first_frame"

    early = gate.evaluate("h2", thumb, timestamp_ms=1999)
    assert early.accepted is False
    assert early.reason == "dropped_static"

    beat = gate.evaluate("h3", thumb, timestamp_ms=2000)
    assert beat.accepted is True
    assert beat.reason == "heartbeat"
    assert beat.generation_id == first.generation_id + 1


def test_change_gate_ring_capacity() -> None:
    """Accepted frames stay within ring_capacity and keep the newest frame."""
    gate = ChangeGate(mad_threshold=1.5, heartbeat_ms=2000, ring_capacity=8)
    for index in range(12):
        thumb = [index * 20] * 8
        decision = gate.evaluate(f"r{index}", thumb, timestamp_ms=index * 10, payload_ref=f"p{index}")
        assert decision.accepted is True
        assert len(gate.buffered_frames) <= 8

    assert len(gate.buffered_frames) == 8
    assert gate.buffered_frames[-1].frame_id == "r11"
    assert gate.buffered_frames[0].frame_id == "r4"


def test_line_stream_parser_chunked_actions() -> None:
    """Complete lines emit immediately across chunk boundaries; flush drains the rest."""
    parser = LineActionStreamParser()

    first = parser.feed('click {"x": 1')
    assert first == []

    second = parser.feed(', "y": 2}\ntype {"text": "hi"}\nscr')
    assert len(second) == 2
    assert second[0].verb == "click"
    assert second[0].args == {"x": 1, "y": 2}
    assert second[1].verb == "type"
    assert second[1].args == {"text": "hi"}

    third = parser.feed('oll {"dy": 10}')
    assert third == []

    flushed = parser.flush()
    assert len(flushed) == 1
    assert flushed[0].verb == "scroll"
    assert flushed[0].args == {"dy": 10}
    assert parser.flush() == []


def test_stream_guard_blocks_duplicate_and_out_of_order() -> None:
    """Duplicate or out-of-order seq trips the guard and blocks later output."""
    guard = StreamGuard()
    parser = LineActionStreamParser(guard=guard)

    ok = parser.feed('click {"x": 1}\n', seq=1)
    assert len(ok) == 1
    assert guard.tripped is False

    dup = parser.feed('click {"x": 1}\n', seq=1)
    assert dup == []
    assert guard.tripped is True
    assert guard.guard_error == "duplicate_or_out_of_order_chunk"

    blocked = parser.feed('type {"text": "nope"}\n', seq=2)
    assert blocked == []

    guard_order = StreamGuard()
    parser_order = LineActionStreamParser(guard=guard_order)
    parser_order.feed('wait {"ms": 10}\n', seq=3)
    out_of_order = parser_order.feed('done\n', seq=2)
    assert out_of_order == []
    assert guard_order.tripped is True
    assert guard_order.guard_error == "duplicate_or_out_of_order_chunk"


def test_local_bypass_positive_and_compound_rejection() -> None:
    """High-frequency single-step phrases bypass the model; compound tasks do not."""
    scroll = try_local_bypass("向下滚动")
    assert scroll is not None
    assert scroll.bypass is True
    assert scroll.verb == "scroll"

    refresh = try_local_bypass("refresh")
    assert refresh is not None
    assert refresh.bypass is True

    assert try_local_bypass("scroll down and click submit") is None
    assert try_local_bypass("向下滚动然后点击提交") is None
    assert try_local_bypass("open settings then save") is None


def test_rolling_context_filters_silent_ticks(tmp_path: Path) -> None:
    """silent_tick events are counted and excluded from the active window."""
    budget = RollingContextBudget(max_image_frames=16, storage_path=tmp_path / "events.jsonl")
    for index in range(5):
        budget.append(
            ContextEvent(
                kind="silent_tick",
                timestamp_ms=1000 + index,
                text="",
            )
        )
    budget.append(
        ContextEvent(
            kind="speech",
            timestamp_ms=2000,
            text="hello",
        )
    )

    assert budget.filtered_silent_ticks == 5
    assert all(event.kind != "silent_tick" for event in budget.active_events)
    assert len(budget.active_events) == 1
    assert budget.active_events[0].kind == "speech"


def test_rolling_context_evicts_oldest_images(tmp_path: Path) -> None:
    """Active image refs never exceed max_image_frames; oldest keep text only."""
    budget = RollingContextBudget(max_image_frames=16, storage_path=tmp_path / "events.jsonl")
    for index in range(20):
        budget.append(
            ContextEvent(
                kind="frame",
                timestamp_ms=1000 + index,
                text=f"frame-{index}",
                image_ref=f"img-{index}.png",
            )
        )
        image_count = sum(1 for event in budget.active_events if event.image_ref)
        assert image_count <= 16

    assert len(budget.active_events) == 20
    image_count = sum(1 for event in budget.active_events if event.image_ref)
    assert image_count == 16

    for index in range(4):
        event = budget.active_events[index]
        assert event.text == f"frame-{index}"
        assert event.image_ref is None

    for index in range(4, 20):
        event = budget.active_events[index]
        assert event.image_ref == f"img-{index}.png"


def test_rolling_context_recalls_from_disk_by_time_range(tmp_path: Path) -> None:
    """Disk recall restores original image refs inside a closed time interval."""
    storage = tmp_path / "events.jsonl"
    budget = RollingContextBudget(max_image_frames=16, storage_path=storage)
    for index in range(20):
        budget.append(
            ContextEvent(
                kind="frame",
                timestamp_ms=1000 + index,
                text=f"frame-{index}",
                image_ref=f"img-{index}.png",
            )
        )

    recalled = budget.recall_history(1000, 1003, kinds={"frame"})
    assert len(recalled) == 4
    assert [event.timestamp_ms for event in recalled] == [1000, 1001, 1002, 1003]
    assert [event.image_ref for event in recalled] == [
        "img-0.png",
        "img-1.png",
        "img-2.png",
        "img-3.png",
    ]
    assert storage.exists()
