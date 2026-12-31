from __future__ import annotations

import json
from typing import Any

import pytest

from agenticx.cli.directory_commands import query_directory


def test_query_directory_omits_invisible_ids(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_get(url: str, headers: dict[str, str] | None = None, timeout: float = 10) -> Any:
        class Resp:
            status_code = 200

            def json(self) -> dict[str, Any]:
                return {"code": "00000", "data": {"items": [{"id": "visible-1", "name": "合同审阅"}]}}

        assert "hidden-1" not in url
        return Resp()

    monkeypatch.setattr("agenticx.cli.directory_commands.http_get", fake_get)
    result = query_directory(
        action="search",
        kind="agents",
        query="合同",
        config={
            "base_url": "http://gateway.example",
            "token": "tok",
            "tenant_id": "t1",
            "user_id": "u1",
        },
    )
    dumped = json.dumps(result, ensure_ascii=False)
    assert "visible-1" in dumped
    assert "hidden-1" not in dumped
    assert "内部薪酬" not in dumped


def test_query_directory_errors_when_unconfigured() -> None:
    with pytest.raises(RuntimeError, match="未配置企业目录查询"):
        query_directory(action="search", kind="agents", query="合同", config={})
