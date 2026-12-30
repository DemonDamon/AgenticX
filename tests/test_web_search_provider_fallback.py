#!/usr/bin/env python3
"""DuckDuckGo bot-wall detection and keyed-provider backup.

Author: Damon Li
"""

from __future__ import annotations

import pytest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.cli import agent_tools
from agenticx.cli.config_manager import ConfigManager
from agenticx.cli.studio import StudioSession
from agenticx.studio.web_search import providers, register_web_search_routes
from agenticx.studio.web_search.contracts import WebSearchResult, WebSearchRuntimeConfig
from agenticx.studio.web_search.service import WebSearchService

_HIT = WebSearchResult(title="hit", url="https://example.com/a", snippet="snippet")


def test_challenge_detector_ignores_ordinary_result_text() -> None:
    page = "<html><body>Unfortunately this research challenge remains open.</body></html>"
    assert providers._looks_like_ddg_challenge(200, page) is False
    assert providers._looks_like_ddg_challenge(202, page) is True
    assert providers._looks_like_ddg_challenge(200, '<script src="anomaly.js"></script>') is True
    assert providers._looks_like_ddg_challenge(200, "Unfortunately, bots use DuckDuckGo too.") is True


def test_duckduckgo_runtime_failure_uses_configured_bocha(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("DuckDuckGo 要求人机验证")

    bocha_calls: list[tuple[str, str]] = []

    def fake_bocha(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        del max_results, snippet_chars
        bocha_calls.append((api_key, query))
        return [_HIT]

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    monkeypatch.setattr(providers, "search_bocha", fake_bocha)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo",
            providers={"bocha": {"api_key": "k"}},
        )
    )
    assert svc.search("hello") == [_HIT]
    assert bocha_calls == [("k", "hello")]
    assert svc.last_provider == "bocha"


def test_duckduckgo_failure_without_backup_keeps_the_original_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("DuckDuckGo 要求人机验证")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    svc = WebSearchService(WebSearchRuntimeConfig(default_provider="duckduckgo"))
    with pytest.raises(RuntimeError, match="人机验证"):
        svc.search("hello")


def test_explicit_duckduckgo_probe_does_not_use_backup(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("blocked")

    def fake_bocha(*args: object) -> list[WebSearchResult]:
        del args
        raise AssertionError("backup must not run for an explicit provider probe")

    def fake_bing_html(*args: object) -> list[WebSearchResult]:
        del args
        raise AssertionError("free bing fallback must not run for an explicit provider probe")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bocha", fake_bocha)
    monkeypatch.setattr(providers, "search_bing_html", fake_bing_html)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo",
            providers={"bocha": {"api_key": "k"}},
        )
    )
    with pytest.raises(RuntimeError, match="blocked"):
        svc.search("hello", provider_override="duckduckgo")


def test_explicit_serper_probe_does_not_fall_back_to_duckduckgo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ddg_calls: list[str] = []

    def fake_ddg(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del max_results, snippet_chars
        ddg_calls.append(query)
        return [_HIT]

    monkeypatch.setattr(providers, "search_serper", lambda *args: [])
    monkeypatch.setattr(providers, "search_duckduckgo_html", fake_ddg)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="serper",
            providers={"serper": {"api_key": "bad"}},
        )
    )
    assert svc.search("hello", provider_override="serper") == []
    assert ddg_calls == []
    assert svc.last_provider == "serper"


def test_chat_search_still_falls_back_when_serper_returns_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ddg_calls: list[str] = []

    def fake_ddg(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del max_results, snippet_chars
        ddg_calls.append(query)
        return [_HIT]

    monkeypatch.setattr(providers, "search_serper", lambda *args: [])
    monkeypatch.setattr(providers, "search_duckduckgo_html", fake_ddg)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="serper",
            providers={"serper": {"api_key": "k"}},
        )
    )
    assert svc.search("hello") == [_HIT]
    assert ddg_calls == ["hello"]
    assert svc.last_provider == "duckduckgo"


def test_settings_probe_reports_failure_when_selected_provider_returns_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw = {"default_provider": "serper", "providers": {"serper": {"api_key": "bad"}}}
    monkeypatch.setattr(ConfigManager, "get_value", staticmethod(lambda key: raw))
    monkeypatch.setattr(providers, "search_serper", lambda *args: [])
    monkeypatch.setattr(providers, "search_duckduckgo_html", lambda *args: [_HIT])
    app = FastAPI()
    register_web_search_routes(app)
    body = TestClient(app).post("/api/web-search/test", json={"provider": "serper"}).json()
    assert body["ok"] is False
    assert body["hits"] == []


def test_web_search_config_returns_saved_key_in_plain_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    saved_key = "plain-secret-key"
    raw = {
        "default_provider": "searchapi",
        "providers": {"searchapi": {"api_key": saved_key}},
    }
    monkeypatch.setattr(ConfigManager, "get_value", staticmethod(lambda key: raw))
    app = FastAPI()
    register_web_search_routes(app)
    body = TestClient(app).get("/api/web-search/config").json()
    assert body["config"]["providers"]["searchapi"]["api_key"] == saved_key


