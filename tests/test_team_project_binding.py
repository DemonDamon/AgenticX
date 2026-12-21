#!/usr/bin/env python3
"""Tests for 1:1 personal project (Team) to local GroupChatConfig binding.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agenticx.studio.server import create_studio_app


@pytest.fixture()
def project_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app


def test_auto_create_group_and_sync_members_and_rename(project_client) -> None:
    client, app = project_client
    avatar_one = app.state.avatar_registry.create_avatar(name="Researcher", role="Research")
    avatar_two = app.state.avatar_registry.create_avatar(name="Writer", role="Writing")

    created = client.post(
        "/api/teams",
        json={
            "name": "Alpha Launch",
            "description": "Coordinate launch deliverables",
            "auto_create_group": True,
        },
    )
    assert created.status_code == 200, created.text
    team = created.json()["team"]
    group_id = team.get("group_id")
    assert isinstance(group_id, str) and group_id

    group = app.state.group_registry.get_group(group_id)
    assert group is not None
    assert group.name == "Alpha Launch"
    assert group.routing == "intelligent"
    assert group.avatar_ids == []

    # Adding agent members updates the bound group's avatar_ids.
    m1 = client.post(
        f"/api/teams/{team['id']}/members",
        json={"member_kind": "agent", "avatar_id": avatar_one.id, "role_key": "research", "role_name": "Research"},
    )
    assert m1.status_code == 200, m1.text
    m2 = client.post(
        f"/api/teams/{team['id']}/members",
        json={"member_kind": "agent", "avatar_id": avatar_two.id, "role_key": "writer", "role_name": "Writer"},
    )
    assert m2.status_code == 200, m2.text
    assert app.state.group_registry.get_group(group_id).avatar_ids == [avatar_one.id, avatar_two.id]

    # Removing an agent member removes its avatar from the bound group.
    removed = client.delete(f"/api/teams/{team['id']}/members/{m1.json()['member']['member_id']}")
    assert removed.status_code == 200
    assert app.state.group_registry.get_group(group_id).avatar_ids == [avatar_two.id]

    # Renaming the project updates the bound group's name.
    renamed = client.patch(f"/api/teams/{team['id']}", json={"name": "Alpha v2"})
    assert renamed.status_code == 200
    assert app.state.group_registry.get_group(group_id).name == "Alpha v2"

    # Legacy create without auto_create_group does not add group_id to response keys.
    legacy = client.post("/api/teams", json={"name": "Legacy Team"})
    assert legacy.status_code == 200
    assert "group_id" not in legacy.json()["team"]


def test_ensure_group_is_idempotent_and_creator_only(project_client) -> None:
    client, app = project_client
    avatar = app.state.avatar_registry.create_avatar(name="Coder", role="Dev")

    legacy = client.post("/api/teams", json={"name": "Existing Team"})
    assert legacy.status_code == 200
    team_id = legacy.json()["team"]["id"]
    assert "group_id" not in legacy.json()["team"]

    added = client.post(
        f"/api/teams/{team_id}/members",
        json={"member_kind": "agent", "avatar_id": avatar.id, "role_key": "dev", "role_name": "Dev"},
    )
    assert added.status_code == 200

    # Non-creator cannot bind a group.
    denied = client.post(f"/api/teams/{team_id}/ensure-group", json={"actor": "alice"})
    assert denied.status_code == 403
    assert denied.json()["detail"] == "mentor_permission_denied"

    # Creator binds a 1:1 group pre-populated with existing agent members.
    ensured = client.post(f"/api/teams/{team_id}/ensure-group", json={})
    assert ensured.status_code == 200, ensured.text
    body = ensured.json()
    group_id = body["team"]["group_id"]
    assert group_id and body["group"]["id"] == group_id
    assert body["group"]["avatar_ids"] == [avatar.id]

    # Calling ensure-group again is idempotent and returns the same group.
    again = client.post(f"/api/teams/{team_id}/ensure-group", json={})
    assert again.status_code == 200
    assert again.json()["team"]["group_id"] == group_id
    assert again.json()["group"]["id"] == group_id

    # Unknown team returns 404.
    missing = client.post("/api/teams/does-not-exist/ensure-group", json={})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"
