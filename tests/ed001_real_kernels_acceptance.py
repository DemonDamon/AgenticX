#!/usr/bin/env python3
"""ED-001 dedicated real-kernel acceptance entry point (NOT a pytest case).

This file is intentionally not named ``test_*.py`` so the daily pytest
collection (``python_files = ["test_*.py"]`` in pyproject.toml) never
collects it, never starts a paid external CLI, and never fails an
offline suite because a kernel binary is absent.

It may only run when the surrounding authorized test environment has
preset ``ED001_REAL_KERNELS=1`` and ``ED001_TARGET_SERVICE=studio``;
the judgment command in the ED-001 plan deliberately does not assign
those variables, so copying the command does not self-authorize.
The process must be launched with throwaway ``HOME`` and ``AGX_HOME``
already set before interpreter start (the plan's judgment command
creates them with mktemp and traps cleanup to those self-created
directories only). Real credential files are never copied into the
isolated HOME; credentials are environment variables only, and only
their presence (boolean) is ever reported.

Required credential environment names (presence of ANY one per kernel
counts; values are never read beyond a non-empty check or printed):

- codex: ``OPENAI_API_KEY`` or ``CODEX_ACCESS_TOKEN``
  (both named by the installed ``codex login --help`` text).
- opencode: ``OPENCODE_AUTH_CONTENT``, ``ANTHROPIC_API_KEY``,
  ``OPENAI_API_KEY`` or ``OPENCODE_API_KEY``. The opencode binary was
  not installed on the authoring machine, so this list could not be
  re-verified against its ``--help`` output offline; presence only
  proves an environment variable exists, never that it is accepted.
  Real acceptance can only be proven by a completed real turn.

Exit codes: 0 = Studio boundary verified in-environment and both real
kernel turns passed; 1 = preflight passed but a real turn/assertion
failed; 2 = blocked (not authorized, isolation, boundary, unified
preflight or environment incomplete; zero real turns started).

All stdout lines are JSON objects restricted to an allowlisted field
set (see ``_ALLOWED_FIELDS``). Raw provider frames, CLI stdout/stderr,
filesystem paths, message contents, sentinel values, session ids,
headers, credential values and exception texts are never emitted.
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

KERNELS: Tuple[str, ...] = ("codex", "opencode")

# Presence of ANY one name per kernel satisfies the env preflight.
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

_KNOWN_HARNESS_VALUES = frozenset({"codex", "opencode", "python-agent"})

_ALLOWED_FIELDS = frozenset(
    {
        "kernel",
        "stage",
        "result",
        "reason",
        "source_from_current_tree",
        "deployment_entry_is_studio",
        "binary_present",
        "version_ok",
        "env_present",
        "catalog_available",
        "file_present",
        "sentinel_match",
        "harness",
        "harness_status",
        "native_thread_reported",
        "adapter_class",
        "turns_started",
        "bound",
    }
)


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


def _sanitize_harness(value: Any) -> str:
    text = str(value or "")
    return text if text in _KNOWN_HARNESS_VALUES else "other"


def _env_present(kernel: str) -> bool:
    return any(
        str(os.environ.get(name) or "").strip()
        for name in REQUIRED_ENV_ANY.get(kernel, ())
    )


def _version_ok(executable: str) -> bool:
    try:
        proc = subprocess.run(
            [executable, "--version"],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
    except Exception:
        return False
    return proc.returncode == 0


def _check_source_origin() -> Tuple[bool, bool]:
    """Return (source_from_current_tree, interpreter_ok). Stdlib only
    until the ``import agenticx`` probe below."""
    interpreter_ok = sys.version_info >= (3, 10)
    repo_root = Path(__file__).resolve().parent.parent
    root_text = str(repo_root)
    if root_text not in sys.path:
        sys.path.insert(0, root_text)
    try:
        import agenticx  # deferred: only after the opt-in gate in main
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


def _run_kernel_turn(
    client: Any,
    manager: Any,
    kernel: str,
    headers: Dict[str, str],
    agx_home: Path,
    known_statuses: Any,
) -> Tuple[Dict[str, Any], bool]:
    """Execute one real turn for ``kernel``; returns (record, passed)."""
    record: Dict[str, Any] = {
        "kernel": kernel,
        "stage": "turn",
        "bound": False,
        "file_present": False,
        "sentinel_match": False,
        "harness": "other",
        "harness_status": "other",
        "native_thread_reported": False,
    }

    def fail(reason: str) -> Tuple[Dict[str, Any], bool]:
        record["result"] = "failed"
        record["reason"] = reason
        return record, False

    created = client.get("/api/session", headers=headers)
    if created.status_code != 200:
        return fail("internal_error")
    sid = str((created.json() or {}).get("session_id") or "")
    if not sid:
        return fail("internal_error")

    managed = manager.get(sid, touch=False)
    if managed is None:
        return fail("internal_error")
    workspace = agx_home / "ed001-workspaces" / kernel
    workspace.mkdir(parents=True, exist_ok=True)
    managed.studio_session.workspace_dir = str(workspace)

    bound_post = client.post(
        f"/api/sessions/{sid}/harness",
        headers=headers,
        json={"harness_id": kernel},
    )
    if bound_post.status_code != 200:
        return fail("attribution_mismatch")
    post_body = bound_post.json() or {}
    bound_get = client.get(f"/api/sessions/{sid}/harness", headers=headers)
    if bound_get.status_code != 200:
        return fail("attribution_mismatch")
    get_body = bound_get.json() or {}
    bound = (
        post_body.get("ok") is True
        and post_body.get("harness_id") == kernel
        and get_body.get("harness_id") == kernel
    )
    record["bound"] = bool(bound)
    if not bound:
        return fail("attribution_mismatch")

    sentinel = f"ED001-{kernel}-{uuid.uuid4().hex[:12]}"
    fname = f"ed001-{kernel}.txt"
    prompt = (
        f"请在当前工作目录新建文件 {fname}，文件内容只有一行：{sentinel}。"
        f"完成后只回复该哨兵字符串。"
    )

    saw_error = False
    try:
        with client.stream(
            "POST",
            "/api/chat",
            headers=headers,
            json={"session_id": sid, "user_input": prompt},
            timeout=300.0,
        ) as response:
            for raw_line in response.iter_lines():
                if raw_line and "harness_turn_failed" in str(raw_line):
                    saw_error = True
    except Exception as exc:  # category only; never the exception text
        name = type(exc).__name__.lower()
        if "timeout" in name:
            return fail("timeout")
        return fail("internal_error")
    if saw_error:
        return fail("turn_error")

    messages_resp = client.get(
        "/api/session/messages",
        headers=headers,
        params={"session_id": sid},
    )
    if messages_resp.status_code != 200:
        return fail("internal_error")
    rows = (messages_resp.json() or {}).get("messages") or []
    assistant: Dict[str, Any] = {}
    for row in reversed(rows):
        if isinstance(row, dict) and row.get("role") == "assistant":
            assistant = row
            break
    metadata = assistant.get("metadata") if isinstance(assistant, dict) else None
    if not isinstance(metadata, dict):
        metadata = {}
    record["harness"] = _sanitize_harness(metadata.get("harness"))
    status_value = str(metadata.get("harness_status") or "")
    record["harness_status"] = (
        status_value if status_value in known_statuses else "other"
    )
    native = metadata.get("native_thread_id")
    record["native_thread_reported"] = bool(
        isinstance(native, str) and native.strip()
    )

    target = workspace / fname
    record["file_present"] = target.is_file()
    if not record["file_present"]:
        return fail("sentinel_missing")
    try:
        content = target.read_text(encoding="utf-8")
    except Exception:
        return fail("internal_error")
    record["sentinel_match"] = content.strip() == sentinel
    if not record["sentinel_match"]:
        return fail("sentinel_missing")
    if record["harness"] != kernel or record["harness_status"] != "success":
        return fail("attribution_mismatch")
    if sentinel not in str(assistant.get("content") or ""):
        return fail("attribution_mismatch")

    record["result"] = "passed"
    record["reason"] = "passed"
    return record, True


def main() -> int:
    # --- Gate 1: explicit opt-in, before any product import ----------
    if os.environ.get("ED001_REAL_KERNELS") != "1":
        return _blocked("opt_in_missing")

    # --- Gate 2: current-tree source origin + interpreter ------------
    source_ok, interpreter_ok = _check_source_origin()
    if not interpreter_ok:
        return _blocked(
            "interpreter_too_old", source_from_current_tree=bool(source_ok)
        )
    if not source_ok:
        return _blocked("source_origin_mismatch", source_from_current_tree=False)

    # --- Gate 3: process-pre-created isolation -----------------------
    home = str(os.environ.get("HOME") or "")
    agx_home_text = str(os.environ.get("AGX_HOME") or "")
    if (
        not home
        or not Path(home).is_dir()
        or not agx_home_text
        or not Path(agx_home_text).is_dir()
    ):
        return _blocked(
            "isolation_missing",
            source_from_current_tree=True,
            turns_started=0,
        )
    agx_home = Path(agx_home_text)
    if str(os.environ.get("AGX_CODEX_EXECUTABLE") or "").strip() or str(
        os.environ.get("AGX_OPENCODE_EXECUTABLE") or ""
    ).strip():
        return _blocked(
            "executable_override_present", source_from_current_tree=True
        )
    # Default transport only: drop an inherited transport override in
    # this process so the adapter selects its default real transport.
    os.environ.pop("AGX_CODEX_TRANSPORT", None)

    # --- Gate 4: target boundary, environment + real entry -----------
    if os.environ.get("ED001_TARGET_SERVICE") != "studio":
        return _blocked(
            "boundary_unconfirmed",
            source_from_current_tree=True,
            deployment_entry_is_studio=False,
        )

    turns_started = 0
    try:
        # Process-local desktop token for the in-process TestClient; the
        # value is generated here, never printed, never persisted.
        if not str(os.environ.get("AGX_DESKTOP_TOKEN") or "").strip():
            os.environ["AGX_DESKTOP_TOKEN"] = secrets.token_hex(16)
        token = str(os.environ.get("AGX_DESKTOP_TOKEN") or "")
        headers = {"x-agx-desktop-token": token}

        from fastapi.testclient import TestClient

        from agenticx.harness.registry import default_registry
        from agenticx.harness.types import TURN_STATUSES
        from agenticx.studio.harness_wiring import harness_registry
        from agenticx.studio.server import create_studio_app

        app = create_studio_app()
        entry_ok = _entry_is_studio(app)
        if not entry_ok:
            return _blocked(
                "boundary_unconfirmed",
                source_from_current_tree=True,
                deployment_entry_is_studio=False,
            )
        client = TestClient(app)
        manager = app.state.session_manager

        # --- Gate 5: unified preflight for BOTH kernels --------------
        descriptors = {
            d.harness_id: d for d in default_registry().descriptors()
        }
        catalog_resp = client.get("/api/harnesses", headers=headers)
        catalog: Dict[str, Dict[str, Any]] = {}
        if catalog_resp.status_code == 200:
            for entry in (catalog_resp.json() or {}).get("harnesses") or []:
                if isinstance(entry, dict) and entry.get("harness_id"):
                    catalog[str(entry["harness_id"])] = entry

        preflight: Dict[str, Dict[str, Any]] = {}
        first_reason: Optional[str] = None
        for kernel in KERNELS:
            exe = shutil.which(kernel)
            binary_present = exe is not None
            version_ok = _version_ok(exe) if binary_present else False
            env_present = _env_present(kernel)
            descriptor = descriptors.get(kernel)
            descriptor_available = bool(
                descriptor is not None and descriptor.available
            )
            catalog_entry = catalog.get(kernel) or {}
            catalog_available = bool(
                descriptor_available
                and catalog_entry.get("available") is True
                and catalog_entry.get("builtin") is False
            )
            try:
                adapter = harness_registry().require(kernel)
                adapter_class = type(adapter).__name__
                adapter_match = (
                    adapter_class == _ADAPTER_CLASS_BY_KERNEL[kernel]
                    and binary_present
                    and shutil.which(adapter.executable()) == exe
                )
            except Exception:
                adapter_class = "other"
                adapter_match = False
            if not binary_present:
                reason = "missing_binary"
            elif not version_ok:
                reason = "version_failed"
            elif not env_present:
                reason = "env_missing"
            elif not catalog_available:
                reason = "catalog_unavailable"
            elif not adapter_match:
                reason = "adapter_mismatch"
            else:
                reason = "passed"
            if reason != "passed" and first_reason is None:
                first_reason = reason
            preflight[kernel] = {
                "kernel": kernel,
                "stage": "preflight",
                "result": "passed" if reason == "passed" else "blocked",
                "reason": reason,
                "source_from_current_tree": True,
                "deployment_entry_is_studio": True,
                "binary_present": bool(binary_present),
                "version_ok": bool(version_ok),
                "env_present": bool(env_present),
                "catalog_available": bool(catalog_available),
                "adapter_class": adapter_class
                if adapter_class in ("CodexAdapter", "OpenCodeAdapter")
                else "other",
                "turns_started": 0,
            }

        for kernel in KERNELS:
            _emit(preflight[kernel])

        if first_reason is not None:
            _emit(
                {
                    "stage": "preflight",
                    "result": "blocked",
                    "reason": first_reason,
                    "source_from_current_tree": True,
                    "deployment_entry_is_studio": True,
                    "turns_started": 0,
                }
            )
            return 2

        # --- Stage 6: real turns, sequential, both must pass ---------
        for index, kernel in enumerate(KERNELS):
            turns_started += 1
            record, passed = _run_kernel_turn(
                client, manager, kernel, headers, agx_home, TURN_STATUSES
            )
            record["turns_started"] = turns_started
            _emit(record)
            if not passed:
                for remaining in KERNELS[index + 1 :]:
                    _emit(
                        {
                            "kernel": remaining,
                            "stage": "turn",
                            "result": "not_started",
                            "reason": "internal_error"
                            if record.get("reason") == "internal_error"
                            else "turn_error",
                            "turns_started": turns_started,
                        }
                    )
                return 1

        _emit(
            {
                "stage": "turn",
                "result": "passed",
                "reason": "passed",
                "source_from_current_tree": True,
                "deployment_entry_is_studio": True,
                "turns_started": turns_started,
            }
        )
        return 0
    except Exception:
        _emit(
            {
                "stage": "preflight",
                "result": "failed" if turns_started else "blocked",
                "reason": "internal_error",
                "turns_started": turns_started,
            }
        )
        return 1 if turns_started else 2


if __name__ == "__main__":
    sys.exit(main())
