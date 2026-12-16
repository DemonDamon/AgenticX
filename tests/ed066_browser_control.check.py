#!/usr/bin/env python3
"""ED-066 browser control handlers: open, snapshot/read, click, type, press_key.

Pins the agent_tools handler layer with a fake bridge transport: each
verb forwards exactly one bridge action (open also binds a profile),
invalid arguments are refused before the bridge, and typing into a
password element is routed through the confirm gate first. Page-side
execution and visible-browser agreement are target-machine matters:
this file never claims them.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli import agent_tools
from agenticx.tools.near_browser import url_guard

_PAGE_URL = "https://allowed.example/page"
_TITLE = "ED066-TITLE"
_CLICK_TEXT = "ED066-CLICK-ME"
_BODY = "ED066-VISIBLE-TEXT"
_PUBLIC_ANSWER = "93.184.216.34"
_SNAPSHOT: dict[str, Any] = {
    "ok": True,
    "url": _PAGE_URL,
    "title": _TITLE,
    "elements": [
        {
            "index": 0,
            "tag": "input",
            "type": "password",
            "text": "",
            "placeholder": "",
            "href": "",
            "value_len": 0,
            "is_password": True,
        },
        {
            "index": 1,
            "tag": "button",
            "type": "button",
            "text": _CLICK_TEXT,
            "placeholder": "",
            "href": "",
            "value_len": 0,
            "is_password": False,
        },
    ],
    "backend": "extension",
}


class _Session:
    _session_id = "sess-ed066"
    session_id = "sess-ed066"


class _Gate:
    last_denial_note = ""


def _install(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> list[tuple[str, dict[str, Any], float]]:
    monkeypatch.setenv("AGX_SESSIONS_ROOT", str(tmp_path))
    monkeypatch.setattr(url_guard, "_default_resolve", lambda _h: [_PUBLIC_ANSWER])
    calls: list[tuple[str, dict[str, Any], float]] = []

    async def fake_http(
        _session: Any, action: str, payload: Any = None, *, timeout_sec: float
    ) -> str:
        body = dict(payload or {})
        calls.append((action, body, timeout_sec))
        if action == "open":
            return json.dumps(
                {
                    "ok": True,
                    "action": action,
                    "url": body.get("url"),
                    "title": _TITLE,
                    "tab_id": 7,
                    "backend": "extension",
                }
            )
        if action == "snapshot":
            return json.dumps(_SNAPSHOT)
        if action == "extract_text":
            return json.dumps(
                {
                    "ok": True,
                    "action": action,
                    "url": _PAGE_URL,
                    "title": _TITLE,
                    "text": f"{_BODY}\nsecond line",
                    "backend": "extension",
                }
            )
        return json.dumps(
            {
                "ok": True,
                "action": action,
                "url": _PAGE_URL,
                "title": _TITLE,
                "backend": "extension",
            }
        )

    monkeypatch.setattr(agent_tools, "_tool_near_browser_http", fake_http)
    return calls


def _patch_confirm(
    monkeypatch: pytest.MonkeyPatch, verdict: bool
) -> list[tuple[str, dict[str, Any]]]:
    seen: list[tuple[str, dict[str, Any]]] = []

    async def fake_confirm(
        question: str,
        *,
        confirm_gate: Any,
        context: Any = None,
        emit_event: Any = None,
        session: Any = None,
    ) -> bool:
        seen.append((question, dict(context or {})))
        return verdict

    monkeypatch.setattr(agent_tools, "_confirm", fake_confirm)
    return seen


async def test_open_reaches_bridge_and_attaches_profile_id(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_open({"url": _PAGE_URL}, _Session())
    profile_id = json.loads(result)["profile_id"]
    assert profile_id
    assert json.loads(result) == {
        "ok": True,
        "action": "open",
        "url": _PAGE_URL,
        "title": _TITLE,
        "tab_id": 7,
        "backend": "extension",
        "profile_id": profile_id,
    }
    assert calls == [("open", {"url": _PAGE_URL, "profile_id": profile_id}, 30.0)]


async def test_open_missing_url_blocked_before_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_open({}, _Session())
    assert result == "ERROR: near_browser_open requires parameter url"
    assert calls == []


async def test_snapshot_returns_indexed_elements_verbatim(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_snapshot({}, _Session())
    assert json.loads(result) == _SNAPSHOT
    assert json.loads(result)["elements"][1]["text"] == _CLICK_TEXT
    assert calls == [("snapshot", {}, 20.0)]


async def test_extract_text_forwards_query_and_returns_visible_text(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_extract_text(
        {"query": "VISIBLE"}, _Session()
    )
    assert json.loads(result)["text"] == f"{_BODY}\nsecond line"
    assert calls == [("extract_text", {"query": "VISIBLE"}, 20.0)]
    calls.clear()
    await agent_tools._tool_near_browser_extract_text({}, _Session())
    assert calls == [("extract_text", {}, 20.0)]


async def test_click_valid_index_forwards_to_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_click({"index": 1}, _Session())
    assert json.loads(result)["ok"] is True
    assert calls == [("click", {"index": 1}, 20.0)]


async def test_click_missing_or_bool_index_blocked_before_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    for arguments in ({}, {"index": True}, {"index": "x"}):
        result = await agent_tools._tool_near_browser_click(arguments, _Session())
        assert result == "ERROR: near_browser_click requires integer parameter index"
    assert calls == []


async def test_type_password_gate_denied_then_approved(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    denied_seen = _patch_confirm(monkeypatch, False)
    result = await agent_tools._tool_near_browser_type(
        {"index": 0, "text": "secret-long-value"}, _Session(), confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 应用内浏览器密码输入未执行（用户拒绝）"
    assert calls == [("snapshot", {}, 20.0)]
    assert denied_seen == [
        (
            "将在应用内浏览器密码框输入（预览 'sec…'）— 是否继续？",
            {"tool": "near_browser_type", "risk": "computer_use"},
        )
    ]
    calls.clear()
    _patch_confirm(monkeypatch, True)
    result = await agent_tools._tool_near_browser_type(
        {"index": 0, "text": "secret-long-value"}, _Session(), confirm_gate=_Gate()
    )
    assert json.loads(result)["ok"] is True
    assert calls == [
        ("snapshot", {}, 20.0),
        ("type", {"index": 0, "text": "secret-long-value", "submit": False}, 20.0),
    ]


async def test_type_plain_text_skips_confirm_and_stale_index_errors(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    seen = _patch_confirm(monkeypatch, False)
    result = await agent_tools._tool_near_browser_type(
        {"index": 1, "text": "hello"}, _Session(), confirm_gate=_Gate()
    )
    assert json.loads(result)["ok"] is True
    assert seen == []
    assert calls == [
        ("snapshot", {}, 20.0),
        ("type", {"index": 1, "text": "hello", "submit": False}, 20.0),
    ]
    calls.clear()
    result = await agent_tools._tool_near_browser_type(
        {"index": 99, "text": "x"}, _Session(), confirm_gate=_Gate()
    )
    assert result == "ERROR: index not found in latest snapshot; call near_browser_snapshot first"
    assert calls == [("snapshot", {}, 20.0)]


async def test_press_key_missing_and_enter_forwards(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _install(monkeypatch, tmp_path)
    result = await agent_tools._tool_near_browser_press_key({}, _Session())
    assert result == "ERROR: near_browser_press_key requires parameter key"
    assert calls == []
    result = await agent_tools._tool_near_browser_press_key({"key": "Enter"}, _Session())
    assert json.loads(result)["ok"] is True
    assert calls == [("press_key", {"key": "Enter"}, 20.0)]
