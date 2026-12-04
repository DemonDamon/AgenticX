#!/usr/bin/env python3
"""HTTP tests for plugin package routes.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.studio.plugin_routes import register_plugin_routes

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "plugins" / "mini-power"


def _client() -> TestClient:
    app = FastAPI()
    register_plugin_routes(app, lambda _token: None)
    return TestClient(app)


def test_preview_does_not_write_target(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    client = _client()
    response = client.post("/api/plugins/preview", json={"source": str(FIXTURE)})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["manifest"]["name"] == "mini-power"
    assert not (tmp_path / ".agenticx" / "plugins.json").exists()
    assert any("钩子" in item for item in body["warnings"])


def test_install_repeat_and_delete(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    client = _client()
    created = client.post("/api/plugins/install", json={"source": str(FIXTURE)})
    assert created.status_code == 200
    assert created.json()["ok"] is True
    again = client.post("/api/plugins/install", json={"source": str(FIXTURE)})
    assert again.json()["error_code"] == "already_installed"
    missing = client.delete("/api/plugins/not-a-plugin")
    assert missing.status_code == 404
    removed = client.delete("/api/plugins/mini-power")
    assert removed.status_code == 200
    assert removed.json()["ok"] is True


def test_download_failure_returns_structured_error(monkeypatch: pytest.MonkeyPatch) -> None:
    import agenticx.extensions.plugin_package as pkg

    def _boom(_owner: str, _name: str, _ref: str) -> bytes:
        raise OSError("network unreachable")

    monkeypatch.setattr(pkg, "_download_tarball", _boom)
    client = _client()
    prev = client.post("/api/plugins/preview", json={"source": "obra/superpowers"})
    assert prev.status_code == 200
    assert prev.json()["ok"] is False
    assert prev.json()["error_code"] == "download_failed"
    inst = client.post("/api/plugins/install", json={"source": "obra/superpowers"})
    assert inst.status_code == 200
    assert inst.json()["ok"] is False
    assert inst.json()["error_code"] == "download_failed"
