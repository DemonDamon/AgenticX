#!/usr/bin/env python3
"""Smoke tests for background bash tools (bash_bg_*).

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import os
import re
import shlex
import signal
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from agenticx.cli import agent_tools
from agenticx.cli.studio import StudioSession
from agenticx.runtime.execution_journal import query_execution, supports_bash_journal_writer
from agenticx.runtime.prompts.meta_agent import build_meta_agent_system_prompt


def _python_cmd(code: str) -> str:
    """Build a shell-safe python command string."""
    return f"{shlex.quote(sys.executable)} -u -c {shlex.quote(code)}"


def _extract_job_id(text: str) -> str:
    """Extract job_id from bash_bg_start output."""
    match = re.search(r"^job_id=(\w+)$", text, re.MULTILINE)
    assert match is not None, text
    return match.group(1)


@pytest.fixture(autouse=True)
def auto_confirm(monkeypatch: pytest.MonkeyPatch) -> None:
    """Auto-approve confirm gate to keep tests deterministic."""

    async def _yes(*_a: object, **_k: object) -> bool:
        return True

    monkeypatch.setattr(agent_tools, "_confirm", _yes)


@pytest.fixture(autouse=True)
async def clean_bg_jobs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Reap each test's jobs on the same event loop that started them."""
    monkeypatch.setattr(agent_tools, "_bash_bg_log_dir", lambda: tmp_path / "bash_bg")
    yield
    for job in list(agent_tools._BASH_BG_JOBS.values()):
        if job.proc.returncode is None:
            if job.writer_control is not None:
                job.writer_control.write(b"K")
            else:
                job.proc.kill()
        await asyncio.wait_for(job.proc.wait(), timeout=5)
        if job.drain_task is not None:
            await job.drain_task
    agent_tools._BASH_BG_JOBS.clear()


async def _poll_until_contains(
    session: StudioSession,
    job_id: str,
    needle: str,
    timeout_sec: float = 5.0,
) -> str:
    """Poll job output until a text appears or timeout."""
    deadline = time.monotonic() + timeout_sec
    last = ""
    while time.monotonic() < deadline:
        last = await agent_tools._tool_bash_bg_poll({"job_id": job_id}, session)
        if needle in last:
            return last
        await asyncio.sleep(0.1)
    return last


@pytest.mark.asyncio
async def test_bg_short_command_exits() -> None:
    session = StudioSession()
    cmd = _python_cmd("print('hello-bg', flush=True)")
    out = await agent_tools._tool_bash_bg_start(
        {"command": cmd, "first_wait_sec": 2},
        session,
        confirm_gate=MagicMock(),
        emit_event=None,
    )
    assert "status=exited" in out
    assert "exit_code=0" in out
    assert "hello-bg" in out


@pytest.mark.asyncio
async def test_bg_duplicate_execution_uses_persisted_result(tmp_path) -> None:
    session = StudioSession()
    session._session_id = "durable-bg"
    session._session_manager = MagicMock(_sessions_root=str(tmp_path))
    marker = tmp_path / "starts.txt"
    command = _python_cmd(f"open({str(marker)!r}, 'a').write('started\\n'); print('durable-output')")
    args = {"command": command, "first_wait_sec": 2}
    execution_id = "exec_1234567890abcdef1234567890abcdef"
    first = await agent_tools._tool_bash_bg_start(
        args, session, confirm_gate=MagicMock(), execution_id=execution_id,
    )
    assert _extract_job_id(first) == execution_id
    assert "exit_code=0" in first
    agent_tools._BASH_BG_JOBS.clear()
    second = await agent_tools._tool_bash_bg_start(
        args, session, confirm_gate=MagicMock(), execution_id=execution_id,
    )
    assert "status=succeeded" in second
    assert "durable-output" in second
    assert marker.read_text() == "started\n"


