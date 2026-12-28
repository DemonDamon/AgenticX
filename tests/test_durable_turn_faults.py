#!/usr/bin/env python3
"""Restart and HTTP checks for the durable-turn implementation.

These tests open the real Studio app, write the on-disk journals, then
read them back as a second process would. A side effect is counted only
when a start function actually runs.

Author: Damon Li
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from agenticx.cli.agent_tools import _tool_bash_bg_poll
from agenticx.runtime.coordination.redis_bus import RedisBus
from agenticx.runtime.coordination.write_fence import FencedWriteError
from agenticx.runtime.events import RuntimeEvent
from agenticx.runtime.execution_journal import begin_execution, query_execution, write_result
from agenticx.runtime.loop_detector import TurnSteerQueue
from agenticx.runtime.steer_store import _CACHE, open_steer_store, reset_steer_store_cache
from agenticx.studio.server import create_studio_app
from agenticx.studio.storage.redis_backend import RedisSessionStorage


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


@pytest.mark.parametrize("hub_enabled", [False, True])
def test_studio_fenced_turn_does_not_run_failure_finalizer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, hub_enabled: bool,
) -> None:
    from agenticx.studio import server as server_module

    class StaleRuntime:
        def __init__(self, _llm, _gate):
            pass

        async def run_turn(self, *_args, **_kwargs):
            yield RuntimeEvent(type="token", data={"text": "partial"})
            raise FencedWriteError("stale epoch")

    async def must_not_finalize(*args, **kwargs):
        pytest.fail("stale owner must not persist a failure or continuation marker")

    monkeypatch.setattr(server_module.ProviderResolver, "resolve", lambda **_kwargs: object())
    monkeypatch.setattr(server_module, "AgentRuntime", StaleRuntime)
    monkeypatch.setattr(server_module, "_finalize_chat_runtime", must_not_finalize)
    app, manager = _app(tmp_path, monkeypatch)
    monkeypatch.setattr(server_module, "live_reattach_enabled", lambda: hub_enabled)
    client = TestClient(app)
    sid = client.get("/api/session").json()["session_id"]
    response = client.post("/api/chat", json={"session_id": sid, "user_input": "hello"})
    assert response.status_code == 200
    frames = _parse_sse(response.text)
    assert frames[-2]["data"]["error"] == "session_busy_elsewhere"
    assert frames[-1]["type"] == "done"
    assert manager.get(sid, touch=False).execution_state == "interrupted"


def test_studio_stale_writer_rejected_by_real_redis(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    redis_url = os.environ.get("AGX_DURABLE_TEST_REDIS_URL")
    if not redis_url:
        pytest.skip("requires a disposable Redis via AGX_DURABLE_TEST_REDIS_URL")
    redis = pytest.importorskip("redis")
    from agenticx.studio import server as server_module

    app, manager = _app(tmp_path, monkeypatch)
    bus = RedisBus(url=redis_url)
    storage = RedisSessionStorage(url=redis_url)
    manager._bus = bus
    manager._storage_backend = storage
    client = TestClient(app)
    sid = client.get("/api/session").json()["session_id"]
    lock_key = bus._prefixed(f"lock:sess:{sid}")
    epoch_key = f"{lock_key}:epoch"
    snapshot_key = bus._prefixed(f"sess:{sid}:messages")
    winner = [{"role": "assistant", "content": "new owner snapshot"}]

    with redis.Redis.from_url(redis_url, decode_responses=True) as real:
        class StaleRuntime:
            def __init__(self, _llm, _gate):
                pass

            async def run_turn(self, *_args, **_kwargs):
                yield RuntimeEvent(type="token", data={"text": "old owner preview"})
                assert real.get(lock_key).startswith(manager._instance_id + ":")
                epoch = real.incr(epoch_key)
                with real.pipeline(transaction=True) as takeover:
                    takeover.set(lock_key, f"replacement:{epoch}", px=30_000)
                    takeover.set(snapshot_key, json.dumps(winner))
                    takeover.execute()
                await manager.persist_async(sid)
                pytest.fail("the stale runtime continued past a denied write")

        monkeypatch.setattr(server_module, "AgentRuntime", StaleRuntime)
        monkeypatch.setattr(server_module.ProviderResolver, "resolve", lambda **_kwargs: object())
        try:
            response = client.post("/api/chat", json={"session_id": sid, "user_input": "hello"})
            assert response.status_code == 200
            frames = _parse_sse(response.text)
            assert frames[-2]["data"]["error"] == "session_busy_elsewhere"
            assert frames[-1]["data"]["reason"] == "session_busy_elsewhere"
            assert manager.get(sid, touch=False).execution_state == "interrupted"
            assert json.loads(real.get(snapshot_key)) == winner
            assert real.get(lock_key).startswith("replacement:")
            event_log = tmp_path / "sessions" / sid / "events.jsonl"
            if event_log.exists():
                assert all(
                    json.loads(line)["type"] not in {"error", "done"}
                    for line in event_log.read_text().splitlines()
                )
        finally:
            storage.close()
            real.delete(lock_key, epoch_key, snapshot_key)


@pytest.mark.parametrize("with_tool", [True, False])
def test_steer_sent_during_generation_is_injected_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, with_tool: bool
) -> None:
    """The model is already running when the steer arrives. It is injected once, on the next call."""
    import asyncio

    from agenticx.cli.studio import StudioSession
    from agenticx.runtime import agent_runtime as runtime_module
    from agenticx.runtime.agent_runtime import AgentRuntime
    from agenticx.runtime.confirm import ConfirmGate

    async def _fake_dispatch(*_args, **_kwargs):
        return "tool-ok"

    monkeypatch.setattr(runtime_module, "dispatch_tool_async", _fake_dispatch)

    class _Gate(ConfirmGate):
        async def request_confirm(self, question: str, context: dict | None = None) -> bool:
            return True

    class _Response:
        def __init__(self, content: str, tool_calls):
            self.content = content
            self.tool_calls = tool_calls

    holder: dict = {}

    class _LLM:
        def __init__(self) -> None:
            self.calls = 0
            self.second: list = []

        def invoke(self, messages, **_kwargs):
            self.calls += 1
            if self.calls == 1:
                store = open_steer_store("steer-rt", root=tmp_path)
                store.accept("st_mid", holder["runtime"]._current_turn_id, "change course")
                if not with_tool:
                    return _Response("done", [])
                return _Response(
                    "need tool",
                    [
                        {
                            "id": "call-1",
                            "type": "function",
                            "function": {"name": "bash_exec", "arguments": {"command": "echo hi"}},
                        }
                    ],
                )
            self.second = list(messages)
            return _Response("done", [])

        def stream(self, *_args, **_kwargs):
            yield "done"

    llm = _LLM()
    runtime = AgentRuntime(llm, _Gate(), mid_turn_persist=lambda: True)
    holder["runtime"] = runtime
    session = StudioSession()
    session.session_id = "steer-rt"
    session._session_id = "steer-rt"
    session._session_manager = type("Mgr", (), {"_sessions_root": str(tmp_path)})()

    async def _run():
        events = []
        async for event in runtime.run_turn("do it", session):
            events.append(event)
        return events

    events = asyncio.run(_run())
    if not with_tool:
        records = open_steer_store("steer-rt", root=tmp_path).list_records()
        assert [(row.id, row.state) for row in records] == [("st_mid", "returned")]
        assert [event.type for event in events].count("steer.returned") == 1
        assert not any(item.get("content") == "change course" for item in session.chat_history)
        return
    assert any(getattr(event, "type", "") == "steer.applied" for event in events)
    assert any(
        isinstance(item, dict) and item.get("content") == "change course"
        for item in llm.second
    )
    assert sum(1 for item in session.chat_history if item.get("content") == "change course") == 1


def test_killed_process_does_not_run_the_command_again(tmp_path: Path) -> None:
    """A hard-killed writer leaves the journals readable, and the command is not started again."""
    import os
    import signal
    import subprocess
    import sys
    import time

    env = os.environ.copy()
    env["DURABLE_ROOT"] = str(tmp_path)
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])
    child = subprocess.Popen(
        [sys.executable, "-c", _KILL_WRITER],
        cwd=str(Path(__file__).resolve().parents[1]),
        env=env,
        stdout=subprocess.PIPE,
        text=True,
    )
    assert child.stdout is not None
    line = ""
    deadline = time.time() + 20
    while time.time() < deadline:
        chunk = child.stdout.readline()
        if chunk.startswith("READY"):
            line = chunk
            break
    assert line.startswith("READY")
    os.kill(child.pid, signal.SIGKILL)
    child.wait(timeout=10)

    _CACHE.clear()
    reopened = open_steer_store("killed-sess", root=tmp_path)
    queued = [item for item in reopened.list_records(None) if item.state == "queued"]
    assert [item.text for item in queued] == ["after crash"]
    root = tmp_path / "executions" / "killed-sess"
    assert query_execution(root, "exec_1")["state"] == "unknown"
    assert begin_execution(root, "exec_1", {"command": "echo once"}) is None


_KILL_WRITER = """
import os
import time
from pathlib import Path
from agenticx.runtime.execution_journal import begin_execution, write_launcher
from agenticx.runtime.steer_store import open_steer_store

