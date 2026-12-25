#!/usr/bin/env python3
"""Tests for active group-member snapshots on SSE reattach.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx

from agenticx.runtime.events import RuntimeEvent
from agenticx.studio import server as server_module
from agenticx.studio.server import create_studio_app
from agenticx.studio.session_event_hub import SessionEventHub


def _parse_sse_blocks(text: str) -> list[tuple[list[str], dict[str, Any]]]:
    """Parse SSE text into (raw lines, payload) pairs for data frames."""
    parsed: list[tuple[list[str], dict[str, Any]]] = []
    for block in text.split("\n\n"):
        lines = [line for line in block.splitlines() if line]
        for line in lines:
            if line.startswith("data: "):
                try:
                    payload = json.loads(line[6:])
                except json.JSONDecodeError:
                    continue
                parsed.append((lines, payload))
    return parsed


def test_snapshot_cleared_on_reply_and_done() -> None:
    async def _run() -> None:
        hub = SessionEventHub("s1")
        await hub.publish(
            RuntimeEvent(
                type="group_typing",
                data={"agent_id": "a1", "avatar_name": "Member One"},
                agent_id="a1",
            )
        )
        await hub.publish(
            RuntimeEvent(
                type="group_progress",
                data={"agent_id": "a1", "tool_phase": "running", "tool_name": "file_read"},
                agent_id="a1",
            )
        )
        await hub.publish(
            RuntimeEvent(
                type="group_progress",
                data={"agent_id": "a2", "tool_phase": "running", "tool_name": "shell"},
                agent_id="a2",
            )
        )

        snapshots = hub.active_group_member_snapshots()
        assert {str(snap["data"]["agent_id"]) for snap in snapshots} == {"a1", "a2"}
        a1_snapshot = next(snap for snap in snapshots if snap["data"]["agent_id"] == "a1")
        assert a1_snapshot["event_type"] == "group_progress"
        assert a1_snapshot["data"]["tool_name"] == "file_read"

        # A reply clears only its own member; the other member stays active.
        await hub.publish(
            RuntimeEvent(
                type="group_reply",
                data={"agent_id": "a1", "content": "done"},
                agent_id="a1",
            )
        )
        snapshots = hub.active_group_member_snapshots()
        assert [str(snap["data"]["agent_id"]) for snap in snapshots] == ["a2"]

        # A stopped progress frame also clears its member.
        await hub.publish(
            RuntimeEvent(
                type="group_progress",
                data={"agent_id": "a2", "tool_phase": "stopped"},
                agent_id="a2",
            )
        )
        assert hub.active_group_member_snapshots() == []

        await hub.publish(
            RuntimeEvent(
                type="group_typing",
                data={"agent_id": "a3"},
                agent_id="a3",
            )
        )
        await hub.publish(
            RuntimeEvent(
                type="group_blocked",
                data={"agent_id": "a4", "reason": "waiting"},
                agent_id="a4",
            )
        )
        assert {str(snap["data"]["agent_id"]) for snap in hub.active_group_member_snapshots()} == {
            "a3",
            "a4",
        }

        await hub.publish_done()
        assert hub.active_group_member_snapshots() == []

    asyncio.run(_run())


def test_reattach_emits_active_member_snapshot_after_buffer_eviction(monkeypatch: Any) -> None:
    monkeypatch.setattr(server_module, "live_reattach_enabled", lambda: True)

    async def _run() -> None:
        app = create_studio_app()
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            created = await ac.get("/api/session")
            assert created.status_code == 200
            session_id = created.json()["session_id"]
            manager = app.state.session_manager
            manager.set_execution_state(session_id, "running")

            managed = manager.get(session_id)
            assert managed is not None
            hub = SessionEventHub(session_id, buffer_maxlen=16)
            managed.event_hub = hub

            await hub.publish(
                RuntimeEvent(
                    type="group_typing",
                    data={"agent_id": "a1", "avatar_name": "Member One"},
                    agent_id="a1",
                )
            )
            await hub.publish(
                RuntimeEvent(
                    type="group_progress",
                    data={
                        "agent_id": "a1",
                        "avatar_name": "Member One",
                        "tool_phase": "running",
                        "tool_name": "file_read",
                    },
                    agent_id="a1",
                )
            )
            for idx in range(30):
                await hub.publish(
                    RuntimeEvent(
                        type="group_token",
                        data={"agent_id": "a1", "text": f"token-{idx}"},
                        agent_id="a1",
                    )
                )

            # Sanity: early progress frames are evicted, snapshot survives.
            oldest = hub.oldest_buffered_seq()
            assert oldest is not None and oldest > 2
            assert [snap["event_type"] for snap in hub.active_group_member_snapshots()] == [
                "group_progress"
            ]
            latest_seq = hub.current_seq

            async def _finish_soon() -> None:
                await asyncio.sleep(0.1)
                await hub.publish_done()

            publisher = asyncio.create_task(_finish_soon())
            async with ac.stream(
                "GET",
                f"/api/sessions/{session_id}/stream",
                params={"since": str(latest_seq)},
            ) as response:
                assert response.status_code == 200
                text = ""
                async for chunk in response.aiter_text():
                    text += chunk
            await publisher

            frames = _parse_sse_blocks(text)
            payloads = [payload for _lines, payload in frames]
            progress_frames = [
                lines for lines, payload in frames if payload.get("type") == "group_progress"
            ]
            assert len(progress_frames) == 1
            # The synthetic snapshot frame must not carry an id line, so it
            # never disturbs the client lastSeq cursor.
            assert not any(line.startswith("id:") for line in progress_frames[0])
            progress_payload = next(p for p in payloads if p.get("type") == "group_progress")
            assert progress_payload["data"]["agent_id"] == "a1"
            assert progress_payload["data"]["tool_name"] == "file_read"
            # Evicted typing frame is not ghost-replayed.
            assert not any(p.get("type") == "group_typing" for p in payloads)
            assert any(p.get("type") == "done" for p in payloads)

    asyncio.run(_run())
