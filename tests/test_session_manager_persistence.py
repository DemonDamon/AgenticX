#!/usr/bin/env python3
"""Tests for SessionManager state restore/save.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path

import pytest

from agenticx.cli.agent_tools import dispatch_tool_async
from agenticx.memory.session_store import SessionStore
from agenticx.runtime.confirm import AutoApproveConfirmGate
from agenticx.runtime.coordination.write_fence import FencedWriteError
from agenticx.runtime.replay_ledger import ReplayLedgerStore
from agenticx.runtime.replay_ledger.contracts import ContextCheckpoint
from agenticx.studio import session_manager as session_manager_module
from agenticx.studio.session_manager import SessionManager


def test_normalize_messages_strips_unclosed_followups_from_history_api() -> None:
    manager = SessionManager()
    raw = (
        "全部修复完成。\n\n粒子间距离 < 120px 时自动连线。\n\n"
        "<followups>粒子动画太卡了怎么优化\n"
        "待办事项能不能按分类筛选\n"
        "背景粒子颜色能不能换成其他配色"
    )

    rows = manager._normalize_messages(
        [{"id": "a1", "role": "assistant", "content": raw}]
    )

    assert rows[0]["content"] == "全部修复完成。\n\n粒子间距离 < 120px 时自动连线。\n\n"
    assert "followups" not in rows[0]["content"]
    assert "suggested_questions" not in rows[0]


def test_session_manager_restores_and_persists(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    manager = SessionManager()
    manager._session_store = store  # test override

    sid = "fixed-session-id"
    store._save_todos_sync(
        sid,
        [{"content": "task", "status": "in_progress", "active_form": "doing"}],
    )
    store._save_scratchpad_sync(sid, {"k": "v"})

    managed = manager.create(session_id=sid)
    assert managed.studio_session.todo_manager.items
    assert managed.studio_session.scratchpad.get("k") == "v"

    managed.studio_session.scratchpad["k2"] = "v2"
    assert manager.persist(sid) is True
    restored = store._load_scratchpad_sync(sid)
    assert restored.get("k2") == "v2"
    assert manager.delete(sid) is True
    assert store._load_scratchpad_sync(sid) == {}


def test_branch_checkpoint_fork_is_prefix_exact_source_immutable_and_cold_durable(
    tmp_path: Path,
) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    source = manager.create(session_id="source-session")
    source.studio_session.agent_messages = [
        {"role": "user", "content": "start"},
        {"role": "assistant", "content": "tool 101", "tool_calls": [{"id": "101"}]},
        {"role": "tool", "tool_call_id": "101", "content": "must not copy"},
    ]
    source.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "start"},
        {"id": "a101", "role": "assistant", "content": "tool 101"},
    ]
    assert manager.persist("source-session") is True
    source_path = sessions_root / "source-session" / "agent_messages.json"
    source_hash = hashlib.sha256(source_path.read_bytes()).hexdigest()
    checkpoint = ContextCheckpoint(
        agent_messages=[{"role": "user", "content": "start"}],
        chat_history=[{"id": "u1", "role": "user", "content": "start"}],
        context_files={},
        taskspaces=[],
        active_taskspace_id=None,
        scratchpad={},
        artifacts={},
        todo_items=[],
        provider="provider-a",
        model="model-a",
        session_mode="code_dev",
        system_prompt_sha256="0" * 64,
        workspace_ref=None,
    )
    lineage = {
        "parent_session_id": "source-session",
        "parent_run_id": "parent-run",
        "source_event_id": "event-101",
        "source_seq": 101,
        "resolved_checkpoint_event_id": "event-100",
        "resolved_checkpoint_seq": 100,
    }

    child = manager.fork_session_from_checkpoint(
        source_session_id="source-session",
        target_session_id="child-session",
        checkpoint=checkpoint,
        lineage=lineage,
        workspace_state={},
        provider=None,
        model=None,
    )

    assert child.studio_session.agent_messages == checkpoint.agent_messages
    assert "101" not in json.dumps(
        child.studio_session.agent_messages,
        ensure_ascii=False,
    )
    assert hashlib.sha256(source_path.read_bytes()).hexdigest() == source_hash
    assert child.studio_session.chat_history[-1]["metadata"]["branch_lineage"] == {
        "parent_session_id": "source-session",
        "parent_run_id": "parent-run",
        "requested_seq": 101,
        "restored_seq": 100,
        "source_event_id": "event-101",
    }
    assert all(
        "branch_lineage" not in row.get("metadata", {})
        for row in child.studio_session.agent_messages
    )

    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)
    restored = fresh.get("child-session", touch=False)
    assert restored is not None
    assert restored.studio_session.scratchpad["run_branch_lineage"] == lineage
    assert (
        restored.studio_session.chat_history[-1]["metadata"]["branch_lineage"][
            "source_event_id"
        ]
        == "event-101"
    )


def test_persist_keeps_final_reply_with_nested_scratchpad(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "nested-scratchpad-final"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"role": "user", "content": "run tool"},
        {"role": "tool", "content": "tool succeeded", "tool_name": "bash_exec"},
        {"role": "assistant", "content": "final answer"},
    ]
    managed.studio_session.agent_messages = [
        {"role": "user", "content": "run tool"},
        {"role": "assistant", "content": "final answer"},
    ]
    managed.studio_session.scratchpad["__last_turn_failure__"] = {
        "detector": "streamed_tool_call_truncated",
        "text": "",
        "ts": 1.0,
    }

    assert manager.persist(sid) is True
    messages = json.loads((sessions_root / sid / "messages.json").read_text(encoding="utf-8"))
    assert messages[-1]["content"] == "final answer"

    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)
    restored = fresh.get(sid, touch=False)
    assert restored is not None
    assert restored.studio_session.scratchpad["__last_turn_failure__"]["detector"] == (
        "streamed_tool_call_truncated"
    )


def test_auxiliary_persist_failure_does_not_block_core_messages(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "scratchpad-failure-core-safe"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"role": "user", "content": "question"},
        {"role": "assistant", "content": "durable final"},
    ]

    def _fail_scratchpad(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("injected scratchpad failure")

    monkeypatch.setattr(store, "_save_scratchpad_sync", _fail_scratchpad)

    assert manager.persist(sid) is True
    messages = json.loads((sessions_root / sid / "messages.json").read_text(encoding="utf-8"))
    assert messages[-1]["content"] == "durable final"
    assert "stage=scratchpad" in caplog.text


def test_core_message_persist_failure_returns_false(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    manager = SessionManager()
    manager._session_store = SessionStore(tmp_path / "sessions.sqlite")
    manager._sessions_root = str(tmp_path / "sessions")
    managed = manager.create(session_id="core-persist-failure")
    managed.studio_session.chat_history = [{"role": "user", "content": "question"}]

    def _fail_messages(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("injected messages failure")

    monkeypatch.setattr(manager, "_save_messages_snapshot", _fail_messages)

    assert manager.persist("core-persist-failure") is False


@pytest.mark.parametrize("snapshot", ["_save_messages_snapshot", "_save_agent_messages_snapshot"])
def test_stale_snapshot_rejection_reaches_runtime(tmp_path: Path, monkeypatch, snapshot: str) -> None:
    manager = SessionManager()
    manager._session_store = SessionStore(tmp_path / "sessions.sqlite")
    manager._sessions_root = str(tmp_path / "sessions")
    sid = "fenced-persist"
    managed = manager.create(session_id=sid)
    original = managed.studio_session.chat_history

    def reject(*args, **kwargs):
        raise FencedWriteError("stale epoch")

    monkeypatch.setattr(manager, snapshot, reject)
    with pytest.raises(FencedWriteError, match="stale epoch"):
        manager.persist(sid)
    assert managed.studio_session.chat_history is original


def test_persist_clears_stale_agent_messages_snapshot(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "clear-agent-messages"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [{"role": "user", "content": "question"}]
    managed.studio_session.agent_messages = [
        {"role": "user", "content": "stale model context"}
    ]
    assert manager.persist(sid) is True

    managed.studio_session.agent_messages = []
    assert manager.persist(sid) is True

    payload = json.loads(
        (sessions_root / sid / "agent_messages.json").read_text(encoding="utf-8")
    )
    assert payload == []


def test_list_sessions_restores_from_persisted_state_after_restart(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store  # test override
    manager._sessions_root = str(sessions_root)

    sid = "restart-session-id"
    managed = manager.create(session_id=sid)
    managed.session_name = "重启后保留"
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "hello"},
        {"id": "a1", "role": "assistant", "content": "world"},
    ]
    assert manager.persist(sid) is True

    fresh = SessionManager()
    fresh._session_store = store  # test override
    fresh._sessions_root = str(sessions_root)

    sessions = fresh.list_sessions()
    session_ids = {row["session_id"] for row in sessions}
    assert sid in session_ids


def test_get_lazy_restores_persisted_session(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store  # test override
    manager._sessions_root = str(sessions_root)

    sid = "lazy-restore-session-id"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "hello"},
    ]
    assert manager.persist(sid) is True

    fresh = SessionManager()
    fresh._session_store = store  # test override
    fresh._sessions_root = str(sessions_root)

    loaded = fresh.get(sid, touch=False)
    assert loaded is not None
    assert loaded.session_id == sid
    assert len(loaded.studio_session.chat_history) == 1


def test_restore_managed_metadata_restores_avatar_binding(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "avatar-restore-session-id"
    managed = manager.create(session_id=sid)
    managed.avatar_id = "avatar-restore-test"
    managed.avatar_name = "Restore A"
    managed.session_kind = "delegation"
    managed.delegation_id = "dlg-restore"
    managed.parent_owner_session_id = "meta-restore"
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "hello"},
    ]
    assert manager.persist(sid) is True

    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)

    loaded = fresh.get(sid, touch=False)
    assert loaded is not None
    assert loaded.avatar_id == "avatar-restore-test"
    assert loaded.avatar_name == "Restore A"
    assert loaded.session_kind == "delegation"
    assert loaded.delegation_id == "dlg-restore"
    assert loaded.parent_owner_session_id == "meta-restore"


def test_taskspace_apis_can_lazy_restore_session(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store  # test override
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    sid = "taskspace-lazy-restore-session-id"
    managed = manager.create(session_id=sid)
    assert manager.persist(sid) is True

    fresh = SessionManager()
    fresh._session_store = store  # test override
    fresh._sessions_root = str(sessions_root)
    fresh._taskspaces_root = str(taskspaces_root)

    rows = fresh.list_taskspaces(sid)
    assert rows
    assert rows[0]["id"] == "default"


def test_automation_taskspaces_survive_cold_restore(tmp_path: Path) -> None:
    """Automation workspace paths remain on ManagedSession after restart."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    sid = "automation-cold-restore-session"
    managed = manager.create(session_id=sid)
    managed.avatar_id = "automation:scheduled-task"
    managed.studio_session.chat_history = [
        {"role": "user", "content": "run scheduled task"},
        {"role": "assistant", "content": "done"},
    ]
    workspace = tmp_path / "automation-workspace"
    workspace.mkdir()
    attached = manager.add_taskspace(sid, path=str(workspace), label="scheduled task")
    assert attached["path"] == str(workspace.resolve())
    assert manager.persist(sid) is True

    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)
    fresh._taskspaces_root = str(taskspaces_root)
    restored = fresh.get(sid, touch=False)

    assert restored is not None
    assert restored.avatar_id == "automation:scheduled-task"
    assert any(
        row.get("path") == str(workspace.resolve()) for row in restored.taskspaces
    )
    # The route must read the managed field; this compatibility attribute is
    # intentionally absent after a cold restore until a chat/loop request.
    assert not hasattr(restored.studio_session, "taskspaces")


