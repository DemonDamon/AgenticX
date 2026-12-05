#!/usr/bin/env python3
"""Import a third-party plugin package (skills + commands) as one unit.

Recognizes Cursor, Claude, Codex, and root plugin.json manifests. Hook scripts
are never executed; a session-start hook only marks a resident-skill candidate.

Author: Damon Li
"""

from __future__ import annotations

import io
import json
import os
import re
import shutil
import tarfile
import tempfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from agenticx.skills.import_repo import _download_tarball, _strip_tarball_root

_NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_SOURCE_RE = re.compile(
    r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(@[A-Za-z0-9_./-]+)?$"
)
_GITHUB_URL_RE = re.compile(
    r"^(?:https?://)?(?:www\.)?github\.com/"
    r"([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?"
    r"(?:/(?:tree|blob)/([A-Za-z0-9_./-]+))?/?$",
    re.IGNORECASE,
)
_MANIFEST_CANDIDATES = (
    (".cursor-plugin/plugin.json", "cursor"),
    (".claude-plugin/plugin.json", "claude"),
    (".codex-plugin/plugin.json", "codex"),
    ("plugin.json", "agent-plugins"),
)
_MAX_FILES = 8000
_MAX_TOTAL_BYTES = 80 * 1024 * 1024
_MAX_FILE_BYTES = 5 * 1024 * 1024
_SESSION_KEYS = frozenset({"sessionStart", "SessionStart", "session_start"})


class PluginParseError(ValueError):
    """Manifest or source string cannot be used."""


@dataclass
class PluginManifest:
    name: str
    display_name: str
    version: str
    description: str
    author: str
    license: str
    homepage: str
    format: str
    skills_dir: str
    commands_dir: str
    has_session_start_hook: bool
    has_mcp: bool = False


@dataclass
class PluginImportPlan:
    manifest: PluginManifest
    skills: list[str]
    commands: list[str]
    bootstrap_candidate: str | None
    warnings: list[str]


@dataclass
class PluginInstallResult:
    ok: bool
    name: str = ""
    display_name: str = ""
    skills_installed: list[str] = field(default_factory=list)
    commands_imported: list[str] = field(default_factory=list)
    commands_skipped: list[dict[str, str]] = field(default_factory=list)
    bootstrap_candidate: str | None = None
    warnings: list[str] = field(default_factory=list)
    error: str = ""
    error_code: str = ""
    scan_summary: dict[str, Any] | None = None


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def plugins_registry_path() -> Path:
    return Path.home() / ".agenticx" / "plugins.json"


def plugins_skills_root() -> Path:
    return Path.home() / ".agenticx" / "skills" / "plugins"


def _normalize_rel(raw: Any, default: str) -> str:
    text = str(raw or "").strip() or default
    text = text.removeprefix("./").strip("/")
    if not text:
        text = default
    if text.startswith("/") or ".." in Path(text).parts:
        raise PluginParseError(f"unsafe path in manifest: {raw}")
    return text


def _normalize_name(raw: str) -> str:
    text = str(raw or "").strip().lower().replace(" ", "-").replace("_", "-")
    while "--" in text:
        text = text.replace("--", "-")
    text = text.strip("-")
    if not text or _NAME_RE.fullmatch(text) is None:
        raise PluginParseError("invalid plugin name")
    return text


def _author_text(raw: Any) -> str:
    if isinstance(raw, dict):
        return str(raw.get("name") or "").strip()
    return str(raw or "").strip()


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _json_has_session_start(data: Any) -> bool:
    if isinstance(data, dict):
        for key, value in data.items():
            if str(key) in _SESSION_KEYS:
                return True
            if _json_has_session_start(value):
                return True
    elif isinstance(data, list):
        return any(_json_has_session_start(item) for item in data)
    return False


