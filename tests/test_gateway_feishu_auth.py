"""Feishu webhook authentication (GHSA-2668 / 8gvq / pc56 / 39x4).

The webhook endpoint is internet-facing, so every callback must prove it
came from Feishu: verification token always, plus encryption and the
``X-Lark-Signature`` when an encrypt key is configured. Anything else is
rejected before it can bind a sender or drive a device.

Author: Damon Li
"""

from __future__ import annotations

import base64
import hashlib
import json
import struct

import pytest
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi.testclient import TestClient
from starlette.requests import Request

from agenticx.gateway.adapters.feishu import FeishuAdapter
from agenticx.gateway.app import create_gateway_app
from agenticx.gateway.config import GatewayServerConfig
from agenticx.gateway.device_manager import DeviceManager
from agenticx.gateway.models import GatewayMessage, GatewayReply
from agenticx.gateway.router import MessageRouter
from agenticx.gateway.user_device_map import UserDeviceMap

_TOKEN = "lab-verification-token"
_RAW_KEY = base64.b64encode(b"0123456789abcdef0123456789abcdef").decode()
_ENCRYPT_KEY = _RAW_KEY.rstrip("=")


def _request(body: bytes, headers: dict[str, str]) -> Request:
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    encoded = [(key.lower().encode(), value.encode()) for key, value in headers.items()]
    return Request(
        {"type": "http", "method": "POST", "headers": encoded, "query_string": b""},
        receive,
    )


def _event(text: str, token: str = _TOKEN) -> dict:
    return {
        "schema": "2.0",
        "header": {"event_type": "im.message.receive_v1", "token": token},
        "event": {
            "sender": {"sender_id": {"open_id": "ou_attacker"}},
            "message": {
                "message_id": "m1",
                "chat_id": "oc1",
                "message_type": "text",
                "content": json.dumps({"text": text}),
            },
        },
    }


def _encrypt(payload: dict) -> bytes:
    key = base64.b64decode(_ENCRYPT_KEY + "=")
    iv = b"\x00" * 16
    text = json.dumps(payload).encode()
    plain = b"\x01" * 16 + struct.pack(">I", len(text)) + text
    padder = padding.PKCS7(128).padder()
    padded = padder.update(plain) + padder.finalize()
    cipher = Cipher(algorithms.AES(key), modes.CBC(iv), backend=default_backend())
    encryptor = cipher.encryptor()
    ciphertext = encryptor.update(padded) + encryptor.finalize()
    body = {"encrypt": base64.b64encode(iv + ciphertext).decode()}
    return json.dumps(body).encode()


def _sign(raw: bytes) -> dict[str, str]:
    timestamp, nonce = "1700000000000", "nonce-1"
    signature = hashlib.sha256(f"{timestamp}{nonce}{_ENCRYPT_KEY}".encode() + raw).hexdigest()
    return {
        "X-Lark-Request-Timestamp": timestamp,
        "X-Lark-Request-Nonce": nonce,
        "X-Lark-Signature": signature,
    }


def _app(*, encrypt_key: str = "", verification_token: str = _TOKEN) -> TestClient:
    config = GatewayServerConfig.model_validate(
        {
            "adapters": {
                "feishu": {
                    "enabled": True,
                    "app_id": "cli_fake",
                    "app_secret": "fake-secret",
                    "encrypt_key": encrypt_key,
                    "verification_token": verification_token,
                }
            },
            "devices": {
                "auth_tokens": [
                    {"device_id": "d1", "token": "device-token", "binding_code": "882291"}
                ]
            },
            "reply_timeout_seconds": 1,
        }
    )
    return TestClient(create_gateway_app(config))


def test_process_json_drops_forged_events_when_credentials_configured() -> None:
    adapter = FeishuAdapter(
        "cli_fake", "secret", encrypt_key=_ENCRYPT_KEY, verification_token=_TOKEN
    )
    assert adapter.process_json(_event("绑定 882291", token="wrong")) == (None, None)
    assert adapter.process_json(_event("绑定 882291", token=_TOKEN)) == (None, None)


@pytest.mark.asyncio
async def test_verify_webhook_fails_closed_without_any_credential() -> None:
    adapter = FeishuAdapter("cli_fake", "secret")
    rejection = await adapter.verify_webhook(_request(b"{}", {}))
    assert rejection is not None
    assert rejection.status_code == 403


