"""Bailian native HTTP path: which statuses are retried (_make_native_request)."""

from __future__ import annotations

from typing import Any, List
from unittest import mock

import pytest

from agenticx.llms.bailian_provider import BailianProvider


class _FakeResponse:
    def __init__(self, status_code: int, body: Any = None) -> None:
        self.status_code = status_code
        self._body = body if body is not None else {}
        self.text = str(self._body)

    def json(self) -> Any:
        return self._body

    def raise_for_status(self) -> None:
        import requests

        if self.status_code >= 400:
            raise requests.exceptions.HTTPError(
                f"{self.status_code} error", response=self
            )


class _FakeSession:
    """Serves the queued statuses, one per post(); records the call count."""

    statuses: List[int] = []
    calls = 0

    def __enter__(self) -> "_FakeSession":
        return self

    def __exit__(self, *exc: Any) -> None:
        return None

    def post(self, *args: Any, **kwargs: Any) -> _FakeResponse:
        status = type(self).statuses[type(self).calls]
        type(self).calls += 1
        return _FakeResponse(status, {"ok": True} if status == 200 else {"error": "x"})


def _run(statuses: List[int]) -> tuple[Any, int, List[float]]:
    _FakeSession.statuses = statuses
    _FakeSession.calls = 0
    sleeps: List[float] = []
    provider = BailianProvider(api_key="k", model="qwen-plus", max_retries=3)
    with mock.patch("agenticx.llms.bailian_provider.requests.Session", _FakeSession), \
            mock.patch("time.sleep", side_effect=sleeps.append):
        try:
            result: Any = provider._make_native_request(
                {"model": "qwen-plus", "messages": []}
            )
        except Exception as exc:  # noqa: BLE001 - the test inspects the error
            result = exc
    return result, _FakeSession.calls, sleeps


@pytest.mark.parametrize("status", [400, 401, 403, 404])
def test_native_request_does_not_retry_client_errors(status: int) -> None:
    # invalid-request / bad-key answers repeat identically; retrying only
    # sleeps 1+2+4s and sends the same paid request four times
    result, calls, sleeps = _run([status] * 4)
    assert isinstance(result, Exception)
    assert f"HTTP {status}" in str(result)
    assert calls == 1
    assert sleeps == []


@pytest.mark.parametrize("status", [429, 500, 503])
def test_native_request_retries_transient_statuses(status: int) -> None:
    result, calls, sleeps = _run([status, 200])
    assert result == {"ok": True}
    assert calls == 2
    assert sleeps == [1.0]
