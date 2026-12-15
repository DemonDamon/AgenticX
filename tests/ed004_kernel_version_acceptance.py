#!/usr/bin/env python3
"""ED-004 dedicated kernel-version acceptance entry point.

NOT a pytest case (not named ``test_*.py``). Explicit two-phase
orchestration over the ED-001 / ED-003 dedicated acceptance scripts:

- ``before`` mode: probe both kernel versions, run both suites, and
  only on their combined success write a desensitized record
  (``ED004_RECORD_PATH``). An existing record is never overwritten.
- ``after`` mode: read-only validation of that record (same commit
  SHA, same environment alias, fixed task set, both recorded suite
  exits 0, capture time within the last 7 days), re-probe versions,
  re-run both suites, and require a strict semver increase only for
  the upgrade targets declared in ``ED004_UPGRADE_TARGETS``.

Gate order is strict: pure-environment checks for ED-004 itself AND
for both sub-suites run first (standard library only, no product
import, no subprocess of any kind -- not even git or a version
probe). Only after every authorization is present may the script
read HEAD, probe versions, or start a sub-suite process. Sub-suite
output is discarded (only exit codes are read); this script never
fabricates a ``turns_started`` count -- the field appears only on
gate-termination lines where zero starts is directly known.

This script never upgrades, installs or downloads anything. Exit
codes: 0 = phase passed; 1 = gates passed but a suite or the
declared-upgrade assertion failed; 2 = blocked (authorization,
isolation, boundary, source, preflight, record or target problems).
All stdout is JSON restricted to ``_ALLOWED_FIELDS``.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Mapping, Optional, Tuple

KERNELS: Tuple[str, ...] = ("codex", "opencode")
TASK_SET = "ed001+ed003"
RECORD_MAX_AGE = timedelta(days=7)
CLOCK_SKEW_ALLOWANCE = timedelta(seconds=300)

REQUIRED_ENV_ANY: Dict[str, Tuple[str, ...]] = {
    "codex": ("OPENAI_API_KEY", "CODEX_ACCESS_TOKEN"),
    "opencode": (
        "OPENCODE_AUTH_CONTENT",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "OPENCODE_API_KEY",
    ),
}

_ADAPTER_CLASS_BY_KERNEL: Dict[str, str] = {
    "codex": "CodexAdapter",
    "opencode": "OpenCodeAdapter",
}

_SUITE_SCRIPTS: Dict[str, str] = {
    "ed001": "tests/ed001_real_kernels_acceptance.py",
    "ed003": "tests/ed003_kernel_switch_acceptance.py",
}

_KNOWN_HARNESS_VALUES = frozenset(KERNELS + ("python-agent",))

_ALLOWED_FIELDS = frozenset(
    {
        "kernel",
        "stage",
        "result",
        "reason",
        "mode",
        "version",
        "version_changed_codex",
        "version_changed_opencode",
        "upgraded_codex",
        "upgraded_opencode",
        "suite001_ok",
        "suite003_ok",
        "source_from_current_tree",
        "deployment_entry_is_studio",
        "binary_present",
        "version_ok",
        "env_present",
        "catalog_available",
        "config_present",
        "adapter_class",
        "turns_started",
    }
)

_SEMVER_FULL_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def _emit(record: Dict[str, Any]) -> None:
    safe = {k: v for k, v in record.items() if k in _ALLOWED_FIELDS}
    print(json.dumps(safe, ensure_ascii=False), flush=True)


def _blocked(reason: str, **extra: Any) -> int:
    record: Dict[str, Any] = {
        "stage": "preflight",
        "result": "blocked",
        "reason": reason,
        "turns_started": 0,
    }
    record.update(extra)
    _emit(record)
    return 2


def _parse_semver_tuple(text: Any) -> Optional[Tuple[int, int, int]]:
    if not isinstance(text, str):
        return None
    match = _SEMVER_FULL_RE.match(text.strip())
    if not match:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def _check_env(env: Mapping[str, str]) -> Optional[str]:
    """Pure environment gate: ED-004 and both sub-suites. No I/O."""
    for name in (
        "ED004_REAL_KERNELS",
        "ED001_REAL_KERNELS",
        "ED003_REAL_KERNELS",
    ):
        if str(env.get(name) or "") != "1":
            return "opt_in_missing"
    for name in (
        "ED004_TARGET_SERVICE",
        "ED001_TARGET_SERVICE",
        "ED003_TARGET_SERVICE",
    ):
        if str(env.get(name) or "") != "studio":
            return "boundary_unconfirmed"
    mode = str(env.get("ED004_CAPTURE_MODE") or "").strip()
    if mode not in ("before", "after"):
        return "config_missing"
    if not str(env.get("ED004_ENV_ALIAS") or "").strip():
        return "config_missing"
    if not str(env.get("ED004_RECORD_PATH") or "").strip():
        return "config_missing"
    if mode == "after":
        targets = _parse_targets(str(env.get("ED004_UPGRADE_TARGETS") or ""))
        if targets is None:
            return "target_undeclared"
    return None


def _parse_targets(raw: str) -> Optional[frozenset]:
    parts = {part.strip() for part in raw.split(",") if part.strip()}
    if not parts or not parts.issubset(set(KERNELS)):
        return None
    return frozenset(parts)


def _validate_record(
    record: Any,
    *,
    current_sha: str,
    env_alias: str,
    now: datetime,
) -> Optional[str]:
    """Return "record_mismatch" or None. Pure: no I/O, no processes."""
    if not isinstance(record, dict):
        return "record_mismatch"
    if record.get("commit") != current_sha:
        return "record_mismatch"
    if record.get("env_alias") != env_alias:
        return "record_mismatch"
    if record.get("task_set") != TASK_SET:
        return "record_mismatch"
    suites = record.get("suites")
    if not isinstance(suites, dict):
        return "record_mismatch"
    for key in ("ed001", "ed003"):
        value = suites.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value != 0:
            return "record_mismatch"
    versions = record.get("versions")
    if not isinstance(versions, dict):
        return "record_mismatch"
    for kernel in KERNELS:
        if _parse_semver_tuple(versions.get(kernel)) is None:
            return "record_mismatch"
    captured_raw = record.get("captured_at")
    if not isinstance(captured_raw, str) or not captured_raw.strip():
        return "record_mismatch"
    try:
        captured = datetime.fromisoformat(
            captured_raw.strip().replace("Z", "+00:00")
        )
    except ValueError:
        return "record_mismatch"
    if captured.tzinfo is None:
        captured = captured.replace(tzinfo=timezone.utc)
    delta = now - captured
    if delta < -CLOCK_SKEW_ALLOWANCE or delta > RECORD_MAX_AGE:
        return "record_mismatch"
    return None


def _assess_after(
    before_versions: Mapping[str, Any],
    after_versions: Mapping[str, Any],
    targets: Any,
) -> Optional[str]:
    """Strict numeric-triple increase required only for targets."""
    for kernel in targets:
        before = _parse_semver_tuple(before_versions.get(kernel))
        after = _parse_semver_tuple(after_versions.get(kernel))
        if before is None or after is None or not after > before:
            return "version_not_upgraded"
    return None


def _map_suite_exit(codes: Tuple[int, int]) -> Tuple[int, Optional[str]]:
    if any(code == 2 for code in codes):
        return 2, "suite_blocked"
    if any(code != 0 for code in codes):
        return 1, "suite_failed"
    return 0, None


def _run_both_suites(
    runner: Callable[[str], int],
) -> Tuple[int, int]:
    return runner("ed001"), runner("ed003")


def _execute_before(
    record_path: Path,
    *,
    sha: str,
    env_alias: str,
    versions: Mapping[str, Any],
    runner: Callable[[str], int],
    now: datetime,
) -> Tuple[int, Optional[str], Tuple[int, int], bool]:
    """Before-phase orchestration: existing record wins, suites second.

    Returns (exit_code, reason, codes, ran_suites). The runner is
    invoked only when no record exists yet; the record is written
    only when both suites exit 0, via the no-overwrite publisher.
    ``ran_suites=False`` means a true pre-execution intercept (the
    only case where callers may report zero starts); a lost publish
    race after green suites returns ran_suites=True.
    """
    if record_path.exists():
        return 2, "record_exists", (0, 0), False
    codes = _run_both_suites(runner)
    exit_code, reason = _map_suite_exit(codes)
    if exit_code != 0:
        return exit_code, reason, codes, True
    record = {
        "commit": sha,
        "env_alias": env_alias,
        "task_set": TASK_SET,
        "captured_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "versions": {kernel: versions.get(kernel) for kernel in KERNELS},
        "suites": {"ed001": codes[0], "ed003": codes[1]},
    }
    if not _write_record(record_path, record):
        return 2, "record_exists", codes, True
    return 0, None, codes, True


def _execute_after(
    record_path: Path,
    *,
    sha: str,
    env_alias: str,
    now: datetime,
    versions: Mapping[str, Any],
    targets: Any,
    runner: Callable[[str], int],
) -> Tuple[int, Optional[str], Tuple[int, int], bool, Dict[str, Any]]:
    """After-phase orchestration: read-only validation before suites.

    Returns (exit_code, reason, codes, ran_suites, before_versions).
    The runner is invoked only after the stored record validates
    against SHA/alias/task set/recorded suite exits and the 7-day
    capture window. ``before_versions`` is the validated snapshot
    copied at validation time; callers must assess against it and
    never re-read the file (a concurrent rewrite must not move the
    baseline).
    """
    if not record_path.is_file():
        return 2, "record_missing", (0, 0), False, {}
    try:
        record = json.loads(record_path.read_text(encoding="utf-8"))
    except Exception:
        return 2, "record_mismatch", (0, 0), False, {}
    mismatch = _validate_record(
        record, current_sha=sha, env_alias=env_alias, now=now
    )
    if mismatch is not None:
        return 2, mismatch, (0, 0), False, {}
    before_versions = dict(record.get("versions") or {})
    codes = _run_both_suites(runner)
    exit_code, reason = _map_suite_exit(codes)
    if exit_code != 0:
        return exit_code, reason, codes, True, before_versions
    assess_reason = _assess_after(before_versions, versions, targets)
    if assess_reason is not None:
        return 1, assess_reason, codes, True, before_versions
    return 0, None, codes, True, before_versions


def _suites_result(codes: Tuple[int, int]) -> str:
    """Per-stage result for the suites stage alone (never blended
    with the version assessment or pre-execution intercepts)."""
    if codes == (0, 0):
        return "passed"
    if any(code == 2 for code in codes):
        return "blocked"
    return "failed"


def _write_record(path: Path, record: Dict[str, Any]) -> bool:
    """Atomically publish only when absent; never overwrite.

    The payload goes to a uniquely named exclusive temp file in the
    same directory, then ``os.link`` publishes it atomically: if the
    target appeared since any earlier check, link fails with
    FileExistsError and we return False leaving the winner intact.
    The temp file is removed on every path (success or failure).
    """
    tmp = path.parent / f".{path.name}.tmp-{uuid.uuid4().hex}"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(
                json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n"
            )
        try:
            os.link(tmp, path)
        except FileExistsError:
            return False
        return True
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


def _run_suite(name: str) -> int:
    repo_root = Path(__file__).resolve().parent.parent
    script = repo_root / _SUITE_SCRIPTS[name]
    proc = subprocess.run(
        [sys.executable, str(script)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return int(proc.returncode)


def _current_head(repo_root: Path) -> Optional[str]:
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
    except Exception:
        return None
    text = (proc.stdout or "").strip()
    if proc.returncode != 0 or not re.fullmatch(r"[0-9a-f]{40}", text):
        return None
    return text


def _check_source_origin() -> Tuple[bool, bool]:
    interpreter_ok = sys.version_info >= (3, 10)
    repo_root = Path(__file__).resolve().parent.parent
    root_text = str(repo_root)
    if root_text not in sys.path:
        sys.path.insert(0, root_text)
    try:
        import agenticx  # deferred: only after the env gate in main
    except Exception:
        return False, interpreter_ok
    module_file = getattr(agenticx, "__file__", "") or ""
    if not module_file:
        return False, interpreter_ok
    try:
        resolved = Path(module_file).resolve()
        package_root = (repo_root / "agenticx").resolve()
        inside = resolved == package_root or package_root in resolved.parents
    except Exception:
        return False, interpreter_ok
    return inside, interpreter_ok


def _entry_is_studio(app: Any) -> bool:
    try:
        paths = {getattr(route, "path", "") for route in app.routes}
    except Exception:
        return False
    return "/api/harnesses" in paths and "/api/chat" in paths


def _env_present(kernel: str) -> bool:
    return any(
        str(os.environ.get(name) or "").strip()
        for name in REQUIRED_ENV_ANY.get(kernel, ())
    )


def main() -> int:
    # --- Stage 0: pure environment gate (zero subprocesses) ----------
    env_reason = _check_env(os.environ)
    if env_reason is not None:
        return _blocked(env_reason)
    mode = str(os.environ.get("ED004_CAPTURE_MODE") or "").strip()
    env_alias = str(os.environ.get("ED004_ENV_ALIAS") or "").strip()
    record_path = Path(str(os.environ.get("ED004_RECORD_PATH") or "").strip())
    targets = (
        _parse_targets(str(os.environ.get("ED004_UPGRADE_TARGETS") or ""))
        if mode == "after"
        else frozenset()
    )

    # --- Stage 1: isolation (filesystem checks only) ------------------
    home = str(os.environ.get("HOME") or "")
    agx_home_text = str(os.environ.get("AGX_HOME") or "")
    if (
        not home
        or not Path(home).is_dir()
        or not agx_home_text
        or not Path(agx_home_text).is_dir()
    ):
        return _blocked("isolation_missing", source_from_current_tree=True)
    if str(os.environ.get("AGX_CODEX_EXECUTABLE") or "").strip() or str(
        os.environ.get("AGX_OPENCODE_EXECUTABLE") or ""
    ).strip():
        return _blocked(
            "executable_override_present", source_from_current_tree=True
        )
    os.environ.pop("AGX_CODEX_TRANSPORT", None)

    # --- Stage 2: source origin (in-process import only) -------------
    source_ok, interpreter_ok = _check_source_origin()
    if not interpreter_ok:
        return _blocked(
            "interpreter_too_old", source_from_current_tree=bool(source_ok)
        )
    if not source_ok:
        return _blocked("source_origin_mismatch", source_from_current_tree=False)

    suites_started = False
    try:
        if not str(os.environ.get("AGX_DESKTOP_TOKEN") or "").strip():
            os.environ["AGX_DESKTOP_TOKEN"] = secrets.token_hex(16)
        headers = {
            "x-agx-desktop-token": str(os.environ.get("AGX_DESKTOP_TOKEN") or "")
        }

        # Product imports are deliberately deferred until after the
        # pure-environment gate: importing them earlier would defeat
        # the zero-subprocess guarantee for unauthorized runs.
        from fastapi.testclient import TestClient

        from agenticx.harness.adapters.codex import CodexAdapter
        from agenticx.harness.adapters.opencode import OpenCodeAdapter
        from agenticx.harness.registry import HarnessRegistry
        from agenticx.studio.server import create_studio_app

        app = create_studio_app()
        if not _entry_is_studio(app):
            return _blocked(
                "boundary_unconfirmed",
                source_from_current_tree=True,
                deployment_entry_is_studio=False,
            )
        client = TestClient(app)

        # --- Stage 3: unified preflight (probes allowed from here) --
        registry = HarnessRegistry()
        registry.register(CodexAdapter())
        registry.register(OpenCodeAdapter())
        catalog_resp = client.get("/api/harnesses", headers=headers)
        catalog: Dict[str, Dict[str, Any]] = {}
        if catalog_resp.status_code == 200:
            for entry in (catalog_resp.json() or {}).get("harnesses") or []:
                if isinstance(entry, dict) and entry.get("harness_id"):
                    catalog[str(entry["harness_id"])] = entry

        versions: Dict[str, str] = {}
        first_reason: Optional[str] = None
        for kernel in KERNELS:
            adapter = registry.require(kernel)
            exe = shutil.which(adapter.executable())
            binary_present = exe is not None
            probed = adapter.kernel_version() if binary_present else ""
            version_ok = _parse_semver_tuple(probed) is not None
            if version_ok:
                versions[kernel] = str(probed).strip()
            env_present = _env_present(kernel)
            entry = catalog.get(kernel) or {}
            catalog_available = bool(
                binary_present
                and entry.get("available") is True
                and entry.get("builtin") is False
            )
            if not binary_present:
                reason = "missing_binary"
            elif not version_ok:
                reason = "version_unidentified"
            elif not env_present:
                reason = "env_missing"
            elif not catalog_available:
                reason = "catalog_unavailable"
            else:
                reason = "passed"
            if reason != "passed" and first_reason is None:
                first_reason = reason
            _emit(
                {
                    "kernel": kernel,
                    "stage": "preflight",
                    "result": "passed" if reason == "passed" else "blocked",
                    "reason": reason,
                    "mode": mode,
                    "source_from_current_tree": True,
                    "deployment_entry_is_studio": True,
                    "binary_present": bool(binary_present),
                    "version_ok": bool(version_ok),
                    "env_present": bool(env_present),
                    "catalog_available": bool(catalog_available),
                    "adapter_class": type(adapter).__name__
                    if type(adapter).__name__
                    in ("CodexAdapter", "OpenCodeAdapter")
                    else "other",
                }
            )
        if first_reason is not None:
            return _blocked(
                first_reason,
                source_from_current_tree=True,
                deployment_entry_is_studio=True,
            )

        repo_root = Path(__file__).resolve().parent.parent

        if mode == "before":
            # --- Stage 4 (before): helper refuses existing records
            # before invoking any suite, then suites, then publish. --
            sha = _current_head(repo_root)
            if sha is None:
                return _blocked(
                    "record_mismatch",
                    source_from_current_tree=True,
                    deployment_entry_is_studio=True,
                )
            exit_code, reason, codes, ran_suites = _execute_before(
                record_path,
                sha=sha,
                env_alias=env_alias,
                versions=versions,
                runner=_run_suite,
                now=datetime.now(timezone.utc),
            )
            suites_started = ran_suites
            if not ran_suites:
                # True pre-execution intercept: zero starts is proven.
                return _blocked(
                    reason or "record_exists",
                    source_from_current_tree=True,
                    deployment_entry_is_studio=True,
                )
            suites_reason = (
                "passed" if codes == (0, 0) else (reason or "suite_failed")
            )
            _emit(
                {
                    "stage": "suites",
                    "result": _suites_result(codes),
                    "reason": suites_reason,
                    "mode": mode,
                    "suite001_ok": codes[0] == 0,
                    "suite003_ok": codes[1] == 0,
                }
            )
            if reason == "record_exists":
                # Suites ran green but the publish race was lost:
                # suites passed, publication blocked -- not zero-start.
                _emit(
                    {
                        "stage": "version",
                        "result": "blocked",
                        "reason": "record_exists",
                        "mode": mode,
                        "suite001_ok": True,
                        "suite003_ok": True,
                        "source_from_current_tree": True,
                        "deployment_entry_is_studio": True,
                    }
                )
                return 2
            if exit_code != 0:
                return exit_code
            _emit(
                {
                    "stage": "version",
                    "result": "passed",
                    "reason": "passed",
                    "mode": mode,
                    "version_changed_codex": False,
                    "version_changed_opencode": False,
                    "suite001_ok": True,
                    "suite003_ok": True,
                    "source_from_current_tree": True,
                    "deployment_entry_is_studio": True,
                }
            )
            return 0

        # --- Stage 4 (after): helper validates the record read-only
        # BEFORE invoking any suite; suites run only on a valid record.
        sha = _current_head(repo_root)
        if sha is None:
            return _blocked(
                "record_mismatch",
                source_from_current_tree=True,
                deployment_entry_is_studio=True,
            )
        exit_code, reason, codes, ran_suites, before_versions = (
            _execute_after(
                record_path,
                sha=sha,
                env_alias=env_alias,
                now=datetime.now(timezone.utc),
                versions=versions,
                targets=targets,
                runner=_run_suite,
            )
        )
        suites_started = ran_suites
        if not ran_suites:
            # True pre-execution intercept (record validation): the
            # suites were never invoked, so zero starts is proven.
            return _blocked(
                reason or "record_mismatch",
                source_from_current_tree=True,
                deployment_entry_is_studio=True,
            )
        _emit(
            {
                "stage": "suites",
                "result": _suites_result(codes),
                "reason": "passed" if codes == (0, 0) else (reason or "suite_failed"),
                "mode": mode,
                "suite001_ok": codes[0] == 0,
                "suite003_ok": codes[1] == 0,
            }
        )
        if codes != (0, 0):
            return exit_code

        # Assess exclusively against the validated snapshot returned
        # by _execute_after -- never re-read the record file here.
        assess_reason = _assess_after(before_versions, versions, targets)
        changed = {
            kernel: versions.get(kernel) != before_versions.get(kernel)
            for kernel in KERNELS
        }
        upgraded = {
            kernel: bool(
                _parse_semver_tuple(versions.get(kernel))
                and _parse_semver_tuple(before_versions.get(kernel))
                and _parse_semver_tuple(versions.get(kernel))  # type: ignore[arg-type]
                > _parse_semver_tuple(before_versions.get(kernel))  # type: ignore[arg-type]
            )
            for kernel in KERNELS
        }
        _emit(
            {
                "stage": "version",
                "result": "passed" if assess_reason is None else "failed",
                "reason": assess_reason or "passed",
                "mode": mode,
                "version_changed_codex": changed["codex"],
                "version_changed_opencode": changed["opencode"],
                "upgraded_codex": upgraded["codex"],
                "upgraded_opencode": upgraded["opencode"],
                "suite001_ok": True,
                "suite003_ok": True,
                "source_from_current_tree": True,
                "deployment_entry_is_studio": True,
            }
        )
        return 0 if assess_reason is None else 1
    except Exception:
        _emit(
            {
                "stage": "preflight",
                "result": "failed" if suites_started else "blocked",
                "reason": "internal_error",
                "mode": mode,
            }
        )
        return 1 if suites_started else 2


if __name__ == "__main__":
    sys.exit(main())
