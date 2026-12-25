#!/usr/bin/env python3
"""Team bundle export and import.

An export only reads whitelisted fields (no raw sessions, knowledge bodies or
credentials) and scrubs secret-looking names and values. An import always
creates a new team, regenerates member and flow ids, and removes everything it
created when any step fails.

Author: Damon Li
"""

from __future__ import annotations

import copy
import logging
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Tuple

from agenticx.team.assistant import (
    _avatar_dir_names,
    _ensure_avatar_registry,
    _rollback_apply,
)
from agenticx.team.audit import append_audit
from agenticx.team.avatar_sync import build_avatar_patch
from agenticx.team.registry import (
    DEFAULT_ACTOR,
    TeamMember,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamRegistryError,
    TeamValidationError,
    _clean_assistant,
    _clean_cloud_env,
    _clean_co_mentors,
    _clean_name,
    _clean_text,
    _normalize_actor,
    normalize_card,
)

BUNDLE_FORMAT = "agx-team-bundle"
BUNDLE_FORMAT_VERSION = 1
REDACTED = "[REDACTED]"
BUNDLE_DOCUMENT_KEYS = (
    "format",
    "format_version",
    "exported_at",
    "team",
    "members",
    "flows",
)
BUNDLE_OPTIONAL_KEYS = ("redacted", "actor")
BUNDLE_TEAM_KEYS = ("name", "description", "norms", "cloud_env", "assistant")
BUNDLE_MEMBER_KEYS = (
    "member_id",
    "role_key",
    "role_name",
    "mentor_user_id",
    "co_mentors",
    "card_history",
)
BUNDLE_HISTORY_KEYS = ("version", "card", "updated_by", "updated_at")
BUNDLE_FLOW_KEYS = ("flow_id", "name", "description", "definition")
DESKTOP_ENTRY = "desktop"
FALLBACK_DISPLAY_NAME = "成员"
_logger = logging.getLogger(__name__)


class BundleImportError(TeamRegistryError):
    code = "bundle_import_failed"


_SECRET_NAME_KEYWORDS = (
    "credential",
    "secret",
    "password",
    "passwd",
    "token",
    "api_key",
    "apikey",
    "access_key",
    "private_key",
    "database_url",
    "connection_string",
    "authorization",
)
_QUOTES = "\"'`"


def is_secret_name(name: str) -> bool:
    lower = name.lower()
    if (
        lower == ".env"
        or lower.startswith(".env.")
        or lower.endswith(".key")
        or lower.endswith(".pem")
        or lower.startswith("id_rsa")
        or lower.startswith("id_ed25519")
        or lower.startswith("id_ecdsa")
        or lower.startswith("id_dsa")
    ):
        return True
    return any(keyword in lower for keyword in _SECRET_NAME_KEYWORDS)


