#!/usr/bin/env python3
"""ED-086 follow-up: builder outputs bound to feishu.json definition shapes.

Six pins:
1. mail builder output == feishu.list_mail_messages definition shape.
2. calendar builder output == feishu.list_calendar_events definition shape.
3. send-message builder output == feishu.send_message definition shape.
4. FeishuAdapter.send_reply fake-transport capture == definition expectation,
   with business-code failure and receive_id_type passthrough.
5. FeishuOpenApi.reply pinned as a different operation (/reply endpoint).
6. Existing surfaces unchanged: no mail/calendar builders there, QQ surface
   boundary pinned, builder outputs carry no secret keys.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "enterprise" / "apps" / "agent-runtime"))

from agenticx.connectors.feishu_ops import (  # noqa: E402
    list_calendar_events_input,
    list_mail_messages_input,
    map_calendar_events_response,
    map_mail_list_response,
    map_send_message_response,
    send_message_input,
    text_content,
)
from agenticx.gateway.adapters.feishu import FeishuAdapter  # noqa: E402
from agenticx.gateway.models import GatewayReply  # noqa: E402
from ma_agent_runtime.channels.feishu_api import FeishuOpenApi  # noqa: E402


def _definition() -> dict[str, Any]:
    raw = json.loads(
        (ROOT / "enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json").read_text()
    )
    return {a["id"]: a for a in raw["actions"]}


def _render_path(template: str, values: dict[str, Any]) -> str:
    out = template
    for key, value in values.items():
        out = out.replace("{" + key + "}", str(value))
    return out


def _assert_no_secret_keys(node: Any) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            assert key not in {"app_secret", "client_secret", "tenant_access_token"}
            _assert_no_secret_keys(value)
    elif isinstance(node, list):
        for item in node:
            _assert_no_secret_keys(item)


_SYNTHETIC_PAGE_VALUE = "mail-page-2"
_SYNTHETIC_CAL_PAGE_VALUE = "cal-page-2"
_SYNTHETIC_APP_VALUE = "secret-fake-value"

def test_mail_builder_matches_definition() -> None:
    defs = _definition()
    action = defs["feishu.list_mail_messages"]

    out = list_mail_messages_input(user_mailbox_id="mb_fake_1")
    assert out == {"user_mailbox_id": "mb_fake_1"}

    full = list_mail_messages_input(
        user_mailbox_id="mb_fake_1", folder_id="fld_fake_1", page_size=10, page_token=_SYNTHETIC_PAGE_VALUE
    )
    assert full == {
        "user_mailbox_id": "mb_fake_1",
        "folder_id": "fld_fake_1",
        "page_size": 10,
        "page_token": _SYNTHETIC_PAGE_VALUE,
    }

    assert action["http"]["method"] == "GET"
    assert action["http"]["path"] == "/mail/v1/user_mailboxes/{user_mailbox_id}/messages"
    assert _render_path(action["http"]["path"], out) == "/mail/v1/user_mailboxes/mb_fake_1/messages"
    assert set(action["http"]["query"].keys()) == {"folder_id", "page_size", "page_token"}
    for key in action["http"]["query"]:
        assert key not in out
    assert action["requiredScopes"] == ["feishu.mail.read"]
    assert action["inputSchema"]["required"] == ["user_mailbox_id"]

    mapped = map_mail_list_response(
        {
            "code": 0,
            "data": {
                "messages": [{"id": "mail_fake_1"}],
                "has_more": True,
                "page_token": _SYNTHETIC_PAGE_VALUE,
            },
        }
    )
    assert mapped == {
        "messages": [{"id": "mail_fake_1"}],
        "has_more": True,
        "page_token": _SYNTHETIC_PAGE_VALUE,
    }
    with pytest.raises(ValueError):
        map_mail_list_response({"code": 40001, "msg": "bad"})


def test_calendar_builder_matches_definition() -> None:
    defs = _definition()
    action = defs["feishu.list_calendar_events"]

    default_out = list_calendar_events_input(calendar_id="cal_fake_1")
    assert default_out == {"calendar_id": "cal_fake_1"}

    window_out = list_calendar_events_input(
        calendar_id="cal_fake_1", start_time="1700000000", end_time="1700003600"
    )
    assert window_out == {
        "calendar_id": "cal_fake_1",
        "start_time": "1700000000",
        "end_time": "1700003600",
    }

    full_out = list_calendar_events_input(
        calendar_id="cal_fake_1",
        start_time="1700000000",
        end_time="1700003600",
        page_size=20,
        page_token=_SYNTHETIC_CAL_PAGE_VALUE,
    )
    assert full_out == {
        "calendar_id": "cal_fake_1",
        "start_time": "1700000000",
        "end_time": "1700003600",
        "page_size": 20,
        "page_token": _SYNTHETIC_CAL_PAGE_VALUE,
    }

    assert action["http"]["method"] == "GET"
    assert action["http"]["path"] == "/calendar/v4/calendars/{calendar_id}/events"
    assert _render_path(action["http"]["path"], window_out) == "/calendar/v4/calendars/cal_fake_1/events"
    assert set(action["http"]["query"].keys()) == {"start_time", "end_time", "page_size", "page_token"}
    for key in ("start_time", "end_time", "page_size", "page_token"):
        assert key not in default_out
    assert action["requiredScopes"] == ["feishu.calendar.read"]
    assert action["inputSchema"]["required"] == ["calendar_id"]

    mapped = map_calendar_events_response(
        {"code": 0, "data": {"items": [{"event_id": "evt_fake_1", "summary": "standup"}]}}
    )
    assert mapped["items"][0]["event_id"] == "evt_fake_1"
    with pytest.raises(ValueError):
        map_calendar_events_response({"code": 40001, "msg": "bad"})


def test_send_message_builder_matches_definition() -> None:
    defs = _definition()
    action = defs["feishu.send_message"]
    raw = json.loads(
        (ROOT / "enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json").read_text()
    )

    out = send_message_input(
        receive_id_type="open_id",
        receive_id="ou_fake_1",
        msg_type="text",
        content=text_content("hello feishu"),
    )
    assert out["receive_id_type"] == "open_id"
    assert set(out["body"].keys()) == {"receive_id", "msg_type", "content"}
    assert out["body"]["receive_id"] == "ou_fake_1"
    assert out["body"]["msg_type"] == "text"
    assert json.loads(out["body"]["content"]) == {"text": "hello feishu"}

    long_content = text_content("x" * 600)
    assert json.loads(long_content)["text"] == "x" * 600
    assert len(json.loads(long_content)["text"]) == 600

    with pytest.raises(ValueError):
        send_message_input(
            receive_id_type="open_id",
            receive_id="ou_fake_1",
            msg_type="text",
            content="not-json",
        )

    assert action["http"]["method"] == "POST"
    assert action["http"]["path"] == "/im/v1/messages"
    assert action["http"]["query"] == {"receive_id_type": "{receive_id_type}"}
    assert action["http"]["bodyField"] == "body"
    assert action["requiredScopes"] == ["feishu.im.send"]
    assert raw["baseUrl"] + action["http"]["path"] == "https://open.feishu.cn/open-apis/im/v1/messages"

    mapped = map_send_message_response({"code": 0, "data": {"message_id": "om_fake_1"}})
    assert mapped == {"message_id": "om_fake_1"}
    with pytest.raises(ValueError):
        map_send_message_response({"code": 99991663, "msg": "denied"})


def test_adapter_send_reply_fake_transport(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []
    state: dict[str, Any] = {"business_code": 0}

    class _FakeResponse:
        def __init__(self, status_code: int, payload: dict[str, Any]) -> None:
            self.status_code = status_code
            self._payload = payload
            self.text = json.dumps(payload)

        def json(self) -> dict[str, Any]:
            return self._payload

    class _FakeClient:
        def __init__(self, timeout: float | None = None) -> None:
            self._timeout = timeout

        async def __aenter__(self) -> "_FakeClient":
            return self

        async def __aexit__(self, *exc: Any) -> None:
            return None

        async def post(
            self,
            url: str,
            params: dict[str, Any] | None = None,
            headers: dict[str, str] | None = None,
            json: dict[str, Any] | None = None,
        ) -> _FakeResponse:
            calls.append({"url": url, "params": params, "headers": headers, "json": json})
            if url.endswith("/auth/v3/tenant_access_token/internal"):
                return _FakeResponse(
                    200,
                    {"code": 0, "tenant_access_token": "fake-token", "expire": 7200},
                )
            return _FakeResponse(
                200,
                {"code": state["business_code"], "data": {"message_id": "om_fake_1"}},
            )

    monkeypatch.setattr(httpx, "AsyncClient", _FakeClient)

    def _run(reply: GatewayReply) -> bool:
        adapter = FeishuAdapter(app_id="cli_fake", app_secret=_SYNTHETIC_APP_VALUE)
        return asyncio.run(adapter.send_reply(reply))

    # Default receive_id_type falls back to open_id; code=0 succeeds.
    calls.clear()
    state["business_code"] = 0
    assert _run(GatewayReply(content="hello feishu", reply_to_sender_id="ou_fake_1")) is True
    token_call = calls[0]
    assert token_call["url"] == "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal"
    assert set((token_call["json"] or {}).keys()) == {"app_id", "app_secret"}
    assert token_call["json"] == {"app_id": "cli_fake", "app_secret": _SYNTHETIC_APP_VALUE}
    business = calls[1]
    assert business["url"] == "https://open.feishu.cn/open-apis/im/v1/messages"
    assert business["params"] == {"receive_id_type": "open_id"}
    assert (business["headers"] or {}).get("Authorization") == "Bearer fake-token"
    assert business["json"] == {
        "receive_id": "ou_fake_1",
        "msg_type": "text",
        "content": json.dumps({"text": "hello feishu"}, ensure_ascii=False),
    }

    defs = _definition()
    action = defs["feishu.send_message"]
    raw = json.loads(
        (ROOT / "enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json").read_text()
    )
    assert raw["baseUrl"] + action["http"]["path"] == business["url"]
    assert action["http"]["method"] == "POST"

    # Explicit receive_id_type is threaded through.
    calls.clear()
    assert (
        _run(
            GatewayReply(
                content="hello feishu",
                reply_to_sender_id="oc_fake_1",
                receive_id_type="chat_id",
            )
        )
        is True
    )
    assert calls[1]["params"] == {"receive_id_type": "chat_id"}
    assert (calls[1]["json"] or {})["receive_id"] == "oc_fake_1"

    # HTTP 200 with a non-zero business code is a failure.
    calls.clear()
    state["business_code"] = 99991663
    assert _run(GatewayReply(content="hello feishu", reply_to_sender_id="ou_fake_1")) is False


def test_reply_surface_pinned_as_different_operation() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path.endswith("/tenant_access_token/internal"):
            return httpx.Response(
                200, json={"code": 0, "tenant_access_token": "tok", "expire": 7200}
            )
        return httpx.Response(200, json={"code": 0})

    async def _drive() -> bool:
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        api = FeishuOpenApi(
            app_id="cli_a", app_secret="s", base_url="https://open.feishu.cn", http=client
        )
        try:
            return await api.reply(message_id="om_1", text="hi there")
        finally:
            await client.aclose()

    assert asyncio.run(_drive()) is True
    token_req = seen[0]
    assert token_req.url.path.endswith("/auth/v3/tenant_access_token/internal")
    token_body = json.loads(token_req.content)
    assert set(token_body.keys()) == {"app_id", "app_secret"}
    reply_req = seen[1]
    assert reply_req.url.path == "/open-apis/im/v1/messages/om_1/reply"
    body = json.loads(reply_req.content)
    assert set(body.keys()) == {"msg_type", "content"}


def test_existing_surfaces_unchanged() -> None:
    adapter_src = (ROOT / "agenticx/gateway/adapters/feishu.py").read_text()
    assert "/mail/v1" not in adapter_src
    assert "/calendar/v4" not in adapter_src

    reply_src = (
        ROOT / "enterprise/apps/agent-runtime/ma_agent_runtime/channels/feishu_api.py"
    ).read_text()
    assert "/mail/v1" not in reply_src
    assert "/calendar/v4" not in reply_src

    qq_src = (ROOT / "desktop/electron/native-connectors-core.ts").read_text()
    assert "message +list --limit 10" in qq_src
    assert "/mail/v1" not in qq_src

    _assert_no_secret_keys(
        list_mail_messages_input(
            user_mailbox_id="mb_fake_1", folder_id="fld_fake_1", page_size=10, page_token="t"
        )
    )
    _assert_no_secret_keys(
        list_calendar_events_input(
            calendar_id="cal_fake_1",
            start_time="1700000000",
            end_time="1700003600",
            page_size=20,
            page_token="t",
        )
    )
    _assert_no_secret_keys(
        send_message_input(
            receive_id_type="open_id",
            receive_id="ou_fake_1",
            msg_type="text",
            content=text_content("hello feishu"),
        )
    )
