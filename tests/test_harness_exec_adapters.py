#!/usr/bin/env python3
"""Tests for the SP2 exec-CLI harness adapters (Codex / OpenCode).

The engine spawns real child processes, so the fakes here are executable
stub CLIs that replay the recorded protocol streams (master-plan
discipline #6: recorded/stubbed protocol replay, no real subscription):

- OpenCode events observed on the real 1.18.20 CLI (``run --format json``)
- Codex ``exec --json`` envelope events

Author: Damon Li
"""

from __future__ import annotations

import json
import os
import stat
import threading
import time
from typing import Any, Dict, List

import pytest

from agenticx.harness.adapters.codex import CodexAdapter
from agenticx.harness.adapters.deepseek import DeepSeekAdapter
from agenticx.harness.adapters.opencode import OpenCodeAdapter
from agenticx.harness.registry import default_registry
from agenticx.harness.types import TurnInProgressError, TurnRequest

_FAKE_OPENCODE = r'''#!/usr/bin/env python3
import json, os, sys, time

log_path = os.environ.get("FAKE_CLI_LOG")
if log_path:
    with open(log_path, "a") as f:
        f.write(json.dumps({"argv": sys.argv[1:]}) + "\n")

scenario = os.environ.get("FAKE_SCENARIO", "happy")
sid = os.environ.get("FAKE_SESSION_ID", "ses_fake111")


def emit(obj):
    print(json.dumps(obj), flush=True)


if scenario == "slow":
    time.sleep(60)
    sys.exit(0)
if scenario == "fail":
    emit({"type": "step_start", "sessionID": sid,
          "part": {"type": "step-start"}})
    print("plain noise line", flush=True)
    sys.exit(1)

emit({"type": "step_start", "timestamp": 1, "sessionID": sid,
      "part": {"type": "step-start"}})
if scenario == "tool_error":
    emit({"type": "tool_use", "sessionID": sid, "part": {
        "type": "tool", "tool": "bash",
        "state": {"status": "error", "output": "boom"}}})
    emit({"type": "text", "sessionID": sid,
          "part": {"type": "text", "text": "failed"}})
    emit({"type": "step_finish", "sessionID": sid, "part": {
        "type": "step-finish", "reason": "stop"}})
    sys.exit(0)
if scenario == "tools":
    emit({"type": "tool_use", "sessionID": sid, "part": {
        "type": "tool", "tool": "write", "callID": "c1",
        "state": {"status": "completed", "input": {}, "output": "ok",
                  "title": "hello.txt"}}})
emit({"type": "text", "sessionID": sid,
      "part": {"type": "text", "text": "Hello from opencode"}})
emit({"type": "step_finish", "sessionID": sid, "part": {
    "type": "step-finish", "reason": "stop",
    "tokens": {"total": 7814, "input": 5764, "output": 2}, "cost": 0}})
'''

