#!/usr/bin/env python3
"""Verify durable turn admission across a real Studio process restart.

Author: Damon Li
"""

from __future__ import annotations

import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import pytest


@pytest.mark.skipif(sys.platform == "win32", reason="requires POSIX SIGKILL")
@pytest.mark.parametrize("packaged", [False, True], ids=["source", "macos-bundle"])
def test_studio_acceptance_survives_sigkill(tmp_path: Path, packaged: bool) -> None:
    bundle = os.environ.get("AGX_TEST_MACOS_SERVER") if packaged else None
    if packaged and (sys.platform != "darwin" or not bundle):
        pytest.skip("set AGX_TEST_MACOS_SERVER to the built macOS agx-server")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    root = tmp_path / ".agenticx"
    token = secrets.token_urlsafe(24)
    env = {key: value for key, value in os.environ.items() if not key.endswith(("_API_KEY", "_ACCESS_TOKEN"))}
    env.update(HOME=str(tmp_path), AGX_HOME=str(root), AGX_DESKTOP_TOKEN=token)
    opener = build_opener(ProxyHandler({}))
    log_path = tmp_path / "studio.log"

    def request(path: str, payload: dict | None = None):
        body = json.dumps(payload).encode() if payload is not None else None
        return opener.open(
            Request(
                f"http://127.0.0.1:{port}{path}",
                data=body,
                headers={"x-agx-desktop-token": token, "content-type": "application/json"},
            ),
            timeout=10,
        )

    def start(log):
        command = [bundle] if bundle else [sys.executable, "-m", "agenticx.cli.main", "serve"]
        return subprocess.Popen(
            [*command, "--host", "127.0.0.1", "--port", str(port)],
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )

    def ready(proc) -> dict:
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                with request("/api/session") as response:
                    return json.load(response)
            except OSError:
                time.sleep(0.1)
        pytest.fail(log_path.read_text(encoding="utf-8", errors="replace"))

    with log_path.open("wb") as log:
        process = start(log)
        try:
            sid = ready(process)["session_id"]
            payload = {"session_id": sid, "user_input": "Say hello", "client_turn_id": "sigkill-admission"}
            with request("/api/chat", payload):
                ledger = root / "sessions" / sid / "turn_admissions.jsonl"
                turn_id = json.loads(ledger.read_text().splitlines()[-1])["turn_id"]
                process.kill()
                assert process.wait(timeout=10) == -signal.SIGKILL

            process = start(log)
            ready(process)
            with request("/api/chat", payload) as response:
                frame = next(line[6:] for line in response.read().decode().splitlines() if line.startswith("data: "))
            assert json.loads(frame) == {"type": "done", "data": {"duplicate": True, "turn_id": turn_id}}
            with pytest.raises(HTTPError) as changed:
                request("/api/chat", {**payload, "user_input": "different"})
            with changed.value as response:
                assert response.code == 409
                assert json.load(response)["detail"] == "client_turn_id_conflict"
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=10)
