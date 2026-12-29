#!/usr/bin/env python3
"""Pure aggregation for the unified team task feed.

This module normalizes work items, flow runs, graph runs and running chat
sessions into one row shape (contract C-01) and assembles the team overview
payload (contract C-02). It performs no filesystem or network I/O.

Author: Damon Li
"""

from __future__ import annotations

import math
import mimetypes
import re
from dataclasses import asdict, is_dataclass
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import Any

from agenticx.flow.store import DEFAULT_ACTOR

_TASK_NAME_MARKER = "\u3010\u4efb\u52a1\u540d\u79f0\u3011"
_WORK_ITEM_STATUS = {
    "open": "in_progress",
    "in_progress": "in_progress",
    "submitted": "review",
    "accepted": "done",
    "paused": "stopped",
    "cancelled": "stopped",
    "review": "review",
    "done": "done",
    "stopped": "stopped",
}
_FLOW_STATUS = {
    "running": "in_progress",
    "waiting_human": "review",
    "succeeded": "done",
}
_GRAPH_DONE = {"succeeded", "completed", "done", "closed"}
_GRAPH_STOPPED = {"failed", "cancelled", "returned"}
_OWNER_KINDS = {"human", "avatar", "meta"}
_TITLE_MAX = 80
_DELEGATED_PREFIXES = ("[\u59d4\u6d3e]", "\u3010\u59d4\u6d3e\u3011")
_EXPERT_TASK_LABEL = "\u4e13\u5bb6\u4efb\u52a1"
_AVATAR_PLACEHOLDER_NAME = "\u5206\u8eab"
_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.DOTALL)


def _to_ts(value: Any) -> float:
    """Convert an epoch number or ISO string to epoch seconds.

    Numbers above 1e12 are treated as milliseconds. ISO strings without a
    timezone are read as UTC. Unparseable values, including ``None``, yield 0.0.
    """
    if value is None or isinstance(value, bool):
        return 0.0
    if isinstance(value, datetime):
        parsed = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
        return float(parsed.timestamp())
    if isinstance(value, (int, float)):
        number = float(value)
        if not math.isfinite(number):
            return 0.0
        return number / 1000.0 if number > 1e12 else number
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return 0.0
        try:
            number = float(text)
        except ValueError:
            number = None
        if number is not None and math.isfinite(number):
            return number / 1000.0 if number > 1e12 else number
        candidate = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
        try:
            parsed = datetime.fromisoformat(candidate)
        except ValueError:
            return 0.0
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return float(parsed.timestamp())
    return 0.0


def _as_dict(record: Any) -> dict:
    """Best-effort conversion of a record (dict, dataclass, or to_dict) to dict."""
    if isinstance(record, dict):
        return record
    if record is None:
        return {}
    to_dict = getattr(record, "to_dict", None)
    if callable(to_dict):
        data = to_dict()
        return data if isinstance(data, dict) else {}
    if is_dataclass(record):
        return asdict(record)
    return {}


def _str(value: Any) -> str:
    return "" if value is None else str(value)


def _str_list(value: Any) -> list[str]:
    if not isinstance(value, (list, tuple)):
        return []
    return [str(item) for item in value if item is not None and str(item).strip()]


def _group_id_of(group: dict) -> str:
    return _str(group.get("id") or group.get("group_id") or "").strip()


def _group_name_of(group: dict) -> str:
    return _str(group.get("name") or group.get("group_name") or "").strip()


def _group_kind_of(group: dict) -> str:
    raw = _str(group.get("group_kind") or "").strip()
    return raw if raw in ("main", "sub") else ""


def _is_running(session: dict) -> bool:
    return _str(session.get("execution_state") or "").strip() == "running"


