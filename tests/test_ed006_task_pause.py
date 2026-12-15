#!/usr/bin/env python3
"""ED-006 offline slices A+B: active turn interrupt and work-item pause.

- Slice A (session turn interrupt): a real in-process ASGI chat
  turn is interrupted through the real POST /api/session/interrupt
  route while the fake model is blocked inside its second invoke.
  The first file (written before the interrupt) survives, the
  interrupted turn produces no successful final, and a second
  user message on the SAME session then writes the second file
  from that message's unique marker. This is stop-turn plus a new
  turn -- explicitly not same-turn pause/resume.
- Slice B (group work-item pause): a real WorkItemStore on tmp
  storage -- pause refuses stale versions without side effects,
  the paused state cold-reads from a rebuilt store, dispatch is
  blocked while paused, and resume restores eligibility without
  claiming any automatic re-dispatch happened.

Isolation: HOME / AGX_HOME are redirected per test via monkeypatch
into tmp_path (the test command also isolates the process homes);
no real account, credential, user data, service or network is used.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import re
import threading
import uuid
from pathlib import Path
from typing import Any, Dict

import pytest

from agenticx.runtime import work_items
from agenticx.runtime.work_items import WorkItemError, WorkItemStore
from agenticx.studio import server as server_module
from agenticx.studio.server import create_studio_app


def _isolated(monkeypatch, tmp_path: Path) -> Dict[str, Path]:
    home = tmp_path / "home"
    agx = tmp_path / "agx-home"
    home.mkdir(exist_ok=True)
    agx.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("AGX_HOME", str(agx))
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "ed006-test-token")
    return {"home": home, "agx": agx}


class _FakeResponse:
    def __init__(self, content: str = "", tool_calls: list | None = None) -> None:
        self.content = content
        self.tool_calls = tool_calls or []
        self.finish_reason = "tool_calls" if tool_calls else "stop"
        self.reasoning_content = ""


def _tool_call(call_id: str, name: str, arguments: Dict[str, Any]):
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)},
    }


_B_MARKER_RE = re.compile(r"ED006-B-[0-9a-f]{12}")


def _last_tool_call(messages: Any) -> tuple[str, str, Dict[str, Any]]:
    for message in reversed(list(messages or [])):
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        calls = message.get("tool_calls") or []
        if not calls:
            continue
        call = calls[-1] if isinstance(calls[-1], dict) else {}
        fn = call.get("function") if isinstance(call.get("function"), dict) else {}
        raw_args = fn.get("arguments") or {}
        if isinstance(raw_args, str):
            try:
                parsed_args = json.loads(raw_args)
            except Exception:
                parsed_args = {}
        elif isinstance(raw_args, dict):
            parsed_args = raw_args
        else:
            parsed_args = {}
        return (
            str(call.get("id") or ""),
            str(fn.get("name") or ""),
            parsed_args if isinstance(parsed_args, dict) else {},
        )
    return "", "", {}


class _InterruptibleFakeLLM:
    """Invoke 1 writes file A. Invoke 2 blocks (entered event), then
    attempts file B. Later invokes (new turn) extract the unique
    B marker from the new user message and write file B for real."""

    def __init__(self) -> None:
        self.invoke_calls = 0
        self.entered_second = threading.Event()
        self.release_second = threading.Event()
        self._emitted_write_b = False
        self._blocked_once = False
        self._schema_retried: set[str] = set()

    def invoke(self, messages: Any = None, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        # Lazy tool-schema gate (fresh runtime per turn): re-emit
        # the exact previous call once when the runtime asks.
        tool_texts = [
            str(m.get("content") or "")
            for m in (messages or [])
            if isinstance(m, dict) and m.get("role") == "tool"
        ]
        if (
            tool_texts
            and "schema was not loaded" in tool_texts[-1]
            and self.invoke_calls > 1
        ):
            prev_id, prev_name, prev_args = _last_tool_call(messages)
            if prev_id and prev_id not in self._schema_retried:
                self._schema_retried.add(prev_id)
                return _FakeResponse(
                    tool_calls=[
                        _tool_call(f"{prev_id}-retry", prev_name, prev_args)
                    ]
                )
        if not tool_texts:
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-write-a",
                        "file_write",
                        {"path": "outputs/a.md", "content": "ED006-A\n"},
                    )
                ]
            )
        joined = json.dumps(messages or [], ensure_ascii=False)
        # Block exactly once: after file A's REAL write result has
        # come back and before any B marker exists in this turn.
        # (Not keyed to a fixed invoke ordinal: schema retries for
        # file A may legitimately consume earlier invokes.)
        if (
            not self._blocked_once
            and any("OK: wrote" in r and "a.md" in r for r in tool_texts)
            and not _B_MARKER_RE.search(joined)
        ):
            self._blocked_once = True
            self.entered_second.set()
            if not self.release_second.wait(timeout=15):
                raise TimeoutError("fake llm blocked invoke release timeout")
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-write-b-early",
                        "file_write",
                        {"path": "outputs/b.md", "content": "early-b\n"},
                    )
                ]
            )
        # New-turn invokes: marker comes from the new user message.
        match = _B_MARKER_RE.search(joined)
        if match and not self._emitted_write_b:
            self._emitted_write_b = True
            return _FakeResponse(
                tool_calls=[
                    _tool_call(
                        "call-write-b",
                        "file_write",
                        {
                            "path": "outputs/b.md",
                            "content": f"{match.group(0)}\n",
                        },
                    )
                ]
            )
        return _FakeResponse(content="second turn done")


async def test_turn_interrupt_stops_then_new_message_continues(
    tmp_path, monkeypatch
):
    _isolated(monkeypatch, tmp_path)

    fake_llm = _InterruptibleFakeLLM()
    monkeypatch.setattr(
        server_module.ProviderResolver, "resolve", lambda **_kw: fake_llm
    )

    app = create_studio_app()
    manager = app.state.session_manager
    sid = str(uuid.uuid4())
    managed = manager.create(session_id=sid)
    workspace = tmp_path / "project"
    workspace.mkdir()
    managed.studio_session.workspace_dir = str(workspace)
    managed.studio_session.taskspaces = [
        {
            "id": "default",
            "label": "default",
            "path": str(workspace),
            "mount_mode": "link",
        }
    ]
    managed.studio_session.active_taskspace_id = "default"
    confirm_gate = managed.get_confirm_gate("meta")

    async def _approve(*_args: Any, **_kwargs: Any) -> bool:
        return True

    confirm_gate.request_confirm = _approve  # type: ignore[method-assign]

    # Passthrough finalize spy: the producer's hub is marked done
    # BEFORE _finalize_chat_runtime runs, so hub-done is not a settle
    # signal. The event is set ONLY after the real finalize returns
    # successfully for this sid -- an exception or cancellation in
    # finalize must never produce a false settle signal.
    finalized = asyncio.Event()
    real_finalize = server_module._finalize_chat_runtime

    async def _spy_finalize(manager_: Any, session_id_: Any, *args: Any, **kwargs: Any):
        result = await real_finalize(manager_, session_id_, *args, **kwargs)
        if str(session_id_) == sid:
            finalized.set()
        return result

    monkeypatch.setattr(server_module, "_finalize_chat_runtime", _spy_finalize)

    async def _asgi_post(path: str, payload: dict):
        body = json.dumps(payload).encode()
        scope = {
            "type": "http",
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "query_string": b"",
            "root_path": "",
            "headers": [
                (b"host", b"testserver"),
                (b"content-type", b"application/json"),
                (b"x-agx-desktop-token", b"ed006-test-token"),
            ],
            "client": ("testclient", 50000),
            "server": ("testserver", 80),
        }
        sent: list[dict] = []
        state = {"body_sent": False}

        async def receive() -> dict:
            if not state["body_sent"]:
                state["body_sent"] = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await asyncio.Event().wait()

        async def send(message: dict) -> None:
            sent.append(message)

        task = asyncio.create_task(app(scope, receive, send))
        return task, sent

    chat_task, chat_sent = await _asgi_post(
        "/api/chat", {"session_id": sid, "user_input": "first turn task"}
    )
    try:
        for _ in range(300):
            if fake_llm.entered_second.is_set():
                break
            await asyncio.sleep(0.02)
        assert fake_llm.entered_second.is_set(), "second invoke never entered"

        # File A is already written with exact content BEFORE the
        # interrupt is sent (entered implies its tool result returned).
        a_before = sorted(tmp_path.rglob("outputs/a.md"))
        assert len(a_before) == 1
        assert a_before[0].read_text(encoding="utf-8") == "ED006-A\n"

        interrupt_task, interrupt_sent = await _asgi_post(
            "/api/session/interrupt", {"session_id": sid}
        )
        await asyncio.wait_for(asyncio.shield(interrupt_task), timeout=15)
        start_msgs = [
            m for m in interrupt_sent if m.get("type") == "http.response.start"
        ]
        assert start_msgs and start_msgs[0].get("status") == 200
        interrupt_body = b"".join(m.get("body") or b"" for m in interrupt_sent)
        assert json.loads(interrupt_body) == {
            "ok": True,
            "session_id": sid,
            "scope": "turn",
            "durable_jobs_cancelled": False,
        }

        # Interrupt response landed while the turn was still blocked:
        # stopped state is already recorded; B must not exist yet.
        assert manager.get(sid, touch=False).execution_state == "interrupted"
        assert sorted(tmp_path.rglob("outputs/b.md")) == []
        a_candidates = sorted(tmp_path.rglob("outputs/a.md"))
        assert len(a_candidates) == 1
        assert a_candidates[0].read_text(encoding="utf-8") == "ED006-A\n"

        fake_llm.release_second.set()
        await asyncio.wait_for(asyncio.shield(chat_task), timeout=20)
    finally:
        fake_llm.release_second.set()
        if not chat_task.done():
            chat_task.cancel()
            try:
                await chat_task
            except BaseException:
                pass

    # The interrupted turn produced no successful final text and
    # its early-B tool call was never dispatched to a write.
    sent_body = b"".join(m.get("body") or b"" for m in chat_sent)
    assert b"second turn done" not in sent_body
    assert sorted(tmp_path.rglob("outputs/b.md")) == []

    # Same session, new message: marker unique to THIS message.
    # Settle on the REAL producer finalize completion (the spy event
    # fires only after _finalize_chat_runtime returns), not on the
    # earlier hub-done sentinel. Only then verify the interrupted
    # state, A intact, and B still absent before sending turn 2.
    await asyncio.wait_for(finalized.wait(), timeout=15)
    assert manager.get(sid, touch=False).execution_state == "interrupted"
    assert sorted(tmp_path.rglob("outputs/b.md")) == []
    a_after = sorted(tmp_path.rglob("outputs/a.md"))
    assert len(a_after) == 1
    assert a_after[0].read_text(encoding="utf-8") == "ED006-A\n"
    finalized.clear()
    marker_b = f"ED006-B-{uuid.uuid4().hex[:12]}"
    chat2_task, _chat2_sent = await _asgi_post(
        "/api/chat",
        {
            "session_id": sid,
            "user_input": f"second turn task {marker_b}",
        },
    )
    try:
        # Normal completion: await the whole second stream, then
        # judge by the produced file below (no cancel-on-sight).
        await asyncio.wait_for(asyncio.shield(chat2_task), timeout=30)
    finally:
        if not chat2_task.done():
            chat2_task.cancel()
            try:
                await chat2_task
            except BaseException:
                pass
    # Second round also settles only on a SUCCESSFUL finalize of
    # this same sid (event was cleared after round 1 above).
    await asyncio.wait_for(finalized.wait(), timeout=15)
    b_candidates = sorted(tmp_path.rglob("outputs/b.md"))
    assert len(b_candidates) == 1, (
        f"invokes={fake_llm.invoke_calls} "
        f"sent_tail={[m.get('body') for m in _chat2_sent][-4:]}"
    )
    assert b_candidates[0].read_text(encoding="utf-8") == f"{marker_b}\n"


def test_work_item_pause_blocks_dispatch_until_resume(tmp_path, monkeypatch):
    _isolated(monkeypatch, tmp_path)
    root = tmp_path / "groups"
    root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(work_items, "_groups_root", lambda: root)

    store = WorkItemStore()
    item = store.create_item(
        "g-pause",
        title="pausable item",
        owner_kind="avatar",
        owner_id="wen",
    )
    item = store.mark_in_progress("g-pause", item.id, expected_version=item.version)
    assert item.status == "in_progress"
    version_before = item.version

    # Stale-version pause is refused with zero side effects.
    with pytest.raises(WorkItemError):
        store.pause("g-pause", item.id, expected_version=item.version + 99)
    unchanged = store.get_item("g-pause", item.id)
    assert unchanged is not None
    assert unchanged.status == "in_progress"
    assert unchanged.version == version_before

    paused = store.pause("g-pause", item.id, expected_version=item.version)
    assert paused.status == "paused"
    assert paused.resume_status == "in_progress"
    assert paused.version > version_before
    assert store.dispatch_blocked_reason("g-pause", "wen") == "owner_paused"

    # Cold read through a rebuilt store over the same tmp root.
    rebuilt = WorkItemStore()
    cold = rebuilt.get_item("g-pause", item.id)
    assert cold is not None
    assert cold.status == "paused"
    assert cold.resume_status == "in_progress"
    assert cold.version == paused.version

    resumed = rebuilt.resume("g-pause", item.id, expected_version=cold.version)
    assert resumed.status == "in_progress"
    assert resumed.version > paused.version
    assert rebuilt.dispatch_blocked_reason("g-pause", "wen") == ""
