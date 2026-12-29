#!/usr/bin/env python3
"""Unit tests for the local team registry storage, card versions, and permissions.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from agenticx.team import (
    CardVersionNotFoundError,
    TeamMemberNotFoundError,
    TeamNameConflictError,
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamRegistryError,
    TeamValidationError,
)

TEAM_KEY_ORDER = [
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
]

MEMBER_KEY_ORDER = [
    "team_id",
    "member_id",
    "member_kind",
    "avatar_id",
    "user_id",
    "role_key",
    "role_name",
    "mentor_user_id",
    "co_mentors",
    "card_version",
    "card",
    "card_history",
]


def test_create_team_persists_yaml_and_reads_back(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(
        name="产品研发组",
        description="负责交付",
        norms="先写测试",
        repo_bindings=[{"path": "/repo/a", "kind": "git"}],
        cloud_env={"region": "cn"},
        actor="alice",
    )
    assert len(team.id) == 12
    assert team.scope == "local"
    assert team.created_by == "alice"
    assert team.created_at
    assert team.updated_at

    team_yaml = root / team.id / "team.yaml"
    assert team_yaml.exists()
    raw = yaml.safe_load(team_yaml.read_text(encoding="utf-8"))
    assert raw == team.to_dict()
    assert list(raw.keys()) == TEAM_KEY_ORDER
    assert raw["assistant"] == {"name": "团队助理"}
    assert raw["name"] == "产品研发组"
    assert raw["repo_bindings"] == [{"path": "/repo/a", "kind": "git"}]
    assert raw["cloud_env"] == {"region": "cn"}

    members_yaml = root / team.id / "members.yaml"
    assert members_yaml.exists()
    assert yaml.safe_load(members_yaml.read_text(encoding="utf-8")) == []

    reloaded = TeamRegistry(root=root).get_team(team.id)
    assert reloaded is not None
    for field in TEAM_KEY_ORDER:
        assert getattr(reloaded, field) == getattr(team, field)
    assert team.id in [t.id for t in registry.list_teams()]


def test_create_team_duplicate_name_raises_conflict(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    registry.create_team(name="研发组", actor="alice")
    with pytest.raises(TeamNameConflictError) as exc_info:
        registry.create_team(name="研发组", actor="alice")
    assert exc_info.value.code == "team_name_conflict"
    with pytest.raises(TeamNameConflictError):
        registry.create_team(name="  研发组  ", actor="alice")


def test_create_team_validates_fields(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    invalid_cases = [
        {"name": "   "},
        {"name": "x", "scope": "org"},
        {"name": "x", "scope": ["local"]},
        {"name": "x", "bogus": 1},
        {"name": "x", "repo_bindings": [{"path": "/a"}]},
        {"name": "x", "repo_bindings": [{"path": "", "kind": "git"}]},
        {"name": "x", "cloud_env": ["x"]},
        {"name": "x", "cloud_env": {"bad": object()}},
    ]
    for kwargs in invalid_cases:
        with pytest.raises(TeamValidationError):
            registry.create_team(**kwargs)
    assert registry.list_teams() == []


def test_update_and_delete_team(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(name="初始", actor="alice")
    registry.create_team(name="另一个", actor="alice")

    updated = registry.update_team(
        team.id,
        {
            "name": "改名",
            "description": "新描述",
            "norms": "新规范",
            "repo_bindings": [{"path": "/repo/b", "kind": "git"}],
            "cloud_env": {"region": "us"},
        },
        actor="alice",
    )
    assert updated.name == "改名"
    assert updated.description == "新描述"
    assert updated.norms == "新规范"
    assert updated.repo_bindings == [{"path": "/repo/b", "kind": "git"}]
    assert updated.cloud_env == {"region": "us"}
    raw = yaml.safe_load((root / team.id / "team.yaml").read_text(encoding="utf-8"))
    assert raw["name"] == "改名"
    assert raw["description"] == "新描述"
    assert raw["norms"] == "新规范"
    assert raw["repo_bindings"] == [{"path": "/repo/b", "kind": "git"}]
    assert raw["cloud_env"] == {"region": "us"}

    with pytest.raises(TeamPermissionDeniedError) as exc_info:
        registry.update_team(team.id, {"name": "bob改"}, actor="bob")
    assert exc_info.value.code == "mentor_permission_denied"
    with pytest.raises(TeamPermissionDeniedError):
        registry.delete_team(team.id, actor="bob")

    with pytest.raises(TeamNameConflictError) as exc_info:
        registry.update_team(team.id, {"name": "另一个"}, actor="alice")
    assert exc_info.value.code == "team_name_conflict"

    spaced = registry.create_team(name="空格队", actor="  alice  ")
    assert spaced.created_by == "alice"
    with pytest.raises(TeamPermissionDeniedError):
        registry.update_team(spaced.id, {"norms": "x"}, actor="")
    assert registry.update_team(spaced.id, {"norms": "x"}, actor="  alice  ").norms == "x"

    registry.delete_team(team.id, actor="alice")
    assert registry.get_team(team.id) is None
    assert not (root / team.id).exists()
    with pytest.raises(TeamNotFoundError):
        registry.update_team(team.id, {"name": "x"}, actor="alice")
    with pytest.raises(TeamNotFoundError):
        registry.delete_team(team.id, actor="alice")


def test_create_member_validation_and_persistence(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(name="团队A", actor="alice")

    with pytest.raises(TeamValidationError):
        registry.create_member(team.id, member_kind="agent", actor="alice")
    with pytest.raises(TeamValidationError):
        registry.create_member(team.id, member_kind="human", actor="alice")
    with pytest.raises(TeamValidationError):
        registry.create_member(team.id, member_kind="robot", avatar_id="av", actor="alice")
    with pytest.raises(TeamValidationError):
        registry.create_member(
            team.id,
            member_kind="agent",
            avatar_id="av",
            card={"prompt": "p", "unknown": 1},
            actor="alice",
        )
    with pytest.raises(TeamValidationError):
        registry.create_member(
            team.id, member_kind="agent", avatar_id="av", co_mentors="carol", actor="alice"
        )
    with pytest.raises(TeamValidationError):
        registry.create_member(team.id, member_kind=["agent"], avatar_id="av", actor="alice")
    with pytest.raises(TeamValidationError):
        registry.create_member(
            team.id,
            member_kind="agent",
            avatar_id="av",
            card={"tools": [1]},
            actor="alice",
        )
    with pytest.raises(TeamValidationError):
        registry.create_member(
            team.id, member_kind="agent", avatar_id="av", bogus=1, actor="alice"
        )
    with pytest.raises(TeamPermissionDeniedError) as exc_info:
        registry.create_member(team.id, member_kind="agent", avatar_id="av", actor="bob")
    assert exc_info.value.code == "mentor_permission_denied"

    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-1",
        role_key="dev",
        role_name="开发",
        card={"prompt": "p", "tools": ["bash"]},
        actor="alice",
    )
    assert member.team_id == team.id
    assert len(member.member_id) == 12
    assert member.member_kind == "agent"
    assert member.avatar_id == "av-1"
    assert member.user_id == ""
    assert member.role_key == "dev"
    assert member.role_name == "开发"
    assert member.mentor_user_id == "alice"
    assert member.co_mentors == []
    assert member.card_version == 1
    assert member.card == {"prompt": "p", "tools": ["bash"], "skills": [], "brains": []}
    assert len(member.card_history) == 1
    assert member.card_history[0]["version"] == 1
    assert member.card_history[0]["card"] == member.card
    assert member.card_history[0]["updated_by"] == "alice"
    assert member.card_history[0]["updated_at"]

    raw = yaml.safe_load((root / team.id / "members.yaml").read_text(encoding="utf-8"))
    assert isinstance(raw, list)
    assert len(raw) == 1
    assert list(raw[0].keys()) == MEMBER_KEY_ORDER
    assert raw == [member.to_dict()]

    reloaded = TeamRegistry(root=root).list_members(team.id)
    assert len(reloaded) == 1
    assert reloaded[0].to_dict() == member.to_dict()
    with pytest.raises(TeamMemberNotFoundError):
        registry.update_member(team.id, "missing", {"role_name": "x"}, actor="alice")
    with pytest.raises(TeamNotFoundError):
        registry.list_members("missing")


def test_update_card_appends_version_and_history(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(name="团队B", actor="alice")
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-1",
        mentor_user_id="alice",
        card={"prompt": "p1"},
        actor="alice",
    )
    assert member.card_version == 1
    assert member.card == {"prompt": "p1", "tools": [], "skills": [], "brains": []}

    updated = registry.update_member(
        team.id,
        member.member_id,
        {
            "card": {
                "prompt": "p2",
                "tools": ["bash", "search"],
                "skills": ["s1"],
                "brains": ["b1"],
            }
        },
        actor="alice",
    )
    assert updated.card_version == 2
    assert updated.card == {
        "prompt": "p2",
        "tools": ["bash", "search"],
        "skills": ["s1"],
        "brains": ["b1"],
    }
    assert len(updated.card_history) == 2
    assert updated.card_history[0]["card"] == {
        "prompt": "p1",
        "tools": [],
        "skills": [],
        "brains": [],
    }
    assert updated.card_history[1]["card"] == updated.card
    assert updated.card_history[1]["updated_by"] == "alice"
    assert updated.card_history[1]["version"] == 2

    with pytest.raises(TeamPermissionDeniedError) as exc_info:
        registry.update_member(team.id, member.member_id, {"card": {"prompt": "p3"}}, actor="bob")
    assert exc_info.value.code == "mentor_permission_denied"

    renamed = registry.update_member(
        team.id, member.member_id, {"role_name": "高级开发"}, actor="alice"
    )
    assert renamed.card_version == 2
    assert len(renamed.card_history) == 2
    assert renamed.role_name == "高级开发"

    reloaded = TeamRegistry(root=root).list_members(team.id)
    assert len(reloaded) == 1
    assert reloaded[0].card_version == 2
    assert reloaded[0].card_history == renamed.card_history


def test_diff_card_reports_field_changes(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team(name="团队D", actor="alice")
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-1",
        card={"prompt": "old", "tools": ["a"], "skills": [], "brains": []},
        actor="alice",
    )
    registry.update_member(
        team.id,
        member.member_id,
        {"card": {"prompt": "new", "tools": ["a", "b"], "skills": ["s"], "brains": []}},
        actor="alice",
    )

    assert registry.diff_card(team.id, member.member_id, 1) == {
        "from_version": 2,
        "to_version": 1,
        "changes": [
            {"field": "prompt", "before": "new", "after": "old"},
            {"field": "tools", "before": ["a", "b"], "after": ["a"]},
            {"field": "skills", "before": ["s"], "after": []},
        ],
    }
    assert registry.diff_card(team.id, member.member_id, 2) == {
        "from_version": 2,
        "to_version": 2,
        "changes": [],
    }
    with pytest.raises(CardVersionNotFoundError) as exc_info:
        registry.diff_card(team.id, member.member_id, 99)
    assert exc_info.value.code == "card_version_not_found"


def test_rollback_appends_new_version_and_keeps_history(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(name="团队R", actor="alice")
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-1",
        card={"prompt": "A"},
        actor="alice",
    )
    registry.update_member(team.id, member.member_id, {"card": {"prompt": "B"}}, actor="alice")
    registry.update_member(team.id, member.member_id, {"card": {"prompt": "C"}}, actor="alice")

    rolled = registry.rollback_card(team.id, member.member_id, 1, actor="alice")
    assert rolled.card_version == 4
    assert rolled.card["prompt"] == "A"
    assert len(rolled.card_history) == 4
    assert [h["version"] for h in rolled.card_history] == [1, 2, 3, 4]
    assert [h["card"]["prompt"] for h in rolled.card_history[:3]] == ["A", "B", "C"]
    assert rolled.card_history[3]["card"]["prompt"] == "A"
    assert rolled.card_history[3]["updated_by"] == "alice"

    reloaded = TeamRegistry(root=root).list_members(team.id)
    assert len(reloaded) == 1
    assert reloaded[0].card_version == 4
    assert reloaded[0].card_history == rolled.card_history
    assert reloaded[0].card == rolled.card

    with pytest.raises(TeamPermissionDeniedError) as exc_info:
        registry.rollback_card(team.id, member.member_id, 1, actor="bob")
    assert exc_info.value.code == "mentor_permission_denied"
    with pytest.raises(CardVersionNotFoundError) as exc_info:
        registry.rollback_card(team.id, member.member_id, 99, actor="alice")
    assert exc_info.value.code == "card_version_not_found"


def test_co_mentor_can_update_card_and_mentor_default_actor(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team(name="默认队")
    assert team.created_by == "local-owner"
    member = registry.create_member(team.id, member_kind="agent", avatar_id="av-1")
    assert member.mentor_user_id == "local-owner"

    team2 = registry.create_team(name="导师队", actor="alice")
    m2 = registry.create_member(
        team2.id,
        member_kind="agent",
        avatar_id="av-2",
        mentor_user_id="alice",
        co_mentors=["carol"],
        card={"prompt": "v1"},
        actor="alice",
    )
    assert m2.mentor_user_id == "alice"
    assert m2.co_mentors == ["carol"]

    carol_updated = registry.update_member(
        team2.id, m2.member_id, {"card": {"prompt": "v2"}}, actor="carol"
    )
    assert carol_updated.card_version == 2
    assert carol_updated.card["prompt"] == "v2"

    with pytest.raises(TeamPermissionDeniedError) as exc_info:
        registry.update_member(team2.id, m2.member_id, {"card": {"prompt": "x"}}, actor="dave")
    assert exc_info.value.code == "mentor_permission_denied"

    mentor_changed = registry.update_member(
        team2.id, m2.member_id, {"mentor_user_id": "erin"}, actor="alice"
    )
    assert mentor_changed.mentor_user_id == "erin"

    with pytest.raises(TeamPermissionDeniedError):
        registry.update_member(team2.id, m2.member_id, {"card": {"prompt": "v4"}}, actor="alice")

    erin_updated = registry.update_member(
        team2.id, m2.member_id, {"card": {"prompt": "v5"}}, actor="erin"
    )
    assert erin_updated.card_version == 3
    assert erin_updated.card["prompt"] == "v5"


def test_team_id_cannot_escape_the_teams_root(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    outside = tmp_path / "outside.yaml"
    for team_id in ("..", "../outside", "/etc", "team/../../outside", "a/b", "bad id"):
        assert registry.get_team(team_id) is None
        assert registry._team_dir(team_id) is None
        assert registry._team_file(team_id, "team.yaml") is None
    team = registry.create_team(name="安全队", actor="alice")
    config = registry._team_config_path(team.id)
    members = registry._members_config_path(team.id)
    assert config.is_relative_to(root.resolve())
    assert members.is_relative_to(root.resolve())
    assert not outside.exists()


def test_corrupt_members_file_is_not_overwritten(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(name="损坏队", actor="alice")
    members_yaml = root / team.id / "members.yaml"

    corrupt_text = "not: [valid: yaml"
    members_yaml.write_text(corrupt_text, encoding="utf-8")
    with pytest.raises(TeamRegistryError) as exc_info:
        registry.list_members(team.id)
    assert str(exc_info.value) == "team_storage_corrupt"
    with pytest.raises(TeamRegistryError):
        registry.create_member(team.id, member_kind="agent", avatar_id="av-1", actor="alice")
    assert members_yaml.read_text(encoding="utf-8") == corrupt_text

    not_list = "foo: bar\n"
    members_yaml.write_text(not_list, encoding="utf-8")
    with pytest.raises(TeamRegistryError):
        registry.list_members(team.id)
    assert members_yaml.read_text(encoding="utf-8") == not_list

    missing_keys = "- {team_id: t}\n"
    members_yaml.write_text(missing_keys, encoding="utf-8")
    with pytest.raises(TeamRegistryError) as exc_info:
        registry.list_members(team.id)
    assert str(exc_info.value) == "team_storage_corrupt"
    assert members_yaml.read_text(encoding="utf-8") == missing_keys