# ``op`` is non-empty for comparisons (``==``, ``!=``, ``>=``, ``<=``): the ``=``
# there does not separate a name from a value. A quoted value is matched up to
# the same closing quote, which stays in the text.
_ASSIGNMENT_RE = re.compile(
    r"(?P<name>[A-Za-z_][A-Za-z0-9_.\-]*)[ \t]*(?P<op>[=!<>]*)[ \t]*(?P<sep>:=|[=:])[ \t]*"
    r"(?P<value>\"[^\"]*\"|'[^']*'|`[^`]*`|[^\s,;]*[^\s,;\"'`])"
)
_SHAPE_PATTERNS = (
    (re.compile(r"sk-[A-Za-z0-9_\-]{16,}"), "[REDACTED:api-key]"),
    (re.compile(r"Bearer\s+[A-Za-z0-9_\-\.]{16,}"), "Bearer [REDACTED:token]"),
    (re.compile(r"\bghp_[A-Za-z0-9]{20,}\b"), "[REDACTED:github-token]"),
    (re.compile(r"\bgho_[A-Za-z0-9]{20,}\b"), "[REDACTED:github-token]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[REDACTED:aws-key]"),
    (re.compile(r"\bxox[baprs]-[A-Za-z0-9\-]{10,}"), "[REDACTED:slack-token]"),
    (
        re.compile(r"(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{40,}(?![A-Za-z0-9_])"),
        "[REDACTED:github-token]",
    ),
    (
        re.compile(r"(?<![A-Za-z0-9_\-])AIza[0-9A-Za-z_\-]{35}(?![0-9A-Za-z_\-])"),
        "[REDACTED:google-api-key]",
    ),
    (re.compile(r"Basic\s+[A-Za-z0-9+/=]{16,}"), "Basic [REDACTED:token]"),
    (
        re.compile(
            r"(?<![A-Za-z0-9_\-])eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+"
        ),
        "[REDACTED:jwt]",
    ),
    (
        re.compile(
            r"(?<![A-Za-z0-9+.\-])[A-Za-z][A-Za-z0-9+.\-]*://[^\s/@:\"'`]*:[^\s@/\"'`?#]+@"
            r"[A-Za-z0-9_.\-]+(?::[0-9]*)?(?:/[A-Za-z0-9\-._~/?#=&%+@:]*)?"
        ),
        "[REDACTED:connection-string]",
    ),
    (
        re.compile(
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----(?:.|\n)*?-----END [A-Z ]*PRIVATE KEY-----"
        ),
        "[REDACTED:private-key]",
    ),
)


def _redact_assignment(match: "re.Match[str]") -> str:
    if match.group("op") or not is_secret_name(match.group("name")):
        return match.group(0)
    value = match.group("value")
    quote = ""
    if len(value) > 1 and value[0] in _QUOTES and value[0] == value[-1]:
        quote = value[0]
    return f"{match.group('name')}{match.group('sep')}{quote}{REDACTED}{quote}"


def scrub_text(text: str) -> Tuple[str, bool]:
    # Shapes go first: an assignment such as ``Authorization: Basic <token>``
    # would otherwise replace only the word ``Basic`` and leave the token.
    scrubbed = text
    for pattern, replacement in _SHAPE_PATTERNS:
        scrubbed = pattern.sub(replacement, scrubbed)
    scrubbed = _ASSIGNMENT_RE.sub(_redact_assignment, scrubbed)
    return scrubbed, scrubbed != text


def _scrub_value(value: Any, path: str, redacted: List[str]) -> Any:
    if isinstance(value, str):
        scrubbed, changed = scrub_text(value)
        if changed and path not in redacted:
            redacted.append(path)
        return scrubbed
    if isinstance(value, dict):
        out: Dict[Any, Any] = {}
        for key, item in value.items():
            child = f"{path}.{key}"
            if isinstance(key, str) and is_secret_name(key):
                if child not in redacted:
                    redacted.append(child)
                continue
            out[key] = _scrub_value(item, child, redacted)
        return out
    if isinstance(value, list):
        return [
            _scrub_value(item, f"{path}[{index}]", redacted)
            for index, item in enumerate(value)
        ]
    return value


def export_team_bundle(
    registry: TeamRegistry,
    team_id: str,
    *,
    actor: str = DEFAULT_ACTOR,
    flow_store: Any = None,
) -> Dict[str, Any]:
    team = registry._require_team(team_id)
    actor = _normalize_actor(actor)
    if actor != team.created_by:
        raise TeamPermissionDeniedError("mentor_permission_denied")

    raw_team = team.to_dict()
    assistant = (
        copy.deepcopy(raw_team.get("assistant"))
        if isinstance(raw_team.get("assistant"), dict)
        else {}
    )
    if isinstance(assistant.get("entry_bindings"), list):
        assistant["entry_bindings"] = [
            copy.deepcopy(binding)
            for binding in assistant["entry_bindings"]
            if isinstance(binding, dict) and binding.get("entry") == DESKTOP_ENTRY
        ]
    team_doc: Dict[str, Any] = {
        "name": raw_team.get("name", ""),
        "description": raw_team.get("description", ""),
        "norms": raw_team.get("norms", ""),
        "cloud_env": copy.deepcopy(raw_team.get("cloud_env") or {}),
        "assistant": assistant,
    }
    members_doc = [
        _export_member(member)
        for member in registry.list_members(team_id)
        if member.member_kind == "agent"
    ]

    from agenticx.flow.store import FlowStorageCorruptError, FlowStore

    store = flow_store if flow_store is not None else FlowStore(registry)
    try:
        flows = store.list_flows(team_id)
    except FlowStorageCorruptError as exc:
        raise TeamRegistryError("team_storage_corrupt") from exc
    flows_doc = [
        {
            "flow_id": flow.flow_id,
            "name": flow.name,
            "description": flow.description,
            "definition": copy.deepcopy(flow.definition),
        }
        for flow in flows
    ]

    redacted: List[str] = []
    return {
        "format": BUNDLE_FORMAT,
        "format_version": BUNDLE_FORMAT_VERSION,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "team": _scrub_value(team_doc, "team", redacted),
        "members": _scrub_value(members_doc, "members", redacted),
        "flows": _scrub_value(flows_doc, "flows", redacted),
        "redacted": redacted,
    }


