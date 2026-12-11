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
    if done:
        _asyncio.run(hub.publish_done(persist=False))
    managed.event_hub = hub
    manager._sessions["hub-wait-test"] = managed
    return manager, hub


class TestWaitForInterruptedRuntime:
    def test_running_hub_is_not_settled(self, tmp_path):
        manager, _hub = _manager_with_hub(tmp_path, done=False)
        settled = _run_wait(manager)
        assert settled is False

    def test_done_hub_counts_as_settled(self, tmp_path):
        manager, _hub = _manager_with_hub(tmp_path, done=True)
        settled = _run_wait(manager)
        assert settled is True

    def test_cleared_hub_counts_as_settled(self, tmp_path):
        manager, _hub = _manager_with_hub(tmp_path, done=False)
        manager.clear_event_hub("hub-wait-test")
        assert _run_wait(manager) is True


def _run_wait(manager: SessionManager) -> bool:
    import asyncio as _asyncio

    async def _wait() -> bool:
        return await manager.wait_for_interrupted_runtime(
            "hub-wait-test", timeout_seconds=0.2, poll_interval_seconds=0.01
        )

    return _asyncio.run(_wait())
