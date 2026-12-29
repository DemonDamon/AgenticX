#!/usr/bin/env python3
"""Unit tests for the team assistant registry, proposals, and batch apply.

Covers assistant registry validation and persistence, the read-only context,
deterministic role proposals, batch apply, and rollback.

Author: Damon Li
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pytest
import yaml

from agenticx.avatar.registry import AvatarRegistry
from agenticx.team import (
    Team,
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamValidationError,
)
from agenticx.team.assistant import (
    ROLE_CATALOGUE,
    AvatarNotFoundError,
    TeamApplyError,
    apply_team_roles,
    build_assistant_context,
    build_role_prompt,
    inject_assistant_context,
    propose_roles,
    scan_repo_signals,
    select_roles,
)

ROLE_KEY_ORDER = ["role_key", "role_name", "skills", "tools", "deliverables", "boundaries"]

VALID_ASSISTANT_PAYLOAD = {
    "model": " m1 ",
    "capability_registry": [
        {
            "role_key": " tech-lead ",
            "role_name": "技术负责人",
            "skills": ["方案设计"],
            "tools": ["bash_exec", "file_read"],
            "deliverables": ["技术方案"],
            "boundaries": ["不写代码"],
        },
        {"role_key": "tester", "role_name": "测试"},
    ],
    "entry_bindings": [
        {"entry": "desktop", "target": "team-1"},
        {"entry": "feishu", "target": "chat-1"},
    ],
}

NORMALIZED_ASSISTANT = {
    "model": "m1",
    "capability_registry": [
        {
            "role_key": "tech-lead",
            "role_name": "技术负责人",
            "skills": ["方案设计"],
            "tools": ["bash_exec", "file_read"],
            "deliverables": ["技术方案"],
            "boundaries": ["不写代码"],
        },
        {
            "role_key": "tester",
            "role_name": "测试",
            "skills": [],
            "tools": [],
            "deliverables": [],
            "boundaries": [],
        },
    ],
    "entry_bindings": [
        {"entry": "desktop", "target": "team-1"},
        {"entry": "feishu", "target": "chat-1"},
    ],
}

INVALID_ASSISTANT_PAYLOADS = [
    ({}, "model must be a non-empty string"),
    ({"model": "   "}, "model must be a non-empty string"),
    ({"model": 1}, "model must be a non-empty string"),
    ({"model": "m", "bogus": 1}, "unknown field: bogus"),
    ({"model": "m", "capability_registry": "x"}, "capability_registry must be a list"),
    ({"model": "m", "capability_registry": [1]}, "capability_registry[0] must be a mapping"),
    (
        {"model": "m", "capability_registry": [{"role_name": "x"}]},
        "capability_registry[0].role_key must be a non-empty string",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x"}]},
        "capability_registry[0].role_name must be a non-empty string",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x", "role_name": "y", "skills": "a"}]},
        "capability_registry[0].skills must be a list of strings",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x", "role_name": "y", "tools": [1]}]},
        "capability_registry[0].tools must be a list of strings",
    ),
    (
        {"model": "m", "capability_registry": [{"role_key": "x", "role_name": "y", "bogus": 1}]},
        "capability_registry[0] unknown field: bogus",
    ),
    (
        {
            "model": "m",
            "capability_registry": [
                {"role_key": "x", "role_name": "a"},
                {"role_key": "x", "role_name": "b"},
            ],
        },
        "duplicate role_key: x",
    ),
    ({"model": "m", "entry_bindings": {}}, "entry_bindings must be a list"),
    (
        {"model": "m", "entry_bindings": [{"entry": "desktop"}]},
        "entry_bindings[0] must have exactly entry and target",
    ),
    (
        {"model": "m", "entry_bindings": [{"entry": "Desktop", "target": "t"}]},
        "entry_bindings[0].entry must match ^[a-z][a-z0-9_]*$",
    ),
    (
        {"model": "m", "entry_bindings": [{"entry": "desktop", "target": ""}]},
        "entry_bindings[0].target must be a non-empty string",
    ),
    (
        {
            "model": "m",
            "entry_bindings": [
                {"entry": "desktop", "target": "team-1"},
                {"entry": "desktop", "target": "team-1"},
            ],
        },
        "duplicate entry binding: desktop:team-1",
    ),
]


def _touch(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("", encoding="utf-8")


def _build_repo_a(tmp_path: Path) -> Path:
    repo_a = tmp_path / "repo_a"
    for name in ("pyproject.toml", "README.md", "openapi.yaml", "user.proto"):
        _touch(repo_a / name)
    for name in ("tests", "docs", "migrations"):
        (repo_a / name).mkdir(parents=True)
    for name in ("package.json", "vite.config.ts"):
        _touch(repo_a / "desktop" / name)
    _touch(repo_a / "server" / "package.json")
    _touch(repo_a / "node_modules" / "pkg" / "package.json")
    return repo_a


def _role(role_key: str, role_name: str) -> dict:
    return {
        "role_key": role_key,
        "role_name": role_name,
        "skills": [],
        "tools": [],
        "deliverables": [],
        "boundaries": [],
    }


def _flaky_create_member(original, calls: dict):
    def flaky(self, *args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("disk full")
        return original(self, *args, **kwargs)

    return flaky


def test_assistant_field_defaults_and_reads_old_team_yaml(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(name="旧队", actor="alice")
    assert team.assistant == {"name": "团队助理"}

    team_yaml = root / team.id / "team.yaml"
    raw = yaml.safe_load(team_yaml.read_text(encoding="utf-8"))
    assert raw["assistant"] == {"name": "团队助理"}
    del raw["assistant"]
    team_yaml.write_text(yaml.safe_dump(raw, sort_keys=False, allow_unicode=True), encoding="utf-8")

    reloaded = TeamRegistry(root=root).get_team(team.id)
    assert reloaded is not None
    assert reloaded.assistant == {}

    updated = TeamRegistry(root=root).update_team(team.id, {"norms": "新规范"}, actor="alice")
    assert updated.assistant == {}
    rewritten = yaml.safe_load(team_yaml.read_text(encoding="utf-8"))
    assert rewritten["assistant"] == {}

    legacy = Team.from_dict({"id": "t1", "scope": "local", "name": "旧队", "bogus": 1})
    assert legacy.assistant == {}
    assert not hasattr(legacy, "bogus")

    # 手改出的非映射 assistant 值按空注册表读取，不抛错。
    rewritten["assistant"] = ["not", "a", "mapping"]
    team_yaml.write_text(yaml.safe_dump(rewritten, sort_keys=False, allow_unicode=True), encoding="utf-8")
    assert TeamRegistry(root=root).get_assistant(team.id) == {}


def test_update_assistant_validates_and_persists(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = TeamRegistry(root=root)
    team = registry.create_team(name="注册表队", actor="alice")
    before = registry.get_team(team.id).updated_at

    registry.update_assistant(team.id, VALID_ASSISTANT_PAYLOAD, actor="alice")

    assistant = registry.get_assistant(team.id)
    assert assistant == NORMALIZED_ASSISTANT
    assert list(assistant.keys()) == ["model", "capability_registry", "entry_bindings"]
    for role in assistant["capability_registry"]:
        assert list(role.keys()) == ROLE_KEY_ORDER
    assert TeamRegistry(root=root).get_assistant(team.id) == NORMALIZED_ASSISTANT
    raw = yaml.safe_load((root / team.id / "team.yaml").read_text(encoding="utf-8"))
    assert raw["assistant"] == NORMALIZED_ASSISTANT
    assert registry.get_team(team.id).updated_at >= before

    for payload, message in INVALID_ASSISTANT_PAYLOADS:
        with pytest.raises(TeamValidationError) as exc_info:
            registry.update_assistant(team.id, payload, actor="alice")
        assert str(exc_info.value) == message, payload
    assert registry.get_assistant(team.id) == NORMALIZED_ASSISTANT

    # 列表元素原样存储：不去空白、不去重。
    registry.update_assistant(
        team.id,
        {"model": "m2", "capability_registry": [{"role_key": "x", "role_name": "y", "skills": [" a ", "a", ""]}]},
        actor="alice",
    )
    stored = registry.get_assistant(team.id)
    assert stored["capability_registry"][0]["skills"] == [" a ", "a", ""]

    with pytest.raises(TeamPermissionDeniedError) as exc_info:
        registry.update_assistant(team.id, {"model": "m"}, actor="bob")
    assert exc_info.value.code == "mentor_permission_denied"
    with pytest.raises(TeamNotFoundError):
        registry.update_assistant("missing", {"model": "m"})
    with pytest.raises(TeamNotFoundError):
        registry.get_assistant("missing")


def test_assistant_context_and_injection() -> None:
    assistant = {
        "model": "m1",
        "capability_registry": [
            {
                "role_key": "tech-lead",
                "role_name": "技术负责人",
                "skills": ["方案设计", "评审"],
                "tools": ["bash_exec"],
                "deliverables": [],
                "boundaries": ["不写代码"],
            },
            "不是字典",
        ],
        "entry_bindings": [{"entry": "desktop", "target": "team-1"}],
    }
    context = "\n".join(
        [
            "## 团队能力注册表（只读上下文，不要改写）",
            "- 助理模型：m1",
            "- 岗位：",
            "1. tech-lead（技术负责人）技能：方案设计、评审；工具：bash_exec；交付物：（无）；边界：不写代码",
            "- 入口：",
            "1. desktop → team-1",
        ]
    )

    assert build_assistant_context(assistant) == context
    assert build_assistant_context({}) == ""
    assert build_assistant_context(None) == ""
    assert build_assistant_context({"model": "", "capability_registry": [], "entry_bindings": []}) == ""
    assert (
        build_assistant_context({"model": "", "entry_bindings": [{"entry": "feishu", "target": "c1"}]})
        == "## 团队能力注册表（只读上下文，不要改写）\n- 助理模型：（未指定）\n- 入口：\n1. feishu → c1"
    )

    assert inject_assistant_context("  ", assistant) == context
    assert inject_assistant_context("你是团队助理。 ", {}) == "你是团队助理。 "
    assert inject_assistant_context("你是团队助理。 ", assistant) == "你是团队助理。\n\n" + context


def test_scan_repo_signals_detects_markers(tmp_path: Path) -> None:
    repo_a = _build_repo_a(tmp_path)

    repo_b = tmp_path / "repo_b"
    _touch(repo_b / "README.md")

    repo_c = tmp_path / "repo_c"
    _touch(repo_c / "vite.config.ts")
    _touch(repo_c / "src" / "app" / "package.json")

    all_off = {
        "frontend": False,
        "backend": False,
        "tests": False,
        "data": False,
        "api": False,
        "docs": False,
    }
    assert scan_repo_signals(repo_a) == {key: True for key in all_off}
    assert scan_repo_signals(repo_b) == all_off
    assert scan_repo_signals(repo_c) == all_off


def test_select_roles_follows_written_rules() -> None:
    none = {
        "frontend": False,
        "backend": False,
        "tests": False,
        "data": False,
        "api": False,
        "docs": False,
    }
    all_on = {key: True for key in none}

    assert select_roles("给移动端做一个记账页面", none) == ["tech-lead", "frontend-engineer"]
    assert select_roles("提升接口测试质量", none) == ["tech-lead", "backend-engineer", "test-engineer"]
    assert select_roles("写接口定义文档", none) == [
        "tech-lead",
        "backend-engineer",
        "api-designer",
        "tech-writer",
    ]
    assert select_roles("搭建数据看板", none) == ["tech-lead", "data-analyst"]
    assert select_roles("整理 PRD 与验收标准", none) == ["product-manager", "tech-lead", "test-engineer"]
    assert select_roles("build capability", none) == ["tech-lead"]
    assert select_roles("尽快上线", {"frontend": True, "tests": True, "backend": False, "data": False, "api": False, "docs": False}) == [
        "tech-lead",
        "frontend-engineer",
        "test-engineer",
    ]
    # D5：六个信号各对应一个岗位，product-manager 只能由目标文本的关键词触发。
    assert select_roles("", all_on) == [
        "tech-lead",
        "frontend-engineer",
        "backend-engineer",
        "api-designer",
        "test-engineer",
        "data-analyst",
        "tech-writer",
    ]
    assert select_roles("产品", all_on) == [
        "product-manager",
        "tech-lead",
        "frontend-engineer",
        "backend-engineer",
        "api-designer",
        "test-engineer",
        "data-analyst",
        "tech-writer",
    ]

    result = propose_roles("写接口定义文档")
    assert [r["role_key"] for r in result] == [
        "tech-lead",
        "backend-engineer",
        "api-designer",
        "tech-writer",
    ]
    assert result[1] == {"role_key": "backend-engineer", **ROLE_CATALOGUE["backend-engineer"]}
    pristine = propose_roles("写接口定义文档")
    assert pristine == result
    result[1]["skills"].append("污染")
    assert "污染" not in ROLE_CATALOGUE["backend-engineer"]["skills"]
    assert propose_roles("写接口定义文档") == pristine


def test_propose_roles_accepts_a_local_directory_and_rejects_nul(tmp_path: Path) -> None:
    (tmp_path / "README.md").write_text("notes", encoding="utf-8")
    roles = propose_roles("整理说明", str(tmp_path))
    assert "tech-lead" in [item["role_key"] for item in roles]
    with pytest.raises(TeamValidationError):
        propose_roles("整理说明", "repo\x00path")


def test_apply_team_roles_creates_avatars_and_members(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    team = registry.create_team(name="交付队", norms="每次改动先说明影响范围", actor="alice")
    existing = avatars.create_avatar("已有专家", role="架构", system_prompt="旧指令")
    existing_yaml = tmp_path / "avatars" / existing.id / "avatar.yaml"
    existing_bytes = existing_yaml.read_bytes()
    team_yaml = tmp_path / "teams" / team.id / "team.yaml"
    team_bytes = team_yaml.read_bytes()
    roles = [
        {
            "role_key": "tech-lead",
            "role_name": "技术负责人",
            "skills": ["技术方案设计", "任务拆解"],
            "tools": ["file_read", "bash_exec"],
            "deliverables": ["技术方案"],
            "boundaries": ["不跳过测试"],
        },
        {
            "role_key": "frontend-engineer",
            "role_name": "前端工程师",
            "skills": ["组件"],
            "tools": [],
            "deliverables": ["前端实现"],
            "boundaries": [],
            "avatar_id": existing.id,
        },
    ]

    members = apply_team_roles(
        registry, team.id, {"roles": roles}, actor="alice", avatar_registry=avatars
    )

    assert len(members) == 2
    assert [m.role_key for m in members] == ["tech-lead", "frontend-engineer"]
    for member in members:
        assert member.member_kind == "agent"
        assert member.mentor_user_id == "alice"
        assert member.card_version == 1
        assert len(member.card_history) == 1
    expected_prompt = "\n".join(
        [
            "你是「交付队」团队中的技术负责人（岗位标识 tech-lead）。",
            "技能：技术方案设计、任务拆解",
            "可用工具：file_read、bash_exec",
            "默认交付物：技术方案",
            "职责边界：不跳过测试",
            "团队规范：每次改动先说明影响范围",
            "协作规则：先确认目标、输入、约束与验收标准；只对本岗位职责范围内的结论负责；输出区分事实、假设、风险与待确认项。",
        ]
    )
    assert members[0].card == {
        "prompt": expected_prompt,
        "tools": ["file_read", "bash_exec"],
        "skills": ["技术方案设计", "任务拆解"],
        "brains": [],
    }
    assert members[1].avatar_id == existing.id

    new_cfg = avatars.get_avatar(members[0].avatar_id)
    assert new_cfg is not None
    assert new_cfg.name == "交付队 · 技术负责人"
    assert new_cfg.role == "技术负责人"
    assert new_cfg.system_prompt == members[0].card["prompt"]
    assert new_cfg.tools_enabled == {"file_read": True, "bash_exec": True}
    assert new_cfg.skills_enabled is None
    assert new_cfg.resident_skills == ["技术方案设计", "任务拆解"]
    assert new_cfg.brains_enabled is None
    assert new_cfg.created_by == f"team_apply:{team.id}"
    assert new_cfg.description == "技术方案"

    assert {p.name for p in (tmp_path / "avatars").iterdir()} == {existing.id, members[0].avatar_id}
    assert existing_yaml.read_bytes() == existing_bytes
    assert team_yaml.read_bytes() == team_bytes
    assert [m.member_id for m in registry.list_members(team.id)] == [m.member_id for m in members]

    assert build_role_prompt(roles[1], "交付队", "") == "\n".join(
        [
            "你是「交付队」团队中的前端工程师（岗位标识 frontend-engineer）。",
            "技能：组件",
            "可用工具：（无）",
            "默认交付物：前端实现",
            "职责边界：（无）",
            "协作规则：先确认目标、输入、约束与验收标准；只对本岗位职责范围内的结论负责；输出区分事实、假设、风险与待确认项。",
        ]
    )


def test_apply_team_roles_preflight_errors_create_nothing(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    team = registry.create_team(name="交付队", norms="每次改动先说明影响范围", actor="alice")
    existing = avatars.create_avatar("已有专家", role="架构", system_prompt="旧指令")
    members_yaml = tmp_path / "teams" / team.id / "members.yaml"
    members_bytes = members_yaml.read_bytes()
    role = _role("tech-lead", "技术负责人")

    with pytest.raises(TeamNotFoundError):
        apply_team_roles(registry, "missing", {"roles": [role]}, actor="alice", avatar_registry=avatars)
    with pytest.raises(TeamPermissionDeniedError) as exc_info:
        apply_team_roles(registry, team.id, {"roles": [role]}, actor="bob", avatar_registry=avatars)
    assert exc_info.value.code == "mentor_permission_denied"
    with pytest.raises(TeamValidationError) as exc_info:
        apply_team_roles(registry, team.id, {"bogus": 1}, actor="alice", avatar_registry=avatars)
    assert str(exc_info.value) == "unknown field: bogus"
    with pytest.raises(TeamValidationError) as exc_info:
        apply_team_roles(registry, team.id, {"roles": []}, actor="alice", avatar_registry=avatars)
    assert str(exc_info.value) == "roles must be a non-empty list"
    for avatar_id in ("missing", "../escape"):
        with pytest.raises(AvatarNotFoundError) as exc_info:
            apply_team_roles(
                registry,
                team.id,
                {"roles": [dict(role, avatar_id=avatar_id)]},
                actor="alice",
                avatar_registry=avatars,
            )
        assert exc_info.value.code == "avatar_not_found"

    assert members_yaml.read_bytes() == members_bytes
    assert [p.name for p in (tmp_path / "avatars").iterdir()] == [existing.id]


def test_apply_team_roles_rolls_back_on_midway_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    team = registry.create_team(name="交付队", norms="每次改动先说明影响范围", actor="alice")
    existing = avatars.create_avatar("已有专家", role="架构", system_prompt="旧指令")
    members_yaml = tmp_path / "teams" / team.id / "members.yaml"
    team_yaml = tmp_path / "teams" / team.id / "team.yaml"
    existing_yaml = tmp_path / "avatars" / existing.id / "avatar.yaml"
    before = (
        members_yaml.read_bytes(),
        team_yaml.read_bytes(),
        existing_yaml.read_bytes(),
    )
    roles = [
        dict(_role("tech-lead", "技术负责人"), avatar_id=existing.id),
        _role("backend-engineer", "后端工程师"),
        _role("test-engineer", "测试工程师"),
    ]

    original = TeamRegistry.create_member
    calls = {"n": 0}
    flaky = _flaky_create_member(original, calls)
    with monkeypatch.context() as mp:
        mp.setattr(TeamRegistry, "create_member", flaky)
        with pytest.raises(TeamApplyError) as exc_info:
            apply_team_roles(registry, team.id, {"roles": roles}, actor="alice", avatar_registry=avatars)

    assert exc_info.value.code == "team_apply_failed"
    assert isinstance(exc_info.value.__cause__, OSError)
    assert calls["n"] == 2
    assert (
        members_yaml.read_bytes(),
        team_yaml.read_bytes(),
        existing_yaml.read_bytes(),
    ) == before
    assert registry.list_members(team.id) == []
    assert sorted(p.name for p in (tmp_path / "avatars").iterdir()) == [existing.id]

    members = apply_team_roles(registry, team.id, {"roles": roles}, actor="alice", avatar_registry=avatars)
    assert len(members) == 3
    assert len(registry.list_members(team.id)) == 3
    assert len(list((tmp_path / "avatars").iterdir())) == 3


def test_apply_team_roles_removes_avatar_left_by_failed_create(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    team = registry.create_team(name="交付队", actor="alice")
    roles = [_role("tech-lead", "技术负责人")]
    original = AvatarRegistry.create_avatar

    def create_then_fail(self: AvatarRegistry, *args: Any, **kwargs: Any) -> Any:
        # Simulate a failure after the config file was written.
        original(self, *args, **kwargs)
        raise OSError("workspace mkdir failed")

    with monkeypatch.context() as mp:
        mp.setattr(AvatarRegistry, "create_avatar", create_then_fail)
        with pytest.raises(TeamApplyError) as exc_info:
            apply_team_roles(
                registry, team.id, {"roles": roles}, actor="alice", avatar_registry=avatars
            )

    assert exc_info.value.code == "team_apply_failed"
    assert registry.list_members(team.id) == []
    assert list((tmp_path / "avatars").iterdir()) == []


def test_apply_team_roles_rejects_non_string_avatar_id(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    team = registry.create_team(name="交付队", actor="alice")

    with pytest.raises(TeamValidationError) as exc_info:
        apply_team_roles(
            registry,
            team.id,
            {"roles": [dict(_role("tech-lead", "技术负责人"), avatar_id=None)]},
            actor="alice",
            avatar_registry=avatars,
        )

    assert str(exc_info.value) == "roles[0].avatar_id must be a string"
    assert registry.list_members(team.id) == []


def test_apply_team_roles_rollback_failure_is_logged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    team = registry.create_team(name="交付队", norms="每次改动先说明影响范围", actor="alice")
    roles = [_role("tech-lead", "技术负责人"), _role("backend-engineer", "后端工程师")]

    original = TeamRegistry.create_member
    calls = {"n": 0}
    flaky = _flaky_create_member(original, calls)
    with monkeypatch.context() as mp:
        mp.setattr(TeamRegistry, "create_member", flaky)
        mp.setattr(AvatarRegistry, "delete_avatar", lambda self, avatar_id: False)
        with caplog.at_level(logging.ERROR, logger="agenticx.team.assistant"):
            with pytest.raises(TeamApplyError) as exc_info:
                apply_team_roles(registry, team.id, {"roles": roles}, actor="alice", avatar_registry=avatars)

    assert exc_info.value.code == "team_apply_failed"
    assert registry.list_members(team.id) == []
    kept_avatar_ids = sorted(p.name for p in (tmp_path / "avatars").iterdir())
    assert len(kept_avatar_ids) == 2
    assert "team_apply rollback_failed kind=avatar team_id=" + team.id in caplog.text
    for avatar_id in kept_avatar_ids:
        assert avatar_id in caplog.text
