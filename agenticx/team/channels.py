#!/usr/bin/env python3
"""Feishu group bindings of a team.

A binding ties one team to one Feishu chat. It is stored as one element of
``<teams root>/<team_id>/channels.yaml``; the binding status and the latest
related run are derived when a binding is read and never persisted. Nothing in
this module sends or handles Feishu messages.

Author: Damon Li
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional

import yaml

from agenticx.studio.path_guard import safe_join_under
from agenticx.team.registry import (
    DEFAULT_ACTOR,
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamRegistryError,
    TeamValidationError,
    _atomic_write_text,
    _normalize_actor,
    _now_iso,
)

CHANNELS_CONFIG_FILE = "channels.yaml"
CHANNEL_ID_MAX = 64
CHANNEL_PLATFORM = "feishu"
BINDING_STATUSES = ("active", "no_flow", "flow_missing")
CARD_KEYS = (
    "team_id",
    "run_id",
    "flow_id",
    "status",
    "current_node_id",
    "artifact_refs",
    "updated_at",
)
_CHANNEL_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_CHANNEL_ID_MESSAGE = (
    f"must be a non-empty string of at most {CHANNEL_ID_MAX} characters "
    "using letters, digits, '_' or '-'"
)


class ChannelError(TeamRegistryError):
    code = "channel_error"


class ChannelValidationError(TeamValidationError):
    code = "invalid_channel_payload"


class ChannelBindingNotFoundError(ChannelError):
    code = "channel_binding_not_found"


class ChannelBindingConflictError(ChannelError):
    code = "channel_binding_conflict"


@dataclass
class ChannelBinding:
    """One persisted binding record."""

    binding_id: str
    team_id: str
    chat_id: str
    flow_id: str
    created_by: str
    created_at: str
    updated_at: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


_BINDING_KEYS = tuple(ChannelBinding.__dataclass_fields__)


def _clean_channel_id(value: Any, field_name: str) -> str:
    if not isinstance(value, str):
        raise ChannelValidationError(f"{field_name} {_CHANNEL_ID_MESSAGE}")
    text = value.strip()
    if not _CHANNEL_ID_RE.fullmatch(text):
        raise ChannelValidationError(f"{field_name} {_CHANNEL_ID_MESSAGE}")
    return text


def derive_binding_status(flow_id: str, flow_exists: bool) -> str:
    if not flow_id:
        return "no_flow"
    return "active" if flow_exists else "flow_missing"


def latest_run_for_binding(
    flow_id: str, runs: Iterable[Mapping[str, Any]]
) -> Optional[Dict[str, Any]]:
    if not flow_id:
        return None
    matches = [run for run in runs if run.get("flow_id") == flow_id]
    if not matches:
        return None
    return dict(
        max(
            matches,
            key=lambda run: (
                str(run.get("created_at") or ""),
                str(run.get("run_id") or ""),
            ),
        )
    )


def build_progress_card(run: Mapping[str, Any]) -> Dict[str, Any]:
    card: Dict[str, Any] = {}
    for key in CARD_KEYS:
        if key == "artifact_refs":
            card[key] = [dict(ref) for ref in run.get("artifact_refs") or []]
        else:
            card[key] = run.get(key)
    return card


def binding_view(
    binding: ChannelBinding, *, status: str, last_run: Optional[Mapping[str, Any]]
) -> Dict[str, Any]:
    return {
        "binding_id": binding.binding_id,
        "team_id": binding.team_id,
        "chat_id": binding.chat_id,
        "flow_id": binding.flow_id,
        "status": status,
        "last_run_id": last_run.get("run_id") if last_run is not None else None,
        "last_run_status": last_run.get("status") if last_run is not None else None,
        "created_by": binding.created_by,
        "created_at": binding.created_at,
        "updated_at": binding.updated_at,
    }


class ChannelBindingRegistry:
    """Registers, lists, reads and removes the Feishu bindings of a team."""

    def __init__(
        self,
        registry: TeamRegistry,
        flow_exists: Callable[[str, str], bool] | None = None,
    ) -> None:
        self.registry = registry
        self._flow_exists = flow_exists

    def list_bindings(self, team_id: str) -> List[ChannelBinding]:
        self.registry._require_team(team_id)
        return self._read(team_id)

    def create_binding(
        self,
        team_id: str,
        /,
        *,
        chat_id: Any,
        binding_id: Any,
        flow_id: Any = "",
        actor: str = DEFAULT_ACTOR,
        **unknown: Any,
    ) -> ChannelBinding:
        """Register a binding.

        ``team_id`` is positional-only so that a request body carrying a key of
        the same name lands in ``unknown`` and is reported after the team and
        permission checks instead of raising ``TypeError``.
        """
        actor = _normalize_actor(actor)
        team = self.registry._require_team(team_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        if unknown:
            raise ChannelValidationError(
                f"unknown field: {sorted(unknown, key=str)[0]}"
            )
        clean_chat = _clean_channel_id(chat_id, "chat_id")
        clean_binding = _clean_channel_id(binding_id, "binding_id")
        if flow_id is None or (isinstance(flow_id, str) and not flow_id.strip()):
            clean_flow = ""
        else:
            clean_flow = _clean_channel_id(flow_id, "flow_id")
        bindings = self._read(team_id)
        if any(
            b.binding_id == clean_binding or b.chat_id == clean_chat for b in bindings
        ):
            raise ChannelBindingConflictError("channel_binding_conflict")
        if (
            clean_flow
            and self._flow_exists is not None
            and not self._flow_exists(team_id, clean_flow)
        ):
            raise ChannelValidationError(
                "flow_id must reference a flow of this team"
            )
        now = _now_iso()
        binding = ChannelBinding(
            binding_id=clean_binding,
            team_id=team_id,
            chat_id=clean_chat,
            flow_id=clean_flow,
            created_by=actor,
            created_at=now,
            updated_at=now,
        )
        bindings.append(binding)
        self._write(team_id, bindings)
        return binding

    def get_binding(self, team_id: str, binding_id: str) -> ChannelBinding:
        self.registry._require_team(team_id)
        for binding in self._read(team_id):
            if binding.binding_id == binding_id:
                return binding
        raise ChannelBindingNotFoundError("channel_binding_not_found")

    def delete_binding(
        self, team_id: str, binding_id: str, *, actor: str = DEFAULT_ACTOR
    ) -> None:
        actor = _normalize_actor(actor)
        team = self.registry._require_team(team_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        bindings = self._read(team_id)
        remaining = [b for b in bindings if b.binding_id != binding_id]
        if len(remaining) == len(bindings):
            raise ChannelBindingNotFoundError("channel_binding_not_found")
        self._write(team_id, remaining)

    def _read(self, team_id: str) -> List[ChannelBinding]:
        if self.registry._team_dir(team_id) is None:
            raise TeamNotFoundError("team not found")
        path = safe_join_under(self.registry.root, team_id, CHANNELS_CONFIG_FILE)
        if not path.exists():
            return []
        try:
            raw = yaml.safe_load(path.read_text(encoding="utf-8"))
        except Exception as exc:
            raise TeamRegistryError("team_storage_corrupt") from exc
        if not isinstance(raw, list):
            raise TeamRegistryError("team_storage_corrupt")
        bindings: List[ChannelBinding] = []
        for item in raw:
            if not isinstance(item, dict) or any(
                key not in item for key in _BINDING_KEYS
            ):
                raise TeamRegistryError("team_storage_corrupt")
            bindings.append(ChannelBinding(**{key: item[key] for key in _BINDING_KEYS}))
        return bindings

    def _write(self, team_id: str, bindings: List[ChannelBinding]) -> None:
        if self.registry._team_dir(team_id) is None:
            raise TeamNotFoundError("team not found")
        path = safe_join_under(self.registry.root, team_id, CHANNELS_CONFIG_FILE)
        path.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write_text(
            path,
            yaml.safe_dump(
                [b.to_dict() for b in bindings], sort_keys=False, allow_unicode=True
            ),
        )
