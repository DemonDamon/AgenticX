#!/usr/bin/env python3
"""ED-054 runtime claim: workspace context/memory inheritance (offline pin).

Per-subject reuse decision: inherited tasks (delegation, spawned subagents,
avatar direct chat) must receive the same subject memory recall the Meta
path uses (global + that avatar's memory), plus the workspace
context_files body and taskspace paths injected into the prompt. Forked
sessions must retain attached taskspaces. Isolation must hold in both
directions: a foreign subject's memory and a sibling session's context
body must never appear in an inherited prompt.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import types
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.memory.session_store import SessionStore
from agenticx.runtime import meta_tools
from agenticx.runtime.events import EventType, RuntimeEvent
from agenticx.runtime.prompts.meta_agent import (
    _session_has_explicit_context_inheritance,
    build_meta_agent_system_prompt,
)
from agenticx.runtime.prompts.session_context import pop_volatile_sections
from agenticx.runtime.team_manager import AgentTeamManager, SubAgentContext
from agenticx.studio.session_manager import SessionManager

_CTX = "ED054CTX-A-CONTENT"
_MEM = "ED054MEMORY-MARKER"
_GLOBAL_MEM = "ED054GLOBAL-MEMORY-MARKER"
_FOREIGN_MEM = "ED054FOREIGN-MEMORY-MARKER"
_SUM = "ED054PARENT-SUMMARY-MARKER"
_KEY = "@file:note-a"
_OWN_KEY = "@file:own"
_OWN = "OWN-CONTENT"
_SIBLING = "SIBLING-B-CONTENT"


def _install_fake_recall(
    monkeypatch: pytest.MonkeyPatch,
    seen: dict[str, Any],
    *,
    global_only: bool = False,
) -> None:
    """Subject-scoped fake recall: avatar-a rows, global rows, foreign rows."""

    def fake_recall(query: str, **kwargs: Any) -> types.SimpleNamespace:
        seen.update(kwargs)
        seen["query"] = query
        avatar_id = kwargs.get("avatar_id")
        if global_only:
            matches = [{"text": _GLOBAL_MEM, "source": "workspace"}]
        elif avatar_id == "avatar-a":
            matches = [{"text": _MEM, "source": "workspace"}]
        elif avatar_id is None:
            matches = [{"text": _GLOBAL_MEM, "source": "workspace"}]
        else:
            matches = [{"text": _FOREIGN_MEM, "source": "workspace"}]
        return types.SimpleNamespace(matches=matches)

    monkeypatch.setattr(
        "agenticx.memory.recall.search_memory_for_chat_sync", fake_recall
    )


def _manager(tmp_path: Path) -> SessionManager:
    manager = SessionManager()
    manager._session_store = SessionStore(tmp_path / "sessions.sqlite")
    manager._sessions_root = str(tmp_path / "sessions")
    manager._taskspaces_root = str(tmp_path / "taskspaces")
    return manager


def _seed_session(manager: SessionManager, tmp_path: Path) -> tuple[Any, str]:
    managed = manager.create(session_id="ed054-a")
    managed.avatar_id = "avatar-a"
    managed.studio_session.context_files = {_KEY: _CTX}
    managed.studio_session.chat_history = [{"role": "user", "content": "hi-a"}]
    attached = tmp_path / "attached-a"
    attached.mkdir(parents=True, exist_ok=True)
    manager.add_taskspace("ed054-a", path=str(attached), label="ATT-A")
    manager.persist("ed054-a")
    return managed, str(attached.resolve())


class _FakeTeam:
    async def _emit(self, event: RuntimeEvent) -> None:
        return None


def _run_delegation(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    source: Any,
) -> tuple[dict[str, Any], Any, Any]:
    captured: dict[str, Any] = {}

    class CapturingRuntime:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        async def run_turn(self, *args: Any, **kwargs: Any):
            session = args[1]
            captured["input"] = str(args[0])
            captured["system_prompt"] = str(kwargs.get("system_prompt") or "")
            captured["session_context_files"] = dict(
                getattr(session, "context_files", {}) or {}
            )
            captured["session_taskspaces"] = list(
                getattr(session, "taskspaces", []) or []
            )
            yield RuntimeEvent(
                type=EventType.FINAL.value, data={"text": "done"}, agent_id="d1"
            )

    monkeypatch.setattr(
        meta_tools,
        "ProviderResolver",
        types.SimpleNamespace(resolve=lambda **_: object()),
    )
    import agenticx.runtime.agent_runtime as agent_runtime_module

    monkeypatch.setattr(agent_runtime_module, "AgentRuntime", CapturingRuntime)

    avatar_session = types.SimpleNamespace(
        workspace_dir="",
        provider_name="openai",
        model_name="gpt-4o-mini",
        session_id="avatar-sess-1",
        agent_messages=[],
        chat_history=[],
        artifacts={},
        context_files={_OWN_KEY: _OWN},
        taskspaces=[
            {"id": "default", "label": "fresh", "path": str(tmp_path / "fresh-default")}
        ],
    )
    avatar_managed = types.SimpleNamespace(
        studio_session=avatar_session,
        session_id="avatar-sess-1",
        avatar_id="avatar-a",
        avatar_name="Coder",
        taskspaces=[],
        _delegation_info=None,
        get_confirm_gate=lambda _x: object(),
        get_or_create_team=lambda **_k: object(),
    )
    avatar_config = types.SimpleNamespace(
        id="avatar-a",
        name="Coder",
        role="Engineer",
        system_prompt="",
        default_provider="openai",
        default_model="gpt-4o-mini",
        workspace_dir="/tmp/ed054-avatar-ws",
    )
    asyncio.run(
        meta_tools._run_delegation_in_avatar_session(
            avatar_managed=avatar_managed,
            avatar_config=avatar_config,
            task="do it",
            meta_scratchpad={},
            delegation_id="d1",
            session_manager=types.SimpleNamespace(persist=lambda _sid: None),
            cancel_event=asyncio.Event(),
            meta_team_manager=_FakeTeam(),
            source_session=source,
        )
    )
    return captured, avatar_managed, avatar_session


def _source(tmp_path: Path, attached: str) -> types.SimpleNamespace:
    return types.SimpleNamespace(
        taskspaces=[
            {"id": "default", "label": "WS-A", "path": str(tmp_path / "ws-a")},
            {"id": "ts-attached", "label": "ATT", "path": attached},
        ],
        context_files={_KEY: _CTX},
        workspace_dir=str(tmp_path / "ws-a"),
        chat_history=[{"role": "user", "content": "ED054QUERY about the attached note"}],
        command_permissions=None,
        path_rules=None,
    )


def test_meta_prompt_injects_context_taskspaces_and_scoped_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: dict[str, Any] = {}
    _install_fake_recall(monkeypatch, seen)
    session = StudioSession(
        provider_name="openai",
        model_name="gpt-4o-mini",
        workspace_dir=str(tmp_path / "ws-a"),
    )
    session.session_id = "ed054-sess-new"
    session.context_files = {_KEY: _CTX}
    session.chat_history = [
        {"role": "user", "content": "ED054QUERY about the attached note"}
    ]
    setattr(session, "bound_avatar_id", "avatar-a")
    attached = str(tmp_path / "ws-attached")
    prompt = build_meta_agent_system_prompt(
        session,
        taskspaces=[
            {"id": "default", "label": "WS-A", "path": str(tmp_path / "ws-a")},
            {"id": "ts-attached", "label": "ATT", "path": attached},
        ],
    )
    assert _CTX in prompt
    assert attached in prompt
    assert _MEM in prompt
    assert seen.get("avatar_id") == "avatar-a"
    assert seen.get("session_id") == "ed054-sess-new"
    assert _session_has_explicit_context_inheritance(session) is False
    assert "[context_inherited]" not in prompt
    assert "其他会话摘要" not in prompt


def test_delegation_syncs_taskspaces_and_context_files_at_data_level(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    attached = str(tmp_path / "ws-attached")
    captured, managed, session = _run_delegation(
        monkeypatch, tmp_path, _source(tmp_path, attached)
    )
    paths = [row["path"] for row in captured["session_taskspaces"]]
    assert paths[0] == str(tmp_path / "ws-a")
    assert attached in paths
    assert any(str(p).endswith("ed054-avatar-ws") for p in paths)
    assert [row["path"] for row in managed.taskspaces] == paths
    assert captured["session_context_files"] == {_OWN_KEY: _OWN, _KEY: _CTX}
    assert attached in captured["input"]
    assert _KEY in captured["input"]

    empty = types.SimpleNamespace(
        taskspaces=[], context_files={}, workspace_dir="",
        chat_history=[], command_permissions=None, path_rules=None,
    )
    captured2, _managed2, _session2 = _run_delegation(monkeypatch, tmp_path, empty)
    paths2 = [row["path"] for row in captured2["session_taskspaces"]]
    assert attached not in paths2
    assert _CTX not in captured2["session_context_files"].values()


def test_delegation_prompt_injects_context_taskspaces_and_scoped_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: dict[str, Any] = {}
    _install_fake_recall(monkeypatch, seen)
    attached = str(tmp_path / "ws-attached")
    captured, _managed, _session = _run_delegation(
        monkeypatch, tmp_path, _source(tmp_path, attached)
    )
    prompt = captured["system_prompt"]
    assert _CTX in prompt
    assert attached in prompt
    assert "相关历史记忆" in prompt
    assert _MEM in prompt
    assert _GLOBAL_MEM not in prompt
    assert _FOREIGN_MEM not in prompt
    assert seen.get("avatar_id") == "avatar-a"
    assert seen.get("session_id") == "avatar-sess-1"

    # Global-only recall (avatar has no subject rows) must still surface,
    # matching Meta behaviour for the global baseline.
    seen_global: dict[str, Any] = {}
    _install_fake_recall(monkeypatch, seen_global, global_only=True)
    captured2, _managed2, _session2 = _run_delegation(
        monkeypatch, tmp_path, _source(tmp_path, attached)
    )
    prompt2 = captured2["system_prompt"]
    assert _GLOBAL_MEM in prompt2
    assert _MEM not in prompt2


def test_spawn_child_inherits_context_body_taskspaces_and_subject_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: dict[str, Any] = {}
    _install_fake_recall(monkeypatch, seen)
    attached = str(tmp_path / "ws-attached")
    base = StudioSession(
        provider_name="openai",
        model_name="gpt-4o-mini",
        workspace_dir=str(tmp_path / "ws-a"),
    )
    base.session_id = "ed054-parent-sess"
    base.context_files = {_KEY: _CTX}
    base.chat_history = [
        {"role": "user", "content": "ED054QUERY spawn source"},
        {"role": "assistant", "content": _SUM},
    ]
    base.scratchpad = {}
    setattr(base, "bound_avatar_id", "avatar-a")
    setattr(
        base,
        "taskspaces",
        [{"id": "ts-attached", "label": "ATT", "path": attached}],
    )
    manager = object.__new__(AgentTeamManager)
    manager.base_session = base
    child = manager._build_isolated_session()
    context = SubAgentContext(
        agent_id="sa-x", name="w", role="worker", task="t",
        context_files=dict(base.context_files), inherit_parent_context=True,
    )
    prompt = manager._build_subagent_system_prompt(context, child)
    assert child.context_files == {_KEY: _CTX}
    assert _KEY in prompt
    assert _SUM in prompt
    assert _CTX in prompt
    assert attached in prompt
    assert "相关历史记忆" in prompt
    assert _MEM in prompt
    assert _FOREIGN_MEM not in prompt
    assert seen.get("avatar_id") == "avatar-a"
    assert attached in [row["path"] for row in getattr(child, "taskspaces", [])]
    assert getattr(child, "bound_avatar_id", None) == "avatar-a"

    # Isolation: a sibling subject's context/memory never enters this prompt.
    other = StudioSession(
        provider_name="openai",
        model_name="gpt-4o-mini",
        workspace_dir=str(tmp_path / "ws-b"),
    )
    other.context_files = {_KEY: _SIBLING}
    other.chat_history = [{"role": "user", "content": "ED054QUERY sibling"}]
    setattr(other, "bound_avatar_id", "avatar-b")
    manager.base_session = other
    child2 = manager._build_isolated_session()
    context2 = SubAgentContext(
        agent_id="sa-y", name="w2", role="worker", task="t2",
        context_files=dict(other.context_files), inherit_parent_context=True,
    )
    prompt2 = manager._build_subagent_system_prompt(context2, child2)
    assert _CTX not in prompt2
    assert _MEM not in prompt2
    assert _FOREIGN_MEM in prompt2
    assert seen.get("avatar_id") == "avatar-b"


def test_fork_retains_attached_taskspaces(tmp_path: Path) -> None:
    manager = _manager(tmp_path)
    source, attached = _seed_session(manager, tmp_path)
    source_default = manager.list_taskspaces("ed054-a")[0]["path"]
    source_ws = str(source.studio_session.workspace_dir)
    forked = manager.fork_session("ed054-a")
    assert forked is not None
    assert forked.studio_session.context_files == {_KEY: _CTX}
    assert [
        (m.get("role"), m.get("content"))
        for m in forked.studio_session.chat_history
    ] == [("user", "hi-a")]
    assert str(forked.studio_session.workspace_dir) == source_ws
    fork_paths = [row["path"] for row in (forked.taskspaces or [])]
    assert attached in fork_paths
    # The fork's own default workdir stays per-session (by-design isolation).
    assert fork_paths[0] != source_default
    listed = [row["path"] for row in manager.list_taskspaces(forked.session_id)]
    assert attached in listed


def test_continue_retains_attached_taskspaces(tmp_path: Path) -> None:
    manager = _manager(tmp_path)
    source, attached = _seed_session(manager, tmp_path)
    source.studio_session.chat_history = [
        {"id": "ed054-m1", "role": "user", "content": "hi-a"}
    ]
    source.studio_session.agent_messages = [{"role": "user", "content": "hi-a"}]
    branched = manager.continue_session_from_message("ed054-a", "ed054-m1")
    assert branched.studio_session.context_files == {_KEY: _CTX}
    branch_paths = [row["path"] for row in (branched.taskspaces or [])]
    assert attached in branch_paths


def test_new_same_avatar_session_does_not_auto_inherit(tmp_path: Path) -> None:
    manager = _manager(tmp_path)
    _a, attached = _seed_session(manager, tmp_path)
    fresh = manager.create(session_id="ed054-b")
    fresh.avatar_id = "avatar-a"
    rows = manager.list_taskspaces("ed054-b")
    assert attached not in [row["path"] for row in rows]
    assert [row["id"] for row in rows] == ["default"]
    assert fresh.studio_session.context_files == {}


def test_global_taskspace_sync_is_explicit_and_avatar_scoped(
    tmp_path: Path,
) -> None:
    manager = _manager(tmp_path)
    same = manager.create(session_id="ed054-b")
    same.avatar_id = "avatar-a"
    global_dir = tmp_path / "global-a"
    global_dir.mkdir(parents=True, exist_ok=True)
    manager._save_global_taskspaces(
        [{"id": "ts-g", "label": "G", "path": str(global_dir)}],
        scope_key="avatar:avatar-a",
    )
    resolved = str(global_dir.resolve())
    assert resolved not in [
        row["path"] for row in manager.list_taskspaces("ed054-b")
    ]
    manager._sync_taskspaces_with_global(same)
    assert resolved in [row["path"] for row in manager.list_taskspaces("ed054-b")]

    other = manager.create(session_id="ed054-c")
    other.avatar_id = "avatar-b"
    manager._sync_taskspaces_with_global(other)
    assert resolved not in [
        row["path"] for row in manager.list_taskspaces("ed054-c")
    ]

    meta = manager.create(session_id="ed054-meta")
    manager._sync_taskspaces_with_global(meta)
    assert resolved not in [
        row["path"] for row in manager.list_taskspaces("ed054-meta")
    ]


def _route_fakes(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Any, Any, dict[str, Any]]:
    # The studio server import chain needs numpy (faiss); system python3.12
    # lacks it, so the two route-level tests skip there instead of failing
    # collection for the whole file. The repo venv runs them for real.
    pytest.importorskip("numpy")
    from fastapi.testclient import TestClient

    from agenticx.studio import server as server_module
    from agenticx.studio.server import create_studio_app

    captured: dict[str, Any] = {}

    class CapturingRuntime:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        async def run_turn(self, *args: Any, **kwargs: Any):
            captured["system_prompt"] = str(kwargs.get("system_prompt") or "")
            captured["session"] = args[1] if len(args) > 1 else kwargs.get("session")
            yield RuntimeEvent(
                type=EventType.FINAL.value, data={"text": "done"}, agent_id="meta"
            )

    monkeypatch.setattr(server_module, "AgentRuntime", CapturingRuntime)
    monkeypatch.setattr(
        server_module.ProviderResolver, "resolve", lambda **_kwargs: object()
    )
    fake_cfg = types.SimpleNamespace(
        name="Coder",
        role="Engineer",
        system_prompt="",
        tools_enabled={},
        default_provider="openai",
        default_model="gpt-4o-mini",
        workspace_dir="",
    )
    app = create_studio_app()
    monkeypatch.setattr(
        app.state.avatar_registry,
        "get_avatar",
        lambda aid: fake_cfg if aid == "avatar-a" else None,
    )
    return app, TestClient(app), captured


def test_avatar_direct_chat_prompt_contains_subject_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: dict[str, Any] = {}
    _install_fake_recall(monkeypatch, seen)
    app, client, captured = _route_fakes(monkeypatch)
    created = client.post("/api/sessions", json={"avatar_id": "avatar-a"})
    assert created.status_code == 200
    session_id = created.json()["session_id"]
    managed = app.state.session_manager.get(session_id, touch=False)
    assert managed is not None
    managed.studio_session.chat_history = [
        {"role": "user", "content": "ED054QUERY avatar direct"}
    ]
    managed.studio_session.context_files = {_KEY: _CTX}

    with client.stream(
        "POST",
        "/api/chat",
        json={"session_id": session_id, "user_input": "ED054QUERY followup"},
    ) as resp:
        assert resp.status_code == 200
        list(resp.iter_lines())

    prompt = captured["system_prompt"]
    assert _CTX in prompt
    assert "相关历史记忆" in prompt
    assert _MEM in prompt
    assert _FOREIGN_MEM not in prompt
    assert seen.get("avatar_id") == "avatar-a"


def test_meta_direct_chat_recall_stays_global_and_volatile(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seen: dict[str, Any] = {}
    _install_fake_recall(monkeypatch, seen)
    app, client, captured = _route_fakes(monkeypatch)
    from agenticx.studio import server as server_module

    build_calls: list[dict[str, Any]] = []
    real_build = server_module.build_meta_agent_system_prompt

    def _spy_build(session: Any, *args: Any, **kwargs: Any) -> str:
        build_calls.append(dict(kwargs))
        return real_build(session, *args, **kwargs)

    monkeypatch.setattr(
        server_module, "build_meta_agent_system_prompt", _spy_build
    )
    session_id = client.get("/api/session").json()["session_id"]
    managed = app.state.session_manager.get(session_id, touch=False)
    assert managed is not None
    managed.studio_session.chat_history = [
        {"role": "user", "content": "ED054QUERY meta direct"}
    ]

    with client.stream(
        "POST",
        "/api/chat",
        json={"session_id": session_id, "user_input": "ED054QUERY meta followup"},
    ) as resp:
        assert resp.status_code == 200
        list(resp.iter_lines())

    assert build_calls
    assert build_calls[-1].get("include_volatile") is False
    assert seen.get("avatar_id") is None
    volatile_text = "\n".join(
        text for _title, text in pop_volatile_sections(captured["session"])
    )
    assert _GLOBAL_MEM in volatile_text
    assert _MEM not in captured["system_prompt"]
    assert _FOREIGN_MEM not in volatile_text
