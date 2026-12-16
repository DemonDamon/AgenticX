#!/usr/bin/env python3
"""ED-041 browser open: listed host, unlisted host, private host.

Pins the browser-navigation egress behaviour: when a SessionEgressPolicy
guard is bound, an unlisted public host is refused BEFORE any browser
profile is bound or the bridge is called, and the denial is recorded in
policy.blocked so _RedactAndReportHook emits session.error egress_blocked.
Listed hosts (and every host under an empty allow list, and with no guard
bound) open the bridge exactly once. A private literal is still refused
before the bridge by the public-URL (SSRF) guard.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credential_extension import _RedactAndReportHook
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.redaction import SecretRedactor
from agenticx.runtime.session_boundary import bind_egress_guard, unbind_egress_guard
from agenticx.tools.near_browser import url_guard

_ALLOW = "allowed.example"
_DENY = "denied.example"
_ALLOW_URL = "https://allowed.example/page"
_DENY_URL = "https://denied.example/page"
_PRIVATE_URL = "http://127.0.0.1/admin"
_PRIVATE_ERROR = "ERROR: 不允许访问内网地址或非公网目标"
_DENY_REASON = "egress blocked: denied.example is not in the allow list"
_PUBLIC_ANSWER = "93.184.216.34"
_SESSION_ID = "sess-ed041"


class _Session:
    _session_id = _SESSION_ID
    session_id = _SESSION_ID


class _Sink:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    async def append(self, events: list[dict[str, Any]]) -> None:
        self.rows.extend(events)


def _policy(allow_domains: tuple[str, ...] = (_ALLOW,)) -> SessionEgressPolicy:
    return SessionEgressPolicy(
        allow_domains=allow_domains,
        bundle=CredentialBundle(),
        placeholders={},
    )


def _public_resolve(_hostname: str) -> list[str]:
    return [_PUBLIC_ANSWER]


async def _open(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    url: str,
    *,
    policy: SessionEgressPolicy | None = None,
    bind: bool = True,
) -> tuple[str, list[tuple[str, dict[str, Any]]], SessionEgressPolicy]:
    monkeypatch.setenv("AGX_SESSIONS_ROOT", str(tmp_path))
    monkeypatch.setattr(url_guard, "_default_resolve", _public_resolve)
    calls: list[tuple[str, dict[str, Any]]] = []

    async def fake_http(_session: Any, action: str, payload: Any = None, *, timeout_sec: float) -> str:
        calls.append((action, dict(payload or {})))
        return json.dumps({"ok": True, "url": (payload or {}).get("url")})

    monkeypatch.setattr(agent_tools, "_tool_near_browser_http", fake_http)
    resolved_policy = policy if policy is not None else _policy()
    if bind:
        token = bind_egress_guard(resolved_policy.to_guard())
        try:
            result = await agent_tools._tool_near_browser_open({"url": url}, _Session())
        finally:
            unbind_egress_guard(token)
    else:
        result = await agent_tools._tool_near_browser_open({"url": url}, _Session())
    return result, calls, resolved_policy


async def _events(policy: SessionEgressPolicy, result: str) -> list[dict[str, Any]]:
    sink = _Sink()
    hook = _RedactAndReportHook(sink, policy, SecretRedactor({}))
    redacted = await hook.after_tool_call("near_browser_open", result, None)
    assert redacted == result
    return sink.rows


def _profile_path(tmp_path: Path) -> Path:
    return tmp_path / _SESSION_ID / "browser_profile.json"


async def test_listed_public_host_open_reaches_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    result, calls, policy = await _open(monkeypatch, tmp_path, _ALLOW_URL)
    profile_id = json.loads(result)["profile_id"]
    assert profile_id
    assert json.loads(result) == {
        "ok": True,
        "url": _ALLOW_URL,
        "profile_id": profile_id,
    }
    assert calls == [("open", {"url": _ALLOW_URL, "profile_id": profile_id})]
    assert _profile_path(tmp_path).exists()
    assert policy.blocked == []
    assert await _events(policy, result) == []


async def test_unlisted_public_host_blocked_before_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # The guard itself refuses this host; the browser-open entry must ask it
    # before binding a profile or calling the bridge.
    fresh = _policy()
    assert fresh.check(_DENY_URL) == _DENY_REASON

    result, calls, policy = await _open(monkeypatch, tmp_path, _DENY_URL)
    assert result == f"ERROR: {_DENY_REASON}"
    assert calls == []
    assert not _profile_path(tmp_path).exists()
    assert policy.blocked == [(_DENY, _DENY_REASON)]

    rows = await _events(policy, result)
    assert len(rows) == 1
    assert rows[0]["type"] == "session.error"
    assert rows[0]["error"]["type"] == "egress_blocked"
    assert rows[0]["error"]["message"] == _DENY_REASON


async def test_private_host_blocked_before_bridge_without_egress_event(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    result, calls, policy = await _open(monkeypatch, tmp_path, _PRIVATE_URL)
    assert result == _PRIVATE_ERROR
    assert "egress blocked" not in result
    assert calls == []
    assert policy.blocked == []
    assert await _events(policy, result) == []


async def test_bound_empty_allow_list_allows_unlisted_host(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # SessionEgressPolicy.check: an empty allow list means no restriction.
    result, calls, policy = await _open(
        monkeypatch, tmp_path, _DENY_URL, policy=_policy(())
    )
    profile_id = json.loads(result)["profile_id"]
    assert profile_id
    assert json.loads(result) == {
        "ok": True,
        "url": _DENY_URL,
        "profile_id": profile_id,
    }
    assert calls == [("open", {"url": _DENY_URL, "profile_id": profile_id})]
    assert policy.blocked == []
    assert await _events(policy, result) == []


async def test_unbound_guard_leaves_unlisted_host_unchanged(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Personal mode: no guard bound, behaviour is exactly as before.
    result, calls, policy = await _open(monkeypatch, tmp_path, _DENY_URL, bind=False)
    profile_id = json.loads(result)["profile_id"]
    assert profile_id
    assert json.loads(result) == {
        "ok": True,
        "url": _DENY_URL,
        "profile_id": profile_id,
    }
    assert calls == [("open", {"url": _DENY_URL, "profile_id": profile_id})]
    assert policy.blocked == []
