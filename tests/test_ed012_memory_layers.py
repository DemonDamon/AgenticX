#!/usr/bin/env python3
"""ED-012 offline synthesis: runtime compaction operations.

Scope is the three code operations in agenticx/runtime/compactor.py
(micro-compaction of tool results, full-window compaction, and
deterministic session-memory extraction) -- NOT the framework
memory classification in agenticx/memory/hierarchical.py, which is
a separate, production-unwired mechanism, and NOT cross-session
recall/management (ED-013). All conversations and facts here are
synthetic; the summary LLM is a fake returning fixed text, while
micro-compaction, splitting and extraction run the real code.

Isolation: HOME / AGX_HOME are redirected per test via monkeypatch
into tmp_path (the test command also isolates the process homes);
no real user memory, account, service or network is touched.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import uuid
from pathlib import Path
from typing import Any, Dict, List

from agenticx.cli.studio import StudioSession
from agenticx.runtime import AgentRuntime, ConfirmGate
from agenticx.runtime.compactor import ContextCompactor


class _ApproveGate(ConfirmGate):
    async def request_confirm(
        self, question: str, context: Dict[str, Any] | None = None
    ) -> bool:
        return True


class _FakeSummaryLLM:
    """Records summary prompts; returns fixed summary content."""

    def __init__(self) -> None:
        self.prompts: List[str] = []

    def invoke(self, messages: Any = None, *_args: Any, **_kwargs: Any):
        content = ""
        for message in messages or []:
            if isinstance(message, dict):
                content = str(message.get("content") or "")
        self.prompts.append(content)

        class _Resp:
            pass

        resp = _Resp()
        resp.content = "SYNTHETIC-SUMMARY"
        return resp


def _isolated(monkeypatch, tmp_path: Path) -> Dict[str, Path]:
    home = tmp_path / "home"
    agx = tmp_path / "agx-home"
    home.mkdir(exist_ok=True)
    agx.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("AGX_HOME", str(agx))
    return {"home": home, "agx": agx}


def _pairing_violations(messages: List[Dict[str, Any]]) -> List[str]:
    """Independent checker: every tool result matches an earlier
    assistant tool_call in the same list, and every tool_call in
    the list is answered later in the list."""
    violations: List[str] = []
    called: Dict[str, int] = {}
    answered: set[str] = set()
    for index, message in enumerate(messages):
        role = str(message.get("role") or "")
        if role == "assistant":
            for call in message.get("tool_calls") or []:
                if isinstance(call, dict) and call.get("id"):
                    called[str(call["id"])] = index
        elif role == "tool":
            call_id = str(message.get("tool_call_id") or "")
            if call_id not in called:
                violations.append(f"orphan tool result {call_id} at {index}")
            answered.add(call_id)
    for call_id, index in called.items():
        if call_id not in answered:
            violations.append(f"unanswered tool_call {call_id} at {index}")
    return violations


def test_micro_compact_truncates_head_tail_and_preserves_small(
    tmp_path, monkeypatch
):
    _isolated(monkeypatch, tmp_path)
    monkeypatch.setenv("AGX_MICRO_COMPACT_BUDGET", "300")
    compactor = ContextCompactor(object())

    big = "HEADMARKER\n" + ("x" * 5000) + "\nTAILMARKER"
    out = compactor.micro_compact_tool_result("file_read", big)
    assert out.startswith(f"[micro-compact tool=file_read original_chars={len(big)}]")
    assert "HEADMARKER" in out
    assert "TAILMARKER" in out
    assert "truncated" in out
    assert len(out) < len(big)

    assert compactor.micro_compact_tool_result("file_read", "tiny") == "tiny"
    assert compactor.micro_compact_tool_result("show_widget", big) == big


def _synthetic_history() -> List[Dict[str, Any]]:
    messages: List[Dict[str, Any]] = [
        {"role": "system", "content": "synthetic system prompt"}
    ]
    for i in range(6):
        messages.append({"role": "user", "content": f"old question {i}"})
        messages.append(
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": f"tc-{i}",
                        "type": "function",
                        "function": {
                            "name": "file_write",
                            "arguments": json.dumps(
                                {"path": f"outputs/f{i}.md", "content": "x"}
                            ),
                        },
                    }
                ],
            }
        )
        messages.append(
            {
                "role": "tool",
                "tool_call_id": f"tc-{i}",
                "name": "file_write",
                "content": f"OK: wrote outputs/f{i}.md",
            }
        )
        messages.append(
            {
                "role": "assistant",
                "content": f"决定采用方案 {i} 先行。",
            }
        )
    messages.append(
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "tc-err",
                    "type": "function",
                    "function": {
                        "name": "bash_exec",
                        "arguments": json.dumps({"command": "false"}),
                    },
                }
            ],
        }
    )
    messages.append(
        {
            "role": "tool",
            "tool_call_id": "tc-err",
            "name": "bash_exec",
            "content": "ERROR: synthetic failure ED012",
        }
    )
    messages.append(
        {"role": "user", "content": "请确认最终口径是什么？"}
    )
    return messages


def _extract_memory_json(compacted_first_content: str) -> Dict[str, Any]:
    marker = "[session_memory]"
    start = compacted_first_content.index(marker) + len(marker)
    payload, _end = json.JSONDecoder().raw_decode(
        compacted_first_content[start:].lstrip()
    )
    return payload


def test_full_compact_preserves_pairing_and_recent_tail(
    tmp_path, monkeypatch
):
    _isolated(monkeypatch, tmp_path)
    fake = _FakeSummaryLLM()
    compactor = ContextCompactor(fake, retain_recent_messages=4)
    messages = _synthetic_history()

    compacted, did, summary, _count, pending_q = asyncio.run(
        compactor.maybe_compact(messages, force=True, model="gpt-4o")
    )
    assert did is True
    assert "SYNTHETIC-SUMMARY" in compacted[0]["content"]
    assert compacted[0]["role"] == "system"
    assert compacted[0]["content"].startswith(
        "[user-pending-question] 请确认最终口径是什么？"
    )
    assert pending_q == "请确认最终口径是什么？"

    # Retained tail is EXACTLY the fixture's last 4 messages
    # (assistant decision, tc-err pair, pending user) -- the split
    # boundary is clean, so no extension is needed or permitted.
    assert compacted[1:] == messages[-4:]
    assert "[session_memory]" in compacted[0]["content"]
    assert _pairing_violations(compacted) == []


def _extraction_history() -> List[Dict[str, Any]]:
    """Dedicated fixture with KNOWN regions (retain=4):

    [system, A-cycle(4), B-cycle(4), C-cycle(4)] = to-compact (13)
    [tail assistant call, tail tool result, tail assistant, tail user]
    = retained tail (4). The error pair lives in cycle B, i.e.
    inside the compacted region -- not in the retained tail.
    """
    return [
        {"role": "system", "content": "synthetic system prompt"},
        {"role": "user", "content": "task A please"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "ex-a",
                    "type": "function",
                    "function": {
                        "name": "file_write",
                        "arguments": json.dumps(
                            {"path": "outputs/a.md", "content": "a"}
                        ),
                    },
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "ex-a",
            "name": "file_write",
            "content": "OK: wrote outputs/a.md",
        },
        {"role": "assistant", "content": "决定采用方案 A 先行。"},
        {"role": "user", "content": "task B please"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "ex-b",
                    "type": "function",
                    "function": {
                        "name": "file_read",
                        "arguments": json.dumps({"path": "inputs/b.md"}),
                    },
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "ex-b",
            "name": "file_read",
            "content": "ERROR: synthetic failure ED012",
        },
        {"role": "user", "content": "task C please"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "ex-c",
                    "type": "function",
                    "function": {
                        "name": "file_write",
                        "arguments": json.dumps(
                            {"path": "outputs/b.md", "content": "b"}
                        ),
                    },
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "ex-c",
            "name": "file_write",
            "content": "OK: wrote outputs/b.md",
        },
        {"role": "assistant", "content": "决定采用方案 B 收尾。"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "ex-tail",
                    "type": "function",
                    "function": {
                        "name": "file_read",
                        "arguments": json.dumps({"path": "inputs/tail.txt"}),
                    },
                }
            ],
        },
        {
            "role": "tool",
            "tool_call_id": "ex-tail",
            "name": "file_read",
            "content": "tail body",
        },
        {"role": "assistant", "content": "tail answer"},
        {"role": "user", "content": "tail question？"},
    ]


def test_session_memory_extraction_fields_are_complete(tmp_path, monkeypatch):
    _isolated(monkeypatch, tmp_path)
    messages = _extraction_history()
    compactor = ContextCompactor(_FakeSummaryLLM(), retain_recent_messages=4)

    # Independently derived expectations (NOT computed via the code
    # under test). tools_used_summary counts EVENTS, not executions:
    # compactor.py counts tool_call declarations (line ~619) AND
    # tool results (line ~602) separately, so one successful call
    # contributes 2. That is the current counting semantics; it is
    # ambiguous as a measure of actual executions (a schema-rejected
    # call would still be counted) and is listed here only to pin
    # the present behavior, not to endorse it as business-correct.
    expected_direct = {
        "files_modified": ["outputs/a.md", "outputs/b.md"],
        "errors_encountered": ["file_read: ERROR: synthetic failure ED012"],
        "key_decisions": ["决定采用方案 A 先行。", "决定采用方案 B 收尾。"],
        # file_write: 2 declarations + 2 results; file_read: 2 + 2.
        "tools_used_summary": {"file_read": 4, "file_write": 4},
    }
    # Prefix region = to-compact only (first 13): file_read drops
    # to 2 (cycle B declaration + result; tail read is retained).
    expected_prefix = {
        "files_modified": ["outputs/a.md", "outputs/b.md"],
        "errors_encountered": ["file_read: ERROR: synthetic failure ED012"],
        "key_decisions": ["决定采用方案 A 先行。", "决定采用方案 B 收尾。"],
        "tools_used_summary": {"file_read": 2, "file_write": 4},
    }

    direct = compactor._extract_session_memory(messages)
    for key, expected in expected_direct.items():
        assert direct[key] == expected, key

    compacted, did, _summary, _count, _pending = asyncio.run(
        compactor.maybe_compact(messages, force=True, model="gpt-4o")
    )
    assert did is True
    # Known retained tail is exactly the fixture's last 4 messages.
    assert compacted[1:] == messages[-4:]
    assert _pairing_violations(compacted) == []

    from_prefix = _extract_memory_json(compacted[0]["content"])
    assert set(from_prefix) == set(expected_prefix)
    for key, expected in expected_prefix.items():
        assert from_prefix[key] == expected, key


def test_component_composition_micro_feeds_full_compact(tmp_path, monkeypatch):
    _isolated(monkeypatch, tmp_path)
    monkeypatch.setenv("AGX_MICRO_COMPACT_BUDGET", "300")
    fake = _FakeSummaryLLM()
    compactor = ContextCompactor(fake, retain_recent_messages=4)

    big_result = "HEADMARKER\n" + ("y" * 5000) + "\nTAILMARKER"
    microd = compactor.micro_compact_tool_result("file_read", big_result)
    assert "[micro-compact" in microd

    messages = _synthetic_history()
    messages.insert(
        3,
        {
            "role": "tool",
            "tool_call_id": "tc-big",
            "name": "file_read",
            "content": microd,
        },
    )
    messages.insert(
        3,
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "tc-big",
                    "type": "function",
                    "function": {
                        "name": "file_read",
                        "arguments": json.dumps({"path": "inputs/big.txt"}),
                    },
                }
            ],
        },
    )

    compacted, did, _summary, _count, _pending = asyncio.run(
        compactor.maybe_compact(messages, force=True, model="gpt-4o")
    )
    assert did is True
    assert fake.prompts, "summary prompt was never recorded"
    combined_prompt = "\n".join(fake.prompts)
    assert "[micro-compact" in combined_prompt
    assert "[session_memory]" in combined_prompt

    small = [
        {"role": "user", "content": "hello"},
        {"role": "assistant", "content": "hi"},
    ]
    out, did_small, _s, _c, _p = asyncio.run(
        compactor.maybe_compact(small, model="gpt-4o")
    )
    assert did_small is False
    assert out == small


class _RuntimeFakeLLM:
    """Turn-level fake: first invoke reads the big file (micro path),
    later invokes finish. Summary invokes (compaction prompts) are
    answered with fixed summary text so full compaction can run."""

    def __init__(self) -> None:
        self.invoke_calls = 0

    def invoke(self, messages: Any = None, *_args: Any, **_kwargs: Any):
        self.invoke_calls += 1
        joined = json.dumps(messages or [], ensure_ascii=False)
        is_summary = "请将以下多条历史对话压缩" in joined

        class _Resp:
            pass

        resp = _Resp()
        if is_summary:
            resp.content = "RUNTIME-SYNTHETIC-SUMMARY"
            resp.tool_calls = []
            return resp
        results = [
            str(m.get("content") or "")
            for m in (messages or [])
            if isinstance(m, dict) and m.get("role") == "tool"
        ]
        if any("schema was not loaded" in r for r in results[-1:]):
            resp.content = ""
            resp.tool_calls = [
                {
                    "id": f"call-read-retry-{self.invoke_calls}",
                    "type": "function",
                    "function": {
                        "name": "file_read",
                        "arguments": json.dumps({"path": "inputs/big.txt"}),
                    },
                }
            ]
            return resp
        if not results:
            resp.content = ""
            resp.tool_calls = [
                {
                    "id": "call-read-big",
                    "type": "function",
                    "function": {
                        "name": "file_read",
                        "arguments": json.dumps({"path": "inputs/big.txt"}),
                    },
                }
            ]
            return resp
        resp.content = "done after read"
        resp.tool_calls = []
        return resp


async def test_runtime_micro_before_first_successful_compact(
    tmp_path, monkeypatch
):
    _isolated(monkeypatch, tmp_path)
    monkeypatch.setenv("AGX_MICRO_COMPACT_BUDGET", "300")
    monkeypatch.setenv("AGX_COMPACT_THRESHOLD_MESSAGES", "8")
    workspace = tmp_path / "project"
    (workspace / "inputs").mkdir(parents=True)
    marker = f"ED012-RUNTIME-{uuid.uuid4().hex[:12]}"
    (workspace / "inputs" / "big.txt").write_text(
        f"HEADMARKER\n{marker}\n" + ("z" * 6000) + "\nTAILMARKER\n",
        encoding="utf-8",
    )

    fake = _RuntimeFakeLLM()
    runtime = AgentRuntime(fake, _ApproveGate(), max_tool_rounds=6)

    # Passthrough spies record EVIDENCE, not just call names:
    # micro records only qualify when the real passthrough output
    # is actually shortened, keeps the marker, and carries the
    # [micro-compact] line; maybe records freeze the tool contents
    # of the input BEFORE delegating, for later comparison.
    sequence: List[Dict[str, Any]] = []
    real_micro = runtime.compactor.micro_compact_tool_result

    def spy_micro(tool_name: str, result: str, budget: Any = None) -> str:
        output = real_micro(tool_name, result, budget)
        if (
            tool_name == "file_read"
            and marker in result
            and len(output) < len(result)
            and marker in output
            and "[micro-compact" in output
        ):
            sequence.append(
                {"kind": "micro", "tool": tool_name, "output": output}
            )
        return output

    real_maybe = runtime.compactor.maybe_compact

    async def spy_maybe(*args: Any, **kwargs: Any):
        messages_in = args[0] if args else kwargs.get("messages") or []
        frozen_tool_texts = [
            str(m.get("content") or "")
            for m in messages_in
            if isinstance(m, dict) and m.get("role") == "tool"
        ]
        result = await real_maybe(*args, **kwargs)
        sequence.append(
            {
                "kind": "compact_true" if result[1] else "compact_false",
                "frozen_tool_texts": frozen_tool_texts,
                "result_messages": result[0],
            }
        )
        return result

    runtime.compactor.micro_compact_tool_result = spy_micro  # type: ignore[method-assign]
    runtime.compactor.maybe_compact = spy_maybe  # type: ignore[method-assign]

    session = StudioSession()
    session.session_id = "ed012-runtime-session"
    session.workspace_dir = str(workspace)
    session.taskspaces = [
        {
            "id": "default",
            "label": "default",
            "path": str(workspace),
            "mount_mode": "link",
        }
    ]
    # Six preloaded messages: at/below retain threshold at turn start
    # so the first successful compaction can only happen after the
    # big read (and its micro-compaction) grows the tail.
    preload: List[Dict[str, Any]] = []
    for i in range(3):
        preload.append({"role": "user", "content": f"preloaded question {i}"})
        preload.append(
            {"role": "assistant", "content": f"preloaded answer {i}"}
        )
    session.chat_history = list(preload)
    session.agent_messages = list(preload)

    async for _event in runtime.run_turn(
        "read inputs/big.txt and finish", session
    ):
        pass

    # Second user turn: the tail has now grown past the retain
    # window, so the start-of-turn compaction phase fires with
    # did_compact=True -- after the micro-compaction above.
    async for _event in runtime.run_turn("follow up", session):
        pass

    micro_records = [r for r in sequence if r["kind"] == "micro"]
    assert micro_records, (
        f"no qualifying micro-compaction (marker+shortened+meta): {sequence!r}"
    )
    first_micro = micro_records[0]
    micro_index = sequence.index(first_micro)

    # Initial history must not have triggered a successful compact
    # before that micro call (any earlier maybe_compact was a miss).
    assert all(
        record["kind"] == "compact_false"
        for record in sequence[:micro_index]
        if record["kind"].startswith("compact")
    )

    first_success = next(
        (r for r in sequence if r["kind"] == "compact_true"), None
    )
    assert first_success is not None, (
        f"runtime drive could not trigger a successful compaction: {sequence!r}"
    )
    assert sequence.index(first_success) > micro_index

    # The successful compaction's FROZEN input actually contained
    # the shortened micro text verbatim (same tool result, marker
    # and [micro-compact line), and its output carries the
    # extraction prefix.
    frozen_texts = first_success["frozen_tool_texts"]
    assert any(
        first_micro["output"] in text for text in frozen_texts
    ), frozen_texts
    assert marker in first_micro["output"]
    assert "[micro-compact" in first_micro["output"]
    first_messages = first_success["result_messages"]
    assert first_messages and "[session_memory]" in str(
        first_messages[0].get("content") or ""
    )