_FAKE_CODEX = r'''#!/usr/bin/env python3
import json, os, sys, time

log_path = os.environ.get("FAKE_CLI_LOG")
if log_path:
    with open(log_path, "a") as f:
        f.write(json.dumps({"argv": sys.argv[1:]}) + "\n")

scenario = os.environ.get("FAKE_SCENARIO", "happy")


def emit(msg):
    print(json.dumps({"id": "e1", "msg": msg,
                      "timestamp": "2026-11-03T00:00:00Z"}), flush=True)


if scenario == "slow":
    time.sleep(60)
    sys.exit(0)
if scenario == "skip_git_denied":
    print("Reading additional input from stdin...", flush=True)
    print("Not inside a trusted directory and --skip-git-repo-check was not specified.", flush=True)
    sys.exit(1)
if scenario == "flat_v0167":
    # Codex 0.167+ emits flat events (no msg envelope).
    def emit_flat(obj):
        print(json.dumps(obj), flush=True)
    emit_flat({"type": "thread.started", "thread_id": "thr_flat167"})
    emit_flat({"type": "item.completed", "item": {
        "id": "item_0", "type": "error",
        "message": "Model metadata for `glm-5.3-flash` not found. Defaulting to fallback metadata; this can degrade performance and cause issues."
    }})
    emit_flat({"type": "turn.started"})
    emit_flat({"type": "item.completed", "item": {
        "id": "item_1", "type": "agent_message", "text": "ok"
    }})
    emit_flat({"type": "turn.completed", "usage": {
        "input_tokens": 11611, "cached_input_tokens": 0,
        "cache_write_input_tokens": 0, "output_tokens": 3,
        "reasoning_output_tokens": 1
    }})
    sys.exit(0)

emit({"type": "thread.started", "thread_id": "thr_fake222"})
emit({"type": "task_started"})
if scenario == "error_event":
    emit({"type": "error", "message": "model unavailable"})
    sys.exit(1)
emit({"type": "agent_reasoning", "text": "thinking"})
emit({"type": "exec_command_begin", "command": ["ls", "-la"]})
emit({"type": "exec_command_end", "stdout": "file1\nfile2"})
emit({"type": "agent_message", "message": "Working on it. "})
emit({"type": "task_complete", "last_agent_message": "All done from codex"})
emit({"type": "token_count", "info": {"total_token_usage": {
    "last_token_usage": {"input": 100, "cached_input": 20, "output": 5}}}})
'''

# Synthetic protocol v0 (offline contract only; real dsh shape pending
# on-site calibration per ED-002 FR-6 — never a claim of upstream compat).
_FAKE_DEEPSEEK = r'''#!/usr/bin/env python3
import json, os, sys, time

log_path = os.environ.get("FAKE_CLI_LOG")
if log_path:
    with open(log_path, "a") as f:
        f.write(json.dumps({"argv": sys.argv[1:]}) + "\n")

scenario = os.environ.get("FAKE_SCENARIO", "happy")
sid = os.environ.get("FAKE_SESSION_ID", "ds_fake001")


def emit(obj):
    print(json.dumps(obj), flush=True)


if scenario == "slow":
    time.sleep(60)
    sys.exit(0)
if scenario == "fail":
    print("plain noise line", flush=True)
    sys.exit(1)

emit({"type": "session_started", "session_id": sid})
if scenario == "tool_error":
    emit({"type": "tool_use", "tool": "bash", "status": "error",
          "title": "run command", "output": "boom"})
    emit({"type": "text", "text": "failed"})
    emit({"type": "step_finish", "finish_reason": "stop"})
    sys.exit(0)
if scenario == "tools":
    emit({"type": "tool_use", "tool": "write", "status": "completed",
          "title": "hello.txt", "output": "ok"})
emit({"type": "text", "text": "Hello from deepseek"})
emit({"type": "step_finish", "finish_reason": "stop",
      "tokens": {"total": 4321, "input": 4000, "output": 321}, "cost": 0})
'''


def _write_fake_cli(tmp_path, name: str, source: str) -> str:
    path = tmp_path / name
    path.write_text(source)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return str(path)


def _read_log(log_path: str) -> List[Dict[str, Any]]:
    if not os.path.exists(log_path):
        return []
    with open(log_path) as f:
        return [json.loads(line) for line in f if line.strip()]


@pytest.fixture()
def fake_opencode(tmp_path, monkeypatch):
    exe = _write_fake_cli(tmp_path, "fake-opencode", _FAKE_OPENCODE)
    log = str(tmp_path / "oc-log.jsonl")
    monkeypatch.setenv("AGX_OPENCODE_EXECUTABLE", exe)
    monkeypatch.setenv("FAKE_CLI_LOG", log)
    if os.path.exists(log):
        os.remove(log)
    return {"exe": exe, "log": log, "adapter": OpenCodeAdapter()}


