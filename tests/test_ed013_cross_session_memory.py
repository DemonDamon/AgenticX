#!/usr/bin/env python3
"""ED-013: cross-session memory management, scope and recall (offline, synthetic).

Four concepts are evidenced separately and never substituted for one
another: long-term memory *management* (file-level writes/edits,
asserted on file bytes/lines), *scope* division (subject context and
recall-row filtering), *cross-session recall* (workspace chunks hit
from a new session of the same subject), and turn-archive *session
scope* (same-session only in production injection). Single-session
compaction (ED-012's ``[session_memory]`` prefix) writes no memory
store and is not asserted here. All fixtures are fictional literals
in TemporaryDirectory roots; nothing reads real user memory.
"""

from __future__ import annotations

import sqlite3
import tempfile
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List
from unittest.mock import AsyncMock, patch

import pytest

from agenticx.avatar.registry import AvatarRegistry
from agenticx.cli.agent_tools import _tool_memory_append, _tool_memory_search
from agenticx.memory.graph.config import MemoryGraphConfig
from agenticx.memory.recall import _filter_workspace_rows_for_subject, search_memory_for_chat
from agenticx.memory.workspace_memory import WorkspaceMemoryStore
from agenticx.runtime.prompts.meta_agent import _build_memory_recall_context
from agenticx.workspace.loader import (
    append_daily_memory,
    append_long_term_memory,
    append_user_global_preference,
    load_subject_workspace_context,
    update_memory_entry,
)

_TODAY = date.today().isoformat()


def _resolved(path: Path) -> str:
    return str(path.resolve(strict=False))


def test_append_sanitizes_sections_and_rejects_noise() -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-append-") as td:
        ws = Path(td) / "subject"
        ws.mkdir(parents=True)

        # (a) Missing MEMORY.md: template created, note sanitised to one line.
        append_long_term_memory(ws, "  zxalpha7   note\nsecond line ")
        lines = (ws / "MEMORY.md").read_text(encoding="utf-8").splitlines()
        assert lines[0] == "# MEMORY.md - Long-Term Anchors"
        assert "## User Anchors" in lines
        assert "## Agent Notes" in lines
        assert [ln for ln in lines if ln == "- zxalpha7 note second line"] == [
            "- zxalpha7 note second line"
        ]

        # (b) Section inserts land at the end of their own section, in order.
        (ws / "MEMORY.md").write_text(
            "# MEMORY.md - Long-Term Anchors\n"
            "\n"
            "## Notes\n"
            "- existing note one\n"
            "\n"
            "## Plans\n"
            "- plan note one\n",
            encoding="utf-8",
        )
        append_long_term_memory(ws, "zxnote2 first", section="Notes")
        append_long_term_memory(ws, "zxnote3 second", section="Notes")
        append_long_term_memory(ws, "zxplan4 only", section="Plans")
        bullets = [
            ln
            for ln in (ws / "MEMORY.md").read_text(encoding="utf-8").splitlines()
            if ln.startswith("- ")
        ]
        assert bullets == [
            "- existing note one",
            "- zxnote2 first",
            "- zxnote3 second",
            "- plan note one",
            "- zxplan4 only",
        ]

        # (c) Sanitiser rejects leave the file byte-identical.
        before = (ws / "MEMORY.md").read_bytes()
        for rejected in ("", "   ", "x" * 401, "bad <think> zxnoise9"):
            append_long_term_memory(ws, rejected)
            assert (ws / "MEMORY.md").read_bytes() == before

        # (d) Daily memory never creates its file, unlike long-term memory.
        daily_ws = Path(td) / "daily-subject"
        daily_ws.mkdir(parents=True)
        append_daily_memory(daily_ws, "zxday9 daily note")
        assert not (daily_ws / "memory" / f"{_TODAY}.md").exists()
        (daily_ws / "memory").mkdir(parents=True)
        (daily_ws / "memory" / f"{_TODAY}.md").write_text(
            f"# Daily Memory\n\n- Date: {_TODAY}\n- Notes:\n  - (add important session outcomes here)\n",
            encoding="utf-8",
        )
        append_daily_memory(daily_ws, "zxday9 daily note")
        daily_lines = (daily_ws / "memory" / f"{_TODAY}.md").read_text(
            encoding="utf-8"
        ).splitlines()
        assert daily_lines[-1] == "  - zxday9 daily note"