def _hook_files_have_session_start(root: Path, manifest: dict[str, Any]) -> bool:
    candidates: list[Path] = []
    hooks_field = manifest.get("hooks")
    if isinstance(hooks_field, str) and hooks_field.strip():
        rel = hooks_field.strip().removeprefix("./")
        if ".." not in Path(rel).parts:
            candidates.append(root / rel)
    candidates.extend(
        [
            root / "hooks" / "hooks.json",
            root / "hooks" / "hooks-cursor.json",
        ]
    )
    for path in candidates:
        if not path.is_file():
            continue
        data = _read_json(path)
        if data is not None and _json_has_session_start(data):
            return True
    return False


def detect_plugin_manifest(root: Path) -> PluginManifest | None:
    """Return the first recognized manifest under ``root``, or None."""
    base = Path(root)
    for rel, fmt in _MANIFEST_CANDIDATES:
        path = base / rel
        if not path.is_file():
            continue
        data = _read_json(path)
        if not isinstance(data, dict):
            continue
        name = _normalize_name(str(data.get("name") or ""))
        skills_dir = _normalize_rel(data.get("skills"), "skills")
        commands_dir = _normalize_rel(data.get("commands"), "commands")
        has_mcp = bool(data.get("mcp") or data.get("mcpServers") or (base / ".mcp.json").is_file())
        return PluginManifest(
            name=name,
            display_name=str(data.get("displayName") or data.get("display_name") or name).strip() or name,
            version=str(data.get("version") or "").strip(),
            description=str(data.get("description") or "").strip(),
            author=_author_text(data.get("author")),
            license=str(data.get("license") or "").strip(),
            homepage=str(data.get("homepage") or data.get("repository") or "").strip(),
            format=fmt,
            skills_dir=skills_dir,
            commands_dir=commands_dir,
            has_session_start_hook=_hook_files_have_session_start(base, data) or _json_has_session_start(data.get("hooks")),
            has_mcp=has_mcp,
        )
    return None


def plan_import(root: Path, manifest: PluginManifest) -> PluginImportPlan:
    base = Path(root)
    skills_root = base / manifest.skills_dir
    skills: list[str] = []
    if skills_root.is_dir():
        for child in sorted(skills_root.iterdir(), key=lambda p: p.name):
            if child.is_dir() and (child / "SKILL.md").is_file():
                skills.append(child.name)
    commands_root = base / manifest.commands_dir
    commands: list[str] = []
    if commands_root.is_dir():
        for child in sorted(commands_root.glob("*.md"), key=lambda p: p.name):
            if child.is_file():
                commands.append(child.stem)
    using = [name for name in skills if name.startswith("using-")]
    expected = f"using-{manifest.name}"
    bootstrap: str | None = None
    if manifest.has_session_start_hook and expected in skills:
        bootstrap = expected
    elif len(using) == 1:
        bootstrap = using[0]
    warnings: list[str] = []
    if manifest.has_mcp:
        warnings.append("插件包含 MCP 配置，本版本未安装")
    if manifest.has_session_start_hook:
        warnings.append("插件包含会话钩子，Near 不会执行脚本")
    return PluginImportPlan(
        manifest=manifest,
        skills=skills,
        commands=commands,
        bootstrap_candidate=bootstrap,
        warnings=warnings,
    )


def _load_registry() -> dict[str, Any]:
    path = plugins_registry_path()
    if not path.is_file():
        return {"version": 1, "plugins": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"version": 1, "plugins": {}}
    if not isinstance(data, dict) or not isinstance(data.get("plugins"), dict):
        return {"version": 1, "plugins": {}}
    return data


def _save_registry(data: dict[str, Any]) -> None:
    path = plugins_registry_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(payload, encoding="utf-8")
    os.replace(tmp, path)


def list_plugin_packages() -> list[dict[str, Any]]:
    registry = _load_registry()
    items = list(registry.get("plugins", {}).values())
    items.sort(key=lambda row: str(row.get("name") or ""))
    return items


