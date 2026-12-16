#!/usr/bin/env python3
"""ED-039 web_search: permission gate, fixed routing, bound egress guard consumed.

The bound SessionEgressPolicy guard (via EgressGuard) must gate every
search channel host before the provider is called: denied hosts never
reach a provider, allowed hosts flow unchanged, and an unbound guard
(personal mode) keeps the previous behavior byte-for-byte.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from typing import Any, Iterator

import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credential_extension import _RedactAndReportHook
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.permissions import PermissionEngine
from agenticx.managed.redaction import SecretRedactor
from agenticx.managed.spec import compile_spec
from agenticx.runtime.enterprise_agent_policy import EnterpriseAgentPolicy
from agenticx.runtime.session_boundary import (
    EgressGuard,
    bind_egress_guard,
    unbind_egress_guard,
)
from agenticx.studio.web_search import providers
from agenticx.studio.web_search.contracts import (
    WebSearchResult,
    WebSearchRuntimeConfig,
)
from agenticx.studio.web_search.service import WebSearchService

_HIT = WebSearchResult(
    title="ED039-HIT",
    url="https://allowed.example/x",
    snippet="ED039-SNIP",
)
_HIT_TEXT = "1. ED039-HIT\n   URL: https://allowed.example/x\n   摘要: ED039-SNIP"
_DDG_CALL = ("hello", 5, 600)
_DDG_URL = "https://html.duckduckgo.com/html/"
_BOCHA_URL = "https://api.bochaai.com/v1/web-search"
_DDG_BLOCKED = "egress blocked: html.duckduckgo.com is not in the allow list"
_BOCHA_BLOCKED = "egress blocked: api.bochaai.com is not in the allow list"


def _spec(config: dict[str, Any]):
    return compile_spec(
        "agent-1",
        1,
        {
            "schema": "agx.agent/v1",
            "model": "fake/scripted",
            "tools": [{"type": "agx_builtin", "configs": [config]}],
        },
    )


class _Sink:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    async def append(self, events: list[dict[str, Any]]) -> None:
        self.rows.extend(events)


def _install_ddg(
    monkeypatch: pytest.MonkeyPatch, calls: list[tuple[str, int, int]]
) -> None:
    def fake(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        calls.append((query, max_results, snippet_chars))
        return [_HIT]

    monkeypatch.setattr(providers, "search_duckduckgo_html", fake)


def _install_fixed_service(
    monkeypatch: pytest.MonkeyPatch, cfg: WebSearchRuntimeConfig | None = None
) -> None:
    fixed = cfg or WebSearchRuntimeConfig(default_provider="duckduckgo")
    monkeypatch.setattr(
        WebSearchService,
        "from_config",
        staticmethod(lambda raw=None: WebSearchService(fixed)),
    )


def _policy(allow_domains: tuple[str, ...]) -> SessionEgressPolicy:
    return SessionEgressPolicy(
        allow_domains=allow_domains,
        bundle=CredentialBundle(),
        placeholders={},
    )


@contextmanager
def _bound_guard(
    policy: SessionEgressPolicy, checked: list[str]
) -> Iterator[None]:
    def check(url: str) -> str | None:
        checked.append(url)
        return policy.check(url)

    guard = EgressGuard(
        check=check, rewrite_url=policy.rewrite_url, headers_for=policy.headers_for
    )
    token = bind_egress_guard(guard)
    try:
        yield
    finally:
        unbind_egress_guard(token)


def test_permission_disabled_web_search_is_denied_unlisted() -> None:
    decision = PermissionEngine(
        _spec({"name": "web_search", "enabled": False})
    ).evaluate("web_search", {})
    assert (decision.decision, decision.source, decision.evaluated_policy) == (
        "deny",
        "unlisted",
        "always_ask",
    )
    assert decision.reason == 'tool "web_search" is not enabled for this agent'


def test_permission_allowed_web_search_is_allowed_manifest() -> None:
    decision = PermissionEngine(
        _spec({"name": "web_search", "policy": "always_allow"})
    ).evaluate("web_search", {})
    assert (decision.decision, decision.source, decision.evaluated_policy) == (
        "allow",
        "manifest",
        "always_allow",
    )
    assert decision.reason == "manifest policy always_allow"


def test_permission_enterprise_deny_beats_manifest_allow() -> None:
    engine = PermissionEngine(
        _spec({"name": "web_search", "policy": "always_allow"}),
        EnterpriseAgentPolicy(denied=("web_search",)),
    )
    decision = engine.evaluate("web_search", {})
    assert (decision.decision, decision.source, decision.evaluated_policy) == (
        "deny",
        "enterprise",
        "always_ask",
    )
    assert decision.reason == 'denied by enterprise policy "web_search"'


def test_default_duckduckgo_calls_html_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo", max_results=5, fetch_snippet_chars=600
        )
    )
    assert svc.search("hello") == [_HIT]
    assert calls == [_DDG_CALL]


def test_paid_primary_empty_falls_back_to_duckduckgo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bocha_calls: list[tuple[str, str, int, int]] = []

    def fake_bocha(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        bocha_calls.append((api_key, query, max_results, snippet_chars))
        return []

    monkeypatch.setattr(providers, "search_bocha", fake_bocha)
    ddg_calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, ddg_calls)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="bocha", providers={"bocha": {"api_key": "k"}}
        )
    )
    assert svc.search("hello") == [_HIT]
    assert bocha_calls == [("k", "hello", 5, 600)]
    assert ddg_calls == [_DDG_CALL]


def test_empty_query_never_calls_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    svc = WebSearchService(WebSearchRuntimeConfig())
    assert svc.search("  ") == []
    assert WebSearchService.format_results([]) == "No search results found."
    assert (
        agent_tools._tool_web_search({"query": "  "})
        == "ERROR: web_search requires a non-empty query"
    )
    assert calls == []


def test_disabled_config_flag_does_not_stop_direct_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    svc = WebSearchService(
        WebSearchRuntimeConfig(enabled=False, default_provider="duckduckgo")
    )
    assert svc.search("hello") == [_HIT]
    assert calls == [_DDG_CALL]


async def test_bound_egress_guard_blocks_unlisted_search_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    _install_fixed_service(monkeypatch)
    policy = _policy(("unrelated.example",))
    checked: list[str] = []
    with _bound_guard(policy, checked):
        result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == f"ERROR: {_DDG_BLOCKED}"
    assert result.startswith("ERROR: egress blocked: ")
    assert calls == []
    assert checked == [_DDG_URL]
    assert policy.blocked == [("html.duckduckgo.com", _DDG_BLOCKED)]
    sink = _Sink()
    hook = _RedactAndReportHook(sink, policy, SecretRedactor({}))
    assert await hook.after_tool_call("web_search", result, None) == result
    assert len(sink.rows) == 1
    assert sink.rows[0]["type"] == "session.error"
    assert sink.rows[0]["error"]["type"] == "egress_blocked"
    assert sink.rows[0]["error"]["message"] == _DDG_BLOCKED


def test_bound_egress_guard_allows_listed_search_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    _install_fixed_service(monkeypatch)
    policy = _policy(("html.duckduckgo.com",))
    checked: list[str] = []
    with _bound_guard(policy, checked):
        result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == _HIT_TEXT
    assert calls == [_DDG_CALL]
    assert checked == [_DDG_URL]
    assert policy.blocked == []


def test_bound_egress_guard_empty_allow_list_allows_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    _install_fixed_service(monkeypatch)
    policy = _policy(())
    checked: list[str] = []
    with _bound_guard(policy, checked):
        result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == _HIT_TEXT
    assert calls == [_DDG_CALL]
    assert checked == [_DDG_URL]
    assert policy.blocked == []


def test_unbound_egress_guard_keeps_search_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    _install_fixed_service(monkeypatch)
    result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == _HIT_TEXT
    assert calls == [_DDG_CALL]


def test_bound_egress_guard_blocks_paid_primary_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bocha_calls: list[tuple[str, str, int, int]] = []

    def fake_bocha(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        bocha_calls.append((api_key, query, max_results, snippet_chars))
        return [_HIT]

    monkeypatch.setattr(providers, "search_bocha", fake_bocha)
    ddg_calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, ddg_calls)
    _install_fixed_service(
        monkeypatch,
        WebSearchRuntimeConfig(
            default_provider="bocha", providers={"bocha": {"api_key": "k"}}
        ),
    )
    # DuckDuckGo would be allowed, but the configured primary is checked first.
    policy = _policy(("html.duckduckgo.com",))
    checked: list[str] = []
    with _bound_guard(policy, checked):
        result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == f"ERROR: {_BOCHA_BLOCKED}"
    assert bocha_calls == []
    assert ddg_calls == []
    assert checked == [_BOCHA_URL]
    assert policy.blocked == [("api.bochaai.com", _BOCHA_BLOCKED)]


def test_bound_egress_guard_blocks_duckduckgo_fallback_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bocha_calls: list[tuple[str, str, int, int]] = []

    def fake_bocha(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        bocha_calls.append((api_key, query, max_results, snippet_chars))
        return []

    monkeypatch.setattr(providers, "search_bocha", fake_bocha)
    ddg_calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, ddg_calls)
    _install_fixed_service(
        monkeypatch,
        WebSearchRuntimeConfig(
            default_provider="bocha", providers={"bocha": {"api_key": "k"}}
        ),
    )
    policy = _policy(("api.bochaai.com",))
    checked: list[str] = []
    with _bound_guard(policy, checked):
        result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == f"ERROR: {_DDG_BLOCKED}"
    assert bocha_calls == [("k", "hello", 5, 600)]
    assert ddg_calls == []
    assert checked == [_BOCHA_URL, _DDG_URL]
    assert policy.blocked == [("html.duckduckgo.com", _DDG_BLOCKED)]


def test_bound_egress_guard_blocks_each_remaining_paid_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cases = [
        (
            "tavily",
            "search_tavily",
            "https://api.tavily.com/search",
            "api.tavily.com",
        ),
        (
            "serper",
            "search_serper",
            "https://google.serper.dev/search",
            "google.serper.dev",
        ),
        (
            "google",
            "search_google_cse",
            "https://www.googleapis.com/customsearch/v1",
            "www.googleapis.com",
        ),
        (
            "bing",
            "search_bing",
            "https://api.bing.microsoft.com/v7.0/search",
            "api.bing.microsoft.com",
        ),
    ]
    for prov, fn_name, url, host in cases:
        calls: list[tuple[Any, ...]] = []

        def fake(*args: Any) -> list[WebSearchResult]:
            calls.append(args)
            return [_HIT]

        monkeypatch.setattr(providers, fn_name, fake)
        _install_fixed_service(
            monkeypatch,
            WebSearchRuntimeConfig(
                default_provider=prov,
                providers={prov: {"api_key": "k", "cx": "cx1"}},
            ),
        )
        policy = _policy(("unrelated.example",))
        checked: list[str] = []
        with _bound_guard(policy, checked):
            result = agent_tools._tool_web_search({"query": "hello"}, session=None)
        reason = f"egress blocked: {host} is not in the allow list"
        assert result == f"ERROR: {reason}", prov
        assert calls == [], prov
        assert checked == [url], prov
        assert policy.blocked == [(host, reason)], prov


async def test_bound_egress_guard_visible_via_to_thread_dispatch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    _install_fixed_service(monkeypatch)
    policy = _policy(("unrelated.example",))
    checked: list[str] = []
    with _bound_guard(policy, checked):
        result = await asyncio.to_thread(
            agent_tools._tool_web_search, {"query": "hello"}, None
        )
    assert result == f"ERROR: {_DDG_BLOCKED}"
    assert calls == []
    assert checked == [_DDG_URL]
    assert policy.blocked == [("html.duckduckgo.com", _DDG_BLOCKED)]


def test_provider_failure_returns_error_without_local_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("boom")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    _install_fixed_service(monkeypatch)
    knowledge_calls: list[dict[str, Any]] = []

    def fake_knowledge(
        arguments: dict[str, Any], session: Any = None
    ) -> str:
        del session
        knowledge_calls.append(arguments)
        return "{}"

    monkeypatch.setattr(agent_tools, "_tool_knowledge_search", fake_knowledge)
    result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == "ERROR: web_search failed: boom"
    assert knowledge_calls == []