def _owner_fields(owner_kind: Any, owner_id: Any) -> tuple[str, str, str]:
    """Return (owner_kind, owner_id, placeholder owner_name) for a row."""
    kind = _str(owner_kind or "").strip()
    oid = _str(owner_id or "").strip()
    if kind not in _OWNER_KINDS:
        if oid == "__meta__":
            kind = "meta"
        elif oid:
            kind = "avatar"
        else:
            kind = "human"
    if oid == "__meta__":
        kind = "meta"
    if kind == "human" and not oid:
        name = "\u6211"
    else:
        # Placeholder: the route layer replaces ids with display names.
        name = oid
    return kind, oid, name


def _row_times(data: dict) -> tuple[float, float]:
    created = _to_ts(data.get("created_at", data.get("created_at_ts")))
    updated = _to_ts(data.get("updated_at", data.get("updated_at_ts")))
    return created, updated


def _clean_title(label: Any) -> str:
    """Extract a short title from a graph node label."""
    text = _str(label or "")
    marker_at = text.find(_TASK_NAME_MARKER)
    if marker_at >= 0:
        rest = text[marker_at + len(_TASK_NAME_MARKER):]
        # Keep only the remainder of the marker segment: cut at the next
        # bracketed segment or newline, then drop surrounding separators.
        cut = len(rest)
        for stop in ("\n", "\u3010"):
            at = rest.find(stop)
            if at >= 0:
                cut = min(cut, at)
        text = rest[:cut]
    else:
        text = text.split("\n", 1)[0]
    text = re.sub(r"^[\s:\uff1a\u3001\-\u00b7]+", "", text.strip())
    text = text.strip()
    return text[:_TITLE_MAX]


def _first_active_agent(active_agents_by_session: Any, session_id: str) -> str:
    if isinstance(active_agents_by_session, dict):
        value = active_agents_by_session.get(session_id)
    else:
        value = active_agents_by_session
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, (list, tuple, set, frozenset)):
        for item in value:
            agent = _str(item or "").strip()
            if agent:
                return agent
    return ""


def normalize_work_item(item: Any, *, group: dict) -> dict:
    """Normalize one work item dict into a unified task row."""
    data = _as_dict(item)
    group = group or {}
    raw_status = _str(data.get("status") or "").strip()
    owner_kind, owner_id, owner_name = _owner_fields(
        data.get("owner_kind"), data.get("owner_id")
    )
    created_ts, updated_ts = _row_times(data)
    row = {
        "kind": "task",
        "source": "work_item",
        "id": _str(data.get("id") or "").strip(),
        "title": _str(data.get("title") or ""),
        "status": _WORK_ITEM_STATUS.get(raw_status, "in_progress"),
        "raw_status": raw_status,
        "initiator_kind": "human",
        "initiator_id": "",
        "initiator_name": "\u6211",
        "owner_kind": owner_kind,
        "owner_id": owner_id,
        "owner_name": owner_name,
        "group_id": _group_id_of(group),
        "group_name": _group_name_of(group),
        "group_kind": _group_kind_of(group),
        "session_id": _str(data.get("source_session_id") or data.get("session_id") or "").strip(),
        "created_at_ts": created_ts,
        "updated_at_ts": updated_ts,
        "artifact_paths": _str_list(data.get("artifact_paths")),
        "source_preview": _str(data.get("source_preview") or ""),
    }
    if data.get("version") is not None:
        row["version"] = data.get("version")
    return row


def _flow_artifact_paths(run: dict) -> list[str]:
    paths: list[str] = []
    refs = run.get("artifact_refs")
    if not isinstance(refs, (list, tuple)):
        return paths
    for ref in refs:
        if isinstance(ref, str):
            if ref.strip():
                paths.append(ref)
        elif isinstance(ref, dict):
            candidate = _str(ref.get("path") or ref.get("path_or_uri") or "").strip()
            if candidate:
                paths.append(candidate)
    return paths


