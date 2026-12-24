#!/usr/bin/env python3
"""Studio HTTP routes for teams and team members.

Author: Damon Li
"""

from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import FastAPI, Header, HTTPException, Query, Response

from agenticx.team.registry import (
    DEFAULT_ACTOR,
    DEFAULT_ASSISTANT_NAME,
    CardVersionNotFoundError,
    TeamMemberNotFoundError,
    TeamNameConflictError,
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamRegistryError,
    TeamValidationError,
)
from agenticx.team.avatar_sync import (
    AvatarSyncError,
    publish_member_card,
    rollback_member_card,
)
from agenticx.team.assistant import (
    AvatarNotFoundError,
    RepoPathNotFoundError,
    TeamApplyError,
    apply_team_roles,
    propose_team_roles,
)
from agenticx.team.audit import AuditWriteError, append_audit
from agenticx.team.project_manager import build_project_onboarding_messages
from agenticx.team.bundle import BundleImportError, export_team_bundle, import_team_bundle
from agenticx.flow.store import FlowStore
from agenticx.runtime.graph.store import get_default_store
from agenticx.runtime.work_items import get_work_item_store
from agenticx.studio.blocking_io import run_in_persist_pool
from agenticx.team.invites import (
    InviteAcceptError,
    InviteExpiredError,
    InviteNotFoundError,
    accept_invite,
    create_invite,
    list_invites,
    revoke_invite,
)
from agenticx.team.task_feed import _clean_preview_text, _to_ts, build_team_overview


def team_space_enabled() -> bool:
    raw = os.environ.get("AGX_TEAM_SPACE", "").strip().lower()
    return raw not in {"0", "false"}


def _extract_message_list(parsed: Any) -> list[Any] | None:
    """Return the message list from a tail snapshot or plain list, else None."""
    if isinstance(parsed, dict):
        raw_messages = parsed.get("messages")
    else:
        raw_messages = parsed
    if isinstance(raw_messages, list):
        return raw_messages
    return None


def _read_session_tail_preview(sessions_root: Path, session_id: str) -> dict[str, Any]:
    """Read the last visible message preview for one session.

    Prefer ``messages_tail.json`` (dict with ``messages`` or a plain list);
    fall back to the last 20 rows of ``messages.json`` when no tail file
    exists. Any IO or JSON failure yields an empty dict so preview assembly
    never slows down or degrades the overview response.
    """
    try:
        sid = str(session_id or "").strip()
        if not sid:
            return {}
        session_dir = Path(sessions_root) / sid
        messages: list[Any] | None = None
        tail_path = session_dir / "messages_tail.json"
        if tail_path.is_file():
            parsed = json.loads(tail_path.read_text(encoding="utf-8"))
            messages = _extract_message_list(parsed)
        if messages is None:
            messages_path = session_dir / "messages.json"
            if not messages_path.is_file():
                return {}
            parsed = json.loads(messages_path.read_text(encoding="utf-8"))
            extracted = _extract_message_list(parsed)
            if extracted is None:
                return {}
            messages = extracted[-20:]
        for item in reversed(messages):
            if not isinstance(item, dict):
                continue
            role = str(item.get("role") or "").strip()
            if role not in {"user", "assistant"}:
                continue
            preview = _clean_preview_text(item.get("content"))
            if not preview:
                continue
            sender = str(item.get("avatar_name") or "").strip() or str(
                item.get("sender_name") or ""
            ).strip()
            if not sender and role == "user":
                sender = "\u6211"
            return {"sender": sender, "preview": preview, "ts": _to_ts(item.get("timestamp"))}
        return {}
    except Exception:
        return {}


def _resolve_actor(payload: dict | None, query_actor: str | None) -> str:
    if isinstance(payload, dict):
        raw = payload.get("actor")
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    if isinstance(query_actor, str) and query_actor.strip():
        return query_actor.strip()
    return DEFAULT_ACTOR


