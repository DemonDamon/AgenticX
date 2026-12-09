#!/usr/bin/env python3
"""Durable client_turn_id admission log.

Author: Damon Li
"""

from __future__ import annotations

import json
import os
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agenticx.studio.path_guard import safe_join_under

_MAX_ROWS = 500


@dataclass(frozen=True)
class AdmissionDecision:
    duplicate: bool = False
    turn_id: str | None = None
    status_code: int | None = None
    detail: str | None = None


def _safe_session_id(session_id: str) -> str | None:
    """Reject a session id that is not one path segment under the sessions root."""
    text = str(session_id or "").strip()
    if not text or text in {".", ".."} or "/" in text or "\\" in text or ".." in text:
        return None
    return text


def _path(root: str | Path, session_id: str) -> Path:
    sid = _safe_session_id(session_id)
    if sid is None:
        raise ValueError(f"invalid session_id: {session_id!r}")
    return safe_join_under(root, sid, "turn_admissions.jsonl")


def _read_rows(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(item, dict) and item.get("v") == 1:
            rows.append(item)
    return rows[-_MAX_ROWS:]


def _write_rows(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows[-_MAX_ROWS:])
    tmp = path.with_suffix(".jsonl.tmp")
    with tmp.open("w", encoding="utf-8") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def admit_client_turn(
    *,
    sessions_root: str | Path,
    session_id: str,
    client_turn_id: str,
    input_digest: str,
    posture: str,
    memory: Any | None = None,
) -> AdmissionDecision:
    """Admit one client turn. File failure is 503 in strict and memory-only in legacy."""
    ctid = str(client_turn_id or "").strip()
    if not ctid:
        return AdmissionDecision()
    if _safe_session_id(session_id) is None:
        return AdmissionDecision(status_code=400, detail="invalid session_id")
    path = _path(sessions_root, session_id)
    try:
        rows = _read_rows(path)
        for row in reversed(rows):
            if str(row.get("client_turn_id") or "") != ctid:
                continue
            if str(row.get("input_digest") or "") == input_digest:
                return AdmissionDecision(duplicate=True, turn_id=str(row.get("turn_id") or ""))
            return AdmissionDecision(status_code=409, detail="client_turn_id_conflict")
        turn_id = uuid.uuid4().hex
        rows.append(
            {
                "v": 1,
                "client_turn_id": ctid,
                "turn_id": turn_id,
                "input_digest": input_digest,
                "admitted_at": time.time(),
            }
        )
        _write_rows(path, rows)
    except OSError:
        if str(posture or "") != "legacy":
            return AdmissionDecision(status_code=503, detail="admission_unavailable")
        seen = memory
        if seen is not None and ctid in seen:
            return AdmissionDecision(duplicate=True)
        if seen is not None:
            seen.append(ctid)
        return AdmissionDecision()
    if memory is not None and ctid not in memory:
        memory.append(ctid)
    return AdmissionDecision(turn_id=turn_id)
