#!/usr/bin/env python3
"""TinySearch (TinyFish) web search provider (opt-in, keyed).

Author: Keith Zhai
"""

from __future__ import annotations

from typing import Any, Callable

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.cli import agent_tools
from agenticx.cli.config_manager import ConfigManager
from agenticx.cli.studio import StudioSession
from agenticx.studio.web_search import providers, register_web_search_routes
from agenticx.studio.web_search.contracts import WebSearchResult, WebSearchRuntimeConfig
from agenticx.studio.web_search.service import WebSearchService, _BACKUP_PROVIDERS, _PROVIDER_EGRESS

_KEY = "test-secret-key"


def _row(title: str = "Guide", url: str = "https://example.com/g", **extra: Any) -> dict[str, Any]:
    return {"position": 1, "site_name": "example.com", "title": title, "url": url, "snippet": "short", **extra}


def _mock_client(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> list[httpx.Request]:
    captured: list[httpx.Request] = []

    def _search_client(host: str, *, timeout: float, connect: float = 2.0) -> httpx.Client:
        del connect
        assert host == "api.search.tinyfish.ai"

        def _wrap(request: httpx.Request) -> httpx.Response:
            captured.append(request)
            return handler(request)

        return httpx.Client(transport=httpx.MockTransport(_wrap), timeout=httpx.Timeout(timeout))

    monkeypatch.setattr(providers, "_search_client", _search_client)
    return captured


def _mock_json(monkeypatch: pytest.MonkeyPatch, payload: Any, status: int = 200) -> list[httpx.Request]:
    return _mock_client(monkeypatch, lambda request: httpx.Response(status, json=payload))


def _forbid_ddg(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*args: object) -> list[WebSearchResult]:
        raise AssertionError(f"DuckDuckGo must not run: {args}")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)


def _block_ddg(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*args: object) -> list[WebSearchResult]:
        raise RuntimeError("ddg blocked")

    monkeypatch.setattr(providers, "search_duckduckgo_html", blocked)


def _select_tinyfish(monkeypatch: pytest.MonkeyPatch, **config: Any) -> None:
    raw = {"default_provider": "tinyfish", "providers": {"tinyfish": {"api_key": _KEY}}, **config}
    monkeypatch.setattr(ConfigManager, "get_value", staticmethod(lambda key: raw))


