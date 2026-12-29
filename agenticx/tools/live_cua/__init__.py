#!/usr/bin/env python3
"""Live CUA protocol primitives: timing, gates, streaming, and context budget.

Author: Damon Li
"""

from __future__ import annotations

from agenticx.tools.live_cua.context_budget import ContextEvent, RollingContextBudget
from agenticx.tools.live_cua.frame_gate import BufferedFrame, ChangeGate, ChangeGateDecision
from agenticx.tools.live_cua.protocol import (
    ActionRiskGate,
    ActionTiming,
    ClockAnchor,
    GenerationFence,
    RiskDecision,
    RiskEvaluation,
)
from agenticx.tools.live_cua.stream_parser import (
    VALID_ACTION_VERBS,
    LineActionStreamParser,
    ParsedAction,
    StreamGuard,
    try_local_bypass,
)
from agenticx.tools.live_cua.verifier import (
    PostActionVerifier,
    PostActionVerifyResult,
    VerifyStatus,
)

__all__ = [
    "ActionRiskGate",
    "ActionTiming",
    "BufferedFrame",
    "ChangeGate",
    "ChangeGateDecision",
    "ClockAnchor",
    "ContextEvent",
    "GenerationFence",
    "LineActionStreamParser",
    "ParsedAction",
    "PostActionVerifier",
    "PostActionVerifyResult",
    "RiskDecision",
    "RiskEvaluation",
    "RollingContextBudget",
    "StreamGuard",
    "VALID_ACTION_VERBS",
    "VerifyStatus",
    "try_local_bypass",
]
