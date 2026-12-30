#!/usr/bin/env python3
"""Enterprise-gateway LLM factory for managed agent sessions.

Author: Damon Li
"""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, AsyncGenerator, Dict, Generator, List, Optional, Union

from pydantic import Field, PrivateAttr

from agenticx.llms.litellm_provider import LiteLLMProvider
from agenticx.managed.llm import LLMCallContext

TRACE_STAGE = "ma.session"
_EXCHANGE_SKEW_SECONDS = 30.0


class AgentTokenExchangeError(RuntimeError):
    """Raised when Agent token exchange fails after the feature is enabled."""


def gateway_headers(*, provider: str, context: LLMCallContext) -> dict[str, str]:
    """Static correlation headers the enterprise gateway reads."""
    headers = {
        "x-agenticx-provider": provider,
        "X-AgenticX-Trace-Id": context.session_id.lower(),
        "X-AgenticX-Trace-Stage": TRACE_STAGE,
        "X-AgenticX-Session-Id": context.session_id,
        "X-Agenticx-Agent-Id": context.agent_id,
        "X-AgenticX-Deployment-Id": f"ma-{context.agent_id}-v{context.agent_version}",
    }
    if context.thread_id:
        headers["X-AgenticX-Thread-Id"] = context.thread_id
    return headers


def gateway_root(base_url: str) -> str:
    trimmed = base_url.rstrip("/")
    if trimmed.endswith("/v1"):
        return trimmed[: -len("/v1")]
    return trimmed


class GatewayLiteLLMProvider(LiteLLMProvider):
    """LiteLLMProvider that adds gateway headers and a per-request trace step."""

    gateway_headers: Dict[str, str] = Field(default_factory=dict)
    _step: int = PrivateAttr(default=0)
    _step_lock: Any = PrivateAttr(default_factory=threading.Lock)
    _token_factory: Any = PrivateAttr(default=None)
    _call_context: Any = PrivateAttr(default=None)

    def __repr__(self) -> str:
        return f"GatewayLiteLLMProvider(model={self.model!r}, base_url={self.base_url!r})"

    def _inject(self, kwargs: Dict[str, Any]) -> None:
        with self._step_lock:
            self._step += 1
            step = self._step
        merged = dict(self.gateway_headers)
        merged["X-AgenticX-Trace-Step"] = str(step)
        extra = kwargs.get("extra_headers")
        if isinstance(extra, dict):
            merged.update(extra)
        factory = self._token_factory
        context = self._call_context
        if factory is not None and context is not None:
            bearer = factory.bearer_for(context)
            merged["Authorization"] = f"Bearer {bearer}"
            self.api_key = bearer
        kwargs["extra_headers"] = merged

    def invoke(
        self,
        prompt: Union[str, List[Dict]],
        tools: Optional[List[Dict]] = None,
        **kwargs: Any,
    ) -> Any:
        self._inject(kwargs)
        return super().invoke(prompt, tools=tools, **kwargs)

    async def ainvoke(
        self,
        prompt: Union[str, List[Dict]],
        tools: Optional[List[Dict]] = None,
        **kwargs: Any,
    ) -> Any:
        self._inject(kwargs)
        return await super().ainvoke(prompt, tools=tools, **kwargs)

    def stream(
        self,
        prompt: Union[str, List[Dict]],
        **kwargs: Any,
    ) -> Generator[Union[str, Dict], None, None]:
        self._inject(kwargs)
        return super().stream(prompt, **kwargs)

    def stream_with_tools(
        self,
        prompt: Union[str, List[Dict]],
        tools: Optional[List[Dict]] = None,
        **kwargs: Any,
    ) -> Generator[Any, None, None]:
        self._inject(kwargs)
        return super().stream_with_tools(prompt, tools=tools, **kwargs)

    async def _astream_generator(
        self,
        prompt: Union[str, List[Dict]],
        **kwargs: Any,
    ) -> AsyncGenerator[Union[str, Dict], None]:
        self._inject(kwargs)
        async for item in super()._astream_generator(prompt, **kwargs):
            yield item


