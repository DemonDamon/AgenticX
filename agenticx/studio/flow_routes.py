"""Studio HTTP routes for team flows and flow runs (``/api/flows*``).

Registered only while ``AGX_TEAM_SPACE`` is on. Every route checks the desktop
token first and converts store / runner errors with :func:`_flow_http_error`.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Any, Callable, List, Optional

from fastapi import FastAPI, Header, HTTPException, Query

from agenticx.flow.compose import compose_flow
from agenticx.flow.github_events import GitHubEvents, GitHubUnavailable, validate_github
from agenticx.flow.store import (
    FlowError,
    FlowNotFoundError,
    FlowPermissionDeniedError,
    FlowRunLimitError,
    FlowRunNotActiveError,
    FlowRunNotWaitingError,
    FlowStorageCorruptError,
    FlowValidationError,
)
from agenticx.studio.team_routes import _resolve_actor, _team_http_error
from agenticx.team.registry import Team, TeamRegistry, TeamRegistryError

FLOW_COMMENT_MAX = 2000
FLOW_FIELDS = {"team_id", "name", "definition", "description", "actor", "github"}
RUN_START_FIELDS = {"team_id", "actor", "trigger_type"}
DECISION_FIELDS = {"approved", "comment", "actor"}


def register_flow_routes(
    app: FastAPI,
    *,
    registry: TeamRegistry,
    check_token: Callable[[Optional[str]], None],
) -> None:
    """Attach /api/flows* routes. 只在 AGX_TEAM_SPACE 开启时由 server.py 调用。"""
    if getattr(app.state, "_flow_routes_registered", False):
        return
    app.state._flow_routes_registered = True

    from agenticx.flow.executor import AvatarStepExecutor
    from agenticx.flow.runner import FlowRunner
    from agenticx.flow.store import FlowStore
    from agenticx.team.artifacts import ArtifactRegistry

    store = FlowStore(registry)
    artifacts = ArtifactRegistry(registry.root)
    executor = AvatarStepExecutor(registry, avatar_registry=getattr(app.state, "avatar_registry", None))
    runner = FlowRunner(store, executor, artifacts)
    app.state.flow_store = store
    app.state.artifact_registry = artifacts
    app.state.flow_runner = runner
    runner.recover_interrupted_runs()

    github = GitHubEvents(runner)
    app.state.flow_github = github
    studio_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def flow_lifespan(application: FastAPI):
        async with studio_lifespan(application) as state:
            try:
                await github.restore()
                yield state
            finally:
                await github.stop()

    app.router.lifespan_context = flow_lifespan

    # 注册顺序固定：/api/flows/runs 必须先于 /api/flows/{flow_id}，否则会被当成 flow_id 为 "runs"。
    @app.get("/api/flows/runs")
    async def list_team_runs(
        team_id: Optional[str] = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _require_team_id(team_id)
        _require_team(registry, team_id)
        try:
            return {"runs": [run.to_dict() for run in store.list_runs(team_id)]}
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc

    @app.get("/api/flows/runs/{run_id}")
    async def get_run(run_id: str, x_agx_desktop_token: str | None = Header(default=None)) -> dict:
        check_token(x_agx_desktop_token)
        try:
            return {"run": store.get_run(run_id).to_dict()}
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc

    @app.post("/api/flows/runs/{run_id}/decision")
    async def decide_run(
        run_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        errors = _decision_errors(payload)
        if errors:
            raise _flow_http_error(FlowValidationError("invalid_flow_payload", errors))
        resolved_actor = _resolve_actor(payload, actor)
        try:
            run = runner.decide(
                run_id,
                approved=payload["approved"],
                comment=payload.get("comment", ""),
                actor=resolved_actor,
            )
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc
        return {"run": run.to_dict()}

    @app.post("/api/flows/runs/{run_id}/cancel")
    async def cancel_run(
        run_id: str,
        payload: Optional[dict[str, Any]] = None,
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            run = store.get_run(run_id)
            team = registry.get_team(run.team_id)
            team_created_by = team.created_by if team is not None else None
            if resolved_actor != team_created_by and resolved_actor != run.created_by:
                raise FlowPermissionDeniedError
            cancelled = runner.cancel(run_id)
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc
        return {"run": cancelled.to_dict()}

    @app.get("/api/flows")
    async def list_flows(
        team_id: Optional[str] = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _require_team_id(team_id)
        _require_team(registry, team_id)
        try:
            return {"flows": [github.describe(flow) for flow in store.list_flows(team_id)]}
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc

    @app.post("/api/flows/compose")
    async def compose_draft(
        payload: dict[str, Any],
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        errors = _unknown_field_errors(payload, {"team_id", "description", "agent_ids", "actor"})
        if errors:
            raise _flow_http_error(FlowValidationError("invalid_flow_payload", errors))
        team_id = payload.get("team_id")
        _require_team_id(team_id)
        try:
            return await asyncio.to_thread(
                compose_flow, registry, team_id, payload.get("description"),
                payload.get("agent_ids", []), _resolve_actor(payload, None),
            )
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc

    @app.post("/api/flows")
    async def create_flow(
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        errors = _unknown_field_errors(payload, FLOW_FIELDS)
        if errors is None and not _has_text(payload, "team_id"):
            errors = ["team_id is required"]
        if errors is None and "definition" not in payload:
            errors = ["definition is required"]
        if errors is not None:
            raise _flow_http_error(FlowValidationError("invalid_flow_payload", errors))
        team_id = payload["team_id"]
        team = _require_team(registry, team_id)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            config = None
            baseline = None
            if "github" in payload:
                if resolved_actor != team.created_by:
                    raise FlowPermissionDeniedError
                config = validate_github(payload["github"])
                baseline = await github.baseline(config)
            flow = store.create_flow(
                team_id,
                name=payload.get("name"),
                definition=payload.get("definition"),
                description=payload.get("description", ""),
                actor=resolved_actor,
                github=config,
                github_baseline=baseline,
            )
            if config is not None:
                try:
                    github.watch(flow)
                except GitHubUnavailable:
                    store.delete_flow(team_id, flow.flow_id, actor=resolved_actor)
                    raise
        except GitHubUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc
        return {"flow": flow.to_dict()}

    @app.get("/api/flows/{flow_id}")
    async def get_flow(
        flow_id: str,
        team_id: Optional[str] = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _require_team_id(team_id)
        _require_team(registry, team_id)
        try:
            return {"flow": github.describe(store.get_flow(team_id, flow_id))}
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc

    @app.patch("/api/flows/{flow_id}")
    async def update_flow(
        flow_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        if not _has_text(payload, "team_id"):
            raise _flow_http_error(FlowValidationError("invalid_flow_payload", ["team_id is required"]))
        team_id = payload["team_id"]
        _require_team(registry, team_id)
        resolved_actor = _resolve_actor(payload, actor)
        patch = {key: value for key, value in payload.items() if key not in ("team_id", "actor")}
        try:
            flow = store.update_flow(team_id, flow_id, patch, actor=resolved_actor)
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc
        return {"flow": flow.to_dict()}

    @app.delete("/api/flows/{flow_id}")
    async def delete_flow(
        flow_id: str,
        team_id: Optional[str] = Query(default=None),
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _require_team_id(team_id)
        _require_team(registry, team_id)
        resolved_actor = _resolve_actor(None, actor)
        try:
            store.delete_flow(team_id, flow_id, actor=resolved_actor)
            github.forget(team_id, flow_id)
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc
        return {"ok": True}

    @app.post("/api/flows/{flow_id}/runs")
    async def start_run(
        flow_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        errors = _unknown_field_errors(payload, RUN_START_FIELDS)
        if errors is None and not _has_text(payload, "team_id"):
            errors = ["team_id is required"]
        trigger_type = payload.get("trigger_type", "manual")
        if errors is None and trigger_type not in ("manual", "schedule"):
            errors = ["trigger_type must be manual or schedule"]
        if errors is not None:
            raise _flow_http_error(FlowValidationError("invalid_flow_payload", errors))
        team_id = payload["team_id"]
        _require_team(registry, team_id)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            run = runner.start(team_id=team_id, flow_id=flow_id, actor=resolved_actor, trigger_type=trigger_type)
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc
        return {"run": run.to_dict()}

    @app.get("/api/flows/{flow_id}/runs")
    async def list_flow_runs(
        flow_id: str,
        team_id: Optional[str] = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _require_team_id(team_id)
        _require_team(registry, team_id)
        try:
            return {"runs": [run.to_dict() for run in store.list_runs(team_id, flow_id)]}
        except (FlowError, TeamRegistryError) as exc:
            raise _flow_http_error(exc) from exc


def _flow_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, TeamRegistryError):
        return _team_http_error(exc)
    if isinstance(exc, FlowValidationError):
        return HTTPException(status_code=422, detail={"code": exc.code, "errors": exc.errors})
    if isinstance(exc, FlowNotFoundError):
        return HTTPException(status_code=404, detail=exc.code)
    if isinstance(exc, FlowPermissionDeniedError):
        return HTTPException(status_code=403, detail=exc.code)
    if isinstance(exc, (FlowRunNotWaitingError, FlowRunNotActiveError, FlowRunLimitError)):
        return HTTPException(status_code=409, detail=exc.code)
    if isinstance(exc, FlowStorageCorruptError):
        return HTTPException(status_code=500, detail="flow_storage_corrupt")
    return HTTPException(status_code=400, detail=getattr(exc, "code", "flow_error"))


def _require_team(registry: TeamRegistry, team_id: str) -> Team:
    team = registry.get_team(team_id)
    if team is None:
        raise HTTPException(status_code=404, detail="team_not_found")
    return team


def _require_team_id(team_id: Optional[str]) -> None:
    if not isinstance(team_id, str) or not team_id.strip():
        raise _flow_http_error(FlowValidationError("invalid_flow_payload", ["team_id is required"]))


def _has_text(payload: dict[str, Any], key: str) -> bool:
    value = payload.get(key)
    return isinstance(value, str) and bool(value.strip())


def _unknown_field_errors(payload: dict[str, Any], allowed: set) -> Optional[List[str]]:
    unknown = sorted(key for key in payload if key not in allowed)
    return [f"unknown field: {unknown[0]}"] if unknown else None


def _decision_errors(payload: dict[str, Any]) -> List[str]:
    errors = _unknown_field_errors(payload, DECISION_FIELDS) or []
    if not isinstance(payload.get("approved"), bool):
        errors.append("approved must be a boolean")
    if not _check_comment(payload.get("comment", "")):
        errors.append(f"comment must be a string of at most {FLOW_COMMENT_MAX} characters")
    return errors


def _check_comment(comment: Any) -> bool:
    return isinstance(comment, str) and len(comment) <= FLOW_COMMENT_MAX
