#!/usr/bin/env python3
"""Regression tests for SessionManager.wait_for_interrupted_runtime.

Bug (found in GUI E2E): a turn that ends interrupted keeps its event hub
(by design, for reconnect replay). The next chat request waited for the
hub to be cleared/swapped before proceeding — but clearing only happens
after that wait, so every subsequent message timed out after 2s with
HTTP 409 "Previous interrupted run is still stopping". A hub whose
producer already published done must count as settled.
"""
from __future__ import annotations

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.studio.session_event_hub import SessionEventHub
from agenticx.studio.session_manager import ManagedSession, SessionManager


def _manager_with_hub(tmp_path, *, done: bool) -> tuple[SessionManager, SessionEventHub]:
    import asyncio as _asyncio

    manager = SessionManager()
    managed = ManagedSession(session_id="hub-wait-test", studio_session=StudioSession())
    hub = SessionEventHub("hub-wait-test")
    # Helper hubs are producer-owned (chat turn in flight / finished);
    # sink-minted post-turn hubs are covered by their own test below.
    hub.mark_producer_attached()
    if done:
        _asyncio.run(hub.publish_done(persist=False))
    managed.event_hub = hub
    manager._sessions["hub-wait-test"] = managed
    return manager, hub


class TestWaitForInterruptedRuntime:
    def test_running_hub_is_not_settled(self, tmp_path):
        manager, _hub = _manager_with_hub(tmp_path, done=False)
        manager._sessions["hub-wait-test"].execution_state = "running"
        settled = _run_wait(manager)
        assert settled is False

    def test_done_hub_counts_as_settled(self, tmp_path):
        manager, _hub = _manager_with_hub(tmp_path, done=True)
        settled = _run_wait(manager)
        assert settled is True

    def test_post_turn_sink_hub_without_producer_settles(self, tmp_path):
        """A tool finishing after its turn ended publishes through the
        async sink, which re-ensures a fresh hub (the old one is done).
        That hub never gets a producer or a publish_done, so waiting on
        it wedged every later chat request at HTTP 409 (GUI E2E session
        5369beba, W5 promotion: promoted bash task completed post-turn).
        """
        manager, hub1 = _manager_with_hub(tmp_path, done=True)
        hub2 = manager.ensure_event_hub("hub-wait-test")
        assert hub2 is not hub1
        assert not hub2.is_runtime_done
        assert not hub2.has_producer
        assert _run_wait(manager) is True

    def test_cleared_hub_counts_as_settled(self, tmp_path):
        manager, _hub = _manager_with_hub(tmp_path, done=False)
        manager.clear_event_hub("hub-wait-test")
        assert _run_wait(manager) is True

    def test_publish_done_sets_flag_before_bus_flush(self, tmp_path):
        """publish_done must mark done even if the bus flush never returns.

        The producer-finally path can be cancelled while flushing; the
        done flag has to win that race or later turns deadlock behind a
        hub that will never be cleared.
        """
        import asyncio as _asyncio

        class _HangingBus:
            async def event_append(self, *args, **kwargs):
                await _asyncio.sleep(60)

        async def _scenario() -> bool:
            hub = SessionEventHub("hub-wait-test", coordination_bus=_HangingBus())
            hub._bus_pending_tokens = ["partial token"]
            done_task = _asyncio.create_task(hub.publish_done())
            await _asyncio.sleep(0.3)
            settled = hub.is_runtime_done
            done_task.cancel()
            try:
                await done_task
            except _asyncio.CancelledError:
                pass
            return settled

        assert _asyncio.run(_scenario()) is True

    def test_interrupted_state_alone_does_not_release_next_turn(self, tmp_path):
        """The stop RPC flips execution_state to interrupted immediately,
        while the previous producer is still unwinding toward its finally
        (which commits the interrupted partial + notice). Releasing the
        next turn on that signal alone let it fence the previous producer,
        whose finalize then skipped the partial commit entirely
        (GUI E2E session 84c5d360: partial lost from both views, model
        saw a fresh conversation). With a live hub, only publish_done
        (or hub replacement/clear) settles.
        """
        import asyncio as _asyncio

        manager, hub = _manager_with_hub(tmp_path, done=False)
        managed = manager._sessions["hub-wait-test"]
        managed.execution_state = "interrupted"
        assert _run_wait(manager) is False
        _asyncio.run(hub.publish_done(persist=False))
        assert _run_wait(manager) is True


def _run_wait(manager: SessionManager) -> bool:
    import asyncio as _asyncio

    async def _wait() -> bool:
        return await manager.wait_for_interrupted_runtime(
            "hub-wait-test", timeout_seconds=0.2, poll_interval_seconds=0.01
        )

    return _asyncio.run(_wait())
