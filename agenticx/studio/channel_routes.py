#!/usr/bin/env python3
"""Studio HTTP routes for Feishu group bindings (``/api/teams/{team_id}/channels/feishu*``).

Registered only while ``AGX_TEAM_SPACE`` is on. Every route checks the desktop
token first. The binding itself lives in the team directory; its status and its
latest related run are derived on read from ``app.state.flow_store``, which
``register_flow_routes`` mounts before this module is registered. Nothing here
sends or handles Feishu messages.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Optional, Tuple

from fastapi import FastAPI, Header, HTTPException, Query

from agenticx.flow.store import FlowError, FlowNotFoundError, FlowStorageCorruptError
from agenticx.studio.team_routes import _resolve_actor, _team_http_error
from agenticx.team.channels import (
    ChannelBinding,
    ChannelBindingConflictError,
    ChannelBindingNotFoundError,
    ChannelBindingRegistry,
    ChannelValidationError,
    binding_view,
    build_progress_card,
    derive_binding_status,
    latest_run_for_binding,
)
from agenticx.team.registry import TeamRegistry, TeamRegistryError

# 请求体只接受这四个键：其余键不能展开成关键字参数传给注册表，
# team_id、self 这类名字会撞上注册表的形参。
BINDING_PAYLOAD_KEYS = ("chat_id", "binding_id", "flow_id", "actor")


def register_channel_routes(
    app: FastAPI,
    *,
    registry: TeamRegistry,
    check_token: Callable[[Optional[str]], None],
) -> None:
    """Attach /api/teams/{team_id}/channels/feishu* routes. 只在 AGX_TEAM_SPACE 开启时由 server.py 调用。"""
    channel_registry = ChannelBindingRegistry(
        registry,
        flow_exists=lambda team_id, flow_id: _flow_exists(app, team_id, flow_id),
    )
    app.state.channel_registry = channel_registry

    @app.post("/api/teams/{team_id}/channels/feishu")
    async def create_channel_binding(
        team_id: str,
        payload: dict[str, Any],
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        unknown = sorted((key for key in payload if key not in BINDING_PAYLOAD_KEYS), key=str)
        if unknown:
            raise _channel_http_error(ChannelValidationError(f"unknown field: {unknown[0]}"))
        kwargs = {k: v for k, v in payload.items() if k != "actor"}
        kwargs["actor"] = resolved_actor
        # 请求体漏掉必填键时交给注册表按字段格式报 422。
        kwargs.setdefault("chat_id", None)
        kwargs.setdefault("binding_id", None)
        try:
            binding = channel_registry.create_binding(team_id, **kwargs)
            return {"binding": _binding_view(app, binding)[0]}
        except (TeamRegistryError, FlowError) as exc:
            raise _channel_http_error(exc) from exc

    @app.get("/api/teams/{team_id}/channels/feishu")
    async def list_channel_bindings(
        team_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            bindings = channel_registry.list_bindings(team_id)
            return {"bindings": [_binding_view(app, b)[0] for b in bindings]}
        except (TeamRegistryError, FlowError) as exc:
            raise _channel_http_error(exc) from exc

    @app.get("/api/teams/{team_id}/channels/feishu/{binding_id}")
    async def get_channel_binding(
        team_id: str,
        binding_id: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            view, card = _binding_view(
                app, channel_registry.get_binding(team_id, binding_id)
            )
        except (TeamRegistryError, FlowError) as exc:
            raise _channel_http_error(exc) from exc
        return {"binding": view, "card": card}

    @app.delete("/api/teams/{team_id}/channels/feishu/{binding_id}")
    async def delete_channel_binding(
        team_id: str,
        binding_id: str,
        actor: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            channel_registry.delete_binding(
                team_id, binding_id, actor=_resolve_actor(None, actor)
            )
        except (TeamRegistryError, FlowError) as exc:
            raise _channel_http_error(exc) from exc
        return {"ok": True}


def _flow_exists(app: FastAPI, team_id: str, flow_id: str) -> bool:
    store = getattr(app.state, "flow_store", None)
    try:
        store.get_flow(team_id, flow_id)
    except FlowNotFoundError:
        return False
    return True


def _binding_view(
    app: FastAPI, binding: ChannelBinding
) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    if not binding.flow_id:
        status = derive_binding_status("", True)
        last_run: Optional[Dict[str, Any]] = None
    else:
        status = derive_binding_status(
            binding.flow_id, _flow_exists(app, binding.team_id, binding.flow_id)
        )
        # list_runs 返回 FlowRun 对象，纯函数只认映射。
        last_run = latest_run_for_binding(
            binding.flow_id,
            [run.to_dict() for run in app.state.flow_store.list_runs(binding.team_id)],
        )
    return (
        binding_view(binding, status=status, last_run=last_run),
        build_progress_card(last_run) if last_run else None,
    )


def _channel_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ChannelBindingNotFoundError):
        return HTTPException(status_code=404, detail="channel_binding_not_found")
    if isinstance(exc, ChannelBindingConflictError):
        return HTTPException(status_code=409, detail="channel_binding_conflict")
    if isinstance(exc, FlowStorageCorruptError):
        return HTTPException(status_code=500, detail="flow_storage_corrupt")
    if isinstance(exc, TeamRegistryError):
        return _team_http_error(exc)
    return HTTPException(status_code=400, detail=getattr(exc, "code", "flow_error"))
