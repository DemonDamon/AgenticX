#!/usr/bin/env python3
"""Session-level async dispatcher for concurrent group chat runs.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass, field
from typing import Any


@dataclass
class GroupRunHandle:
    """Bookkeeping for one in-flight group run within a session."""

    run_id: str
    user_input: str
    started_at: float
    cancel_event: asyncio.Event
    task: asyncio.Task[None] | None = None
    active_agents: set[str] = field(default_factory=set)
    agent_cancel_events: dict[str, asyncio.Event] = field(default_factory=dict)


class GroupSessionDispatcher:
    """Coordinate concurrent group runs that share one session event hub.

    Multiple runs may be in flight at the same time. The ``on_all_idle``
    callback passed to :meth:`submit_run` fires only when the last active
    run finishes, so the shared hub is never closed early by a fast run
    while a slower sibling run is still producing events.
    """

    def __init__(self, session_id: str) -> None:
        self.session_id = str(session_id or "")
        self._lock = asyncio.Lock()
        self._runs: dict[str, GroupRunHandle] = {}

    @property
    def has_active_runs(self) -> bool:
        return bool(self._runs)

    @property
    def active_run_count(self) -> int:
        return len(self._runs)

    async def submit_run(
        self,
        *,
        run_id: str,
        user_input: str,
        run_coro_factory: Callable[[GroupRunHandle], Coroutine[Any, Any, None]],
        on_all_idle: Callable[[], Awaitable[None]] | None = None,
    ) -> GroupRunHandle:
        """Register a run and schedule its coroutine as a background task.

        The handle is registered under the lock before this method returns,
        so callers can observe the run immediately after submission.
        """
        handle = GroupRunHandle(
            run_id=str(run_id),
            user_input=str(user_input or ""),
            started_at=time.time(),
            cancel_event=asyncio.Event(),
        )

        async def _runner() -> None:
            try:
                await run_coro_factory(handle)
            finally:
                should_idle = False
                async with self._lock:
                    self._runs.pop(handle.run_id, None)
                    should_idle = len(self._runs) == 0
                if should_idle and on_all_idle is not None:
                    await on_all_idle()

        async with self._lock:
            self._runs[handle.run_id] = handle
            handle.task = asyncio.create_task(_runner())
        return handle

    def mark_agent_active(self, run_id: str, agent_id: str) -> None:
        handle = self._runs.get(str(run_id or ""))
        aid = str(agent_id or "").strip()
        if handle is not None and aid:
            handle.active_agents.add(aid)

    def mark_agent_done(self, run_id: str, agent_id: str) -> None:
        handle = self._runs.get(str(run_id or ""))
        aid = str(agent_id or "").strip()
        if handle is not None and aid:
            handle.active_agents.discard(aid)

    def is_agent_stopped(self, run_id: str, agent_id: str) -> bool:
        """Return True when ``agent_id`` was stopped within ``run_id`` only."""
        handle = self._runs.get(str(run_id or ""))
        if handle is None:
            return False
        if handle.cancel_event.is_set():
            return True
        aid = str(agent_id or "").strip()
        event = handle.agent_cancel_events.get(aid)
        return event is not None and event.is_set()

    async def stop_agent(
        self,
        agent_id: str,
        *,
        emit_stopped: Callable[[str], Awaitable[None]] | None = None,
    ) -> bool:
        """Stop one member across all active runs without affecting siblings."""
        aid = str(agent_id or "").strip()
        if not aid:
            return False
        async with self._lock:
            if not self._runs:
                return False
            for handle in self._runs.values():
                handle.agent_cancel_events.setdefault(aid, asyncio.Event()).set()
                handle.active_agents.discard(aid)
        if emit_stopped is not None:
            await emit_stopped(aid)
        return True

    async def stop_all(self) -> int:
        """Signal every active run to stop gracefully.

        Tasks are not force-cancelled here; each run winds down through its
        own finally block (or the existing interrupt machinery).
        """
        async with self._lock:
            handles = list(self._runs.values())
            for handle in handles:
                handle.cancel_event.set()
        return len(handles)

    def active_snapshot(self) -> dict[str, Any]:
        return {
            "active_runs": [
                {
                    "run_id": handle.run_id,
                    "started_at": handle.started_at,
                    "active_agents": sorted(handle.active_agents),
                }
                for handle in self._runs.values()
            ],
            "active_agents": sorted(
                {agent for handle in self._runs.values() for agent in handle.active_agents}
            ),
        }


class GroupDispatcherRegistry:
    """Lazily create and retain one dispatcher per group session."""

    def __init__(self) -> None:
        self._dispatchers: dict[str, GroupSessionDispatcher] = {}

    def get(self, session_id: str) -> GroupSessionDispatcher | None:
        return self._dispatchers.get(str(session_id or "").strip())

    def get_or_create(self, session_id: str) -> GroupSessionDispatcher:
        sid = str(session_id or "").strip()
        dispatcher = self._dispatchers.get(sid)
        if dispatcher is None:
            dispatcher = GroupSessionDispatcher(sid)
            self._dispatchers[sid] = dispatcher
        return dispatcher

    def remove_if_idle(self, session_id: str) -> bool:
        sid = str(session_id or "").strip()
        dispatcher = self._dispatchers.get(sid)
        if dispatcher is not None and not dispatcher.has_active_runs:
            del self._dispatchers[sid]
            return True
        return False
