#!/usr/bin/env python3
"""Unified timing, generation fence, and action risk gate for live CUA.

Author: Damon Li
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional

RiskDecision = Literal["allow", "confirm", "deny"]

_IRREVERSIBLE_KEYWORDS = (
    "delete",
    "remove",
    "删除",
    "pay",
    "支付",
    "send",
    "发送",
    "submit",
    "提交",
    "publish",
    "发布",
)

_DANGEROUS_SHELL_MARKERS = (
    "rm -rf",
    "rm -fr",
    "mkfs",
    "dd if=",
    ":(){",
    "chmod 777",
    "shutdown",
    "reboot",
)


def _require_non_negative_int(name: str, value: int) -> None:
    """Raise ValueError when a timing or clock field is negative."""
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer, got {value!r}")


@dataclass(frozen=True)
class ClockAnchor:
    """Capture-time identity of a screen frame used by later actions."""

    frame_id: str
    captured_at_ms: int
    generation_id: int

    def __post_init__(self) -> None:
        _require_non_negative_int("captured_at_ms", self.captured_at_ms)
        _require_non_negative_int("generation_id", self.generation_id)
        if not self.frame_id:
            raise ValueError("frame_id must be a non-empty string")


@dataclass(frozen=True)
class ActionTiming:
    """Six-stage latency breakdown for one live CUA action, in milliseconds."""

    capture_ms: int
    encode_ms: int
    first_token_ms: int
    gate_ms: int
    inject_ms: int
    verify_ms: int

    def __post_init__(self) -> None:
        _require_non_negative_int("capture_ms", self.capture_ms)
        _require_non_negative_int("encode_ms", self.encode_ms)
        _require_non_negative_int("first_token_ms", self.first_token_ms)
        _require_non_negative_int("gate_ms", self.gate_ms)
        _require_non_negative_int("inject_ms", self.inject_ms)
        _require_non_negative_int("verify_ms", self.verify_ms)

    @property
    def total_ms(self) -> int:
        """Return the sum of the six latency stages."""
        return (
            self.capture_ms
            + self.encode_ms
            + self.first_token_ms
            + self.gate_ms
            + self.inject_ms
            + self.verify_ms
        )


class GenerationFence:
    """Monotonic screen-generation counter that rejects stale action targets."""

    def __init__(self) -> None:
        self._generation_id = 0

    def current(self) -> int:
        """Return the current generation identifier."""
        return self._generation_id

    def advance(self) -> int:
        """Increment and return the new generation identifier."""
        self._generation_id += 1
        return self._generation_id

    def validate(self, expected_generation: int) -> tuple[bool, str]:
        """Return whether expected_generation still matches the live screen."""
        if expected_generation == self._generation_id:
            return (True, "ok")
        return (False, "stale_generation")


@dataclass(frozen=True)
class RiskEvaluation:
    """Decision returned by ActionRiskGate for a candidate action."""

    decision: RiskDecision
    code: str
    reason: str = ""


class ActionRiskGate:
    """Rule gate for irreversible actions, dangerous input, and human preempt."""

    def __init__(self) -> None:
        self.preempted = False
        self.preempt_reason: Optional[str] = None

    def trigger_preempt(self, reason: str) -> None:
        """Enter the human-preempted state and record the trigger reason."""
        self.preempted = True
        self.preempt_reason = reason

    def clear_preempt(self) -> None:
        """Leave the human-preempted state so automatic actions may resume."""
        self.preempted = False
        self.preempt_reason = None

    def evaluate(
        self,
        *,
        action: str = "",
        target_text: str = "",
        typed_text: str = "",
        is_password: bool = False,
        is_system_dialog: bool = False,
    ) -> RiskEvaluation:
        """Classify an action as allow, confirm, or deny."""
        if self.preempted:
            return RiskEvaluation(
                decision="deny",
                code="human_preempted",
                reason=self.preempt_reason or "human_preempted",
            )

        if is_password:
            return RiskEvaluation(
                decision="deny",
                code="password_field",
                reason="password field typing is denied",
            )

        if is_system_dialog:
            return RiskEvaluation(
                decision="deny",
                code="system_dialog",
                reason="system security dialog input is denied",
            )

        combined = f"{action} {target_text} {typed_text}"
        if _contains_ansi_escape(typed_text) or _contains_ansi_escape(target_text):
            return RiskEvaluation(
                decision="deny",
                code="ansi_escape",
                reason="ANSI control sequence injection is denied",
            )

        lowered = combined.lower()
        for marker in _DANGEROUS_SHELL_MARKERS:
            if marker in lowered:
                return RiskEvaluation(
                    decision="deny",
                    code="dangerous_shell",
                    reason=f"dangerous shell marker detected: {marker}",
                )

        haystack = combined.lower()
        for keyword in _IRREVERSIBLE_KEYWORDS:
            needle = keyword.lower()
            if needle in haystack:
                return RiskEvaluation(
                    decision="confirm",
                    code="irreversible_action",
                    reason=f"irreversible keyword detected: {keyword}",
                )

        return RiskEvaluation(decision="allow", code="ok", reason="allowed")


def _contains_ansi_escape(text: str) -> bool:
    """Return True when text contains an ESC or CSI control sequence."""
    if not text:
        return False
    return "\x1b" in text or "\033" in text or "\u001b" in text
