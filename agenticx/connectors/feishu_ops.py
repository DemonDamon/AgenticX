#!/usr/bin/env python3
"""ED-086 follow-up: pure Feishu enterprise-op builders + response mapping.

Input shaping only: no transport, no credentials, no token exchange.
Dispatch remains the Go gateway execute_action path (feishu.json).

Author: Damon Li
"""

from __future__ import annotations

import json
from typing import Any


def _require_str(name: str, value: Any) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{name} must be a non-empty string")
    return value


def list_mail_messages_input(
    *,
    user_mailbox_id: str,
    folder_id: str | None = None,
    page_size: int | None = None,
    page_token: str | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {"user_mailbox_id": _require_str("user_mailbox_id", user_mailbox_id)}
    if folder_id is not None:
        out["folder_id"] = folder_id
    if page_size is not None:
        out["page_size"] = page_size
    if page_token is not None:
        out["page_token"] = page_token
    return out


def list_calendar_events_input(
    *,
    calendar_id: str,
    start_time: str | None = None,
    end_time: str | None = None,
    page_size: int | None = None,
    page_token: str | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {"calendar_id": _require_str("calendar_id", calendar_id)}
    if start_time is not None:
        out["start_time"] = start_time
    if end_time is not None:
        out["end_time"] = end_time
    if page_size is not None:
        out["page_size"] = page_size
    if page_token is not None:
        out["page_token"] = page_token
    return out


def text_content(text: str) -> str:
    return json.dumps({"text": text}, ensure_ascii=False)


def send_message_input(
    *,
    receive_id_type: str,
    receive_id: str,
    msg_type: str,
    content: str,
) -> dict[str, Any]:
    _require_str("receive_id_type", receive_id_type)
    _require_str("receive_id", receive_id)
    _require_str("msg_type", msg_type)
    _require_str("content", content)
    json.loads(content)  # must be a JSON string per definition
    return {
        "receive_id_type": receive_id_type,
        "body": {"receive_id": receive_id, "msg_type": msg_type, "content": content},
    }


def _data(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict) or body.get("code") != 0:
        raise ValueError("feishu response code != 0")
    data = body.get("data")
    if not isinstance(data, dict):
        raise ValueError("feishu response missing data object")
    return data


def map_mail_list_response(body: Any) -> dict[str, Any]:
    data = _data(body)
    return {
        "messages": data.get("messages", []),
        "has_more": bool(data.get("has_more", False)),
        "page_token": str(data.get("page_token") or ""),
    }


def map_calendar_events_response(body: Any) -> dict[str, Any]:
    return {"items": _data(body).get("items", [])}


def map_send_message_response(body: Any) -> dict[str, str]:
    return {"message_id": str(_data(body).get("message_id") or "")}