@pytest.mark.skipif(not supports_bash_journal_writer(), reason="requires a supported execution writer")
@pytest.mark.parametrize("packaged", [False, True], ids=["source", "macos-bundle"])
def test_bg_result_and_output_survive_host_sigkill(tmp_path: Path, packaged: bool) -> None:
    bundled_path = os.environ.get("AGX_TEST_MACOS_SERVER", "") if packaged else ""
    if packaged and (sys.platform != "darwin" or not bundled_path):
        pytest.skip("set AGX_TEST_MACOS_SERVER to the built macOS agx-server")
    if bundled_path:
        assert Path(bundled_path).is_file()
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    outside_probe = tmp_path / "must-not-write"
    sandbox_probe = (
        f"try:\n    pathlib.Path({str(outside_probe)!r}).touch()\n"
        "except PermissionError:\n    pass\n"
        "else:\n    raise AssertionError('sandbox allowed an out-of-workspace write')\n"
    ) if packaged else ""
    command = _python_cmd(
        "import os, pathlib, sys, time\n"
        + sandbox_probe +
        "with open('starts.txt', 'a') as marker:\n"
        "    marker.write('started\\n')\n"
        "print('before-kill', flush=True)\n"
        "deadline = time.monotonic() + 15\n"
        "while not pathlib.Path('release').exists() and time.monotonic() < deadline:\n"
        "    time.sleep(0.02)\n"
        "assert pathlib.Path('release').exists()\n"
        "pathlib.Path('finished').touch()\n"
        "print('after-kill stdout ' + os.environ['DURABLE_BG_ENV'], flush=True)\n"
        "print('after-kill stderr', file=sys.stderr, flush=True)\n"
        "sys.exit(7)\n"
    )
    script = """
import asyncio
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from agenticx.cli import agent_tools
from agenticx.runtime.command_sandbox import build_command_sandbox_plan

root, command, mode = sys.argv[1:4]
workspace = Path(root) / "workspace"
session = SimpleNamespace(_session_id="sigkill", _session_manager=SimpleNamespace(_sessions_root=root))
args = {"command": command, "first_wait_sec": 1}

async def prepare(command, *args, **kwargs):
    argv = sys.argv[4:]
    env = dict(os.environ, DURABLE_BG_ENV="prepared")
    backend = "none"
    if bundle:
        plan = build_command_sandbox_plan(
            argv, permissions="workspace-write", writable_roots=[workspace],
            scope_id="bundled-durable-test", cwd=workspace, environ=env,
        )
        argv, env, backend = list(plan.argv), dict(plan.env), plan.backend
        assert backend == "macos-sandbox-exec"
    return agent_tools._BashPrepared(
        argv=argv, cwd=workspace, use_shell=False, command=command,
        command_name="python", env=env, sandbox_backend=backend,
    )

async def main():
    agent_tools._bash_exec_prepare = prepare
    if mode == "reopened":
        polled = await agent_tools._tool_bash_bg_poll({"job_id": "exec_sigkill"}, session)
        assert "status=failed" in polled and "after-kill stdout prepared" in polled, polled
    result = await agent_tools._tool_bash_bg_start(
        args, session, confirm_gate=None, execution_id="exec_sigkill",
    )
    pending = Path(root, mode + ".tmp")
    pending.write_text(result)
    pending.replace(Path(root, mode))
    if mode == "ready":
        await asyncio.Event().wait()

bundle = os.environ.pop("DURABLE_BG_TEST_BINARY", "")
if bundle:
    sys.frozen = True
    sys.executable = bundle
asyncio.run(main())
"""
    env = dict(os.environ, HOME=str(tmp_path), AGX_HOME=str(tmp_path / ".agenticx"))
    env["DURABLE_BG_TEST_BINARY"] = bundled_path
    repo = Path(__file__).resolve().parents[1]
    root = tmp_path / "sigkill" / "executions"
    argv = [sys.executable, "-c", script, str(tmp_path), command]
    with (tmp_path / "host.log").open("w+") as log:
        host = subprocess.Popen(
            [*argv, "ready", *shlex.split(command)], cwd=repo, env=env,
            stdout=log, stderr=subprocess.STDOUT,
        )
        try:
            ready = tmp_path / "ready"
            deadline = time.monotonic() + 30
            while not ready.exists() and host.poll() is None and time.monotonic() < deadline:
                time.sleep(0.02)
            log.seek(0)
            assert ready.exists(), log.read()
            started = ready.read_text()
            assert "status=running" in started and "before-kill" in started, started
            assert query_execution(root, "exec_sigkill")["state"] == "running"
            host.kill()
            assert host.wait(timeout=5) == -signal.SIGKILL
        finally:
            if host.poll() is None:
                host.kill()
                host.wait(timeout=5)
            (workspace / "release").touch()

    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        result = query_execution(root, "exec_sigkill")
        if result.get("exit_code") == 7:
            break
        time.sleep(0.02)
    assert (workspace / "finished").exists(), "command did not survive the host"
    assert (result["state"], result.get("exit_code")) == ("failed", 7)
    subprocess.run(
        [*argv, "reopened", *shlex.split(command)], cwd=repo, env=env, check=True, timeout=30,
    )
    reopened = (tmp_path / "reopened").read_text()
    assert "status=failed" in reopened and "exit_code=7" in reopened, reopened
    assert "after-kill stdout prepared" in reopened and "after-kill stderr" in reopened, reopened
    assert (workspace / "starts.txt").read_text() == "started\n"
    assert not outside_probe.exists()


