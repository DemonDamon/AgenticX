#!/usr/bin/env python3
"""ED-096: weekly-work-report template-task chain on the server scheduler.

Offline pins only (coordinator defaults 2026-12-16):
- D2: the entry is the built-in automation template, NOT a skill; the
  template literals below mirror desktop/src/components/automation/
  templates.ts (pinned verbatim by templates.test.ts) and AutomationTab's
  handleTemplateSelect mapping (prompt/defaultPrompt, frequency copy).
- D5: server-scheduler mode with a fake clock (ED-015 patterns). tick()
  decides on naive local-time components (hour/minute/weekday), mirroring
  the Electron scheduler's local getters; lastRunAt is stored UTC. The
  assertions pass naive datetimes explicitly, so they are timezone
  independent; the machine-local zone is recorded in the impl report.
- D3/D4: real data sourcing and channel delivery are NOT exercised; the
  mock transport returns a synthetic done/error SSE. A fired run here
  proves scheduling + prompt passthrough + health recording only, never
  that a real weekly report was generated or delivered.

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
from agenticx.studio.automation_scheduler import (
    ServerAutomationScheduler,
    _should_run,
)

# Verbatim from desktop/src/components/automation/templates.ts
# (weekly-work-report); templates.test.ts pins the same literals.
TEMPLATE_NAME = "每周工作周报"
TEMPLATE_PROMPT = (
    "汇总本周的工作进展，整理代码提交、PR 合并、Issue 关闭情况，"
    "按模块分类输出结构化周报。"
)
TEMPLATE_FREQUENCY: dict[str, Any] = {"type": "daily", "time": "17:00", "days": [5]}

FRIDAY_1659 = datetime(2026, 8, 7, 16, 59)  # Friday
FRIDAY_1700 = datetime(2026, 8, 7, 17, 0)  # Friday
THURSDAY_1700 = datetime(2026, 8, 6, 17, 0)  # Thursday
DONE_LINES = b'data: {"type":"done","data":{}}\n\n'


class _AlwaysLeader:
    async def am_i_leader(self) -> bool:
        return True

    async def start(self) -> None:
        return None

    async def stop(self) -> None:
        return None


def _isolate_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from agenticx.studio.storage import factory as storage_factory

    monkeypatch.setattr(
        storage_factory, "_default_sessions_root", lambda: tmp_path / "sessions"
    )
    monkeypatch.setattr(storage_factory, "_default_config_dir", lambda: tmp_path / "cfg")
    monkeypatch.delenv("AGX_STORAGE_BACKEND", raising=False)
    storage_factory.reset_storage_backend_for_testing()


def _template_task(task_id: str, **extra: Any) -> dict[str, Any]:
    """Task record as AutomationTab.handleTemplateSelect + save produce it
    (id is assigned by the save path; a synthetic id is fixed here)."""
    task: dict[str, Any] = {
        "id": task_id,
        "name": TEMPLATE_NAME,
        "prompt": TEMPLATE_PROMPT,
        "frequency": dict(TEMPLATE_FREQUENCY),
        "enabled": True,
        "fromTemplate": "weekly-work-report",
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
        records.append({"method": request.method, "path": request.url.path, "body": body})
        if request.url.path == "/api/sessions":
            avatar_id = str(body.get("avatar_id") or "")
            suffix = avatar_id.split(":", 1)[-1]
            return httpx.Response(200, json={"session_id": f"ed096-{suffix}-sess"})
        if request.url.path == "/api/chat":
            return httpx.Response(
                200, content=chat_lines, headers={"content-type": "text/event-stream"}
            )
        return httpx.Response(200, json={})

    scheduler = ServerAutomationScheduler(
        _AlwaysLeader(),  # type: ignore[arg-type]
        base_url="http://ed096.test",
        tick_interval=999,
    )
    monkeypatch.setattr(
        scheduler,
        "_http_client",
        lambda: httpx.AsyncClient(
            base_url="http://ed096.test",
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


def test_template_literals_match_desktop_template_source() -> None:
    """Cross-surface pin: the Python literals above must stay identical to
    the desktop template source (templates.test.ts pins them on the TS side)."""
    source = (
        Path(__file__).resolve().parents[1]
        / "desktop"
        / "src"
        / "components"
        / "automation"
        / "templates.ts"
    ).read_text(encoding="utf-8")
    assert TEMPLATE_PROMPT in source
    assert 'id: "weekly-work-report"' in source
    assert 'time: "17:00", days: [5]' in source
    # No structured statistical-period fields on the template (D1).
    for key in ("periodStart", "periodEnd", "startDate", "endDate"):
        assert key not in source.split('id: "weekly-work-report"', 1)[1].split("},", 1)[0]


def test_should_run_template_frequency_friday_1700_boundary() -> None:
    task = _template_task("ed096-boundary")
    # Friday (dow=5) 17:00 fires; surrounding minutes/days do not.
    assert _should_run(task, "17:00", "2026-08-07", 5, 17) is True
    assert _should_run(task, "16:59", "2026-08-07", 5, 16) is False
    assert _should_run(task, "17:01", "2026-08-07", 5, 17) is False
    assert _should_run(task, "17:00", "2026-08-06", 4, 17) is False


async def test_template_task_fires_friday_1700_and_records_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks([_template_task("ed096-weekly")])
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(monkeypatch, records, DONE_LINES)

    assert await scheduler.tick(now=THURSDAY_1700) == []
    assert await scheduler.tick(now=FRIDAY_1659) == []
    assert await scheduler.tick(now=FRIDAY_1700) == ["ed096-weekly"]
    assert await scheduler.tick(now=FRIDAY_1700) == []

    stored = await _wait_status("ed096-weekly", "success")
    assert stored["consecutiveFailures"] == 0
    assert "lastRunError" not in stored
    assert "runningSince" not in stored
    assert stored["sessionId"] == "ed096-ed096-weekly-sess"
    assert stored["fromTemplate"] == "weekly-work-report"
    assert stored["frequency"] == TEMPLATE_FREQUENCY

    sessions = [r for r in records if r["path"] == "/api/sessions"]
    assert len(sessions) == 1
    assert sessions[0]["body"]["avatar_id"] == "automation:ed096-weekly"
    assert sessions[0]["body"]["name"] == TEMPLATE_NAME
    chats = _chat_records(records)
    assert len(chats) == 1
    assert chats[0]["body"] == {
        "session_id": "ed096-ed096-weekly-sess",
        "user_input": TEMPLATE_PROMPT,
        "mode": "interactive",
    }


async def test_template_task_third_failure_auto_pauses_and_reenable_clears(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks(
        [_template_task("ed096-fail", consecutiveFailures=2)]
    )
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(
        monkeypatch,
        records,
        b'data: {"type":"error","data":{"text":"ED096-FAIL"}}\n\n',
    )

    assert await scheduler.tick(now=FRIDAY_1700) == ["ed096-fail"]
    stored = await _wait_status("ed096-fail", "error")
    assert stored["lastRunError"] == "ED096-FAIL"
    assert stored["consecutiveFailures"] == 3
    assert stored["enabled"] is False
    assert stored["autoPausedReason"] == "连续失败 3 次，已自动暂停"
    assert stored["autoPausedAt"]

    recovered = apply_user_enable_toggle(stored, {**stored, "enabled": True})
    assert recovered["enabled"] is True
    assert recovered["consecutiveFailures"] == 0
    assert "autoPausedReason" not in recovered
    assert "autoPausedAt" not in recovered


async def test_template_task_needs_user_action_pauses_and_reenable_clears(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _isolate_storage(tmp_path, monkeypatch)
    save_automation_tasks([_template_task("ed096-needs")])
    records: list[dict[str, Any]] = []
    scheduler = _scheduler(
        monkeypatch,
        records,
        'data: {"type":"error","data":{"text":"无人值守运行不批准受保护操作"}}\n\n'.encode(),
    )

    assert await scheduler.tick(now=FRIDAY_1700) == ["ed096-needs"]
    stored = await _wait_status("ed096-needs", "error")
    assert stored["consecutiveFailures"] == 1
    assert stored["enabled"] is False
    assert stored["autoPausedReason"] == "需要你处理：任务里有需要批准的操作"

    recovered = apply_user_enable_toggle(stored, {**stored, "enabled": True})
    assert recovered["enabled"] is True
    assert recovered["consecutiveFailures"] == 0
    assert "autoPausedReason" not in recovered
    assert "autoPausedAt" not in recovered
