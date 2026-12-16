#!/usr/bin/env python3
"""ED-067 desktop control handlers: switch gate, confirm routing, capture branches.

Pins the existing three tools (desktop_screenshot / desktop_mouse_click /
desktop_keyboard_type) with a recorded fake confirm gate, fake capture and
a fake pyautogui module: switch-off blocks before confirm, denial executes
nothing, bad arguments are refused before confirm, allowed calls forward
exactly one capture/click/write. Real screencapture/pyautogui execution
and target-app effects are target-machine matters: this file never claims
them.

Author: Damon Li
"""

from __future__ import annotations

import base64
import json
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from agenticx.cli import agent_tools
from agenticx.cli.config_manager import ConfigManager
from agenticx.runtime.confirm import RiskAwareAutoConfirmGate
from agenticx.runtime.prompts.meta_agent import _build_computer_use_capabilities_block

_PNG_MARKER = b"ED067PNGMARKER"
_BLOCKED = (
    "ERROR: 桌面操控工具未启用。请在 Near 设置中开启「桌面操控」"
    "（写入 ~/.agenticx/config.yaml 的 computer_use.enabled）后完全重启 Near。"
)
_SHOT_QUESTION = "将在本机截取**全屏**并保存到 ~/.agenticx/desktop-use/ ，是否继续？"
_SHOT_HINT = "若模型支持多模态，可将该 PNG 路径作为图像输入；否则向用户说明文件路径。"
_CLICK_HINT = "需要安装 pyautogui：pip install pyautogui（并在 macOS 上授予辅助功能权限）。"


class _Session:
    _session_id = "sess-ed067"
    session_id = "sess-ed067"


class _Gate:
    last_denial_note = ""


class _FakeImage:
    def save(self, path: str) -> None:
        Path(path).write_bytes(_PNG_MARKER)