def _flow_title(run: dict) -> str:
    direct = _str(run.get("title") or "").strip()
    if direct:
        return direct[:_TITLE_MAX]
    definition = run.get("definition")
    if isinstance(definition, dict):
        named = _str(definition.get("name") or definition.get("title") or "").strip()
        if named:
            return named[:_TITLE_MAX]
    flow_id = _str(run.get("flow_id") or "").strip()
    if flow_id:
        return flow_id
    return _str(run.get("run_id") or "").strip()


def normalize_flow_run(run: Any) -> dict:
    """Normalize one flow run dict into a unified task row."""
    data = _as_dict(run)
    raw_status = _str(data.get("status") or "").strip()
    created_by = _str(data.get("created_by") or "").strip()
    if created_by == DEFAULT_ACTOR:
        initiator_kind, initiator_id, initiator_name = "human", "", "\u6211"
        owner_kind, owner_id, owner_name = "human", "", "\u6211"
    elif created_by:
        initiator_kind, initiator_id, initiator_name = "agent", created_by, created_by
        owner_kind, owner_id, owner_name = "avatar", created_by, created_by
    else:
        initiator_kind, initiator_id, initiator_name = "human", "", "\u6211"
        owner_kind, owner_id, owner_name = "human", "", "\u6211"
    created_ts, updated_ts = _row_times(data)
    return {
        "kind": "task",
        "source": "flow_run",
        "id": _str(data.get("run_id") or data.get("id") or "").strip(),
        "title": _flow_title(data),
        "status": _FLOW_STATUS.get(raw_status, "stopped"),
        "raw_status": raw_status,
        "initiator_kind": initiator_kind,
        "initiator_id": initiator_id,
        "initiator_name": initiator_name,
        "owner_kind": owner_kind,
        "owner_id": owner_id,
        "owner_name": owner_name,
        "group_id": "",
        "group_name": "",
        "group_kind": "",
        "session_id": _str(data.get("session_id") or "").strip(),
        "created_at_ts": created_ts,
        "updated_at_ts": updated_ts,
        "artifact_paths": _flow_artifact_paths(data),
        "source_preview": "",
    }


def _graph_nodes(run: dict) -> list[dict]:
    nodes = run.get("nodes")
    if isinstance(nodes, dict):
        return [_as_dict(value) for value in nodes.values() if isinstance(value, dict)]
    if isinstance(nodes, (list, tuple)):
        return [_as_dict(node) for node in nodes if isinstance(node, dict)]
    return []


def _graph_artifact_paths(run: dict) -> list[str]:
    paths: list[str] = []
    refs = run.get("artifacts")
    if not isinstance(refs, (list, tuple)):
        return paths
    for ref in refs:
        if isinstance(ref, str):
            if ref.strip():
                paths.append(ref)
        elif isinstance(ref, dict):
            candidate = _str(ref.get("path") or ref.get("path_or_uri") or "").strip()
            if candidate:
                paths.append(candidate)
    return paths


