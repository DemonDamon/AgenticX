#!/usr/bin/env python3
"""Read-only cross-group project context for the meta-agent prompt.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Optional

from agenticx.utils.agx_home import agx_home

_SYSTEM_NOTICE_PREFIX = "[系统通知]"
_MAX_NORMS_CHARS = 400
_MAX_SIBLING_MESSAGES = 3
_MAX_MESSAGE_CHARS = 140


def _text_from_content(content: Any) -> str:
    """Extract plain text from a persisted message content payload."""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get("text") or item.get("content") or ""
                if isinstance(text, str) and text.strip():
                    parts.append(text.strip())
        return " ".join(parts).strip()
    if isinstance(content, dict):
        text = content.get("text") or content.get("content") or ""
        return text.strip() if isinstance(text, str) else ""
    return ""


def _latest_session_by_group(sessions_root: Path) -> dict[str, Path]:
    """Map ``group:<group_id>`` avatar ids to their latest session dir.

    Only sessions whose ``metadata.json`` declares the group avatar id are
    considered, so sessions from other projects can never match.
    """
    latest: dict[str, tuple[float, Path]] = {}
    if not sessions_root.exists():
        return {}
    try:
        children = sorted(sessions_root.iterdir())
    except OSError:
        return {}
    for child in children:
        if not child.is_dir():
            continue
        meta_path = child / "metadata.json"
        if not meta_path.exists():
            continue
        try:
            metadata = json.loads(meta_path.read_text(encoding="utf-8") or "{}")
        except (OSError, ValueError):
            continue
        if not isinstance(metadata, dict):
            continue
        avatar_id = str(metadata.get("avatar_id") or "").strip()
        if not avatar_id:
            continue
        messages_path = child / "messages.json"
        stamp_path = messages_path if messages_path.exists() else meta_path
        try:
            mtime = stamp_path.stat().st_mtime
        except OSError:
            continue
        current = latest.get(avatar_id)
        if current is None or mtime > current[0]:
            latest[avatar_id] = (mtime, child)
    return {key: path for key, (_mtime, path) in latest.items()}


def _recent_messages(session_dir: Path) -> list[tuple[str, str]]:
    """Return the last few non-empty user/assistant messages of a session."""
    messages_path = session_dir / "messages.json"
    if not messages_path.exists():
        return []
    try:
        raw = json.loads(messages_path.read_text(encoding="utf-8") or "[]")
    except (OSError, ValueError):
        return []
    rows: list[Any]
    if isinstance(raw, list):
        rows = raw
    elif isinstance(raw, dict):
        inner = raw.get("messages") or raw.get("chat_history")
        rows = inner if isinstance(inner, list) else []
    else:
        rows = []
    picked: list[tuple[str, str]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        role = str(row.get("role") or "").strip()
        if role not in {"user", "assistant"}:
            continue
        text = _text_from_content(row.get("content"))
        if not text or text.startswith(_SYSTEM_NOTICE_PREFIX):
            continue
        collapsed = " ".join(text.split())
        picked.append((role, collapsed[:_MAX_MESSAGE_CHARS]))
    return picked[-_MAX_SIBLING_MESSAGES:]


def _unaccepted_work_items(group_id: str, *, group_registry: Any) -> list[tuple[str, str]]:
    """Read unaccepted work items for one sibling group, if present."""
    candidates: list[Path] = []
    root = getattr(group_registry, "root", None)
    if root is not None:
        candidates.append(Path(root) / group_id / "work_items.json")
    try:
        from agenticx.runtime.work_items import work_items_path

        candidates.append(work_items_path(group_id))
    except Exception:
        pass
    seen: set[str] = set()
    for path in candidates:
        key = str(path)
        if key in seen:
            continue
        seen.add(key)
        if not path.exists():
            continue
        try:
            raw = json.loads(path.read_text(encoding="utf-8") or "{}")
        except (OSError, ValueError):
            continue
        items: list[Any]
        if isinstance(raw, dict):
            inner = raw.get("items")
            items = inner if isinstance(inner, list) else []
        elif isinstance(raw, list):
            items = raw
        else:
            items = []
        out: list[tuple[str, str]] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            status = str(item.get("status") or "").strip() or "open"
            if status in {"accepted", "cancelled"}:
                continue
            title = str(item.get("title") or "").strip()
            if title:
                out.append((title, status))
        return out
    return []


def build_project_context_block(
    group_id: str,
    *,
    team_registry: Any = None,
    group_registry: Any = None,
    sessions_root: Optional[Path] = None,
    max_chars: int = 2000,
) -> str:
    """Build a same-project cross-group context block for one group chat.

    Args:
        group_id: The current group chat id.
        team_registry: Optional team registry; a default one is built lazily.
        group_registry: Optional group registry; a default one is built lazily.
        sessions_root: Root holding ``<session_id>/messages.json`` dirs.
        max_chars: Hard upper bound for the returned block length.

    Returns:
        A short prompt block, or an empty string when the group has no
        owning project or the project has nothing to surface. Content from
        any other project is never included.
    """
    gid = str(group_id or "").strip()
    if not gid:
        return ""
    if team_registry is None:
        from agenticx.team.registry import TeamRegistry

        team_registry = TeamRegistry()
    if group_registry is None:
        from agenticx.avatar.group_chat import GroupChatRegistry

        group_registry = GroupChatRegistry()
    root = Path(sessions_root) if sessions_root is not None else agx_home() / "sessions"
    limit = int(max_chars) if max_chars and int(max_chars) > 0 else 2000

    group = None
    try:
        group = group_registry.get_group(gid)
    except Exception:
        group = None
    team_id = str(getattr(group, "team_id", "") or "").strip()

    team = None
    try:
        teams = team_registry.list_teams()
    except Exception:
        teams = []
    if not team_id:
        for candidate in teams:
            if str(getattr(candidate, "group_id", "") or "").strip() == gid:
                team = candidate
                team_id = str(getattr(candidate, "id", "") or "").strip()
                break
    if not team_id:
        return ""
    if team is None:
        try:
            team = team_registry.get_team(team_id)
        except Exception:
            team = None
    if team is None:
        for candidate in teams:
            if str(getattr(candidate, "id", "") or "").strip() == team_id:
                team = candidate
                break
    if team is None:
        return ""

    team_group_id = str(getattr(team, "group_id", "") or "").strip()
    try:
        all_groups = group_registry.list_groups()
    except Exception:
        all_groups = []
    siblings = []
    for entry in all_groups:
        entry_id = str(getattr(entry, "id", "") or "").strip()
        if not entry_id or entry_id == gid:
            continue
        entry_team = str(getattr(entry, "team_id", "") or "").strip()
        if entry_team == team_id or (team_group_id and entry_id == team_group_id):
            siblings.append(entry)

    norms = " ".join(str(getattr(team, "norms", "") or "").split())[:_MAX_NORMS_CHARS]
    latest_by_avatar = _latest_session_by_group(root)

    lines: list[str] = []
    sibling_sections: list[str] = []
    for sibling in siblings:
        sibling_id = str(getattr(sibling, "id", "") or "").strip()
        sibling_name = str(getattr(sibling, "name", "") or "").strip() or sibling_id
        member_count = len(getattr(sibling, "avatar_ids", []) or [])
        section_lines: list[str] = []
        session_dir = latest_by_avatar.get(f"group:{sibling_id}") or latest_by_avatar.get(
            sibling_id
        )
        if session_dir is not None:
            for role, text in _recent_messages(session_dir):
                section_lines.append(f"  - {role}: {text}")
        for title, status in _unaccepted_work_items(sibling_id, group_registry=group_registry):
            section_lines.append(f"  - 未验收事项 [{status}] {title}")
        header = f"- 群聊「{sibling_name}」（{member_count} 位成员）："
        if section_lines:
            sibling_sections.append(header + "\n" + "\n".join(section_lines))
        else:
            sibling_sections.append(header)

    if not norms and not sibling_sections:
        return ""

    lines.append("## 同项目其他群聊动态（只读，仅供参考）")
    team_name = str(getattr(team, "name", "") or "").strip()
    if team_name:
        lines.append(f"- 项目：{team_name}")
    if norms:
        lines.append(f"- 项目规范：{norms}")
    lines.extend(sibling_sections)
    block = "\n".join(lines) + "\n"
    return block[:limit]
