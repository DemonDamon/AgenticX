#!/usr/bin/env python3
"""Search provider implementations (DuckDuckGo HTML + paid APIs).

Author: Damon Li
"""

from __future__ import annotations

import base64
import logging
import os
import re
import urllib.request
from html import unescape
from typing import Any, Dict, List
from urllib.parse import parse_qs, unquote, urlparse

import httpx

from agenticx.studio.web_search.contracts import WebSearchResult

logger = logging.getLogger(__name__)


def _system_proxy(host: str) -> str | None:
    """Recover OS settings masked by a loopback-only NO_PROXY environment."""
    env = urllib.request.getproxies_environment()
    if any(env.get(key) for key in ("http", "https", "all")):
        return None
    if urllib.request.proxy_bypass_environment(host, env):
        return None
    for platform in ("macosx_sysconf", "registry"):
        read = getattr(urllib.request, f"getproxies_{platform}", None)
        if read is None:
            continue
        bypass = getattr(urllib.request, f"proxy_bypass_{platform}", None)
        if bypass and bypass(host):
            return None
        proxies = read()
        return proxies.get("https") or proxies.get("http")
    return None


def _search_client(
    host: str, *, follow_redirects: bool = False, timeout: float = 5.0, connect: float = 2.0
) -> httpx.Client:
    proxy = _system_proxy(host)
    mounts = {f"https://{host}": httpx.HTTPTransport(proxy=proxy)} if proxy else {}
    return httpx.Client(
        mounts=mounts,
        timeout=httpx.Timeout(timeout, connect=connect),
        follow_redirects=follow_redirects,
    )


_TAG_RE = re.compile(r"<[^>]+>")
_DDG_HTML_LINK_RE = re.compile(
    r"""(<a[^>]*class=['"][^'"]*result__a[^'"]*['"][^>]*>)(.*?)</a>""",
    re.I | re.DOTALL,
)
_DDG_HTML_SNIPPET_RE = re.compile(
    r"""<a[^>]*class=['"][^'"]*result__snippet[^'"]*['"][^>]*>(.*?)</a>""",
    re.I | re.DOTALL,
)
_DDG_LITE_LINK_RE = re.compile(
    r"""(<a[^>]*class=['"]result-link['"][^>]*>)(.*?)</a>""",
    re.I | re.DOTALL,
)
_DDG_LITE_SNIPPET_RE = re.compile(
    r"""<td[^>]*class=['"]result-snippet['"][^>]*>(.*?)</td>""",
    re.I | re.DOTALL,
)
_HREF_RE = re.compile(r"""href=['"]([^'"]+)['"]""", re.I)
_BING_ALGO_RE = re.compile(
    r"""<li[^>]*class=['"][^'"]*\bb_algo\b[^'"]*['"][^>]*>(.*?)</li>""",
    re.I | re.DOTALL,
)
_BING_TITLE_RE = re.compile(
    r"""<h2[^>]*>\s*<a[^>]*href=['"]([^'"]+)['"][^>]*>(.*?)</a>""",
    re.I | re.DOTALL,
)
_BING_SNIPPET_RE = re.compile(
    r"""<div[^>]*class=['"][^'"]*\bb_caption\b[^'"]*['"][^>]*>.*?<p[^>]*>(.*?)</p>""",
    re.I | re.DOTALL,
)
_BING_BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}


def _strip_html_fragment(raw: str, *, max_len: int) -> str:
    text = unescape(_TAG_RE.sub(" ", raw or ""))
    text = " ".join(text.split())
    if len(text) > max_len:
        return text[: max_len - 1].rstrip() + "…"
    return text


def _unwrap_bing_redirect(href: str) -> str:
    raw = unescape(href or "").strip()
    if "bing.com/ck/" not in raw and "u=a1" not in raw:
        return raw
    try:
        token = (parse_qs(urlparse(raw).query).get("u") or [None])[0]
        if token and token.startswith("a1"):
            payload = token[2:]
            pad = "=" * ((4 - len(payload) % 4) % 4)
            decoded = base64.urlsafe_b64decode(payload + pad).decode("utf-8", errors="replace")
            if decoded.startswith("http"):
                return decoded
    except Exception:
        pass
    return raw


