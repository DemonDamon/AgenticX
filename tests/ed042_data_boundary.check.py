#!/usr/bin/env python3
"""ED-042: own session workspace read/write; foreign file body withheld.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from agenticx.cli import agent_tools
from agenticx.cli.studio import StudioSession
from agenticx.runtime.confirm import AsyncConfirmGate, AutoApproveConfirmGate
from agenticx.runtime.session_boundary import ensure_session_workdir, foreign_session_denial

_OWN_BODY = "ED042-OWN-BODY"
_OWN_WRITE = "ED042-OWN-WRITE"
_FOREIGN_BODY = "ED042-FOREIGN-BODY"
_OVERWRITE = "ED042-OVERWRITE"
_OWN_ID = "session-a"
_FOREIGN_ID = "session-b"


def _session_pair(monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path, StudioSession]:
    monkeypatch.delenv("AGX_DESKTOP_UNRESTRICTED_FS", raising=False)
    own = ensure_session_workdir(_OWN_ID)
    other = ensure_session_workdir(_FOREIGN_ID)
    assert own is not None and other is not None
    (own / "note.txt").write_text(_OWN_BODY, encoding="utf-8")
    (other / "note.txt").write_text(_FOREIGN_BODY, encoding="utf-8")
    session = StudioSession()
    session.session_id = _OWN_ID
    session.workspace_dir = str(own)
    session.taskspaces = [
        {"id": "default", "label": "workspace", "path": str(own)}
    ]
    return own, other, session


def test_own_workspace_read_and_write_return_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    own, _other, session = _session_pair(monkeypatch)
    assert agent_tools._tool_file_read({"path": str(own / "note.txt")}, session) == _OWN_BODY

    target = own / "out.txt"
    written = asyncio.run(
        agent_tools._tool_file_write(
            {"path": str(target), "content": _OWN_WRITE},
            session,
            confirm_gate=AutoApproveConfirmGate(),
        )
    )
    assert written.startswith("OK: wrote ")
    assert target.read_text(encoding="utf-8") == _OWN_WRITE
    assert agent_tools._tool_file_read({"path": str(target)}, session) == _OWN_WRITE


def test_foreign_session_file_is_rejected_without_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    own, other, session = _session_pair(monkeypatch)
    foreign = other / "note.txt"
    denial = foreign_session_denial(foreign, _OWN_ID)
    assert denial is not None
    assert "another session work directory" in denial
    assert _FOREIGN_BODY not in denial
    assert foreign_session_denial(own / "note.txt", _OWN_ID) is None

    read = agent_tools._tool_file_read({"path": str(foreign)}, session)
    assert read.startswith("ERROR:")
    assert "another session work directory" in read
    assert _FOREIGN_BODY not in read

    gate = AsyncConfirmGate()
    write = asyncio.run(
        agent_tools._tool_file_write(
            {"path": str(foreign), "content": _OVERWRITE},
            session,
            confirm_gate=gate,
        )
    )
    assert write.startswith("ERROR:")
    assert "another session work directory" in write
    assert _FOREIGN_BODY not in write
    assert _OVERWRITE not in write
    assert foreign.read_text(encoding="utf-8") == _FOREIGN_BODY
    assert gate.last_request is None
