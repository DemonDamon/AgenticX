#!/usr/bin/env python3
"""Tests for team card -> AvatarConfig sync, switches, and read paths.

Covers mapping rules, update/rollback sync, failure compensation, switches,
and group/runtime read paths seeing the new card without a restart.

Author: Damon Li
"""

from __future__ import annotations

import logging
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from agenticx.avatar.registry import AvatarRegistry
from agenticx.studio.server import create_studio_app
from agenticx.team import (
    TeamRegistry,
    build_avatar_patch,
    publish_member_card,
)


@pytest.fixture()
def sync_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_TEAM_AVATAR_SYNC", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home"


def _create_team(client: TestClient, name: str, actor: str = "alice") -> str:
    resp = client.post("/api/teams", json={"name": name, "actor": actor})
    assert resp.status_code == 200
    return resp.json()["team"]["id"]


def _create_member(
    client: TestClient, team_id: str, body: dict
) -> dict:
    resp = client.post(f"/api/teams/{team_id}/members", json=body)
    assert resp.status_code == 200
    return resp.json()["member"]


def test_build_avatar_patch_maps_and_normalizes() -> None:
    card = {
        "prompt": "你是架构师",
        "tools": ["bash_exec", " bash_exec ", "", "file_read", 123],
        "skills": ["skill-a", "", "skill-a", "skill-b"],
        "brains": ["brain-1", " brain-1 ", "brain-2"],
    }
    result = build_avatar_patch(card)
    assert result == {
        "system_prompt": "你是架构师",
        "tools_enabled": {"bash_exec": True, "file_read": True},
        "skills_enabled": None,
        "resident_skills": ["skill-a", "skill-b"],
        "brains_enabled": ["brain-1", "brain-2"],
    }
    assert set(result.keys()) == {
        "system_prompt",
        "tools_enabled",
        "skills_enabled",
        "resident_skills",
        "brains_enabled",
    }


def test_build_avatar_patch_empty_star_and_unknown() -> None:
    expected_empty = {
        "system_prompt": "",
        "tools_enabled": {},
        "skills_enabled": None,
        "resident_skills": None,
        "brains_enabled": None,
    }
    assert build_avatar_patch({}) == expected_empty
    assert build_avatar_patch(None) == expected_empty
    assert (
        build_avatar_patch({"prompt": "", "tools": [], "skills": [], "brains": []})
        == expected_empty
    )

    unknown = build_avatar_patch(
        {
            "prompt": "p",
            "tools": ["no_such_tool"],
            "skills": ["*"],
            "brains": ["*"],
        }
    )
    assert unknown["tools_enabled"] == {"no_such_tool": True}
    assert unknown["skills_enabled"] is None
    assert unknown["resident_skills"] == ["*"]
    assert unknown["brains_enabled"] == "*"

    mixed_star = build_avatar_patch(
        {"prompt": "p", "tools": [], "skills": [], "brains": ["brain-1", "*"]}
    )
    assert mixed_star["brains_enabled"] == "*"

    malformed = build_avatar_patch(
        {"prompt": 7, "tools": "not-list", "skills": [None, {"x": 1}], "brains": None}
    )
    assert malformed["system_prompt"] == ""
    assert malformed["tools_enabled"] == {}
    assert malformed["resident_skills"] is None
    assert malformed["brains_enabled"] is None


