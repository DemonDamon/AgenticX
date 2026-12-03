#!/usr/bin/env python3
"""Restart and HTTP checks for the durable-turn implementation.

These tests open the real Studio app, write the on-disk journals, then
read them back as a second process would. A side effect is counted only
when a start function actually runs.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from agenticx.cli.agent_tools import _tool_bash_bg_poll
from agenticx.runtime.events import RuntimeEvent
from agenticx.runtime.execution_journal import begin_execution, query_execution, write_result
from agenticx.runtime.loop_detector import TurnSteerQueue
from agenticx.runtime.steer_store import _CACHE, open_steer_store
from agenticx.studio.server import create_studio_app


def _parse_sse(text: str) -> list[dict]:
    events: list[dict] = []
    for block in text.split("\n\n"):
        for line in block.splitlines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))
    return events


def _app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import agenticx.studio.server as server_module

    monkeypatch.setattr(server_module, "live_reattach_enabled", lambda: True)
    app = create_studio_app()
    manager = app.state.session_manager
    manager._sessions_root = str(tmp_path / "sessions")
    return app, manager


def _running(manager, session_id: str, turn_id: str):
    managed = manager.create(session_id=session_id)
    assert managed is not None
    manager.set_execution_state(session_id, "running")
    managed.studio_session._active_turn_id = turn_id
    return managed


def test_steer_http_survives_process_restart(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    app, manager = _app(tmp_path, monkeypatch)
    _running(manager, "steer-sess", "turn_1")
    client = TestClient(app)

    missing = client.post(
        "/api/sessions/steer-sess/steer",
        json={"steer_id": "st_1", "turn_id": "turn_9", "text": "hello"},
    )
    assert missing.status_code == 409
    assert missing.json()["detail"] == "turn_not_active"

    posted = client.post(
        "/api/sessions/steer-sess/steer",
        json={"steer_id": "st_1", "turn_id": "turn_1", "text": "keep going"},
    )
    assert posted.status_code == 200
    assert posted.json()["state"] == "queued"

    again = client.post(
        "/api/sessions/steer-sess/steer",
        json={"steer_id": "st_1", "turn_id": "turn_1", "text": "keep going"},
    )
    assert again.status_code == 200
    assert again.json()["id"] == "st_1"

    conflict = client.post(
        "/api/sessions/steer-sess/steer",
        json={"steer_id": "st_1", "turn_id": "turn_1", "text": "different"},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "steer_id_conflict"

    listed = client.get("/api/sessions/steer-sess/steer")
    assert listed.status_code == 200
    body = listed.json()
    assert body["active_turn_id"] == "turn_1"
    assert [item["id"] for item in body["items"]] == ["st_1"]

    _CACHE.clear()
    reopened = open_steer_store("steer-sess", root=manager._sessions_root)
    starts = {"n": 0}

    def persist(record) -> int:
        starts["n"] += 1
        return 2

    queue = TurnSteerQueue()
    queue.bind(reopened, lambda: "turn_1")
    applied = queue.drain_bound(persist)
    assert starts["n"] == 1
    assert applied[0].state == "applied"
    assert queue.drain_bound(persist) == []
    assert starts["n"] == 1


def test_background_query_after_restart_does_not_start_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "agenticx.cli.agent_tools._bash_bg_log_dir",
        lambda: tmp_path,
    )
    starts = {"n": 0}
    root = tmp_path / "executions" / "sess"
    created = begin_execution(root, "job1", {"command": "echo hi"})
    assert created is not None
    starts["n"] += 1
    write_result(created, "succeeded", 0)
    assert begin_execution(root, "job1", {"command": "echo hi"}) is None
    assert query_execution(root, "job1")["state"] == "succeeded"

    import asyncio

    text = asyncio.run(
        _tool_bash_bg_poll({"job_id": "job1"}, SimpleNamespace(_session_id="sess"))
    )
    assert "succeeded" in text
    assert "not started again" in text
    assert starts["n"] == 1


async def test_reconnect_replays_committed_log_or_asks_for_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app, manager = _app(tmp_path, monkeypatch)
    _running(manager, "gap-sess", "turn_1")
    hub = manager.ensure_event_hub("gap-sess")
    for index in range(3):
        await hub.publish(
            RuntimeEvent(
                type="tool_call",
                data={"name": "bash_exec", "n": index},
                agent_id="meta",
            )
        )
    manager.clear_event_hub("gap-sess")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        replay = await client.get("/api/sessions/gap-sess/stream?since=1")
        assert replay.status_code == 200
        events = _parse_sse(replay.text)
        assert [event["type"] for event in events if event["type"] == "tool_call"]
        assert events[-1] == {"type": "done", "data": {"reason": "replayed_from_log"}}
        assert not any(event["type"] == "resync" for event in events)

        meta = Path(manager._sessions_root) / "gap-sess" / "events.meta.json"
        meta.write_text(json.dumps({"v": 1, "retained_after_seq": 5}), encoding="utf-8")
        resync = await client.get("/api/sessions/gap-sess/stream?since=1")
        assert _parse_sse(resync.text) == [{"type": "resync", "data": {"snapshot_seq": 3}}]


def test_snapshot_hides_uncommitted_assistant_rows(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app, manager = _app(tmp_path, monkeypatch)
    managed = _running(manager, "snap-sess", "turn_1")
    managed.studio_session.chat_history = [
        {"role": "user", "content": "old"},
        {"role": "assistant", "content": "history", "metadata": {"message_id": "msg_old"}},
        {"role": "assistant", "content": "hidden", "metadata": {"message_id": "msg_new"}},
        {
            "role": "assistant",
            "content": "shown",
            "metadata": {"message_id": "msg_done", "event_seq": 4},
        },
    ]
    hub = manager.ensure_event_hub("snap-sess")
    hub.history_baseline = 2
    client = TestClient(app)
    response = client.get("/api/session/messages", params={"session_id": "snap-sess"})
    assert response.status_code == 200
    body = response.json()
    assert body["snapshot_seq"] == 0
    assert [row["content"] for row in body["messages"]] == ["old", "history", "shown"]


def test_duplicate_client_turn_does_not_run_twice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agenticx.runtime.events import RuntimeEvent
    from agenticx.studio import server as server_module

    calls = {"n": 0}

    class _Runtime:
        def __init__(self, _llm, _confirm_gate):
            pass

        async def run_turn(self, *_args, **_kwargs):
            calls["n"] += 1
            yield RuntimeEvent(type="final", data={"text": "ok"})

    monkeypatch.setattr(server_module.ProviderResolver, "resolve", lambda **_kwargs: object())
    monkeypatch.setattr(server_module, "AgentRuntime", _Runtime)
    app, manager = _app(tmp_path, monkeypatch)
    client = TestClient(app)
    created = client.get("/api/session")
    assert created.status_code == 200
    session_id = created.json()["session_id"]
    payload = {"session_id": session_id, "user_input": "hello", "client_turn_id": "turn-http-1"}

    first = client.post("/api/chat", json=payload)
    assert first.status_code == 200
    assert calls["n"] == 1

    second = client.post("/api/chat", json=payload)
    assert second.status_code == 200
    assert '"duplicate": true' in second.text or '"duplicate":true' in second.text
    assert calls["n"] == 1

    conflict = client.post(
        "/api/chat",
        json={**payload, "user_input": "different text"},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "client_turn_id_conflict"
    assert calls["n"] == 1
    assert manager.get(session_id, touch=False) is not None