def normalize_graph_run(run: Any, *, group: dict, sessions_by_id: dict) -> dict | None:
    """Normalize one graph run dict into a unified task row.

    Return ``None`` for projection graphs (ephemeral, presence-sourced, or
    without a task node) so they never appear in the task feed.
    """
    data = _as_dict(run)
    group = group or {}
    sessions_by_id = sessions_by_id or {}
    raw_status = _str(data.get("status") or "").strip()
    session_id = _str(data.get("session_id") or "").strip()
    session = _as_dict(sessions_by_id.get(session_id)) if session_id else {}

    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    if meta.get("ephemeral"):
        return None
    if _str(meta.get("source") or "").strip() == "presence":
        return None

    nodes = _graph_nodes(data)
    task_nodes = [
        node for node in nodes if _str(node.get("kind") or "").strip() == "task"
    ]
    task_node = task_nodes[0] if task_nodes else None
    if task_node is None:
        return None
    title = _clean_title(task_node.get("label"))
    owner_id_raw: Any = task_node.get("agent_id")
    owner_kind, owner_id, owner_name = _owner_fields(None, owner_id_raw)

    if session and _is_running(session):
        status = "in_progress"
    elif raw_status in _GRAPH_DONE:
        status = "done"
    elif raw_status in _GRAPH_STOPPED:
        status = "stopped"
    elif session:
        s_state = _str(session.get("execution_state") or "").strip()
        if s_state in {"interrupted", "failed"}:
            status = "stopped"
        elif s_state == "idle":
            if all(
                _str(node.get("status") or "").strip().lower() in _GRAPH_DONE
                for node in task_nodes
            ):
                status = "done"
            else:
                status = "stopped"
        else:
            status = "review"
    else:
        status = "review"
    created_ts = _to_ts(
        data.get(
            "created_at",
            data.get("created_at_ts", meta.get("created_at", data.get("started_at"))),
        )
    )
    updated_ts = _to_ts(
        data.get(
            "updated_at",
            data.get("updated_at_ts", meta.get("updated_at", data.get("modified_at"))),
        )
    )
    if not created_ts and session:
        created_ts = _to_ts(session.get("created_at", session.get("created_at_ts")))
    if not updated_ts and session:
        updated_ts = _to_ts(session.get("updated_at", session.get("updated_at_ts")))
    if not updated_ts:
        updated_ts = created_ts
    if not created_ts:
        created_ts = updated_ts

    return {
        "kind": "task",
        "source": "graph_run",
        "id": _str(data.get("run_id") or data.get("id") or "").strip(),
        "title": title,
        "status": status,
        "raw_status": raw_status,
        "initiator_kind": "human",
        "initiator_id": "",
        "initiator_name": "\u6211",
        "owner_kind": owner_kind,
        "owner_id": owner_id,
        "owner_name": owner_name,
        "group_id": _group_id_of(group),
        "group_name": _group_name_of(group),
        "group_kind": _group_kind_of(group),
        "session_id": session_id,
        "created_at_ts": created_ts,
        "updated_at_ts": updated_ts,
        "artifact_paths": _graph_artifact_paths(data),
        "source_preview": "",
    }


def normalize_chat_session(
    session: Any,
    *,
    group: dict,
    active_agents_by_session: Any = None,
    active_agents: Any = None,
    has_execution_evidence: bool = False,
) -> dict | None:
    """Return a task row for a running chat session, else None.

    Finished plain chat sessions are not tasks; a session that has a graph
    run is represented by the graph row after de-duplication in
    :func:`build_team_overview`. A running session without execution
    evidence (tool calls or subagent runs) is plain Q&A, not a task.
    """
    data = _as_dict(session)
    if not _is_running(data):
        return None
    if not has_execution_evidence:
        return None
    group = group or {}
    session_id = _str(data.get("session_id") or data.get("id") or "").strip()
    title = _str(data.get("session_name") or "").strip()
    if not title:
        suffix = session_id[-6:] if session_id else ""
        title = f"\u7fa4\u804a\u4efb\u52a1-{suffix}" if suffix else "\u7fa4\u804a\u4efb\u52a1"
    agents_source = active_agents_by_session if active_agents_by_session is not None else active_agents
    owner_id = _first_active_agent(agents_source, session_id)
    owner_kind, owner_id, owner_name = _owner_fields(None, owner_id)
    created_ts, updated_ts = _row_times(data)
    return {
        "kind": "task",
        "source": "chat_session",
        "id": session_id,
        "title": title,
        "status": "in_progress",
        "raw_status": _str(data.get("execution_state") or "running").strip(),
        "initiator_kind": "human",
        "initiator_id": "",
        "initiator_name": "\u6211",
        "owner_kind": owner_kind,
        "owner_id": owner_id,
        "owner_name": owner_name,
        "group_id": _group_id_of(group),
        "group_name": _group_name_of(group),
        "group_kind": _group_kind_of(group),
        "session_id": session_id,
        "created_at_ts": created_ts,
        "updated_at_ts": updated_ts,
        "artifact_paths": _str_list(data.get("artifact_paths")),
        "source_preview": _str(data.get("source_preview") or ""),
    }


