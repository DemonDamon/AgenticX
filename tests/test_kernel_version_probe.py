#!/usr/bin/env python3
"""Offline tests for ED-004 explicit kernel-version probing.

All CLI interactions use fake executable scripts injected through the
AGX_CODEX_EXECUTABLE / AGX_OPENCODE_EXECUTABLE overrides living in
tmp_path. No real kernel binary, network, credential or service is
ever touched: a fake-only version string (9.9.9) proves the real
program on PATH was not executed.

Author: Damon Li
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import stat
import sys
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict

import agenticx.harness.adapters._exec_cli as exec_cli
from agenticx.harness.adapters.codex import CodexAdapter
from agenticx.harness.adapters.opencode import OpenCodeAdapter
from agenticx.harness.registry import HarnessRegistry


def _load_acceptance_module():
    path = Path(__file__).resolve().parent / "ed004_kernel_version_acceptance.py"
    spec = importlib.util.spec_from_file_location("ed004_acceptance", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _write_fake_cli(
    tmp_path: Path, name: str, script: str, calls_log: Path | None = None
) -> str:
    path = tmp_path / name
    body = script
    if calls_log is not None:
        body = f"#!/bin/sh\necho call >> {calls_log}\n" + body.split("\n", 1)[-1]
    else:
        body = "#!/bin/sh\n" + body.split("\n", 1)[-1] if body.startswith("#!") else body
    path.write_text(body)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return str(path)


def _fake_version_script(version: str) -> str:
    return f"#!/bin/sh\necho fake-cli {version}\n"


def test_codex_version_extracted_from_fake_cli(tmp_path, monkeypatch):
    exe = _write_fake_cli(tmp_path, "fake-codex", _fake_version_script("9.9.9"))
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", exe)
    adapter = CodexAdapter()
    assert adapter.kernel_version() == "9.9.9"
    assert adapter.available() is True


def test_opencode_version_extracted_from_noisy_output(tmp_path, monkeypatch):
    script = '#!/bin/sh\necho starting up...\necho "opencode 1.18.20 (build abc)"\n'
    exe = _write_fake_cli(tmp_path, "fake-opencode", script)
    monkeypatch.setenv("AGX_OPENCODE_EXECUTABLE", exe)
    adapter = OpenCodeAdapter()
    assert adapter.kernel_version() == "1.18.20"


def test_kernel_version_refresh_after_same_path_replacement(
    tmp_path, monkeypatch
):
    calls = tmp_path / "calls.log"
    exe = _write_fake_cli(
        tmp_path, "fake-codex", _fake_version_script("0.167.0"), calls_log=calls
    )
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", exe)
    adapter = CodexAdapter()
    assert adapter.kernel_version() == "0.167.0"
    # Replace the binary at the SAME path: no caching may hide this.
    Path(exe).write_text(_fake_version_script("0.168.0"))
    Path(exe).chmod(Path(exe).stat().st_mode | stat.S_IEXEC)
    assert adapter.kernel_version() == "0.168.0"


def test_kernel_version_unknown_when_missing_failing_or_timeout(
    tmp_path, monkeypatch
):
    monkeypatch.setenv(
        "AGX_CODEX_EXECUTABLE", str(tmp_path / "no-such-codex")
    )
    assert CodexAdapter().kernel_version() == ""

    failing = _write_fake_cli(
        tmp_path, "fake-failing", "#!/bin/sh\necho boom\nexit 3\n"
    )
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", failing)
    assert CodexAdapter().kernel_version() == ""

    slow = _write_fake_cli(
        tmp_path, "fake-slow", "#!/bin/sh\nsleep 5\necho fake-cli 1.0.0\n"
    )
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", slow)
    monkeypatch.setattr(exec_cli, "_VERSION_PROBE_TIMEOUT_SECONDS", 1.0)
    assert CodexAdapter().kernel_version() == ""


def test_failed_probe_does_not_change_availability(tmp_path, monkeypatch):
    failing = _write_fake_cli(
        tmp_path, "fake-failing", "#!/bin/sh\nexit 3\n"
    )
    monkeypatch.setenv("AGX_OPENCODE_EXECUTABLE", failing)
    adapter = OpenCodeAdapter()
    assert adapter.available() is True
    assert adapter.kernel_version() == ""
    assert adapter.available() is True


def test_descriptors_do_not_probe_versions(tmp_path, monkeypatch):
    calls = tmp_path / "calls.log"
    exe = _write_fake_cli(
        tmp_path, "fake-codex", _fake_version_script("0.167.0"), calls_log=calls
    )
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", exe)
    registry = HarnessRegistry()
    adapter = CodexAdapter()
    registry.register(adapter)

    descriptors = registry.descriptors()
    assert descriptors[0].available is True
    assert not calls.exists(), "descriptors() must not start version probes"

    assert adapter.kernel_version() == "0.167.0"
    assert calls.exists(), "explicit probe must run the fake CLI once"


def test_script_missing_subsuite_auth_starts_no_subprocess(monkeypatch):
    module = _load_acceptance_module()
    calls: list[str] = []
    monkeypatch.setattr(
        module, "_run_suite", lambda name: calls.append(name) or 0
    )
    env = {
        "ED004_REAL_KERNELS": "1",
        "ED004_TARGET_SERVICE": "studio",
        "ED004_CAPTURE_MODE": "before",
        "ED004_ENV_ALIAS": "alias-x",
        "ED004_RECORD_PATH": "/nonexistent-ed004/record.json",
        "ED001_REAL_KERNELS": "1",
        "ED001_TARGET_SERVICE": "studio",
        "ED003_TARGET_SERVICE": "studio",
        # ED003_REAL_KERNELS intentionally missing.
    }
    for key in list(env):
        monkeypatch.setenv(key, env[key])
    monkeypatch.delenv("ED003_REAL_KERNELS", raising=False)
    assert module.main() == 2
    assert calls == []


def test_before_refuses_existing_record(tmp_path):
    module = _load_acceptance_module()
    record_path = tmp_path / "record.json"
    record: Dict[str, Any] = {
        "commit": "a" * 40,
        "env_alias": "alias-x",
        "task_set": "ed001+ed003",
        "captured_at": "2026-12-15T00:00:00Z",
        "versions": {"codex": "0.167.0", "opencode": "1.18.20"},
        "suites": {"ed001": 0, "ed003": 0},
    }
    assert module._write_record(record_path, record) is True
    original = record_path.read_text(encoding="utf-8")
    assert module._write_record(record_path, record) is False
    assert record_path.read_text(encoding="utf-8") == original


def _valid_record(now: datetime) -> Dict[str, Any]:
    return {
        "commit": "b" * 40,
        "env_alias": "alias-x",
        "task_set": "ed001+ed003",
        "captured_at": (now - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "versions": {"codex": "0.167.0", "opencode": "1.18.20"},
        "suites": {"ed001": 0, "ed003": 0},
    }


def test_after_record_validation_matrix():
    module = _load_acceptance_module()
    now = datetime(2026, 12, 15, 12, 0, 0, tzinfo=timezone.utc)
    sha = "b" * 40

    assert (
        module._validate_record(
            _valid_record(now), current_sha=sha, env_alias="alias-x", now=now
        )
        is None
    )

    expired = _valid_record(now)
    expired["captured_at"] = (now - timedelta(days=8)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    assert (
        module._validate_record(
            expired, current_sha=sha, env_alias="alias-x", now=now
        )
        == "record_mismatch"
    )

    future = _valid_record(now)
    future["captured_at"] = (now + timedelta(days=1)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    assert (
        module._validate_record(
            future, current_sha=sha, env_alias="alias-x", now=now
        )
        == "record_mismatch"
    )

    for mutate in (
        lambda r: r.update(commit="c" * 40),
        lambda r: r.update(env_alias="other-alias"),
        lambda r: r.update(task_set="ed001"),
        lambda r: r.update(suites={"ed001": 1, "ed003": 0}),
        lambda r: r.update(versions={"codex": "0.167.0"}),
        lambda r: r.pop("captured_at"),
    ):
        broken = _valid_record(now)
        mutate(broken)
        assert (
            module._validate_record(
                broken, current_sha=sha, env_alias="alias-x", now=now
            )
            == "record_mismatch"
        )


def test_assess_after_single_target_upgrade():
    module = _load_acceptance_module()
    before = {"codex": "0.167.0", "opencode": "1.18.20"}

    # Only codex declared: opencode unchanged does not judge.
    after = {"codex": "0.168.0", "opencode": "1.18.20"}
    assert (
        module._assess_after(before, after, frozenset({"codex"})) is None
    )
    # Declared target unchanged -> not upgraded.
    assert (
        module._assess_after(before, before, frozenset({"codex"}))
        == "version_not_upgraded"
    )
    # Declared target downgraded -> not upgraded.
    downgraded = {"codex": "0.166.9", "opencode": "1.19.0"}
    assert (
        module._assess_after(before, downgraded, frozenset({"codex"}))
        == "version_not_upgraded"
    )
    # Non-target arbitrary change does not substitute for the target.
    assert (
        module._assess_after(
            before, downgraded, frozenset({"codex", "opencode"})
        )
        == "version_not_upgraded"
    )


def test_suite_exit_passthrough_matrix():
    module = _load_acceptance_module()
    cases = [
        ((0, 0), (0, None)),
        ((2, 0), (2, "suite_blocked")),
        ((0, 2), (2, "suite_blocked")),
        ((1, 0), (1, "suite_failed")),
        ((0, 1), (1, "suite_failed")),
        ((2, 2), (2, "suite_blocked")),
        ((1, 2), (2, "suite_blocked")),
    ]
    for codes, expected in cases:
        assert module._map_suite_exit(codes) == expected, codes

    ran: list[str] = []

    def fake_runner(name: str) -> int:
        ran.append(name)
        return {"ed001": 0, "ed003": 2}[name]

    codes = module._run_both_suites(fake_runner)
    assert codes == (0, 2)
    assert ran == ["ed001", "ed003"]
    code, reason = module._map_suite_exit(codes)
    assert (code, reason) == (2, "suite_blocked")


def test_script_env_gate_reasons():
    module = _load_acceptance_module()
    base: Dict[str, str] = {
        "ED004_REAL_KERNELS": "1",
        "ED004_TARGET_SERVICE": "studio",
        "ED004_CAPTURE_MODE": "after",
        "ED004_ENV_ALIAS": "alias-x",
        "ED004_RECORD_PATH": "/tmp/record.json",
        "ED004_UPGRADE_TARGETS": "codex",
        "ED001_REAL_KERNELS": "1",
        "ED001_TARGET_SERVICE": "studio",
        "ED003_REAL_KERNELS": "1",
        "ED003_TARGET_SERVICE": "studio",
    }
    assert module._check_env(base) is None

    for missing in (
        "ED004_REAL_KERNELS",
        "ED001_REAL_KERNELS",
        "ED003_REAL_KERNELS",
    ):
        env = dict(base)
        del env[missing]
        assert module._check_env(env) == "opt_in_missing", missing

    for missing in (
        "ED004_TARGET_SERVICE",
        "ED001_TARGET_SERVICE",
        "ED003_TARGET_SERVICE",
    ):
        env = dict(base)
        del env[missing]
        assert module._check_env(env) == "boundary_unconfirmed", missing

    env = dict(base)
    env["ED004_UPGRADE_TARGETS"] = ""
    assert module._check_env(env) == "target_undeclared"
    env = dict(base)
    env["ED004_UPGRADE_TARGETS"] = "codex,unknown"
    assert module._check_env(env) == "target_undeclared"
    env = dict(base)
    del env["ED004_CAPTURE_MODE"]
    assert module._check_env(env) == "config_missing"
    env = dict(base)
    env["ED004_CAPTURE_MODE"] = "before"
    del env["ED004_UPGRADE_TARGETS"]
    assert module._check_env(env) is None


def test_record_json_round_trip_is_desensitized(tmp_path):
    module = _load_acceptance_module()
    record_path = tmp_path / "record.json"
    record = _valid_record(datetime(2026, 12, 15, tzinfo=timezone.utc))
    assert module._write_record(record_path, record) is True
    loaded = json.loads(record_path.read_text(encoding="utf-8"))
    assert set(loaded) == {
        "commit",
        "env_alias",
        "task_set",
        "captured_at",
        "versions",
        "suites",
    }
    assert set(loaded["versions"]) == {"codex", "opencode"}
    assert set(loaded["suites"]) == {"ed001", "ed003"}
    assert os.path.sep not in json.dumps(loaded["versions"])


def test_kernel_version_nonzero_exit_with_version_in_stderr_returns_empty(
    tmp_path, monkeypatch
):
    # Independent reproduction: rc=1 with a semver-looking stderr must
    # NOT be reported as the kernel version.
    failing = _write_fake_cli(
        tmp_path,
        "fake-codex",
        "#!/bin/sh\necho 'error: requires 9.8.7' >&2\nexit 1\n",
    )
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", failing)
    assert CodexAdapter().kernel_version() == ""


def test_kernel_version_returns_triple_only_without_suffix(
    tmp_path, monkeypatch
):
    exe = _write_fake_cli(
        tmp_path,
        "fake-codex",
        "#!/bin/sh\necho 'codex-cli 1.2.3-beta.4+build.99'\n",
    )
    monkeypatch.setenv("AGX_CODEX_EXECUTABLE", exe)
    assert CodexAdapter().kernel_version() == "1.2.3"


def test_write_record_concurrent_publish_only_one_wins(tmp_path):
    import threading

    module = _load_acceptance_module()
    record_path = tmp_path / "record.json"
    base = _valid_record(datetime(2026, 12, 15, tzinfo=timezone.utc))
    rec_a = {**base, "env_alias": "alias-a"}
    rec_b = {**base, "env_alias": "alias-b"}
    barrier = threading.Barrier(2)
    results: Dict[str, bool] = {}

    def write(label: str, record: dict) -> None:
        barrier.wait(timeout=10)
        results[label] = module._write_record(record_path, record)

    threads = [
        threading.Thread(target=write, args=("a", rec_a)),
        threading.Thread(target=write, args=("b", rec_b)),
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert sorted(results.values()) == [False, True]
    winner = rec_a if results["a"] else rec_b
    loaded = json.loads(record_path.read_text(encoding="utf-8"))
    assert loaded["env_alias"] == winner["env_alias"]
    leftovers = [
        p.name for p in tmp_path.iterdir() if ".tmp-" in p.name
    ]
    assert leftovers == []


def test_before_existing_record_skips_suites(tmp_path):
    module = _load_acceptance_module()
    record_path = tmp_path / "record.json"
    record_path.write_text("{}\n", encoding="utf-8")
    ran: list[str] = []

    def spy(name: str) -> int:
        ran.append(name)
        return 0

    code, reason, _codes, ran_suites = module._execute_before(
        record_path,
        sha="b" * 40,
        env_alias="alias-x",
        versions={"codex": "0.167.0", "opencode": "1.18.20"},
        runner=spy,
        now=datetime(2026, 12, 15, tzinfo=timezone.utc),
    )
    assert (code, reason, ran_suites) == (2, "record_exists", False)
    assert ran == []
    assert record_path.read_text(encoding="utf-8") == "{}\n"


def test_after_validation_runs_before_suites(tmp_path):
    module = _load_acceptance_module()
    now = datetime(2026, 12, 15, 12, 0, 0, tzinfo=timezone.utc)
    record_path = tmp_path / "record.json"
    assert module._write_record(record_path, _valid_record(now)) is True
    ran: list[str] = []

    def spy(name: str) -> int:
        ran.append(name)
        return 0

    # Wrong SHA: validation must stop before any suite runner call.
    code, reason, _codes, ran_suites, _before = module._execute_after(
        record_path,
        sha="c" * 40,
        env_alias="alias-x",
        now=now,
        versions={"codex": "0.168.0", "opencode": "1.18.20"},
        targets=frozenset({"codex"}),
        runner=spy,
    )
    assert (code, reason, ran_suites) == (2, "record_mismatch", False)
    assert ran == []

    # Valid record: suites run, declared target upgraded -> pass.
    code, reason, codes, ran_suites, before_versions = module._execute_after(
        record_path,
        sha="b" * 40,
        env_alias="alias-x",
        now=now,
        versions={"codex": "0.168.0", "opencode": "1.18.20"},
        targets=frozenset({"codex"}),
        runner=spy,
    )
    assert (code, reason, codes, ran_suites) == (0, None, (0, 0), True)
    assert before_versions == {"codex": "0.167.0", "opencode": "1.18.20"}
    assert ran == ["ed001", "ed003"]

    # Valid record but a suite blocks: passthrough, never a pass.
    ran.clear()

    def blocking(name: str) -> int:
        ran.append(name)
        return 2 if name == "ed003" else 0

    code, reason, codes, ran_suites, _before = module._execute_after(
        record_path,
        sha="b" * 40,
        env_alias="alias-x",
        now=now,
        versions={"codex": "0.168.0", "opencode": "1.18.20"},
        targets=frozenset({"codex"}),
        runner=blocking,
    )
    assert (code, reason, codes, ran_suites) == (
        2,
        "suite_blocked",
        (0, 2),
        True,
    )
    assert ran == ["ed001", "ed003"]


# ----------------------------------------------------------------------
# Main-flow evidence attribution (ED-004 review): executed suites must
# never be reported as zero-start preflight blocks, suite and version
# stages report their own outcomes, and the after assessment uses the
# single validated record snapshot (never a second read).
# ----------------------------------------------------------------------
class _FakeRoute:
    def __init__(self, path: str) -> None:
        self.path = path


class _FakeSessionManager:
    pass


class _FakeApp:
    def __init__(self) -> None:
        self.routes = [_FakeRoute("/api/harnesses"), _FakeRoute("/api/chat")]

        class _State:
            session_manager = _FakeSessionManager()

        self.state = _State()


class _FakeResp:
    status_code = 200

    def __init__(self, payload: dict) -> None:
        self._payload = payload

    def json(self) -> dict:
        return self._payload


class _FakeClient:
    def get(self, path: str, headers=None, params=None) -> _FakeResp:
        return _FakeResp(
            {
                "harnesses": [
                    {
                        "harness_id": "codex",
                        "available": True,
                        "builtin": False,
                    },
                    {
                        "harness_id": "opencode",
                        "available": True,
                        "builtin": False,
                    },
                ]
            }
        )


def _patch_main_doubles(
    monkeypatch, module, *, versions: dict, suite_codes: dict, sha: str,
    on_suite=None,
):
    """Replace every external touchpoint of main() with in-memory doubles.

    The Studio server and TestClient modules are injected as minimal
    sys.modules doubles (auto-restored by monkeypatch.setitem): a
    dotted-path monkeypatch.setattr would first import the real
    agenticx.studio.server chain, which can spawn offline font/tool
    probes and hang -- these tests must stay purely in-memory.
    """
    server_double = types.ModuleType("agenticx.studio.server")
    server_double.create_studio_app = lambda: _FakeApp()  # type: ignore[attr-defined]
    testclient_double = types.ModuleType("fastapi.testclient")
    testclient_double.TestClient = lambda app: _FakeClient()  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "agenticx.studio.server", server_double)
    monkeypatch.setitem(sys.modules, "fastapi.testclient", testclient_double)

    ran: list[str] = []

    def fake_run_suite(name: str) -> int:
        ran.append(name)
        if on_suite is not None:
            on_suite(name)
        return suite_codes[name]

    monkeypatch.setattr(module, "_run_suite", fake_run_suite)
    monkeypatch.setattr(module, "_current_head", lambda repo_root: sha)
    monkeypatch.setattr(
        CodexAdapter, "kernel_version", lambda self: versions["codex"]
    )
    monkeypatch.setattr(
        OpenCodeAdapter, "kernel_version", lambda self: versions["opencode"]
    )
    monkeypatch.setattr(
        shutil, "which", lambda exe: f"/fake/{exe}"
    )
    return ran


def _set_main_env(monkeypatch, tmp_path, *, mode: str, record_path: Path):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    (tmp_path / "home").mkdir(exist_ok=True)
    (tmp_path / "agx_home").mkdir(exist_ok=True)
    values = {
        "ED004_REAL_KERNELS": "1",
        "ED004_TARGET_SERVICE": "studio",
        "ED004_CAPTURE_MODE": mode,
        "ED004_ENV_ALIAS": "alias-x",
        "ED004_RECORD_PATH": str(record_path),
        "ED004_UPGRADE_TARGETS": "codex",
        "ED001_REAL_KERNELS": "1",
        "ED001_TARGET_SERVICE": "studio",
        "ED003_REAL_KERNELS": "1",
        "ED003_TARGET_SERVICE": "studio",
        "OPENAI_API_KEY": "dummy-presence-only-value",
    }
    for key, value in values.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("AGX_CODEX_EXECUTABLE", raising=False)
    monkeypatch.delenv("AGX_OPENCODE_EXECUTABLE", raising=False)
    monkeypatch.delenv("AGX_CODEX_TRANSPORT", raising=False)


def _lines(capsys) -> list[dict]:
    out = capsys.readouterr().out
    return [json.loads(line) for line in out.splitlines() if line.strip()]


def _stage(lines, stage: str) -> dict:
    matches = [row for row in lines if row.get("stage") == stage]
    assert len(matches) == 1, lines
    return matches[0]


def test_main_after_suite_blocked_reports_suites_not_zero_start(
    tmp_path, monkeypatch, capsys
):
    module = _load_acceptance_module()
    sha = "b" * 40
    record_path = tmp_path / "record.json"
    now = datetime.now(timezone.utc)
    assert module._write_record(record_path, _valid_record(now)) is True
    _set_main_env(monkeypatch, tmp_path, mode="after", record_path=record_path)
    ran = _patch_main_doubles(
        monkeypatch,
        module,
        versions={"codex": "0.168.0", "opencode": "1.18.20"},
        suite_codes={"ed001": 0, "ed003": 2},
        sha=sha,
    )

    assert module.main() == 2
    lines = _lines(capsys)
    assert ran == ["ed001", "ed003"]
    suites = _stage(lines, "suites")
    assert suites["result"] == "blocked"
    assert suites["reason"] == "suite_blocked"
    assert suites["suite001_ok"] is True
    assert suites["suite003_ok"] is False
    assert all("turns_started" not in row for row in lines)


def test_main_before_publish_race_reports_suites_passed_not_zero_start(
    tmp_path, monkeypatch, capsys
):
    module = _load_acceptance_module()
    sha = "b" * 40
    record_path = tmp_path / "record.json"

    def plant_record(_name: str) -> None:
        module._write_record(
            record_path,
            _valid_record(datetime.now(timezone.utc)),
        )

    _set_main_env(monkeypatch, tmp_path, mode="before", record_path=record_path)
    _patch_main_doubles(
        monkeypatch,
        module,
        versions={"codex": "0.167.0", "opencode": "1.18.20"},
        suite_codes={"ed001": 0, "ed003": 0},
        sha=sha,
        on_suite=plant_record,
    )

    assert module.main() == 2
    lines = _lines(capsys)
    suites = _stage(lines, "suites")
    assert suites["result"] == "passed"
    version_lines = [r for r in lines if r.get("stage") == "version"]
    assert version_lines and version_lines[-1]["result"] == "blocked"
    assert version_lines[-1]["reason"] == "record_exists"
    assert all("turns_started" not in row for row in lines)


def test_main_after_suites_green_not_upgraded_reports_per_stage(
    tmp_path, monkeypatch, capsys
):
    module = _load_acceptance_module()
    sha = "b" * 40
    record_path = tmp_path / "record.json"
    assert (
        module._write_record(
            record_path, _valid_record(datetime.now(timezone.utc))
        )
        is True
    )
    _set_main_env(monkeypatch, tmp_path, mode="after", record_path=record_path)
    _patch_main_doubles(
        monkeypatch,
        module,
        versions={"codex": "0.167.0", "opencode": "1.18.20"},
        suite_codes={"ed001": 0, "ed003": 0},
        sha=sha,
    )

    assert module.main() == 1
    lines = _lines(capsys)
    assert _stage(lines, "suites")["result"] == "passed"
    version = _stage(lines, "version")
    assert version["result"] == "failed"
    assert version["reason"] == "version_not_upgraded"
    assert all("turns_started" not in row for row in lines)


def test_main_after_uses_validated_snapshot_not_reread(
    tmp_path, monkeypatch, capsys
):
    module = _load_acceptance_module()
    sha = "b" * 40
    record_path = tmp_path / "record.json"
    assert (
        module._write_record(
            record_path, _valid_record(datetime.now(timezone.utc))
        )
        is True
    )

    def mutate_record(_name: str) -> None:
        # If main re-read the record after suites, the baseline would
        # silently become 0.168.0 and the upgrade would vanish.
        data = json.loads(record_path.read_text(encoding="utf-8"))
        data["versions"]["codex"] = "0.168.0"
        record_path.write_text(json.dumps(data), encoding="utf-8")

    _set_main_env(monkeypatch, tmp_path, mode="after", record_path=record_path)
    _patch_main_doubles(
        monkeypatch,
        module,
        versions={"codex": "0.168.0", "opencode": "1.18.20"},
        suite_codes={"ed001": 0, "ed003": 0},
        sha=sha,
        on_suite=mutate_record,
    )

    assert module.main() == 0
    lines = _lines(capsys)
    assert _stage(lines, "suites")["result"] == "passed"
    version = _stage(lines, "version")
    assert version["result"] == "passed"
    assert version["upgraded_codex"] is True
