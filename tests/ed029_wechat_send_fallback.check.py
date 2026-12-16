#!/usr/bin/env python3
"""ED-029 WeChat iLink _post_sidecar_send fallback contract.

Pins recipient/token walk order, dedupe, continue-on-failure and
stop-on-success against fake sidecar responses. Payload keys mirror
packaging/wechat-sidecar/send.go sendRequest json tags (text branch).

Author: Damon Li
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from agenticx.gateway.adapters.wechat_ilink import WeChatILinkAdapter

_SIDECAR = "http://127.0.0.1:9999"
_SEND_URL = "http://127.0.0.1:9999/send"


class _Resp:
    def __init__(
        self,
        status_code: int,
        payload: dict[str, Any] | None = None,
        text: str = "",
    ) -> None:
        self.status_code = status_code
        self._payload = payload
        self.text = text or (
            json.dumps(payload) if payload is not None else "OK"
        )

    def json(self) -> dict[str, Any]:
        if self._payload is None:
            raise ValueError("not json")
        return self._payload


class _FakeClient:
    queue: list[_Resp] = []
    posts: list[tuple[str, dict[str, Any]]] = []

    def __init__(self, *args: object, **kwargs: object) -> None:
        pass

    async def __aenter__(self) -> "_FakeClient":
        return self

    async def __aexit__(self, *args: object) -> None:
        return None

    async def post(self, url: str, json: dict[str, Any]) -> _Resp:
        _FakeClient.posts.append((url, dict(json)))
        return _FakeClient.queue.pop(0)


def _install(
    monkeypatch: pytest.MonkeyPatch, queue: list[_Resp]
) -> WeChatILinkAdapter:
    _FakeClient.queue = list(queue)
    _FakeClient.posts = []
    monkeypatch.setattr(
        "agenticx.gateway.adapters.wechat_ilink.httpx.AsyncClient",
        _FakeClient,
    )
    return WeChatILinkAdapter(sidecar_url=_SIDECAR)


def _route_pairs() -> list[tuple[str, str]]:
    return [
        (payload["recipient"], payload["context_token"])
        for _url, payload in _FakeClient.posts
    ]


async def test_fallback_walks_recipients_then_tokens_and_stops_at_ok(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(
        monkeypatch,
        [_Resp(503, text="down"), _Resp(200, {"ok": False}), _Resp(200, {"ok": True})],
    )
    result = await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="ctx",
        sender="wx-user",
        session_id="sess-1",
        group_id="grp-1",
        timeout=5.0,
        kind="text",
    )
    assert result is None
    assert [url for url, _p in _FakeClient.posts] == [_SEND_URL] * 3
    assert _route_pairs() == [
        ("grp-1", "ctx"),
        ("grp-1", ""),
        ("sess-1", "ctx"),
    ]
    for _url, payload in _FakeClient.posts:
        assert set(payload) == {"text", "context_token", "recipient"}
        assert payload["text"] == "你好"
    assert _FakeClient.queue == []


async def test_fallback_dedupes_recipients_and_sends_empty_token_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(monkeypatch, [_Resp(200, {"ok": True})])
    await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="",
        sender="wx-user",
        session_id="wx-user",
        group_id="wx-user",
        timeout=5.0,
        kind="text",
    )
    assert _route_pairs() == [("wx-user", "")]


async def test_all_combos_failing_returns_none_without_raising(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(
        monkeypatch,
        [_Resp(503, text="down")] * 6,
    )
    result = await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="ctx",
        sender="wx-user",
        session_id="sess-1",
        group_id="grp-1",
        timeout=5.0,
        kind="text",
    )
    assert result is None
    assert _route_pairs() == [
        ("grp-1", "ctx"),
        ("grp-1", ""),
        ("sess-1", "ctx"),
        ("sess-1", ""),
        ("wx-user", "ctx"),
        ("wx-user", ""),
    ]


async def test_non_json_success_response_stops_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = _install(monkeypatch, [_Resp(200)])
    await adapter._post_sidecar_send(
        _SIDECAR,
        extra={"text": "你好"},
        context_token="ctx",
        sender="wx-user",
        session_id="sess-1",
        group_id="grp-1",
        timeout=5.0,
        kind="text",
    )
    assert _route_pairs() == [("grp-1", "ctx")]
