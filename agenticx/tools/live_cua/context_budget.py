#!/usr/bin/env python3
"""Rolling multimodal context budget with disk-backed time-range recall.

Author: Damon Li
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Literal, Optional

ContextKind = Literal["frame", "speech", "action", "verify", "silent_tick"]


@dataclass
class ContextEvent:
    """One live CUA context event stored in memory and on disk."""

    kind: ContextKind
    timestamp_ms: int
    text: str = ""
    image_ref: Optional[str] = None
    payload: dict[str, object] = field(default_factory=dict)


class RollingContextBudget:
    """Keep a bounded active window while persisting every event to JSONL."""

    def __init__(self, max_image_frames: int = 16, storage_path: Path | str = "") -> None:
        if max_image_frames < 1:
            raise ValueError("max_image_frames must be >= 1")
        if not storage_path:
            raise ValueError("storage_path is required")
        self.max_image_frames = max_image_frames
        self.storage_path = Path(storage_path)
        self.storage_path.parent.mkdir(parents=True, exist_ok=True)
        self.active_events: list[ContextEvent] = []
        self.filtered_silent_ticks = 0

    def append(self, event: ContextEvent) -> None:
        """Persist the original event and update the active window."""
        stored = replace(event, payload=dict(event.payload))
        self._write_disk(stored)
        if stored.kind == "silent_tick":
            self.filtered_silent_ticks += 1
            return
        self.active_events.append(replace(stored, payload=dict(stored.payload)))
        self._evict_oldest_images()

    def recall_history(
        self,
        start_ms: int,
        end_ms: int,
        kinds: Optional[set[str]] = None,
    ) -> list[ContextEvent]:
        """Return disk events whose timestamps fall in the closed interval."""
        if not self.storage_path.exists():
            return []
        recalled: list[ContextEvent] = []
        with self.storage_path.open("r", encoding="utf-8") as handle:
            for line in handle:
                stripped = line.strip()
                if not stripped:
                    continue
                raw = json.loads(stripped)
                timestamp_ms = int(raw["timestamp_ms"])
                if timestamp_ms < start_ms or timestamp_ms > end_ms:
                    continue
                kind = str(raw["kind"])
                if kinds is not None and kind not in kinds:
                    continue
                recalled.append(
                    ContextEvent(
                        kind=kind,  # type: ignore[arg-type]
                        timestamp_ms=timestamp_ms,
                        text=str(raw.get("text") or ""),
                        image_ref=raw.get("image_ref"),
                        payload=dict(raw.get("payload") or {}),
                    )
                )
        return recalled

    def _evict_oldest_images(self) -> None:
        """Strip image_ref from the oldest active events until the cap holds."""
        image_indexes = [
            index
            for index, event in enumerate(self.active_events)
            if event.image_ref
        ]
        overflow = len(image_indexes) - self.max_image_frames
        if overflow <= 0:
            return
        for index in image_indexes[:overflow]:
            current = self.active_events[index]
            self.active_events[index] = replace(current, image_ref=None)

    def _write_disk(self, event: ContextEvent) -> None:
        """Append one JSON object as a single JSONL record."""
        record = asdict(event)
        with self.storage_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
