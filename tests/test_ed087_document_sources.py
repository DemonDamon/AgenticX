"""ED-087 chain-tail pins: title-key injection + B2 evidence grade.

Surfaces (all offline, fake transports only — no network, no real
accounts, no real document fetches):

- Search layer (``_rpc_docs_search``): the anchored surface that exposes
  BOTH title and url. Per B2 D5, title identification + URL
  reachability combined counts as reference-back-established at this
  layer. Paragraph-level location is NOT claimed: the output whitelist
  carries no paragraph/anchor field.
- Injection layer (``_rpc_session_send`` doc_refs segment): only the
  title key ``feishu-doc:{title}`` survives; token and url do not enter
  the injected ``context_files`` dict. Pinned honestly as-is; the
  URL/paragraph remainder stays blocked per B2 (document-operation
  audit per D2, permission inheritance per D4, paragraph back-reference
  explicitly unclaimed).
- Audit gap pin: the gateway audit event model (TS union + Go struct)
  has no document-operation event type/field; model-call audit is
  background evidence only, never a pass substitute for doc ops.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

import agenticx.gateway.client as gateway_client
from agenticx.gateway.client import GatewayClient, GatewayClientSettings

REPO_ROOT = Path(__file__).parent.parent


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


def _install_search_stubs(monkeypatch: pytest.MonkeyPatch, payload: dict[str, Any]) -> dict[str, Any]:
    calls: dict[str, Any] = {"identity": 0}

    async def fake_identity() -> None:
        calls["identity"] += 1

    async def fake_run_lark_cli(args: list[str], timeout_sec: float) -> str:
        return json.dumps(payload)

    monkeypatch.setattr(gateway_client, "_lark_require_user_identity", fake_identity)
    monkeypatch.setattr(gateway_client, "_run_lark_cli", fake_run_lark_cli)
    return calls


def _install_send_stubs(
    monkeypatch: pytest.MonkeyPatch, bodies_by_token: dict[str, str]
) -> dict[str, Any]:
    captured: dict[str, Any] = {"fetch_tokens": [], "body": None}

    async def fake_fetch(self: GatewayClient, token: str) -> str:
        captured["fetch_tokens"].append(token)
        return bodies_by_token[token]

    async def fake_core(
        self: GatewayClient,
        client: Any,
        body: dict[str, Any],
        session_id: str,
        *,
        sender_key: str = "",
        token_sink: Any = None,
    ) -> Any:
        captured["body"] = {**body, "context_files": dict(body.get("context_files") or {})}
        captured["session_id"] = session_id
        return SimpleNamespace(
            text="synth reply", progress_lines=["synth step"], pending_confirm=None
        )

    monkeypatch.setattr(GatewayClient, "_lark_fetch_doc_markdown", fake_fetch)
    monkeypatch.setattr(GatewayClient, "_execute_chat_turn_core", fake_core)
    return captured


# --- (d) B2 D5 grade at the search layer: title + URL combined ----------


def test_search_layer_exposes_title_and_url_combined(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = {
        "ok": True,
        "data": {
            "results": [
                {
                    "title_highlighted": "<h>Synth</h> Alpha",
                    "entity_type": "doc",
                    "result_meta": {
                        "token": "tok_alpha",
                        "doc_types": "docx",
                        "url": "https://example.invalid/alpha",
                        "owner_name": "Synth Owner",
                        "update_time_iso": "2026-01-01T00:00:00Z",
                    },
                }
            ]
        },
    }
    _install_search_stubs(monkeypatch, payload)
    result = asyncio.run(_synth_client()._rpc_docs_search({"query": "synth"}))

    assert len(result) == 1
    entry = result[0]
    # B2 D5: title identification + URL present together at this layer.
    assert entry["title"] == "Synth Alpha"
    assert entry["url"] == "https://example.invalid/alpha"
    # Paragraph-level location is NOT claimed: exact whitelist, no anchor.
    assert set(entry.keys()) == {
        "token",
        "title",
        "entity_type",
        "doc_types",
        "url",
        "owner_name",
        "update_time_iso",
    }
    assert not any("paragraph" in key or "anchor" in key for key in entry)


# --- (c) injection layer: title key only, URL/token dropped -------------


def test_injection_keeps_title_key_only(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _install_send_stubs(monkeypatch, {"tok_alpha": "synthetic body alpha"})
    client = _synth_client()

    reply = asyncio.run(
        client._rpc_session_send(
            {
                "session_id": "sess-synth",
                "install_id": "install-synth",
                "text": "",
                "doc_refs": [
                    {
                        "token": "tok_alpha",
                        "title": "Synth Alpha",
                        "url": "https://example.invalid/alpha",
                    }
                ],
            }
        )
    )

    assert captured["fetch_tokens"] == ["tok_alpha"]
    context_files = captured["body"]["context_files"]
    assert context_files == {"feishu-doc:Synth Alpha": "synthetic body alpha"}
    joined_keys = " ".join(context_files.keys())
    assert "example.invalid" not in joined_keys
    assert "tok_alpha" not in joined_keys
    assert reply["reply"] == "synth reply"


def test_injection_title_falls_back_to_token(monkeypatch: pytest.MonkeyPatch) -> None:
    captured = _install_send_stubs(monkeypatch, {"tok_solo": "synthetic body solo"})
    client = _synth_client()

    asyncio.run(
        client._rpc_session_send(
            {
                "session_id": "sess-synth",
                "install_id": "install-synth",
                "text": "question",
                "doc_refs": [
                    {"token": "tok_solo", "title": "", "url": "https://example.invalid/solo"}
                ],
            }
        )
    )

    assert captured["body"]["context_files"] == {"feishu-doc:tok_solo": "synthetic body solo"}


def test_injection_first_three_raw_refs_only(monkeypatch: pytest.MonkeyPatch) -> None:
    bodies = {f"tok_{n}": f"synthetic body {n}" for n in (1, 2, 3, 4)}
    captured = _install_send_stubs(monkeypatch, bodies)
    client = _synth_client()
    doc_refs = [
        {"token": f"tok_{n}", "title": f"Doc {n}", "url": f"https://example.invalid/{n}"}
        for n in (1, 2, 3, 4)
    ]

    asyncio.run(
        client._rpc_session_send(
            {
                "session_id": "sess-synth",
                "install_id": "install-synth",
                "text": "question",
                "doc_refs": doc_refs,
            }
        )
    )

    assert captured["fetch_tokens"] == ["tok_1", "tok_2", "tok_3"]
    assert set(captured["body"]["context_files"].keys()) == {
        "feishu-doc:Doc 1",
        "feishu-doc:Doc 2",
        "feishu-doc:Doc 3",
    }


def test_injection_invalid_ref_occupies_truncation_slot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bodies = {"tok_1": "synthetic body 1", "tok_2": "synthetic body 2", "tok_3": "synthetic body 3"}
    captured = _install_send_stubs(monkeypatch, bodies)
    client = _synth_client()

    asyncio.run(
        client._rpc_session_send(
            {
                "session_id": "sess-synth",
                "install_id": "install-synth",
                "text": "question",
                "doc_refs": [
                    {"title": "Missing Token Doc", "url": "https://example.invalid/dropped"},
                    {"token": "tok_1", "title": "Doc 1", "url": "https://example.invalid/1"},
                    {"token": "tok_2", "title": "Doc 2", "url": "https://example.invalid/2"},
                    {"token": "tok_3", "title": "Doc 3", "url": "https://example.invalid/3"},
                ],
            }
        )
    )

    # Slice is taken over raw refs first: the token-less ref consumes a
    # slot, so only tok_1/tok_2 are fetched (tok_3 never reached).
    assert captured["fetch_tokens"] == ["tok_1", "tok_2"]
    assert set(captured["body"]["context_files"].keys()) == {
        "feishu-doc:Doc 1",
        "feishu-doc:Doc 2",
    }


# --- FR-3/D2 gap pin: no document-operation audit event type/field ------
# Model-call audit remains background evidence only. When a doc-op audit
# event type lands (D2裁决另行立项), this pin must be updated deliberately.


def test_audit_event_model_has_no_document_operation_type() -> None:
    ts_source = (
        REPO_ROOT / "enterprise" / "packages" / "core-api" / "src" / "audit.ts"
    ).read_text(encoding="utf-8")
    go_source = (
        REPO_ROOT
        / "enterprise"
        / "apps"
        / "gateway"
        / "internal"
        / "audit"
        / "writer.go"
    ).read_text(encoding="utf-8")

    assert '"doc_fetch"' not in ts_source
    assert '"doc_search"' not in ts_source
    assert 'json:"doc_' not in go_source
    assert 'json:"document_' not in go_source
