#!/usr/bin/env python3
"""ED-055 desktop taskspace: rename label, detach delete, reopen reuse.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest

from agenticx.memory.session_store import SessionStore
from agenticx.studio.session_manager import SessionManager

_OLD_LABEL = "ED055-OLD"
_NEW_LABEL = "ED055-NEW"
_RENAMED_LABEL = "ED055-RENAMED"
_DELETE_LABEL = "ED055-DELETE-ME"
_FIRST_LABEL = "ED055-FIRST"
_SECOND_LABEL = "ED055-SECOND"
_DEFAULT_LABEL = "ED055-DEFAULT-RELABEL"
_KEEP_BODY = "ED055-KEEP-BODY"
_REOPEN_BODY = "ED055-REOPEN-BODY"
_RENAME_BODY = "ED055-RENAME-BODY"


def _manager_on(store: SessionStore, tmp_path: Path) -> SessionManager:
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(tmp_path / "sessions")
    manager._taskspaces_root = str(tmp_path / "taskspaces")
    return manager


def _setup(tmp_path: Path) -> tuple[SessionStore, SessionManager]:
    store = SessionStore(tmp_path / "sessions.sqlite")
    return store, _manager_on(store, tmp_path)


def _by_id(rows: list[dict[str, str]], taskspace_id: str) -> dict[str, str] | None:
    for row in rows:
        if row.get("id") == taskspace_id:
            return row
    return None


def test_rename_keeps_id_path_files_and_survives_fresh_manager(tmp_path: Path) -> None:
    store, manager = _setup(tmp_path)
    sid = "ed055-rename-session"
    manager.create(session_id=sid)

    ws = tmp_path / "ws-rename"
    ws.mkdir()
    (ws / "keep.txt").write_text(_RENAME_BODY, encoding="utf-8")
    created = manager.add_taskspace(sid, path=str(ws), label=_OLD_LABEL)
    assert created["id"].startswith("ts-")
    assert created["label"] == _OLD_LABEL
    assert created["path"] == str(ws.resolve())

    renamed = manager.rename_taskspace(sid, created["id"], _RENAMED_LABEL)
    assert renamed["id"] == created["id"]
    assert renamed["path"] == created["path"]
    assert renamed["label"] == _RENAMED_LABEL
    assert (ws / "keep.txt").read_text(encoding="utf-8") == _RENAME_BODY

    rows = manager.list_taskspaces(sid)
    non_default = [row for row in rows if row["id"] != "default"]
    assert len(non_default) == 1
    assert non_default[0]["label"] == _RENAMED_LABEL
    assert non_default[0]["path"] == str(ws.resolve())

    assert manager.persist(sid) is True
    fresh = _manager_on(store, tmp_path)
    restored = _by_id(fresh.list_taskspaces(sid), created["id"])
    assert restored is not None
    assert restored["label"] == _RENAMED_LABEL
    assert restored["path"] == str(ws.resolve())

    # Path-duplicate behaviour is unchanged: re-adding the same path still
    # returns the existing (renamed) row instead of creating or reverting it.
    again = fresh.add_taskspace(sid, path=str(ws), label=_NEW_LABEL)
    assert again["id"] == created["id"]
    assert again["label"] == _RENAMED_LABEL
    assert len([row for row in fresh.list_taskspaces(sid) if row["id"] != "default"]) == 1


def test_rename_rejects_empty_label_and_unknown_ids(tmp_path: Path) -> None:
    _store, manager = _setup(tmp_path)
    sid = "ed055-rename-session"
    manager.create(session_id=sid)

    ws = tmp_path / "ws-rename"
    ws.mkdir()
    created = manager.add_taskspace(sid, path=str(ws), label=_OLD_LABEL)

    with pytest.raises(ValueError):
        manager.rename_taskspace(sid, created["id"], "")
    with pytest.raises(ValueError):
        manager.rename_taskspace(sid, created["id"], "   ")
    with pytest.raises(KeyError):
        manager.rename_taskspace(sid, "ts-missing", _NEW_LABEL)
    with pytest.raises(KeyError):
        manager.rename_taskspace("ed055-no-such-session", created["id"], _NEW_LABEL)

    # Rejected renames leave the stored row untouched.
    row = _by_id(manager.list_taskspaces(sid), created["id"])
    assert row is not None
    assert row["label"] == _OLD_LABEL
    assert row["path"] == str(ws.resolve())


def test_rename_default_row_and_duplicate_labels_allowed(tmp_path: Path) -> None:
    store, manager = _setup(tmp_path)
    sid = "ed055-rename-session"
    manager.create(session_id=sid)

    default_row = _by_id(manager.list_taskspaces(sid), "default")
    assert default_row is not None
    default_path = default_row["path"]

    renamed_default = manager.rename_taskspace(sid, "default", _DEFAULT_LABEL)
    assert renamed_default["id"] == "default"
    assert renamed_default["path"] == default_path
    assert renamed_default["label"] == _DEFAULT_LABEL

    ws = tmp_path / "ws-rename"
    ws.mkdir()
    created = manager.add_taskspace(sid, path=str(ws), label=_DEFAULT_LABEL)
    # Duplicate labels are allowed; uniqueness stays by path.
    assert created["label"] == _DEFAULT_LABEL
    assert created["id"] != "default"

    assert manager.persist(sid) is True
    fresh = _manager_on(store, tmp_path)
    rows = fresh.list_taskspaces(sid)
    restored_default = _by_id(rows, "default")
    assert restored_default is not None
    assert restored_default["label"] == _DEFAULT_LABEL
    assert restored_default["path"] == default_path


def test_delete_detaches_preserves_files_and_guards(tmp_path: Path) -> None:
    _store, manager = _setup(tmp_path)
    sid = "ed055-delete-session"
    sibling = "ed055-delete-sibling"
    manager.create(session_id=sid)
    manager.create(session_id=sibling)

    ws = tmp_path / "ws-delete"
    ws.mkdir()
    keep = ws / "keep.txt"
    keep.write_text(_KEEP_BODY, encoding="utf-8")
    created = manager.add_taskspace(sid, path=str(ws), label=_DELETE_LABEL)

    assert manager.remove_taskspace(sid, "default") is False
    assert manager.remove_taskspace(sid, "ts-missing") is False
    assert manager.remove_taskspace("ed055-no-such-session", created["id"]) is False

    assert manager.remove_taskspace(sid, created["id"]) is True
    rows = manager.list_taskspaces(sid)
    assert [row["id"] for row in rows] == ["default"]
    assert keep.read_text(encoding="utf-8") == _KEEP_BODY
    assert manager.remove_taskspace(sid, created["id"]) is False

    sibling_rows = manager.list_taskspaces(sibling)
    assert all(row["path"] != str(ws.resolve()) for row in sibling_rows)


def test_reopen_reuse_idempotent_cold_restore_and_reattach(tmp_path: Path) -> None:
    store, manager = _setup(tmp_path)
    sid = "ed055-reopen-session"
    manager.create(session_id=sid)

    ws = tmp_path / "ws-reopen"
    ws.mkdir()
    (ws / "note.txt").write_text(_REOPEN_BODY, encoding="utf-8")
    first = manager.add_taskspace(sid, path=str(ws), label=_FIRST_LABEL)
    assert first["id"].startswith("ts-")
    assert first["label"] == _FIRST_LABEL

    same = manager.add_taskspace(sid, path=str(ws), label=_FIRST_LABEL)
    assert same["id"] == first["id"]
    assert manager.persist(sid) is True

    fresh = _manager_on(store, tmp_path)
    rows = fresh.list_taskspaces(sid)
    restored = _by_id(rows, first["id"])
    assert restored is not None
    assert restored["path"] == str(ws.resolve())
    assert restored["label"] == _FIRST_LABEL

    assert fresh.remove_taskspace(sid, first["id"]) is True
    second = fresh.add_taskspace(sid, path=str(ws), label=_SECOND_LABEL)
    assert second["id"] != first["id"]
    assert second["id"].startswith("ts-")
    assert second["label"] == _SECOND_LABEL
    assert (ws / "note.txt").read_text(encoding="utf-8") == _REOPEN_BODY
    assert fresh.persist(sid) is True

    fresh2 = _manager_on(store, tmp_path)
    rows2 = fresh2.list_taskspaces(sid)
    assert _by_id(rows2, first["id"]) is None
    reattached = _by_id(rows2, second["id"])
    assert reattached is not None
    assert reattached["path"] == str(ws.resolve())
    assert reattached["label"] == _SECOND_LABEL
