#!/usr/bin/env python3
"""Append-only per-session steer input log.

Event-sourced: the last JSONL record for an id wins. Callers in the
HTTP handler and the runtime loop share one process-local instance via
``open_steer_store``. The file format is frozen by contract C-02.

Author: Damon Li
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Literal

from agenticx.utils.agx_home import agx_home

logger = logging.getLogger(__name__)

STEER_TEXT_MAX = 4000
STEER_TEXT_REJECT_STORE_MAX = 16000
STEER_QUEUE_MAX = 8
_STEER_STATES = frozenset({"queued", "applied", "returned", "failed"})
_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
_CACHE: dict[tuple[str, str], "SteerStore"] = {}
_CACHE_LOCK = threading.Lock()

SteerState = Literal["queued", "applied", "returned", "failed"]


class SteerStoreError(Exception):
    """The jsonl directory or append could not be completed."""


class SteerConflict(Exception):
    """Same id already exists with different text."""

    def __init__(self, record: "SteerRecord") -> None:
        super().__init__(record.id)
        self.record = record


class SteerQueueFull(Exception):
    """This turn already has STEER_QUEUE_MAX queued rows."""


class SteerTurnInactive(RuntimeError):
    """The target turn closed while admission was in flight."""


@dataclass
class SteerRecord:
    id: str
    turn_id: str
    text: str
    state: SteerState
    created_at: float
    updated_at: float
    applied_round: int | None = None
    error: str | None = None
    v: int = 1

    def to_dict(self) -> dict[str, Any]:
        """C-02 object. Keys and nulls stay stable for SSE data."""
        return {
            "v": 1,
            "id": self.id,
            "turn_id": self.turn_id,
            "text": self.text,
            "state": self.state,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "applied_round": self.applied_round,
            "error": self.error,
        }


def steer_id_ok(value: str) -> bool:
    """True when value matches the steer/turn id charset."""
    return bool(_ID_RE.fullmatch(str(value or "")))


def steer_feature_enabled() -> bool:
    """Runtime flag. Default True when the key is absent."""
    raw = os.environ.get("AGX_STEER_ENABLED", "").strip().lower()
    if raw in {"0", "false", "off", "no"}:
        return False
    if raw in {"1", "true", "on", "yes"}:
        return True
    try:
        from agenticx.cli.config_manager import ConfigManager

        value = ConfigManager.get_value("runtime.steer_enabled")
    except Exception:
        return True
    if value is None:
        return True
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() not in {"0", "false", "off", "no"}


def open_steer_store(session_id: str, *, root: str | Path | None = None) -> "SteerStore":
    """Return the process-cached store for (root, session_id)."""
    base = Path(root) if root is not None else agx_home() / "sessions"
    key = (str(base.resolve()), session_id)
    with _CACHE_LOCK:
        found = _CACHE.get(key)
        if found is None:
            found = SteerStore(session_id, root=base)
            _CACHE[key] = found
        return found


def reset_steer_store_cache() -> None:
    """Tests only. Close cached stores and drop them."""
    with _CACHE_LOCK:
        stores = list(_CACHE.values())
        _CACHE.clear()
    for store in stores:
        store.close()


class SteerStore:
    """Per-session steer_inputs.jsonl with an in-memory last-record index."""

    def __init__(self, session_id: str, *, root: str | Path | None = None) -> None:
        value = str(session_id or "").strip()
        if not value or value in {".", ".."} or "/" in value or "\\" in value or ".." in value:
            raise ValueError(f"invalid session_id: {session_id!r}")
        self.session_id = value
        base = Path(root) if root is not None else agx_home() / "sessions"
        self._dir = base / self.session_id
        self._path = self._dir / "steer_inputs.jsonl"
        self._lock = threading.RLock()
        self._records: dict[str, SteerRecord] = {}
        self._created: dict[str, float] = {}
        self._fh: Any = None
        self._replay()

    def close(self) -> None:
        with self._lock:
            if self._fh is not None:
                self._fh.close()
                self._fh = None

    def get(self, steer_id: str) -> SteerRecord | None:
        with self._lock:
            record = self._records.get(steer_id)
            return None if record is None else SteerRecord(**record.__dict__)

    def list_records(self, turn_id: str | None = None) -> list[SteerRecord]:
        with self._lock:
            rows = [
                SteerRecord(**record.__dict__)
                for record in self._records.values()
                if turn_id is None or record.turn_id == turn_id
            ]
        return sorted(rows, key=lambda item: (item.created_at, item.id))

    def queued_count(self, turn_id: str) -> int:
        return sum(1 for item in self.list_records(turn_id) if item.state == "queued")

    def queued_for(self, turn_id: str) -> list[SteerRecord]:
        return [item for item in self.list_records(turn_id) if item.state == "queued"]

    def accept(
        self, steer_id: str, turn_id: str, text: str,
        *, is_active: Callable[[], bool] | None = None,
    ) -> tuple[SteerRecord, bool]:
        with self._lock:
            existing = self._records.get(steer_id)
            if existing is not None:
                if existing.text != text:
                    raise SteerConflict(SteerRecord(**existing.__dict__))
                return SteerRecord(**existing.__dict__), False
            if is_active is not None and not is_active():
                raise SteerTurnInactive("turn_not_active")
            if self.queued_count(turn_id) >= STEER_QUEUE_MAX:
                raise SteerQueueFull()
            return self._append_locked(steer_id, turn_id, text, "queued", None, None), True

    def reject(
        self, steer_id: str, turn_id: str, text: str, error: str
    ) -> tuple[SteerRecord, bool]:
        with self._lock:
            existing = self._records.get(steer_id)
            if existing is not None:
                if existing.text != text:
                    raise SteerConflict(SteerRecord(**existing.__dict__))
                return SteerRecord(**existing.__dict__), False
            return self._append_locked(steer_id, turn_id, text, "failed", None, error), True

    def mark_applied(self, steer_id: str, applied_round: int) -> SteerRecord | None:
        with self._lock:
            existing = self._records.get(steer_id)
            if existing is None or existing.state != "queued":
                if existing is not None and existing.state == "applied" and existing.applied_round == applied_round:
                    return SteerRecord(**existing.__dict__)
                return None
            return self._append_locked(
                steer_id,
                existing.turn_id,
                existing.text,
                "applied",
                applied_round,
                existing.error,
            )

    def return_turn(self, turn_id: str) -> list[SteerRecord]:
        if not turn_id:
            return []
        with self._lock:
            targets = [item for item in self._records.values() if item.turn_id == turn_id and item.state == "queued"]
            return [self._return_locked(item) for item in self._ordered(targets)]

    def return_other_turns(self, active_turn_id: str) -> list[SteerRecord]:
        if not active_turn_id:
            return []
        with self._lock:
            targets = [
                item
                for item in self._records.values()
                if item.turn_id != active_turn_id and item.state == "queued"
            ]
            return [self._return_locked(item) for item in self._ordered(targets)]

    def _ordered(self, records: list[SteerRecord]) -> list[SteerRecord]:
        return sorted(records, key=lambda item: (item.created_at, item.id))

    def _return_locked(self, existing: SteerRecord) -> SteerRecord:
        return self._append_locked(
            existing.id,
            existing.turn_id,
            existing.text,
            "returned",
            existing.applied_round,
            existing.error,
        )

    def _append_locked(
        self,
        steer_id: str,
        turn_id: str,
        text: str,
        state: SteerState,
        applied_round: int | None,
        error: str | None,
    ) -> SteerRecord:
        now = time.time()
        created = self._created.get(steer_id, now)
        record = SteerRecord(
            id=steer_id,
            turn_id=turn_id,
            text=text,
            state=state,
            created_at=created,
            updated_at=now,
            applied_round=applied_round,
            error=error,
        )
        try:
            self._write(record.to_dict())
        except Exception as exc:
            raise SteerStoreError(str(exc)) from exc
        self._created.setdefault(steer_id, created)
        self._records[steer_id] = record
        return SteerRecord(**record.__dict__)

    def _write(self, payload: dict[str, Any]) -> None:
        line = (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        self._dir.mkdir(parents=True, exist_ok=True)
        if self._fh is None:
            self._fh = open(self._path, "a+b")
        # Do not concatenate an accepted steer with an interrupted final record.
        if self._fh.seek(0, os.SEEK_END) > 0:
            self._fh.seek(-1, os.SEEK_END)
            if self._fh.read(1) != b"\n":
                line = b"\n" + line
        self._fh.write(line)
        self._fh.flush()
        os.fsync(self._fh.fileno())

    def _replay(self) -> None:
        if not self._path.exists():
            return
        # Physical LF records preserve Unicode separators in valid text and
        # isolate an undecodable record without altering its bytes.
        with self._path.open("rb") as handle:
            for line in handle:
                if not line.strip():
                    continue
                try:
                    data = json.loads(line.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    logger.warning("skipping corrupt steer line session=%s", self.session_id)
                    continue
                if not isinstance(data, dict) or int(data.get("v", 1) or 1) > 1:
                    continue
                state = str(data.get("state") or "")
                if state not in _STEER_STATES:
                    continue
                steer_id = str(data.get("id") or "")
                if not steer_id:
                    continue
                created = float(data.get("created_at") or data.get("updated_at") or 0.0)
                self._created.setdefault(steer_id, created)
                self._records[steer_id] = SteerRecord(
                    id=steer_id,
                    turn_id=str(data.get("turn_id") or ""),
                    text=str(data.get("text") or ""),
                    state=state,  # type: ignore[arg-type]
                    created_at=self._created[steer_id],
                    updated_at=float(data.get("updated_at") or created),
                    applied_round=data.get("applied_round"),
                    error=data.get("error"),
                )
