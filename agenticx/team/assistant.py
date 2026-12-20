#!/usr/bin/env python3
"""Team assistant registry helpers: role proposal, batch apply with rollback.

Author: Damon Li
"""

from __future__ import annotations

import copy
import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from agenticx.team.avatar_sync import build_avatar_patch
from agenticx.team.registry import (
    DEFAULT_ACTOR,
    TeamMember,
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamRegistryError,
    TeamValidationError,
    _clean_capability_role,
    _normalize_actor,
)

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_logger = logging.getLogger(__name__)


class RepoPathNotFoundError(TeamRegistryError):
    code = "repo_path_not_found"


class AvatarNotFoundError(TeamRegistryError):
    code = "avatar_not_found"


class TeamApplyError(TeamRegistryError):
    code = "team_apply_failed"


SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", "target", "vendor", ".tox", ".mypy_cache", ".pytest_cache", ".idea", ".vscode"}
FRONTEND_FILES = {"vite.config.ts", "vite.config.js", "vite.config.mjs", "next.config.js", "next.config.mjs",
                  "next.config.ts", "svelte.config.js", "svelte.config.ts", "nuxt.config.ts", "nuxt.config.js",
                  "angular.json", "vue.config.js", "astro.config.mjs", "astro.config.ts", "remix.config.js", "expo.json"}
FRONTEND_DIRS = {"frontend", "front-end", "web", "client", "desktop", "ui", "mobile", "electron"}
BACKEND_FILES = {"pyproject.toml", "requirements.txt", "setup.py", "pipfile", "go.mod", "pom.xml", "build.gradle",
                 "build.gradle.kts", "cargo.toml", "gemfile", "composer.json", "mix.exs"}
BACKEND_DIRS = {"backend", "back-end", "server", "api", "service", "services"}
TEST_DIRS = {"test", "tests", "__tests__", "spec", "e2e"}
TEST_FILES = {"pytest.ini", "tox.ini", "jest.config.js", "jest.config.ts", "vitest.config.ts", "vitest.config.mjs",
              "playwright.config.ts", "playwright.config.js", "cypress.config.js", "cypress.config.ts"}
DATA_DIRS = {"data", "datasets", "dataset", "sql", "migrations", "migration", "db", "database", "etl", "notebooks", "warehouse"}
API_FILES = {"openapi.json", "openapi.yaml", "openapi.yml", "swagger.json", "swagger.yaml", "swagger.yml",
             "asyncapi.yaml", "asyncapi.yml", "schema.graphql"}
API_DIRS = {"proto", "protos", "graphql", "gql"}
DOCS_DIRS = {"docs", "doc", "documentation", "adr", "design-docs", "specs"}
DOCS_FILES = {"changelog.md", "contributing.md"}

GOAL_KEYWORDS: Dict[str, List[str]] = {
    "product-manager": ["产品", "需求", "prd", "用户故事", "原型"],
    "frontend-engineer": ["前端", "页面", "界面", "ui", "交互", "组件", "小程序", "桌面端"],
    "backend-engineer": ["后端", "服务端", "接口", "api", "数据库", "微服务", "sdk", "插件"],
    "api-designer": ["接口定义", "openapi", "swagger", "契约", "协议", "graphql", "proto"],
    "test-engineer": ["测试", "质量", "用例", "回归", "缺陷", "bug", "验收"],
    "data-analyst": ["数据", "指标", "报表", "统计", "数仓", "etl", "看板", "dashboard"],
    "tech-writer": ["文档", "手册", "教程", "知识库", "faq", "wiki"],
}

SIGNAL_TO_ROLE: Dict[str, str] = {
    "frontend": "frontend-engineer",
    "backend": "backend-engineer",
    "tests": "test-engineer",
    "data": "data-analyst",
    "api": "api-designer",
    "docs": "tech-writer",
}

