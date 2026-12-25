#!/usr/bin/env python3
"""Tests for 1:N project group chats, adoption, promotion and context.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agenticx.avatar.group_chat import GroupChatRegistry
from agenticx.runtime.prompts.meta_agent import build_meta_agent_system_prompt
from agenticx.studio.server import create_studio_app
from agenticx.studio.session_manager import StudioSession
from agenticx.team.project_context import build_project_context_block
from agenticx.team.registry import TeamRegistry


@pytest.fixture()
def project_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home"


def _make_project(client, app, name: str = "Alpha", norms: str = ""):
    avatars = []
    for label in ("Researcher", "Writer", "Coder"):
        avatars.append(
            app.state.avatar_registry.create_avatar(name=label, role=label)
        )
    created = client.post(
        "/api/teams",
        json={"name": name, "norms": norms, "auto_create_group": True},
    )
    assert created.status_code == 200, created.text
    team = created.json()["team"]
    members = []
    for idx, avatar in enumerate(avatars):
        resp = client.post(
            f"/api/teams/{team['id']}/members",
            json={
                "member_kind": "agent",
                "avatar_id": avatar.id,
                "role_key": f"role_{idx}",
                "role_name": f"Role{idx}",
            },
        )
        assert resp.status_code == 200, resp.text
        members.append(resp.json()["member"])
    outsider = app.state.avatar_registry.create_avatar(
        name="Outsider", role="Outsider"
    )
    return team, avatars, members, outsider


def test_create_sub_group_auto_name_empty_and_validation(project_client) -> None:
    client, app, _home = project_client
    team, avatars, _members, outsider = _make_project(client, app)

    # Main group created via auto_create_group carries team_id / kind=main.
    main_group = app.state.group_registry.get_group(team["group_id"])
    assert main_group is not None
    assert main_group.team_id == team["id"]
    assert main_group.group_kind == "main"

    resp = client.post(
        f"/api/teams/{team['id']}/groups",
        json={"avatar_ids": [avatars[0].id, avatars[1].id, avatars[0].id]},
    )
    assert resp.status_code == 200, resp.text
    group = resp.json()["group"]
    assert group["team_id"] == team["id"]
    assert group["group_kind"] == "sub"
    assert group["avatar_ids"] == [avatars[0].id, avatars[1].id]
    assert group["name"] == "Role0 · Role1"
    assert group["routing"] == "intelligent"

    named = client.post(
        f"/api/teams/{team['id']}/groups",
        json={"name": "  Sprint plan  ", "avatar_ids": [avatars[2].id]},
    )
    assert named.status_code == 200, named.text
    assert named.json()["group"]["name"] == "Sprint plan"

    solo = client.post(
        f"/api/teams/{team['id']}/groups",
        json={"avatar_ids": []},
    )
    assert solo.status_code == 200, solo.text
    solo_group = solo.json()["group"]
    assert solo_group["avatar_ids"] == []
    assert solo_group["name"] == "Alpha · 专题讨论"
    assert solo_group["group_kind"] == "sub"

    bad = client.post(
        f"/api/teams/{team['id']}/groups",
        json={"avatar_ids": [outsider.id]},
    )
    assert bad.status_code == 422
    assert bad.json()["detail"] == "invalid_team_payload"

    bad_type = client.post(
        f"/api/teams/{team['id']}/groups",
        json={"avatar_ids": avatars[0].id},
    )
    assert bad_type.status_code == 422
    assert bad_type.json()["detail"] == "invalid_team_payload"

    denied = client.post(
        f"/api/teams/{team['id']}/groups",
        json={"avatar_ids": [], "actor": "alice"},
    )
    assert denied.status_code == 403
    assert denied.json()["detail"] == "mentor_permission_denied"

    missing = client.post(
        "/api/teams/nope/groups",
        json={"avatar_ids": []},
    )
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"


def test_list_groups_main_first_then_updated_desc(project_client) -> None:
    client, app, _home = project_client
    team, avatars, _members, _outsider = _make_project(client, app)

    first = client.post(
        f"/api/teams/{team['id']}/groups", json={"avatar_ids": [avatars[0].id]}
    ).json()["group"]
    second = client.post(
        f"/api/teams/{team['id']}/groups", json={"avatar_ids": [avatars[1].id]}
    ).json()["group"]

    listed = client.get(f"/api/teams/{team['id']}/groups")
    assert listed.status_code == 200, listed.text
    ids = [g["id"] for g in listed.json()["groups"]]
    assert ids[0] == team["group_id"]
    assert set(ids) == {team["group_id"], first["id"], second["id"]}

    missing = client.get("/api/teams/nope/groups")
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"


def test_ensure_group_backfills_team_binding(project_client) -> None:
    client, app, _home = project_client
    avatar = app.state.avatar_registry.create_avatar(name="Solo", role="Solo")
    created = client.post("/api/teams", json={"name": "LegacyOnly"})
    assert created.status_code == 200, created.text
    team_id = created.json()["team"]["id"]
    # Simulate a pre-existing main group with no team binding.
    legacy = app.state.group_registry.create_group(
        name="LegacyOnly", avatar_ids=[avatar.id], routing="intelligent"
    )
    app.state.team_registry.update_team(
        team_id, {"group_id": legacy.id}, actor="local-owner"
    )
    ensured = client.post(f"/api/teams/{team_id}/ensure-group", json={})
    assert ensured.status_code == 200, ensured.text
    group = app.state.group_registry.get_group(legacy.id)
    assert group is not None
    assert group.team_id == team_id
    assert group.group_kind == "main"
    assert ensured.json()["group"]["team_id"] == team_id


def test_adopt_unassigned_and_conflicts(project_client) -> None:
    client, app, _home = project_client
    team, _avatars, _members, _outsider = _make_project(client, app)
    other_team, _a2, _m2, _o2 = _make_project(client, app, name="Beta")

    legacy = app.state.group_registry.create_group(
        name="Old chat", avatar_ids=[], routing="intelligent"
    )
    adopted = client.post(
        f"/api/teams/{team['id']}/groups/adopt",
        json={"group_id": legacy.id},
    )
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["group"]["team_id"] == team["id"]
    assert adopted.json()["group"]["group_kind"] == "sub"

    conflict = client.post(
        f"/api/teams/{other_team['id']}/groups/adopt",
        json={"group_id": legacy.id},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "group_already_assigned"

    missing = client.post(
        f"/api/teams/{team['id']}/groups/adopt",
        json={"group_id": "no-such-group"},
    )
    assert missing.status_code == 404
    assert missing.json()["detail"] == "group_not_found"

    empty = client.post(
        f"/api/teams/{team['id']}/groups/adopt",
        json={"group_id": "  "},
    )
    assert empty.status_code == 422

    denied2 = client.post(
        f"/api/teams/{team['id']}/groups/adopt",
        json={"group_id": legacy.id, "actor": "alice"},
    )
    assert denied2.status_code == 403
    assert denied2.json()["detail"] == "mentor_permission_denied"


def test_from_group_promotes_and_copies_members(project_client) -> None:
    client, app, _home = project_client
    av_one = app.state.avatar_registry.create_avatar(name="AlphaOne", role="R1")
    av_two = app.state.avatar_registry.create_avatar(name="BetaTwo", role="R2")
    legacy = app.state.group_registry.create_group(
        name="Weekly sync",
        avatar_ids=[av_one.id, av_two.id],
        routing="intelligent",
    )

    promoted = client.post(
        "/api/teams/from-group",
        json={"group_id": legacy.id},
    )
    assert promoted.status_code == 200, promoted.text
    body = promoted.json()
    team = body["team"]
    group = body["group"]
    assert team["name"] == "Weekly sync"
    assert team["group_id"] == legacy.id
    assert group["id"] == legacy.id
    assert group["team_id"] == team["id"]
    assert group["group_kind"] == "main"

    members_resp = client.get(f"/api/teams/{team['id']}/members")
    assert members_resp.status_code == 200
    members = members_resp.json()["members"]
    agent_members = [m for m in members if m["member_kind"] == "agent"]
    assert [m["avatar_id"] for m in agent_members] == [av_one.id, av_two.id]
    assert [m["role_name"] for m in agent_members] == ["AlphaOne", "BetaTwo"]

    again = client.post(
        "/api/teams/from-group",
        json={"group_id": legacy.id},
    )
    assert again.status_code == 409
    assert again.json()["detail"] == "group_already_assigned"

    missing = client.post(
        "/api/teams/from-group",
        json={"group_id": "nope-group"},
    )
    assert missing.status_code == 404
    assert missing.json()["detail"] == "group_not_found"

    named_legacy = app.state.group_registry.create_group(
        name="Second sync", avatar_ids=[], routing="intelligent"
    )
    named = client.post(
        "/api/teams/from-group",
        json={"group_id": named_legacy.id, "name": "Custom Project"},
    )
    assert named.status_code == 200, named.text
    assert named.json()["team"]["name"] == "Custom Project"


def _write_session(sessions_root: Path, sid: str, group_id: str, messages) -> None:
    session_dir = sessions_root / sid
    session_dir.mkdir(parents=True, exist_ok=True)
    (session_dir / "metadata.json").write_text(
        json.dumps({"avatar_id": f"group:{group_id}"}), encoding="utf-8"
    )
    (session_dir / "messages.json").write_text(
        json.dumps(messages, ensure_ascii=False), encoding="utf-8"
    )


def _write_work_items(group_root: Path, group_id: str, items) -> None:
    group_dir = Path(group_root) / group_id
    group_dir.mkdir(parents=True, exist_ok=True)
    (group_dir / "work_items.json").write_text(
        json.dumps({"doc_version": 1, "items": items}, ensure_ascii=False),
        encoding="utf-8",
    )


def test_project_context_block_isolated_per_team(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    team_registry = TeamRegistry(root=tmp_path / "agx_home" / "teams")
    group_registry = GroupChatRegistry(root=tmp_path / "agx_home" / "groups")
    sessions_root = tmp_path / "agx_home" / "sessions"

    team_a = team_registry.create_team("ProjectA", norms="NormA secret norms")
    main_a = group_registry.create_group(
        name="MainA", avatar_ids=[], team_id=team_a.id, group_kind="main"
    )
    team_registry.update_team(team_a.id, {"group_id": main_a.id})
    sub_b = group_registry.create_group(
        name="SubB", avatar_ids=[], team_id=team_a.id, group_kind="sub"
    )
    team_x = team_registry.create_team("ProjectX", norms="NormX hidden")
    main_x = group_registry.create_group(
        name="MainX", avatar_ids=[], team_id=team_x.id, group_kind="main"
    )
    team_registry.update_team(team_x.id, {"group_id": main_x.id})
    sub_x = group_registry.create_group(
        name="SubX", avatar_ids=[], team_id=team_x.id, group_kind="sub"
    )

    _write_session(
        sessions_root,
        "sess-b",
        sub_b.id,
        [
            {"role": "user", "content": "B topic alpha-secret"},
            {"role": "assistant", "content": "B reply beta-secret"},
            {"role": "assistant", "content": "[系统通知] ignore me"},
        ],
    )
    _write_session(
        sessions_root,
        "sess-x",
        sub_x.id,
        [{"role": "user", "content": "X topic x-secret-leak"}],
    )
    _write_work_items(
        group_registry.root,
        sub_b.id,
        [{"id": "wi_1", "group_id": sub_b.id, "title": "B task title", "status": "open"}],
    )

    block = build_project_context_block(
        main_a.id,
        team_registry=team_registry,
        group_registry=group_registry,
        sessions_root=sessions_root,
    )
    assert "ProjectA" in block
    assert "NormA secret norms" in block
    assert "SubB" in block
    assert "B topic alpha-secret" in block
    assert "B reply beta-secret" in block
    assert "B task title" in block
    assert "open" in block
    assert "x-secret-leak" not in block
    assert "NormX hidden" not in block
    assert "ProjectX" not in block
    assert "SubX" not in block
    assert "ignore me" not in block
    assert len(block) <= 2000

    assert build_project_context_block("") == ""
    unassigned = group_registry.create_group(
        name="Loose", avatar_ids=[], routing="intelligent"
    )
    assert (
        build_project_context_block(
            unassigned.id,
            team_registry=team_registry,
            group_registry=group_registry,
            sessions_root=sessions_root,
        )
        == ""
    )


def test_meta_prompt_includes_same_project_sibling_only(project_client) -> None:
    client, app, home = project_client
    team, avatars, _members, _outsider = _make_project(
        client, app, name="PromptProj", norms="PromptNorms here"
    )
    sub_resp = client.post(
        f"/api/teams/{team['id']}/groups",
        json={"name": "SiblingChat", "avatar_ids": [avatars[0].id]},
    )
    assert sub_resp.status_code == 200, sub_resp.text
    sub_group = sub_resp.json()["group"]

    other_created = client.post(
        "/api/teams", json={"name": "OtherProj", "auto_create_group": True}
    )
    assert other_created.status_code == 200, other_created.text
    other_main_id = other_created.json()["team"]["group_id"]
    other_sub = app.state.group_registry.create_group(
        name="OtherSub",
        avatar_ids=[],
        team_id=other_created.json()["team"]["id"],
        group_kind="sub",
    )

    sessions_root = home / "sessions"
    _write_session(
        sessions_root,
        "sess-sibling",
        sub_group["id"],
        [{"role": "user", "content": "sibling-visible-marker"}],
    )
    _write_session(
        sessions_root,
        "sess-other",
        other_sub.id,
        [{"role": "user", "content": "other-project-hidden-marker"}],
    )
    _write_session(
        sessions_root,
        "sess-other-main",
        other_main_id,
        [{"role": "user", "content": "other-main-hidden-marker"}],
    )
    _write_work_items(
        home / "groups",
        sub_group["id"],
        [
            {
                "id": "wi_9",
                "group_id": sub_group["id"],
                "title": "sibling-task-marker",
                "status": "in_progress",
            }
        ],
    )

    session = StudioSession()
    prompt = build_meta_agent_system_prompt(
        session,
        group_chat={
            "id": team["group_id"],
            "name": team["name"],
            "avatar_ids": [a.id for a in avatars],
        },
        include_volatile=False,
    )
    assert "sibling-visible-marker" in prompt
    assert "sibling-task-marker" in prompt
    assert "PromptNorms here" in prompt
    assert "other-project-hidden-marker" not in prompt
    assert "other-main-hidden-marker" not in prompt
    assert "OtherProj" not in prompt
