#!/usr/bin/env python3
"""Per-execution journal for background commands.

The directory is created once. A later start with the same id does not
launch another process. A dead launcher without result.json stays unknown.

Author: Damon Li
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any


def execution_dir(root: str | Path, execution_id: str) -> Path:
    safe = str(execution_id or "").strip()
    if not safe or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in safe):
        raise ValueError("invalid execution id")
    return Path(root) / safe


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
    (path / "request.json").write_text(json.dumps(request), encoding="utf-8")
    return path


def write_launcher(path: Path, pid: int, start_identity: str | None = None) -> None:
    identity = start_identity if start_identity is not None else capture_start_identity(pid)
    (path / "launcher.json").write_text(
        json.dumps({"pid": pid, "start_identity": identity}),
        encoding="utf-8",
    )


def write_result(path: Path, state: str, exit_code: int | None) -> None:
    (path / "result.json").write_text(
        json.dumps({"state": state, "exit_code": exit_code}),
        encoding="utf-8",
    )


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
