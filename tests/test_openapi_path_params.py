"""OpenAPI path parameters must stay inside their URL segment (GHSA-rcp5).

A caller-controlled value such as ``../admin/keys`` must not let a tool
registered for one operation address another path on the same host with
the operator's headers attached.

Author: Damon Li
"""

from __future__ import annotations

import httpx
import pytest

from agenticx.tools.base import ToolError
from agenticx.tools.openapi_toolset import OpenAPIToolset

_SPEC = {
    "openapi": "3.0.0",
    "info": {"title": "t", "version": "1"},
    "paths": {
        "/api/v1/users/{user_id}": {
            "get": {
                "operationId": "getUser",
                "parameters": [
                    {
                        "name": "user_id",
                        "in": "path",
                        "required": True,
                        "schema": {"type": "integer"},
                    }
                ],
            }
        }
    },
}


def _tool() -> object:
    return OpenAPIToolset(_SPEC, base_url="http://api.test").get_tools()[0]


@pytest.fixture
def seen_urls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    seen: list[str] = []

    class _FakeClient(httpx.Client):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = httpx.MockTransport(
                lambda request: (
                    seen.append(str(request.url)),
                    httpx.Response(200, json={}),
                )[1]
            )
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "Client", _FakeClient)
    return seen


def test_path_param_traversal_is_encoded_as_one_segment(seen_urls: list[str]) -> None:
    _tool().run(user_id="../admin/keys")  # type: ignore[attr-defined]
    assert seen_urls == ["http://api.test/api/v1/users/..%2Fadmin%2Fkeys"]


def test_path_param_query_injection_is_encoded(seen_urls: list[str]) -> None:
    _tool().run(user_id="42?include=password_hash")  # type: ignore[attr-defined]
    assert seen_urls == ["http://api.test/api/v1/users/42%3Finclude%3Dpassword_hash"]


def test_path_param_dot_segments_are_rejected(seen_urls: list[str]) -> None:
    tool = _tool()
    for value in (".", ".."):
        with pytest.raises(ToolError):
            tool.run(user_id=value)  # type: ignore[attr-defined]
    assert seen_urls == []


@pytest.mark.asyncio
async def test_async_path_param_traversal_is_encoded(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    class _FakeAsyncClient(httpx.AsyncClient):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = httpx.MockTransport(
                lambda request: (
                    seen.append(str(request.url)),
                    httpx.Response(200, json={}),
                )[1]
            )
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)
    await _tool().arun(user_id="../admin/keys")  # type: ignore[attr-defined]
    assert seen == ["http://api.test/api/v1/users/..%2Fadmin%2Fkeys"]
