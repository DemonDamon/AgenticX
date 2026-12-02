#!/usr/bin/env python3
"""Shared retry ceiling for managed work items.

Author: Damon Li
"""

from __future__ import annotations

import os

_DEFAULT = 3


def resolve_work_max_attempts(explicit: int | None = None) -> int:
    """Return a retry ceiling in ``1..10``. Env wins when ``explicit`` is omitted."""
    raw: object = explicit
    if raw is None:
        raw = os.environ.get("MA_RUNTIME_WORK_MAX_ATTEMPTS", str(_DEFAULT))
    try:
        value = int(raw)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        value = _DEFAULT
    if value < 1:
        return 1
    if value > 10:
        return 10
    return value
