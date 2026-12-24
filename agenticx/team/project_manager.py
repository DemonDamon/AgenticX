#!/usr/bin/env python3
"""Project manager (Super Agent) tools for team-pm sessions.

A team-pm session is bound to exactly one team via an avatar id of the
form ``team-pm:<team_id>``. The team id is always resolved from the
session by the caller and never accepted from tool arguments, so a
project manager can only ever mutate its own project.

Author: Damon Li
"""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from agenticx.team.assistant import apply_team_roles, propose_team_roles
from agenticx.team.registry import (
    DEFAULT_ASSISTANT_NAME,
    Team,
    TeamRegistry,
    TeamRegistryError,
)

TEAM_PM_PREFIX = "team-pm:"

PROJECT_MANAGER_TOOL_NAMES = frozenset(
    {"project_update_profile", "project_bind_repo", "project_assemble_team"}
)

PROJECT_MANAGER_TOOLS: List[Dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "project_update_profile",
            "description": (
                "更新当前项目的目标（description）、工作规范（norms）或团队助理名称"
                "（assistant_name）。仅作用于当前团队助理会话绑定的项目，用户要求改名、"
                "补充目标或规范时调用，调用后用一句话向用户确认。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "description": {
                        "type": "string",
                        "description": "新的项目目标描述。",
                    },
                    "norms": {
                        "type": "string",
                        "description": "新的工作规范文本。",
                    },
                    "assistant_name": {
                        "type": "string",
                        "description": "团队助理的新显示名称，如「团长」。",
                    },
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "project_bind_repo",
            "description": (
                "为当前项目关联代码仓库或本地目录并持久化保存。用户提供新路径时调用；"
                "相同路径重复关联会被去重。关联成功后可继续调用 project_assemble_team "
                "扫描仓库并组建专家团队。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "代码仓库或本地目录的绝对路径。",
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["git", "local"],
                        "description": "绑定类型，默认 local；git 仓库传 git。",
                    },
                },
                "required": ["path"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "project_assemble_team",
            "description": (
                "扫描仓库并推荐专家团队角色。apply 为 false 时仅预览推荐名单；"
                "apply 为 true 时真正落盘创建专家分身与团队成员，并同步到项目主群。"
                "repo_path 留空时自动使用项目已关联的第一个仓库/目录；"
                "goal 留空时使用项目目标。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "repo_path": {
                        "type": "string",
                        "description": "要扫描的仓库或本地目录路径，可选。",
                    },
                    "goal": {
                        "type": "string",
                        "description": "组队目标说明，用于匹配岗位关键词，可选。",
                    },
                    "apply": {
                        "type": "boolean",
                        "description": "是否真正落盘组建团队，默认 false（仅预览）。",
                    },
                },
                "additionalProperties": False,
            },
        },
    },
]


def parse_team_pm_avatar_id(avatar_id: Any) -> Optional[str]:
    """Extract the team id from a ``team-pm:<team_id>`` avatar id.

    Returns None for empty, non-string, or non-matching values.
    """
    if not isinstance(avatar_id, str):
        return None
    text = avatar_id.strip()
    if not text.startswith(TEAM_PM_PREFIX):
        return None
    team_id = text[len(TEAM_PM_PREFIX) :].strip()
    return team_id or None


def session_team_pm_id(session: Any) -> Optional[str]:
    """Resolve the bound team id from a session object, if any."""
    if session is None:
        return None
    if isinstance(session, dict):
        candidates = [session.get("avatar_id"), session.get("bound_avatar_id")]
    else:
        candidates = [
            getattr(session, "avatar_id", None),
            getattr(session, "bound_avatar_id", None),
        ]
    for candidate in candidates:
        parsed = parse_team_pm_avatar_id(candidate)
        if parsed:
            return parsed
    return None


def _error(message: str) -> str:
    return json.dumps({"ok": False, "error": message}, ensure_ascii=False)


def _resolve_team_registry(team_registry: Any) -> Any:
    if team_registry is not None:
        return team_registry
    return TeamRegistry()


