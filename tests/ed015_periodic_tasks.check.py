#!/usr/bin/env python3
"""ED-015: daily/interval/once firing, unattended gates, failure pause.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.runtime._automation_tasks_io import (
    load_automation_tasks,
    save_automation_tasks,
)
from agenticx.runtime.automation_run_health import apply_user_enable_toggle
from agenticx.runtime.clarify import AutoSuspendClarifyGate
from agenticx.runtime.confirm import RiskAwareAutoConfirmGate, confirm_denial_note
from agenticx.studio.automation_scheduler import ServerAutomationScheduler

NOW = datetime(2026, 8, 5, 9, 30, 0)  # Wednesday
INTERVAL_NOW = datetime(2026, 8, 5, 10, 0, 0)
NEXT_DAY = datetime(2026, 8, 6, 9, 30, 0)
DONE_LINES = b'data: {"type":"done","data":{}}\n\n'
INTERRUPTED_TEXT = (
    "上次运行在完成前中断（应用退出或进程崩溃），其中的外部操作可能已部分执行。"
    "请先查看那次会话，再决定是否重跑。"
)


class _AlwaysLeader:
    async def am_i_leader(self) -> bool:
        return True

    async def start(self) -> None:
        return None

    async def stop(self) -> None:
        return None


def _isolate_storage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agenticx.studio.storage import factory as storage_factory

    monkeypatch.setattr(
        storage_factory,
        "_default_sessions_root",
        lambda: tmp_path / "sessions",
    )
    monkeypatch.setattr(
        storage_factory,
        "_default_config_dir",
        lambda: tmp_path / "cfg",
    )
    monkeypatch.delenv("AGX_STORAGE_BACKEND", raising=False)
    storage_factory.reset_storage_backend_for_testing()


def _task(
    task_id: str,
    *,
    frequency: dict[str, Any],
    prompt: str = "ED015-DAILY-PROMPT",
    **extra: Any,
) -> dict[str, Any]:
    task: dict[str, Any] = {
        "id": task_id,
        "name": task_id,
        "enabled": True,
        "frequency": frequency,
        "prompt": prompt,
    }
    task.update(extra)
    return task


def _scheduler(
    monkeypatch: pytest.MonkeyPatch,
    records: list[dict[str, Any]],
    chat_lines: bytes,
) -> ServerAutomationScheduler:
    def handler(request: httpx.Request) -> httpx.Response:
        body: Any = {}
        if request.content:
            body = json.loads(request.content.decode("utf-8"))
        records.append(
            {
                "method": request.method,
                "path": request.url.path,
                "body": body,
            }
        )
        if request.url.path == "/api/sessions":
            avatar_id = str(body.get("avatar_id") or "")
            suffix = avatar_id.split(":", 1)[-1]
            return httpx.Response(
                200, json={"session_id": f"ed015-{suffix}-sess"}
            )
        if request.url.path == "/api/chat":
            return httpx.Response(
                200,
                content=chat_lines,
                headers={"content-type": "text/event-stream"},
            )
        return httpx.Response(200, json={})

    scheduler = ServerAutomationScheduler(
        _AlwaysLeader(),  # type: ignore[arg-type]
        base_url="http://ed015.test",
        tick_interval=999,
    )
    monkeypatch.setattr(
        scheduler,
        "_http_client",
        lambda: httpx.AsyncClient(
            base_url="http://ed015.test",
            transport=httpx.MockTransport(handler),
        ),
    )
    return scheduler


async def _wait_status(task_id: str, want: str) -> dict[str, Any]:
    for _ in range(200):
        stored = {t["id"]: t for t in load_automation_tasks()}
        current = stored.get(task_id) or {}
        if current.get("lastRunStatus") == want:
            return current
        await asyncio.sleep(0.01)
    raise AssertionError(f"task {task_id} never reached status {want}")


def _chat_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [r for r in records if r["path"] == "/api/chat"]


async def test_daily_fires_and_records_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-daily",
                frequency={"type": "daily", "time": "09:30", "days": [3]},
            ),
            _task(
                "ed015-disabled",
                enabled=False,
                frequency={"type": "daily", "time": "09:30", "days": [3]},
            ),
            _task(
                "ed015-wrong-time",
                frequency={"type": "daily", "time": "10:00", "days": [3]},
            ),
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == ["ed015-daily"]
    assert await scheduler.tick(now=NOW) == []

    stored = await _wait_status("ed015-daily", "success")
    assert stored["consecutiveFailures"] == 0
    assert "lastRunError" not in stored
    assert "runningSince" not in stored
    assert stored["sessionId"] == "ed015-ed015-daily-sess"

    sessions = [r for r in records if r["path"] == "/api/sessions"]
    assert len(sessions) == 1
    assert sessions[0]["body"]["avatar_id"] == "automation:ed015-daily"
    chats = _chat_records(records)
    assert len(chats) == 1
    assert chats[0]["body"] == {
        "session_id": "ed015-ed015-daily-sess",
        "user_input": "ED015-DAILY-PROMPT",
        "mode": "interactive",
    }


async def test_interval_fires_only_on_hour_boundary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-interval",
                frequency={"type": "interval", "hours": 2, "days": [3]},
            ),
            _task(
                "ed015-interval-odd",
                frequency={"type": "interval", "hours": 3, "days": [3]},
            ),
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=INTERVAL_NOW) == ["ed015-interval"]
    stored = await _wait_status("ed015-interval", "success")
    assert stored["lastRunStatus"] == "success"
    untouched = {t["id"]: t for t in load_automation_tasks()}[
        "ed015-interval-odd"
    ]
    assert untouched.get("lastRunStatus") is None


async def test_once_fires_once_and_not_next_day(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-once",
                frequency={
                    "type": "once",
                    "date": "2026-08-05",
                    "time": "09:30",
                },
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == ["ed015-once"]
    await _wait_status("ed015-once", "success")
    assert await scheduler.tick(now=NEXT_DAY) == []
    assert len(_chat_records(records)) == 1


async def test_cron_type_never_fires(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-cron",
                frequency={"type": "cron", "expr": "* * * * *"},
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == []
    await asyncio.sleep(0.05)
    assert records == []


async def test_unattended_gate_blocks_protected_and_suspends_clarify() -> None:
    gate = RiskAwareAutoConfirmGate(unattended=True)
    assert await gate.request_confirm("q", {"risk": "low"}) is True
    assert gate.last_request is None

    decision = await gate.request_confirm(
        "q",
        {"risk": "high", "tool": "ed015_tool", "request_id": "ed015-req-1"},
    )
    assert decision is False
    assert (gate.last_request or {})["decision"] == "blocked_unattended"
    assert confirm_denial_note(gate, "ed015-req-1") == (
        "无人值守运行不批准受保护操作"
    )

    gate2 = AutoSuspendClarifyGate()
    assert await gate2.request_clarification("ED015?") == {
        "__suspended__": True
    }


async def test_third_failure_auto_pauses(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-fail",
                frequency={"type": "daily", "time": "09:30", "days": [3]},
                consecutiveFailures=2,
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(
        monkeypatch,
        records,
        b'data: {"type":"error","data":{"text":"ED015-FAIL"}}\n\n',
    )

    assert await scheduler.tick(now=NOW) == ["ed015-fail"]
    stored = await _wait_status("ed015-fail", "error")
    assert stored["lastRunError"] == "ED015-FAIL"
    assert stored["consecutiveFailures"] == 3
    assert stored["enabled"] is False
    assert stored["autoPausedReason"] == "连续失败 3 次，已自动暂停"
    assert stored["autoPausedAt"]


async def test_needs_user_action_pauses_and_reenable_recovers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-needs",
                frequency={"type": "daily", "time": "09:30", "days": [3]},
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(
        monkeypatch,
        records,
        'data: {"type":"error","data":{"text":"无人值守运行不批准受保护操作"}}\n\n'.encode(),
    )

    assert await scheduler.tick(now=NOW) == ["ed015-needs"]
    stored = await _wait_status("ed015-needs", "error")
    assert stored["consecutiveFailures"] == 1
    assert stored["enabled"] is False
    assert stored["autoPausedReason"] == "需要你处理：任务里有需要批准的操作"

    recovered = apply_user_enable_toggle(
        stored, {**stored, "enabled": True}
    )
    assert recovered["enabled"] is True
    assert recovered["consecutiveFailures"] == 0
    assert "autoPausedReason" not in recovered
    assert "autoPausedAt" not in recovered


async def test_leftover_running_since_marked_interrupted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [
            _task(
                "ed015-stuck",
                frequency={"type": "daily", "time": "23:59", "days": [3]},
                runningSince="2026-08-05T09:00:00.000Z",
                consecutiveFailures=1,
            )
        ]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=NOW) == []
    stored = {t["id"]: t for t in load_automation_tasks()}["ed015-stuck"]
    assert stored["lastRunStatus"] == "interrupted"
    assert stored["lastRunError"] == INTERRUPTED_TEXT
    assert stored["consecutiveFailures"] == 1
    assert stored["enabled"] is True
    assert "runningSince" not in stored