def test_taskspaces_are_isolated_per_session(tmp_path: Path) -> None:
    """Attached folders belong to one session; siblings must not see or lose them."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    sid_a = "isolated-taskspace-session-a"
    sid_b = "isolated-taskspace-session-b"
    managed_a = manager.create(session_id=sid_a)
    managed_b = manager.create(session_id=sid_b)
    managed_a.studio_session.chat_history = [{"id": "u1", "role": "user", "content": "a"}]
    managed_b.studio_session.chat_history = [{"id": "u1", "role": "user", "content": "b"}]
    assert manager.persist(sid_a) is True
    assert manager.persist(sid_b) is True

    attached_dir = tmp_path / "session-b-workspace"
    created = manager.add_taskspace(sid_b, path=str(attached_dir), label="only-b")
    assert created["id"].startswith("ts-")

    rows_a = manager.list_taskspaces(sid_a)
    rows_b = manager.list_taskspaces(sid_b)
    assert all(row["path"] != str(attached_dir.resolve()) for row in rows_a)
    assert any(row["path"] == str(attached_dir.resolve()) for row in rows_b)

    assert manager.remove_taskspace(sid_b, created["id"]) is True
    rows_b_after = manager.list_taskspaces(sid_b)
    assert all(row["id"] != created["id"] for row in rows_b_after)

    # Re-attach on B and ensure A still clean after reload.
    created2 = manager.add_taskspace(sid_b, path=str(attached_dir), label="only-b")
    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)
    fresh._taskspaces_root = str(taskspaces_root)

    rows_a_fresh = fresh.list_taskspaces(sid_a)
    rows_b_fresh = fresh.list_taskspaces(sid_b)
    assert len(rows_a_fresh) == 1 and rows_a_fresh[0]["id"] == "default"
    assert any(row["id"] == created2["id"] for row in rows_b_fresh)



def test_taskspaces_are_isolated_even_for_same_avatar(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    sid_a1 = "avatar-a-session-1"
    sid_a2 = "avatar-a-session-2"
    sid_b1 = "avatar-b-session-1"
    managed_a1 = manager.create(session_id=sid_a1)
    managed_a2 = manager.create(session_id=sid_a2)
    managed_b1 = manager.create(session_id=sid_b1)
    managed_a1.avatar_id = "avatar-a"
    managed_a2.avatar_id = "avatar-a"
    managed_b1.avatar_id = "avatar-b"

    avatar_a_dir = tmp_path / "avatar-a-only"
    created = manager.add_taskspace(sid_a1, path=str(avatar_a_dir), label="avatar-a-only")
    assert created["id"].startswith("ts-")

    rows_a1 = manager.list_taskspaces(sid_a1)
    rows_a2 = manager.list_taskspaces(sid_a2)
    rows_b1 = manager.list_taskspaces(sid_b1)
    assert any(row["path"] == str(avatar_a_dir.resolve()) for row in rows_a1)
    assert all(row["path"] != str(avatar_a_dir.resolve()) for row in rows_a2)
    assert all(row["path"] != str(avatar_a_dir.resolve()) for row in rows_b1)


def test_apply_avatar_binding_does_not_pull_global_taskspaces(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    meta_dir = tmp_path / "meta-workspace"
    avatar_dir = tmp_path / "avatar-workspace"
    manager._save_global_taskspaces(
        [{"id": "ts-meta", "label": "meta", "path": str(meta_dir)}],
        scope_key="meta",
    )
    manager._save_global_taskspaces(
        [{"id": "ts-avatar", "label": "avatar-a", "path": str(avatar_dir)}],
        scope_key="avatar:avatar-a",
    )

    managed = manager.create(session_id="late-bind-avatar-session")
    rows_before = manager.list_taskspaces(managed.session_id)
    assert all(row["path"] != str(meta_dir.resolve()) for row in rows_before)
    assert all(row["path"] != str(avatar_dir.resolve()) for row in rows_before)

    manager.apply_avatar_binding(managed, avatar_id="avatar-a", avatar_name="A")
    rows_after = manager.list_taskspaces(managed.session_id)
    assert all(row["path"] != str(avatar_dir.resolve()) for row in rows_after)
    assert all(row["path"] != str(meta_dir.resolve()) for row in rows_after)
    assert rows_after and rows_after[0]["id"] == "default"


def test_delete_purges_persistence_and_removes_from_listing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store  # test override
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    sid = "delete-persisted-session-id"
    managed = manager.create(session_id=sid)
    managed.session_name = "to-delete"
    managed.studio_session.chat_history = [{"id": "u1", "role": "user", "content": "bye"}]
    assert manager.persist(sid) is True

    fresh = SessionManager()
    fresh._session_store = store  # test override
    fresh._sessions_root = str(sessions_root)
    fresh._taskspaces_root = str(taskspaces_root)
    cleanup_calls: list[str] = []
    original_cleanup = ReplayLedgerStore.delete_session_runs

    def cleanup_before_purge(
        replay_store: ReplayLedgerStore,
        session_id: str,
    ) -> None:
        assert (sessions_root / session_id).exists()
        cleanup_calls.append(session_id)
        original_cleanup(replay_store, session_id)

    monkeypatch.setattr(
        ReplayLedgerStore,
        "delete_session_runs",
        cleanup_before_purge,
    )

    # Simulate deletion from a history list item that is not yet loaded in memory.
    assert fresh.delete(sid) is True
    assert cleanup_calls == [sid]
    assert fresh.get(sid, touch=False) is None
    assert sid not in {row["session_id"] for row in fresh.list_sessions()}


def test_list_sessions_not_capped_to_one_thousand(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    manager = SessionManager()
    manager._session_store = store  # test override

    total = 1005
    for idx in range(total):
        sid = f"bulk-session-{idx:04d}"
        store._save_session_summary_sync(
            sid,
            "summary",
            {"session_name": f"s-{idx}", "updated_at": float(idx + 1), "created_at": float(idx + 1), "chat_messages": 1},
        )

    listed = manager.list_sessions()
    ids = {row["session_id"] for row in listed}
    assert len(ids) >= total


def test_list_sessions_excludes_empty_persisted_sessions(tmp_path: Path) -> None:
    """Persisted sessions with 0 chat messages should not appear in the listing."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    manager = SessionManager()
    manager._session_store = store

    store._save_session_summary_sync(
        "empty-session",
        "summary",
        {"session_name": "empty", "chat_messages": 0, "updated_at": 1.0, "created_at": 1.0},
    )
    store._save_session_summary_sync(
        "real-session",
        "summary",
        {"session_name": "real", "chat_messages": 3, "updated_at": 2.0, "created_at": 2.0},
    )

    listed = manager.list_sessions()
    ids = {row["session_id"] for row in listed}
    assert "real-session" in ids
    assert "empty-session" not in ids


