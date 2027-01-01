#!/usr/bin/env python3
"""Local proxy for enterprise approval tickets.

Author: Damon Li
"""

from __future__ import annotations

import logging
import os
import re
from typing import Any, Callable, Optional

import httpx
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

from agenticx.cli.config_manager import ConfigManager

logger = logging.getLogger(__name__)

_TICKET_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_TIMEOUT_S = 8.0


class EnterpriseApprovalDecision(BaseModel):
    decision: str


def _pat_and_admin() -> tuple[str, str]:
    try:
        enabled = ConfigManager.get_value("enterprise.enabled")
        token = ConfigManager.get_value("enterprise.token")
        admin = ConfigManager.get_value("enterprise.admin_url")
    except Exception:
        raise HTTPException(status_code=409, detail="enterprise_login_required") from None
    if enabled is not True:
        raise HTTPException(status_code=409, detail="enterprise_login_required")
    if not isinstance(token, str) or not token.strip().startswith("agx-pat-"):
        raise HTTPException(status_code=409, detail="enterprise_login_required")
    if not isinstance(admin, str) or not admin.strip():
        raise HTTPException(status_code=409, detail="enterprise_admin_unconfigured")
    return token.strip(), admin.strip().rstrip("/")


def _internal_token() -> str:
    env = (os.environ.get("GATEWAY_INTERNAL_TOKEN") or "").strip()
    if env:
        return env
    try:
        value = ConfigManager.get_value("enterprise.internal_token")
    except Exception:
        value = None
    if isinstance(value, str):
        return value.strip()
    return ""


def _headers(pat: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {_internal_token()}",
        "x-agx-pat": pat,
        "Accept": "application/json",
    }


def _scrub(payload: Any, secrets: list[str]) -> Any:
    text = str(payload)
    for secret in secrets:
        if secret and secret in text:
            raise HTTPException(status_code=502, detail="enterprise_admin_unavailable")
    return payload


def _forward_error(response: httpx.Response) -> None:
    status = response.status_code
    detail = "enterprise_admin_unavailable"
    try:
        body = response.json()
        if isinstance(body, dict):
            detail = str(body.get("message") or body.get("detail") or detail)
    except Exception:
        detail = "enterprise_admin_unavailable"
    if status in {401, 403, 409}:
        raise HTTPException(status_code=status, detail=detail)
    raise HTTPException(status_code=502, detail="enterprise_admin_unavailable")


def register_enterprise_approval_routes(
    app: FastAPI,
    check_token: Callable[[Optional[str]], None],
) -> None:
    """Attach desktop approval list and decide proxy routes."""

    @app.get("/api/enterprise-approval-tickets")
    async def list_enterprise_approval_tickets(
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        pat, admin = _pat_and_admin()
        internal = _internal_token()
        try:
            response = httpx.get(
                f"{admin}/api/internal/desktop/approval-tickets",
                headers=_headers(pat),
                timeout=_TIMEOUT_S,
                trust_env=False,
            )
        except Exception:
            logger.warning("enterprise approval list request failed")
            raise HTTPException(status_code=502, detail="enterprise_admin_unavailable") from None
        if response.status_code != 200:
            _forward_error(response)
        try:
            payload = response.json()
        except Exception:
            raise HTTPException(status_code=502, detail="enterprise_admin_unavailable") from None
        data = payload.get("data") if isinstance(payload, dict) else None
        tickets = data.get("tickets") if isinstance(data, dict) else None
        actor = data.get("actor") if isinstance(data, dict) else None
        result = {
            "tickets": tickets if isinstance(tickets, list) else [],
            "actor": actor if isinstance(actor, dict) else {"userId": "", "canApprove": False},
        }
        return _scrub(result, [pat, internal])

    @app.post("/api/enterprise-approval-tickets/{ticket_id}")
    async def decide_enterprise_approval_ticket(
        ticket_id: str,
        payload: EnterpriseApprovalDecision,
        x_agx_desktop_token: Optional[str] = Header(default=None),
    ) -> dict[str, Any]:
        check_token(x_agx_desktop_token)
        if not _TICKET_ID_RE.match(ticket_id):
            raise HTTPException(status_code=400, detail="invalid ticket id")
        if payload.decision not in {"approve", "reject"}:
            raise HTTPException(status_code=400, detail="invalid decision")
        pat, admin = _pat_and_admin()
        internal = _internal_token()
        try:
            response = httpx.post(
                f"{admin}/api/internal/desktop/approval-tickets/{ticket_id}",
                headers={**_headers(pat), "Content-Type": "application/json"},
                json={"decision": payload.decision},
                timeout=_TIMEOUT_S,
                trust_env=False,
            )
        except Exception:
            logger.warning("enterprise approval decide request failed")
            raise HTTPException(status_code=502, detail="enterprise_admin_unavailable") from None
        if response.status_code != 200:
            _forward_error(response)
        try:
            body = response.json()
        except Exception:
            raise HTTPException(status_code=502, detail="enterprise_admin_unavailable") from None
        data = body.get("data") if isinstance(body, dict) else None
        ticket = data.get("ticket") if isinstance(data, dict) else None
        result = {"ticket": ticket if isinstance(ticket, dict) else {}}
        return _scrub(result, [pat, internal])