@pytest.fixture()
def fake_deepseek(tmp_path, monkeypatch):
    exe = _write_fake_cli(tmp_path, "fake-deepseek", _FAKE_DEEPSEEK)
    log = str(tmp_path / "ds-log.jsonl")
    monkeypatch.setenv("AGX_DEEPSEEK_EXECUTABLE", exe)
    monkeypatch.setenv("FAKE_CLI_LOG", log)
    if os.path.exists(log):
        os.remove(log)
    return {"exe": exe, "log": log, "adapter": DeepSeekAdapter()}


@pytest.fixture()
def fake_codex(tmp_path, monkeypatch):
    exe = _write_fake_cli(tmp_path, "fake-codex", _FAKE_CODEX)
    log = str(tmp_path / "cx-log.jsonl")
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", exe)
    monkeypatch.setenv("FAKE_CLI_LOG", log)
    # Keep the recorded exec --json fallback coverage intact. App-server
    # streaming is tested in test_codex_app_server.py.
    monkeypatch.setenv("AGX_CODEX_TRANSPORT", "exec")
    if os.path.exists(log):
        os.remove(log)
    return {"exe": exe, "log": log, "adapter": CodexAdapter()}


def _turn(text: str = "hello", wait: float = 30.0) -> TurnRequest:
    return TurnRequest(text=text, wait_seconds=wait)


# ----------------------------------------------------------------------
# registry
# ----------------------------------------------------------------------
def test_registry_includes_codex_and_opencode():
    ids = default_registry().list_ids()
    assert "codex" in ids
    assert "opencode" in ids


def test_registry_includes_deepseek():
    ids = default_registry().list_ids()
    assert "deepseek" in ids


# ----------------------------------------------------------------------
# OpenCode adapter
# ----------------------------------------------------------------------
def test_opencode_spawn_describe(fake_opencode):
    adapter = fake_opencode["adapter"]
    view = adapter.spawn(os.getcwd())
    assert view["harness"] == "opencode"
    assert view["state"] == "idle"
    assert view["turn_count"] == 0
    # session ids are UUIDs (unified-surface contract)
    import uuid as _uuid

    _uuid.UUID(view["session_id"])


def test_opencode_spawn_rejects_unknown_options(fake_opencode):
    adapter = fake_opencode["adapter"]
    with pytest.raises(ValueError, match="unknown spawn options"):
        adapter.spawn(os.getcwd(), options={"mode": "headless"})


def test_opencode_spawn_rejects_missing_cwd(fake_opencode):
    adapter = fake_opencode["adapter"]
    with pytest.raises(ValueError, match="cwd"):
        adapter.spawn("/definitely/not/a/real/dir")