ROLE_CATALOGUE: Dict[str, Dict[str, Any]] = {
    "product-manager": {"role_name": "产品经理",
        "skills": ["需求澄清", "PRD 撰写", "优先级排序", "验收标准定义"],
        "tools": ["file_read", "file_write", "web_search", "web_fetch", "request_clarification"],
        "deliverables": ["需求澄清清单", "结构化 PRD", "优先级与验收标准"],
        "boundaries": ["不编写代码", "不替技术负责人做技术选型"]},
    "tech-lead": {"role_name": "技术负责人",
        "skills": ["技术方案设计", "任务拆解", "依赖与风险评估", "代码评审"],
        "tools": ["file_read", "file_write", "file_edit", "code_outline", "list_files", "bash_exec", "todo_write"],
        "deliverables": ["技术方案与关键决策", "任务拆解与依赖清单", "评审意见"],
        "boundaries": ["不跳过测试直接宣布完成", "不对职责范围外的产品需求做最终决定"]},
    "frontend-engineer": {"role_name": "前端工程师",
        "skills": ["组件与状态管理", "接口对接", "可访问性与响应式布局", "前端测试"],
        "tools": ["file_read", "file_write", "file_edit", "code_outline", "bash_exec", "list_files"],
        "deliverables": ["可运行的前端实现", "交互与异常状态说明", "自测记录"],
        "boundaries": ["不修改服务端业务逻辑", "不擅自变更接口契约"]},
    "backend-engineer": {"role_name": "后端工程师",
        "skills": ["业务逻辑实现", "数据一致性与事务", "接口实现", "可观测性"],
        "tools": ["file_read", "file_write", "file_edit", "code_outline", "bash_exec", "list_files"],
        "deliverables": ["后端实现与迁移说明", "接口测试与异常用例", "运行诊断说明"],
        "boundaries": ["不修改前端界面代码", "不绕过权限与校验规则"]},
    "api-designer": {"role_name": "接口设计师",
        "skills": ["接口契约设计", "错误码与版本兼容", "协议文档"],
        "tools": ["file_read", "file_write", "web_search", "web_fetch"],
        "deliverables": ["接口契约与字段说明", "错误码表", "兼容与废弃策略"],
        "boundaries": ["不实现服务端或客户端代码"]},
    "test-engineer": {"role_name": "测试工程师",
        "skills": ["测试用例设计", "自动化测试", "缺陷定位", "回归验证"],
        "tools": ["file_read", "file_write", "file_edit", "bash_exec", "list_files", "todo_write"],
        "deliverables": ["测试用例与测试矩阵", "缺陷清单", "回归与验收结论"],
        "boundaries": ["不为通过测试而放宽断言", "不修改业务需求的验收标准"]},
    "data-analyst": {"role_name": "数据分析师",
        "skills": ["指标口径定义", "SQL 与数据清洗", "图表与看板", "结论校验"],
        "tools": ["file_read", "file_write", "bash_exec", "query_data_source", "list_data_sources", "web_search"],
        "deliverables": ["指标字典", "分析结果与图表", "数据质量与缺口说明"],
        "boundaries": ["不改动生产数据", "不输出无法追溯到数据来源的结论"]},
    "tech-writer": {"role_name": "文档工程师",
        "skills": ["技术文档写作", "SOP 与 FAQ 整理", "信息架构", "示例校验"],
        "tools": ["file_read", "file_write", "web_search", "web_fetch", "document_read_pages"],
        "deliverables": ["使用手册或 SOP", "FAQ 与示例", "文档修订记录"],
        "boundaries": ["不修改代码实现", "不发布未经实现验证的操作步骤"]},
}

_CONTEXT_TITLE = "## 团队能力注册表（只读上下文，不要改写）"
_EMPTY_LIST_TEXT = "（无）"
_COOPERATION_RULES = "协作规则：先确认目标、输入、约束与验收标准；只对本岗位职责范围内的结论负责；输出区分事实、假设、风险与待确认项。"


def _list_children(directory: Path) -> List[Path]:
    try:
        return sorted(directory.iterdir())
    except OSError:
        return []