def _extract_tree(tarball: bytes, dest: Path) -> None:
    file_count = 0
    total = 0
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(tarball), mode="r|gz") as tf:
        for member in tf:
            rel = _strip_tarball_root(member.name)
            if rel is None:
                continue
            parts = rel.split("/")
            if any(part in ("", ".", "..") for part in parts):
                raise ValueError(f"unsafe path in tarball: {member.name}")
            target = dest.joinpath(*parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            if not member.isfile():
                continue
            if member.size > _MAX_FILE_BYTES:
                raise ValueError(f"file too large in tarball: {member.name}")
            file_count += 1
            total += member.size
            if file_count > _MAX_FILES or total > _MAX_TOTAL_BYTES:
                raise ValueError("plugin tarball exceeds size limits")
            target.parent.mkdir(parents=True, exist_ok=True)
            src = tf.extractfile(member)
            if src is None:
                continue
            with src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)


def normalize_plugin_source(source: str) -> str:
    """Turn a GitHub page URL into ``owner/repo`` or ``owner/repo@ref``."""
    text = str(source or "").strip()
    if text.startswith("/") or text.startswith("~"):
        return text
    match = _GITHUB_URL_RE.fullmatch(text)
    if match is None:
        return text
    owner, name, ref = match.group(1), match.group(2), match.group(3)
    slug = f"{owner}/{name}"
    return f"{slug}@{ref}" if ref else slug


def resolve_source(source: str) -> tuple[Path, Callable[[], None]]:
    """Return a local plugin root and a cleanup callback."""
    text = normalize_plugin_source(source)
    if not text:
        raise PluginParseError("source is required")
    if text.startswith("/") or text.startswith("~"):
        path = Path(text).expanduser().resolve()
        if not path.is_dir():
            raise PluginParseError("source directory not found")
        return path, lambda: None
    if _SOURCE_RE.fullmatch(text) is None:
        raise PluginParseError("invalid plugin source")
    repo, _, ref = text.partition("@")
    ref = ref or "main"
    owner, name = repo.split("/", 1)
    tarball = _download_tarball(owner, name, ref)
    staging = Path(tempfile.mkdtemp(prefix="agx-plugin-"))

    def _cleanup() -> None:
        shutil.rmtree(staging, ignore_errors=True)

    try:
        _extract_tree(tarball, staging)
    except Exception:
        _cleanup()
        raise
    return staging, _cleanup


def _scan_skills(root: Path, skill_names: list[str], skills_dir: str) -> dict[str, Any]:
    from agenticx.skills.guard import merge_verdicts, scan_result_to_payload, scan_skill

    per_skill: list[dict[str, Any]] = []
    verdicts = []
    profile_rejects: list[dict[str, Any]] = []
    for name in skill_names:
        skill_dir = root / skills_dir / name
        result = scan_skill(skill_dir, source="community")
        per_skill.append(scan_result_to_payload(result, name))
        verdicts.append(result.verdict)
        profile = getattr(result, "profile", None)
        if profile is not None and not profile.ok:
            profile_rejects.append(
                {
                    "skill": name,
                    "declared": profile.declared,
                    "measured": profile.measured,
                }
            )
    overall = merge_verdicts(verdicts) if verdicts else "safe"
    return {"overall": overall, "skills": per_skill, "profile_rejects": profile_rejects}


def _strip_frontmatter_description(text: str) -> tuple[str, str]:
    body = text
    description = ""
    if text.startswith("---"):
        lines = text.splitlines()
        if lines and lines[0].strip() == "---":
            end = None
            for index in range(1, len(lines)):
                if lines[index].strip() == "---":
                    end = index
                    break
            if end is not None:
                block = "\n".join(lines[1:end])
                body = "\n".join(lines[end + 1 :]).strip()
                for line in block.splitlines():
                    if line.lower().startswith("description:"):
                        description = line.split(":", 1)[1].strip().strip("\"'")
                        break
    return description, body.strip()


