#!/usr/bin/env python3
"""Deterministic helper for the rd-full-cycle skill.

Keeps a per-work-item stage ledger, scaffolds and lints plan files, builds and
validates commit messages, and records freeze/resume snapshots. Standard
library only. It never pushes, never deploys, and never rewrites Git history.

Author: Damon Li
"""

from __future__ import annotations

import argparse
import contextlib
import datetime as _dt
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

SKILL_DIR = Path(__file__).resolve().parent.parent
TEMPLATES = SKILL_DIR / "templates"
STATE_DIRNAME = ".rdflow"
PLACEHOLDER = "<待填"
PLAN_SUFFIX = ".plan.md"

STAGES = ["clarify", "research", "plan", "build", "ship", "learn", "done"]
STAGE_LABEL = {
    "clarify": "阶段 1 澄清",
    "research": "阶段 2 调研",
    "plan": "阶段 3 规划",
    "build": "阶段 4–6 实施、提交、审查",
    "ship": "阶段 7 上线",
    "learn": "阶段 8 沉淀",
    "done": "已完成",
    "abandoned": "已放弃",
}
STAGE_NEXT = {
    "clarify": "读 references/01-clarify.md，把 {brief} 里的「<待填」全部写掉，再运行 advance。",
    "research": "读 references/02-research.md，完成 {meta} 的 S0–S8 和 {proposal}；确实不需要调研就用 advance --skip \"原因\"。",
    "plan": "读 references/03-plan.md。先问用户规划模型和实施模型并用 models 记下，再用 new-plan 起草、check-plan 校验、activate-plan 移出 pending。",
    "build": "读 references/04-implement.md、05-commit.md、06-review.md。逐个功能点：先写失败的测试，再实现，按格式提交，审查。全部做完后用 advance --run \"<测试命令>\"。",
    "ship": "读 references/07-ship.md。合并、推送、发版、部署每一步都要用户明确同意。做完用 advance --outcome <结果> --note \"<证据>\"。",
    "learn": "读 references/08-knowledge.md，更新模块总结并归档 plan，然后 advance --note \"<更新了什么>\"。",
    "done": "这个工作项已经走完。",
    "abandoned": "这个工作项已放弃。",
}
SIZES = ("S", "M", "L")
OUTCOMES = ("merged", "pr", "released", "deployed", "kept", "discarded")

DEFAULT_CONFIG: Dict[str, Any] = {
    "v": 1,
    "plans_dir": "",
    "pending_subdir": "pending",
    "research_dir": "research",
    "summaries_dir": "code-summaries",
    "signer": "",
    "test_command": "",
    "extra_trailers": [],
    "banned_words": [],
}

COMMIT_TYPES = "feat|fix|docs|style|refactor|perf|test|chore|build|ci|revert"
NO_AC_TYPES = {"docs", "chore", "style", "ci", "build", "revert"}
TITLE_RE = re.compile(r"^(%s)(\(([A-Za-z0-9_.\-/]+)\))?(!)?: (\S.*)$" % COMMIT_TYPES)
TRAILER_RE = re.compile(r"^([A-Za-z][A-Za-z0-9-]*):\s+(\S.*)$")
REQ_RE = re.compile(r"^- (FR|NFR|AC)-(\d+): (\S.*)$")
TRAILER_ORDER = ["Plan-Id", "Plan-File", "Plan-Model", "Impl-Model", "Made-with"]
ATTRIBUTION_KEYS = {
    "co-authored-by",
    "generated-by",
    "generated-with",
    "assisted-by",
    "authored-by",
    "made-with",
    "signed-off-by",
}
AI_WORDS = re.compile(
    r"\b(cursor|claude|copilot|chatgpt|codex|gemini|openai|anthropic|codebuddy|"
    r"windsurf|devin|aider|trae|kiro|qoder|grok|composer|gpt[-\w.]*)\b",
    re.IGNORECASE,
)
BAD_MODEL = re.compile(r"^(tbd|todo|unknown|n/?a|none|null|\?+|待定|未知|待填.*|待用户指定)$", re.IGNORECASE)
SECRET_PATTERNS = [
    ("私钥", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("sk- 开头的密钥", re.compile(r"\bsk-[A-Za-z0-9_\-]{20,}")),
    ("SkillHub 令牌", re.compile(r"\bskh_[A-Za-z0-9]{8,}")),
    ("AWS Access Key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("GitHub 令牌", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}")),
    ("Slack 令牌", re.compile(r"\bxox[baprs]-[A-Za-z0-9\-]{10,}")),
]
PLAN_NAME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9_.\-]*\.plan\.md$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_.\-]*$")
VAGUE_WORDS = ["某处", "相关逻辑", "按需", "视情况", "酌情", "适当地", "TBD", "待定"]

MASTER_SECTIONS = [
    ("判断：做不做", ["判断", "做不做"]),
    ("非目标", ["非目标"]),
    ("冻结契约", ["冻结契约"]),
    ("子规划清单", ["子规划清单"]),
    ("验收门", ["验收门"]),
    ("风险", ["风险"]),
    ("变更记录", ["变更记录"]),
]
WORK_SECTIONS = [
    ("Goal", ["Goal", "目标"]),
    ("根因与证据", ["根因", "证据"]),
    ("In scope / Out of scope", ["In scope", "范围"]),
    ("改动清单", ["改动清单"]),
    ("FR / NFR / AC", ["FR", "需求与验收"]),
    ("测试命令", ["测试命令"]),
    ("回滚方式", ["回滚"]),
    ("越界边界", ["越界", "no-scope-creep", "不得碰"]),
]


class Stop(Exception):
    """A gate refused the request. Carries the next step for the user."""

    def __init__(self, message: str, next_step: str = "", code: int = 2) -> None:
        super().__init__(message)
        self.message = message
        self.next_step = next_step
        self.code = code


def configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except (OSError, ValueError):
            continue


def say(text: str = "") -> None:
    print(text)


def now_iso() -> str:
    return _dt.datetime.now().astimezone().isoformat(timespec="seconds")


def today() -> str:
    return _dt.date.today().isoformat()


# --------------------------------------------------------------------------
# Git and filesystem helpers
# --------------------------------------------------------------------------


def run(cmd: Sequence[str], cwd: Path) -> Tuple[int, str]:
    """Run a command and return (exit code, stdout). Missing binary gives 127."""
    try:
        completed = subprocess.run(
            list(cmd),
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except (FileNotFoundError, NotADirectoryError):
        return 127, ""
    return completed.returncode, (completed.stdout or "").rstrip("\n")


def git(root: Path, *args: str) -> Tuple[int, str]:
    return run(["git", "-c", "core.quotepath=false", *args], root)


def is_git_repo(root: Path) -> bool:
    code, out = git(root, "rev-parse", "--is-inside-work-tree")
    return code == 0 and out.strip() == "true"


def find_root(repo: Optional[str]) -> Path:
    start = Path(repo).expanduser().resolve() if repo else Path.cwd().resolve()
    if not start.is_dir():
        raise Stop("目录不存在：%s" % start, "检查 --repo 的路径。")
    code, out = git(start, "rev-parse", "--show-toplevel")
    if code == 0 and out.strip():
        return Path(out.strip()).resolve()
    return start


def require_git(root: Path) -> None:
    if not is_git_repo(root):
        raise Stop(
            "这里不是 Git 仓库：%s" % root,
            "先在项目根目录执行 git init，或用 --repo 指到仓库。",
            code=1,
        )


def state_dir(root: Path) -> Path:
    return root / STATE_DIRNAME


def local_dir(root: Path) -> Path:
    return state_dir(root) / "local"


def items_dir(root: Path) -> Path:
    return state_dir(root) / "items"


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, tmp_name = tempfile.mkstemp(prefix=path.name + ".", dir=str(path.parent))
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
        os.replace(tmp_name, str(path))
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_name)
        raise