def test_card_patch_syncs_avatar_and_preserves_unmapped_fields(sync_client) -> None:
    client, app, agx_home = sync_client
    av = AvatarRegistry().create_avatar(
        "研发一号",
        role="工程师",
        system_prompt="旧指令",
        description="负责交付",
        tags=["研发", "交付"],
        created_by="tester",
        default_provider="deepseek",
        default_model="m1",
        tools_enabled={"old_tool": False},
        skills_enabled={"skill-x": False},
        resident_skills=["old-skill"],
        brains_enabled=["old-brain"],
        color="violet",
    )
    av_id = av.id
    AvatarRegistry().update_avatar(av_id, {"pinned": True})
    before = AvatarRegistry().get_avatar(av_id)

    team_id = _create_team(client, "同步队")
    created = client.post(
        f"/api/teams/{team_id}/members",
        json={
            "member_kind": "agent",
            "avatar_id": av_id,
            "card": {"prompt": "旧工牌"},
            "actor": "alice",
        },
    )
    assert created.status_code == 200
    assert set(created.json().keys()) == {"member"}
    member_id = created.json()["member"]["member_id"]
    assert AvatarRegistry().get_avatar(av_id).system_prompt == "旧指令"

    resp = client.patch(
        f"/api/teams/{team_id}/members/{member_id}",
        json={
            "card": {
                "prompt": "新职责",
                "tools": ["bash_exec", "file_read"],
                "skills": ["skill-a"],
                "brains": ["brain-1"],
            },
            "sync_to_avatar": True,
            "actor": "alice",
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == {"member", "avatar_sync"}
    assert body["member"]["card_version"] == 2
    assert body["avatar_sync"] == {
        "status": "applied",
        "avatar_id": av_id,
        "card_version": 2,
    }

    for fresh in (
        AvatarRegistry().get_avatar(av_id),
        app.state.avatar_registry.get_avatar(av_id),
    ):
        assert fresh is not None
        assert fresh.system_prompt == "新职责"
        assert fresh.tools_enabled == {"bash_exec": True, "file_read": True}
        assert fresh.skills_enabled is None
        assert fresh.resident_skills == ["skill-a"]
        assert fresh.brains_enabled == ["brain-1"]
        assert fresh.name == before.name
        assert fresh.role == before.role
        assert fresh.description == before.description
        assert fresh.tags == before.tags
        assert fresh.color == before.color
        assert fresh.default_provider == before.default_provider
        assert fresh.default_model == before.default_model
        assert fresh.avatar_url == before.avatar_url
        assert fresh.portrait_style == before.portrait_style
        assert fresh.workspace_dir == before.workspace_dir
        assert fresh.created_by == before.created_by
        assert fresh.pinned is True
        assert fresh.created_at == before.created_at
        assert fresh.updated_at

    avatar_yaml = yaml.safe_load(
        (agx_home / "avatars" / av_id / "avatar.yaml").read_text(encoding="utf-8")
    )
    assert avatar_yaml["system_prompt"] == "新职责"
    assert avatar_yaml["tools_enabled"] == {"bash_exec": True, "file_read": True}


def test_non_card_patch_and_member_create_do_not_sync(sync_client) -> None:
    client, _app, agx_home = sync_client
    av = AvatarRegistry().create_avatar(
        "不同步", system_prompt="旧指令", tools_enabled={"x": True}
    )
    av_id = av.id
    avatar_yaml = agx_home / "avatars" / av_id / "avatar.yaml"
    raw_before = avatar_yaml.read_text(encoding="utf-8")

    team_id = _create_team(client, "非工牌队")
    created = client.post(
        f"/api/teams/{team_id}/members",
        json={
            "member_kind": "agent",
            "avatar_id": av_id,
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    )
    assert created.status_code == 200
    assert set(created.json().keys()) == {"member"}
    member = created.json()["member"]
    assert AvatarRegistry().get_avatar(av_id).system_prompt == "旧指令"
    assert avatar_yaml.read_text(encoding="utf-8") == raw_before

    resp = client.patch(
        f"/api/teams/{team_id}/members/{member['member_id']}",
        json={"role_name": "高级开发", "actor": "alice"},
    )
    assert resp.status_code == 200
    assert set(resp.json().keys()) == {"member"}
    assert resp.json()["member"]["card_version"] == 1
    assert avatar_yaml.read_text(encoding="utf-8") == raw_before


def test_sync_scoped_to_target_avatar_and_other_team_untouched(sync_client) -> None:
    client, _app, agx_home = sync_client
    av1 = AvatarRegistry().create_avatar("一号", system_prompt="初始")
    av2 = AvatarRegistry().create_avatar("二号", system_prompt="初始")

    team_a = _create_team(client, "队A")
    team_b = _create_team(client, "队B")
    member_a = _create_member(
        client,
        team_a,
        {
            "member_kind": "agent",
            "avatar_id": av1.id,
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    )
    member_b = _create_member(
        client,
        team_b,
        {
            "member_kind": "agent",
            "avatar_id": av2.id,
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    )
    member_b_id = member_b["member_id"]
    members_b_yaml = agx_home / "teams" / team_b / "members.yaml"
    members_b_before = members_b_yaml.read_bytes()
    av2_yaml = agx_home / "avatars" / av2.id / "avatar.yaml"
    av2_before = av2_yaml.read_bytes()

    resp = client.patch(
        f"/api/teams/{team_a}/members/{member_a['member_id']}",
        json={
            "card": {
                "prompt": "A 新工牌",
                "tools": ["bash_exec"],
                "skills": ["skill-a"],
                "brains": [],
            },
            "sync_to_avatar": True,
            "actor": "alice",
        },
    )
    assert resp.status_code == 200
    sync_result = resp.json()["avatar_sync"]
    assert sync_result["status"] == "applied"
    assert sync_result["avatar_id"] == av1.id
    assert AvatarRegistry().get_avatar(av1.id).system_prompt == "A 新工牌"
    assert AvatarRegistry().get_avatar(av2.id).system_prompt == "初始"
    assert av2_yaml.read_bytes() == av2_before
    assert members_b_yaml.read_bytes() == members_b_before
    listed_b = client.get(f"/api/teams/{team_b}/members")
    assert listed_b.status_code == 200
    members_b = listed_b.json()["members"]
    assert [m["member_id"] for m in members_b] == [member_b_id]
    assert members_b[0]["card_version"] == 1


def test_rollback_card_syncs_avatar_to_target_version(sync_client) -> None:
    client, _app, _agx_home = sync_client
    av = AvatarRegistry().create_avatar(
        "回滚一号",
        role="工程师",
        system_prompt="初始",
        description="简介",
        tags=["t"],
        color="cyan",
        default_model="m1",
    )
    av_id = av.id
    team_id = _create_team(client, "回滚队")
    member = _create_member(
        client,
        team_id,
        {
            "member_kind": "agent",
            "avatar_id": av_id,
            "card": {
                "prompt": "v1",
                "tools": ["a"],
                "skills": ["s1"],
                "brains": ["b1"],
            },
            "actor": "alice",
        },
    )
    member_id = member["member_id"]

    patched = client.patch(
        f"/api/teams/{team_id}/members/{member_id}",
        json={
            "card": {
                "prompt": "v2",
                "tools": ["a", "b"],
                "skills": ["s2"],
                "brains": ["b2"],
            },
            "sync_to_avatar": True,
            "actor": "alice",
        },
    )
    assert patched.status_code == 200
    assert patched.json()["avatar_sync"]["status"] == "applied"
    avatar_v2 = AvatarRegistry().get_avatar(av_id)
    assert avatar_v2.system_prompt == "v2"
    assert avatar_v2.resident_skills == ["s2"]

    rolled = client.post(
        f"/api/teams/{team_id}/members/{member_id}/card/rollback",
        json={"version": 1, "sync_to_avatar": True, "actor": "alice"},
    )
    assert rolled.status_code == 200
    body = rolled.json()
    assert set(body.keys()) == {"member", "avatar_sync"}
    member_after = body["member"]
    assert member_after["card_version"] == 3
    assert member_after["card"] == {
        "prompt": "v1",
        "tools": ["a"],
        "skills": ["s1"],
        "brains": ["b1"],
    }
    history = member_after["card_history"]
    assert len(history) == 3
    assert [h["version"] for h in history] == [1, 2, 3]
    assert history[0]["card"]["prompt"] == "v1"
    assert history[1]["card"]["prompt"] == "v2"
    assert history[2]["card"] == member_after["card"]
    assert body["avatar_sync"] == {
        "status": "applied",
        "avatar_id": av_id,
        "card_version": 3,
    }

    fresh = AvatarRegistry().get_avatar(av_id)
    assert fresh is not None
    assert fresh.system_prompt == "v1"
    assert fresh.tools_enabled == {"a": True}
    assert fresh.skills_enabled is None
    assert fresh.resident_skills == ["s1"]
    assert fresh.brains_enabled == ["b1"]
    assert fresh.name == "回滚一号"
    assert fresh.role == "工程师"
    assert fresh.description == "简介"
    assert fresh.tags == ["t"]
    assert fresh.color == "cyan"
    assert fresh.default_model == "m1"


def test_failures_and_permission_errors_never_write_avatar(sync_client) -> None:
    client, _app, agx_home = sync_client
    av = AvatarRegistry().create_avatar(
        "失败队", system_prompt="原指令", tools_enabled={"x": True}
    )
    av_id = av.id
    avatar_yaml = agx_home / "avatars" / av_id / "avatar.yaml"
    avatar_before = avatar_yaml.read_bytes()

    team_id = _create_team(client, "失败队")
    member = _create_member(
        client,
        team_id,
        {
            "member_kind": "agent",
            "avatar_id": av_id,
            "mentor_user_id": "alice",
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    )
    member_id = member["member_id"]
    members_yaml = agx_home / "teams" / team_id / "members.yaml"
    members_before = members_yaml.read_bytes()

    base = f"/api/teams/{team_id}/members/{member_id}"

    r1 = client.patch(base, json={"card": {"prompt": "v2"}, "actor": "bob"})
    assert r1.status_code == 403
    assert r1.json()["detail"] == "mentor_permission_denied"

    r2 = client.patch(base, json={"card": {"prompt": 1}, "actor": "alice"})
    assert r2.status_code == 422

    r3 = client.patch(
        base, json={"card": {"prompt": "v2"}, "bogus": 1, "actor": "alice"}
    )
    assert r3.status_code == 422
    assert r3.json()["detail"] == "unknown field: bogus"

    r4 = client.patch(
        f"/api/teams/{team_id}/members/missing",
        json={"card": {"prompt": "v2"}, "actor": "alice"},
    )
    assert r4.status_code == 404
    assert r4.json()["detail"] == "team_member_not_found"

    r5 = client.patch(
        f"/api/teams/missing/members/{member_id}",
        json={"card": {"prompt": "v2"}, "actor": "alice"},
    )
    assert r5.status_code == 404
    assert r5.json()["detail"] == "team_not_found"

    r6 = client.post(
        f"{base}/card/rollback", json={"version": 99, "actor": "alice"}
    )
    assert r6.status_code == 404
    assert r6.json()["detail"] == "card_version_not_found"

    r7 = client.post(f"{base}/card/rollback", json={"version": 1, "actor": "bob"})
    assert r7.status_code == 403
    assert r7.json()["detail"] == "mentor_permission_denied"

    assert avatar_yaml.read_bytes() == avatar_before
    assert members_yaml.read_bytes() == members_before
    assert AvatarRegistry().get_avatar(av_id).system_prompt == "原指令"


def test_avatar_not_found_and_unsafe_avatar_id_keep_member_success(
    sync_client, caplog: pytest.LogCaptureFixture
) -> None:
    client, _app, agx_home = sync_client
    team_id = _create_team(client, "缺失队")

    member = _create_member(
        client,
        team_id,
        {
            "member_kind": "agent",
            "avatar_id": "av-missing",
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    )
    member_id = member["member_id"]
    base = f"/api/teams/{team_id}/members/{member_id}"

    with caplog.at_level(logging.WARNING):
        patched = client.patch(
            base,
            json={
                "card": {"prompt": "v2", "tools": ["bash_exec"]},
                "sync_to_avatar": True,
                "actor": "alice",
            },
        )
        assert patched.status_code == 200
        body = patched.json()
        assert body["member"]["card_version"] == 2
        assert body["avatar_sync"] == {
            "status": "avatar_not_found",
            "avatar_id": "av-missing",
            "card_version": 2,
        }

        rolled = client.post(
            f"{base}/card/rollback",
            json={"version": 1, "sync_to_avatar": True, "actor": "alice"},
        )
        assert rolled.status_code == 200
        rolled_body = rolled.json()
        assert rolled_body["member"]["card_version"] == 3
        assert rolled_body["avatar_sync"] == {
            "status": "avatar_not_found",
            "avatar_id": "av-missing",
            "card_version": 3,
        }

    assert (agx_home / "avatars" / "av-missing").exists() is False
    if (agx_home / "avatars").exists():
        assert all(
            child.name != "av-missing" for child in (agx_home / "avatars").iterdir()
        )

    warnings = [
        rec.getMessage()
        for rec in caplog.records
        if rec.levelno == logging.WARNING
        and "avatar_not_found" in rec.getMessage()
        and "av-missing" in rec.getMessage()
        and member_id in rec.getMessage()
    ]
    assert warnings

    unsafe = _create_member(
        client,
        team_id,
        {
            "member_kind": "agent",
            "avatar_id": "../escape",
            "card": {"prompt": "e1"},
            "actor": "alice",
        },
    )
    unsafe_patched = client.patch(
        f"/api/teams/{team_id}/members/{unsafe['member_id']}",
        json={"card": {"prompt": "e2"}, "sync_to_avatar": True, "actor": "alice"},
    )
    assert unsafe_patched.status_code == 200
    unsafe_body = unsafe_patched.json()
    assert unsafe_body["member"]["card_version"] == 2
    assert unsafe_body["avatar_sync"] == {
        "status": "avatar_not_found",
        "avatar_id": "../escape",
        "card_version": 2,
    }
    assert (agx_home / "escape").exists() is False


def test_human_member_card_patch_returns_skipped(sync_client) -> None:
    client, _app, agx_home = sync_client
    team_id = _create_team(client, "人类队")
    member = _create_member(
        client,
        team_id,
        {"member_kind": "human", "user_id": "u-1", "actor": "alice"},
    )
    avatars_dir = agx_home / "avatars"
    entries_before = sorted(p.name for p in avatars_dir.iterdir()) if avatars_dir.exists() else []

    resp = client.patch(
        f"/api/teams/{team_id}/members/{member['member_id']}",
        json={"card": {"prompt": "human card"}, "sync_to_avatar": True, "actor": "alice"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == {"member", "avatar_sync"}
    assert body["member"]["card_version"] == 2
    assert body["avatar_sync"] == {
        "status": "skipped",
        "avatar_id": "",
        "card_version": 2,
    }
    entries_after = sorted(p.name for p in avatars_dir.iterdir()) if avatars_dir.exists() else []
    assert entries_after == entries_before


def test_avatar_write_failure_restores_member_and_returns_500(
    sync_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, agx_home = sync_client
    av = AvatarRegistry().create_avatar(
        "回补队", system_prompt="初始", tools_enabled={"x": True}
    )
    av_id = av.id
    team_id = _create_team(client, "回补队")
    member = _create_member(
        client,
        team_id,
        {
            "member_kind": "agent",
            "avatar_id": av_id,
            "card": {"prompt": "v1"},
            "actor": "alice",
        },
    )
    member_id = member["member_id"]
    base = f"/api/teams/{team_id}/members/{member_id}"

    avatar_yaml = Path(agx_home / "avatars" / av_id / "avatar.yaml")
    avatar_before = avatar_yaml.read_bytes()
    members_path = Path(agx_home / "teams" / team_id / "members.yaml")
    members_before = members_path.read_text(encoding="utf-8")

    def _boom_update_avatar(self, avatar_id, patch):
        raise OSError("disk full")

    with monkeypatch.context() as mp:
        mp.setattr(AvatarRegistry, "update_avatar", _boom_update_avatar)
        failed = client.patch(
            base,
            json={"card": {"prompt": "v2"}, "sync_to_avatar": True, "actor": "alice"},
        )
    assert failed.status_code == 500
    assert failed.json() == {"detail": "avatar_sync_failed"}
    assert members_path.read_text(encoding="utf-8") == members_before
    stored = yaml.safe_load(members_path.read_text(encoding="utf-8"))
    assert stored[0]["card_version"] == 1
    assert len(stored[0]["card_history"]) == 1
    assert avatar_yaml.read_text(encoding="utf-8") == avatar_before.decode("utf-8")

    ok = client.patch(
        base, json={"card": {"prompt": "v2"}, "sync_to_avatar": True, "actor": "alice"}
    )
    assert ok.status_code == 200
    assert ok.json()["member"]["card_version"] == 2
    assert ok.json()["avatar_sync"]["status"] == "applied"

    avatar_v2 = avatar_yaml.read_text(encoding="utf-8")
    members_v2 = members_path.read_text(encoding="utf-8")

    with monkeypatch.context() as mp:
        mp.setattr(AvatarRegistry, "update_avatar", _boom_update_avatar)
        failed_rollback = client.post(
            f"{base}/card/rollback",
            json={"version": 1, "sync_to_avatar": True, "actor": "alice"},
        )
    assert failed_rollback.status_code == 500
    assert failed_rollback.json()["detail"] == "avatar_sync_failed"
    assert members_path.read_text(encoding="utf-8") == members_v2
    assert avatar_yaml.read_text(encoding="utf-8") == avatar_v2


def test_avatar_sync_switch_off_skips_all_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    for index, value in enumerate(("0", "false", " FALSE ")):
        agx_home = tmp_path / f"agx_off_{index}"
        monkeypatch.setenv("AGX_HOME", str(agx_home))
        monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
        monkeypatch.setenv("AGX_TEAM_AVATAR_SYNC", value)
        app = create_studio_app()
        client = TestClient(app)

        av = AvatarRegistry().create_avatar(
            "关闭同步", role="工程师", system_prompt="旧指令", tools_enabled={"x": True}
        )
        av_id = av.id
        avatar_yaml = agx_home / "avatars" / av_id / "avatar.yaml"
        avatar_before = avatar_yaml.read_bytes()

        team_id = _create_team(client, "关闭队")
        member = _create_member(
            client,
            team_id,
            {
                "member_kind": "agent",
                "avatar_id": av_id,
                "card": {"prompt": "v1"},
                "actor": "alice",
            },
        )
        member_id = member["member_id"]
        base = f"/api/teams/{team_id}/members/{member_id}"

        patched = client.patch(
            base,
            json={
                "card": {"prompt": "v2", "tools": ["bash_exec"]},
                "sync_to_avatar": True,
                "actor": "alice",
            },
        )
        assert patched.status_code == 200
        assert patched.json()["member"]["card_version"] == 2
        assert patched.json()["avatar_sync"] == {
            "status": "disabled",
            "avatar_id": av_id,
            "card_version": 2,
        }

        rolled = client.post(
            f"{base}/card/rollback",
            json={"version": 1, "sync_to_avatar": True, "actor": "alice"},
        )
        assert rolled.status_code == 200
        assert rolled.json()["member"]["card_version"] == 3
        assert rolled.json()["avatar_sync"] == {
            "status": "disabled",
            "avatar_id": av_id,
            "card_version": 3,
        }

        assert avatar_yaml.read_bytes() == avatar_before
        fresh = AvatarRegistry().get_avatar(av_id)
        assert fresh.system_prompt == "旧指令"
        assert fresh.tools_enabled == {"x": True}


def test_team_space_switch_off_404_and_direct_service_disabled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_space_off"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    monkeypatch.setenv("AGX_TEAM_SPACE", "0")
    monkeypatch.delenv("AGX_TEAM_AVATAR_SYNC", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    assert client.get("/api/teams").status_code == 404
    assert client.post("/api/teams", json={"name": "X"}).status_code == 404

    av = AvatarRegistry().create_avatar("空间关闭", system_prompt="旧指令")
    av_id = av.id
    avatar_yaml = tmp_path / "agx_space_off" / "avatars" / av_id / "avatar.yaml"
    avatar_before = avatar_yaml.read_bytes()

    registry = TeamRegistry(root=tmp_path / "agx_space_off" / "teams")
    team = registry.create_team("离线队", actor="alice")
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id=av_id,
        card={"prompt": "v1"},
        actor="alice",
    )
    updated_member, sync_result = publish_member_card(
        registry,
        team.id,
        member.member_id,
        {"card": {"prompt": "v2"}},
        actor="alice",
        avatar_registry=AvatarRegistry(),
        sync_to_avatar=True,
    )
    assert updated_member.card_version == 2
    assert sync_result == {
        "status": "disabled",
        "avatar_id": av_id,
        "card_version": 2,
    }
    assert avatar_yaml.read_bytes() == avatar_before
    assert AvatarRegistry().get_avatar(av_id).system_prompt == "旧指令"
    assert (tmp_path / "agx_space_off" / "teams").exists() is True


def test_group_and_runtime_read_paths_see_new_card_without_restart(sync_client) -> None:
    client, app, _agx_home = sync_client
    av = AvatarRegistry().create_avatar(
        "群成员",
        role="开发",
        system_prompt="旧指令",
        tools_enabled={"old_tool": False},
        skills_enabled={"skill-a": False},
        resident_skills=["old"],
        brains_enabled=["old-brain"],
        description="简介",
        color="cyan",
    )
    av_id = av.id
    team_id = _create_team(client, "群读取队")
    member = _create_member(
        client,
        team_id,
        {
            "member_kind": "agent",
            "avatar_id": av_id,
            "card": {"prompt": "v0"},
            "actor": "alice",
        },
    )
    resp = client.patch(
        f"/api/teams/{team_id}/members/{member['member_id']}",
        json={
            "card": {
                "prompt": "新指令",
                "tools": ["bash_exec"],
                "skills": ["skill-a"],
                "brains": ["brain-1"],
            },
            "sync_to_avatar": True,
            "actor": "alice",
        },
    )
    assert resp.status_code == 200
    assert resp.json()["avatar_sync"]["status"] == "applied"

    for cfg in (
        app.state.avatar_registry.get_avatar(av_id),
        AvatarRegistry().get_avatar(av_id),
    ):
        assert cfg is not None
        assert cfg.system_prompt == "新指令"
        assert cfg.tools_enabled == {"bash_exec": True}
        assert cfg.skills_enabled is None
        assert cfg.resident_skills == ["skill-a"]
        assert cfg.brains_enabled == ["brain-1"]
        assert cfg.name == "群成员"
        assert cfg.role == "开发"

    from agenticx.runtime.group_router import GroupChatRouter

    router = GroupChatRouter(
        avatar_registry=app.state.avatar_registry,
        llm_factory=lambda provider, model: None,
        max_tool_rounds=1,
    )
    assert router.avatar_registry.get_avatar(av_id).system_prompt == "新指令"
    assert router._avatar_member_summary([av_id]) == [
        {"id": av_id, "name": "群成员", "role": "开发"}
    ]

    from agenticx.skills.resident import resolve_resident_skill_names

    names = resolve_resident_skill_names(bound_avatar_id=av_id)
    assert "skill-a" in names
    assert "old" not in names

    from agenticx.brain.mount import load_avatar_brains_enabled

    assert load_avatar_brains_enabled(av_id) == ["brain-1"]


def test_default_publish_and_rollback_are_project_only_until_explicit_sync(
    sync_client,
) -> None:
    client, _app, _agx_home = sync_client
    av = AvatarRegistry().create_avatar(
        "项目限定",
        system_prompt="基础提示",
        tools_enabled={"base_tool": True},
        resident_skills=["base-skill"],
    )
    av_id = av.id
    team_id = _create_team(client, "项目限定队")
    member = _create_member(
        client,
        team_id,
        {
            "member_kind": "agent",
            "avatar_id": av_id,
            "card": {"prompt": "v1", "tools": ["t1"], "skills": ["s1"], "brains": []},
            "actor": "alice",
        },
    )
    member_id = member["member_id"]
    base = f"/api/teams/{team_id}/members/{member_id}"

    # Default publish: project card advances, base avatar is untouched.
    patched = client.patch(
        base,
        json={
            "card": {"prompt": "v2", "tools": ["t2"], "skills": ["s2"], "brains": []},
            "actor": "alice",
        },
    )
    assert patched.status_code == 200
    assert patched.json()["avatar_sync"] == {
        "status": "project_only",
        "avatar_id": av_id,
        "card_version": 2,
    }
    fresh = AvatarRegistry().get_avatar(av_id)
    assert fresh.system_prompt == "基础提示"
    assert fresh.tools_enabled == {"base_tool": True}
    assert fresh.resident_skills == ["base-skill"]

    # A non-boolean sync flag is treated as false.
    patched_truthy = client.patch(
        base,
        json={
            "card": {"prompt": "v2b", "tools": ["t2"], "skills": ["s2"], "brains": []},
            "sync_to_avatar": "yes",
            "actor": "alice",
        },
    )
    assert patched_truthy.status_code == 200
    assert patched_truthy.json()["avatar_sync"]["status"] == "project_only"
    assert AvatarRegistry().get_avatar(av_id).system_prompt == "基础提示"

    # Explicit sync publish writes through to the base avatar.
    synced = client.patch(
        base,
        json={
            "card": {"prompt": "v3", "tools": ["t3"], "skills": ["s3"], "brains": []},
            "sync_to_avatar": True,
            "actor": "alice",
        },
    )
    assert synced.status_code == 200
    assert synced.json()["avatar_sync"]["status"] == "applied"
    fresh = AvatarRegistry().get_avatar(av_id)
    assert fresh.system_prompt == "v3"
    assert fresh.tools_enabled == {"t3": True}
    assert fresh.resident_skills == ["s3"]

    # Default rollback only rewrites the project card.
    rolled = client.post(f"{base}/card/rollback", json={"version": 1, "actor": "alice"})
    assert rolled.status_code == 200
    assert rolled.json()["avatar_sync"]["status"] == "project_only"
    assert rolled.json()["member"]["card"]["prompt"] == "v1"
    fresh = AvatarRegistry().get_avatar(av_id)
    assert fresh.system_prompt == "v3"
    assert fresh.resident_skills == ["s3"]

    # Explicit sync rollback restores the base avatar fields.
    rolled_synced = client.post(
        f"{base}/card/rollback",
        json={"version": 2, "sync_to_avatar": True, "actor": "alice"},
    )
    assert rolled_synced.status_code == 200
    assert rolled_synced.json()["avatar_sync"]["status"] == "applied"
    assert rolled_synced.json()["member"]["card"]["prompt"] == "v2"
    fresh = AvatarRegistry().get_avatar(av_id)
    assert fresh.system_prompt == "v2"
    assert fresh.tools_enabled == {"t2": True}
    assert fresh.resident_skills == ["s2"]
