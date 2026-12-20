#!/usr/bin/env python3
"""Studio-local event trigger: authenticated webhook -> new session turn.

No event bus is introduced. The composition reuses existing machinery:
shared-secret auth (changeplane_routes shape), session creation
(manager.create + workspace + avatar binding, as in POST /api/sessions),
a loopback POST /api/chat drained like the automation scheduler, and the
idempotency store for duplicate deliveries. The turn runs unattended and
its result persists in the created session through the normal chat path.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import re
from typing import Any, Awaitable, Callable

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from agenticx.server.resilience import (
    _store_delete,
    _store_get,
    _store_set,
    _store_set_if_absent,
    get_idempotency_store,
)
from agenticx.studio.automation_scheduler import _resolve_chat_timeout_ms

logger = logging.getLogger(__name__)

SECRET_ENV = "AGENTICX_EVENT_TRIGGER_WEBHOOK_SECRET"
ROUTE_PATH = "/api/event-trigger/webhook"
_DEDUPE_PREFIX = "ed016:"
_PENDING = "__PENDING__"
_MAX_PROMPT_CHARS = 20000
_MAX_EVENT_ID_CHARS = 200
_AVATAR_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}\Z")
# Stable reason codes dispatch() and make_manager_create_session() raise.
# Other ValueError text (session-manager path guards, unexpected failures)
# must not be copied into the HTTP body.
_PUBLIC_VALUE_ERROR_REASONS = frozenset(
    {
        "avatar_id_invalid",
        "avatar_not_found",
        "event_id_invalid",
        "prompt_required",
        "prompt_too_long",
    }
)

CreateSession = Callable[[dict[str, Any]], str]
RunTurn = Callable[[str, str, str], Awaitable[None]]


def build_event_prompt(body: dict[str, Any]) -> str:
    event_id = str(body.get("event_id") or "").strip()
    avatar_id = str(body.get("avatar_id") or "").strip()
    prompt = str(body.get("prompt") or "").strip()
    extra = {
        key: value
        for key, value in body.items()
        if key not in ("prompt", "event_id", "avatar_id")
    }
    lines = [
        f"[event-trigger] event_id={event_id or '-'} avatar_id={avatar_id or 'meta'}",
        prompt,
    ]
    if extra:
        lines.append("--- event payload ---")
        lines.append(
            json.dumps(extra, ensure_ascii=False, sort_keys=True)[:8000]
        )
    return "\n".join(lines)


class EventTriggerDispatcher:
    """Dedupe -> create session -> background turn. Seams injected for tests."""

    def __init__(
        self,
        *,
        create_session: CreateSession,
        run_turn: RunTurn,
        idem_store: Any = None,
    ) -> None:
        self._create_session = create_session
        self._run_turn = run_turn
        self._idem = idem_store
        self._tasks: set[asyncio.Task[None]] = set()

    def _store(self) -> Any:
        if self._idem is None:
            self._idem = get_idempotency_store()
        return self._idem

    async def dispatch(self, body: dict[str, Any]) -> dict[str, Any]:
        prompt_text = str(body.get("prompt") or "").strip()
        if not prompt_text:
            raise ValueError("prompt_required")
        if len(prompt_text) > _MAX_PROMPT_CHARS:
            raise ValueError("prompt_too_long")
        event_id = str(body.get("event_id") or "").strip()
        if len(event_id) > _MAX_EVENT_ID_CHARS:
            raise ValueError("event_id_invalid")
        avatar_id = str(body.get("avatar_id") or "").strip()
        if avatar_id and not _AVATAR_ID_RE.match(avatar_id):
            raise ValueError("avatar_id_invalid")
        prompt = build_event_prompt(body)
        key = f"{_DEDUPE_PREFIX}{event_id}" if event_id else ""
        claimed = False
        if key:
            if not await _store_set_if_absent(self._store(), key, _PENDING):
                prior = await _store_get(self._store(), key)
                session_id = (
                    prior
                    if isinstance(prior, str) and prior != _PENDING
                    else ""
                )
                return {
                    "ok": True,
                    "duplicate": True,
                    "session_id": session_id,
                    "event_id": event_id,
                }
            claimed = True
        try:
            session_id = self._create_session(
                {
                    "avatar_id": avatar_id,
                    "name": f"event:{event_id}" if event_id else "event:trigger",
                    "prompt": prompt,
                }
            )
        except Exception:
            if claimed:
                await _store_delete(self._store(), key)
            raise
        if key:
            await _store_set(self._store(), key, session_id)
        client_turn_id = f"event:{event_id}" if event_id else ""
        task = asyncio.create_task(
            self._run_turn(session_id, prompt, client_turn_id)
        )
        self._tasks.add(task)

        def _done(done: asyncio.Task[None], sid: str = session_id) -> None:
            self._tasks.discard(done)
            if not done.cancelled() and done.exception() is not None:
                logger.warning(
                    "event trigger turn failed session=%s error=%s",
                    sid,
                    done.exception(),
                )

        task.add_done_callback(_done)
        return {
            "ok": True,
            "duplicate": False,
            "session_id": session_id,
            "event_id": event_id,
        }


def make_manager_create_session(manager: Any, avatar_registry: Any) -> CreateSession:
    """Mirror POST /api/sessions' binding subset without mode/inherit handling."""

    def create_session(payload: dict[str, Any]) -> str:
        avatar_id = str(payload.get("avatar_id") or "").strip() or None
        avatar_cfg = avatar_registry.get_avatar(avatar_id) if avatar_id else None
        if avatar_id and avatar_cfg is None:
            raise ValueError("avatar_not_found")
        provider = (
            avatar_cfg.default_provider
            if avatar_cfg and avatar_cfg.default_provider
            else None
        )
        model = (
            avatar_cfg.default_model
            if avatar_cfg and avatar_cfg.default_model
            else None
        )
        managed = manager.create(provider=provider, model=model)
        if avatar_cfg and avatar_cfg.workspace_dir:
            manager.apply_session_workspace_dir(
                managed, avatar_workspace_dir=avatar_cfg.workspace_dir
            )
        else:
            manager.apply_session_workspace_dir(managed)
        manager.apply_avatar_binding(
            managed,
            avatar_id=avatar_id,
            avatar_name=avatar_cfg.name if avatar_cfg else None,
        )
        managed.session_name = str(payload.get("name") or "").strip() or None
        return managed.session_id

    return create_session