@dataclass
class GatewayLLMFactory:
    """LLMFactory that routes every call through the enterprise gateway."""

    base_url: str
    token: str
    timeout_seconds: float = 300.0
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False, compare=False)
    _cache: Dict[str, tuple[str, float]] = field(default_factory=dict, repr=False, compare=False)
    _root_agent: Dict[str, str] = field(default_factory=dict, repr=False, compare=False)
    _root_token: Dict[str, str] = field(default_factory=dict, repr=False, compare=False)
    _disabled: bool = field(default=False, repr=False, compare=False)

    def create(self, *, provider: str, model: str, context: LLMCallContext) -> GatewayLiteLLMProvider:
        """Return a provider whose HTTP calls carry gateway correlation headers."""
        llm = GatewayLiteLLMProvider(
            model=f"openai/{model}",
            api_key=self.token,
            base_url=self.base_url,
            timeout=self.timeout_seconds,
            max_retries=0,
            drop_params=True,
            gateway_headers=gateway_headers(provider=provider, context=context),
        )
        llm._token_factory = self
        llm._call_context = context
        return llm

    def tool_bearer_for(self, context: LLMCallContext) -> str:
        """Return a tool-audience Agent token, or the service PAT when exchange is off."""
        if self._disabled:
            return self.token
        cache_key = f"{context.session_id}|{context.agent_id}|tool"
        now = time.time()
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached and cached[1] - _EXCHANGE_SKEW_SECONDS > now:
                return cached[0]
        token, expires_at, disabled = self._exchange(context, audience="tool")
        if disabled:
            with self._lock:
                self._disabled = True
            return self.token
        with self._lock:
            self._cache[cache_key] = (token, expires_at)
        return token

    def bearer_for(self, context: LLMCallContext) -> str:
        if self._disabled:
            return self.token
        cache_key = f"{context.session_id}|{context.agent_id}|model"
        now = time.time()
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached and cached[1] - _EXCHANGE_SKEW_SECONDS > now:
                return cached[0]
        token, expires_at, disabled = self._exchange(context, audience="model")
        if disabled:
            with self._lock:
                self._disabled = True
            return self.token
        with self._lock:
            self._cache[cache_key] = (token, expires_at)
            if context.session_id not in self._root_agent:
                self._root_agent[context.session_id] = context.agent_id
                self._root_token[context.session_id] = token
        return token

    def _exchange(self, context: LLMCallContext, audience: str = "model") -> tuple[str, float, bool]:
        parent = ""
        root_agent = self._root_agent.get(context.session_id)
        if root_agent and root_agent != context.agent_id:
            parent = self._root_token.get(context.session_id, "")
            if not parent:
                raise AgentTokenExchangeError("missing parent agent token for delegation")
        payload = {
            "session_id": context.session_id,
            "agent_id": context.agent_id,
            "audience": audience,
            "thread_id": context.thread_id or "",
            "trace_id": context.session_id.lower(),
        }
        if parent:
            payload["parent_token"] = parent
        url = gateway_root(self.base_url) + "/internal/agent-token"
        request = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {self.token}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                body = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raw = exc.read() if exc.fp is not None else b""
            if exc.code == 404 or b"agent_token_disabled" in raw:
                return "", 0.0, True
            raise AgentTokenExchangeError(
                f"agent token exchange failed: HTTP {exc.code}"
            ) from exc
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
            raise AgentTokenExchangeError(f"agent token exchange failed: {exc}") from exc
        token = str(body.get("token") or "")
        if not token:
            raise AgentTokenExchangeError("agent token exchange returned empty token")
        expires_in = float(body.get("expires_in") or 300)
        return token, time.time() + expires_in, False

    def __repr__(self) -> str:
        return f"GatewayLLMFactory(base_url={self.base_url!r})"


__all__ = [
    "TRACE_STAGE",
    "AgentTokenExchangeError",
    "GatewayLLMFactory",
    "GatewayLiteLLMProvider",
    "gateway_headers",
    "gateway_root",
]