def _clean_session_title(raw: Any) -> str:
    """Clean an expert session title for display in the task feed.

    Closed ``<think>...</think>`` blocks are removed entirely. A title that
    starts with an unclosed ``<think>`` block yields an empty string so the
    caller falls back to a clean title instead of leaking reasoning text.
    Leading delegated prefixes and surrounding whitespace are stripped and
    the result is truncated to the shared title limit.
    """
    text = _str(raw or "")
    stripped = text.strip()
    if stripped.startswith("<think>") and "</think>" not in stripped:
        return ""
    text = _THINK_BLOCK_RE.sub("", text)
    stripped = text.strip()
    if stripped.startswith("<think>"):
        return ""
    text = stripped
    while True:
        text = text.lstrip()
        matched = False
        for prefix in _DELEGATED_PREFIXES:
            if text.startswith(prefix):
                text = text[len(prefix):]
                matched = True
                break
        if not matched:
            break
    return text.strip()[:_TITLE_MAX]


def _clean_preview_text(raw: Any, limit: int = 80) -> str:
    """Clean a message preview for display in the sidebar.

    Closed ``<think>...</think>`` blocks are removed, an unclosed trailing
    ``<think>`` fragment is dropped, runs of whitespace collapse to a single
    space, and the result is truncated to ``limit`` characters.
    """
    text = _str(raw or "")
    text = _THINK_BLOCK_RE.sub("", text)
    unclosed_at = text.find("<think>")
    if unclosed_at >= 0:
        text = text[:unclosed_at]
    text = re.sub(r"\s+", " ", text).strip()
    try:
        cap = int(limit)
    except (TypeError, ValueError):
        cap = 80
    if cap < 0:
        cap = 0
    return text[:cap]


def _normalize_preview_entry(raw: Any) -> dict:
    """Normalize one assistant/member preview entry to the C-01 shape."""
    data = raw if isinstance(raw, dict) else {}
    ts_value = data.get("last_activity_ts", data.get("ts"))
    return {
        "preview": _clean_preview_text(data.get("preview")),
        "last_activity_ts": _to_ts(ts_value),
        "running": bool(data.get("running")),
    }


def normalize_expert_session(
    session: Any,
    *,
    has_execution_evidence: bool = False,
) -> dict | None:
    """Return a task row for a delegated or evidence-backed expert session.

    A 1:1 session belonging to a project expert becomes a task only when it
    carries a delegation marker (title prefix or parent session id) or when
    execution evidence (tool calls or subagent runs) was observed for it.
    Plain casual chat returns ``None`` and never enters the task feed.
    """
    data = _as_dict(session)
    avatar_id = _str(data.get("avatar_id") or "").strip()
    if not avatar_id or avatar_id.startswith("group:"):
        return None
    raw_name = _str(data.get("session_name") or "").strip()
    is_delegated = (
        raw_name.startswith(_DELEGATED_PREFIXES[0])
        or raw_name.startswith(_DELEGATED_PREFIXES[1])
        or bool(_str(data.get("parent_session_id") or "").strip())
    )
    if not (is_delegated or has_execution_evidence):
        return None
    session_id = _str(data.get("session_id") or data.get("id") or "").strip()
    title = _clean_session_title(raw_name)
    if not title:
        title = _clean_session_title(data.get("source_preview"))
    if not title:
        suffix = session_id[-6:] if session_id else ""
        title = f"{_EXPERT_TASK_LABEL}-{suffix}" if suffix else _EXPERT_TASK_LABEL
    raw_status = _str(data.get("execution_state") or "idle").strip()
    if raw_status == "running":
        status = "in_progress"
    elif raw_status in ("interrupted", "failed"):
        status = "stopped"
    else:
        status = "done"
    owner_kind, owner_id, owner_name = _owner_fields("avatar", avatar_id)
    avatar_name = _str(data.get("avatar_name") or "").strip()
    if avatar_name and avatar_name != _AVATAR_PLACEHOLDER_NAME:
        owner_name = avatar_name
    created_ts, updated_ts = _row_times(data)
    return {
        "kind": "task",
        "source": "expert_session",
        "id": session_id,
        "title": title,
        "status": status,
        "raw_status": raw_status,
        "initiator_kind": "human",
        "initiator_id": "",
        "initiator_name": "\u6211",
        "owner_kind": owner_kind,
        "owner_id": owner_id,
        "owner_name": owner_name,
        "group_id": "",
        "group_name": "",
        "group_kind": "",
        "session_id": session_id,
        "created_at_ts": created_ts,
        "updated_at_ts": updated_ts,
        "artifact_paths": _str_list(data.get("artifact_paths")),
        "source_preview": _str(data.get("source_preview") or ""),
    }


