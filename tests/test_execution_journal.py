#!/usr/bin/env python3
"""Background execution journal does not relaunch an admitted id.

Author: Damon Li
"""

from pathlib import Path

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
