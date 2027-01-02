#!/usr/bin/env python3
"""Automatio web search provider (opt-in, keyed).

Author: Automatio
"""

from __future__ import annotations

import json
from typing import Any, Callable

import httpx
import pytest

from agenticx.cli import agent_tools
from agenticx.cli.config_manager import ConfigManager
from agenticx.studio.web_search import providers
from agenticx.studio.web_search.contracts import WebSearchResult, WebSearchRuntimeConfig
from agenticx.studio.web_search.service import WebSearchService, _BACKUP_PROVIDERS, _PROVIDER_EGRESS

_KEY = "test-secret-key"


def _mock_client(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> list[httpx.Request]:
    captured: list[httpx.Request] = []

    def _search_client(host: str, *, timeout: float, connect: float = 2.0) -> httpx.Client:
        del connect
        assert host == "automatio.ai"

        def _wrap(request: httpx.Request) -> httpx.Response:
            captured.append(request)
            return handler(request)

        return httpx.Client(transport=httpx.MockTransport(_wrap), timeout=httpx.Timeout(timeout))

    monkeypatch.setattr(providers, "_search_client", _search_client)
    return captured


def _mock_rows(monkeypatch: pytest.MonkeyPatch, rows: Any) -> list[httpx.Request]:
    return _mock_client(monkeypatch, lambda request: httpx.Response(200, json={"success": True, "data": {"results": rows}}))


def _service(default_provider: str = "automatio") -> WebSearchService:
    return WebSearchService(
        WebSearchRuntimeConfig(
            default_provider=default_provider,  # type: ignore[arg-type]
            providers={"automatio": {"api_key": _KEY}},
        )
    )


def test_request_and_mapping(monkeypatch: pytest.MonkeyPatch) -> None:
    requests = _mock_rows(
        monkeypatch,
        [
            {"title": "Guide", "url": "https://example.com/g", "description": "a <b>short</b> text", "date": "Jan 2, 2027"},
            {"title": None, "url": "https://example.com/untitled"},
            {"title": "no link", "url": ""},
            {"title": "script", "url": "javascript:alert(1)"},
            "not a row",
        ],
    )
    assert providers.search_automatio(f" {_KEY} ", "typescript tips", 5, 400) == [
        WebSearchResult(title="Guide", url="https://example.com/g", snippet="Jan 2, 2027 - a short text"),
        WebSearchResult(title="https://example.com/untitled", url="https://example.com/untitled", snippet=""),
    ]
    assert len(requests) == 1
    assert requests[0].method == "POST"
    assert str(requests[0].url) == _PROVIDER_EGRESS["automatio"]
    assert requests[0].headers["Authorization"] == f"Bearer {_KEY}"
    assert json.loads(requests[0].content) == {"query": "typescript tips"}


def test_honors_max_results_and_snippet_length(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_rows(monkeypatch, [{"title": str(i), "url": f"https://{i}.test", "description": "x" * 50} for i in range(4)])
    hits = providers.search_automatio(_KEY, "q", 2, 10)
    assert [hit.url for hit in hits] == ["https://0.test", "https://1.test"]
    assert all(len(hit.snippet) <= 10 for hit in hits)


def test_no_key_sends_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    requests = _mock_rows(monkeypatch, [])
    assert providers.search_automatio("", "q", 5, 200) == []
    assert providers.search_automatio("   ", "q", 5, 200) == []
    with pytest.raises(RuntimeError, match="无效字符"):
        providers.search_automatio("key with spaces", "q", 5, 200)
    assert requests == []


@pytest.mark.parametrize("status", [401, 402, 429, 500])
def test_http_errors_name_the_status_and_not_the_key(monkeypatch: pytest.MonkeyPatch, status: int) -> None:
    _mock_client(monkeypatch, lambda request: httpx.Response(status, json={"error": {"message": "private"}}))
    with pytest.raises(RuntimeError, match=str(status)) as err:
        providers.search_automatio(_KEY, "q", 5, 200)
    assert _KEY not in str(err.value)
    assert "private" not in str(err.value)


@pytest.mark.parametrize("body", [b"<html>", b"[]", b'{"data": null}', b'{"data": {"results": {}}}'])
def test_malformed_answers_raise(monkeypatch: pytest.MonkeyPatch, body: bytes) -> None:
    _mock_client(monkeypatch, lambda request: httpx.Response(200, content=body))
    with pytest.raises(RuntimeError, match="HTTP 200"):
        providers.search_automatio(_KEY, "q", 5, 200)


@pytest.mark.parametrize(
    "rows",
    [
        [{"title": "renamed field", "link": "https://example.com"}],
        [{"title": "bad link", "url": "javascript:alert(1)"}, {"title": "no link", "url": ""}],
        ["not a row", None],
    ],
)
def test_rows_that_are_all_skipped_raise(monkeypatch: pytest.MonkeyPatch, rows: list[Any]) -> None:
    _mock_rows(monkeypatch, rows)
    with pytest.raises(RuntimeError, match="无法识别.*HTTP 200"):
        providers.search_automatio(_KEY, "q", 5, 200)


def test_an_empty_result_list_is_no_hits(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_rows(monkeypatch, [])
    assert providers.search_automatio(_KEY, "q", 5, 200) == []


@pytest.mark.parametrize("error,message", [(httpx.ReadTimeout, "超时"), (httpx.ConnectError, "无法连接")])
def test_transport_errors_raise(monkeypatch: pytest.MonkeyPatch, error: type[httpx.TransportError], message: str) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise error("private detail", request=request)

    _mock_client(monkeypatch, fail)
    with pytest.raises(RuntimeError, match=message) as err:
        providers.search_automatio(_KEY, "q", 5, 200)
    assert "private detail" not in str(err.value)


def test_config_accepts_automatio_and_it_is_not_a_backup() -> None:
    assert WebSearchRuntimeConfig.from_merged_yaml({"default_provider": "automatio"}).default_provider == "automatio"
    assert "automatio" not in _BACKUP_PROVIDERS


def test_chat_falls_back_to_duckduckgo_and_the_settings_test_reports_the_error(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_client(monkeypatch, lambda request: httpx.Response(401))
    ddg = WebSearchResult(title="ddg", url="https://ddg.test", snippet="")
    monkeypatch.setattr(providers, "search_duckduckgo_html", lambda *args: [ddg])
    service = _service()
    assert service.search("hello") == [ddg]
    assert service.last_provider == "duckduckgo"
    with pytest.raises(RuntimeError, match="401"):
        service.search("hello", provider_override="automatio")


def test_egress_denial_stops_the_request(monkeypatch: pytest.MonkeyPatch) -> None:
    class Guard:
        def check(self, url: str) -> str:
            return f"egress blocked: {url}"

    requests = _mock_rows(monkeypatch, [{"title": "hit", "url": "https://example.com"}])
    monkeypatch.setattr("agenticx.studio.web_search.service.current_egress_guard", Guard)
    raw = {"default_provider": "automatio", "providers": {"automatio": {"api_key": _KEY}}}
    monkeypatch.setattr(ConfigManager, "get_value", staticmethod(lambda key: raw))
    text = agent_tools._tool_web_search({"query": "hello"})
    assert text == "ERROR: egress blocked: https://automatio.ai/api/v1/tools/web_search"
    assert requests == []


def test_duckduckgo_does_not_fall_back_to_automatio(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*args: object) -> list[WebSearchResult]:
        raise RuntimeError("ddg blocked")

    requests = _mock_rows(monkeypatch, [])
    monkeypatch.setattr(providers, "search_duckduckgo_html", blocked)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    with pytest.raises(RuntimeError, match="ddg blocked"):
        _service("duckduckgo").search("hello")
    assert requests == []
