#!/usr/bin/env python3
"""Studio HTTP routes for the team artifact space (``/api/teams/{team_id}/artifacts*``).

Registered only while ``AGX_TEAM_SPACE`` is on. Every route checks the desktop
token first; reads are open, ``POST`` is limited to the team creator.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Optional
from urllib.parse import quote

from fastapi import Body, FastAPI, Header, HTTPException, Query, Response

from agenticx.flow.store import FlowNotFoundError, FlowStorageCorruptError, FlowStore
from agenticx.studio.team_routes import _resolve_actor, _team_http_error
from agenticx.team.artifacts import (
    ARTIFACT_MIME_RE,
    ArtifactContentNotFoundError,
    ArtifactNotFoundError,
    ArtifactPathError,
    ArtifactPayloadError,
    ArtifactRegistry,
    ArtifactStorageCorruptError,
    artifact_view,
    filter_artifacts,
    find_artifact,
    validate_artifact_payload,
)
from agenticx.team.registry import Team, TeamPermissionDeniedError, TeamRegistry, TeamRegistryError

# 写入侧目录围栏在登记时才触发，接口按请求体校验失败的形状返回这条消息。
_ESCAPING_PATH_MESSAGE = "path must resolve inside the team artifact space"


def register_artifact_routes(
    app: FastAPI,
    *,
    registry: TeamRegistry,
    check_token: Callable[[Optional[str]], None],
) -> None:
    """Attach /api/teams/{team_id}/artifacts* routes. 只在 AGX_TEAM_SPACE 开启时由 server.py 调用。"""
    if getattr(app.state, "_artifact_routes_registered", False):
        return
    app.state._artifact_routes_registered = True

    # 与流程运行器共用同一个 ArtifactRegistry 实例，也就是共用同一把索引锁。
    artifacts = getattr(app.state, "artifact_registry", None)
    if artifacts is None:
        artifacts = ArtifactRegistry(registry.root)
        app.state.artifact_registry = artifacts
    store = getattr(app.state, "flow_store", None)
    if store is None:
        store = FlowStore(registry)

    @app.get("/api/teams/{team_id}/artifacts")
    async def list_artifacts(
        team_id: str,
        source_kind: str = Query(default=""),
        source_run: str = Query(default=""),
        source_member: str = Query(default=""),
        source_session: str = Query(default=""),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _require_team(registry, team_id)
        try:
            records = artifacts.list_artifacts(team_id)
            selected = filter_artifacts(
                records,
                source_kind=source_kind.strip(),
                source_run=source_run.strip(),
                source_member=source_member.strip(),
                source_session=source_session.strip(),
            )
        except (ArtifactPayloadError, ArtifactStorageCorruptError) as exc:
            raise _artifact_http_error(exc) from exc
        return {"artifacts": [artifact_view(record, records) for record in selected]}

    @app.post("/api/teams/{team_id}/artifacts")
    async def upload_artifact(
        team_id: str,
        # 请求体不限定为 JSON 对象：数组、字符串等交给 validate_artifact_payload 统一报 422。
        payload: Any = Body(default=None),
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        team = _require_team(registry, team_id)
        resolved_actor = _resolve_actor(payload, actor)
        if resolved_actor != team.created_by:
            raise _team_http_error(TeamPermissionDeniedError("mentor_permission_denied"))
        try:
            data = validate_artifact_payload(payload)
            _check_source(registry, store, team_id, data)
            record = artifacts.register_artifact(
                team_id,
                path=data["path"],
                title=data["title"],
                content=data["content"],
                source_kind=data["source_kind"],
                source_run=data["source_run"],
                source_member=data["source_member"],
                source_session=data["source_session"],
                mime=data["mime"],
            )
            records = artifacts.list_artifacts(team_id)
        except ArtifactPathError as exc:
            raise _artifact_http_error(ArtifactPayloadError([_ESCAPING_PATH_MESSAGE])) from exc
        except (
            TeamRegistryError,
            ArtifactPayloadError,
            ArtifactStorageCorruptError,
            FlowStorageCorruptError,
        ) as exc:
            raise _artifact_http_error(exc) from exc
        return {"artifact": artifact_view(record, records)}

    @app.get("/api/teams/{team_id}/artifacts/{artifact_id}")
    async def get_artifact(
        team_id: str,
        artifact_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _require_team(registry, team_id)
        try:
            records = artifacts.list_artifacts(team_id)
            record = find_artifact(records, artifact_id)
        except (ArtifactNotFoundError, ArtifactStorageCorruptError) as exc:
            raise _artifact_http_error(exc) from exc
        return {"artifact": artifact_view(record, records)}

    @app.get("/api/teams/{team_id}/artifacts/{artifact_id}/content")
    async def download_artifact(
        team_id: str,
        artifact_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> Response:
        check_token(x_agx_desktop_token)
        _require_team(registry, team_id)
        try:
            record, data = artifacts.read_artifact_content(team_id, artifact_id)
        except (ArtifactNotFoundError, ArtifactContentNotFoundError, ArtifactStorageCorruptError) as exc:
            raise _artifact_http_error(exc) from exc
        # 只针对手工改过的索引：不合法的 mime 不能进响应头。
        media_type = record.mime if ARTIFACT_MIME_RE.fullmatch(record.mime) else "application/octet-stream"
        return Response(
            content=data,
            media_type=media_type,
            headers={
                "Content-Disposition": _content_disposition(record.path),
                "X-Content-Type-Options": "nosniff",
            },
        )


def _require_team(registry: TeamRegistry, team_id: str) -> Team:
    team = registry.get_team(team_id)
    if team is None:
        raise HTTPException(status_code=404, detail="team_not_found")
    return team


def _check_source(registry: TeamRegistry, store: FlowStore, team_id: str, data: Dict[str, Any]) -> None:
    errors = []
    if data["source_run"]:
        try:
            run = store.get_run(data["source_run"])
        except FlowNotFoundError:
            run = None
        # get_run 会遍历全部团队目录，所以还要确认运行记录属于本团队。
        if run is None or run.team_id != team_id:
            errors.append("source_run not found")
    if data["source_member"]:
        member_ids = {member.member_id for member in registry.list_members(team_id)}
        if data["source_member"] not in member_ids:
            errors.append("source_member not found")
    if errors:
        raise ArtifactPayloadError(errors)


def _content_disposition(path: str) -> str:
    name = path.rsplit("/", 1)[-1]
    return f"attachment; filename*=UTF-8''{quote(name, safe='')}"


def _artifact_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, TeamRegistryError):
        return _team_http_error(exc)
    if isinstance(exc, ArtifactPayloadError):
        return HTTPException(status_code=422, detail={"code": exc.code, "errors": exc.errors})
    if isinstance(exc, (ArtifactNotFoundError, ArtifactContentNotFoundError)):
        return HTTPException(status_code=404, detail=exc.code)
    if isinstance(exc, (ArtifactStorageCorruptError, FlowStorageCorruptError)):
        return HTTPException(status_code=500, detail="flow_storage_corrupt")
    raise HTTPException(status_code=400, detail="artifact_error")
