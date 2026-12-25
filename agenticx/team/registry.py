#!/usr/bin/env python3
"""Local team registry with YAML-backed persistence.

Each team is stored under ``~/.agenticx/teams/<team_id>/`` with ``team.yaml``
and ``members.yaml``.

Author: Damon Li
"""

from __future__ import annotations

import copy
import os
import re
import shutil
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

import yaml

from agenticx.studio.path_guard import safe_join_under
from agenticx.utils.agx_home import agx_home, lazy_home_path

TEAM_CONFIG_FILE = "team.yaml"
MEMBERS_CONFIG_FILE = "members.yaml"
DEFAULT_ACTOR = "local-owner"
DEFAULT_ASSISTANT_NAME = "团队助理"
MAX_AVATAR_URL_CHARS = 512 * 1024
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_CARD_FIELD_ORDER = ("prompt", "tools", "skills", "brains")


def _teams_root() -> Path:
    """``~/.agenticx/teams``，按调用时的 HOME / AGX_HOME 解析。"""
    return lazy_home_path(__name__, "TEAMS_ROOT", "teams")


def __getattr__(name: str):
    # PEP 562：给外部读取用；模块内部一律调 _teams_root()。
    if name == "TEAMS_ROOT":
        return agx_home().joinpath("teams")
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_actor(actor: Any) -> str:
    if actor is None:
        return DEFAULT_ACTOR
    text = str(actor).strip()
    return text or DEFAULT_ACTOR


def default_card() -> Dict[str, Any]:
    return {"prompt": "", "tools": [], "skills": [], "brains": []}


def normalize_card(value: Any) -> Dict[str, Any]:
    """Validate a card mapping and return a fresh, ordered copy."""
    if not isinstance(value, dict):
        raise ValueError("card must be a mapping")
    unknown = set(value) - set(_CARD_FIELD_ORDER)
    if unknown:
        raise ValueError(f"unknown field: {sorted(unknown)[0]}")
    prompt = value.get("prompt", "")
    if not isinstance(prompt, str):
        raise ValueError("card.prompt must be a string")
    normalized: Dict[str, Any] = {"prompt": prompt}
    for key in ("tools", "skills", "brains"):
        raw = value.get(key, [])
        if not isinstance(raw, list):
            raise ValueError(f"card.{key} must be a list")
        if any(not isinstance(item, str) for item in raw):
            raise ValueError(f"card.{key} must be a list of strings")
        normalized[key] = list(raw)
    return normalized


@dataclass
class Team:
    """Persistent team definition."""

    id: str
    scope: str
    name: str
    description: str = ""
    norms: str = ""
    repo_bindings: List[Dict[str, str]] = field(default_factory=list)
    cloud_env: Dict[str, Any] = field(default_factory=dict)
    created_by: str = DEFAULT_ACTOR
    created_at: str = ""
    updated_at: str = ""
    assistant: Dict[str, Any] = field(default_factory=dict)
    group_id: str = ""
    avatar_url: str = ""

    def to_dict(self) -> Dict[str, Any]:
        data = asdict(self)
        if not self.group_id:
            data.pop("group_id", None)
        if not self.avatar_url:
            data.pop("avatar_url", None)
        return data

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> Team:
        known = set(cls.__dataclass_fields__.keys())
        filtered = {k: v for k, v in data.items() if k in known}
        return cls(**filtered)