def test_user_global_preference_inserts_under_preferences(monkeypatch: pytest.MonkeyPatch) -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-global-") as td:
        global_ws = Path(td) / "global"
        global_ws.mkdir(parents=True)
        (global_ws / "USER.md").write_text(
            "# USER.md - About Your User\n"
            "\n"
            "- Name: Synthetic User\n"
            "- Preferences:\n"
            "  - first pref alpha\n"
            "  - second pref beta\n"
            "- Timezone: Asia/Shanghai\n",
            encoding="utf-8",
        )
        monkeypatch.setattr(
            "agenticx.workspace.loader.resolve_workspace_dir", lambda: global_ws
        )

        append_user_global_preference("zxglob3 prefers compact replies")
        assert (global_ws / "USER.md").read_text(encoding="utf-8").splitlines() == [
            "# USER.md - About Your User",
            "",
            "- Name: Synthetic User",
            "- Preferences:",
            "  - first pref alpha",
            "  - second pref beta",
            "  - zxglob3 prefers compact replies",
            "- Timezone: Asia/Shanghai",
        ]

        before = (global_ws / "USER.md").read_bytes()
        append_user_global_preference("   ")
        assert (global_ws / "USER.md").read_bytes() == before


def _write_subject_files(ws: Path, tag: str, *, with_soul: bool = True) -> None:
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "USER.md").write_text(f"# USER {tag}\n", encoding="utf-8")
    (ws / "IDENTITY.md").write_text(f"# IDENTITY {tag}\n", encoding="utf-8")
    if with_soul:
        (ws / "SOUL.md").write_text(f"# SOUL {tag}\n", encoding="utf-8")
    (ws / "MEMORY.md").write_text(f"# MEMORY {tag}\n", encoding="utf-8")
    (ws / "memory").mkdir(parents=True, exist_ok=True)
    (ws / "memory" / f"{_TODAY}.md").write_text(f"# DAILY {tag}\n", encoding="utf-8")


def test_subject_context_loads_scoped_files(monkeypatch: pytest.MonkeyPatch) -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-context-") as td:
        root = Path(td)
        global_ws = root / "global"
        avatars_root = root / "avatars"
        agx_home = root / "agenticx-home"
        monkeypatch.setattr("agenticx.avatar.registry.AVATARS_ROOT", avatars_root)
        monkeypatch.setattr(
            "agenticx.workspace.loader.resolve_workspace_dir", lambda: global_ws
        )
        monkeypatch.setattr("agenticx.workspace.loader.DEFAULT_AGENTICX_HOME", agx_home)

        reg = AvatarRegistry(root=avatars_root)
        avatar_a = reg.create_avatar("Avatar A", role="dev")
        avatar_b = reg.create_avatar("Avatar B", role="ops")
        ws_a = Path(avatar_a.workspace_dir)
        ws_b = Path(avatar_b.workspace_dir)
        group_ws = agx_home / "groups" / "ed013grp" / "workspace"

        _write_subject_files(global_ws, "GLOBAL")
        _write_subject_files(ws_a, "A")
        _write_subject_files(ws_b, "B", with_soul=False)
        _write_subject_files(group_ws, "GROUP")

        # load_subject_workspace_context returns the global root as
        # resolved by resolve_workspace_dir (here the monkeypatched
        # unresolved temp path), while avatar/group subject roots
        # come back resolved. Expectations mirror those fixture paths.
        global_dir = str(global_ws)
        assert load_subject_workspace_context() == {
            "global_user": "# USER GLOBAL",
            "identity": "# IDENTITY GLOBAL",
            "soul": "# SOUL GLOBAL",
            "memory": "# MEMORY GLOBAL",
            "daily_memory": "# DAILY GLOBAL",
            "workspace_dir": global_dir,
            "global_workspace_dir": global_dir,
            "subject_label": "元智能体",
            "is_meta_subject": True,
        }
        assert load_subject_workspace_context(avatar_a.id) == {
            "global_user": "# USER GLOBAL",
            "identity": "# IDENTITY A",
            "soul": "# SOUL A",
            "memory": "# MEMORY A",
            "daily_memory": "# DAILY A",
            "workspace_dir": _resolved(ws_a),
            "global_workspace_dir": global_dir,
            "subject_label": "数字分身",
            "is_meta_subject": False,
        }
        assert load_subject_workspace_context(avatar_b.id) == {
            "global_user": "# USER GLOBAL",
            "identity": "# IDENTITY B",
            "soul": "",
            "memory": "# MEMORY B",
            "daily_memory": "# DAILY B",
            "workspace_dir": _resolved(ws_b),
            "global_workspace_dir": global_dir,
            "subject_label": "数字分身",
            "is_meta_subject": False,
        }
        assert load_subject_workspace_context("group:ed013grp") == {
            "global_user": "# USER GLOBAL",
            "identity": "# IDENTITY GROUP",
            "soul": "# SOUL GROUP",
            "memory": "# MEMORY GROUP",
            "daily_memory": "# DAILY GROUP",
            "workspace_dir": _resolved(group_ws),
            "global_workspace_dir": global_dir,
            "subject_label": "群聊",
            "is_meta_subject": False,
        }