def _detect(names: set[str], subdir_name: Optional[str]) -> Dict[str, bool]:
    # 对一个目录的条目名称集合做判定；subdir_name 为 None 表示仓库根目录。
    has_package_json = "package.json" in names
    return {
        "frontend": (has_package_json and bool(names & FRONTEND_FILES))
        or (subdir_name in FRONTEND_DIRS and has_package_json),
        "backend": bool(names & BACKEND_FILES)
        or any(name.endswith(".csproj") for name in names)
        or (subdir_name in BACKEND_DIRS and has_package_json),
        "tests": bool(names & (TEST_DIRS | TEST_FILES)),
        "data": bool(names & DATA_DIRS),
        "api": bool(names & (API_FILES | API_DIRS))
        or any(name.endswith(".proto") for name in names),
        "docs": bool(names & (DOCS_DIRS | DOCS_FILES)),
    }


def scan_repo_signals(repo_root: Path) -> Dict[str, bool]:
    root_children = _list_children(repo_root)
    signals = _detect({child.name.lower() for child in root_children}, None)
    for child in root_children:
        name = child.name.lower()
        if name in SKIP_DIRS or child.is_symlink() or not child.is_dir():
            continue
        for key, value in _detect(
            {grandchild.name.lower() for grandchild in _list_children(child)}, name
        ).items():
            if key != "docs":
                signals[key] = signals[key] or value
    return {key: signals[key] for key in SIGNAL_TO_ROLE}


def _match_keyword(keyword: str, goal_lower: str) -> bool:
    if keyword.isascii():
        pattern = rf"(?<![a-z0-9]){re.escape(keyword)}(?![a-z0-9])"
        return re.search(pattern, goal_lower) is not None
    return keyword in goal_lower


def select_roles(goal: str, signals: Dict[str, bool]) -> List[str]:
    goal_lower = goal.strip().lower()
    triggered = {"tech-lead"}
    triggered.update(
        role_key for signal, role_key in SIGNAL_TO_ROLE.items() if signals.get(signal)
    )
    triggered.update(
        role_key
        for role_key, keywords in GOAL_KEYWORDS.items()
        if any(_match_keyword(keyword, goal_lower) for keyword in keywords)
    )
    return [key for key in ROLE_CATALOGUE if key in triggered]


def _checked_local_dir(repo_path: str) -> Path:
    """Normalize a user-selected local directory before reading it.

    Callers may point at any directory they already have. ``abspath`` then
    ``startswith`` is the check static analysis accepts; ``Path(user_path)``
    is not. The prefix is that path's own drive root, so a normal local
    directory still passes.
    """
    raw = str(repo_path or "").strip()
    if not raw or "\x00" in raw:
        raise TeamValidationError("repo_path must be a non-empty string")
    joined = os.path.abspath(os.path.expanduser(raw))
    drive, _tail = os.path.splitdrive(joined)
    prefix = drive + os.sep
    if not joined.startswith(prefix):
        raise TeamValidationError("repo_path must be a local directory")
    return Path(joined)


def propose_roles(goal: str, repo_path: Optional[str] = None) -> List[Dict[str, Any]]:
    if repo_path:
        signals = scan_repo_signals(_checked_local_dir(repo_path))
    else:
        signals = {key: False for key in SIGNAL_TO_ROLE}
    return [
        {"role_key": key, **copy.deepcopy(ROLE_CATALOGUE[key])}
        for key in select_roles(goal, signals)
    ]