def test_list_sessions_by_avatar_skips_unrelated_empty_message_reads(tmp_path: Path) -> None:
    """Filtered listing must not read other avatars' messages.json (group-open hot path)."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    sessions_root.mkdir()
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    for idx in range(8):
        sid = f"noise-{idx}"
        store._save_session_summary_sync(
            sid,
            "summary",
            {
                "session_name": sid,
                "avatar_id": "avatar-other",
                "chat_messages": 0,
                "updated_at": 1.0,
                "created_at": 1.0,
            },
        )
        msg_dir = sessions_root / sid
        msg_dir.mkdir()
        (msg_dir / "messages.json").write_text(
            '[{"role":"user","content":"noise"}]',
            encoding="utf-8",
        )

    store._save_session_summary_sync(
        "group-session",
        "summary",
        {
            "session_name": "studio-group",
            "avatar_id": "group:g1",
            "chat_messages": 3,
            "updated_at": 2.0,
            "created_at": 2.0,
        },
    )

    reads: list[str] = []
    orig = manager._messages_path

    def _tracking(session_id: str) -> str:
        reads.append(str(session_id))
        return orig(session_id)

    manager._messages_path = _tracking  # type: ignore[method-assign]

    listed = manager.list_sessions(avatar_id="group:g1")
    ids = {row["session_id"] for row in listed}
    assert "group-session" in ids
    assert not any(item.startswith("noise-") for item in ids)
    assert not any(item.startswith("noise-") for item in reads)


def test_list_sessions_by_avatar_skips_sqlite_backed_unrelated_dir_probe(
    tmp_path: Path,
) -> None:
    """Filtered listing must not probe sqlite-backed dirs of other avatars."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    sessions_root.mkdir()
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    for idx in range(8):
        sid = f"noise-{idx}"
        store._save_session_summary_sync(
            sid,
            "summary",
            {
                "session_name": sid,
                "avatar_id": "avatar-other",
                "chat_messages": 2,
                "updated_at": 1.0,
                "created_at": 1.0,
            },
        )
        msg_dir = sessions_root / sid
        msg_dir.mkdir()
        (msg_dir / "messages.json").write_text(
            '[{"role":"user","content":"noise"}]',
            encoding="utf-8",
        )

    store._save_session_summary_sync(
        "group-session",
        "summary",
        {
            "session_name": "studio-group",
            "avatar_id": "group:g1",
            "chat_messages": 3,
            "updated_at": 2.0,
            "created_at": 2.0,
        },
    )

    loads: list[str] = []
    orig = store._load_latest_session_metadata_sync

    def _tracking(session_id: str):
        loads.append(str(session_id))
        return orig(session_id)

    store._load_latest_session_metadata_sync = _tracking  # type: ignore[method-assign]

    listed = manager.list_sessions(avatar_id="group:g1")
    ids = {row["session_id"] for row in listed}
    assert "group-session" in ids
    assert not any(item.startswith("noise-") for item in ids)
    assert not any(item.startswith("noise-") for item in loads)


