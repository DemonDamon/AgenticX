#!/usr/bin/env python3
"""Local status and switch for the enterprise desktop worker.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, Callable, Optional

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from agenticx.avatar.registry import AvatarRegistry
from agenticx.cli.config_manager import ConfigManager
from agenticx.studio.enterprise_approval_routes import register_enterprise_approval_routes
from agenticx.runtime.enterprise_agent_publish import (
    EnterprisePublishError,
    build_publish_manifest,
    enterprise_publish_settings,
    load_global_tools_enabled,
    publish_avatar_draft,
)
from agenticx.runtime.enterprise_agent_sync import (
    EnterpriseCatalogError,
    enterprise_login_configured,
    fetch_enterprise_agent_detail,
    fetch_published_agents,
)
from agenticx.runtime.enterprise_edge_node import (
    EnterpriseEdgeNode,
    sanitize_shares,
    validate_share_expires_at,
)
from agenticx.runtime.enterprise_worker import (
    INTERACTIVE_ENV_TTL_S,
    enterprise_login_settings,
    worker_enabled,
)

logger = logging.getLogger(__name__)


class EnterpriseWorkerToggle(BaseModel):
    enabled: Optional[bool] = None
    ma_enabled: Optional[bool] = None


class EnterpriseEdgeShareBody(BaseModel):
    enabled: Optional[bool] = None
    caller_scope: Optional[str] = None
    expires_at: Optional[str] = None
    shares: Optional[list[dict[str, Any]]] = None


class EnterpriseEdgeConfirmBody(BaseModel):
    request_id: str = Field(min_length=1)
    approved: bool


class InteractiveEnvironmentRequest(BaseModel):
    environment_id: str = Field(min_length=1, max_length=64)


class EnterprisePublishRequest(BaseModel):
    dry_run: bool = True
    note: Optional[str] = Field(default=None, max_length=500)


def _worker_status(worker: Any) -> dict[str, Any]:
    status = worker.status()
    if isinstance(status, dict):
        return status
    return {"enabled": worker_enabled(), "running": False}


_AGENT_ID_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")


def register_enterprise_worker_routes(
    app: FastAPI,
    check_token: Callable[[Optional[str]], None],
) -> None:
    """Attach the local enterprise worker status and enable routes."""

    @app.get("/api/enterprise-agents")
    async def list_published_enterprise_agents(
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        return {"agents": fetch_published_agents()}

    @app.get("/api/enterprise-agents/{agent_id}")
    async def get_enterprise_agent(
        agent_id: str,
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        if not _AGENT_ID_RE.match(agent_id):
            raise HTTPException(status_code=400, detail="invalid agent id")
        if not enterprise_login_configured():
            raise HTTPException(status_code=409, detail="enterprise_login_required")
        try:
            detail = await asyncio.to_thread(fetch_enterprise_agent_detail, agent_id)
        except EnterpriseCatalogError:
            raise HTTPException(status_code=502, detail="enterprise unavailable") from None
        if detail is None:
            raise HTTPException(status_code=404, detail="enterprise agent not found")
        return detail

    @app.get("/api/enterprise-worker/status")
    async def enterprise_worker_status(
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        worker = getattr(app.state, "enterprise_worker", None)
        if worker is None:
            return {"enabled": False, "running": False}
        return _worker_status(worker)

    @app.put("/api/enterprise-worker")
    async def put_enterprise_worker(
        payload: EnterpriseWorkerToggle,
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        if payload.enabled is None and payload.ma_enabled is None:
            raise HTTPException(status_code=400, detail="enabled or ma_enabled is required")
        if payload.enabled is not None:
            ConfigManager.set_value("enterprise.worker.enabled", bool(payload.enabled))
        if payload.ma_enabled is True:
            ConfigManager.set_value("enterprise.worker.protocol", "dual")
            ConfigManager.set_value("enterprise.worker.ma_environment_mode", "auto")
        elif payload.ma_enabled is False:
            ConfigManager.set_value("enterprise.worker.protocol", "legacy")
        worker = getattr(app.state, "enterprise_worker", None)
        if worker is None:
            return {"enabled": worker_enabled(), "running": False}
        return _worker_status(worker)

    @app.post("/api/enterprise-worker/interactive-environments")
    async def post_interactive_environment(
        payload: InteractiveEnvironmentRequest,
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        if enterprise_login_settings() is None:
            raise HTTPException(status_code=409, detail="enterprise_login_required")
        worker = getattr(app.state, "enterprise_worker", None)
        if worker is None:
            raise HTTPException(status_code=503, detail="enterprise_worker_unavailable")
        try:
            worker.add_interactive_environment(payload.environment_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid environment id") from None
        return {
            "ok": True,
            "environment_id": payload.environment_id,
            "expires_in": INTERACTIVE_ENV_TTL_S,
        }

    @app.post("/api/avatars/{avatar_id}/enterprise-publish")
    async def publish_avatar_to_enterprise(
        avatar_id: str,
        payload: EnterprisePublishRequest,
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        avatar = AvatarRegistry().get_avatar(avatar_id)
        if avatar is None:
            raise HTTPException(status_code=404, detail="avatar not found")
        settings = enterprise_publish_settings()
        if settings is None:
            raise HTTPException(status_code=409, detail="enterprise_login_required")
        manifest, report = build_publish_manifest(
            avatar,
            global_tools_enabled=load_global_tools_enabled(),
        )
        if report.errors:
            return {
                "ok": False,
                "error": "manifest_invalid",
                "message": report.errors[0],
                "manifest": manifest,
                "report": report.to_dict(),
            }
        if payload.dry_run:
            return {
                "ok": True,
                "dry_run": True,
                "manifest": manifest,
                "report": report.to_dict(),
            }
        try:
            result = await asyncio.to_thread(
                publish_avatar_draft,
                avatar,
                manifest,
                (payload.note or "").strip() or None,
                settings=settings,
            )
        except EnterprisePublishError as err:
            return {
                "ok": False,
                "error": "publish_failed",
                "message": f"HTTP {err.status} · {err.message}" if err.status else err.message,
                "status": err.status,
                "errors": err.errors,
                "report": report.to_dict(),
            }
        return {
            "ok": True,
            "dry_run": False,
            "manifest": manifest,
            "report": report.to_dict(),
            "result": result,
        }

    def _edge_node() -> Any:
        worker = getattr(app.state, "enterprise_worker", None)
        return getattr(worker, "_edge_node", None) if worker is not None else None

    @app.get("/api/enterprise-edge/status")
    async def enterprise_edge_status(
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        node = _edge_node()
        if node is None:
            node = EnterpriseEdgeNode()
        if hasattr(node, "status_payload"):
            return await node.status_payload()
        return node.status()

    @app.put("/api/enterprise-edge/share")
    async def put_enterprise_edge_share(
        payload: EnterpriseEdgeShareBody,
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        current = ConfigManager.get_value("enterprise.edge")
        cfg = dict(current) if isinstance(current, dict) else {}
        if payload.enabled is not None:
            cfg["enabled"] = bool(payload.enabled)
        if payload.caller_scope:
            cfg["caller_scope"] = payload.caller_scope
        if payload.expires_at is not None:
            try:
                cfg["expires_at"] = validate_share_expires_at(payload.expires_at)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc) or "invalid expires_at") from None
        if payload.shares is not None:
            cfg["shares"] = sanitize_shares(payload.shares)
        ConfigManager.set_value("enterprise.edge", cfg)
        node = _edge_node()
        if node is None:
            node = EnterpriseEdgeNode()
        republish = getattr(node, "republish", None)
        if republish is not None:
            try:
                await republish()
            except Exception:
                logger.debug("edge republish after share save failed")
        if hasattr(node, "status_payload"):
            return await node.status_payload()
        return node.status()

    @app.post("/api/enterprise-edge/disconnect")
    async def post_enterprise_edge_disconnect(
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        ConfigManager.set_value("enterprise.edge.enabled", False)
        node = _edge_node()
        if node is not None:
            await node.disconnect()
        return {"ok": True, "enabled": False}

    @app.get("/api/enterprise-edge/pending")
    async def get_enterprise_edge_pending(
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        node = _edge_node()
        pending = node.pending_confirms() if node is not None else []
        return {"pending": pending}

    @app.post("/api/enterprise-edge/confirm")
    async def post_enterprise_edge_confirm(
        payload: EnterpriseEdgeConfirmBody,
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        node = _edge_node()
        if node is None:
            raise HTTPException(status_code=503, detail="enterprise_edge_unavailable")
        ok = node.resolve_confirm(payload.request_id, payload.approved)
        if not ok:
            raise HTTPException(status_code=404, detail="confirm_not_found")
        return {"ok": True}

    register_enterprise_approval_routes(app, check_token)