def write_json(path: Path, data: Any) -> None:
    write_text_atomic(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise Stop("读不了 %s：%s" % (path, exc), "修好或删掉这个文件后重试。")


def rel(root: Path, path: Path) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


def load_config(root: Path) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    path = state_dir(root) / "config.json"
    if path.is_file():
        data = read_json(path)
        if isinstance(data, dict):
            cfg.update(data)
    if not cfg.get("plans_dir"):
        cfg["plans_dir"] = ".cursor/plans" if (root / ".cursor").is_dir() else "docs/plans"
    return cfg


def plans_root(root: Path, cfg: Dict[str, Any]) -> Path:
    return root / cfg["plans_dir"]


def pending_root(root: Path, cfg: Dict[str, Any]) -> Path:
    return plans_root(root, cfg) / cfg["pending_subdir"]


def plan_id_of(path: Path) -> str:
    name = path.name
    return name[: -len(PLAN_SUFFIX)] if name.endswith(PLAN_SUFFIX) else name


def find_plan(root: Path, cfg: Dict[str, Any], ref: str) -> Optional[Path]:
    """Resolve a plan given a path or a plan id. The active copy wins."""
    candidate = Path(ref).expanduser()
    if not candidate.is_absolute():
        candidate = root / candidate
    if candidate.is_file():
        return candidate.resolve()
    plan_id = plan_id_of(Path(ref))
    for folder in (plans_root(root, cfg), pending_root(root, cfg)):
        path = folder / (plan_id + PLAN_SUFFIX)
        if path.is_file():
            return path.resolve()
    return None


def in_pending(root: Path, cfg: Dict[str, Any], path: Path) -> bool:
    return path.resolve().parent == pending_root(root, cfg).resolve()


def scan_secrets(text: str) -> List[str]:
    """Return findings as 'line N: kind'. The secret itself is never echoed."""
    found: List[str] = []
    for number, line in enumerate(text.splitlines(), start=1):
        for kind, pattern in SECRET_PATTERNS:
            if pattern.search(line):
                found.append("第 %d 行：%s" % (number, kind))
    return found


def strip_front_matter(text: str) -> str:
    if text.startswith("---\n"):
        end = text.find("\n---\n", 4)
        if end >= 0:
            return text[end + 5 :]
    return text


def header_value(body: str, key: str) -> Optional[str]:
    for line in body.splitlines()[:20]:
        match = re.match(r"^%s:\s*(.*)$" % re.escape(key), line.strip())
        if match:
            return match.group(1).strip()
    return None


def bad_model(value: Optional[str]) -> bool:
    if value is None:
        return True
    cleaned = value.strip()
    return not cleaned or "<" in cleaned or ">" in cleaned or bool(BAD_MODEL.match(cleaned))


# --------------------------------------------------------------------------
# Work-item ledger
# --------------------------------------------------------------------------


def item_path(root: Path, topic: str) -> Path:
    return items_dir(root) / (topic + ".json")


def load_item(root: Path, topic: str) -> Dict[str, Any]:
    path = item_path(root, topic)
    if not path.is_file():
        raise Stop(
            "没有叫「%s」的工作项。" % topic,
            "先运行 start --topic %s --size S|M|L，或用 status 看现有工作项。" % topic,
        )
    data = read_json(path)
    if not isinstance(data, dict) or data.get("stage") not in STAGE_LABEL:
        raise Stop("%s 的内容不对。" % path, "对照另一个工作项文件修好，或删掉后重新 start。")
    return data


def save_item(root: Path, item: Dict[str, Any]) -> None:
    item["updated_at"] = now_iso()
    write_json(item_path(root, item["topic"]), item)


def all_items(root: Path) -> List[Dict[str, Any]]:
    folder = items_dir(root)
    if not folder.is_dir():
        return []
    result = []
    for path in sorted(folder.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if isinstance(data, dict) and data.get("topic"):
            result.append(data)
    return result


def research_paths(root: Path, cfg: Dict[str, Any], topic: str) -> Dict[str, Path]:
    base = root / cfg["research_dir"] / topic
    return {
        "dir": base,
        "brief": base / "brief.md",
        "meta": base / "meta.md",
        "proposal": base / "proposal.md",
    }


def render(template_name: str, values: Dict[str, str]) -> str:
    path = TEMPLATES / template_name
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise Stop("技能目录里缺模板 %s：%s" % (template_name, exc), "重新安装本技能。", code=1)
    for key, value in values.items():
        text = text.replace("{{%s}}" % key, value)
    return text


# --------------------------------------------------------------------------
# Plan lint
# --------------------------------------------------------------------------


def lint_plan(path: Path, root: Path, cfg: Dict[str, Any]) -> Tuple[List[str], List[str], str]:
    """Return (errors, warnings, kind) for one plan file."""
    errors: List[str] = []
    warnings: List[str] = []
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        return ["读不了文件：%s" % exc], [], ""
    if not PLAN_NAME_RE.match(path.name):
        errors.append("文件名要写成 YYYY-MM-DD-<小写名称>.plan.md，现在是 %s" % path.name)
    body = strip_front_matter(text)
    lines = body.splitlines()
    first = next((line for line in lines if line.strip()), "")
    if not first.startswith("# "):
        errors.append("正文第一行要是一级标题（# 标题）")

    kind = (header_value(body, "Plan-Kind") or "").lower()
    if kind not in ("master", "sub", "single"):
        errors.append("标题下面缺一行 Plan-Kind: master | sub | single")
    planned_with = header_value(body, "Planned-with")
    if bad_model(planned_with):
        errors.append("Planned-with 要写实际起草这份 plan 的模型。不知道就问用户，不要编")
    if header_value(body, "Suggested-Impl-Model") in (None, ""):
        errors.append("缺一行 Suggested-Impl-Model（用户还没定就写「待用户指定」）")
    if kind == "sub":
        parent = header_value(body, "Parent-Plan")
        if not parent:
            errors.append("子规划缺一行 Parent-Plan: <主规划的 Plan-Id>")
        elif find_plan(root, cfg, parent) is None:
            warnings.append("Parent-Plan 指向的 %s 在 plans 目录里没找到" % parent)

    headings = [line.lstrip("#").strip() for line in lines if re.match(r"^#{2,4} ", line)]
    required = MASTER_SECTIONS if kind == "master" else WORK_SECTIONS if kind in ("sub", "single") else []
    for label, keywords in required:
        if not any(any(word.lower() in heading.lower() for word in keywords) for heading in headings):
            errors.append("缺章节：%s" % label)
    if kind == "sub" and not any("契约引用" in heading for heading in headings):
        errors.append("缺章节：契约引用（写明实现主规划的哪些 C-编号）")
    if kind in ("sub", "single") and "out of scope" not in body.lower():
        errors.append("没有写 Out of scope")

    for number, line in enumerate(lines, start=1):
        if PLACEHOLDER in line:
            errors.append("第 %d 行还有没写完的「<待填」" % number)
    for finding in scan_secrets(text):
        errors.append("疑似密钥，%s" % finding)
    for word in cfg.get("banned_words") or []:
        if word and word in text:
            errors.append("出现了配置里禁止的词：%s" % word)

    if kind == "master":
        if not re.search(r"\bC-\d+\b", body):
            errors.append("冻结契约里至少要有一条 C-编号（如 C-01）")
        others = [name for name in re.findall(r"[\w.\-]+\.plan\.md", body) if name != path.name]
        if not others:
            errors.append("子规划清单里至少列一个子规划文件名（*.plan.md）")
    if kind in ("sub", "single"):
        fr_ids = sorted({int(value) for value in re.findall(r"\bFR-(\d+)\b", body)})
        ac_owner = {int(owner) for owner, _ in re.findall(r"\bAC-(\d+)\.(\d+)\b", body)}
        if not fr_ids:
            errors.append("没有任何 FR-编号")
        for fr in fr_ids:
            if fr not in ac_owner:
                errors.append("FR-%d 没有对应的验收条件（要写成 AC-%d.1 这样）" % (fr, fr))
        seen_ac = set()
        for number, line in enumerate(lines, start=1):
            for owner, index in re.findall(r"\bAC-(\d+)\.(\d+)\b", line):
                key = (owner, index)
                if key in seen_ac:
                    continue
                seen_ac.add(key)
                if "`" not in line:
                    warnings.append(
                        "第 %d 行 AC-%s.%s 没用反引号写出测试文件、测试函数或可执行命令" % (number, owner, index)
                    )
    for number, line in enumerate(lines, start=1):
        for word in VAGUE_WORDS:
            if word in line:
                warnings.append("第 %d 行有模糊说法「%s」，实施模型会反问" % (number, word))
                break
    return errors, warnings, kind


# --------------------------------------------------------------------------
# Commit message build and check
# --------------------------------------------------------------------------


def check_message(message: str, cfg: Dict[str, Any], lite: bool = False) -> Tuple[List[str], List[str]]:
    """Validate a commit message against the skill's format. Returns (errors, warnings)."""
    errors: List[str] = []
    warnings: List[str] = []
    lines = [line.rstrip() for line in message.replace("\r\n", "\n").split("\n")]
    while lines and not lines[-1]:
        lines.pop()
    if not lines:
        return ["提交说明是空的"], warnings

    title = lines[0]
    match = TITLE_RE.match(title)
    commit_type = match.group(1) if match else ""
    if not match:
        errors.append("标题行要写成 <type>(<scope>): <description>，type 取 %s" % COMMIT_TYPES.replace("|", "/"))
    if any(ord(char) > 127 for char in title):
        errors.append("标题行必须是英文")
    if len(title) > 100:
        errors.append("标题行超过 100 个字符")
    elif len(title) > 72:
        warnings.append("标题行超过 72 个字符，建议缩短")
    if len(lines) > 1 and lines[1]:
        errors.append("标题行下面要空一行")

    blank_indexes = [index for index, line in enumerate(lines) if not line]
    trailer_start = (blank_indexes[-1] + 1) if blank_indexes else len(lines)
    trailer_lines = lines[trailer_start:]
    trailers: List[Tuple[str, str]] = []
    if not trailer_lines or not all(TRAILER_RE.match(line) for line in trailer_lines):
        errors.append("末尾缺 trailer 段（与正文空一行，每行 Key: value；至少要有 Impl-Model）")
        trailer_start = len(lines)
    else:
        for line in trailer_lines:
            found = TRAILER_RE.match(line)
            trailers.append((found.group(1), found.group(2).strip()))
    body_lines = lines[1:trailer_start]

    if not lite:
        _check_body(body_lines, commit_type, errors)
    _check_trailers(trailers, cfg, errors)

    for number, line in enumerate(lines, start=1):
        found = TRAILER_RE.match(line)
        if found and found.group(1).lower() in ATTRIBUTION_KEYS and AI_WORDS.search(found.group(2)):
            errors.append("第 %d 行把 AI 工具写成了署名者。模型只能记在 Plan-Model / Impl-Model 里" % number)
        elif re.search(r"generated (with|by)", line, re.IGNORECASE) and AI_WORDS.search(line):
            errors.append("第 %d 行是 AI 工具的生成声明，删掉" % number)
    for finding in scan_secrets(message):
        errors.append("疑似密钥，%s" % finding)
    for word in cfg.get("banned_words") or []:
        if word and word in message:
            errors.append("出现了配置里禁止的词：%s" % word)
    return errors, warnings


def _check_body(body_lines: List[str], commit_type: str, errors: List[str]) -> None:
    def section_index(name: str) -> int:
        for index, line in enumerate(body_lines):
            if line.strip() == name:
                return index
        return -1

    why_at = section_index("## What & Why")
    req_at = section_index("## Requirements")
    if why_at < 0:
        errors.append("缺 ## What & Why 段（用 --lite 才能只写标题）")
    if req_at < 0:
        errors.append("缺 ## Requirements 段（用 --lite 才能只写标题）")
    if why_at >= 0 and req_at >= 0 and why_at > req_at:
        errors.append("## What & Why 要写在 ## Requirements 前面")
    if why_at >= 0:
        end = req_at if req_at > why_at else len(body_lines)
        if not any(line.strip() for line in body_lines[why_at + 1 : end]):
            errors.append("## What & Why 下面是空的")
    if req_at < 0:
        return
    counters = {"FR": 0, "NFR": 0, "AC": 0}
    for line in body_lines[req_at + 1 :]:
        if not line.strip():
            continue
        if line.startswith("## "):
            break
        if line.startswith((" ", "\t")):
            continue
        found = REQ_RE.match(line)
        if not found:
            errors.append("Requirements 里这一行格式不对（要 - FR-1: …）：%s" % line[:60])
            continue
        kind, number = found.group(1), int(found.group(2))
        counters[kind] += 1
        if number != counters[kind]:
            errors.append("%s 的编号要从 1 连续递增，这里出现了 %s-%d" % (kind, kind, number))
    if counters["FR"] == 0:
        errors.append("Requirements 里至少要有一条 FR")
    if counters["AC"] == 0 and commit_type not in NO_AC_TYPES:
        errors.append("这种类型的提交至少要有一条 AC（说明怎么验证）")


def _check_trailers(trailers: List[Tuple[str, str]], cfg: Dict[str, Any], errors: List[str]) -> None:
    if not trailers:
        return
    extras = list(cfg.get("extra_trailers") or [])
    allowed = set(TRAILER_ORDER) | set(extras)
    keys = [key for key, _ in trailers]
    for key in keys:
        if key not in allowed:
            errors.append("trailer「%s」不在白名单里（只允许 %s）" % (key, "、".join(TRAILER_ORDER + extras)))

    index = 0
    plan_pairs: List[Tuple[str, str]] = []
    while index < len(trailers) and trailers[index][0] == "Plan-Id":
        if index + 1 >= len(trailers) or trailers[index + 1][0] != "Plan-File":
            errors.append("Plan-Id 下一行必须是 Plan-File")
            index += 1
            continue
        plan_pairs.append((trailers[index][1], trailers[index + 1][1]))
        index += 2
    rest = trailers[index:]
    rank = {name: position for position, name in enumerate(TRAILER_ORDER)}
    last_rank = -1.0
    seen = set()
    for key, _ in rest:
        if key in ("Plan-Id", "Plan-File"):
            errors.append("Plan-Id / Plan-File 要成对写在 trailer 段最前面")
            continue
        if key in seen and key in rank:
            errors.append("trailer「%s」重复了" % key)
        seen.add(key)
        position = float(rank.get(key, 3.5))
        if position < last_rank:
            errors.append("trailer 顺序要是 %s" % " → ".join(TRAILER_ORDER))
            break
        last_rank = position

    for plan_id, plan_file in plan_pairs:
        normalized = plan_file.replace("\\", "/")
        if normalized.endswith(PLAN_SUFFIX):
            if plan_id_of(Path(normalized)) != plan_id:
                errors.append("Plan-Id「%s」和 Plan-File 的文件名对不上" % plan_id)
        elif "/changes/%s/" % plan_id not in normalized:
            errors.append("Plan-File 要指向 %s.plan.md，或指向 changes/%s/ 下的文件" % (plan_id, plan_id))

    values = dict(trailers)
    if "Impl-Model" not in values:
        errors.append("缺 Impl-Model。问用户这次实施用的是哪个模型")
    elif bad_model(values["Impl-Model"]):
        errors.append("Impl-Model 不能是占位词。问用户，不要编")
    if "Plan-Model" in values and bad_model(values["Plan-Model"]):
        errors.append("Plan-Model 不能是占位词。问用户，不要编")
    if plan_pairs and "Plan-Model" not in values:
        errors.append("带了 Plan-Id 就要写 Plan-Model（这份 plan 是哪个模型起草的）")

    signer = (cfg.get("signer") or "").strip()
    if signer:
        if values.get("Made-with") != signer:
            errors.append("缺最后一行 Made-with: %s" % signer)
        elif keys[-1] != "Made-with":
            errors.append("Made-with 必须是最后一行")


def build_message(args: argparse.Namespace, root: Path, cfg: Dict[str, Any]) -> str:
    title = args.type
    if args.scope:
        title += "(%s)" % args.scope
    title += ": " + args.desc.strip()
    parts: List[str] = [title]
    if not args.lite:
        parts += ["", "## What & Why"] + [line.strip() for line in args.why]
        parts += ["", "## Requirements"]
        parts += ["- FR-%d: %s" % (number, text.strip()) for number, text in enumerate(args.fr, start=1)]
        parts += ["- NFR-%d: %s" % (number, text.strip()) for number, text in enumerate(args.nfr, start=1)]
        parts += ["- AC-%d: %s" % (number, text.strip()) for number, text in enumerate(args.ac, start=1)]

    trailers: List[str] = []
    planned_with: List[str] = []
    for ref in args.plan:
        path = find_plan(root, cfg, ref)
        if path is None:
            raise Stop("找不到 plan：%s" % ref, "检查路径，或用 Plan-Id。")
        if in_pending(root, cfg, path):
            raise Stop(
                "%s 还在 pending/ 里。" % path.name,
                "开始实施前先运行 activate-plan %s，把它移到 plans 根目录。" % rel(root, path),
            )
        trailers += ["Plan-Id: %s" % plan_id_of(path), "Plan-File: %s" % rel(root, path)]
        value = header_value(strip_front_matter(path.read_text(encoding="utf-8")), "Planned-with")
        if value and not bad_model(value):
            planned_with.append(value)
    plan_model = (args.plan_model or "").strip()
    if args.plan and not plan_model:
        unique = sorted(set(planned_with))
        if len(unique) == 1 and len(planned_with) == len(args.plan):
            plan_model = unique[0]
        else:
            raise Stop(
                "规划模型没给，也没法从 plan 的 Planned-with 里唯一确定。",
                "问用户这些 plan 是哪个模型写的，再加 --plan-model。",
            )
    if plan_model:
        trailers.append("Plan-Model: %s" % plan_model)
    trailers.append("Impl-Model: %s" % args.impl_model.strip())
    signer = (cfg.get("signer") or "").strip()
    if signer:
        trailers.append("Made-with: %s" % signer)
    return "\n".join(parts + [""] + trailers) + "\n"


def commit_message_of(root: Path, rev: str) -> str:
    code, out = git(root, "log", "-1", "--format=%B", rev)
    if code != 0:
        raise Stop("读不到提交 %s。" % rev, "检查这个提交或分支名是否存在。")
    return out


def plan_commits(root: Path, plan_id: str, all_refs: bool = False) -> List[str]:
    args = ["log", "--format=%H", "--fixed-strings", "--grep=Plan-Id: %s" % plan_id]
    if all_refs:
        args.insert(1, "--all")
    code, out = git(root, *args)
    if code != 0:
        return []
    shas = [line.strip() for line in out.splitlines() if line.strip()]
    exact = []
    for sha in shas:
        body = commit_message_of(root, sha)
        if re.search(r"^Plan-Id: %s\s*$" % re.escape(plan_id), body, re.MULTILINE):
            exact.append(sha)
    return exact


# --------------------------------------------------------------------------
# Commands
# --------------------------------------------------------------------------


def cmd_init(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    path = state_dir(root) / "config.json"
    if path.is_file() and not args.force:
        raise Stop("%s 已经存在，没有覆盖。" % rel(root, path), "要改配置就直接编辑它，或加 --force 重写。")
    cfg = dict(DEFAULT_CONFIG)
    cfg["plans_dir"] = args.plans_dir or (".cursor/plans" if (root / ".cursor").is_dir() else "docs/plans")
    cfg["research_dir"] = args.research_dir or "research"
    cfg["summaries_dir"] = args.summaries_dir or "code-summaries"
    signer = args.signer
    if signer is None:
        _, signer = git(root, "config", "user.name")
    cfg["signer"] = (signer or "").strip()
    cfg["test_command"] = args.test_command or ""
    write_json(path, cfg)
    ignore = state_dir(root) / ".gitignore"
    if not ignore.exists():
        write_text_atomic(ignore, "local/\n")
    say("已写入 %s" % rel(root, path))
    say("规划目录：%s（新 plan 先放 %s/）" % (cfg["plans_dir"], cfg["pending_subdir"]))
    say("调研目录：%s/<工作项>/" % cfg["research_dir"])
    say("模块总结目录：%s/" % cfg["summaries_dir"])
    if cfg["signer"]:
        say("提交署名：Made-with: %s" % cfg["signer"])
    else:
        say("提交署名：未设置。需要的话在 config.json 里填 signer。")
    say("%s/local/ 只放本机的冻结记录和提交草稿，已加入忽略。" % STATE_DIRNAME)
    return 0


def cmd_start(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    topic = args.topic
    if not SLUG_RE.match(topic):
        raise Stop("工作项名称只能用小写字母、数字、点、横线、下划线。", "例如 --topic steer-input。")
    path = item_path(root, topic)
    if path.is_file():
        raise Stop("工作项「%s」已经存在。" % topic, "用 status --topic %s 看它走到哪了。" % topic)
    paths = research_paths(root, cfg, topic)
    title = args.title or topic
    item = {
        "v": 1,
        "topic": topic,
        "title": title,
        "size": args.size,
        "stage": "clarify",
        "models": {"master_plan": "", "sub_plan": "", "impl": ""},
        "plans": [],
        "skipped": {},
        "evidence": {},
        "history": [{"from": "", "to": "clarify", "at": now_iso(), "note": "start"}],
    }
    save_item(root, item)
    if not paths["brief"].exists():
        text = render("brief.md", {"TITLE": title, "TOPIC": topic, "SIZE": args.size, "DATE": today()})
        write_text_atomic(paths["brief"], text)
    ignore = paths["dir"] / ".gitignore"
    if not ignore.exists():
        write_text_atomic(ignore, "upstream/\n")
    say("已建立工作项「%s」，规模 %s。" % (topic, args.size))
    say("需求简报：%s" % rel(root, paths["brief"]))
    say("下一步：" + STAGE_NEXT["clarify"].format(brief=rel(root, paths["brief"])))
    return 0


def cmd_models(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    item = load_item(root, args.topic)
    updates = {"master_plan": args.master_plan, "sub_plan": args.sub_plan, "impl": args.impl}
    if not any(value is not None for value in updates.values()):
        raise Stop("没有给任何模型。", "用 --master-plan、--sub-plan、--impl 写入用户指定的模型。")
    for key, value in updates.items():
        if value is None:
            continue
        if bad_model(value):
            raise Stop("「%s」不是一个模型名。" % value, "模型由用户指定。去问用户，不要填占位词。")
        item["models"][key] = value.strip()
    save_item(root, item)
    say("工作项「%s」的模型（来自用户）：" % args.topic)
    say("  主规划：%s" % (item["models"]["master_plan"] or "未指定"))
    say("  子规划或单份规划：%s" % (item["models"]["sub_plan"] or "未指定"))
    say("  实施：%s" % (item["models"]["impl"] or "未指定"))
    say("个别子规划用别的模型时，在那份 plan 的 Planned-with 和提交的 trailer 里写实际用的那个。")
    return 0


def cmd_new_plan(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    if bad_model(args.plan_model):
        raise Stop(
            "没有给规划模型，或给的是占位词。",
            "规划模型由用户指定。先问用户「这份 %s plan 用哪个模型写」，再带 --plan-model 重跑。" % args.kind,
        )
    name = args.name
    if not SLUG_RE.match(name):
        raise Stop("plan 名称只能用小写字母、数字、点、横线、下划线。", "例如 --name steer-backend。")
    date = args.date or today()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", date):
        raise Stop("--date 要写成 YYYY-MM-DD。")
    filename = name + PLAN_SUFFIX if re.match(r"^\d{4}-\d{2}-\d{2}-", name) else "%s-%s%s" % (date, name, PLAN_SUFFIX)
    plan_id = plan_id_of(Path(filename))
    if find_plan(root, cfg, plan_id) is not None:
        raise Stop("已经有同名 plan：%s" % plan_id, "换一个名称，或直接编辑已有的那份。")
    parent = ""
    if args.kind == "sub":
        if not args.parent:
            raise Stop("子规划要指明主规划。", "加 --parent <主规划路径或 Plan-Id>。")
        parent_path = find_plan(root, cfg, args.parent)
        if parent_path is None:
            raise Stop("找不到主规划：%s" % args.parent, "先用 new-plan --kind master 建主规划。")
        parent = plan_id_of(parent_path)
    impl = args.impl_model or ("本文件是主规划，不直接实施" if args.kind == "master" else "待用户指定")
    template = "master.plan.md" if args.kind == "master" else "sub.plan.md"
    text = render(
        template,
        {
            "TITLE": args.title or name,
            "PLAN_ID": plan_id,
            "PLAN_MODEL": args.plan_model.strip(),
            "IMPL_MODEL": impl.strip(),
            "PARENT": parent,
            "KIND": args.kind,
            "DATE": date,
        },
    )
    if args.kind == "single":
        text = "\n".join(line for line in text.splitlines() if not line.startswith("Parent-Plan:")) + "\n"
        text = text.replace("## 4. 契约引用", "## 4. 接口与数据约定")
    target = pending_root(root, cfg) / filename
    write_text_atomic(target, text)
    if args.topic:
        item = load_item(root, args.topic)
        if plan_id not in item["plans"]:
            item["plans"].append(plan_id)
        save_item(root, item)
    say("已生成 %s" % rel(root, target))
    say("Planned-with: %s" % args.plan_model.strip())
    say("这个值要么是用户指定的，要么是用户让你定之后如实填的当前会话模型。")
    say("下一步：把所有「<待填」写掉，然后 check-plan %s。" % rel(root, target))
    say("开始实施前再 activate-plan，把它移出 %s/。" % cfg["pending_subdir"])
    return 0


def cmd_link_plan(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    item = load_item(root, args.topic)
    path = find_plan(root, cfg, args.plan)
    plan_id = plan_id_of(path) if path else plan_id_of(Path(args.plan))
    if args.remove:
        if plan_id not in item["plans"]:
            raise Stop("工作项「%s」没有登记 %s。" % (args.topic, plan_id))
        item["plans"].remove(plan_id)
        save_item(root, item)
        say("已从工作项「%s」取消登记 %s。plan 文件没有动。" % (args.topic, plan_id))
        return 0
    if path is None:
        raise Stop("找不到 plan：%s" % args.plan, "检查路径或 Plan-Id。")
    if plan_id in item["plans"]:
        say("%s 已经登记在工作项「%s」下。" % (plan_id, args.topic))
        return 0
    item["plans"].append(plan_id)
    save_item(root, item)
    say("已把 %s 登记到工作项「%s」。" % (plan_id, args.topic))
    return 0


def cmd_check_plan(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    failed = False
    for ref in args.plans:
        path = find_plan(root, cfg, ref)
        if path is None:
            say("%s：找不到这个 plan。" % ref)
            failed = True
            continue
        errors, warnings, kind = lint_plan(path, root, cfg)
        where = "pending" if in_pending(root, cfg, path) else "已激活"
        say("%s（%s，%s）" % (rel(root, path), kind or "类型未知", where))
        for line in errors:
            say("  必须改：%s" % line)
        for line in warnings:
            say("  建议改：%s" % line)
        if errors:
            failed = True
            say("  结论：没有通过。")
        else:
            say("  结论：通过。%s" % ("有 %d 条建议。" % len(warnings) if warnings else ""))
    return 2 if failed else 0


def cmd_activate_plan(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    path = find_plan(root, cfg, args.plan)
    if path is None:
        raise Stop("找不到 plan：%s" % args.plan, "检查路径或 Plan-Id。")
    if not in_pending(root, cfg, path):
        say("%s 已经在 plans 根目录，不用再移。" % rel(root, path))
        return 0
    errors, _, _ = lint_plan(path, root, cfg)
    if errors:
        raise Stop(
            "%s 还没通过校验，不能开始实施。" % path.name,
            "先运行 check-plan %s 并改掉「必须改」的条目。" % rel(root, path),
        )
    target = plans_root(root, cfg) / path.name
    if target.exists():
        raise Stop("%s 已经存在，没有覆盖。" % rel(root, target), "先处理重名文件。")
    tracked, _ = git(root, "ls-files", "--error-unmatch", rel(root, path))
    if tracked == 0:
        code, _ = git(root, "mv", rel(root, path), rel(root, target))
        if code != 0:
            raise Stop("git mv 失败。", "检查工作区状态后重试。")
    else:
        shutil.move(str(path), str(target))
    say("已把 plan 移到 %s" % rel(root, target))
    say("提交时 trailer 写：Plan-Id: %s / Plan-File: %s" % (plan_id_of(target), rel(root, target)))
    return 0


def cmd_commit_msg(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    if not args.lite:
        if not args.why:
            raise Stop("缺 --why。", "用一到三句话写这次改了什么、为什么改。只要标题就加 --lite。")
        if not args.fr:
            raise Stop("缺 --fr。", "至少写一条功能性需求。只要标题就加 --lite。")
    if bad_model(args.impl_model):
        args.impl_model = "（等用户提供）"
        preview = build_message(args, root, cfg)
        others = [line for line in check_message(preview, cfg, lite=args.lite)[0] if "Impl-Model" not in line]
        say("预览（缺实施模型，没有写文件）：")
        say("")
        say(preview.rstrip("\n"))
        say("")
        for line in others:
            say("  必须改：%s" % line)
        raise Stop(
            "没有给实施模型，或给的是占位词。",
            "问用户这次实施用的是哪个模型（手写的就写 human），再带 --impl-model 重跑。",
        )
    message = build_message(args, root, cfg)
    errors, warnings = check_message(message, cfg, lite=args.lite)
    if any(error.startswith("疑似密钥") for error in errors):
        for line in errors:
            say("  必须改：%s" % line)
        raise Stop("提交说明里有疑似密钥，没有写文件。", "把密钥从说明里去掉；如果它也在代码里，先轮换再提交。", code=3)
    if errors:
        for line in errors:
            say("  必须改：%s" % line)
        raise Stop("提交说明没有通过校验，没有写文件。", "按上面的条目改参数后重跑。")
    out = Path(args.out).expanduser() if args.out else local_dir(root) / "COMMIT_MSG"
    if not out.is_absolute():
        out = root / out
    write_text_atomic(out, message)
    say(message.rstrip("\n"))
    say("")
    for line in warnings:
        say("建议改：%s" % line)
    say("已写入 %s。尚未提交。" % rel(root, out))
    say("用户确认后执行：")
    say("  git add <这个功能点的文件>")
    say("  git commit --cleanup=whitespace -F %s" % rel(root, out))
    return 0


def cmd_check_commit(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    targets: List[Tuple[str, str]] = []
    if args.file:
        path = Path(args.file).expanduser()
        if not path.is_absolute():
            path = root / path
        if not path.is_file():
            raise Stop("找不到文件：%s" % args.file)
        targets.append((rel(root, path), path.read_text(encoding="utf-8")))
    elif args.plan:
        require_git(root)
        plan = find_plan(root, cfg, args.plan)
        plan_id = plan_id_of(plan) if plan else plan_id_of(Path(args.plan))
        shas = plan_commits(root, plan_id)
        if not shas:
            raise Stop("没有任何提交带 Plan-Id: %s。" % plan_id, "确认提交时用了 commit-msg --plan，或这份 plan 还没开始提交。")
        targets = [(sha[:10], commit_message_of(root, sha)) for sha in shas]
    else:
        require_git(root)
        if args.range:
            code, out = git(root, "log", "--no-merges", "--format=%H", args.range)
            if code != 0:
                raise Stop("读不了范围 %s。" % args.range, "写成 main..HEAD 这样的形式。")
            shas = [line for line in out.splitlines() if line.strip()]
        else:
            shas = [args.rev or "HEAD"]
        targets = [(sha[:10], commit_message_of(root, sha)) for sha in shas]
    failed = 0
    for label, message in targets:
        errors, warnings = check_message(message, cfg, lite=args.lite)
        title = message.splitlines()[0] if message.strip() else ""
        say("%s  %s" % (label, title[:80]))
        for line in errors:
            say("  必须改：%s" % line)
        for line in warnings:
            say("  建议改：%s" % line)
        if errors:
            failed += 1
    say("共检查 %d 条提交说明，%d 条没有通过。" % (len(targets), failed))
    return 2 if failed else 0


def cmd_trace(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    require_git(root)
    cfg = load_config(root)
    plan = find_plan(root, cfg, args.plan)
    plan_id = plan_id_of(plan) if plan else plan_id_of(Path(args.plan))
    shas = plan_commits(root, plan_id, all_refs=args.all)
    say("Plan-Id：%s" % plan_id)
    if plan:
        say("Plan 文件：%s" % rel(root, plan))
    if not shas:
        say("还没有任何提交带这个 Plan-Id。")
        return 0
    failed = 0
    files = set()
    for sha in reversed(shas):
        message = commit_message_of(root, sha)
        say("")
        say("%s  %s" % (sha[:10], message.splitlines()[0]))
        for line in message.splitlines():
            if REQ_RE.match(line):
                say("  %s" % line)
        _, names = git(root, "show", "--name-status", "--format=", sha)
        for line in names.splitlines():
            if line.strip():
                say("  文件 %s" % line.strip())
                files.add(line.split("\t")[-1])
        errors, _ = check_message(message, cfg, lite=False)
        if errors:
            failed += 1
            say("  格式问题：%s" % "；".join(errors))
    say("")
    say("共 %d 个提交，涉及 %d 个文件，%d 个提交说明有格式问题。" % (len(shas), len(files), failed))
    return 2 if failed else 0


def dirty_lines(root: Path) -> List[str]:
    code, out = git(root, "status", "--porcelain")
    if code != 0:
        return []
    return [line for line in out.splitlines() if line.strip() and not line[3:].strip('"').startswith(STATE_DIRNAME + "/")]


def ledger_dirty(root: Path) -> List[str]:
    """Uncommitted files under the state directory (config and item ledgers)."""
    code, out = git(root, "status", "--porcelain", "--untracked-files=all", "--", STATE_DIRNAME)
    if code != 0:
        return []
    return [line for line in out.splitlines() if line.strip()]


def diff_fingerprint(root: Path) -> str:
    """Hash of tracked-file changes, so edits to an already-modified file are noticed."""
    code, out = git(root, "diff", "HEAD", "--", ".", ":(exclude)%s" % STATE_DIRNAME)
    if code != 0:
        return ""
    return hashlib.sha256(out.encode("utf-8", errors="replace")).hexdigest()


def self_command(*args: str) -> str:
    return " ".join(["python3", '"%s"' % Path(__file__).resolve()] + list(args))


def cmd_freeze(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    path = local_dir(root) / "freeze.json"
    if path.is_file() and not args.force:
        raise Stop(
            "已经有一条冻结记录，没有覆盖。",
            "先 resume 看它；确认要换成新的再加 --force（旧记录会进 journal）。",
        )
    if path.is_file():
        _append_journal(root, "被新的冻结记录替换", read_json(path))
    _, branch = git(root, "rev-parse", "--abbrev-ref", "HEAD")
    _, head = git(root, "rev-parse", "HEAD")
    dirty = dirty_lines(root)
    record = {
        "v": 1,
        "at": now_iso(),
        "topic": args.topic or "",
        "plan": args.plan or "",
        "task": args.task,
        "state": args.state,
        "last_command": args.cmd or "",
        "reason": args.reason,
        "next": args.next,
        "branch": branch.strip(),
        "head": head.strip(),
        "dirty": dirty[:300],
        "dirty_total": len(dirty),
        "diff_sha256": diff_fingerprint(root),
    }
    write_json(path, record)
    say("已冻结。记录在 %s" % rel(root, path))
    say("  分支 %s，提交 %s，未提交改动 %d 处" % (record["branch"] or "未知", record["head"][:10] or "未知", len(dirty)))
    say("  当前任务：%s（测试状态：%s）" % (args.task, args.state))
    say("  原因：%s" % args.reason)
    say("  续跑时先做：%s" % args.next)
    say("冻结期间不要 stash、reset、checkout、clean，不改代码，也不要开新的功能点。只读的检查可以做。")
    say("续跑：%s" % self_command("resume", "--repo", '"%s"' % root))
    return 0


def _append_journal(root: Path, title: str, record: Dict[str, Any]) -> None:
    path = local_dir(root) / "journal.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    block = "\n## %s  %s\n\n```json\n%s\n```\n" % (now_iso(), title, json.dumps(record, ensure_ascii=False, indent=2))
    with open(str(path), "a", encoding="utf-8") as stream:
        stream.write(block)


def cmd_resume(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    path = local_dir(root) / "freeze.json"
    _, branch = git(root, "rev-parse", "--abbrev-ref", "HEAD")
    _, head = git(root, "rev-parse", "HEAD")
    dirty = dirty_lines(root)
    if not path.is_file():
        if args.done:
            raise Stop("没有冻结记录可以结束。")
        say("没有冻结记录。按下面的顺序自己找回现场，不要凭记忆续写：")
        say("  1. 当前分支 %s，提交 %s，未提交改动 %d 处" % (branch.strip() or "未知", head.strip()[:10] or "未知", len(dirty)))
        _, log = git(root, "log", "--oneline", "-5")
        for line in log.splitlines():
            say("     %s" % line)
        say("  2. 跑一遍测试，分清哪些通过、哪些失败")
        say("  3. 对照 plan 的任务清单和 trace --plan 的结果，找出下一个没做完的功能点")
        for item in all_items(root):
            if item.get("stage") not in ("done", "abandoned"):
                say("  工作项「%s」停在：%s" % (item["topic"], STAGE_LABEL[item["stage"]]))
        return 0
    record = read_json(path)
    if args.done:
        _append_journal(root, "续跑完成", record)
        path.unlink()
        say("冻结记录已归档到 %s，可以继续推进。" % rel(root, local_dir(root) / "journal.md"))
        return 0
    say("冻结于 %s" % record.get("at", "未知"))
    if record.get("topic"):
        say("  工作项：%s" % record["topic"])
    if record.get("plan"):
        say("  Plan：%s" % record["plan"])
    say("  当时的任务：%s（测试状态：%s）" % (record.get("task", ""), record.get("state", "unknown")))
    if record.get("last_command"):
        say("  最后一条命令：%s" % record["last_command"])
    say("  原因：%s" % record.get("reason", ""))
    say("  约定先做：%s" % record.get("next", ""))
    say("")
    drift = []
    if record.get("branch") and record["branch"] != branch.strip():
        drift.append("分支变了：冻结时 %s，现在 %s" % (record["branch"], branch.strip()))
    if record.get("head") and record["head"] != head.strip():
        drift.append("提交变了：冻结时 %s，现在 %s" % (record["head"][:10], head.strip()[:10]))
    before, after = set(record.get("dirty") or []), set(dirty)
    for line in sorted(after - before)[:20]:
        drift.append("冻结后新出现的改动：%s" % line)
    for line in sorted(before - after)[:20]:
        drift.append("冻结时有、现在没有的改动：%s" % line)
    frozen_hash = record.get("diff_sha256") or ""
    if frozen_hash and frozen_hash != diff_fingerprint(root) and before == after:
        drift.append("改动的文件清单没变，但文件内容和冻结时不一样")
    if drift:
        say("现场和冻结时不一样：")
        for line in drift:
            say("  %s" % line)
        say("先弄清这些差异是谁造成的，再继续。")
    else:
        say("现场和冻结时一致。")
    say("")
    say("续跑顺序：")
    say("  1. 重跑最后那条测试命令（加超时，或放到后台并把输出写进日志），以现在的结果为准")
    say("  2. 弄清哪些通过、哪些失败之后，运行 resume --done 归档这条记录")
    say("  3. 失败的是当前功能点自己的测试：接着把这个功能点做完")
    say("  4. 失败的是别的测试：只改让它消失的地方，不加新功能")
    say("  5. 全部通过：接着做 plan 里下一个没做完的功能点")
    say("重跑时又卡住：不要再试第三次，按查问题的步骤找原因，或等用户。")
    return 0


def _brief_problems(path: Path) -> List[str]:
    if not path.is_file():
        return ["还没有需求简报 %s" % path.name]
    text = path.read_text(encoding="utf-8")
    problems = []
    if PLACEHOLDER in text:
        problems.append("需求简报里还有「<待填」")
    for word in ("问题", "成功标准", "非目标"):
        if not re.search(r"^#{1,3} .*%s" % word, text, re.MULTILINE):
            problems.append("需求简报缺「%s」一节" % word)
    return problems


def _research_problems(paths: Dict[str, Path]) -> List[str]:
    problems = []
    if not paths["meta"].is_file():
        return ["还没有调研台账 meta.md"]
    marks = re.findall(r"^- \[(.)\] S(\d)\b", paths["meta"].read_text(encoding="utf-8"), re.MULTILINE)
    seen = {int(number) for _, number in marks}
    missing = [number for number in range(9) if number not in seen]
    if missing:
        problems.append("调研台账缺 %s" % "、".join("S%d" % number for number in missing))
    for mark, number in marks:
        if mark == " ":
            problems.append("S%s 还没做" % number)
        elif mark == "!":
            problems.append("S%s 受阻，先解决或报告用户" % number)
        elif mark not in ("x", "-"):
            problems.append("S%s 的状态标记不认识：[%s]" % (number, mark))
    if not paths["proposal"].is_file():
        problems.append("还没有方案书 proposal.md")
    elif not re.search(
        r"^[\s\-*]*Verdict:\s*`?(ADOPT|SELECTIVE_ADOPT|DO_NOT_ADOPT)`?\s*$",
        paths["proposal"].read_text(encoding="utf-8"),
        re.MULTILINE,
    ):
        problems.append("方案书里要有单独一行 Verdict:，值只能是 ADOPT、SELECTIVE_ADOPT、DO_NOT_ADOPT 之一")
    return problems


def _plan_problems(root: Path, cfg: Dict[str, Any], item: Dict[str, Any]) -> List[str]:
    problems = []
    kinds = []
    for plan_id in item.get("plans") or []:
        path = find_plan(root, cfg, plan_id)
        if path is None:
            problems.append("登记的 plan 找不到：%s" % plan_id)
            continue
        errors, _, kind = lint_plan(path, root, cfg)
        kinds.append(kind)
        if errors:
            problems.append("%s 没通过 check-plan（%d 条必须改）" % (path.name, len(errors)))
        if in_pending(root, cfg, path):
            problems.append("%s 还在 pending/，先 activate-plan" % path.name)
    size = item.get("size")
    if size == "M" and not kinds:
        problems.append("M 级至少要有一份 plan（new-plan --kind single --topic %s）" % item["topic"])
    if size == "L":
        if "master" not in kinds:
            problems.append("L 级要有一份主规划（new-plan --kind master --topic %s）" % item["topic"])
        if "sub" not in kinds:
            problems.append("L 级至少要有一份已起草的子规划（new-plan --kind sub --parent … --topic %s）" % item["topic"])
    if not item["models"].get("impl"):
        problems.append("还没记录用户指定的实施模型（models --topic %s --impl \"…\"）" % item["topic"])
    return problems


def _run_gate_command(root: Path, command: str, timeout: int) -> Dict[str, Any]:
    started = _dt.datetime.now()
    try:
        completed = subprocess.run(
            command,
            shell=True,
            cwd=str(root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        code = completed.returncode
        output = (completed.stdout or "") + (completed.stderr or "")
    except subprocess.TimeoutExpired as exc:
        code = 124
        output = (exc.stdout or "") if isinstance(exc.stdout, str) else ""
        output += "\n[超过 %d 秒，已终止]" % timeout
    seconds = (_dt.datetime.now() - started).total_seconds()
    tail = [line for line in output.splitlines() if line.strip()][-20:]
    return {"command": command, "exit_code": code, "seconds": round(seconds, 1), "tail": tail, "at": now_iso()}


def cmd_advance(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    item = load_item(root, args.topic)
    stage = item["stage"]
    if stage in ("done", "abandoned"):
        raise Stop("工作项「%s」%s，不能再推进。" % (args.topic, STAGE_LABEL[stage]))
    if args.abandon:
        item["stage"] = "abandoned"
        item["history"].append({"from": stage, "to": "abandoned", "at": now_iso(), "note": args.abandon})
        save_item(root, item)
        say("工作项「%s」已标记为放弃：%s" % (args.topic, args.abandon))
        return 0
    paths = research_paths(root, cfg, args.topic)
    problems: List[str] = []
    note = args.note or ""

    if stage == "clarify":
        problems = _brief_problems(paths["brief"])
    elif stage == "research":
        if args.skip:
            item["skipped"]["research"] = args.skip
            note = "跳过调研：%s" % args.skip
        else:
            problems = _research_problems(paths)
    elif stage == "plan":
        problems = _plan_problems(root, cfg, item)
    elif stage == "build":
        problems = _plan_problems(root, cfg, item)
        require_git(root)
        tracked_dirty = [line for line in dirty_lines(root) if not line.startswith("??")]
        if tracked_dirty and not args.allow_dirty:
            problems.append(
                "还有 %d 处已跟踪文件没提交。属于这个工作项就先提交；无关就加 --allow-dirty \"原因\"" % len(tracked_dirty)
            )
        elif tracked_dirty:
            item["evidence"]["allow_dirty"] = args.allow_dirty
        for plan_id in item.get("plans") or []:
            path = find_plan(root, cfg, plan_id)
            if path is None:
                continue
            _, _, kind = lint_plan(path, root, cfg)
            if kind == "master":
                continue
            shas = plan_commits(root, plan_id)
            if not shas:
                problems.append("%s 还没有任何带 Plan-Id 的提交" % plan_id)
            bad = [sha[:10] for sha in shas if check_message(commit_message_of(root, sha), cfg)[0]]
            if bad:
                problems.append("%s 有 %d 个提交说明格式不对：%s" % (plan_id, len(bad), "、".join(bad)))
        command = args.run or cfg.get("test_command") or ""
        if not command:
            problems.append("没有给测试命令。加 --run \"<整套测试的命令>\"，脚本会实际执行并记录结果")
        if not problems:
            say("正在执行：%s" % command)
            result = _run_gate_command(root, command, args.timeout)
            item["evidence"]["tests"] = result
            for line in result["tail"]:
                say("  | %s" % line)
            if result["exit_code"] != 0:
                save_item(root, item)
                problems.append("测试命令退出码是 %d，不能进入上线阶段" % result["exit_code"])
            else:
                note = "测试通过：%s（%.1f 秒）" % (command, result["seconds"])
    elif stage == "ship":
        if not args.outcome:
            problems.append("加 --outcome %s 说明最后怎么处理的" % "|".join(OUTCOMES))
        if not note:
            problems.append("加 --note 写证据：合并后的测试结果、PR 链接、版本号、部署后的检查结果")
        if not problems:
            item["evidence"]["ship"] = {"outcome": args.outcome, "note": note, "at": now_iso()}
            note = "%s：%s" % (args.outcome, note)
    elif stage == "learn":
        if args.skip:
            item["skipped"]["learn"] = args.skip
            note = "跳过模块总结：%s%s" % (args.skip, "；%s" % note if note else "")
        elif not note:
            problems.append("加 --note 写更新了哪些模块总结、归档了哪些 plan；确实不需要就用 --skip \"原因\"")

    if problems:
        say("工作项「%s」还不能离开「%s」：" % (args.topic, STAGE_LABEL[stage]))
        for line in problems:
            say("  - %s" % line)
        return 2
    next_stage = STAGES[STAGES.index(stage) + 1]
    item["stage"] = next_stage
    item["history"].append({"from": stage, "to": next_stage, "at": now_iso(), "note": note})
    save_item(root, item)
    say("工作项「%s」：%s → %s" % (args.topic, STAGE_LABEL[stage], STAGE_LABEL[next_stage]))
    say("下一步：" + _next_text(root, cfg, item))
    if next_stage == "done" and ledger_dirty(root):
        say("台账有更新。把 %s/ 下的改动单独用一个 chore 提交，不要和功能代码混在一起。" % STATE_DIRNAME)
    return 0


def _next_text(root: Path, cfg: Dict[str, Any], item: Dict[str, Any]) -> str:
    paths = research_paths(root, cfg, item["topic"])
    text = STAGE_NEXT[item["stage"]].format(
        brief=rel(root, paths["brief"]), meta=rel(root, paths["meta"]), proposal=rel(root, paths["proposal"])
    )
    if item["stage"] == "plan" and item.get("size") == "S":
        text = "S 级不强制写 plan。问用户实施模型并用 models --impl 记下，然后直接 advance。"
    return text


def cmd_status(args: argparse.Namespace) -> int:
    root = find_root(args.repo)
    cfg = load_config(root)
    say("仓库：%s" % root)
    if not (state_dir(root) / "config.json").is_file():
        say("还没有初始化。先运行 init（会写 %s/config.json）。" % STATE_DIRNAME)
    freeze = local_dir(root) / "freeze.json"
    if freeze.is_file():
        record = read_json(freeze)
        say("有一条冻结记录（%s，任务：%s）。先运行 resume，别的都往后放。" % (record.get("at", ""), record.get("task", "")))
    if is_git_repo(root):
        dirty = dirty_lines(root)
        tracked = [line for line in dirty if not line.startswith("??")]
        _, branch = git(root, "rev-parse", "--abbrev-ref", "HEAD")
        say("分支 %s；已跟踪文件有 %d 处未提交，另有 %d 个未跟踪文件。" % (branch.strip(), len(tracked), len(dirty) - len(tracked)))
        pending_ledger = ledger_dirty(root)
        if pending_ledger:
            say(
                "%s/ 里另有 %d 处没提交（配置和台账，上面的数字不含它们）。单独用一个 chore 提交。"
                % (STATE_DIRNAME, len(pending_ledger))
            )
    else:
        say("这里不是 Git 仓库。阶段 4 之后的命令需要 Git。")
    items = all_items(root)
    if args.topic:
        items = [item for item in items if item["topic"] == args.topic]
        if not items:
            raise Stop("没有叫「%s」的工作项。" % args.topic, "用不带 --topic 的 status 看全部。")
    active = [item for item in items if item.get("stage") not in ("done", "abandoned")]
    if not items:
        say("还没有工作项。M、L 级的新需求从 start --topic <名称> --size M|L 开始；S 级小修不用建。")
        return 0
    for item in active if not args.topic else items:
        say("")
        say("工作项「%s」（%s 级）：%s" % (item["topic"], item.get("size", "?"), STAGE_LABEL[item["stage"]]))
        models = item.get("models") or {}
        if any(models.values()):
            if item.get("size") == "L":
                say(
                    "  模型：主规划 %s｜子规划 %s｜实施 %s"
                    % (models.get("master_plan") or "未指定", models.get("sub_plan") or "未指定", models.get("impl") or "未指定")
                )
            else:
                say("  模型：规划 %s｜实施 %s" % (models.get("sub_plan") or "未指定", models.get("impl") or "未指定"))
        for plan_id in item.get("plans") or []:
            path = find_plan(root, cfg, plan_id)
            if path is None:
                say("  plan %s：文件找不到" % plan_id)
                continue
            where = "pending" if in_pending(root, cfg, path) else "已激活"
            count = len(plan_commits(root, plan_id)) if is_git_repo(root) else 0
            say("  plan %s：%s，%d 个提交" % (plan_id, where, count))
        for key, reason in (item.get("skipped") or {}).items():
            say("  跳过了 %s：%s" % (key, reason))
        say("  下一步：" + _next_text(root, cfg, item))
    finished = len(items) - len(active)
    if finished and not args.topic:
        say("")
        say("另有 %d 个工作项已完成或已放弃。" % finished)
    return 0


# --------------------------------------------------------------------------
# Self-test
# --------------------------------------------------------------------------


def _call(argv: Sequence[str]) -> Tuple[int, str]:
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer), contextlib.redirect_stderr(buffer):
        code = main(list(argv), _configure=False)
    return code, buffer.getvalue()


def _fill_placeholders(path: Path, extra: str = "") -> None:
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"<待填[^>]*>", "已写明的内容，测试 `tests/test_demo.py::test_demo`", text)
    path.write_text(text + extra, encoding="utf-8")


GOOD_MESSAGE = """feat(demo): add greeting helper

## What & Why
Add a greeting helper so the demo can say hello.

## Requirements
- FR-1: greet(name) returns a greeting.
- AC-1: tests/test_demo.py::test_greet passes.

Plan-Id: 2026-01-02-demo-single
Plan-File: docs/plans/2026-01-02-demo-single.plan.md
Plan-Model: Model P
Impl-Model: Model I
Made-with: Tester
"""


def cmd_self_test(args: argparse.Namespace) -> int:
    results: List[Tuple[bool, str]] = []

    def check(ok: bool, label: str, detail: str = "") -> None:
        results.append((bool(ok), label if ok or not detail else "%s —— %s" % (label, detail.strip()[-300:])))

    cfg = dict(DEFAULT_CONFIG, signer="Tester")
    errors, _ = check_message(GOOD_MESSAGE, cfg)
    check(not errors, "规范的提交说明通过校验", "；".join(errors))
    bad_cases = [
        ("中文标题被拒绝", GOOD_MESSAGE.replace("add greeting helper", "新增问候"), "英文"),
        ("缺 Impl-Model 被拒绝", GOOD_MESSAGE.replace("Impl-Model: Model I\n", ""), "Impl-Model"),
        ("占位的模型名被拒绝", GOOD_MESSAGE.replace("Model I", "TBD"), "占位词"),
        ("AI 署名被拒绝", GOOD_MESSAGE.replace("Made-with: Tester", "Co-authored-by: Cursor <a@b.c>\nMade-with: Tester"), "AI 工具"),
        ("白名单外的 trailer 被拒绝", GOOD_MESSAGE.replace("Made-with: Tester", "Reviewed-by: X\nMade-with: Tester"), "白名单"),
        ("trailer 顺序错被拒绝", GOOD_MESSAGE.replace("Plan-Model: Model P\nImpl-Model: Model I", "Impl-Model: Model I\nPlan-Model: Model P"), "顺序"),
        ("Plan-Id 与文件名不符被拒绝", GOOD_MESSAGE.replace("Plan-Id: 2026-01-02-demo-single", "Plan-Id: other"), "对不上"),
        ("缺 Requirements 被拒绝", GOOD_MESSAGE.replace("## Requirements\n", ""), "Requirements"),
        ("AC 编号不连续被拒绝", GOOD_MESSAGE.replace("- AC-1:", "- AC-2:"), "连续"),
        ("缺署名行被拒绝", GOOD_MESSAGE.replace("Made-with: Tester\n", ""), "Made-with"),
        ("疑似密钥被拒绝", GOOD_MESSAGE.replace("say hello.", "say hello with sk-" + "a" * 24 + "."), "疑似密钥"),
    ]
    for label, message, needle in bad_cases:
        found, _ = check_message(message, cfg)
        check(any(needle in line for line in found), label, "；".join(found) or "没有报错")
    lite = "fix(demo): handle empty name\n\nImpl-Model: Model I\nMade-with: Tester\n"
    check(not check_message(lite, cfg, lite=True)[0], "--lite 只要标题和 trailer")
    check(bool(check_message(lite, cfg, lite=False)[0]), "非 lite 模式下只有标题会被拒绝")

    if shutil.which("git") is None:
        check(False, "需要 git 才能完成自检", "没有找到 git 命令")
    else:
        with tempfile.TemporaryDirectory(prefix="rdflow-selftest-") as tmp:
            _self_test_repo(Path(tmp), check)

    _self_test_skill_files(check)

    failed = [label for ok, label in results if not ok]
    for ok, label in results:
        say("%s %s" % ("通过" if ok else "失败", label))
    say("")
    say("自检 %d 项，失败 %d 项。" % (len(results), len(failed)))
    if failed:
        say("有失败项就不要发布这个技能。")
        return 1
    return 0


def _self_test_repo(root: Path, check: Any) -> None:
    repo = ["--repo", str(root)]
    git(root, "init", "-q")
    git(root, "config", "user.name", "Tester")
    git(root, "config", "user.email", "tester@example.com")
    git(root, "config", "commit.gpgsign", "false")
    (root / "README.md").write_text("demo\n", encoding="utf-8")
    git(root, "add", "README.md")
    git(root, "commit", "-q", "-m", "chore: init")

    code, out = _call(["init", "--plans-dir", "docs/plans"] + repo)
    check(code == 0 and (root / ".rdflow" / "config.json").is_file(), "init 写入配置", out)
    code, out = _call(["init"] + repo)
    check(code == 2, "init 不覆盖已有配置", out)
    code, out = _call(["start", "--topic", "demo", "--size", "M"] + repo)
    brief = root / "research" / "demo" / "brief.md"
    check(code == 0 and brief.is_file(), "start 建立工作项和需求简报", out)
    code, out = _call(["advance", "--topic", "demo"] + repo)
    check(code == 2 and "待填" in out, "需求简报没写完时不能离开澄清阶段", out)
    _fill_placeholders(brief)
    code, out = _call(["advance", "--topic", "demo"] + repo)
    check(code == 0, "需求简报写完后进入调研阶段", out)
    code, out = _call(["advance", "--topic", "demo"] + repo)
    check(code == 2, "没有调研台账时不能离开调研阶段", out)
    code, out = _call(["advance", "--topic", "demo", "--skip", "原因清楚的内部改动"] + repo)
    check(code == 0, "写明原因可以跳过调研", out)

    code, out = _call(["new-plan", "--kind", "single", "--name", "demo-single", "--topic", "demo", "--date", "2026-01-02"] + repo)
    check(code == 2 and "用户" in out, "不给规划模型时 new-plan 拒绝", out)
    code, out = _call(
        ["new-plan", "--kind", "single", "--name", "demo-single", "--topic", "demo", "--date", "2026-01-02", "--plan-model", "Model P"]
        + repo
    )
    plan = root / "docs" / "plans" / "pending" / "2026-01-02-demo-single.plan.md"
    check(code == 0 and plan.is_file(), "new-plan 在 pending/ 生成 plan", out)
    code, out = _call(["check-plan", str(plan)] + repo)
    check(code == 2, "模板没写完时 check-plan 不通过", out)
    code, out = _call(["activate-plan", str(plan)] + repo)
    check(code == 2, "没通过校验的 plan 不能激活", out)
    _fill_placeholders(plan)
    code, out = _call(["check-plan", str(plan)] + repo)
    check(code == 0, "写完后 check-plan 通过", out)
    code, out = _call(["advance", "--topic", "demo"] + repo)
    check(code == 2 and "pending" in out and "实施模型" in out, "plan 没激活、实施模型没记录时不能开工", out)
    code, out = _call(["models", "--topic", "demo", "--impl", "TBD"] + repo)
    check(code == 2, "models 拒绝占位的模型名", out)
    _call(["models", "--topic", "demo", "--sub-plan", "Model P", "--impl", "Model I"] + repo)
    code, out = _call(["activate-plan", str(plan)] + repo)
    active = root / "docs" / "plans" / "2026-01-02-demo-single.plan.md"
    check(code == 0 and active.is_file() and not plan.exists(), "activate-plan 把 plan 移出 pending/", out)
    code, out = _call(["advance", "--topic", "demo"] + repo)
    check(code == 0, "规划齐备后进入实施阶段", out)

    for kind, name, extra in (("master", "demo-master", []), ("sub", "demo-sub", ["--parent", "2026-01-02-demo-master"])):
        code, out = _call(["new-plan", "--kind", kind, "--name", name, "--date", "2026-01-02", "--plan-model", "Model P"] + extra + repo)
        path = root / "docs" / "plans" / "pending" / ("2026-01-02-%s.plan.md" % name)
        if path.is_file():
            _fill_placeholders(path, "\n子规划文件：`2026-01-02-demo-sub.plan.md`\n" if kind == "master" else "")
        code2, out2 = _call(["check-plan", str(path)] + repo)
        check(code == 0 and code2 == 0, "%s 模板写完后能通过 check-plan" % kind, out + out2)
    code, out = _call(["new-plan", "--kind", "sub", "--name", "orphan", "--plan-model", "Model P"] + repo)
    check(code == 2, "子规划不指明主规划时拒绝", out)
    code, out = _call(["link-plan", "2026-01-02-demo-sub", "--topic", "demo"] + repo)
    code2, out2 = _call(["link-plan", "2026-01-02-demo-sub", "--topic", "demo", "--remove"] + repo)
    check(code == 0 and code2 == 0, "link-plan 能登记和取消登记已有的 plan", out + out2)

    (root / "demo.py").write_text("def greet(name):\n    return 'hello ' + name\n", encoding="utf-8")
    common = ["--type", "feat", "--scope", "demo", "--desc", "add greeting helper"]
    code, out = _call(["commit-msg"] + common + ["--why", "Add a helper.", "--fr", "greet works", "--ac", "test passes"] + repo)
    check(code == 2 and "实施模型" in out and "预览" in out, "不给实施模型时 commit-msg 只给预览、不写草稿", out)
    check(not (root / ".rdflow" / "local" / "COMMIT_MSG").exists(), "缺实施模型时没有留下草稿文件")
    code, out = _call(
        ["commit-msg"] + common + ["--why", "Add a helper.", "--fr", "greet works", "--ac", "test passes", "--impl-model", "Model I", "--plan", "2026-01-02-demo-single"] + repo
    )
    draft = root / ".rdflow" / "local" / "COMMIT_MSG"
    check(code == 0 and draft.is_file() and "Plan-Model: Model P" in out, "commit-msg 生成草稿并从 plan 读出规划模型", out)
    code, out = _call(["check-commit", "--file", str(draft)] + repo)
    check(code == 0, "生成的草稿通过 check-commit", out)
    code, out = _call(["status"] + repo)
    check(code == 0 and ".rdflow/ 里另有" in out, "status 提醒配置和台账还没提交", out)
    git(root, "add", ".rdflow/config.json", ".rdflow/.gitignore", ".rdflow/items")
    git(root, "commit", "-q", "-m", "chore: track rdflow config and ledger")
    git(root, "add", "demo.py", "docs", "research")
    code, _ = git(root, "commit", "-q", "--cleanup=whitespace", "-F", str(draft))
    _, body = git(root, "log", "-1", "--format=%B")
    check(code == 0 and "## Requirements" in body, "git commit 保留 ## 开头的段落", body)
    code, out = _call(["check-commit", "--plan", "2026-01-02-demo-single"] + repo)
    check(code == 0, "按 Plan-Id 聚合检查提交", out)
    code, out = _call(["trace", "--plan", "2026-01-02-demo-single"] + repo)
    check(code == 0 and "demo.py" in out and "FR-1" in out, "trace 列出提交、需求和文件", out)
    code, out = _call(["check-commit", "--rev", "HEAD~2"] + repo)
    check(code == 2, "不合格式的旧提交会被指出", out)

    (root / "demo.py").write_text("def greet(name):\n    return 'hi ' + name\n", encoding="utf-8")
    code, out = _call(
        ["freeze", "--task", "FR-1 改问候语", "--state", "red", "--reason", "终端没有输出", "--next", "重跑 pytest", "--cmd", "pytest -q"] + repo
    )
    check(code == 0 and (root / ".rdflow" / "local" / "freeze.json").is_file(), "freeze 写下现场", out)
    code, out = _call(["freeze", "--task", "x", "--reason", "y", "--next", "z"] + repo)
    check(code == 2, "已有冻结记录时不覆盖", out)
    code, out = _call(["status"] + repo)
    check(code == 0 and "冻结记录" in out, "status 先提示冻结记录", out)
    code, out = _call(["resume"] + repo)
    check(code == 0 and "一致" in out, "现场没变时 resume 报告一致", out)
    (root / "extra.py").write_text("x = 1\n", encoding="utf-8")
    code, out = _call(["resume"] + repo)
    check(code == 0 and "extra.py" in out, "resume 指出冻结后多出来的改动", out)
    (root / "extra.py").unlink()
    (root / "demo.py").write_text("def greet(name):\n    return 'hey ' + name\n", encoding="utf-8")
    code, out = _call(["resume"] + repo)
    check(code == 0 and "内容和冻结时不一样" in out, "resume 指出已改动文件的内容又变了", out)
    code, out = _call(["resume", "--done"] + repo)
    check(code == 0 and not (root / ".rdflow" / "local" / "freeze.json").exists(), "resume --done 归档冻结记录", out)

    code, out = _call(["advance", "--topic", "demo", "--run", "git --version"] + repo)
    check(code == 2 and "没提交" in out, "有未提交改动时不能进入上线阶段", out)
    git(root, "checkout", "--", "demo.py")
    code, out = _call(["advance", "--topic", "demo"] + repo)
    check(code == 2 and "测试命令" in out, "不给测试命令时不能进入上线阶段", out)
    code, out = _call(["advance", "--topic", "demo", "--run", "git no-such-subcommand"] + repo)
    check(code == 2 and "退出码" in out, "测试命令失败时不能进入上线阶段", out)
    code, out = _call(["advance", "--topic", "demo", "--run", "git --version"] + repo)
    check(code == 0, "测试命令真的跑过并成功才进入上线阶段", out)
    code, out = _call(["advance", "--topic", "demo"] + repo)
    check(code == 2, "上线阶段要写结果和证据", out)
    code, out = _call(["advance", "--topic", "demo", "--outcome", "merged", "--note", "合并后测试通过"] + repo)
    check(code == 0, "写明结果和证据后进入沉淀阶段", out)
    code, out = _call(["advance", "--topic", "demo", "--note", "更新了 demo 模块总结"] + repo)
    check(code == 0, "沉淀完成后工作项结束", out)
    code, out = _call(["status", "--topic", "demo"] + repo)
    check(code == 0 and "已完成" in out, "status 显示已完成", out)


def _self_test_skill_files(check: Any) -> None:
    skill = SKILL_DIR / "SKILL.md"
    try:
        text = skill.read_text(encoding="utf-8")
    except OSError as exc:
        check(False, "能读到 SKILL.md", str(exc))
        return
    front = text[4 : text.find("\n---\n", 4)] if text.startswith("---\n") else ""
    versions = re.findall(r"^\s*version:\s*\"?([0-9][^\"\n]*)\"?\s*$", front, re.MULTILINE)
    check(len(versions) == 2 and versions[0] == versions[1], "SKILL.md 头部两个版本号一致", str(versions))
    for key in ("name", "slug", "displayName", "description", "license"):
        check(bool(re.search(r"^%s:\s*\S" % key, front, re.MULTILINE)), "SKILL.md 头部有 %s" % key)
    documents = [skill] + sorted((SKILL_DIR / "references").glob("*.md"))
    for document in documents:
        body = document.read_text(encoding="utf-8")
        for target in re.findall(r"\]\(((?:references|templates|scripts)/[^)#\s]+|[\w\-]+\.md)\)", body):
            base = SKILL_DIR if target.startswith(("references/", "templates/", "scripts/")) else document.parent
            check((base / target).is_file(), "%s 里的链接 %s 存在" % (document.name, target))
        check("/Users/" not in body and "C:\\Users\\" not in body, "%s 里没有个人电脑上的绝对路径" % document.name)
    parser = build_parser()
    for name in sorted(_subcommands(parser)):
        check(name in text, "SKILL.md 提到了子命令 %s" % name)
    for name in ("brief.md", "research-meta.md", "master.plan.md", "sub.plan.md"):
        check((TEMPLATES / name).is_file(), "模板 %s 存在" % name)
    scanner = SKILL_DIR / "scripts" / "scan_changes.py"
    if scanner.is_file():
        code, _ = run([sys.executable, str(scanner), "--help"], SKILL_DIR)
        check(code == 0, "scan_changes.py --help 能运行")
    else:
        check(False, "scripts/scan_changes.py 存在")


def _subcommands(parser: argparse.ArgumentParser) -> List[str]:
    for action in parser._actions:  # noqa: SLF001 - argparse has no public accessor
        if isinstance(action, argparse._SubParsersAction):  # noqa: SLF001
            return list(action.choices.keys())
    return []


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="rd_flow.py",
        description="研发全链路助手：阶段台账、plan 校验、提交说明、冻结与续跑。不推送、不部署、不改写 Git 历史。",
    )
    sub = parser.add_subparsers(dest="command", metavar="<命令>")

    def add(name: str, help_text: str, handler: Any) -> argparse.ArgumentParser:
        child = sub.add_parser(name, help=help_text, description=help_text)
        child.add_argument("--repo", help="仓库路径，默认当前目录所在的 Git 仓库")
        child.set_defaults(handler=handler)
        return child

    child = add("init", "写入本仓库的约定：规划目录、调研目录、提交署名", cmd_init)
    child.add_argument("--plans-dir", help="规划目录。默认有 .cursor/ 时用 .cursor/plans，否则 docs/plans")
    child.add_argument("--research-dir", help="调研目录，默认 research")
    child.add_argument("--summaries-dir", help="模块总结目录，默认 code-summaries")
    child.add_argument("--signer", help="提交末尾 Made-with 的署名，默认取 git config user.name；传空串表示不要")
    child.add_argument("--test-command", help="整套测试的默认命令")
    child.add_argument("--force", action="store_true", help="覆盖已有配置")

    child = add("start", "为一个新需求建立工作项和需求简报", cmd_start)
    child.add_argument("--topic", required=True, help="工作项名称，小写字母、数字、横线")
    child.add_argument("--size", required=True, choices=SIZES, help="S 小修 / M 单功能 / L 多栈大特性")
    child.add_argument("--title", help="标题")

    child = add("status", "看现在走到哪一步、下一步做什么", cmd_status)
    child.add_argument("--topic", help="只看某个工作项")

    child = add("models", "记下用户指定的规划模型和实施模型", cmd_models)
    child.add_argument("--topic", required=True)
    child.add_argument("--master-plan", help="写主规划用的模型")
    child.add_argument("--sub-plan", help="写子规划用的模型")
    child.add_argument("--impl", help="实施用的模型")

    child = add("advance", "检查当前阶段的门，通过就进入下一阶段", cmd_advance)
    child.add_argument("--topic", required=True)
    child.add_argument("--skip", help="跳过调研或沉淀的原因")
    child.add_argument("--run", help="实施阶段收尾时要实际执行的整套测试命令")
    child.add_argument("--timeout", type=int, default=1800, help="测试命令的超时秒数，默认 1800")
    child.add_argument("--allow-dirty", help="还有无关的未提交改动时写明原因")
    child.add_argument("--outcome", choices=OUTCOMES, help="上线阶段的处理结果")
    child.add_argument("--note", help="证据或说明")
    child.add_argument("--abandon", help="放弃这个工作项，写明原因")

    child = add("new-plan", "按模板在 pending/ 里起草一份 plan", cmd_new_plan)
    child.add_argument("--kind", required=True, choices=("master", "sub", "single"), help="主规划 / 子规划 / 单份规划")
    child.add_argument("--name", required=True, help="名称，小写字母、数字、横线")
    child.add_argument("--title", help="标题")
    child.add_argument("--plan-model", help="起草这份 plan 的模型，由用户指定")
    child.add_argument("--impl-model", help="用户指定的实施模型；没定就不传")
    child.add_argument("--parent", help="子规划所属的主规划（路径或 Plan-Id）")
    child.add_argument("--topic", help="登记到哪个工作项")
    child.add_argument("--date", help="文件名里的日期，默认今天")

    child = add("link-plan", "把已有的 plan 登记到工作项，或取消登记", cmd_link_plan)
    child.add_argument("plan", help="plan 路径或 Plan-Id")
    child.add_argument("--topic", required=True)
    child.add_argument("--remove", action="store_true", help="取消登记，不删文件")

    child = add("check-plan", "校验 plan 是否写到了可以直接实施的程度", cmd_check_plan)
    child.add_argument("plans", nargs="+", help="plan 路径或 Plan-Id")

    child = add("activate-plan", "开始实施前把 plan 从 pending/ 移到规划根目录", cmd_activate_plan)
    child.add_argument("plan", help="plan 路径或 Plan-Id")

    child = add("commit-msg", "生成并校验一条提交说明，写成草稿，不提交", cmd_commit_msg)
    child.add_argument("--type", required=True, choices=COMMIT_TYPES.split("|"))
    child.add_argument("--scope", help="模块名")
    child.add_argument("--desc", required=True, help="英文标题描述")
    child.add_argument("--why", action="append", default=[], help="What & Why 的一行，可重复")
    child.add_argument("--fr", action="append", default=[], help="一条功能性需求，可重复")
    child.add_argument("--nfr", action="append", default=[], help="一条非功能性需求，可重复")
    child.add_argument("--ac", action="append", default=[], help="一条验收条件，可重复")
    child.add_argument("--plan", action="append", default=[], help="对应的 plan（路径或 Plan-Id），可重复")
    child.add_argument("--plan-model", help="规划模型；不传时从 plan 的 Planned-with 读取")
    child.add_argument("--impl-model", help="实施模型，由用户提供")
    child.add_argument("--lite", action="store_true", help="只要标题行和 trailer")
    child.add_argument("--out", help="草稿路径，默认 .rdflow/local/COMMIT_MSG")

    child = add("check-commit", "校验提交说明的格式", cmd_check_commit)
    child.add_argument("--file", help="检查一个草稿文件")
    child.add_argument("--rev", help="检查一个提交，默认 HEAD")
    child.add_argument("--range", help="检查一段提交，如 main..HEAD")
    child.add_argument("--plan", help="检查某份 plan 名下的全部提交")
    child.add_argument("--lite", action="store_true", help="按只有标题和 trailer 的格式检查")

    child = add("trace", "列出某份 plan 名下的提交、需求条目和文件", cmd_trace)
    child.add_argument("--plan", required=True, help="plan 路径或 Plan-Id")
    child.add_argument("--all", action="store_true", help="在所有分支里找")

    child = add("freeze", "终端卡住、断网、要换会话时，先把现场记下来", cmd_freeze)
    child.add_argument("--task", required=True, help="正在做的功能点")
    child.add_argument("--reason", required=True, help="为什么停")
    child.add_argument("--next", required=True, help="回来后第一件事")
    child.add_argument("--state", choices=("red", "green", "unknown"), default="unknown", help="测试状态")
    child.add_argument("--cmd", help="最后一条命令")
    child.add_argument("--plan", help="正在实施的 plan")
    child.add_argument("--topic", help="所属工作项")
    child.add_argument("--force", action="store_true", help="替换已有的冻结记录")

    child = add("resume", "读出冻结记录，对比现场有没有变", cmd_resume)
    child.add_argument("--done", action="store_true", help="基线确认后归档冻结记录")

    add("self-test", "离线自检：流程门、提交格式、技能文件一致性", cmd_self_test)
    return parser


def main(argv: Optional[Sequence[str]] = None, _configure: bool = True) -> int:
    if _configure:
        configure_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "handler", None):
        parser.print_help()
        return 2
    try:
        return int(args.handler(args))
    except Stop as stop:
        print("没有完成：%s" % stop.message, file=sys.stderr)
        if stop.next_step:
            print("下一步：%s" % stop.next_step, file=sys.stderr)
        return stop.code


if __name__ == "__main__":
    sys.exit(main())
