#!/usr/bin/env python3
"""Path normalization and root-containment guards for Studio persistence.

Author: Damon Li
"""

from __future__ import annotations

import os
import re
from pathlib import Path

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")


def safe_path_segment(
    value: object,
    *,
    label: str = "segment",
    strict_id: bool = False,
) -> str:
    """Validate that ``value`` is a single non-traversing path segment."""
    seg = str(value or "").strip()
    if (
        not seg
        or seg in (".", "..")
        or "/" in seg
        or "\\" in seg
        or ".." in seg
        or any(ch in seg for ch in ("\x00", "\n", "\r"))
    ):
        raise ValueError(f"invalid {label}: {value!r}")
    if strict_id and not _SAFE_ID_RE.fullmatch(seg):
        raise ValueError(f"invalid {label}: {value!r}")
    return seg


def safe_join_under(
    root: str | Path,
    *segments: object,
    strict_id: bool = False,
) -> Path:
    """Join ``segments`` under ``root`` and verify containment via normpath.

    Uses the ``normpath`` + ``startswith(root_abs + os.sep)`` barrier so both
    runtime execution and static analysis can prove the resulting path cannot
    escape ``root``.
    """
    if not segments:
        raise ValueError("at least one path segment is required")
    root_abs = os.path.abspath(str(root))
    clean_segs = [safe_path_segment(seg, strict_id=strict_id) for seg in segments]
    joined = os.path.normpath(os.path.join(root_abs, *clean_segs))
    if not joined.startswith(root_abs + os.sep):
        raise ValueError("path escapes root directory")
    return Path(joined)