def test_list_sessions_excludes_in_memory_sessions_with_empty_chat_history(tmp_path: Path) -> None:
    """Memory-only sessions that never received a message should not appear (lazy-create UX)."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    managed = manager.create(session_id="empty-memory-session")
    assert managed.studio_session.chat_history == [] or len(managed.studio_session.chat_history) == 0

    listed = manager.list_sessions()
    ids = {row["session_id"] for row in listed}
    assert "empty-memory-session" not in ids

    managed.studio_session.chat_history = [{"id": "u1", "role": "user", "content": "hi"}]
    listed2 = manager.list_sessions()
    ids2 = {row["session_id"] for row in listed2}
    assert "empty-memory-session" in ids2


def test_list_sessions_normalizes_stale_interrupted_state(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    # 判定「陈旧」的依据是磁盘上最后一轮到底有没有产出可见回复，不是「此刻还有没有
    # 未处理的中断请求」。后者只在中断进行中为真，一结束就清掉——按它判的话
    # interrupted 永远回不来，一轮跑挂的会话在历史里会和正常跑完的长得一模一样。
    #
    # （这条用例最早写于 2026-04-29，当时确实只有「有没有中断请求」这一个判据；
    # 2026-06-06 加了按磁盘内容判定的 _last_turn_has_completed_reply，但旧的那句无条件
    # 降级留在原地，把新检查变成了死代码。）

    # 只有用户消息、没有任何回复 —— 这一轮真的没跑完，历史里就该显示已中断。
    unfinished = "interrupted-no-reply-session-id"
    managed = manager.create(session_id=unfinished)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "hello"},
    ]
    manager.set_execution_state(unfinished, "interrupted")
    assert manager.persist(unfinished) is True

    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == unfinished)
    assert row["execution_state"] == "interrupted"

    # 最后一轮已经有完整回复 —— 状态位只是没刷新，降级成 idle，别在已完成的答案上
    # 顶一个「已中断」。
    sid = "stale-interrupted-session-id"
    stale = manager.create(session_id=sid)
    stale.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "hello"},
        {
            "id": "a1",
            "role": "assistant",
            "content": "这是完整答复。",
            "metadata": {"turn_terminal": True},
        },
    ]
    manager.set_execution_state(sid, "interrupted")
    assert manager.persist(sid) is True

    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "idle"

    # 正在中断中 -> 无论磁盘上是什么，都显示 interrupted。
    assert manager.request_interrupt(sid) is True
    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "interrupted"

    # 重启后（进程内没有中断请求了）仍按磁盘内容判定。
    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)
    fresh_rows = fresh.list_sessions()
    assert next(r for r in fresh_rows if r["session_id"] == sid)["execution_state"] == "idle"
    assert (
        next(r for r in fresh_rows if r["session_id"] == unfinished)["execution_state"]
        == "interrupted"
    )


def test_list_sessions_prefers_message_timestamp_over_polluted_touch(tmp_path: Path) -> None:
    """Real chat timestamps must win over a polluted managed.updated_at.

    Regression: taskspace add/remove used to bulk-bump updated_at for every
    sibling session, then the resolver's old `touch_at > message_based` branch
    pushed all of them into the Today bucket after restart. With the fix, the
    last user/assistant message timestamp is the source of truth.
    """
    import time

    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "activity-bucket-session"
    old_activity = 1_700_000_000.0
    polluted_touch = time.time()
    managed = manager.create(session_id=sid)
    managed.updated_at = polluted_touch
    managed.created_at = old_activity
    managed.studio_session.chat_history = [
        {
            "id": "u1",
            "role": "user",
            "content": "hello from the past",
            "timestamp": int(old_activity * 1000),
        }
    ]

    rows = manager.list_sessions()
    row = next(item for item in rows if item["session_id"] == sid)
    assert abs(float(row["updated_at"]) - old_activity) < 1.0


def test_add_taskspace_does_not_bulk_bump_updated_at(tmp_path: Path) -> None:
    """Adding a workspace folder must not shove sibling sessions into Today."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    sibling_sid = "sibling-session"
    actor_sid = "taskspace-actor-session"
    old_activity = 1_700_000_000.0

    sibling = manager.create(session_id=sibling_sid)
    sibling.updated_at = old_activity
    sibling.created_at = old_activity
    sibling.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "old", "timestamp": int(old_activity * 1000)},
        {"id": "a1", "role": "assistant", "content": "reply", "timestamp": int(old_activity * 1000) + 1},
    ]

    actor = manager.create(session_id=actor_sid)
    actor.updated_at = old_activity
    actor.created_at = old_activity
    actor.studio_session.chat_history = [
        {"id": "u2", "role": "user", "content": "old2", "timestamp": int(old_activity * 1000)},
    ]

    folder = tmp_path / "newly-added-folder"
    folder.mkdir()
    manager.add_taskspace(actor_sid, path=str(folder), label="x")

    assert abs(sibling.updated_at - old_activity) < 1.0
    rows = manager.list_sessions()
    sibling_row = next(item for item in rows if item["session_id"] == sibling_sid)
    assert abs(float(sibling_row["updated_at"]) - old_activity) < 1.0


