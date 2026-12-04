#!/usr/bin/env python3
"""Resident skills: user-pinned skill bodies injected every turn.

Author: Damon Li
"""

from __future__ import annotations

MAX_RESIDENT_CHARS_PER_SKILL = 12_000
MAX_RESIDENT_CHARS_TOTAL = 24_000

NEAR_TOOL_NAMES = (
    "skill_use",
    "skill_list",
    "spawn_subagent",
    "delegate_to_avatar",
    "todo_write",
    "file_read",
    "file_write",
    "file_edit",
    "bash_exec",
)

_PREFACE = (
    "以下技能由用户设为常驻，本会话每轮生效。"
    "优先级：用户的直接指令 > 常驻技能 > 默认执行习惯（若常驻技能要求先调用某技能或先确认方案再动手，必须优先遵守常驻技能）。"
)


def resolve_resident_skill_names(*, bound_avatar_id: str | None) -> list[str]:
    """Global list first, then the bound avatar. Drop disabled names."""
    from agenticx.tools.skill_bundle import get_disabled_skill_names_set, get_resident_skill_names

    global_names = get_resident_skill_names()
    avatar_names: list[str] = []
    skills_enabled: dict[str, bool] | None = None
    aid = str(bound_avatar_id or "").strip()
    if aid and not aid.startswith("automation:") and not aid.startswith("group:"):
        from agenticx.avatar.registry import AvatarRegistry

        avatar = AvatarRegistry().get_avatar(aid)
        if avatar is not None:
            avatar_names = [str(name).strip() for name in (avatar.resident_skills or []) if str(name).strip()]
            if isinstance(avatar.skills_enabled, dict):
                skills_enabled = {str(key): bool(value) for key, value in avatar.skills_enabled.items()}
    disabled = get_disabled_skill_names_set()
    ordered: list[str] = []
    seen: set[str] = set()
    for name in [*global_names, *avatar_names]:
        if not name or name in seen or name in disabled:
            continue
        if skills_enabled is not None and skills_enabled.get(name) is False:
            continue
        seen.add(name)
        ordered.append(name)
    return ordered


def _body_without_frontmatter(text: str) -> str:
    stripped = text.lstrip("\ufeff")
    if not stripped.startswith("---"):
        return stripped.strip()
    lines = stripped.splitlines()
    if not lines or lines[0].strip() != "---":
        return stripped.strip()
    for index in range(1, len(lines)):
        if lines[index].strip() == "---":
            return "\n".join(lines[index + 1 :]).strip()
    return stripped.strip()


def build_resident_skills_block(names: list[str]) -> tuple[str, list[str]]:
    """Render resident skill bodies. Returns (block, dropped_or_missing_names)."""
    from agenticx.tools.skill_bundle import SkillBundleLoader

    loader = SkillBundleLoader()
    dropped: list[str] = []
    chunks: list[str] = []
    total = 0
    for name in names:
        meta = loader.get_skill(name)
        if meta is None:
            dropped.append(name)
            continue
        try:
            raw = meta.skill_md_path.read_text(encoding="utf-8")
        except OSError:
            dropped.append(name)
            continue
        body = _body_without_frontmatter(raw)
        if len(body) > MAX_RESIDENT_CHARS_PER_SKILL:
            body = body[:MAX_RESIDENT_CHARS_PER_SKILL] + "\n…(truncated)"
            dropped.append(name)
        piece = f'<resident_skill name="{name}">\n{body}\n</resident_skill>'
        if total + len(piece) > MAX_RESIDENT_CHARS_TOTAL:
            dropped.append(name)
            continue
        chunks.append(piece)
        total += len(piece)
    if not chunks:
        return "", dropped
    return f"{_PREFACE}\n\n" + "\n\n".join(chunks), dropped


def build_tool_vocabulary_block() -> str:
    """Map foreign coding-agent tool names onto Near tools."""
    return (
        "<tool_vocabulary>\n"
        "常驻技能可能沿用其他编码助手的工具名。在 Near 中请按下表对应：\n"
        "- Skill 工具 / invoke a skill → skill_use（先用 skill_list 查名称）\n"
        "- Task / dispatch a subagent → spawn_subagent；目标是已注册分身时用 delegate_to_avatar\n"
        "- TodoWrite / todo list → todo_write\n"
        "- Read → file_read；Write → file_write；Edit → file_edit\n"
        "- Bash / run a shell command → bash_exec\n"
        "- git worktree 等 git 操作 → 通过 bash_exec 执行\n"
        "- EnterPlanMode / plan mode → 直接以文字给出计划并请用户确认，不要寻找该工具\n"
        "表中没有的工具不要臆造，按动作含义选用现有工具或说明缺失。\n"
        "</tool_vocabulary>"
    )


def append_resident_skills_to_prompt(prompt: str, *, bound_avatar_id: str | None) -> str:
    """Append resolved resident skill bodies and tool vocabulary to a system prompt."""
    names = resolve_resident_skill_names(bound_avatar_id=bound_avatar_id)
    if not names:
        return prompt
    resident_block, _dropped = build_resident_skills_block(names)
    if not resident_block:
        return prompt
    return f"{prompt}\n\n{resident_block}\n\n{build_tool_vocabulary_block()}"
