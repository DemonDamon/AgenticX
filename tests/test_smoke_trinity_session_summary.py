#!/usr/bin/env python3
"""Smoke tests for trinity session summary continuity.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.runtime.hooks.session_summary_hook import SessionSummaryHook
from agenticx.runtime.prompts.meta_agent import build_meta_agent_system_prompt
from agenticx.runtime.session_summary_store import summary_path


def _patch_summary_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setattr("agenticx.runtime.session_summary_store.Path.home", lambda: tmp_path)
    root = tmp_path / ".agenticx" / "workspace" / "sessions"
    root.mkdir(parents=True, exist_ok=True)
    return root


def test_session_summary_hook_writes_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    session = StudioSession()
    session.chat_history = [
        {"role": "user", "content": "Need summary persistence."},
        {"role": "assistant", "content": "I will persist a concise summary."},
    ]
    setattr(session, "_session_id", "smoke-session")
    hook = SessionSummaryHook()
    asyncio.run(hook.on_agent_end("final answer", session))
    saved = root / "smoke-session.md"
    assert saved.exists()
    assert "Session Summary" in saved.read_text(encoding="utf-8")


def test_session_summary_hook_skips_without_session_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    session = StudioSession()
    session.chat_history = [{"role": "user", "content": "no key"}]
    hook = SessionSummaryHook()
    asyncio.run(hook.on_agent_end("done", session))
    assert list(root.glob("*.md")) == []


def test_meta_prompt_includes_cross_session_summary(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    (root / "other-session.md").write_text("# Session Summary\n- stable", encoding="utf-8")
    session = StudioSession()
    setattr(session, "_session_id", "current-session")
    # Only sessions that explicitly inherited a prior topic may receive
    # automatic cross-session summary injection.
    session.agent_messages = [
        {
            "role": "system",
            "content": "[context_inherited] 以下是前一话题的上下文摘要，用于保持连续性：\nparent summary",
        }
    ]
    session.chat_history = [
        {"role": "user", "content": "hello"},
        {"role": "assistant", "content": "hi"},
    ]
    prompt = build_meta_agent_system_prompt(session)
    assert "其他会话摘要" in prompt
    assert "stable" in prompt


def test_meta_prompt_skips_cross_session_summary_for_fresh_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Brand-new chats must stay clean: no automatic previous-session summary."""
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    (root / "other-session.md").write_text(
        "# Session Summary\n下一步是委派游承峰启动 F1，要现在开工吗？",
        encoding="utf-8",
    )
    session = StudioSession()
    setattr(session, "_session_id", "fresh-session")
    # First-turn prompt build happens before the user message is appended.
    session.chat_history = []
    session.agent_messages = []
    prompt = build_meta_agent_system_prompt(session)
    assert "其他会话摘要" not in prompt
    assert "游承峰" not in prompt
    assert "F1" not in prompt


def test_meta_prompt_excludes_current_session_summary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    current = "session-a"
    (root / f"{current}.md").write_text("# Session Summary\n- current only", encoding="utf-8")
    (root / "session-b.md").write_text("# Session Summary\n- other session", encoding="utf-8")

    session = StudioSession()
    setattr(session, "_session_id", current)
    session.agent_messages = [
        {
            "role": "system",
            "content": "[context_inherited] 以下是前一话题的上下文摘要，用于保持连续性：\nparent",
        }
    ]
    session.chat_history = [
        {"role": "user", "content": "q"},
        {"role": "assistant", "content": "a"},
    ]
    prompt = build_meta_agent_system_prompt(session)
    assert "current only" not in prompt
    assert "other session" in prompt


def test_meta_prompt_skips_summary_on_retry_pending_user(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    (root / "other-session.md").write_text("# Session Summary\n- stale wrong answer", encoding="utf-8")
    session = StudioSession()
    setattr(session, "_session_id", "retry-session")
    session.chat_history = [{"role": "user", "content": "retry me"}]
    prompt = build_meta_agent_system_prompt(session)
    assert "stale wrong answer" not in prompt
    assert "其他会话摘要" not in prompt


def test_session_summary_disabled_does_not_write(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "false")
    root = _patch_summary_home(monkeypatch, tmp_path)
    session = StudioSession()
    setattr(session, "_session_id", "noop")
    session.chat_history = [{"role": "user", "content": "no-op"}]
    hook = SessionSummaryHook()
    asyncio.run(hook.on_agent_end("done", session))
    assert not list(root.glob("*.md"))

@pytest.mark.parametrize("has_valid_summary", [False, True])
def test_meta_prompt_ignores_invalid_utf8_summary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, has_valid_summary: bool
) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    if has_valid_summary:
        (root / "other-session.md").write_text("# Session Summary\n- valid prior turn", encoding="utf-8")
    # A truncated UTF-8 character (as may remain after an interrupted file write).
    corrupt = root / "corrupt-session.md"
    content = b"# Session Summary\n- corrupt-summary-sentinel \xe4\xb8"
    corrupt.write_bytes(content)
    session = StudioSession()
    setattr(session, "_session_id", "current-session")
    session.agent_messages = [{"role": "system", "content": "[context_inherited] parent summary"}]
    session.chat_history = [{"role": "user", "content": "hello"}, {"role": "assistant", "content": "hi"}]

    prompt = build_meta_agent_system_prompt(session)
    assert ("其他会话摘要" in prompt) is has_valid_summary
    assert ("valid prior turn" in prompt) is has_valid_summary
    assert "corrupt-summary-sentinel" not in prompt
    assert corrupt.read_bytes() == content