def test_list_sessions_recovers_activity_from_summary_history(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "summary-recover-session"
    created_at = 1_700_000_000.0
    real_activity = created_at + 2 * 24 * 3600
    bulk_activity = created_at + 9 * 24 * 3600
    managed = manager.create(session_id=sid)
    managed.created_at = created_at
    managed.updated_at = real_activity
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "first message"},
        {"id": "a1", "role": "assistant", "content": "reply"},
    ]
    assert manager.persist(sid) is True

    managed.updated_at = bulk_activity
    assert manager.persist(sid) is True

    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)
    rows = fresh.list_sessions()
    row = next(item for item in rows if item["session_id"] == sid)
    assert abs(float(row["updated_at"]) - real_activity) < 1.0


def test_list_sessions_derives_title_from_wrapped_messages_json(tmp_path: Path) -> None:
    """Filesystem-only sessions with {\"messages\": [...]} must not show id-prefix titles."""
    import json

    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    sid = "repro-fix-wrap-test"
    session_dir = sessions_root / sid
    session_dir.mkdir(parents=True)
    payload = {
        "messages": [
            {
                "role": "user",
                "content": "我叫 Damon，住在上海，同事 Alice 负责 Near 桌面端",
            },
            {"role": "assistant", "content": "已记下。"},
        ]
    }
    (session_dir / "messages.json").write_text(
        json.dumps(payload, ensure_ascii=False),
        encoding="utf-8",
    )

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    rows = manager.list_sessions()
    row = next(item for item in rows if item["session_id"] == sid)
    assert row["session_name"] == "我叫 Damon，住在上海，同事 Alice 负责 Near 桌面端"

    loaded = manager._load_messages_snapshot(sid)
    assert len(loaded) == 2
    assert loaded[0]["role"] == "user"