def import_plugin_commands(root: Path, manifest: PluginManifest, store: Any) -> tuple[list[str], list[dict[str, str]]]:
    """Copy plugin command markdown into the global command store.

    Existing names and reserved names are skipped, never overwritten.
    """
    from agenticx.studio.command_store import (
        NAME_RE,
        CommandNameExists,
        CommandNameReserved,
        CommandValidationError,
    )

    imported: list[str] = []
    skipped: list[dict[str, str]] = []
    commands_root = Path(root) / manifest.commands_dir
    if not commands_root.is_dir():
        return imported, skipped
    source_tag = f"plugin:{manifest.name}"
    for path in sorted(commands_root.glob("*.md")):
        raw_name = path.stem.lower().replace(" ", "-").replace("_", "-").strip("-")
        if NAME_RE.fullmatch(raw_name) is None:
            skipped.append({"name": path.stem, "reason": "invalid name"})
            continue
        description, instructions = _strip_frontmatter_description(path.read_text(encoding="utf-8"))
        if not instructions or len(instructions) > 8000:
            skipped.append({"name": raw_name, "reason": "instructions invalid"})
            continue
        try:
            store.add_command(
                scope="global",
                name=raw_name,
                description=description[:200],
                instructions=instructions,
                source=source_tag,
            )
        except (CommandNameExists, CommandNameReserved, CommandValidationError) as exc:
            skipped.append({"name": raw_name, "reason": str(getattr(exc, "detail", exc))})
            continue
        imported.append(raw_name)
    return imported, skipped


def _drop_resident_names(drop: set[str]) -> None:
    if not drop:
        return
    try:
        from agenticx.cli.config_manager import ConfigManager

        raw = ConfigManager.get_value("skills.resident") or []
        if isinstance(raw, list):
            kept = [str(item) for item in raw if str(item) not in drop]
            if kept != [str(item) for item in raw]:
                ConfigManager.set_value("skills.resident", kept)
    except Exception:
        pass
    try:
        from agenticx.avatar.registry import AvatarRegistry

        registry = AvatarRegistry()
        for avatar in registry.list_avatars():
            current = list(avatar.resident_skills or [])
            kept = [name for name in current if name not in drop]
            if kept != current:
                registry.update_avatar(avatar.id, {"resident_skills": kept})
    except Exception:
        pass


def install_plugin_package(
    source: str,
    *,
    acknowledge_high_risk: bool = False,
    confirm_non_high_risk: bool = False,
    auto_non_high: bool = False,
    import_commands: bool = True,
) -> PluginInstallResult:
    """Install skills (and optional commands) from a plugin source."""
    root, cleanup = resolve_source(source)
    try:
        manifest = detect_plugin_manifest(root)
        if manifest is None:
            return PluginInstallResult(ok=False, error="manifest not found", error_code="manifest_not_found")
        plan = plan_import(root, manifest)
        if not plan.skills and not plan.commands:
            return PluginInstallResult(ok=False, error="empty plugin", error_code="empty_plugin")
        registry = _load_registry()
        if manifest.name in registry.get("plugins", {}):
            return PluginInstallResult(
                ok=False,
                name=manifest.name,
                error="already installed",
                error_code="already_installed",
            )
        scan = (
            _scan_skills(root, plan.skills, manifest.skills_dir)
            if plan.skills
            else {"overall": "safe", "skills": [], "profile_rejects": []}
        )
        profile_rejects = list(scan.get("profile_rejects") or [])
        if profile_rejects:
            # Hard, unconditional rejection: cannot be bypassed by risk acknowledgement.
            try:
                from agenticx.skills.guard_types import SkillProfileCheck
                from agenticx.skills.profile_gate import note_profile_rejection

                for reject in profile_rejects:
                    note_profile_rejection(
                        SkillProfileCheck(
                            declared=str(reject.get("declared") or ""),
                            measured=str(reject.get("measured") or ""),
                            ok=False,
                            reason="",
                        ),
                        skill_name=str(reject.get("skill") or ""),
                        action="PLUGIN_REJECTED",
                        boundary="install_plugin_package",
                    )
            except Exception:
                pass
            error = "tier mismatch: " + ", ".join(
                f"{r.get('skill')} (declared {r.get('declared')}, measured {r.get('measured')})"
                for r in profile_rejects
            )
            return PluginInstallResult(
                ok=False,
                name=manifest.name,
                error=error,
                error_code="tier_mismatch",
                scan_summary=scan,
            )
        overall = str(scan.get("overall") or "safe")
        if overall == "dangerous" and not acknowledge_high_risk:
            return PluginInstallResult(
                ok=False,
                error="high_risk_confirm_required",
                error_code="high_risk_confirm_required",
                scan_summary=scan,
            )
        if overall in ("safe", "caution") and not auto_non_high and not confirm_non_high_risk:
            return PluginInstallResult(
                ok=False,
                error="non_high_risk_confirm_required",
                error_code="non_high_risk_confirm_required",
                scan_summary=scan,
            )
        target_root = plugins_skills_root() / manifest.name
        if target_root.exists():
            shutil.rmtree(target_root)
        target_root.mkdir(parents=True, exist_ok=True)
        installed: list[str] = []
        for skill_name in plan.skills:
            src_dir = root / manifest.skills_dir / skill_name
            dest = target_root / skill_name
            shutil.copytree(src_dir, dest, symlinks=False)
            installed.append(skill_name)
        commands_imported: list[str] = []
        commands_skipped: list[dict[str, str]] = []
        if import_commands and plan.commands:
            from agenticx.studio.command_store import CommandStore

            store = CommandStore(Path.home() / ".agenticx" / "commands")
            commands_imported, commands_skipped = import_plugin_commands(root, manifest, store)
        record = {
            "name": manifest.name,
            "display_name": manifest.display_name,
            "version": manifest.version,
            "format": manifest.format,
            "source": source,
            "installed_at": _now_iso(),
            "skills": installed,
            "commands": commands_imported,
            "has_session_start_hook": manifest.has_session_start_hook,
            "bootstrap_candidate": plan.bootstrap_candidate,
            "warnings": plan.warnings,
        }
        registry.setdefault("plugins", {})[manifest.name] = record
        _save_registry(registry)
        try:
            from agenticx.studio.skills_list_api import invalidate_skills_list_cache

            invalidate_skills_list_cache()
        except Exception:
            pass
        return PluginInstallResult(
            ok=True,
            name=manifest.name,
            display_name=manifest.display_name,
            skills_installed=installed,
            commands_imported=commands_imported,
            commands_skipped=commands_skipped,
            bootstrap_candidate=plan.bootstrap_candidate,
            warnings=plan.warnings,
        )
    finally:
        cleanup()


