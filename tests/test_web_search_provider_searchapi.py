#!/usr/bin/env python3
"""SearchApi web search provider (opt-in, keyed).

Author: Gabs Ferreira
"""

from __future__ import annotations

import asyncio
import json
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
_IMAGE = "data:image/png;base64,iVBORw0KGgo="
_GOTO = "https://www.google.com/goto?url=CAES"
_OK = {"search_metadata": {"status": "Success"}}


def _row(title: str = "Guide", link: str = "https://example.com/g", **extra: Any) -> dict[str, Any]:
    return {"title": title, "link": link, "snippet": "short", **extra}


def _mock_client(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> list[httpx.Request]:
    captured: list[httpx.Request] = []

    def _search_client(host: str, *, timeout: float, connect: float = 2.0) -> httpx.Client:
        del connect
        assert host == "www.searchapi.io"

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


def _select_searchapi(monkeypatch: pytest.MonkeyPatch, **config: Any) -> None:
    raw = {"default_provider": "searchapi", "providers": {"searchapi": {"api_key": _KEY}}, **config}
    monkeypatch.setattr(ConfigManager, "get_value", staticmethod(lambda key: raw))


def test_search_uses_longer_connect_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, float] = {}

    def recording_client(host: str, *, timeout: float, connect: float = 2.0) -> httpx.Client:
        assert host == "www.searchapi.io"
        seen["timeout"] = timeout
        seen["connect"] = connect
        return httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={**_OK, "organic_results": [_row()]})
            ),
            timeout=httpx.Timeout(timeout, connect=connect),
        )

    monkeypatch.setattr(providers, "_search_client", recording_client)
    hits = providers.search_searchapi(_KEY, "q", 1, 200)
    assert len(hits) == 1
    assert seen["connect"] >= 8.0


