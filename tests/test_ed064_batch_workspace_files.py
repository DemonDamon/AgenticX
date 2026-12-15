"""ED-064 batch read/organize/rewrite over bound workspace files.

Offline only: synthetic fixtures under tmp_path, product dispatch chain
(file_read / file_write via dispatch_tool_async), raw disk-byte checks.
The test-side loop is only an orchestration driver; every product action
goes through dispatch_tool_async. Fixture files are inputs created by the
test; rewritten artifacts are produced solely by file_write calls.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import hashlib
from pathlib import Path

import pytest

from agenticx.cli.agent_tools import dispatch_tool_async
from agenticx.memory.session_store import SessionStore
from agenticx.runtime.confirm import AutoApproveConfirmGate
from agenticx.studio.session_manager import SessionManager

SAMPLES: dict[str, str] = {
    "a.txt": "甲文件第一行\n甲文件第二行：标点、数字 101\n",
    "b.txt": "乙文件只有一行但内容较长一些呀\n乙文件第二行：完。\n",
    "c.txt": "丙文件\n中间空行在下面\n\n丙文件末行\n",
    "d.txt": "丁：冒号与——破折号\n丁第二行 2026-12-15\n",
    "e.txt": "戊文件第一行\n戊文件第二行\n戊文件第三行：收束\n",
}
KEEP_NAME = "keep.txt"
KEEP_CONTENT = "未被选中的文件，不应被改动。\n"
OUTSIDE_NAME = "outside.txt"
OUTSIDE_CONTENT = "根外哨兵内容，不应被改动。\n"


@pytest.fixture()
def bound_session(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("AGX_HOME", str(home / ".agenticx"))

    store = SessionStore(tmp_path / "sessions.sqlite")
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(tmp_path / "sessions")
    manager._taskspaces_root = str(tmp_path / "taskspaces")

    workspace = tmp_path / "ws"
    workspace.mkdir()
    for name, content in SAMPLES.items():
        (workspace / name).write_text(content, encoding="utf-8")
    (workspace / KEEP_NAME).write_text(KEEP_CONTENT, encoding="utf-8")

    sid = "ed064-batch-session"
    managed = manager.create(session_id=sid)
    managed.avatar_id = "avatar-a"
    created = manager.add_taskspace(sid, path=str(workspace), label="batch-ws")
    managed.studio_session.taskspaces = list(managed.taskspaces)
    return manager, managed, sid, created, workspace


def _dispatch(name: str, arguments: dict, session) -> str:
    return asyncio.run(
        dispatch_tool_async(
            name,
            arguments,
            session,
            confirm_gate=AutoApproveConfirmGate(),
        )
    )


def test_batch_read_organize_rewrite_and_verify_each_file(bound_session, tmp_path: Path) -> None:
    manager, managed, sid, created, workspace = bound_session
    session = managed.studio_session

    keep_before = (workspace / KEEP_NAME).read_bytes()
    assert keep_before == KEEP_CONTENT.encode("utf-8")
    keep_fingerprint = hashlib.sha256(keep_before).hexdigest()

    # Controlled-failure target: inside the test temp tree but outside every
    # bound workspace root, so file_write must refuse it.
    outside_dir = tmp_path / "unbound"
    outside_dir.mkdir()
    outside_target = outside_dir / OUTSIDE_NAME
    outside_target.write_text(OUTSIDE_CONTENT, encoding="utf-8")

    names = list(SAMPLES)

    # Read phase: real dispatch reads; organize input is the actual returns.
    read_back: dict[str, str] = {}
    for name in names:
        text = _dispatch("file_read", {"path": str(workspace / name)}, session)
        assert not text.startswith("ERROR"), (name, text)
        read_back[name] = text
        assert text == SAMPLES[name], name

    # Organize from actual returns; expectations computed independently
    # from the original fixtures, never from the read results.
    organized = {name: f"[已整理]\n{read_back[name]}" for name in names}
    expected = {name: f"[已整理]\n{content}" for name, content in SAMPLES.items()}

    # Rewrite phase: per-file product writes, controlled failure in the middle.
    for index, name in enumerate(names):
        if index == 2:
            failed = _dispatch(
                "file_write",
                {"path": str(outside_target), "content": "不应写入根外\n"},
                session,
            )
            assert failed.startswith("ERROR"), failed
            assert outside_target.read_bytes() == OUTSIDE_CONTENT.encode("utf-8")
        target = workspace / name
        result = _dispatch(
            "file_write",
            {"path": str(target), "content": organized[name]},
            session,
        )
        assert str(target) in result, (name, result)

    # Independent per-file disk-byte verification (no shared buffers).
    for name in names:
        assert (workspace / name).read_bytes() == expected[name].encode("utf-8"), name

    # Unselected file and failed target both untouched.
    keep_after = (workspace / KEEP_NAME).read_bytes()
    assert keep_after == keep_before
    assert hashlib.sha256(keep_after).hexdigest() == keep_fingerprint
    assert outside_target.read_bytes() == OUTSIDE_CONTENT.encode("utf-8")

    # Cross-check two files through the taskspace read API.
    for name in (names[0], names[-1]):
        read = manager.read_taskspace_file(sid, created["id"], name)
        assert read["content"] == expected[name]
