#!/usr/bin/env python3
"""Studio API tests for team invites and team bundles (/api/teams* share routes).

Author: Damon Li
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple

import pytest
from fastapi.testclient import TestClient

from agenticx.studio.server import create_studio_app
from agenticx.team.audit import AuditWriteError
from agenticx.team.registry import TeamRegistry

SHARE_ROUTES: List[Tuple[str, str]] = [
    ("POST", "/api/teams/abc/invites"),
    ("GET", "/api/teams/abc/invites"),
    ("DELETE", "/api/teams/abc/invites/x"),
    ("POST", "/api/teams/invites/accept"),
    ("GET", "/api/teams/abc/bundle"),
    ("POST", "/api/teams/bundles"),
]
INVITE_KEYS = {"invite_id", "token", "url", "role", "expires_at"}
INVITE_LIST_KEYS = {
    "invite_id",
    "role",
    "created_by",
    "created_at",
    "expires_at",
    "revoked_at",
    "accepted_at",
    "accepted_by",
}
BUNDLE_KEYS = {
    "format",
    "format_version",
    "exported_at",
    "team",
    "members",
    "flows",
    "redacted",
}
MEMBER_KEYS = {
    "member_id",
    "role_key",
    "role_name",
    "mentor_user_id",
    "co_mentors",
    "card_history",
}


@pytest.fixture()
def share_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_TEAM_AVATAR_SYNC", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home"


# ---- 构造数据（与 tests/test_team_bundle.py 一致） ----


def DEFINITION(agent_id: str) -> Dict[str, Any]:
    return {
        "version": "1.1.0",
        "nodes": [
            {"id": "draft", "type": "prompt", "config": {"instruction": "起草初稿"}},
            {
                "id": "write",
                "type": "role_step",
                "config": {"agent_id": agent_id, "instruction": "撰写正文"},
            },
        ],
        "edges": [{"source": "draft", "target": "write"}],
    }


def MEMBER(
    member_id: str, prompt: str = "你是评审", updated_by: str = "alice"
) -> Dict[str, Any]:
    return {
        "member_id": member_id,
        "role_key": "reviewer",
        "role_name": "评审",
        "mentor_user_id": "alice",
        "co_mentors": [],
        "card_history": [
            {
                "version": 1,
                "card": {"prompt": prompt, "tools": [], "skills": [], "brains": []},
                "updated_by": updated_by,
                "updated_at": "2026-12-18T00:00:00+00:00",
            }
        ],
    }


def FLOW(
    flow_id: str, agent_id: str, name: str = "写作"
) -> Dict[str, Any]:
    return {
        "flow_id": flow_id,
        "name": name,
        "description": "",
        "definition": DEFINITION(agent_id),
    }


def DOCUMENT(
    name: str, members: List[Dict[str, Any]], flows: List[Dict[str, Any]]
) -> Dict[str, Any]:
    return {
        "format": "agx-team-bundle",
        "format_version": 1,
        "exported_at": "2026-12-18T00:00:00+00:00",
        "team": {
            "name": name,
            "description": "",
            "norms": "",
            "cloud_env": {},
            "assistant": {},
        },
        "members": members,
        "flows": flows,
    }


def audit_lines(agx_home: Path, team_id: str) -> List[Dict[str, Any]]:
    path = agx_home / "teams" / team_id / "audit.jsonl"
    if not path.exists():
        return []
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line
    ]


def _create_team(client: TestClient, body: dict) -> str:
    resp = client.post("/api/teams", json=body)
    assert resp.status_code == 200
    return resp.json()["team"]["id"]


def _create_invite(client: TestClient, team_id: str, role: str) -> dict:
    resp = client.post(
        f"/api/teams/{team_id}/invites", json={"role": role, "actor": "alice"}
    )
    assert resp.status_code == 200
    return resp.json()


def _accept(client: TestClient, token: str, actor: str):
    return client.post("/api/teams/invites/accept", json={"token": token, "actor": actor})


def _flaky_create_member(original, calls: dict):
    def flaky(self, *args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("disk full")
        return original(self, *args, **kwargs)

    return flaky


def _touch(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


# ---- 邀请 ----


def test_create_invite_via_api_defaults_and_custom_expiry(share_client) -> None:
    client, _app, _agx_home = share_client
    team_id = _create_team(client, {"name": "链接队", "actor": "alice"})
    before = datetime.now(timezone.utc)

    first = client.post(
        f"/api/teams/{team_id}/invites", json={"role": "admin", "actor": "alice"}
    )

    after = datetime.now(timezone.utc)
    assert first.status_code == 200
    assert set(first.json()) == INVITE_KEYS
    assert first.json()["role"] == "admin"
    assert first.json()["url"] == f"agx-team://invite?token={first.json()['token']}"
    default_expiry = datetime.fromisoformat(first.json()["expires_at"])
    assert abs((default_expiry - (before + timedelta(days=7))).total_seconds()) <= 5
    assert abs((default_expiry - (after + timedelta(days=7))).total_seconds()) <= 5

    second = client.post(
        f"/api/teams/{team_id}/invites",
        json={"role": "member", "expires_at": "2030-01-02T03:04:05Z", "actor": "alice"},
    )
    assert second.status_code == 200
    assert second.json()["expires_at"] == "2030-01-02T03:04:05+00:00"

    listed = client.get(f"/api/teams/{team_id}/invites")
    assert listed.status_code == 200
    assert set(listed.json()) == {"invites"}
    invites = listed.json()["invites"]
    assert len(invites) == 2
    for invite in invites:
        assert set(invite) == INVITE_LIST_KEYS
    assert [invite["role"] for invite in invites] == ["admin", "member"]
    assert invites[1]["expires_at"] == "2030-01-02T03:04:05+00:00"
    for token in (first.json()["token"], second.json()["token"]):
        assert token not in listed.text
    assert "token" not in listed.text


def test_invite_create_errors_404_403_422(share_client) -> None:
    client, _app, agx_home = share_client

    missing = client.post("/api/teams/missing/invites", json={"role": "member"})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"

    team_id = _create_team(client, {"name": "校验队", "actor": "alice"})
    forbidden = client.post(
        f"/api/teams/{team_id}/invites", json={"role": "member", "actor": "bob"}
    )
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"

    role_message = "role must be one of: member, mentor, admin"
    invalid_bodies = [
        ({"role": "owner", "actor": "alice"}, role_message),
        ({"role": 1, "actor": "alice"}, role_message),
        ({"expires_at": "2030-01-01T00:00:00Z", "actor": "alice"}, role_message),
        (
            {"role": "member", "expires_at": "not-a-date", "actor": "alice"},
            "expires_at must be an ISO 8601 timestamp",
        ),
        (
            {"role": "member", "expires_at": "2030-01-01T00:00:00", "actor": "alice"},
            "expires_at must include a timezone",
        ),
        (
            {"role": "member", "expires_at": "2000-01-01T00:00:00Z", "actor": "alice"},
            "expires_at must be later than now",
        ),
        ({"role": "member", "bogus": 1, "actor": "alice"}, "unknown field: bogus"),
    ]
    for body, detail in invalid_bodies:
        resp = client.post(f"/api/teams/{team_id}/invites", json=body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"] == detail, body

    team_dir = agx_home / "teams" / team_id
    assert not (team_dir / "invites.yaml").exists()
    assert not (team_dir / "audit.jsonl").exists()


def test_accept_invite_joins_team_with_role(share_client) -> None:
    client, _app, agx_home = share_client
    team_id = _create_team(client, {"name": "加入队", "actor": "alice"})
    invite = _create_invite(client, team_id, "mentor")

    accepted = _accept(client, invite["token"], "bob")

    assert accepted.status_code == 200
    assert set(accepted.json()) == {"team", "members"}
    members = accepted.json()["members"]
    assert len(members) == 1
    member = members[0]
    assert member["team_id"] == team_id
    assert member["member_kind"] == "human"
    assert member["user_id"] == "bob"
    assert member["role_key"] == "mentor"
    assert member["role_name"] == "导师"
    assert member["avatar_id"] == ""
    assert member["mentor_user_id"] == "alice"
    assert member["card_version"] == 1
    assert client.get(f"/api/teams/{team_id}").json()["members"] == members

    audit = audit_lines(agx_home, team_id)
    assert [entry["event"] for entry in audit] == ["invite_created", "invite_accepted"]
    assert audit[1]["actor"] == "bob"
    assert audit[1]["detail"] == {
        "invite_id": invite["invite_id"],
        "role": "mentor",
        "member_id": member["member_id"],
    }
    token_free_responses = (
        accepted,
        client.get(f"/api/teams/{team_id}"),
        client.get(f"/api/teams/{team_id}/invites"),
    )
    for resp in token_free_responses:
        assert invite["token"] not in resp.text


def test_admin_role_is_marker_only(share_client) -> None:
    client, _app, _agx_home = share_client
    team_id = _create_team(client, {"name": "管理员队", "actor": "alice"})
    invite = _create_invite(client, team_id, "admin")
    assert _accept(client, invite["token"], "bob").status_code == 200

    patched = client.patch(
        f"/api/teams/{team_id}", json={"norms": "x", "actor": "bob"}
    )
    assert patched.status_code == 403
    assert patched.json()["detail"] == "mentor_permission_denied"

    added = client.post(
        f"/api/teams/{team_id}/members",
        json={"member_kind": "human", "user_id": "carol", "actor": "bob"},
    )
    assert added.status_code == 403
    assert added.json()["detail"] == "mentor_permission_denied"

    detail = client.get(f"/api/teams/{team_id}").json()
    assert detail["team"]["norms"] == ""
    assert len(detail["members"]) == 1
    assert detail["members"][0]["user_id"] == "bob"
    assert detail["members"][0]["role_key"] == "admin"


def test_revoked_invite_rejected_410(share_client) -> None:
    client, _app, agx_home = share_client
    team_id = _create_team(client, {"name": "撤销队", "actor": "alice"})
    invite = _create_invite(client, team_id, "member")
    invite_id = invite["invite_id"]
    base = f"/api/teams/{team_id}/invites/{invite_id}"

    forbidden = client.delete(base + "?actor=bob")
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"

    missing_team = client.delete(f"/api/teams/missing/invites/{invite_id}?actor=alice")
    assert missing_team.status_code == 404
    assert missing_team.json()["detail"] == "team_not_found"

    missing_invite = client.delete(f"/api/teams/{team_id}/invites/nosuch?actor=alice")
    assert missing_invite.status_code == 404
    assert missing_invite.json()["detail"] == "invite_not_found"

    revoked = client.delete(base + "?actor=alice")
    assert revoked.status_code == 200
    assert revoked.json() == {"ok": True}

    listed = client.get(f"/api/teams/{team_id}/invites").json()["invites"]
    assert len(listed) == 1
    assert listed[0]["revoked_at"]
    assert listed[0]["accepted_at"] is None

    rejected = _accept(client, invite["token"], "bob")
    assert rejected.status_code == 410
    assert rejected.json()["detail"] == "invite_expired"

    again = client.delete(base + "?actor=alice")
    assert again.status_code == 404
    assert again.json()["detail"] == "invite_not_found"

    audit = audit_lines(agx_home, team_id)
    assert [entry["event"] for entry in audit] == ["invite_created", "invite_revoked"]
    assert audit[1]["actor"] == "alice"
    assert audit[1]["detail"] == {"invite_id": invite_id}


def test_invite_token_is_single_use(share_client) -> None:
    client, _app, _agx_home = share_client
    team_id = _create_team(client, {"name": "一次性队", "actor": "alice"})
    invite = _create_invite(client, team_id, "member")

    assert _accept(client, invite["token"], "bob").status_code == 200
    reused = _accept(client, invite["token"], "carol")
    assert reused.status_code == 410
    assert reused.json()["detail"] == "invite_expired"
    same_actor = _accept(client, invite["token"], "bob")
    assert same_actor.status_code == 410
    assert same_actor.json()["detail"] == "invite_expired"

    members = client.get(f"/api/teams/{team_id}/members").json()["members"]
    assert len(members) == 1
    assert members[0]["member_kind"] == "human"
    assert members[0]["user_id"] == "bob"


def test_accept_invalid_token_410_and_body_422(share_client) -> None:
    client, _app, _agx_home = share_client

    unknown = _accept(client, "no-such-token", "bob")
    assert unknown.status_code == 410
    assert unknown.json()["detail"] == "invite_expired"

    for body in ({"token": "", "actor": "bob"}, {"token": 1, "actor": "bob"}, {"actor": "bob"}):
        resp = client.post("/api/teams/invites/accept", json=body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"] == "token must be a non-empty string", body

    bogus = client.post(
        "/api/teams/invites/accept", json={"token": "x", "bogus": 1, "actor": "bob"}
    )
    assert bogus.status_code == 422
    assert bogus.json()["detail"] == "unknown field: bogus"


def test_accept_rolls_back_when_audit_write_fails(
    share_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, agx_home = share_client
    team_id = _create_team(client, {"name": "回退队", "actor": "alice"})
    invite = _create_invite(client, team_id, "member")
    invites_path = agx_home / "teams" / team_id / "invites.yaml"
    before = invites_path.read_bytes()

    def failing_append_audit(*args, **kwargs):
        raise AuditWriteError("audit_write_failed")

    with monkeypatch.context() as mp:
        mp.setattr("agenticx.team.invites.append_audit", failing_append_audit)
        failed = _accept(client, invite["token"], "bob")

    assert failed.status_code == 500
    assert failed.json()["detail"] == "invite_accept_failed"
    assert client.get(f"/api/teams/{team_id}/members").json() == {"members": []}
    assert invites_path.read_bytes() == before

    retried = _accept(client, invite["token"], "bob")
    assert retried.status_code == 200
    members = retried.json()["members"]
    assert len(members) == 1
    assert members[0]["member_kind"] == "human"
    assert members[0]["user_id"] == "bob"


# ---- 开关与令牌 ----


def test_share_routes_follow_team_space_switch_and_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    for value in ("0", "false"):
        monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_off"))
        monkeypatch.setenv("AGX_TEAM_SPACE", value)
        monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
        client = TestClient(create_studio_app())
        for method, path in SHARE_ROUTES:
            assert client.request(method, path, json={}).status_code == 404, path
        assert (tmp_path / "agx_off" / "teams").exists() is False

    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "secret-token")
    client = TestClient(create_studio_app())
    for method, path in SHARE_ROUTES:
        assert client.request(method, path, json={}).status_code == 401, path

    accepted = client.post(
        "/api/teams/invites/accept",
        json={"token": "no-such-token"},
        headers={"X-AGX-Desktop-Token": "secret-token"},
    )
    assert accepted.status_code == 410
    assert accepted.json()["detail"] == "invite_expired"


# ---- 能力包导出 ----


def test_export_bundle_whitelist_and_permission(share_client) -> None:
    client, _app, agx_home = share_client
    team_id = _create_team(
        client,
        {
            "name": "能力队",
            "actor": "alice",
            "norms": "先写测试",
            "repo_bindings": [{"path": "/users/someone/LOCAL-SENTINEL", "kind": "git"}],
            "cloud_env": {"region": "cn"},
        },
    )
    agent = client.post(
        f"/api/teams/{team_id}/members",
        json={
            "member_kind": "agent",
            "avatar_id": "av-1",
            "card": {"prompt": "你是评审"},
            "actor": "alice",
        },
    )
    assert agent.status_code == 200
    human = client.post(
        f"/api/teams/{team_id}/members",
        json={"member_kind": "human", "user_id": "HUMAN-SENTINEL", "actor": "alice"},
    )
    assert human.status_code == 200
    put = client.put(
        f"/api/teams/{team_id}/assistant",
        json={
            "model": "m1",
            "capability_registry": [{"role_key": "reviewer", "role_name": "评审"}],
            "entry_bindings": [
                {"entry": "desktop", "target": team_id},
                {"entry": "feishu", "target": "CHAT-SENTINEL"},
            ],
            "actor": "alice",
        },
    )
    assert put.status_code == 200
    invite = _create_invite(client, team_id, "member")

    team_dir = agx_home / "teams" / team_id
    _touch(team_dir / "artifacts" / "index.json", '{"note": "ARTIFACT-SENTINEL"}')
    _touch(team_dir / "flow_runs" / "x.json", '{"note": "RUN-SENTINEL"}')
    _touch(agx_home / "sessions" / "s.json", '{"note": "SESSION-SENTINEL"}')
    _touch(agx_home / "brains" / "b" / "content.md", "BRAIN-SENTINEL")

    exported = client.get(f"/api/teams/{team_id}/bundle?actor=alice")

    assert exported.status_code == 200
    document = exported.json()
    assert set(document) == BUNDLE_KEYS
    assert document["format"] == "agx-team-bundle"
    assert document["format_version"] == 1
    assert set(document["team"]) == {
        "name",
        "description",
        "norms",
        "cloud_env",
        "assistant",
    }
    assert document["team"]["norms"] == "先写测试"
    assert document["team"]["cloud_env"] == {"region": "cn"}
    assert document["team"]["assistant"]["entry_bindings"] == [
        {"entry": "desktop", "target": team_id}
    ]
    assert len(document["members"]) == 1
    assert set(document["members"][0]) == MEMBER_KEYS
    assert document["members"][0]["card_history"][0]["card"]["prompt"] == "你是评审"
    assert document["flows"] == []
    assert document["redacted"] == []
    for sentinel in (
        "LOCAL-SENTINEL",
        "HUMAN-SENTINEL",
        "CHAT-SENTINEL",
        "ARTIFACT-SENTINEL",
        "RUN-SENTINEL",
        "SESSION-SENTINEL",
        "BRAIN-SENTINEL",
        invite["token"],
    ):
        assert sentinel not in exported.text, sentinel

    audit = audit_lines(agx_home, team_id)
    assert audit[-1]["event"] == "bundle_exported"
    assert audit[-1]["actor"] == "alice"
    assert audit[-1]["detail"] == {
        "team_id": team_id,
        "members": 1,
        "flows": 0,
        "redacted": 0,
    }

    forbidden = client.get(f"/api/teams/{team_id}/bundle?actor=bob")
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"
    missing = client.get("/api/teams/missing/bundle?actor=alice")
    assert missing.status_code == 404
    assert missing.json()["detail"] == "team_not_found"


def test_export_redacts_secrets_and_lists_fields(share_client) -> None:
    client, _app, agx_home = share_client
    team_id = _create_team(
        client,
        {
            "name": "脱敏队",
            "actor": "alice",
            "cloud_env": {"region": "cn", "client_secret": "S-1", "client_id": "id-1"},
        },
    )
    added = client.post(
        f"/api/teams/{team_id}/members",
        json={
            "member_kind": "agent",
            "avatar_id": "av-1",
            "card": {"prompt": "调用时使用 client_secret=S-2 ，密钥 " + "sk-" + "a" * 24},
            "actor": "alice",
        },
    )
    assert added.status_code == 200
    put = client.put(
        f"/api/teams/{team_id}/assistant",
        json={
            "model": "m1",
            "capability_registry": [
                {
                    "role_key": "reviewer",
                    "role_name": "评审",
                    "boundaries": ["不要泄露 AWS_SECRET_ACCESS_KEY=S-3"],
                }
            ],
            "actor": "alice",
        },
    )
    assert put.status_code == 200

    exported = client.get(f"/api/teams/{team_id}/bundle?actor=alice")

    assert exported.status_code == 200
    document = exported.json()
    assert document["team"]["cloud_env"] == {"region": "cn", "client_id": "id-1"}
    assert (
        document["members"][0]["card_history"][0]["card"]["prompt"]
        == "调用时使用 client_secret=[REDACTED] ，密钥 [REDACTED:api-key]"
    )
    assert document["team"]["assistant"]["capability_registry"][0]["boundaries"] == [
        "不要泄露 AWS_SECRET_ACCESS_KEY=[REDACTED]"
    ]
    # D8：按首次出现的顺序，team 先于 members，team 内部按 name/description/norms/cloud_env/assistant。
    assert document["redacted"] == [
        "team.cloud_env.client_secret",
        "team.assistant.capability_registry[0].boundaries[0]",
        "members[0].card_history[0].card.prompt",
    ]
    for sentinel in ("S-1", "S-2", "S-3"):
        assert sentinel not in exported.text, sentinel
    assert audit_lines(agx_home, team_id)[-1]["detail"]["redacted"] == 3


def test_download_bundle_sets_filename_and_audit(share_client) -> None:
    client, _app, agx_home = share_client
    team_id = _create_team(client, {"name": "下载队", "actor": "alice"})

    downloaded = client.get(f"/api/teams/{team_id}/bundle?actor=alice&download=1")

    assert downloaded.status_code == 200
    document = downloaded.json()
    date = document["exported_at"][:10].replace("-", "")
    file_name = f"agx-team-bundle-{team_id}-{date}.json"
    assert downloaded.headers["content-disposition"] == (
        f'attachment; filename="{file_name}"'
    )
    assert set(document) == BUNDLE_KEYS

    audit = audit_lines(agx_home, team_id)
    assert len(audit) == 1
    assert audit[0]["event"] == "bundle_downloaded"
    assert audit[0]["actor"] == "alice"
    assert audit[0]["detail"] == {"team_id": team_id, "file_name": file_name}

    plain = client.get(f"/api/teams/{team_id}/bundle?actor=alice")
    assert plain.status_code == 200
    assert set(plain.json()) == BUNDLE_KEYS
    assert "content-disposition" not in plain.headers
    audit = audit_lines(agx_home, team_id)
    assert len(audit) == 2
    assert audit[-1]["event"] == "bundle_exported"


# ---- 能力包导入 ----


def test_import_bundle_validation_and_name_conflict(share_client) -> None:
    client, _app, agx_home = share_client
    _create_team(client, {"name": "重名队", "actor": "alice"})
    avatars_dir = agx_home / "avatars"

    def avatar_names() -> set:
        return {p.name for p in avatars_dir.iterdir()} if avatars_dir.exists() else set()

    conflict = client.post("/api/teams/bundles", json=DOCUMENT("重名队", [], []))
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "team_name_conflict"
    assert len(client.get("/api/teams").json()["teams"]) == 1
    assert avatar_names() == set()

    imported = client.post(
        "/api/teams/bundles",
        json={**DOCUMENT("新队", [MEMBER("m1")], [FLOW("f1", "m1")]), "actor": "carol"},
    )
    assert imported.status_code == 200
    assert set(imported.json()) == {"team", "members"}
    assert imported.json()["team"]["created_by"] == "carol"
    assert imported.json()["members"][0]["role_key"] == "reviewer"
    assert len(avatar_names()) == 1

    invalid_documents = [
        ({}, "invalid team bundle: unsupported format"),
        (
            {**DOCUMENT("再导一次", [], []), "format_version": 2},
            "invalid team bundle: unsupported format_version",
        ),
        (
            {**DOCUMENT("字段队", [], []), "bogus": 1},
            "invalid team bundle: unknown field: bogus",
        ),
        (
            DOCUMENT("成员队", [{**MEMBER("m1"), "avatar_id": "x"}], []),
            "invalid team bundle: unknown field: avatar_id",
        ),
        (
            DOCUMENT("引用队", [MEMBER("m1")], [FLOW("f1", "m2")]),
            "invalid team bundle: flows[0] 引用了能力包里不存在的成员：m2",
        ),
    ]
    avatars_before = avatar_names()
    for document, detail in invalid_documents:
        resp = client.post("/api/teams/bundles", json=document)
        assert resp.status_code == 422, document
        assert resp.json()["detail"] == detail, document
        assert len(client.get("/api/teams").json()["teams"]) == 2
        assert avatar_names() == avatars_before


def test_import_via_api_rolls_back_and_returns_500(
    share_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, agx_home = share_client
    _create_team(client, {"name": "已有队", "actor": "alice"})

    original = TeamRegistry.create_member
    calls = {"n": 0}
    with monkeypatch.context() as mp:
        mp.setattr(TeamRegistry, "create_member", _flaky_create_member(original, calls))
        failed = client.post(
            "/api/teams/bundles",
            json=DOCUMENT("回滚队", [MEMBER("m1"), MEMBER("m2")], []),
        )

    assert failed.status_code == 500
    assert failed.json() == {"detail": "bundle_import_failed"}
    assert len(client.get("/api/teams").json()["teams"]) == 1
    avatars_dir = agx_home / "avatars"
    assert not avatars_dir.exists() or not any(avatars_dir.iterdir())