def test_request_and_mapping(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _mock_json(
        monkeypatch,
        {
            **_OK,
            "organic_results": [
                _row(date="Feb 24, 2025"),
                _row(title=""),
                _row(link=""),
                "odd row",
            ],
        },
    )
    hits = providers.search_searchapi(f" {_KEY} ", "typescript tips", 5, 400)
    assert hits == [
        WebSearchResult(title="Guide", url="https://example.com/g", snippet="Feb 24, 2025 - short"),
        WebSearchResult(title="https://example.com/g", url="https://example.com/g", snippet="short"),
    ]
    request = captured[0]
    assert request.method == "GET"
    assert request.url.copy_with(query=None) == "https://www.searchapi.io/api/v1/search"
    assert dict(request.url.params) == {"engine": "google", "q": "typescript tips"}
    assert request.headers["Authorization"] == f"Bearer {_KEY}"


def test_redirect_links_name_the_site_in_the_title(monkeypatch: pytest.MonkeyPatch) -> None:
    rows = [
        _row(link=_GOTO, domain="docs.example.com", source="Example"),
        _row(link=_GOTO, source="Medium"),
        _row(link=_GOTO),
        _row(domain="example.com"),
    ]
    _mock_json(monkeypatch, {**_OK, "organic_results": rows})
    hits = providers.search_searchapi(_KEY, "q", 5, 400)
    assert [hit.title for hit in hits] == ["Guide (docs.example.com)", "Guide (Medium)", "Guide", "Guide"]
    assert [hit.url for hit in hits] == [_GOTO, _GOTO, _GOTO, "https://example.com/g"]


def test_tool_honors_limits_and_never_shows_images_to_the_model(monkeypatch: pytest.MonkeyPatch) -> None:
    row = _row(
        snippet="one two three " * 20,
        favicon=_IMAGE,
        thumbnail=_IMAGE,
        sitelinks={"inline": [{"title": "x", "image": _IMAGE}]},
    )
    _mock_json(monkeypatch, {**_OK, "organic_results": [row] * 4, "inline_videos": [{"thumbnail": _IMAGE}]})
    _forbid_ddg(monkeypatch)
    _select_searchapi(monkeypatch, max_results=3, fetch_snippet_chars=80)
    session = StudioSession(session_id="searchapi")
    text = agent_tools._tool_web_search({"query": "hello"}, session)
    assert text.count("URL: https://example.com/g") == 3
    assert "Guide" in text and "one two three" in text
    assert "data:image" not in text
    batch = session._web_search_pending[0]
    assert batch["provider"] == "searchapi"
    assert all(len(hit.snippet) <= 80 for hit in batch["hits"])
    assert "data:image" not in str(batch)
    fewer = agent_tools._tool_web_search({"query": "hello", "max_results": 2}, session)
    assert fewer.count("URL: ") == 2


@pytest.mark.parametrize("key", ["", "   "])
def test_without_key_makes_no_request(monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    captured = _mock_json(monkeypatch, _OK)
    assert providers.search_searchapi(key, "q", 5, 200) == []
    assert captured == []


@pytest.mark.parametrize("key", ["bad\nkey", "clé", "two words"])
def test_malformed_key_is_refused_without_request_or_echo(monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    captured = _mock_json(monkeypatch, _OK)
    with pytest.raises(RuntimeError, match="API Key") as err:
        providers.search_searchapi(key, "q", 5, 200)
    assert key not in str(err.value)
    assert captured == []


@pytest.mark.parametrize(
    ("status", "payload", "expected"),
    [
        (401, {"error": "Invalid API key."}, "HTTP 401"),
        (429, {"error": "limit"}, "HTTP 429"),
        (500, {"error": "oops"}, "HTTP 500"),
        (200, {**_OK, "error": "Something broke."}, "HTTP 200"),
        (200, {"search_metadata": {"status": "Error"}}, "HTTP 200"),
        (200, {"organic_results": []}, "HTTP 200"),
        (200, {**_OK, "organic_results": [{"title": "no link"}]}, "HTTP 200"),
        (200, {**_OK, "organic_results": {"unexpected": 1}}, "HTTP 200"),
        (200, ["unexpected"], "HTTP 200"),
    ],
)
def test_failures_reach_the_model_when_duckduckgo_also_fails(
    monkeypatch: pytest.MonkeyPatch, status: int, payload: Any, expected: str
) -> None:
    _mock_json(monkeypatch, payload, status)
    _block_ddg(monkeypatch)
    _select_searchapi(monkeypatch)
    text = agent_tools._tool_web_search({"query": "hello"})
    assert text.startswith("ERROR: web_search failed: SearchApi")
    assert expected in text
    assert _KEY not in text


@pytest.mark.parametrize("status", [401, 429, 500])
def test_chat_search_falls_back_to_duckduckgo_on_failure(monkeypatch: pytest.MonkeyPatch, status: int) -> None:
    _mock_json(monkeypatch, {"error": "x"}, status)
    hit = WebSearchResult(title="ddg", url="https://ddg.test", snippet="")
    monkeypatch.setattr(providers, "search_duckduckgo_html", lambda *args: [hit])
    svc = WebSearchService(
        WebSearchRuntimeConfig(default_provider="searchapi", providers={"searchapi": {"api_key": _KEY}})
    )
    assert svc.search("hello") == [hit]
    assert svc.last_provider == "duckduckgo"


def _mock_resolver(monkeypatch: pytest.MonkeyPatch, response: httpx.Response) -> list[httpx.Request]:
    rows = [_row(), _row(link=_GOTO, link_token="A", domain="a.test"), _row(link=_GOTO, link_token="B", domain="b.test")]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return response
        return httpx.Response(200, json={**_OK, "organic_results": rows})

    return _mock_client(monkeypatch, handler)


def test_redirect_links_are_resolved_and_pending_ones_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    body = {"results": [{"link": "https://a.test/page"}, {"link_token": "B"}], "retry_after": 7}
    captured = _mock_resolver(monkeypatch, httpx.Response(200, json=body))
    hits = providers.search_searchapi(_KEY, "q", 5, 400)
    assert [(hit.title, hit.url) for hit in hits] == [
        ("Guide", "https://example.com/g"),
        ("Guide", "https://a.test/page"),
        ("Guide (b.test)", _GOTO),
    ]
    assert len(captured) == 2
    assert captured[1].headers["Authorization"] == f"Bearer {_KEY}"
    assert json.loads(captured[1].content) == {
        "engine": "google_resolve",
        "results": [{"link_token": "A"}, {"link_token": "B"}],
    }


def test_only_returned_rows_are_resolved(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _mock_resolver(monkeypatch, httpx.Response(200, json={"results": []}))
    assert len(providers.search_searchapi(_KEY, "q", 1, 400)) == 1
    assert [request.method for request in captured] == ["GET"]


@pytest.mark.parametrize(
    "response",
    [httpx.Response(500, json={}), httpx.Response(200, text="<html>"), httpx.Response(200, json=["odd"])],
)
def test_failed_resolution_keeps_the_search_results(monkeypatch: pytest.MonkeyPatch, response: httpx.Response) -> None:
    _mock_resolver(monkeypatch, response)
    hits = providers.search_searchapi(_KEY, "q", 5, 400)
    assert [hit.url for hit in hits] == ["https://example.com/g", _GOTO, _GOTO]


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
        providers.search_searchapi(_KEY, "q", 5, 200)


def test_invalid_json_is_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_client(monkeypatch, lambda request: httpx.Response(200, text="<html>"))
    with pytest.raises(RuntimeError, match="HTTP 200"):
        providers.search_searchapi(_KEY, "q", 5, 200)


@pytest.mark.parametrize(
    "extra",
    [{}, {"organic_results": []}, {"error": "Google didn't return any results."}],
)
def test_successful_search_without_hits_is_empty(monkeypatch: pytest.MonkeyPatch, extra: dict[str, Any]) -> None:
    _mock_json(monkeypatch, {**_OK, **extra})
    assert providers.search_searchapi(_KEY, "q", 5, 200) == []


def test_concurrent_tool_calls_each_get_their_own_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        query = request.url.params["q"]
        return httpx.Response(200, json={**_OK, "organic_results": [_row(title=f"hit {query}")]})

    _mock_client(monkeypatch, handler)
    _forbid_ddg(monkeypatch)
    _select_searchapi(monkeypatch)

    async def run() -> list[str]:
        session = StudioSession(session_id="searchapi-concurrent")
        return await asyncio.gather(
            *(agent_tools._bounded_web_search({"query": q}, session) for q in ("alpha", "beta"))
        )

    first, second = asyncio.run(run())
    assert "hit alpha" in first and "hit beta" not in first
    assert "hit beta" in second and "hit alpha" not in second


def test_settings_probe_reports_a_rejected_key(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_json(monkeypatch, {"error": "Invalid API key."}, 401)
    _forbid_ddg(monkeypatch)
    _select_searchapi(monkeypatch)
    app = FastAPI()
    register_web_search_routes(app)
    body = TestClient(app).post("/api/web-search/test", json={"provider": "searchapi"}).json()
    assert body["ok"] is False
    assert "HTTP 401" in body["error"]


def test_settings_probe_skips_link_resolution(monkeypatch: pytest.MonkeyPatch) -> None:
    row = _row(link=_GOTO, link_token="A", domain="a.test")
    captured = _mock_json(monkeypatch, {**_OK, "organic_results": [row]})
    _forbid_ddg(monkeypatch)
    _select_searchapi(monkeypatch)
    app = FastAPI()
    register_web_search_routes(app)
    body = TestClient(app).post("/api/web-search/test", json={"provider": "searchapi"}).json()
    assert body["ok"] is True
    assert [request.method for request in captured] == ["GET"]


def test_opt_in_registration() -> None:
    assert WebSearchRuntimeConfig.from_merged_yaml({}).default_provider == "duckduckgo"
    cfg = WebSearchRuntimeConfig.from_merged_yaml({"default_provider": "searchapi"})
    assert cfg.default_provider == "searchapi"
    assert _PROVIDER_EGRESS["searchapi"] == "https://www.searchapi.io/api/v1/search"
    assert "searchapi" not in _BACKUP_PROVIDERS


def test_egress_denial_stops_the_request(monkeypatch: pytest.MonkeyPatch) -> None:
    class Guard:
        def check(self, url: str) -> str:
            return f"egress blocked: {url}"

    captured = _mock_json(monkeypatch, _OK)
    monkeypatch.setattr("agenticx.studio.web_search.service.current_egress_guard", Guard)
    _select_searchapi(monkeypatch)
    text = agent_tools._tool_web_search({"query": "hello"})
    assert text == "ERROR: egress blocked: https://www.searchapi.io/api/v1/search"
    assert captured == []


def test_duckduckgo_backup_does_not_use_searchapi(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*args: object) -> list[WebSearchResult]:
        raise RuntimeError("blocked")

    captured = _mock_json(monkeypatch, _OK)
    monkeypatch.setattr(providers, "search_duckduckgo_html", blocked)
    monkeypatch.setattr(providers, "search_bing_html", lambda *args: [])
    monkeypatch.setattr(providers, "search_firecrawl", lambda *args: [])
    svc = WebSearchService(WebSearchRuntimeConfig(providers={"searchapi": {"api_key": _KEY}}))
    with pytest.raises(RuntimeError, match="blocked"):
        svc.search("hello")
    assert captured == []


def test_selected_without_key_falls_back_to_duckduckgo(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _mock_json(monkeypatch, _OK)
    hit = WebSearchResult(title="ddg", url="https://ddg.test", snippet="")
    monkeypatch.setattr(providers, "search_duckduckgo_html", lambda *args: [hit])
    svc = WebSearchService(WebSearchRuntimeConfig(default_provider="searchapi"))
    assert svc.search("hello") == [hit]
    assert svc.last_provider == "duckduckgo"
    assert captured == []