def test_opencode_turn_success(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    result = adapter.turn(sid, _turn())
    assert result.ok
    assert result.status == "success"
    assert result.result_text == "Hello from opencode"
    assert result.detail["native_thread_id"] == "ses_fake111"
    assert result.detail["tokens"]["total"] == 7814
    assert result.detail["finish_reason"] == "stop"
    assert result.detail["turn_count"] == 1
    # session view carries the native thread id for later resume
    assert adapter.describe(sid)["native_thread_id"] == "ses_fake111"


def test_opencode_turn_tool_events(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "tools"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.ok
    assert result.detail["observed_tools"] == ["write"]
    events = result.detail["tool_events"]
    assert events and events[0]["tool"] == "write"
    assert events[0]["status"] == "completed"


def test_opencode_turn_tool_error_maps_to_error(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "tool_error"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "error"
    assert "bash: boom" in result.detail["error"]


def test_opencode_turn_exit_nonzero_maps_to_error(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "fail"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "error"
    assert result.detail["exit_code"] == 1


def test_opencode_resume_passes_session_flag(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    adapter.turn(sid, _turn())
    adapter.turn(sid, _turn("second"))
    argvs = _read_log(fake_opencode["log"])
    assert len(argvs) == 2
    first, second = argvs[0]["argv"], argvs[1]["argv"]
    assert first[0] == "run"
    assert "-s" not in first
    assert second[0] == "run"
    # second turn resumes the native thread observed in turn 1
    i = second.index("-s")
    assert second[i + 1] == "ses_fake111"
    assert "second" in second


def test_opencode_turn_timeout(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "slow"
    try:
        started = time.monotonic()
        result = adapter.turn(sid, _turn(wait=0.5))
        elapsed = time.monotonic() - started
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "timeout"
    assert elapsed < 15
    # session survives a timeout; state returns to idle
    assert adapter.describe(sid)["state"] == "idle"


def test_opencode_inflight_conflict(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "slow"
    try:
        outcome: Dict[str, Any] = {}

        def _run_first() -> None:
            outcome["result"] = adapter.turn(sid, _turn(wait=0))

        worker = threading.Thread(target=_run_first, daemon=True)
        worker.start()
        time.sleep(0.8)  # let the first turn register as in-flight
        with pytest.raises(TurnInProgressError):
            adapter.turn(sid, _turn())
        assert adapter.stop(sid) is True
        worker.join(timeout=10)
        assert not worker.is_alive()
        first = outcome["result"]
        assert first.status in ("timeout", "error")
    finally:
        os.environ.pop("FAKE_SCENARIO", None)


def test_opencode_stop_unknown_session(fake_opencode):
    adapter = fake_opencode["adapter"]
    assert adapter.stop("00000000-0000-0000-0000-000000000000") is False


def test_opencode_available_flag(fake_opencode, monkeypatch):
    adapter = fake_opencode["adapter"]
    assert adapter.available() is True
    monkeypatch.setenv("AGX_OPENCODE_EXECUTABLE", "/no/such/opencode")
    assert adapter.available() is False


def test_opencode_spawn_options_forwarded(fake_opencode):
    adapter = fake_opencode["adapter"]
    sid = adapter.spawn(
        os.getcwd(),
        options={"model": "anthropic/claude-sonnet-4", "auto_approve": True},
    )["session_id"]
    adapter.turn(sid, _turn())
    argv = _read_log(fake_opencode["log"])[0]["argv"]
    i = argv.index("-m")
    assert argv[i + 1] == "anthropic/claude-sonnet-4"
    assert "--auto" in argv


# ----------------------------------------------------------------------
# DeepSeek adapter (synthetic protocol v0, offline only)
# ----------------------------------------------------------------------
def test_deepseek_spawn_describe(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    view = adapter.spawn(os.getcwd())
    assert view["harness"] == "deepseek"
    assert view["state"] == "idle"
    assert view["turn_count"] == 0
    import uuid as _uuid

    _uuid.UUID(view["session_id"])
    sid = view["session_id"]
    with pytest.raises(ValueError):
        adapter.adopt_thread(sid, "")
    result = adapter.turn(sid, _turn())
    assert result.ok
    assert adapter.describe(sid)["native_thread_id"] == "ds_fake001"


def test_deepseek_spawn_rejects_unknown_options(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    with pytest.raises(ValueError, match=r"unknown spawn options for deepseek: \['mode'\]"):
        adapter.spawn(os.getcwd(), options={"mode": "headless"})


def test_deepseek_spawn_rejects_missing_cwd(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    with pytest.raises(ValueError, match="cwd"):
        adapter.spawn("/definitely/not/a/real/dir")


def test_deepseek_turn_success(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    result = adapter.turn(sid, _turn())
    assert result.ok
    assert result.status == "success"
    assert result.result_text == "Hello from deepseek"
    assert result.detail["native_thread_id"] == "ds_fake001"
    assert result.detail["tokens"]["total"] == 4321
    assert result.detail["tokens"]["input"] == 4000
    assert result.detail["tokens"]["output"] == 321
    assert result.detail["cost"] == 0
    assert result.detail["finish_reason"] == "stop"
    assert result.detail["turn_count"] == 1
    assert adapter.describe(sid)["native_thread_id"] == "ds_fake001"


def test_deepseek_turn_tool_events(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "tools"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.ok
    assert result.detail["observed_tools"] == ["write"]
    events = result.detail["tool_events"]
    assert events and events[0]["tool"] == "write"
    assert events[0]["status"] == "completed"
    assert events[0]["title"] == "hello.txt"


def test_deepseek_turn_tool_error_maps_to_error(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "tool_error"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "error"
    assert "bash: boom" in result.detail["error"]


def test_deepseek_turn_exit_nonzero_maps_to_error(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "fail"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "error"
    assert result.detail["exit_code"] == 1


def test_deepseek_resume_passes_session_flag(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    adapter.turn(sid, _turn())
    adapter.turn(sid, _turn("second"))
    argvs = _read_log(fake_deepseek["log"])
    assert len(argvs) == 2
    first, second = argvs[0]["argv"], argvs[1]["argv"]
    assert first[0] == "run"
    assert "--resume" not in first
    assert second[0] == "run"
    i = second.index("--resume")
    assert second[i + 1] == "ds_fake001"
    assert "second" in second


def test_deepseek_turn_timeout(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "slow"
    try:
        started = time.monotonic()
        result = adapter.turn(sid, _turn(wait=0.5))
        elapsed = time.monotonic() - started
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "timeout"
    assert elapsed < 15
    assert adapter.describe(sid)["state"] == "idle"


def test_deepseek_inflight_conflict(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "slow"
    try:
        outcome: Dict[str, Any] = {}

        def _run_first() -> None:
            outcome["result"] = adapter.turn(sid, _turn(wait=0))

        worker = threading.Thread(target=_run_first, daemon=True)
        worker.start()
        time.sleep(0.8)
        with pytest.raises(TurnInProgressError):
            adapter.turn(sid, _turn())
        assert adapter.stop(sid) is True
        worker.join(timeout=10)
        assert not worker.is_alive()
        first = outcome["result"]
        assert first.status in ("timeout", "error")
    finally:
        os.environ.pop("FAKE_SCENARIO", None)


def test_deepseek_stop_unknown_session(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    assert adapter.stop("00000000-0000-0000-0000-000000000000") is False


def test_deepseek_available_flag(fake_deepseek, monkeypatch):
    adapter = fake_deepseek["adapter"]
    assert adapter.available() is True
    monkeypatch.setenv("AGX_DEEPSEEK_EXECUTABLE", "/no/such/dsh")
    assert adapter.available() is False


def test_deepseek_spawn_options_forwarded(fake_deepseek):
    adapter = fake_deepseek["adapter"]
    sid = adapter.spawn(
        os.getcwd(),
        options={"model": "deepseek-synthetic-model"},
    )["session_id"]
    adapter.turn(sid, _turn())
    argv = _read_log(fake_deepseek["log"])[0]["argv"]
    i = argv.index("--model")
    assert argv[i + 1] == "deepseek-synthetic-model"


def test_deepseek_spawn_ignores_internal_model_provider(fake_deepseek):
    """model_provider stamp must not fail spawn or leak into argv."""
    adapter = fake_deepseek["adapter"]
    view = adapter.spawn(
        os.getcwd(),
        options={
            "model": "deepseek-synthetic-model",
            "model_provider": "synthetic-provider",
        },
    )
    assert view["session_id"]
    adapter.turn(view["session_id"], _turn())
    argv = _read_log(fake_deepseek["log"])[0]["argv"]
    assert argv[argv.index("--model") + 1] == "deepseek-synthetic-model"
    assert "model_provider" not in argv
    assert "synthetic-provider" not in argv
    with pytest.raises(ValueError, match=r"unknown spawn options for deepseek: \['mode'\]"):
        adapter.spawn(
            os.getcwd(),
            options={"mode": "whatever", "model_provider": "synthetic-provider"},
        )


# ----------------------------------------------------------------------
# Codex adapter
# ----------------------------------------------------------------------
def test_codex_spawn_and_turn_success(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    result = adapter.turn(sid, _turn())
    assert result.ok
    assert result.result_text == "All done from codex"
    assert result.detail["native_thread_id"] == "thr_fake222"
    assert result.detail["observed_tools"] == ["bash"]
    assert result.detail["commands"] == ["ls -la"]
    assert result.detail["tokens"]["input"] == 100
    assert result.detail["task_complete"] is True


def test_codex_spawn_rejects_invalid_sandbox(fake_codex):
    adapter = fake_codex["adapter"]
    with pytest.raises(ValueError, match="sandbox"):
        adapter.spawn(os.getcwd(), options={"sandbox": "yolo"})


def test_codex_spawn_rejects_unknown_options(fake_codex):
    adapter = fake_codex["adapter"]
    with pytest.raises(ValueError, match="unknown spawn options"):
        adapter.spawn(os.getcwd(), options={"mode": "whatever"})


def test_codex_spawn_ignores_internal_model_provider(fake_codex):
    """#334 model_provider stamp must not fail spawn or leak into argv."""
    adapter = fake_codex["adapter"]
    view = adapter.spawn(
        os.getcwd(),
        options={
            "model": "mimo-v2.6-flash",
            "model_provider": "agenticx-mimo",
        },
    )
    assert view["session_id"]
    # argv is recorded when the fake CLI runs on turn(), not on spawn().
    adapter.turn(view["session_id"], _turn())
    argv = _read_log(fake_codex["log"])[0]["argv"]
    assert argv[argv.index("-m") + 1] == "mimo-v2.6-flash"
    assert "model_provider" not in argv
    assert "agenticx-mimo" not in argv
    # Truly unknown flags still fail, even when a stamp is also present.
    with pytest.raises(ValueError, match=r"unknown spawn options for codex: \['mode'\]"):
        adapter.spawn(
            os.getcwd(),
            options={"mode": "whatever", "model_provider": "agenticx-mimo"},
        )


def test_codex_resume_args(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    adapter.turn(sid, _turn())
    adapter.turn(sid, _turn("again"))
    argvs = _read_log(fake_codex["log"])
    second = argvs[1]["argv"]
    assert second[:2] == ["exec", "resume"]
    assert "--json" in second
    assert "--skip-git-repo-check" in second
    # Codex 0.167: options must come before SESSION_ID; resume rejects -C.
    assert "-C" not in second
    rid = second.index("thr_fake222")
    assert second.index("--json") < rid
    assert second.index("--skip-git-repo-check") < rid
    assert second[rid + 1] == "again"


def test_codex_sandbox_and_model_args(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(
        os.getcwd(),
        options={"model": "gpt-5.2-codex", "sandbox": "workspace-write"},
    )["session_id"]
    adapter.turn(sid, _turn())
    argv = _read_log(fake_codex["log"])[0]["argv"]
    assert argv[0] == "exec"
    assert "--skip-git-repo-check" in argv
    assert argv[argv.index("--sandbox") + 1] == "workspace-write"
    assert argv[argv.index("-m") + 1] == "gpt-5.2-codex"
    i = argv.index("-C")
    assert argv[i + 1] == os.getcwd()
    # workspace-write without network_access must explicitly disable it
    # so a user config cannot silently grant outbound access.
    assert argv[argv.index("-c") + 1] == (
        "sandbox_workspace_write.network_access=false"
    )


def test_codex_auto_run_mode_enables_workspace_write_network(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(
        os.getcwd(),
        options={
            "model": "glm-5.3-flash",
            "sandbox": "workspace-write",
            "network_access": True,
            "full_auto": False,
        },
    )["session_id"]
    adapter.turn(sid, _turn())
    argv = _read_log(fake_codex["log"])[0]["argv"]
    assert argv[argv.index("--sandbox") + 1] == "workspace-write"
    assert argv[argv.index("-c") + 1] == (
        "sandbox_workspace_write.network_access=true"
    )
    assert "--full-auto" not in argv
    assert "danger-full-access" not in argv


def test_codex_spawn_rejects_invalid_network_access(fake_codex):
    adapter = fake_codex["adapter"]
    with pytest.raises(ValueError, match="network_access"):
        adapter.spawn(os.getcwd(), options={"network_access": "yes"})


def test_codex_resume_omits_cd_and_puts_options_before_session_id(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(
        os.getcwd(),
        options={"model": "glm-5.3-flash", "sandbox": "workspace-write"},
    )["session_id"]
    adapter.turn(sid, _turn())
    adapter.turn(sid, _turn("follow up"))
    first, second = (_read_log(fake_codex["log"])[i]["argv"] for i in (0, 1))
    assert first[0] == "exec" and first[1] != "resume"
    assert first[first.index("-C") + 1] == os.getcwd()
    assert first[first.index("--sandbox") + 1] == "workspace-write"
    assert first[first.index("-m") + 1] == "glm-5.3-flash"
    assert second[:2] == ["exec", "resume"]
    assert "-C" not in second
    assert "--sandbox" not in second
    assert second[second.index("-m") + 1] == "glm-5.3-flash"
    # first turn had workspace-write without network_access → explicit false
    assert first[first.index("-c") + 1] == (
        "sandbox_workspace_write.network_access=false"
    )
    assert second[second.index("-c") + 1] == (
        "sandbox_workspace_write.network_access=false"
    )
    rid = second.index("thr_fake222")
    assert second.index("--json") < rid
    assert second.index("-m") < rid
    assert second[rid + 1] == "follow up"


def test_codex_error_event_maps_to_error(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "error_event"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "error"
    assert "model unavailable" in result.detail["error"]


def test_codex_parses_flat_v0167_events_and_ignores_metadata_warning(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "flat_v0167"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.ok
    assert result.result_text == "ok"
    assert result.detail["native_thread_id"] == "thr_flat167"
    assert result.detail["task_complete"] is True
    assert result.detail["tokens"]["input"] == 11611
    assert result.detail["tokens"]["output"] == 3
    warnings = result.detail.get("warnings") or []
    assert any("Model metadata" in w for w in warnings)


def test_codex_plain_stderr_surfaces_in_terminal_detail(fake_codex):
    adapter = fake_codex["adapter"]
    sid = adapter.spawn(os.getcwd())["session_id"]
    os.environ["FAKE_SCENARIO"] = "skip_git_denied"
    try:
        result = adapter.turn(sid, _turn())
    finally:
        os.environ.pop("FAKE_SCENARIO", None)
    assert result.status == "error"
    assert "trusted directory" in str(result.detail.get("terminal_detail") or "")
    # The stdin boilerplate must not be the only visible text, and NDJSON
    # is not required here because this path is plain stderr.
    assert "Reading additional input" not in str(result.detail.get("terminal_detail") or "")


def test_codex_capabilities_declared(fake_codex):
    caps = fake_codex["adapter"].capabilities()
    assert caps.resume is True
    assert caps.permission is False
    assert caps.pty is False
    assert caps.turn_snapshots is True


def test_opencode_capabilities_declared(fake_opencode):
    caps = fake_opencode["adapter"].capabilities()
    assert caps.resume is True
    assert caps.permission is False
    assert caps.pty is False
    assert caps.turn_snapshots is True


def test_deepseek_capabilities_declared(fake_deepseek):
    caps = fake_deepseek["adapter"].capabilities()
    assert caps.resume is True
    assert caps.permission is False
    assert caps.pty is False
    assert caps.streaming is False
    assert caps.turn_snapshots is True
    assert caps.idempotency is False
    assert caps.handoff_injection is False
