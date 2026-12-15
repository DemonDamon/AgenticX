"""ED-085 layer N: real _rpc_docs_search normalization over synthetic payloads.

Only the two external points (identity check and lark-cli subprocess) are
replaced; the production method under test runs unchanged. Fixtures are
field-shape synthetic data only — no real titles, tokens, URLs or accounts.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

import agenticx.gateway.client as gateway_client
from agenticx.gateway.client import GatewayClient, GatewayClientSettings


def _synth_client() -> GatewayClient:
    return GatewayClient(
        GatewayClientSettings(
            enabled=False,
            gateway_ws_url="ws://127.0.0.1:1",
            device_id="synth-device",
            token="",
            studio_base_url="http://127.0.0.1:1",
            desktop_token="",
        )
    )


def _install_stubs(monkeypatch: pytest.MonkeyPatch, payload: dict[str, Any]) -> dict[str, Any]:
    calls: dict[str, Any] = {"identity": 0, "cli_args": None, "timeout_sec": None}

    async def fake_identity() -> None:
        calls["identity"] += 1

    async def fake_run_lark_cli(args: list[str], timeout_sec: float) -> str:
        calls["cli_args"] = list(args)
        calls["timeout_sec"] = timeout_sec
        return json.dumps(payload)

    monkeypatch.setattr(gateway_client, "_lark_require_user_identity", fake_identity)
    monkeypatch.setattr(gateway_client, "_run_lark_cli", fake_run_lark_cli)
    return calls


def test_docs_search_normalizes_synthetic_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = {
        "ok": True,
        "data": {
            "results": [
                {
                    "title_highlighted": "<h>Alpha</h> Report",
                    "entity_type": "doc",
                    "result_meta": {
                        "token": "tok_alpha",
                        "doc_types": "docx",
                        "url": "https://example.invalid/alpha",
                        "owner_name": "Synth Owner",
                        "owner_id": "must-not-leak",
                        "update_time_iso": "2026-01-01T00:00:00Z",
                    },
                },
                {
                    "title_highlighted": "Missing Token Doc",
                    "result_meta": {"url": "https://example.invalid/dropped"},
                },
                {
                    "title_highlighted": "<h>Beta</h> Notes",
                    "result_meta": {
                        "token": "tok_beta",
                        "url": "https://example.invalid/beta",
                    },
                },
                {
                    "entity_type": "doc",
                    "result_meta": {
                        "token": "tok_no_title",
                        "url": "https://example.invalid/no-title",
                    },
                },
            ]
        },
    }
    calls = _install_stubs(monkeypatch, payload)
    client = _synth_client()

    result = asyncio.run(client._rpc_docs_search({"query": "synth query"}))

    assert calls["identity"] == 1
    assert calls["cli_args"] == [
        "docs",
        "+search",
        "--as",
        "user",
        "--query",
        "synth query",
        "--page-size",
        "20",
        "--format",
        "json",
    ]
    assert calls["timeout_sec"] == 30.0
    assert result == [
        {
            "token": "tok_alpha",
            "title": "Alpha Report",
            "entity_type": "doc",
            "doc_types": "docx",
            "url": "https://example.invalid/alpha",
            "owner_name": "Synth Owner",
            "update_time_iso": "2026-01-01T00:00:00Z",
        },
        {
            "token": "tok_beta",
            "title": "Beta Notes",
            "entity_type": "",
            "doc_types": "",
            "url": "https://example.invalid/beta",
            "owner_name": "",
            "update_time_iso": "",
        },
    ]


def test_docs_search_empty_query_never_touches_external_points(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _install_stubs(monkeypatch, {"ok": True, "data": {"results": []}})
    client = _synth_client()

    result = asyncio.run(client._rpc_docs_search({"query": "   "}))

    assert result == []
    assert calls["identity"] == 0
    assert calls["cli_args"] is None


def test_docs_search_failure_payload_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _install_stubs(
        monkeypatch,
        {"ok": False, "error": {"message": "synth failure"}},
    )
    client = _synth_client()

    with pytest.raises(RuntimeError, match="synth failure"):
        asyncio.run(client._rpc_docs_search({"query": "synth query"}))

    assert calls["identity"] == 1
    assert calls["cli_args"] is not None