def _team_http_error(exc: TeamRegistryError) -> HTTPException:
    if isinstance(exc, AvatarSyncError):
        return HTTPException(status_code=500, detail="avatar_sync_failed")
    if isinstance(exc, TeamApplyError):
        return HTTPException(status_code=500, detail="team_apply_failed")
    if isinstance(exc, (RepoPathNotFoundError, AvatarNotFoundError)):
        return HTTPException(status_code=404, detail=exc.code)
    if str(exc) == "team_storage_corrupt":
        return HTTPException(status_code=500, detail="team_storage_corrupt")
    if isinstance(exc, TeamValidationError):
        return HTTPException(status_code=422, detail=str(exc) or "invalid_team_payload")
    if isinstance(exc, TeamNotFoundError):
        return HTTPException(status_code=404, detail=exc.code)
    if isinstance(exc, TeamMemberNotFoundError):
        return HTTPException(status_code=404, detail=exc.code)
    if isinstance(exc, CardVersionNotFoundError):
        return HTTPException(status_code=404, detail=exc.code)
    if isinstance(exc, TeamNameConflictError):
        return HTTPException(status_code=409, detail=exc.code)
    if isinstance(exc, TeamPermissionDeniedError):
        return HTTPException(status_code=403, detail=exc.code)
    if isinstance(exc, InviteExpiredError):
        return HTTPException(status_code=410, detail=exc.code)
    if isinstance(exc, InviteNotFoundError):
        return HTTPException(status_code=404, detail=exc.code)
    if isinstance(exc, (InviteAcceptError, BundleImportError, AuditWriteError)):
        return HTTPException(status_code=500, detail=exc.code)
    return HTTPException(status_code=400, detail=exc.code)


