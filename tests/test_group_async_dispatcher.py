#!/usr/bin/env python3
"""Tests for async group dispatch, per-agent stop, and control routes.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agenticx.runtime.group_router import GroupChatRouter
from agenticx.studio import server as server_module
from agenticx.studio.group_dispatcher import GroupSessionDispatcher
from agenticx.studio.server import create_studio_app


def test_concurrent_runs_share_hub_and_idle_once() -> None:
    async def _run() -> None:
        dispatcher = GroupSessionDispatcher("sess-concurrent")
        idle_calls = 0
        slow_gate = asyncio.Event()

        async def _on_all_idle() -> None:
            nonlocal idle_calls
            idle_calls += 1

        async def _fast_factory(handle: Any) -> None:
            dispatcher.mark_agent_active(handle.run_id, "a1")
            dispatcher.mark_agent_done(handle.run_id, "a1")

        async def _slow_factory(handle: Any) -> None:
            dispatcher.mark_agent_active(handle.run_id, "a2")
            await slow_gate.wait()
            dispatcher.mark_agent_done(handle.run_id, "a2")

        fast = await dispatcher.submit_run(
            run_id="run-fast",
            user_input="fast",
            run_coro_factory=_fast_factory,
            on_all_idle=_on_all_idle,
        )
        slow = await dispatcher.submit_run(
            run_id="run-slow",
            user_input="slow",
            run_coro_factory=_slow_factory,
            on_all_idle=_on_all_idle,
        )
        assert fast.task is not None and slow.task is not None
        await fast.task
        await asyncio.sleep(0)
        # The fast run finished while the slow run is still active: the
        # shared hub must stay open, so on_all_idle must not have fired.
        assert idle_calls == 0
        assert dispatcher.has_active_runs is True
        assert dispatcher.active_run_count == 1
        snapshot = dispatcher.active_snapshot()
        assert [item["run_id"] for item in snapshot["active_runs"]] == ["run-slow"]
        assert snapshot["active_agents"] == ["a2"]

        slow_gate.set()
        await slow.task
        assert idle_calls == 1
        assert dispatcher.has_active_runs is False
        assert dispatcher.active_snapshot() == {"active_runs": [], "active_agents": []}

    asyncio.run(_run())


def test_stop_single_agent_isolates_siblings_and_future_runs() -> None:
    async def _run() -> None:
        dispatcher = GroupSessionDispatcher("sess-stop")
        emitted: list[str] = []

        async def _emit_stopped(agent_id: str) -> None:
            emitted.append(agent_id)

        gate = asyncio.Event()

        async def _factory(handle: Any) -> None:
            dispatcher.mark_agent_active(handle.run_id, "a1")
            dispatcher.mark_agent_active(handle.run_id, "a2")
            await gate.wait()

        handle1 = await dispatcher.submit_run(
            run_id="run-1", user_input="one", run_coro_factory=_factory
        )
        await asyncio.sleep(0)
        assert dispatcher.is_agent_stopped("run-1", "a1") is False
        assert dispatcher.is_agent_stopped("run-1", "a2") is False

        stopped = await dispatcher.stop_agent("a1", emit_stopped=_emit_stopped)
        assert stopped is True
        assert emitted == ["a1"]
        # Only a1 is stopped inside run-1; sibling a2 keeps running.
        assert dispatcher.is_agent_stopped("run-1", "a1") is True
        assert dispatcher.is_agent_stopped("run-1", "a2") is False
        assert dispatcher.active_snapshot()["active_agents"] == ["a2"]
        # Router-level check: pre-stopped member short-circuits before LLM.
        def _get_avatar(agent_id: str) -> Any:
            return SimpleNamespace(
                name=f"Member {agent_id}",
                role="Engineer",
                system_prompt="",
                avatar_url="",
                default_provider="",
                default_model="",
            )

        def _llm_factory(provider: Any, model: Any) -> Any:
            raise AssertionError("llm_factory must not be called for a stopped member")

        router = GroupChatRouter(
            avatar_registry=SimpleNamespace(get_avatar=_get_avatar),  # type: ignore[arg-type]
            llm_factory=_llm_factory,
            max_tool_rounds=5,
            should_stop_agent=lambda aid: dispatcher.is_agent_stopped("run-1", aid),
        )
        assert await router._should_stop_for_agent(lambda: False, "a1") is True
        assert await router._should_stop_for_agent(lambda: False, "a2") is False

        reply = await router._run_one_target(
            base_session=SimpleNamespace(
                provider_name="p",
                model_name="m",
                workspace_dir=None,
                context_files={},
                taskspaces=[],
                scratchpad={},
            ),
            context=SimpleNamespace(render_recent_dialogue=lambda: ""),
            group_id="g1",
            group_name="group",
            avatar_id="a1",
            user_input="hello",
            quoted_content="",
            should_stop=lambda: False,
            force_reply=True,
        )
        assert reply.skipped is True
        assert reply.event_type == "group_skipped"
        assert reply.content == ""
        assert reply.agent_id == "a1"



        # Empty agent id is a no-op.
        assert await dispatcher.stop_agent("  ") is False

        gate.set()
        assert handle1.task is not None
        await handle1.task

        # A future run dispatching a1 again must not inherit the stop flag.
        async def _factory2(handle: Any) -> None:
            dispatcher.mark_agent_active(handle.run_id, "a1")

        handle2 = await dispatcher.submit_run(
            run_id="run-2", user_input="two", run_coro_factory=_factory2
        )
        assert handle2.task is not None
        await handle2.task
        assert dispatcher.is_agent_stopped("run-2", "a1") is False

    asyncio.run(_run())


def test_async_dispatch_and_group_control_routes(monkeypatch: Any) -> None:
    from agenticx.runtime.group_router import GroupReply

    monkeypatch.setattr(server_module, "live_reattach_enabled", lambda: True)
    captured: dict[str, Any] = {}

    agent_holder: dict[str, str] = {}

    class _FakeGroupRouter:
        def __init__(self, **kwargs: Any) -> None:
            captured["init_kwargs"] = kwargs
            self._should_stop_agent = kwargs.get("should_stop_agent")

        def pick_targets(self, **_kwargs: Any) -> list:
            return []

        def _plain_targets_in_text(self, *_args: Any, **_kwargs: Any) -> list:
            return []

        async def run_group_turn(self, **kwargs: Any):
            captured.update(kwargs)
            should_stop_agent = self._should_stop_agent or (lambda _aid: False)
            agent_id = agent_holder.get("id", "a1")
            # Poll the per-agent stop flag like the real runtime would.
            for _ in range(500):
                if should_stop_agent(agent_id):
                    break
                await asyncio.sleep(0.02)
            yield GroupReply(
                agent_id=agent_id,
                avatar_name="Member One",
                avatar_url="",
                content="",
                skipped=True,
                event_type="group_skipped",
            )

    monkeypatch.setattr(server_module, "GroupChatRouter", _FakeGroupRouter)
    monkeypatch.setattr(
        server_module.ProviderResolver, "resolve", lambda **_kwargs: object()
    )

    app = create_studio_app()
    manager = app.state.session_manager
    avatar_registry = app.state.avatar_registry
    with TestClient(app) as client:
        group_registry = app.state.group_registry
        session_id = client.get("/api/session").json()["session_id"]
        a1 = avatar_registry.create_avatar(name="Member One", role="Engineer")
        agent_holder["id"] = a1.id
        group = group_registry.create_group(
            name="Async Group", avatar_ids=[a1.id], routing="intelligent"
        )

        resp = client.post(
            "/api/chat",
            json={
                "session_id": session_id,
                "group_id": group.id,
                "user_input": "async hello",
                "async_dispatch": True,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["ok"] is True
        assert body["accepted"] is True
        assert body["session_id"] == session_id
        assert str(body["run_id"]).startswith("grun_")

        # The run is registered synchronously before the JSON response returns.
        active_resp = client.get(f"/api/sessions/{session_id}/group/active")
        assert active_resp.status_code == 200
        active_body = active_resp.json()
        assert active_body["ok"] is True
        assert active_body["session_id"] == session_id
        assert [item["run_id"] for item in active_body["active_runs"]] == [body["run_id"]]

        bad_resp = client.post(
            f"/api/sessions/{session_id}/group/stop-agent", json={"agent_id": "  "}
        )
        assert bad_resp.status_code == 400

        stop_resp = client.post(
            f"/api/sessions/{session_id}/group/stop-agent", json={"agent_id": a1.id}
        )
        assert stop_resp.status_code == 200
        stop_body = stop_resp.json()
        assert stop_body["ok"] is True
        assert stop_body["session_id"] == session_id
        assert stop_body["agent_id"] == a1.id
        assert stop_body["stopped"] is True

        # Wait until the background run drains and the registry goes idle.
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            drained = client.get(f"/api/sessions/{session_id}/group/active").json()
            if not drained["active_runs"]:
                break
            time.sleep(0.05)
        assert drained["active_runs"] == []

        # Server-side contract: user message persisted once, before dispatch.
        assert captured.get("skip_user_append") is True
        assert callable((captured.get("init_kwargs") or {}).get("should_stop_agent"))
        managed = manager.get(session_id)
        assert managed is not None
        history = list(getattr(managed.studio_session, "chat_history", []) or [])
        user_rows = [
            row
            for row in history
            if row.get("role") == "user" and "async hello" in str(row.get("content") or "")
        ]
        assert len(user_rows) == 1


@pytest.mark.asyncio
async def test_run_group_turn_forwards_skip_user_append() -> None:
    captured: dict[str, Any] = {}

    async def _fake_iter(_self: Any, **kwargs: Any):
        captured.update(kwargs)
        if False:
            yield

    from unittest.mock import patch

    router = GroupChatRouter.__new__(GroupChatRouter)
    session = SimpleNamespace(scratchpad={})
    with patch.object(GroupChatRouter, "_iter_group_turn", _fake_iter):
        async for _ in router.run_group_turn(
            base_session=session,
            group_id="g1",
            group_name="group",
            routing="intelligent",
            group_avatar_ids=["a1"],
            mentioned_avatar_ids=[],
            user_input="hello",
            quoted_content="",
            should_stop=lambda: False,
            skip_user_append=True,
        ):
            pass
    assert captured["skip_user_append"] is True
