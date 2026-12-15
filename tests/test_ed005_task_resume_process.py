"""ED-005: real cross-process SIGKILL resume on a single instance.

Phase A runs in a child process with production storage classes on a real
temporary root, dispatches tool c1 to completion, then blocks inside the
c2 dispatch (checkpoint already written) until the parent SIGKILLs it.
Phase B/C run in fresh child processes against the same on-disk roots and
enter through SessionManager.resume_interrupted_sessions() with no
injected runner. The ONLY test doubles live inside the child scripts and
stand in for the model transport / tool execution boundary
(ProviderResolver.resolve targets and dispatch_tool_async); checkpoint
storage, session store, replay ledger and resume orchestration are the
production code paths. Storage is never faked here.

Modes for the resume child (ED005_RESUME_MODE):
- final:         stub model returns a plain-text final answer.
- resolve_raise: ProviderResolver.resolve raises before the runtime is
                 entered (exception path, FR-3).
- llm_error:     stub model raises on first call; the runtime folds it
                 into an ERROR event and exhausts without FINAL
                 (ERROR-exhaustion path, FR-4). This is neither a user
                 stop (no STOP_MESSAGE text) nor a stream interruption
                 (no stream_interrupted detector), so those two
                 checkpoint-clearing semantics stay untouched by FR-4.

Every test collects A/B/C observations (desensitised: ids, round numbers,
event types, marker call ids) before asserting, so a failure still shows
the full cross-process picture.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

SID = "ed005-sigkill-1"
REPO_ROOT = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="requires POSIX SIGKILL"
)


# ---------------------------------------------------------------------------
# Child scripts (run via [sys.executable, "-c", script])
# ---------------------------------------------------------------------------

_CHILD_PREAMBLE = """
import asyncio
import json
import os
from pathlib import Path

from agenticx.memory.session_store import SessionStore
from agenticx.studio.session_manager import SessionManager

ROOT = Path(os.environ["ED005_ROOT"])
AGX_HOME_DIR = Path(os.environ["AGX_HOME"])
SESSIONS_ROOT = AGX_HOME_DIR / "sessions"
SID = "ed005-sigkill-1"


def make_manager():
    manager = SessionManager()
    manager._session_store = SessionStore(ROOT / "sessions.sqlite")
    manager._sessions_root = str(SESSIONS_ROOT)
    return manager


def marker_path():
    return ROOT / "tool_calls.jsonl"


def append_marker(label):
    with marker_path().open("a", encoding="utf-8") as fh:
        fh.write(json.dumps({"call_id": label}) + "\\n")
"""

_CHILD_PHASE_A = (
    _CHILD_PREAMBLE
    + """
from agenticx.runtime import AgentRuntime, ConfirmGate, agent_runtime
from agenticx.runtime.checkpoint import CheckpointStore
from agenticx.runtime.replay_ledger.recorder import recorder_for_session


class _ApproveGate(ConfirmGate):
    async def request_confirm(self, question, context=None):
        return True


class _FakeResponse:
    def __init__(self, content, tool_calls, finish_reason=""):
        self.content = content
        self.tool_calls = tool_calls
        self.finish_reason = finish_reason
        self.reasoning_content = ""


class _TwoStepStubLLM:
    def __init__(self):
        self.calls = 0

    def invoke(self, messages, **_kwargs):
        self.calls += 1
        if self.calls <= 2:
            return _FakeResponse(
                " ",
                [{
                    "id": "c%d" % self.calls,
                    "type": "function",
                    "function": {
                        "name": "todo_write",
                        "arguments": json.dumps(
                            {"todos": [{"content": "step %d" % self.calls, "status": "pending"}]}
                        ),
                    },
                }],
            )
        return _FakeResponse("done", [], finish_reason="stop")

    def stream(self, *_args, **_kwargs):
        if False:
            yield ""


TODO_WRITE_SPEC = [{
    "type": "function",
    "function": {
        "name": "todo_write",
        "description": "record a todo step",
        "parameters": {"type": "object", "properties": {}},
    },
}]


async def main():
    manager = make_manager()
    managed = manager.create(session_id=SID)
    manager._session_store._save_session_summary_sync(
        SID, "完成两步任务",
        {"execution_state": "running", "created_at": 1.0, "updated_at": 1.0},
    )

    async def marker_dispatch(name, arguments, session, **_kwargs):
        if name != "todo_write":
            return "ok"
        content = ""
        try:
            content = str(arguments["todos"][0]["content"])
        except Exception:
            content = ""
        label = "c2" if "2" in content else "c1"
        append_marker(label)
        if label == "c2":
            manager.incremental_persist(SID)
            print("READY", flush=True)
            await asyncio.sleep(3600)
        return "ok"

    agent_runtime.dispatch_tool_async = marker_dispatch
    runtime = AgentRuntime(
        _TwoStepStubLLM(),
        _ApproveGate(),
        checkpoint_store=CheckpointStore(),
        mid_turn_persist=lambda: manager.incremental_persist(SID),
        run_recorder=recorder_for_session(manager, SID, agent_id="meta"),
    )
    async for _event in runtime.run_turn(
        "完成两步任务", managed.studio_session, tools=TODO_WRITE_SPEC
    ):
        pass


asyncio.run(main())
"""
)

_CHILD_RESUME_SCRIPT = (
    _CHILD_PREAMBLE
    + """
from agenticx.llms.provider_resolver import ProviderResolver
from agenticx.runtime import agent_runtime


