#!/usr/bin/env python3
"""Unit tests for team invites: digest-only storage, expiry and idempotent accept.

Author: Damon Li
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List

import pytest
import yaml

import agenticx.team.invites as invites_module
from agenticx.team.invites import InviteExpiredError, accept_invite, create_invite
from agenticx.team.registry import TeamRegistry

INVITE_RECORD_KEYS = [
    "invite_id",
    "team_id",
    "role",
    "token_sha256",
    "created_by",
    "created_at",
    "expires_at",
    "revoked_at",
    "accepted_at",
    "accepted_by",
]


def audit_lines(teams_root: Path, team_id: str) -> List[Dict[str, Any]]:
    path = teams_root / team_id / "audit.jsonl"
    if not path.exists():
        return []
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line
    ]


def test_create_invite_stores_only_token_digest(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team("邀请队", actor="alice")
    before = datetime.now(timezone.utc)

    invite = create_invite(registry, team.id, {"role": "mentor"}, actor="alice")

    after = datetime.now(timezone.utc)
    assert set(invite) == {"invite_id", "token", "url", "role", "expires_at"}
    token = invite["token"]
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", token)
    assert invite["url"] == f"agx-team://invite?token={token}"
    assert invite["role"] == "mentor"
    expires = datetime.fromisoformat(invite["expires_at"])
    assert abs((expires - (before + timedelta(days=7))).total_seconds()) <= 5
    assert abs((expires - (after + timedelta(days=7))).total_seconds()) <= 5

    team_dir = tmp_path / "teams" / team.id
    invites_text = (team_dir / "invites.yaml").read_text(encoding="utf-8")
    records = yaml.safe_load(invites_text)
    assert isinstance(records, list)
    assert len(records) == 1
    assert list(records[0]) == INVITE_RECORD_KEYS
    record = records[0]
    assert record["invite_id"] == invite["invite_id"]
    assert record["team_id"] == team.id
    assert record["role"] == "mentor"
    assert record["token_sha256"] == hashlib.sha256(
        token.encode("utf-8")
    ).hexdigest()
    assert record["created_by"] == "alice"
    assert record["expires_at"] == invite["expires_at"]
    assert record["revoked_at"] is None
    assert record["accepted_at"] is None
    assert record["accepted_by"] is None
    assert token not in invites_text

    audit = audit_lines(tmp_path / "teams", team.id)
    assert len(audit) == 1
    assert list(audit[0]) == ["event", "actor", "at", "detail"]
    assert audit[0]["event"] == "invite_created"
    assert audit[0]["actor"] == "alice"
    assert audit[0]["detail"] == {
        "invite_id": invite["invite_id"],
        "role": "mentor",
        "expires_at": invite["expires_at"],
    }
    audit_text = (team_dir / "audit.jsonl").read_text(encoding="utf-8")
    assert token not in audit_text
    assert record["token_sha256"] not in audit_text


def test_invite_token_comes_from_secrets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team("随机队", actor="alice")
    first = create_invite(registry, team.id, {"role": "member"}, actor="alice")
    second = create_invite(registry, team.id, {"role": "member"}, actor="alice")
    assert first["token"] != second["token"]
    assert first["invite_id"] != second["invite_id"]

    requested: List[int] = []
    real_token_urlsafe = invites_module.secrets.token_urlsafe

    def spy(nbytes: int) -> str:
        requested.append(nbytes)
        return real_token_urlsafe(nbytes)

    monkeypatch.setattr(invites_module.secrets, "token_urlsafe", spy)
    third = create_invite(registry, team.id, {"role": "member"}, actor="alice")
    assert requested == [32]
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", third["token"])


def test_accept_rejects_expired_invite(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team("过期队", actor="alice")
    token = create_invite(registry, team.id, {"role": "member"}, actor="alice")[
        "token"
    ]
    invites_path = tmp_path / "teams" / team.id / "invites.yaml"
    records = yaml.safe_load(invites_path.read_text(encoding="utf-8"))
    records[0]["expires_at"] = "2000-01-01T00:00:00+00:00"
    invites_path.write_text(
        yaml.safe_dump(records, sort_keys=False, allow_unicode=True),
        encoding="utf-8",
    )
    frozen = invites_path.read_bytes()

    with pytest.raises(InviteExpiredError) as excinfo:
        accept_invite(registry, {"token": token}, actor="bob")

    assert excinfo.value.code == "invite_expired"
    assert registry.list_members(team.id) == []
    assert invites_path.read_bytes() == frozen


def test_accept_is_idempotent_for_existing_member(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team("幂等队", actor="alice")
    registry.create_member(team.id, member_kind="human", user_id="bob", actor="alice")
    token = create_invite(registry, team.id, {"role": "member"}, actor="alice")[
        "token"
    ]
    team_dir = tmp_path / "teams" / team.id
    snapshots = {
        name: (team_dir / name).read_bytes()
        for name in ("invites.yaml", "members.yaml", "audit.jsonl")
    }

    result = accept_invite(registry, {"token": token}, actor="bob")

    assert set(result) == {"team", "members"}
    assert len(result["members"]) == 1
    assert result["members"][0]["user_id"] == "bob"
    assert result["team"] == team.to_dict()
    for name, payload in snapshots.items():
        assert (team_dir / name).read_bytes() == payload, name
