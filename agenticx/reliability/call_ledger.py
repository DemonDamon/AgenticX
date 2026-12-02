#!/usr/bin/env python3
"""Append-only per-session ledger for tool-call identity.

Author: Damon Li
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any, Literal

from agenticx.reliability.call_identity import (
    canonical_call_key,
    diff_canonical_fields,
)
from agenticx.reliability.errors import LedgerCorruptError, ToolCallIdentityError
from agenticx.utils.agx_home import agx_home

logger = logging.getLogger(__name__)

CallState = Literal["dispatched", "completed", "failed", "unknown"]
_LEDGER_SUFFIX = re.compile(r"^[0-9a-f]{8}$")


class Verdict(str, Enum):
    FRESH = "fresh"
    REPLAY_SKIP = "replay_skip"
    AMBIGUOUS = "ambiguous"
    IDENTITY_CONFLICT = "identity_conflict"


@dataclass
class CallRecord:
    call_id: str
    canonical_key: str
    tool_name: str
    state: CallState
    dispatched_at: float
    completed_at: float | None = None
    result_digest: str | None = None
    result_payload: str | None = None
    error: str | None = None
    replay_safety: str = "unknown"
    arguments: Any = field(default=None)
    reconciled: bool = False
    applied: bool = False
    applied_round: int | None = None
    execution_id: str | None = None
    tool_call_id: str | None = None
    unknown_reason: str | None = None


@dataclass
class Reconciliation:
    verdict: Verdict
    record: CallRecord | None = None
    replay_result: str | None = None


def _validate_session_id(session_id: str) -> str:
    value = str(session_id or "").strip()
    if (
        not value
        or value in {".", ".."}
        or "/" in value
        or "\\" in value
        or ".." in value
    ):
        raise ValueError(f"invalid session_id: {session_id!r}")
    return value


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class CallLedger:
    """Per-session append-only ledger of dispatched tool calls."""

    def __init__(
        self,
        session_id: str,
        *,
        root: str | Path | None = None,
        max_inline_result_bytes: int = 65536,
    ) -> None:
        self.session_id = _validate_session_id(session_id)
        parent = Path(root) if root is not None else agx_home() / "sessions"
        self._dir = parent / self.session_id
        self._path = self._dir / "call_ledger.jsonl"
        self.max_inline_result_bytes = max_inline_result_bytes
        self._lock = threading.RLock()
        self._records: dict[str, CallRecord] = {}
        self._fh: Any = None
        self._replay_existing()

    @classmethod
    def load(cls, session_id: str, *, root: str | Path | None = None) -> "CallLedger":
        """Rebuild in-memory index by replaying the JSONL file."""
        return cls(session_id, root=root)

    def close(self) -> None:
        with self._lock:
            if self._fh is not None:
                self._fh.close()
                self._fh = None

    def lookup(self, call_id: str) -> CallRecord | None:
        with self._lock:
            record = self._records.get(call_id)
            if record is None:
                return None
            return CallRecord(**record.__dict__)

    def pending_call_ids(self) -> tuple[str, ...]:
        with self._lock:
            return tuple(
                call_id
                for call_id, record in self._records.items()
                if record.state == "dispatched"
            )

    def record_dispatch(
        self,
        call_id: str,
        tool_name: str,
        arguments: Any,
        *,
        replay_safety: str = "unknown",
        execution_id: str | None = None,
        tool_call_id: str | None = None,
    ) -> CallRecord:
        exec_id = execution_id or None
        provider_id = str(tool_call_id or "") or None
        record = CallRecord(
            call_id=str(call_id),
            canonical_key=canonical_call_key(tool_name, arguments),
            tool_name=tool_name,
            state="dispatched",
            dispatched_at=time.time(),
            replay_safety=replay_safety,
            arguments=arguments,
            execution_id=exec_id,
            tool_call_id=provider_id,
        )
        payload: dict[str, Any] = {
            "v": 1,
            "op": "dispatch",
            "ts": record.dispatched_at,
            "call_id": record.call_id,
            "canonical_key": record.canonical_key,
            "tool_name": record.tool_name,
            "state": record.state,
            "dispatched_at": record.dispatched_at,
            "replay_safety": record.replay_safety,
            "arguments": arguments,
        }
        if exec_id:
            payload["execution_id"] = exec_id
        if provider_id:
            payload["tool_call_id"] = provider_id
        self._append(payload)
        with self._lock:
            self._records[record.call_id] = record
        return record

    def record_result(self, call_id: str, result: str, *, success: bool = True) -> None:
        if success:
            payload, digest = self._store_result(result)
            completed_at = time.time()
            self._append(
                {
                    "v": 1,
                    "op": "result",
                    "ts": completed_at,
                    "call_id": call_id,
                    "state": "completed",
                    "completed_at": completed_at,
                    "result_digest": digest,
                    "result_payload": payload,
                    "error": None,
                }
            )
            with self._lock:
                record = self._records.get(call_id)
                if record is None:
                    return
                record.state = "completed"
                record.completed_at = completed_at
                record.result_digest = digest
                record.result_payload = payload
                record.error = None
                record.unknown_reason = None
            return
        self.record_failure(call_id, result)

    def record_failure(self, call_id: str, error: str) -> None:
        completed_at = time.time()
        self._append(
            {
                "v": 1,
                "op": "failure",
                "ts": completed_at,
                "call_id": call_id,
                "state": "failed",
                "completed_at": completed_at,
                "error": error,
            }
        )
        with self._lock:
            record = self._records.get(call_id)
            if record is None:
                return
            record.state = "failed"
            record.completed_at = completed_at
            record.error = error
            record.result_payload = None
            record.unknown_reason = None

    def record_unknown(self, call_id: str, reason: str) -> bool:
        """Append an unknown op once. Return True only when a line was written."""
        text = str(reason or "").strip()
        if not text:
            raise ValueError("unknown reason is required")
        text = text[:500]
        with self._lock:
            record = self._records.get(str(call_id))
            if record is None or record.state != "dispatched":
                return False
        self._append(
            {
                "v": 1,
                "op": "unknown",
                "ts": time.time(),
                "call_id": str(call_id),
                "reason": text,
                "state": "unknown",
            }
        )
        with self._lock:
            current = self._records.get(str(call_id))
            if current is not None and current.state == "dispatched":
                current.state = "unknown"
                current.unknown_reason = text
        return True

    def mark_applied(self, call_id: str, round_idx: int) -> bool:
        """Append applied once. Idempotent. True only when this call wrote the line."""
        if isinstance(round_idx, bool) or not isinstance(round_idx, int) or round_idx < 0:
            return False
        with self._lock:
            record = self._records.get(str(call_id))
            if (
                record is None
                or record.state not in ("completed", "failed")
                or record.applied
            ):
                return False
        self._append(
            {
                "v": 1,
                "op": "applied",
                "ts": time.time(),
                "call_id": str(call_id),
                "round_idx": round_idx,
            }
        )
        with self._lock:
            current = self._records.get(str(call_id))
            if current is not None and not current.applied:
                current.applied = True
                current.applied_round = round_idx
        return True

    def may_apply(self, call_id: str) -> bool:
        rec = self.lookup(call_id)
        return bool(
            rec is not None
            and rec.state == "completed"
            and rec.result_payload is not None
            and not rec.applied
        )

    def find_for_tool_call(
        self, *, execution_id: str, tool_call_id: str
    ) -> CallRecord | None:
        """Return a copy of the newest matching record, or None."""
        with self._lock:
            if execution_id:
                matched = [
                    record
                    for record in self._records.values()
                    if record.execution_id == execution_id
                ]
                if matched:
                    best = max(matched, key=lambda item: item.dispatched_at)
                    return CallRecord(**best.__dict__)
            needle = str(tool_call_id or "")
            if not needle:
                return None
            legacy = []
            for record in self._records.values():
                if record.call_id == needle:
                    legacy.append(record)
                    continue
                prefix = needle + ":"
                if record.call_id.startswith(prefix) and _LEDGER_SUFFIX.fullmatch(
                    record.call_id[len(prefix) :]
                ):
                    legacy.append(record)
            if not legacy:
                return None
            best = max(legacy, key=lambda item: item.dispatched_at)
            return CallRecord(**best.__dict__)

    def reconcile(self, call_id: str, tool_name: str, arguments: Any) -> Reconciliation:
        key = canonical_call_key(tool_name, arguments)
        rec = self.lookup(call_id)
        if rec is None:
            return Reconciliation(verdict=Verdict.FRESH)
        if rec.canonical_key != key:
            raise ToolCallIdentityError(
                call_id,
                recorded_key=rec.canonical_key,
                incoming_key=key,
                changed_fields=diff_canonical_fields(rec.arguments, arguments),
            )
        if rec.state == "unknown":
            return Reconciliation(verdict=Verdict.AMBIGUOUS, record=rec)
        if rec.state == "completed" and rec.result_payload is not None:
            if rec.applied:
                return Reconciliation(
                    verdict=Verdict.AMBIGUOUS, record=rec, replay_result=None
                )
            return Reconciliation(
                verdict=Verdict.REPLAY_SKIP,
                record=rec,
                replay_result=rec.result_payload,
            )
        if rec.state == "failed":
            return Reconciliation(verdict=Verdict.FRESH, record=rec)
        return Reconciliation(verdict=Verdict.AMBIGUOUS, record=rec)

    def reconcile_safe(
        self, call_id: str, tool_name: str, arguments: Any
    ) -> Reconciliation:
        """Like reconcile() but returns IDENTITY_CONFLICT instead of raising."""
        try:
            return self.reconcile(call_id, tool_name, arguments)
        except ToolCallIdentityError:
            return Reconciliation(
                verdict=Verdict.IDENTITY_CONFLICT,
                record=self.lookup(call_id),
            )

    def find_prior_by_canonical_key(
        self,
        canonical_key: str,
        *,
        dispatched_before: float,
        max_age_seconds: float,
        now: float | None = None,
    ) -> CallRecord | None:
        """Latest unreconciled record with this key dispatched before a cutoff.

        ``dispatched``, ``unknown``, and ``completed`` records qualify; ``failed``
        ones never block a retry.
        """
        current = time.time() if now is None else now
        best: CallRecord | None = None
        with self._lock:
            for record in self._records.values():
                if record.canonical_key != canonical_key:
                    continue
                if record.reconciled:
                    continue
                if record.state not in ("dispatched", "completed", "unknown"):
                    continue
                if record.dispatched_at >= dispatched_before:
                    continue
                if current - record.dispatched_at > max_age_seconds:
                    continue
                if best is None or record.dispatched_at > best.dispatched_at:
                    best = record
            return CallRecord(**best.__dict__) if best is not None else None

    def mark_reconciled(self, call_id: str, note: str = "") -> None:
        """Consume a prior record so the same call is not intercepted twice."""
        self._append(
            {
                "v": 1,
                "op": "reconciled",
                "ts": time.time(),
                "call_id": call_id,
                "note": note[:200],
            }
        )
        with self._lock:
            record = self._records.get(call_id)
            if record is not None:
                record.reconciled = True

    def _store_result(self, result: str) -> tuple[str | None, str]:
        text = str(result)
        digest = _digest(text)
        encoded = text.encode("utf-8")
        if len(encoded) > self.max_inline_result_bytes:
            return None, digest
        return text, digest

    def _append(self, payload: dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        with self._lock:
            self._dir.mkdir(parents=True, exist_ok=True)
            if self._fh is None:
                self._fh = open(self._path, "a", encoding="utf-8")
            self._fh.write(line + "\n")
            self._fh.flush()
            os.fsync(self._fh.fileno())

    def _replay_existing(self) -> None:
        if not self._path.exists():
            return
        raw = self._path.read_text(encoding="utf-8")
        if not raw.strip():
            return
        parsed_any = False
        usable = False
        for line in raw.splitlines():
            if not line.strip():
                continue
            try:
                data = json.loads(line)
            except json.JSONDecodeError:
                logger.warning("skipping corrupt ledger line session=%s", self.session_id)
                continue
            parsed_any = True
            if not isinstance(data, dict):
                continue
            version = int(data.get("v", 1) or 1)
            if version > 1:
                logger.warning(
                    "skipping ledger line with schema v=%s session=%s",
                    version,
                    self.session_id,
                )
                continue
            if self._apply_line(data):
                usable = True
        if not parsed_any and raw.strip():
            raise LedgerCorruptError(
                f"ledger file is unparseable: {self._path}"
            )
        _ = usable

    def _apply_line(self, data: dict[str, Any]) -> bool:
        op = str(data.get("op", "") or "")
        call_id = str(data.get("call_id", "") or "")
        if not call_id:
            return False
        if op == "dispatch":
            self._records[call_id] = CallRecord(
                call_id=call_id,
                canonical_key=str(data.get("canonical_key", "") or ""),
                tool_name=str(data.get("tool_name", "") or ""),
                state="dispatched",
                dispatched_at=float(data.get("dispatched_at", data.get("ts", 0.0)) or 0.0),
                replay_safety=str(data.get("replay_safety", "unknown") or "unknown"),
                arguments=data.get("arguments"),
                execution_id=str(data.get("execution_id") or "") or None,
                tool_call_id=str(data.get("tool_call_id") or "") or None,
            )
            return True
        record = self._records.get(call_id)
        if record is None:
            return False
        if op == "result":
            record.state = "completed"
            record.completed_at = float(
                data.get("completed_at", data.get("ts", 0.0)) or 0.0
            )
            record.result_digest = (
                str(data["result_digest"]) if data.get("result_digest") else None
            )
            payload = data.get("result_payload")
            record.result_payload = str(payload) if payload is not None else None
            record.error = None
            record.unknown_reason = None
            return True
        if op == "failure":
            record.state = "failed"
            record.completed_at = float(
                data.get("completed_at", data.get("ts", 0.0)) or 0.0
            )
            record.error = str(data.get("error", "") or "")
            record.result_payload = None
            record.unknown_reason = None
            return True
        if op == "reconciled":
            record.reconciled = True
            return True
        if op == "unknown":
            if record.state in ("dispatched", "unknown"):
                record.state = "unknown"
                record.unknown_reason = str(data.get("reason") or "")
            return True
        if op == "applied":
            record.applied = True
            if record.applied_round is None:
                raw_round = data.get("round_idx")
                if isinstance(raw_round, int) and not isinstance(raw_round, bool):
                    record.applied_round = raw_round
            return True
        return False
