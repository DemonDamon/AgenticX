"""Unit tests for scripts/verify-ed057-desktop.py (ED-057).

Offline only: no Electron, no backend process, no network, no real user
data root. The import-check test builds a throwaway venv under tmp_path.
"""

from __future__ import annotations

import importlib.util
import json
import os
import socket
import subprocess
import sys
import venv
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
HARNESS_PATH = REPO_ROOT / "scripts" / "verify-ed057-desktop.py"


def _load_harness():
    spec = importlib.util.spec_from_file_location("verify_ed057_desktop", HARNESS_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


harness = _load_harness()


def test_preflight_missing_node_modules_is_blocked(tmp_path: Path) -> None:
    missing = harness.find_missing_node_tools(tmp_path)
    assert missing, "expected missing desktop tools in an empty tree"
    joined = "\n".join(missing)
    assert "npm ci" in joined
    assert "vitest" in joined


def test_worktree_agx_resolution_never_falls_back_to_global(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    fake_global = tmp_path / "global-bin"
    fake_global.mkdir()
    fake_agx = fake_global / "agx"
    fake_agx.write_text("#!/bin/sh\n", encoding="utf-8")
    fake_agx.chmod(0o755)
    monkeypatch.setenv("PATH", str(fake_global) + os.pathsep + os.environ.get("PATH", ""))

    with pytest.raises(harness.BlockedError):
        harness.resolve_worktree_backend(repo)

    # Build a throwaway venv (no pip, offline) laid out like a worktree .venv.
    venv_dir = repo / ".venv"
    venv.create(venv_dir, with_pip=False, symlinks=True)
    python_path, agx_path, _bin_dir = harness.venv_layout(repo)
    assert python_path.is_file()
    if not agx_path.exists():
        agx_path.write_text("#!/bin/sh\n", encoding="utf-8")
        agx_path.chmod(0o755)

    resolved_python, resolved_agx = harness.resolve_worktree_backend(repo)
    assert resolved_python == python_path
    assert resolved_agx == agx_path
    assert str(resolved_python).startswith(str(repo))

    # Fake package living only in the repo root, and a site-packages package
    # inside the throwaway venv.
    repo_pkg = repo / "agenticx"
    repo_pkg.mkdir()
    (repo_pkg / "__init__.py").write_text("MARKER = 'repo-root'\n", encoding="utf-8")
    site_packages = next(p for p in venv_dir.glob("lib/python*/site-packages"))
    venv_pkg = site_packages / "agenticx"
    venv_pkg.mkdir()
    (venv_pkg / "__init__.py").write_text("MARKER = 'venv-site-packages'\n", encoding="utf-8")

    neutral = tmp_path / "neutral"
    neutral.mkdir()
    fake_pkg_parent = tmp_path / "fake-pythonpath"
    fake_pkg = fake_pkg_parent / "agenticx"
    fake_pkg.mkdir(parents=True)
    (fake_pkg / "__init__.py").write_text("MARKER = 'wrong-pythonpath'\n", encoding="utf-8")

    env = {
        "HOME": str(neutral),
        "AGX_HOME": str(neutral / ".agenticx"),
        "AGENTICX_HOME": str(neutral / ".agenticx"),
        "PYTHONPATH": str(fake_pkg_parent),
    }
    version, file = harness.run_import_check(resolved_python, neutral, env)
    assert tuple(int(p) for p in version.split(".")[:2]) >= (3, 10)
    assert file == str(venv_pkg / "__init__.py")

    # Even with cwd at the repo root, -I keeps the repo-root fake package out.
    _version2, file2 = harness.run_import_check(resolved_python, repo, env)
    assert file2 == str(venv_pkg / "__init__.py")


def test_pick_free_port_returns_bindable_port() -> None:
    port = harness.pick_free_port()
    assert 1024 <= port <= 65535
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", port))
    finally:
        sock.close()


def test_isolated_env_overrides_home_and_agx_home(tmp_path: Path) -> None:
    run_root = tmp_path / "run"
    backend_env = harness.make_stage_env(REPO_ROOT, run_root, "backend", base_env={})
    window_env = harness.make_stage_env(REPO_ROOT, run_root, "window", base_env={})

    assert backend_env["HOME"] != window_env["HOME"]
    for env in (backend_env, window_env):
        home = Path(env["HOME"])
        assert env["AGX_HOME"] == str(home / ".agenticx")
        assert env["AGENTICX_HOME"] == str(home / ".agenticx")
        assert (home / ".agenticx").is_dir()

    params = harness.build_window_params(Path(window_env["HOME"]), 45678, 45679, "electron-bin")
    assert params["vite_env"]["AGX_DEV_PORT"] == "45678"
    assert params["electron_env"]["AGX_DEV_PORT"] == "45678"
    assert params["electron_env"]["VITE_DEV_SERVER_URL"] == "http://localhost:45678"
    assert "VITE_DEV_SERVER_URL" not in params["vite_env"]
    assert "--user-data-dir=" + str(Path(window_env["HOME"]) / "user-data") in params["electron_args"]
    assert "--remote-debugging-port=45679" in params["electron_args"]


def test_vm_gate_blocks_without_sentinel_and_launches_nothing(tmp_path: Path) -> None:
    ok, missing = harness.check_vm_gate({}, graphical_ok=True)
    assert not ok
    assert any("ED057_ISOLATED_VM" in item for item in missing)

    sentinel = tmp_path / "sentinel.txt"
    sentinel.write_text("run-123\n", encoding="utf-8")
    env = {
        "ED057_ISOLATED_VM": "1",
        "ED057_VM_SENTINEL": str(sentinel),
        "ED057_VM_RUN_ID": "run-123",
    }
    ok2, missing2 = harness.check_vm_gate(env, graphical_ok=True)
    assert ok2, missing2

    ok3, missing3 = harness.check_vm_gate(env, graphical_ok=False)
    assert not ok3
    assert any("graphical" in item for item in missing3)


def test_token_lookup_uses_only_stage_data_root(tmp_path: Path) -> None:
    backend_home = tmp_path / "backend" / "home"
    window_home = tmp_path / "window" / "home"
    for home, token, port in ((backend_home, "backend-token", "18111"), (window_home, "window-token", "18222")):
        data_root = home / ".agenticx"
        data_root.mkdir(parents=True)
        (data_root / "serve.token").write_text(token + "\n", encoding="utf-8")
        (data_root / "serve.port").write_text(port + "\n", encoding="utf-8")

    assert harness.read_stage_token(backend_home).strip() == "backend-token"
    assert harness.read_stage_token(window_home).strip() == "window-token"
    assert harness.read_stage_port(backend_home) == 18111
    assert harness.read_stage_port(window_home, expected=18222) == 18222

    with pytest.raises(ValueError):
        harness.read_stage_port(backend_home, expected=18222)

    empty_home = tmp_path / "empty" / "home"
    with pytest.raises(FileNotFoundError) as excinfo:
        harness.read_stage_token(empty_home)
    assert str(empty_home / ".agenticx" / "serve.token") in str(excinfo.value)


def test_cleanup_plan_only_targets_spawned_pids(tmp_path: Path) -> None:
    plan = harness.build_cleanup_plan([41001, 41002], [18111, 18112])
    assert plan["pgids"] == [41001, 41002]
    assert plan["ports"] == [18111, 18112]

    run_root = tmp_path / "agx-ed057-run"
    run_root.mkdir()
    harness.validate_run_root(run_root, tmp_path, REPO_ROOT)

    with pytest.raises(ValueError):
        harness.validate_run_root(REPO_ROOT, tmp_path, REPO_ROOT)
    with pytest.raises(ValueError):
        harness.validate_run_root(tmp_path / "somewhere-else", tmp_path, REPO_ROOT)


def test_path_is_within_uses_resolved_relative_not_string_prefix(tmp_path: Path) -> None:
    root = tmp_path / "repo"
    inside = root / "agenticx" / "__init__.py"
    sibling = tmp_path / "repo-evil" / "agenticx" / "__init__.py"
    assert harness.path_is_within(inside, root)
    assert not harness.path_is_within(sibling, root)


def test_stage_host_passes_isolated_env_to_every_subprocess(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    desktop = repo / "desktop"
    for rel in (
        "dist/index.html",
        "dist-electron/main.js",
        "dist-electron/preload.js",
        "dist-electron/splash.html",
    ):
        artifact = desktop / rel
        artifact.parent.mkdir(parents=True, exist_ok=True)
        artifact.write_text("x", encoding="utf-8")
    calls: list[dict] = []

    def fake_run_logged(cmd, cwd=None, env=None, timeout=None, stage=""):
        calls.append({"cmd": list(cmd), "env": env, "stage": stage})
        return subprocess.CompletedProcess(cmd, 0, stdout="Test Files 1 passed (1)\n", stderr="")

    monkeypatch.setattr(harness, "run_logged", fake_run_logged)
    run_root = tmp_path / "agx-ed057-run"
    harness.stage_host(repo, run_root, tmp_path / "python", [])
    assert calls
    for call in calls:
        assert call["env"] is not None, call
        home = Path(call["env"]["HOME"])
        assert str(home).startswith(str(run_root))
        assert call["env"]["AGX_HOME"] == str(home / ".agenticx")


def _stub_main_stages(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *, fail_host: bool = False):
    work = tmp_path / "work"
    work.mkdir(exist_ok=True)
    monkeypatch.chdir(work)
    fake_python = tmp_path / "python"
    fake_agx = tmp_path / "agx"
    fake_env = {"HOME": str(tmp_path / "neutral-home")}
    monkeypatch.setattr(
        harness, "preflight", lambda repo, run: (fake_python, fake_agx, fake_env)
    )
    real_run = subprocess.run

    def fake_subprocess_run(cmd, **kwargs):
        if list(cmd)[:2] == [str(fake_agx), "--version"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="agx 0.0-stub\n", stderr="")
        return real_run(cmd, **kwargs)

    monkeypatch.setattr(harness.subprocess, "run", fake_subprocess_run)

    def fake_stage_host(repo, run, python_path, capabilities):
        if fail_host:
            raise harness.StageFailedError("stub host failure")
        capabilities.extend(["build", "script-tests", "desktop-tests"])

    def fake_backend(repo, run, agx_path, capabilities):
        capabilities.append("backend-http")
        return 18222

    def fake_window(repo, run, capabilities, direct_port):
        capabilities.append("electron-window")

    monkeypatch.setattr(harness, "stage_host", fake_stage_host)
    monkeypatch.setattr(harness, "probe_backend_direct", fake_backend)
    monkeypatch.setattr(harness, "probe_window", fake_window)
    return work


def _last_evidence(capsys) -> dict:
    lines = [ln for ln in capsys.readouterr().out.splitlines() if ln.strip()]
    return json.loads(lines[-1])


def test_main_local_stage_success_is_not_overall_passed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    _stub_main_stages(monkeypatch, tmp_path)
    exit_code = harness.main(["--stage", "host"])
    evidence = _last_evidence(capsys)
    assert exit_code == 0
    assert evidence["command"].endswith("--stage host")
    assert evidence["stage"] == "host"
    assert evidence["stage_status"] == "passed"
    assert evidence["status"] == "blocked"
    assert evidence["overall_status"] == "blocked"
    assert evidence["completed_stages"] == ["host"]


def test_main_all_stage_complete_is_passed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    _stub_main_stages(monkeypatch, tmp_path)
    exit_code = harness.main(["--stage", "all"])
    evidence = _last_evidence(capsys)
    assert exit_code == 0
    assert evidence["command"].endswith("--stage all")
    assert evidence["status"] == "passed"
    assert evidence["overall_status"] == "passed"
    assert evidence["completed_stages"] == ["host", "backend", "window"]


def test_main_failure_still_emits_evidence_json(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    _stub_main_stages(monkeypatch, tmp_path, fail_host=True)
    exit_code = harness.main(["--stage", "host"])
    evidence = _last_evidence(capsys)
    assert exit_code == 1
    assert evidence["command"].endswith("--stage host")
    assert evidence["status"] == "failed"
    assert evidence["overall_status"] == "failed"
    assert "stub host failure" in evidence["reason"]


def test_main_unexpected_error_still_emits_evidence_json(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys
) -> None:
    _stub_main_stages(monkeypatch, tmp_path)

    def boom(repo, run):
        raise RuntimeError("unexpected boom")

    monkeypatch.setattr(harness, "preflight", boom)
    exit_code = harness.main(["--stage", "all"])
    evidence = _last_evidence(capsys)
    assert exit_code == 1
    assert evidence["status"] == "failed"
    assert "unexpected boom" in evidence["reason"]