def make_loopback_run_turn(
    *,
    transport: Any = None,
    serve_port: str | None = None,
    desktop_token: str | None = None,
) -> RunTurn:
    """POST /api/chat on loopback and drain SSE, mirroring _drain_chat."""

    async def run_turn(
        session_id: str, prompt: str, client_turn_id: str = ""
    ) -> None:
        port = (
            serve_port
            if serve_port is not None
            else os.environ.get("AGX_SERVE_PORT", "")
        ).strip()
        if not port:
            raise RuntimeError("serve_port_unavailable")
        token = (
            desktop_token
            if desktop_token is not None
            else os.environ.get("AGX_DESKTOP_TOKEN", "")
        ).strip()
        headers = {"Content-Type": "application/json"}
        if token:
            headers["x-agx-desktop-token"] = token
        body: dict[str, Any] = {
            "session_id": session_id,
            "user_input": prompt,
            "mode": "interactive",
            "unattended_run": True,
        }
        if client_turn_id:
            body["client_turn_id"] = client_turn_id[:200]
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}",
            headers=headers,
            transport=transport or httpx.AsyncHTTPTransport(),
            timeout=httpx.Timeout(None, connect=10.0),
        ) as client:
            error_text = ""
            saw_done = False

            async def _drain() -> None:
                nonlocal error_text, saw_done
                async with client.stream(
                    "POST", "/api/chat", json=body
                ) as resp:
                    if resp.status_code != 200:
                        raw = (
                            await resp.aread()
                        ).decode("utf-8", "replace")[:240]
                        error_text = f"HTTP {resp.status_code}: {raw}"
                        return
                    async for line in resp.aiter_lines():
                        line = line.strip()
                        if not line.startswith("data:"):
                            continue
                        try:
                            payload = json.loads(line[5:].strip())
                        except Exception:
                            continue
                        ptype = str(payload.get("type") or "")
                        if ptype == "error":
                            data = payload.get("data") or {}
                            error_text = str(
                                data.get("text")
                                or data.get("error")
                                or "执行失败"
                            )
                        elif ptype == "done":
                            saw_done = True
                            return

            await asyncio.wait_for(
                _drain(), timeout=_resolve_chat_timeout_ms() / 1000
            )
            if error_text:
                raise RuntimeError(error_text[:500])
            if not saw_done:
                raise RuntimeError("stream_not_done")

    return run_turn