@pytest.mark.asyncio
async def test_bg_long_command_stays_running_and_extracts_url() -> None:
    session = StudioSession()
    cmd = _python_cmd("import time; print('https://open.feishu.cn/x', flush=True); time.sleep(3)")
    out = await agent_tools._tool_bash_bg_start(
        {"command": cmd, "first_wait_sec": 1},
        session,
        confirm_gate=MagicMock(),
        emit_event=None,
    )
    assert "status=running" in out
    assert "auth_urls:" in out
    assert "https://open.feishu.cn/x" in out
    job_id = _extract_job_id(out)
    stop = await agent_tools._tool_bash_bg_stop({"job_id": job_id, "force": True}, session)
    assert "OK: stopped" in stop or "OK: job already exited" in stop


@pytest.mark.asyncio
async def test_bg_poll_incremental() -> None:
    session = StudioSession()
    cmd = _python_cmd(
        "import time; print('line-a', flush=True); time.sleep(0.6); print('line-b', flush=True); time.sleep(1.0)"
    )
    started = await agent_tools._tool_bash_bg_start(
        {"command": cmd, "first_wait_sec": 1},
        session,
        confirm_gate=MagicMock(),
        emit_event=None,
    )
    job_id = _extract_job_id(started)
    first = await agent_tools._tool_bash_bg_poll({"job_id": job_id}, session)
    second = await _poll_until_contains(session, job_id, "line-b", timeout_sec=4.0)
    assert "line-b" in second
    assert "line-b" not in first


@pytest.mark.asyncio
async def test_bg_input_stdin() -> None:
    session = StudioSession()
    cmd = _python_cmd(
        "import sys; print('ready', flush=True); "
        "line=input(); print('got ' + line, flush=True); sys.stdout.flush();"
    )
    started = await agent_tools._tool_bash_bg_start(
        {"command": cmd, "first_wait_sec": 1},
        session,
        confirm_gate=MagicMock(),
        emit_event=None,
    )
    job_id = _extract_job_id(started)
    write_out = await agent_tools._tool_bash_bg_input({"job_id": job_id, "text": "hi"}, session)
    assert "OK: wrote" in write_out
    polled = await _poll_until_contains(session, job_id, "got hi", timeout_sec=4.0)
    assert "got hi" in polled


@pytest.mark.asyncio
async def test_bg_stop() -> None:
    session = StudioSession()
    cmd = _python_cmd("import time; print('alive', flush=True); time.sleep(10)")
    started = await agent_tools._tool_bash_bg_start(
        {"command": cmd, "first_wait_sec": 1},
        session,
        confirm_gate=MagicMock(),
        emit_event=None,
    )
    job_id = _extract_job_id(started)
    stop = await agent_tools._tool_bash_bg_stop({"job_id": job_id}, session)
    assert "OK: stopped" in stop
    polled = await agent_tools._tool_bash_bg_poll({"job_id": job_id}, session)
    assert "status=exited" in polled
    if os.name == "posix":
        result = query_execution(agent_tools._bash_bg_execution_root(session), job_id)
        assert result["state"] == "failed"
        assert isinstance(result["exit_code"], int) and result["exit_code"] != 0


