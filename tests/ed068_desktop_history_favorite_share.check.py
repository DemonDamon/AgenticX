#!/usr/bin/env python3
"""ED-068 desktop: history, message favorite, and local-only sharing boundary.

Plan: 2026-12-16-ed-068-desktop-sharing §5.1/§6.

Pins only local desktop behavior: session list filtered by avatar, body
search filtered by avatar, opening a stored session, and message-favorite
save/dedupe/list through the real Studio routes. Desktop share surfaces
(copy text, share image, PDF export, internal forward) are local-file /
local-session behavior; no portal sharing route is called from desktop
sources and no Studio sharing route exists. Cross-user sharing stays
blocked at the desktop initiator seam (ED-021 owns the portal side).

Author: Damon Li
"""

from __future__ import annotations

import os
import tempfile
import uuid
from pathlib import Path
from typing import Any

_BOOT_HOME = tempfile.mkdtemp(prefix="ed068-home-")
_BOOT_AGX = tempfile.mkdtemp(prefix="ed068-agx-")
os.environ.setdefault("HOME", _BOOT_HOME)
os.environ.setdefault("AGX_HOME", _BOOT_AGX)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[1]
SYNTHETIC_SESSION_VALUE = "ed068-synthetic-token"
HIST_A = "ED068-HIST-AAA alpha"
HIST_B = "ED068-HIST-BBB beta"
FAV_CONTENT = "ED068-FAV-CONTENT"
_SHARE_ROUTE_SYNTHETIC_SESSION_VALUES = ("/share", "sharing", "/grant", "/invite", "grantee")


def _world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, Any, str, str]:
    """Real Studio app over synthetic local sessions in an isolated HOME."""
    home = tmp_path / "home"
    agx = tmp_path / "agx-home"
    home.mkdir(exist_ok=True)
    agx.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("AGX_HOME", str(agx))
    monkeypatch.setenv("AGENTICX_HOME", str(agx))
    monkeypatch.setenv("AGENTICX_WORKSPACE_DIR", str(agx / "workspace"))
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", SYNTHETIC_SESSION_VALUE)

    from agenticx.studio.server import create_studio_app

    app = create_studio_app()
    manager = app.state.session_manager
    client = TestClient(app)

    def make(avatar_id: str, body: str) -> str:
        sid = str(uuid.uuid4())
        managed = manager.create(session_id=sid)
        managed.avatar_id = avatar_id
        managed.studio_session.chat_history.append(
            {"role": "user", "content": body, "timestamp": 1}
        )
        managed.studio_session.chat_history.append(
            {"role": "assistant", "content": "reply " + body, "timestamp": 2}
        )
        assert manager.persist(sid) is True
        return sid

    sess_a = make("av-a", HIST_A)
    sess_b = make("av-b", HIST_B)
    return client, app, sess_a, sess_b


def _headers() -> dict[str, str]:
    return {"x-agx-desktop-token": SYNTHETIC_SESSION_VALUE}


def _read(rel: str) -> str:
    return (REPO_ROOT / rel).read_text(encoding="utf-8", errors="ignore")


def test_history_list_filters_by_avatar_and_opens_messages(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, sess_a, sess_b = _world(tmp_path, monkeypatch)

    all_resp = client.get("/api/sessions", headers=_headers())
    assert all_resp.status_code == 200
    all_rows = all_resp.json()["sessions"]
    assert {row["session_id"] for row in all_rows} == {sess_a, sess_b}

    filtered_resp = client.get(
        "/api/sessions", headers=_headers(), params={"avatar_id": "av-a"}
    )
    assert filtered_resp.status_code == 200
    filtered = filtered_resp.json()["sessions"]
    assert [row["session_id"] for row in filtered] == [sess_a]
    assert filtered[0]["avatar_id"] == "av-a"

    opened = client.get(
        "/api/session/messages",
        headers=_headers(),
        params={"session_id": sess_a},
    )
    assert opened.status_code == 200
    body = opened.json()
    assert body["ok"] is True
    assert [m["content"] for m in body["messages"]] == [HIST_A, "reply " + HIST_A]


def test_history_search_respects_avatar_filter(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, sess_a, _sess_b = _world(tmp_path, monkeypatch)
    query = HIST_A.split()[0]

    hit_resp = client.get(
        "/api/sessions/search",
        headers=_headers(),
        params={"q": query, "avatar_id": "av-a"},
    )
    assert hit_resp.status_code == 200
    hits = hit_resp.json()["hits"]
    assert [h["session_id"] for h in hits] == [sess_a]
    assert query in hits[0]["snippet"]

    miss_resp = client.get(
        "/api/sessions/search",
        headers=_headers(),
        params={"q": query, "avatar_id": "av-b"},
    )
    assert miss_resp.status_code == 200
    assert miss_resp.json()["hits"] == []


def test_favorite_save_dedupe_and_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, sess_a, _sess_b = _world(tmp_path, monkeypatch)
    payload = {
        "session_id": sess_a,
        "message_id": "m1",
        "content": FAV_CONTENT,
        "role": "assistant",
    }

    first = client.post("/api/memory/save", headers=_headers(), json=payload)
    assert first.status_code == 200
    assert first.json()["ok"] is True
    assert first.json()["already_saved"] is False
    assert first.json()["saved_count"] == 1

    second = client.post("/api/memory/save", headers=_headers(), json=payload)
    assert second.status_code == 200
    assert second.json()["already_saved"] is True
    assert second.json()["saved_count"] == 1

    listed = client.get("/api/memory/favorites", headers=_headers())
    assert listed.status_code == 200
    items = listed.json()["items"]
    assert [(i["message_id"], i["content"], i["session_id"]) for i in items] == [
        ("m1", FAV_CONTENT, sess_a)
    ]


def test_desktop_share_surfaces_are_local_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _client, app, _sess_a, _sess_b = _world(tmp_path, monkeypatch)

    paths = [
        route.path
        for route in getattr(app, "routes", []) or []
        if isinstance(getattr(route, "path", None), str)
    ]
    assert "/api/messages/forward" in paths
    lowered = [p.lower() for p in paths]
    assert [
        p for p in lowered
        if any(token in p for token in _SHARE_ROUTE_SYNTHETIC_SESSION_VALUES)
    ] == []

    chat_pane = _read("desktop/src/components/ChatPane.tsx")
    for anchor in (
        "/api/memory/save",
        "favoriteMessage",
        "shareSelectedAsText",
        "exportMessagesPdf",
        "ShareImagePreviewModal",
    ):
        assert anchor in chat_pane

    assert "setPaneHistoryJumpMessageId" in _read(
        "desktop/src/components/SessionHistoryPanel.tsx"
    )
    assert "matchesSidebarAvatarFilter(row, avatarFilter)" in _read(
        "desktop/src/components/sidebar/SidebarSessionHistory.tsx"
    )
    assert "/api/memory/favorites" in _read(
        "desktop/src/components/SettingsPanel.tsx"
    )

    offenders = [
        str(p.relative_to(REPO_ROOT))
        for p in (REPO_ROOT / "desktop/src").rglob("*")
        if p.is_file()
        and p.suffix in {".ts", ".tsx"}
        and "/api/chat/shares" in p.read_text(encoding="utf-8", errors="ignore")
    ]
    assert offenders == []