def _install_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *, enabled: bool
) -> None:
    cfg = tmp_path / "config.yaml"
    cfg.write_text(
        "computer_use:\n  enabled: true\n"
        if enabled
        else "computer_use:\n  enabled: false\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(ConfigManager, "GLOBAL_CONFIG_PATH", cfg)
    monkeypatch.setattr(
        ConfigManager, "PROJECT_CONFIG_PATH", tmp_path / "absent-project.yaml"
    )
    ConfigManager._invalidate_yaml_cache(None)


def _install(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    verdict: dict[str, bool],
    *,
    enabled: bool = True,
    patch_capture: bool = True,
) -> tuple[dict[str, list[Any]], list[tuple[str, dict[str, Any]]]]:
    _install_config(monkeypatch, tmp_path, enabled=enabled)
    calls: dict[str, list[Any]] = {"capture": [], "click": [], "write": []}
    confirm_seen: list[tuple[str, dict[str, Any]]] = []

    async def fake_confirm(
        question: str,
        *,
        confirm_gate: Any,
        context: Any = None,
        emit_event: Any = None,
        session: Any = None,
    ) -> bool:
        confirm_seen.append((question, dict(context or {})))
        return verdict["v"]

    monkeypatch.setattr(agent_tools, "_confirm", fake_confirm)

    if patch_capture:

        async def fake_capture(out_path: Path) -> None:
            calls["capture"].append(str(out_path))
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(_PNG_MARKER)

        monkeypatch.setattr(agent_tools, "_capture_display_to_png", fake_capture)
    monkeypatch.setattr(
        agent_tools,
        "_agenticx_desktop_use_dir",
        lambda: tmp_path / "desktop-use",
    )
    fake_gui = types.ModuleType("pyautogui")
    fake_gui.click = lambda **kw: calls["click"].append(kw)  # type: ignore[attr-defined]
    fake_gui.write = (  # type: ignore[attr-defined]
        lambda text, interval=0.02: calls["write"].append((text, interval))
    )
    fake_gui.screenshot = lambda: _FakeImage()  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pyautogui", fake_gui)
    return calls, confirm_seen


def _names(tools: list[dict[str, Any]]) -> list[str]:
    return [
        str(t.get("function", {}).get("name", ""))
        for t in tools
        if isinstance(t, dict)
    ]


async def test_merge_gating_dedupes_and_follows_switch_flip(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _install_config(monkeypatch, tmp_path, enabled=True)
    assert _names(
        agent_tools.merge_computer_use_tools_into([])
    ) == ["desktop_screenshot", "desktop_mouse_click", "desktop_keyboard_type"]
    preseeded = [{"type": "function", "function": {"name": "desktop_screenshot"}}]
    assert _names(agent_tools.merge_computer_use_tools_into(preseeded)) == [
        "desktop_screenshot",
        "desktop_mouse_click",
        "desktop_keyboard_type",
    ]
    _install_config(monkeypatch, tmp_path, enabled=False)
    assert agent_tools.merge_computer_use_tools_into([]) == []
    _install_config(monkeypatch, tmp_path, enabled=True)
    assert _names(
        agent_tools.merge_computer_use_tools_into([])
    ) == ["desktop_screenshot", "desktop_mouse_click", "desktop_keyboard_type"]


async def test_capability_block_and_studio_surface_follow_switch(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _install_config(monkeypatch, tmp_path, enabled=False)
    assert _build_computer_use_capabilities_block() == ""
    assert "desktop_screenshot" not in _names(agent_tools.studio_tools_for_session(None))
    _install_config(monkeypatch, tmp_path, enabled=True)
    block = _build_computer_use_capabilities_block()
    assert "desktop_screenshot" in block
    assert "desktop_mouse_click" in block
    assert "desktop_keyboard_type" in block
    studio_names = _names(agent_tools.studio_tools_for_session(None))
    assert "desktop_screenshot" in studio_names
    assert "desktop_mouse_click" in studio_names
    assert "desktop_keyboard_type" in studio_names


async def test_handlers_return_blocked_message_when_disabled(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict, enabled=False)
    session = _Session()
    assert (
        await agent_tools._tool_desktop_screenshot({}, session, confirm_gate=_Gate())
        == _BLOCKED
    )
    assert (
        await agent_tools._tool_desktop_mouse_click(
            {"x": 1, "y": 2}, session, confirm_gate=_Gate()
        )
        == _BLOCKED
    )
    assert (
        await agent_tools._tool_desktop_keyboard_type(
            {"text": "hi"}, session, confirm_gate=_Gate()
        )
        == _BLOCKED
    )
    assert confirm_seen == []
    assert calls == {"capture": [], "click": [], "write": []}


async def test_screenshot_denied_never_captures(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": False}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_screenshot(
        {}, _Session(), confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 桌面截屏未执行（用户拒绝）"
    assert calls["capture"] == []
    assert confirm_seen == [
        (_SHOT_QUESTION, {"tool": "desktop_screenshot", "risk": "computer_use"})
    ]


async def test_screenshot_allowed_readback_and_filename_sanitized(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_screenshot(
        {"filename": "../../evil.png"}, _Session(), confirm_gate=_Gate()
    )
    expected_path = str((tmp_path / "desktop-use" / "evil.png").resolve())
    assert json.loads(result) == {
        "ok": True,
        "path": expected_path,
        "bytes": 14,
        "hint": _SHOT_HINT,
        "image_base64": "RUQwNjdQTkdNQVJLRVI=",
    }
    assert base64.b64decode(json.loads(result)["image_base64"]) == _PNG_MARKER
    assert calls["capture"] == [expected_path]
    assert confirm_seen == [
        (_SHOT_QUESTION, {"tool": "desktop_screenshot", "risk": "computer_use"})
    ]


async def test_screenshot_requires_session_and_surfaces_capture_failure(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_screenshot(
        {}, None, confirm_gate=_Gate()
    )
    assert result == "ERROR: desktop_screenshot requires an active Studio session"
    assert confirm_seen == []
    assert calls["capture"] == []

    async def failing_capture(out_path: Path) -> None:
        raise RuntimeError("screen recording denied")

    monkeypatch.setattr(agent_tools, "_capture_display_to_png", failing_capture)
    result = await agent_tools._tool_desktop_screenshot(
        {}, _Session(), confirm_gate=_Gate()
    )
    assert json.loads(result) == {"ok": False, "error": "screen recording denied"}


async def test_click_rejects_bad_coords_before_confirm_and_clamps_args(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_mouse_click(
        {"x": "left"}, _Session(), confirm_gate=_Gate()
    )
    assert result == "ERROR: desktop_mouse_click requires integer x and y"
    assert confirm_seen == []
    assert calls["click"] == []

    result = await agent_tools._tool_desktop_mouse_click(
        {"x": 10, "y": 20, "clicks": 99, "button": "bogus"},
        _Session(),
        confirm_gate=_Gate(),
    )
    assert json.loads(result) == {
        "ok": True,
        "x": 10,
        "y": 20,
        "clicks": 5,
        "button": "left",
    }
    assert calls["click"] == [
        {"x": 10, "y": 20, "clicks": 5, "button": "left"}
    ]
    assert confirm_seen == [
        (
            "将在屏幕坐标 (10, 20) 用 pyautogui 执行 5 次 left 点击，是否继续？",
            {
                "tool": "desktop_mouse_click",
                "risk": "computer_use",
                "x": 10,
                "y": 20,
            },
        )
    ]


async def test_click_denied_never_clicks_and_missing_pyautogui_hints(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": False}
    calls, _confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_mouse_click(
        {"x": 1, "y": 2}, _Session(), confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 桌面点击未执行（用户拒绝）"
    assert calls["click"] == []

    verdict["v"] = True
    monkeypatch.setitem(sys.modules, "pyautogui", None)
    result = await agent_tools._tool_desktop_mouse_click(
        {"x": 1, "y": 2}, _Session(), confirm_gate=_Gate()
    )
    payload = json.loads(result)
    assert payload["ok"] is False
    assert "pyautogui" in payload["error"]
    assert payload["hint"] == _CLICK_HINT


async def test_keyboard_validation_denial_and_allowed_clamp(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    session = _Session()
    assert (
        await agent_tools._tool_desktop_keyboard_type(
            {"text": ""}, session, confirm_gate=_Gate()
        )
        == "ERROR: desktop_keyboard_type requires non-empty text"
    )
    assert (
        await agent_tools._tool_desktop_keyboard_type(
            {"text": "x" * 8001}, session, confirm_gate=_Gate()
        )
        == "ERROR: text too long (max 8000 chars)"
    )
    assert confirm_seen == []
    assert calls["write"] == []

    verdict["v"] = False
    result = await agent_tools._tool_desktop_keyboard_type(
        {"text": "hello"}, session, confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 桌面键入未执行（用户拒绝）"
    assert calls["write"] == []
    assert confirm_seen == [
        (
            "将通过 pyautogui 输入键盘文本（预览）：'hello' — 是否继续？",
            {"tool": "desktop_keyboard_type", "risk": "computer_use"},
        )
    ]

    verdict["v"] = True
    result = await agent_tools._tool_desktop_keyboard_type(
        {"text": "hello", "interval_sec": 5}, session, confirm_gate=_Gate()
    )
    assert json.loads(result) == {"ok": True, "chars": 5}
    assert calls["write"] == [("hello", 1.0)]


async def test_capture_display_platform_branches(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    _install(monkeypatch, tmp_path, verdict, patch_capture=False)
    argv_seen: list[list[str]] = []

    def fake_run(argv: list[str], **_kwargs: Any) -> SimpleNamespace:
        argv_seen.append(list(argv))
        Path(argv[-1]).write_bytes(b"ED067DARWIN")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(agent_tools.subprocess, "run", fake_run)
    monkeypatch.setattr(sys, "platform", "darwin")
    darwin_out = tmp_path / "darwin.png"
    await agent_tools._capture_display_to_png(darwin_out)
    assert argv_seen == [["screencapture", "-x", "-t", "png", str(darwin_out)]]
    assert darwin_out.read_bytes() == b"ED067DARWIN"

    def failing_run(argv: list[str], **_kwargs: Any) -> SimpleNamespace:
        return SimpleNamespace(
            returncode=1, stdout="", stderr="screen recording denied"
        )

    monkeypatch.setattr(agent_tools.subprocess, "run", failing_run)
    with pytest.raises(RuntimeError) as excinfo:
        await agent_tools._capture_display_to_png(tmp_path / "denied.png")
    assert str(excinfo.value) == "screen recording denied"

    monkeypatch.setattr(sys, "platform", "win32")
    other_out = tmp_path / "other.png"
    await agent_tools._capture_display_to_png(other_out)
    assert other_out.read_bytes() == _PNG_MARKER

    monkeypatch.setitem(sys.modules, "pyautogui", None)
    with pytest.raises(RuntimeError) as excinfo:
        await agent_tools._capture_display_to_png(tmp_path / "missing.png")
    message = str(excinfo.value)
    assert message.startswith("Screenshot failed (")
    assert (
        "Install pyautogui (`pip install pyautogui`) "
        "or use macOS where screencapture is available." in message
    )


async def test_unattended_gate_blocks_computer_use() -> None:
    gate = RiskAwareAutoConfirmGate(unattended=True)
    approved = await gate.request_confirm(
        "将在屏幕坐标 (1, 2) 用 pyautogui 执行 1 次 left 点击，是否继续？",
        {"tool": "desktop_mouse_click", "risk": "computer_use", "x": 1, "y": 2},
    )
    assert approved is False
    assert gate.last_request is not None
    assert gate.last_request["decision"] == "blocked_unattended"

    seen: list[tuple[str, dict[str, Any]]] = []

    class _AllowDelegate:
        last_request: dict[str, Any] | None = None

        async def request_confirm(
            self, question: str, context: Any = None
        ) -> bool:
            seen.append((question, dict(context or {})))
            self.last_request = {
                "id": str((context or {}).get("request_id") or ""),
                "question": question,
                "context": dict(context or {}),
            }
            return True

    interactive = RiskAwareAutoConfirmGate(delegate=_AllowDelegate())
    approved = await interactive.request_confirm(
        "q", {"tool": "desktop_mouse_click", "risk": "computer_use"}
    )
    assert approved is True
    assert len(seen) == 1
    assert seen[0][1]["tool"] == "desktop_mouse_click"
    assert seen[0][1]["risk"] == "computer_use"