def test_request_and_mapping(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _mock_json(
        monkeypatch,
        {
            "query": "typescript tips",
            "results": [
                _row(date="Feb 24, 2025"),
                _row(date="Mar 1, 2025", snippet=""),
                _row(title=""),
                _row(url=""),
                _row(url="ftp://example.com/x"),
                "odd row",
            ],
            "total_results": 5,
            "page": 0,
        },
    )
    hits = providers.search_tinyfish(f" {_KEY} ", "typescript tips", 5, 400)
    assert hits == [
        WebSearchResult(title="Guide", url="https://example.com/g", snippet="Feb 24, 2025 - short"),
        WebSearchResult(title="Guide", url="https://example.com/g", snippet="Mar 1, 2025"),
        WebSearchResult(title="https://example.com/g", url="https://example.com/g", snippet="short"),
    ]
    request = captured[0]
    assert request.method == "GET"
    assert request.url.copy_with(query=None) == "https://api.search.tinyfish.ai/"
    assert dict(request.url.params) == {"query": "typescript tips"}
    assert request.headers["X-API-Key"] == _KEY
    assert request.headers["X-TF-Client-Name"] == "AgenticX"


def test_configured_location_and_language_are_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _mock_json(monkeypatch, {"results": [_row()]})
    _forbid_ddg(monkeypatch)
    _select_tinyfish(
        monkeypatch,
        providers={"tinyfish": {"api_key": _KEY, "location": " CN ", "language": "zh"}},
    )
    agent_tools._tool_web_search({"query": "hello"})
    assert dict(captured[0].url.params) == {"query": "hello", "location": "CN", "language": "zh"}


def test_long_queries_are_cut_to_the_api_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _mock_json(monkeypatch, {"results": [_row()]})
    providers.search_tinyfish(_KEY, "x" * 2500, 5, 400)
    assert len(captured[0].url.params["query"]) == 2000


def test_tool_honors_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_json(monkeypatch, {"results": [_row(snippet="one two three " * 20)] * 4})
    _forbid_ddg(monkeypatch)
    _select_tinyfish(monkeypatch, max_results=3, fetch_snippet_chars=80)
    session = StudioSession(session_id="tinyfish")
    text = agent_tools._tool_web_search({"query": "hello"}, session)
    assert text.count("URL: https://example.com/g") == 3
    assert "Guide" in text and "one two three" in text
    batch = session._web_search_pending[0]
    assert batch["provider"] == "tinyfish"
    assert all(len(hit.snippet) <= 80 for hit in batch["hits"])
    fewer = agent_tools._tool_web_search({"query": "hello", "max_results": 2}, session)
    assert fewer.count("URL: ") == 2


@pytest.mark.parametrize("key", ["", "   "])
def test_without_key_makes_no_request(monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    captured = _mock_json(monkeypatch, {"results": []})
    assert providers.search_tinyfish(key, "q", 5, 200) == []
    assert captured == []


@pytest.mark.parametrize("key", ["bad\nkey", "clé", "two words"])
def test_malformed_key_is_refused_without_request_or_echo(monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    captured = _mock_json(monkeypatch, {"results": []})
    with pytest.raises(RuntimeError, match="API Key") as err:
        providers.search_tinyfish(key, "q", 5, 200)
    assert key not in str(err.value)
    assert captured == []


@pytest.mark.parametrize(
    ("status", "payload", "expected"),
    [
        (401, {"error": {"code": "INVALID_API_KEY", "message": "The provided API key is invalid"}}, "HTTP 401"),
        (402, {"error": {"code": "INSUFFICIENT_CREDITS", "message": "x"}}, "HTTP 402"),
        (429, {"error": {"code": "RATE_LIMITED", "message": "x"}}, "HTTP 429"),
        (500, {"error": "oops"}, "HTTP 500"),
        (200, {"unexpected": 1}, "HTTP 200"),
        (200, {"results": {"unexpected": 1}}, "HTTP 200"),
        (200, {"results": [{"title": "renamed", "link": "https://example.com"}]}, "HTTP 200"),
        (200, ["unexpected"], "HTTP 200"),
    ],
)
def test_failures_reach_the_model_when_duckduckgo_also_fails(
    monkeypatch: pytest.MonkeyPatch, status: int, payload: Any, expected: str
) -> None:
    _mock_json(monkeypatch, payload, status)
    _block_ddg(monkeypatch)
    _select_tinyfish(monkeypatch)
    text = agent_tools._tool_web_search({"query": "hello"})
    assert text.startswith("ERROR: web_search failed: TinySearch")
    assert expected in text
    assert _KEY not in text


@pytest.mark.parametrize("status", [401, 402, 429, 500])
def test_chat_search_falls_back_to_duckduckgo_on_failure(monkeypatch: pytest.MonkeyPatch, status: int) -> None:
    _mock_json(monkeypatch, {"error": {"code": "x", "message": "x"}}, status)
    hit = WebSearchResult(title="ddg", url="https://ddg.test", snippet="")
    monkeypatch.setattr(providers, "search_duckduckgo_html", lambda *args: [hit])
    svc = WebSearchService(
        WebSearchRuntimeConfig(default_provider="tinyfish", providers={"tinyfish": {"api_key": _KEY}})
    )
    assert svc.search("hello") == [hit]
    assert svc.last_provider == "duckduckgo"


@pytest.mark.parametrize(
    ("error", "expected"),
    [(httpx.ReadTimeout("slow"), "超时"), (httpx.ConnectError("down"), "无法连接")],
)
def test_transport_errors_are_not_empty_results(
    monkeypatch: pytest.MonkeyPatch, error: httpx.HTTPError, expected: str
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise error

    _mock_client(monkeypatch, handler)
    with pytest.raises(RuntimeError, match=expected):
        providers.search_tinyfish(_KEY, "q", 5, 200)


def test_invalid_json_is_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_client(monkeypatch, lambda request: httpx.Response(200, text="<html>"))
    with pytest.raises(RuntimeError, match="HTTP 200"):
        providers.search_tinyfish(_KEY, "q", 5, 200)


def test_successful_search_without_hits_is_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_json(monkeypatch, {"query": "q", "results": [], "total_results": 0, "page": 0})
    assert providers.search_tinyfish(_KEY, "q", 5, 200) == []


def test_settings_probe_reports_a_rejected_key(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_json(monkeypatch, {"error": {"code": "INVALID_API_KEY", "message": "x"}}, 401)
    _forbid_ddg(monkeypatch)
    _select_tinyfish(monkeypatch)
    app = FastAPI()
    register_web_search_routes(app)
    body = TestClient(app).post("/api/web-search/test", json={"provider": "tinyfish"}).json()
    assert body["ok"] is False
    assert "HTTP 401" in body["error"]


def test_opt_in_registration() -> None:
    assert WebSearchRuntimeConfig.from_merged_yaml({}).default_provider == "duckduckgo"
    cfg = WebSearchRuntimeConfig.from_merged_yaml({"default_provider": "tinyfish"})
    assert cfg.default_provider == "tinyfish"
    assert _PROVIDER_EGRESS["tinyfish"] == "https://api.search.tinyfish.ai/"
    assert "tinyfish" not in _BACKUP_PROVIDERS


def test_egress_denial_stops_the_request(monkeypatch: pytest.MonkeyPatch) -> None:
    class Guard:
        def check(self, url: str) -> str:
            return f"egress blocked: {url}"

    captured = _mock_json(monkeypatch, {"results": []})
    monkeypatch.setattr("agenticx.studio.web_search.service.current_egress_guard", Guard)
    _select_tinyfish(monkeypatch)
    text = agent_tools._tool_web_search({"query": "hello"})
    assert text == "ERROR: egress blocked: https://api.search.tinyfish.ai/"
    assert captured == []


def test_duckduckgo_backup_does_not_use_tinyfish(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*args: object) -> list[WebSearchResult]:
        raise RuntimeError("blocked")

    captured = _mock_json(monkeypatch, {"results": []})
    monkeypatch.setattr(providers, "search_duckduckgo_html", blocked)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    svc = WebSearchService(WebSearchRuntimeConfig(providers={"tinyfish": {"api_key": _KEY}}))
    with pytest.raises(RuntimeError, match="blocked"):
        svc.search("hello")
    assert captured == []


def test_selected_without_key_falls_back_to_duckduckgo(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _mock_json(monkeypatch, {"results": []})
    hit = WebSearchResult(title="ddg", url="https://ddg.test", snippet="")
    monkeypatch.setattr(providers, "search_duckduckgo_html", lambda *args: [hit])
    svc = WebSearchService(WebSearchRuntimeConfig(default_provider="tinyfish"))
    assert svc.search("hello") == [hit]
    assert svc.last_provider == "duckduckgo"
    assert captured == []