def test_backup_skips_unusable_providers_and_egress_denials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("blocked")

    seen: list[str] = []

    def fake_tavily(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        del api_key, query, max_results, snippet_chars
        seen.append("tavily")
        return []

    def fake_bing(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        del api_key, query, max_results, snippet_chars
        seen.append("bing")
        return [_HIT]

    def deny_bocha(self: WebSearchService, url: str) -> None:
        del self
        if "bochaai.com" in url:
            raise ValueError("egress blocked: api.bochaai.com")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    monkeypatch.setattr(providers, "search_tavily", fake_tavily)
    monkeypatch.setattr(providers, "search_bing", fake_bing)
    monkeypatch.setattr(WebSearchService, "_check_egress", deny_bocha)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo",
            providers={
                "bocha": {"api_key": "k"},
                "tavily": {"api_key": "t", "enabled": False},
                "google": {"api_key": "g"},
                "bing": {"api_key": "b"},
            },
        )
    )
    assert svc.search("hello") == [_HIT]
    assert seen == ["bing"]
    assert svc.last_provider == "bing"


def test_empty_backup_results_reraise_duckduckgo_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("blocked")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    monkeypatch.setattr(providers, "search_bocha", lambda *args: [])
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo",
            providers={"bocha": {"api_key": "k"}},
        )
    )
    with pytest.raises(RuntimeError, match="blocked"):
        svc.search("hello")
    assert svc.last_provider == "duckduckgo"


def test_tool_result_records_the_backup_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("blocked")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    monkeypatch.setattr(providers, "search_bocha", lambda *args: [_HIT])
    cfg = WebSearchRuntimeConfig(
        default_provider="duckduckgo",
        providers={"bocha": {"api_key": "k"}},
    )
    monkeypatch.setattr(
        WebSearchService,
        "from_config",
        staticmethod(lambda raw=None: WebSearchService(cfg)),
    )
    session = StudioSession(session_id="backup-provider")
    text = agent_tools._tool_web_search({"query": "hello"}, session)
    assert "https://example.com/a" in text
    assert session._web_search_pending[0]["provider"] == "bocha"


_BING_HTML = """
<html><body><ol id="b_results">
<li class="b_algo">
  <h2><a href="https://www.bing.com/ck/a?!&amp;&amp;u=a1aHR0cHM6Ly93d3cuZXhhbXBsZS5jb20vYQ&amp;ntb=1">Example A</a></h2>
  <div class="b_caption"><p>Snippet A about the query.</p></div>
</li>
<li class="b_algo">
  <h2><a href="https://docs.example.com/b">Example B</a></h2>
  <div class="b_caption"><p>Snippet B about the query.</p></div>
</li>
</ol></body></html>
"""


def test_parse_bing_html_unwraps_redirect_and_reads_snippets() -> None:
    hits = providers.parse_bing_html(_BING_HTML, max_results=5, snippet_chars=200)
    assert [hit.url for hit in hits] == ["https://www.example.com/a", "https://docs.example.com/b"]
    assert hits[0].title == "Example A"
    assert "Snippet A" in hits[0].snippet


def test_parse_firecrawl_search_maps_web_hits() -> None:
    payload = {
        "success": True,
        "data": {
            "web": [
                {
                    "url": "https://www.example.com/a",
                    "title": "Example A",
                    "description": "Firecrawl snippet",
                }
            ]
        },
    }
    hits = providers.parse_firecrawl_search(payload, max_results=5, snippet_chars=200)
    assert len(hits) == 1
    assert hits[0].url == "https://www.example.com/a"
    assert hits[0].snippet == "Firecrawl snippet"


def test_duckduckgo_failure_uses_free_bing_html_before_keyed_backup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("DuckDuckGo 要求人机验证")

    bing_calls: list[str] = []

    def fake_bing_html(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del max_results, snippet_chars
        bing_calls.append(query)
        return [WebSearchResult(title="hello hit", url="https://example.com/a", snippet="hello")]

    def fake_bocha(*args: object) -> list[WebSearchResult]:
        del args
        raise AssertionError("keyed backup must wait until free bing fallback misses")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", fake_bing_html)
    monkeypatch.setattr(providers, "search_bocha", fake_bocha)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo",
            providers={"bocha": {"api_key": "k"}},
        )
    )
    hits = svc.search("hello")
    assert len(hits) == 1
    assert hits[0].title == "hello hit"
    assert bing_calls == ["hello"]
    assert svc.last_provider == "bing_html"


def test_irrelevant_bing_hits_fall_through_to_firecrawl(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("DuckDuckGo 要求人机验证")

    junk = WebSearchResult(
        title="商务道歉信函范本",
        url="https://example.com/apology",
        snippet="外贸案例如何写一封道歉信",
    )
    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [junk])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [_HIT])
    svc = WebSearchService(WebSearchRuntimeConfig(default_provider="duckduckgo"))
    assert svc.search("医护考编 基层医疗") == [_HIT]
    assert svc.last_provider == "firecrawl"


def test_duckduckgo_and_bing_miss_then_use_firecrawl_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("DuckDuckGo 要求人机验证")

    firecrawl_calls: list[str] = []

    def fake_firecrawl(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del max_results, snippet_chars
        firecrawl_calls.append(query)
        return [_HIT]

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", fake_firecrawl)
    svc = WebSearchService(WebSearchRuntimeConfig(default_provider="duckduckgo"))
    assert svc.search("hello") == [_HIT]
    assert firecrawl_calls == ["hello"]
    assert svc.last_provider == "firecrawl"
