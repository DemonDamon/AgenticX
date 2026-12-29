#!/usr/bin/env python3
"""HTTP entry for contract C-02 steer inputs.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable

from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from agenticx.runtime.events import RuntimeEvent
from agenticx.runtime.steer_store import (
    STEER_TEXT_MAX,
    STEER_TEXT_REJECT_STORE_MAX,
    SteerConflict,
    SteerQueueFull,
    SteerStoreError,
    SteerTurnInactive,
    open_steer_store,
    steer_feature_enabled,
    steer_id_ok,
)
from agenticx.studio.session_manager import require_safe_session_id

logger = logging.getLogger(__name__)


class SteerPostBody(BaseModel):
    """Frozen POST body. Extra keys are ignored."""

    model_config = ConfigDict(extra="ignore")

    steer_id: str
    turn_id: str
    text: str


async def _publish_steer(managed: Any, event_type: str, record: dict[str, Any]) -> None:
    """Fan out one steer event to the hub or the live chat queue."""
    event = RuntimeEvent(type=event_type, data=record, agent_id="meta")
    hub = getattr(managed, "event_hub", None)
    if hub is not None and not getattr(hub, "is_closed", False) and not getattr(hub, "is_runtime_done", False):
        try:
            await hub.publish(event)
        except Exception:
            logger.warning("steer hub publish failed", exc_info=True)
        return
    queue = getattr(managed, "steer_sse_queue", None)
    if queue is None:
        return
    try:
        queue.put_nowait(event)
    except Exception:
        logger.warning("steer queue publish failed", exc_info=True)


def register_steer_routes(
    app: FastAPI,
    *,
    manager: Any,
    check_token: Callable[[str | None], None],
) -> None:
    """Register POST and GET /api/sessions/{session_id}/steer."""

    @app.post("/api/sessions/{session_id}/steer")
    async def post_steer(
        session_id: str,
        payload: SteerPostBody,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> Any:
        """Accept one steer for the running turn, or return the prior record."""
        check_token(x_agx_desktop_token)
        if not steer_feature_enabled():
            raise HTTPException(status_code=404, detail="feature_disabled")
        try:
            session_id = require_safe_session_id(session_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="session id contains invalid characters")
        managed = manager.get(session_id, touch=False)
        if managed is None:
            raise HTTPException(status_code=404, detail="session not found")
        if not steer_id_ok(payload.steer_id):
            raise HTTPException(status_code=400, detail="steer_id_invalid")
        if not steer_id_ok(payload.turn_id):
            raise HTTPException(status_code=400, detail="turn_id_invalid")
        def is_active() -> bool:
            return (
                getattr(managed, "execution_state", "") == "running"
                and getattr(managed.studio_session, "_active_turn_id", "") == payload.turn_id
            )

        if len(payload.text) > STEER_TEXT_REJECT_STORE_MAX:
            raise HTTPException(status_code=400, detail="steer_text_invalid")
        text = payload.text.strip()
        store = open_steer_store(session_id, root=manager._sessions_root)
        try:
            if not text or len(text) > STEER_TEXT_MAX:
                if not is_active():
                    raise HTTPException(status_code=409, detail="turn_not_active")
                record, created = await asyncio.to_thread(
                    store.reject,
                    payload.steer_id,
                    payload.turn_id,
                    text,
                    "empty" if not text else "too_long",
                )
                if created:
                    await _publish_steer(managed, "steer.failed", record.to_dict())
                return JSONResponse(
                    status_code=400,
                    content={"detail": "steer_text_invalid", "record": record.to_dict()},
                )
            record, created = await asyncio.to_thread(
                store.accept, payload.steer_id, payload.turn_id, text, is_active=is_active
            )
        except SteerTurnInactive:
            raise HTTPException(status_code=409, detail="turn_not_active")
        except SteerConflict:
            raise HTTPException(status_code=409, detail="steer_id_conflict")
        except SteerQueueFull:
            raise HTTPException(status_code=429, detail="steer_queue_full")
        except SteerStoreError:
            raise HTTPException(status_code=503, detail="steer_unavailable")
        record = store.get(record.id) or record
        if created and record.state == "queued":
            await _publish_steer(managed, "steer.queued", record.to_dict())
        return record.to_dict()

    @app.get("/api/sessions/{session_id}/steer")
    async def get_steer(
        session_id: str,
        turn_id: str | None = Query(default=None),
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict[str, Any]:
        """List last-records. An empty turn_id query means all turns."""
        check_token(x_agx_desktop_token)
        if not steer_feature_enabled():
            raise HTTPException(status_code=404, detail="feature_disabled")
        try:
            session_id = require_safe_session_id(session_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="session id contains invalid characters")
        managed = manager.get(session_id, touch=False)
        if managed is None:
            raise HTTPException(status_code=404, detail="session not found")
        if turn_id and not steer_id_ok(turn_id):
            raise HTTPException(status_code=400, detail="turn_id_invalid")
        store = open_steer_store(session_id, root=manager._sessions_root)
        active = str(getattr(managed.studio_session, "_active_turn_id", "") or "")
        if str(getattr(managed, "execution_state", "") or "") != "running" or not active:
            active_turn_id = None
        else:
            active_turn_id = active
        return {
            "active_turn_id": active_turn_id,
            "items": [item.to_dict() for item in store.list_records(turn_id or None)],
        }
