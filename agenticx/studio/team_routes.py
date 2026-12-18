#!/usr/bin/env python3
"""Studio HTTP routes for teams and team members.

Author: Damon Li
"""

from __future__ import annotations

import os
from typing import Any, Callable, Optional

from fastapi import FastAPI, Header, HTTPException, Query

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

    @app.post("/api/teams")
    async def create_team(
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        kwargs = {k: v for k, v in payload.items() if k != "actor"}
        kwargs["actor"] = resolved_actor
        name = kwargs.pop("name", None)
        try:
            team = registry.create_team(name, **kwargs)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {"team": team.to_dict()}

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
        return {"members": [m.to_dict() for m in members]}
