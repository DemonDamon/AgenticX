#!/usr/bin/env python3
"""Tool loop detection utilities for AgentRuntime.

Author: Damon Li
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import json
from pathlib import Path
import re
from typing import Any, Deque, Dict, List, Optional, Tuple

# Deterministic tool errors that should not be blindly retried with the same args.
_DETERMINISTIC_ERROR_HINTS: Tuple[Tuple[str, str], ...] = (
    (
        "patch token outdated",
        "请重新 preview 获取新 token，不要复用旧的 patch_token。",
    ),
    (
        "skill already exists",
        "技能已存在：请改用 action=view/patch，或先 delete 再 create，或更换 name。",
    ),
    (
        "path escapes workspace",
        "路径超出 workspace：技能目录请用 skill_manage，不要用 bash_exec/file_* 直写。",
    ),
)

# Same-CLASS sandbox failures: halt even when args change slightly between tries.
# tip always steers toward the deterministic skillhub_install tool.
_DESKTOP_SKILLHUB_TIP = (
    "请直接调用 skillhub_install(ref='@ns/slug') 工具完成安装，"
    "不要在沙箱里重装 SkillHub CLI，也不要探测本机 HTTP 端口。"
)
_SAME_CLASS_SANDBOX_HINTS: Tuple[Tuple[str, str], ...] = (
    (
        "path_escapes_workspace",
        "路径超出 workspace：技能目录请用 skill_manage 或 skillhub_install，不要用 bash 直写。",
    ),
    (
        "skillhub_home_eperm",
        f"沙箱禁止访问 ~/.skillhub。{_DESKTOP_SKILLHUB_TIP}",
    ),
    (
        "sandbox_tmp_eperm",
        f"沙箱禁止写 /tmp 或系统 mktemp。{_DESKTOP_SKILLHUB_TIP}",
    ),
    (
        "allowlist_rejection",
        f"工具不在当前允许列表（含畸形工具名）。{_DESKTOP_SKILLHUB_TIP}",
    ),
    (
        "malformed_tool_name",
        f"工具名含畸形 XML/参数碎片（如 <arg_key>）。请把 name 与 arguments 分开；"
        f"{_DESKTOP_SKILLHUB_TIP}",
    ),
)

_HTTP_405_SKILLHUB_TIP = (
    "禁止 curl/wget 公共 skillhub.cn 假 registry/install（会返回 Method Not Allowed / code:405）。"
    f"{_DESKTOP_SKILLHUB_TIP}"
)

# Guessing endpoints: one bash_exec output full of 404 / not_found lines.
_NOT_FOUND_PROBE_RE = re.compile(r"not[_ ]found|\b404\b", re.I)
_NOT_FOUND_PROBE_MIN_HITS = 3
_ENDPOINT_PROBE_CLASS_ID = "endpoint_probe_404"
_ENDPOINT_PROBE_TIP = (
    "连续多次请求返回 404 / not_found，说明在猜测并不存在的接口。立即停止探测端口或路径；"
    "改用已有的专用工具（如 SkillHub 安装用 skillhub_install），否则把卡点直接告诉用户。"
)

_URL_HOST_PATH_RE = re.compile(
    r"https?://([^/\s\"'<>]+)(/[^\s\"'<>]*)?",
    re.I,
)
_CODE_405_RE = re.compile(r"[\"']?code[\"']?\s*[:=]\s*405\b", re.I)
_HTTP_405_RE = re.compile(r"\bHTTP(?:/\d(?:\.\d)?)?\s*405\b|\bstatus(?:\s*code)?\s*[:=]?\s*405\b", re.I)

# Same-class ids that must group across differing malformed tool-name strings.
_COLLAPSE_TOOL_NAME_CLASS_IDS = frozenset(
    {"allowlist_rejection", "malformed_tool_name"}
)


@dataclass
class LoopCheckResult:
    stuck: bool
    level: str
    detector: str
    message: str
    nudge: Optional[str] = None


class TurnSteerQueue:
    """User follow-ups injected only at a round boundary.

    Persistence happens before the text is returned for the model. A stop
    discards anything not yet injected.
    """

    def __init__(self) -> None:
        self._pending: List[str] = []
        self._store: Any = None
        self._turn_id_fn = lambda: ""

    def bind(self, store: Any, turn_id_fn: Any = None) -> None:
        """Attach a SteerStore. None restores the legacy memory queue."""
        self._store = store
        if turn_id_fn is not None:
            self._turn_id_fn = turn_id_fn

    @property
    def store(self) -> Any:
        return self._store

    def enqueue(self, text: str) -> None:
        cleaned = str(text or "").strip()
        if cleaned:
            self._pending.append(cleaned)

    def discard(self, *, scope: str = "current") -> list:
        """Legacy: clear memory when no store is bound.

        Bound + current returns this turn's queued rows as returned.
        Bound + other returns every other turn's queued rows as returned.
        """
        if self._store is None:
            self._pending.clear()
            return []
        turn_id = str(self._turn_id_fn() or "")
        if scope == "current":
            return list(self._store.return_turn(turn_id))
        if scope == "other":
            return list(self._store.return_other_turns(turn_id))
        return []

    def drain_bound(self, persist) -> list:
        """Inject queued rows for the current turn. persist(record) -> bool."""
        if self._store is None:
            return []
        turn_id = str(self._turn_id_fn() or "")
        applied = []
        for record in list(self._store.queued_for(turn_id)):
            try:
                outcome = persist(record)
            except Exception:
                outcome = None
            if not isinstance(outcome, int) or isinstance(outcome, bool):
                continue
            marked = self._store.mark_applied(record.id, outcome)
            if marked is None:
                continue
            applied.append(marked)
        return applied

    def drain(self, persist) -> List[str]:
        """Persist each pending line. Failed writes stay queued."""

        injected: List[str] = []
        remaining: List[str] = []
        for text in self._pending:
            try:
                ok = bool(persist(text))
            except Exception:
                ok = False
            if ok:
                injected.append(text)
            else:
                remaining.append(text)
        self._pending = remaining
        return injected


class LoopDetector:
    """Detect repeating tool call patterns with warning/critical levels."""

    def __init__(
        self,
        *,
        history_size: int = 30,
        warning_threshold: int = 8,
        critical_threshold: int = 15,
    ) -> None:
        self.history_size = max(8, history_size)
        self.warning_threshold = max(3, warning_threshold)
        self.critical_threshold = max(self.warning_threshold + 1, critical_threshold)
        self._calls: Deque[Tuple[str, str]] = deque(maxlen=self.history_size)
        self._progress_marks: Deque[bool] = deque(maxlen=self.history_size)
        self._guard_rejections: Deque[str] = deque(maxlen=self.history_size)
        self._last_success_fingerprint: Dict[str, str] = {}
        self._last_result_digests: Dict[Tuple[str, str], str] = {}
        self._file_edit_failures: Dict[str, int] = {}
        self._latest_file_edit_failure: Optional[Tuple[str, str, int]] = None
        self._plain_repeat_content: Optional[str] = None
        self._plain_repeat_count = 0
        self._length_truncation_count = 0
        self._same_error_key: Optional[Tuple[str, str, str]] = None
        self._same_error_count = 0
        self._latest_same_error: Optional[Tuple[str, str, str, int]] = None
        self._same_class_key: Optional[Tuple[str, str]] = None
        self._same_class_count = 0
        self._latest_same_class: Optional[Tuple[str, str, str, int]] = None

    def reset(self) -> None:
        """Clear per-turn detector state without changing configured thresholds."""
        self._calls.clear()
        self._progress_marks.clear()
        self._guard_rejections.clear()
        self._last_success_fingerprint.clear()
        self._last_result_digests.clear()
        self._file_edit_failures.clear()
        self._latest_file_edit_failure = None
        self._plain_repeat_content = None
        self._plain_repeat_count = 0
        self._length_truncation_count = 0
        self._same_error_key = None
        self._same_error_count = 0
        self._latest_same_error = None
        self._same_class_key = None
        self._same_class_count = 0
        self._latest_same_class = None

    def note_assistant_round(
        self,
        content: str,
        *,
        had_tool_calls: bool,
        length_truncated: bool = False,
        tool_args_complete: bool = True,
    ) -> Optional[LoopCheckResult]:
        """Count identical plain answers, including empty ones, and length cuts.

        A round that issued tool calls clears the plain-text streak. Incomplete
        tool arguments cut off by the completion cap stop the turn instead of
        treating the preamble as the answer.
        """

        if had_tool_calls:
            self._plain_repeat_content = None
            self._plain_repeat_count = 0
        else:
            text = content if isinstance(content, str) else str(content or "")
            if self._plain_repeat_content == text:
                self._plain_repeat_count += 1
            else:
                self._plain_repeat_content = text
                self._plain_repeat_count = 1
            if self._plain_repeat_count >= self.critical_threshold:
                return LoopCheckResult(
                    stuck=True,
                    level="critical",
                    detector="plain_repeat",
                    message="连续相同正文，包含空回复。",
                    nudge="请给出完整正文。",
                )

        if length_truncated and not tool_args_complete:
            self._length_truncation_count += 1
        else:
            self._length_truncation_count = 0
        if self._length_truncation_count >= self.critical_threshold:
            return LoopCheckResult(
                stuck=True,
                level="critical",
                detector="length_truncated_tools",
                message="连续在工具参数处被长度截断。",
                nudge=None,
            )
        return None

    @staticmethod
    def args_signature(arguments: Dict[str, Any]) -> str:
        try:
            return json.dumps(arguments, ensure_ascii=False, sort_keys=True)
        except Exception:
            return str(arguments)

    @staticmethod
    def fingerprint_from_result(result: str) -> str:
        """Short ASCII-ish token fingerprint from a tool result body (paths/URLs)."""
        if not result or not isinstance(result, str):
            return ""
        found: List[str] = []
        blob = result[:6000]
        for m in re.finditer(r"(https?://[^\s<]+|/[\w./+\-]{3,})", blob):
            tok = m.group(0).rstrip(").,;'\"]")
            if tok and tok not in found:
                found.append(tok[:120])
            if len(found) >= 4:
                break
        joined = "; ".join(found)
        return joined[:256]

    @staticmethod
    def is_guard_rejection(result: str) -> bool:
        raw = str(result or "").strip()
        text = raw.lower()
        # Allowlist / malformed-name rejects (may not start with "error").
        if "不在当前允许列表中" in raw:
            return True
        if "<arg_key>" in text or "</arg_value>" in text or "</arg_key>" in text:
            return True
        if not text.startswith("error"):
            return False
        return "guard rejected" in text or "安全策略拦截" in text

    @staticmethod
    def _file_edit_path(args_signature: str) -> str:
        try:
            parsed = json.loads(args_signature)
        except Exception:
            parsed = None
        if isinstance(parsed, dict):
            path = str(parsed.get("path", "") or "").strip()
            if path:
                try:
                    return str(Path(path).expanduser().resolve(strict=False))
                except Exception:
                    return path
        return "(unknown path)"

    @staticmethod
    def _file_edit_error_code(result_text: Optional[str]) -> Optional[str]:
        text = str(result_text or "").strip()
        lower = text.lower()
        if not lower.startswith("error:"):
            return None
        if "file_edit_stale_snapshot" in lower or "modified on disk" in lower:
            return "file_edit_stale_snapshot"
        if "file_edit_old_text_not_found" in lower or (
            "old_text" in lower and "not found" in lower
        ):
            return "file_edit_old_text_not_found"
        if "cannot be empty" in lower or "occurrence must be" in lower or "file not found" in lower:
            return "file_edit_invalid_arguments"
        if "write failed" in lower:
            return "file_edit_write_failed"
        return "file_edit_error"

    def _record_file_edit_outcome(
        self,
        tool_name: str,
        args_signature: str,
        result_text: Optional[str],
    ) -> None:
        self._latest_file_edit_failure = None
        if tool_name != "file_edit":
            return
        path = self._file_edit_path(args_signature)
        error_code = self._file_edit_error_code(result_text)
        if error_code is None:
            self._file_edit_failures.pop(path, None)
            return
        count = self._file_edit_failures.get(path, 0) + 1
        self._file_edit_failures[path] = count
        self._latest_file_edit_failure = (path, error_code, count)

    def has_seen_result(
        self,
        tool_name: str,
        args_signature: str,
        result_digest: str,
    ) -> bool:
        digest = str(result_digest or "").strip()
        if not digest:
            return False
        return self._last_result_digests.get((tool_name, args_signature)) == digest

    @staticmethod
    def _deterministic_error_match(result_text: Optional[str]) -> Optional[Tuple[str, str]]:
        text = str(result_text or "")
        lower = text.lower()
        if not lower:
            return None
        for needle, hint in _DETERMINISTIC_ERROR_HINTS:
            if needle in lower:
                return needle, hint
        return None

    def _record_same_args_same_error(
        self,
        tool_name: str,
        args_signature: str,
        result_text: Optional[str],
    ) -> None:
        self._latest_same_error = None
        matched = self._deterministic_error_match(result_text)
        if matched is None:
            self._same_error_key = None
            self._same_error_count = 0
            return
        needle, _hint = matched
        key = (tool_name, args_signature, needle)
        if self._same_error_key == key:
            self._same_error_count += 1
        else:
            self._same_error_key = key
            self._same_error_count = 1
        self._latest_same_error = (tool_name, needle, _hint, self._same_error_count)

    @staticmethod
    def _same_class_sandbox_match(result_text: Optional[str]) -> Optional[Tuple[str, str]]:
        """Classify sandbox / allowlist SkillHub-install failures independent of exact args."""
        text = str(result_text or "")
        lower = text.lower()
        if not lower and not text:
            return None
        # Prefer allowlist / malformed-name (38× glm stuck-args-in-name case).
        if "不在当前允许列表中" in text:
            return _SAME_CLASS_SANDBOX_HINTS[3]
        if "<arg_key>" in lower or "</arg_value>" in lower or "</arg_key>" in lower:
            return _SAME_CLASS_SANDBOX_HINTS[4]
        if "path escapes workspace" in lower:
            return _SAME_CLASS_SANDBOX_HINTS[0]
        eperm = (
            "operation not permitted" in lower
            or "eperm" in lower
            or "errno 1" in lower
        )
        if eperm:
            skillhub_home = any(
                marker in lower
                for marker in (
                    ".skillhub",
                    "skillhub/",
                    "skills_store_cli",
                    "skillhub_home",
                )
            )
            if skillhub_home:
                return _SAME_CLASS_SANDBOX_HINTS[1]
            tmp_hit = any(
                marker in lower
                for marker in (
                    "/tmp",
                    "mktemp",
                    "tmpdir",
                    "tempfile",
                    "temp dir",
                    "temporary directory",
                )
            )
            if tmp_hit:
                return _SAME_CLASS_SANDBOX_HINTS[2]
        # Consecutive Method Not Allowed / body code:405 (same host+path or same-class).
        is_405 = (
            "method not allowed" in lower
            or bool(_CODE_405_RE.search(text))
            or bool(_HTTP_405_RE.search(text))
        )
        if is_405:
            host_path = ""
            m = _URL_HOST_PATH_RE.search(text)
            if m:
                host = (m.group(1) or "").strip().lower()
                raw_path = (m.group(2) or "/").split("?", 1)[0].rstrip("/") or "/"
                host_path = f"{host}{raw_path}"
            class_id = f"http_405:{host_path}" if host_path else "http_405"
            skillhubish = (not host_path) or ("skillhub" in host_path) or (
                "registry" in host_path and "install" in host_path
            )
            tip = (
                _HTTP_405_SKILLHUB_TIP
                if skillhubish
                else (
                    f"同一 URL 连续 Method Not Allowed (405)。请停止重复 bash_exec；"
                    f"{_DESKTOP_SKILLHUB_TIP}"
                )
            )
            return class_id, tip
        if len(_NOT_FOUND_PROBE_RE.findall(text)) >= _NOT_FOUND_PROBE_MIN_HITS:
            return _ENDPOINT_PROBE_CLASS_ID, _ENDPOINT_PROBE_TIP
        return None

    def _record_same_class_sandbox_error(
        self,
        tool_name: str,
        result_text: Optional[str],
    ) -> None:
        """Track same-class sandbox errors even when args differ between tries."""
        self._latest_same_class = None
        matched = self._same_class_sandbox_match(result_text)
        if (
            matched is not None
            and matched[0] == _ENDPOINT_PROBE_CLASS_ID
            and not str(tool_name or "").startswith("bash_")
        ):
            matched = None
        if matched is None:
            self._same_class_key = None
            self._same_class_count = 0
            return
        class_id, hint = matched
        # Collapse varying malformed names (bash_exec(<arg_key>…) vs next blob)
        # so ≤3 allowlist rejects still trip the same-class halt.
        if (
            class_id in _COLLAPSE_TOOL_NAME_CLASS_IDS
            or class_id == _ENDPOINT_PROBE_CLASS_ID
            or str(class_id).startswith("http_405")
        ):
            base_match = re.match(r"^([A-Za-z_][\w.-]*)", str(tool_name or ""))
            effective_tool = base_match.group(1) if base_match else "malformed_tool"
            # Same host+path 405 groups across differing curl args / methods.
            key = ("*", class_id)
            display_tool = effective_tool
        else:
            key = (tool_name, class_id)
            display_tool = tool_name
        if self._same_class_key == key:
            self._same_class_count += 1
        else:
            self._same_class_key = key
            self._same_class_count = 1
        self._latest_same_class = (display_tool, class_id, hint, self._same_class_count)

    def record_call(
        self,
        tool_name: str,
        args_signature: str,
        *,
        has_progress: bool,
        result_fingerprint: Optional[str] = None,
        result_text: Optional[str] = None,
        result_digest: Optional[str] = None,
    ) -> None:
        self._calls.append((tool_name, args_signature))
        self._progress_marks.append(bool(has_progress))
        self._record_file_edit_outcome(tool_name, args_signature, result_text)
        self._record_same_args_same_error(tool_name, args_signature, result_text)
        self._record_same_class_sandbox_error(tool_name, result_text)
        if result_text and self.is_guard_rejection(result_text):
            self._guard_rejections.append(tool_name)
        if result_fingerprint:
            snap = result_fingerprint[:256]
            if snap:
                self._last_success_fingerprint[tool_name] = snap
        digest = str(result_digest or "").strip()
        if digest:
            self._last_result_digests[(tool_name, args_signature)] = digest

    def _nudge_for_tool(self, tool_name: str) -> Optional[str]:
        fp = self._last_success_fingerprint.get(tool_name)
        if not fp:
            return None
        text = (
            f"同名工具「{tool_name}」最近一次成功产出含：{fp}。"
            "若当前为重试怪圈，请先复用上一步结果而非忽略。"
        )
        return text[:200]

    def _with_nudge(self, tool_name: str, result: LoopCheckResult) -> LoopCheckResult:
        nudge = self._nudge_for_tool(tool_name)
        if not nudge:
            return result
        return LoopCheckResult(
            stuck=result.stuck,
            level=result.level,
            detector=result.detector,
            message=result.message,
            nudge=nudge,
        )

    def check(self) -> Optional[LoopCheckResult]:
        for detector in (
            self._detect_guard_rejection_loop,
            self._detect_file_edit_failure,
            self._detect_same_args_same_error,
            self._detect_same_class_sandbox_error,
            self._detect_generic_repeat,
            self._detect_ping_pong,
            self._detect_no_progress,
            self._detect_tool_saturation,
        ):
            result = detector()
            if result is not None:
                return result
        return None

    def _detect_file_edit_failure(self) -> Optional[LoopCheckResult]:
        latest = self._latest_file_edit_failure
        if latest is None:
            return None
        path, error_code, count = latest
        if count >= 2:
            return LoopCheckResult(
                stuck=True,
                level="critical",
                detector="file_edit_failure",
                message=(
                    f"同一文件的 file_edit 已失败 {count} 次（{error_code}, path={path}）。"
                    "已停止继续编辑，避免重复消耗；请基于当前文件内容重新规划后再试。"
                ),
            )
        return LoopCheckResult(
            stuck=True,
            level="warning",
            detector="file_edit_failure",
            message=(
                f"file_edit 首次失败（{error_code}, path={path}）。"
                "下一步必须先用 file_read 读取目标范围，再根据当前内容构造最小补丁。"
            ),
            nudge=(
                "上一次 file_edit 失败。先调用 file_read 刷新目标片段；"
                "不要复用旧快照或原 old_text。"
            ),
        )

    def _detect_same_args_same_error(self) -> Optional[LoopCheckResult]:
        latest = self._latest_same_error
        if latest is None:
            return None
        tool_name, needle, hint, count = latest
        if count >= 3:
            return LoopCheckResult(
                stuck=True,
                level="critical",
                detector="same_args_same_error",
                message=(
                    f"工具 {tool_name} 以相同参数连续返回确定性错误「{needle}」{count} 次。"
                    f"{hint}"
                ),
                nudge=hint,
            )
        if count >= 2:
            return LoopCheckResult(
                stuck=True,
                level="warning",
                detector="same_args_same_error",
                message=(
                    f"工具 {tool_name} 以相同参数再次命中确定性错误「{needle}」。"
                    f"{hint}"
                ),
                nudge=hint,
            )
        return None

    def _detect_same_class_sandbox_error(self) -> Optional[LoopCheckResult]:
        latest = self._latest_same_class
        if latest is None:
            return None
        tool_name, class_id, hint, count = latest
        if count >= 3:
            return LoopCheckResult(
                stuck=True,
                level="critical",
                detector="same_class_sandbox_error",
                message=(
                    f"工具 {tool_name} 连续命中同类沙箱错误「{class_id}」{count} 次"
                    f"（参数可能不同）。{hint}"
                ),
                nudge=hint,
            )
        if count >= 2:
            return LoopCheckResult(
                stuck=True,
                level="warning",
                detector="same_class_sandbox_error",
                message=(
                    f"工具 {tool_name} 再次命中同类沙箱错误「{class_id}」"
                    f"（即使参数已变化）。{hint}"
                ),
                nudge=hint,
            )
        return None

    def _classify(self, count: int) -> str:
        return "critical" if count >= self.critical_threshold else "warning"

    def _detect_guard_rejection_loop(self) -> Optional[LoopCheckResult]:
        threshold = 3
        if len(self._guard_rejections) < threshold:
            return None
        tail = list(self._guard_rejections)[-threshold:]
        tool_name = tail[-1]
        if any(name != tool_name for name in tail):
            return None
        return LoopCheckResult(
            stuck=True,
            level="critical",
            detector="guard_rejection",
            message=(
                f"工具 {tool_name} 已连续 {threshold} 次被安全策略拦截。"
                "请停止 delete/create 绕路，向用户说明命中类别与建议改写方式。"
            ),
        )

    def _detect_generic_repeat(self) -> Optional[LoopCheckResult]:
        if len(self._calls) < self.warning_threshold:
            return None
        last = self._calls[-1]
        repeat = 1
        for idx in range(len(self._calls) - 2, -1, -1):
            if self._calls[idx] != last:
                break
            repeat += 1
        if repeat < self.warning_threshold:
            return None
        level = self._classify(repeat)
        tool_name = last[0]
        return self._with_nudge(
            tool_name,
            LoopCheckResult(
                stuck=True,
                level=level,
                detector="generic_repeat",
                message=f"检测到工具 {tool_name} 连续重复调用 {repeat} 次。",
            ),
        )

    def _detect_ping_pong(self) -> Optional[LoopCheckResult]:
        if len(self._calls) < self.warning_threshold:
            return None
        # Detect A/B alternating pattern on the tail.
        tail = list(self._calls)[-self.critical_threshold :]
        if len(tail) < self.warning_threshold:
            return None
        a, b = tail[-2], tail[-1]
        if a == b:
            return None
        alt = 0
        expected = b
        for item in reversed(tail):
            if item != expected:
                break
            alt += 1
            expected = a if expected == b else b
        if alt < self.warning_threshold:
            return None
        level = self._classify(alt)
        tool_name = tail[-1][0]
        return self._with_nudge(
            tool_name,
            LoopCheckResult(
                stuck=True,
                level=level,
                detector="ping_pong",
                message=f"检测到工具调用在两个模式间来回震荡（{alt} 步）。",
            ),
        )

    def _detect_no_progress(self) -> Optional[LoopCheckResult]:
        if len(self._progress_marks) < self.warning_threshold:
            return None
        streak = 0
        for mark in reversed(self._progress_marks):
            if mark:
                break
            streak += 1
        if streak < self.warning_threshold:
            return None
        level = self._classify(streak)
        tool_name = self._calls[-1][0]
        return self._with_nudge(
            tool_name,
            LoopCheckResult(
                stuck=True,
                level=level,
                detector="no_progress",
                message=f"连续 {streak} 次工具调用未观察到进展（artifacts/scratchpad 未变化）。",
            ),
        )

    def _detect_tool_saturation(self) -> Optional[LoopCheckResult]:
        """Detect one tool dominating recent calls with little recorded progress."""
        if len(self._calls) < self.warning_threshold:
            return None
        tail = list(self._calls)[-self.critical_threshold :]
        progress_tail = list(self._progress_marks)[-self.critical_threshold :]
        if len(tail) != len(progress_tail):
            return None
        tool_counts: Dict[str, int] = {}
        for name, _ in tail:
            tool_counts[name] = tool_counts.get(name, 0) + 1
        for tool_name, count in tool_counts.items():
            if count < self.warning_threshold:
                continue
            tool_indices = [i for i, (n, _) in enumerate(tail) if n == tool_name]
            no_progress_count = sum(
                1 for i in tool_indices if i < len(progress_tail) and not progress_tail[i]
            )
            if no_progress_count >= self.warning_threshold:
                level = self._classify(no_progress_count)
                return self._with_nudge(
                    tool_name,
                    LoopCheckResult(
                        stuck=True,
                        level=level,
                        detector="tool_saturation",
                        message=(
                            f"工具 {tool_name} 在近期窗口内调用 {count} 次，其中 {no_progress_count} 次未观察到有效进展。"
                        ),
                    ),
                )
        return None