def register_team_routes(
    app: FastAPI,
    *,
    registry: TeamRegistry,
    check_token: Callable[[Optional[str]], None],
) -> None:
    """Register C-01 / C-02 / C-03 /api/teams* routes."""

    @app.get("/api/teams")
    async def list_teams(
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        teams = registry.list_teams()
        return {"teams": [t.to_dict() for t in teams]}

    def _sync_bound_group_members(team_id: str) -> None:
        group_registry = getattr(app.state, "group_registry", None)
        if group_registry is None:
            return
        team = registry.get_team(team_id)
        if team is None or not team.group_id:
            return
        if group_registry.get_group(team.group_id) is None:
            return
        members = registry.list_members(team_id)
        avatar_ids: list[str] = []
        seen: set[str] = set()
        for member in members:
            aid = (member.avatar_id or "").strip()
            if member.member_kind == "agent" and aid and aid not in seen:
                seen.add(aid)
                avatar_ids.append(aid)
        group_registry.update_group(team.group_id, {"avatar_ids": avatar_ids})

    @app.post("/api/teams")
    async def create_team(
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        auto_create_group = payload.get("auto_create_group", False)
        if not isinstance(auto_create_group, bool):
            raise HTTPException(status_code=422, detail="auto_create_group must be a boolean")
        kwargs = {k: v for k, v in payload.items() if k not in {"actor", "auto_create_group"}}
        kwargs["actor"] = resolved_actor
        name = kwargs.pop("name", None)
        try:
            team = registry.create_team(name, **kwargs)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        group_registry = getattr(app.state, "group_registry", None)
        if auto_create_group and team.scope == "local" and not team.group_id and group_registry is not None:
            group = group_registry.create_group(
                name=team.name,
                avatar_ids=[],
                routing="intelligent",
                team_id=team.id,
                group_kind="main",
            )
            try:
                team = registry.update_team(team.id, {"group_id": group.id}, actor=resolved_actor)
            except TeamRegistryError as exc:
                group_registry.delete_group(group.id)
                raise _team_http_error(exc)
        return {"team": team.to_dict()}

    def _require_group_registry():
        group_registry = getattr(app.state, "group_registry", None)
        if group_registry is None:
            raise HTTPException(status_code=503, detail="group_registry_unavailable")
        return group_registry

    def _group_owned_by_other_team(group_id: str, *, skip_team_id: str = "") -> bool:
        try:
            teams = registry.list_teams()
        except TeamRegistryError:
            return False
        for candidate in teams:
            if skip_team_id and candidate.id == skip_team_id:
                continue
            if (candidate.group_id or "").strip() == group_id:
                return True
        return False

    # Static segment must be registered before /api/teams/{team_id} routes.
    @app.post("/api/teams/from-group")
    async def promote_group_to_team(
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        raw_group_id = payload.get("group_id")
        if not isinstance(raw_group_id, str) or not raw_group_id.strip():
            raise HTTPException(status_code=422, detail="invalid_team_payload")
        group_id = raw_group_id.strip()
        group_registry = _require_group_registry()
        group = group_registry.get_group(group_id)
        if group is None:
            raise HTTPException(status_code=404, detail="group_not_found")
        if (group.team_id or "").strip() or _group_owned_by_other_team(group_id):
            raise HTTPException(status_code=409, detail="group_already_assigned")
        raw_name = payload.get("name")
        if raw_name is None:
            clean_name = (group.name or "").strip()
        elif isinstance(raw_name, str):
            clean_name = raw_name.strip() or (group.name or "").strip()
        else:
            raise HTTPException(status_code=422, detail="invalid_team_payload")
        try:
            team = registry.create_team(
                clean_name, actor=resolved_actor, group_id=group.id
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        avatar_registry = getattr(app.state, "avatar_registry", None)
        seen_avatar_ids: set[str] = set()
        copied_ids: list[str] = []
        for raw_avatar_id in group.avatar_ids or []:
            avatar_id = str(raw_avatar_id or "").strip()
            if not avatar_id or avatar_id in seen_avatar_ids:
                continue
            seen_avatar_ids.add(avatar_id)
            copied_ids.append(avatar_id)
        for index, avatar_id in enumerate(copied_ids):
            role_name = avatar_id
            if avatar_registry is not None:
                try:
                    avatar = avatar_registry.get_avatar(avatar_id)
                except Exception:
                    avatar = None
                avatar_name = str(getattr(avatar, "name", "") or "").strip()
                if avatar_name:
                    role_name = avatar_name
            try:
                registry.create_member(
                    team.id,
                    member_kind="agent",
                    avatar_id=avatar_id,
                    role_key=f"member_{index}",
                    role_name=role_name,
                    actor=resolved_actor,
                )
            except TeamRegistryError as exc:
                raise _team_http_error(exc)
        updated_group = group_registry.update_group(
            group.id, {"team_id": team.id, "group_kind": "main"}
        )
        if updated_group is None:
            updated_group = group
        return {"team": team.to_dict(), "group": updated_group.to_dict()}

    @app.get("/api/teams/{team_id}/groups")
    async def list_team_groups(
        team_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        team = registry.get_team(team_id)
        if team is None:
            raise HTTPException(status_code=404, detail="team_not_found")
        group_registry = _require_group_registry()
        matched = [
            entry
            for entry in group_registry.list_groups()
            if (entry.team_id or "").strip() == team_id
            or (team.group_id and entry.id == team.group_id)
        ]
        mains = [
            entry
            for entry in matched
            if entry.id == team.group_id or (entry.group_kind or "").strip() == "main"
        ]
        subs = [
            entry
            for entry in matched
            if not (
                entry.id == team.group_id
                or (entry.group_kind or "").strip() == "main"
            )
        ]
        mains.sort(key=lambda entry: entry.updated_at or "", reverse=True)
        subs.sort(key=lambda entry: entry.updated_at or "", reverse=True)
        return {"groups": [entry.to_dict() for entry in mains + subs]}

    @app.get("/api/teams/{team_id}/overview")
    async def get_team_overview(
        team_id: str,
        limit: int = Query(default=30),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        team = registry.get_team(team_id)
        if team is None:
            raise HTTPException(status_code=404, detail="team_not_found")

        degraded: list[str] = []

        def _degrade(partition: str) -> None:
            if partition not in degraded:
                degraded.append(partition)

        def _record_dict(record: Any) -> dict:
            if isinstance(record, dict):
                return dict(record)
            to_dict = getattr(record, "to_dict", None)
            if callable(to_dict):
                data = to_dict()
                return dict(data) if isinstance(data, dict) else {}
            return {}

        # Groups: same matching and main-first ordering as list_team_groups.
        groups_raw: list[dict] = []
        group_registry = getattr(app.state, "group_registry", None)
        if group_registry is None:
            _degrade("groups")
        else:
            try:
                matched = [
                    entry
                    for entry in group_registry.list_groups()
                    if (entry.team_id or "").strip() == team_id
                    or (team.group_id and entry.id == team.group_id)
                ]
                mains = [
                    entry
                    for entry in matched
                    if entry.id == team.group_id or (entry.group_kind or "").strip() == "main"
                ]
                subs = [
                    entry
                    for entry in matched
                    if not (
                        entry.id == team.group_id
                        or (entry.group_kind or "").strip() == "main"
                    )
                ]
                mains.sort(key=lambda entry: entry.updated_at or "", reverse=True)
                subs.sort(key=lambda entry: entry.updated_at or "", reverse=True)
                groups_raw = [_record_dict(entry) for entry in mains + subs]
            except Exception:
                groups_raw = []
                _degrade("groups")

        group_ids = [
            str(entry.get("id") or entry.get("group_id") or "").strip() for entry in groups_raw
        ]

        try:
            members = registry.list_members(team_id)
        except Exception:
            members = []
        member_count = len(members)
        member_avatar_ids = {
            str(m.avatar_id or "").strip()
            for m in members
            if getattr(m, "member_kind", "") == "agent"
            and str(m.avatar_id or "").strip()
        }

        work_items_by_group: dict[str, list[dict]] = {}
        try:
            work_store = get_work_item_store()
        except Exception:
            work_store = None
            _degrade("work_items")
        if work_store is not None:
            for gid in group_ids:
                if not gid:
                    continue
                try:
                    work_items_by_group[gid] = [
                        _record_dict(item) for item in work_store.list_items(gid)
                    ]
                except Exception:
                    work_items_by_group[gid] = []
                    _degrade("work_items")

        graph_runs_by_group: dict[str, list[dict]] = {}
        try:
            graph_store = get_default_store()
        except Exception:
            graph_store = None
            _degrade("graph_runs")
        if graph_store is not None:
            for gid in group_ids:
                if not gid:
                    continue
                try:
                    graph_runs_by_group[gid] = [
                        _record_dict(run) for run in graph_store.list_by_group_id(gid)
                    ]
                except Exception:
                    graph_runs_by_group[gid] = []
                    _degrade("graph_runs")

        try:
            flow_runs = [_record_dict(run) for run in FlowStore(registry).list_runs(team_id)]
        except Exception:
            flow_runs = []
            _degrade("flow_runs")

        sessions: list[dict] = []
        session_manager = getattr(app.state, "session_manager", None)
        if session_manager is None:
            _degrade("sessions")
        else:
            try:
                raw_sessions = await run_in_persist_pool(session_manager.list_sessions, None)
                sessions = [_record_dict(s) if not isinstance(s, dict) else dict(s) for s in (raw_sessions or [])]
            except Exception:
                sessions = []
                _degrade("sessions")

        active_agents_by_session: dict[str, list[str]] = {}
        dispatchers = getattr(app.state, "group_dispatchers", None)
        if dispatchers is not None:
            for session in sessions:
                if str(session.get("execution_state") or "").strip() != "running":
                    continue
                sid = str(session.get("session_id") or "").strip()
                if not sid:
                    continue
                try:
                    dispatcher = dispatchers.get(sid)
                except Exception:
                    continue
                if dispatcher is None:
                    continue
                try:
                    snapshot = dispatcher.active_snapshot()
                except Exception:
                    continue
                agents = snapshot.get("active_agents") if isinstance(snapshot, dict) else None
                if agents:
                    active_agents_by_session[sid] = [
                        str(agent).strip() for agent in agents if str(agent or "").strip()
                    ]

        artifacts: list[dict] = []
        artifact_registry = getattr(app.state, "artifact_registry", None)
        if artifact_registry is None:
            _degrade("artifacts")
        else:
            try:
                artifacts = [
                    _record_dict(record) for record in artifact_registry.list_artifacts(team_id)
                ]
            except Exception:
                artifacts = []
                _degrade("artifacts")

        execution_evidence_by_session: dict[str, bool] = {}
        sessions_root = (
            getattr(session_manager, "_sessions_root", None)
            if session_manager is not None
            else None
        )
        if sessions_root:
            root_path = Path(str(sessions_root))
            for session in sessions:
                is_running = (
                    str(session.get("execution_state") or "").strip() == "running"
                )
                is_member_expert = (
                    str(session.get("avatar_id") or "").strip() in member_avatar_ids
                )
                if not (is_running or is_member_expert):
                    continue
                sid = str(
                    session.get("session_id") or session.get("id") or ""
                ).strip()
                if not sid:
                    continue
                evidence = False
                try:
                    observations_path = (
                        root_path / sid / "tool_call_observations.json"
                    )
                    if observations_path.is_file():
                        parsed = json.loads(
                            observations_path.read_text(encoding="utf-8")
                        )
                        if isinstance(parsed, list) and parsed:
                            evidence = True
                except Exception:
                    evidence = False
                if not evidence:
                    try:
                        runs_dir = root_path / sid / "subagent_runs"
                        if runs_dir.is_dir() and any(
                            entry.is_file() for entry in runs_dir.glob("*.json")
                        ):
                            evidence = True
                    except Exception:
                        evidence = False
                execution_evidence_by_session[sid] = evidence

        team_dict = _record_dict(team)

        # Message previews: read only the latest session tail per group,
        # assistant, and member. Failures stay silent and never degrade.
        group_previews: dict[str, dict[str, Any]] = {}
        assistant_preview: dict[str, Any] | None = None
        member_previews: dict[str, dict[str, Any]] = {}
        if sessions_root:
            previews_root = Path(str(sessions_root))

            def _session_updated_ts(sess: dict) -> float:
                return _to_ts(sess.get("updated_at", sess.get("updated_at_ts")))

            def _latest_session_for_avatar(avatar_id: str) -> dict | None:
                candidates = [
                    sess
                    for sess in sessions
                    if str(sess.get("avatar_id") or "").strip() == avatar_id
                ]
                if not candidates:
                    return None
                return max(candidates, key=_session_updated_ts)

            def _preview_entry_for_session(sess: dict) -> dict[str, Any]:
                sid = str(sess.get("session_id") or sess.get("id") or "").strip()
                tail = _read_session_tail_preview(previews_root, sid) if sid else {}
                ts = _to_ts(tail.get("ts")) or _session_updated_ts(sess)
                return {
                    "sender": str(tail.get("sender") or ""),
                    "preview": str(tail.get("preview") or ""),
                    "ts": ts,
                    "last_activity_ts": ts,
                    "running": str(sess.get("execution_state") or "").strip() == "running",
                }

            for gid in group_ids:
                clean_gid = str(gid or "").strip()
                if not clean_gid:
                    continue
                group_session = _latest_session_for_avatar(f"group:{clean_gid}")
                if group_session is None:
                    continue
                group_previews[clean_gid] = _preview_entry_for_session(group_session)

            assistant_session = _latest_session_for_avatar(f"team-pm:{team_id}")
            assistant_info: dict = {}
            raw_assistant_info = team_dict.get("assistant")
            if isinstance(raw_assistant_info, dict):
                assistant_info = raw_assistant_info
            else:
                attr_assistant = getattr(team, "assistant", None)
                if isinstance(attr_assistant, dict):
                    assistant_info = attr_assistant
            assistant_sid = str(assistant_info.get("session_id") or "").strip()
            if assistant_session is None and assistant_sid:
                for sess in sessions:
                    if str(sess.get("session_id") or sess.get("id") or "").strip() == assistant_sid:
                        assistant_session = sess
                        break
            if assistant_session is not None:
                assistant_preview = _preview_entry_for_session(assistant_session)
            elif assistant_sid:
                tail = _read_session_tail_preview(previews_root, assistant_sid)
                if tail:
                    assistant_preview = {
                        "preview": str(tail.get("preview") or ""),
                        "last_activity_ts": _to_ts(tail.get("ts")),
                        "running": False,
                    }

            for aid in member_avatar_ids:
                member_session = _latest_session_for_avatar(aid)
                if member_session is None:
                    continue
                member_previews[aid] = _preview_entry_for_session(member_session)

        overview = build_team_overview(
            team=team_dict,
            groups=groups_raw,
            work_items_by_group=work_items_by_group,
            flow_runs=flow_runs,
            graph_runs_by_group=graph_runs_by_group,
            sessions=sessions,
            artifacts=artifacts,
            degraded=degraded,
            limit=limit,
            member_count=member_count,
            active_agents_by_session=active_agents_by_session,
            execution_evidence_by_session=execution_evidence_by_session,
            member_avatar_ids=member_avatar_ids,
            group_previews=group_previews,
            assistant_preview=assistant_preview,
            member_previews=member_previews,
        )

        avatar_registry = getattr(app.state, "avatar_registry", None)
        name_cache: dict[str, str] = {}

        def _display_name(kind: str, oid: str) -> str:
            oid = str(oid or "").strip()
            if oid == "__meta__" or kind == "meta":
                return "组长"
            if kind == "human":
                return "我"
            if not oid:
                return ""
            if oid in name_cache:
                return name_cache[oid]
            resolved = oid
            if avatar_registry is not None:
                try:
                    avatar = avatar_registry.get_avatar(oid)
                except Exception:
                    avatar = None
                if isinstance(avatar, dict):
                    candidate = str(avatar.get("name") or "").strip()
                else:
                    candidate = str(getattr(avatar, "name", "") or "").strip()
                if candidate:
                    resolved = candidate
            name_cache[oid] = resolved
            return resolved

        for task in overview.get("tasks") or []:
            task["owner_name"] = _display_name(
                str(task.get("owner_kind") or ""), str(task.get("owner_id") or "")
            )
            task["initiator_name"] = _display_name(
                str(task.get("initiator_kind") or ""), str(task.get("initiator_id") or "")
            )
        for task in overview.get("running_tasks") or []:
            task["owner_name"] = _display_name(
                str(task.get("owner_kind") or ""), str(task.get("owner_id") or "")
            )
            task["initiator_name"] = _display_name(
                str(task.get("initiator_kind") or ""), str(task.get("initiator_id") or "")
            )
        for group in overview.get("groups") or []:
            for agent in group.get("running_agents") or []:
                agent["avatar_name"] = _display_name("avatar", str(agent.get("agent_id") or ""))
        return overview

    @app.post("/api/teams/{team_id}/groups")
    async def create_team_group(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        team = registry.get_team(team_id)
        if team is None:
            raise HTTPException(status_code=404, detail="team_not_found")
        if resolved_actor != team.created_by:
            raise HTTPException(status_code=403, detail="mentor_permission_denied")
        raw_avatar_ids = payload.get("avatar_ids", [])
        if not isinstance(raw_avatar_ids, list) or any(
            not isinstance(item, str) for item in raw_avatar_ids
        ):
            raise HTTPException(status_code=422, detail="invalid_team_payload")
        try:
            members = registry.list_members(team_id)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        role_name_by_avatar: dict[str, str] = {}
        valid_avatar_ids: set[str] = set()
        for member in members:
            if member.member_kind != "agent":
                continue
            aid = (member.avatar_id or "").strip()
            if not aid:
                continue
            valid_avatar_ids.add(aid)
            if aid not in role_name_by_avatar:
                role_name_by_avatar[aid] = (
                    (member.role_name or "").strip() or aid
                )
        clean_ids: list[str] = []
        seen_ids: set[str] = set()
        for raw_id in raw_avatar_ids:
            aid = raw_id.strip()
            if aid not in valid_avatar_ids:
                raise HTTPException(status_code=422, detail="invalid_team_payload")
            if aid not in seen_ids:
                seen_ids.add(aid)
                clean_ids.append(aid)
        raw_name = payload.get("name")
        if raw_name is None:
            clean_name = ""
        elif isinstance(raw_name, str):
            clean_name = raw_name.strip()
        else:
            raise HTTPException(status_code=422, detail="invalid_team_payload")
        if not clean_name:
            if clean_ids:
                role_names = [role_name_by_avatar[aid] for aid in clean_ids]
                clean_name = " · ".join(role_names[:3])
            else:
                clean_name = f"{team.name} · 专题讨论"
        group_registry = _require_group_registry()
        group = group_registry.create_group(
            name=clean_name,
            avatar_ids=clean_ids,
            routing="intelligent",
            team_id=team.id,
            group_kind="sub",
        )
        return {"group": group.to_dict()}

    @app.post("/api/teams/{team_id}/groups/adopt")
    async def adopt_group_to_team(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        team = registry.get_team(team_id)
        if team is None:
            raise HTTPException(status_code=404, detail="team_not_found")
        if resolved_actor != team.created_by:
            raise HTTPException(status_code=403, detail="mentor_permission_denied")
        raw_group_id = payload.get("group_id")
        if not isinstance(raw_group_id, str) or not raw_group_id.strip():
            raise HTTPException(status_code=422, detail="invalid_team_payload")
        group_id = raw_group_id.strip()
        group_registry = _require_group_registry()
        group = group_registry.get_group(group_id)
        if group is None:
            raise HTTPException(status_code=404, detail="group_not_found")
        existing_team_id = (group.team_id or "").strip()
        if (existing_team_id and existing_team_id != team_id) or (
            _group_owned_by_other_team(group_id, skip_team_id=team_id)
        ):
            raise HTTPException(status_code=409, detail="group_already_assigned")
        group_kind = "main" if team.group_id == group_id else "sub"
        updated_group = group_registry.update_group(
            group_id, {"team_id": team_id, "group_kind": group_kind}
        )
        if updated_group is None:
            raise HTTPException(status_code=404, detail="group_not_found")
        return {"group": updated_group.to_dict()}

    @app.post("/api/teams/{team_id}/ensure-group")
    async def ensure_team_group(
        team_id: str,
        payload: Optional[dict[str, Any]] = None,
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        team = registry.get_team(team_id)
        if team is None:
            raise HTTPException(status_code=404, detail="team_not_found")
        if resolved_actor != team.created_by:
            raise HTTPException(status_code=403, detail="mentor_permission_denied")
        group_registry = getattr(app.state, "group_registry", None)
        if group_registry is None:
            raise HTTPException(status_code=503, detail="group_registry_unavailable")
        existing = group_registry.get_group(team.group_id) if team.group_id else None
        if existing is not None:
            if not (existing.team_id or "").strip():
                updated_existing = group_registry.update_group(
                    existing.id, {"team_id": team.id, "group_kind": "main"}
                )
                if updated_existing is not None:
                    existing = updated_existing
            return {"team": team.to_dict(), "group": existing.to_dict()}
        members = registry.list_members(team_id)
        avatar_ids: list[str] = []
        seen: set[str] = set()
        for member in members:
            aid = (member.avatar_id or "").strip()
            if member.member_kind == "agent" and aid and aid not in seen:
                seen.add(aid)
                avatar_ids.append(aid)
        group = group_registry.create_group(
            name=team.name,
            avatar_ids=avatar_ids,
            routing="intelligent",
            team_id=team.id,
            group_kind="main",
        )
        try:
            team = registry.update_team(team_id, {"group_id": group.id}, actor=resolved_actor)
        except TeamRegistryError as exc:
            group_registry.delete_group(group.id)
            raise _team_http_error(exc)
        return {"team": team.to_dict(), "group": group.to_dict()}

    @app.get("/api/teams/{team_id}")
    async def get_team(
        team_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        team = registry.get_team(team_id)
        if team is None:
            raise HTTPException(status_code=404, detail="team_not_found")
        try:
            members = registry.list_members(team_id)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {
            "team": team.to_dict(),
            "members": [m.to_dict() for m in members],
        }

    @app.patch("/api/teams/{team_id}")
    async def update_team(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        patch = {k: v for k, v in payload.items() if k != "actor"}
        resolved_actor = _resolve_actor(payload, actor)
        try:
            team = registry.update_team(team_id, patch, actor=resolved_actor)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        if "name" in patch and team.group_id:
            group_registry = getattr(app.state, "group_registry", None)
            if group_registry is not None and group_registry.get_group(team.group_id) is not None:
                group_registry.update_group(team.group_id, {"name": team.name})
        return {"team": team.to_dict()}

    @app.delete("/api/teams/{team_id}")
    async def delete_team(
        team_id: str,
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(None, actor)
        try:
            registry.delete_team(team_id, actor=resolved_actor)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {"ok": True}

    @app.get("/api/teams/{team_id}/members")
    async def list_team_members(
        team_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            members = registry.list_members(team_id)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {"members": [m.to_dict() for m in members]}

    @app.post("/api/teams/{team_id}/members")
    async def create_team_member(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        kwargs = {k: v for k, v in payload.items() if k != "actor"}
        kwargs["actor"] = resolved_actor
        try:
            member = registry.create_member(team_id, **kwargs)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        if member.member_kind == "agent":
            _sync_bound_group_members(team_id)
        return {"member": member.to_dict()}

    @app.patch("/api/teams/{team_id}/members/{member_id}")
    async def update_team_member(
        team_id: str,
        member_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        patch = {k: v for k, v in payload.items() if k != "actor"}
        sync_to_avatar = bool(patch.pop("sync_to_avatar", None) is True)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            member, avatar_sync = publish_member_card(
                registry,
                team_id,
                member_id,
                patch,
                actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
                sync_to_avatar=sync_to_avatar,
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        body: dict[str, Any] = {"member": member.to_dict()}
        if avatar_sync is not None:
            body["avatar_sync"] = avatar_sync
        return body

    @app.get("/api/teams/{team_id}/members/{member_id}/card/diff")
    async def diff_team_member_card(
        team_id: str,
        member_id: str,
        version: int = Query(...),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            return registry.diff_card(team_id, member_id, version)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.post("/api/teams/{team_id}/members/{member_id}/card/rollback")
    async def rollback_team_member_card(
        team_id: str,
        member_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        unknown_fields = sorted(
            (
                k
                for k in payload
                if k not in {"version", "actor", "sync_to_avatar"}
            ),
            key=str,
        )
        sync_to_avatar = bool(payload.get("sync_to_avatar") is True)
        version = payload.get("version")
        resolved_actor = _resolve_actor(payload, actor)
        try:
            member, avatar_sync = rollback_member_card(
                registry,
                team_id,
                member_id,
                version,
                actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
                unknown_fields=unknown_fields,
                sync_to_avatar=sync_to_avatar,
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {"member": member.to_dict(), "avatar_sync": avatar_sync}

    @app.delete("/api/teams/{team_id}/members/{member_id}")
    async def delete_team_member(
        team_id: str,
        member_id: str,
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(None, actor)
        try:
            registry.delete_member(team_id, member_id, actor=resolved_actor)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        _sync_bound_group_members(team_id)
        return {"ok": True}

    @app.get("/api/teams/{team_id}/assistant")
    async def get_team_assistant(
        team_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            return {"assistant": registry.get_assistant(team_id)}
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.put("/api/teams/{team_id}/assistant")
    async def update_team_assistant(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        body = {k: v for k, v in payload.items() if k != "actor"}
        resolved_actor = _resolve_actor(payload, actor)
        try:
            registry.update_assistant(team_id, body, actor=resolved_actor)
            return {"assistant": registry.get_assistant(team_id)}
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.post("/api/teams/{team_id}/assistant/propose")
    async def propose_team_roles_route(
        team_id: str,
        payload: dict[str, Any],
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        unknown_fields = sorted(
            (k for k in payload if k not in {"repo_path", "goal", "actor"}), key=str
        )
        try:
            return {
                "roles": propose_team_roles(
                    registry, team_id, payload, unknown_fields=unknown_fields
                )
            }
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.post("/api/teams/{team_id}/assistant/apply")
    async def apply_team_roles_route(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            members = apply_team_roles(
                registry,
                team_id,
                payload,
                actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        _sync_bound_group_members(team_id)
        return {"members": [m.to_dict() for m in members]}

    @app.post("/api/teams/{team_id}/assistant/session")
    async def create_team_assistant_session(
        team_id: str,
        payload: Optional[dict[str, Any]] = None,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        team = registry.get_team(team_id)
        if team is None:
            raise HTTPException(status_code=404, detail="team_not_found")
        assistant_name = (
            str((team.assistant or {}).get("name") or DEFAULT_ASSISTANT_NAME).strip()
            or DEFAULT_ASSISTANT_NAME
        )
        manager = getattr(app.state, "session_manager", None)
        if manager is None:
            raise HTTPException(status_code=503, detail="session_manager_unavailable")
        existing_sid = str((team.assistant or {}).get("session_id") or "").strip()
        if existing_sid and manager.get(existing_sid, touch=False) is not None:
            return {
                "ok": True,
                "session_id": existing_sid,
                "assistant_name": assistant_name,
                "created": False,
            }
        managed = manager.create()
        managed.avatar_id = f"team-pm:{team_id}"
        managed.avatar_name = assistant_name
        managed.session_name = f"{team.name} · {assistant_name}"
        try:
            managed.studio_session.bound_avatar_id = managed.avatar_id
            managed.studio_session.avatar_id = managed.avatar_id
        except Exception:
            pass
        managed.studio_session.chat_history = build_project_onboarding_messages(
            team, assistant_name
        )
        await manager.persist_async(managed.session_id)
        try:
            registry.update_assistant(
                team_id,
                {"name": assistant_name, "session_id": managed.session_id},
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {
            "ok": True,
            "session_id": managed.session_id,
            "assistant_name": assistant_name,
            "created": True,
        }

    @app.post("/api/teams/{team_id}/invites")
    async def create_team_invite(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            return create_invite(registry, team_id, payload, actor=resolved_actor)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.get("/api/teams/{team_id}/invites")
    async def list_team_invites(
        team_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            return {"invites": list_invites(registry, team_id)}
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.delete("/api/teams/{team_id}/invites/{invite_id}")
    async def revoke_team_invite(
        team_id: str,
        invite_id: str,
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(None, actor)
        try:
            revoke_invite(registry, team_id, invite_id, actor=resolved_actor)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {"ok": True}

    @app.post("/api/teams/invites/accept")
    async def accept_team_invite(
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            return accept_invite(registry, payload, actor=resolved_actor)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.get("/api/teams/{team_id}/bundle")
    async def export_team_bundle_route(
        team_id: str,
        response: Response,
        actor: str | None = Query(default=None),
        download: int = Query(default=0),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(None, actor)
        try:
            document = export_team_bundle(registry, team_id, actor=resolved_actor)
            if download == 1:
                exported_at = datetime.fromisoformat(document["exported_at"])
                file_name = f"agx-team-bundle-{team_id}-{exported_at:%Y%m%d}.json"
                append_audit(
                    registry,
                    team_id,
                    event="bundle_downloaded",
                    actor=resolved_actor,
                    detail={"team_id": team_id, "file_name": file_name},
                )
                response.headers["Content-Disposition"] = (
                    f'attachment; filename="{file_name}"'
                )
            else:
                append_audit(
                    registry,
                    team_id,
                    event="bundle_exported",
                    actor=resolved_actor,
                    detail={
                        "team_id": team_id,
                        "members": len(document["members"]),
                        "flows": len(document["flows"]),
                        "redacted": len(document["redacted"]),
                    },
                )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return document

    @app.post("/api/teams/bundles")
    async def import_team_bundle_route(
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            return import_team_bundle(
                registry,
                payload,
                actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
