#!/usr/bin/env python3
"""Team member card -> AvatarConfig sync.

Maps a team member's card (prompt/tools/skills/brains) onto the bound
avatar's AvatarConfig fields and writes it back on card publish/rollback.

Author: Damon Li
"""

from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from agenticx.studio.path_guard import safe_join_under
from agenticx.team.registry import (
    DEFAULT_ACTOR,
    MEMBERS_CONFIG_FILE,
    TeamMember,
    TeamRegistry,
    TeamRegistryError,
)

AVATAR_SYNC_ENV = "AGX_TEAM_AVATAR_SYNC"
_OFF_VALUES = {"0", "false"}
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_logger = logging.getLogger(__name__)


class AvatarSyncError(TeamRegistryError):
    code = "avatar_sync_failed"


def _env_enabled(name: str) -> bool:
    raw = os.environ.get(name, "")
    return raw.strip().lower() not in _OFF_VALUES


def avatar_sync_enabled() -> bool:
    return _env_enabled("AGX_TEAM_SPACE") and _env_enabled(AVATAR_SYNC_ENV)


def _clean_name_list(value: Any) -> List[str]:
    if not isinstance(value, list):
        return []
    out: List[str] = []
    seen: set[str] = set()
    for item in value:
        if not isinstance(item, str):
            continue
        name = item.strip()
        if not name or name in seen:
            continue
        seen.add(name)
        out.append(name)
    return out


def build_avatar_patch(card: Any) -> Dict[str, Any]:
    card_data = card if isinstance(card, dict) else {}
    prompt = card_data.get("prompt", "")
    if not isinstance(prompt, str):
        prompt = ""
    tools = _clean_name_list(card_data.get("tools", []))
    skills = _clean_name_list(card_data.get("skills", []))
    brains = _clean_name_list(card_data.get("brains", []))
    return {
        "system_prompt": prompt,
        "tools_enabled": {name: True for name in tools},
        "skills_enabled": None,
        "resident_skills": skills or None,
        "brains_enabled": "*" if "*" in brains else (brains or None),
    }


def _log_avatar_not_found(member: TeamMember, avatar_id: str) -> None:
    _logger.warning(
        "team_avatar_sync avatar_not_found team_id=%s member_id=%s avatar_id=%s card_version=%s",
        member.team_id,
        member.member_id,
        avatar_id,
        member.card_version,
    )


def sync_member_card_to_avatar(
    member: TeamMember, *, avatar_registry: Any = None
) -> Dict[str, Any]:
    avatar_id = str(member.avatar_id or "").strip()
    base: Dict[str, Any] = {
        "avatar_id": avatar_id,
        "card_version": int(member.card_version),
    }
    if member.member_kind != "agent":
        return {**base, "avatar_id": "", "status": "skipped"}
    if not _SAFE_ID_RE.fullmatch(avatar_id):
        if avatar_id:
            _log_avatar_not_found(member, avatar_id)
            return {**base, "status": "avatar_not_found"}
        return {**base, "status": "skipped"}
    if not avatar_sync_enabled():
        return {**base, "status": "disabled"}

    from agenticx.avatar.registry import AvatarRegistry

    registry = avatar_registry or AvatarRegistry()
    patch = build_avatar_patch(member.card)
    try:
        updated = registry.update_avatar(avatar_id, patch)
    except Exception as exc:
        raise AvatarSyncError("avatar_sync_failed") from exc
    if updated is None:
        _log_avatar_not_found(member, avatar_id)
        return {**base, "status": "avatar_not_found"}
    return {**base, "status": "applied"}


def _snapshot_members_file(
    registry: TeamRegistry, team_id: str
) -> Tuple[Optional[Path], Optional[str]]:
    if not isinstance(team_id, str) or not _SAFE_ID_RE.fullmatch(team_id):
        return None, None
    try:
        path = safe_join_under(registry.root, team_id, MEMBERS_CONFIG_FILE)
    except ValueError:
        return None, None
    if not path.exists():
        return path, None
    try:
        return path, path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None, None


def _sync_with_compensation(
    registry: TeamRegistry,
    members_path: Optional[Path],
    snapshot: Optional[str],
    member: TeamMember,
    avatar_registry: Any,
) -> Dict[str, Any]:
    try:
        return sync_member_card_to_avatar(member, avatar_registry=avatar_registry)
    except Exception as exc:
        if members_path is not None and snapshot is not None:
            try:
                members_path.write_text(snapshot, encoding="utf-8")
            except OSError:
                _logger.exception(
                    "team_avatar_sync restore_failed team_id=%s member_id=%s",
                    member.team_id,
                    member.member_id,
                )
        _logger.error(
            "team_avatar_sync failed team_id=%s member_id=%s avatar_id=%s card_version=%s",
            member.team_id,
            member.member_id,
            str(member.avatar_id or "").strip(),
            int(member.card_version),
            exc_info=True,
        )
        raise AvatarSyncError("avatar_sync_failed") from exc


def publish_member_card(
    registry: TeamRegistry,
    team_id: str,
    member_id: str,
    patch: Any,
    *,
    actor: str = DEFAULT_ACTOR,
    avatar_registry: Any = None,
    sync_to_avatar: bool = False,
) -> Tuple[TeamMember, Optional[Dict[str, Any]]]:
    if not isinstance(patch, dict) or "card" not in patch:
        return registry.update_member(team_id, member_id, patch, actor=actor), None
    if not sync_to_avatar:
        member = registry.update_member(team_id, member_id, patch, actor=actor)
        return member, {
            "avatar_id": member.avatar_id,
            "card_version": int(member.card_version),
            "status": "project_only",
        }
    path, snapshot = _snapshot_members_file(registry, team_id)
    member = registry.update_member(team_id, member_id, patch, actor=actor)
    sync_result = _sync_with_compensation(
        registry, path, snapshot, member, avatar_registry
    )
    return member, sync_result


def rollback_member_card(
    registry: TeamRegistry,
    team_id: str,
    member_id: str,
    version: int,
    *,
    actor: str = DEFAULT_ACTOR,
    avatar_registry: Any = None,
    unknown_fields: Optional[List[str]] = None,
    sync_to_avatar: bool = False,
) -> Tuple[TeamMember, Dict[str, Any]]:
    if not sync_to_avatar:
        member = registry.rollback_card(
            team_id,
            member_id,
            version,
            actor=actor,
            unknown_fields=unknown_fields,
        )
        return member, {
            "avatar_id": member.avatar_id,
            "card_version": int(member.card_version),
            "status": "project_only",
        }
    path, snapshot = _snapshot_members_file(registry, team_id)
    member = registry.rollback_card(
        team_id,
        member_id,
        version,
        actor=actor,
        unknown_fields=unknown_fields,
    )
    sync_result = _sync_with_compensation(
        registry, path, snapshot, member, avatar_registry
    )
    return member, sync_result