class _FakeResponse:
    def __init__(self, content, tool_calls, finish_reason=""):
        self.content = content
        self.tool_calls = tool_calls
        self.finish_reason = finish_reason
        self.reasoning_content = ""


class _FinalStubLLM:
    def invoke(self, messages, **_kwargs):
        record = os.environ.get("ED005_RECORD", "")
        if record:
            Path(record).write_text(
                json.dumps(messages, ensure_ascii=False, default=str),
                encoding="utf-8",
            )
        return _FakeResponse("全部完成", [], finish_reason="stop")

    def stream(self, *_args, **_kwargs):
        if False:
            yield ""


class _RaisingStubLLM:
    def invoke(self, messages, **_kwargs):
        raise RuntimeError("llm boom")

    def stream(self, *_args, **_kwargs):
        if False:
            yield ""
        raise RuntimeError("llm boom")


async def _marker_dispatch(name, arguments, session, **_kwargs):
    append_marker("unexpected:" + str(name))
    return "ok"


async def main():
    mode = os.environ.get("ED005_RESUME_MODE", "final")
    if mode == "resolve_raise":
        def _boom(cls, **_kw):
            raise RuntimeError("resolver boom")
        ProviderResolver.resolve = classmethod(_boom)
    elif mode == "llm_error":
        stub = _RaisingStubLLM()
        ProviderResolver.resolve = classmethod(lambda cls, **_kw: stub)
    else:
        stub = _FinalStubLLM()
        ProviderResolver.resolve = classmethod(lambda cls, **_kw: stub)
    agent_runtime.dispatch_tool_async = _marker_dispatch
    manager = make_manager()
    resumed = await manager.resume_interrupted_sessions()
    managed = manager.get(SID, touch=False)
    state = getattr(managed, "execution_state", None) if managed is not None else None
    print("ED005_RESULT " + json.dumps({"resumed": resumed, "execution_state": state}))


asyncio.run(main())
"""
)


_CHILD_RUNTIME_CASE = """
import asyncio
import json
import os
from types import SimpleNamespace

from agenticx.cli.studio import StudioSession
from agenticx.runtime import AgentRuntime, ConfirmGate
from agenticx.runtime.checkpoint import AgentCheckpoint, CheckpointStore

SID = "ed005-runtime-case"


class _ApproveGate(ConfirmGate):
    async def request_confirm(self, question, context=None):
        return True


def _final_response():
    return SimpleNamespace(
        content="done", tool_calls=[], finish_reason="stop", reasoning_content=""
    )


class _FinalStubLLM:
    def invoke(self, messages, **_kwargs):
        return _final_response()

    def stream(self, *_args, **_kwargs):
        if False:
            yield ""


class _StreamBreakLLM:
    def stream_with_tools(self, *_args, **_kwargs):
        yield {"type": "content", "text": "Received prefix."}
        raise ConnectionError("upstream gone")

    def invoke(self, *_args, **_kwargs):
        return _final_response()

    def stream(self, *_args, **_kwargs):
        yield {"type": "content", "text": "Received prefix."}
        raise ConnectionError("upstream gone")


class _RaisingLLM:
    def invoke(self, *_args, **_kwargs):
        raise RuntimeError("llm boom")

    def stream(self, *_args, **_kwargs):
        if False:
            yield ""


async def main():
    mode = os.environ["ED005_RUNTIME_CASE"]
    session = StudioSession()
    session.session_id = SID
    store = CheckpointStore()
    store.save(
        AgentCheckpoint(
            session_id=SID,
            turn_id="t-resume",
            run_id="r-resume",
            round_idx=1,
            status="in_progress",
            pending_tool_calls=[
                {"id": "c2", "type": "function",
                 "function": {"name": "todo_write", "arguments": "{}"}}
            ],
        )
    )
    if mode == "stream":
        llm = _StreamBreakLLM()
    elif mode in ("plain_error", "reentry_error"):
        llm = _RaisingLLM()
    else:
        llm = _FinalStubLLM()
    runtime = AgentRuntime(llm, _ApproveGate(), checkpoint_store=store)
    kwargs = {"resume_start_round": 2, "resume_turn_id": "t-resume"}
    if mode == "stop":
        kwargs["should_stop"] = lambda: True
    if mode == "plain_error":
        kwargs = {"resume_start_round": 1}
    if mode == "reentry_error":
        kwargs = {"resume_start_round": 1, "resume_turn_id": "t-resume", "resume_reentry": True}
    events = []
    async for event in runtime.run_turn("continue", session, **kwargs):
        data = event.data if isinstance(event.data, dict) else {}
        events.append({
            "type": event.type,
            "text": str(data.get("text", ""))[:40],
            "detector": data.get("detector"),
        })
    print("ED005_RUNTIME " + json.dumps(events))


asyncio.run(main())
"""

_CHILD_RETRY_TWICE = (
    _CHILD_PREAMBLE
    + """
from agenticx.llms.provider_resolver import ProviderResolver
from agenticx.runtime import agent_runtime


class _CountingRaisingLLM:
    def _count(self):
        with (ROOT / "invoke_count.txt").open("a", encoding="utf-8") as fh:
            fh.write("x\\n")

    def invoke(self, messages, **_kwargs):
        self._count()
        raise RuntimeError("llm boom")

    def stream(self, *_args, **_kwargs):
        if False:
            yield ""
        self._count()
        raise RuntimeError("llm boom")


async def _marker_dispatch(name, arguments, session, **_kwargs):
    return "ok"