@pytest.mark.asyncio
async def test_bg_ownership() -> None:
    session_a = StudioSession()
    session_b = StudioSession()
    # Real production sessions carry the id as `_session_id` (see
    # studio/server.py `setattr(session, "_session_id", ...)`), not
    # `session_id` — assert against the real attribute to catch ownership
    # isolation regressions.
    setattr(session_a, "_session_id", "session-a")
    setattr(session_b, "_session_id", "session-b")
    cmd = _python_cmd("import time; print('owned', flush=True); time.sleep(2)")
    started = await agent_tools._tool_bash_bg_start(
        {"command": cmd, "first_wait_sec": 1},
        session_a,
        confirm_gate=MagicMock(),
        emit_event=None,
    )
    job_id = _extract_job_id(started)
    denied = await agent_tools._tool_bash_bg_poll({"job_id": job_id}, session_b)
    assert "ERROR: unknown or not-owned job_id" in denied


@pytest.mark.asyncio
async def test_bg_reuses_safety_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    launch = MagicMock(side_effect=AssertionError("a denied command must not launch"))

    async def _deny(*_a: object, **_k: object) -> bool:
        return False

    monkeypatch.setattr(agent_tools, "_confirm", _deny)
    monkeypatch.setattr(agent_tools, "start_bash_journal_writer", launch)
    session = StudioSession()
    out = await agent_tools._tool_bash_bg_start(
        {"command": "foobar --version"},
        session,
        confirm_gate=MagicMock(),
        emit_event=None,
    )
    assert out.startswith("CANCELLED:")
    launch.assert_not_called()
    assert not agent_tools._bash_bg_execution_root(session).exists()


def test_bg_session_id_reads_underscore_prefixed_attribute() -> None:
    """Guards against regressing to the wrong `session_id` attribute name.

    Real StudioSession instances only ever get `_session_id` set (see
    studio/server.py); if this helper reads `session_id` instead, every real
    session collapses into the same "default" bucket and job ownership
    isolation silently breaks in production while unit tests (which may set
    either attribute) keep passing.
    """
    session = StudioSession()
    setattr(session, "_session_id", "real-session-123")
    assert agent_tools._bash_bg_session_id(session) == "real-session-123"

    bare_session = StudioSession()
    assert agent_tools._bash_bg_session_id(bare_session) == "default"


def test_prompt_contains_interactive_rule() -> None:
    session = StudioSession()
    prompt = build_meta_agent_system_prompt(session)
    assert "bash_bg_start" in prompt
    assert "auth_urls" in prompt
    assert "禁止高频轮询" in prompt


@pytest.mark.asyncio
@pytest.mark.skipif(not supports_bash_journal_writer(), reason="requires the POSIX writer")
@pytest.mark.parametrize("damage", ["unreadable", "invalid_utf8", "missing_state", "non_object_launcher"])
async def test_bg_poll_admitted_execution_with_unusable_receipt(tmp_path, damage) -> None:
    session = StudioSession()
    session._session_id = "damaged-receipt"
    session._session_manager = MagicMock(_sessions_root=str(tmp_path))
    marker = tmp_path / "starts.txt"
    command = _python_cmd(f"open({str(marker)!r}, 'a').write('started\\n'); print('kept-output')")
    args = {"command": command, "first_wait_sec": 2}
    execution_id = "exec_damaged_receipt"
    first = await agent_tools._tool_bash_bg_start(
        args, session, confirm_gate=MagicMock(), execution_id=execution_id,
    )
    assert "exit_code=0" in first
    agent_tools._BASH_BG_JOBS.clear()
    journal = agent_tools._bash_bg_execution_root(session) / execution_id
    result = journal / "result.json"
    if damage == "unreadable":
        result.chmod(0)
        if os.access(result, os.R_OK):
            result.chmod(0o600)
            pytest.skip("requires an unprivileged reader")
    elif damage == "invalid_utf8":
        result.write_bytes(b"\xff")
    elif damage == "missing_state":
        result.write_text("{}", encoding="utf-8")
    else:
        result.unlink()
        (journal / "launcher.json").write_text("[]", encoding="utf-8")
    try:
        polled = await agent_tools._tool_bash_bg_poll({"job_id": execution_id}, session)
        assert "status=unknown" in polled and "kept-output" in polled, polled
        repeated = await agent_tools._tool_bash_bg_start(
            args, session, confirm_gate=MagicMock(), execution_id=execution_id,
        )
        assert "status=unknown" in repeated and "kept-output" in repeated, repeated
        assert marker.read_text() == "started\n"
    finally:
        if damage == "unreadable":
            result.chmod(0o600)
