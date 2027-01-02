#!/usr/bin/env python3
"""Web search service: provider routing and formatting.

Author: Damon Li
"""

from __future__ import annotations

import logging
import re
from typing import Dict, List, Optional

from agenticx.cli.config_manager import ConfigManager
from agenticx.runtime.session_boundary import current_egress_guard
from agenticx.studio.web_search.contracts import WEB_SEARCH_MAX_RESULTS_CAP, WebSearchResult, WebSearchRuntimeConfig
from agenticx.studio.web_search import providers

logger = logging.getLogger(__name__)

_PROVIDER_EGRESS = {
    "duckduckgo": "https://html.duckduckgo.com/html/",
    "bing_html": "https://www.bing.com/search",
    "firecrawl": "https://api.firecrawl.dev/v2/search",
    "bocha": "https://api.bochaai.com/v1/web-search",
    "tavily": "https://api.tavily.com/search",
    "serper": "https://google.serper.dev/search",
    "google": "https://www.googleapis.com/customsearch/v1",
    "bing": "https://api.bing.microsoft.com/v7.0/search",
    "keenable": "https://api.keenable.ai/v1/search",
    "searchapi": "https://www.searchapi.io/api/v1/search",
    "tinyfish": "https://api.search.tinyfish.ai/",
    "automatio": "https://automatio.ai/api/v1/tools/web_search",
}
_BACKUP_PROVIDERS = ("bocha", "tavily", "serper", "google", "bing")
_FREE_BACKUP_PROVIDERS = ("bing_html", "firecrawl")


def _provider_block(pconf: Dict, name: str) -> Dict:
    block = pconf.get(name)
    return block if isinstance(block, dict) else {}


def _query_tokens(query: str) -> List[str]:
    tokens = [part for part in re.split(r"\s+", (query or "").strip()) if len(part) >= 2]
    return tokens or ([query.strip()] if query.strip() else [])


def hits_match_query(query: str, hits: List[WebSearchResult]) -> bool:
    """Reject bot-wall SERPs whose titles do not overlap the query."""
    tokens = _query_tokens(query)
    if not hits or not tokens:
        return bool(hits)
    blob = " ".join(f"{hit.title} {hit.snippet}" for hit in hits).lower()
    return any(token.lower() in blob for token in tokens)


def _provider_configured(name: str, block: Dict) -> bool:
    if block.get("enabled") is False:
        return False
    key = str(block.get("api_key") or "").strip()
    if name == "google":
        return bool(key and str(block.get("cx") or "").strip())
    return bool(key)


