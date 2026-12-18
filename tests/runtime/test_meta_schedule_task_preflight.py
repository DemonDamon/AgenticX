#!/usr/bin/env python3
"""schedule_task must persist even when the crawler MCP preflight fails.

Author: Damon Li
"""

import copy
import json
from types import SimpleNamespace

import pytest

from agenticx.runtime import meta_tools


def _fake_session():
    # No MCP hub: _mcp_tool_names_by_server returns {} so the real
    # preflight reports no connected crawler tools.
    return SimpleNamespace(mcp_hub=None, connected_servers=set())


def _patch_task_store(monkeypatch, store):
    saved = {}

    def _load():
        return copy.deepcopy(store)

    def _save(tasks):
        saved["calls"] = saved.get("calls", 0) + 1
        store.clear()
        store.extend(copy.deepcopy(tasks))

    monkeypatch.setattr(
        "agenticx.runtime._automation_tasks_io.load_automation_tasks", _load)
    monkeypatch.setattr(
        "agenticx.runtime._automation_tasks_io.save_automation_tasks", _save)
    return saved


@pytest.mark.asyncio
async def test_schedule_task_persists_when_no_crawler_connected(monkeypatch):
    store = []
    _patch_task_store(monkeypatch, store)
    raw = await meta_tools.dispatch_meta_tool_async(
        "schedule_task",
        {
            "name": "selftest-timer",
            "instruction": "输出一句话：SELFTEST-TIMER",
            "frequency_type": "once",
            "date": "2026-12-20",
            "time": "09:00",
            "workspace": "/tmp/selftest-ws",
        },
        team_manager=SimpleNamespace(),
        session=_fake_session(),
    )
    result = json.loads(raw)
    assert result["ok"] is True, result
    assert result["preflight_ok"] is False
    assert len(store) == 1
    assert "SELFTEST-TIMER" in store[0]["prompt"]


@pytest.mark.asyncio
async def test_update_scheduled_task_persists_when_no_crawler_connected(
        monkeypatch):
    store = [{
        "id": "task-1",
        "name": "old name",
        "prompt": "original instruction",
        "frequency": {"type": "daily", "time": "09:00", "days": [1, 2, 3]},
        "enabled": True,
    }]
    _patch_task_store(monkeypatch, store)
    raw = await meta_tools.dispatch_meta_tool_async(
        "update_scheduled_task",
        {"task_id": "task-1", "instruction": "updated instruction body"},
        team_manager=SimpleNamespace(),
        session=_fake_session(),
    )
    result = json.loads(raw)
    assert result["ok"] is True, result
    assert "updated instruction body" in store[0]["prompt"]


def test_augment_contract_neutral_without_crawler_strategy():
    preflight = {
        "ok": False,
        "connected_servers": [],
        "firecrawl_tools": [],
        "basic_web_crawler_tools": [],
        "strategy": "",
        "hints": ["No suitable crawler tool found."],
    }
    augmented = meta_tools._augment_automation_instruction_with_contract(
        "输出一句话：hi", preflight=preflight)
    assert "输出一句话：hi" in augmented
    assert "仅使用已连接的爬虫 MCP" not in augmented
    assert "Use connected crawler MCP tools only" not in augmented
