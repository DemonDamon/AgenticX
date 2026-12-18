#!/usr/bin/env python3
"""Turn-end hub cleanup must not close the next turn's hub.

Author: Damon Li
"""

import uuid

import pytest

from agenticx.studio.session_manager import SessionManager


@pytest.mark.asyncio
async def test_clear_event_hub_with_stale_expected_keeps_new_hub():
    mgr = SessionManager()
    sid = "selftest-hub-%s" % uuid.uuid4().hex[:8]
    mgr.create(session_id=sid)
    try:
        hub1 = mgr.ensure_event_hub(sid)
        await hub1.publish_done(persist=False)
        hub2 = mgr.ensure_event_hub(sid)
        assert hub2 is not hub1

        # Previous turn finalize clears with its own (stale) hub: the new
        # turn's hub must survive.
        mgr.clear_event_hub(sid, expected_hub=hub1)
        assert not hub2.is_closed
        assert mgr.get_event_hub(sid) is hub2

        # Clearing with the current hub still closes it.
        mgr.clear_event_hub(sid, expected_hub=hub2)
        assert mgr.get_event_hub(sid) is None
    finally:
        mgr.delete(sid)


@pytest.mark.asyncio
async def test_clear_event_hub_without_expected_closes_current():
    mgr = SessionManager()
    sid = "selftest-hub-%s" % uuid.uuid4().hex[:8]
    mgr.create(session_id=sid)
    try:
        hub = mgr.ensure_event_hub(sid)
        mgr.clear_event_hub(sid)
        assert hub.is_closed
        assert mgr.get_event_hub(sid) is None
    finally:
        mgr.delete(sid)
