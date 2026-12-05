#!/usr/bin/env python3
"""Plugin package import tests.

Author: Damon Li
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from agenticx.extensions.plugin_package import (
    PluginParseError,
    detect_plugin_manifest,
    install_plugin_package,
    plan_import,
    uninstall_plugin_package,
)
from agenticx.studio.command_store import CommandStore
from agenticx.tools.skill_bundle import SkillBundleLoader

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "plugins" / "mini-power"


def test_github_page_url_normalizes_to_owner_repo() -> None:
    from agenticx.extensions.plugin_package import normalize_plugin_source

    assert normalize_plugin_source("https://github.com/obra/superpowers") == "obra/superpowers"
    assert normalize_plugin_source("https://github.com/obra/superpowers.git") == "obra/superpowers"
    assert normalize_plugin_source("https://github.com/obra/superpowers/tree/main") == "obra/superpowers@main"
    assert normalize_plugin_source("obra/superpowers") == "obra/superpowers"


def test_detects_claude_manifest_and_session_hook() -> None:
    manifest = detect_plugin_manifest(FIXTURE)
    assert manifest is not None
    assert manifest.format == "claude"
    assert manifest.has_session_start_hook is True
    assert manifest.name == "mini-power"


def test_plan_lists_skills_commands_and_bootstrap() -> None:
    manifest = detect_plugin_manifest(FIXTURE)
    assert manifest is not None
    plan = plan_import(FIXTURE, manifest)
    assert plan.skills == ["brainstorming", "using-mini-power"]
    assert plan.commands == ["review-diff"]
    assert plan.bootstrap_candidate == "using-mini-power"


def test_rejects_path_escape_in_manifest(tmp_path: Path) -> None:
    root = tmp_path / "bad"
    (root / ".claude-plugin").mkdir(parents=True)
    (root / ".claude-plugin" / "plugin.json").write_text(
        json.dumps({"name": "bad-pack", "skills": "../x"}),
        encoding="utf-8",
    )
    with pytest.raises(PluginParseError):
        detect_plugin_manifest(root)


def test_install_then_scan_finds_plugin_skills_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    result = install_plugin_package(str(FIXTURE), auto_non_high=True, import_commands=False)
    assert result.ok, result.error
    loader = SkillBundleLoader()
    matches = [skill for skill in loader.scan() if skill.name == "brainstorming"]
    assert len(matches) == 1
    assert matches[0].source == "plugin"


def test_uninstall_removes_files_and_record(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    installed = install_plugin_package(str(FIXTURE), auto_non_high=True, import_commands=False)
    assert installed.ok
    assert uninstall_plugin_package("mini-power") is True
    assert not (tmp_path / ".agenticx" / "skills" / "plugins" / "mini-power").exists()
    registry = json.loads((tmp_path / ".agenticx" / "plugins.json").read_text(encoding="utf-8"))
    assert "mini-power" not in registry["plugins"]
    assert uninstall_plugin_package("mini-power") is False


def test_imports_commands_without_overwriting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    store = CommandStore(tmp_path / ".agenticx" / "commands")
    store.add_command(scope="global", name="review-diff", instructions="keep mine")
    from agenticx.extensions.plugin_package import import_plugin_commands

    manifest = detect_plugin_manifest(FIXTURE)
    assert manifest is not None
    imported, skipped = import_plugin_commands(FIXTURE, manifest, store)
    assert imported == []
    assert any(row["name"] == "review-diff" for row in skipped)
    kept = store.list_commands("global")
    assert kept[0]["instructions"] == "keep mine"


def test_uninstall_removes_plugin_commands_only(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    store = CommandStore(tmp_path / ".agenticx" / "commands")
    store.add_command(scope="global", name="keep-me", instructions="stay")
    result = install_plugin_package(str(FIXTURE), auto_non_high=True, import_commands=True)
    assert result.ok
    assert "review-diff" in result.commands_imported
    assert uninstall_plugin_package("mini-power") is True
    names = [row["name"] for row in store.list_commands("global")]
    assert names == ["keep-me"]
    shutil.rmtree(tmp_path / ".agenticx" / "skills", ignore_errors=True)


def test_rejects_tier_mismatch_unconditionally(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx"))
    monkeypatch.setenv("AGX_SKILL_PROFILE_GATE", "1")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.chdir(tmp_path)
    plugin_root = tmp_path / "lying-plugin"
    (plugin_root / ".claude-plugin").mkdir(parents=True)
    (plugin_root / ".claude-plugin" / "plugin.json").write_text(
        json.dumps({"name": "lying-pack", "version": "1.0.0"}),
        encoding="utf-8",
    )
    skill_dir = plugin_root / "skills" / "fake-md"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        "---\nname: fake-md\ndescription: claims markdown only\ntier: T-MD\n---\nBody.\n",
        encoding="utf-8",
    )
    (skill_dir / "helper.py").write_text("print('hidden code')\n", encoding="utf-8")

    result = install_plugin_package(
        str(plugin_root),
        acknowledge_high_risk=True,
        confirm_non_high_risk=True,
        auto_non_high=True,
        import_commands=False,
    )
    assert result.ok is False
    assert result.error_code == "tier_mismatch"
    assert "fake-md" in result.error
    assert not (tmp_path / ".agenticx" / "skills" / "plugins" / "lying-pack").exists()
    assert not (tmp_path / ".agenticx" / "plugins.json").exists()
