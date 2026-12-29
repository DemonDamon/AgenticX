#!/usr/bin/env python3
"""Unit tests for live CUA timing, generation fence, risk gate, and verifier.

Author: Damon Li
"""

from __future__ import annotations

import sys
from pathlib import Path as _Path

# Prefer this worktree's package over an editable install of another checkout.
_ROOT = _Path(__file__).resolve().parents[1]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

import os

import pytest

from agenticx.tools.live_cua.protocol import (
    ActionRiskGate,
    ActionTiming,
    ClockAnchor,
    GenerationFence,
)
from agenticx.tools.live_cua.verifier import PostActionVerifier


def test_timing_and_generation_fence() -> None:
    """Six-stage timing sums correctly and stale generations are rejected."""
    timing = ActionTiming(
        capture_ms=10,
        encode_ms=20,
        first_token_ms=30,
        gate_ms=5,
        inject_ms=15,
        verify_ms=25,
    )
    assert timing.total_ms == 105

    anchor = ClockAnchor(frame_id="frame-1", captured_at_ms=1_735_450_000_000, generation_id=0)
    assert anchor.frame_id == "frame-1"
    assert anchor.generation_id == 0

    fence = GenerationFence()
    assert fence.current() == 0
    assert fence.validate(0) == (True, "ok")

    new_generation = fence.advance()
    assert new_generation == 1
    assert fence.current() == 1
    assert fence.validate(0) == (False, "stale_generation")
    assert fence.validate(1) == (True, "ok")

    newer = fence.advance()
    assert newer == 2
    assert fence.validate(1) == (False, "stale_generation")


def test_timing_rejects_negative() -> None:
    """Negative millisecond fields must raise ValueError."""
    with pytest.raises(ValueError):
        ActionTiming(
            capture_ms=-1,
            encode_ms=0,
            first_token_ms=0,
            gate_ms=0,
            inject_ms=0,
            verify_ms=0,
        )
    with pytest.raises(ValueError):
        ActionTiming(
            capture_ms=0,
            encode_ms=0,
            first_token_ms=0,
            gate_ms=0,
            inject_ms=0,
            verify_ms=-5,
        )
    with pytest.raises(ValueError):
        ClockAnchor(frame_id="f", captured_at_ms=-1, generation_id=0)


def test_risk_gate_allow_and_confirm() -> None:
    """Ordinary clicks are allowed; irreversible keywords require confirm."""
    gate = ActionRiskGate()

    allowed = gate.evaluate(action="click", target_text="Open settings")
    assert allowed.decision == "allow"

    delete_hit = gate.evaluate(action="click", target_text="delete item")
    assert delete_hit.decision == "confirm"

    pay_hit = gate.evaluate(action="click", target_text="确认支付")
    assert pay_hit.decision == "confirm"

    submit_hit = gate.evaluate(action="click", target_text="提交审批")
    assert submit_hit.decision == "confirm"


def test_risk_gate_denies_password_and_dangerous_input() -> None:
    """Password fields, dangerous shell, and ANSI sequences are denied."""
    gate = ActionRiskGate()

    password = gate.evaluate(action="type", typed_text="secret", is_password=True)
    assert password.decision == "deny"

    shell = gate.evaluate(action="type", typed_text="rm -rf /")
    assert shell.decision == "deny"

    ansi = gate.evaluate(action="type", typed_text="\x1b[31mred")
    assert ansi.decision == "deny"

    dialog = gate.evaluate(action="type", typed_text="ok", is_system_dialog=True)
    assert dialog.decision == "deny"


def test_risk_gate_human_preempt_override() -> None:
    """Human preempt denies all auto actions until explicitly cleared."""
    gate = ActionRiskGate()
    gate.trigger_preempt("double_esc")
    assert gate.preempted is True

    blocked = gate.evaluate(action="click", target_text="Open settings")
    assert blocked.decision == "deny"
    assert blocked.code == "human_preempted"

    gate.clear_preempt()
    assert gate.preempted is False
    restored = gate.evaluate(action="click", target_text="Open settings")
    assert restored.decision == "allow"


def test_post_action_verifier_confirmed_and_no_change() -> None:
    """Significant pixel change is confirmed; identical frames yield no_change."""
    verifier = PostActionVerifier()
    before = [0] * 16
    after_changed = [255] * 16
    after_same = [0] * 16

    confirmed = verifier.verify(
        action="click",
        target_key="btn-save",
        before=before,
        after=after_changed,
        generation_id=3,
    )
    assert confirmed.status == "confirmed"
    assert confirmed.generation_id == 3
    assert 0.0 <= confirmed.confidence <= 1.0

    unchanged = verifier.verify(
        action="click",
        target_key="btn-other",
        before=before,
        after=after_same,
        generation_id=3,
    )
    assert unchanged.status == "no_change"


def test_post_action_verifier_suggests_recovery_after_repeat_failure() -> None:
    """Two consecutive failures on the same target must suggest recovery."""
    verifier = PostActionVerifier(max_same_failure=2)
    before = [10] * 8
    after = [10] * 8

    first = verifier.verify(
        action="click",
        target_key="submit",
        before=before,
        after=after,
        generation_id=1,
    )
    assert first.status in ("no_change", "mismatch", "retry_suggested")
    assert first.suggested_recovery != "use_shortcut_or_reindex"

    second = verifier.verify(
        action="click",
        target_key="submit",
        before=before,
        after=after,
        generation_id=1,
    )
    assert second.suggested_recovery == "use_shortcut_or_reindex"


def test_post_action_verifier_env_disable(monkeypatch: pytest.MonkeyPatch) -> None:
    """AGX_LIVE_CUA_VERIFY=0 bypasses verification with a confirmed result."""
    monkeypatch.setenv("AGX_LIVE_CUA_VERIFY", "0")
    verifier = PostActionVerifier()
    result = verifier.verify(
        action="click",
        target_key="any",
        before=[0, 0],
        after=[0, 0],
        generation_id=7,
    )
    assert result.status == "confirmed"
    assert result.reason == "verify_disabled"
    assert result.generation_id == 7
    # Restore is handled by monkeypatch; keep os imported for env contract visibility.
    assert os.environ.get("AGX_LIVE_CUA_VERIFY") == "0"