@dataclass
class TeamMember:
    """Persistent team member with versioned role card."""

    team_id: str
    member_id: str
    member_kind: str
    avatar_id: str = ""
    user_id: str = ""
    role_key: str = ""
    role_name: str = ""
    mentor_user_id: str = ""
    co_mentors: List[str] = field(default_factory=list)
    card_version: int = 1
    card: Dict[str, Any] = field(default_factory=default_card)
    card_history: List[Dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> TeamMember:
        known = set(cls.__dataclass_fields__.keys())
        filtered = {k: v for k, v in data.items() if k in known}
        return cls(**filtered)


class TeamRegistryError(Exception):
    code = "team_error"


class TeamNotFoundError(TeamRegistryError):
    code = "team_not_found"


class TeamMemberNotFoundError(TeamRegistryError):
    code = "team_member_not_found"


class CardVersionNotFoundError(TeamRegistryError):
    code = "card_version_not_found"


class TeamNameConflictError(TeamRegistryError):
    code = "team_name_conflict"


class TeamPermissionDeniedError(TeamRegistryError):
    code = "mentor_permission_denied"


class TeamValidationError(TeamRegistryError):
    code = "invalid_team_payload"


def _clean_name(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        raise TeamValidationError("name must be a non-empty string")
    return value.strip()


def _clean_text(value: Any, field_name: str) -> str:
    if not isinstance(value, str):
        raise TeamValidationError(f"{field_name} must be a string")
    return value


def _clean_avatar_url(value: Any) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise TeamValidationError("avatar_url must be a string")
    text = value.strip()
    if len(text) > MAX_AVATAR_URL_CHARS:
        raise TeamValidationError("avatar_url exceeds maximum size")
    return text


def _clean_assistant_name(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        raise TeamValidationError("assistant.name must be a non-empty string")
    text = value.strip()
    if len(text) > 32:
        raise TeamValidationError("assistant.name exceeds maximum length")
    return text


def _clean_assistant_session_id(value: Any) -> str:
    if not isinstance(value, str):
        raise TeamValidationError("assistant.session_id must be a string")
    return value.strip()


def _clean_scope(value: Any) -> str:
    if not isinstance(value, str) or value not in {"local", "tenant"}:
        raise TeamValidationError("scope must be local or tenant")
    return value


def _clean_repo_bindings(value: Any) -> List[Dict[str, str]]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise TeamValidationError("repo_bindings must be a list")
    out: List[Dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict) or set(item.keys()) != {"path", "kind"}:
            raise TeamValidationError("repo_bindings items must have exactly path and kind")
        path = item.get("path")
        kind = item.get("kind")
        if not isinstance(path, str) or not path.strip():
            raise TeamValidationError("repo_bindings path must be a non-empty string")
        if not isinstance(kind, str) or not kind.strip():
            raise TeamValidationError("repo_bindings kind must be a non-empty string")
        out.append({"path": path.strip(), "kind": kind.strip()})
    return out


def _clean_cloud_env(value: Any) -> Dict[str, Any]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise TeamValidationError("cloud_env must be a mapping")
    try:
        yaml.safe_dump(value, allow_unicode=True)
    except Exception as exc:
        raise TeamValidationError("cloud_env must be YAML serializable") from exc
    return copy.deepcopy(value)


def _clean_co_mentors(value: Any) -> List[str]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise TeamValidationError("co_mentors must be a list of strings")
    out: List[str] = []
    seen: set[str] = set()
    for item in value:
        if not isinstance(item, str):
            raise TeamValidationError("co_mentors must be a list of strings")
        mentor = item.strip()
        if not mentor or mentor in seen:
            continue
        seen.add(mentor)
        out.append(mentor)
    return out


_ROLE_LIST_FIELDS = ("skills", "tools", "deliverables", "boundaries")
_ROLE_KEY_ORDER = ("role_key", "role_name", "skills", "tools", "deliverables", "boundaries")
_ENTRY_KEY_RE = re.compile(r"^[a-z][a-z0-9_]*$")


def _clean_string_list(value: Any, label: str) -> List[str]:
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise TeamValidationError(f"{label} must be a list of strings")
    return list(value)


def _clean_capability_role(
    value: Any, label: str, *, allow_avatar_id: bool = False
) -> Dict[str, Any]:
    if not isinstance(value, dict):
        raise TeamValidationError(f"{label} must be a mapping")
    allowed = set(_ROLE_KEY_ORDER) | ({"avatar_id"} if allow_avatar_id else set())
    unknown = set(value) - allowed
    if unknown:
        raise TeamValidationError(f"{label} unknown field: {sorted(unknown, key=str)[0]}")
    out: Dict[str, Any] = {}
    for key in ("role_key", "role_name"):
        raw = value.get(key)
        if not isinstance(raw, str) or not raw.strip():
            raise TeamValidationError(f"{label}.{key} must be a non-empty string")
        out[key] = raw.strip()
    for key in _ROLE_LIST_FIELDS:
        out[key] = _clean_string_list(value.get(key), f"{label}.{key}")
    if allow_avatar_id:
        if "avatar_id" not in value:
            out["avatar_id"] = ""
        elif not isinstance(value["avatar_id"], str):
            raise TeamValidationError(f"{label}.avatar_id must be a string")
        else:
            out["avatar_id"] = value["avatar_id"].strip()
    return out


def _clean_capability_registry(value: Any) -> List[Dict[str, Any]]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise TeamValidationError("capability_registry must be a list")
    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for index, item in enumerate(value):
        role = _clean_capability_role(item, f"capability_registry[{index}]")
        if role["role_key"] in seen:
            raise TeamValidationError(f"duplicate role_key: {role['role_key']}")
        seen.add(role["role_key"])
        out.append(role)
    return out


def _clean_entry_bindings(value: Any) -> List[Dict[str, str]]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise TeamValidationError("entry_bindings must be a list")
    out: List[Dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for index, item in enumerate(value):
        if not isinstance(item, dict) or set(item.keys()) != {"entry", "target"}:
            raise TeamValidationError(
                f"entry_bindings[{index}] must have exactly entry and target"
            )
        entry = item.get("entry")
        target = item.get("target")
        if not isinstance(entry, str) or not _ENTRY_KEY_RE.fullmatch(entry.strip()):
            raise TeamValidationError(
                f"entry_bindings[{index}].entry must match ^[a-z][a-z0-9_]*$"
            )
        if not isinstance(target, str) or not target.strip():
            raise TeamValidationError(
                f"entry_bindings[{index}].target must be a non-empty string"
            )
        binding = {"entry": entry.strip(), "target": target.strip()}
        key = (binding["entry"], binding["target"])
        if key in seen:
            raise TeamValidationError(
                f"duplicate entry binding: {binding['entry']}:{binding['target']}"
            )
        seen.add(key)
        out.append(binding)
    return out


def _clean_assistant(payload: Any) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        raise TeamValidationError("assistant must be a mapping")
    keys = set(payload.keys())
    if keys and keys <= {"name", "session_id"}:
        cleaned_meta: Dict[str, Any] = {}
        if "name" in payload:
            cleaned_meta["name"] = _clean_assistant_name(payload.get("name"))
        if "session_id" in payload:
            cleaned_meta["session_id"] = _clean_assistant_session_id(payload.get("session_id"))
        return cleaned_meta
    model = payload.get("model")
    if not isinstance(model, str) or not model.strip():
        raise TeamValidationError("model must be a non-empty string")
    cleaned: Dict[str, Any] = {
        "model": model.strip(),
        "capability_registry": _clean_capability_registry(payload.get("capability_registry")),
        "entry_bindings": _clean_entry_bindings(payload.get("entry_bindings")),
    }
    if "name" in payload:
        cleaned["name"] = _clean_assistant_name(payload.get("name"))
    if "session_id" in payload:
        cleaned["session_id"] = _clean_assistant_session_id(payload.get("session_id"))
    return cleaned


def _atomic_write_text(path: Path, text: str) -> None:
    tmp_path = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp_path.write_text(text, encoding="utf-8")
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


class TeamRegistry:
    """CRUD operations for teams and team members with YAML persistence."""

    def __init__(self, root: Path | None = None) -> None:
        self.root = Path(root) if root else _teams_root()
        self.root.mkdir(parents=True, exist_ok=True)

    # ---- internal file helpers ----

    def _team_dir(self, team_id: str) -> Path | None:
        if not isinstance(team_id, str) or not _SAFE_ID_RE.fullmatch(team_id):
            return None
        try:
            # normpath + prefix check, not the regex alone: CodeQL only treats
            # that barrier as proof the id cannot escape the teams root.
            return safe_join_under(self.root, team_id)
        except ValueError:
            return None

    def _team_file(self, team_id: str, filename: str) -> Path | None:
        if self._team_dir(team_id) is None:
            return None
        try:
            return safe_join_under(self.root, team_id, filename)
        except ValueError:
            return None

    def _team_config_path(self, team_id: str) -> Path:
        path = self._team_file(team_id, TEAM_CONFIG_FILE)
        if path is None:
            raise TeamNotFoundError("team not found")
        return path

    def _members_config_path(self, team_id: str) -> Path:
        path = self._team_file(team_id, MEMBERS_CONFIG_FILE)
        if path is None:
            raise TeamNotFoundError("team not found")
        return path

    def _read_team(self, team_id: str) -> Team | None:
        path = self._team_file(team_id, TEAM_CONFIG_FILE)
        if path is None or not path.exists():
            return None
        try:
            raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
            if not isinstance(raw, dict):
                return None
            raw.setdefault("id", team_id)
            return Team.from_dict(raw)
        except Exception:
            return None

    def _write_team(self, team: Team) -> None:
        path = self._team_file(team.id, TEAM_CONFIG_FILE)
        if path is None:
            raise TeamValidationError("invalid team id")
        path.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write_text(
            path,
            yaml.safe_dump(team.to_dict(), sort_keys=False, allow_unicode=True),
        )

    def _read_members(self, team_id: str) -> List[TeamMember]:
        path = self._team_file(team_id, MEMBERS_CONFIG_FILE)
        if path is None or not path.exists():
            return []
        try:
            raw = yaml.safe_load(path.read_text(encoding="utf-8"))
        except Exception as exc:
            raise TeamRegistryError("team_storage_corrupt") from exc
        if not isinstance(raw, list):
            raise TeamRegistryError("team_storage_corrupt")
        members: List[TeamMember] = []
        for item in raw:
            if not isinstance(item, dict):
                raise TeamRegistryError("team_storage_corrupt")
            item = dict(item)
            item.setdefault("team_id", team_id)
            try:
                members.append(TeamMember.from_dict(item))
            except (TypeError, ValueError) as exc:
                raise TeamRegistryError("team_storage_corrupt") from exc
        return members

    def _write_members(self, team_id: str, members: List[TeamMember]) -> None:
        path = self._team_file(team_id, MEMBERS_CONFIG_FILE)
        if path is None:
            raise TeamNotFoundError("team not found")
        path.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write_text(
            path,
            yaml.safe_dump(
                [m.to_dict() for m in members], sort_keys=False, allow_unicode=True
            ),
        )

    def _require_team(self, team_id: str) -> Team:
        team = self._read_team(team_id)
        if team is None:
            raise TeamNotFoundError("team not found")
        return team

    def _find_member(self, members: List[TeamMember], member_id: str) -> tuple[int, TeamMember]:
        for index, member in enumerate(members):
            if member.member_id == member_id:
                return index, member
        raise TeamMemberNotFoundError("team member not found")

    # ---- team CRUD ----

    def create_team(
        self,
        name: Any,
        *,
        actor: str = DEFAULT_ACTOR,
        scope: str = "local",
        description: Any = "",
        norms: Any = "",
        repo_bindings: Any = None,
        cloud_env: Any = None,
        group_id: Any = "",
        avatar_url: Any = "",
        **unknown: Any,
    ) -> Team:
        if unknown:
            raise TeamValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")
        actor = _normalize_actor(actor)
        clean_name = _clean_name(name)
        clean_scope = _clean_scope(scope)
        clean_description = _clean_text(description, "description")
        clean_norms = _clean_text(norms, "norms")
        clean_repo_bindings = _clean_repo_bindings(repo_bindings)
        clean_cloud_env = _clean_cloud_env(cloud_env)
        clean_group_id = _clean_text(group_id, "group_id").strip()
        clean_avatar_url = _clean_avatar_url(avatar_url)
        for existing in self.list_teams():
            if existing.name == clean_name:
                raise TeamNameConflictError("team_name_conflict")
        now = _now_iso()
        team = Team(
            id=uuid.uuid4().hex[:12],
            scope=clean_scope,
            name=clean_name,
            description=clean_description,
            norms=clean_norms,
            repo_bindings=clean_repo_bindings,
            cloud_env=clean_cloud_env,
            created_by=actor,
            created_at=now,
            updated_at=now,
            assistant={"name": DEFAULT_ASSISTANT_NAME},
            group_id=clean_group_id,
            avatar_url=clean_avatar_url,
        )
        self._write_team(team)
        self._write_members(team.id, [])
        return team

    def list_teams(self) -> List[Team]:
        teams: List[Team] = []
        if not self.root.exists():
            return teams
        for child in sorted(self.root.iterdir()):
            if not child.is_dir():
                continue
            team = self._read_team(child.name)
            if team is not None:
                teams.append(team)
        teams.sort(key=lambda t: (t.created_at or "", t.id))
        return teams

    def get_team(self, team_id: str) -> Team | None:
        return self._read_team(team_id)

    def update_team(
        self, team_id: str, patch: Dict[str, Any], *, actor: str = DEFAULT_ACTOR
    ) -> Team:
        actor = _normalize_actor(actor)
        team = self._require_team(team_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        if not isinstance(patch, dict):
            raise TeamValidationError("patch must be a mapping")
        allowed = {
            "name",
            "description",
            "norms",
            "repo_bindings",
            "cloud_env",
            "group_id",
            "avatar_url",
        }
        unknown = set(patch) - allowed
        if unknown:
            raise TeamValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")
        if not patch:
            raise TeamValidationError("no fields to update")

        updates: Dict[str, Any] = {}
        if "name" in patch:
            updates["name"] = _clean_name(patch["name"])
        if "description" in patch:
            updates["description"] = _clean_text(patch["description"], "description")
        if "norms" in patch:
            updates["norms"] = _clean_text(patch["norms"], "norms")
        if "repo_bindings" in patch:
            updates["repo_bindings"] = _clean_repo_bindings(patch["repo_bindings"])
        if "cloud_env" in patch:
            updates["cloud_env"] = _clean_cloud_env(patch["cloud_env"])
        if "group_id" in patch:
            updates["group_id"] = _clean_text(patch["group_id"], "group_id").strip()
        if "avatar_url" in patch:
            updates["avatar_url"] = _clean_avatar_url(patch["avatar_url"])

        if "name" in updates:
            for other in self.list_teams():
                if other.id != team.id and other.name == updates["name"]:
                    raise TeamNameConflictError("team_name_conflict")

        for key, value in updates.items():
            setattr(team, key, value)
        team.updated_at = _now_iso()
        self._write_team(team)
        return team

    def delete_team(self, team_id: str, *, actor: str = DEFAULT_ACTOR) -> None:
        actor = _normalize_actor(actor)
        team = self._require_team(team_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        team_dir = self._team_dir(team_id)
        if team_dir is not None:
            shutil.rmtree(team_dir)

    def get_assistant(self, team_id: str) -> Dict[str, Any]:
        team = self._require_team(team_id)
        assistant = team.assistant
        return copy.deepcopy(assistant) if isinstance(assistant, dict) else {}

    def update_assistant(
        self, team_id: str, payload: Any, *, actor: str = DEFAULT_ACTOR
    ) -> Team:
        actor = _normalize_actor(actor)
        team = self._require_team(team_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        if not isinstance(payload, dict):
            raise TeamValidationError("assistant must be a mapping")
        unknown = set(payload) - {
            "model",
            "capability_registry",
            "entry_bindings",
            "name",
            "session_id",
        }
        if unknown:
            raise TeamValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")
        if not ({"model", "capability_registry", "entry_bindings"} & set(payload)) and (
            "name" in payload or "session_id" in payload
        ):
            # Partial identity update: rename or bind a session without
            # requiring a model payload, preserving the stored config.
            merged: Dict[str, Any] = (
                copy.deepcopy(team.assistant) if isinstance(team.assistant, dict) else {}
            )
            if "name" in payload:
                merged["name"] = _clean_assistant_name(payload.get("name"))
            if "session_id" in payload:
                merged["session_id"] = _clean_assistant_session_id(
                    payload.get("session_id")
                )
            team.assistant = merged
        else:
            team.assistant = _clean_assistant(payload)
        team.updated_at = _now_iso()
        self._write_team(team)
        return team

    # ---- member CRUD ----

    def list_members(self, team_id: str) -> List[TeamMember]:
        self._require_team(team_id)
        return self._read_members(team_id)

    def create_member(
        self,
        team_id: str,
        *,
        member_kind: Any = None,
        actor: str = DEFAULT_ACTOR,
        avatar_id: Any = "",
        user_id: Any = "",
        role_key: Any = "",
        role_name: Any = "",
        mentor_user_id: Any = None,
        co_mentors: Any = None,
        card: Any = None,
        **unknown: Any,
    ) -> TeamMember:
        actor = _normalize_actor(actor)
        team = self._require_team(team_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        if unknown:
            raise TeamValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")
        if not isinstance(member_kind, str) or member_kind not in {"agent", "human"}:
            raise TeamValidationError("member_kind must be agent or human")
        if not isinstance(avatar_id, str):
            raise TeamValidationError("avatar_id must be a string")
        if not isinstance(user_id, str):
            raise TeamValidationError("user_id must be a string")
        clean_avatar_id = avatar_id.strip()
        clean_user_id = user_id.strip()
        if member_kind == "agent" and not clean_avatar_id:
            raise TeamValidationError("avatar_id is required for agent member")
        if member_kind == "human" and not clean_user_id:
            raise TeamValidationError("user_id is required for human member")
        clean_role_key = _clean_text(role_key, "role_key")
        clean_role_name = _clean_text(role_name, "role_name")
        if mentor_user_id is None:
            clean_mentor = actor
        elif not isinstance(mentor_user_id, str):
            raise TeamValidationError("mentor_user_id must be a string")
        else:
            clean_mentor = mentor_user_id.strip() or actor
        clean_co_mentors = _clean_co_mentors(co_mentors)
        if card is None:
            clean_card = default_card()
        else:
            try:
                clean_card = normalize_card(card)
            except ValueError as exc:
                raise TeamValidationError(str(exc)) from exc

        now = _now_iso()
        member = TeamMember(
            team_id=team_id,
            member_id=uuid.uuid4().hex[:12],
            member_kind=member_kind,
            avatar_id=clean_avatar_id,
            user_id=clean_user_id,
            role_key=clean_role_key,
            role_name=clean_role_name,
            mentor_user_id=clean_mentor,
            co_mentors=clean_co_mentors,
            card_version=1,
            card=clean_card,
            card_history=[
                {
                    "version": 1,
                    "card": copy.deepcopy(clean_card),
                    "updated_by": actor,
                    "updated_at": now,
                }
            ],
        )
        members = self._read_members(team_id)
        members.append(member)
        self._write_members(team_id, members)
        return member

    def update_member(
        self,
        team_id: str,
        member_id: str,
        patch: Dict[str, Any],
        *,
        actor: str = DEFAULT_ACTOR,
    ) -> TeamMember:
        actor = _normalize_actor(actor)
        team = self._require_team(team_id)
        members = self._read_members(team_id)
        index, member = self._find_member(members, member_id)
        if not isinstance(patch, dict):
            raise TeamValidationError("patch must be a mapping")
        has_card = "card" in patch
        has_admin = any(
            key in patch for key in ("mentor_user_id", "co_mentors", "role_key", "role_name")
        )
        if has_card and not self.is_mentor(member, actor):
            raise TeamPermissionDeniedError("mentor_permission_denied")
        if has_admin and actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        allowed = {"card", "mentor_user_id", "co_mentors", "role_key", "role_name"}
        unknown = set(patch) - allowed
        if unknown:
            raise TeamValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")
        if not patch:
            raise TeamValidationError("no fields to update")

        updates: Dict[str, Any] = {}
        if "role_key" in patch:
            updates["role_key"] = _clean_text(patch["role_key"], "role_key")
        if "role_name" in patch:
            updates["role_name"] = _clean_text(patch["role_name"], "role_name")
        if "mentor_user_id" in patch:
            raw_mentor = patch["mentor_user_id"]
            if not isinstance(raw_mentor, str) or not raw_mentor.strip():
                raise TeamValidationError("mentor_user_id must be a non-empty string")
            updates["mentor_user_id"] = raw_mentor.strip()
        if "co_mentors" in patch:
            updates["co_mentors"] = _clean_co_mentors(patch["co_mentors"])
        new_card = None
        if has_card:
            try:
                new_card = normalize_card(patch["card"])
            except ValueError as exc:
                raise TeamValidationError(str(exc)) from exc

        for key, value in updates.items():
            setattr(member, key, value)
        if new_card is not None:
            now = _now_iso()
            member.card_version += 1
            member.card = new_card
            member.card_history.append(
                {
                    "version": member.card_version,
                    "card": copy.deepcopy(new_card),
                    "updated_by": actor,
                    "updated_at": now,
                }
            )
        members[index] = member
        self._write_members(team_id, members)
        return member

    def diff_card(self, team_id: str, member_id: str, version: int) -> Dict[str, Any]:
        self._require_team(team_id)
        members = self._read_members(team_id)
        _index, member = self._find_member(members, member_id)
        target = None
        for entry in member.card_history:
            if entry.get("version") == version:
                target = entry
                break
        if target is None:
            raise CardVersionNotFoundError("card_version_not_found")
        target_card = target.get("card") or {}
        current_card = member.card or {}
        changes: List[Dict[str, Any]] = []
        for field in _CARD_FIELD_ORDER:
            before = current_card.get(field)
            after = target_card.get(field)
            if before != after:
                changes.append({"field": field, "before": before, "after": after})
        return {
            "from_version": member.card_version,
            "to_version": version,
            "changes": changes,
        }

    def rollback_card(
        self,
        team_id: str,
        member_id: str,
        version: Any,
        *,
        actor: str = DEFAULT_ACTOR,
        unknown_fields: List[str] | None = None,
    ) -> TeamMember:
        actor = _normalize_actor(actor)
        self._require_team(team_id)
        members = self._read_members(team_id)
        index, member = self._find_member(members, member_id)
        if not self.is_mentor(member, actor):
            raise TeamPermissionDeniedError("mentor_permission_denied")
        if unknown_fields:
            raise TeamValidationError(
                f"unknown field: {sorted(unknown_fields, key=str)[0]}"
            )
        if not isinstance(version, int) or isinstance(version, bool):
            raise TeamValidationError("version must be an integer")
        target = None
        for entry in member.card_history:
            if entry.get("version") == version:
                target = entry
                break
        if target is None:
            raise CardVersionNotFoundError("card_version_not_found")
        now = _now_iso()
        rolled_card = copy.deepcopy(target.get("card") or {})
        member.card_version += 1
        member.card = rolled_card
        member.card_history.append(
            {
                "version": member.card_version,
                "card": copy.deepcopy(rolled_card),
                "updated_by": actor,
                "updated_at": now,
            }
        )
        members[index] = member
        self._write_members(team_id, members)
        return member

    def delete_member(
        self, team_id: str, member_id: str, *, actor: str = DEFAULT_ACTOR
    ) -> None:
        actor = _normalize_actor(actor)
        team = self._require_team(team_id)
        members = self._read_members(team_id)
        index, _member = self._find_member(members, member_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        members.pop(index)
        self._write_members(team_id, members)

    @staticmethod
    def is_mentor(member: TeamMember, actor: str) -> bool:
        return bool(actor) and (
            actor == member.mentor_user_id or actor in member.co_mentors
        )
