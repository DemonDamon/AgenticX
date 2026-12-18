#!/usr/bin/env python3
"""ED-016: webhook -> dedupe -> new avatar session -> unattended turn.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.server.resilience import IdempotencyStore
from agenticx.studio.event_trigger_routes import (
    ROUTE_PATH,
    SECRET_ENV,
    EventTriggerDispatcher,
    build_event_prompt,
    make_loopback_run_turn,
    make_manager_create_session,
    register_event_trigger_routes,
)

_BODY: dict[str, Any] = {
    "event_id": "evt-1",
    "avatar_id": "avatar-1",
    "prompt": "ED016-EVENT-PROMPT",
    "source": "probe",
    "seq": 7,
}
_BUILT = (
    "[event-trigger] event_id=evt-1 avatar_id=avatar-1\n"
    "ED016-EVENT-PROMPT\n"
    "--- event payload ---\n"
    '{"seq": 7, "source": "probe"}'
)
_DONE = b'data: {"type":"done","data":{}}\n\n'


class _FakeCreate:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.n = 0

    def __call__(self, payload: dict[str, Any]) -> str:
        self.calls.append(dict(payload))
        self.n += 1
        return f"sess-ev-{self.n}"


class _FakeRun:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str]] = []

    async def __call__(
        self, session_id: str, prompt: str, client_turn_id: str = ""
    ) -> None:
        self.calls.append((session_id, prompt, client_turn_id))


def _dispatcher(create: _FakeCreate, run: _FakeRun) -> EventTriggerDispatcher:
    return EventTriggerDispatcher(
        create_session=create,
        run_turn=run,  # type: ignore[arg-type]
        idem_store=IdempotencyStore(ttl_seconds=60),
    )


def _bare_client(
    monkeypatch: pytest.MonkeyPatch,
    dispatcher: EventTriggerDispatcher,
    secret: str | None,
) -> TestClient:
    if secret is None:
        monkeypatch.delenv(SECRET_ENV, raising=False)
    else:
        monkeypatch.setenv(SECRET_ENV, secret)
    app = FastAPI()
    register_event_trigger_routes(app, dispatcher=dispatcher)
    return TestClient(app)


def _wait_until(predicate: Any) -> None:
    for _ in range(200):
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition never met")


def test_build_event_prompt_defaults_meta() -> None:
    assert build_event_prompt({"prompt": "ED016-META"}) == (
        "[event-trigger] event_id=- avatar_id=meta\nED016-META"
    )


def test_webhook_disabled_without_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    create, run = _FakeCreate(), _FakeRun()
    client = _bare_client(monkeypatch, _dispatcher(create, run), None)
    resp = client.post(ROUTE_PATH, json=_BODY)
    assert resp.status_code == 403
    assert resp.json() == {"ok": False, "reason": "webhook_disabled"}
    assert create.calls == []
    assert run.calls == []


def test_webhook_bad_secret_rejected_good_secret_accepted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    create, run = _FakeCreate(), _FakeRun()
    client = _bare_client(monkeypatch, _dispatcher(create, run), "ev-secret")
    bad = client.post(
        ROUTE_PATH, json=_BODY, headers={"X-AgenticX-Webhook-Secret": "nope"}
    )
    assert bad.status_code == 403
    assert bad.json() == {"ok": False, "reason": "webhook_disabled"}
    assert create.calls == []

    ok = client.post(
        ROUTE_PATH,
        json=_BODY,
        headers={"X-AgenticX-Webhook-Secret": "ev-secret"},
    )
    assert ok.status_code == 200
    assert ok.json() == {
        "ok": True,
        "duplicate": False,
        "session_id": "sess-ev-1",
        "event_id": "evt-1",
    }
    assert create.calls == [
        {"avatar_id": "avatar-1", "name": "event:evt-1", "prompt": _BUILT}
    ]
    _wait_until(lambda: run.calls)
    assert run.calls == [("sess-ev-1", _BUILT, "event:evt-1")]


async def test_dispatch_builds_prompt_and_runs_turn() -> None:
    create, run = _FakeCreate(), _FakeRun()
    dispatcher = _dispatcher(create, run)
    result = await dispatcher.dispatch(dict(_BODY))
    assert result == {
        "ok": True,
        "duplicate": False,
        "session_id": "sess-ev-1",
        "event_id": "evt-1",
    }
    await asyncio.gather(*list(dispatcher._tasks))
    assert create.calls == [
        {"avatar_id": "avatar-1", "name": "event:evt-1", "prompt": _BUILT}
    ]
    assert run.calls == [("sess-ev-1", _BUILT, "event:evt-1")]


async def test_duplicate_event_id_dedupes() -> None:
    create, run = _FakeCreate(), _FakeRun()
    dispatcher = _dispatcher(create, run)
    first = await dispatcher.dispatch(dict(_BODY))
    second = await dispatcher.dispatch(dict(_BODY))
    await asyncio.gather(*list(dispatcher._tasks))
    assert first["session_id"] == "sess-ev-1"
    assert second == {
        "ok": True,
        "duplicate": True,
        "session_id": "sess-ev-1",
        "event_id": "evt-1",
    }
    assert create.n == 1
    assert len(run.calls) == 1


async def test_dispatch_rejects_missing_prompt_and_prefixed_avatar() -> None:
    dispatcher = _dispatcher(_FakeCreate(), _FakeRun())
    with pytest.raises(ValueError, match="prompt_required"):
        await dispatcher.dispatch({"avatar_id": "avatar-1"})
    with pytest.raises(ValueError, match="avatar_id_invalid"):
        await dispatcher.dispatch(
            {"prompt": "p", "avatar_id": "automation:forge"}
        )
    with pytest.raises(ValueError, match="avatar_id_invalid"):
        await dispatcher.dispatch({"prompt": "p", "avatar_id": "../escape"})


async def test_loopback_run_turn_posts_unattended_chat() -> None:
    seen: list[tuple[str, Any, str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(
            (
                request.url.path,
                json.loads(request.content.decode("utf-8")),
                request.headers.get("x-agx-desktop-token"),
            )
        )
        return httpx.Response(
            200,
            content=_DONE,
            headers={"content-type": "text/event-stream"},
        )

    run_turn = make_loopback_run_turn(
        transport=httpx.MockTransport(handler),
        serve_port="9999",
        desktop_token="dtok",
    )
    await run_turn("sess-ev-9", "PROMPT", "event:evt-9")
    assert seen == [
        (
            "/api/chat",
            {
                "session_id": "sess-ev-9",
                "user_input": "PROMPT",
                "mode": "interactive",
                "unattended_run": True,
                "client_turn_id": "event:evt-9",
            },
            "dtok",
        )
    ]


class _FakeCfg:
    default_provider = "prov-x"
    default_model = "model-x"
    workspace_dir = "/tmp/ws-x"
    name = "Avatar X"


class _FakeManaged:
    session_id = "sess-fake-1"
    session_name: str | None = None


class _FakeManager:
    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.managed = _FakeManaged()

    def create(self, provider: Any = None, model: Any = None) -> _FakeManaged:
        self.calls.append(("create", provider, model))
        return self.managed

    def apply_session_workspace_dir(
        self, managed: _FakeManaged, avatar_workspace_dir: Any = None
    ) -> None:
        self.calls.append(("workspace", avatar_workspace_dir))

    def apply_avatar_binding(
        self,
        managed: _FakeManaged,
        avatar_id: Any = None,
        avatar_name: Any = None,
    ) -> None:
        self.calls.append(("bind", avatar_id, avatar_name))


class _FakeRegistry:
    def get_avatar(self, avatar_id: str) -> Any:
        return _FakeCfg() if avatar_id == "avatar-1" else None


def test_manager_create_session_binds_designated_avatar() -> None:
    manager = _FakeManager()
    create_session = make_manager_create_session(manager, _FakeRegistry())
    sid = create_session(
        {"avatar_id": "avatar-1", "name": "event:evt-1", "prompt": _BUILT}
    )
    assert sid == "sess-fake-1"
    assert manager.calls == [
        ("create", "prov-x", "model-x"),
        ("workspace", "/tmp/ws-x"),
        ("bind", "avatar-1", "Avatar X"),
    ]
    assert manager.managed.session_name == "event:evt-1"
    with pytest.raises(ValueError, match="avatar_not_found"):
        create_session({"avatar_id": "ghost-1", "name": "event:x", "prompt": "p"})


def test_webhook_unknown_value_error_hides_exception_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    leaked = "internal detail: /tmp/secret-path"

    def create(_payload: dict[str, Any]) -> str:
        raise ValueError(leaked)

    client = _bare_client(
        monkeypatch,
        EventTriggerDispatcher(
            create_session=create,
            run_turn=_FakeRun(),  # type: ignore[arg-type]
            idem_store=IdempotencyStore(ttl_seconds=60),
        ),
        "ev-secret",
    )
    unknown = client.post(
        ROUTE_PATH,
        json={"prompt": "hello", "event_id": "evt-x"},
        headers={"X-AgenticX-Webhook-Secret": "ev-secret"},
    )
    assert unknown.status_code == 400
    assert unknown.json() == {"ok": False, "reason": "invalid_request"}
    assert leaked not in unknown.text

    known = client.post(
        ROUTE_PATH,
        json={"event_id": "evt-y"},
        headers={"X-AgenticX-Webhook-Secret": "ev-secret"},
    )
    assert known.status_code == 400
    assert known.json() == {"ok": False, "reason": "prompt_required"}


def test_studio_guard_exempts_event_path_but_route_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from agenticx.studio.server import create_studio_app

    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "dtok")
    monkeypatch.setenv("AGX_SERVE_BIND", "127.0.0.1")
    monkeypatch.delenv(SECRET_ENV, raising=False)
    client = TestClient(create_studio_app())
    resp = client.post(
        ROUTE_PATH, json={"prompt": "x"}, headers={"Host": "127.0.0.1"}
    )
    assert resp.status_code == 403
    assert resp.json()["reason"] == "webhook_disabled"
    guarded = client.get("/api/sessions", headers={"Host": "127.0.0.1"})
    assert guarded.status_code == 401
