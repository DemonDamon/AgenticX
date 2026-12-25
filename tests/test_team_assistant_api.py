#!/usr/bin/env python3
"""Studio API tests for the /api/teams/{team_id}/assistant* routes.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agenticx.avatar.registry import AvatarRegistry
from agenticx.studio.server import create_studio_app
from agenticx.team import TeamRegistry
from agenticx.team.assistant import ROLE_CATALOGUE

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

VALID_ASSISTANT_PAYLOAD = {
    "model": " m1 ",
    "capability_registry": [
        {
            "role_key": " tech-lead ",
            "role_name": "技术负责人",
            "skills": ["方案设计"],
            "tools": ["bash_exec", "file_read"],
            "deliverables": ["技术方案"],
            "boundaries": ["不写代码"],
        },
        {"role_key": "tester", "role_name": "测试"},
    ],
    "entry_bindings": [
        {"entry": "desktop", "target": "team-1"},
        {"entry": "feishu", "target": "chat-1"},
    ],
}

NORMALIZED_ASSISTANT = {
    "model": "m1",
    "capability_registry": [
        {
            "role_key": "tech-lead",
            "role_name": "技术负责人",
            "skills": ["方案设计"],
            "tools": ["bash_exec", "file_read"],
            "deliverables": ["技术方案"],
            "boundaries": ["不写代码"],
        },
        {
            "role_key": "tester",
            "role_name": "测试",
            "skills": [],
            "tools": [],
            "deliverables": [],
            "boundaries": [],
        },
    ],
    "entry_bindings": [
        {"entry": "desktop", "target": "team-1"},
        {"entry": "feishu", "target": "chat-1"},
    ],
}

INVALID_ASSISTANT_PAYLOADS = [
    ({}, "model must be a non-empty string"),
    ({"model": "   "}, "model must be a non-empty string"),
    ({"model": 1}, "model must be a non-empty string"),
    ({"model": "m", "bogus": 1}, "unknown field: bogus"),
    ({"model": "m", "capability_registry": "x"}, "capability_registry must be a list"),
    ({"model": "m", "capability_registry": [1]}, "capability_registry[0] must be a mapping"),
    (
        {"model": "m", "capability_registry": [{"role_name": "x"}]},
        "capability_registry[0].role_key must be a non-empty string",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x"}]},
        "capability_registry[0].role_name must be a non-empty string",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x", "role_name": "y", "skills": "a"}]},
        "capability_registry[0].skills must be a list of strings",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x", "role_name": "y", "tools": [1]}]},
        "capability_registry[0].tools must be a list of strings",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x", "role_name": "y", "bogus": 1}]},
        "capability_registry[0] unknown field: bogus",
    ),
    (
        {
            "model": "m",
            "capability_registry": [
                {"role_key": "x", "role_name": "a"},
                {"role_key": "x", "role_name": "b"},
            ],
        },
        "duplicate role_key: x",
    ),
    ({"model": "m", "entry_bindings": {}}, "entry_bindings must be a list"),
    (
        {"model": "m", "entry_bindings": [{"entry": "desktop"}]},
        "entry_bindings[0] must have exactly entry and target",
    ),
    (
        {"model": "m", "entry_bindings": [{"entry": "Desktop", "target": "t"}]},
        "entry_bindings[0].entry must match ^[a-z][a-z0-9_]*$",
    ),
    (
        {"model": "m", "entry_bindings": [{"entry": "desktop", "target": ""}]},
        "entry_bindings[0].target must be a non-empty string",
    ),
    (
        {
            "model": "m",
            "entry_bindings": [
                {"entry": "desktop", "target": "team-1"},
                {"entry": "desktop", "target": "team-1"},
            ],
        },
        "duplicate entry binding: desktop:team-1",
    ),
]

INVALID_APPLY_PAYLOADS = [
    ({}, "roles must be a non-empty list"),
    ({"roles": []}, "roles must be a non-empty list"),
    ({"roles": "x"}, "roles must be a non-empty list"),
    ({"roles": [1]}, "roles[0] must be a mapping"),
    (
        {"roles": [{"role_key": "a", "role_name": "b", "bogus": 1}]},
        "roles[0] unknown field: bogus",
    ),
    ({"roles": [{"role_name": "b"}]}, "roles[0].role_key must be a non-empty string"),
    (
        {"roles": [{"role_key": "a", "role_name": "b", "skills": "x"}]},
        "roles[0].skills must be a list of strings",
    ),
    (
        {"roles": [{"role_key": "a", "role_name": "b"}, {"role_key": "a", "role_name": "c"}]},
        "duplicate role_key: a",
    ),
    (
        {"roles": [{"role_key": "a", "role_name": "b", "avatar_id": 1}]},
        "roles[0].avatar_id must be a string",
    ),
    ({"roles": [{"role_key": "a", "role_name": "b"}], "bogus": 1}, "unknown field: bogus"),
]


@pytest.fixture()
def assistant_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_TEAM_AVATAR_SYNC", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home"


def _create_team(client: TestClient, body: dict) -> str:
    resp = client.post("/api/teams", json=body)
    assert resp.status_code == 200
    return resp.json()["team"]["id"]


def _touch(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("", encoding="utf-8")


def _build_repo_a(tmp_path: Path) -> Path:
    repo_a = tmp_path / "repo_a"
    for name in ("pyproject.toml", "README.md", "openapi.yaml", "user.proto"):
        _touch(repo_a / name)
    for name in ("tests", "docs", "migrations"):
        (repo_a / name).mkdir(parents=True)
    for name in ("package.json", "vite.config.ts"):
        _touch(repo_a / "desktop" / name)
    _touch(repo_a / "server" / "package.json")
    _touch(repo_a / "node_modules" / "pkg" / "package.json")
    return repo_a


def _role(role_key: str, role_name: str) -> dict:
    return {
        "role_key": role_key,
        "role_name": role_name,
        "skills": [],
        "tools": [],
        "deliverables": [],
        "boundaries": [],
    }


def _flaky_create_member(original, calls: dict):
    def flaky(self, *args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("disk full")
        return original(self, *args, **kwargs)

    return flaky


def test_assistant_get_put_and_validation_via_api(assistant_client) -> None:
    client, _app, _agx_home = assistant_client

    created = client.post("/api/teams", json={"name": "注册表队", "actor": "alice"})
    assert created.status_code == 200
    team = created.json()["team"]
    team_id = team["id"]
    assert set(team.keys()) == TEAM_KEYS
    assert team["assistant"] == {"name": "团队助理"}

    rejected_patch = client.patch(
        f"/api/teams/{team_id}", json={"assistant": {"model": "m1"}, "actor": "alice"}
    )
    assert rejected_patch.status_code == 422
    assert rejected_patch.json()["detail"] == "unknown field: assistant"
    rejected_create = client.post("/api/teams", json={"name": "另一队", "assistant": {}})
    assert rejected_create.status_code == 422
    assert rejected_create.json()["detail"] == "unknown field: assistant"

    base = f"/api/teams/{team_id}/assistant"
    assert client.get(base).json() == {"assistant": {"name": "团队助理"}}

    put = client.put(base, json={**VALID_ASSISTANT_PAYLOAD, "actor": "alice"})
    assert put.status_code == 200
    assert put.json() == {"assistant": NORMALIZED_ASSISTANT}
    assert client.get(base).json() == {"assistant": NORMALIZED_ASSISTANT}
    assert client.get(f"/api/teams/{team_id}").json()["team"]["assistant"] == NORMALIZED_ASSISTANT

    client2 = TestClient(create_studio_app())
    assert client2.get(base).json() == {"assistant": NORMALIZED_ASSISTANT}

    replaced = client.put(base + "?actor=alice", json={"model": "m"})
    assert replaced.status_code == 200
    expected_replace = {"model": "m", "capability_registry": [], "entry_bindings": []}
    assert replaced.json() == {"assistant": expected_replace}

    for payload, message in INVALID_ASSISTANT_PAYLOADS:
        resp = client.put(base, json={**payload, "actor": "alice"})
        assert resp.status_code == 422, payload
        assert resp.json()["detail"] == message, payload

    forbidden = client.put(base + "?actor=bob", json={"model": "m"})
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"
    body_actor_wins = client.put(
        base + "?actor=bob", json={**VALID_ASSISTANT_PAYLOAD, "actor": "alice"}
    )
    assert body_actor_wins.status_code == 200

    missing_get = client.get("/api/teams/missing/assistant")
    assert missing_get.status_code == 404
    assert missing_get.json()["detail"] == "team_not_found"
    missing_put = client.put("/api/teams/missing/assistant?actor=alice", json={"model": "m"})
    assert missing_put.status_code == 404
    assert missing_put.json()["detail"] == "team_not_found"


def test_propose_via_api_returns_roles_and_errors(assistant_client, tmp_path: Path) -> None:
    client, _app, _agx_home = assistant_client
    repo_a = _build_repo_a(tmp_path)
    team_id = _create_team(client, {"name": "冷启动队", "actor": "alice"})
    team_dir = tmp_path / "agx_home" / "teams" / team_id
    files_before = sorted(p.name for p in team_dir.iterdir())
    team_bytes = (team_dir / "team.yaml").read_bytes()
    members_bytes = (team_dir / "members.yaml").read_bytes()
    base = f"/api/teams/{team_id}/assistant/propose"

    proposed = client.post(base, json={"repo_path": str(repo_a), "goal": "写接口定义文档"})
    assert proposed.status_code == 200
    assert set(proposed.json().keys()) == {"roles"}
    roles = proposed.json()["roles"]
    assert [r["role_key"] for r in roles] == [
        "tech-lead",
        "frontend-engineer",
        "backend-engineer",
        "api-designer",
        "test-engineer",
        "data-analyst",
        "tech-writer",
    ]
    assert roles[0] == {"role_key": "tech-lead", **ROLE_CATALOGUE["tech-lead"]}

    goal_only = client.post(base, json={"goal": "提升接口测试质量"})
    assert [r["role_key"] for r in goal_only.json()["roles"]] == [
        "tech-lead",
        "backend-engineer",
        "test-engineer",
    ]
    no_repo = client.post(base, json={"goal": "尽快上线", "repo_path": None})
    assert [r["role_key"] for r in no_repo.json()["roles"]] == ["tech-lead"]

    missing = client.post("/api/teams/missing/assistant/propose", json={"goal": "x"})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"
    for body in ({"repo_path": str(repo_a)}, {"goal": "   "}, {"goal": 1}):
        resp = client.post(base, json=body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"] == "goal must be a non-empty string", body
    bogus = client.post(base, json={"goal": "x", "bogus": 1})
    assert bogus.status_code == 422
    assert bogus.json()["detail"] == "unknown field: bogus"
    for body in ({"goal": "x", "repo_path": 123}, {"goal": "x", "repo_path": ""}):
        resp = client.post(base, json=body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"] == "repo_path must be a non-empty string", body
    for repo_path in (
        str(tmp_path / "missing"),
        str(repo_a / "README.md"),
        "~no_such_user_agx_nat04",
    ):
        resp = client.post(base, json={"goal": "x", "repo_path": repo_path})
        assert resp.status_code == 404, repo_path
        assert resp.json()["detail"] == "repo_path_not_found", repo_path

    assert sorted(p.name for p in team_dir.iterdir()) == files_before
    assert (team_dir / "team.yaml").read_bytes() == team_bytes
    assert (team_dir / "members.yaml").read_bytes() == members_bytes


def test_apply_via_api_creates_members(assistant_client) -> None:
    client, _app, agx_home = assistant_client
    created = client.post(
        "/api/teams", json={"name": "冷启动队", "norms": "先写测试", "actor": "alice"}
    )
    assert created.status_code == 200
    team_id = created.json()["team"]["id"]
    created_updated_at = created.json()["team"]["updated_at"]
    roles = [
        {
            "role_key": "tech-lead",
            "role_name": "技术负责人",
            "skills": [],
            "tools": ["bash_exec"],
            "deliverables": ["技术方案"],
            "boundaries": [],
        },
        {
            "role_key": "test-engineer",
            "role_name": "测试工程师",
            "skills": ["用例设计"],
            "tools": [],
            "deliverables": [],
            "boundaries": [],
        },
    ]
    base = f"/api/teams/{team_id}/assistant/apply"

    applied = client.post(base, json={"roles": roles, "actor": "alice"})
    assert applied.status_code == 200
    assert set(applied.json().keys()) == {"members"}
    members = applied.json()["members"]
    assert [m["role_key"] for m in members] == ["tech-lead", "test-engineer"]
    for member in members:
        assert member["member_kind"] == "agent"
        assert member["card_version"] == 1
        assert member["mentor_user_id"] == "alice"
        assert member["card"]["brains"] == []
    assert members[0]["card"]["tools"] == ["bash_exec"]
    assert members[0]["card"]["skills"] == []
    assert members[1]["card"]["tools"] == []
    assert members[1]["card"]["skills"] == ["用例设计"]

    listed = client.get(f"/api/teams/{team_id}/members")
    assert listed.status_code == 200
    assert listed.json() == {"members": members}

    avatar_ids = [m["avatar_id"] for m in members]
    assert sorted(p.name for p in (agx_home / "avatars").iterdir()) == sorted(avatar_ids)
    avatar_registry = AvatarRegistry()
    for index, member in enumerate(members):
        config = avatar_registry.get_avatar(member["avatar_id"])
        assert config is not None
        assert config.system_prompt == member["card"]["prompt"]
        assert config.tools_enabled == ({"bash_exec": True} if index == 0 else {})
        assert config.created_by == f"team_apply:{team_id}"

    detail = client.get(f"/api/teams/{team_id}").json()["team"]
    assert detail["assistant"] == {"name": "团队助理"}
    assert detail["updated_at"] == created_updated_at

    forbidden = client.post(base + "?actor=bob", json={"roles": roles})
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"
    missing = client.post("/api/teams/missing/assistant/apply", json={"roles": roles, "actor": "alice"})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"

    for payload, message in INVALID_APPLY_PAYLOADS:
        resp = client.post(base, json={**payload, "actor": "alice"})
        assert resp.status_code == 422, payload
        assert resp.json()["detail"] == message, payload
    for avatar_id in ("missing", "../escape"):
        resp = client.post(
            base,
            json={
                "roles": [{"role_key": "a", "role_name": "b", "avatar_id": avatar_id}],
                "actor": "alice",
            },
        )
        assert resp.status_code == 404, avatar_id
        assert resp.json()["detail"] == "avatar_not_found", avatar_id

    final_members = client.get(f"/api/teams/{team_id}/members").json()["members"]
    assert [m["member_id"] for m in final_members] == [m["member_id"] for m in members]
    assert sorted(p.name for p in (agx_home / "avatars").iterdir()) == sorted(avatar_ids)


def test_apply_via_api_rolls_back_and_returns_500(
    assistant_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, agx_home = assistant_client
    team_id = _create_team(client, {"name": "回滚队", "actor": "alice"})
    roles = [
        _role("tech-lead", "技术负责人"),
        _role("backend-engineer", "后端工程师"),
        _role("test-engineer", "测试工程师"),
    ]
    body = {"roles": roles, "actor": "alice"}
    base = f"/api/teams/{team_id}/assistant/apply"

    original = TeamRegistry.create_member
    calls = {"n": 0}
    flaky = _flaky_create_member(original, calls)
    with monkeypatch.context() as mp:
        mp.setattr(TeamRegistry, "create_member", flaky)
        failed = client.post(base, json=body)

    assert failed.status_code == 500
    assert failed.json() == {"detail": "team_apply_failed"}
    assert client.get(f"/api/teams/{team_id}/members").json() == {"members": []}
    assert sorted(p.name for p in (agx_home / "avatars").iterdir()) == []

    retried = client.post(base, json=body)
    assert retried.status_code == 200
    assert len(retried.json()["members"]) == 3
    assert len(list((agx_home / "avatars").iterdir())) == 3


def test_assistant_routes_follow_team_space_switch_and_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    for value in ("0", "false", " FALSE "):
        monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_off"))
        monkeypatch.setenv("AGX_TEAM_SPACE", value)
        monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
        app = create_studio_app()
        client = TestClient(app)
        assert client.get("/api/teams/abc/assistant").status_code == 404
        assert client.put("/api/teams/abc/assistant", json={"model": "m"}).status_code == 404
        assert client.post("/api/teams/abc/assistant/propose", json={"goal": "x"}).status_code == 404
        assert client.post("/api/teams/abc/assistant/apply", json={"roles": []}).status_code == 404
        assert client.get("/api/groups").status_code == 200
        assert (tmp_path / "agx_off" / "teams").exists() is False

    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "secret-token")
    app = create_studio_app()
    client = TestClient(app)
    assert client.get("/api/teams/abc/assistant").status_code == 401
    assert client.put("/api/teams/abc/assistant", json={"model": "m"}).status_code == 401
    assert client.post("/api/teams/abc/assistant/propose", json={"goal": "x"}).status_code == 401
    assert client.post("/api/teams/abc/assistant/apply", json={"roles": []}).status_code == 401
    wrong = client.get("/api/teams/abc/assistant", headers={"X-AGX-Desktop-Token": "wrong"})
    assert wrong.status_code == 401
    allowed = client.get(
        "/api/teams/abc/assistant", headers={"X-AGX-Desktop-Token": "secret-token"}
    )
    assert allowed.status_code == 404
    assert allowed.json()["detail"] == "team_not_found"
