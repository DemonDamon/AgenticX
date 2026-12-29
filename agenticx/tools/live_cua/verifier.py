#!/usr/bin/env python3
"""Post-action look-back verification for live CUA.

Author: Damon Li
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Callable, Literal, Optional, Sequence, Union

VerifyStatus = Literal["confirmed", "mismatch", "retry_suggested", "no_change"]

PixelSource = Union[Sequence[int], bytes, bytearray]
VisualCheck = Callable[[PixelSource, PixelSource], VerifyStatus]


@dataclass(frozen=True)
class PostActionVerifyResult:
    """Outcome of comparing screen state before and after an action."""

    status: VerifyStatus
    reason: str
    confidence: float
    suggested_recovery: Optional[str]
    latency_ms: int
    generation_id: int


class PostActionVerifier:
    """Deterministic pixel/DOM look-back with optional visual callback."""

    def __init__(
        self,
        max_same_failure: int = 2,
        visual_check: Optional[VisualCheck] = None,
        change_threshold: float = 1.5,
    ) -> None:
        if max_same_failure < 1:
            raise ValueError("max_same_failure must be >= 1")
        self.max_same_failure = max_same_failure
        self.visual_check = visual_check
        self.change_threshold = change_threshold
        self._failure_counts: dict[tuple[str, str], int] = {}

    def verify(
        self,
        *,
        action: str,
        target_key: str,
        before: PixelSource,
        after: PixelSource,
        generation_id: int = 0,
    ) -> PostActionVerifyResult:
        """Compare before/after frames and apply the repeat-failure policy."""
        started = time.perf_counter()
        if os.environ.get("AGX_LIVE_CUA_VERIFY") == "0":
            return PostActionVerifyResult(
                status="confirmed",
                reason="verify_disabled",
                confidence=1.0,
                suggested_recovery=None,
                latency_ms=_elapsed_ms(started),
                generation_id=generation_id,
            )

        status, reason, confidence = self._judge(before, after)
        key = (action, target_key)
        suggested: Optional[str] = None

        if status == "confirmed":
            self._failure_counts[key] = 0
        else:
            failures = self._failure_counts.get(key, 0) + 1
            self._failure_counts[key] = failures
            if failures >= self.max_same_failure:
                suggested = "use_shortcut_or_reindex"
            elif status == "no_change":
                suggested = "retry_same_action"

        return PostActionVerifyResult(
            status=status,
            reason=reason,
            confidence=confidence,
            suggested_recovery=suggested,
            latency_ms=_elapsed_ms(started),
            generation_id=generation_id,
        )

    def _judge(
        self,
        before: PixelSource,
        after: PixelSource,
    ) -> tuple[VerifyStatus, str, float]:
        """Run pixel MAD first, then an optional visual callback."""
        mad = _mean_abs_diff(before, after)
        if mad <= self.change_threshold:
            pixel_status: VerifyStatus = "no_change"
            pixel_reason = "pixel_unchanged"
            confidence = 1.0 if mad == 0.0 else 0.7
        else:
            pixel_status = "confirmed"
            pixel_reason = "pixel_changed"
            confidence = min(1.0, mad / 255.0)

        if self.visual_check is None:
            return pixel_status, pixel_reason, confidence

        visual_status = self.visual_check(before, after)
        if visual_status == "confirmed":
            return "confirmed", "visual_confirmed", max(confidence, 0.8)
        if visual_status == "mismatch":
            return "mismatch", "visual_mismatch", max(confidence, 0.8)
        if visual_status == "retry_suggested":
            return "retry_suggested", "visual_retry", 0.6
        return visual_status, "visual_override", confidence


def _as_ints(source: PixelSource) -> list[int]:
    """Normalize a pixel source into a list of integer samples."""
    if isinstance(source, (bytes, bytearray)):
        return list(source)
    return [int(value) for value in source]


def _mean_abs_diff(before: PixelSource, after: PixelSource) -> float:
    """Return mean absolute difference; mismatched lengths count as a full change."""
    left = _as_ints(before)
    right = _as_ints(after)
    if not left and not right:
        return 0.0
    if len(left) != len(right) or not left:
        return 255.0
    total = 0
    for left_value, right_value in zip(left, right):
        total += abs(left_value - right_value)
    return total / len(left)


def _elapsed_ms(started: float) -> int:
    """Return elapsed milliseconds since started, never negative."""
    elapsed = int((time.perf_counter() - started) * 1000)
    return max(0, elapsed)
