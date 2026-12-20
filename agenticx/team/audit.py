#!/usr/bin/env python3
"""Append-only audit log for team sharing (invites and bundles).

Author: Damon Li
"""

from __future__ import annotations

import json
from typing import Any, Dict

from agenticx.studio.path_guard import safe_join_under
from agenticx.team.registry import (
    TeamNotFoundError,
    TeamRegistry,
    TeamRegistryError,
    _now_iso,
)

AUDIT_CONFIG_FILE = "audit.jsonl"


class AuditWriteError(TeamRegistryError):
    code = "audit_write_failed"


def append_audit(
    registry: TeamRegistry,
    team_id: str,
    *,
    event: str,
    actor: str,
    detail: Dict[str, Any],
) -> None:
    """Append one JSON line to ``audit.jsonl`` in the team directory.

    ``detail`` is written as given; callers only put identifiers and counts in it.
    """

    line = (
        json.dumps(
            {"event": event, "actor": actor, "at": _now_iso(), "detail": detail},
            ensure_ascii=False,
            sort_keys=False,
        )
        + "\n"
    )
    if registry._team_dir(team_id) is None:
        raise TeamNotFoundError("team not found")
    path = safe_join_under(registry.root, team_id, AUDIT_CONFIG_FILE)
    try:
        with path.open("a", encoding="utf-8") as handle:
            handle.write(line)
    except OSError as exc:
        raise AuditWriteError("audit_write_failed") from exc