def _team_field(team: Any, field_name: str, default: Any = None) -> Any:
    if isinstance(team, dict):
        value = team.get(field_name, default)
    else:
        value = getattr(team, field_name, default)
    return default if value is None else value


def dispatch_project_manager_tool(
    name: str,
    arguments: Dict[str, Any],
    *,
    team_id: str,
    team_registry: Any = None,
    avatar_registry: Any = None,
    group_registry: Any = None,
) -> str:
    """Dispatch one project manager tool and return a JSON string.

    Security rule: ``team_id`` must be resolved by the caller from the
    session. It is never read from ``arguments``, so tool arguments
    cannot redirect mutations to another team.
    """
    args = arguments if isinstance(arguments, dict) else {}
    clean_team_id = str(team_id or "").strip()
    if not clean_team_id:
        return _error("仅可在项目团队助理会话中调用")
    if name not in PROJECT_MANAGER_TOOL_NAMES:
        return _error(f"unknown project manager tool: {name}")

    registry = _resolve_team_registry(team_registry)
    team = registry.get_team(clean_team_id)
    if team is None:
        return _error("team_not_found")

    try:
        if name == "project_update_profile":
            return _dispatch_update_profile(args, clean_team_id, registry, team)
        if name == "project_bind_repo":
            return _dispatch_bind_repo(args, clean_team_id, registry, team)
        return _dispatch_assemble_team(
            args,
            clean_team_id,
            registry,
            team,
            avatar_registry=avatar_registry,
            group_registry=group_registry,
        )
    except TeamRegistryError as exc:
        return _error(str(exc) or getattr(exc, "code", "team_error"))
    except Exception as exc:  # keep tool failures model-readable, never raise
        return _error(str(exc) or "project_manager_tool_failed")


