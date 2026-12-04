#!/usr/bin/env python3
"""Resident skill resolution and prompt injection.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest

from agenticx.avatar.registry import AvatarRegistry
from agenticx.cli.agent_tools import STUDIO_TOOLS
from agenticx.runtime.team_manager import AgentTeamManager
from agenticx.skills.resident import (
    MAX_RESIDENT_CHARS_PER_SKILL,
    NEAR_TOOL_NAMES,
    build_resident_skills_block,
    build_tool_vocabulary_block,
    resolve_resident_skill_names,
)
from agenticx.tools.skill_bundle import SkillBundleLoader, persist_resident_skills


def test_resolve_order_and_disabled_filter(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    persist_resident_skills(["alpha", "alpha"])
    from agenticx.cli.config_manager import ConfigManager

    ConfigManager.set_value("skills.disabled", ["alpha"])
    registry = AvatarRegistry()
    avatar = registry.create_avatar("coder")
    registry.update_avatar(avatar.id, {"resident_skills": ["beta", "alpha"]})
    names = resolve_resident_skill_names(bound_avatar_id=avatar.id)
    assert names == ["beta"]


def test_create_avatar_persists_resident_skills(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    registry = AvatarRegistry()
    avatar = registry.create_avatar("coder", resident_skills=["alpha", "alpha", "beta"])
    loaded = registry.get_avatar(avatar.id)
    assert loaded is not None
    assert loaded.resident_skills == ["alpha", "beta"]


def test_block_caps_and_reports_dropped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    skill_dir = tmp_path / ".agenticx" / "skills" / "huge"
    skill_dir.mkdir(parents=True)
    body = "x" * (MAX_RESIDENT_CHARS_PER_SKILL + 50)
    (skill_dir / "SKILL.md").write_text(
        f"---\nname: huge\ndescription: big\n---\n{body}\n",
        encoding="utf-8",
    )
    block, dropped = build_resident_skills_block(["huge", "missing-skill"])
    assert "truncated" in block
    assert "huge" in dropped
    assert "missing-skill" in dropped


def test_vocabulary_names_exist() -> None:
    names: set[str] = set()
    for tool in STUDIO_TOOLS:
        if isinstance(tool, dict):
            names.add(str(tool.get("name") or ""))
            fn = tool.get("function")
            if isinstance(fn, dict):
                names.add(str(fn.get("name") or ""))
    meta = Path("agenticx/runtime/meta_tools.py").read_text(encoding="utf-8")
    block = build_tool_vocabulary_block()
    for name in NEAR_TOOL_NAMES:
        assert name in block
        assert name in names or f'"name": "{name}"' in meta


def test_subagent_prompt_excludes_resident() -> None:
    source = Path(AgentTeamManager._build_subagent_system_prompt.__code__.co_filename).read_text(
        encoding="utf-8"
    )
    start = source.index("def _build_subagent_system_prompt")
    chunk = source[start : start + 2500]
    assert "resident_skill" not in chunk
    assert "build_resident_skills_block" not in chunk
    assert SkillBundleLoader is not None
