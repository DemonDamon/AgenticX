"""Meta-Agent tool definitions and dispatcher for PRV recording.

Author: Damon Li
"""

from __future__ import annotations

import base64
import binascii
import os
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from agenticx.tools.prv.comparator import PrvAcceptanceComparator
from agenticx.tools.prv.composer import PrvComposer
from agenticx.tools.prv.models import PrvStep
from agenticx.tools.prv.store import PrvRunStore, default_prv_root, validate_prv_id

PRV_TOOL_NAMES = (
    "prv_start_recording",
    "prv_record_step",
    "prv_compose_video",
    "prv_compare_acceptance",
)

_DISABLED_VALUES = {"0", "false", "off", "no"}

_BBOX_SCHEMA = {
    "type": "object",
    "properties": {
        "x": {"type": "integer"},
        "y": {"type": "integer"},
        "width": {"type": "integer"},
        "height": {"type": "integer"},
    },
    "required": ["x", "y", "width", "height"],
    "additionalProperties": False,
}

PRV_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "prv_start_recording",
            "description": (
                "Start a new PRV or acceptance recording run on local disk. "
                "Returns the persisted manifest. Use kind='prv' for a product "
                "requirement video baseline and kind='acceptance' for an "
                "end-to-end acceptance recording."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "session_id": {"type": "string"},
                    "run_id": {"type": "string"},
                    "kind": {"type": "string", "enum": ["prv", "acceptance"]},
                    "title": {"type": "string"},
                    "baseline_run_id": {"type": "string"},
                },
                "required": ["session_id"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "prv_record_step",
            "description": (
                "Append one step to a PRV or acceptance run. Provide an "
                "optional base64 PNG frame (frame_b64, bare or data URI) plus "
                "action, target label, bbox and narration/caption text."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "session_id": {"type": "string"},
                    "run_id": {"type": "string"},
                    "step_index": {"type": "integer"},
                    "timestamp_ms": {"type": "integer"},
                    "action": {"type": "string"},
                    "target_label": {"type": "string"},
                    "selector_hint": {"type": "string"},
                    "bbox": _BBOX_SCHEMA,
                    "narration": {"type": "string"},
                    "caption": {"type": "string"},
                    "verify_status": {"type": "string"},
                    "generation_id": {"type": "integer"},
                    "duration_ms": {"type": "integer"},
                    "frame_b64": {"type": "string"},
                },
                "required": ["run_id", "action"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "prv_compose_video",
            "description": (
                "Compose a recorded run into output.mp4 (when ffmpeg is "
                "available) and an always-available offline replay.html. "
                "Returns the compose result and refreshed manifest."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "session_id": {"type": "string"},
                    "run_id": {"type": "string"},
                    "prefer_ffmpeg": {"type": "boolean"},
                },
                "required": ["run_id"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "prv_compare_acceptance",
            "description": (
                "Compare a PRV baseline run against an acceptance run step "
                "by step and persist compare_report.json plus compare.html."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "session_id": {"type": "string"},
                    "prv_session_id": {"type": "string"},
                    "acceptance_session_id": {"type": "string"},
                    "prv_run_id": {"type": "string"},
                    "acceptance_run_id": {"type": "string"},
                    "visual_diff_threshold": {"type": "number"},
                },
                "required": ["prv_run_id", "acceptance_run_id"],
                "additionalProperties": False,
            },
        },
    },
]


def prv_tools_enabled() -> bool:
    """Return False only when AGX_PRV_ENABLED explicitly disables PRV tools."""
    raw = os.environ.get("AGX_PRV_ENABLED")
    if raw is None:
        return True
    return str(raw).strip().lower() not in _DISABLED_VALUES