async def main():
    stub = _CountingRaisingLLM()
    ProviderResolver.resolve = classmethod(lambda cls, **_kw: stub)
    agent_runtime.dispatch_tool_async = _marker_dispatch
    manager = make_manager()
    first = await manager.resume_interrupted_sessions()
    count_path = ROOT / "invoke_count.txt"
    after_first = (
        len(count_path.read_text(encoding="utf-8").splitlines())
        if count_path.exists() else 0
    )
    second = await manager.resume_interrupted_sessions()
    after_second = (
        len(count_path.read_text(encoding="utf-8").splitlines())
        if count_path.exists() else 0
    )
    print("ED005_TWICE " + json.dumps({
        "first": first, "second": second,
        "after_first": after_first, "after_second": after_second,
    }))


asyncio.run(main())
"""
)


_CHILD_PHASE_A_FIRST_ROUND = (
    _CHILD_PREAMBLE
    + """
from agenticx.runtime import AgentRuntime, ConfirmGate, agent_runtime
from agenticx.runtime.checkpoint import CheckpointStore
from agenticx.runtime.replay_ledger.recorder import recorder_for_session


class _ApproveGate(ConfirmGate):
    async def request_confirm(self, question, context=None):
        return True


class _FakeResponse:
    def __init__(self, content, tool_calls, finish_reason=""):
        self.content = content
        self.tool_calls = tool_calls
        self.finish_reason = finish_reason
        self.reasoning_content = ""


class _FirstRoundStubLLM:
    def invoke(self, messages, **_kwargs):
        return _FakeResponse(
            " ",
            [{
                "id": "c0",
                "type": "function",
                "function": {
                    "name": "todo_write",
                    "arguments": json.dumps(
                        {"todos": [{"content": "step 0", "status": "pending"}]}
                    ),
                },
            }],
        )

    def stream(self, *_args, **_kwargs):
        if False:
            yield ""


TODO_WRITE_SPEC = [{
    "type": "function",
    "function": {
        "name": "todo_write",
        "description": "record a todo step",
        "parameters": {"type": "object", "properties": {}},
    },
}]


async def main():
    manager = make_manager()
    managed = manager.create(session_id=SID)
    manager._session_store._save_session_summary_sync(
        SID, "完成一步任务",
        {"execution_state": "running", "created_at": 1.0, "updated_at": 1.0},
    )

    async def marker_dispatch(name, arguments, session, **_kwargs):
        if name == "todo_write":
            append_marker("c0")
            manager.incremental_persist(SID)
            print("READY", flush=True)
            await asyncio.sleep(3600)
        return "ok"

    agent_runtime.dispatch_tool_async = marker_dispatch
    runtime = AgentRuntime(
        _FirstRoundStubLLM(),
        _ApproveGate(),
        checkpoint_store=CheckpointStore(),
        mid_turn_persist=lambda: manager.incremental_persist(SID),
        run_recorder=recorder_for_session(manager, SID, agent_id="meta"),
    )
    async for _event in runtime.run_turn(
        "完成一步任务", managed.studio_session, tools=TODO_WRITE_SPEC
    ):
        pass


asyncio.run(main())
"""
)

_CHILD_MARKER_RACE = (
    _CHILD_PREAMBLE
    + """
from agenticx.runtime.checkpoint import AgentCheckpoint, CheckpointStore


def _checkpoint(turn_id, run_id, round_idx):
    return AgentCheckpoint(
        session_id=SID,
        turn_id=turn_id,
        run_id=run_id,
        round_idx=round_idx,
        status="in_progress",
        pending_tool_calls=[],
    )


async def main():
    mode = os.environ["ED005_RACE_MODE"]
    manager = make_manager()
    manager.create(session_id=SID)
    manager._session_store._save_session_summary_sync(
        SID, "种子任务",
        {"execution_state": "running", "created_at": 1.0, "updated_at": 1.0},
    )
    store = CheckpointStore()
    store.save(_checkpoint("t-old", "r-old", 1))

    async def _runner(session_id, managed, checkpoint):
        if mode == "new_turn":
            store.save(_checkpoint("t-new", "r-new", 3))
            return False
        if mode == "new_turn_raise":
            store.save(_checkpoint("t-new", "r-new", 3))
            raise RuntimeError("runner boom")
        store.clear(session_id)
        return False

    resumed = await manager.resume_interrupted_sessions(runtime_runner=_runner)
    print("ED005_MARKER " + json.dumps({"mode": mode, "resumed": resumed}))