def parse_bing_html(html: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    for block in _BING_ALGO_RE.findall(html or ""):
        if len(results) >= max_results:
            break
        title_match = _BING_TITLE_RE.search(block)
        if not title_match:
            continue
        url = _unwrap_bing_redirect(title_match.group(1).strip())
        title = _strip_html_fragment(title_match.group(2), max_len=min(200, snippet_chars))
        snippet_match = _BING_SNIPPET_RE.search(block)
        snippet = (
            _strip_html_fragment(snippet_match.group(1), max_len=snippet_chars)
            if snippet_match
            else ""
        )
        if not url or url.startswith("#"):
            continue
        results.append(WebSearchResult(title=title or url, url=url, snippet=snippet))
    return results


def search_bing_html(query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    """Free Bing HTML search used when DuckDuckGo hits a bot wall."""
    try:
        with _search_client("www.bing.com", follow_redirects=True) as client:
            resp = client.get(
                "https://www.bing.com/search",
                params={"q": query, "setlang": "zh-CN"},
                headers=_BING_BROWSER_HEADERS,
            )
            resp.raise_for_status()
            html = resp.text
    except Exception as exc:
        logger.warning("Bing HTML search failed: %s", type(exc).__name__)
        return []
    return parse_bing_html(html, max_results, snippet_chars)


def parse_firecrawl_search(
    payload: Any, max_results: int, snippet_chars: int
) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    data = payload.get("data") if isinstance(payload, dict) else None
    pages = []
    if isinstance(data, dict):
        pages = data.get("web") or []
    elif isinstance(data, list):
        pages = data
    if not isinstance(pages, list):
        return results
    for item in pages[:max_results]:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        title = str(item.get("title") or "")[:200]
        snippet = _strip_html_fragment(
            str(item.get("description") or item.get("snippet") or ""),
            max_len=snippet_chars,
        )
        if url:
            results.append(WebSearchResult(title=title or url, url=url, snippet=snippet))
    return results


def _firecrawl_search_once(
    base_url: str,
    query: str,
    max_results: int,
    snippet_chars: int,
    *,
    api_key: str = "",
    timeout: float = 8.0,
    connect: float = 2.0,
) -> List[WebSearchResult]:
    headers: Dict[str, str] = {"Content-Type": "application/json"}
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"
    try:
        # Use a plain client so HTTP(S)_PROXY from the environment is honored.
        with httpx.Client(
            timeout=httpx.Timeout(timeout, connect=connect),
            follow_redirects=True,
        ) as client:
            resp = client.post(
                f"{base_url.rstrip('/')}/v2/search",
                headers=headers,
                json={
                    "query": query,
                    "limit": max_results,
                    "sources": [{"type": "web"}],
                },
            )
            if resp.status_code >= 400:
                logger.info("Firecrawl search %s returned HTTP %s", base_url, resp.status_code)
                return []
            payload = resp.json()
    except Exception as exc:
        logger.info("Firecrawl search %s failed: %s", base_url, type(exc).__name__)
        return []
    return parse_firecrawl_search(payload, max_results, snippet_chars)


def search_firecrawl(query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    """Free Firecrawl search: local self-host first, then cloud keyless."""
    api_key = str(os.environ.get("FIRECRAWL_API_KEY") or "").strip()
    local_base = str(os.environ.get("FIRECRAWL_API_URL") or "http://127.0.0.1:3002").strip()
    if local_base:
        hits = _firecrawl_search_once(
            local_base,
            query,
            max_results,
            snippet_chars,
            api_key=api_key,
            timeout=2.0,
            connect=0.4,
        )
        if hits:
            return hits
    return _firecrawl_search_once(
        "https://api.firecrawl.dev",
        query,
        max_results,
        snippet_chars,
        api_key=api_key,
        timeout=15.0,
        connect=8.0,
    )


def _unwrap_ddg_redirect(href: str) -> str:
    if "uddg=" in href:
        try:
            q = parse_qs(urlparse(href).query)
            udg = (q.get("uddg") or [None])[0]
            if udg:
                return unquote(udg)
        except Exception:
            pass
    return href


def _looks_like_ddg_challenge(status_code: int, html: str) -> bool:
    """True only for DuckDuckGo's bot wall, not for the word in a result snippet."""
    if status_code == 202:
        return True
    t = (html or "").lower()
    return "anomaly.js" in t or "bots use duckduckgo" in t or "anomaly-modal" in t


def _href_from_anchor_tag(tag_open: str) -> str:
    m = _HREF_RE.search(tag_open or "")
    return (m.group(1).strip() if m else "")


def search_duckduckgo_lite(query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    """Fallback for DDG anti-bot page on html endpoint."""
    results: List[WebSearchResult] = []
    try:
        with _search_client("lite.duckduckgo.com", follow_redirects=True) as client:
            resp = client.get(
                "https://lite.duckduckgo.com/lite/",
                params={"q": query},
                headers={"User-Agent": "Mozilla/5.0 (compatible; MachiWebSearch/1.0)"},
            )
            resp.raise_for_status()
            html = resp.text
    except Exception as exc:
        logger.warning("DuckDuckGo Lite search failed: %s", type(exc).__name__)
        if isinstance(exc, httpx.TimeoutException):
            raise RuntimeError("联网搜索超时，请检查网络或代理设置。") from exc
        if isinstance(exc, httpx.HTTPStatusError):
            raise RuntimeError(f"搜索服务返回 HTTP {exc.response.status_code}，请稍后重试。") from exc
        raise RuntimeError("无法连接搜索服务，请检查网络或代理设置。") from exc

    if _looks_like_ddg_challenge(resp.status_code, html):
        raise RuntimeError(
            "DuckDuckGo 要求人机验证，且没有可用的备用搜索服务。"
            "请在设置的联网搜索中改用已填写密钥的搜索服务。"
        )

    snippets = _DDG_LITE_SNIPPET_RE.findall(html)
    idx_snip = 0
    for tag_open, title_html in _DDG_LITE_LINK_RE.findall(html):
        if len(results) >= max_results:
            break
        href = _href_from_anchor_tag(tag_open)
        url = _unwrap_ddg_redirect(href.strip())
        title = _strip_html_fragment(title_html, max_len=min(200, snippet_chars))
        snippet = ""
        if idx_snip < len(snippets):
            snippet = _strip_html_fragment(snippets[idx_snip], max_len=snippet_chars)
            idx_snip += 1
        if not url or url.startswith("#"):
            continue
        if url.startswith("//"):
            url = f"https:{url}"
        results.append(WebSearchResult(title=title or url, url=url, snippet=snippet))
    return results


def search_duckduckgo_html(query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    """Free HTML search (no API key)."""
    results: List[WebSearchResult] = []
    try:
        with _search_client("html.duckduckgo.com", follow_redirects=True) as client:
            resp = client.post(
                "https://html.duckduckgo.com/html/",
                data={"q": query},
                headers={
                    "User-Agent": "Mozilla/5.0 (compatible; MachiWebSearch/1.0)",
                    "Content-Type": "application/x-www-form-urlencoded",
                },
            )
            status_code = resp.status_code
            resp.raise_for_status()
            html = resp.text
    except Exception as exc:
        logger.warning("DuckDuckGo HTML search failed: %s", exc)
        return search_duckduckgo_lite(query, max_results, snippet_chars)

    if _looks_like_ddg_challenge(status_code, html):
        logger.info("DuckDuckGo HTML returned challenge page, falling back to Lite endpoint")
        return search_duckduckgo_lite(query, max_results, snippet_chars)

    snippets = _DDG_HTML_SNIPPET_RE.findall(html)
    idx_snip = 0
    for tag_open, title_html in _DDG_HTML_LINK_RE.findall(html):
        if len(results) >= max_results:
            break
        href = _href_from_anchor_tag(tag_open)
        url = _unwrap_ddg_redirect(href.strip())
        title = _strip_html_fragment(title_html, max_len=min(200, snippet_chars))
        snippet = ""
        if idx_snip < len(snippets):
            snippet = _strip_html_fragment(snippets[idx_snip], max_len=snippet_chars)
            idx_snip += 1
        if not url or url.startswith("#"):
            continue
        results.append(WebSearchResult(title=title or url, url=url, snippet=snippet))
    return results


def search_bocha(api_key: str, query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    if not api_key.strip():
        return results
    try:
        with _search_client("api.bochaai.com") as client:
            resp = client.post(
                "https://api.bochaai.com/v1/web-search",
                headers={
                    "Authorization": f"Bearer {api_key.strip()}",
                    "Content-Type": "application/json",
                },
                json={"query": query, "count": max_results, "summary": True},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        logger.warning("Bocha search failed: %s", exc)
        return results
    pages = []
    if isinstance(data, dict) and "data" in data:
        wp = (data.get("data") or {}).get("webPages") or {}
        pages = wp.get("value") or []
    for p in pages[:max_results]:
        if not isinstance(p, dict):
            continue
        title = str(p.get("name") or p.get("title") or "")[:200]
        url = str(p.get("url") or "")
        sn = str(p.get("summary") or p.get("snippet") or "")
        sn = _strip_html_fragment(sn, max_len=snippet_chars)
        if url:
            results.append(WebSearchResult(title=title or url, url=url, snippet=sn))
    return results


def search_keenable(api_key: str, query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    if not api_key.strip():
        return results
    try:
        with _search_client("api.keenable.ai") as client:
            resp = client.post(
                "https://api.keenable.ai/v1/search",
                headers={
                    "X-API-Key": api_key.strip(),
                    "Content-Type": "application/json",
                },
                json={"query": query, "max_results": max_results},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        logger.warning("Keenable search failed: %s", exc)
        return results
    for item in (data.get("results") or [])[:max_results]:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        title = str(item.get("title") or "")[:200]
        sn = str(item.get("snippet") or "")
        sn = _strip_html_fragment(sn, max_len=snippet_chars)
        if url:
            results.append(WebSearchResult(title=title or url, url=url, snippet=sn))
    return results


def parse_searchapi_google(payload: Any, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    """Map organic rows field by field; rows also carry base64 images that must not leak."""
    data = payload if isinstance(payload, dict) else {}
    metadata = data.get("search_metadata")
    succeeded = isinstance(metadata, dict) and metadata.get("status") == "Success"
    error = data.get("error")
    no_results = isinstance(error, str) and error.startswith("Google didn't return any results")
    if not succeeded or (error and not no_results):
        raise RuntimeError("SearchApi 搜索失败（HTTP 200，响应中包含错误或状态异常），请稍后重试。")
    rows = data.get("organic_results")
    if no_results or rows is None or rows == []:
        return []
    results: List[WebSearchResult] = []
    for item in rows if isinstance(rows, list) else []:
        if len(results) >= max_results:
            break
        if not isinstance(item, dict):
            continue
        url = str(item.get("link") or "")
        if not url.startswith(("http://", "https://")):
            continue
        title = str(item.get("title") or "")[:200] or url
        parsed = urlparse(url)
        if parsed.netloc == "www.google.com" and parsed.path == "/goto":
            # The link is an opaque Google redirect, so name the site in the title.
            site = str(item.get("domain") or item.get("source") or "")
            if site:
                title = f"{title} ({site})"
        date = str(item.get("date") or "")
        sn = str(item.get("snippet") or "")
        sn = _strip_html_fragment(f"{date} - {sn}" if date else sn, max_len=snippet_chars)
        results.append(WebSearchResult(title=title, url=url, snippet=sn))
    if not results:
        raise RuntimeError("SearchApi 返回了无法识别的搜索结果（HTTP 200），请稍后重试。")
    return results


def _resolve_google_redirects(key: str, payload: Any, max_results: int) -> None:
    """Replace opaque Google redirect links in place; keep the original link on any failure."""
    rows = payload.get("organic_results") if isinstance(payload, dict) else None
    pending = [
        row
        for row in (rows if isinstance(rows, list) else [])[:max_results]
        if isinstance(row, dict) and row.get("link_token")
    ]
    if not pending:
        return
    try:
        # Proxy TLS handshakes can exceed the default 2 s connect timeout.
        with _search_client("www.searchapi.io", timeout=8.0, connect=8.0) as client:
            resp = client.post(
                "https://www.searchapi.io/api/v1/search",
                headers={"Authorization": f"Bearer {key}"},
                json={
                    "engine": "google_resolve",
                    "results": [{"link_token": row["link_token"]} for row in pending],
                },
            )
        resp.raise_for_status()
        # Rows come back in request order; one that still has a token is unresolved.
        for row, item in zip(pending, resp.json()["results"]):
            link = str(item.get("link") or "")
            if not item.get("link_token") and link.startswith(("http://", "https://")):
                row["link"] = link
    except Exception as exc:
        logger.warning("SearchApi link resolution failed: %s", type(exc).__name__)


def search_searchapi(
    api_key: str, query: str, max_results: int, snippet_chars: int, *, resolve_links: bool = True
) -> List[WebSearchResult]:
    """Google results via SearchApi, one page (up to 10) per search.

    Failures raise, so a rejected key is not reported as an empty search.
    """
    key = api_key.strip()
    if not key:
        return []
    if not key.isascii() or not key.isprintable() or " " in key:
        raise RuntimeError("SearchApi 的 API Key 含有无效字符，请在设置的联网搜索中重新填写。")
    try:
        # Leaves room for the DuckDuckGo fallback inside the 24 s tool budget.
        # Proxy TLS handshakes can exceed the default 2 s connect timeout.
        with _search_client("www.searchapi.io", timeout=12.0, connect=10.0) as client:
            resp = client.get(
                "https://www.searchapi.io/api/v1/search",
                headers={"Authorization": f"Bearer {key}"},
                params={"engine": "google", "q": query},
            )
    except Exception as exc:
        logger.warning("SearchApi search failed: %s", type(exc).__name__)
        if isinstance(exc, httpx.TimeoutException):
            raise RuntimeError("SearchApi 搜索超时，请检查网络或代理设置。") from exc
        raise RuntimeError("无法连接 SearchApi，请检查网络或代理设置。") from exc
    if resp.status_code != 200:
        logger.warning("SearchApi search returned HTTP %s", resp.status_code)
        if resp.status_code == 401:
            raise RuntimeError("SearchApi 拒绝了 API Key（HTTP 401），请在设置的联网搜索中检查密钥。")
        if resp.status_code == 429:
            raise RuntimeError("SearchApi 已达到用量或频率上限（HTTP 429），请检查账户或稍后重试。")
        raise RuntimeError(f"SearchApi 返回 HTTP {resp.status_code}，请稍后重试。")
    try:
        payload = resp.json()
    except ValueError as exc:
        raise RuntimeError("SearchApi 返回了无法解析的响应（HTTP 200），请稍后重试。") from exc
    if resolve_links:
        _resolve_google_redirects(key, payload, max_results)
    return parse_searchapi_google(payload, max_results, snippet_chars)


def parse_tinyfish(payload: Any, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    """Map TinySearch ``results`` rows; a body without that list is an error, not empty."""
    rows = payload.get("results") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise RuntimeError("TinySearch 返回了无法识别的搜索结果（HTTP 200），请稍后重试。")
    results: List[WebSearchResult] = []
    for item in rows:
        if len(results) >= max_results:
            break
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        if not url.startswith(("http://", "https://")):
            continue
        title = str(item.get("title") or "")[:200] or url
        parts = (str(item.get("date") or ""), str(item.get("snippet") or ""))
        sn = _strip_html_fragment(" - ".join(p for p in parts if p), max_len=snippet_chars)
        results.append(WebSearchResult(title=title, url=url, snippet=sn))
    if rows and not results:
        raise RuntimeError("TinySearch 返回了无法识别的搜索结果（HTTP 200），请稍后重试。")
    return results


def search_tinyfish(
    api_key: str,
    query: str,
    max_results: int,
    snippet_chars: int,
    *,
    location: str = "",
    language: str = "",
) -> List[WebSearchResult]:
    """TinySearch (TinyFish) results, one page per search; there is no count parameter.

    With location and language both unset, TinySearch searches as US / English.
    Failures raise, so a rejected key is not reported as an empty search.
    """
    key = api_key.strip()
    if not key:
        return []
    if not key.isascii() or not key.isprintable() or " " in key:
        raise RuntimeError("TinySearch 的 API Key 含有无效字符，请在设置的联网搜索中重新填写。")
    params = {"query": query[:2000]}
    for name, value in (("location", location), ("language", language)):
        if str(value or "").strip():
            params[name] = str(value).strip()
    try:
        # Timeouts are per phase; keep their sum well under the 24 s tool budget.
        with _search_client("api.search.tinyfish.ai", timeout=10.0, connect=8.0) as client:
            resp = client.get(
                "https://api.search.tinyfish.ai/",
                headers={
                    "X-API-Key": key,
                    "Accept": "application/json",
                },
                params=params,
            )
    except Exception as exc:
        logger.warning("TinySearch search failed: %s", type(exc).__name__)
        if isinstance(exc, httpx.TimeoutException):
            raise RuntimeError("TinySearch 搜索超时，请检查网络或代理设置。") from exc
        raise RuntimeError("无法连接 TinySearch，请检查网络或代理设置。") from exc
    if resp.status_code != 200:
        logger.warning("TinySearch search returned HTTP %s", resp.status_code)
        if resp.status_code == 401:
            raise RuntimeError("TinySearch 拒绝了 API Key（HTTP 401），请在设置的联网搜索中检查密钥。")
        if resp.status_code == 402:
            raise RuntimeError("TinySearch 账户额度不足（HTTP 402），请检查账户。")
        if resp.status_code == 429:
            raise RuntimeError("TinySearch 请求过于频繁（HTTP 429），请稍后重试。")
        raise RuntimeError(f"TinySearch 返回 HTTP {resp.status_code}，请稍后重试。")
    try:
        payload = resp.json()
    except ValueError as exc:
        raise RuntimeError("TinySearch 返回了无法解析的响应（HTTP 200），请稍后重试。") from exc
    return parse_tinyfish(payload, max_results, snippet_chars)


def parse_automatio(payload: Any, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    data = payload.get("data") if isinstance(payload, dict) else None
    rows = data.get("results") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise RuntimeError("Automatio 返回了无法识别的搜索结果（HTTP 200），请稍后重试。")
    results: List[WebSearchResult] = []
    for item in rows:
        if len(results) >= max_results:
            break
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        if not url.startswith(("http://", "https://")):
            continue
        title = str(item.get("title") or "")[:200] or url
        date = str(item.get("date") or "")
        sn = str(item.get("description") or "")
        sn = _strip_html_fragment(f"{date} - {sn}" if date else sn, max_len=snippet_chars)
        results.append(WebSearchResult(title=title, url=url, snippet=sn))
    if rows and not results:
        raise RuntimeError("Automatio 返回了无法识别的搜索结果（HTTP 200），请稍后重试。")
    return results


def search_automatio(api_key: str, query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    """Web results via Automatio, one page per search.

    Failures raise, so a rejected key is not reported as an empty search.
    """
    key = api_key.strip()
    if not key:
        return []
    if not key.isascii() or not key.isprintable() or " " in key:
        raise RuntimeError("Automatio 的 API Key 含有无效字符，请在设置的联网搜索中重新填写。")
    try:
        # Leaves room for the DuckDuckGo fallback inside the 24 s tool budget.
        # Proxy TLS handshakes can exceed the default 2 s connect timeout.
        with _search_client("automatio.ai", timeout=12.0, connect=10.0) as client:
            resp = client.post(
                "https://automatio.ai/api/v1/tools/web_search",
                headers={"Authorization": f"Bearer {key}"},
                json={"query": query},
            )
    except Exception as exc:
        logger.warning("Automatio search failed: %s", type(exc).__name__)
        if isinstance(exc, httpx.TimeoutException):
            raise RuntimeError("Automatio 搜索超时，请检查网络或代理设置。") from exc
        raise RuntimeError("无法连接 Automatio，请检查网络或代理设置。") from exc
    if resp.status_code != 200:
        logger.warning("Automatio search returned HTTP %s", resp.status_code)
        if resp.status_code == 401:
            raise RuntimeError("Automatio 拒绝了 API Key（HTTP 401），请在设置的联网搜索中检查密钥。")
        if resp.status_code == 402:
            raise RuntimeError("Automatio 账户额度已用完（HTTP 402），请检查账户。")
        if resp.status_code == 429:
            raise RuntimeError("Automatio 已达到频率上限（HTTP 429），请稍后重试。")
        raise RuntimeError(f"Automatio 返回 HTTP {resp.status_code}，请稍后重试。")
    try:
        payload = resp.json()
    except ValueError as exc:
        raise RuntimeError("Automatio 返回了无法解析的响应（HTTP 200），请稍后重试。") from exc
    return parse_automatio(payload, max_results, snippet_chars)


def search_tavily(api_key: str, query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    if not api_key.strip():
        return results
    try:
        with _search_client("api.tavily.com") as client:
            resp = client.post(
                "https://api.tavily.com/search",
                json={
                    "api_key": api_key.strip(),
                    "query": query,
                    "max_results": max_results,
                    "search_depth": "basic",
                    "include_answer": False,
                },
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        logger.warning("Tavily search failed: %s", exc)
        return results
    for item in (data.get("results") or [])[:max_results]:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        title = str(item.get("title") or "")[:200]
        sn = str(item.get("content") or "")
        sn = _strip_html_fragment(sn, max_len=snippet_chars)
        if url:
            results.append(WebSearchResult(title=title or url, url=url, snippet=sn))
    return results


def search_serper(api_key: str, query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    if not api_key.strip():
        return results
    try:
        with _search_client("google.serper.dev") as client:
            resp = client.post(
                "https://google.serper.dev/search",
                headers={"X-API-KEY": api_key.strip(), "Content-Type": "application/json"},
                json={"q": query, "num": max_results},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        logger.warning("Serper search failed: %s", exc)
        return results
    for item in (data.get("organic") or [])[:max_results]:
        if not isinstance(item, dict):
            continue
        url = str(item.get("link") or "")
        title = str(item.get("title") or "")[:200]
        sn = str(item.get("snippet") or "")
        sn = _strip_html_fragment(sn, max_len=snippet_chars)
        if url:
            results.append(WebSearchResult(title=title or url, url=url, snippet=sn))
    return results


def search_google_cse(api_key: str, cx: str, query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    if not api_key.strip() or not str(cx or "").strip():
        return results
    n = min(max_results, 10)
    try:
        with _search_client("www.googleapis.com") as client:
            resp = client.get(
                "https://www.googleapis.com/customsearch/v1",
                params={"key": api_key.strip(), "cx": str(cx).strip(), "q": query, "num": n},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        logger.warning("Google CSE search failed: %s", exc)
        return results
    for item in (data.get("items") or []):
        if not isinstance(item, dict):
            continue
        url = str(item.get("link") or "")
        title = str(item.get("title") or "")[:200]
        sn = str(item.get("snippet") or "")
        sn = _strip_html_fragment(sn, max_len=snippet_chars)
        if url:
            results.append(WebSearchResult(title=title or url, url=url, snippet=sn))
    return results


def search_bing(api_key: str, query: str, max_results: int, snippet_chars: int) -> List[WebSearchResult]:
    results: List[WebSearchResult] = []
    if not api_key.strip():
        return results
    try:
        with _search_client("api.bing.microsoft.com") as client:
            resp = client.get(
                "https://api.bing.microsoft.com/v7.0/search",
                headers={"Ocp-Apim-Subscription-Key": api_key.strip()},
                params={"q": query, "count": max_results},
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        logger.warning("Bing search failed: %s", exc)
        return results
    blocks = ((data.get("webPages") or {}).get("value")) or []
    for item in blocks[:max_results]:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "")
        title = str(item.get("name") or "")[:200]
        sn = str(item.get("snippet") or "")
        sn = _strip_html_fragment(sn, max_len=snippet_chars)
        if url:
            results.append(WebSearchResult(title=title or url, url=url, snippet=sn))
    return results
