#!/usr/bin/env python3
"""Tests for the project manager (team-pm) tools and assistant session.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from agenticx.avatar.group_chat import GroupChatRegistry
from agenticx.avatar.registry import AvatarRegistry
from agenticx.cli.studio import StudioSession
from agenticx.runtime.meta_tools import dispatch_meta_tool_async
from agenticx.studio.server import create_studio_app
from agenticx.team.project_manager import (
    PROJECT_MANAGER_TOOL_NAMES,
    build_project_manager_prompt_block,
    build_project_onboarding_messages,
    dispatch_project_manager_tool,
    parse_team_pm_avatar_id,
    session_team_pm_id,
)
from agenticx.team.registry import TeamRegistry


@pytest.fixture()
def registries(tmp_path: Path):
    home = tmp_path / "agx_home"
    team_registry = TeamRegistry(root=home / "teams")
    avatar_registry = AvatarRegistry(root=home / "avatars")
    group_registry = GroupChatRegistry(root=home / "groups")
    yield team_registry, avatar_registry, group_registry, home


def test_parse_team_pm_avatar_id_positive_and_negative() -> None:
    assert parse_team_pm_avatar_id("team-pm:abc123") == "abc123"
    assert parse_team_pm_avatar_id("  team-pm:team-1  ") == "team-1"
    assert parse_team_pm_avatar_id("") is None
    assert parse_team_pm_avatar_id("team-pm:") is None
    assert parse_team_pm_avatar_id("team-pm:   ") is None
    assert parse_team_pm_avatar_id(None) is None
    assert parse_team_pm_avatar_id(123) is None
    assert parse_team_pm_avatar_id("group:abc") is None
    assert parse_team_pm_avatar_id("abc123") is None
    assert parse_team_pm_avatar_id("team-pm") is None


def test_session_team_pm_id_reads_avatar_and_bound_fields() -> None:
    assert session_team_pm_id(SimpleNamespace(avatar_id="team-pm:t1")) == "t1"
    assert (
        session_team_pm_id(SimpleNamespace(avatar_id="", bound_avatar_id="team-pm:t2"))
        == "t2"
    )
    assert session_team_pm_id(SimpleNamespace(avatar_id="group:g1")) is None
    assert session_team_pm_id(None) is None
    assert session_team_pm_id(StudioSession()) is None


def test_project_manager_tool_names_cover_three_tools() -> None:
    assert PROJECT_MANAGER_TOOL_NAMES == frozenset(
        {"project_update_profile", "project_bind_repo", "project_assemble_team"}
    )


def test_dispatch_without_team_id_is_rejected(registries) -> None:
    team_registry, _av, _gr, _home = registries
    team = team_registry.create_team("GuardProj")
    raw = dispatch_project_manager_tool(
        "project_update_profile",
        {"description": "evil", "team_id": team.id},
        team_id="",
        team_registry=team_registry,
    )
    payload = json.loads(raw)
    assert payload["ok"] is False
    assert payload["error"] == "仅可在项目团队助理会话中调用"
    assert team_registry.get_team(team.id).description == ""


def test_project_update_profile_updates_goal_norms_and_name(registries) -> None:
    team_registry, _av, _gr, _home = registries
    team = team_registry.create_team("ProfileProj")
    other = team_registry.create_team("OtherProj")

    raw = dispatch_project_manager_tool(
        "project_update_profile",
        {
            "description": "交付客户门户",
            "norms": "先写测试再实现",
            "assistant_name": " 团长 ",
            "team_id": other.id,
        },
        team_id=team.id,
        team_registry=team_registry,
    )
    payload = json.loads(raw)
    assert payload["ok"] is True, payload

    updated = team_registry.get_team(team.id)
    assert updated.description == "交付客户门户"
    assert updated.norms == "先写测试再实现"
    assert updated.assistant.get("name") == "团长"
    # Arguments must never redirect the update to another team.
    untouched = team_registry.get_team(other.id)
    assert untouched.description == ""
    assert untouched.assistant.get("name") == "团队助理"


def test_project_bind_repo_binds_and_dedupes_by_path(registries) -> None:
    team_registry, _av, _gr, _home = registries
    team = team_registry.create_team("BindProj")

    first = json.loads(
        dispatch_project_manager_tool(
            "project_bind_repo",
            {"path": "/repo/alpha", "kind": "git"},
            team_id=team.id,
            team_registry=team_registry,
        )
    )
    assert first["ok"] is True, first
    assert first["repo_bindings"] == [{"path": "/repo/alpha", "kind": "git"}]

    again = json.loads(
        dispatch_project_manager_tool(
            "project_bind_repo",
            {"path": "/repo/alpha", "kind": "local"},
            team_id=team.id,
            team_registry=team_registry,
        )
    )
    assert again["ok"] is True, again
    assert again["repo_bindings"] == [{"path": "/repo/alpha", "kind": "git"}]

    second = json.loads(
        dispatch_project_manager_tool(
            "project_bind_repo",
            {"path": "/repo/beta"},
            team_id=team.id,
            team_registry=team_registry,
        )
    )
    assert second["ok"] is True, second
    assert second["repo_bindings"] == [
        {"path": "/repo/alpha", "kind": "git"},
        {"path": "/repo/beta", "kind": "local"},
    ]
    assert team_registry.get_team(team.id).repo_bindings == second["repo_bindings"]

    empty = json.loads(
        dispatch_project_manager_tool(
            "project_bind_repo",
            {"path": "  "},
            team_id=team.id,
            team_registry=team_registry,
        )
    )
    assert empty["ok"] is False


def _make_frontend_repo(root: Path) -> Path:
    repo = root / "repo"
    repo.mkdir(parents=True)
    (repo / "package.json").write_text("{}", encoding="utf-8")
    (repo / "vite.config.ts").write_text("", encoding="utf-8")
    return repo


def test_project_assemble_team_preview_then_apply_syncs_group(
    registries, tmp_path: Path
) -> None:
    team_registry, avatar_registry, group_registry, _home = registries
    team = team_registry.create_team("AssembleProj", description="做一个前端页面")
    main_group = group_registry.create_group(
        name="AssembleProj", avatar_ids=[], team_id=team.id, group_kind="main"
    )
    team_registry.update_team(team.id, {"group_id": main_group.id})
    repo = _make_frontend_repo(tmp_path)

    preview = json.loads(
        dispatch_project_manager_tool(
            "project_assemble_team",
            {"repo_path": str(repo), "goal": "前端页面交互", "apply": False},
            team_id=team.id,
            team_registry=team_registry,
            avatar_registry=avatar_registry,
            group_registry=group_registry,
        )
    )
    assert preview["ok"] is True, preview
    assert preview["applied"] is False
    role_keys = [role["role_key"] for role in preview["roles"]]
    assert "frontend-engineer" in role_keys
    assert team_registry.list_members(team.id) == []

    applied = json.loads(
        dispatch_project_manager_tool(
            "project_assemble_team",
            {"repo_path": str(repo), "goal": "前端页面交互", "apply": True},
            team_id=team.id,
            team_registry=team_registry,
            avatar_registry=avatar_registry,
            group_registry=group_registry,
        )
    )
    assert applied["ok"] is True, applied
    assert applied["applied"] is True
    members = team_registry.list_members(team.id)
    assert members
    assert {m.avatar_id for m in members} == {
        item["avatar_id"] for item in applied["members"]
    }
    synced = group_registry.get_group(main_group.id)
    assert synced is not None
    assert synced.avatar_ids == [m.avatar_id for m in members]


def test_project_assemble_team_falls_back_to_first_repo_binding(
    registries, tmp_path: Path
) -> None:
    team_registry, avatar_registry, group_registry, _home = registries
    team = team_registry.create_team("FallbackProj", description="前端页面")
    repo = _make_frontend_repo(tmp_path)
    bound = json.loads(
        dispatch_project_manager_tool(
            "project_bind_repo",
            {"path": str(repo), "kind": "git"},
            team_id=team.id,
            team_registry=team_registry,
        )
    )
    assert bound["ok"] is True, bound

    preview = json.loads(
        dispatch_project_manager_tool(
            "project_assemble_team",
            {"goal": "前端页面交互"},
            team_id=team.id,
            team_registry=team_registry,
            avatar_registry=avatar_registry,
            group_registry=group_registry,
        )
    )
    assert preview["ok"] is True, preview
    assert preview["repo_path"] == str(repo)
    assert "frontend-engineer" in [r["role_key"] for r in preview["roles"]]


def test_prompt_block_and_onboarding_messages(registries) -> None:
    team_registry, avatar_registry, group_registry, _home = registries
    team = team_registry.create_team(
        "PromptProj",
        description="项目目标内容",
        norms="项目规范内容",
        repo_bindings=[{"path": "/repo/prompt", "kind": "git"}],
    )
    member_avatar = avatar_registry.create_avatar(name="专家甲", role="前端工程师")
    team_registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id=member_avatar.id,
        role_key="frontend-engineer",
        role_name="前端工程师",
    )
    registry_block_team = team_registry.get_team(team.id)
    assert registry_block_team is not None

    block = build_project_manager_prompt_block(
        team.id, team_registry=team_registry, group_registry=group_registry
    )
    assert "PromptProj" in block
    assert "项目目标内容" in block
    assert "项目规范内容" in block
    assert "/repo/prompt" in block
    assert member_avatar.id in block
    assert "前端工程师" in block
    assert "团队助理" in block
    assert "project_update_profile" in block
    assert "project_bind_repo" in block
    assert "project_assemble_team" in block

    messages = build_project_onboarding_messages(team, "团队助理")
    assert len(messages) == 1
    message = messages[0]
    assert message["role"] == "assistant"
    assert message["avatar_name"] == "团队助理"
    assert "PromptProj" in message["content"]
    assert "团队助理" in message["content"]
    assert message["metadata"]["project_onboarding"] == {
        "team_id": team.id,
        "team_name": "PromptProj",
        "dismissed": False,
    }


def test_dispatch_meta_tool_rejects_plain_session() -> None:
    raw = asyncio.run(
        dispatch_meta_tool_async(
            "project_update_profile",
            {"description": "should not persist"},
            team_manager=object(),
            session=StudioSession(),
        )
    )
    payload = json.loads(raw)
    assert payload["ok"] is False
    assert payload["error"] == "仅可在项目团队助理会话中调用"


def test_dispatch_meta_tool_allows_team_pm_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    default_registry = TeamRegistry()
    team = default_registry.create_team("MetaDispatchProj")

    session = SimpleNamespace(avatar_id=f"team-pm:{team.id}")
    raw = asyncio.run(
        dispatch_meta_tool_async(
            "project_update_profile",
            {"description": "通过 meta 分发更新"},
            team_manager=object(),
            session=session,
        )
    )
    payload = json.loads(raw)
    assert payload["ok"] is True, payload
    assert default_registry.get_team(team.id).description == "通过 meta 分发更新"


@pytest.fixture()
def pm_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app


def test_assistant_session_endpoint_creates_then_reuses(pm_client) -> None:
    client, app = pm_client
    created_team = client.post("/api/teams", json={"name": "SessionProj"})
    assert created_team.status_code == 200, created_team.text
    team_id = created_team.json()["team"]["id"]

    first = client.post(f"/api/teams/{team_id}/assistant/session", json={})
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["ok"] is True
    assert body["created"] is True
    assert body["assistant_name"] == "团队助理"
    session_id = body["session_id"]
    assert session_id

    managed = app.state.session_manager.get(session_id, touch=False)
    assert managed is not None
    assert managed.avatar_id == f"team-pm:{team_id}"
    history = managed.studio_session.chat_history
    assert len(history) == 1
    assert history[0]["role"] == "assistant"
    assert history[0]["avatar_name"] == "团队助理"
    onboarding = history[0]["metadata"]["project_onboarding"]
    assert onboarding["team_id"] == team_id
    assert onboarding["team_name"] == "SessionProj"
    assert onboarding["dismissed"] is False

    team_after = app.state.team_registry.get_team(team_id)
    assert team_after is not None
    assert team_after.assistant.get("session_id") == session_id

    second = client.post(f"/api/teams/{team_id}/assistant/session", json={})
    assert second.status_code == 200, second.text
    second_body = second.json()
    assert second_body["created"] is False
    assert second_body["session_id"] == session_id
    assert second_body["assistant_name"] == "团队助理"


def test_assistant_session_endpoint_team_not_found(pm_client) -> None:
    client, _app = pm_client
    missing = client.post("/api/teams/no-such-team/assistant/session", json={})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"
