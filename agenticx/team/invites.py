#!/usr/bin/env python3
"""Team invite links: create, list, revoke and accept.

An invite is stored in ``invites.yaml`` inside the team directory and only holds
the sha256 digest of its token, so the link cannot be recovered from disk.

Author: Damon Li
"""

from __future__ import annotations

import hashlib
import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import yaml

from agenticx.studio.path_guard import safe_join_under
from agenticx.team.audit import append_audit
from agenticx.team.registry import (
    DEFAULT_ACTOR,
    _SAFE_ID_RE,
    _atomic_write_text,
    _normalize_actor,
    _now_iso,
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamRegistryError,
    TeamValidationError,
)

INVITES_CONFIG_FILE = "invites.yaml"
INVITE_ROLES = ("member", "mentor", "admin")
INVITE_ROLE_NAMES = {"member": "成员", "mentor": "导师", "admin": "管理员"}
INVITE_URL_BASE = "agx-team://invite"
INVITE_DEFAULT_TTL_DAYS = 7
_TOKEN_MAX_LEN = 512
_HIDDEN_INVITE_KEYS = ("token_sha256", "team_id")
_logger = logging.getLogger(__name__)


class InviteNotFoundError(TeamRegistryError):
    code = "invite_not_found"


class InviteExpiredError(TeamRegistryError):
    code = "invite_expired"


class InviteAcceptError(TeamRegistryError):
    code = "invite_accept_failed"


def invite_url(token: str) -> str:
    return f"{INVITE_URL_BASE}?token={token}"


def _invites_path(registry: TeamRegistry, team_id: str) -> Path:
    if registry._team_dir(team_id) is None:
        raise TeamNotFoundError("team not found")
    return safe_join_under(registry.root, team_id, INVITES_CONFIG_FILE)


def _read_invites(registry: TeamRegistry, team_id: str) -> List[Dict[str, Any]]:
    path = _invites_path(registry, team_id)
    if not path.exists():
        return []
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise TeamRegistryError("team_storage_corrupt") from exc
    if not isinstance(raw, list) or any(not isinstance(item, dict) for item in raw):
        raise TeamRegistryError("team_storage_corrupt")
    return raw


