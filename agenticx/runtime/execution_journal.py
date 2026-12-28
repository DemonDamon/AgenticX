#!/usr/bin/env python3
"""Per-execution journal for background commands.

The directory is created once. A later start with the same id does not
launch another process. A dead launcher without result.json stays unknown.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

BASH_JOURNAL_WRITER_FLAG = "--internal-bash-journal-writer"


def execution_dir(root: str | Path, execution_id: str) -> Path:
    # The source writer runs this file with -I -S; only host-side path resolution
    # needs the package import. Keep the isolated writer standard-library-only.
    from agenticx.studio.path_guard import safe_join_under

    safe = str(execution_id or "").strip()
    if not safe or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in safe):
        raise ValueError("invalid execution id")
    return safe_join_under(root, safe)


def begin_execution(root: str | Path, execution_id: str, request: dict[str, Any]) -> Path | None:
    """Create the journal. Return None when this id was already admitted."""
    path = execution_dir(root, execution_id)
    try:
        path.mkdir(parents=True)
    except FileExistsError:
        current = _read_json(path / "request.json")
        if current != request:
            raise ValueError("execution_request_conflict")
        return None
    _write_json(path / "request.json", request)
    return path


def write_launcher(path: Path, pid: int, start_identity: str | None = None) -> None:
    identity = start_identity if start_identity is not None else capture_start_identity(pid)
    _write_json(path / "launcher.json", {"pid": pid, "start_identity": identity})


def write_result(path: Path, state: str, exit_code: int | None) -> None:
    _write_json(path / "result.json", {"state": state, "exit_code": exit_code, "finished_at": time.time()})


def supports_bash_journal_writer() -> bool:
    """Source supports POSIX; the bundled entrypoint is enabled only on macOS."""
    if getattr(sys, "frozen", False):
        return sys.platform == "darwin" and Path(sys.executable).name == "agx-server"
    return (sys.platform == "darwin" or sys.platform.startswith("linux")) and Path(__file__).is_file()


def _bash_writer_argv(path: Path, control_fd: int) -> list[str]:
    args = [str(path.resolve()), str(control_fd)]
    if getattr(sys, "frozen", False):
        return [sys.executable, BASH_JOURNAL_WRITER_FLAG, *args]
    return [sys.executable, "-I", "-S", str(Path(__file__).resolve()), *args]


def run_bundled_bash_journal_writer(args: list[str]) -> int:
    """Enter the same private socket protocol without starting Studio."""
    if len(args) != 2:
        return 2
    try:
        control_fd = int(args[1])
        if control_fd < 3:
            return 2
        _run_bash_journal_writer(Path(args[0]), control_fd)
    except (OSError, ValueError):
        return 2
    return 0


async def start_bash_journal_writer(
    path: Path, argv: list[str], cwd: str | None, env: dict[str, str] | None,
) -> tuple[asyncio.subprocess.Process, asyncio.StreamWriter]:
    """Start a supervisor with separate live stdin and private launch/stop channel."""
    parent, child = socket.socketpair()
    control = None
    process = None
    try:
        reader, control = await asyncio.open_connection(sock=parent)
        process = await asyncio.create_subprocess_exec(
            *_bash_writer_argv(path, child.fileno()),
            env={**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"} if getattr(sys, "frozen", False) else None,
            pass_fds=(child.fileno(),),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        child.close()
        # Only the approved command receives the prepared environment, not the
        # unsandboxed supervisor. Do not write environment values to the journal.
        config = {"argv": argv, "cwd": cwd, "env": dict(os.environ) if env is None else env}
        control.write(json.dumps(config).encode("ascii") + b"\n")
        await control.drain()
        reply = await reader.readline()
        if not reply:
            raise RuntimeError("execution writer exited without acknowledging launch")
        message = json.loads(reply)
        if message.get("error"):
            raise RuntimeError(message["error"])
        return process, control
    except BaseException:
        if control is not None:
            control.close()
        else:
            parent.close()
        if process is not None and process.stdin is not None:
            process.stdin.close()
        # The request may already have reached the supervisor. Never retry it.
        raise
    finally:
        child.close()


def _relay_bash_stop(channel: socket.socket, process: subprocess.Popen) -> None:
    """Forward stop to our own child; loss of the host is not a stop request."""
    try:
        while request := channel.recv(1):
            if request == b"K":
                process.kill()
            elif request == b"T":
                process.terminate()
    except OSError:
        pass


def _run_bash_journal_writer(path: Path, control_fd: int) -> None:
    """Own the command output pipes and result independently of the Studio host."""
    with socket.socket(fileno=control_fd) as control:
        with control.makefile("rb") as stream:
            request = stream.readline()
        if not request:
            return
        config = json.loads(request)
        try:
            write_launcher(path, os.getpid())
            fd = os.open(path / "output.log", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            output = os.fdopen(fd, "wb", buffering=0)
        except OSError as exc:
            _report_bash_launch_failure(path, control, exc)
            return
        with output:
            try:
                # Pass a pipe, not an open journal file, across the sandbox boundary.
                process = subprocess.Popen(
                    config["argv"], cwd=config["cwd"], env=config["env"],
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                )
            except (OSError, ValueError) as exc:
                _report_bash_launch_failure(path, control, exc)
                return
            _send_bash_writer_reply(control, {})
            threading.Thread(target=_relay_bash_stop, args=(control, process), daemon=True).start()
            assert process.stdout is not None
            with process.stdout:
                while chunk := process.stdout.read1(65536):
                    remaining = memoryview(chunk)
                    while remaining:
                        remaining = remaining[output.write(remaining):]
            exit_code = process.wait()
            os.fsync(output.fileno())
        write_result(path, "succeeded" if exit_code == 0 else "failed", exit_code)


def _report_bash_launch_failure(path: Path, control: socket.socket, exc: Exception) -> None:
    try:
        write_result(path, "failed", None)
    finally:
        _send_bash_writer_reply(control, {"error": str(exc)[:2048]})


def _send_bash_writer_reply(control: socket.socket, reply: dict[str, Any]) -> None:
    try:
        control.sendall(json.dumps(reply).encode("ascii") + b"\n")
    except OSError:
        # Once the command has been launched, a dead host must not abort it.
        pass


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    finally:
        Path(tmp_name).unlink(missing_ok=True)


def query_execution(root: str | Path, execution_id: str) -> dict[str, Any]:
    """Return running, a terminal state, or unknown. Never implies a rerun."""
    path = execution_dir(root, execution_id)
    if not path.exists():
        return {"state": "not_found"}
    result = path / "result.json"
    if result.exists():
        try:
            data = json.loads(result.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {"state": "unknown"}
        return data if isinstance(data, dict) else {"state": "unknown"}
    launcher = path / "launcher.json"
    if not launcher.exists():
        return {"state": "unknown"}
    try:
        payload = json.loads(launcher.read_text(encoding="utf-8"))
        pid = int(payload.get("pid") or 0)
        identity = payload.get("start_identity")
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return {"state": "unknown"}
    if not isinstance(identity, str) or not identity:
        return {"state": "unknown"}
    if pid > 0 and _pid_alive(pid) and capture_start_identity(pid) == identity:
        return {"state": "running", "pid": pid}
    return {"state": "unknown"}


def capture_start_identity(pid: int) -> str | None:
    """Process start token. None means the result must stay unknown."""
    if pid <= 0:
        return None
    try:
        if sys.platform.startswith("linux"):
            raw = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace")
            right = raw.rsplit(")", 1)[-1].split()
            return right[19] if len(right) > 19 else None
        if sys.platform == "darwin":
            completed = subprocess.run(
                ["ps", "-o", "lstart=", "-p", str(pid)],
                check=False,
                capture_output=True,
                text=True,
                timeout=2,
            )
            token = completed.stdout.strip()
            return token or None
        import psutil

        return str(psutil.Process(pid).create_time())
    except Exception:
        return None


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


if __name__ == "__main__":
    _run_bash_journal_writer(Path(sys.argv[1]), int(sys.argv[2]))