def test_scan_interrupted_normalizes_running_with_completed_reply_to_idle(tmp_path: Path) -> None:
    """Startup scan must not mark a finished turn as interrupted."""
    import json

    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    sid = "running-but-finished-session"
    session_dir = sessions_root / sid
    session_dir.mkdir(parents=True)
    (session_dir / "messages.json").write_text(
        json.dumps(
            {
                "messages": [
                    {"role": "user", "content": "现在AI网关有什么特别的"},
                    {"role": "assistant", "content": "团长，UToken 网关的几个特别之处…"},
                ]
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    store._save_session_summary_sync(
        sid,
        "summary",
        {
            "session_name": "AI网关的新特点",
            "execution_state": "running",
            "chat_messages": 2,
            "updated_at": 1.0,
            "created_at": 1.0,
        },
    )

    fresh = SessionManager()
    fresh._session_store = store
    fresh._sessions_root = str(sessions_root)
    interrupted = fresh.scan_interrupted_sessions()
    assert sid not in interrupted

    rows = fresh.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "idle"


def test_list_sessions_idle_when_running_metadata_but_terminal_reply(tmp_path: Path) -> None:
    """History spinner must clear when the turn finished but execution_state lagged."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "running-metadata-terminal-reply"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "查下知识库关于AI网关内容"},
        {
            "id": "a1",
            "role": "assistant",
            "content": "知识库中关于 AI 网关的内容命中 5 条记录。",
            "suggested_questions": ["问题1", "问题2", "问题3"],
        },
    ]
    manager.set_execution_state(sid, "running")
    assert manager.persist(sid) is True

    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "idle"


def test_list_sessions_keeps_running_for_sq_only_stale_metadata(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    sid = "running-sq-only"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "建分身"},
        {
            "id": "a1",
            "role": "assistant",
            "content": "",
            "suggested_questions": ["问题1", "问题2", "问题3"],
        },
    ]
    manager.set_execution_state(sid, "running")
    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "running"


def test_list_sessions_idle_for_new_format_turn_terminal_true(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    sid = "running-turn-terminal-true"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "建分身"},
        {
            "id": "a0",
            "role": "assistant",
            "content": "开始",
            "metadata": {"turn_terminal": False},
        },
        {"id": "t1", "role": "tool", "content": "ok", "tool_name": "create_avatar"},
        {
            "id": "a1",
            "role": "assistant",
            "content": "数字分身已创建",
            "metadata": {"turn_terminal": True, "terminal_reason": "tool_result_fallback"},
        },
    ]
    manager.set_execution_state(sid, "running")
    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "idle"


def test_list_sessions_keeps_running_for_tool_preface_only(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    sid = "running-tool-preface-only"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "建分身"},
        {
            "id": "a0",
            "role": "assistant",
            "content": "开始",
            "metadata": {"turn_terminal": False},
        },
        {"id": "t1", "role": "tool", "content": "ok", "tool_name": "create_avatar"},
    ]
    manager.set_execution_state(sid, "running")
    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "running"


def test_list_sessions_keeps_running_during_mid_turn_thinking_only(tmp_path: Path) -> None:
    """Incremental thinking persist must not hide the running badge mid tool-loop."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "running-mid-turn-thinking"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "查下知识库"},
        {
            "id": "a1",
            "role": "assistant",
            "content": "用户要求查知识库",
        },
    ]
    manager.set_execution_state(sid, "running")

    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "running"


def test_list_sessions_idle_when_interrupted_metadata_but_reply_on_disk(tmp_path: Path) -> None:
    """History badge must not stay 已中断 when the last turn already completed on disk."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)

    sid = "interrupted-metadata-complete-reply"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u1", "role": "user", "content": "hello"},
        {"id": "a1", "role": "assistant", "content": "full answer on disk"},
    ]
    manager.set_execution_state(sid, "interrupted")
    assert manager.persist(sid) is True

    rows = manager.list_sessions()
    row = next(r for r in rows if r["session_id"] == sid)
    assert row["execution_state"] == "idle"


def test_get_messages_page_tail_rounds_and_before_index(tmp_path: Path) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    manager = SessionManager()
    manager._session_store = store  # test override: never touch the real DB
    manager._sessions_root = str(tmp_path / "sessions")

    sid = "paged-session"
    managed = manager.create(session_id=sid)
    managed.studio_session.chat_history = [
        {"id": "u0", "role": "user", "content": "turn0"},
        {"id": "a0", "role": "assistant", "content": "reply0"},
        {"id": "t0", "role": "tool", "content": "tool0"},
        {"id": "u1", "role": "user", "content": "turn1"},
        {"id": "a1", "role": "assistant", "content": "reply1"},
        {"id": "u2", "role": "user", "content": "turn2"},
        {"id": "a2", "role": "assistant", "content": "reply2"},
    ]

    tail = manager.get_messages_page(sid, tail_rounds=2)
    assert tail["total_count"] == 7
    assert tail["start_index"] == 3
    assert tail["has_older"] is True
    assert len(tail["messages"]) == 4
    assert tail["messages"][0]["content"] == "turn1"

    older = manager.get_messages_page(sid, before_index=tail["start_index"], limit=2)
    assert older["start_index"] == 1
    assert older["has_older"] is True
    assert len(older["messages"]) == 2
    assert older["messages"][0]["content"] == "reply0"

    full = manager.get_messages(sid)
    assert len(full) == 7

    limited = manager.get_messages_page(sid, tail_rounds=3, tail_limit=2)
    assert limited["total_count"] == 7
    # tail_limit alone would keep 2 rows, but the last user anchor must stay addressable.
    assert limited["start_index"] == 0
    assert len(limited["messages"]) == 7
    assert limited["messages"][-2]["content"] == "turn2"

    assert manager.persist(sid) is True
    tail_path = tmp_path / "sessions" / sid / "messages_tail.json"
    assert tail_path.is_file()
    fast = SessionManager()
    fast._session_store = store  # test override: never touch the real DB
    fast._sessions_root = str(tmp_path / "sessions")
    page = fast.get_messages_page(sid, tail_rounds=1, tail_limit=40)
    assert page["total_count"] == 7
    assert len(page["messages"]) >= 1


def test_tail_limit_keeps_last_user_turn_for_stall_policy(tmp_path: Path) -> None:
    """tail_limit must not drop the last user row — otherwise desktop stall policy misfires."""
    store = SessionStore(tmp_path / "sessions.sqlite")
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(tmp_path / "sessions")

    sid = "tail-user-anchor"
    managed = manager.create(session_id=sid)
    history: list[dict] = [
        {"id": "u0", "role": "user", "content": "early turn"},
        {"id": "a0", "role": "assistant", "content": "early reply"},
    ]
    for i in range(40):
        history.append({"id": f"f{i}", "role": "tool", "content": f"filler-{i}"})
    history.extend(
        [
            {"id": "u1", "role": "user", "content": "final turn"},
            {"id": "a1", "role": "assistant", "content": "final answer body"},
            {"id": "t1", "role": "tool", "content": "orphan tool tail"},
        ]
    )
    managed.studio_session.chat_history = history
    assert manager.persist(sid) is True

    page = manager.get_messages_page(sid, tail_rounds=3, tail_limit=40)
    roles = [str(m.get("role", "")) for m in page["messages"]]
    assert "user" in roles
    user_rows = [m for m in page["messages"] if str(m.get("role", "")) == "user"]
    assert user_rows[-1]["content"] == "final turn"
    assert any(
        str(m.get("role", "")) == "assistant" and "final answer" in str(m.get("content", ""))
        for m in page["messages"]
    )


def test_add_taskspace_respects_configurable_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    monkeypatch.setattr(session_manager_module, "_resolve_max_taskspaces", lambda: 3)

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    sid = "taskspace-limit-session"
    manager.create(session_id=sid)

    manager.add_taskspace(sid, path=str(tmp_path / "ws-a"), label="a")
    manager.add_taskspace(sid, path=str(tmp_path / "ws-b"), label="b")

    with pytest.raises(ValueError, match=r"taskspace limit reached \(3\)"):
        manager.add_taskspace(sid, path=str(tmp_path / "ws-c"), label="c")



def test_taskspace_artifact_write_then_independent_readback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("AGX_HOME", str(home / ".agenticx"))

    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    def make_manager() -> SessionManager:
        manager = SessionManager()
        manager._session_store = store
        manager._sessions_root = str(sessions_root)
        manager._taskspaces_root = str(taskspaces_root)
        return manager

    manager = make_manager()
    sid_a = "ed063-artifact-session-a"
    managed_a = manager.create(session_id=sid_a)
    managed_a.avatar_id = "avatar-a"

    external = tmp_path / "external-workspace"
    external.mkdir()
    created = manager.add_taskspace(sid_a, path=str(external), label="external")
    managed_a.studio_session.taskspaces = list(managed_a.taskspaces)

    sample = "第一行：中文产物\n第二行：标点、数字 123\n第三行：完。"
    target = external / "output" / "report.txt"
    result = asyncio.run(
        dispatch_tool_async(
            "file_write",
            {"path": str(target), "content": sample},
            managed_a.studio_session,
            confirm_gate=AutoApproveConfirmGate(),
        )
    )
    # The dispatch API returns only a path-bearing confirmation string;
    # content correctness is proven by raw disk bytes below.
    assert str(target) in result, result
    assert target.read_bytes() == sample.encode("utf-8")

    files = manager.list_taskspace_files(sid_a, created["id"], "output")
    assert any(row["name"] == "report.txt" for row in files["files"])
    read = manager.read_taskspace_file(sid_a, created["id"], "output/report.txt")
    assert read["content"] == sample

    sid_a2 = "ed063-artifact-session-a2"
    managed_a2 = manager.create(session_id=sid_a2)
    managed_a2.avatar_id = "avatar-a"
    sid_b = "ed063-artifact-session-b"
    managed_b = manager.create(session_id=sid_b)
    managed_b.avatar_id = "avatar-b"
    for other_sid in (sid_a2, sid_b):
        rows = manager.list_taskspaces(other_sid)
        assert all(row["path"] != str(external.resolve()) for row in rows)
        with pytest.raises((KeyError, FileNotFoundError, ValueError)):
            manager.read_taskspace_file(other_sid, created["id"], "output/report.txt")

    fresh = make_manager()
    fresh_rows = fresh.list_taskspaces(sid_a)
    assert any(row["path"] == str(external.resolve()) for row in fresh_rows)
    reread = fresh.read_taskspace_file(sid_a, created["id"], "output/report.txt")
    assert reread["content"] == sample
    assert (external / "output" / "report.txt").read_bytes() == sample.encode("utf-8")


def test_global_taskspace_scope_sync_inherits_within_same_avatar_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("AGX_HOME", str(home / ".agenticx"))

    store = SessionStore(tmp_path / "sessions.sqlite")
    sessions_root = tmp_path / "sessions"
    taskspaces_root = tmp_path / "taskspaces"

    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(taskspaces_root)

    external = tmp_path / "shared-workspace"
    external.mkdir()
    manager._save_global_taskspaces(
        [{"id": "ts-shared", "label": "shared", "path": str(external)}],
        scope_key="avatar:avatar-a",
    )

    def paths_of(sid: str) -> list[str]:
        return [row["path"] for row in manager.list_taskspaces(sid)]

    sid_a = "ed063-global-sync-a"
    managed_a = manager.create(session_id=sid_a)
    managed_a.avatar_id = "avatar-a"
    # No automatic inheritance: nothing is pulled in before explicit sync.
    assert str(external.resolve()) not in paths_of(sid_a)
    manager._sync_taskspaces_with_global(managed_a)
    assert str(external.resolve()) in paths_of(sid_a)

    sid_b = "ed063-global-sync-b"
    managed_b = manager.create(session_id=sid_b)
    managed_b.avatar_id = "avatar-b"
    manager._sync_taskspaces_with_global(managed_b)
    assert str(external.resolve()) not in paths_of(sid_b)

    sid_meta = "ed063-global-sync-meta"
    managed_meta = manager.create(session_id=sid_meta)
    manager._sync_taskspaces_with_global(managed_meta)
    assert str(external.resolve()) not in paths_of(sid_meta)
