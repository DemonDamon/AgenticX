#!/usr/bin/env python3
"""Background execution journal does not relaunch an admitted id.

Author: Damon Li
"""

import asyncio
import sys
from pathlib import Path

import pytest

from agenticx.runtime import execution_journal

from agenticx.runtime.execution_journal import begin_execution, query_execution, write_launcher, write_result


def test_second_begin_does_not_replace_request(tmp_path: Path) -> None:
    first = begin_execution(tmp_path, "exec1", {"command": "echo hi"})
    assert first is not None
    try:
        begin_execution(tmp_path, "exec1", {"command": "echo other"})
        raise AssertionError("a different request must not reuse the journal")
    except ValueError as exc:
        assert "execution_request_conflict" in str(exc)
    assert begin_execution(tmp_path, "exec1", {"command": "echo hi"}) is None
    assert '"echo hi"' in (first / "request.json").read_text(encoding="utf-8")


def test_dead_launcher_without_result_is_unknown(tmp_path: Path) -> None:
    path = begin_execution(tmp_path, "exec2", {"command": "sleep 1"})
    assert path is not None
    write_launcher(path, 2**22)
    assert query_execution(tmp_path, "exec2")["state"] == "unknown"
    write_result(path, "succeeded", 0)
    assert query_execution(tmp_path, "exec2")["state"] == "succeeded"


def test_frozen_macos_writer_uses_its_bundled_entrypoint(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", "/Applications/Near.app/Contents/Resources/agx-server")
    assert execution_journal.supports_bash_journal_writer()
    assert execution_journal._bash_writer_argv(tmp_path, 42) == [
        sys.executable, "--internal-bash-journal-writer", str(tmp_path.resolve()), "42",
    ]


@pytest.mark.asyncio
@pytest.mark.skipif(
    not execution_journal.supports_bash_journal_writer() or getattr(sys, "frozen", False),
    reason="requires the source POSIX writer",
)
async def test_source_writer_runs_with_isolated_python(tmp_path, monkeypatch) -> None:
    # The writer is an isolated script (-I -S), not a normal package import.
    # Run it outside the checkout so it cannot rely on cwd or site-packages.
    monkeypatch.chdir(tmp_path)
    path = begin_execution(tmp_path, "source_writer", {"command": "print"})
    assert path is not None
    proc, control = await execution_journal.start_bash_journal_writer(
        path, [sys.executable, "-c", "print('source-writer-output')"], str(tmp_path), None,
    )
    try:
        assert await asyncio.wait_for(proc.wait(), timeout=10) == 0
        result = query_execution(tmp_path, "source_writer")
        assert result["state"] == "succeeded"
        assert result["exit_code"] == 0
        assert (path / "output.log").read_text(encoding="utf-8") == "source-writer-output\n"
    finally:
        control.close()
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
        await control.wait_closed()