def _clamp_limit(limit: Any) -> int:
    try:
        value = int(limit)
    except (TypeError, ValueError):
        value = 30
    return max(1, min(100, value))


def _guess_mime(path: str) -> str:
    guessed, _encoding = mimetypes.guess_type(path)
    return guessed or ""


def _registered_artifact_row(data: dict) -> dict | None:
    path = _str(data.get("path") or "").strip()
    if not path:
        return None
    title = _str(data.get("title") or "").strip() or PurePosixPath(path).name
    created_ts = _to_ts(data.get("created_at_ts", data.get("created_at")))
    return {
        "artifact_id": _str(data.get("artifact_id") or data.get("id") or "").strip(),
        "path": path,
        "title": title,
        "mime": _str(data.get("mime") or "").strip() or _guess_mime(path),
        "source_kind": _str(data.get("source_kind") or "").strip(),
        "source_run": _str(data.get("source_run") or "").strip(),
        "source_member": _str(data.get("source_member") or "").strip(),
        "source_session": _str(data.get("source_session") or "").strip(),
        "created_at_ts": created_ts,
    }


def _derived_artifact_row(task: dict, path: str) -> dict:
    return {
        "artifact_id": "",
        "path": path,
        "title": PurePosixPath(path).name or path,
        "mime": _guess_mime(path),
        "source_kind": "work_item",
        "source_run": _str(task.get("id") or ""),
        "source_member": _str(task.get("owner_id") or ""),
        "source_session": _str(task.get("session_id") or ""),
        "created_at_ts": float(task.get("updated_at_ts") or 0.0),
    }