def test_recall_filter_keeps_only_scoped_rows() -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-filter-") as td:
        root = Path(td)
        global_ws, subject_ws, other_ws = root / "g", root / "s", root / "o"
        for ws in (global_ws, subject_ws, other_ws):
            ws.mkdir(parents=True)
        rows: List[Dict[str, Any]] = [
            {"id": "r-global-user", "path": str(global_ws / "USER.md"), "text": "gu"},
            {"id": "r-subject-user", "path": str(subject_ws / "USER.md"), "text": "su"},
            {"id": "r-subject-memory", "path": str(subject_ws / "MEMORY.md"), "text": "sm"},
            {"id": "r-global-memory", "path": str(global_ws / "MEMORY.md"), "text": "gm"},
            {"id": "r-other-memory", "path": str(other_ws / "MEMORY.md"), "text": "om"},
            {"id": "r-outside-memory", "path": str(root / "outside" / "MEMORY.md"), "text": "xm"},
            {"id": "r-empty-path", "path": "", "text": "em"},
        ]
        kept = _filter_workspace_rows_for_subject(
            rows, global_workspace=global_ws, subject_workspace=subject_ws
        )
        # Current semantics pinned, intent undecided (plan D3): only the
        # global USER.md baseline survives among USER.md rows.
        assert [row["id"] for row in kept] == [
            "r-global-user",
            "r-subject-memory",
            "r-global-memory",
        ]


@pytest.mark.asyncio
async def test_new_session_recalls_written_note_other_subject_misses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-cross-") as td:
        root = Path(td)
        global_ws = root / "global"
        global_ws.mkdir(parents=True)
        (global_ws / "USER.md").write_text("# USER GLOBAL\n", encoding="utf-8")
        avatars_root = root / "avatars"
        monkeypatch.setattr("agenticx.avatar.registry.AVATARS_ROOT", avatars_root)
        monkeypatch.setattr(
            "agenticx.workspace.loader.resolve_workspace_dir", lambda: global_ws
        )
        reg = AvatarRegistry(root=avatars_root)
        avatar_a = reg.create_avatar("Avatar A", role="dev")
        avatar_b = reg.create_avatar("Avatar B", role="ops")
        ws_a_memory = Path(avatar_a.workspace_dir) / "MEMORY.md"

        cfg = MemoryGraphConfig(enabled=False, search_in_chat=True)
        with patch(
            "agenticx.memory.graph.config.load_memory_graph_config", return_value=cfg
        ):
            gate = AsyncMock(return_value=True)
            sess_write = SimpleNamespace(
                bound_avatar_id=avatar_a.id, session_id="sess-1", chat_history=[]
            )
            written = await _tool_memory_append(
                {
                    "target": "long_term",
                    "content": "zxqbeta7 prefers synthetic tea",
                    "scope": "subject",
                },
                confirm_gate=gate,
                emit_event=None,
                session=sess_write,
            )
            assert written == "OK: appended to long_term (scope=subject)"

            # New session, same subject: the file chunk is recalled.
            # mode="fts" is used deliberately: hybrid mode merges
            # semantic top-n filler rows regardless of relevance, so
            # exact line-count equality is only defined under fts.
            # The score field is an internal ranking value and is
            # deliberately excluded from equality; line count, path
            # and text are asserted exactly.
            sess_a2 = SimpleNamespace(
                bound_avatar_id=avatar_a.id, session_id="sess-2", chat_history=[]
            )
            found = await _tool_memory_search(
                {"query": "zxqbeta7", "mode": "fts"}, session=sess_a2
            )
            found_lines = found.splitlines()
            assert len(found_lines) == 1
            assert f"path={_resolved(ws_a_memory)}:" in found_lines[0]
            assert "zxqbeta7 prefers synthetic tea" in found_lines[0]

            # Other subject: exact fixed no-match literal.
            sess_b = SimpleNamespace(
                bound_avatar_id=avatar_b.id, session_id="sess-3", chat_history=[]
            )
            assert (
                await _tool_memory_search(
                    {"query": "zxqbeta7", "mode": "fts"}, session=sess_b
                )
                == "No memory matches."
            )

            direct = await search_memory_for_chat(
                "zxqbeta7",
                mode="fts",
                limit=5,
                avatar_id=avatar_a.id,
                session_id="sess-2",
                include_graph=False,
                include_turns=False,
            )
            assert len(direct.matches) == 1
            assert direct.matches[0]["source"] == "workspace"
            assert "zxqbeta7 prefers synthetic tea" in direct.matches[0]["text"]


