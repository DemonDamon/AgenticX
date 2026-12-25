#!/usr/bin/env python3
"""Tests for GET /api/sessions/{session_id}/task-bundle.

Author: Damon Li
"""

from __future__ import annotations

import json
import os
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agenticx.studio.server import create_studio_app


def _bundle_token() -> str:
    return "".join(["bundle-", uuid.uuid4().hex])


@pytest.fixture()
def bundle_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    token = _bundle_token()
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", token)
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    app = create_studio_app()
    manager = app.state.session_manager
    sessions_root = tmp_path / "sessions"
    sessions_root.mkdir(parents=True, exist_ok=True)
    manager._sessions_root = str(sessions_root)
    manager._taskspaces_root = str(tmp_path / "taskspaces")
    client = TestClient(app, headers={"x-agx-desktop-token": token})
    return client, app, manager, token


def _write_observations(manager, sid: str, rows) -> Path:
    path = Path(str(manager._sessions_root)) / sid / "tool_call_observations.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rows), encoding="utf-8")
    return path


def test_task_bundle_returns_observations_and_files(bundle_client):
    client, app, manager, _token = bundle_client
    sid = "sess-bundle-1"
    managed = manager.create(session_id=sid)
    manager.set_execution_state(sid, "interrupted")
    assert managed is not None

    _write_observations(
        manager,
        sid,
        [
            {
                "timestamp": "2026-12-22T04:19:15+00:00",
                "tool_name": "file_read",
                "result_summary": "x" * 500,
                "success": True,
                "elapsed_ms": 123,
                "turn_index": 2,
                "extra_field": "dropped",
            },
            {
                "timestamp": "2026-12-22T04:20:15+00:00",
                "tool_name": "bash",
                "result_summary": "failed run",
                "success": False,
                "elapsed_ms": "45",
                "turn_index": "3",
            },
        ],
    )

    rows = manager.list_taskspaces(sid)
    default_root = Path(rows[0]["path"])
    assert default_root.is_dir()
    old_file = default_root / "old.txt"
    new_file = default_root / "new.md"
    nested_dir = default_root / "nested"
    nested_dir.mkdir(parents=True, exist_ok=True)
    nested_file = nested_dir / "inner.txt"
    old_file.write_text("old", encoding="utf-8")
    new_file.write_text("newer content", encoding="utf-8")
    nested_file.write_text("nested", encoding="utf-8")
    os.utime(old_file, (1_700_000_000.0, 1_700_000_000.0))
    os.utime(nested_file, (1_700_000_100.0, 1_700_000_100.0))
    os.utime(new_file, (1_700_000_200.0, 1_700_000_200.0))

    hidden_dir = default_root / ".git"
    hidden_dir.mkdir(parents=True, exist_ok=True)
    (hidden_dir / "ignored.txt").write_text("ignored", encoding="utf-8")
    excluded_dir = default_root / "node_modules"
    excluded_dir.mkdir(parents=True, exist_ok=True)
    (excluded_dir / "ignored.txt").write_text("ignored", encoding="utf-8")

    resp = client.get(f"/api/sessions/{sid}/task-bundle")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ok"] is True
    assert body["session_id"] == sid
    assert body["execution_state"] == "interrupted"

    observations = body["observations"]
    assert len(observations) == 2
    assert observations[0]["tool_name"] == "file_read"
    assert observations[0]["timestamp"] == "2026-12-22T04:19:15+00:00"
    assert len(observations[0]["result_summary"]) == 400
    assert observations[0]["success"] is True
    assert observations[0]["elapsed_ms"] == 123
    assert observations[0]["turn_index"] == 2
    assert "extra_field" not in observations[0]
    assert observations[1]["success"] is False
    assert observations[1]["elapsed_ms"] == 45
    assert observations[1]["turn_index"] == 3

    files = body["files"]
    names = [entry["name"] for entry in files]
    assert names == ["new.md", "inner.txt", "old.txt"]
    assert files[0]["relative_path"] == "new.md"
    assert files[0]["path"] == str(new_file)
    assert files[0]["size"] == len("newer content")
    assert files[0]["modified_at"] == pytest.approx(1_700_000_200.0)
    assert files[0]["is_dir"] is False
    assert files[1]["relative_path"] == str(Path("nested") / "inner.txt")


def test_task_bundle_missing_observations_and_unknown_session(bundle_client):
    client, _app, _manager, _token = bundle_client
    resp = client.get("/api/sessions/no-such-session/task-bundle")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ok"] is True
    assert body["session_id"] == "no-such-session"
    assert body["execution_state"] == "idle"
    assert body["observations"] == []
    assert body["files"] == []


def test_task_bundle_malformed_observations_returns_empty(bundle_client):
    client, _app, manager, _token = bundle_client
    sid = "sess-bundle-bad"
    path = Path(str(manager._sessions_root)) / sid / "tool_call_observations.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("not json", encoding="utf-8")

    resp = client.get(f"/api/sessions/{sid}/task-bundle")
    assert resp.status_code == 200, resp.text
    assert resp.json()["observations"] == []


def test_task_bundle_requires_token(bundle_client):
    _client, app, _manager, token = bundle_client
    unauthenticated = TestClient(app)
    resp = unauthenticated.get("/api/sessions/sess-bundle-1/task-bundle")
    assert resp.status_code == 401
    wrong = TestClient(app, headers={"x-agx-desktop-token": token + "-wrong"})
    resp = wrong.get("/api/sessions/sess-bundle-1/task-bundle")
    assert resp.status_code == 401


def test_task_bundle_rejects_traversal_session_id(bundle_client):
    client, _app, _manager, _token = bundle_client
    for bad_id in ("..etc", "bad..id", "bad%5Cid"):
        resp = client.get(f"/api/sessions/{bad_id}/task-bundle")
        assert resp.status_code == 400, (bad_id, resp.text)
    slash_resp = client.get("/api/sessions/%2e%2e%2fetc/task-bundle")
    assert slash_resp.status_code in (400, 404), slash_resp.text