def propose_team_roles(
    registry: TeamRegistry,
    team_id: str,
    payload: Dict[str, Any],
    *,
    unknown_fields: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    if registry.get_team(team_id) is None:
        raise TeamNotFoundError("team not found")
    if unknown_fields is None:
        unknown_fields = sorted(
            (key for key in payload if key not in {"repo_path", "goal", "actor"}), key=str
        )
    if unknown_fields:
        raise TeamValidationError(f"unknown field: {unknown_fields[0]}")
    goal = payload.get("goal")
    if not isinstance(goal, str) or not goal.strip():
        raise TeamValidationError("goal must be a non-empty string")
    repo_path = payload.get("repo_path")
    if repo_path is not None:
        if not isinstance(repo_path, str) or not repo_path:
            raise TeamValidationError("repo_path must be a non-empty string")
        try:
            is_dir = _checked_local_dir(repo_path).is_dir()
        except (OSError, RuntimeError) as exc:
            # ``expanduser`` raises RuntimeError for an unknown ``~user``.
            raise RepoPathNotFoundError("repo_path_not_found") from exc
        if not is_dir:
            raise RepoPathNotFoundError("repo_path_not_found")
    return propose_roles(goal, repo_path)


def _join_list(value: Any) -> str:
    if not isinstance(value, list):
        return _EMPTY_LIST_TEXT
    items = [item.strip() for item in value if isinstance(item, str) and item.strip()]
    return "、".join(items) if items else _EMPTY_LIST_TEXT


def build_assistant_context(assistant: Any) -> str:
    data = assistant if isinstance(assistant, dict) else {}
    model = data.get("model")
    model_text = model.strip() if isinstance(model, str) else ""
    raw_roles = data.get("capability_registry")
    raw_entries = data.get("entry_bindings")
    roles = [item for item in raw_roles if isinstance(item, dict)] if isinstance(raw_roles, list) else []
    entries = [item for item in raw_entries if isinstance(item, dict)] if isinstance(raw_entries, list) else []
    if not model_text and not roles and not entries:
        return ""

    lines = [_CONTEXT_TITLE, f"- 助理模型：{model_text or '（未指定）'}"]
    if roles:
        lines.append("- 岗位：")
        for index, role in enumerate(roles, start=1):
            lines.append(
                f"{index}. {role.get('role_key')}（{role.get('role_name')}）"
                f"技能：{_join_list(role.get('skills'))}；"
                f"工具：{_join_list(role.get('tools'))}；"
                f"交付物：{_join_list(role.get('deliverables'))}；"
                f"边界：{_join_list(role.get('boundaries'))}"
            )
    if entries:
        lines.append("- 入口：")
        for index, entry in enumerate(entries, start=1):
            lines.append(f"{index}. {entry.get('entry')} → {entry.get('target')}")
    return "\n".join(lines)


def inject_assistant_context(system_prompt: str, assistant: Any) -> str:
    context = build_assistant_context(assistant)
    if not context:
        return system_prompt
    base = system_prompt.rstrip()
    return f"{base}\n\n{context}" if base else context


def build_role_prompt(role: Dict[str, Any], team_name: str, norms: str = "") -> str:
    lines = [
        f"你是「{team_name}」团队中的{role['role_name']}（岗位标识 {role['role_key']}）。",
        f"技能：{_join_list(role.get('skills'))}",
        f"可用工具：{_join_list(role.get('tools'))}",
        f"默认交付物：{_join_list(role.get('deliverables'))}",
        f"职责边界：{_join_list(role.get('boundaries'))}",
    ]
    if norms.strip():
        lines.append(f"团队规范：{norms}")
    lines.append(_COOPERATION_RULES)
    return "\n".join(lines)


def _ensure_avatar_registry(avatar_registry: Any) -> Any:
    if avatar_registry is not None:
        return avatar_registry
    from agenticx.avatar.registry import AvatarRegistry

    return AvatarRegistry()


def _rollback_apply(
    registry: TeamRegistry,
    team_id: str,
    member_ids: List[str],
    avatar_ids: List[str],
    actor: str,
    avatar_registry: Any,
) -> List[str]:
    failures: List[str] = []
    for member_id in reversed(member_ids):
        try:
            registry.delete_member(team_id, member_id, actor=actor)
        except Exception:
            failures.append(f"member:{member_id}")
            _logger.exception(
                "team_apply rollback_failed kind=%s team_id=%s id=%s",
                "member",
                team_id,
                member_id,
            )
    for avatar_id in reversed(avatar_ids):
        try:
            deleted = avatar_registry.delete_avatar(avatar_id)
        except Exception:
            deleted = False
        if deleted is not True:
            failures.append(f"avatar:{avatar_id}")
            _logger.error(
                "team_apply rollback_failed kind=%s team_id=%s id=%s",
                "avatar",
                team_id,
                avatar_id,
            )
    return failures


def _avatar_dir_names(avatars: Any) -> set[str]:
    try:
        return {p.name for p in Path(avatars.root).iterdir() if p.is_dir()}
    except (AttributeError, OSError):
        return set()


def apply_team_roles(
    registry: TeamRegistry,
    team_id: str,
    payload: Dict[str, Any],
    *,
    actor: str = DEFAULT_ACTOR,
    avatar_registry: Any = None,
) -> List[TeamMember]:
    team = registry.get_team(team_id)
    if team is None:
        raise TeamNotFoundError("team not found")
    actor = _normalize_actor(actor)
    if actor != team.created_by:
        raise TeamPermissionDeniedError("mentor_permission_denied")
    unknown = set(payload) - {"roles", "actor"}
    if unknown:
        raise TeamValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")
    raw_roles = payload.get("roles")
    if not isinstance(raw_roles, list) or not raw_roles:
        raise TeamValidationError("roles must be a non-empty list")
    roles: List[Dict[str, Any]] = []
    seen_role_keys: set[str] = set()
    for index, item in enumerate(raw_roles):
        role = _clean_capability_role(item, f"roles[{index}]", allow_avatar_id=True)
        if role["role_key"] in seen_role_keys:
            raise TeamValidationError(f"duplicate role_key: {role['role_key']}")
        seen_role_keys.add(role["role_key"])
        roles.append(role)

    avatars = _ensure_avatar_registry(avatar_registry)
    for role in roles:
        avatar_id = role["avatar_id"]
        if avatar_id and (
            not _SAFE_ID_RE.fullmatch(avatar_id) or avatars.get_avatar(avatar_id) is None
        ):
            raise AvatarNotFoundError("avatar_not_found")

    member_ids: List[str] = []
    created_avatar_ids: List[str] = []
    members: List[TeamMember] = []
    try:
        for role in roles:
            card = {
                "prompt": build_role_prompt(role, team.name, team.norms),
                "tools": list(role["tools"]),
                "skills": list(role["skills"]),
                "brains": [],
            }
            avatar_id = role["avatar_id"]
            if not avatar_id:
                patch = build_avatar_patch(card)
                deliverables = role["deliverables"]
                # ``create_avatar`` picks the id itself and may fail after the
                # config file is written; diffing the directory finds that id.
                before_avatar_ids = _avatar_dir_names(avatars)
                try:
                    config = avatars.create_avatar(
                        name=f"{team.name} · {role['role_name']}",
                        role=role["role_name"],
                        description="、".join(deliverables)
                        if deliverables
                        else f"团队「{team.name}」成员",
                        system_prompt=patch["system_prompt"],
                        tools_enabled=patch["tools_enabled"],
                        skills_enabled=patch["skills_enabled"],
                        resident_skills=patch["resident_skills"],
                        brains_enabled=patch["brains_enabled"],
                        created_by=f"team_apply:{team_id}",
                    )
                except Exception:
                    created_avatar_ids.extend(
                        sorted(_avatar_dir_names(avatars) - before_avatar_ids)
                    )
                    raise
                avatar_id = config.id
                created_avatar_ids.append(avatar_id)
            member = registry.create_member(
                team_id,
                member_kind="agent",
                avatar_id=avatar_id,
                role_key=role["role_key"],
                role_name=role["role_name"],
                card=card,
                actor=actor,
            )
            members.append(member)
            member_ids.append(member.member_id)
    except Exception as exc:
        _rollback_apply(
            registry, team_id, member_ids, created_avatar_ids, actor, avatars
        )
        raise TeamApplyError("team_apply_failed") from exc
    return members