asyncio.run(main())
"""
)


# ---------------------------------------------------------------------------
# Parent helpers: env, spawning, reaping (own children only)
# ---------------------------------------------------------------------------


def _child_env(tmp_path: Path, **extra: str) -> dict:
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.endswith(("_API_KEY", "_ACCESS_TOKEN"))
    }
    env.pop("AGX_HA_MODE", None)
    env.pop("AGX_STORAGE_BACKEND", None)
    env.pop("AGX_RESUME_FROM_LEDGER", None)
    env.pop("AGX_RESUME_INTERRUPTED", None)
    env.update(
        {
            "HOME": str(tmp_path / "home"),
            "AGX_HOME": str(tmp_path / ".agenticx"),
            "ED005_ROOT": str(tmp_path),
            "PYTHONPATH": str(REPO_ROOT)
            + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""),
        }
    )
    env.update(extra)
    return env


def _reap(children: list) -> None:
    for child in children:
        try:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=10)
        except Exception:
            pass


def _read_ready(child) -> str:
    lines: list = []
    done = threading.Event()

    def _reader():
        try:
            for line in child.stdout:
                lines.append(line)
                if line.startswith("READY"):
                    break
        finally:
            done.set()

    thread = threading.Thread(target=_reader, daemon=True)
    thread.start()
    done.wait(timeout=60)
    for line in lines:
        if line.startswith("READY"):
            return line.strip()
    return "EOF_OR_TIMEOUT:" + (lines[-1].strip() if lines else "")


def _parse_result(stdout: str) -> dict:
    for line in stdout.splitlines():
        if line.startswith("ED005_RESULT "):
            try:
                return json.loads(line[len("ED005_RESULT "):])
            except Exception:
                return {"raw": line}
    return {}


def _run_resume_child(tmp_path: Path, children: list, mode: str, record_name: str) -> dict:
    record = tmp_path / record_name
    env = _child_env(
        tmp_path,
        AGX_RESUME_INTERRUPTED="1",
        ED005_RESUME_MODE=mode,
        ED005_RECORD=str(record),
    )
    child = subprocess.Popen(
        [sys.executable, "-c", _CHILD_RESUME_SCRIPT],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    children.append(child)
    timed_out = False
    try:
        stdout, stderr = child.communicate(timeout=120)
    except subprocess.TimeoutExpired:
        timed_out = True
        child.kill()
        stdout, stderr = child.communicate(timeout=10)
    result = _parse_result(stdout)
    messages = None
    if record.exists():
        try:
            messages = json.loads(record.read_text(encoding="utf-8"))
        except Exception:
            messages = None
    return {
        "mode": mode,
        "returncode": child.returncode,
        "timed_out": timed_out,
        "resumed": result.get("resumed"),
        "execution_state": result.get("execution_state"),
        "stderr_tail": [ln for ln in stderr.splitlines() if ln.strip()][-5:],
        "messages": messages,
    }


def _phase_a_kill(tmp_path: Path, children: list, script: str | None = None) -> dict:
    env = _child_env(tmp_path)
    child = subprocess.Popen(
        [sys.executable, "-c", script or _CHILD_PHASE_A],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    children.append(child)
    ready = _read_ready(child)
    snapshot = _disk_snapshot(tmp_path)
    snapshot["ready_line"] = ready
    if child.poll() is None:
        child.send_signal(signal.SIGKILL)
    try:
        child.wait(timeout=10)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait(timeout=10)
    snapshot["returncode"] = child.returncode
    snapshot["markers"] = _markers(tmp_path)
    snapshot["agent_state_raw"] = _agent_state_raw(tmp_path)
    return snapshot


def _agent_state_raw(tmp_path: Path):
    path = tmp_path / ".agenticx" / "sessions" / SID / "agent_state.json"
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if isinstance(data, dict):
        return data.get("checkpoint")
    return None


def _markers(tmp_path: Path) -> list:
    path = tmp_path / "tool_calls.jsonl"
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            try:
                out.append(json.loads(line).get("call_id"))
            except Exception:
                out.append("unparsable")
    return out


def _checkpoint_fields(tmp_path: Path):
    cp = _agent_state_raw(tmp_path)
    if not isinstance(cp, dict):
        return None
    return {
        "turn_id": cp.get("turn_id"),
        "run_id": cp.get("run_id"),
        "round_idx": cp.get("round_idx"),
        "pending_ids": [
            str(c.get("id"))
            for c in (cp.get("pending_tool_calls") or [])
            if isinstance(c, dict)
        ],
        "status": cp.get("status"),
    }


def _summary_state(tmp_path: Path):
    from agenticx.memory.session_store import SessionStore

    store = SessionStore(tmp_path / "sessions.sqlite")
    try:
        for row in store._list_latest_sessions_sync(limit=0):
            if str(row.get("session_id", "")).strip() == SID:
                meta = row.get("metadata") or {}
                return meta.get("execution_state") if isinstance(meta, dict) else None
    except Exception:
        return "unreadable"
    return None


def _ledger_obs(tmp_path: Path) -> dict:
    from agenticx.runtime.replay_ledger.store import ReplayLedgerStore

    store = ReplayLedgerStore(tmp_path / ".agenticx" / "sessions")
    runs = []
    for run in store.list_runs(SID):
        events, _ = store.read_events(run.run_id)
        runs.append(
            {
                "run_id_tail": str(run.run_id)[-6:],
                "status": getattr(run, "status", None),
                "types": [e.type for e in events],
                "round_started_round_idx": [
                    e.round_idx for e in events if e.type == "round_started"
                ],
            }
        )
    return {"runs": runs}


def _disk_snapshot(tmp_path: Path) -> dict:
    return {
        "checkpoint": _checkpoint_fields(tmp_path),
        "summary_state": _summary_state(tmp_path),
        "markers": _markers(tmp_path),
    }


def _pairing(messages) -> dict:
    tool_ids, answered = set(), set()
    c2_rows = []
    c1_contents = []
    if isinstance(messages, list):
        for msg in messages:
            if not isinstance(msg, dict):
                continue
            if msg.get("role") == "assistant":
                for call in msg.get("tool_calls") or []:
                    tool_ids.add(str(call.get("id", "")))
            if msg.get("role") == "tool":
                cid = str(msg.get("tool_call_id", ""))
                answered.add(cid)
                if cid == "c2":
                    c2_rows.append(str(msg.get("content", ""))[:40])
                if cid == "c1":
                    c1_contents.append(str(msg.get("content", ""))[:40])
    return {
        "dangling": sorted(tool_ids - answered),
        "c2_rows": c2_rows,
        "c1_contents": c1_contents,
    }


# ---------------------------------------------------------------------------
# Tests: observations are fully collected (A/B/C) before any assertion
# ---------------------------------------------------------------------------


def test_sigkill_restart_resumes_without_reexecuting_tools(tmp_path: Path) -> None:
    children: list = []
    try:
        snap = _phase_a_kill(tmp_path, children)
        obs_b = _run_resume_child(tmp_path, children, "final", "b_messages.json")
        obs = {
            "phase_a": snap,
            "phase_b_resumed": obs_b["resumed"],
            "phase_b_state": obs_b["execution_state"],
            "phase_b_rc": obs_b["returncode"],
            "phase_b_stderr_tail": obs_b["stderr_tail"],
            "pairing_b": _pairing(obs_b["messages"]),
            "checkpoint_after_b": _checkpoint_fields(tmp_path),
            "summary_after_b": _summary_state(tmp_path),
            "markers_final": _markers(tmp_path),
            "ledger": _ledger_obs(tmp_path),
        }
    finally:
        _reap(children)

    assert snap["ready_line"] == "READY", obs
    assert snap["returncode"] == -signal.SIGKILL, obs
    assert snap["checkpoint"] is not None and snap["checkpoint"]["round_idx"] == 1, obs
    assert snap["checkpoint"]["pending_ids"] == ["c2"], obs
    assert snap["markers"] == ["c1", "c2"], obs
    assert obs_b["resumed"] == [SID], obs
    assert obs_b["execution_state"] == "idle", obs
    assert obs["pairing_b"]["dangling"] == [], obs
    assert obs["pairing_b"]["c1_contents"] == ["ok"], obs
    assert len(obs["pairing_b"]["c2_rows"]) == 1 and obs["pairing_b"]["c2_rows"][0].startswith(
        "[中断] 该工具调用已经发出"
    ), obs
    assert obs["markers_final"] == ["c1", "c2"], obs
    assert obs["checkpoint_after_b"] is None, obs
    assert obs["summary_after_b"] == "idle", obs
    flat_types = [t for run in obs["ledger"]["runs"] for t in run["types"]]
    assert "run_resumed" in flat_types, obs
    assert any(
        2 in run["round_started_round_idx"] for run in obs["ledger"]["runs"]
    ), obs
    assert any(run["status"] == "completed" for run in obs["ledger"]["runs"]), obs


def test_resume_exception_keeps_recoverable_checkpoint(tmp_path: Path) -> None:
    children: list = []
    try:
        snap = _phase_a_kill(tmp_path, children)
        obs_b = _run_resume_child(tmp_path, children, "resolve_raise", "b_messages.json")
        cp_after_b = _checkpoint_fields(tmp_path)
        obs_c = _run_resume_child(tmp_path, children, "final", "c_messages.json")
        obs = {
            "phase_a_checkpoint": snap["checkpoint"],
            "phase_b_resumed": obs_b["resumed"],
            "phase_b_state": obs_b["execution_state"],
            "phase_b_rc": obs_b["returncode"],
            "phase_b_stderr_tail": obs_b["stderr_tail"],
            "checkpoint_after_b": cp_after_b,
            "summary_after_b": _summary_state(tmp_path),
            "phase_c_resumed": obs_c["resumed"],
            "phase_c_state": obs_c["execution_state"],
            "phase_c_rc": obs_c["returncode"],
            "phase_c_stderr_tail": obs_c["stderr_tail"],
            "pairing_c": _pairing(obs_c["messages"]),
            "checkpoint_after_c": _checkpoint_fields(tmp_path),
            "summary_after_c": _summary_state(tmp_path),
            "markers_final": _markers(tmp_path),
        }
    finally:
        _reap(children)

    assert snap["ready_line"] == "READY" and snap["returncode"] == -signal.SIGKILL, obs
    assert obs_b["resumed"] == [], obs
    assert obs_b["execution_state"] == "interrupted", obs
    assert cp_after_b is not None, obs
    assert cp_after_b["turn_id"] == snap["checkpoint"]["turn_id"], obs
    assert cp_after_b["run_id"] == snap["checkpoint"]["run_id"], obs
    assert cp_after_b["round_idx"] == snap["checkpoint"]["round_idx"], obs
    assert cp_after_b["pending_ids"] == ["c2"], obs
    assert obs_c["resumed"] == [SID], obs
    assert obs["pairing_c"]["dangling"] == [], obs
    assert obs["markers_final"] == ["c1", "c2"], obs
    assert obs["checkpoint_after_c"] is None, obs
    assert obs["summary_after_c"] == "idle", obs


def test_resume_error_exhaustion_keeps_recoverable_checkpoint(tmp_path: Path) -> None:
    children: list = []
    try:
        snap = _phase_a_kill(tmp_path, children)
        obs_b = _run_resume_child(tmp_path, children, "llm_error", "b_messages.json")
        cp_after_b = _checkpoint_fields(tmp_path)
        obs_c = _run_resume_child(tmp_path, children, "final", "c_messages.json")
        obs = {
            "phase_a_checkpoint": snap["checkpoint"],
            "phase_b_resumed": obs_b["resumed"],
            "phase_b_state": obs_b["execution_state"],
            "phase_b_rc": obs_b["returncode"],
            "phase_b_stderr_tail": obs_b["stderr_tail"],
            "checkpoint_after_b": cp_after_b,
            "summary_after_b": _summary_state(tmp_path),
            "phase_c_resumed": obs_c["resumed"],
            "phase_c_state": obs_c["execution_state"],
            "phase_c_rc": obs_c["returncode"],
            "phase_c_stderr_tail": obs_c["stderr_tail"],
            "pairing_c": _pairing(obs_c["messages"]),
            "checkpoint_after_c": _checkpoint_fields(tmp_path),
            "summary_after_c": _summary_state(tmp_path),
            "markers_final": _markers(tmp_path),
            "ledger": _ledger_obs(tmp_path),
        }
    finally:
        _reap(children)

    assert snap["ready_line"] == "READY" and snap["returncode"] == -signal.SIGKILL, obs
    assert obs_b["resumed"] == [], obs
    assert obs_b["execution_state"] == "interrupted", obs
    assert cp_after_b is not None, obs
    assert cp_after_b["turn_id"] == snap["checkpoint"]["turn_id"], obs
    assert cp_after_b["run_id"] == snap["checkpoint"]["run_id"], obs
    assert cp_after_b["round_idx"] == snap["checkpoint"]["round_idx"], obs
    assert obs_c["resumed"] == [SID], obs
    assert obs["pairing_c"]["dangling"] == [], obs
    assert len(obs["pairing_c"]["c2_rows"]) == 1, obs
    assert obs["markers_final"] == ["c1", "c2"], obs
    assert obs["checkpoint_after_c"] is None, obs
    assert obs["summary_after_c"] == "idle", obs


def _seeded_root(
    base: Path,
    *,
    checkpoint: dict,
    marker,
    summary_state: str = "interrupted",
) -> Path:
    from agenticx.memory.session_store import SessionStore

    session_dir = base / ".agenticx" / "sessions" / SID
    session_dir.mkdir(parents=True, exist_ok=True)
    doc: dict = {"checkpoint": checkpoint}
    if marker is not None:
        doc["resume_retry"] = marker
    (session_dir / "agent_state.json").write_text(
        json.dumps(doc), encoding="utf-8"
    )
    (session_dir / "agent_messages.json").write_text(
        json.dumps([{"role": "user", "content": "种子任务"}]),
        encoding="utf-8",
    )
    (session_dir / "messages.json").write_text(
        json.dumps([{"role": "user", "content": "种子任务"}]),
        encoding="utf-8",
    )
    store = SessionStore(base / "sessions.sqlite")
    store._save_session_summary_sync(
        SID, "种子任务",
        {"execution_state": summary_state, "created_at": 1.0, "updated_at": 1.0},
    )
    return base


def _seed_checkpoint(turn_id="t-neg", run_id="r-neg", status="in_progress") -> dict:
    return {
        "session_id": SID,
        "turn_id": turn_id,
        "run_id": run_id,
        "round_idx": 1,
        "status": status,
        "pending_tool_calls": [],
        "confirm_state": None,
        "created_at": 1.0,
        "updated_at": 1.0,
    }


def test_retry_marker_negative_cases(tmp_path: Path) -> None:
    good_marker = {"turn_id": "t-neg", "run_id": "r-neg", "round_idx": 1}
    cases = {
        "control_match": (_seed_checkpoint(), dict(good_marker), True),
        "turn_mismatch": (
            _seed_checkpoint(),
            {"turn_id": "t-other", "run_id": "r-neg", "round_idx": 1},
            False,
        ),
        "run_mismatch": (
            _seed_checkpoint(),
            {"turn_id": "t-neg", "run_id": "r-other", "round_idx": 1},
            False,
        ),
        "completed_checkpoint": (
            _seed_checkpoint(status="completed"),
            dict(good_marker),
            False,
        ),
        "no_marker": (_seed_checkpoint(), None, False),
        "new_turn_checkpoint": (
            _seed_checkpoint(turn_id="t-new", run_id="r-new"),
            dict(good_marker),
            False,
        ),
    }
    obs: dict = {}
    children: list = []
    try:
        for name, (checkpoint, marker, _expect_resumed) in cases.items():
            base = _seeded_root(
                tmp_path / name, checkpoint=checkpoint, marker=marker
            )
            child_obs = _run_resume_child(base, children, "final", "record.json")
            obs[name] = {
                "resumed": child_obs["resumed"],
                "returncode": child_obs["returncode"],
                "record_exists": (base / "record.json").exists(),
                "stderr_tail": child_obs["stderr_tail"],
            }
    finally:
        _reap(children)

    for name, (_checkpoint, _marker, expect_resumed) in cases.items():
        if expect_resumed:
            assert obs[name]["resumed"] == [SID], obs
            assert obs[name]["record_exists"] is True, obs
        else:
            assert obs[name]["resumed"] == [], obs
            assert obs[name]["record_exists"] is False, obs


def test_retry_marker_attempted_once_per_process(tmp_path: Path) -> None:
    children: list = []
    try:
        snap = _phase_a_kill(tmp_path, children)
        env = _child_env(
            tmp_path,
            AGX_RESUME_INTERRUPTED="1",
            ED005_RESUME_MODE="llm_error",
        )
        child = subprocess.Popen(
            [sys.executable, "-c", _CHILD_RETRY_TWICE],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        children.append(child)
        stdout, stderr = child.communicate(timeout=120)
        twice = {}
        for line in stdout.splitlines():
            if line.startswith("ED005_TWICE "):
                twice = json.loads(line[len("ED005_TWICE "):])
        cp_after_twice = _checkpoint_fields(tmp_path)
        raw_doc = None
        state_path = tmp_path / ".agenticx" / "sessions" / SID / "agent_state.json"
        if state_path.exists():
            raw_doc = json.loads(state_path.read_text(encoding="utf-8"))
        obs_c = _run_resume_child(tmp_path, children, "final", "c_messages.json")
        obs = {
            "phase_a": {k: snap[k] for k in ("ready_line", "returncode", "checkpoint")},
            "twice": twice,
            "twice_rc": child.returncode,
            "twice_stderr_tail": [ln for ln in stderr.splitlines() if ln.strip()][-5:],
            "checkpoint_after_twice": cp_after_twice,
            "marker_after_twice": (
                raw_doc.get("resume_retry") if isinstance(raw_doc, dict) else None
            ),
            "phase_c_resumed": obs_c["resumed"],
            "pairing_c": _pairing(obs_c["messages"]),
            "markers_final": _markers(tmp_path),
        }
    finally:
        _reap(children)

    assert snap["ready_line"] == "READY" and snap["returncode"] == -signal.SIGKILL, obs
    assert twice.get("first") == [], obs
    assert twice.get("second") == [], obs
    assert twice.get("after_first", 0) >= 1, obs
    assert twice.get("after_second") == twice.get("after_first"), obs
    assert cp_after_twice is not None, obs
    assert obs["marker_after_twice"] is not None, obs
    assert obs["marker_after_twice"]["turn_id"] == cp_after_twice["turn_id"], obs
    assert obs_c["resumed"] == [SID], obs
    assert obs["pairing_c"]["dangling"] == [], obs
    assert obs["markers_final"] == ["c1", "c2"], obs


def test_resume_stop_and_stream_clear_checkpoint(tmp_path: Path) -> None:
    obs: dict = {}
    children: list = []
    try:
        for mode in ("stop", "stream"):
            base = tmp_path / mode
            env = _child_env(base, ED005_RUNTIME_CASE=mode)
            child = subprocess.Popen(
                [sys.executable, "-c", _CHILD_RUNTIME_CASE],
                cwd=str(REPO_ROOT),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            children.append(child)
            stdout, stderr = child.communicate(timeout=120)
            events = []
            for line in stdout.splitlines():
                if line.startswith("ED005_RUNTIME "):
                    events = json.loads(line[len("ED005_RUNTIME "):])
            state_path = (
                base / ".agenticx" / "sessions" / "ed005-runtime-case"
                / "agent_state.json"
            )
            raw_doc = (
                json.loads(state_path.read_text(encoding="utf-8"))
                if state_path.exists()
                else None
            )
            obs[mode] = {
                "returncode": child.returncode,
                "events": events,
                "raw_doc": raw_doc,
                "stderr_tail": [ln for ln in stderr.splitlines() if ln.strip()][-5:],
            }
    finally:
        _reap(children)

    for mode in ("stop", "stream"):
        case = obs[mode]
        assert case["returncode"] == 0, obs
        assert not any(e["type"] == "final" for e in case["events"]), obs
        # Checkpoint cleared and no retry marker survives either semantics.
        assert case["raw_doc"] in (None, {}), obs
    assert any(
        e["type"] == "error" and e["text"].startswith("已中断当前生成")
        for e in obs["stop"]["events"]
    ), obs
    assert any(
        e["type"] == "error" and e["detector"] == "stream_interrupted"
        for e in obs["stream"]["events"]
    ), obs


def _run_script_child(tmp_path: Path, children: list, script: str, **extra: str) -> dict:
    env = _child_env(tmp_path, **extra)
    child = subprocess.Popen(
        [sys.executable, "-c", script],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    children.append(child)
    stdout, stderr = child.communicate(timeout=120)
    return {
        "returncode": child.returncode,
        "stdout": stdout,
        "stderr_tail": [ln for ln in stderr.splitlines() if ln.strip()][-5:],
    }


def _raw_state_doc(base: Path):
    path = base / ".agenticx" / "sessions" / SID / "agent_state.json"
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def test_retry_marker_never_tags_other_turn(tmp_path: Path) -> None:
    obs: dict = {}
    children: list = []
    try:
        for mode in ("new_turn", "new_turn_raise", "cleared"):
            base = tmp_path / mode
            run = _run_script_child(
                base,
                children,
                _CHILD_MARKER_RACE,
                AGX_RESUME_INTERRUPTED="1",
                ED005_RACE_MODE=mode,
            )
            doc = _raw_state_doc(base)
            obs[mode] = {
                "returncode": run["returncode"],
                "stdout_tail": run["stdout"].strip().splitlines()[-1:]
                if run["stdout"].strip()
                else [],
                "stderr_tail": run["stderr_tail"],
                "doc_checkpoint_turn": (
                    (doc or {}).get("checkpoint", {}).get("turn_id")
                    if isinstance(doc, dict)
                    else None
                ),
                "doc_has_marker": isinstance(doc, dict) and "resume_retry" in doc,
                "doc": doc,
            }
    finally:
        _reap(children)

    for mode in ("new_turn", "new_turn_raise"):
        assert obs[mode]["returncode"] == 0, obs
        assert obs[mode]["doc_checkpoint_turn"] == "t-new", obs
        assert obs[mode]["doc_has_marker"] is False, obs
    assert obs["cleared"]["returncode"] == 0, obs
    assert obs["cleared"]["doc"] in (None, {}), obs


def test_retry_anchor_mismatch_skips(tmp_path: Path) -> None:
    from agenticx.cli.studio import StudioSession
    from agenticx.runtime.events import RuntimeEvent
    from agenticx.runtime.replay_ledger.recorder import ReplayLedgerRecorder
    from agenticx.runtime.replay_ledger.store import ReplayLedgerStore

    good_marker = {"turn_id": "t-neg", "run_id": "r-neg", "round_idx": 1}
    cp_no_run = _seed_checkpoint()
    del cp_no_run["run_id"]
    marker_no_run = {"turn_id": "t-neg", "round_idx": 1}
    cases = {
        "ledger_other_task": (_seed_checkpoint(), dict(good_marker), True),
        "run_missing_in_checkpoint": (cp_no_run, dict(good_marker), False),
        "run_missing_in_marker": (_seed_checkpoint(), marker_no_run, False),
    }
    obs: dict = {}
    children: list = []
    try:
        for name, (checkpoint, marker, with_ledger) in cases.items():
            base = _seeded_root(
                tmp_path / name, checkpoint=checkpoint, marker=marker
            )
            if with_ledger:
                store = ReplayLedgerStore(base / ".agenticx" / "sessions")
                recorder = ReplayLedgerRecorder(
                    store=store,
                    session_id=SID,
                    agent_id="meta",
                    provider="test",
                    model="test-model",
                )
                recorder.start_turn(turn_id="t-ledger", user_input="别的任务")
                recorder.observe(
                    RuntimeEvent("round_start", {"round": 5}),
                    session=StudioSession(),
                    round_idx=5,
                )
            child_obs = _run_resume_child(base, children, "final", "record.json")
            obs[name] = {
                "resumed": child_obs["resumed"],
                "returncode": child_obs["returncode"],
                "record_exists": (base / "record.json").exists(),
                "stderr_tail": child_obs["stderr_tail"],
            }
    finally:
        _reap(children)

    for name in cases:
        assert obs[name]["resumed"] == [], obs
        assert obs[name]["record_exists"] is False, obs


def test_resume_error_at_first_round_retries_next_startup(tmp_path: Path) -> None:
    children: list = []
    try:
        snap = _phase_a_kill(
            tmp_path, children, script=_CHILD_PHASE_A_FIRST_ROUND
        )
        obs_b = _run_resume_child(tmp_path, children, "llm_error", "b_messages.json")
        cp_after_b = _checkpoint_fields(tmp_path)
        raw_after_b = _raw_state_doc(tmp_path)
        obs_c = _run_resume_child(tmp_path, children, "final", "c_messages.json")
        obs = {
            "phase_a": snap,
            "phase_b_resumed": obs_b["resumed"],
            "phase_b_state": obs_b["execution_state"],
            "phase_b_stderr_tail": obs_b["stderr_tail"],
            "checkpoint_after_b": cp_after_b,
            "marker_after_b": (
                raw_after_b.get("resume_retry") if isinstance(raw_after_b, dict) else None
            ),
            "phase_c_resumed": obs_c["resumed"],
            "pairing_c": _pairing(obs_c["messages"]),
            "checkpoint_after_c": _checkpoint_fields(tmp_path),
            "summary_after_c": _summary_state(tmp_path),
            "markers_final": _markers(tmp_path),
            "ledger": _ledger_obs(tmp_path),
        }
    finally:
        _reap(children)

    assert snap["ready_line"] == "READY" and snap["returncode"] == -signal.SIGKILL, obs
    assert snap["checkpoint"] is not None and snap["checkpoint"]["round_idx"] == 0, obs
    assert snap["checkpoint"]["pending_ids"] == ["c0"], obs
    assert snap["markers"] == ["c0"], obs
    assert obs_b["resumed"] == [], obs
    assert obs_b["execution_state"] == "interrupted", obs
    assert cp_after_b is not None and cp_after_b["round_idx"] == 0, obs
    assert cp_after_b["turn_id"] == snap["checkpoint"]["turn_id"], obs
    assert obs["marker_after_b"] is not None, obs
    assert obs_c["resumed"] == [SID], obs
    assert obs["pairing_c"]["dangling"] == [], obs
    assert len(obs["pairing_c"]["c2_rows"]) == 0 and obs["markers_final"] == ["c0"], obs
    assert obs["checkpoint_after_c"] is None, obs
    assert obs["summary_after_c"] == "idle", obs


def test_resume_reentry_flag_first_round_error_retention(tmp_path: Path) -> None:
    obs: dict = {}
    children: list = []
    try:
        for mode in ("plain_error", "reentry_error"):
            base = tmp_path / mode
            run = _run_script_child(base, children, _CHILD_RUNTIME_CASE, ED005_RUNTIME_CASE=mode)
            events = []
            for line in run["stdout"].splitlines():
                if line.startswith("ED005_RUNTIME "):
                    events = json.loads(line[len("ED005_RUNTIME "):])
            state_path = (
                base / ".agenticx" / "sessions" / "ed005-runtime-case"
                / "agent_state.json"
            )
            raw_doc = (
                json.loads(state_path.read_text(encoding="utf-8"))
                if state_path.exists()
                else None
            )
            obs[mode] = {
                "returncode": run["returncode"],
                "events": events,
                "raw_doc": raw_doc,
                "stderr_tail": run["stderr_tail"],
            }
    finally:
        _reap(children)

    assert obs["plain_error"]["returncode"] == 0, obs
    assert any(e["type"] == "error" for e in obs["plain_error"]["events"]), obs
    assert obs["plain_error"]["raw_doc"] in (None, {}), obs
    assert obs["reentry_error"]["returncode"] == 0, obs
    assert any(e["type"] == "error" for e in obs["reentry_error"]["events"]), obs
    retained = obs["reentry_error"]["raw_doc"]
    assert isinstance(retained, dict) and isinstance(retained.get("checkpoint"), dict), obs
    assert retained["checkpoint"]["round_idx"] == 0, obs
    assert retained["checkpoint"]["turn_id"] == "t-resume", obs
