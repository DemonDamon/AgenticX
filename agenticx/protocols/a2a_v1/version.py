"""A2A-Version parsing. Empty values are treated as 0.3 per the 1.0 spec."""

from __future__ import annotations

from .errors import VersionNotSupportedError

PROTOCOL_VERSION = "1.0"


def parse_a2a_version(header: str | None, query: str | None) -> str:
    """Return Major.Minor. Missing or blank input becomes 0.3."""
    raw = (header or "").strip() or (query or "").strip()
    if raw == "":
        return "0.3"
    parts = raw.split(".")
    if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
        return f"{int(parts[0])}.{int(parts[1])}"
    return raw


def require_v1(version: str) -> None:
    """Accept only protocol 1.0. Patch is ignored by parse_a2a_version."""
    normalized = parse_a2a_version(version, None) if version else "0.3"
    if version and version.strip() in {"1", "1.0"}:
        normalized = "1.0"
    if normalized != PROTOCOL_VERSION:
        raise VersionNotSupportedError(f"A2A version {normalized} is not supported")
