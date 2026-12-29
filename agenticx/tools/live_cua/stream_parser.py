#!/usr/bin/env python3
"""Line-oriented action stream parser, replay guard, and local bypass.

Author: Damon Li
"""

from __future__ import annotations

import json
import re
from collections import deque
from dataclasses import dataclass, field
from typing import Deque, Optional

VALID_ACTION_VERBS = frozenset(
    {
        "click",
        "type",
        "press",
        "scroll",
        "drag",
        "highlight",
        "narrate",
        "wait",
        "done",
    }
)

_ENGLISH_CONNECTOR_RE = re.compile(r"\b(and|then|into)\b", re.IGNORECASE)

_BYPASS_PHRASES: tuple[tuple[str, str, dict[str, object]], ...] = (
    ("scroll down", "scroll", {"direction": "down"}),
    ("向下滚动", "scroll", {"direction": "down"}),
    ("scroll up", "scroll", {"direction": "up"}),
    ("向上滚动", "scroll", {"direction": "up"}),
    ("refresh", "press", {"key": "refresh"}),
    ("刷新", "press", {"key": "refresh"}),
    ("undo", "press", {"key": "undo"}),
    ("撤销", "press", {"key": "undo"}),
    ("next tab", "press", {"key": "next_tab"}),
    ("下一个标签页", "press", {"key": "next_tab"}),
)


@dataclass
class ParsedAction:
    """One parsed live CUA action emitted by the stream parser or bypass."""

    verb: str
    args: dict[str, object] = field(default_factory=dict)
    raw: str = ""
    bypass: bool = False
    seq: Optional[int] = None


class StreamGuard:
    """Detect duplicate or out-of-order stream chunks and latch closed."""

    def __init__(self, repeat_window: int = 32) -> None:
        self.tripped = False
        self.guard_error: Optional[str] = None
        self._last_seq: Optional[int] = None
        self._seen_seqs: set[int] = set()
        self._recent_chunks: Deque[str] = deque(maxlen=max(1, repeat_window))

    def accept(self, chunk: str, seq: Optional[int] = None) -> bool:
        """Return True when the chunk is safe to parse; trip on replay."""
        if self.tripped:
            return False

        if seq is not None:
            if seq in self._seen_seqs or (self._last_seq is not None and seq < self._last_seq):
                self._trip()
                return False
            self._seen_seqs.add(seq)
            self._last_seq = seq

        if chunk and chunk in self._recent_chunks:
            self._trip()
            return False
        if chunk:
            self._recent_chunks.append(chunk)
        return True

    def _trip(self) -> None:
        """Latch the guard into the tripped state."""
        self.tripped = True
        self.guard_error = "duplicate_or_out_of_order_chunk"


class LineActionStreamParser:
    """Buffer arbitrary chunks and emit ParsedAction values on complete lines."""

    def __init__(self, guard: Optional[StreamGuard] = None) -> None:
        self.guard = guard if guard is not None else StreamGuard()
        self._buffer = ""

    def feed(self, chunk: str, seq: Optional[int] = None) -> list[ParsedAction]:
        """Ingest a chunk and return every action completed by a newline."""
        if not self.guard.accept(chunk, seq=seq):
            return []

        self._buffer += chunk
        actions: list[ParsedAction] = []
        while "\n" in self._buffer:
            line, self._buffer = self._buffer.split("\n", 1)
            parsed = _parse_line(line, seq=seq)
            if parsed is not None:
                actions.append(parsed)
        return actions

    def flush(self) -> list[ParsedAction]:
        """Parse any trailing unterminated line and clear the buffer."""
        if self.guard.tripped:
            self._buffer = ""
            return []
        leftover = self._buffer
        self._buffer = ""
        parsed = _parse_line(leftover, seq=None)
        if parsed is None:
            return []
        return [parsed]


def try_local_bypass(utterance: str, app_kind: str = "generic") -> Optional[ParsedAction]:
    """Return a local action for high-frequency single-step phrases."""
    del app_kind  # Reserved for future app-specific shortcut maps.
    text = (utterance or "").strip()
    if not text:
        return None
    if _has_compound_connector(text):
        return None

    lowered = text.lower()
    for phrase, verb, args in _BYPASS_PHRASES:
        if lowered == phrase.lower() or text == phrase:
            return ParsedAction(verb=verb, args=dict(args), raw=text, bypass=True)

    find_match = re.match(r"^(?:find|查找)\s+(.+)$", text, flags=re.IGNORECASE)
    if find_match:
        query = find_match.group(1).strip()
        if query:
            return ParsedAction(
                verb="press",
                args={"key": "find", "query": query},
                raw=text,
                bypass=True,
            )
    return None


def _has_compound_connector(text: str) -> bool:
    """Return True when the utterance looks like a multi-step task."""
    if _ENGLISH_CONNECTOR_RE.search(text):
        return True
    for connector in ("然后", "并且", "再"):
        if connector in text:
            return True
    return False


def _parse_line(line: str, seq: Optional[int]) -> Optional[ParsedAction]:
    """Parse one protocol line into a ParsedAction, or None if empty/invalid."""
    stripped = line.strip()
    if not stripped:
        return None
    parts = stripped.split(None, 1)
    verb = parts[0].lower()
    if verb not in VALID_ACTION_VERBS:
        return None
    args: dict[str, object] = {}
    if len(parts) == 2:
        payload = parts[1].strip()
        if payload:
            try:
                decoded = json.loads(payload)
            except json.JSONDecodeError:
                args = {"text": payload}
            else:
                if isinstance(decoded, dict):
                    args = decoded
                else:
                    args = {"value": decoded}
    return ParsedAction(verb=verb, args=args, raw=stripped, bypass=False, seq=seq)