def _export_member(member: TeamMember) -> Dict[str, Any]:
    return {
        "member_id": member.member_id,
        "role_key": member.role_key,
        "role_name": member.role_name,
        "mentor_user_id": member.mentor_user_id,
        "co_mentors": list(member.co_mentors),
        "card_history": [
            {key: copy.deepcopy(entry.get(key)) for key in BUNDLE_HISTORY_KEYS}
            for entry in member.card_history
        ],
    }


def _reject_unknown(mapping: Dict[str, Any], allowed: Tuple[str, ...]) -> None:
    unknown = sorted(set(mapping) - set(allowed), key=str)
    if unknown:
        raise TeamValidationError(f"unknown field: {unknown[0]}")


_SKIP = object()


def _role_step_agent_id(node: Any) -> Any:
    """Return the ``agent_id`` of a ``role_step`` node, or ``_SKIP`` for any other node."""

    if not isinstance(node, dict) or node.get("type") != "role_step":
        return _SKIP
    config = node.get("config")
    return config.get("agent_id") if isinstance(config, dict) else None


def _role_step_nodes(definition: Dict[str, Any]) -> List[Dict[str, Any]]:
    nodes = definition.get("nodes")
    if not isinstance(nodes, list):
        return []
    return [node for node in nodes if isinstance(node, dict)]