def merge_prv_tools_into(tool_list: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Append PRV tool specs that are not already present in the tool list."""
    if not prv_tools_enabled():
        return tool_list
    seen: set[str] = set()
    for tool in tool_list:
        if not isinstance(tool, dict):
            continue
        fn = tool.get("function", {})
        if isinstance(fn, dict):
            name = str(fn.get("name", "") or "").strip()
            if name:
                seen.add(name)
    out = list(tool_list)
    for spec in PRV_TOOLS:
        fn = spec.get("function", {})
        name = str(fn.get("name", "") or "").strip()
        if not name or name in seen:
            continue
        out.append(spec)
        seen.add(name)
    return out


def _resolve_root(store_root: Optional[Path | str] = None) -> Path:
    if store_root is not None:
        return Path(store_root)
    env_root = os.environ.get("AGX_PRV_ROOT")
    if env_root:
        return Path(env_root)
    return default_prv_root()


def _session_id_from(session: Any, arguments: dict[str, Any]) -> Optional[str]:
    direct = arguments.get("session_id")
    if direct:
        return str(direct)
    if isinstance(session, dict):
        for key in ("session_id", "id"):
            value = session.get(key)
            if value:
                return str(value)
        return None
    for attr in ("session_id", "id"):
        value = getattr(session, attr, None)
        if value:
            return str(value)
    return None


def _find_run_dir(
    store: PrvRunStore, session_id: Optional[str], run_id: str
) -> Path:
    """Resolve a run directory, searching across sessions when needed."""
    validate_prv_id(run_id, "run_id")
    if session_id:
        validate_prv_id(session_id, "session_id")
        directory = store.run_dir(session_id, run_id)
        if not (directory / "manifest.json").exists():
            raise FileNotFoundError(f"run not found: {run_id}")
        return directory
    for manifest in store.list_runs():
        if manifest.run_id == run_id:
            return store.run_dir(manifest.session_id, manifest.run_id)
    raise FileNotFoundError(f"run not found: {run_id}")


def _decode_frame_b64(value: Any) -> Optional[bytes]:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    if text.startswith("data:"):
        _, _, text = text.partition(",")
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"invalid frame_b64: {exc}") from exc


def _optional_int(value: Any, default: int) -> int:
    if value is None:
        return default
    return int(value)


def _build_step(payload: dict[str, Any], existing_count: int) -> PrvStep:
    return PrvStep(
        step_index=_optional_int(payload.get("step_index"), existing_count + 1),
        timestamp_ms=_optional_int(
            payload.get("timestamp_ms"), int(time.time() * 1000)
        ),
        action=str(payload.get("action", "") or ""),
        target_label=str(payload.get("target_label", "") or ""),
        selector_hint=payload.get("selector_hint"),
        bbox=payload.get("bbox"),
        narration=str(payload.get("narration", "") or ""),
        caption=str(payload.get("caption", "") or ""),
        verify_status=str(payload.get("verify_status", "confirmed") or "confirmed"),
        generation_id=_optional_int(payload.get("generation_id"), 0),
        duration_ms=_optional_int(payload.get("duration_ms"), 2000),
    )


def _dispatch_start(
    arguments: dict[str, Any], session: Any, store: PrvRunStore
) -> dict[str, Any]:
    session_id = _session_id_from(session, arguments)
    if not session_id:
        return {"ok": False, "error": "session_id is required"}
    run_id = str(arguments.get("run_id") or "")
    if not run_id:
        run_id = f"prv_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
    manifest = store.create_run(
        session_id=session_id,
        run_id=run_id,
        kind=str(arguments.get("kind") or "prv"),
        title=str(arguments.get("title", "") or ""),
        baseline_run_id=arguments.get("baseline_run_id") or None,
    )
    return {"ok": True, "manifest": manifest.to_dict()}


def _dispatch_record_step(
    arguments: dict[str, Any], session: Any, store: PrvRunStore
) -> dict[str, Any]:
    run_id = str(arguments.get("run_id") or "")
    if not run_id:
        return {"ok": False, "error": "run_id is required"}
    if not str(arguments.get("action", "") or ""):
        return {"ok": False, "error": "action is required"}
    session_id = _session_id_from(session, arguments)
    run_dir = _find_run_dir(store, session_id, run_id)
    frame_bytes = _decode_frame_b64(arguments.get("frame_b64"))
    steps = store.read_steps(run_dir)
    step = _build_step(arguments, len(steps))
    store.append_step_to_dir(run_dir, step, frame_bytes=frame_bytes)
    manifest = store.read_manifest(run_dir)
    return {"ok": True, "step": step.to_dict(), "manifest": manifest.to_dict()}


def _dispatch_compose(
    arguments: dict[str, Any], session: Any, store: PrvRunStore
) -> dict[str, Any]:
    run_id = str(arguments.get("run_id") or "")
    if not run_id:
        return {"ok": False, "error": "run_id is required"}
    session_id = _session_id_from(session, arguments)
    run_dir = _find_run_dir(store, session_id, run_id)
    prefer = arguments.get("prefer_ffmpeg", True)
    result = PrvComposer(store=store).compose(
        run_dir, prefer_ffmpeg=bool(prefer)
    )
    if not result.ok:
        return {
            "ok": False,
            "error": result.error or "compose_failed",
            "result": result.to_dict(),
        }
    manifest = store.read_manifest(run_dir)
    return {
        "ok": True,
        "result": result.to_dict(),
        "manifest": manifest.to_dict(),
    }


def _dispatch_compare(
    arguments: dict[str, Any], session: Any, store: PrvRunStore
) -> dict[str, Any]:
    prv_run_id = str(
        arguments.get("prv_run_id") or arguments.get("baseline_run_id") or ""
    )
    acceptance_run_id = str(arguments.get("acceptance_run_id") or "")
    if not prv_run_id or not acceptance_run_id:
        return {
            "ok": False,
            "error": "prv_run_id and acceptance_run_id are required",
        }
    shared_session = _session_id_from(session, arguments)
    prv_session = str(
        arguments.get("prv_session_id") or shared_session or ""
    ) or None
    acc_session = str(
        arguments.get("acceptance_session_id") or shared_session or ""
    ) or None
    prv_dir = _find_run_dir(store, prv_session, prv_run_id)
    acc_dir = _find_run_dir(store, acc_session, acceptance_run_id)
    threshold_raw = arguments.get("visual_diff_threshold", 0.15)
    threshold = float(threshold_raw) if threshold_raw is not None else 0.15
    report = PrvAcceptanceComparator(store=store).compare(
        prv_dir,
        acc_dir,
        output_dir=prv_dir,
        visual_diff_threshold=threshold,
    )
    return {
        "ok": True,
        "report": report.to_dict(),
        "compare_json_path": str(report.report_path) if report.report_path else None,
        "compare_html_path": str(report.html_path) if report.html_path else None,
    }


def dispatch_prv_tool(
    name: str,
    arguments: dict[str, Any] | None,
    session: Any = None,
    store_root: Optional[Path | str] = None,
) -> dict[str, Any]:
    """Synchronously dispatch one PRV tool call and return a JSON-ready dict."""
    if not prv_tools_enabled():
        return {"ok": False, "error": "prv_disabled"}
    args: dict[str, Any] = arguments or {}
    store = PrvRunStore(root=_resolve_root(store_root))
    try:
        if name == "prv_start_recording":
            return _dispatch_start(args, session, store)
        if name == "prv_record_step":
            return _dispatch_record_step(args, session, store)
        if name == "prv_compose_video":
            return _dispatch_compose(args, session, store)
        if name == "prv_compare_acceptance":
            return _dispatch_compare(args, session, store)
    except FileNotFoundError as exc:
        return {"ok": False, "error": str(exc)}
    except (ValueError, KeyError, TypeError) as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": False, "error": f"unknown prv tool: {name}"}
