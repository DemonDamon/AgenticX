#!/usr/bin/env python3
"""ED-003 dedicated kernel-switch acceptance entry point.

NOT a pytest case: this file is intentionally not named ``test_*.py``
so daily collection never runs it. It may only execute when the
surrounding authorized test environment preset
``ED003_REAL_KERNELS=1``, ``ED003_TARGET_SERVICE=studio`` and one
shared chat config (``ED003_CHAT_PROVIDER`` / ``ED003_CHAT_MODEL``);
the plan's judgment command deliberately assigns none of them.
The process must be launched with throwaway ``HOME`` and ``AGX_HOME``
already set before interpreter start. Credential files are never
copied into the isolated HOME; credentials are environment variables
only and only their presence (boolean) is reported.

Sequence (single Studio session, one shared provider/model): bind
codex, real task A, switch to opencode, real task B, switch back to
codex, real task C. The handoff injection acknowledgement never
counts as a task result; each segment is judged by its own sentinel
file plus the read-back assistant attribution.

Exit codes: 0 = both switches and all three real tasks passed;
1 = gates passed but a switch/task/assertion failed;
2 = blocked (authorization, isolation, boundary, source, unified
preflight or shared-config environment incomplete; zero turns).

All stdout lines are JSON restricted to ``_ALLOWED_FIELDS``. Raw
provider frames, CLI stdout/stderr, paths, message contents,
sentinel values, session ids, config values, credential values and
exception texts are never emitted.

Required credential environment names (presence of ANY one per kernel
counts): codex ``OPENAI_API_KEY``/``CODEX_ACCESS_TOKEN`` (named by
the installed ``codex login --help``); opencode
``OPENCODE_AUTH_CONTENT``/``ANTHROPIC_API_KEY``/``OPENAI_API_KEY``/
``OPENCODE_API_KEY`` (not re-verifiable offline when the binary is
absent; acceptance is proven only by completed real turns).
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
_STRATEGIES = frozenset(
    {"resume", "delta", "full_summary", "manual_context", "noop", "builtin"}
)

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
        "config_present",
        "file_present",
        "sentinel_match",
        "harness",
        "harness_status",
        "native_thread_reported",
        "adapter_class",
        "turns_started",
        "bound",
        "from_kernel",
        "to_kernel",
        "strategy",
        "switch_ok",
        "boundaries_seen",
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


def _sanitize_strategy(value: Any) -> str:
    text = str(value or "")
    return text if text in _STRATEGIES else "other"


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


def _run_task(
    client: Any,
    sid: str,
    workspace: Path,
    kernel: str,
    label: str,
    fname: str,
    provider: str,
    model: str,
    headers: Dict[str, str],
    known_statuses: Any,
) -> Tuple[Dict[str, Any], bool, bool]:
    """One real user task. Returns (record, passed, native_reported)."""
    record: Dict[str, Any] = {
        "kernel": kernel,
        "stage": "turn",
        "file_present": False,
        "sentinel_match": False,
        "harness": "other",
        "harness_status": "other",
        "native_thread_reported": False,
    }

    def fail(reason: str) -> Tuple[Dict[str, Any], bool, bool]:
        record["result"] = "failed"
        record["reason"] = reason
        return record, False, False

    sentinel = f"ED003-{label}-{uuid.uuid4().hex[:12]}"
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
            json={
                "session_id": sid,
                "user_input": prompt,
                "provider": provider,
                "model": model,
            },
            timeout=300.0,
        ) as response:
            for raw_line in response.iter_lines():
                if raw_line and "harness_turn_failed" in str(raw_line):
                    saw_error = True
    except Exception as exc:  # category only; never the exception text
        if "timeout" in type(exc).__name__.lower():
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
    native_reported = bool(isinstance(native, str) and native.strip())
    record["native_thread_reported"] = native_reported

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
    return record, True, native_reported


def _run_switch(
    client: Any,
    sid: str,
    from_kernel: str,
    to_kernel: str,
    headers: Dict[str, str],
) -> Tuple[Dict[str, Any], bool]:
    record: Dict[str, Any] = {
        "stage": "switch",
        "from_kernel": _sanitize_harness(from_kernel),
        "to_kernel": _sanitize_harness(to_kernel),
        "strategy": "other",
        "switch_ok": False,
        "bound": False,
    }

    def fail(reason: str) -> Tuple[Dict[str, Any], bool]:
        record["result"] = "failed"
        record["reason"] = reason
        return record, False

    resp = client.post(
        f"/api/sessions/{sid}/harness/switch",
        headers=headers,
        json={"harness_id": to_kernel},
    )
    if resp.status_code != 200:
        # Fail-closed evidence: binding read-back must still name the
        # previous kernel; no target task may be started afterwards.
        back = client.get(f"/api/sessions/{sid}/harness", headers=headers)
        still_previous = False
        if back.status_code == 200:
            still_previous = (
                (back.json() or {}).get("harness_id") == from_kernel
            )
        record["bound"] = bool(still_previous)
        return fail("switch_failed")
    body = resp.json() or {}
    switch = body.get("switch") if isinstance(body.get("switch"), dict) else {}
    record["strategy"] = _sanitize_strategy(switch.get("strategy"))
    record["from_kernel"] = _sanitize_harness(switch.get("from") or from_kernel)
    record["to_kernel"] = _sanitize_harness(switch.get("to") or to_kernel)
    ok = bool(
        body.get("ok") is True
        and switch.get("to") == to_kernel
        and switch.get("from") == from_kernel
        and switch.get("turn_status") == "success"
    )
    record["switch_ok"] = ok
    if not ok:
        return fail("switch_failed")
    bound_get = client.get(f"/api/sessions/{sid}/harness", headers=headers)
    record["bound"] = bool(
        bound_get.status_code == 200
        and (bound_get.json() or {}).get("harness_id") == to_kernel
    )
    if not record["bound"]:
        return fail("switch_failed")
    record["result"] = "passed"
    record["reason"] = "passed"
    return record, True


def main() -> int:
    # --- Gate 1: explicit opt-in, before any product import ----------
    if os.environ.get("ED003_REAL_KERNELS") != "1":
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
            "isolation_missing", source_from_current_tree=True, turns_started=0
        )
    agx_home = Path(agx_home_text)
    if str(os.environ.get("AGX_CODEX_EXECUTABLE") or "").strip() or str(
        os.environ.get("AGX_OPENCODE_EXECUTABLE") or ""
    ).strip():
        return _blocked(
            "executable_override_present", source_from_current_tree=True
        )
    os.environ.pop("AGX_CODEX_TRANSPORT", None)

    # --- Gate 4: target boundary declaration -------------------------
    if os.environ.get("ED003_TARGET_SERVICE") != "studio":
        return _blocked(
            "boundary_unconfirmed",
            source_from_current_tree=True,
            deployment_entry_is_studio=False,
        )

    # --- Gate 5: one shared chat config preset -----------------------
    provider = str(os.environ.get("ED003_CHAT_PROVIDER") or "").strip()
    model = str(os.environ.get("ED003_CHAT_MODEL") or "").strip()
    config_present = bool(provider and model)
    if not config_present:
        return _blocked(
            "config_missing",
            source_from_current_tree=True,
            config_present=False,
        )

    turns_started = 0
    try:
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
        if not _entry_is_studio(app):
            return _blocked(
                "boundary_unconfirmed",
                source_from_current_tree=True,
                deployment_entry_is_studio=False,
                config_present=True,
            )
        client = TestClient(app)
        manager = app.state.session_manager

        # --- Gate 6: unified preflight for BOTH kernels --------------
        descriptors = {
            d.harness_id: d for d in default_registry().descriptors()
        }
        catalog_resp = client.get("/api/harnesses", headers=headers)
        catalog: Dict[str, Dict[str, Any]] = {}
        if catalog_resp.status_code == 200:
            for entry in (catalog_resp.json() or {}).get("harnesses") or []:
                if isinstance(entry, dict) and entry.get("harness_id"):
                    catalog[str(entry["harness_id"])] = entry

        first_reason: Optional[str] = None
        preflight_records: List[Dict[str, Any]] = []
        for kernel in KERNELS:
            exe = shutil.which(kernel)
            binary_present = exe is not None
            version_ok = _version_ok(exe) if binary_present else False
            env_present = _env_present(kernel)
            descriptor = descriptors.get(kernel)
            catalog_entry = catalog.get(kernel) or {}
            catalog_available = bool(
                descriptor is not None
                and descriptor.available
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
            preflight_records.append(
                {
                    "kernel": kernel,
                    "stage": "preflight",
                    "result": "passed" if reason == "passed" else "blocked",
                    "reason": reason,
                    "source_from_current_tree": True,
                    "deployment_entry_is_studio": True,
                    "config_present": True,
                    "binary_present": bool(binary_present),
                    "version_ok": bool(version_ok),
                    "env_present": bool(env_present),
                    "catalog_available": bool(catalog_available),
                    "adapter_class": adapter_class
                    if adapter_class in ("CodexAdapter", "OpenCodeAdapter")
                    else "other",
                    "turns_started": 0,
                }
            )
        for record in preflight_records:
            _emit(record)
        if first_reason is not None:
            _emit(
                {
                    "stage": "preflight",
                    "result": "blocked",
                    "reason": first_reason,
                    "source_from_current_tree": True,
                    "deployment_entry_is_studio": True,
                    "config_present": True,
                    "turns_started": 0,
                }
            )
            return 2

        # --- Stage 7: bind codex, set the one shared config ----------
        created = client.get("/api/session", headers=headers)
        if created.status_code != 200:
            _emit(
                {
                    "stage": "turn",
                    "result": "failed",
                    "reason": "internal_error",
                    "turns_started": 0,
                }
            )
            return 1
        sid = str((created.json() or {}).get("session_id") or "")
        managed = manager.get(sid, touch=False) if sid else None
        if managed is None:
            _emit(
                {
                    "stage": "turn",
                    "result": "failed",
                    "reason": "internal_error",
                    "turns_started": 0,
                }
            )
            return 1
        workspace = agx_home / "ed003-workspaces"
        workspace.mkdir(parents=True, exist_ok=True)
        managed.studio_session.workspace_dir = str(workspace)

        bound_post = client.post(
            f"/api/sessions/{sid}/harness",
            headers=headers,
            json={"harness_id": "codex"},
        )
        if bound_post.status_code != 200 or (
            bound_post.json() or {}
        ).get("harness_id") != "codex":
            _emit(
                {
                    "kernel": "codex",
                    "stage": "turn",
                    "result": "failed",
                    "reason": "attribution_mismatch",
                    "bound": False,
                    "turns_started": 0,
                }
            )
            return 1
        if not manager.set_session_model(
            sid, provider=provider, model=model
        ):
            _emit(
                {
                    "kernel": "codex",
                    "stage": "turn",
                    "result": "failed",
                    "reason": "internal_error",
                    "bound": True,
                    "turns_started": 0,
                }
            )
            return 1

        # --- Stage 8: task A -> switch -> task B -> switch back -> C --
        plan_steps = [
            ("a", "ed003-a.txt", "codex"),
            ("b", "ed003-b.txt", "opencode"),
            ("c", "ed003-c.txt", "codex"),
        ]
        native_reported_a = False
        for index, (label, fname, kernel) in enumerate(plan_steps):
            if index > 0:
                from_kernel = plan_steps[index - 1][2]
                switch_record, switched = _run_switch(
                    client, sid, from_kernel, kernel, headers
                )
                switch_record["turns_started"] = turns_started
                _emit(switch_record)
                if not switched:
                    return 1
                if label == "c" and native_reported_a:
                    if switch_record.get("strategy") != "resume":
                        switch_record["result"] = "failed"
                        switch_record["reason"] = "attribution_mismatch"
                        _emit(switch_record)
                        return 1
            turns_started += 1
            record, passed, native_reported = _run_task(
                client,
                sid,
                workspace,
                kernel,
                label,
                fname,
                provider,
                model,
                headers,
                TURN_STATUSES,
            )
            record["turns_started"] = turns_started
            _emit(record)
            if label == "a":
                native_reported_a = native_reported
            if not passed:
                return 1

        # Boundary read-back: exactly two switch rows, in order.
        messages_resp = client.get(
            "/api/session/messages",
            headers=headers,
            params={"session_id": sid},
        )
        boundaries_seen = 0
        boundary_targets: List[str] = []
        if messages_resp.status_code == 200:
            for row in (messages_resp.json() or {}).get("messages") or []:
                if not isinstance(row, dict):
                    continue
                meta = row.get("metadata") if isinstance(
                    row.get("metadata"), dict
                ) else {}
                if meta.get("kind") == "harness_switch":
                    boundaries_seen += 1
                    boundary_targets.append(
                        _sanitize_harness(meta.get("to_harness"))
                    )
        boundaries_ok = boundaries_seen == 2 and boundary_targets == [
            "opencode",
            "codex",
        ]
        _emit(
            {
                "stage": "turn",
                "result": "passed" if boundaries_ok else "failed",
                "reason": "passed" if boundaries_ok else "attribution_mismatch",
                "boundaries_seen": boundaries_seen,
                "source_from_current_tree": True,
                "deployment_entry_is_studio": True,
                "config_present": True,
                "turns_started": turns_started,
            }
        )
        return 0 if boundaries_ok else 1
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
