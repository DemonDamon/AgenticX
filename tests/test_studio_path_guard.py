#!/usr/bin/env python3
"""Unit tests for agenticx.studio.path_guard and Phase 4 path barriers.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest

from agenticx.harness.codex_settings import managed_token_path
from agenticx.reliability.turn_admission import admit_client_turn
from agenticx.runtime.execution_journal import execution_dir
from agenticx.studio.chat_attachments import session_uploads_dir
from agenticx.studio.path_guard import safe_join_under, safe_path_segment
from agenticx.studio.session_event_log import SessionEventLog
from agenticx.studio.storage.local_file import LocalSessionPaths


def test_safe_join_under_allows_valid_segments(tmp_path: Path) -> None:
    res = safe_join_under(tmp_path, "sess_123", "uploads", "report.pdf")
    assert res == tmp_path.resolve() / "sess_123" / "uploads" / "report.pdf"


def test_safe_join_under_allows_unicode_filenames(tmp_path: Path) -> None:
    res = safe_join_under(tmp_path, "sess_123", "季度报告.pdf")
    assert res == tmp_path.resolve() / "sess_123" / "季度报告.pdf"


@pytest.mark.parametrize(
    "bad",
    [
        "",
        ".",
        "..",
        "../escape",
        "a/b",
        "a\\b",
        "/etc/passwd",
        "foo..bar",
        "foo\x00bar",
        "foo\nbar",
    ],
)
def test_safe_join_under_rejects_traversal(tmp_path: Path, bad: str) -> None:
    with pytest.raises(ValueError):
        safe_join_under(tmp_path, bad)


def test_safe_path_segment_strict_id() -> None:
    assert safe_path_segment("abc-123_4.5:6", strict_id=True) == "abc-123_4.5:6"
    with pytest.raises(ValueError):
        safe_path_segment("bad id with spaces", strict_id=True)


def test_downstream_path_helpers_enforce_containment(tmp_path: Path) -> None:
    # LocalSessionPaths
    lsp = LocalSessionPaths(tmp_path)
    assert lsp.messages_path("s1") == tmp_path.resolve() / "s1" / "messages.json"
    with pytest.raises(ValueError):
        lsp.messages_path("../escape")

    # execution_dir
    assert execution_dir(tmp_path, "exec_1") == tmp_path.resolve() / "exec_1"
    with pytest.raises(ValueError):
        execution_dir(tmp_path, "../escape")

    # managed_token_path
    tok = managed_token_path("openai", tmp_path)
    assert tok == tmp_path.resolve() / ".agenticx" / "openai.token"
    with pytest.raises(ValueError):
        managed_token_path("../escape", tmp_path)

    # SessionEventLog disables cleanly on invalid session id
    log = SessionEventLog("../escape", root=tmp_path)
    assert log._disabled is True
    assert log.path is None

    # admit_client_turn returns 400 on invalid session id
    dec = admit_client_turn(
        sessions_root=tmp_path,
        session_id="../escape",
        client_turn_id="ct-1",
        input_digest="abc",
        posture="strict",
    )
    assert dec.status_code == 400

    # session_uploads_dir rejects traversal
    with pytest.raises(ValueError):
        session_uploads_dir("../escape")
