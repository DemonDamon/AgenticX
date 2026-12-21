#!/usr/bin/env python3
"""Studio HTTP routes for teams and team members.

Author: Damon Li
"""

from __future__ import annotations

import os
from datetime import datetime
from typing import Any, Callable, Optional

from fastapi import FastAPI, Header, HTTPException, Query, Response

from agenticx.team.registry import (
    DEFAULT_ACTOR,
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
from agenticx.team.bundle import BundleImportError, export_team_bundle, import_team_bundle
from agenticx.team.invites import (
    InviteAcceptError,
    InviteExpiredError,
    InviteNotFoundError,
    accept_invite,
    create_invite,
    list_invites,
    revoke_invite,
)


def team_space_enabled() -> bool:
    raw = os.environ.get("AGX_TEAM_SPACE", "").strip().lower()
    return raw not in {"0", "false"}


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
            group = group_registry.create_group(name=team.name, avatar_ids=[], routing="intelligent")
            try:
                team = registry.update_team(team.id, {"group_id": group.id}, actor=resolved_actor)
            except TeamRegistryError as exc:
                group_registry.delete_group(group.id)
                raise _team_http_error(exc)
        return {"team": team.to_dict()}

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
            return {"team": team.to_dict(), "group": existing.to_dict()}
        members = registry.list_members(team_id)
        avatar_ids: list[str] = []
        seen: set[str] = set()
        for member in members:
            aid = (member.avatar_id or "").strip()
            if member.member_kind == "agent" and aid and aid not in seen:
                seen.add(aid)
                avatar_ids.append(aid)
        group = group_registry.create_group(name=team.name, avatar_ids=avatar_ids, routing="intelligent")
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
        resolved_actor = _resolve_actor(payload, actor)
        try:
            member, avatar_sync = publish_member_card(
                registry,
                team_id,
                member_id,
                patch,
                actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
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
            (k for k in payload if k not in {"version", "actor"}), key=str
        )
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