def build_team_overview(
    *,
    team: dict,
    groups: list,
    work_items_by_group: dict,
    flow_runs: list,
    graph_runs_by_group: dict,
    sessions: list,
    artifacts: list,
    degraded: list,
    limit: int,
    member_count: int = 0,
    active_agents_by_session: Any = None,
    active_agents: Any = None,
    execution_evidence_by_session: Any = None,
    member_avatar_ids: Any = None,
    group_previews: Any = None,
    assistant_preview: Any = None,
    member_previews: Any = None,
) -> dict:
    """Assemble the C-02 overview payload from already-read source rows.

    ``groups`` entries may use either ``id`` or ``group_id`` as the id key.
    The main group (``group_kind == "main"`` or id equal to ``team.group_id``)
    sorts first; the remaining groups keep their input order after it.
    """
    team = _as_dict(team)
    team_group_id = _str(team.get("group_id") or "").strip()
    agents_source = (
        active_agents_by_session if active_agents_by_session is not None else active_agents
    )
    member_ids: set[str] = set()
    if isinstance(member_avatar_ids, str):
        single = member_avatar_ids.strip()
        if single:
            member_ids.add(single)
    elif member_avatar_ids is not None:
        try:
            for item in member_avatar_ids:
                clean = _str(item or "").strip()
                if clean:
                    member_ids.add(clean)
        except TypeError:
            member_ids = set()

    # --- groups: enrich, sort main-first (stable), attach running info ---
    enriched: list[dict] = []
    for raw_group in groups or []:
        group = dict(_as_dict(raw_group))
        gid = _group_id_of(group)
        is_main = _group_kind_of(group) == "main" or (bool(team_group_id) and gid == team_group_id)
        if is_main:
            group["group_kind"] = "main"
        enriched.append(group)
    mains = [g for g in enriched if _group_kind_of(g) == "main"]
    subs = [g for g in enriched if _group_kind_of(g) != "main"]
    ordered_groups = mains + subs
    group_by_id = {_group_id_of(g): g for g in ordered_groups if _group_id_of(g)}

    session_dicts = [_as_dict(s) for s in (sessions or [])]
    sessions_by_id = {
        _str(s.get("session_id") or s.get("id") or "").strip(): s
        for s in session_dicts
        if _str(s.get("session_id") or s.get("id") or "").strip()
    }

    def _running_sessions_for(gid: str) -> list[dict]:
        if not gid:
            return []
        wanted = f"group:{gid}"
        return [
            s
            for s in session_dicts
            if _str(s.get("avatar_id") or "").strip() == wanted and _is_running(s)
        ]

    group_summaries: list[dict] = []
    for group in ordered_groups:
        gid = _group_id_of(group)
        running = _running_sessions_for(gid)
        running_agents: list[dict] = []
        seen_agents: set[str] = set()
        for session in running:
            sid = _str(session.get("session_id") or session.get("id") or "").strip()
            value = agents_source.get(sid) if isinstance(agents_source, dict) else agents_source
            candidates: list[str] = []
            if isinstance(value, str):
                candidates = [value]
            elif isinstance(value, (list, tuple, set, frozenset)):
                candidates = [_str(a or "").strip() for a in value]
            for agent_id in candidates:
                if agent_id and agent_id not in seen_agents:
                    seen_agents.add(agent_id)
                    running_agents.append({"agent_id": agent_id, "avatar_name": agent_id})
        group_preview: dict = {}
        if isinstance(group_previews, dict):
            raw_preview = group_previews.get(gid)
            if isinstance(raw_preview, dict):
                group_preview = raw_preview
        group_summaries.append(
            {
                "group_id": gid,
                "name": _group_name_of(group),
                "group_kind": _group_kind_of(group),
                "avatar_ids": _str_list(group.get("avatar_ids")),
                "running_agents": running_agents,
                "running_session_ids": [
                    _str(s.get("session_id") or s.get("id") or "").strip() for s in running
                ],
                "last_sender": _str(group_preview.get("sender") or "").strip(),
                "last_preview": _clean_preview_text(group_preview.get("preview")),
                "last_activity_ts": _to_ts(
                    group_preview.get("ts", group_preview.get("last_activity_ts"))
                ),
            }
        )

    # --- tasks: work items, graph runs, chat sessions, flow runs ---
    tasks: list[dict] = []
    work_items_by_group = work_items_by_group or {}
    for group in ordered_groups:
        gid = _group_id_of(group)
        for item in work_items_by_group.get(gid) or []:
            tasks.append(normalize_work_item(item, group=group))

    graph_session_ids: set[str] = set()
    graph_runs_by_group = graph_runs_by_group or {}
    for group in ordered_groups:
        gid = _group_id_of(group)
        for run in graph_runs_by_group.get(gid) or []:
            row = normalize_graph_run(run, group=group, sessions_by_id=sessions_by_id)
            if row is None:
                continue
            if row["session_id"]:
                graph_session_ids.add(row["session_id"])
            tasks.append(row)

    for session in session_dicts:
        avatar_id = _str(session.get("avatar_id") or "").strip()
        chat_session_id = _str(session.get("session_id") or session.get("id") or "").strip()
        has_evidence = (
            bool(execution_evidence_by_session.get(chat_session_id))
            if isinstance(execution_evidence_by_session, dict)
            else False
        )
        if avatar_id.startswith("group:"):
            group = group_by_id.get(avatar_id[len("group:"):])
            if group is None:
                continue
            row = normalize_chat_session(
                session,
                group=group,
                active_agents_by_session=agents_source,
                has_execution_evidence=has_evidence,
            )
            if row is None:
                continue
            if row["session_id"] and row["session_id"] in graph_session_ids:
                continue
            tasks.append(row)
            continue
        if avatar_id not in member_ids:
            continue
        if chat_session_id and chat_session_id in graph_session_ids:
            continue
        expert_row = normalize_expert_session(
            session,
            has_execution_evidence=has_evidence,
        )
        if expert_row is None:
            continue
        tasks.append(expert_row)

    for run in flow_runs or []:
        tasks.append(normalize_flow_run(run))

    tasks.sort(
        key=lambda row: (float(row.get("updated_at_ts") or 0.0), float(row.get("created_at_ts") or 0.0)),
        reverse=True,
    )
    running_tasks = [row for row in tasks if row.get("status") == "in_progress"]
    total_tasks = len(tasks)
    trimmed_tasks = tasks[: _clamp_limit(limit)]

    # --- recent artifacts: registered first, then work-item derivations ---
    artifacts_by_path: dict[str, dict] = {}
    for raw_artifact in artifacts or []:
        row = _registered_artifact_row(_as_dict(raw_artifact))
        if row is not None and row["path"] not in artifacts_by_path:
            artifacts_by_path[row["path"]] = row
    for task in tasks:
        if task.get("source") != "work_item":
            continue
        for path in task.get("artifact_paths") or []:
            clean = _str(path or "").strip()
            if clean and clean not in artifacts_by_path:
                artifacts_by_path[clean] = _derived_artifact_row(task, clean)
    artifact_rows = sorted(
        artifacts_by_path.values(), key=lambda r: float(r.get("created_at_ts") or 0.0), reverse=True
    )
    artifact_total = len(artifact_rows)
    recent_artifacts = artifact_rows[:12]

    stats = {
        "member_count": int(member_count or 0),
        "group_count": len(ordered_groups),
        "task_count": total_tasks,
        "in_progress_count": sum(1 for t in tasks if t.get("status") == "in_progress"),
        "review_count": sum(1 for t in tasks if t.get("status") == "review"),
        "done_count": sum(1 for t in tasks if t.get("status") == "done"),
        "artifact_count": artifact_total,
    }

    degraded_clean: list[str] = []
    for entry in degraded or []:
        name = _str(entry or "").strip()
        if name and name not in degraded_clean:
            degraded_clean.append(name)

    normalized_member_previews: dict[str, dict] = {}
    if isinstance(member_previews, dict):
        for raw_aid, raw_entry in member_previews.items():
            aid = _str(raw_aid or "").strip()
            if aid:
                normalized_member_previews[aid] = _normalize_preview_entry(raw_entry)

    return {
        "ok": True,
        "team": {
            "id": _str(team.get("id") or team.get("team_id") or "").strip(),
            "name": _str(team.get("name") or ""),
            "description": _str(team.get("description") or ""),
            "norms": _str(team.get("norms") or ""),
            "group_id": team_group_id,
            "scope": _str(team.get("scope") or ""),
        },
        "groups": group_summaries,
        "tasks": trimmed_tasks,
        "running_tasks": running_tasks,
        "recent_artifacts": recent_artifacts,
        "stats": stats,
        "degraded": degraded_clean,
        "assistant_preview": _normalize_preview_entry(assistant_preview),
        "member_previews": normalized_member_previews,
    }