def _dispatch_update_profile(
    args: Dict[str, Any], team_id: str, registry: Any, team: Team
) -> str:
    patch: Dict[str, Any] = {}
    for field_name in ("description", "norms"):
        if field_name in args:
            value = args.get(field_name)
            if not isinstance(value, str):
                return _error(f"{field_name} must be a string")
            patch[field_name] = value

    clean_name: Optional[str] = None
    if "assistant_name" in args and args.get("assistant_name") is not None:
        raw_name = args.get("assistant_name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            return _error("assistant_name must be a non-empty string")
        clean_name = raw_name.strip()

    if not patch and clean_name is None:
        return _error("no fields to update")

    updated = team
    if patch:
        updated = registry.update_team(team_id, patch)
    if clean_name is not None:
        updated = registry.update_assistant(team_id, {"name": clean_name})

    assistant = updated.assistant if isinstance(updated.assistant, dict) else {}
    payload = {
        "ok": True,
        "team_id": team_id,
        "description": updated.description,
        "norms": updated.norms,
        "assistant_name": assistant.get("name") or DEFAULT_ASSISTANT_NAME,
        "team": updated.to_dict(),
    }
    return json.dumps(payload, ensure_ascii=False)


def _dispatch_bind_repo(
    args: Dict[str, Any], team_id: str, registry: Any, team: Team
) -> str:
    path_value = args.get("path")
    if not isinstance(path_value, str) or not path_value.strip():
        return _error("path must be a non-empty string")
    path = path_value.strip()

    kind_value = args.get("kind")
    if kind_value is None or (isinstance(kind_value, str) and not kind_value.strip()):
        kind = "local"
    elif isinstance(kind_value, str):
        kind = kind_value.strip()
    else:
        return _error("kind must be git or local")
    if kind not in {"git", "local"}:
        return _error("kind must be git or local")

    existing = list(team.repo_bindings or [])
    if any(isinstance(item, dict) and item.get("path") == path for item in existing):
        updated_bindings = existing
    else:
        updated_bindings = existing + [{"path": path, "kind": kind}]
        registry.update_team(team_id, {"repo_bindings": updated_bindings})

    payload = {"ok": True, "team_id": team_id, "repo_bindings": updated_bindings}
    return json.dumps(payload, ensure_ascii=False)


def _sync_main_group_members(
    team: Team, members: List[Any], group_registry: Any
) -> None:
    """Mirror agent member avatar ids into the bound main group."""
    group_id = str(_team_field(team, "group_id", "") or "").strip()
    if not group_id:
        return
    effective_registry = group_registry
    if effective_registry is None:
        try:
            from agenticx.avatar.group_chat import GroupChatRegistry

            effective_registry = GroupChatRegistry()
        except Exception:
            return
    try:
        if effective_registry.get_group(group_id) is None:
            return
        avatar_ids: List[str] = []
        seen: set[str] = set()
        for member in members:
            member_kind = str(_team_field(member, "member_kind", "") or "")
            avatar_id = str(_team_field(member, "avatar_id", "") or "").strip()
            if member_kind == "agent" and avatar_id and avatar_id not in seen:
                seen.add(avatar_id)
                avatar_ids.append(avatar_id)
        effective_registry.update_group(group_id, {"avatar_ids": avatar_ids})
    except Exception:
        # Group sync is a side effect; member persistence already succeeded.
        return


def _dispatch_assemble_team(
    args: Dict[str, Any],
    team_id: str,
    registry: Any,
    team: Team,
    *,
    avatar_registry: Any = None,
    group_registry: Any = None,
) -> str:
    repo_path_value = args.get("repo_path")
    repo_path: Optional[str] = None
    if isinstance(repo_path_value, str) and repo_path_value.strip():
        repo_path = repo_path_value.strip()
    if not repo_path:
        bindings = list(team.repo_bindings or [])
        for item in bindings:
            if isinstance(item, dict):
                candidate = str(item.get("path") or "").strip()
                if candidate:
                    repo_path = candidate
                    break

    goal_value = args.get("goal")
    goal = ""
    if isinstance(goal_value, str):
        goal = goal_value.strip()
    if not goal:
        goal = str(team.description or "").strip()
    if not goal:
        goal = str(team.name or "").strip()

    payload: Dict[str, Any] = {"goal": goal}
    if repo_path:
        payload["repo_path"] = repo_path
    roles = propose_team_roles(registry, team_id, payload)

    apply_flag = args.get("apply") is True
    if not apply_flag:
        result = {
            "ok": True,
            "team_id": team_id,
            "applied": False,
            "repo_path": repo_path,
            "goal": goal,
            "roles": roles,
        }
        return json.dumps(result, ensure_ascii=False)

    members = apply_team_roles(
        registry,
        team_id,
        {"roles": roles},
        avatar_registry=avatar_registry,
    )
    refreshed = registry.get_team(team_id) or team
    _sync_main_group_members(refreshed, members, group_registry)
    result = {
        "ok": True,
        "team_id": team_id,
        "applied": True,
        "repo_path": repo_path,
        "goal": goal,
        "roles": roles,
        "members": [member.to_dict() for member in members],
    }
    return json.dumps(result, ensure_ascii=False)


def build_project_manager_prompt_block(
    team_id: str,
    *,
    team_registry: Any = None,
    group_registry: Any = None,
) -> str:
    """Build the project context block for a team-pm session prompt."""
    clean_team_id = str(team_id or "").strip()
    if not clean_team_id:
        return ""
    registry = _resolve_team_registry(team_registry)
    try:
        team = registry.get_team(clean_team_id)
    except Exception:
        return ""
    if team is None:
        return ""

    assistant = team.assistant if isinstance(team.assistant, dict) else {}
    assistant_name = (
        str(assistant.get("name") or "").strip() or DEFAULT_ASSISTANT_NAME
    )

    lines = [
        "## 项目团队助理（Super Agent）",
        f"你是项目「{team.name}」的专属超级管家「{assistant_name}」，"
        "负责陪用户把项目目标、工作规范、仓库关联与专家团队维护好。",
        f"- 项目名称：{team.name}",
        f"- 项目 ID：{team.id}",
        f"- 团队助理名称：{assistant_name}",
        f"- 项目目标：{str(team.description or '').strip() or '（尚未设定，可引导用户补齐）'}",
        f"- 工作规范：{str(team.norms or '').strip() or '（尚未设定，可引导用户补齐）'}",
    ]

    bindings = list(team.repo_bindings or [])
    if bindings:
        lines.append("- 已关联仓库/目录：")
        for item in bindings:
            if isinstance(item, dict):
                lines.append(
                    f"  - {item.get('path')}（{item.get('kind') or 'local'}）"
                )
    else:
        lines.append(
            "- 已关联仓库/目录：（尚未关联。用户给出路径时调用 project_bind_repo 关联）"
        )

    try:
        members = registry.list_members(team.id)
    except Exception:
        members = []
    agent_members = [
        m for m in members if str(_team_field(m, "member_kind", "")) == "agent"
    ]
    if agent_members:
        lines.append("- 项目专家成员（可用 delegate_to_avatar 按 avatar_id 派活）：")
        for member in agent_members:
            role_label = (
                str(_team_field(member, "role_name", "") or "").strip()
                or str(_team_field(member, "role_key", "") or "").strip()
                or "成员"
            )
            lines.append(
                f"  - {role_label}（avatar_id={_team_field(member, 'avatar_id', '')}，"
                f"role_key={_team_field(member, 'role_key', '')}）"
            )
    else:
        lines.append(
            "- 项目专家成员：（尚未组建。如需组队，调用 project_assemble_team "
            "先预览再落盘）"
        )

    effective_group_registry = group_registry
    if effective_group_registry is None:
        try:
            from agenticx.avatar.group_chat import GroupChatRegistry

            effective_group_registry = GroupChatRegistry()
        except Exception:
            effective_group_registry = None
    group_lines: List[str] = []
    if effective_group_registry is not None:
        try:
            for group in effective_group_registry.list_groups():
                if str(getattr(group, "team_id", "") or "") == team.id:
                    group_lines.append(
                        f"  - {group.name}（group_id={group.id}，"
                        f"kind={group.group_kind or 'sub'}）"
                    )
        except Exception:
            group_lines = []
    if group_lines:
        lines.append("- 项目群聊：")
        lines.extend(group_lines[:10])
    elif str(team.group_id or "").strip():
        lines.append(f"- 项目主群聊：group_id={team.group_id}")

    lines.append(
        "- 你可以随时调用以下工具维护当前项目（team_id 已由会话锁定，不要在参数中传 team_id）："
    )
    lines.append(
        "  - project_update_profile：更新项目目标、工作规范或你的名称（assistant_name）。"
    )
    lines.append(
        "  - project_bind_repo：关联代码仓库或本地目录（path 必填，kind 可选 git/local）。"
    )
    lines.append(
        "  - project_assemble_team：扫描仓库推荐角色；apply=true 时真正组建专家团队 "
        "并同步项目主群。组队前先预览名单并征得用户确认。"
    )
    lines.append(
        "项目成员已就位时，优先用 delegate_to_avatar 把具体任务派给对应专家，"
        "并由你向用户汇报进展与结果。"
    )
    return "\n".join(lines)


def build_project_onboarding_messages(
    team: Any, assistant_name: str
) -> List[Dict[str, Any]]:
    """Build the one-shot onboarding assistant message for a new project."""
    team_id = str(_team_field(team, "id", "") or "")
    team_name = str(_team_field(team, "name", "") or "")
    clean_name = str(assistant_name or "").strip() or DEFAULT_ASSISTANT_NAME
    content = (
        f"你好！欢迎来到「{team_name}」。我是你的项目专属超级管家「{clean_name}」，"
        "后续你在这个项目里的目标、规范、仓库和专家团队，都可以交给我来打理。\n\n"
        "你可以先关联代码仓库或本地目录，我来扫描仓库并组建合适的专家团队；"
        "也可以直接在对话里告诉我项目目标和工作规范，我会随手帮你记下来并安排成员分工。\n\n"
        "想开始时，把仓库路径发我，或者直接说说这个项目要做什么就行。"
    )
    return [
        {
            "role": "assistant",
            "content": content,
            "avatar_name": clean_name,
            "metadata": {
                "project_onboarding": {
                    "team_id": team_id,
                    "team_name": team_name,
                    "dismissed": False,
                }
            },
        }
    ]