def _write_invites(
    registry: TeamRegistry, team_id: str, invites: List[Dict[str, Any]]
) -> None:
    path = _invites_path(registry, team_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write_text(
        path, yaml.safe_dump(invites, sort_keys=False, allow_unicode=True)
    )


def _parse_ts(value: str) -> datetime:
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _has_timezone(value: str) -> bool:
    # ``_parse_ts`` treats a naive timestamp as UTC, so callers that must reject
    # such input check the raw text here.
    text = value.strip()
    return text.endswith("Z") or datetime.fromisoformat(text).tzinfo is not None


def create_invite(
    registry: TeamRegistry,
    team_id: str,
    payload: Dict[str, Any],
    *,
    actor: str = DEFAULT_ACTOR,
) -> Dict[str, Any]:
    team = registry._require_team(team_id)
    actor = _normalize_actor(actor)
    if actor != team.created_by:
        raise TeamPermissionDeniedError("mentor_permission_denied")
    unknown = sorted(set(payload) - {"role", "expires_at", "actor"}, key=str)
    if unknown:
        raise TeamValidationError(f"unknown field: {unknown[0]}")

    role = payload.get("role")
    if not isinstance(role, str) or role.strip() not in INVITE_ROLES:
        raise TeamValidationError("role must be one of: member, mentor, admin")
    role = role.strip()

    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(days=INVITE_DEFAULT_TTL_DAYS)
    raw_expires_at = payload.get("expires_at")
    if raw_expires_at is not None:
        if not isinstance(raw_expires_at, str):
            raise TeamValidationError("expires_at must be an ISO 8601 timestamp")
        try:
            expires_at = _parse_ts(raw_expires_at)
        except ValueError as exc:
            raise TeamValidationError(
                "expires_at must be an ISO 8601 timestamp"
            ) from exc
        if not _has_timezone(raw_expires_at):
            raise TeamValidationError("expires_at must include a timezone")
    if expires_at <= now:
        raise TeamValidationError("expires_at must be later than now")

    invite_id = uuid.uuid4().hex[:12]
    token = secrets.token_urlsafe(32)
    record = {
        "invite_id": invite_id,
        "team_id": team_id,
        "role": role,
        "token_sha256": hashlib.sha256(token.encode("utf-8")).hexdigest(),
        "created_by": actor,
        "created_at": _now_iso(),
        "expires_at": expires_at.isoformat(),
        "revoked_at": None,
        "accepted_at": None,
        "accepted_by": None,
    }
    invites = _read_invites(registry, team_id)
    invites.append(record)
    _write_invites(registry, team_id, invites)
    append_audit(
        registry,
        team_id,
        event="invite_created",
        actor=actor,
        detail={
            "invite_id": invite_id,
            "role": role,
            "expires_at": record["expires_at"],
        },
    )
    return {
        "invite_id": invite_id,
        "token": token,
        "url": invite_url(token),
        "role": role,
        "expires_at": record["expires_at"],
    }


def list_invites(registry: TeamRegistry, team_id: str) -> List[Dict[str, Any]]:
    registry._require_team(team_id)
    return [
        {
            key: value
            for key, value in record.items()
            if key not in _HIDDEN_INVITE_KEYS
        }
        for record in _read_invites(registry, team_id)
    ]


def revoke_invite(
    registry: TeamRegistry,
    team_id: str,
    invite_id: str,
    *,
    actor: str = DEFAULT_ACTOR,
) -> None:
    team = registry._require_team(team_id)
    actor = _normalize_actor(actor)
    if actor != team.created_by:
        raise TeamPermissionDeniedError("mentor_permission_denied")
    invites = _read_invites(registry, team_id)
    target = next(
        (record for record in invites if record.get("invite_id") == invite_id), None
    )
    if target is None or target.get("revoked_at") is not None:
        raise InviteNotFoundError("invite_not_found")
    target["revoked_at"] = _now_iso()
    _write_invites(registry, team_id, invites)
    append_audit(
        registry,
        team_id,
        event="invite_revoked",
        actor=actor,
        detail={"invite_id": invite_id},
    )


def _find_invite_by_digest(
    registry: TeamRegistry, digest: str
) -> Optional[Tuple[str, List[Dict[str, Any]], Dict[str, Any]]]:
    if not registry.root.exists():
        return None
    for child in sorted(registry.root.iterdir()):
        if not child.is_dir() or not _SAFE_ID_RE.fullmatch(child.name):
            continue
        invites = _read_invites(registry, child.name)
        for record in invites:
            if record.get("token_sha256") == digest:
                if registry.get_team(child.name) is None:
                    return None
                return child.name, invites, record
    return None


def _is_usable(record: Dict[str, Any]) -> bool:
    if record.get("revoked_at") is not None or record.get("accepted_at") is not None:
        return False
    expires_at = record.get("expires_at")
    if not isinstance(expires_at, str):
        return False
    try:
        return _parse_ts(expires_at) > datetime.now(timezone.utc)
    except ValueError:
        return False


def accept_invite(
    registry: TeamRegistry,
    payload: Dict[str, Any],
    *,
    actor: str = DEFAULT_ACTOR,
) -> Dict[str, Any]:
    actor = _normalize_actor(actor)
    unknown = sorted(set(payload) - {"token", "actor"}, key=str)
    if unknown:
        raise TeamValidationError(f"unknown field: {unknown[0]}")
    raw_token = payload.get("token")
    if not isinstance(raw_token, str):
        raise TeamValidationError("token must be a non-empty string")
    token = raw_token.strip()
    if not token or len(token) > _TOKEN_MAX_LEN:
        raise TeamValidationError("token must be a non-empty string")

    digest = hashlib.sha256(token.encode("utf-8")).hexdigest()
    found = _find_invite_by_digest(registry, digest)
    if found is None:
        raise InviteExpiredError("invite_expired")
    team_id, invites, record = found
    if not _is_usable(record):
        raise InviteExpiredError("invite_expired")
    role = record.get("role")
    team = registry.get_team(team_id)
    if team is None or role not in INVITE_ROLES:
        raise InviteExpiredError("invite_expired")

    members = registry.list_members(team_id)
    if any(
        member.member_kind == "human" and member.user_id == actor
        for member in members
    ):
        return {"team": team.to_dict(), "members": [m.to_dict() for m in members]}

    # Consume the link first: the worst outcome of a failed rollback is a dead
    # link, never a joined member with a link that still works.
    path = _invites_path(registry, team_id)
    original_text: Optional[str] = None
    member_id: Optional[str] = None
    try:
        original_text = path.read_text(encoding="utf-8")
        record["accepted_at"] = _now_iso()
        record["accepted_by"] = actor
        _write_invites(registry, team_id, invites)
        member = registry.create_member(
            team_id,
            member_kind="human",
            user_id=actor,
            role_key=role,
            role_name=INVITE_ROLE_NAMES[role],
            actor=team.created_by,
        )
        member_id = member.member_id
        append_audit(
            registry,
            team_id,
            event="invite_accepted",
            actor=actor,
            detail={
                "invite_id": record.get("invite_id"),
                "role": role,
                "member_id": member_id,
            },
        )
    except Exception as exc:
        if member_id is not None:
            try:
                registry.delete_member(team_id, member_id, actor=team.created_by)
            except Exception:
                _logger.exception(
                    "team_invite rollback_failed team_id=%s id=%s",
                    team_id,
                    f"member:{member_id}",
                )
        if original_text is not None:
            try:
                _atomic_write_text(path, original_text)
            except Exception:
                _logger.exception(
                    "team_invite rollback_failed team_id=%s id=%s",
                    team_id,
                    INVITES_CONFIG_FILE,
                )
        raise InviteAcceptError("invite_accept_failed") from exc
    return {
        "team": team.to_dict(),
        "members": [m.to_dict() for m in registry.list_members(team_id)],
    }
