#!/usr/bin/env python3
"""Diagnose local AgenticX replay runs and enterprise trace-upload settings.

Numbers come from the on-disk replay ledger under the AgenticX home. This
script does not query the enterprise observability database. A connectivity
probe, when requested, posts an empty JSON body and never prints the PAT.

Author: Damon Li
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


_ID_DISALLOWED = re.compile(r"[^A-Za-z0-9._:-]")
_MODEL_EVENT_TYPES = frozenset(
    {
        "context_stats",
        "assistant_output_started",
        "assistant_output_completed",
        "error",
    }
)
_ZERO_USAGE = {
    "input_tokens": 0,
    "output_tokens": 0,
    "reasoning_tokens": 0,
    "total_tokens": 0,
}


def configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except (OSError, ValueError):
            continue


def default_home() -> Path:
    for key in ("AGX_HOME", "AGENTICX_HOME"):
        raw = os.environ.get(key, "").strip()
        if raw:
            return Path(raw).expanduser()
    pointer = Path.home() / ".agenticx" / "data_root.json"
    if pointer.is_file():
        try:
            payload = json.loads(pointer.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            payload = None
        if isinstance(payload, dict):
            data_dir = str(payload.get("data_dir") or "").strip()
            if data_dir:
                return Path(data_dir).expanduser()
    return Path.home() / ".agenticx"


def percentile(values: list[int], percent: float) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    rank = math.ceil(percent / 100.0 * len(ordered)) - 1
    rank = max(0, min(rank, len(ordered) - 1))
    return ordered[rank]


def enterprise_trace_id(session_id: str, run_id: str) -> str:
    session = _ID_DISALLOWED.sub("", session_id) or "s"
    run = _ID_DISALLOWED.sub("", run_id) or "r"
    if len(session) + 1 + len(run) > 120:
        run = run[: max(1, 118)]
        session = session[: max(1, 120 - 1 - len(run))]
        body = f"{session}:{run}"
        if len(body) > 120:
            body = body[:120]
    else:
        body = f"{session}:{run}"
    return f"near:{body}"


def _clip(value: object, limit: int) -> str:
    text = str(value or "").strip()
    if len(text) <= limit:
        return text
    return text[:limit]


def _as_float(value: object) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def _nonneg_int(value: object) -> int:
    if isinstance(value, bool) or value is None:
        return 0
    try:
        number = int(value)
    except (TypeError, ValueError):
        return 0
    if number < 0:
        return 0
    if number > 2_147_483_647:
        return 2_147_483_647
    return number


def _payload(event: dict[str, Any]) -> dict[str, Any]:
    payload = event.get("payload")
    if isinstance(payload, dict):
        return payload
    return {}


def _parse_usage(source: dict[str, Any]) -> dict[str, int] | None:
    found = False

    def take(*keys: str) -> int:
        nonlocal found
        for key in keys:
            if key in source:
                found = True
                return _nonneg_int(source.get(key))
        return 0

    counts = {
        "input_tokens": take("input_tokens", "prompt_tokens"),
        "output_tokens": take("output_tokens", "completion_tokens"),
        "reasoning_tokens": take("reasoning_tokens"),
        "total_tokens": take("total_tokens"),
    }
    if not found:
        return None
    if counts["total_tokens"] == 0 and (counts["input_tokens"] or counts["output_tokens"]):
        counts["total_tokens"] = counts["input_tokens"] + counts["output_tokens"]
    return counts


def _usage_from_payload(payload: dict[str, Any]) -> dict[str, int] | None:
    sources: list[dict[str, Any]] = []
    for key in ("usage_metadata", "usage"):
        nested = payload.get(key)
        if isinstance(nested, dict):
            sources.append(nested)
    sources.append(payload)
    for source in sources:
        parsed = _parse_usage(source)
        if parsed is not None:
            return parsed
    return None


def _iso(epoch: float | None) -> str | None:
    if epoch is None or epoch <= 0:
        return None
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat()


def _ms(delta_seconds: float) -> int:
    if delta_seconds <= 0:
        return 0
    return _nonneg_int(round(delta_seconds * 1000))


def _error_text(payload: dict[str, Any]) -> str:
    for key in ("error_message", "error", "error_text", "text", "detail", "message"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return _clip(value, 200)
    return ""


def _tool_name(call: dict[str, Any] | None, result: dict[str, Any] | None) -> str:
    for event in (call, result):
        if event is None:
            continue
        payload = _payload(event)
        name = str(payload.get("name") or payload.get("tool_name") or event.get("title") or "")
        name = name.strip()
        if name:
            return _clip(name, 128)
    return "tool"


def _tool_status(payload: dict[str, Any]) -> str:
    status = str(payload.get("status") or "").strip().lower()
    if status in {"cancelled", "canceled"}:
        return "cancelled"
    if status in {"error", "failed", "failure"}:
        return "error"
    return "ok"


def _run_span_status(status: str) -> str:
    if status == "completed":
        return "ok"
    if status in {"cancelled", "interrupted"}:
        return "cancelled"
    if status == "running":
        return "running"
    return "error"


def load_events(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return rows
    for line in text.splitlines():
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(item, dict):
            rows.append(item)
    rows.sort(key=lambda item: (_as_float(item.get("ts")) or 0.0, _nonneg_int(item.get("seq"))))
    return rows


def load_run_meta(events_path: Path) -> dict[str, Any]:
    session_id = events_path.parent.parent.parent.name
    run_id = events_path.parent.name
    meta: dict[str, Any] = {
        "session_id": session_id,
        "run_id": run_id,
        "status": "running",
        "model": "",
        "provider": "",
        "agent_id": "meta",
        "created_at": 0.0,
        "completed_at": None,
        "gap_reason": "",
    }
    run_path = events_path.parent / "run.json"
    if not run_path.is_file():
        return meta
    try:
        data = json.loads(run_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return meta
    if not isinstance(data, dict):
        return meta
    meta["session_id"] = str(data.get("session_id") or session_id)
    meta["run_id"] = str(data.get("run_id") or run_id)
    meta["status"] = str(data.get("status") or "running")
    meta["model"] = str(data.get("model") or "")
    meta["provider"] = str(data.get("provider") or "")
    meta["agent_id"] = str(data.get("agent_id") or "meta")
    meta["created_at"] = _as_float(data.get("created_at")) or 0.0
    meta["completed_at"] = _as_float(data.get("completed_at"))
    meta["gap_reason"] = str(data.get("gap_reason") or "")
    return meta


def discover_event_files(sessions_root: Path, scan_limit: int) -> tuple[list[Path], bool]:
    if not sessions_root.is_dir():
        return [], False
    files = sorted(
        sessions_root.glob("*/runs/*/events.jsonl"),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )
    truncated = len(files) > scan_limit
    return files[:scan_limit], truncated


def _sub_name(start: dict[str, Any] | None, end: dict[str, Any] | None) -> str:
    for event in (start, end):
        if event is None:
            continue
        payload = _payload(event)
        name = str(payload.get("name") or event.get("title") or "").strip()
        if name:
            return _clip(name, 128)
    return "subagent"


def _sub_key(event: dict[str, Any]) -> str:
    payload = _payload(event)
    return str(payload.get("agent_id") or event.get("agent_id") or event.get("event_id") or "")


def analyze_events(events: list[dict[str, Any]], meta: dict[str, Any]) -> dict[str, Any]:
    drafts: list[tuple[float, int, dict[str, Any]]] = []
    window: list[dict[str, Any]] | None = None
    early: list[dict[str, Any]] = []
    open_tools: dict[str, dict[str, Any]] = {}
    open_subs: dict[str, dict[str, Any]] = {}
    tool_calls = 0
    user_text = ""

    def close_window() -> None:
        nonlocal window
        if window is None:
            return
        drafts.append(_model_draft(window, str(meta.get("model") or "")))
        window = None

    for event in events:
        event_type = str(event.get("type") or "")
        if event_type == "user_message" and not user_text:
            user_text = _clip(_payload(event).get("text"), 120)
        if event_type == "round_started":
            close_window()
            window = [event, *early]
            early = []
            continue
        if event_type in _MODEL_EVENT_TYPES:
            if window is None:
                early.append(event)
            else:
                window.append(event)
            continue
        if event_type == "tool_call":
            tool_calls += 1
            key = str(event.get("tool_call_id") or event.get("event_id") or "")
            open_tools[key] = event
            continue
        if event_type == "tool_result":
            key = str(event.get("tool_call_id") or "")
            call = open_tools.pop(key, None) if key else None
            drafts.append(_tool_draft(call, event))
            continue
        if event_type == "subagent_started":
            open_subs[_sub_key(event)] = event
            continue
        if event_type in {"subagent_completed", "subagent_error"}:
            start = open_subs.pop(_sub_key(event), None)
            drafts.append(_subagent_draft(start, event, str(meta.get("status") or "")))

    close_window()
    if early:
        drafts.append(_model_draft(early, str(meta.get("model") or "")))
    for call in open_tools.values():
        drafts.append(_tool_draft(call, None))
    for start in open_subs.values():
        drafts.append(_subagent_draft(start, None, str(meta.get("status") or "")))

    drafts.sort(key=lambda item: (item[0], item[1]))
    steps = [item[2] for item in drafts]
    created = _as_float(meta.get("created_at")) or 0.0
    completed = _as_float(meta.get("completed_at"))
    wall_ms = _ms(completed - created) if completed is not None and created > 0 else None
    run_status = _run_span_status(str(meta.get("status") or ""))
    run_error = ""
    if run_status == "error":
        for event in events:
            if str(event.get("type") or "") == "error":
                run_error = _error_text(_payload(event))
                if run_error:
                    break
        if not run_error:
            run_error = _clip(meta.get("gap_reason"), 200)
    usage = dict(_ZERO_USAGE)
    usage_present = False
    for step in steps:
        if step.get("step_kind") != "model":
            continue
        counts = step.get("tokens")
        if not isinstance(counts, dict) or not step.get("usage_present"):
            continue
        usage_present = True
        for key in _ZERO_USAGE:
            usage[key] += _nonneg_int(counts.get(key))
    steps.append(
        {
            "step_kind": "run",
            "status": run_status,
            "duration_ms": wall_ms if wall_ms is not None else 0,
            "model": str(meta.get("model") or ""),
            "provider": str(meta.get("provider") or ""),
            "error_message": run_error,
            "preview": {"user_text": user_text} if user_text else {},
            "tokens": usage,
        }
    )
    for index, step in enumerate(steps, start=1):
        step["step_no"] = index
    _link_parents(steps)
    observations = [
        _observation(step)
        for step in steps
        if step.get("status") == "error" and step.get("step_kind") != "run"
    ]
    if run_status == "error":
        observations.append(
            {"kind": "run", "name": str(meta.get("agent_id") or "meta"), "message": run_error or "run failed"}
        )
    return {
        "status": run_status,
        "wall_ms": wall_ms,
        "tool_calls": tool_calls,
        "tokens": usage,
        "usage_present": usage_present,
        "steps": steps,
        "observations": observations,
        "user_text": user_text,
    }


def _model_draft(events: list[dict[str, Any]], model: str) -> tuple[float, int, dict[str, Any]]:
    has_final = any(str(event.get("type") or "") == "assistant_output_completed" for event in events)
    status = "ok"
    error_message = ""
    usage = dict(_ZERO_USAGE)
    usage_present = False
    reply = ""
    thought = ""
    if not has_final:
        for event in events:
            if str(event.get("type") or "") != "error":
                continue
            status = "error"
            error_message = _error_text(_payload(event))
            if error_message:
                break
    for event in events:
        if str(event.get("type") or "") != "assistant_output_completed":
            continue
        payload = _payload(event)
        parsed = _usage_from_payload(payload)
        if parsed is not None:
            usage = parsed
            usage_present = True
        reply = _clip(payload.get("text_preview"), 120)
        thought = _clip(payload.get("reasoning_preview"), 120)
    start = events[0]
    end_ts = _as_float(start.get("ts")) or 0.0
    for event in events:
        ts = _as_float(event.get("ts"))
        if ts is not None and ts > end_ts:
            end_ts = ts
    start_ts = _as_float(start.get("ts")) or end_ts
    preview = {}
    if reply:
        preview["reply"] = reply
    if thought:
        preview["thought"] = thought
    return (
        start_ts,
        _nonneg_int(start.get("seq")),
        {
            "step_kind": "model",
            "status": status,
            "duration_ms": _ms(end_ts - start_ts),
            "model": model,
            "error_message": error_message,
            "tokens": usage,
            "usage_present": usage_present,
            "preview": preview,
        },
    )


def _tool_draft(
    call: dict[str, Any] | None,
    result: dict[str, Any] | None,
) -> tuple[float, int, dict[str, Any]]:
    anchor = result or call or {}
    if result is None:
        status = "error"
        error_message = "缺少 tool_result，工具调用没有收尾"
        duration = 0
    else:
        status = _tool_status(_payload(result))
        error_message = _error_text(_payload(result)) if status == "error" else ""
        start_ts = _as_float((call or result).get("ts")) or 0.0
        end_ts = _as_float(result.get("ts")) or start_ts
        duration = _ms(end_ts - start_ts)
    return (
        _as_float(anchor.get("ts")) or 0.0,
        _nonneg_int(anchor.get("seq")),
        {
            "step_kind": "tool",
            "status": status,
            "duration_ms": duration,
            "tool_name": _tool_name(call, result),
            "error_message": error_message,
            "preview": {},
        },
    )


def _subagent_draft(
    start: dict[str, Any] | None,
    end: dict[str, Any] | None,
    run_status: str,
) -> tuple[float, int, dict[str, Any]]:
    anchor = start or end or {}
    if end is None:
        status = "cancelled" if run_status in {"cancelled", "interrupted"} else "error"
        error_message = "" if status == "cancelled" else "子智能体没有完成事件"
        duration = 0
    else:
        if str(end.get("type") or "") == "subagent_error":
            status = "error"
        else:
            payload_status = str(_payload(end).get("status") or "").strip().lower()
            if payload_status in {"cancelled", "canceled"}:
                status = "cancelled"
            elif payload_status in {"error", "failed", "failure"}:
                status = "error"
            else:
                status = "ok"
        error_message = _error_text(_payload(end)) if status == "error" else ""
        start_ts = _as_float((start or end).get("ts")) or 0.0
        end_ts = _as_float(end.get("ts")) or start_ts
        duration = _ms(end_ts - start_ts)
    return (
        _as_float(anchor.get("ts")) or 0.0,
        _nonneg_int(anchor.get("seq")),
        {
            "step_kind": "subagent",
            "status": status,
            "duration_ms": duration,
            "subagent_name": _sub_name(start, end),
            "error_message": error_message,
            "preview": {},
        },
    )


def _link_parents(steps: list[dict[str, Any]]) -> None:
    run_step = next((step["step_no"] for step in steps if step.get("step_kind") == "run"), None)
    if not isinstance(run_step, int):
        return
    open_model: int | None = None
    for step in steps:
        kind = step.get("step_kind")
        if kind == "run":
            continue
        if kind == "model":
            step["parent_step_no"] = run_step
            open_model = step["step_no"]
        elif kind == "tool":
            step["parent_step_no"] = open_model if open_model is not None else run_step
        elif kind == "subagent":
            step["parent_step_no"] = run_step


def _observation(step: dict[str, Any]) -> dict[str, str]:
    kind = str(step.get("step_kind") or "")
    if kind == "tool":
        name = str(step.get("tool_name") or "tool")
    elif kind == "subagent":
        name = str(step.get("subagent_name") or "subagent")
    else:
        name = str(step.get("model") or "model")
    return {
        "kind": kind,
        "name": name,
        "message": str(step.get("error_message") or ""),
        "step_no": str(step.get("step_no") or ""),
    }


def iter_analyzed_runs(
    sessions_root: Path,
    *,
    scan_limit: int,
    hours: float,
    now: float,
) -> tuple[list[dict[str, Any]], bool, int]:
    files, truncated = discover_event_files(sessions_root, scan_limit)
    cutoff = now - hours * 3600
    runs: list[dict[str, Any]] = []
    for events_path in files:
        try:
            mtime = events_path.stat().st_mtime
        except OSError:
            continue
        meta = load_run_meta(events_path)
        created = _as_float(meta.get("created_at")) or 0.0
        anchor = created if created > 0 else mtime
        if anchor < cutoff:
            continue
        events = load_events(events_path)
        analyzed = analyze_events(events, meta)
        session_id = str(meta.get("session_id") or "")
        run_id = str(meta.get("run_id") or "")
        runs.append(
            {
                "trace_id": enterprise_trace_id(session_id, run_id),
                "session_id": session_id,
                "run_id": run_id,
                "status": analyzed["status"],
                "model": str(meta.get("model") or "") or "unknown",
                "provider": str(meta.get("provider") or ""),
                "wall_ms": analyzed["wall_ms"],
                "tool_calls": analyzed["tool_calls"],
                "tokens": analyzed["tokens"],
                "usage_present": analyzed["usage_present"],
                "steps": analyzed["steps"],
                "observations": analyzed["observations"],
                "created_at": _iso(created if created > 0 else None),
            }
        )
    return runs, truncated, len(files)


def _public_step(step: dict[str, Any]) -> dict[str, Any]:
    public = {
        "step_no": step.get("step_no"),
        "step_kind": step.get("step_kind"),
        "status": step.get("status"),
        "duration_ms": step.get("duration_ms"),
    }
    for key in ("parent_step_no", "model", "provider", "tool_name", "subagent_name", "error_message"):
        value = step.get(key)
        if value:
            public[key] = value
    preview = step.get("preview")
    if isinstance(preview, dict) and preview:
        public["preview"] = preview
    if step.get("step_kind") in {"model", "run"}:
        public["tokens"] = step.get("tokens") or dict(_ZERO_USAGE)
    return public


def summarize(runs: list[dict[str, Any]]) -> dict[str, Any]:
    walls = [int(run["wall_ms"]) for run in runs if isinstance(run.get("wall_ms"), int)]
    errors_by_kind = {"tool": 0, "model": 0, "subagent": 0, "run": 0}
    tool_durations: dict[str, list[int]] = {}
    models: dict[str, dict[str, int]] = {}
    tokens = dict(_ZERO_USAGE)
    runs_with_usage = 0
    for run in runs:
        if run.get("usage_present"):
            runs_with_usage += 1
            counts = run.get("tokens") if isinstance(run.get("tokens"), dict) else {}
            for key in tokens:
                tokens[key] += _nonneg_int(counts.get(key))
        model_name = str(run.get("model") or "unknown")
        bucket = models.setdefault(model_name, {"runs": 0, "total_tokens": 0})
        bucket["runs"] += 1
        if run.get("usage_present") and isinstance(run.get("tokens"), dict):
            bucket["total_tokens"] += _nonneg_int(run["tokens"].get("total_tokens"))
        for observation in run.get("observations") or []:
            kind = str(observation.get("kind") or "")
            if kind in errors_by_kind:
                errors_by_kind[kind] += 1
        for step in run.get("steps") or []:
            if step.get("step_kind") != "tool":
                continue
            name = str(step.get("tool_name") or "tool")
            tool_durations.setdefault(name, []).append(_nonneg_int(step.get("duration_ms")))
    slowest = []
    for name, durations in tool_durations.items():
        slowest.append(
            {
                "name": name,
                "calls": len(durations),
                "p50_ms": percentile(durations, 50),
                "p90_ms": percentile(durations, 90),
            }
        )
    slowest.sort(key=lambda item: (item["p90_ms"] or 0, item["calls"]), reverse=True)
    top_models = [
        {"model": name, "runs": bucket["runs"], "total_tokens": bucket["total_tokens"]}
        for name, bucket in models.items()
    ]
    top_models.sort(key=lambda item: (item["total_tokens"], item["runs"]), reverse=True)
    usage_note = ""
    if runs and runs_with_usage == 0:
        usage_note = (
            "这些 run 的 assistant_output_completed 上没有 usage / usage_metadata，"
            "token 汇总为 0 不代表没有消耗。"
        )
    return {
        "runs": len(runs),
        "error_runs": sum(1 for run in runs if run.get("status") == "error"),
        "cancelled_runs": sum(1 for run in runs if run.get("status") == "cancelled"),
        "latency_ms": {
            "p50": percentile(walls, 50),
            "p90": percentile(walls, 90),
            "sample_size": len(walls),
        },
        "tokens": tokens,
        "runs_with_usage": runs_with_usage,
        "usage_note": usage_note,
        "errors_by_kind": errors_by_kind,
        "top_models": top_models[:5],
        "slowest_tools": slowest[:5],
    }


def load_enterprise_config(path: Path) -> tuple[dict[str, Any], str]:
    info: dict[str, Any] = {
        "path": str(path),
        "ready_to_upload": False,
        "enabled": False,
        "base_url": "",
        "user_email": "",
        "credential_configured": False,
        "trace_upload": None,
        "trace_content": False,
        "issues": [],
    }
    if not path.is_file():
        info["issues"].append(
            f"找不到 {path}。先在 Near 的企业连接里登录，桌面会写入 enterprise.base_url 和 enterprise.token。"
        )
        return info, ""
    try:
        import yaml
    except ImportError:
        info["issues"].append("当前 Python 没有 PyYAML，读不了 config.yaml。安装 pyyaml 后重试。")
        return info, ""
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except Exception as exc:
        info["issues"].append(
            f"config.yaml 解析失败（{exc.__class__.__name__}）。检查 enterprise: 的缩进，不要继续上报。"
        )
        return info, ""
    if not isinstance(data, dict):
        info["issues"].append("config.yaml 根节点不是映射。恢复成键值结构后再看 enterprise 节。")
        return info, ""
    enterprise = data.get("enterprise")
    if not isinstance(enterprise, dict):
        info["issues"].append("没有 enterprise 配置节。在 Near 设置里完成企业登录后再诊断上报。")
        return info, ""
    enabled = enterprise.get("enabled")
    info["enabled"] = enabled is True
    if enabled is not True:
        info["issues"].append(
            "enterprise.enabled 不是布尔 true。只写 true 才会上报；字符串 \"true\" 不算。"
        )
    base_url = str(enterprise.get("base_url") or "").strip()
    info["base_url"] = base_url
    if not base_url:
        info["issues"].append("enterprise.base_url 是空的。填写企业门户根地址，不要带 /api。")
    token = enterprise.get("token")
    secret = token.strip() if isinstance(token, str) else ""
    info["credential_configured"] = bool(secret)
    if not secret:
        info["issues"].append(
            "enterprise.token 是空的。这是桌面登录写入的 agx-pat- 凭证，不要手抄到对话里；重新登录企业账号。"
        )
    elif not secret.startswith("agx-pat-"):
        info["issues"].append(
            "enterprise.token 不是 agx-pat- 开头。桌面上报接口只接受这种企业 PAT，其他 Bearer 会返回 401。"
        )
    info["user_email"] = str(enterprise.get("user_email") or "")
    trace_upload = enterprise.get("trace_upload")
    info["trace_upload"] = trace_upload if isinstance(trace_upload, bool) else None
    if trace_upload is False:
        info["issues"].append("enterprise.trace_upload 显式为 false，Near 不会把 run 送进观测中心。")
    policy = enterprise.get("agent_action_policy")
    trace_content = False
    if isinstance(policy, dict):
        trace_content = policy.get("trace_content") is True or policy.get("traceContent") is True
    info["trace_content"] = trace_content
    if not trace_content:
        info["issues"].append(
            "本机 trace_content 不是 true。用户原文、回复和推理摘录不会进入上报；耗时、状态和 token 仍会上传。"
            "租户策略没打开时，服务端也会丢掉这三项。"
        )
    info["ready_to_upload"] = bool(
        info["enabled"] and base_url and secret.startswith("agx-pat-") and trace_upload is not False
    )
    return info, secret


def outbox_stats(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {"path": str(path), "exists": False, "pending_lines": 0}
    try:
        pending = sum(1 for line in path.read_text(encoding="utf-8", errors="replace").splitlines() if line.strip())
    except OSError as exc:
        return {
            "path": str(path),
            "exists": True,
            "pending_lines": None,
            "read_error": exc.__class__.__name__,
        }
    return {"path": str(path), "exists": True, "pending_lines": pending}


def probe_endpoint(base_url: str, token: str) -> dict[str, Any]:
    url = base_url.rstrip("/") + "/api/desktop/agent-traces"
    host = (urllib.parse.urlparse(base_url).hostname or "").lower()
    handlers: list[Any] = []
    if host in {"127.0.0.1", "localhost"}:
        handlers.append(urllib.request.ProxyHandler({}))
    opener = urllib.request.build_opener(*handlers)
    request = urllib.request.Request(
        url,
        data=b"{}",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with opener.open(request, timeout=10) as response:
            code = int(response.getcode() or 0)
            body = response.read(400).decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        code = int(exc.code)
        try:
            body = exc.read(400).decode("utf-8", "replace")
        except OSError:
            body = ""
    except Exception as exc:
        return {
            "ok": False,
            "url": url,
            "kind": "network",
            "message": (
                f"连不上 {url}（{exc.__class__.__name__}）。"
                "确认 base_url 是门户根地址；本机地址不要走 HTTP(S)_PROXY，脚本对 localhost 已直连。"
            ),
        }
    redacted = body.replace(token, "[credential]")
    if code == 401:
        message = "门户拒绝了这个 PAT（401，企业登录已失效）。在 Near 里重新登录，不要手改 token。"
        kind = "auth"
        ok = False
    elif code == 400:
        message = "门户可达，并且接受了这个 PAT。空请求体返回 400 是预期结果，不是故障。"
        kind = "reachable"
        ok = True
    elif code == 404:
        message = "门户上没有 /api/desktop/agent-traces。base_url 可能多写了路径，或这套部署还没有桌面上报接口。"
        kind = "route"
        ok = False
    elif code >= 500:
        message = "门户收到了请求，但服务端写入失败（5xx）。稍后再传；Near 会把这一批留在 outbox。"
        kind = "server"
        ok = False
    elif 200 <= code < 300:
        message = "门户返回了成功。空请求体通常应该是 400；请核对这条 base_url 是不是别的服务。"
        kind = "unexpected_success"
        ok = False
    else:
        message = f"门户返回 HTTP {code}。先看下面的 server_message，不要把凭证发去排查。"
        kind = "http"
        ok = False
    return {
        "ok": ok,
        "url": url,
        "http_status": code,
        "kind": kind,
        "message": message,
        "server_message": _clip(redacted, 200),
    }


def brief_run(run: dict[str, Any]) -> dict[str, Any]:
    tokens = run.get("tokens") if isinstance(run.get("tokens"), dict) else {}
    return {
        "trace_id": run.get("trace_id"),
        "session_id": run.get("session_id"),
        "run_id": run.get("run_id"),
        "status": run.get("status"),
        "model": run.get("model"),
        "wall_ms": run.get("wall_ms"),
        "total_tokens": _nonneg_int(tokens.get("total_tokens")),
        "usage_present": bool(run.get("usage_present")),
        "tool_calls": run.get("tool_calls"),
        "error_observations": len(run.get("observations") or []),
        "created_at": run.get("created_at"),
    }


def failure_row(run: dict[str, Any]) -> dict[str, Any]:
    return {
        "trace_id": run.get("trace_id"),
        "session_id": run.get("session_id"),
        "run_id": run.get("run_id"),
        "status": run.get("status"),
        "model": run.get("model"),
        "created_at": run.get("created_at"),
        "observations": run.get("observations") or [],
    }


def build_report(
    *,
    home: Path,
    mode: str,
    trace_id: str,
    limit: int,
    scan_limit: int,
    hours: float,
    check_endpoint: bool,
    now: float | None = None,
) -> dict[str, Any]:
    sessions_root = home / "sessions"
    config_path = home / "config.yaml"
    config, secret = load_enterprise_config(config_path)
    runs, truncated, scanned = iter_analyzed_runs(
        sessions_root,
        scan_limit=scan_limit,
        hours=hours,
        now=now if now is not None else datetime.now(tz=timezone.utc).timestamp(),
    )
    needle = trace_id.strip()
    if needle:
        runs = [
            run
            for run in runs
            if needle in str(run.get("trace_id") or "")
            or needle in str(run.get("run_id") or "")
            or needle in str(run.get("session_id") or "")
        ]
    selected = runs[: max(1, limit)]
    report: dict[str, Any] = {
        "source": "local_replay_ledger",
        "note": "统计来自本机 replay 账本，不是企业观测中心的数据库。管理台没出现的记录不会出现在这里的反面。",
        "home": str(home),
        "window_hours": hours,
        "scanned_event_files": scanned,
        "scan_truncated": truncated,
        "matched_runs": len(runs),
        "enterprise_config": config,
        "outbox": outbox_stats(home / "enterprise_trace" / "outbox.jsonl"),
    }
    if check_endpoint:
        if not secret or not config.get("base_url"):
            report["endpoint_probe"] = {
                "ok": False,
                "kind": "config",
                "message": "base_url 或 token 缺失，没有发起探测。先处理 enterprise_config.issues。",
            }
        else:
            report["endpoint_probe"] = probe_endpoint(str(config.get("base_url") or ""), secret)
    if mode == "errors":
        report["failures"] = [failure_row(run) for run in selected if run.get("observations")]
        return report
    if needle:
        report["traces"] = [
            {
                "trace_id": run.get("trace_id"),
                "status": run.get("status"),
                "model": run.get("model"),
                "tree": [_public_step(step) for step in run.get("steps") or []],
            }
            for run in selected
        ]
        if not selected:
            report["note"] = (
                "时间窗口内没有匹配的 trace_id / run_id / session_id。"
                "窗口默认 24 小时；账本里的 id 上报后会变成 near:<session>:<run>，超长时会被截断。"
            )
        return report
    report["kpi"] = summarize(runs)
    report["runs"] = [brief_run(run) for run in selected]
    return report


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")


def _write_events(path: Path, events: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [json.dumps(event, ensure_ascii=False) for event in events]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def run_self_test() -> int:
    import tempfile

    now = 1_700_000_000.0
    with tempfile.TemporaryDirectory() as raw:
        home = Path(raw)
        session = home / "sessions" / "sess-1" / "runs"
        ok_dir = session / "run-ok"
        bad_dir = session / "run-bad"
        old_dir = session / "run-old"
        _write_json(
            ok_dir / "run.json",
            {
                "run_id": "run-ok",
                "session_id": "sess-1",
                "status": "completed",
                "model": "demo-model",
                "provider": "demo",
                "agent_id": "meta",
                "created_at": now - 100,
                "completed_at": now - 99,
            },
        )
        _write_events(
            ok_dir / "events.jsonl",
            [
                {"type": "user_message", "ts": now - 100, "seq": 1, "payload": {"text": "hello"}},
                {"type": "round_started", "ts": now - 100, "seq": 2, "payload": {}},
                {
                    "type": "assistant_output_completed",
                    "ts": now - 99.2,
                    "seq": 3,
                    "payload": {
                        "text_preview": "answer",
                        "reasoning_preview": "think",
                        "usage": {"input_tokens": 10, "output_tokens": 20, "total_tokens": 30},
                    },
                },
                {
                    "type": "tool_call",
                    "ts": now - 99.8,
                    "seq": 4,
                    "tool_call_id": "c1",
                    "payload": {"name": "web_search", "arguments": {"q": "secret-arg"}},
                },
                {
                    "type": "tool_result",
                    "ts": now - 99.4,
                    "seq": 5,
                    "tool_call_id": "c1",
                    "payload": {"status": "completed", "output": "secret-output"},
                },
            ],
        )
        _write_json(
            bad_dir / "run.json",
            {
                "run_id": "run-bad",
                "session_id": "sess-1",
                "status": "failed",
                "model": "demo-model",
                "created_at": now - 50,
                "completed_at": now - 45,
                "gap_reason": "run failed",
            },
        )
        _write_events(
            bad_dir / "events.jsonl",
            [
                {"type": "round_started", "ts": now - 50, "seq": 1, "payload": {}},
                {"type": "error", "ts": now - 49.9, "seq": 2, "payload": {"text": "model down"}},
                {
                    "type": "tool_call",
                    "ts": now - 49.8,
                    "seq": 3,
                    "tool_call_id": "c2",
                    "payload": {"name": "web_search"},
                },
                {
                    "type": "tool_result",
                    "ts": now - 49.7,
                    "seq": 4,
                    "tool_call_id": "c2",
                    "payload": {"status": "error", "error": "boom"},
                },
                {"type": "subagent_started", "ts": now - 49.6, "seq": 5, "payload": {"name": "researcher"}},
                {
                    "type": "subagent_error",
                    "ts": now - 49.5,
                    "seq": 6,
                    "payload": {"name": "researcher", "error": "sub down"},
                },
            ],
        )
        _write_json(
            old_dir / "run.json",
            {
                "run_id": "run-old",
                "session_id": "sess-1",
                "status": "completed",
                "model": "old-model",
                "created_at": now - 48 * 3600,
                "completed_at": now - 48 * 3600 + 1,
            },
        )
        _write_events(
            old_dir / "events.jsonl",
            [{"type": "user_message", "ts": now - 48 * 3600, "seq": 1, "payload": {"text": "old"}}],
        )
        try:
            import yaml
        except ImportError:
            print("self-test 需要 PyYAML", file=sys.stderr)
            return 1
        config_path = home / "config.yaml"
        config_path.write_text(
            yaml.safe_dump(
                {
                    "enterprise": {
                        "enabled": True,
                        "base_url": "http://127.0.0.1:3000",
                        "token": "agx-pat-test",
                        "user_email": "a@example.com",
                        "trace_upload": False,
                        "agent_action_policy": {"trace_content": False},
                    }
                }
            ),
            encoding="utf-8",
        )
        summary = build_report(
            home=home,
            mode="summary",
            trace_id="",
            limit=20,
            scan_limit=100,
            hours=24,
            check_endpoint=False,
            now=now,
        )
        encoded = json.dumps(summary)
        kpi = summary["kpi"]
        assert kpi["runs"] == 2, kpi
        assert kpi["error_runs"] == 1, kpi
        assert kpi["latency_ms"]["p50"] == 1000, kpi
        assert kpi["latency_ms"]["p90"] == 5000, kpi
        assert kpi["tokens"]["total_tokens"] == 30, kpi
        assert kpi["runs_with_usage"] == 1, kpi
        assert kpi["errors_by_kind"]["tool"] == 1, kpi
        assert kpi["errors_by_kind"]["model"] == 1, kpi
        assert kpi["errors_by_kind"]["subagent"] == 1, kpi
        assert kpi["errors_by_kind"]["run"] == 1, kpi
        assert kpi["slowest_tools"][0]["name"] == "web_search", kpi
        assert "agx-pat-test" not in encoded
        assert "secret-arg" not in encoded
        assert "secret-output" not in encoded
        assert summary["enterprise_config"]["ready_to_upload"] is False
        assert any("trace_upload" in issue for issue in summary["enterprise_config"]["issues"])
        errors = build_report(
            home=home,
            mode="errors",
            trace_id="",
            limit=20,
            scan_limit=100,
            hours=24,
            check_endpoint=False,
            now=now,
        )
        messages = [
            observation.get("message")
            for row in errors["failures"]
            for observation in row["observations"]
        ]
        assert "boom" in messages, messages
        assert "model down" in messages, messages
        tree = build_report(
            home=home,
            mode="summary",
            trace_id="run-ok",
            limit=5,
            scan_limit=100,
            hours=24,
            check_endpoint=False,
            now=now,
        )
        steps = tree["traces"][0]["tree"]
        kinds = [step["step_kind"] for step in steps]
        assert kinds.count("model") == 1, kinds
        assert "tool" in kinds, kinds
        assert kinds[-1] == "run", kinds
        tool = next(step for step in steps if step["step_kind"] == "tool")
        model = next(step for step in steps if step["step_kind"] == "model")
        assert tool["parent_step_no"] == model["step_no"], steps
        assert tool.get("preview", {}) == {} or "output" not in json.dumps(tool)
        assert "arguments" not in json.dumps(tool)
        broken = home / "broken.yaml"
        broken.write_text("enterprise: [\n", encoding="utf-8")
        broken_info, secret = load_enterprise_config(broken)
        assert secret == ""
        assert broken_info["issues"]
        missing, _secret = load_enterprise_config(home / "missing.yaml")
        assert any("找不到" in issue for issue in missing["issues"])
    print("self-test ok")
    return 0


def main(argv: list[str] | None = None) -> int:
    configure_stdio()
    parser = argparse.ArgumentParser(
        description="Diagnose local AgenticX replay runs and enterprise trace upload settings."
    )
    parser.add_argument("--mode", choices=["summary", "errors"], default="summary")
    parser.add_argument("--trace-id", default="", help="Substring of trace_id, run_id, or session_id")
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--scan-limit", type=int, default=500)
    parser.add_argument("--hours", type=float, default=24)
    parser.add_argument("--home", default="", help="AgenticX data root. Default: AGX_HOME, data_root.json, or ~/.agenticx")
    parser.add_argument(
        "--check-endpoint",
        action="store_true",
        help="POST an empty body to the desktop ingest route. Does not upload spans.",
    )
    parser.add_argument("--self-test", action="store_true", help="Run the built-in fixture checks and exit")
    args = parser.parse_args(argv)
    if args.self_test:
        return run_self_test()
    home = Path(args.home).expanduser() if args.home.strip() else default_home()
    report = build_report(
        home=home,
        mode=args.mode,
        trace_id=args.trace_id,
        limit=max(1, args.limit),
        scan_limit=max(1, args.scan_limit),
        hours=args.hours if args.hours > 0 else 24,
        check_endpoint=bool(args.check_endpoint),
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
