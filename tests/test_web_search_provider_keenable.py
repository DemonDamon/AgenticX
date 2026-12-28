#!/usr/bin/env python3
"""Keenable web search provider (opt-in, keyed).

Author: Karl-Gustav Kallasmaa
"""

from __future__ import annotations

import json

import httpx
import pytest

from agenticx.studio.web_search import providers
from agenticx.studio.web_search.contracts import WebSearchResult, WebSearchRuntimeConfig
from agenticx.studio.web_search.service import WebSearchService, _BACKUP_PROVIDERS, _PROVIDER_EGRESS


def _mock_keenable_client(monkeypatch: pytest.MonkeyPatch, handler) -> list[httpx.Request]:
    captured: list[httpx.Request] = []

    def _search_client(host: str, *, follow_redirects: bool = False) -> httpx.Client:
        del follow_redirects
        assert host == "api.keenable.ai"

        def _wrap(request: httpx.Request) -> httpx.Response:
            captured.append(request)
            return handler(request)

        return httpx.Client(transport=httpx.MockTransport(_wrap), timeout=httpx.Timeout(5.0))

    monkeypatch.setattr(providers, "_search_client", _search_client)
    return captured


def test_search_keenable_request_and_mapping(monkeypatch: pytest.MonkeyPatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert str(request.url) == "https://api.keenable.ai/v1/search"
        assert request.headers.get("X-API-Key") == "secret"
        body = json.loads(request.content.decode())
        assert body == {"query": "typescript tips", "max_results": 3}
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "title": "Guide",
                        "url": "https://example.com/g",
                        "snippet": "short",
                        "description": "must ignore",
                    },
                    {"title": "", "url": "", "snippet": "skip"},
                ]
            },
        )

    _mock_keenable_client(monkeypatch, handler)
    hits = providers.search_keenable("secret", "typescript tips", 3, 400)
    assert hits == [
        WebSearchResult(title="Guide", url="https://example.com/g", snippet="short"),
    ]


def test_search_keenable_honors_max_results_and_snippet_truncation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        del request
        return httpx.Response(
            200,
            json={
                "results": [
                    {"title": "A", "url": "https://a.test", "snippet": "one two three four five"},
                    {"title": "B", "url": "https://b.test", "snippet": "x"},
                    {"title": "C", "url": "https://c.test", "snippet": "y"},
                ]
            },
        )

    _mock_keenable_client(monkeypatch, handler)
    hits = providers.search_keenable("k", "q", 2, 10)
    assert len(hits) == 2
    assert hits[0].url == "https://a.test"
    assert hits[0].snippet == "one two t…"
    assert hits[1].url == "https://b.test"


def test_search_keenable_without_key_makes_no_request(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    def boom(host: str, *, follow_redirects: bool = False) -> httpx.Client:
        del follow_redirects
        calls.append(host)
        raise AssertionError("HTTP client must not be created without an API key")

    monkeypatch.setattr(providers, "_search_client", boom)
    assert providers.search_keenable("", "q", 5, 200) == []
    assert providers.search_keenable("   ", "q", 5, 200) == []
    assert calls == []


def test_config_accepts_default_provider_keenable() -> None:
    cfg = WebSearchRuntimeConfig.from_merged_yaml({"default_provider": "keenable"})
    assert cfg.default_provider == "keenable"


def test_keenable_egress_registered_and_not_backup() -> None:
    assert _PROVIDER_EGRESS["keenable"] == "https://api.keenable.ai/v1/search"
    assert "keenable" not in _BACKUP_PROVIDERS


def test_duckduckgo_backup_does_not_use_keenable(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("blocked")

    def fake_keenable(*args: object) -> list[WebSearchResult]:
        del args
        raise AssertionError("keenable must not run as DuckDuckGo backup")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    # search() tries the keyless fallback chain (Bing HTML, then Firecrawl) first;
    # stub both so no live calls happen and the DuckDuckGo error still propagates.
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    monkeypatch.setattr(providers, "search_keenable", fake_keenable)
    monkeypatch.setattr(providers, "search_bocha", lambda *args: [])
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo",
            providers={"keenable": {"api_key": "k"}, "bocha": {"api_key": "b"}},
        )
    )
    with pytest.raises(RuntimeError, match="blocked"):
        svc.search("hello")


def test_selected_keenable_without_key_skips_keenable_then_falls_back_to_ddg(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    keenable_calls: list[tuple[str, str]] = []

    def track_keenable(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        del max_results, snippet_chars
        keenable_calls.append((api_key, query))
        return []

    ddg_calls: list[str] = []

    def fake_ddg(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del max_results, snippet_chars
        ddg_calls.append(query)
        return [WebSearchResult(title="ddg", url="https://ddg.test", snippet="")]

    monkeypatch.setattr(providers, "search_keenable", track_keenable)
    monkeypatch.setattr(providers, "search_duckduckgo_html", fake_ddg)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="keenable",
            providers={"keenable": {}},
        )
    )
    hits = svc.search("hello")
    assert keenable_calls == [("", "hello")]
    assert ddg_calls == ["hello"]
    assert hits[0].url == "https://ddg.test"
    assert svc.last_provider == "duckduckgo"