def _presented_secret(request: Request) -> str:
    header = str(request.headers.get("X-AgenticX-Webhook-Secret") or "").strip()
    if header:
        return header
    auth = str(request.headers.get("Authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return ""


def _secrets_match(expected: str, presented: str) -> bool:
    if not expected or not presented:
        return False
    if len(expected) != len(presented):
        return False
    return hmac.compare_digest(expected, presented)


def register_event_trigger_routes(
    app: FastAPI,
    *,
    dispatcher: EventTriggerDispatcher,
    secret_env: str = SECRET_ENV,
) -> None:
    """Register POST /api/event-trigger/webhook. Fail closed without a secret."""

    @app.post(ROUTE_PATH)
    async def event_trigger_webhook(request: Request) -> JSONResponse:
        secret = str(os.environ.get(secret_env) or "").strip()
        if not secret or not _secrets_match(secret, _presented_secret(request)):
            return JSONResponse(
                {"ok": False, "reason": "webhook_disabled"}, status_code=403
            )
        try:
            body: Any = await request.json()
        except Exception:
            return JSONResponse(
                {"ok": False, "reason": "invalid_body"}, status_code=400
            )
        if not isinstance(body, dict):
            return JSONResponse(
                {"ok": False, "reason": "invalid_body"}, status_code=400
            )
        try:
            result = await dispatcher.dispatch(body)
        except ValueError as exc:
            raw_reason = str(exc)
            # The response reason is always one of these literals. Copying
            # str(exc) into the body is what the stack-trace query flags.
            if raw_reason == "avatar_id_invalid":
                public_reason = "avatar_id_invalid"
            elif raw_reason == "avatar_not_found":
                public_reason = "avatar_not_found"
            elif raw_reason == "event_id_invalid":
                public_reason = "event_id_invalid"
            elif raw_reason == "prompt_required":
                public_reason = "prompt_required"
            elif raw_reason == "prompt_too_long":
                public_reason = "prompt_too_long"
            else:
                public_reason = "invalid_request"
            if (
                public_reason != "invalid_request"
                and public_reason not in _PUBLIC_VALUE_ERROR_REASONS
            ):
                public_reason = "invalid_request"
            if public_reason == "invalid_request" and raw_reason != "invalid_request":
                logger.warning(
                    "event trigger rejected non-public ValueError: %s",
                    raw_reason,
                    exc_info=True,
                )
            return JSONResponse(
                {"ok": False, "reason": public_reason}, status_code=400
            )
        except Exception:
            logger.exception("event trigger dispatch failed")
            return JSONResponse(
                {"ok": False, "reason": "dispatch_failed"}, status_code=500
            )
        return JSONResponse(
            {
                "ok": True,
                "duplicate": bool(result.get("duplicate")),
                "session_id": str(result.get("session_id") or ""),
                "event_id": str(result.get("event_id") or ""),
            }
        )
