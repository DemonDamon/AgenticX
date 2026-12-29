#!/usr/bin/env python3
"""Change-gated frame admission with heartbeat and a bounded ring buffer.

Author: Damon Li
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Deque, Literal, Optional, Sequence

from agenticx.tools.live_cua.protocol import GenerationFence

ChangeReason = Literal["first_frame", "changed", "heartbeat", "dropped_static"]


@dataclass(frozen=True)
class BufferedFrame:
    """One accepted grayscale thumbnail retained in the change-gate ring."""

    frame_id: str
    gray_thumb: tuple[int, ...]
    timestamp_ms: int
    payload_ref: str
    generation_id: int


@dataclass(frozen=True)
class ChangeGateDecision:
    """Admission result for a candidate frame."""

    accepted: bool
    reason: ChangeReason
    mad: float
    generation_id: int


class ChangeGate:
    """Admit frames on first sight, visual change, or heartbeat expiry."""

    def __init__(
        self,
        mad_threshold: float = 1.5,
        heartbeat_ms: int = 2000,
        ring_capacity: int = 8,
        fence: Optional[GenerationFence] = None,
    ) -> None:
        if mad_threshold < 0:
            raise ValueError("mad_threshold must be non-negative")
        if heartbeat_ms < 0:
            raise ValueError("heartbeat_ms must be non-negative")
        if ring_capacity < 1:
            raise ValueError("ring_capacity must be >= 1")
        self.mad_threshold = mad_threshold
        self.heartbeat_ms = heartbeat_ms
        self.ring_capacity = ring_capacity
        self.fence = fence if fence is not None else GenerationFence()
        self._ring: Deque[BufferedFrame] = deque(maxlen=ring_capacity)
        self._last_thumb: Optional[tuple[int, ...]] = None
        self._last_accepted_ms: Optional[int] = None

    @property
    def buffered_frames(self) -> tuple[BufferedFrame, ...]:
        """Return accepted frames currently retained in the ring buffer."""
        return tuple(self._ring)

    def evaluate(
        self,
        frame_id: str,
        gray_thumb: Sequence[int],
        timestamp_ms: int,
        payload_ref: str = "",
    ) -> ChangeGateDecision:
        """Decide whether a frame should be pushed to the live CUA loop."""
        thumb = tuple(int(value) for value in gray_thumb)
        if self._last_thumb is None:
            return self._accept(frame_id, thumb, timestamp_ms, payload_ref, "first_frame", 0.0)

        mad = _mad(self._last_thumb, thumb)
        if mad > self.mad_threshold:
            return self._accept(frame_id, thumb, timestamp_ms, payload_ref, "changed", mad)

        last_accepted = self._last_accepted_ms if self._last_accepted_ms is not None else timestamp_ms
        if timestamp_ms - last_accepted >= self.heartbeat_ms:
            return self._accept(frame_id, thumb, timestamp_ms, payload_ref, "heartbeat", mad)

        return ChangeGateDecision(
            accepted=False,
            reason="dropped_static",
            mad=mad,
            generation_id=self.fence.current(),
        )

    def _accept(
        self,
        frame_id: str,
        thumb: tuple[int, ...],
        timestamp_ms: int,
        payload_ref: str,
        reason: ChangeReason,
        mad: float,
    ) -> ChangeGateDecision:
        """Advance the fence, store the frame, and return an accepted decision."""
        generation_id = self.fence.advance()
        frame = BufferedFrame(
            frame_id=frame_id,
            gray_thumb=thumb,
            timestamp_ms=timestamp_ms,
            payload_ref=payload_ref,
            generation_id=generation_id,
        )
        self._ring.append(frame)
        self._last_thumb = thumb
        self._last_accepted_ms = timestamp_ms
        return ChangeGateDecision(
            accepted=True,
            reason=reason,
            mad=mad,
            generation_id=generation_id,
        )


def _mad(previous: Sequence[int], current: Sequence[int]) -> float:
    """Compute mean absolute difference between two grayscale thumbnails."""
    if len(previous) != len(current) or not previous:
        return 255.0
    total = 0
    for left, right in zip(previous, current):
        total += abs(int(left) - int(right))
    return total / len(previous)
