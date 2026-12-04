#!/usr/bin/env python3
"""Install a fixture plugin and see it only on the bound avatar prompt.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

import pytest

from agenticx.avatar.registry import AvatarRegistry
from agenticx.extensions.plugin_package import install_plugin_package
from agenticx.runtime.prompts.meta_agent import build_meta_agent_system_prompt
from agenticx.studio.session_manager import StudioSession

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "plugins" / "mini-power"


def test_fixture_plugin_resident_only_on_avatar(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    result = install_plugin_package(str(FIXTURE), auto_non_high=True, import_commands=False)
    assert result.ok, result.error
    avatar = AvatarRegistry().create_avatar("coder")
    AvatarRegistry().update_avatar(avatar.id, {"resident_skills": ["using-mini-power"]})
    bound = StudioSession()
    bound.bound_avatar_id = avatar.id
    prompt = build_meta_agent_system_prompt(bound, include_volatile=False)
    assert '<resident_skill name="using-mini-power">' in prompt
    assert "<tool_vocabulary>" in prompt
    meta = build_meta_agent_system_prompt(StudioSession(), include_volatile=False)
    assert '<resident_skill name="using-mini-power">' not in meta
    assert "<tool_vocabulary>" not in meta