def test_meta_prompt_ignores_summary_corrupted_after_listing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agenticx.runtime import session_summary_store

    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    path = root / "other-session.md"
    path.write_text("# Session Summary\n- previous content", encoding="utf-8")
    actual_list = session_summary_store.list_cross_session_summaries

    def list_then_corrupt(**kwargs):
        candidates = actual_list(**kwargs)
        assert candidates == [path]
        path.write_bytes(b"# Session Summary\n\xe4\xb8")
        return candidates

    monkeypatch.setattr(session_summary_store, "list_cross_session_summaries", list_then_corrupt)
    session = StudioSession()
    setattr(session, "_session_id", "current-session")
    session.agent_messages = [{"role": "system", "content": "[context_inherited] parent summary"}]
    session.chat_history = [{"role": "user", "content": "hello"}, {"role": "assistant", "content": "hi"}]

    prompt = build_meta_agent_system_prompt(session)
    assert "其他会话摘要" not in prompt
    assert "previous content" not in prompt
    assert path.read_bytes().endswith(b"\xe4\xb8")


def test_meta_prompt_falls_back_when_newest_summary_corrupted_after_listing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agenticx.runtime import session_summary_store

    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    older = root / "older-session.md"
    newer = root / "newer-session.md"
    older.write_text("# Session Summary\n- older valid turn", encoding="utf-8")
    newer.write_text("# Session Summary\n- newer valid turn", encoding="utf-8")
    now = time.time()
    os.utime(older, (now - 100, now - 100))
    os.utime(newer, (now, now))
    actual_list = session_summary_store.list_cross_session_summaries

    def list_then_corrupt_newest(**kwargs):
        candidates = actual_list(**kwargs)
        assert candidates == [newer, older]
        newer.write_bytes(b"# Session Summary\n\xe4\xb8")
        return candidates

    monkeypatch.setattr(session_summary_store, "list_cross_session_summaries", list_then_corrupt_newest)
    session = StudioSession()
    setattr(session, "_session_id", "current-session")
    session.agent_messages = [{"role": "system", "content": "[context_inherited] parent summary"}]
    session.chat_history = [{"role": "user", "content": "hello"}, {"role": "assistant", "content": "hi"}]

    prompt = build_meta_agent_system_prompt(session)
    assert "其他会话摘要" in prompt
    assert "older valid turn" in prompt
    assert "newer valid turn" not in prompt


def test_list_cross_session_summaries_survives_deletion_after_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agenticx.runtime.session_summary_store import list_cross_session_summaries

    root = _patch_summary_home(monkeypatch, tmp_path)
    (root / "a-session.md").write_text("# Session Summary\n- a", encoding="utf-8")
    (root / "b-session.md").write_text("# Session Summary\n- b", encoding="utf-8")
    real_read_text = Path.read_text

    def read_then_delete(self, *args, **kwargs):
        text = real_read_text(self, *args, **kwargs)
        if self.parent == root:
            self.unlink(missing_ok=True)
        return text

    monkeypatch.setattr(Path, "read_text", read_then_delete)
    candidates = list_cross_session_summaries()
    assert {path.name for path in candidates} == {"a-session.md", "b-session.md"}


def test_session_summary_hook_preserves_existing_file_when_replace_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGX_SESSION_SUMMARY", "true")
    root = _patch_summary_home(monkeypatch, tmp_path)
    saved = root / "smoke-session.md"
    saved.write_text("# Session Summary\n- previous intact", encoding="utf-8")
    session = StudioSession()
    session.chat_history = [
        {"role": "user", "content": "Need summary persistence."},
        {"role": "assistant", "content": "I will persist a concise summary."},
    ]
    setattr(session, "_session_id", "smoke-session")

    def failing_replace(src, dst):
        raise OSError("simulated replace failure")

    monkeypatch.setattr("os.replace", failing_replace)
    hook = SessionSummaryHook()
    with pytest.raises(OSError):
        asyncio.run(hook.on_agent_end("final answer", session))
    assert saved.read_text(encoding="utf-8") == "# Session Summary\n- previous intact"
    assert not list(root.glob("*.agx.tmp"))
