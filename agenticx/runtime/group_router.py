#!/usr/bin/env python3
"""Group-chat routing engine for WeChat-style multi-agent conversations.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import mimetypes
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncGenerator, Callable, Dict, List, Mapping, Sequence

_log = logging.getLogger(__name__)

from agenticx.avatar.registry import AvatarRegistry
from agenticx.cli.agent_tools import STUDIO_TOOLS
from agenticx.cli.studio import StudioSession
from agenticx.llms.vision import is_vision_capable
from agenticx.runtime import AgentRuntime
from agenticx.runtime import AsyncClarifyGate, AsyncConfirmGate, ConfirmGate
from agenticx.runtime.events import EventType
from agenticx.runtime.group_context import GroupChatContext
from agenticx.runtime.group_facts import (
    GroupExecutionFacts,
    build_group_execution_facts,
    changed_artifact_paths,
    format_zero_exec_fallback,
    render_facts_block,
    scan_artifact_snapshot,
)
from agenticx.runtime.harden_flags import (
    group_intent_max_tokens,
    group_meta_reply_max_tokens,
    group_open_floor_enabled,
    group_open_floor_max_speakers,
)
from agenticx.runtime.prompts.current_time import build_current_time_block
from agenticx.runtime.prompts.meta_agent import (
    _build_context_files_block,
    _build_web_search_capability_block,
)
from agenticx.branding import DEFAULT_META_PRODUCT_LABEL, LEGACY_META_LABELS
from agenticx.llms.typesafe_client import TypesafeHttpError, TypesafeTimeout, system_one
from agenticx.llms.typesafe_config import (
    clamp_soft_timeout_sec,
    load_typesafe_settings,
    resolve_typesafe_api_key,
)
from agenticx.runtime.jev_intent import (
    build_group_routing_questions,
    build_group_routing_state,
    ensure_meta_member,
    format_jev_content_line,
    map_jev_to_intent,
)

META_LEADER_AGENT_ID = "__meta__"
META_LEADER_NAME = "组长"
JEV_AGENT_ID = "__jev__"
JEV_AGENT_NAME = "Jev"
# Shown when the meta PM completion comes back with no visible content.
# Must NOT read like a progress report: an empty completion is a model/runtime
# condition, not a statement about project status.
_META_EMPTY_REPLY_NOTICE = (
    "这轮我没有产出内容（模型回复长度上限可能被推理占满）。"
    "请再发一次，或直接 @ 对应成员派活，例如「@程基岩 先搭一个能飞能撞的原型」。"
)
_GROUP_CONTROL_PLANE_CONTRACT = (
    "## 群聊控制面答复\n"
    "- 默认 1–3 句：先结论，再给产物或下一步；不要复述其他成员。\n"
    "- 没有独特增量且未被用户点名时，内部输出 __SKIP__。\n"
    "- 工具过程由系统状态卡展示，正文不要写“正在调用工具 / 已回答 / 等待追问”。\n"
    "- 未实际调用 web_search 时，禁止声称已经上网检索或「查了一圈 / 搜了多个来源」。\n"
    "- 长代码、长报告、详细表格优先写入群工作区，最终只给摘要和产物；用户明确要求全文贴群时例外。\n"
    "- 本轮结束时直接给出结论，不要在正文写出 FINAL 或 __SKIP__。\n"
    "- 禁止以“稍等 / 等我回复 / 我去处理”结束本轮。\n"
)
_TRAILING_FINAL_RE = re.compile(
    r"(?:(?:\s+|(?<=[。．.！!？?]))(?:\*\*)?FINAL(?:\*\*)?\.?)+$",
    re.IGNORECASE,
)


def _append_context_files_block(prompt: str, session: Any) -> str:
    """Append hydrated context_files to a group prompt. Skip empty/(none)."""
    try:
        block = _build_context_files_block(session)
    except Exception:
        return prompt
    if not block or "context_files: (none)" in block:
        return prompt
    return f"{prompt.rstrip()}\n\n{block}"


def _attachments_from_image_inputs(
    items: Sequence[Mapping[str, Any]] | None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for im in items or []:
        if not isinstance(im, Mapping):
            continue
        data_url = str(im.get("data_url") or "").strip()
        if not data_url.startswith("data:image/"):
            continue
        try:
            size_val = int(im.get("size") or 0)
        except (TypeError, ValueError):
            size_val = 0
        out.append(
            {
                "name": str(im.get("name") or "image").strip() or "image",
                "mime_type": str(im.get("mime_type") or "image/png").strip() or "image/png",
                "size": size_val,
                "data_url": data_url,
            }
        )
    return out


def _group_turn_image_blocks(
    user_input: str,
    image_inputs: Sequence[Any],
    history_attachments: Sequence[Any],
) -> list[dict[str, Any]] | None:
    sources: list[Mapping[str, Any]] = [
        item for item in image_inputs if isinstance(item, Mapping)
    ]
    if not sources:
        for item in history_attachments:
            if not isinstance(item, Mapping):
                continue
            data_url = str(item.get("data_url") or "").strip()
            if data_url.startswith("data:image/"):
                sources.append(item)
    blocks: list[dict[str, Any]] = [{"type": "text", "text": str(user_input or "")}]
    for im in sources:
        data_url = str(im.get("data_url") or "").strip()
        if data_url.startswith("data:image/"):
            blocks.append({"type": "image_url", "image_url": {"url": data_url}})
    if len(blocks) <= 1:
        return None
    return blocks


_EXECUTION_TURN_INSTRUCTION = (
    "这是执行请求。你必须在本轮使用必要工具实际推进；结束时只汇报本轮已经发生的事实。\n"
    "禁止以“我去处理 / 稍等 / 等我回复 / 后续给你”结束本轮。不要在正文写出 FINAL。"
)
_DEFERRED_PROMISE_REPLACEMENT = (
    "本轮没有产生实际执行记录，不能让你继续空等。请重试，或明确指定要执行的专家。"
)
_UNVERIFIED_COMPLETION_NOTE = (
    "\n\n（系统核验：本轮没有成功工具结果或产物记录，以上完成状态未被确认。）"
)
_UNVERIFIED_SEARCH_NOTE = (
    "\n\n（系统核验：本轮没有成功的 web_search 结果，以上检索陈述未被确认。）"
)
_ROUTE_SKIP_FALLBACK_INSTRUCTION = (
    "被路由的成员没有提供有效回复。请只根据现有上下文给 1–2 句诚实兜底："
    "能答就直接答；不能答就说明当前缺少什么。不要催成员、不要描述路由过程、不要 @ 人。"
)
# Max @-mention follow-up hops per user turn.
# Can be overridden in ~/.agenticx/config.yaml under group_chat.mention_hops.
_DEFAULT_MENTION_HOPS = 2

# Maximum workers per group team session (maps to WorkforcePattern workers list).
MAX_WORKERS_PER_GROUP = 5
# Maximum subtasks the TaskPlannerAgent may produce.
MAX_DECOMPOSE_SUBTASKS = 10


def _get_mention_hops() -> int:
    """Read group_chat.mention_hops from config.yaml, default 2."""
    try:
        from agenticx.cli.config_manager import ConfigManager
        raw = ConfigManager._load_yaml(ConfigManager.GLOBAL_CONFIG_PATH) or {}
        val = raw.get("group_chat", {}).get("mention_hops")
        if isinstance(val, int) and 1 <= val <= 10:
            return val
    except Exception:
        pass
    return _DEFAULT_MENTION_HOPS


# Keep the module-level name for backward-compat callers that import it directly.
GROUP_MENTION_FOLLOWUP_HOPS = _DEFAULT_MENTION_HOPS


def resolve_studio_session_id(base_session: Any) -> str:
    """Resolve the studio chat UUID from a StudioSession-like object.

    ``StudioSession`` has no ``session_id`` field; the chat handler attaches
    ``_session_id`` / ``_usage_owner_session_id``. Prefer those over a bare
    ``session_id`` attribute (tests / mocks may set the latter).
    """
    for key in ("_session_id", "_usage_owner_session_id", "session_id"):
        val = str(getattr(base_session, key, "") or "").strip()
        if val:
            return val
    return ""


# Heuristic markers that hint a complex multi-step task suitable for Workforce
# task-board orchestration.  We deliberately keep this rule-based (no LLM call)
# so the fast path stays fast: simple questions remain on the single-LLM
# intelligent route.
_MULTISTEP_MARKERS_CN: tuple[str, ...] = (
    "然后",
    "接着",
    "再",
    "之后",
    "先后",
    "并且",
    "同时",
    "并行",
    "分别",
    "逐步",
    "分步",
    "步骤",
    "第一步",
    "第二步",
    "拆分",
    "分解",
    "调研",
    "研究",
)
# Bigram/ordering markers — must contain BOTH halves to count as a step pair.
_MULTISTEP_BIGRAMS_CN: tuple[tuple[str, str], ...] = (
    ("先", "后"),
    ("先", "再"),
    ("一", "二"),
    ("1)", "2)"),
    ("1.", "2."),
    ("1、", "2、"),
)
# Strong markers explicitly imply multi-step orchestration regardless of length.
_MULTISTEP_STRONG_MARKERS_CN: tuple[str, ...] = (
    "步骤",
    "第一步",
    "第二步",
    "拆分",
    "分解",
    "分步",
    "并行",
)
_MULTISTEP_MIN_LENGTH_FOR_WEAK = 20  # Weak markers require some prose around them.

# Open-call markers — phrases where the user is broadcasting a question to the
# group rather than addressing one specific role. When matched and no member is
# explicitly @-mentioned, we prefer Near (the meta leader / project manager)
# to answer first and optionally point to one relevant member, instead of
# silently picking a single member via single-target route_to.
_OPEN_CALL_MARKERS_CN: tuple[str, ...] = (
    "群里谁",
    "谁能",
    "谁来",
    "谁知道",
    "哪位",
    "有人能",
    "有人知道",
    "请问群里",
    "在线的兄弟",
    "在线的同学",
)


def _is_open_call_question(user_input: str) -> bool:
    """Heuristic detector for "broadcast to group" style questions.

    Examples that should match (return True):
        - "群里谁能一句话说下 X 主要干啥的？"
        - "哪位帮我看下 ..."
        - "有人能讲讲 Y 吗？"

    Examples that should NOT match (return False):
        - "@小滴 帮我看下 X"
        - "machi 你觉得 X 怎么样"
        - "X 是什么？"
    """
    text = (user_input or "").strip()
    if not text:
        return False
    for marker in _OPEN_CALL_MARKERS_CN:
        if marker in text:
            return True
    return False


# Explicit "everyone must speak" — not open_floor chitchat (default 2 speakers).
_BROADCAST_ALL_ASK_THRESHOLD = 8
_BROADCAST_ALL_PENDING_PREFIX = "group_broadcast_pending::"
_BROADCAST_ALL_INSTRUCTION = (
    "用户明确要求群里每位成员亲自回答。请用你自己的身份作答，"
    "禁止输出 __SKIP__，不要替其他成员发言。"
)
_BROADCAST_ALL_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"各自.{0,8}(介绍|自我介绍|说|回答|发言)"),
    re.compile(r"(每个人|每位).{0,8}(介绍|回答|说说|说一下|发言)"),
    re.compile(r"(所有人|全员).{0,8}(介绍|回答|说说|说一下|发言|都)"),
    re.compile(r"都(回答|说说|介绍|说一下|发言)"),
    re.compile(r"(逐个|依次|轮流).{0,8}(介绍|说|回答|发言)"),
)
_BROADCAST_ALL_AFFIRMATIONS = frozenset(
    {
        "是",
        "好",
        "行",
        "要",
        "可以",
        "确认",
        "继续",
        "全员",
        "好的",
        "是的",
        "继续吧",
        "全员发言",
        "都介绍",
        "开始",
        "ok",
        "yes",
    }
)


def _is_broadcast_all_request(user_input: str) -> bool:
    """True when the user explicitly asked every member to speak."""
    text = (user_input or "").strip()
    if not text:
        return False
    return any(pattern.search(text) for pattern in _BROADCAST_ALL_PATTERNS)


def _is_broadcast_all_affirmation(user_input: str) -> bool:
    """True for a short confirm after a large-group broadcast ask."""
    text = re.sub(r"[\s，,。！!？?、；;：:]+$", "", (user_input or "").strip())
    if not text:
        return False
    return text.casefold() in _BROADCAST_ALL_AFFIRMATIONS


def _broadcast_all_pending_key(group_id: str) -> str:
    return f"{_BROADCAST_ALL_PENDING_PREFIX}{group_id}"


def _ensure_session_scratchpad(base_session: Any) -> dict[str, Any]:
    pad = getattr(base_session, "scratchpad", None)
    if isinstance(pad, dict):
        return pad
    pad = {}
    try:
        setattr(base_session, "scratchpad", pad)
    except Exception:
        pass
    return pad


_PROGRESS_QUERY_MARKERS_CN = (
    "干活了吗",
    "干了吗",
    "怎么样了",
    "进展",
    "进度",
    "做完了吗",
    "完成了吗",
    "到哪了",
    "什么情况",
    "有结果了吗",
)


def _is_progress_query(user_input: str) -> bool:
    """True when the user is asking for execution progress rather than new work."""
    text = (user_input or "").strip()
    if not text:
        return False
    for marker in _PROGRESS_QUERY_MARKERS_CN:
        if marker in text:
            return True
    return False


def _append_zero_exec_fallback(reply: GroupReply, facts: GroupExecutionFacts) -> GroupReply:
    line = format_zero_exec_fallback(facts)
    body = str(reply.content or "").rstrip()
    if line in body:
        return reply
    reply.content = f"{body}\n{line}" if body else line
    return reply


def _is_complex_multistep_task(user_input: str) -> bool:
    """Heuristic detector for complex multi-step tasks.

    Returns True if the message looks like it should be decomposed into
    subtasks and orchestrated by the Workforce path; False for simple
    questions / chitchat.

    The heuristic is intentionally conservative: false negatives (a complex
    task slipping through to legacy intelligent) are acceptable; false
    positives (a simple question wrongly routed to Workforce) are NOT,
    because they incur token overhead and unnecessary task decomposition.
    """
    text = (user_input or "").strip()
    if not text:
        return False

    # Strong markers fire regardless of length.
    for marker in _MULTISTEP_STRONG_MARKERS_CN:
        if marker in text:
            return True

    # Bigram ordering markers (e.g. "先...后..." / "1)...2)") fire regardless of length.
    for first, second in _MULTISTEP_BIGRAMS_CN:
        idx_first = text.find(first)
        if idx_first == -1:
            continue
        idx_second = text.find(second, idx_first + len(first))
        if idx_second != -1:
            return True

    # Weak markers require some prose to avoid matching short questions
    # like "再来一个" / "然后呢".
    if len(text) < _MULTISTEP_MIN_LENGTH_FOR_WEAK:
        return False
    for marker in _MULTISTEP_MARKERS_CN:
        if marker in text:
            return True
    return False


def _normalize_reply_text(text: str) -> str:
    """Collapse whitespace so 'A  B\\n' and 'A B' compare equal."""
    return " ".join(str(text or "").split())


def _strip_visible_final_marker(text: str) -> str:
    """Drop a trailing control-plane FINAL token so it never reaches the bubble."""
    raw = str(text or "")
    if re.fullmatch(r"(?:\*\*)?FINAL(?:\*\*)?", raw.strip(), flags=re.IGNORECASE):
        return ""
    return _TRAILING_FINAL_RE.sub("", raw).rstrip()


def _looks_like_execution_request(text: str) -> bool:
    """Heuristic: user is asking someone to actually do work this turn."""
    normalized = " ".join(str(text or "").lower().split())
    markers = (
        "帮我做", "去做", "实现", "修改", "修复", "创建", "新建", "写入",
        "保存", "落盘", "运行", "执行", "安装", "下载", "查仓库", "搜索并",
        "生成", "build", "implement", "fix", "create", "write", "run", "install",
    )
    return any(marker in normalized for marker in markers)


def _cited_mention_requires_execution(text: str) -> bool:
    """True when an @-assignment is telling the cited expert to actually do work."""
    raw = str(text or "")
    if _looks_like_execution_request(raw):
        return True
    return bool(re.search(r"`[^`]{8,}`", raw) or re.search(r"```[\s\S]{8,}?```", raw))


def _parse_requires_execution(payload: Mapping[str, Any], user_input: str) -> bool:
    """Honor an explicit JSON bool; otherwise fall back to the heuristic."""
    if not isinstance(payload, Mapping) or "requires_execution" not in payload:
        return _looks_like_execution_request(user_input)
    raw = payload.get("requires_execution")
    if isinstance(raw, bool):
        return raw
    return _looks_like_execution_request(user_input)


def _tool_result_succeeded(data: Mapping[str, Any]) -> bool:
    if data.get("success") is False:
        return False
    if str(data.get("error") or "").strip():
        return False
    return True


def _looks_like_deferred_promise(text: str) -> bool:
    normalized = " ".join(str(text or "").lower().split())
    markers = ("等我回复", "稍等", "我去处理", "后续给你", "完成后告诉你")
    return any(marker in normalized for marker in markers)


def _looks_like_completion_claim(text: str) -> bool:
    normalized = " ".join(str(text or "").lower().split())
    markers = ("已完成", "已修复", "已落地", "已经写入", "done", "completed")
    return any(marker in normalized for marker in markers)


def _looks_like_search_claim(text: str) -> bool:
    normalized = " ".join(str(text or "").lower().split())
    markers = (
        "搜了",
        "搜索了",
        "检索了",
        "查了一圈",
        "搜了一圈",
        "网上搜",
        "上网搜",
        "查了网上",
        "多个来源",
        "中英文多个",
    )
    return any(marker in normalized for marker in markers)


def _apply_execution_evidence_gate(reply: "GroupReply") -> "GroupReply":
    if reply.skipped or str(reply.error or "").strip():
        return reply
    text = str(reply.content or "")
    searched_web = bool(getattr(reply, "successful_web_search", False))
    if _looks_like_search_claim(text) and not searched_web:
        if "检索陈述未被确认" not in text:
            reply.content = text.rstrip() + _UNVERIFIED_SEARCH_NOTE
        return reply
    has_evidence = int(getattr(reply, "successful_tool_results", 0) or 0) > 0 or bool(
        getattr(reply, "artifacts", None)
    )
    if has_evidence:
        return reply
    if _looks_like_deferred_promise(text):
        reply.content = _DEFERRED_PROMISE_REPLACEMENT
        return reply
    if _looks_like_completion_claim(text):
        if "完成状态未被确认" not in text:
            reply.content = text.rstrip() + _UNVERIFIED_COMPLETION_NOTE
        return reply
    return reply


def _is_verbatim_duplicate(text: str, already_spoken: Sequence[str]) -> bool:
    """True when this reply is byte-identical (after whitespace collapse) to a
    reply already emitted in the same user turn.

    Deliberately literal: it only kills copy-paste collisions between two
    members answering the same prompt. Paraphrases are left alone — judging
    semantic overlap needs a model call and would suppress legitimate
    "I agree, and also..." replies.
    """
    norm = _normalize_reply_text(text)
    if not norm:
        return False
    return any(_normalize_reply_text(prev) == norm for prev in already_spoken)

_META_AT_SUFFIX = r"(?=[\s\u3000\u4e00-\u9fff，。！？、：:；;,.!?\[\]（）()【】\"'「」]|$)"


def user_addresses_meta_leader(user_input: str, meta_label: str) -> bool:
    """True if the user is clearly addressing the group coordinator (not only @id)."""
    text = (user_input or "").strip()
    if not text:
        return False
    norm = text.replace("＠", "@")
    low = norm.casefold()
    labels: list[str] = []
    ml = str(meta_label or "").strip()
    if ml:
        labels.append(ml)
    for alias in (META_LEADER_NAME, "meta-agent", "meta agent", *LEGACY_META_LABELS):
        if alias and alias not in labels:
            labels.append(alias)
    for lab in labels:
        l = lab.strip().casefold()
        if not l:
            continue
        at_m = re.search("@" + re.escape(l) + _META_AT_SUFFIX, low, flags=re.IGNORECASE)
        if at_m:
            return True
        if low.startswith(l):
            tail = low[len(l) : len(l) + 1]
            if not tail:
                return True
            if l.isascii() and tail.isascii() and (tail.isalnum() or tail == "_"):
                continue
            return True
        if l.isascii() and len(l) >= 2:
            if re.search(r"(?<![\w])" + re.escape(l) + r"(?![\w])", low, flags=re.IGNORECASE):
                return True
        elif l in low:
            idx = low.find(l)
            before = low[idx - 1] if idx > 0 else " "
            after = low[idx + len(l) : idx + len(l) + 1] if idx >= 0 else ""
            if before.isalnum() and before.isascii():
                continue
            if after and after.isascii() and after.isalnum():
                continue
            return True
    return False


def expand_mentions_with_meta_leader(
    user_input: str,
    mentioned_avatar_ids: Sequence[str],
    meta_label: str,
) -> List[str]:
    out = [str(x).strip() for x in mentioned_avatar_ids if str(x).strip()]
    if META_LEADER_AGENT_ID in out:
        return out
    if user_addresses_meta_leader(user_input, meta_label):
        out.append(META_LEADER_AGENT_ID)
    return out


def _strip_disabled_web_search_tools(tools: Sequence[Dict[str, Any]]) -> list[Dict[str, Any]]:
    kept = [tool for tool in tools if isinstance(tool, dict)]
    try:
        from agenticx.cli.config_manager import ConfigManager

        raw = ConfigManager.get_value("web_search") or {}
        if not isinstance(raw, dict):
            return kept
        enabled = raw.get("enabled", True)
        if isinstance(enabled, str):
            enabled = enabled.strip().lower() in ("1", "true", "yes", "on")
        if bool(enabled):
            return kept
    except Exception:
        return kept
    return [
        tool
        for tool in kept
        if str((tool.get("function") or {}).get("name", "")).strip() != "web_search"
    ]


GROUP_MEMBER_BLOCKED_TOOLS = frozenset({
    "delegate_to_avatar",
    "spawn_subagent",
    "create_avatar",
    "schedule_task",
    "cancel_scheduled_task",
    "list_scheduled_tasks",
    "work_item_upsert",
})


def _group_chat_tools() -> Sequence[Dict[str, Any]]:
    tools = [
        tool
        for tool in STUDIO_TOOLS
        if tool.get("function", {}).get("name") not in GROUP_MEMBER_BLOCKED_TOOLS
    ]
    return _strip_disabled_web_search_tools(tools)


def apply_member_card_overlay(
    *, base_prompt: str, tools: list, card: Any
) -> tuple[str, list]:
    """Apply a project member card over a base prompt and tool list.

    A non-empty card prompt replaces the base prompt. A non-empty card tool
    list filters tools by name; entries without a resolvable name are kept.
    If filtering would leave no tools, the original list is returned.
    """
    if not isinstance(card, dict):
        return base_prompt, tools
    effective_prompt = base_prompt
    card_prompt = card.get("prompt")
    if isinstance(card_prompt, str) and card_prompt.strip():
        effective_prompt = card_prompt
    effective_tools = tools
    card_tools = card.get("tools")
    if isinstance(card_tools, list) and card_tools:
        allowed = {
            name for name in card_tools if isinstance(name, str) and name
        }
        if allowed:

            def _tool_name(tool: Any) -> str | None:
                if isinstance(tool, str):
                    return tool
                if isinstance(tool, dict):
                    fn = tool.get("function")
                    if isinstance(fn, dict):
                        name = fn.get("name")
                        if isinstance(name, str) and name:
                            return name
                return None

            filtered = [
                tool
                for tool in tools
                if _tool_name(tool) is None or _tool_name(tool) in allowed
            ]
            if filtered:
                effective_tools = filtered
    return effective_prompt, effective_tools


def _auto_dispatch_owner_blocked(group_id: str, owner_id: str) -> str:
    try:
        from agenticx.runtime.work_items import get_work_item_store

        return get_work_item_store().dispatch_blocked_reason(group_id, owner_id)
    except Exception:
        return ""



_GROUP_MEMBER_RUNTIME_FLAG_ATTRS = (
    "_thinking_enabled",
    "_reasoning_effort",
    "declared_context_window",
    "kb_retrieval_mode",
)


def _copy_group_member_runtime_flags(base_session: Any, local_session: Any) -> None:
    """Copy pane thinking / KB flags onto the per-member turn session."""
    for attr in _GROUP_MEMBER_RUNTIME_FLAG_ATTRS:
        if hasattr(base_session, attr):
            setattr(local_session, attr, getattr(base_session, attr))


def _bind_group_local_session(base_session: Any, local_session: Any) -> None:
    """Attach owner session ids so tool traces can persist without sharing chat_history."""
    owner_id = resolve_studio_session_id(base_session)
    if not owner_id:
        return
    setattr(local_session, "_session_id", owner_id)
    setattr(local_session, "_usage_owner_session_id", owner_id)
    setattr(local_session, "_owner_session_id", owner_id)


@dataclass
class GroupReply:
    agent_id: str
    avatar_name: str
    avatar_url: str
    content: str
    skipped: bool = False
    error: str = ""
    event_type: str = "group_reply"
    confirm_request_id: str = ""
    confirm_context: Dict[str, Any] = field(default_factory=dict)
    # Structured fields for graph projection / member activity side panel.
    graph_run_id: str = ""
    graph_node_id: str = ""
    tool_name: str = ""
    tool_phase: str = ""  # "calling" | "done" | ""
    tool_call_id: str = ""
    tool_detail: str = ""  # short command/path/query or one-line result; not raw args JSON
    clarify_options: List[str] = field(default_factory=list)
    clarify_allow_free_text: bool = True
    successful_tool_results: int = 0
    successful_web_search: bool = False
    artifacts: list["GroupArtifact"] = field(default_factory=list)


@dataclass(frozen=True)
class GroupArtifact:
    name: str
    source_path: str
    mime_type: str
    size: int


def _group_artifacts_from_paths(paths: Sequence[str]) -> list[GroupArtifact]:
    artifacts: list[GroupArtifact] = []
    for raw in paths:
        path = Path(raw)
        try:
            st = path.stat()
        except OSError:
            continue
        mime_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        artifacts.append(
            GroupArtifact(
                name=path.name,
                source_path=str(path.resolve(strict=False)),
                mime_type=mime_type,
                size=int(st.st_size),
            )
        )
    return artifacts


@dataclass
class IntentDecision:
    action: str
    target_ids: List[str]
    reason: str
    requires_execution: bool = False
    source: str = "llm"
    model: str = ""
    confidence: float | None = None
    probabilities: dict | None = None
    gate: str = ""
    fallback_reason: str = ""
    noul_execution: float | None = None
    requested_model: str = ""
    latency_ms: int = 0


class GroupChatRouter:
    """Route one user input to one-or-many avatars based on group strategy."""

    def __init__(
        self,
        *,
        avatar_registry: AvatarRegistry,
        llm_factory: Callable[[str | None, str | None], Any],
        max_tool_rounds: int,
        meta_leader_display_name: str | None = None,
        confirm_gate_factory: Callable[[str], ConfirmGate] | None = None,
        clarify_gate_factory: Callable[[str], "AsyncClarifyGate"] | None = None,
        should_stop_agent: Callable[[str], Any] | None = None,
    ) -> None:
        self.avatar_registry = avatar_registry
        self.llm_factory = llm_factory
        self.max_tool_rounds = max(1, int(max_tool_rounds))
        label = str(meta_leader_display_name or "").strip()
        self._meta_leader_label = label or DEFAULT_META_PRODUCT_LABEL
        self._confirm_gate_factory = confirm_gate_factory
        self._clarify_gate_factory = clarify_gate_factory
        self._should_stop_agent_cb = should_stop_agent
        self._overlay_team_registry: Any = None
        self._overlay_group_registry: Any = None

    @staticmethod
    def _typing_event(agent_id: str, avatar_name: str) -> GroupReply:
        return GroupReply(
            agent_id=agent_id,
            avatar_name=avatar_name,
            avatar_url="",
            content="",
            skipped=True,
            event_type="group_typing",
        )

    def _graph_member_labels(self, group_avatar_ids: Sequence[str]) -> Dict[str, str]:
        """avatar_id → display name for Run Graph node labels (not hex ids)."""
        labels: Dict[str, str] = {META_LEADER_AGENT_ID: self._meta_leader_label}
        for aid in group_avatar_ids:
            sid = str(aid or "").strip()
            if not sid:
                continue
            avatar = self.avatar_registry.get_avatar(sid)
            name = str(getattr(avatar, "name", "") or "").strip() if avatar else ""
            if name:
                labels[sid] = name
        return labels

    def _group_user_addressing_rules(self, user_display_name: str) -> str:
        u = str(user_display_name or "").strip() or "用户"
        ml = self._meta_leader_label
        return (
            "## 对谁说话\n"
            f"- 人类提问者在上下文中以「{u}」标注；请直接对 ta 回答，可用「你」或其显示名。\n"
            f"- 用户点名你或 @ 你时，主答对象必须是该人类用户，不要改口去 @{ml} 或 @ 组长 当作主说话对象。\n"
            f"- 不要随意 @{ml} 、@组长 作为客套开场；仅当你确实需要组长统筹协调、汇总或转手任务时才 @。\n"
            "- 需要其他成员补充时，可在答复中 @ 对方；系统会尽量让对方接着发言。\n"
        )

    def _build_group_mention_name_map(self, group_avatar_ids: Sequence[str]) -> Dict[str, str]:
        m: Dict[str, str] = {}
        for aid in group_avatar_ids:
            sid = str(aid).strip()
            if not sid:
                continue
            avatar = self.avatar_registry.get_avatar(sid)
            name = str(getattr(avatar, "name", "") or "").strip().casefold() if avatar else ""
            if name:
                m[name] = sid
            if re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,63}", sid):
                m[sid.casefold()] = sid
        ml = str(self._meta_leader_label or "").strip().casefold()
        if ml:
            m[ml] = META_LEADER_AGENT_ID
        for legacy in LEGACY_META_LABELS:
            m[str(legacy).casefold()] = META_LEADER_AGENT_ID
        m[META_LEADER_NAME.casefold()] = META_LEADER_AGENT_ID
        return m

    def _mention_targets_in_text(
        self,
        text: str,
        *,
        speaker_id: str,
        group_avatar_ids: Sequence[str],
    ) -> List[str]:
        raw = str(text or "").replace("＠", "@")
        tokens = re.findall(r"@([^\s@\n，,。！？、；;]+)", raw)
        name_map = self._build_group_mention_name_map(group_avatar_ids)
        seen: set[str] = set()
        out: list[str] = []
        for t in tokens:
            key = str(t or "").strip().casefold()
            key = re.sub(r"[\s，,。！？、；;:：．.）)】」』\"'》>]+$", "", key)
            if not key:
                continue
            tid = name_map.get(key)
            if not tid or tid == speaker_id or tid in seen:
                continue
            seen.add(tid)
            out.append(tid)
        return out

    def _plain_targets_in_text(
        self,
        text: str,
        *,
        group_avatar_ids: Sequence[str],
    ) -> List[str]:
        """Detect direct member mentions without '@' marker."""
        raw = str(text or "").strip()
        if not raw:
            return []
        low = raw.casefold()
        name_map = self._build_group_mention_name_map(group_avatar_ids)
        allowed = {str(x).strip() for x in group_avatar_ids if str(x).strip()}
        allowed.add(META_LEADER_AGENT_ID)
        seen: set[str] = set()
        out: list[str] = []
        for key, tid in name_map.items():
            if tid not in allowed or tid in seen:
                continue
            token = str(key or "").strip().casefold()
            if not token:
                continue
            found = False
            if token.isascii() and len(token) >= 3:
                pattern = r"(?<![A-Za-z0-9_])" + re.escape(token) + r"(?![A-Za-z0-9_])"
                found = re.search(pattern, low, flags=re.IGNORECASE) is not None
            elif not token.isascii():
                found = token in low
            if not found:
                continue
            seen.add(tid)
            out.append(tid)
        return out

    def _followup_prompt_for_mention(
        self,
        *,
        speaker_name: str,
        cited_body: str,
        user_display_name: str,
    ) -> str:
        u = str(user_display_name or "").strip() or "用户"
        body = str(cited_body or "").strip()[:6000]
        return (
            f"[群聊协作] 你在群内被 @ 提及，请直接对用户「{u}」回答（系统要求你必须回复，禁止只输出 __SKIP__）。\n"
            "- 禁止以「收到 @xxx 的提示/转接」之类开场。\n"
            "- 查看「最近群聊上下文」，避免重复他人已说过的内容；补充你的专业判断或用可用工具研究。\n"
            "- 若对方在委派调研/实现/拍板，给出可执行答复或计划。\n"
            f"- 不要随意 @{self._meta_leader_label} 客套开场；仅确实需要组长介入时再 @。\n\n"
            f"--- 触发 @ 的消息（来自 {speaker_name}）---\n{body}"
        )

    @staticmethod
    def _record_turn_response(responded_this_turn: set[str], reply: GroupReply) -> None:
        """Track agents who already produced a visible reply in this user turn."""
        if reply.skipped:
            return
        aid = str(reply.agent_id or "").strip()
        if not aid:
            return
        if reply.content.strip() or str(reply.error or "").strip():
            responded_this_turn.add(aid)

    @staticmethod
    def _progress_reply(
        *,
        agent_id: str,
        avatar_name: str,
        avatar_url: str,
        text: str,
        graph_run_id: str = "",
        graph_node_id: str = "",
    ) -> GroupReply:
        """Build one progress event row for group chat streaming."""
        return GroupReply(
            agent_id=agent_id,
            avatar_name=avatar_name,
            avatar_url=avatar_url,
            content=str(text or "").strip(),
            skipped=True,
            event_type="group_progress",
            graph_run_id=str(graph_run_id or "").strip(),
            graph_node_id=str(graph_node_id or "").strip(),
        )

    @staticmethod
    def _runtime_event_to_progress_text(event_type: str, data: Dict[str, Any]) -> str:
        """Map runtime event to user-visible progress text."""
        et = str(event_type or "")
        if et == EventType.ROUND_START.value:
            # No chat-line for round start — frontend shows the expert label +
            # stream placeholder instead of a noisy "开始处理任务..." row.
            return ""
        if et == EventType.TOOL_CALL.value:
            tool_name = str(data.get("name", "") or data.get("tool_name", "") or "tool")
            # Keep status scannable; args belong in side-panel detail, not the line.
            return f"正在调用工具：{tool_name}"
        if et == EventType.TOOL_RESULT.value:
            tool_name = str(data.get("name", "") or data.get("tool_name", "") or "tool")
            # Result body belongs to the assistant reply / side panel detail, not the
            # one-line status. Keep the status row scannable.
            return f"工具已完成：{tool_name}"
        if et == EventType.CONFIRM_REQUIRED.value:
            question = str(data.get("question", "") or "").strip()
            if question:
                return f"等待确认后继续执行：{question}"
            return "等待确认后继续执行"
        if et == EventType.CLARIFICATION_REQUIRED.value:
            prompt = str(data.get("prompt", "") or "").strip()
            return prompt or "等待你的输入后继续"
        if et == EventType.SUBAGENT_STARTED.value:
            sub_name = str(data.get("name", "") or data.get("agent_name", "") or "子任务")
            return f"已启动子任务：{sub_name}"
        if et == EventType.SUBAGENT_PROGRESS.value:
            return str(data.get("summary", "") or data.get("text", "") or "子任务进行中...")
        if et == EventType.SUBAGENT_COMPLETED.value:
            return "子任务已完成，正在汇总结果"
        if et == EventType.SUBAGENT_ERROR.value:
            return str(data.get("text", "") or "子任务执行失败，正在处理")
        return ""

    @staticmethod
    def _should_enqueue_runtime_event(event_type: str, progress_text: str) -> bool:
        """HITL events must enqueue even when the progress line is empty."""
        group_evt = GroupChatRouter._runtime_event_to_group_event_type(event_type)
        if group_evt in {"group_blocked", "group_clarification"}:
            return True
        return bool(str(progress_text or "").strip())

    @staticmethod
    def _should_forward_progress(reply: "GroupReply") -> bool:
        """Stream filter: keep HITL rows even if content was stripped."""
        evt = str(getattr(reply, "event_type", "") or "")
        if evt in {"group_blocked", "group_clarification"}:
            return True
        if evt == "group_token":
            return bool(str(getattr(reply, "content", "") or ""))
        return bool(str(getattr(reply, "content", "") or "").strip())

    @staticmethod
    def _token_event_to_group_reply(
        *,
        agent_id: str,
        avatar_name: str,
        avatar_url: str,
        data: Mapping[str, Any] | None,
        graph_run_id: str = "",
        graph_node_id: str = "",
    ) -> GroupReply | None:
        """Map a runtime TOKEN delta to a group_token row (never persist)."""
        text = re.sub(r"⏳\s*", "", str((data or {}).get("text", "") or ""))
        if not text:
            return None
        return GroupReply(
            agent_id=agent_id,
            avatar_name=avatar_name,
            avatar_url=avatar_url,
            content=text,
            skipped=True,
            event_type="group_token",
            graph_run_id=str(graph_run_id or "").strip(),
            graph_node_id=str(graph_node_id or "").strip(),
        )

    @staticmethod
    def _runtime_event_to_tool_step(event_type: str, data: Dict[str, Any]) -> Dict[str, str]:
        """Structured tool step for graph projection (no long previews)."""
        et = str(event_type or "")
        if et == EventType.TOOL_CALL.value:
            phase = "calling"
        elif et == EventType.TOOL_RESULT.value:
            phase = "done"
        else:
            return {}
        tool_name = str(data.get("name", "") or data.get("tool_name", "") or "tool")
        call_id = str(data.get("id", "") or data.get("tool_call_id", "") or "")
        return {"tool_name": tool_name, "tool_phase": phase, "tool_call_id": call_id}

    @staticmethod
    def _clip_tool_detail(text: str, limit: int = 80) -> str:
        compact = " ".join(str(text or "").split())
        if not compact:
            return ""
        if len(compact) <= limit:
            return compact
        return compact[: limit - 1] + "…"

    @staticmethod
    def _preview_from_tool_args(tool_name: str, args: Mapping[str, Any]) -> str:
        name = str(tool_name or "").strip()
        if name in {"bash_exec", "shell", "bash"}:
            return GroupChatRouter._clip_tool_detail(str(args.get("command") or args.get("cmd") or ""))
        if name in {"file_read", "file_write", "file_edit"}:
            path = str(args.get("path") or args.get("file") or "").strip()
            base = path.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
            return GroupChatRouter._clip_tool_detail(base or path)
        if name in {"web_search", "knowledge_search", "session_search"}:
            return GroupChatRouter._clip_tool_detail(
                str(args.get("query") or args.get("q") or args.get("text") or "")
            )
        if name == "mcp_call":
            return GroupChatRouter._clip_tool_detail(str(args.get("tool_name") or args.get("name") or ""))
        for key in ("query", "path", "command", "url", "q", "text"):
            val = str(args.get(key) or "").strip()
            if val:
                return GroupChatRouter._clip_tool_detail(val)
        return ""

    @staticmethod
    def _preview_from_tool_result(raw: Any) -> str:
        if raw is None:
            return ""
        if isinstance(raw, Mapping):
            for key in ("text", "output", "stdout", "summary", "message"):
                val = str(raw.get(key) or "").strip()
                if val:
                    return GroupChatRouter._clip_tool_detail(val)
            return ""
        text = str(raw).strip()
        if text.startswith("{") and len(text) > 40:
            return ""
        return GroupChatRouter._clip_tool_detail(text)

    @staticmethod
    def _runtime_event_to_tool_detail(event_type: str, data: Dict[str, Any]) -> str:
        """One-line preview for the folded activity list. Never dump full args/result."""
        payload = data if isinstance(data, dict) else {}
        args = payload.get("arguments") or payload.get("args") or {}
        if not isinstance(args, Mapping):
            args = {}
        name = str(payload.get("name") or payload.get("tool_name") or "")
        et = str(event_type or "")
        if et == EventType.TOOL_CALL.value:
            return GroupChatRouter._preview_from_tool_args(name, args)
        if et == EventType.TOOL_RESULT.value:
            preview = GroupChatRouter._preview_from_tool_result(
                payload.get("result", payload.get("content", payload.get("text", "")))
            )
            return preview or GroupChatRouter._preview_from_tool_args(name, args)
        return ""

    @staticmethod
    def _graph_run_id_of(base_session: StudioSession) -> str:
        pad = getattr(base_session, "scratchpad", None)
        if not isinstance(pad, dict):
            return ""
        return str(pad.get("graph_run_id") or "").strip()

    @staticmethod
    def _graph_node_id_for_agent(agent_id: str) -> str:
        aid = str(agent_id or "").strip()
        if not aid:
            return ""
        if aid.startswith("agent:"):
            return aid
        return f"agent:{aid}"

    @staticmethod
    def _runtime_event_to_group_event_type(event_type: str) -> str:
        """Map runtime event type to group progress event type."""
        et = str(event_type or "")
        if et == EventType.CONFIRM_REQUIRED.value:
            return "group_blocked"
        if et == EventType.CLARIFICATION_REQUIRED.value:
            return "group_clarification"
        return "group_progress"

    def _graph_sse_reply(self, etype: str, data: Dict[str, Any]) -> GroupReply:
        """Wrap a graph.* payload as a skipped GroupReply for chat SSE passthrough."""
        return GroupReply(
            agent_id=META_LEADER_AGENT_ID,
            avatar_name="Graph",
            avatar_url="",
            content=json.dumps(data, ensure_ascii=False),
            skipped=True,
            event_type=str(etype),
        )

    def _project_a2a_message_edge(
        self,
        *,
        base_session: StudioSession,
        group_id: str,
        group_avatar_ids: Sequence[str],
        source_agent_id: str,
        target_agent_id: str,
        summary: str = "",
    ) -> List[GroupReply]:
        """Persist MESSAGE edge on presence/workforce run and return SSE replies."""
        try:
            from agenticx.runtime.graph.social import (
                ensure_presence_run,
                message_edge_events,
                note_debate_edge,
                upsert_message_edge,
            )
            from agenticx.runtime.graph.store import get_default_store

            pad = getattr(base_session, "scratchpad", None)
            if not isinstance(pad, dict):
                pad = {}
                try:
                    setattr(base_session, "scratchpad", pad)
                except Exception:
                    return []
            existing = str(pad.get("graph_run_id") or "").strip() or None
            member_labels = self._graph_member_labels(group_avatar_ids)
            run = ensure_presence_run(
                session_id=resolve_studio_session_id(base_session),
                group_id=group_id,
                member_ids=list(group_avatar_ids) + [META_LEADER_AGENT_ID],
                store=get_default_store(),
                existing_run_id=existing,
                member_labels=member_labels,
            )
            pad["graph_run_id"] = run.run_id
            src = (
                f"agent:{source_agent_id}"
                if not str(source_agent_id).startswith("agent:")
                else str(source_agent_id)
            )
            tgt = (
                f"agent:{target_agent_id}"
                if not str(target_agent_id).startswith("agent:")
                else str(target_agent_id)
            )
            edge = upsert_message_edge(run, source=src, target=tgt, label="mention")
            get_default_store().save(run, bump_version=True)
            note_debate_edge(pad, source=src, target=tgt)
            out: List[GroupReply] = []
            for ev in message_edge_events(run, edge, summary=summary):
                et = str(ev.get("type") or "graph.edge_flow")
                out.append(self._graph_sse_reply(et, ev))
            return out
        except Exception:
            return []

    def _project_h2a_fanout(
        self,
        *,
        base_session: StudioSession,
        group_id: str,
        group_avatar_ids: Sequence[str],
        target_agent_ids: Sequence[str],
    ) -> List[GroupReply]:
        try:
            from agenticx.runtime.graph.social import (
                ensure_presence_run,
                note_debate_edge,
                project_h2a_fanout,
            )
            from agenticx.runtime.graph.store import get_default_store

            pad = getattr(base_session, "scratchpad", None)
            if not isinstance(pad, dict):
                pad = {}
                try:
                    setattr(base_session, "scratchpad", pad)
                except Exception:
                    return []
            existing = str(pad.get("graph_run_id") or "").strip() or None
            member_labels = self._graph_member_labels(group_avatar_ids)
            run = ensure_presence_run(
                session_id=resolve_studio_session_id(base_session),
                group_id=group_id,
                member_ids=list(group_avatar_ids) + [META_LEADER_AGENT_ID],
                store=get_default_store(),
                existing_run_id=existing,
                member_labels=member_labels,
            )
            pad["graph_run_id"] = run.run_id
            edges, events = project_h2a_fanout(
                run, target_agent_ids, member_labels=member_labels
            )
            for edge in edges:
                note_debate_edge(pad, source=edge.source, target=edge.target)
            get_default_store().save(run, bump_version=True)
            return [
                self._graph_sse_reply(str(ev.get("type") or "graph.edge_updated"), ev)
                for ev in events
            ]
        except Exception:
            return []

    def _maybe_yield_debate_nudge(self, base_session: StudioSession) -> List[GroupReply]:
        try:
            from agenticx.runtime.graph.social import maybe_debate_nudge

            pad = getattr(base_session, "scratchpad", None)
            if not isinstance(pad, dict):
                return []
            text = maybe_debate_nudge(pad)
            if not text:
                return []
            return [
                GroupReply(
                    agent_id=META_LEADER_AGENT_ID,
                    avatar_name=self._meta_leader_label,
                    avatar_url="",
                    content=text,
                    skipped=True,
                    event_type="graph.debate_nudge",
                )
            ]
        except Exception:
            return []

    async def _emit_mention_follow_ups(
        self,
        *,
        reply: GroupReply,
        group_avatar_ids: Sequence[str],
        base_session: StudioSession,
        context: GroupChatContext,
        group_id: str,
        group_name: str,
        should_stop: Callable[[], Any],
        user_display_name: str,
        hops: int,
        responded_this_turn: set[str],
    ) -> AsyncGenerator[GroupReply, None]:
        # Selection-rule converge policy can suppress A2A mention hops.
        try:
            from agenticx.runtime.graph.intervene import effective_mention_hops

            pad = getattr(base_session, "scratchpad", None)
            if isinstance(pad, dict):
                hops = effective_mention_hops(pad, hops)
        except Exception:
            pass
        if hops <= 0:
            return
        if reply.skipped or not str(reply.content or "").strip():
            return
        for tid in self._mention_targets_in_text(
            reply.content,
            speaker_id=reply.agent_id,
            group_avatar_ids=group_avatar_ids,
        ):
            if await self._should_stop(should_stop):
                return
            for ge in self._project_a2a_message_edge(
                base_session=base_session,
                group_id=group_id,
                group_avatar_ids=group_avatar_ids,
                source_agent_id=str(reply.agent_id),
                target_agent_id=str(tid),
                summary=(reply.content or "")[:80],
            ):
                yield ge
            for nudge in self._maybe_yield_debate_nudge(base_session):
                yield nudge
            if tid == META_LEADER_AGENT_ID:
                ty_name = self._meta_leader_label
            else:
                av = self.avatar_registry.get_avatar(tid)
                ty_name = str(getattr(av, "name", "") or tid) if av else tid
            yield self._typing_event(tid, ty_name)
            if await self._should_stop(should_stop):
                return
            sub_reply: GroupReply | None = None
            async for sub_evt in self._run_one_target_stream(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=tid,
                user_input=self._followup_prompt_for_mention(
                    speaker_name=reply.avatar_name,
                    cited_body=reply.content,
                    user_display_name=user_display_name,
                ),
                quoted_content="",
                should_stop=should_stop,
                force_reply=True,
                user_display_name=user_display_name,
                extra_instruction=(
                    _EXECUTION_TURN_INSTRUCTION
                    if _cited_mention_requires_execution(reply.content)
                    else ""
                ),
            ):
                yield sub_evt
                if sub_evt.event_type in {"group_reply", "group_skipped"}:
                    sub_reply = sub_evt
            if sub_reply is None:
                continue
            self._record_turn_response(responded_this_turn, sub_reply)
            async for extra in self._emit_mention_follow_ups(
                reply=sub_reply,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=user_display_name,
                hops=hops - 1,
                responded_this_turn=responded_this_turn,
            ):
                yield extra

    def pick_targets(
        self,
        *,
        group_id: str,
        group_avatar_ids: Sequence[str],
        routing: str,
        mentioned_avatar_ids: Sequence[str],
        scratchpad: dict[str, Any],
    ) -> List[str]:
        valid_members = [str(x).strip() for x in group_avatar_ids if str(x).strip()]
        mention_set = {str(x).strip() for x in mentioned_avatar_ids if str(x).strip()}
        member_mentions = [x for x in valid_members if x in mention_set]
        if META_LEADER_AGENT_ID in mention_set:
            return [META_LEADER_AGENT_ID, *member_mentions]
        if member_mentions:
            return member_mentions
        if routing == "intelligent":
            return []
        if routing == "round-robin" and valid_members:
            key = f"group_round_robin::{group_id}"
            idx = int(scratchpad.get(key, 0) or 0)
            selected = valid_members[idx % len(valid_members)]
            scratchpad[key] = idx + 1
            return [selected]
        if routing == "meta-routed":
            return [META_LEADER_AGENT_ID, *valid_members]
        # For user-directed without explicit @: broadcast all.
        return valid_members

    def _filter_dispatch_targets(
        self,
        *,
        group_id: str,
        targets: Sequence[str],
        mentioned_avatar_ids: Sequence[str],
    ) -> tuple[list[str], list[GroupReply]]:
        """Return (run_ids, progress_skips). Never drops __meta__."""
        mentioned = {str(x).strip() for x in mentioned_avatar_ids if str(x).strip()}
        run_ids: list[str] = []
        skips: list[GroupReply] = []
        for target in targets:
            tid = str(target or "").strip()
            if not tid:
                continue
            if tid == META_LEADER_AGENT_ID:
                run_ids.append(tid)
                continue
            reason = _auto_dispatch_owner_blocked(group_id, tid)
            if reason and tid not in mentioned:
                av = self.avatar_registry.get_avatar(tid)
                name = str(getattr(av, "name", "") or tid) if av else tid
                skips.append(
                    self._progress_reply(
                        agent_id=tid,
                        avatar_name=name,
                        avatar_url="",
                        text="事项已暂停或前置未验收，本轮不自动开跑。需要的话直接 @ 我。",
                    )
                )
                continue
            run_ids.append(tid)
        return run_ids, skips

    @staticmethod
    def _extract_text(response: Any) -> str:
        content = getattr(response, "content", response)
        if isinstance(content, str):
            return content.strip()
        if isinstance(content, list):
            chunks: list[str] = []
            for item in content:
                if isinstance(item, str):
                    chunks.append(item)
                    continue
                if isinstance(item, dict):
                    maybe_text = item.get("text")
                    if isinstance(maybe_text, str):
                        chunks.append(maybe_text)
            return "\n".join(chunks).strip()
        return str(content or "").strip()

    @staticmethod
    def _extract_json_object(text: str) -> dict[str, Any]:
        raw = str(text or "").strip()
        if not raw:
            return {}
        fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, flags=re.DOTALL | re.IGNORECASE)
        if fenced:
            raw = fenced.group(1).strip()
        else:
            braced = re.search(r"\{.*\}", raw, flags=re.DOTALL)
            if braced:
                raw = braced.group(0).strip()
        try:
            parsed = json.loads(raw)
        except Exception:
            return {}
        return parsed if isinstance(parsed, dict) else {}

    async def _call_llm_text(
        self,
        *,
        provider: str | None,
        model: str | None,
        prompt: str,
        temperature: float = 0.2,
        max_tokens: int = 600,
    ) -> str:
        llm = self.llm_factory(provider or None, model or None)
        messages = [{"role": "user", "content": prompt}]

        def _once(budget: int) -> tuple[str, str]:
            try:
                response = llm.invoke(
                    messages,
                    temperature=temperature,
                    max_tokens=budget,
                )
            except TypeError:
                response = llm.invoke(messages)
            text = self._extract_text(response)
            reason = ""
            choices = getattr(response, "choices", None) or []
            if choices:
                reason = str(getattr(choices[0], "finish_reason", "") or "")
            return text, reason

        text, finish_reason = _once(max_tokens)
        if not text.strip() and finish_reason.lower() == "length":
            retry_budget = min(int(max_tokens) * 2, 8000)
            _log.warning(
                "group_router: empty completion truncated by budget "
                "(finish_reason=length, max_tokens=%s); retrying with %s",
                max_tokens,
                retry_budget,
            )
            text, finish_reason = _once(retry_budget)
        return text

    async def _should_stop(self, should_stop: Callable[[], Any]) -> bool:
        try:
            value = should_stop()
            if inspect.isawaitable(value):
                return bool(await value)
            return bool(value)
        except Exception:
            return False

    async def _should_stop_for_agent(
        self, should_stop: Callable[[], Any], avatar_id: str
    ) -> bool:
        """Check the session-wide stop first, then the per-member stop."""
        if await self._should_stop(should_stop):
            return True
        callback = self._should_stop_agent_cb
        if callback is None:
            return False
        try:
            value = callback(str(avatar_id or "").strip())
            if inspect.isawaitable(value):
                return bool(await value)
            return bool(value)
        except Exception:
            return False

    def _avatar_member_summary(self, group_avatar_ids: Sequence[str]) -> List[dict[str, str]]:
        members: List[dict[str, str]] = []
        for avatar_id in [str(x).strip() for x in group_avatar_ids if str(x).strip()]:
            avatar = self.avatar_registry.get_avatar(avatar_id)
            if avatar is None:
                continue
            members.append(
                {
                    "id": avatar_id,
                    "name": str(getattr(avatar, "name", "") or avatar_id),
                    "role": str(getattr(avatar, "role", "") or ""),
                }
            )
        return members

    def _jev_member_rows(self, group_avatar_ids: Sequence[str]) -> List[dict[str, str]]:
        rows: List[dict[str, str]] = []
        for avatar_id in [str(x).strip() for x in group_avatar_ids if str(x).strip()]:
            avatar = self.avatar_registry.get_avatar(avatar_id)
            if avatar is None:
                continue
            role = str(getattr(avatar, "role", "") or "").strip()
            if not role:
                role = str(getattr(avatar, "description", "") or "").strip()
            rows.append(
                {
                    "id": avatar_id,
                    "name": str(getattr(avatar, "name", "") or avatar_id),
                    "role": role,
                }
            )
        return ensure_meta_member(rows, meta_name=self._meta_leader_label)

    @staticmethod
    def _should_emit_jev_events(explicit_targets: Sequence[str], settings: Any) -> bool:
        return (not explicit_targets) and bool(getattr(settings, "enabled", False)) and bool(
            getattr(settings, "group_routing", False)
        )

    def _jev_pending_reply(self) -> GroupReply:
        return GroupReply(
            agent_id=JEV_AGENT_ID,
            avatar_name=JEV_AGENT_NAME,
            avatar_url="",
            content="Jev 正在判断谁来回复…",
            skipped=True,
            event_type="group_jev_pending",
            tool_name="jev",
            confirm_context={"phase": "pending", "purpose": "group_routing"},
        )

    def _jev_decision_reply(
        self,
        decision: IntentDecision,
        member_labels: Mapping[str, str],
    ) -> GroupReply:
        labels = [str(member_labels.get(tid) or tid) for tid in decision.target_ids]
        if decision.action == "meta_direct" or not labels:
            target_label = self._meta_leader_label
        else:
            target_label = "、".join(labels)
        source = "jev" if decision.source == "jev" else "fallback"
        if decision.source == "llm":
            source = "fallback"
        model = decision.model or decision.requested_model
        content = format_jev_content_line(
            source=source,
            model=model,
            action=decision.action,
            target_label=target_label,
            confidence=decision.confidence,
            gate=decision.gate,
            fallback_reason=decision.fallback_reason,
        )
        payload = {
            "kind": "jev_decision",
            "phase": "done",
            "purpose": "group_routing",
            "source": source,
            "model": model,
            "requested_model": decision.requested_model or model,
            "action": decision.action,
            "target_ids": list(decision.target_ids),
            "target_labels": labels,
            "requires_execution": bool(decision.requires_execution),
            "confidence": decision.confidence,
            "gate": decision.gate,
            "probabilities": dict(decision.probabilities or {}),
            "noul_execution": decision.noul_execution,
            "latency_ms": int(decision.latency_ms or 0),
            "fallback_reason": decision.fallback_reason,
        }
        return GroupReply(
            agent_id=JEV_AGENT_ID,
            avatar_name=JEV_AGENT_NAME,
            avatar_url="",
            content=content,
            skipped=True,
            event_type="group_jev_decision",
            tool_name="jev",
            confirm_context=payload,
        )

    def _intent_from_jev_map(
        self,
        mapped: Any,
        *,
        requested_model: str,
        latency_ms: int,
        member_ids: set[str],
        active_thread: Any,
    ) -> IntentDecision:
        action = str(mapped.action)
        target_ids = list(mapped.target_ids)
        if action == "open_floor" and not group_open_floor_enabled():
            action = "route_to" if target_ids else "meta_direct"
        if action == "continue_thread":
            if active_thread is None or active_thread.partner_id not in member_ids:
                action = "route_to" if target_ids else "meta_direct"
            else:
                target_ids = [active_thread.partner_id]
        if action == "open_floor":
            target_ids = target_ids[: group_open_floor_max_speakers()]
        return IntentDecision(
            action=action,
            target_ids=target_ids,
            reason=str(mapped.reason or "jev"),
            requires_execution=bool(mapped.requires_execution),
            source="jev",
            model=str(mapped.model or requested_model),
            confidence=mapped.confidence,
            probabilities=mapped.probabilities,
            gate=str(mapped.gate or ""),
            fallback_reason="",
            noul_execution=mapped.noul_execution,
            requested_model=requested_model,
            latency_ms=int(latency_ms or 0),
        )

    def _stamp_jev_fallback(
        self,
        decision: IntentDecision,
        *,
        fallback_reason: str,
        requested_model: str,
        latency_ms: int = 0,
        model: str = "",
        confidence: float | None = None,
        probabilities: dict | None = None,
        noul_execution: float | None = None,
    ) -> IntentDecision:
        decision.source = "fallback"
        decision.fallback_reason = fallback_reason
        decision.reason = fallback_reason
        decision.requested_model = requested_model or decision.requested_model
        if model:
            decision.model = model
        elif not decision.model:
            decision.model = requested_model
        if latency_ms:
            decision.latency_ms = latency_ms
        if confidence is not None:
            decision.confidence = confidence
        if probabilities is not None:
            decision.probabilities = probabilities
        if noul_execution is not None:
            decision.noul_execution = noul_execution
        return decision

    async def _try_jev_intent(
        self,
        *,
        context: GroupChatContext,
        group_name: str,
        group_avatar_ids: Sequence[str],
        user_input: str,
        member_ids: set[str],
        settings: Any,
    ) -> tuple[Any | None, str, dict[str, Any]]:
        api_key = resolve_typesafe_api_key()
        extra: dict[str, Any] = {
            "requested_model": str(getattr(settings, "model", "") or "jev-latest"),
            "latency_ms": 0,
        }
        if not api_key:
            return None, "jev_no_key", extra
        members = self._jev_member_rows(group_avatar_ids)
        active_thread = context.get_active_thread()
        thread_line = (
            f"{active_thread.partner_name}({active_thread.partner_id}), "
            f"turn_count={active_thread.turn_count}, last_topic={active_thread.last_topic or '(none)'}"
            if active_thread is not None
            else "none"
        )
        state = build_group_routing_state(
            group_name=group_name,
            members=members,
            active_thread=thread_line,
            recent_dialogue=context.render_recent_dialogue(),
            user_message=user_input,
        )
        questions = build_group_routing_questions(members)
        started = time.perf_counter()
        try:
            response = await system_one(
                state=state,
                questions=questions,
                model=extra["requested_model"],
                api_key=api_key,
                timeout_sec=float(getattr(settings, "timeout_sec", 8) or 8),
                base_url=str(getattr(settings, "base_url", "") or ""),
            )
        except TypesafeTimeout:
            extra["latency_ms"] = int((time.perf_counter() - started) * 1000)
            return None, "jev_timeout", extra
        except TypesafeHttpError:
            extra["latency_ms"] = int((time.perf_counter() - started) * 1000)
            return None, "jev_http", extra
        except Exception:
            extra["latency_ms"] = int((time.perf_counter() - started) * 1000)
            return None, "jev_http", extra
        extra["latency_ms"] = int((time.perf_counter() - started) * 1000)
        mapped = map_jev_to_intent(
            response,
            member_ids=member_ids,
            user_input=user_input,
            act_above=float(getattr(settings, "act_above", 0.8)),
            review_above=float(getattr(settings, "review_above", 0.5)),
        )
        extra["model"] = mapped.model
        extra["confidence"] = mapped.confidence
        extra["probabilities"] = mapped.probabilities
        extra["noul_execution"] = mapped.noul_execution
        extra["gate"] = mapped.gate
        if not mapped.ok:
            return None, mapped.fallback_reason or "jev_http", extra
        if not mapped.adopted():
            return mapped, "jev_fallback_llm", extra
        return mapped, "", extra

    def _collect_group_execution_facts(self, base_session: StudioSession) -> GroupExecutionFacts:
        history = getattr(base_session, "chat_history", None)
        if not isinstance(history, list):
            history = []
        taskspaces = getattr(base_session, "taskspaces", None)
        if not isinstance(taskspaces, list):
            taskspaces = []
        avatar_ids = getattr(base_session, "__group_avatar_ids", None) or []
        return build_group_execution_facts(
            chat_history=history,
            members=self._avatar_member_summary(avatar_ids),
            taskspaces=taskspaces,
            session_id=resolve_studio_session_id(base_session),
        )

    async def _cancel_aio_task(self, task: asyncio.Task[Any] | None) -> None:
        if task is None or task.done():
            return
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass

    def _apply_jev_fallback(
        self,
        decision: IntentDecision,
        *,
        fallback_reason: str,
        settings: Any,
        jev_extra: Mapping[str, Any],
    ) -> IntentDecision:
        return self._stamp_jev_fallback(
            decision,
            fallback_reason=fallback_reason,
            requested_model=str(jev_extra.get("requested_model") or getattr(settings, "model", "")),
            latency_ms=int(jev_extra.get("latency_ms") or 0),
            model=str(jev_extra.get("model") or ""),
            confidence=jev_extra.get("confidence"),
            probabilities=jev_extra.get("probabilities"),
            noul_execution=jev_extra.get("noul_execution"),
        )

    async def _llm_intent_decision(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_name: str,
        user_input: str,
        members: Sequence[Mapping[str, str]],
        member_ids: set[str],
        active_thread: Any,
    ) -> IntentDecision:
        provider = getattr(base_session, "provider_name", None)
        model = getattr(base_session, "model_name", None)
        thread_line = (
            f"{active_thread.partner_name}({active_thread.partner_id}), "
            f"turn_count={active_thread.turn_count}, last_topic={active_thread.last_topic or '(none)'}"
            if active_thread is not None
            else "(none)"
        )
        prompt = (
            f"你是群聊「{group_name}」的隐形项目经理。\n"
            "请判断这条用户消息应由谁回复。只输出 JSON，不要输出解释。\n\n"
            "JSON schema:\n"
            "{\n"
            '  "action": "route_to" | "meta_direct" | "continue_thread" | "open_floor",\n'
            '  "target_ids": ["avatar_id"],\n'
            '  "requires_execution": true,\n'
            '  "reason": "short_reason"\n'
            "}\n\n"
            f"群成员:\n{GroupChatContext.render_members_summary(members)}\n\n"
            f"当前线程:\n{thread_line}\n\n"
            f"最近群聊上下文:\n{context.render_recent_dialogue()}\n\n"
            f"用户消息:\n{user_input}\n\n"
            "规则:\n"
            f"- 用户点名组长/项目经理（含称呼「{self._meta_leader_label}」「{META_LEADER_NAME}」、@同名、或 meta-agent）=> meta_direct。\n"
            "- 项目全局进度、跨角色总结问题 => meta_direct。\n"
            "- 明确属于某角色职责 => route_to。\n"
            "- 明显在追问上一位成员 => continue_thread。\n"
            "- 闲聊、寒暄、开玩笑、随口问「你们平时都聊啥」这类没有明确职责归属的话 => open_floor，"
            "并在 target_ids 里按相关性给出 1–2 个最可能想搭话的成员（可以为空）。\n"
            "- 用户明确要求各自 / 每个人 / 所有人 / 全员 / 都回答 / 依次发言 => 不要判 open_floor"
            "（系统会走全员分支）。\n"
            "- open_floor 表示「把话丢进群里，谁想接谁接」，成员有权不接；"
            "不要为了有人回答而硬选一个不相关的成员。\n"
            "- 有明确专业问题或可执行诉求、但没点名时，仍然 route_to 最可能成员。\n"
            "- requires_execution=true：创建、修改、运行、安装、下载、搜索核验、写文件、查仓库、生成产物。\n"
            "- requires_execution=false：解释概念、打招呼、观点讨论、读取已有上下文即可回答。\n"
            "- 用户问「进度如何」本身不是新执行请求 => requires_execution=false。"
        )
        text = await self._call_llm_text(
            provider=provider,
            model=model,
            prompt=prompt,
            temperature=0.1,
            max_tokens=group_intent_max_tokens(),
        )
        payload = self._extract_json_object(text)
        if not payload:
            _log.warning(
                "group_router: intent JSON unparsable (text_len=%s); "
                "falling back to meta_direct",
                len(str(text or "")),
            )
        action = str(payload.get("action", "") or "").strip().lower()
        raw_targets = payload.get("target_ids", [])
        if not isinstance(raw_targets, list):
            raw_targets = []
        target_ids = [str(x).strip() for x in raw_targets if str(x).strip() in member_ids]
        reason = str(payload.get("reason", "") or "").strip() or (
            "intent_parse_failed" if not payload else "llm_decision"
        )
        if action == "open_floor" and not group_open_floor_enabled():
            # Flag off：退回今天的行为，不引入新分支
            action = "route_to" if target_ids else "meta_direct"
        if action not in {"route_to", "meta_direct", "continue_thread", "open_floor"}:
            action = "route_to" if target_ids else "meta_direct"
        if action == "continue_thread":
            if active_thread is None or active_thread.partner_id not in member_ids:
                action = "route_to"
            else:
                target_ids = [active_thread.partner_id]
        if action == "open_floor":
            target_ids = target_ids[: group_open_floor_max_speakers()]
        if action == "route_to" and not target_ids:
            action = "meta_direct"
            reason = f"{reason}|fallback_meta"
        requires_execution = _parse_requires_execution(payload, user_input)
        return IntentDecision(
            action=action,
            target_ids=target_ids,
            reason=reason,
            requires_execution=requires_execution,
        )

    def _intent_unavailable_decision(
        self,
        *,
        user_input: str,
        member_ids: set[str],
        active_thread: Any,
    ) -> IntentDecision:
        fallback_exec = _looks_like_execution_request(user_input)
        if active_thread is not None and active_thread.partner_id in member_ids:
            return IntentDecision(
                action="continue_thread",
                target_ids=[active_thread.partner_id],
                reason="intent_fallback_active_thread",
                requires_execution=fallback_exec,
            )
        return IntentDecision(
            action="meta_direct",
            target_ids=[],
            reason="intent_fallback_meta_direct",
            requires_execution=fallback_exec,
        )

    async def _await_llm_intent(
        self,
        llm_task: asyncio.Task[IntentDecision] | None,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_name: str,
        user_input: str,
        members: Sequence[Mapping[str, str]],
        member_ids: set[str],
        active_thread: Any,
    ) -> tuple[IntentDecision, bool]:
        try:
            if llm_task is not None:
                return await llm_task, False
            return (
                await self._llm_intent_decision(
                    base_session=base_session,
                    context=context,
                    group_name=group_name,
                    user_input=user_input,
                    members=members,
                    member_ids=member_ids,
                    active_thread=active_thread,
                ),
                False,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            return (
                self._intent_unavailable_decision(
                    user_input=user_input,
                    member_ids=member_ids,
                    active_thread=active_thread,
                ),
                True,
            )

    async def _analyze_intent(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_name: str,
        group_avatar_ids: Sequence[str],
        user_input: str,
        explicit_targets: Sequence[str],
    ) -> IntentDecision:
        if explicit_targets:
            return IntentDecision(
                action="route_to",
                target_ids=[str(x).strip() for x in explicit_targets if str(x).strip()],
                reason="explicit_mention",
                requires_execution=_looks_like_execution_request(user_input),
            )
        members = self._avatar_member_summary(group_avatar_ids)
        member_ids = {item["id"] for item in members}
        active_thread = context.get_active_thread()
        settings = load_typesafe_settings()
        jev_fallback = ""
        jev_extra: dict[str, Any] = {
            "requested_model": str(getattr(settings, "model", "") or "jev-latest"),
            "latency_ms": 0,
        }
        llm_task: asyncio.Task[IntentDecision] | None = None
        if settings.enabled and settings.group_routing and not settings.has_key:
            jev_fallback = "jev_no_key"
        elif settings.enabled and settings.group_routing and settings.has_key:
            jev_task = asyncio.create_task(
                self._try_jev_intent(
                    context=context,
                    group_name=group_name,
                    group_avatar_ids=group_avatar_ids,
                    user_input=user_input,
                    member_ids=member_ids,
                    settings=settings,
                )
            )
            soft = clamp_soft_timeout_sec(
                float(getattr(settings, "soft_timeout_sec", 2) or 2),
                float(getattr(settings, "timeout_sec", 8) or 8),
            )
            done, _pending = await asyncio.wait({jev_task}, timeout=soft)
            if jev_task in done:
                mapped, jev_err, jev_extra = jev_task.result()
                if mapped is not None and mapped.adopted():
                    return self._intent_from_jev_map(
                        mapped,
                        requested_model=str(jev_extra.get("requested_model") or settings.model),
                        latency_ms=int(jev_extra.get("latency_ms") or 0),
                        member_ids=member_ids,
                        active_thread=active_thread,
                    )
                jev_fallback = jev_err or "jev_fallback_llm"
            else:
                llm_task = asyncio.create_task(
                    self._llm_intent_decision(
                        base_session=base_session,
                        context=context,
                        group_name=group_name,
                        user_input=user_input,
                        members=members,
                        member_ids=member_ids,
                        active_thread=active_thread,
                    )
                )
                done, _pending = await asyncio.wait(
                    {jev_task, llm_task},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if jev_task.done() and not jev_task.cancelled():
                    mapped, jev_err, jev_extra = jev_task.result()
                    if mapped is not None and mapped.adopted():
                        await self._cancel_aio_task(llm_task)
                        return self._intent_from_jev_map(
                            mapped,
                            requested_model=str(jev_extra.get("requested_model") or settings.model),
                            latency_ms=int(jev_extra.get("latency_ms") or 0),
                            member_ids=member_ids,
                            active_thread=active_thread,
                        )
                    jev_fallback = jev_err or "jev_fallback_llm"
                else:
                    await self._cancel_aio_task(jev_task)
                    jev_fallback = "jev_soft_timeout"
        decision, llm_failed = await self._await_llm_intent(
            llm_task,
            base_session=base_session,
            context=context,
            group_name=group_name,
            user_input=user_input,
            members=members,
            member_ids=member_ids,
            active_thread=active_thread,
        )
        if jev_fallback:
            return self._apply_jev_fallback(
                decision,
                fallback_reason="jev_fallback_meta" if llm_failed else jev_fallback,
                settings=settings,
                jev_extra=jev_extra,
            )
        return decision

    async def _run_meta_project_manager_reply(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_name: str,
        user_input: str,
        extra_instruction: str = "",
        quoted_content: str = "",
        user_display_name: str = "我",
        facts: GroupExecutionFacts | None = None,
    ) -> GroupReply:
        members_summary = GroupChatContext.render_members_summary(
            self._avatar_member_summary(getattr(base_session, "__group_avatar_ids", []) or [])
        )
        if facts is None:
            facts = self._collect_group_execution_facts(base_session)
        facts_block = render_facts_block(facts)
        provider = getattr(base_session, "provider_name", None)
        model = getattr(base_session, "model_name", None)
        local_user_input = user_input
        if quoted_content.strip():
            local_user_input = f"{user_input}\n\n[用户引用内容]\n{quoted_content.strip()}"
        u = str(user_display_name or "").strip() or "用户"
        prompt = (
            f"你是群聊「{group_name}」的项目经理兼组长。\n"
            "默认像微信群聊里的组长发言：短、清晰、可执行，先给结论再补关键点。\n"
            "你可以综合所有成员最近发言给出全局判断。\n"
            "禁止输出工具调用细节。\n"
            "## 回复长度（必须遵守）\n"
            "- 默认短聊：通常 2–6 句或少量要点，不要主动写长报告、完整验收表、大段 Markdown 表格。\n"
            "- 仅当用户明确要求报告/验收清单/完整方案/详细对照表，或问题本身必须交付长文材料时，"
            "才展开长篇；展开前可先一句说明「下面按验收项展开」。\n"
            "- 未明确要求长文时：用要点概括关键结论 + 下一步，把细表留给用户追问。\n\n"
            f"人类提问者显示名：{u}。请直接对该用户作答（可用「你」或其显示名），不要无故把主答对象换成 @ 某位分身，除非在明确指派后续跟进。\n\n"
            f"群成员:\n{members_summary}\n\n"
            f"{facts_block}\n\n"
            "## 进展陈述规则（必须遵守）\n"
            "- 只能依据上方「群工作台事实」陈述执行进展；事实块之外的进展一律不得声称。\n"
            "- 若某成员列在「从未执行过」，必须明说该成员还没开始，禁止描述其产出、完成度或草稿状态。\n"
            "- 无产出文件时，禁止给出「已跑通」「写了一半」「出了第一版」这类具体完成度描述。\n"
            "- 你自己或他人在历史消息里的「计划 / 安排 / 将要」不等于已执行，不得当作进展复述。\n\n"
            f"{_GROUP_CONTROL_PLANE_CONTRACT}\n"
            f"最近群聊上下文:\n{context.render_recent_dialogue()}\n\n"
            f"用户问题:\n{local_user_input}\n\n"
            f"{extra_instruction.strip()}\n"
        )
        prompt = _append_context_files_block(prompt, base_session)
        text = await self._call_llm_text(
            provider=provider,
            model=model,
            prompt=prompt,
            temperature=0.2,
            max_tokens=group_meta_reply_max_tokens(),
        )
        final_text = _strip_visible_final_marker(text.strip())
        if not final_text:
            _log.warning(
                "group_router: meta PM reply empty after retry; emitting no-output notice"
            )
            final_text = _META_EMPTY_REPLY_NOTICE
        context.append_agent(
            agent_id=META_LEADER_AGENT_ID,
            agent_name=self._meta_leader_label,
            text=final_text,
            avatar_url="",
        )
        return GroupReply(
            agent_id=META_LEADER_AGENT_ID,
            avatar_name=self._meta_leader_label,
            avatar_url="",
            content=final_text,
            skipped=False,
            event_type="group_reply",
        )

    def _resolve_member_card_overlay(
        self, group_id: str, avatar_id: str
    ) -> tuple[Any, str, int]:
        """Resolve the project member card for one group member, if any.

        Returns (card, team_id, card_version). Any failure falls back to
        (None, "", 0) so the turn keeps the base avatar configuration.
        """
        try:
            team_registry = getattr(self, "_overlay_team_registry", None)
            if team_registry is None:
                from agenticx.team.registry import TeamRegistry

                team_registry = TeamRegistry()
                self._overlay_team_registry = team_registry
            group_registry = getattr(self, "_overlay_group_registry", None)
            if group_registry is None:
                from agenticx.avatar.group_chat import GroupChatRegistry

                group_registry = GroupChatRegistry()
                self._overlay_group_registry = group_registry
            gid = str(group_id or "").strip()
            if not gid:
                return None, "", 0
            group = None
            try:
                group = group_registry.get_group(gid)
            except Exception:
                group = None
            team_id = str(getattr(group, "team_id", "") or "").strip()
            if not team_id:
                for candidate in team_registry.list_teams():
                    if str(getattr(candidate, "group_id", "") or "").strip() == gid:
                        team_id = str(getattr(candidate, "id", "") or "").strip()
                        break
            if not team_id:
                return None, "", 0
            target_avatar_id = str(avatar_id or "").strip()
            for member in team_registry.list_members(team_id):
                if str(getattr(member, "avatar_id", "") or "").strip() == target_avatar_id:
                    card = getattr(member, "card", None)
                    if not isinstance(card, dict):
                        return None, team_id, 0
                    try:
                        card_version = int(getattr(member, "card_version", 0) or 0)
                    except (TypeError, ValueError):
                        card_version = 0
                    return card, team_id, card_version
            return None, team_id, 0
        except Exception:
            return None, "", 0

    async def _run_one_target(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_id: str,
        group_name: str,
        avatar_id: str,
        user_input: str,
        quoted_content: str,
        should_stop: Callable[[], Any],
        force_reply: bool,
        user_display_name: str = "我",
        progress_queue: asyncio.Queue[GroupReply] | None = None,
        extra_instruction: str = "",
    ) -> GroupReply:
        addressing = self._group_user_addressing_rules(user_display_name)
        if avatar_id == META_LEADER_AGENT_ID:
            avatar_name = self._meta_leader_label
            avatar_role = "Group Leader"
            avatar_prompt = (
                "你是群聊组长兼项目经理。优先用工具（搜索、查文档）研究问题后给出有信号量的短答复；"
                "仅在真正需要专业成员动手执行时才 @ 委派。"
                "默认微信群短聊风格；仅用户明确要报告/清单/长文时才展开。"
                "工具过程由系统状态卡展示，正文不要倒原始 JSON；"
                "时效事实必须先真正调用 web_search，禁止空口说「搜了」。"
            )
            avatar_url = ""
            provider = getattr(base_session, "provider_name", None)
            model = getattr(base_session, "model_name", None)
        else:
            avatar = self.avatar_registry.get_avatar(avatar_id)
            if avatar is None:
                return GroupReply(
                    agent_id=avatar_id,
                    avatar_name=avatar_id,
                    avatar_url="",
                    content="",
                    skipped=True,
                    error=f"unknown avatar_id: {avatar_id}",
                    event_type="group_skipped",
                )
            avatar_name = str(getattr(avatar, "name", "") or avatar_id)
            avatar_role = str(getattr(avatar, "role", "") or "").strip()
            avatar_prompt = str(getattr(avatar, "system_prompt", "") or "").strip()
            avatar_url = str(getattr(avatar, "avatar_url", "") or "")
            provider = str(getattr(avatar, "default_provider", "") or "") or getattr(base_session, "provider_name", None)
            model = str(getattr(avatar, "default_model", "") or "") or getattr(base_session, "model_name", None)
        effective_tools: list = list(_group_chat_tools())
        overlay_card: Any = None
        overlay_team_id = ""
        overlay_card_version = 0
        if avatar_id != META_LEADER_AGENT_ID:
            overlay_card, overlay_team_id, overlay_card_version = (
                self._resolve_member_card_overlay(group_id, avatar_id)
            )
            avatar_prompt, effective_tools = apply_member_card_overlay(
                base_prompt=avatar_prompt,
                tools=effective_tools,
                card=overlay_card,
            )
        if await self._should_stop_for_agent(should_stop, avatar_id):
            return GroupReply(
                agent_id=avatar_id,
                avatar_name=avatar_name,
                avatar_url=avatar_url,
                content="",
                skipped=True,
                event_type="group_skipped",
            )
        llm = self.llm_factory(provider or None, model or None)

        local_session = StudioSession(provider_name=provider, model_name=model)
        local_session.workspace_dir = getattr(base_session, "workspace_dir", None)
        local_session.context_files = dict(getattr(base_session, "context_files", {}) or {})
        local_session.taskspaces = list(getattr(base_session, "taskspaces", []) or [])
        artifact_before = scan_artifact_snapshot(local_session.taskspaces)
        setattr(local_session, "_team_manager", getattr(base_session, "_team_manager", None))
        setattr(local_session, "_session_manager", getattr(base_session, "_session_manager", None))
        setattr(local_session, "__group_chat_mode", True)
        _copy_group_member_runtime_flags(base_session, local_session)
        _bind_group_local_session(base_session, local_session)
        if isinstance(overlay_card, dict):
            setattr(local_session, "_member_card_version", overlay_card_version)
            setattr(local_session, "_member_card_team_id", overlay_team_id)

        dialogue_context = context.render_recent_dialogue()
        force_rule = (
            "- 本轮用户明确点名你，你必须给出明确回复；"
            "即使暂无增量，也要短答「目前没有新增结论」并说明原因，不得输出 __SKIP__。\n"
            if force_reply
            else "- 若本轮问题与你职责无关，请只输出 __SKIP__（不要输出任何解释）。\n"
        )
        system_prompt = (
            f"你是群聊数字分身：{avatar_name}\n"
            f"角色：{avatar_role or 'General Assistant'}\n"
            f"所在群聊：{group_name}\n"
            f"群聊ID：{group_id}\n\n"
            f"{addressing}\n"
            f"{build_current_time_block()}"
            f"{_build_web_search_capability_block()}"
            "## 行为要求\n"
            "- 你是微信群聊中的一个成员，遵循自然对话风格。\n"
            f"{force_rule}"
            "- 若需要回答，请直接给完整答案，不要流式、不分段。\n"
            "- 默认短聊：像真人在微信群里说话——先结论，再补 2–5 个关键点；"
            "不要主动输出长报告、完整验收清单、大段对照表或说明书式长文。\n"
            "- 仅当用户明确要「报告 / 验收清单 / 完整方案 / 详细表格 / 长文」，"
            "或当前问题显然是在交付文档材料时，才仔细展开长篇；否则保持短回复，细项留给追问。\n"
            "- 回答有执行性，贴合你的角色职责；能一句话说清就不要写成章节。\n"
            "- 你能看到其他成员最近发言，可基于上下文补充或纠正。\n"
            "- 群里有人被点名时，这一轮就让当事人先答；你没被点到又没有独特信息，就只输出 __SKIP__。\n"
            "- 接话要顺着「最近群聊上下文」里**已经发出**的内容往下说；"
            "不要猜别人接下来会说什么，也不要把别人刚说过的话换个说法再说一遍。\n"
            "- 宁可不说，也不要为了凑一句而输出没有信息量的客套或复述；"
            "但如果这事明显该有人接、而群里没人接，你就补位。\n"
            "- 查看「最近群聊上下文」，若已有成员提出了相同的澄清问题，不要重复；"
            "给出你独特的专业判断、不同视角，或主动用工具查找答案。\n"
            "- 当你能通过搜索等工具找到答案时，优先研究后直接给出结论，而非反问用户。\n\n"
            f"{_GROUP_CONTROL_PLANE_CONTRACT}\n"
            "## 群共享工作区\n"
            f"- 当前工作目录：{getattr(base_session, 'workspace_dir', None) or ''}\n"
            "- 需要交付长文、代码、数据时写入该目录或已绑定 taskspace。\n"
            "- 结论只需 1–3 句；系统会自动把本轮新增/修改文件显示为产物芯片。不要在正文写 FINAL。\n"
            "- 不要伪造路径，不要把未写成的文件说成已交付。\n"
            "- 用户明确要求全文贴群时，按用户要求直接回答。\n"
            f"{str(extra_instruction or '').strip()}\n"
            f"## 你的长期指令\n{avatar_prompt or '(无)'}\n\n"
            f"## 最近群聊上下文\n{dialogue_context}\n"
        )
        system_prompt = _append_context_files_block(system_prompt, local_session)
        try:
            from agenticx.runtime.work_items import build_work_items_prompt_block

            wi_block = build_work_items_prompt_block(group_id)
            if wi_block:
                system_prompt = f"{system_prompt}\n{wi_block}"
        except Exception:
            pass
        if isinstance(overlay_card, dict):
            card_skills = overlay_card.get("skills")
            if isinstance(card_skills, list) and card_skills:
                try:
                    from agenticx.skills.resident import build_resident_skills_block

                    skill_names = [
                        name
                        for name in card_skills
                        if isinstance(name, str) and name.strip()
                    ]
                    if skill_names:
                        resident_block, _dropped = build_resident_skills_block(
                            skill_names
                        )
                        if resident_block:
                            system_prompt = f"{system_prompt.rstrip()}\n\n{resident_block}"
                except Exception:
                    pass
        # Graph Runtime interventions queued on the owner session scratchpad.
        try:
            from agenticx.runtime.graph.intervene import consume_graph_directives

            owner_pad = getattr(base_session, "scratchpad", None)
            if isinstance(owner_pad, dict):
                gdirs = consume_graph_directives(owner_pad, str(avatar_id))
                if gdirs:
                    joined = "\n".join(f"- {d}" for d in gdirs)
                    system_prompt = (
                        f"{system_prompt}\n"
                        "## Graph intervention (authoritative)\n"
                        f"{joined}\n"
                    )
        except Exception:
            pass
        if quoted_content.strip():
            local_user_input = f"{user_input}\n\n[用户引用内容]\n{quoted_content.strip()}"
        else:
            local_user_input = user_input

        confirm_gate = (
            self._confirm_gate_factory(avatar_id)
            if self._confirm_gate_factory is not None
            else AsyncConfirmGate()
        )
        clarify_gate = (
            self._clarify_gate_factory(avatar_id)
            if self._clarify_gate_factory is not None
            else AsyncClarifyGate()
        )
        runtime = AgentRuntime(
            llm,
            confirm_gate,
            max_tool_rounds=self.max_tool_rounds,
            clarify_gate=clarify_gate,
        )
        graph_run_id = self._graph_run_id_of(base_session)
        graph_node_id = self._graph_node_id_for_agent(avatar_id)
        try:
            from agenticx.runtime.work_items import get_work_item_store

            store = get_work_item_store()
            for item in store.list_items(group_id):
                if (
                    item.owner_id == avatar_id
                    and item.status == "open"
                    and store.blockers_accepted(group_id, item)
                ):
                    store.mark_in_progress(group_id, item.id, expected_version=item.version)
                    break
        except Exception:
            pass
        if progress_queue is not None:
            progress_queue.put_nowait(
                self._progress_reply(
                    agent_id=avatar_id,
                    avatar_name=avatar_name,
                    avatar_url=avatar_url,
                    text="已接收任务，正在分析...",
                    graph_run_id=graph_run_id,
                    graph_node_id=graph_node_id,
                )
            )
        final_text = ""
        error_text = ""
        successful_tool_results = 0
        successful_web_search = False
        _sp = getattr(base_session, "scratchpad", None)
        if not isinstance(_sp, dict):
            _sp = {}
        _turn_images = list(_sp.get("__group_turn_image_inputs__") or [])
        _turn_hist = list(_sp.get("__group_turn_history_attachments__") or [])
        _user_message_content = None
        if is_vision_capable(str(provider or ""), str(model or "")):
            _user_message_content = _group_turn_image_blocks(
                local_user_input, _turn_images, _turn_hist
            )
        async for event in runtime.run_turn(
            local_user_input,
            local_session,
            should_stop=lambda: self._should_stop_for_agent(should_stop, avatar_id),
            agent_id=avatar_id,
            tools=effective_tools,
            system_prompt=system_prompt,
            usage_session_id=str(getattr(base_session, "_usage_owner_session_id", "") or ""),
            usage_avatar_id=str(avatar_id or ""),
            user_message_content=_user_message_content,
            history_user_attachments=_turn_hist or None,
        ):
            if progress_queue is not None:
                progress_text = self._runtime_event_to_progress_text(event.type, event.data)
                group_evt_type = self._runtime_event_to_group_event_type(event.type)
                if self._should_enqueue_runtime_event(event.type, progress_text):
                    confirm_request_id = (
                        str(event.data.get("id", "") or "")
                        if group_evt_type in ("group_blocked", "group_clarification")
                        else ""
                    )
                    raw_confirm_context = (
                        event.data.get("context") if group_evt_type == "group_blocked" else None
                    )
                    confirm_context = (
                        dict(raw_confirm_context)
                        if isinstance(raw_confirm_context, dict)
                        else {}
                    )
                    tool_step = self._runtime_event_to_tool_step(event.type, event.data)
                    tool_detail = self._runtime_event_to_tool_detail(event.type, event.data)
                    raw_opts = event.data.get("options") if group_evt_type == "group_clarification" else None
                    clarify_options = (
                        [str(o).strip() for o in raw_opts if str(o).strip()]
                        if isinstance(raw_opts, list)
                        else []
                    )
                    progress_queue.put_nowait(
                        GroupReply(
                            agent_id=avatar_id,
                            avatar_name=avatar_name,
                            avatar_url=avatar_url,
                            content=progress_text
                            or str(event.data.get("prompt", "") or event.data.get("question", "") or "").strip()
                            or "等待你的输入后继续",
                            skipped=True,
                            event_type=group_evt_type,
                            confirm_request_id=confirm_request_id,
                            confirm_context=confirm_context,
                            graph_run_id=graph_run_id,
                            graph_node_id=graph_node_id,
                            tool_name=tool_step.get("tool_name", ""),
                            tool_phase=tool_step.get("tool_phase", ""),
                            tool_call_id=tool_step.get("tool_call_id", ""),
                            tool_detail=tool_detail,
                            clarify_options=clarify_options,
                            clarify_allow_free_text=event.data.get("allow_free_text") is not False,
                        )
                    )
            if event.type == EventType.TOKEN.value and progress_queue is not None:
                token_reply = self._token_event_to_group_reply(
                    agent_id=avatar_id,
                    avatar_name=avatar_name,
                    avatar_url=avatar_url,
                    data=event.data if isinstance(event.data, Mapping) else {},
                    graph_run_id=graph_run_id,
                    graph_node_id=graph_node_id,
                )
                if token_reply is not None:
                    progress_queue.put_nowait(token_reply)
            if event.type == EventType.TOOL_RESULT.value:
                data = event.data if isinstance(event.data, Mapping) else {}
                if _tool_result_succeeded(data):
                    successful_tool_results += 1
                    tool_name = str(data.get("name") or data.get("tool_name") or "").strip()
                    if tool_name == "web_search":
                        successful_web_search = True
            if event.type == EventType.FINAL.value:
                final_text = _strip_visible_final_marker(
                    str(event.data.get("text", "") or "").strip()
                )
            elif event.type == EventType.ERROR.value:
                error_text = str(event.data.get("text", "") or "").strip()
        artifact_after = scan_artifact_snapshot(local_session.taskspaces)
        if (
            self._should_stop_agent_cb is not None
            and not final_text.strip()
            and await self._should_stop_for_agent(lambda: False, avatar_id)
        ):
            return GroupReply(
                agent_id=avatar_id,
                avatar_name=avatar_name,
                avatar_url=avatar_url,
                content="",
                skipped=True,
                event_type="group_skipped",
            )
        skipped = (not final_text) or final_text == "__SKIP__"
        if skipped and not error_text:
            return GroupReply(
                agent_id=avatar_id,
                avatar_name=avatar_name,
                avatar_url=avatar_url,
                content="",
                skipped=True,
                event_type="group_skipped",
            )
        if error_text and not final_text:
            return GroupReply(
                agent_id=avatar_id,
                avatar_name=avatar_name,
                avatar_url=avatar_url,
                content="",
                skipped=False,
                error=error_text,
                event_type="group_reply",
            )
        artifacts = _group_artifacts_from_paths(
            changed_artifact_paths(artifact_before, artifact_after)
        )
        if artifacts:
            try:
                from agenticx.runtime.work_items import submit_owner_delivery

                submit_owner_delivery(
                    group_id,
                    avatar_id,
                    [item.source_path for item in artifacts],
                )
            except Exception:
                pass
        reply = GroupReply(
            agent_id=avatar_id,
            avatar_name=avatar_name,
            avatar_url=avatar_url,
            content=final_text,
            skipped=False,
            event_type="group_reply",
            successful_tool_results=successful_tool_results,
            successful_web_search=successful_web_search,
            artifacts=artifacts,
        )
        reply = _apply_execution_evidence_gate(reply)
        attachments = [
            {
                "name": item.name,
                "mime_type": item.mime_type,
                "size": item.size,
                "source_path": item.source_path,
                "reference_token": True,
                "kind": "context_file",
            }
            for item in artifacts
        ]
        context.append_agent(
            agent_id=avatar_id,
            agent_name=avatar_name,
            text=reply.content,
            avatar_url=avatar_url,
            attachments=attachments or None,
        )
        return reply

    async def _run_one_target_stream(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_id: str,
        group_name: str,
        avatar_id: str,
        user_input: str,
        quoted_content: str,
        should_stop: Callable[[], Any],
        force_reply: bool,
        user_display_name: str = "我",
        extra_instruction: str = "",
    ) -> AsyncGenerator[GroupReply, None]:
        """Stream target progress events, then final reply/skipped."""
        queue: asyncio.Queue[GroupReply] = asyncio.Queue()
        task = asyncio.create_task(
            self._run_one_target(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=avatar_id,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                force_reply=force_reply,
                user_display_name=user_display_name,
                progress_queue=queue,
                extra_instruction=extra_instruction,
            )
        )
        while not task.done():
            try:
                progress = await asyncio.wait_for(queue.get(), timeout=0.2)
                if self._should_forward_progress(progress):
                    yield progress
            except asyncio.TimeoutError:
                continue
        while not queue.empty():
            progress = queue.get_nowait()
            if self._should_forward_progress(progress):
                yield progress
        yield await task

    async def _emit_broadcast_all_confirm(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_id: str,
        group_avatar_ids: Sequence[str],
        member_count: int,
        user_input: str,
        quoted_content: str,
    ) -> AsyncGenerator[GroupReply, None]:
        pad = _ensure_session_scratchpad(base_session)
        pad[_broadcast_all_pending_key(group_id)] = {
            "user_input": user_input,
            "quoted_content": quoted_content,
        }
        confirm_text = (
            f"这轮是全员回答。当前群有 {member_count} 位成员，一次全部开口会比较长。"
            "确认的话回复「继续」或「全员」，我再按顺序请每位成员发言。"
        )
        context.clear_active_thread()
        for ge in self._project_h2a_fanout(
            base_session=base_session,
            group_id=group_id,
            group_avatar_ids=group_avatar_ids,
            target_agent_ids=[META_LEADER_AGENT_ID],
        ):
            yield ge
        yield self._typing_event(META_LEADER_AGENT_ID, self._meta_leader_label)
        context.append_agent(
            agent_id=META_LEADER_AGENT_ID,
            agent_name=self._meta_leader_label,
            text=confirm_text,
        )
        yield GroupReply(
            agent_id=META_LEADER_AGENT_ID,
            avatar_name=self._meta_leader_label,
            avatar_url="",
            content=confirm_text,
            skipped=False,
            event_type="group_reply",
        )

    async def _run_broadcast_all_members(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_id: str,
        group_name: str,
        group_avatar_ids: Sequence[str],
        valid_members: Sequence[str],
        user_input: str,
        quoted_content: str,
        should_stop: Callable[[], Any],
        user_display_name: str,
        responded_this_turn: set[str],
    ) -> AsyncGenerator[GroupReply, None]:
        candidates = [str(x).strip() for x in valid_members if str(x).strip()]
        candidates, broadcast_skips = self._filter_dispatch_targets(
            group_id=group_id,
            targets=candidates,
            mentioned_avatar_ids=[],
        )
        for skip in broadcast_skips:
            yield skip
        context.clear_active_thread()
        if candidates:
            for ge in self._project_h2a_fanout(
                base_session=base_session,
                group_id=group_id,
                group_avatar_ids=group_avatar_ids,
                target_agent_ids=candidates,
            ):
                yield ge
        for target in candidates:
            if await self._should_stop(should_stop):
                return
            av = self.avatar_registry.get_avatar(target)
            ty_name = str(getattr(av, "name", "") or target) if av else target
            yield self._typing_event(target, ty_name)
            if await self._should_stop(should_stop):
                return
            reply: GroupReply | None = None
            async for target_evt in self._run_one_target_stream(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=target,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                force_reply=True,
                user_display_name=user_display_name,
                extra_instruction=_BROADCAST_ALL_INSTRUCTION,
            ):
                yield target_evt
                if target_evt.event_type in {"group_reply", "group_skipped"}:
                    reply = target_evt
            if reply is None:
                continue
            self._record_turn_response(responded_this_turn, reply)
            if not reply.skipped and reply.content.strip():
                context.bump_active_thread(
                    partner_id=reply.agent_id,
                    partner_name=reply.avatar_name,
                    last_topic=user_input[:120],
                )
            async for fu in self._emit_mention_follow_ups(
                reply=reply,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=user_display_name,
                hops=_get_mention_hops(),
                responded_this_turn=responded_this_turn,
            ):
                yield fu

    async def _run_intelligent_turn(
        self,
        *,
        base_session: StudioSession,
        context: GroupChatContext,
        group_id: str,
        group_name: str,
        group_avatar_ids: Sequence[str],
        mentioned_avatar_ids: Sequence[str],
        user_input: str,
        quoted_content: str,
        should_stop: Callable[[], Any],
        user_display_name: str = "我",
    ) -> AsyncGenerator[GroupReply, None]:
        valid_members = [str(x).strip() for x in group_avatar_ids if str(x).strip()]
        mention_set = {str(i).strip() for i in mentioned_avatar_ids if str(i).strip()}
        responded_this_turn: set[str] = set()
        # ── Auto-dispatch to Workforce path for complex multi-step tasks ──────
        # If the user did NOT @-mention anyone AND the message looks like a
        # multi-step task AND we have at least 2 members, hand off to the
        # team / Workforce path so the user gets structured task decomposition
        # without having to choose a routing strategy.
        explicit_member_mentions = [m for m in mention_set if m in valid_members]
        if (
            not explicit_member_mentions
            and META_LEADER_AGENT_ID not in mention_set
            and len(valid_members) >= 2
            and _is_complex_multistep_task(user_input)
        ):
            async for reply in self._run_team_turn(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                group_avatar_ids=group_avatar_ids,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                user_display_name=user_display_name,
            ):
                yield reply
            return
        # ── Explicit all-member speak ("各自介绍") before open_floor / intent ─
        pad = _ensure_session_scratchpad(base_session)
        pending_key = _broadcast_all_pending_key(group_id)
        pending_raw = pad.get(pending_key)
        pending = pending_raw if isinstance(pending_raw, dict) else None
        if not explicit_member_mentions:
            hit_request = _is_broadcast_all_request(user_input)
            hit_affirm = _is_broadcast_all_affirmation(user_input)
            if pending is not None and (hit_affirm or hit_request):
                pad.pop(pending_key, None)
                stored_input = str(pending.get("user_input") or "").strip()
                stored_quoted = str(pending.get("quoted_content") or "")
                use_stored = bool(hit_affirm and not hit_request and stored_input)
                async for reply in self._run_broadcast_all_members(
                    base_session=base_session,
                    context=context,
                    group_id=group_id,
                    group_name=group_name,
                    group_avatar_ids=group_avatar_ids,
                    valid_members=valid_members,
                    user_input=stored_input if use_stored else user_input,
                    quoted_content=stored_quoted if use_stored else quoted_content,
                    should_stop=should_stop,
                    user_display_name=user_display_name,
                    responded_this_turn=responded_this_turn,
                ):
                    yield reply
                return
            if pending is not None:
                pad.pop(pending_key, None)
            if hit_request:
                if len(valid_members) > _BROADCAST_ALL_ASK_THRESHOLD:
                    async for reply in self._emit_broadcast_all_confirm(
                        base_session=base_session,
                        context=context,
                        group_id=group_id,
                        group_avatar_ids=group_avatar_ids,
                        member_count=len(valid_members),
                        user_input=user_input,
                        quoted_content=quoted_content,
                    ):
                        yield reply
                    return
                async for reply in self._run_broadcast_all_members(
                    base_session=base_session,
                    context=context,
                    group_id=group_id,
                    group_name=group_name,
                    group_avatar_ids=group_avatar_ids,
                    valid_members=valid_members,
                    user_input=user_input,
                    quoted_content=quoted_content,
                    should_stop=should_stop,
                    user_display_name=user_display_name,
                    responded_this_turn=responded_this_turn,
                ):
                    yield reply
                return
        # ── Open-call broadcast questions go to Near first ─────────────────
        # When the user is broadcasting to the group ("群里谁能…", "哪位…")
        # without naming anyone, prefer the meta leader (Near) as the
        # primary responder and let her optionally point to one relevant
        # member at the end. This avoids silently funnelling every open
        # question to a single member via single-target route_to.
        if (
            not explicit_member_mentions
            and META_LEADER_AGENT_ID not in mention_set
            and len(valid_members) >= 1
            and _is_open_call_question(user_input)
        ):
            context.clear_active_thread()
            for ge in self._project_h2a_fanout(
                base_session=base_session,
                group_id=group_id,
                group_avatar_ids=group_avatar_ids,
                target_agent_ids=[META_LEADER_AGENT_ID],
            ):
                yield ge
            yield self._typing_event(META_LEADER_AGENT_ID, self._meta_leader_label)
            if await self._should_stop(should_stop):
                return
            pm = None
            async for pm_evt in self._run_one_target_stream(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=META_LEADER_AGENT_ID,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                force_reply=True,
                user_display_name=user_display_name,
                extra_instruction=(
                    "用户在群里发起的是开放性提问（『群里谁能…』『哪位…』），请你以项目经理身份"
                    "**直接给出一句到三句话的核心答案**；如确实存在某位成员更适合补充细节，"
                    "可在结尾追加一行『需要 XX 的细节可以问 @某某』，不要把主答交给成员。"
                ),
            ):
                yield pm_evt
                if pm_evt.event_type in {"group_reply", "group_skipped"}:
                    pm = pm_evt
            if pm is None:
                return
            self._record_turn_response(responded_this_turn, pm)
            async for fu in self._emit_mention_follow_ups(
                reply=pm,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=user_display_name,
                hops=_get_mention_hops(),
                responded_this_turn=responded_this_turn,
            ):
                yield fu
            return
        if META_LEADER_AGENT_ID in mention_set:
            context.clear_active_thread()
            for ge in self._project_h2a_fanout(
                base_session=base_session,
                group_id=group_id,
                group_avatar_ids=group_avatar_ids,
                target_agent_ids=[META_LEADER_AGENT_ID],
            ):
                yield ge
            yield self._typing_event(META_LEADER_AGENT_ID, self._meta_leader_label)
            if await self._should_stop(should_stop):
                return
            meta_user_input = (
                f"{user_input}\n\n[系统提示] 用户点名由你（组长）回答，请直接对用户作答。"
            )
            pm_reply: GroupReply | None = None
            async for pm_evt in self._run_one_target_stream(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=META_LEADER_AGENT_ID,
                user_input=meta_user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                force_reply=True,
                user_display_name=user_display_name,
            ):
                yield pm_evt
                if pm_evt.event_type in {"group_reply", "group_skipped"}:
                    pm_reply = pm_evt
            if pm_reply is None:
                return
            self._record_turn_response(responded_this_turn, pm_reply)
            async for fu in self._emit_mention_follow_ups(
                reply=pm_reply,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=user_display_name,
                hops=_get_mention_hops(),
                responded_this_turn=responded_this_turn,
            ):
                yield fu
            return
        explicit = [x for x in valid_members if x in mention_set]
        settings = load_typesafe_settings()
        emit_jev = self._should_emit_jev_events(explicit, settings)
        if emit_jev and settings.has_key:
            yield self._jev_pending_reply()
        decision = await self._analyze_intent(
            base_session=base_session,
            context=context,
            group_name=group_name,
            group_avatar_ids=valid_members,
            user_input=user_input,
            explicit_targets=explicit,
        )
        if emit_jev:
            yield self._jev_decision_reply(decision, self._graph_member_labels(valid_members))
        if explicit and decision.action == "meta_direct":
            decision = IntentDecision(
                action="route_to",
                target_ids=list(explicit),
                reason=f"{decision.reason}|explicit_member_override",
                requires_execution=decision.requires_execution,
                source=decision.source,
                model=decision.model,
                confidence=decision.confidence,
                probabilities=decision.probabilities,
                gate=decision.gate,
                fallback_reason=decision.fallback_reason,
                noul_execution=decision.noul_execution,
                requested_model=decision.requested_model,
                latency_ms=decision.latency_ms,
            )
        if decision.action == "meta_direct":
            context.clear_active_thread()
            for ge in self._project_h2a_fanout(
                base_session=base_session,
                group_id=group_id,
                group_avatar_ids=group_avatar_ids,
                target_agent_ids=[META_LEADER_AGENT_ID],
            ):
                yield ge
            yield self._typing_event(META_LEADER_AGENT_ID, self._meta_leader_label)
            if await self._should_stop(should_stop):
                return
            facts = self._collect_group_execution_facts(base_session)
            extra_instruction = "请从项目经理视角直接回答。"
            zero_exec_progress = _is_progress_query(user_input) and not facts.has_any_execution
            if zero_exec_progress:
                extra_instruction = (
                    "本会话尚无任何成员实际执行记录，请如实说明还没开始，"
                    "不要描述任何产出或完成度。\n"
                    + extra_instruction
                )
            must_execute = bool(decision.requires_execution)
            if must_execute:
                extra_instruction = (
                    f"{extra_instruction}\n{_EXECUTION_TURN_INSTRUCTION}"
                    if extra_instruction.strip()
                    else _EXECUTION_TURN_INSTRUCTION
                )
            pm = None
            async for pm_evt in self._run_one_target_stream(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=META_LEADER_AGENT_ID,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                force_reply=True,
                user_display_name=user_display_name,
                extra_instruction=extra_instruction,
            ):
                if (
                    zero_exec_progress
                    and pm_evt.event_type in {"group_reply", "group_skipped"}
                ):
                    pm_evt = _append_zero_exec_fallback(pm_evt, facts)
                yield pm_evt
                if pm_evt.event_type in {"group_reply", "group_skipped"}:
                    pm = pm_evt
            if pm is None:
                return
            self._record_turn_response(responded_this_turn, pm)
            async for fu in self._emit_mention_follow_ups(
                reply=pm,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=user_display_name,
                hops=_get_mention_hops(),
                responded_this_turn=responded_this_turn,
            ):
                yield fu
            return
        if decision.action == "open_floor":
            context.clear_active_thread()
            candidates = [x for x in decision.target_ids if x in valid_members]
            if not candidates:
                candidates = valid_members[: group_open_floor_max_speakers()]
            candidates = candidates[: group_open_floor_max_speakers()]
            candidates, floor_skips = self._filter_dispatch_targets(
                group_id=group_id,
                targets=candidates,
                mentioned_avatar_ids=list(mention_set),
            )
            for skip in floor_skips:
                yield skip
            if candidates:
                for ge in self._project_h2a_fanout(
                    base_session=base_session,
                    group_id=group_id,
                    group_avatar_ids=group_avatar_ids,
                    target_agent_ids=candidates,
                ):
                    yield ge
            spoken_texts: list[str] = []
            for target in candidates:
                if await self._should_stop(should_stop):
                    return
                av = self.avatar_registry.get_avatar(target)
                ty_name = str(getattr(av, "name", "") or target) if av else target
                yield self._typing_event(target, ty_name)
                if await self._should_stop(should_stop):
                    return
                reply: GroupReply | None = None
                async for target_evt in self._run_one_target_stream(
                    base_session=base_session,
                    context=context,
                    group_id=group_id,
                    group_name=group_name,
                    avatar_id=target,
                    user_input=user_input,
                    quoted_content=quoted_content,
                    should_stop=should_stop,
                    force_reply=False,
                    user_display_name=user_display_name,
                ):
                    if target_evt.event_type == "group_reply" and _is_verbatim_duplicate(
                        target_evt.content, spoken_texts
                    ):
                        # 跟本轮已经发出的正文一字不差 → 不再发第二条一样的气泡
                        target_evt = GroupReply(
                            agent_id=target_evt.agent_id,
                            avatar_name=target_evt.avatar_name,
                            avatar_url=target_evt.avatar_url,
                            content="",
                            skipped=True,
                            event_type="group_skipped",
                        )
                    yield target_evt
                    if target_evt.event_type in {"group_reply", "group_skipped"}:
                        reply = target_evt
                if reply is None:
                    continue
                self._record_turn_response(responded_this_turn, reply)
                if not reply.skipped and reply.content.strip():
                    spoken_texts.append(reply.content)
                    context.bump_active_thread(
                        partner_id=reply.agent_id,
                        partner_name=reply.avatar_name,
                        last_topic=user_input[:120],
                    )
                async for fu in self._emit_mention_follow_ups(
                    reply=reply,
                    group_avatar_ids=group_avatar_ids,
                    base_session=base_session,
                    context=context,
                    group_id=group_id,
                    group_name=group_name,
                    should_stop=should_stop,
                    user_display_name=user_display_name,
                    hops=_get_mention_hops(),
                    responded_this_turn=responded_this_turn,
                ):
                    yield fu
            if spoken_texts:
                return
            yield self._typing_event(META_LEADER_AGENT_ID, self._meta_leader_label)
            if await self._should_stop(should_stop):
                return
            pm = await self._run_meta_project_manager_reply(
                base_session=base_session,
                context=context,
                group_name=group_name,
                user_input=user_input,
                quoted_content=quoted_content,
                extra_instruction=(
                    "群里这会儿没人接话，你随口接一句就行：**1–2 句**，像微信群里群主随手回一下。"
                    "不要点评谁没回、不要催人回答、不要罗列进度或下一步，也不要 @ 任何成员。"
                ),
                user_display_name=user_display_name,
            )
            yield pm
            self._record_turn_response(responded_this_turn, pm)
            async for fu in self._emit_mention_follow_ups(
                reply=pm,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=user_display_name,
                hops=_get_mention_hops(),
                responded_this_turn=responded_this_turn,
            ):
                yield fu
            return
        active_thread = context.get_active_thread()
        primary_targets = [x for x in decision.target_ids if x in valid_members]
        if decision.action == "continue_thread" and active_thread is not None:
            primary_targets = [active_thread.partner_id]
        if not primary_targets and valid_members:
            primary_targets = [valid_members[0]]
        if explicit:
            primary_targets = [x for x in primary_targets if x in explicit]
        else:
            primary_targets = primary_targets[:1]
        primary_targets, route_skips = self._filter_dispatch_targets(
            group_id=group_id,
            targets=primary_targets,
            mentioned_avatar_ids=list(mention_set),
        )
        for skip in route_skips:
            yield skip
        # H2A fan-out: project human→agent MESSAGE edges for God-View.
        if primary_targets:
            for ge in self._project_h2a_fanout(
                base_session=base_session,
                group_id=group_id,
                group_avatar_ids=group_avatar_ids,
                target_agent_ids=primary_targets,
            ):
                yield ge
        any_success = False
        for target in primary_targets:
            if await self._should_stop(should_stop):
                return
            if target == META_LEADER_AGENT_ID:
                ty_name = self._meta_leader_label
            else:
                av = self.avatar_registry.get_avatar(target)
                ty_name = str(getattr(av, "name", "") or target) if av else target
            yield self._typing_event(target, ty_name)
            if await self._should_stop(should_stop):
                return
            reply: GroupReply | None = None
            async for target_evt in self._run_one_target_stream(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=target,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                force_reply=(target in explicit),
                user_display_name=user_display_name,
            ):
                yield target_evt
                if target_evt.event_type in {"group_reply", "group_skipped"}:
                    reply = target_evt
            if reply is None:
                continue
            self._record_turn_response(responded_this_turn, reply)
            async for fu in self._emit_mention_follow_ups(
                reply=reply,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=user_display_name,
                hops=_get_mention_hops(),
                responded_this_turn=responded_this_turn,
            ):
                yield fu
            if not reply.skipped and reply.content.strip():
                any_success = True
                context.bump_active_thread(
                    partner_id=reply.agent_id,
                    partner_name=reply.avatar_name,
                    last_topic=user_input[:120],
                )
        if any_success:
            return
        yield self._typing_event(META_LEADER_AGENT_ID, self._meta_leader_label)
        if await self._should_stop(should_stop):
            return
        pm = await self._run_meta_project_manager_reply(
            base_session=base_session,
            context=context,
            group_name=group_name,
            user_input=user_input,
            quoted_content=quoted_content,
            extra_instruction=_ROUTE_SKIP_FALLBACK_INSTRUCTION,
            user_display_name=user_display_name,
        )
        yield pm
        self._record_turn_response(responded_this_turn, pm)
        async for fu in self._emit_mention_follow_ups(
            reply=pm,
            group_avatar_ids=group_avatar_ids,
            base_session=base_session,
            context=context,
            group_id=group_id,
            group_name=group_name,
            should_stop=should_stop,
            user_display_name=user_display_name,
            hops=_get_mention_hops(),
            responded_this_turn=responded_this_turn,
        ):
            yield fu

    # ──────────────────────────────────────────────────────────────────────────
    # Team routing path (routing == "team")
    # Hybrid stack: WorkforcePattern for *planning*, AgentRuntime for *execution*.
    # See docs/adr/0002-group-chat-workforce-bridge.md for rationale.
    # ──────────────────────────────────────────────────────────────────────────

    @staticmethod
    def _build_planning_agent(name: str, role: str, goal: str) -> "Any":
        """Construct a lightweight core.Agent for the planning layer (decompose/assign)."""
        from agenticx.core.agent import Agent
        return Agent(name=name, role=role, goal=goal, organization_id="agenticx")

    @staticmethod
    def _workforce_event_to_group_reply(
        evt: Any,
        *,
        agent_id: str = "__leader__",
        avatar_name: str = "组长",
        avatar_url: str = "",
    ) -> "GroupReply":
        """Map a WorkforceEvent to a GroupReply so the existing SSE pipeline can stream it."""
        from agenticx.collaboration.workforce.events import WorkforceEvent
        if not isinstance(evt, WorkforceEvent):
            return GroupReply(
                agent_id=agent_id,
                avatar_name=avatar_name,
                avatar_url=avatar_url,
                content=str(evt),
                skipped=True,
                event_type="workforce.unknown",
            )
        data = evt.data or {}
        # Derive readable content for the UI from common data fields.
        content = (
            data.get("text")
            or data.get("result")
            or data.get("task_description")
            or data.get("error")
            or ""
        )
        agent_id_override = evt.agent_id or agent_id
        # Map action → event_type namespace for frontend classification.
        event_type = f"workforce.{evt.action.value}"
        return GroupReply(
            agent_id=agent_id_override,
            avatar_name=avatar_name,
            avatar_url=avatar_url,
            content=str(content).strip(),
            skipped=False,
            event_type=event_type,
        )

    async def _run_team_turn(
        self,
        *,
        base_session: StudioSession,
        context: "GroupChatContext",
        group_id: str,
        group_name: str,
        group_avatar_ids: Sequence[str],
        user_input: str,
        quoted_content: str,
        should_stop: Callable[[], Any],
        user_display_name: str = "我",
    ) -> AsyncGenerator[GroupReply, None]:
        """Bridge routing="team" to WorkforcePattern (planning) + AgentRuntime (execution).

        Hybrid stack strategy (see ADR 0002):
        - Planning layer (decompose_task + assign_tasks): WorkforcePattern / AgentExecutor
        - Execution layer (per-subtask): existing _run_one_target / AgentRuntime
        """
        from agenticx.collaboration.workforce.workforce_pattern import WorkforcePattern
        from agenticx.collaboration.workforce.events import WorkforceEventBus, WorkforceEvent, WorkforceAction
        from agenticx.collaboration.workforce.coordinator import CoordinatorAgent
        from agenticx.collaboration.workforce.task_planner import TaskPlannerAgent
        from agenticx.collaboration.task_lock import get_or_create_task_lock
        from agenticx.core.agent import Agent
        from agenticx.core.task import Task

        provider = getattr(base_session, "provider_name", None)
        model = getattr(base_session, "model_name", None)
        llm = self.llm_factory(provider or None, model or None)

        # ── 1. TaskLock (session-scoped project state) ─────────────────────
        _sid_for_lock = resolve_studio_session_id(base_session) or str(group_id or "")
        task_lock = get_or_create_task_lock(
            project_id=f"group::{group_id}::{_sid_for_lock}"
        )
        task_lock.add_conversation("user", user_input)

        # ── 2. WorkforceEventBus ────────────────────────────────────────────
        event_bus = WorkforceEventBus()
        relay_queue: asyncio.Queue[GroupReply] = asyncio.Queue()

        def _on_event(evt: WorkforceEvent) -> None:
            # resolve avatar_name from agent_id when possible
            av_name = self._meta_leader_label
            aid = evt.agent_id or META_LEADER_AGENT_ID
            if aid not in (META_LEADER_AGENT_ID, None):
                av = self.avatar_registry.get_avatar(aid)
                if av:
                    av_name = str(getattr(av, "name", "") or aid)
            reply = self._workforce_event_to_group_reply(
                evt, agent_id=aid, avatar_name=av_name
            )
            relay_queue.put_nowait(reply)

        event_bus.subscribe(_on_event)

        # ── 3. Construct planning-layer Agents (lightweight, for decompose/assign) ──
        coordinator_agent = Agent(
            name=self._meta_leader_label,
            role="Group Coordinator",
            goal=(
                f"Coordinate tasks in group '{group_name}' and assign them to team members. "
                "At the start of each complex task, use task_experience_retrieve to check for "
                "reusable lessons from previous sessions. After completing a task, use "
                "task_experience_learn to record key findings for future reference."
            ),
            organization_id="agenticx",
        )
        planner_agent = Agent(
            name="TaskPlanner",
            role="Task Planner",
            goal="Decompose complex requests into self-contained subtasks",
            organization_id="agenticx",
        )

        # Map up to MAX_WORKERS_PER_GROUP avatars to Worker objects.
        valid_member_ids = [
            str(aid).strip() for aid in group_avatar_ids
            if str(aid).strip()
        ][:MAX_WORKERS_PER_GROUP]

        worker_agents: list[Agent] = []
        worker_id_to_avatar_id: dict[str, str] = {}

        for avatar_id in valid_member_ids:
            av = self.avatar_registry.get_avatar(avatar_id)
            av_name = str(getattr(av, "name", "") or avatar_id) if av else avatar_id
            av_role = str(getattr(av, "role", "") or "General Assistant") if av else "General Assistant"
            av_goal = str(getattr(av, "system_prompt", "") or "Execute assigned tasks")[:200]
            w_agent = Agent(
                id=avatar_id,
                name=av_name,
                role=av_role,
                goal=av_goal,
                organization_id="agenticx",
            )
            worker_agents.append(w_agent)
            worker_id_to_avatar_id[avatar_id] = avatar_id

        if not worker_agents:
            # Fallback: nothing to orchestrate, skip team mode.
            yield GroupReply(
                agent_id=META_LEADER_AGENT_ID,
                avatar_name=self._meta_leader_label,
                avatar_url="",
                content="群聊没有成员，无法启动 Team 模式。",
                skipped=False,
                event_type="group_reply",
            )
            return

        # ── 4. Build WorkforcePattern (planning layer only) ─────────────────
        pattern = WorkforcePattern(
            coordinator_agent=coordinator_agent,
            task_agent=planner_agent,
            workers=worker_agents,
            llm_provider=llm,
            event_bus=event_bus,
        )
        worker_instances = pattern.worker_instances

        # ── 5. Emit WORKFORCE_STARTED ───────────────────────────────────────
        event_bus.publish(WorkforceEvent(
            action=WorkforceAction.WORKFORCE_STARTED,
            data={"group_name": group_name, "member_count": len(worker_instances)},
        ))

        # Drain relay_queue helper
        async def _drain_relay() -> None:
            while not relay_queue.empty():
                yield relay_queue.get_nowait()

        async for r in _drain_relay():
            yield r

        # ── 6. Planning: decompose ──────────────────────────────────────────
        main_task = Task(
            description=user_input,
            expected_output="Group task execution result",
        )
        try:
            subtasks = await pattern.decompose_task(main_task)
        except Exception as exc:
            yield GroupReply(
                agent_id=META_LEADER_AGENT_ID,
                avatar_name=self._meta_leader_label,
                avatar_url="",
                content="",
                skipped=False,
                error=f"任务分解失败: {exc}",
                event_type="group_reply",
            )
            return

        async for r in _drain_relay():
            yield r

        if not subtasks:
            # No subtasks: let the meta leader handle it directly.
            pm = await self._run_meta_project_manager_reply(
                base_session=base_session,
                context=context,
                group_name=group_name,
                user_input=user_input,
                quoted_content=quoted_content,
                extra_instruction="以项目经理身份直接回答，无需分解任务。",
                user_display_name=user_display_name,
            )
            yield pm
            event_bus.publish(WorkforceEvent(action=WorkforceAction.WORKFORCE_STOPPED, data={}))
            return

        # Cap subtasks.
        if len(subtasks) > MAX_DECOMPOSE_SUBTASKS:
            subtasks = subtasks[:MAX_DECOMPOSE_SUBTASKS]

        # ── 7. Planning: assign ─────────────────────────────────────────────
        try:
            assignment_map = await pattern.coordinator.assign_tasks(
                tasks=subtasks,
                workers=worker_instances,
            )
        except Exception:
            # Fallback: round-robin
            assignment_map = {
                st.id: worker_instances[i % len(worker_instances)].id
                for i, st in enumerate(subtasks)
            }

        async for r in _drain_relay():
            yield r

        # Emit TASK_ASSIGNED for each subtask.
        for subtask in subtasks:
            worker_id = assignment_map.get(subtask.id)
            if worker_id:
                event_bus.publish(WorkforceEvent(
                    action=WorkforceAction.TASK_ASSIGNED,
                    task_id=subtask.id,
                    agent_id=worker_id,
                    data={
                        "task_description": subtask.description,
                        "assignee": worker_id,
                    },
                ))

        async for r in _drain_relay():
            yield r

        # ── 8. Execution: Graph DAG scheduler + AgentRuntime per node ───────
        # Hybrid stack preserved (ADR 0002): Workforce plans; AgentRuntime executes.
        from agenticx.runtime.graph.compiler import compile_workforce_run
        from agenticx.runtime.graph.models import GraphNode
        from agenticx.runtime.graph.scheduler import execute_group_run
        from agenticx.runtime.graph.store import get_default_store

        responded_this_turn: set[str] = set()
        subtask_by_id = {str(st.id): st for st in subtasks}
        session_id = resolve_studio_session_id(base_session)
        if not session_id:
            _log.warning(
                "workforce graph compile missing studio session_id group_id=%s; "
                "refusing to bind GraphRun.session_id to group_id",
                group_id,
            )
        graph_run = compile_workforce_run(
            session_id=session_id,
            group_id=group_id,
            subtasks=subtasks,
            assignment_map={str(k): str(v) for k, v in assignment_map.items()},
        )
        try:
            scratch = getattr(base_session, "scratchpad", None)
            if isinstance(scratch, dict):
                scratch["graph_run_id"] = graph_run.run_id
        except Exception:
            pass

        graph_event_queue: asyncio.Queue[GroupReply] = asyncio.Queue()

        def _on_graph_event(etype: str, data: dict) -> None:
            import json as _json
            node = data.get("node") if isinstance(data, dict) else None
            agent_id = META_LEADER_AGENT_ID
            if isinstance(node, dict) and node.get("agent_id"):
                agent_id = str(node.get("agent_id"))
            graph_event_queue.put_nowait(
                GroupReply(
                    agent_id=agent_id,
                    avatar_name="Graph",
                    avatar_url="",
                    content=_json.dumps(data, ensure_ascii=False),
                    skipped=True,
                    event_type=str(etype),
                )
            )

        async def _drain_graph_events() -> None:
            while not graph_event_queue.empty():
                yield graph_event_queue.get_nowait()

        async def _node_runner(node: GraphNode):
            st = subtask_by_id.get(node.id)
            desc = (st.description if st is not None else node.task_text) or node.task_text
            worker_id = str(node.agent_id or assignment_map.get(node.id, "") or "")
            avatar_id = worker_id_to_avatar_id.get(worker_id, worker_id) or META_LEADER_AGENT_ID

            event_bus.publish(WorkforceEvent(
                action=WorkforceAction.TASK_STARTED,
                task_id=node.id,
                agent_id=avatar_id,
                data={"task_description": desc},
            ))
            async for r in _drain_relay():
                yield r
            async for r in _drain_graph_events():
                yield r

            if avatar_id == META_LEADER_AGENT_ID:
                ty_name = self._meta_leader_label
            else:
                av = self.avatar_registry.get_avatar(avatar_id)
                ty_name = str(getattr(av, "name", "") or avatar_id) if av else avatar_id
            run_ids, wf_skips = self._filter_dispatch_targets(
                group_id=group_id,
                targets=[avatar_id],
                mentioned_avatar_ids=[],
            )
            for skip in wf_skips:
                yield skip
            if not run_ids:
                event_bus.publish(WorkforceEvent(
                    action=WorkforceAction.TASK_FAILED,
                    task_id=node.id,
                    agent_id=avatar_id,
                    data={"error": "dispatch_blocked"},
                ))
                async for r in _drain_relay():
                    yield r
                return
            yield self._typing_event(avatar_id, ty_name)

            subtask_input = desc
            if quoted_content.strip():
                subtask_input = f"{subtask_input}\n\n[用户引用内容]\n{quoted_content.strip()}"
            if node.directives:
                joined = "\n".join(f"- {d}" for d in node.directives)
                subtask_input = (
                    f"{subtask_input}\n\n## Graph intervention (authoritative)\n{joined}"
                )

            reply: GroupReply | None = None
            async for target_evt in self._run_one_target_stream(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                avatar_id=avatar_id,
                user_input=subtask_input,
                quoted_content="",
                should_stop=should_stop,
                force_reply=True,
                user_display_name=user_display_name,
            ):
                yield target_evt
                if target_evt.event_type in {"group_reply", "group_skipped"}:
                    reply = target_evt

            if reply is None or reply.skipped:
                event_bus.publish(WorkforceEvent(
                    action=WorkforceAction.TASK_FAILED,
                    task_id=node.id,
                    agent_id=avatar_id,
                    data={"error": reply.error if reply else "no response"},
                ))
            else:
                self._record_turn_response(responded_this_turn, reply)
                task_lock.add_conversation("assistant", reply.content or "")
                event_bus.publish(WorkforceEvent(
                    action=WorkforceAction.TASK_COMPLETED,
                    task_id=node.id,
                    agent_id=avatar_id,
                    data={"result": (reply.content or "")[:500]},
                ))
            async for r in _drain_relay():
                yield r

        max_parallel = min(4, max(1, len(worker_instances)))
        async for item in execute_group_run(
            graph_run,
            runner=_node_runner,
            on_event=_on_graph_event,
            store=get_default_store(),
            max_parallel=max_parallel,
            should_stop=should_stop,
        ):
            yield item
            async for r in _drain_graph_events():
                yield r

        async for r in _drain_graph_events():
            yield r

        # ── 9. Leader summary ───────────────────────────────────────────────
        if not await self._should_stop(should_stop):
            yield self._typing_event(META_LEADER_AGENT_ID, self._meta_leader_label)
            summary_prompt = (
                f"{user_input}\n\n"
                "[系统] 所有子任务已执行完毕，请以项目经理身份综合以上成员的工作成果，"
                "用微信群短聊风格给出最终答复和下一步建议（默认短，勿主动写长报告）。"
            )
            pm = await self._run_meta_project_manager_reply(
                base_session=base_session,
                context=context,
                group_name=group_name,
                user_input=summary_prompt,
                quoted_content="",
                extra_instruction=(
                    "请综合所有成员成果，给出最终答复。"
                    "默认短聊：结论 + 关键点 + 下一步；仅用户本轮明确要求报告/清单时才展开长文。"
                ),
                user_display_name=user_display_name,
            )
            yield pm
            task_lock.add_conversation("assistant", pm.content or "")

        # ── 10. WORKFORCE_STOPPED ───────────────────────────────────────────
        event_bus.publish(WorkforceEvent(action=WorkforceAction.WORKFORCE_STOPPED, data={}))
        async for r in _drain_relay():
            yield r

    # ──────────────────────────────────────────────────────────────────────────

    async def run_group_turn(
        self,
        *,
        base_session: StudioSession,
        group_id: str,
        group_name: str,
        routing: str,
        group_avatar_ids: Sequence[str],
        mentioned_avatar_ids: Sequence[str],
        user_input: str,
        quoted_content: str,
        quoted_message_id: str = "",
        should_stop: Callable[[], Any],
        user_display_name: str | None = None,
        speaker_user_id: str | None = None,
        image_inputs: Sequence[Mapping[str, Any]] | None = None,
        history_image_attachments: Sequence[Mapping[str, Any]] | None = None,
        skip_user_append: bool = False,
    ) -> AsyncGenerator[GroupReply, None]:
        scratchpad = getattr(base_session, "scratchpad", None)
        if not isinstance(scratchpad, dict):
            scratchpad = {}
            setattr(base_session, "scratchpad", scratchpad)
        turn_images = [dict(item) for item in (image_inputs or []) if isinstance(item, Mapping)]
        turn_history = [
            dict(item) for item in (history_image_attachments or []) if isinstance(item, Mapping)
        ]
        if not turn_history and turn_images:
            turn_history = _attachments_from_image_inputs(turn_images)
        scratchpad["__group_turn_image_inputs__"] = turn_images
        scratchpad["__group_turn_history_attachments__"] = turn_history
        try:
            async for reply in self._iter_group_turn(
                base_session=base_session,
                scratchpad=scratchpad,
                group_id=group_id,
                group_name=group_name,
                routing=routing,
                group_avatar_ids=group_avatar_ids,
                mentioned_avatar_ids=mentioned_avatar_ids,
                user_input=user_input,
                quoted_content=quoted_content,
                quoted_message_id=quoted_message_id,
                should_stop=should_stop,
                user_display_name=user_display_name,
                speaker_user_id=speaker_user_id,
                turn_history=turn_history,
                skip_user_append=skip_user_append,
            ):
                yield reply
        finally:
            scratchpad.pop("__group_turn_image_inputs__", None)
            scratchpad.pop("__group_turn_history_attachments__", None)

    async def _iter_group_turn(
        self,
        *,
        base_session: StudioSession,
        scratchpad: dict[str, Any],
        group_id: str,
        group_name: str,
        routing: str,
        group_avatar_ids: Sequence[str],
        mentioned_avatar_ids: Sequence[str],
        user_input: str,
        quoted_content: str,
        quoted_message_id: str,
        should_stop: Callable[[], Any],
        user_display_name: str | None,
        speaker_user_id: str | None,
        turn_history: list[dict[str, Any]],
        skip_user_append: bool = False,
    ) -> AsyncGenerator[GroupReply, None]:
        setattr(base_session, "__group_avatar_ids", list(group_avatar_ids))
        context = GroupChatContext(base_session, max_items=24)
        udn = str(user_display_name or "").strip() or "我"
        speaker = str(speaker_user_id or "").strip() or "user"
        if not skip_user_append:
            context.append_user(
                user_input,
                sender_name=udn,
                sender_id=speaker,
                quoted_message_id=quoted_message_id,
                quoted_content=quoted_content,
                attachments=turn_history or None,
            )
        resolved_mentions = expand_mentions_with_meta_leader(
            user_input,
            mentioned_avatar_ids,
            self._meta_leader_label,
        )
        plain_mentions = self._plain_targets_in_text(
            user_input,
            group_avatar_ids=group_avatar_ids,
        )
        for tid in plain_mentions:
            if tid not in resolved_mentions:
                resolved_mentions.append(tid)
        if routing == "team":
            async for reply in self._run_team_turn(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                group_avatar_ids=group_avatar_ids,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                user_display_name=udn,
            ):
                yield reply
            return
        if routing == "intelligent":
            async for reply in self._run_intelligent_turn(
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                group_avatar_ids=group_avatar_ids,
                mentioned_avatar_ids=resolved_mentions,
                user_input=user_input,
                quoted_content=quoted_content,
                should_stop=should_stop,
                user_display_name=udn,
            ):
                yield reply
            return
        targets = self.pick_targets(
            group_id=group_id,
            group_avatar_ids=group_avatar_ids,
            routing=routing,
            mentioned_avatar_ids=resolved_mentions,
            scratchpad=scratchpad,
        )
        targets, dispatch_skips = self._filter_dispatch_targets(
            group_id=group_id,
            targets=targets,
            mentioned_avatar_ids=resolved_mentions,
        )
        for skip in dispatch_skips:
            yield skip
        if not targets:
            return

        force_reply_targets = {str(x).strip() for x in resolved_mentions if str(x).strip()}
        responded_this_turn: set[str] = set()
        progress_q: asyncio.Queue[GroupReply] = asyncio.Queue()
        tasks = [
            asyncio.create_task(
                self._run_one_target(
                    base_session=base_session,
                    context=context,
                    group_id=group_id,
                    group_name=group_name,
                    avatar_id=aid,
                    user_input=user_input,
                    quoted_content=quoted_content,
                    should_stop=should_stop,
                    force_reply=(aid in force_reply_targets),
                    user_display_name=udn,
                    progress_queue=progress_q,
                )
            )
            for aid in targets
        ]
        parallel_replies: list[GroupReply] = []
        pending = set(tasks)

        def _drain_progress() -> list[GroupReply]:
            drained: list[GroupReply] = []
            while True:
                try:
                    evt = progress_q.get_nowait()
                except asyncio.QueueEmpty:
                    break
                if self._should_forward_progress(evt):
                    drained.append(evt)
            return drained

        while pending:
            for evt in _drain_progress():
                yield evt
            if await self._should_stop(should_stop):
                for t in pending:
                    t.cancel()
                break
            done, pending = await asyncio.wait(
                pending, timeout=0.2, return_when=asyncio.FIRST_COMPLETED
            )
            for t in done:
                try:
                    r = t.result()
                except Exception as exc:
                    err_reply = GroupReply(
                        agent_id="unknown",
                        avatar_name="unknown",
                        avatar_url="",
                        content="",
                        skipped=False,
                        error=str(exc),
                    )
                    self._record_turn_response(responded_this_turn, err_reply)
                    parallel_replies.append(err_reply)
                    yield err_reply
                    continue
                self._record_turn_response(responded_this_turn, r)
                parallel_replies.append(r)
                yield r
        for evt in _drain_progress():
            yield evt
        for r in parallel_replies:
            if r.error:
                continue
            async for fu in self._emit_mention_follow_ups(
                reply=r,
                group_avatar_ids=group_avatar_ids,
                base_session=base_session,
                context=context,
                group_id=group_id,
                group_name=group_name,
                should_stop=should_stop,
                user_display_name=udn,
                hops=_get_mention_hops(),
                responded_this_turn=responded_this_turn,
            ):
                yield fu

