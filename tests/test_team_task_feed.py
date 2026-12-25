#!/usr/bin/env python3
"""Tests for the unified team task feed aggregation and overview route.

Author: Damon Li
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.flow.store import DEFAULT_ACTOR
from agenticx.studio.team_routes import _read_session_tail_preview, register_team_routes
from agenticx.team.registry import TeamRegistry
from agenticx.team.task_feed import (
    _clean_preview_text,
    _clean_session_title,
    _to_ts,
    build_team_overview,
    normalize_chat_session,
    normalize_expert_session,
    normalize_flow_run,
    normalize_graph_run,
    normalize_work_item,
)

MAIN_GROUP = {"id": "gmain", "name": "Main group", "group_kind": "main", "avatar_ids": ["av1"]}
SUB_GROUP = {"id": "gsub", "name": "Sub group", "group_kind": "sub", "avatar_ids": ["av2"]}


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def _work_item(**overrides):
    item = {
        "id": "wi_1",
        "group_id": "gmain",
        "title": "Write the spec",
        "status": "open",
        "owner_kind": "avatar",
        "owner_id": "av1",
        "artifact_paths": ["out/spec.md"],
        "source_session_id": "sess-1",
        "source_preview": "preview text",
        "version": 3,
        "created_at": _iso(1_700_000_000.0),
        "updated_at": _iso(1_700_000_100.0),
    }
    item.update(overrides)
    return item


def _flow_run(**overrides):
    run = {
        "run_id": "run1",
        "team_id": "t1",
        "flow_id": "flow1",
        "status": "running",
        "definition": {"name": "Weekly report flow"},
        "artifact_refs": [{"path": "reports/w1.md"}, {"title": "no path"}, "plain.txt"],
        "created_by": DEFAULT_ACTOR,
        "created_at": _iso(1_700_000_200.0),
        "updated_at": _iso(1_700_000_300.0),
    }
    run.update(overrides)
    return run


def _graph_run(**overrides):
    run = {
        "run_id": "gr1",
        "session_id": "sess-graph",
        "group_id": "gsub",
        "status": "open",
        "nodes": {
            "n1": {"id": "n1", "kind": "agent", "label": "meta", "agent_id": "__meta__"},
            "n2": {
                "id": "n2",
                "kind": "task",
                "label": "\u3010\u4efb\u52a1\u540d\u79f0\u3011chengfeng research\nsecond line",
                "agent_id": "av2",
            },
        },
        "artifacts": [{"path_or_uri": "notes/a.md"}],
    }
    run.update(overrides)
    return run


# ---------------------------------------------------------------------------
# _to_ts
# ---------------------------------------------------------------------------


def test_to_ts_numeric_seconds_and_millis():
    assert _to_ts(1_700_000_000) == 1_700_000_000.0
    assert _to_ts(1_700_000_000_000) == 1_700_000_000.0
    assert _to_ts(1_700_000_000.5) == 1_700_000_000.5


def test_to_ts_iso_variants():
    expected = 1_700_000_000.0
    assert _to_ts(_iso(expected)) == expected
    assert _to_ts("2023-11-14T22:13:20Z") == expected
    assert _to_ts("2023-11-14T22:13:20") == expected
    assert _to_ts("2023-11-15T00:13:20+02:00") == expected


def test_to_ts_garbage_is_zero():
    assert _to_ts(None) == 0.0
    assert _to_ts("") == 0.0
    assert _to_ts("not-a-date") == 0.0
    assert _to_ts(object()) == 0.0


# ---------------------------------------------------------------------------
# normalize_work_item
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("open", "in_progress"),
        ("in_progress", "in_progress"),
        ("submitted", "review"),
        ("accepted", "done"),
        ("paused", "stopped"),
        ("cancelled", "stopped"),
        ("mystery", "in_progress"),
    ],
)
def test_work_item_status_mapping(raw, expected):
    row = normalize_work_item(_work_item(status=raw), group=MAIN_GROUP)
    assert row["status"] == expected
    assert row["raw_status"] == raw


def test_work_item_fields():
    row = normalize_work_item(_work_item(), group=MAIN_GROUP)
    assert row["kind"] == "task"
    assert row["source"] == "work_item"
    assert row["id"] == "wi_1"
    assert row["title"] == "Write the spec"
    assert row["initiator_kind"] == "human"
    assert row["initiator_id"] == ""
    assert row["initiator_name"] == "\u6211"
    assert row["owner_kind"] == "avatar"
    assert row["owner_id"] == "av1"
    assert row["group_id"] == "gmain"
    assert row["group_name"] == "Main group"
    assert row["group_kind"] == "main"
    assert row["session_id"] == "sess-1"
    assert row["created_at_ts"] == 1_700_000_000.0
    assert row["updated_at_ts"] == 1_700_000_100.0
    assert row["artifact_paths"] == ["out/spec.md"]
    assert row["source_preview"] == "preview text"
    assert row["version"] == 3


def test_work_item_without_version_omits_version():
    item = _work_item()
    del item["version"]
    row = normalize_work_item(item, group=SUB_GROUP)
    assert "version" not in row
    assert row["group_kind"] == "sub"


def test_group_id_field_name_fallback():
    group = {"group_id": "gx", "group_name": "Alt name"}
    row = normalize_work_item(_work_item(), group=group)
    assert row["group_id"] == "gx"
    assert row["group_name"] == "Alt name"
    assert row["group_kind"] == ""


# ---------------------------------------------------------------------------
# normalize_flow_run
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("running", "in_progress"),
        ("waiting_human", "review"),
        ("succeeded", "done"),
        ("failed", "stopped"),
        ("cancelled", "stopped"),
        ("whatever", "stopped"),
    ],
)
def test_flow_status_mapping(raw, expected):
    row = normalize_flow_run(_flow_run(status=raw))
    assert row["status"] == expected
    assert row["raw_status"] == raw


def test_flow_fields_human_initiator():
    row = normalize_flow_run(_flow_run())
    assert row["source"] == "flow_run"
    assert row["id"] == "run1"
    assert row["title"] == "Weekly report flow"
    assert row["initiator_kind"] == "human"
    assert row["initiator_id"] == ""
    assert row["initiator_name"] == "\u6211"
    assert row["group_id"] == ""
    assert row["group_kind"] == ""
    assert row["group_name"] == ""
    assert row["artifact_paths"] == ["reports/w1.md", "plain.txt"]
    assert row["created_at_ts"] == 1_700_000_200.0
    assert row["updated_at_ts"] == 1_700_000_300.0


def test_flow_agent_initiator():
    row = normalize_flow_run(_flow_run(created_by="av9"))
    assert row["initiator_kind"] == "agent"
    assert row["initiator_id"] == "av9"
    assert row["initiator_name"] == "av9"


def test_flow_title_fallbacks():
    assert normalize_flow_run(_flow_run(definition={}, flow_id="fx"))["title"] == "fx"
    assert normalize_flow_run(_flow_run(definition={}, flow_id="", run_id="rx"))["title"] == "rx"


# ---------------------------------------------------------------------------
# normalize_graph_run
# ---------------------------------------------------------------------------


def test_graph_title_parses_task_name_marker():
    run = _graph_run()
    row = normalize_graph_run(run, group=SUB_GROUP, sessions_by_id={})
    assert row["source"] == "graph_run"
    assert row["title"] == "chengfeng research"
    assert row["owner_id"] == "av2"
    assert row["owner_kind"] == "avatar"
    assert row["initiator_kind"] == "human"
    assert row["initiator_name"] == "\u6211"
    assert row["session_id"] == "sess-graph"
    assert row["group_id"] == "gsub"
    assert row["artifact_paths"] == ["notes/a.md"]


def test_graph_without_task_node_returns_none():
    run = _graph_run(
        nodes=[
            {"id": "a", "kind": "agent", "label": "Planner", "agent_id": "__meta__"},
            {"id": "b", "kind": "human", "label": "Reviewer", "agent_id": None},
        ]
    )
    assert normalize_graph_run(run, group=SUB_GROUP, sessions_by_id={}) is None


def test_graph_title_truncation():
    long_label = "x" * 120
    run = _graph_run(
        nodes=[{"id": "t", "kind": "task", "label": long_label, "agent_id": "av2"}]
    )
    row = normalize_graph_run(run, group=SUB_GROUP, sessions_by_id={})
    assert row["title"] == long_label[:80]


def test_graph_status_running_session_wins():
    sessions = {"sess-graph": {"session_id": "sess-graph", "execution_state": "running"}}
    row = normalize_graph_run(_graph_run(status="open"), group=SUB_GROUP, sessions_by_id=sessions)
    assert row["status"] == "in_progress"
    assert row["raw_status"] == "open"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("succeeded", "done"),
        ("completed", "done"),
        ("done", "done"),
        ("closed", "done"),
        ("failed", "stopped"),
        ("cancelled", "stopped"),
        ("returned", "stopped"),
        ("open", "review"),
    ],
)
def test_graph_status_mapping(raw, expected):
    row = normalize_graph_run(_graph_run(status=raw), group=SUB_GROUP, sessions_by_id={})
    assert row["status"] == expected
    assert row["raw_status"] == raw


def test_graph_time_falls_back_to_session():
    sessions = {
        "sess-graph": {
            "session_id": "sess-graph",
            "execution_state": "idle",
            "created_at": _iso(1_700_000_500.0),
            "updated_at": _iso(1_700_000_600.0),
        }
    }
    row = normalize_graph_run(_graph_run(), group=SUB_GROUP, sessions_by_id=sessions)
    assert row["created_at_ts"] == 1_700_000_500.0
    assert row["updated_at_ts"] == 1_700_000_600.0


def test_graph_meta_owner_kind():
    run = _graph_run(
        nodes=[{"id": "t", "kind": "task", "label": "Meta task", "agent_id": "__meta__"}]
    )
    row = normalize_graph_run(run, group=SUB_GROUP, sessions_by_id={})
    assert row["owner_kind"] == "meta"
    assert row["owner_id"] == "__meta__"


def test_graph_projection_ephemeral_returns_none():
    run = _graph_run(meta={"ephemeral": True})
    assert normalize_graph_run(run, group=SUB_GROUP, sessions_by_id={}) is None


def test_graph_projection_presence_source_returns_none():
    run = _graph_run(meta={"source": "presence"})
    assert normalize_graph_run(run, group=SUB_GROUP, sessions_by_id={}) is None


def test_graph_projection_non_dict_meta_with_task_node_still_rows():
    run = _graph_run(meta="unexpected")
    row = normalize_graph_run(run, group=SUB_GROUP, sessions_by_id={})
    assert row is not None
    assert row["title"] == "chengfeng research"


def _graph_run_with_task_statuses(statuses):
    nodes = [
        {
            "id": f"t{index}",
            "kind": "task",
            "label": f"task {index}",
            "agent_id": "av2",
            "status": status,
        }
        for index, status in enumerate(statuses)
    ]
    return _graph_run(status="open", nodes=nodes)


@pytest.mark.parametrize("terminal_state", ["interrupted", "failed"])
def test_graph_open_status_stopped_on_interrupted_or_failed_session(terminal_state):
    sessions = {
        "sess-graph": {
            "session_id": "sess-graph",
            "execution_state": terminal_state,
        }
    }
    row = normalize_graph_run(_graph_run(status="open"), group=SUB_GROUP, sessions_by_id=sessions)
    assert row is not None
    assert row["status"] == "stopped"


@pytest.mark.parametrize("terminal_state", ["interrupted", "failed"])
def test_graph_completed_nodes_stopped_on_interrupted_or_failed_session(terminal_state):
    sessions = {
        "sess-graph": {
            "session_id": "sess-graph",
            "execution_state": terminal_state,
        }
    }
    row = normalize_graph_run(
        _graph_run_with_task_statuses(["completed"]),
        group=SUB_GROUP,
        sessions_by_id=sessions,
    )
    assert row is not None
    assert row["status"] == "stopped"


@pytest.mark.parametrize("node_status", ["done", "completed", "succeeded"])
def test_graph_idle_all_completed_nodes_done(node_status):
    sessions = {
        "sess-graph": {
            "session_id": "sess-graph",
            "execution_state": "idle",
        }
    }
    row = normalize_graph_run(
        _graph_run_with_task_statuses([node_status, "completed"]),
        group=SUB_GROUP,
        sessions_by_id=sessions,
    )
    assert row is not None
    assert row["status"] == "done"


@pytest.mark.parametrize("node_status", ["ready", "running", "pending", ""])
def test_graph_idle_unfinished_node_stopped(node_status):
    sessions = {
        "sess-graph": {
            "session_id": "sess-graph",
            "execution_state": "idle",
        }
    }
    row = normalize_graph_run(
        _graph_run_with_task_statuses(["completed", node_status]),
        group=SUB_GROUP,
        sessions_by_id=sessions,
    )
    assert row is not None
    assert row["status"] == "stopped"


def test_graph_idle_default_node_without_status_stopped():
    sessions = {
        "sess-graph": {
            "session_id": "sess-graph",
            "execution_state": "idle",
        }
    }
    row = normalize_graph_run(_graph_run(status="open"), group=SUB_GROUP, sessions_by_id=sessions)
    assert row is not None
    assert row["status"] == "stopped"


def test_graph_failed_raw_stays_stopped_on_terminal_session():
    sessions = {
        "sess-graph": {"session_id": "sess-graph", "execution_state": "idle"}
    }
    row = normalize_graph_run(_graph_run(status="failed"), group=SUB_GROUP, sessions_by_id=sessions)
    assert row is not None
    assert row["status"] == "stopped"


def test_graph_open_status_stays_review_without_session():
    row = normalize_graph_run(_graph_run(status="open"), group=SUB_GROUP, sessions_by_id={})
    assert row is not None
    assert row["status"] == "review"


def test_graph_open_status_stays_review_on_non_terminal_session():
    sessions = {
        "sess-graph": {"session_id": "sess-graph", "execution_state": "waiting"}
    }
    row = normalize_graph_run(_graph_run(status="open"), group=SUB_GROUP, sessions_by_id=sessions)
    assert row is not None
    assert row["status"] == "review"


# ---------------------------------------------------------------------------
# normalize_chat_session
# ---------------------------------------------------------------------------


def test_chat_running_session_row():
    session = {
        "session_id": "sess-chat",
        "avatar_id": "group:gsub",
        "session_name": "Discuss roadmap",
        "execution_state": "running",
        "updated_at": _iso(1_700_000_700.0),
        "created_at": _iso(1_700_000_650.0),
    }
    row = normalize_chat_session(
        session,
        group=SUB_GROUP,
        active_agents_by_session={"sess-chat": ["av2", "av1"]},
        has_execution_evidence=True,
    )
    assert row is not None
    assert row["source"] == "chat_session"
    assert row["title"] == "Discuss roadmap"
    assert row["status"] == "in_progress"
    assert row["owner_id"] == "av2"
    assert row["initiator_kind"] == "human"


def test_chat_title_fallback_uses_session_suffix():
    session = {
        "session_id": "abcdef123456",
        "avatar_id": "group:gsub",
        "session_name": "",
        "execution_state": "running",
    }
    row = normalize_chat_session(
        session, group=SUB_GROUP, active_agents_by_session={}, has_execution_evidence=True
    )
    assert row is not None
    assert row["title"].startswith("\u7fa4\u804a\u4efb\u52a1")
    assert row["title"].endswith("123456")
    assert row["owner_id"] == ""


def test_chat_finished_session_not_a_task():
    session = {
        "session_id": "sess-idle",
        "avatar_id": "group:gsub",
        "session_name": "Casual chat",
        "execution_state": "idle",
    }
    assert (
        normalize_chat_session(session, group=SUB_GROUP, active_agents_by_session={}) is None
    )


def test_chat_running_without_evidence_returns_none():
    session = {
        "session_id": "sess-chat",
        "avatar_id": "group:gsub",
        "session_name": "Plain Q&A",
        "execution_state": "running",
    }
    assert normalize_chat_session(session, group=SUB_GROUP) is None
    assert (
        normalize_chat_session(session, group=SUB_GROUP, has_execution_evidence=False) is None
    )
    row = normalize_chat_session(session, group=SUB_GROUP, has_execution_evidence=True)
    assert row is not None
    assert row["source"] == "chat_session"


# ---------------------------------------------------------------------------
# normalize_expert_session
# ---------------------------------------------------------------------------


def _expert_session(**overrides):
    session = {
        "session_id": "sess-expert-1",
        "avatar_id": "av-expert",
        "session_name": "[委派] 为游戏设计音效方案",
        "execution_state": "idle",
        "created_at": _iso(1_700_001_000.0),
        "updated_at": _iso(1_700_001_100.0),
    }
    session.update(overrides)
    return session


def test_expert_delegated_idle_session_row():
    row = normalize_expert_session(_expert_session())
    assert row is not None
    assert row["kind"] == "task"
    assert row["source"] == "expert_session"
    assert row["id"] == "sess-expert-1"
    assert row["session_id"] == "sess-expert-1"
    assert row["title"] == "为游戏设计音效方案"
    assert row["status"] == "done"
    assert row["raw_status"] == "idle"
    assert row["initiator_kind"] == "human"
    assert row["initiator_id"] == ""
    assert row["initiator_name"] == "我"
    assert row["owner_kind"] == "avatar"
    assert row["owner_id"] == "av-expert"
    assert row["group_id"] == ""
    assert row["group_name"] == ""
    assert row["group_kind"] == ""
    assert row["created_at_ts"] == 1_700_001_000.0
    assert row["updated_at_ts"] == 1_700_001_100.0


def test_expert_delegated_bracket_variant_and_parent_session():
    row = normalize_expert_session(
        _expert_session(session_name="【委派】完成配音脚本")
    )
    assert row is not None
    assert row["title"] == "完成配音脚本"
    row = normalize_expert_session(
        _expert_session(session_name="编写关卡说明", parent_session_id="sess-parent")
    )
    assert row is not None
    assert row["title"] == "编写关卡说明"


def test_expert_evidence_session_status_mapping():
    running = normalize_expert_session(
        _expert_session(session_name="实时生成音效", execution_state="running"),
        has_execution_evidence=True,
    )
    assert running is not None
    assert running["status"] == "in_progress"
    assert running["raw_status"] == "running"

    interrupted = normalize_expert_session(
        _expert_session(session_name="生成音效", execution_state="interrupted"),
        has_execution_evidence=True,
    )
    assert interrupted is not None
    assert interrupted["status"] == "stopped"

    failed = normalize_expert_session(
        _expert_session(session_name="生成音效", execution_state="failed"),
        has_execution_evidence=True,
    )
    assert failed is not None
    assert failed["status"] == "stopped"

    idle = normalize_expert_session(
        _expert_session(session_name="生成音效", execution_state="idle"),
        has_execution_evidence=True,
    )
    assert idle is not None
    assert idle["status"] == "done"


def test_expert_plain_chat_without_evidence_returns_none():
    session = _expert_session(session_name="随便聊聊", execution_state="idle")
    assert normalize_expert_session(session) is None
    session = _expert_session(session_name="随便聊聊", execution_state="running")
    assert normalize_expert_session(session, has_execution_evidence=False) is None


def test_expert_group_or_missing_avatar_returns_none():
    assert normalize_expert_session(_expert_session(avatar_id="group:gmain")) is None
    assert normalize_expert_session(_expert_session(avatar_id="")) is None
    assert normalize_expert_session(_expert_session(avatar_id="   ")) is None


def test_clean_session_title_strips_think_blocks():
    assert _clean_session_title("<think>hidden reasoning</think>Real title") == "Real title"
    assert _clean_session_title("Prefix <think>hidden</think> suffix") == "Prefix  suffix"
    assert _clean_session_title("<think>multi\nline reasoning</think>Title") == "Title"
    assert _clean_session_title("[委派]  spaced title  ") == "spaced title"
    assert _clean_session_title("【委派】 title") == "title"


def test_clean_session_title_unclosed_think_returns_empty():
    assert _clean_session_title("<think>leaked reasoning without close") == ""
    assert _clean_session_title("  <think>leaked reasoning") == ""


def test_expert_title_think_pollution_falls_back():
    session = _expert_session(
        session_name="<think>internal reasoning leak</think>音效方案定稿",
    )
    row = normalize_expert_session(session, has_execution_evidence=True)
    assert row is not None
    assert row["title"] == "音效方案定稿"

    session = _expert_session(
        session_name="<think>internal reasoning leak without close",
        source_preview="黑悟空音效讨论摘要",
    )
    row = normalize_expert_session(session, has_execution_evidence=True)
    assert row is not None
    assert row["title"] == "黑悟空音效讨论摘要"

    session = _expert_session(
        session_id="abcdef123456",
        session_name="<think>internal reasoning leak without close",
        source_preview="",
    )
    row = normalize_expert_session(session, has_execution_evidence=True)
    assert row is not None
    assert row["title"] == "专家任务-123456"


def test_expert_title_truncates_to_80():
    long_title = "x" * 120
    row = normalize_expert_session(_expert_session(session_name=f"[委派] {long_title}"))
    assert row is not None
    assert row["title"] == "x" * 80


# ---------------------------------------------------------------------------
# build_team_overview
# ---------------------------------------------------------------------------


def _build(**overrides):
    kwargs = {
        "team": {"id": "t1", "name": "Team One", "group_id": "gmain", "scope": "local"},
        "groups": [dict(SUB_GROUP), dict(MAIN_GROUP)],
        "work_items_by_group": {"gmain": [_work_item()]},
        "flow_runs": [_flow_run()],
        "graph_runs_by_group": {"gsub": [_graph_run()]},
        "sessions": [],
        "artifacts": [],
        "degraded": [],
        "limit": 30,
        "member_count": 4,
    }
    kwargs.update(overrides)
    return build_team_overview(**kwargs)


def test_build_main_group_first_and_stats():
    overview = _build()
    assert overview["ok"] is True
    assert overview["team"]["id"] == "t1"
    assert [g["group_id"] for g in overview["groups"]] == ["gmain", "gsub"]
    assert overview["groups"][0]["group_kind"] == "main"
    assert overview["stats"]["member_count"] == 4
    assert overview["stats"]["group_count"] == 2
    assert overview["stats"]["task_count"] == 3
    assert overview["stats"]["in_progress_count"] == 2
    assert overview["stats"]["done_count"] == 0
    assert overview["stats"]["artifact_count"] == 1
    assert overview["degraded"] == []


def test_build_main_by_team_group_id_even_without_kind():
    main = {"group_id": "gmain", "name": "Main alt", "avatar_ids": []}
    overview = _build(groups=[dict(SUB_GROUP), main], work_items_by_group={})
    assert overview["groups"][0]["group_id"] == "gmain"
    assert overview["groups"][0]["group_kind"] == "main"


def test_build_graph_row_wins_over_chat_same_session():
    sessions = [
        {
            "session_id": "sess-graph",
            "avatar_id": "group:gsub",
            "session_name": "Chat title",
            "execution_state": "running",
            "updated_at": _iso(1_700_001_000.0),
        }
    ]
    overview = _build(
        sessions=sessions,
        execution_evidence_by_session={"sess-graph": True},
    )
    same_session = [t for t in overview["tasks"] if t["session_id"] == "sess-graph"]
    assert len(same_session) == 1
    assert same_session[0]["source"] == "graph_run"
    # The graph row is running because its session is running.
    assert same_session[0]["status"] == "in_progress"
    assert same_session[0] in overview["running_tasks"]


def test_build_chat_only_session_appears_once():
    sessions = [
        {
            "session_id": "sess-chat",
            "avatar_id": "group:gsub",
            "session_name": "Live chat",
            "execution_state": "running",
            "updated_at": _iso(1_700_000_900.0),
        },
        {
            "session_id": "sess-idle",
            "avatar_id": "group:gsub",
            "session_name": "Old chat",
            "execution_state": "idle",
            "updated_at": _iso(1_700_000_950.0),
        },
    ]
    overview = _build(
        sessions=sessions,
        active_agents_by_session={"sess-chat": ["av2"]},
        execution_evidence_by_session={"sess-chat": True},
    )
    ids = {t["session_id"] for t in overview["tasks"]}
    assert "sess-chat" in ids
    assert "sess-idle" not in ids
    sub = overview["groups"][1]
    assert sub["running_session_ids"] == ["sess-chat"]
    assert sub["running_agents"] == [{"agent_id": "av2", "avatar_name": "av2"}]


def test_build_chat_running_without_evidence_excluded():
    sessions = [
        {
            "session_id": "sess-chat",
            "avatar_id": "group:gsub",
            "session_name": "Live chat",
            "execution_state": "running",
            "updated_at": _iso(1_700_000_900.0),
        }
    ]
    overview = _build(sessions=sessions, graph_runs_by_group={})
    assert all(t["source"] != "chat_session" for t in overview["tasks"])
    overview = _build(
        sessions=sessions,
        graph_runs_by_group={},
        execution_evidence_by_session={"sess-chat": False},
    )
    assert all(t["source"] != "chat_session" for t in overview["tasks"])
    overview = _build(
        sessions=sessions,
        graph_runs_by_group={},
        execution_evidence_by_session={"sess-chat": True},
    )
    assert any(t["source"] == "chat_session" for t in overview["tasks"])


def test_build_expert_member_sessions_included():
    sessions = [
        _expert_session(),
        _expert_session(
            session_id="sess-expert-2",
            session_name="闲聊一下",
            execution_state="idle",
        ),
        _expert_session(
            session_id="sess-expert-3",
            avatar_id="av-outsider",
            session_name="[委派] 外部专家任务",
            execution_state="idle",
        ),
        _expert_session(
            session_id="sess-expert-4",
            session_name="有证据的单聊任务",
            execution_state="running",
        ),
    ]
    overview = _build(
        sessions=sessions,
        graph_runs_by_group={},
        member_avatar_ids={"av-expert"},
        execution_evidence_by_session={"sess-expert-4": True},
    )
    expert_rows = [t for t in overview["tasks"] if t["source"] == "expert_session"]
    by_session = {t["session_id"]: t for t in expert_rows}
    assert by_session["sess-expert-1"]["title"] == "为游戏设计音效方案"
    assert by_session["sess-expert-1"]["status"] == "done"
    assert by_session["sess-expert-4"]["status"] == "in_progress"
    assert "sess-expert-2" not in by_session
    assert "sess-expert-3" not in by_session


def test_build_expert_sessions_omitted_without_member_ids():
    overview = _build(
        sessions=[_expert_session()],
        graph_runs_by_group={},
    )
    assert all(t["source"] != "expert_session" for t in overview["tasks"])


def test_build_expert_session_in_graph_not_duplicated():
    sessions = [_expert_session(session_id="sess-graph")]
    overview = _build(
        sessions=sessions,
        member_avatar_ids={"av-expert"},
        execution_evidence_by_session={},
    )
    same_session = [t for t in overview["tasks"] if t["session_id"] == "sess-graph"]
    assert len(same_session) == 1
    assert same_session[0]["source"] == "graph_run"


def test_build_projection_graph_excluded_and_does_not_block_chat():
    projection = _graph_run(
        run_id="gr_pres_chat",
        session_id="sess-chat",
        meta={"source": "presence", "ephemeral": True},
        nodes=[
            {"id": "h", "kind": "human", "label": "You", "agent_id": None},
            {"id": "a", "kind": "agent", "label": "meta", "agent_id": "__meta__"},
        ],
    )
    good = _graph_run(run_id="gr-good")
    sessions = [
        {
            "session_id": "sess-chat",
            "avatar_id": "group:gsub",
            "session_name": "Live chat",
            "execution_state": "running",
            "updated_at": _iso(1_700_000_900.0),
        }
    ]
    overview = _build(
        sessions=sessions,
        graph_runs_by_group={"gsub": [projection, good]},
        execution_evidence_by_session={"sess-chat": True},
    )
    graph_ids = {t["id"] for t in overview["tasks"] if t["source"] == "graph_run"}
    assert graph_ids == {"gr-good"}
    assert "gr_pres_chat" not in {t["id"] for t in overview["tasks"]}
    chat_rows = [t for t in overview["tasks"] if t["session_id"] == "sess-chat"]
    assert len(chat_rows) == 1
    assert chat_rows[0]["source"] == "chat_session"


def test_build_sort_limit_and_running_subset_before_truncation():
    items = [
        _work_item(id="wi_old", title="old", status="open", updated_at=_iso(100.0)),
        _work_item(id="wi_mid", title="mid", status="submitted", updated_at=_iso(200.0)),
        _work_item(id="wi_new", title="new", status="open", updated_at=_iso(300.0)),
        _work_item(id="wi_newer", title="newer", status="accepted", updated_at=_iso(400.0)),
    ]
    overview = _build(
        work_items_by_group={"gmain": items},
        flow_runs=[],
        graph_runs_by_group={},
        limit=2,
    )
    assert [t["id"] for t in overview["tasks"]] == ["wi_newer", "wi_new"]
    # running_tasks is taken before truncation: wi_new and wi_old both qualify.
    assert {t["id"] for t in overview["running_tasks"]} == {"wi_new", "wi_old"}
    assert overview["stats"]["task_count"] == 4
    assert overview["stats"]["in_progress_count"] == 2
    assert overview["stats"]["review_count"] == 1
    assert overview["stats"]["done_count"] == 1


def test_build_limit_clamped():
    overview = _build(limit=0)
    assert len(overview["tasks"]) == 1
    overview = _build(limit=999)
    assert len(overview["tasks"]) == 3


def test_build_artifact_dedup_registered_wins():
    artifacts = [
        {
            "artifact_id": "a1",
            "path": "out/spec.md",
            "title": "Registered spec",
            "mime": "text/markdown",
            "source_kind": "upload",
            "source_run": "",
            "source_member": "av1",
            "source_session": "sess-1",
            "created_at": _iso(1_700_000_050.0),
        }
    ]
    overview = _build(artifacts=artifacts)
    recent = overview["recent_artifacts"]
    assert len(recent) == 1
    assert recent[0]["artifact_id"] == "a1"
    assert recent[0]["title"] == "Registered spec"
    assert recent[0]["source_kind"] == "upload"
    assert recent[0]["created_at_ts"] == 1_700_000_050.0
    assert overview["stats"]["artifact_count"] == 1


def test_build_derived_artifact_from_work_item():
    flows = []
    overview = _build(flow_runs=flows, graph_runs_by_group={})
    recent = overview["recent_artifacts"]
    assert len(recent) == 1
    row = recent[0]
    assert row["path"] == "out/spec.md"
    assert row["title"] == "spec.md"
    assert row["source_kind"] == "work_item"
    assert row["source_session"] == "sess-1"
    assert row["created_at_ts"] == 1_700_000_100.0


def test_build_artifact_cap_but_full_count():
    artifacts = [
        {
            "artifact_id": f"a{i}",
            "path": f"files/f{i}.md",
            "title": f"F{i}",
            "mime": "text/markdown",
            "source_kind": "upload",
            "created_at": _iso(1_700_000_000.0 + i),
        }
        for i in range(15)
    ]
    overview = _build(artifacts=artifacts, work_items_by_group={}, flow_runs=[], graph_runs_by_group={})
    assert len(overview["recent_artifacts"]) == 12
    assert overview["stats"]["artifact_count"] == 15
    stamps = [a["created_at_ts"] for a in overview["recent_artifacts"]]
    assert stamps == sorted(stamps, reverse=True)


def test_build_degraded_passthrough():
    overview = _build(degraded=["work_items", "sessions"])
    assert overview["degraded"] == ["work_items", "sessions"]


# ---------------------------------------------------------------------------
# Route level
# ---------------------------------------------------------------------------


class _Record:
    def __init__(self, data):
        self._data = data

    def to_dict(self):
        return dict(self._data)


class _FakeGroup:
    def __init__(self, gid, name, kind, avatar_ids):
        self.id = gid
        self.name = name
        self.group_kind = kind
        self.team_id = "t-route"
        self.avatar_ids = avatar_ids
        self.updated_at = _iso(1_700_000_000.0)

    def to_dict(self):
        return {
            "id": self.id,
            "name": self.name,
            "group_kind": self.group_kind,
            "team_id": self.team_id,
            "avatar_ids": list(self.avatar_ids),
            "updated_at": self.updated_at,
        }


class _FakeGroupRegistry:
    def __init__(self, groups):
        self._groups = groups

    def list_groups(self):
        return list(self._groups)


class _FakeSessionManager:
    def __init__(self, sessions):
        self._sessions = sessions
        self._sessions_root = None

    def list_sessions(self, avatar_id=None):
        if avatar_id is None:
            return list(self._sessions)
        return [s for s in self._sessions if s.get("avatar_id") == avatar_id]


class _FakeDispatcher:
    def active_snapshot(self):
        return {"active_agents": ["av1"], "active_runs": []}


class _FakeDispatchers:
    def get(self, session_id):
        return _FakeDispatcher() if session_id == "sess-run" else None


class _FakeAvatarRegistry:
    def get_avatar(self, avatar_id):
        if avatar_id == "av1":
            return SimpleNamespace(name="Researcher")
        return None


class _FakeArtifactRegistry:
    def list_artifacts(self, team_id):
        return [
            _Record(
                {
                    "artifact_id": "art1",
                    "path": "out/spec.md",
                    "title": "Registered spec",
                    "mime": "text/markdown",
                    "source_kind": "upload",
                    "source_run": "",
                    "source_member": "av1",
                    "source_session": "sess-run",
                    "created_at": _iso(1_700_000_050.0),
                }
            )
        ]


class _FakeFlowStore:
    def __init__(self, registry):
        self.registry = registry

    def list_runs(self, team_id):
        return [_Record(_flow_run())]


@pytest.fixture()
def overview_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    registry = TeamRegistry(tmp_path / "teams")
    team = registry.create_team("Route Team", group_id="gmain")

    app = FastAPI()
    app.state.group_registry = _FakeGroupRegistry(
        [
            _FakeGroup("gsub", "Sub group", "sub", ["av2"]),
            _FakeGroup("gmain", "Main group", "main", ["av1"]),
        ]
    )
    # The fake groups claim the real team id so the route match works.
    for entry in app.state.group_registry.list_groups():
        entry.team_id = team.id
    app.state.session_manager = _FakeSessionManager(
        [
            {
                "session_id": "sess-run",
                "avatar_id": "group:gmain",
                "session_name": "Live main chat",
                "execution_state": "running",
                "updated_at": _iso(1_700_000_800.0),
                "created_at": _iso(1_700_000_750.0),
            },
            {
                "session_id": "sess-idle",
                "avatar_id": "group:gmain",
                "session_name": "Old chat",
                "execution_state": "idle",
                "updated_at": _iso(1_700_000_900.0),
            },
        ]
    )
    sessions_root = tmp_path / "sessions"
    sess_dir = sessions_root / "sess-run"
    sess_dir.mkdir(parents=True)
    (sess_dir / "tool_call_observations.json").write_text(
        json.dumps([{"tool_name": "file_read"}]), encoding="utf-8"
    )
    app.state.session_manager._sessions_root = str(sessions_root)
    app.state.group_dispatchers = _FakeDispatchers()
    app.state.avatar_registry = _FakeAvatarRegistry()
    app.state.artifact_registry = _FakeArtifactRegistry()
    register_team_routes(app, registry=registry, check_token=lambda _tok: None)

    def _work_store():
        class _Store:
            def list_items(self, gid):
                if gid == "gmain":
                    return [_Record(_work_item())]
                return []

        return _Store()

    def _graph_store():
        class _Store:
            def list_by_group_id(self, gid):
                return []

        return _Store()

    monkeypatch.setattr("agenticx.studio.team_routes.get_work_item_store", _work_store)
    monkeypatch.setattr("agenticx.studio.team_routes.get_default_store", _graph_store)
    monkeypatch.setattr("agenticx.studio.team_routes.FlowStore", _FakeFlowStore)
    yield TestClient(app), app, team.id


def test_overview_route_ok(overview_client):
    client, _app, team_id = overview_client
    resp = client.get(f"/api/teams/{team_id}/overview")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ok"] is True
    assert body["team"]["id"] == team_id
    assert [g["group_id"] for g in body["groups"]] == ["gmain", "gsub"]
    main = body["groups"][0]
    assert main["running_session_ids"] == ["sess-run"]
    assert main["running_agents"] == [{"agent_id": "av1", "avatar_name": "Researcher"}]
    sources = {t["source"] for t in body["tasks"]}
    assert sources == {"work_item", "flow_run", "chat_session"}
    work_row = next(t for t in body["tasks"] if t["source"] == "work_item")
    assert work_row["owner_name"] == "Researcher"
    assert work_row["version"] == 3
    assert body["degraded"] == []
    assert body["recent_artifacts"][0]["artifact_id"] == "art1"
    assert body["stats"]["member_count"] == 0


def test_overview_route_degraded_work_items(overview_client, monkeypatch):
    client, _app, team_id = overview_client

    def _boom():
        raise RuntimeError("store down")

    monkeypatch.setattr("agenticx.studio.team_routes.get_work_item_store", _boom)
    resp = client.get(f"/api/teams/{team_id}/overview")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "work_items" in body["degraded"]
    sources = {t["source"] for t in body["tasks"]}
    assert "flow_run" in sources
    assert "work_item" not in sources


def test_overview_route_degraded_sessions(overview_client):
    client, app, team_id = overview_client
    app.state.session_manager = None
    resp = client.get(f"/api/teams/{team_id}/overview")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "sessions" in body["degraded"]


def test_overview_route_no_evidence_no_chat_row(overview_client, tmp_path):
    client, app, team_id = overview_client
    empty_root = tmp_path / "empty-sessions"
    empty_root.mkdir(parents=True, exist_ok=True)
    app.state.session_manager._sessions_root = str(empty_root)
    resp = client.get(f"/api/teams/{team_id}/overview")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert all(t["source"] != "chat_session" for t in body["tasks"])
    assert body["degraded"] == []


def test_overview_route_subagent_runs_evidence_yields_chat_row(overview_client, tmp_path):
    client, app, team_id = overview_client
    root = tmp_path / "alt-sessions"
    runs_dir = root / "sess-run" / "subagent_runs"
    runs_dir.mkdir(parents=True)
    (runs_dir / "run1.json").write_text("{}", encoding="utf-8")
    app.state.session_manager._sessions_root = str(root)
    resp = client.get(f"/api/teams/{team_id}/overview")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert any(t["source"] == "chat_session" for t in body["tasks"])


def test_overview_route_expert_sessions_included(overview_client, tmp_path):
    client, app, team_id = overview_client
    registry = TeamRegistry(tmp_path / "teams")
    registry.create_member(team_id, member_kind="agent", avatar_id="av-expert")

    root = tmp_path / "expert-sessions"
    evidence_dir = root / "sess-expert-evidence"
    evidence_dir.mkdir(parents=True)
    (evidence_dir / "tool_call_observations.json").write_text(
        json.dumps([{"tool_name": "file_read"}]), encoding="utf-8"
    )

    app.state.session_manager._sessions = list(app.state.session_manager._sessions) + [
        {
            "session_id": "sess-expert-delegated",
            "avatar_id": "av-expert",
            "session_name": "[委派] 为游戏设计音效方案",
            "execution_state": "idle",
            "created_at": _iso(1_700_001_200.0),
            "updated_at": _iso(1_700_001_300.0),
        },
        {
            "session_id": "sess-expert-evidence",
            "avatar_id": "av-expert",
            "session_name": "整理音效素材清单",
            "execution_state": "idle",
            "created_at": _iso(1_700_001_400.0),
            "updated_at": _iso(1_700_001_500.0),
        },
        {
            "session_id": "sess-expert-chat",
            "avatar_id": "av-expert",
            "session_name": "随便聊聊",
            "execution_state": "idle",
            "created_at": _iso(1_700_001_600.0),
            "updated_at": _iso(1_700_001_700.0),
        },
        {
            "session_id": "sess-outsider-delegated",
            "avatar_id": "av-outsider",
            "session_name": "[委派] 外部任务",
            "execution_state": "idle",
            "created_at": _iso(1_700_001_800.0),
            "updated_at": _iso(1_700_001_900.0),
        },
    ]
    app.state.session_manager._sessions_root = str(root)

    resp = client.get(f"/api/teams/{team_id}/overview")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    expert_rows = [t for t in body["tasks"] if t["source"] == "expert_session"]
    by_session = {t["session_id"]: t for t in expert_rows}
    assert by_session["sess-expert-delegated"]["title"] == "为游戏设计音效方案"
    assert by_session["sess-expert-delegated"]["status"] == "done"
    assert by_session["sess-expert-delegated"]["owner_id"] == "av-expert"
    assert by_session["sess-expert-evidence"]["title"] == "整理音效素材清单"
    assert "sess-expert-chat" not in by_session
    assert "sess-outsider-delegated" not in by_session


def test_overview_route_team_not_found(overview_client):
    client, _app, _team_id = overview_client
    resp = client.get("/api/teams/no-such-team/overview")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "team_not_found"


# ---------------------------------------------------------------------------
# Message previews (psh-01 FR-1)
# ---------------------------------------------------------------------------


def test_clean_preview_text_strips_think_and_compacts_whitespace():
    assert _clean_preview_text("<think>secret\nreason</think>  Hello   world\nnext ") == "Hello world next"
    assert _clean_preview_text("visible <think>hidden</think> tail") == "visible tail"
    assert _clean_preview_text("<think>unclosed reasoning") == ""
    assert _clean_preview_text("keep <think>unclosed tail") == "keep"
    assert _clean_preview_text(None) == ""
    assert _clean_preview_text("  \n\t  ") == ""
    long_text = "x" * 120
    assert _clean_preview_text(long_text) == "x" * 80
    assert _clean_preview_text("abcdef", limit=3) == "abc"


def test_build_overview_with_previews():
    overview = _build(
        group_previews={
            "gmain": {
                "sender": "  Researcher  ",
                "preview": "<think>hidden</think>  Main   preview\nline",
                "ts": 1_700_000_500_000,
            },
            "gsub": {"sender": "Writer", "preview": "Sub preview", "ts": 1_700_000_600.0},
        },
        assistant_preview={
            "preview": "<think>hidden</think> Assistant   reply",
            "last_activity_ts": 1_700_000_700_000,
            "running": True,
        },
        member_previews={
            "av1": {
                "preview": "<think>hidden</think> Expert\nnote",
                "last_activity_ts": 1_700_000_800.0,
                "running": False,
            },
            "av2": "not-a-dict",
        },
    )
    groups = {g["group_id"]: g for g in overview["groups"]}
    assert groups["gmain"]["last_sender"] == "Researcher"
    assert groups["gmain"]["last_preview"] == "Main preview line"
    assert groups["gmain"]["last_activity_ts"] == 1_700_000_500.0
    assert groups["gsub"]["last_sender"] == "Writer"
    assert groups["gsub"]["last_preview"] == "Sub preview"
    assert groups["gsub"]["last_activity_ts"] == 1_700_000_600.0
    assert overview["assistant_preview"] == {
        "preview": "Assistant reply",
        "last_activity_ts": 1_700_000_700.0,
        "running": True,
    }
    assert overview["member_previews"]["av1"] == {
        "preview": "Expert note",
        "last_activity_ts": 1_700_000_800.0,
        "running": False,
    }
    assert overview["member_previews"]["av2"] == {
        "preview": "",
        "last_activity_ts": 0.0,
        "running": False,
    }


def test_build_overview_previews_default_empty():
    overview = _build()
    for group in overview["groups"]:
        assert group["last_sender"] == ""
        assert group["last_preview"] == ""
        assert group["last_activity_ts"] == 0.0
    assert overview["assistant_preview"] == {
        "preview": "",
        "last_activity_ts": 0.0,
        "running": False,
    }
    assert overview["member_previews"] == {}


def test_read_session_tail_preview_user_sender_fallback(tmp_path):
    sid = "sess-user-preview"
    sess_dir = tmp_path / sid
    sess_dir.mkdir(parents=True)
    (sess_dir / "messages_tail.json").write_text(
        json.dumps(
            {
                "total_count": 2,
                "start_index": 0,
                "messages": [
                    {"role": "assistant", "content": "Earlier reply", "timestamp": 1700000000},
                    {"role": "user", "content": "  Latest\n question  ", "timestamp": 1700000100000},
                ],
            }
        ),
        encoding="utf-8",
    )
    result = _read_session_tail_preview(tmp_path, sid)
    assert result == {"sender": "\u6211", "preview": "Latest question", "ts": 1700000100.0}


def test_read_session_tail_preview_missing_file_returns_empty(tmp_path):
    assert _read_session_tail_preview(tmp_path, "sess-missing") == {}
    bad_dir = tmp_path / "sess-bad"
    bad_dir.mkdir(parents=True)
    (bad_dir / "messages_tail.json").write_text("{not json", encoding="utf-8")
    assert _read_session_tail_preview(tmp_path, "sess-bad") == {}


def test_overview_route_previews_from_tail_files(overview_client, tmp_path):
    client, app, team_id = overview_client
    registry = TeamRegistry(tmp_path / "teams")
    registry.create_member(team_id, member_kind="agent", avatar_id="av-expert-route")

    root = tmp_path / "preview-sessions"

    def _write_tail(sid, payload):
        sess_dir = root / sid
        sess_dir.mkdir(parents=True, exist_ok=True)
        (sess_dir / "messages_tail.json").write_text(json.dumps(payload), encoding="utf-8")

    def _write_messages(sid, payload):
        sess_dir = root / sid
        sess_dir.mkdir(parents=True, exist_ok=True)
        (sess_dir / "messages.json").write_text(json.dumps(payload), encoding="utf-8")

    _write_tail(
        "sess-group-old",
        {
            "total_count": 1,
            "start_index": 0,
            "messages": [
                {"role": "user", "content": "Old group preview", "sender_name": "Old Sender", "timestamp": 1700000000000},
            ],
        },
    )
    _write_tail(
        "sess-group-latest",
        {
            "total_count": 4,
            "start_index": 0,
            "messages": [
                {"role": "user", "content": "Earlier question", "sender_name": "Boss", "timestamp": 1700000400000},
                {
                    "role": "assistant",
                    "content": "<think>hidden reasoning</think>Latest\n group   preview",
                    "avatar_name": "Researcher",
                    "sender_name": "Ignored Sender",
                    "timestamp": 1700000500000,
                },
                {"role": "assistant", "content": "<think>only reasoning</think>", "avatar_name": "Ghost", "timestamp": 1700000600000},
                {"role": "system", "content": "system notice", "timestamp": 1700000700000},
            ],
        },
    )
    _write_tail(
        "sess-assistant-route",
        {
            "messages": [
                {"role": "user", "content": "Please  summarize\nthe work", "timestamp": 1700000800},
            ]
        },
    )
    # Expert member: no tail file, fall back to messages.json list tail.
    _write_messages(
        "sess-expert-route",
        [
            {"role": "user", "content": "old expert question", "timestamp": 1700000850},
            {"role": "assistant", "content": "<think>hidden</think>Expert reply here", "avatar_name": "Expert Name", "timestamp": 1700000900000},
        ],
    )
    # Evidence dir for the running group session so existing task logic stays intact.
    (root / "sess-group-latest" / "tool_call_observations.json").write_text(
        json.dumps([{"tool_name": "file_read"}]), encoding="utf-8"
    )

    extra_sessions = [
        {
            "session_id": "sess-group-old",
            "avatar_id": "group:gmain",
            "session_name": "Old main chat",
            "execution_state": "idle",
            "created_at": _iso(1_700_000_100.0),
            "updated_at": _iso(1_700_000_200.0),
        },
        {
            "session_id": "sess-group-latest",
            "avatar_id": "group:gmain",
            "session_name": "Latest main chat",
            "execution_state": "running",
            "created_at": _iso(1_700_000_300.0),
            "updated_at": _iso(1_700_001_000.0),
        },
        {
            "session_id": "sess-assistant-route",
            "avatar_id": f"team-pm:{team_id}",
            "session_name": "Route Team assistant",
            "execution_state": "running",
            "created_at": _iso(1_700_000_400.0),
            "updated_at": _iso(1_700_001_100.0),
        },
        {
            "session_id": "sess-expert-route",
            "avatar_id": "av-expert-route",
            "session_name": "Expert chat",
            "execution_state": "idle",
            "created_at": _iso(1_700_000_500.0),
            "updated_at": _iso(1_700_001_200.0),
        },
        {
            "session_id": "sess-empty-group",
            "avatar_id": "group:gsub",
            "session_name": "Empty sub chat",
            "execution_state": "idle",
            "created_at": _iso(1_700_000_600.0),
            "updated_at": _iso(1_700_001_300.0),
        },
    ]
    app.state.session_manager._sessions = list(app.state.session_manager._sessions) + extra_sessions
    app.state.session_manager._sessions_root = str(root)

    resp = client.get(f"/api/teams/{team_id}/overview")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["degraded"] == []

    groups = {g["group_id"]: g for g in body["groups"]}
    assert groups["gmain"]["last_sender"] == "Researcher"
    assert groups["gmain"]["last_preview"] == "Latest group preview"
    assert groups["gmain"]["last_activity_ts"] == 1700000500.0
    # Sub group has a session but no message files: graceful empty preview,
    # timestamp falls back to the session updated_at.
    assert groups["gsub"]["last_sender"] == ""
    assert groups["gsub"]["last_preview"] == ""
    assert groups["gsub"]["last_activity_ts"] == 1700001300.0

    assert body["assistant_preview"] == {
        "preview": "Please summarize the work",
        "last_activity_ts": 1700000800.0,
        "running": True,
    }
    assert body["member_previews"]["av-expert-route"] == {
        "preview": "Expert reply here",
        "last_activity_ts": 1700000900.0,
        "running": False,
    }