root = Path(os.environ["DURABLE_ROOT"])
store = open_steer_store("killed-sess", root=root)
store.accept("st_kill", "turn_1", "after crash")
created = begin_execution(root / "executions" / "killed-sess", "exec_1", {"command": "echo once"})
write_launcher(created, os.getpid())
print("READY", flush=True)
time.sleep(30)
"""


@pytest.mark.parametrize("separator", ["\u0085", "\u2028", "\u2029"])
def test_steer_unicode_input_survives_disk_reopen(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, separator: str
) -> None:
    app, manager = _app(tmp_path, monkeypatch)
    _running(manager, "unicode-steer", "turn_1")
    client = TestClient(app)
    route = "/api/sessions/unicode-steer/steer"
    text = f"keep{separator}going"
    payload = {"steer_id": "st_unicode", "turn_id": "turn_1", "text": text}
    posted = client.post(route, json=payload)
    assert posted.status_code == 200 and posted.json()["text"] == text

    # Close the cached file and reopen the real on-disk log through the HTTP route.
    reset_steer_store_cache()
    listed = client.get(route)
    assert listed.status_code == 200
    assert listed.json()["items"] == [posted.json()]
    duplicate = client.post(route, json=payload)
    assert duplicate.json() == posted.json()

    store = open_steer_store("unicode-steer", root=manager._sessions_root)
    queue = TurnSteerQueue()
    queue.bind(store, lambda: "turn_1")
    received = []

    def persist(record) -> int:
        received.append(record.text)
        return 2

    assert [item.state for item in queue.drain_bound(persist)] == ["applied"]
    assert received == [text]
    assert queue.drain_bound(persist) == []
    reset_steer_store_cache()
    assert client.get(route).json()["items"][0]["state"] == "applied"
    reset_steer_store_cache()


async def test_reattach_replays_unicode_tool_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app, manager = _app(tmp_path, monkeypatch)
    _running(manager, "unicode-replay", "turn_1")
    hub = manager.ensure_event_hub("unicode-replay")
    await hub.publish(RuntimeEvent(type="tool_call", data={"name": "test"}, agent_id="meta"))
    text = "first\u0085second\u2028third\u2029fourth"
    assert await hub.publish(
        RuntimeEvent(type="tool_result", data={"result": text}, agent_id="meta")
    ) == 2
    assert await hub.publish(
        RuntimeEvent(type="final", data={"text": "finished"}, agent_id="meta")
    ) == 3
    manager.clear_event_hub("unicode-replay")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/sessions/unicode-replay/stream?since=1")
    assert response.status_code == 200
    # SSE is LF-framed, not split on Unicode separators inside JSON data.
    frames = [json.loads(line[6:]) for line in response.text.split("\n") if line.startswith("data: ")]
    assert frames == [
        {"type": "tool_result", "data": {"result": text}, "agent_id": "meta"},
        {"type": "final", "data": {"text": "finished"}, "agent_id": "meta"},
        {"type": "done", "data": {"reason": "replayed_from_log"}},
    ]


@pytest.mark.parametrize("tail", [b'{"id":"torn"', b'{"text":"\xe4\xb8', b'{"text":"\xff"}\n', b""])
def test_steer_reopen_and_append_after_damaged_log_boundary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tail: bytes
) -> None:
    app, manager = _app(tmp_path, monkeypatch)
    _running(manager, "damaged-steer", "turn_1")
    client = TestClient(app)
    route = "/api/sessions/damaged-steer/steer"
    first = {"steer_id": "st_first", "turn_id": "turn_1", "text": "first"}
    second = {"steer_id": "st_second", "turn_id": "turn_1", "text": "second"}
    posted = client.post(route, json=first)
    assert posted.status_code == 200

    reset_steer_store_cache()
    path = Path(manager._sessions_root) / "damaged-steer" / "steer_inputs.jsonl"
    original = path.read_bytes()
    # A complete JSON record missing its LF is also a recoverable tail.
    if tail:
        with path.open("ab") as handle:
            handle.write(tail)
    else:
        path.write_bytes(original[:-1])
    before = path.read_bytes()

    listed = client.get(route)
    assert listed.status_code == 200
    assert listed.json()["items"] == [posted.json()]
    assert path.read_bytes() == before
    again = client.post(route, json=first)
    assert again.json() == posted.json()
    assert path.read_bytes() == before

    newly_posted = client.post(route, json=second)
    assert newly_posted.status_code == 200
    assert path.read_bytes().startswith(before)
    reset_steer_store_cache()
    listed = client.get(route)
    assert listed.status_code == 200
    assert listed.json()["items"] == [posted.json(), newly_posted.json()]
    store = open_steer_store("damaged-steer", root=manager._sessions_root)
    queue = TurnSteerQueue()
    queue.bind(store, lambda: "turn_1")
    received = []

    def persist(record) -> int:
        received.append(record.text)
        return 2

    assert [row.state for row in queue.drain_bound(persist)] == ["applied", "applied"]
    assert received == ["first", "second"]
    assert queue.drain_bound(persist) == []
    reset_steer_store_cache()
    assert [row["state"] for row in client.get(route).json()["items"]] == ["applied", "applied"]
    reset_steer_store_cache()
