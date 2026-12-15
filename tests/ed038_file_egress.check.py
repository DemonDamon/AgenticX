#!/usr/bin/env python3
"""ED-038 web_fetch: listed host, unlisted host, redirect off the list.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any, Callable

import httpx
import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credential_extension import _RedactAndReportHook
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.redaction import SecretRedactor
from agenticx.runtime.session_boundary import bind_egress_guard, unbind_egress_guard

_ALLOW = "allowed.example"
_DENY = "denied.example"
_OFF = "off-list.example"
_BODY = "ED038-ALLOW-BODY"
_LEAK = "ED038-OFFLIST-BODY"
_ALLOW_URL = "https://allowed.example/file.txt"
_DENY_URL = "https://denied.example/file.txt"
_START_URL = "https://allowed.example/start.txt"
_OFF_URL = "https://off-list.example/gone.txt"


class _Sink:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    async def append(self, events: list[dict[str, Any]]) -> None:
        self.rows.extend(events)


def _policy() -> SessionEgressPolicy:
    return SessionEgressPolicy(
        allow_domains=(_ALLOW,),
        bundle=CredentialBundle(),
        placeholders={},
    )


def _reason(host: str) -> str:
    return f"egress blocked: {host} is not in the allow list"


def _visible(host: str) -> str:
    return f"ERROR: {_reason(host)}"


def _plain(text: str) -> httpx.Response:
    return httpx.Response(
        200,
        text=text,
        headers={"content-type": "text/plain"},
    )


async def _fetch(
    monkeypatch: pytest.MonkeyPatch,
    url: str,
    handler: Callable[[httpx.Request], httpx.Response],
) -> tuple[str, list[str], SessionEgressPolicy]:
    seen: list[str] = []

    def transport(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.host or "")
        return handler(request)

    monkeypatch.setattr(
        agent_tools,
        "_httpx_transport_for_url",
        lambda _url: httpx.MockTransport(transport),
    )
    policy = _policy()
    token = bind_egress_guard(policy.to_guard())
    try:
        result = await agent_tools._tool_web_fetch({"url": url})
    finally:
        unbind_egress_guard(token)
    return result, seen, policy


async def _events(policy: SessionEgressPolicy, result: str) -> list[dict[str, Any]]:
    sink = _Sink()
    hook = _RedactAndReportHook(sink, policy, SecretRedactor({}))
    redacted = await hook.after_tool_call("web_fetch", result, None)
    assert redacted == result
    return sink.rows


def _assert_blocked_event(rows: list[dict[str, Any]], host: str) -> None:
    assert len(rows) == 1
    assert rows[0]["type"] == "session.error"
    assert rows[0]["error"] == {
        "type": "egress_blocked",
        "message": _reason(host),
        "retry_status": {"type": "exhausted"},
    }


async def test_listed_host_fetch_returns_body(monkeypatch: pytest.MonkeyPatch) -> None:
    result, seen, policy = await _fetch(
        monkeypatch,
        _ALLOW_URL,
        lambda _request: _plain(_BODY),
    )
    assert result == "\n".join(
        ["Title: (untitled)", f"URL: {_ALLOW_URL}", "", _BODY]
    )
    assert seen == [_ALLOW]
    assert policy.blocked == []
    assert await _events(policy, result) == []


async def test_unlisted_host_fetch_is_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    result, seen, policy = await _fetch(
        monkeypatch,
        _DENY_URL,
        lambda _request: _plain(_LEAK),
    )
    assert result == _visible(_DENY)
    assert _LEAK not in result
    assert seen == []
    assert policy.blocked == [(_DENY, _reason(_DENY))]
    rows = await _events(policy, result)
    assert policy.blocked == []
    _assert_blocked_event(rows, _DENY)


async def test_redirect_off_list_is_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == _ALLOW:
            return httpx.Response(302, headers={"location": _OFF_URL})
        return _plain(_LEAK)

    result, seen, policy = await _fetch(monkeypatch, _START_URL, handler)
    assert result == _visible(_OFF)
    assert _LEAK not in result
    assert _BODY not in result
    assert seen == [_ALLOW]
    assert policy.blocked == [(_OFF, _reason(_OFF))]
    rows = await _events(policy, result)
    assert policy.blocked == []
    _assert_blocked_event(rows, _OFF)
