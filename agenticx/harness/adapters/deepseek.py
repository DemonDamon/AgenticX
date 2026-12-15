#!/usr/bin/env python3
"""DeepSeek adapter for the unified harness control surface (ED-002).

Wraps the local DeepSeek harness CLI (``dsh``) in its process-per-turn
form: ``dsh run <text> --format json --dir <cwd> [--model MODEL]
[--resume <native_thread_id>]``.

Synthetic protocol v0 (offline contract only): the NDJSON event shapes
consumed here (``session_started`` / ``text`` / ``tool_use`` /
``step_finish`` / ``error``) are pinned by the fake-executable tests in
``tests/test_harness_exec_adapters.py``. They are NOT verified against a
real ``dsh`` binary; real-CLI argv/event calibration is the blocked
on-site item ED-002 FR-6. Only the five subclass hooks in this file may
be recalibrated once that evidence exists; the exec-CLI engine stays
unchanged.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any, Dict, List

from agenticx.harness.adapters._exec_cli import ExecCliHarnessAdapter, ExecCliSession
from agenticx.harness.spawn_options import adapter_spawn_options
from agenticx.harness.types import HarnessCapabilities

_RESULT_TEXT_MAX_CHARS = 4000


class DeepSeekAdapter(ExecCliHarnessAdapter):
    """``dsh`` CLI (BYOS; process-per-turn NDJSON events, resume thread)."""

    harness_id = "deepseek"
    display_name = "DeepSeek"
    description = "DeepSeek Harness CLI (BYOS; process-per-turn NDJSON events, resume thread)"

    def capabilities(self) -> HarnessCapabilities:
        return HarnessCapabilities(
            permission=False,  # non-interactive run has no approval channel
            pty=False,
            streaming=False,
            turn_snapshots=True,  # tokens / cost / observed tools from events
            idempotency=False,
            resume=True,  # --resume <native_thread_id> continues the thread
            handoff_injection=False,
        )

    def _default_executable(self) -> str:
        return "dsh"

    def _env_var(self) -> str:
        return "AGX_DEEPSEEK_EXECUTABLE"

    # ------------------------------------------------------------------
    # spawn options
    # ------------------------------------------------------------------
    def _validate_options(self, options: Dict[str, Any]) -> None:
        allowed = {"model"}
        unknown = sorted(set(adapter_spawn_options(options)) - allowed)
        if unknown:
            raise ValueError(f"unknown spawn options for deepseek: {unknown}")
        model = options.get("model")
        if model is not None and not isinstance(model, str):
            raise ValueError("model must be a string")

    # ------------------------------------------------------------------
    # command shape
    # ------------------------------------------------------------------
    def _build_args(self, session: ExecCliSession, text: str) -> List[str]:
        args = ["run", text, "--format", "json", "--dir", session.cwd]
        model = session.options.get("model")
        if model:
            args += ["--model", str(model)]
        if session.native_thread_id:
            args += ["--resume", session.native_thread_id]
        return args

    # ------------------------------------------------------------------
    # event translation (synthetic protocol v0; see module docstring)
    # ------------------------------------------------------------------
    def _consume_event(
        self, event: Dict[str, Any], session: ExecCliSession, acc: Dict[str, Any]
    ) -> None:
        etype = str(event.get("type") or "")
        detail: Dict[str, Any] = acc.setdefault("detail", {})

        if etype == "session_started":
            native_sid = event.get("session_id")
            if native_sid and not acc.get("native_thread_id"):
                acc["native_thread_id"] = str(native_sid)
        elif etype == "text":
            chunk = event.get("text")
            if isinstance(chunk, str) and chunk:
                current = str(acc.get("result_text") or "")
                acc["result_text"] = (current + chunk)[:_RESULT_TEXT_MAX_CHARS]
        elif etype == "tool_use":
            tool = str(event.get("tool") or "unknown")
            tools = detail.setdefault("observed_tools", [])
            if tool not in tools:
                tools.append(tool)
            status = str(event.get("status") or "")
            if status == "error":
                output = str(event.get("output") or "").strip()
                prev = str(acc.get("error") or "")
                acc["error"] = (prev + ("\n" if prev else "") + f"{tool}: {output}").strip()
            tool_events = detail.setdefault("tool_events", [])
            tool_events.append(
                {
                    "tool": tool,
                    "status": status or "unknown",
                    "title": str(event.get("title") or "")[:200],
                }
            )
        elif etype == "step_finish":
            tokens = event.get("tokens")
            if isinstance(tokens, dict):
                detail["tokens"] = {
                    k: tokens.get(k)
                    for k in ("total", "input", "output", "reasoning")
                    if tokens.get(k) is not None
                }
            cost = event.get("cost")
            if cost is not None:
                detail["cost"] = cost
            detail["finish_reason"] = str(
                event.get("finish_reason") or event.get("reason") or ""
            )
        elif etype == "error":
            message = event.get("message")
            if message:
                acc["error"] = str(message)[:500]


__all__ = ["DeepSeekAdapter"]