def uninstall_plugin_package(name: str) -> bool:
    clean = _normalize_name(name)
    registry = _load_registry()
    plugins = registry.get("plugins", {})
    record = plugins.get(clean)
    if not isinstance(record, dict):
        return False
    skill_names = {str(item) for item in record.get("skills") or []}
    target = plugins_skills_root() / clean
    if target.exists():
        shutil.rmtree(target)
    try:
        from agenticx.studio.command_store import CommandStore

        CommandStore(Path.home() / ".agenticx" / "commands").delete_commands_by_source(
            f"plugin:{clean}"
        )
    except Exception:
        pass
    _drop_resident_names(skill_names)
    plugins.pop(clean, None)
    _save_registry(registry)
    try:
        from agenticx.studio.skills_list_api import invalidate_skills_list_cache

        invalidate_skills_list_cache()
    except Exception:
        pass
    return True


def preview_plugin_package(source: str) -> dict[str, Any]:
    """Parse and scan without writing the install target."""
    root, cleanup = resolve_source(source)
    try:
        manifest = detect_plugin_manifest(root)
        if manifest is None:
            return {"ok": False, "error": "manifest not found", "error_code": "manifest_not_found"}
        plan = plan_import(root, manifest)
        scan = (
            _scan_skills(root, plan.skills, manifest.skills_dir)
            if plan.skills
            else {"overall": "safe", "skills": [], "profile_rejects": []}
        )
        return {
            "ok": True,
            "manifest": {
                "name": manifest.name,
                "display_name": manifest.display_name,
                "version": manifest.version,
                "description": manifest.description,
                "author": manifest.author,
                "license": manifest.license,
                "homepage": manifest.homepage,
                "format": manifest.format,
            },
            "skills": plan.skills,
            "commands": plan.commands,
            "bootstrap_candidate": plan.bootstrap_candidate,
            "warnings": plan.warnings,
            "scan": scan,
        }
    finally:
        cleanup()