def test_turn_scope_same_session_only_and_unscoped_all(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGX_TURN_ARCHIVE_ENABLED", "1")
    with tempfile.TemporaryDirectory(prefix="ed013-turns-") as td:
        db_path = Path(td) / "main.sqlite"
        store = WorkspaceMemoryStore(db_path)
        text = "[user] zxqgamma9 explain synthetic archive\n[assistant] archived answer about zxqgamma9"

        assert store.archive_turn_sync(session_id="sess-1", text=text, turn_index=0) is True
        assert store.archive_turn_sync(session_id="sess-1", text=text, turn_index=1) is False

        def pairs(rows: List[Dict[str, Any]]) -> List[Any]:
            return [(row["session_id"], row["text"]) for row in rows]

        # Forward/backward control BEFORE sess-2 writes the same text:
        # identical query through the real injection path must hit for
        # sess-1 and return "" for sess-2, excluding a disabled-feature
        # or swallowed-exception false pass.
        cfg = MemoryGraphConfig(enabled=False, search_in_chat=True)
        factory = lambda: WorkspaceMemoryStore(db_path)  # noqa: E731
        with (
            patch("agenticx.memory.recall.WorkspaceMemoryStore", factory),
            patch(
                "agenticx.memory.graph.config.load_memory_graph_config",
                return_value=cfg,
            ),
        ):

            def session_obj(sid: str) -> SimpleNamespace:
                return SimpleNamespace(
                    session_id=sid,
                    bound_avatar_id="",
                    chat_history=[
                        {"role": "user", "content": "tell me about zxqgamma9"}
                    ],
                    _recall_boost_pending=False,
                )

            block_sess1 = _build_memory_recall_context(session_obj("sess-1"))
            assert "## 相关历史记忆（自动召回）" in block_sess1
            assert "[历史对话]" in block_sess1
            assert "zxqgamma9" in block_sess1
            assert _build_memory_recall_context(session_obj("sess-2")) == ""

            assert pairs(store.search_turns_sync("zxqgamma9", limit=5, session_id="sess-1")) == [
                ("sess-1", text)
            ]
            assert store.search_turns_sync("zxqgamma9", limit=5, session_id="sess-2") == []
            assert pairs(store.search_turns_sync("zxqgamma9", limit=5)) == [("sess-1", text)]

            # Same text archived under the new session is a distinct row.
            assert store.archive_turn_sync(session_id="sess-2", text=text, turn_index=0) is True
            assert pairs(store.search_turns_sync("zxqgamma9", limit=5, session_id="sess-2")) == [
                ("sess-2", text)
            ]
            assert pairs(store.search_turns_sync("zxqgamma9", limit=5, session_id="sess-1")) == [
                ("sess-1", text)
            ]
            block_sess2 = _build_memory_recall_context(session_obj("sess-2"))
            assert "[历史对话]" in block_sess2
            assert "zxqgamma9" in block_sess2

            # Unscoped final state: exactly both rows, compared as a
            # (session, text) set without assuming tie order.
            assert sorted(pairs(store.search_turns_sync("zxqgamma9", limit=5))) == sorted(
                [("sess-1", text), ("sess-2", text)]
            )


def test_management_edit_reindexes_new_token() -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-reindex-") as td:
        root = Path(td)
        ws = root / "subject"
        ws.mkdir(parents=True)
        (ws / "MEMORY.md").write_text(
            "# MEMORY.md - Long-Term Anchors\n"
            "\n"
            "## Notes\n"
            "- zxqold5 original synthetic line\n"
            "- other line stays\n",
            encoding="utf-8",
        )
        store = WorkspaceMemoryStore(root / "main.sqlite")
        store.index_workspace_sync(ws)
        before_rows = store.search_sync("zxqold5", mode="fts", limit=5)
        assert [row["text"] for row in before_rows] == [
            "## Notes\n- zxqold5 original synthetic line\n- other line stays"
        ]

        update_memory_entry(ws, "Notes", 0, "zxqnew8 replacement synthetic line")
        assert (ws / "MEMORY.md").read_text(encoding="utf-8").splitlines() == [
            "# MEMORY.md - Long-Term Anchors",
            "",
            "## Notes",
            "- zxqnew8 replacement synthetic line",
            "- other line stays",
        ]

        # Explicit reindex only: this test does not claim any
        # automatic refresh after a management edit.
        store.index_workspace_sync(ws)
        assert store.search_sync("zxqold5", mode="fts", limit=5) == []
        after_rows = store.search_sync("zxqnew8", mode="fts", limit=5)
        assert [row["text"] for row in after_rows] == [
            "## Notes\n- zxqnew8 replacement synthetic line\n- other line stays"
        ]


def test_rebuild_index_clears_polluted_fts_residue() -> None:
    """Stock cleanup: a polluted FTS5 index rebuilds to current terms only.

    The pre-fix residue is reproduced by direct FTS manipulation: an
    extra ``chunks_fts`` document under the live chunk's rowid carries
    a term no current chunk text contains -- the state left behind
    when the old code deleted chunk rows without the FTS5 'delete'
    command and new rows reused their rowids. Score values are
    internal ranking quantities and are excluded from equality; row
    texts are asserted exactly.
    """
    with tempfile.TemporaryDirectory(prefix="ed013-rebuild-") as td:
        root = Path(td)
        ws = root / "subject"
        ws.mkdir(parents=True)
        memory_path = ws / "MEMORY.md"
        memory_path.write_text(
            "zxqcurrent11 synthetic line\nother synthetic line stays\n",
            encoding="utf-8",
        )
        current_text = "zxqcurrent11 synthetic line\nother synthetic line stays"
        store = WorkspaceMemoryStore(root / "main.sqlite")
        store.index_workspace_sync(ws)
        assert [
            row["text"] for row in store.search_sync("zxqcurrent11", mode="fts", limit=5)
        ] == [current_text]

        with sqlite3.connect(store.db_path) as conn:
            rowid = conn.execute(
                "SELECT rowid FROM chunks WHERE path = ?", (_resolved(memory_path),)
            ).fetchone()[0]
            conn.execute(
                "INSERT INTO chunks_fts(rowid, text, path, source) "
                "VALUES (?, ?, ?, ?)",
                (rowid, "zxqstale9 removed synthetic line", _resolved(memory_path), "MEMORY.md"),
            )
            conn.commit()

        # Precondition: the stale term matches the live row even though
        # no current chunk text contains it (polluted index).
        polluted = store.search_sync("zxqstale9", mode="fts", limit=5)
        assert [row["text"] for row in polluted] == [current_text]
        assert "zxqstale9" not in polluted[0]["text"]

        result = store.rebuild_index_sync()
        assert result == {
            "indexed_chunks": 1,
            "reindexed_files": 1,
            "purged_files": 0,
            "total_files": 1,
        }

        assert store.search_sync("zxqstale9", mode="fts", limit=5) == []
        assert [
            row["text"] for row in store.search_sync("zxqcurrent11", mode="fts", limit=5)
        ] == [current_text]


# --- Startup auto-rebuild of polluted stock indexes (batch-3B decision) ---
# Pinned contract literals: the one-time marker lives in the same SQLite
# store, in table ``store_meta`` under this key. A stock database from
# before the marker existed has no such row -- that absence is the
# "uncleaned" signal the startup hook acts on.
_STOCK_MARKER_KEY = "fts5_stock_rebuild_v1"


def _stock_marker(db_path: Path) -> str | None:
    try:
        with sqlite3.connect(db_path) as conn:
            row = conn.execute(
                "SELECT value FROM store_meta WHERE key = ?", (_STOCK_MARKER_KEY,)
            ).fetchone()
    except sqlite3.OperationalError:
        return None
    return str(row[0]) if row is not None else None


def _clear_stock_marker(db_path: Path) -> None:
    """Simulate a pre-marker stock DB: the marker row is absent."""
    try:
        with sqlite3.connect(db_path) as conn:
            conn.execute(
                "DELETE FROM store_meta WHERE key = ?", (_STOCK_MARKER_KEY,)
            )
            conn.commit()
    except sqlite3.OperationalError:
        pass  # Table may not exist yet on a genuinely pre-marker DB.


def _polluted_stock_fixture(root: Path) -> tuple[Path, str]:
    """Indexed DB polluted with a stale FTS term, marker row absent.

    Returns ``(db_path, current_text)`` with the precondition verified:
    the stale term ``zxqstale31`` matches the live chunk even though no
    current chunk text contains it.
    """
    ws = root / "subject"
    ws.mkdir(parents=True)
    memory_path = ws / "MEMORY.md"
    memory_path.write_text(
        "zxqcurrent31 synthetic line\nother synthetic line stays\n",
        encoding="utf-8",
    )
    current_text = "zxqcurrent31 synthetic line\nother synthetic line stays"
    db_path = root / "main.sqlite"
    store = WorkspaceMemoryStore(db_path)
    store.index_workspace_sync(ws)
    assert [
        row["text"] for row in store.search_sync("zxqcurrent31", mode="fts", limit=5)
    ] == [current_text]

    with sqlite3.connect(db_path) as conn:
        rowid = conn.execute(
            "SELECT rowid FROM chunks WHERE path = ?", (_resolved(memory_path),)
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO chunks_fts(rowid, text, path, source) "
            "VALUES (?, ?, ?, ?)",
            (rowid, "zxqstale31 removed synthetic line", _resolved(memory_path), "MEMORY.md"),
        )
        conn.commit()

    polluted = store.search_sync("zxqstale31", mode="fts", limit=5)
    assert [row["text"] for row in polluted] == [current_text]

    _clear_stock_marker(db_path)
    assert _stock_marker(db_path) is None
    return db_path, current_text


def test_startup_auto_rebuild_clears_polluted_stock_and_sets_marker() -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-autorebuild-") as td:
        db_path, current_text = _polluted_stock_fixture(Path(td))

        # First startup after the stock DB exists: construction alone
        # must rebuild+reindex, clearing the stale term.
        store = WorkspaceMemoryStore(db_path)
        assert store.search_sync("zxqstale31", mode="fts", limit=5) == []
        assert [
            row["text"] for row in store.search_sync("zxqcurrent31", mode="fts", limit=5)
        ] == [current_text]
        marker = _stock_marker(db_path)
        assert marker is not None and marker != ""


def test_startup_auto_rebuild_runs_only_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-autorebuild-once-") as td:
        db_path, current_text = _polluted_stock_fixture(Path(td))

        calls: List[int] = []
        original = WorkspaceMemoryStore.rebuild_index_sync

        def counting_rebuild(self: WorkspaceMemoryStore) -> Dict[str, Any]:
            calls.append(1)
            return original(self)

        monkeypatch.setattr(WorkspaceMemoryStore, "rebuild_index_sync", counting_rebuild)

        WorkspaceMemoryStore(db_path)
        assert len(calls) == 1
        assert _stock_marker(db_path) is not None

        # Second startup: the persistent marker suppresses any rerun.
        second = WorkspaceMemoryStore(db_path)
        assert len(calls) == 1
        assert second.search_sync("zxqstale31", mode="fts", limit=5) == []
        assert [
            row["text"] for row in second.search_sync("zxqcurrent31", mode="fts", limit=5)
        ] == [current_text]


def test_startup_auto_rebuild_failure_keeps_marker_unset(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with tempfile.TemporaryDirectory(prefix="ed013-autorebuild-fail-") as td:
        db_path, current_text = _polluted_stock_fixture(Path(td))

        def failing_rebuild(self: WorkspaceMemoryStore) -> Dict[str, Any]:
            raise RuntimeError("synthetic rebuild failure")

        monkeypatch.setattr(WorkspaceMemoryStore, "rebuild_index_sync", failing_rebuild)

        # Startup must not break when the auto-rebuild fails, and the
        # marker must stay unset so the next startup retries.
        store = WorkspaceMemoryStore(db_path)
        assert _stock_marker(db_path) is None
        assert [
            row["text"] for row in store.search_sync("zxqcurrent31", mode="fts", limit=5)
        ] == [current_text]
        assert [
            row["text"] for row in store.search_sync("zxqstale31", mode="fts", limit=5)
        ] == [current_text]

        monkeypatch.undo()
        retried = WorkspaceMemoryStore(db_path)
        assert _stock_marker(db_path) is not None
        assert retried.search_sync("zxqstale31", mode="fts", limit=5) == []
        assert [
            row["text"] for row in retried.search_sync("zxqcurrent31", mode="fts", limit=5)
        ] == [current_text]