def _precheck(document: Any) -> Dict[str, Any]:
    if not isinstance(document, dict):
        raise TeamValidationError("document must be an object")
    if document.get("format") != BUNDLE_FORMAT:
        raise TeamValidationError("unsupported format")
    if document.get("format_version") != BUNDLE_FORMAT_VERSION:
        raise TeamValidationError("unsupported format_version")
    _reject_unknown(document, BUNDLE_DOCUMENT_KEYS + BUNDLE_OPTIONAL_KEYS)

    raw_team = document.get("team")
    if not isinstance(raw_team, dict):
        raise TeamValidationError("team must be a mapping")
    _reject_unknown(raw_team, BUNDLE_TEAM_KEYS)
    name = _clean_name(raw_team.get("name"))
    description = _clean_text(raw_team.get("description", ""), "description")
    norms = _clean_text(raw_team.get("norms", ""), "norms")
    cloud_env = _clean_cloud_env(raw_team.get("cloud_env"))
    raw_assistant = raw_team.get("assistant")
    assistant = _clean_assistant(raw_assistant) if raw_assistant else {}

    raw_members = document.get("members")
    if not isinstance(raw_members, list):
        raise TeamValidationError("members must be a list")
    member_ids: set = set()
    for index, item in enumerate(raw_members):
        label = f"members[{index}]"
        if not isinstance(item, dict):
            raise TeamValidationError(f"{label} must be a mapping")
        _reject_unknown(item, BUNDLE_MEMBER_KEYS)
        member_id = item.get("member_id")
        if not isinstance(member_id, str) or not member_id.strip():
            raise TeamValidationError(f"{label}.member_id must be a non-empty string")
        if member_id in member_ids:
            raise TeamValidationError(f"duplicate member_id: {member_id}")
        member_ids.add(member_id)
        for key in ("role_key", "role_name", "mentor_user_id"):
            if not isinstance(item.get(key, ""), str):
                raise TeamValidationError(f"{label}.{key} must be a string")
        _clean_co_mentors(item.get("co_mentors"))
        history = item.get("card_history")
        if not isinstance(history, list) or not history:
            raise TeamValidationError(f"{label}.card_history must be a non-empty list")
        for position, entry in enumerate(history):
            entry_label = f"{label}.card_history[{position}]"
            if not isinstance(entry, dict):
                raise TeamValidationError(f"{entry_label} must be a mapping")
            _reject_unknown(entry, BUNDLE_HISTORY_KEYS)
            if entry.get("version") != position + 1:
                raise TeamValidationError(f"{entry_label}.version must be {position + 1}")
            for key in ("updated_by", "updated_at"):
                if not isinstance(entry.get(key), str):
                    raise TeamValidationError(f"{entry_label}.{key} must be a string")
            try:
                normalize_card(entry.get("card"))
            except ValueError as exc:
                raise TeamValidationError(str(exc)) from exc

    raw_flows = document.get("flows", [])
    if not isinstance(raw_flows, list):
        raise TeamValidationError("flows must be a list")
    for index, item in enumerate(raw_flows):
        label = f"flows[{index}]"
        if not isinstance(item, dict):
            raise TeamValidationError(f"{label} must be a mapping")
        _reject_unknown(item, BUNDLE_FLOW_KEYS)
        for key in ("flow_id", "name"):
            value = item.get(key)
            if not isinstance(value, str) or not value.strip():
                raise TeamValidationError(f"{label}.{key} must be a non-empty string")
        if not isinstance(item.get("description"), str):
            raise TeamValidationError(f"{label}.description must be a string")
        definition = item.get("definition")
        if not isinstance(definition, dict):
            raise TeamValidationError(f"{label}.definition must be a mapping")
        for node in _role_step_nodes(definition):
            agent_id = _role_step_agent_id(node)
            if agent_id is not _SKIP and agent_id not in member_ids:
                raise TeamValidationError(f"{label} 引用了能力包里不存在的成员：{agent_id}")

    return {
        "name": name,
        "description": description,
        "norms": norms,
        "cloud_env": cloud_env,
        "assistant": assistant,
        "members": raw_members,
        "flows": raw_flows,
    }


def _display_name(item: Dict[str, Any]) -> str:
    for key in ("role_name", "role_key"):
        value = str(item.get(key) or "").strip()
        if value:
            return value
    return FALLBACK_DISPLAY_NAME


def _rollback_import(
    registry: TeamRegistry,
    team_id: str,
    created_avatar_ids: List[str],
    actor: str,
    avatars: Any,
) -> None:
    try:
        _rollback_apply(registry, team_id, [], created_avatar_ids, actor, avatars)
    except Exception:
        _logger.exception(
            "team_bundle_import rollback_failed kind=%s team_id=%s id=%s",
            "avatar",
            team_id,
            ",".join(created_avatar_ids),
        )
    try:
        registry.delete_team(team_id, actor=actor)
    except Exception:
        _logger.exception(
            "team_bundle_import rollback_failed kind=%s team_id=%s id=%s",
            "team",
            team_id,
            team_id,
        )