class WebSearchService:
    """Run queries using configured provider with DuckDuckGo fallback."""

    def __init__(self, cfg: WebSearchRuntimeConfig) -> None:
        self._cfg = cfg
        self.last_provider = cfg.default_provider

    @classmethod
    def from_config(cls, raw: Optional[dict] = None) -> "WebSearchService":
        merged = ConfigManager.get_value("web_search")
        if raw is not None:
            base = merged if isinstance(merged, dict) else {}
            merged = {**base, **raw}
        cfg = WebSearchRuntimeConfig.from_merged_yaml(merged if isinstance(merged, dict) else {})
        return cls(cfg)

    def search(
        self,
        query: str,
        *,
        max_results: Optional[int] = None,
        provider_override: Optional[str] = None,
    ) -> List[WebSearchResult]:
        q = (query or "").strip()
        if not q:
            return []
        n = int(max_results if max_results is not None else self._cfg.max_results)
        n = max(1, min(WEB_SEARCH_MAX_RESULTS_CAP, n))
        snip = self._cfg.fetch_snippet_chars
        requested = (provider_override or self._cfg.default_provider or "duckduckgo").lower().strip()
        prov = requested if requested in _PROVIDER_EGRESS else "duckduckgo"
        allow_backup = not (provider_override or "").strip()
        pconf = self._cfg.providers if isinstance(self._cfg.providers, dict) else {}

        if prov == "duckduckgo":
            try:
                return self._query(prov, q, n, snip, pconf)
            except RuntimeError:
                if not allow_backup:
                    raise
                backup = self._free_backup(q, n, snip)
                if backup:
                    logger.info(
                        "DuckDuckGo search failed; used free backup provider %s",
                        self.last_provider,
                    )
                    return backup
                backup = self._configured_backup(q, n, snip, pconf)
                if backup:
                    logger.info(
                        "DuckDuckGo search failed; used backup provider %s",
                        self.last_provider,
                    )
                    return backup
                self.last_provider = "duckduckgo"
                raise

        primary_error: Optional[RuntimeError] = None
        try:
            # An explicit probe only checks the search itself; skip the extra
            # best-effort link-resolution request so the test stays fast.
            primary = self._query(prov, q, n, snip, pconf, resolve_links=allow_backup)
        except RuntimeError as exc:
            # An explicit provider probe must report the cause, not a fallback hit.
            if not allow_backup:
                raise
            logger.warning("%s search failed; falling back to DuckDuckGo: %s", prov, exc)
            primary_error = exc
            primary = []
        if primary:
            return primary
        # Settings "Test" passes provider_override and must not report a fallback hit.
        if not allow_backup:
            return primary
        try:
            self._check_egress(_PROVIDER_EGRESS["duckduckgo"])
            self.last_provider = "duckduckgo"
            return providers.search_duckduckgo_html(q, n, snip)
        except (RuntimeError, ValueError) as exc:
            if primary_error is None:
                raise
            self.last_provider = prov
            raise primary_error from exc

    def _check_egress(self, url: str) -> None:
        guard = current_egress_guard()
        if guard is None:
            return
        denial = guard.check(url)
        if denial:
            raise ValueError(denial)

    def _dispatch(
        self, prov: str, q: str, n: int, snip: int, pconf: Dict, *, resolve_links: bool = True
    ) -> List[WebSearchResult]:
        if prov == "bocha":
            block = _provider_block(pconf, "bocha")
            return providers.search_bocha(str(block.get("api_key", "")), q, n, snip)
        if prov == "tavily":
            block = _provider_block(pconf, "tavily")
            return providers.search_tavily(str(block.get("api_key", "")), q, n, snip)
        if prov == "serper":
            block = _provider_block(pconf, "serper")
            return providers.search_serper(str(block.get("api_key", "")), q, n, snip)
        if prov == "google":
            block = _provider_block(pconf, "google")
            return providers.search_google_cse(
                str(block.get("api_key", "")),
                str(block.get("cx", "") or ""),
                q,
                n,
                snip,
            )
        if prov == "bing":
            block = _provider_block(pconf, "bing")
            return providers.search_bing(str(block.get("api_key", "")), q, n, snip)
        if prov == "keenable":
            block = _provider_block(pconf, "keenable")
            return providers.search_keenable(str(block.get("api_key", "")), q, n, snip)
        if prov == "searchapi":
            block = _provider_block(pconf, "searchapi")
            return providers.search_searchapi(
                str(block.get("api_key", "")), q, n, snip, resolve_links=resolve_links
            )
        if prov == "tinyfish":
            block = _provider_block(pconf, "tinyfish")
            return providers.search_tinyfish(
                str(block.get("api_key", "")),
                q,
                n,
                snip,
                location=str(block.get("location", "") or ""),
                language=str(block.get("language", "") or ""),
            )
        if prov == "automatio":
            block = _provider_block(pconf, "automatio")
            return providers.search_automatio(str(block.get("api_key", "")), q, n, snip)
        return providers.search_duckduckgo_html(q, n, snip)

    def _query(
        self, prov: str, q: str, n: int, snip: int, pconf: Dict, *, resolve_links: bool = True
    ) -> List[WebSearchResult]:
        self._check_egress(_PROVIDER_EGRESS[prov])
        self.last_provider = prov
        return self._dispatch(prov, q, n, snip, pconf, resolve_links=resolve_links)

    def _free_backup(self, q: str, n: int, snip: int) -> Optional[List[WebSearchResult]]:
        """Use keyless Bing HTML, then Firecrawl search, after DuckDuckGo fails."""
        for name in _FREE_BACKUP_PROVIDERS:
            try:
                self._check_egress(_PROVIDER_EGRESS[name])
            except ValueError:
                logger.info("search free backup %s skipped: egress denied", name)
                continue
            self.last_provider = name
            if name == "bing_html":
                hits = providers.search_bing_html(q, n, snip)
                if hits and not hits_match_query(q, hits):
                    logger.info("Bing HTML hits did not overlap query; trying next free backup")
                    hits = []
            else:
                hits = providers.search_firecrawl(q, n, snip)
            if hits:
                return hits
        return None

    def _configured_backup(
        self, q: str, n: int, snip: int, pconf: Dict
    ) -> Optional[List[WebSearchResult]]:
        """Use the first keyed provider that egress allows and that returns hits."""
        for name in _BACKUP_PROVIDERS:
            block = _provider_block(pconf, name)
            if not _provider_configured(name, block):
                continue
            try:
                self._check_egress(_PROVIDER_EGRESS[name])
            except ValueError:
                logger.info("search backup %s skipped: egress denied", name)
                continue
            self.last_provider = name
            hits = self._dispatch(name, q, n, snip, pconf)
            if hits:
                return hits
        return None

    @staticmethod
    def format_results(results: List[WebSearchResult]) -> str:
        if not results:
            return "No search results found."
        lines: List[str] = []
        for i, r in enumerate(results, 1):
            lines.append(f"{i}. {r.title}\n   URL: {r.url}\n   摘要: {r.snippet}\n")
        return "\n".join(lines).rstrip()
