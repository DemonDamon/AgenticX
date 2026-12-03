#!/usr/bin/env python3
"""Stable assistant message identity for snapshot replacement.

Author: Damon Li
"""

from __future__ import annotations

import uuid
from typing import Any


def stamp_assistant_metadata(
    metadata: dict[str, Any],
    *,
    turn_id: str,
    attempt: int,
    kind: str,
) -> dict[str, Any]:
    """Fill message_id, attempt, and revision on one chat-history row.

    Final, interrupted, and loop-stop rows share ``msg_<turn_id>``.
    A tool-round preface uses ``msg_<turn_id>:<attempt>``.
    A group member row gets a fresh id.
    """
    turn = str(turn_id or "").strip() or "turn"
    attempt_n = max(1, int(attempt or 1))
    if kind == "member":
        message_id = f"msg_{uuid.uuid4().hex}"
    elif kind == "preface":
        message_id = f"msg_{turn}:{attempt_n}"
    else:
        message_id = f"msg_{turn}"
    metadata["message_id"] = message_id
    metadata["attempt"] = attempt_n
    previous = metadata.get("revision")
    metadata["revision"] = int(previous) + 1 if isinstance(previous, int) and not isinstance(previous, bool) else 1
    return metadata
