#!/usr/bin/env python3
"""Search transport and deadline regressions.

Author: Damon Li
"""
import asyncio
import threading
import urllib.request

import httpx
import pytest

from agenticx.cli import agent_tools
from agenticx.cli.studio import StudioSession
from agenticx.studio.web_search import providers
from agenticx.studio.web_search.service import WebSearchService


def test_local_exclusions_do_not_hide_system_proxy(monkeypatch):
    for key in ("http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.delenv(key, raising=False)
        monkeypatch.delenv(key.upper(), raising=False)
    monkeypatch.setenv("NO_PROXY", "localhost,127.0.0.1")
    monkeypatch.setenv("no_proxy", "localhost,127.0.0.1")
    monkeypatch.setattr(urllib.request, "getproxies_macosx_sysconf",
                        lambda: {"https": "http://localhost:9999"}, raising=False)
    assert providers._system_proxy("html.duckduckgo.com") == "http://localhost:9999"
    assert providers._system_proxy("localhost") is None
    monkeypatch.setenv("HTTPS_PROXY", "http://localhost:9998")
    assert providers._system_proxy("html.duckduckgo.com") is None


@pytest.mark.parametrize("status", [202, 403, 504])
def test_unavailable_endpoints_are_not_empty_searches(monkeypatch, status):
    def send(self, request, **kwargs):
        return httpx.Response(status, request=request)

    monkeypatch.setattr(httpx.Client, "send", send)
    assert agent_tools._tool_web_search({"query": "test"}).startswith("ERROR:")


def test_deadline_does_not_queue_late_references(monkeypatch):
    release = threading.Event()

    def slow(*args, **kwargs):
        release.wait(2)
        return []

    monkeypatch.setattr(WebSearchService, "search", slow)
    monkeypatch.setattr(agent_tools, "_SEARCH_BUDGET_SECONDS", 0.1, raising=False)
    session = StudioSession(session_id="deadline-test")

    async def run():
        try:
            text = await asyncio.wait_for(agent_tools._dispatch_tool_async_unredacted(
                "web_search", {"query": "test"}, session
            ), 1)
            assert text.startswith("ERROR:") and "超时" in text
        finally:
            release.set()

    asyncio.run(run())
    assert not getattr(session, "_web_search_pending", [])