def import_team_bundle(
    registry: TeamRegistry,
    document: Dict[str, Any],
    *,
    actor: str = DEFAULT_ACTOR,
    avatar_registry: Any = None,
    flow_store: Any = None,
) -> Dict[str, Any]:
    from agenticx.flow.store import FlowValidationError, FlowStore

    try:
        spec = _precheck(document)
    except TeamValidationError as exc:
        raise TeamValidationError(f"invalid team bundle: {exc}") from exc
    actor = _normalize_actor(actor)
    team = registry.create_team(
        spec["name"],
        actor=actor,
        description=spec["description"],
        norms=spec["norms"],
        cloud_env=spec["cloud_env"],
    )
    avatars = _ensure_avatar_registry(avatar_registry)
    store = flow_store if flow_store is not None else FlowStore(registry)
    created_avatar_ids: List[str] = []
    member_id_map: Dict[str, str] = {}
    flow_index = 0
    try:
        if spec["assistant"]:
            assistant = copy.deepcopy(spec["assistant"])
            if "entry_bindings" in assistant:
                # Every ``desktop`` binding now points at the new team, so keep the
                # first of any group that only differed by target.
                bindings: List[Dict[str, str]] = []
                seen: set = set()
                for binding in assistant.get("entry_bindings") or []:
                    if binding.get("entry") == DESKTOP_ENTRY:
                        binding["target"] = team.id
                    key = (binding.get("entry"), binding.get("target"))
                    if key not in seen:
                        seen.add(key)
                        bindings.append(binding)
                assistant["entry_bindings"] = bindings
            registry.update_assistant(team.id, assistant, actor=actor)

        for item in spec["members"]:
            history = copy.deepcopy(item["card_history"])
            card = copy.deepcopy(history[-1].get("card"))
            display = _display_name(item)
            patch = build_avatar_patch(card)
            before_avatar_ids = _avatar_dir_names(avatars)
            try:
                config = avatars.create_avatar(
                    name=f"{team.name} · {display}",
                    role=display,
                    description=f"团队「{team.name}」成员",
                    system_prompt=patch["system_prompt"],
                    tools_enabled=patch["tools_enabled"],
                    skills_enabled=patch["skills_enabled"],
                    resident_skills=patch["resident_skills"],
                    brains_enabled=patch["brains_enabled"],
                    created_by=f"team_bundle_import:{team.id}",
                )
            except Exception:
                # ``create_avatar`` picks the id itself and may fail after the
                # directory is created; the diff finds that id.
                created_avatar_ids.extend(
                    sorted(_avatar_dir_names(avatars) - before_avatar_ids)
                )
                raise
            created_avatar_ids.append(config.id)
            member = registry.create_member(
                team.id,
                member_kind="agent",
                avatar_id=config.id,
                role_key=item.get("role_key", ""),
                role_name=item.get("role_name", ""),
                mentor_user_id=item.get("mentor_user_id", ""),
                co_mentors=item.get("co_mentors"),
                card=copy.deepcopy(card),
                actor=actor,
            )
            member_id_map[item["member_id"]] = member.member_id
            members_now = registry._read_members(team.id)
            for position, existing in enumerate(members_now):
                if existing.member_id == member.member_id:
                    existing.card_version = history[-1].get("version")
                    existing.card = copy.deepcopy(card)
                    existing.card_history = copy.deepcopy(history)
                    members_now[position] = existing
            registry._write_members(team.id, members_now)

        for flow_index, item in enumerate(spec["flows"]):
            definition = copy.deepcopy(item["definition"])
            for node in _role_step_nodes(definition):
                agent_id = _role_step_agent_id(node)
                if agent_id is not _SKIP:
                    node["config"]["agent_id"] = member_id_map[agent_id]
            store.create_flow(
                team.id,
                name=item["name"],
                definition=definition,
                description=item["description"],
                actor=actor,
            )

        append_audit(
            registry,
            team.id,
            event="bundle_imported",
            actor=actor,
            detail={
                "team_id": team.id,
                "members": len(spec["members"]),
                "flows": len(spec["flows"]),
            },
        )
    except FlowValidationError as exc:
        _rollback_import(registry, team.id, created_avatar_ids, actor, avatars)
        raise TeamValidationError(f"flows[{flow_index}]: {';'.join(exc.errors)}") from exc
    except Exception as exc:
        _rollback_import(registry, team.id, created_avatar_ids, actor, avatars)
        raise BundleImportError("bundle_import_failed") from exc
    return {
        "team": registry.get_team(team.id).to_dict(),
        "members": [m.to_dict() for m in registry.list_members(team.id)],
    }