def test_app_rejects_when_no_credential_configured() -> None:
    client = _app(verification_token="")
    response = client.post("/webhook/feishu", json=_event("绑定 882291"))
    assert response.status_code == 403


def test_app_rejects_wrong_or_missing_token() -> None:
    client = _app()
    assert client.post("/webhook/feishu", json=_event("hi", token="wrong")).status_code == 403
    payload = _event("hi")
    del payload["header"]["token"]
    assert client.post("/webhook/feishu", json=payload).status_code == 403
    assert client.post(
        "/webhook/feishu", json={"type": "url_verification", "challenge": "abc", "token": "no"}
    ).status_code == 403


def test_app_accepts_correct_token_and_echoes_challenge() -> None:
    client = _app()
    response = client.post(
        "/webhook/feishu",
        json={"type": "url_verification", "challenge": "abc123", "token": _TOKEN},
    )
    assert response.status_code == 200
    assert response.json() == {"challenge": "abc123"}


def test_app_rejects_plaintext_when_encrypt_key_set() -> None:
    client = _app(encrypt_key=_ENCRYPT_KEY)
    response = client.post("/webhook/feishu", json=_event("绑定 882291"))
    assert response.status_code == 403


def test_app_rejects_bad_signature_and_bad_inner_token() -> None:
    client = _app(encrypt_key=_ENCRYPT_KEY)
    raw = _encrypt(_event("绑定 882291"))
    bad_headers = dict(_sign(raw), **{"X-Lark-Signature": "0" * 64})
    assert client.post("/webhook/feishu", content=raw, headers=bad_headers).status_code == 403

    raw_wrong_token = _encrypt(_event("绑定 882291", token="wrong"))
    assert (
        client.post("/webhook/feishu", content=raw_wrong_token, headers=_sign(raw_wrong_token)).status_code
        == 403
    )


def test_app_accepts_signed_encrypted_event_and_binds(monkeypatch: pytest.MonkeyPatch):
    async def _send_ok(self, reply: GatewayReply) -> bool:
        del self, reply
        return True

    monkeypatch.setattr(FeishuAdapter, "send_reply", _send_ok)
    client = _app(encrypt_key=_ENCRYPT_KEY)
    raw = _encrypt(_event("绑定 882291"))
    response = client.post("/webhook/feishu", content=raw, headers=_sign(raw))
    assert response.status_code == 200
    router = client.app.state.router  # type: ignore[attr-defined]
    assert router._user_map.get_device("feishu", "ou_attacker") == "d1"


def test_app_accepts_signed_encrypted_url_verification() -> None:
    client = _app(encrypt_key=_ENCRYPT_KEY)
    payload = {"type": "url_verification", "challenge": "enc-challenge", "token": _TOKEN}
    raw = _encrypt(payload)
    response = client.post("/webhook/feishu", content=raw, headers=_sign(raw))
    assert response.status_code == 200
    assert response.json() == {"challenge": "enc-challenge"}


class _RecordingAdapter:
    platform = "feishu"

    def __init__(self) -> None:
        self.replies: list[GatewayReply] = []

    async def send_reply(self, reply: GatewayReply) -> bool:
        self.replies.append(reply)
        return True


@pytest.mark.asyncio
async def test_router_locks_out_after_repeated_bad_binding_codes(tmp_path) -> None:
    user_map = UserDeviceMap(tmp_path / "bindings.json")
    router = MessageRouter(
        DeviceManager(),
        user_map,
        {"d1": "device-token"},
        {"882291": "d1"},
        reply_timeout_seconds=1,
    )
    adapter = _RecordingAdapter()

    def message(text: str) -> GatewayMessage:
        return GatewayMessage(
            message_id="m",
            source="feishu",
            sender_id="ou_attacker",
            sender_name="ou_attacker",
            content=text,
            chat_id="oc1",
        )

    for _ in range(5):
        await router.route(message("绑定 000000"), adapter)
    await router.route(message("绑定 882291"), adapter)
    assert user_map.get_device("feishu", "ou_attacker") is None

    # Lockout expiry lets the genuine owner bind again.
    key = ("feishu", "ou_attacker")
    count, _until = router._bind_failures[key]
    router._bind_failures[key] = (count, 0.0)
    await router.route(message("绑定 882291"), adapter)
    assert user_map.get_device("feishu", "ou_attacker") == "d1"
    assert key not in router._bind_failures
