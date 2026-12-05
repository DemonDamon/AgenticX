#!/usr/bin/env python3
"""Resident skills land in the stable meta prompt, not the subagent prompt.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest

from agenticx.avatar.registry import AvatarRegistry
from agenticx.runtime.prompts.meta_agent import build_meta_agent_system_prompt
from agenticx.studio.session_manager import StudioSession
from agenticx.tools.skill_bundle import persist_resident_skills


def _write_skill(root: Path, name: str, body: str) -> None:
    skill_dir = root / ".agenticx" / "skills" / name
    skill_dir.mkdir(parents=True, exist_ok=True)
    (skill_dir / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: d\n---\n{body}\n",
        encoding="utf-8",
    )


def test_resident_only_for_bound_avatar(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    _write_skill(tmp_path, "brainstorming", "design first")
    registry = AvatarRegistry()
    avatar = registry.create_avatar("coder")
    registry.update_avatar(avatar.id, {"resident_skills": ["brainstorming"]})
    persist_resident_skills([])
    bound = StudioSession()
    bound.bound_avatar_id = avatar.id
    prompt = build_meta_agent_system_prompt(bound, include_volatile=False)
    assert '<resident_skill name="brainstorming">' in prompt
    meta = StudioSession()
    meta_prompt = build_meta_agent_system_prompt(meta, include_volatile=False)
    assert '<resident_skill name="brainstorming">' not in meta_prompt


def test_resident_in_stable_section(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    _write_skill(tmp_path, "brainstorming", "design first")
    persist_resident_skills(["brainstorming"])
    session = StudioSession()
    prompt = build_meta_agent_system_prompt(session, include_volatile=False)
    assert '<resident_skill name="brainstorming">' in prompt
    assert "<tool_vocabulary>" in prompt


def test_append_resident_skills_to_prompt_isolates_avatar_and_meta(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agenticx.skills.resident import append_resident_skills_to_prompt

    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    _write_skill(tmp_path, "using-superpowers", "always check skills first")
    registry = AvatarRegistry()
    avatar = registry.create_avatar("coder", resident_skills=["using-superpowers"])
    persist_resident_skills([])

    avatar_prompt = append_resident_skills_to_prompt("base", bound_avatar_id=avatar.id)
    assert '<resident_skill name="using-superpowers">' in avatar_prompt
    assert "<tool_vocabulary>" in avatar_prompt

    meta_prompt = append_resident_skills_to_prompt("base", bound_avatar_id=None)
    assert meta_prompt == "base"


def test_avatar_direct_chat_path_in_server_invokes_resident_injection() -> None:
    server_src = Path("agenticx/studio/server.py").read_text(encoding="utf-8")
    anchor = server_src.index("sys_prompt = _build_avatar_direct_prompt()")
    chunk = server_src[anchor : anchor + 3000]
    assert "append_resident_skills_to_prompt" in chunk
