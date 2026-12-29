#!/usr/bin/env python3
"""Studio API tests for /api/teams* routes and the AGX_TEAM_SPACE switch.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from agenticx.avatar.registry import AvatarConfig
from agenticx.studio.server import create_studio_app
from agenticx.team import TeamRegistry


TEAM_KEYS = {
    "id",
    "scope",
    "name",
    "description",
    "norms",
    "repo_bindings",
    "cloud_env",
    "created_by",
    "created_at",
    "updated_at",
    "assistant",
}


@pytest.fixture()
def team_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home" / "teams"


def test_create_list_get_rename_delete_team_via_api(team_client) -> None:
    client, _app, _root = team_client
    created = client.post(
        "/api/teams",
        json={
            "name": "产品研发组",
            "description": "负责交付",
            "norms": "先写测试",
            "repo_bindings": [{"path": "/repo/a", "kind": "git"}],
            "cloud_env": {"region": "cn"},
        },
    )
    assert created.status_code == 200
    assert set(created.json().keys()) == {"team"}
    team = created.json()["team"]
    assert set(team.keys()) == TEAM_KEYS
    assert team["assistant"] == {"name": "团队助理"}
    assert team["scope"] == "local"
    assert team["created_by"] == "local-owner"
    assert team["name"] == "产品研发组"
    assert team["description"] == "负责交付"
    assert team["norms"] == "先写测试"
    assert team["repo_bindings"] == [{"path": "/repo/a", "kind": "git"}]
    assert team["cloud_env"] == {"region": "cn"}
    team_id = team["id"]

    listed = client.get("/api/teams")
    assert listed.status_code == 200
    assert set(listed.json().keys()) == {"teams"}
    assert [t["id"] for t in listed.json()["teams"]] == [team_id]

    detail = client.get(f"/api/teams/{team_id}")
    assert detail.status_code == 200
    assert set(detail.json().keys()) == {"team", "members"}
    assert detail.json()["team"] == team
    assert detail.json()["members"] == []

    patched = client.patch(f"/api/teams/{team_id}", json={"name": "新名字", "norms": "新规范"})
    assert patched.status_code == 200
    assert set(patched.json().keys()) == {"team"}
    updated = patched.json()["team"]
    assert updated["name"] == "新名字"
    assert updated["norms"] == "新规范"
    assert updated["description"] == "负责交付"
    assert updated["repo_bindings"] == [{"path": "/repo/a", "kind": "git"}]
    assert updated["cloud_env"] == {"region": "cn"}

    deleted = client.delete(f"/api/teams/{team_id}")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True}

    missing = client.get(f"/api/teams/{team_id}")
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"
    assert client.get("/api/teams").json()["teams"] == []


def test_team_duplicate_name_409(team_client) -> None:
    client, _app, _root = team_client
    first = client.post("/api/teams", json={"name": "研发组"})
    assert first.status_code == 200
    dup = client.post("/api/teams", json={"name": "研发组"})
    assert dup.status_code == 409
    assert dup.json()["detail"] == "team_name_conflict"

    other = client.post("/api/teams", json={"name": "另一个组"})
    assert other.status_code == 200
    other_id = other.json()["team"]["id"]
    rename_dup = client.patch(f"/api/teams/{other_id}", json={"name": "研发组"})
    assert rename_dup.status_code == 409
    assert rename_dup.json()["detail"] == "team_name_conflict"

    teams = client.get("/api/teams").json()["teams"]
    assert len(teams) == 2


def test_team_not_found_404_and_invalid_fields_422(team_client) -> None:
    client, _app, _root = team_client
    for resp in (
        client.get("/api/teams/missing"),
        client.patch("/api/teams/missing", json={"name": "x"}),
        client.patch("/api/teams/missing", json={"bogus": 1}),
        client.delete("/api/teams/missing"),
        client.get("/api/teams/missing/members"),
    ):
        assert resp.status_code == 404
        assert resp.json()["detail"] == "team_not_found"

    invalid_bodies = [
        {"name": ""},
        {"name": "x", "bogus": 1},
        {"name": "x", "scope": "org"},
        {"name": "x", "scope": ["local"]},
        {"name": "x", "repo_bindings": "bad"},
        {"name": "x", "cloud_env": []},
    ]
    for body in invalid_bodies:
        resp = client.post("/api/teams", json=body)
        assert resp.status_code == 422, body

    normal = client.post("/api/teams", json={"name": "正常队"})
    assert normal.status_code == 200
    normal_id = normal.json()["team"]["id"]
    for body in ({"bogus": 1}, {"name": ""}):
        resp = client.patch(f"/api/teams/{normal_id}", json=body)
        assert resp.status_code == 422, body

    teams = client.get("/api/teams").json()["teams"]
    assert len(teams) == 1
    assert teams[0]["name"] == "正常队"


def test_team_admin_permission_403(team_client) -> None:
    client, _app, _root = team_client
    created = client.post("/api/teams", json={"name": "权限队", "actor": "alice"})
    assert created.status_code == 200
    team_id = created.json()["team"]["id"]
    assert created.json()["team"]["created_by"] == "alice"

    default_actor = client.patch(f"/api/teams/{team_id}", json={"norms": "x"})
    assert default_actor.status_code == 403
    assert default_actor.json()["detail"] == "mentor_permission_denied"

    alice_query = client.patch(f"/api/teams/{team_id}?actor=alice", json={"norms": "x"})
    assert alice_query.status_code == 200

    bob_query = client.patch(
        f"/api/teams/{team_id}?actor=bob", json={"norms": "x", "actor": "alice"}
    )
    assert bob_query.status_code == 200

    bob_unknown = client.patch(
        f"/api/teams/{team_id}", json={"bogus": 1, "actor": "bob"}
    )
    assert bob_unknown.status_code == 403
    assert bob_unknown.json()["detail"] == "mentor_permission_denied"

    bob_delete = client.delete(f"/api/teams/{team_id}?actor=bob")
    assert bob_delete.status_code == 403
    assert bob_delete.json()["detail"] == "mentor_permission_denied"

    alice_delete = client.delete(f"/api/teams/{team_id}?actor=alice")
    assert alice_delete.status_code == 200
    assert alice_delete.json() == {"ok": True}


def test_member_create_list_patch_delete_and_validation(team_client) -> None:
    client, _app, _root = team_client
    team = client.post("/api/teams", json={"name": "团队A", "actor": "alice"}).json()["team"]
    team_id = team["id"]
    base = f"/api/teams/{team_id}/members"

    created = client.post(
        base,
        json={
            "member_kind": "agent",
            "avatar_id": "av-1",
            "role_key": "dev",
            "role_name": "开发",
            "co_mentors": ["carol"],
            "card": {"prompt": "p1", "tools": ["bash"]},
            "actor": "alice",
        },
    )
    assert created.status_code == 200
    assert set(created.json().keys()) == {"member"}
    member = created.json()["member"]
    member_id = member["member_id"]
    expected_card = {"prompt": "p1", "tools": ["bash"], "skills": [], "brains": []}
    assert member["team_id"] == team_id
    assert member["member_kind"] == "agent"
    assert member["avatar_id"] == "av-1"
    assert member["user_id"] == ""
    assert member["role_key"] == "dev"
    assert member["role_name"] == "开发"
    assert member["mentor_user_id"] == "alice"
    assert member["co_mentors"] == ["carol"]
    assert member["card_version"] == 1
    assert member["card"] == expected_card
    assert len(member["card_history"]) == 1
    assert member["card_history"][0]["version"] == 1
    assert member["card_history"][0]["card"] == expected_card
    assert member["card_history"][0]["updated_by"] == "alice"
    assert member["card_history"][0]["updated_at"]

    listed = client.get(base)
    assert listed.status_code == 200
    assert {"members": [member]} == listed.json()

    patched = client.patch(f"{base}/{member_id}", json={"role_name": "高级开发", "actor": "alice"})
    assert patched.status_code == 200
    assert set(patched.json().keys()) == {"member"}
    updated = patched.json()["member"]
    assert updated["role_name"] == "高级开发"
    assert updated["card_version"] == 1
    assert len(updated["card_history"]) == 1

    bob_patch = client.patch(
        f"{base}/{member_id}",
        json={"mentor_user_id": "erin", "bogus": 1, "actor": "bob"},
    )
    assert bob_patch.status_code == 403
    assert bob_patch.json()["detail"] == "mentor_permission_denied"
    bob_card_patch = client.patch(
        f"{base}/{member_id}",
        json={"card": {"prompt": "x"}, "bogus": 1, "actor": "bob"},
    )
    assert bob_card_patch.status_code == 403
    assert bob_card_patch.json()["detail"] == "mentor_permission_denied"
    alice_unknown = client.patch(
        f"{base}/{member_id}", json={"bogus": 1, "actor": "alice"}
    )
    assert alice_unknown.status_code == 422

    deleted = client.delete(f"{base}/{member_id}?actor=alice")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True}
    assert client.get(base).json()["members"] == []

    gone = client.patch(f"{base}/{member_id}", json={"role_name": "x", "actor": "alice"})
    assert gone.status_code == 404
    assert gone.json()["detail"] == "team_member_not_found"

    invalid_bodies = [
        {"member_kind": "agent", "actor": "alice"},
        {"member_kind": "human", "actor": "alice"},
        {"member_kind": "robot", "avatar_id": "a", "actor": "alice"},
        {"member_kind": ["agent"], "avatar_id": "a", "actor": "alice"},
        {"member_kind": "agent", "avatar_id": "a", "card": {"tools": [1]}, "actor": "alice"},
        {"member_kind": "agent", "avatar_id": "a", "bogus": 1, "actor": "alice"},
        {"member_kind": "human", "user_id": "u1", "co_mentors": "carol", "actor": "alice"},
    ]
    for body in invalid_bodies:
        resp = client.post(base, json=body)
        assert resp.status_code == 422, body

    bob = client.post(base, json={"member_kind": "agent", "avatar_id": "a", "actor": "bob"})
    assert bob.status_code == 403
    assert bob.json()["detail"] == "mentor_permission_denied"

    missing_team = client.post(
        "/api/teams/missing/members",
        json={"member_kind": "agent", "avatar_id": "a", "actor": "alice"},
    )
    assert missing_team.status_code == 404
    assert missing_team.json()["detail"] == "team_not_found"

    missing_patch = client.patch(
        f"{base}/missing", json={"role_name": "x", "actor": "alice"}
    )
    assert missing_patch.status_code == 404
    assert missing_patch.json()["detail"] == "team_member_not_found"

    missing_delete = client.delete(f"{base}/missing?actor=alice")
    assert missing_delete.status_code == 404
    assert missing_delete.json()["detail"] == "team_member_not_found"


def test_member_card_update_diff_and_rollback_via_api(team_client) -> None:
    client, _app, root = team_client
    team = client.post("/api/teams", json={"name": "团队B", "actor": "alice"}).json()["team"]
    team_id = team["id"]
    base = f"/api/teams/{team_id}/members"

    member = client.post(
        base,
        json={
            "member_kind": "agent",
            "avatar_id": "av-1",
            "card": {"prompt": "v1", "tools": ["a"], "skills": [], "brains": []},
            "actor": "alice",
        },
    ).json()["member"]
    member_id = member["member_id"]

    v2_card = {"prompt": "v2", "tools": ["a", "b"], "skills": ["s"], "brains": []}
    patched = client.patch(
        f"{base}/{member_id}", json={"card": v2_card, "actor": "alice"}
    )
    assert patched.status_code == 200
    updated = patched.json()["member"]
    assert updated["card_version"] == 2
    assert updated["card"] == v2_card
    assert len(updated["card_history"]) == 2
    assert updated["card_history"][0]["card"] == {
        "prompt": "v1",
        "tools": ["a"],
        "skills": [],
        "brains": [],
    }

    diff_v1 = client.get(f"{base}/{member_id}/card/diff?version=1")
    assert diff_v1.status_code == 200
    assert diff_v1.json() == {
        "from_version": 2,
        "to_version": 1,
        "changes": [
            {"field": "prompt", "before": "v2", "after": "v1"},
            {"field": "tools", "before": ["a", "b"], "after": ["a"]},
            {"field": "skills", "before": ["s"], "after": []},
        ],
    }
    diff_v2 = client.get(f"{base}/{member_id}/card/diff?version=2")
    assert diff_v2.status_code == 200
    assert diff_v2.json() == {"from_version": 2, "to_version": 2, "changes": []}

    diff_missing = client.get(f"{base}/{member_id}/card/diff?version=9")
    assert diff_missing.status_code == 404
    assert diff_missing.json()["detail"] == "card_version_not_found"
    assert client.get(f"{base}/{member_id}/card/diff?version=abc").status_code == 422

    rolled = client.post(
        f"{base}/{member_id}/card/rollback", json={"version": 1, "actor": "alice"}
    )
    assert rolled.status_code == 200
    member_after = rolled.json()["member"]
    assert member_after["card_version"] == 3
    assert member_after["card"] == {
        "prompt": "v1",
        "tools": ["a"],
        "skills": [],
        "brains": [],
    }
    history = member_after["card_history"]
    assert len(history) == 3
    assert [h["version"] for h in history] == [1, 2, 3]
    assert history[0]["card"]["prompt"] == "v1"
    assert history[1]["card"] == v2_card
    assert history[2]["updated_by"] == "alice"

    diff_after = client.get(f"{base}/{member_id}/card/diff?version=2")
    assert diff_after.status_code == 200
    body = diff_after.json()
    assert body["from_version"] == 3
    assert body["to_version"] == 2
    assert {"field": "prompt", "before": "v1", "after": "v2"} in body["changes"]
    assert {"field": "tools", "before": ["a"], "after": ["a", "b"]} in body["changes"]

    raw = yaml.safe_load((root / team_id / "members.yaml").read_text(encoding="utf-8"))
    assert len(raw) == 1
    assert raw[0]["card_version"] == 3
    assert len(raw[0]["card_history"]) == 3


def test_mentor_and_co_mentor_permissions_via_api(team_client) -> None:
    client, _app, _root = team_client
    team = client.post("/api/teams", json={"name": "导师队", "actor": "alice"}).json()["team"]
    team_id = team["id"]
    base = f"/api/teams/{team_id}/members"
    member = client.post(
        base,
        json={
            "member_kind": "agent",
            "avatar_id": "av-1",
            "mentor_user_id": "alice",
            "co_mentors": ["carol"],
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    ).json()["member"]
    member_id = member["member_id"]

    carol_patch = client.patch(
        f"{base}/{member_id}", json={"card": {"prompt": "v2"}, "actor": "carol"}
    )
    assert carol_patch.status_code == 200
    assert carol_patch.json()["member"]["card_version"] == 2

    dave_patch = client.patch(
        f"{base}/{member_id}", json={"card": {"prompt": "v3"}, "actor": "dave"}
    )
    assert dave_patch.status_code == 403
    assert dave_patch.json()["detail"] == "mentor_permission_denied"

    mentor_patch = client.patch(
        f"{base}/{member_id}", json={"mentor_user_id": "erin", "actor": "alice"}
    )
    assert mentor_patch.status_code == 200
    assert mentor_patch.json()["member"]["mentor_user_id"] == "erin"

    alice_patch = client.patch(
        f"{base}/{member_id}", json={"card": {"prompt": "v4"}, "actor": "alice"}
    )
    assert alice_patch.status_code == 403
    assert alice_patch.json()["detail"] == "mentor_permission_denied"

    erin_patch = client.patch(
        f"{base}/{member_id}", json={"card": {"prompt": "v5"}, "actor": "erin"}
    )
    assert erin_patch.status_code == 200
    assert erin_patch.json()["member"]["card_version"] == 3

    erin_rollback = client.post(
        f"{base}/{member_id}/card/rollback", json={"version": 1, "actor": "erin"}
    )
    assert erin_rollback.status_code == 200
    rolled = erin_rollback.json()["member"]
    assert rolled["card_version"] == 4
    assert rolled["card"]["prompt"] == "v1"
    history = rolled["card_history"]
    assert len(history) == 4
    assert [h["version"] for h in history] == [1, 2, 3, 4]
    assert [h["card"]["prompt"] for h in history[:3]] == ["v1", "v2", "v5"]


def test_team_space_switch_off_returns_404(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    for value in ("0", "false", " FALSE "):
        monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_off"))
        monkeypatch.setenv("AGX_TEAM_SPACE", value)
        app = create_studio_app()
        client = TestClient(app)
        assert client.get("/api/teams").status_code == 404
        assert client.post("/api/teams", json={"name": "X"}).status_code == 404
        assert client.get("/api/teams/abc/members").status_code == 404
        assert client.get("/api/groups").status_code == 200
        assert (tmp_path / "agx_off" / "teams").exists() is False
        assert getattr(app.state, "team_registry", None) is None

    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    app_on = create_studio_app()
    client_on = TestClient(app_on)
    resp = client_on.get("/api/teams")
    assert resp.status_code == 200
    assert resp.json() == {"teams": []}


def test_yaml_files_persisted_under_agx_home_and_rebuilt_registry_reads_back(
    team_client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, app, root = team_client
    team = client.post("/api/teams", json={"name": "落盘队", "actor": "alice"}).json()["team"]
    team_id = team["id"]
    member = client.post(
        f"/api/teams/{team_id}/members",
        json={"member_kind": "agent", "avatar_id": "av-1", "card": {"prompt": "p1"}, "actor": "alice"},
    ).json()["member"]
    member_id = member["member_id"]
    patched = client.patch(
        f"/api/teams/{team_id}/members/{member_id}",
        json={"card": {"prompt": "p2"}, "actor": "alice"},
    )
    assert patched.status_code == 200

    assert app.state.team_registry.root == (tmp_path / "agx_home" / "teams").resolve()
    team_yaml = yaml.safe_load(
        (root / team_id / "team.yaml").read_text(encoding="utf-8")
    )
    latest_team = client.get(f"/api/teams/{team_id}").json()["team"]
    assert team_yaml == latest_team

    raw_members = yaml.safe_load(
        (root / team_id / "members.yaml").read_text(encoding="utf-8")
    )
    assert isinstance(raw_members, list)
    assert len(raw_members) == 1
    raw_member = raw_members[0]
    assert raw_member["member_kind"] == "agent"
    assert raw_member["card_version"] == 2
    assert raw_member["card"]["prompt"] == "p2"
    assert len(raw_member["card_history"]) == 2
    assert raw_member["card_history"][0]["card"]["prompt"] == "p1"
    assert raw_member["card_history"][1]["card"]["prompt"] == "p2"

    rebuilt = TeamRegistry(root=app.state.team_registry.root)
    rebuilt_team = rebuilt.get_team(team_id)
    assert rebuilt_team is not None
    assert rebuilt_team.to_dict() == latest_team
    rebuilt_members = rebuilt.list_members(team_id)
    assert len(rebuilt_members) == 1
    assert rebuilt_members[0].card_version == 2
    assert len(rebuilt_members[0].card_history) == 2

    app2 = create_studio_app()
    client2 = TestClient(app2)
    detail2 = client2.get(f"/api/teams/{team_id}")
    assert detail2.status_code == 200
    members2 = detail2.json()["members"]
    assert len(members2) == 1
    assert members2[0]["card_version"] == 2
    assert members2[0]["card"]["prompt"] == "p2"
    assert len(members2[0]["card_history"]) == 2


def test_avatar_config_and_groups_routes_untouched(team_client) -> None:
    client, _app, _root = team_client
    fields = AvatarConfig.__dataclass_fields__
    assert "mentor_user_id" not in fields
    assert "card_history" not in fields
    assert "co_mentors" not in fields
    assert client.get("/api/avatars").status_code == 200
    groups = client.get("/api/groups")
    assert groups.status_code == 200
    assert groups.json()["ok"] is True


def test_rollback_and_unknown_field_ordering_via_api(team_client) -> None:
    client, _app, _root = team_client
    team = client.post("/api/teams", json={"name": "顺序队", "actor": "alice"}).json()["team"]
    team_id = team["id"]
    base = f"/api/teams/{team_id}/members"
    member = client.post(
        base,
        json={
            "member_kind": "agent",
            "avatar_id": "av-1",
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    ).json()["member"]
    member_id = member["member_id"]

    missing_member_patch = client.patch(
        f"{base}/missing", json={"bogus": 1, "actor": "alice"}
    )
    assert missing_member_patch.status_code == 404
    assert missing_member_patch.json()["detail"] == "team_member_not_found"

    alice_team_unknown = client.patch(
        f"/api/teams/{team_id}", json={"bogus": 1, "actor": "alice"}
    )
    assert alice_team_unknown.status_code == 422

    dave_rollback = client.post(
        f"{base}/{member_id}/card/rollback",
        json={"version": "not-int", "bogus": 1, "actor": "dave"},
    )
    assert dave_rollback.status_code == 403
    assert dave_rollback.json()["detail"] == "mentor_permission_denied"

    alice_rollback_unknown = client.post(
        f"{base}/{member_id}/card/rollback",
        json={"version": 1, "bogus": 1, "actor": "alice"},
    )
    assert alice_rollback_unknown.status_code == 422
    alice_rollback_bool = client.post(
        f"{base}/{member_id}/card/rollback",
        json={"version": True, "actor": "alice"},
    )
    assert alice_rollback_bool.status_code == 422
    alice_rollback_missing = client.post(
        f"{base}/{member_id}/card/rollback", json={"actor": "alice"}
    )
    assert alice_rollback_missing.status_code == 422

    missing_team_rollback = client.post(
        "/api/teams/missing/members/missing/card/rollback",
        json={"version": 1, "actor": "alice"},
    )
    assert missing_team_rollback.status_code == 404
    assert missing_team_rollback.json()["detail"] == "team_not_found"
    missing_member_rollback = client.post(
        f"{base}/missing/card/rollback",
        json={"version": 1, "actor": "alice"},
    )
    assert missing_member_rollback.status_code == 404
    assert missing_member_rollback.json()["detail"] == "team_member_not_found"


def test_teams_routes_require_desktop_token_when_configured(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "secret-token")
    app = create_studio_app()
    client = TestClient(app)

    assert client.get("/api/teams").status_code == 401
    assert client.post("/api/teams", json={"name": "X"}).status_code == 401
    assert (
        client.get("/api/teams", headers={"X-AGX-Desktop-Token": "wrong"}).status_code
        == 401
    )
    allowed = client.get(
        "/api/teams", headers={"X-AGX-Desktop-Token": "secret-token"}
    )
    assert allowed.status_code == 200
    created = client.post(
        "/api/teams",
        json={"name": "令牌队"},
        headers={"X-AGX-Desktop-Token": "secret-token"},
    )
    assert created.status_code == 200


def test_corrupt_members_yaml_returns_500_and_is_not_overwritten(team_client) -> None:
    client, _app, root = team_client
    team = client.post("/api/teams", json={"name": "损坏队", "actor": "alice"}).json()["team"]
    team_id = team["id"]
    members_yaml = root / team_id / "members.yaml"
    corrupt_text = "not: [valid: yaml"
    members_yaml.write_text(corrupt_text, encoding="utf-8")

    listed = client.get(f"/api/teams/{team_id}/members")
    assert listed.status_code == 500
    assert listed.json()["detail"] == "team_storage_corrupt"
    created = client.post(
        f"/api/teams/{team_id}/members",
        json={"member_kind": "agent", "avatar_id": "av-1", "actor": "alice"},
    )
    assert created.status_code == 500
    assert created.json()["detail"] == "team_storage_corrupt"
    assert members_yaml.read_text(encoding="utf-8") == corrupt_text


def test_create_team_with_avatar_url_and_default_assistant_name(team_client) -> None:
    client, _app, root = team_client
    created = client.post(
        "/api/teams",
        json={"name": "头像队", "avatar_url": "preset:meadow"},
    )
    assert created.status_code == 200
    team = created.json()["team"]
    team_id = team["id"]
    assert team["avatar_url"] == "preset:meadow"
    assert team["assistant"].get("name") == "团队助理"

    listed = client.get("/api/teams")
    assert listed.status_code == 200
    assert listed.json()["teams"][0]["avatar_url"] == "preset:meadow"
    assert listed.json()["teams"][0]["assistant"].get("name") == "团队助理"

    detail = client.get(f"/api/teams/{team_id}")
    assert detail.status_code == 200
    assert detail.json()["team"]["avatar_url"] == "preset:meadow"
    assert detail.json()["team"]["assistant"].get("name") == "团队助理"

    team_yaml = yaml.safe_load(
        (root / team_id / "team.yaml").read_text(encoding="utf-8")
    )
    assert team_yaml["avatar_url"] == "preset:meadow"
    assert team_yaml["assistant"].get("name") == "团队助理"

    plain = client.post("/api/teams", json={"name": "无头像队"})
    assert plain.status_code == 200
    assert "avatar_url" not in plain.json()["team"]
    assert set(plain.json()["team"].keys()) == TEAM_KEYS


def test_patch_team_avatar_url_and_oversize_rejected(team_client) -> None:
    client, _app, _root = team_client
    created = client.post("/api/teams", json={"name": "改头像队"})
    assert created.status_code == 200
    team_id = created.json()["team"]["id"]

    patched = client.patch(
        f"/api/teams/{team_id}", json={"avatar_url": "preset:ocean"}
    )
    assert patched.status_code == 200
    assert patched.json()["team"]["avatar_url"] == "preset:ocean"

    detail = client.get(f"/api/teams/{team_id}")
    assert detail.json()["team"]["avatar_url"] == "preset:ocean"

    oversized = "x" * (512 * 1024 + 1)
    patch_oversize = client.patch(
        f"/api/teams/{team_id}", json={"avatar_url": oversized}
    )
    assert patch_oversize.status_code == 422

    create_oversize = client.post(
        "/api/teams", json={"name": "超大头像队", "avatar_url": oversized}
    )
    assert create_oversize.status_code == 422

    non_string = client.patch(
        f"/api/teams/{team_id}", json={"avatar_url": 123}
    )
    assert non_string.status_code == 422

    after = client.get(f"/api/teams/{team_id}")
    assert after.json()["team"]["avatar_url"] == "preset:ocean"


def test_update_assistant_name_and_session_id(team_client) -> None:
    client, _app, _root = team_client
    created = client.post(
        "/api/teams", json={"name": "助理队", "actor": "alice"}
    )
    assert created.status_code == 200
    team_id = created.json()["team"]["id"]
    assert created.json()["team"]["assistant"].get("name") == "团队助理"

    put = client.put(
        f"/api/teams/{team_id}/assistant",
        json={
            "model": "m1",
            "name": " 团长 ",
            "session_id": " sess-1 ",
            "actor": "alice",
        },
    )
    assert put.status_code == 200
    assistant = put.json()["assistant"]
    assert assistant["model"] == "m1"
    assert assistant["name"] == "团长"
    assert assistant["session_id"] == "sess-1"

    fetched = client.get(f"/api/teams/{team_id}/assistant")
    assert fetched.status_code == 200
    assert fetched.json()["assistant"]["name"] == "团长"
    assert fetched.json()["assistant"]["session_id"] == "sess-1"

    rename_only = client.put(
        f"/api/teams/{team_id}/assistant",
        json={"name": "新团长", "actor": "alice"},
    )
    assert rename_only.status_code == 200
    renamed = rename_only.json()["assistant"]
    assert renamed["name"] == "新团长"
    assert renamed["session_id"] == "sess-1"
    assert renamed["model"] == "m1"

    too_long_name = client.put(
        f"/api/teams/{team_id}/assistant",
        json={"model": "m1", "name": "x" * 33, "actor": "alice"},
    )
    assert too_long_name.status_code == 422

    empty_name = client.put(
        f"/api/teams/{team_id}/assistant",
        json={"model": "m1", "name": "   ", "actor": "alice"},
    )
    assert empty_name.status_code == 422

    bad_session = client.put(
        f"/api/teams/{team_id}/assistant",
        json={"model": "m1", "session_id": 123, "actor": "alice"},
    )
    assert bad_session.status_code == 422
