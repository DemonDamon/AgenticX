#!/usr/bin/env python3
"""Epoch check for session writes that must still own the Redis lock.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any

_FENCE_LUA = """
local current = redis.call('GET', KEYS[1])
if current == false then return 0 end
if current == ARGV[1] then return 1 end
return 0
"""

_tokens: dict[str, str] = {}


class FencedWriteError(RuntimeError):
    """The session lock epoch no longer matches this process."""


def bind_session_fence(session_id: str, token: str) -> None:
    text = str(token or "").strip()
    if text:
        _tokens[str(session_id)] = text


def clear_session_fence(session_id: str) -> None:
    _tokens.pop(str(session_id), None)


def fence_token(session_id: str) -> str | None:
    return _tokens.get(str(session_id))


async def lock_token_matches(client: Any, key: str, token: str) -> bool:
    """Compare the live lock with Lua. A missing EVAL command falls back to GET."""
    try:
        result = await client.eval(_FENCE_LUA, 1, key, token)
        return int(result or 0) == 1
    except Exception as exc:
        message = str(exc).lower()
        if "eval" not in message and "unknown command" not in message:
            raise
        current = await client.get(key)
        if isinstance(current, bytes):
            current = current.decode("utf-8", errors="replace")
        return str(current or "") == token
