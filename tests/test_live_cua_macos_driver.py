#!/usr/bin/env python3
"""Tests for the macOS native CUA driver using a fake injected backend.

Author: Damon Li
"""

from __future__ import annotations

import os
import sys
from pathlib import Path as _Path

# Prefer this worktree's package over an editable install of another checkout.
_ROOT = _Path(__file__).resolve().parents[1]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

import pytest

from agenticx.tools.live_cua.drivers import MacOSAxDriver


class FakeBackend:
    """In-memory backend recording every call without touching the desktop."""

    def __init__(self) -> None:
        self.events: list[tuple] = []

    def warp_mouse(self, x, y):
        self.events.append(("warp", x, y))

    def post_mouse_event(self, event_type, x, y, button="left"):
        self.events.append(("mouse", event_type, x, y, button))

    def post_key_event(self, key_code, down, text="", modifiers=()):
        self.events.append(("key", key_code, down, text, tuple(modifiers)))

    def post_scroll(self, dx, dy):
        self.events.append(("scroll", dx, dy))

    def capture_rgba(self):
        self.events.append(("capture",))
        width = 32
        height = 32
        data = bytearray()
        for row in range(height):
            for col in range(width):
                data.extend(((col * 8) % 256, (row * 8) % 256, 128, 255))
        return width, height, width * 4, bytes(data)

    def input_events(self):
        """Return recorded events excluding capture calls."""
        return [event for event in self.events if event[0] != "capture"]


def _enabled_driver(monkeypatch):
    """Build a driver with a fake backend and the native gate open."""
    monkeypatch.setenv("AGX_LIVE_CUA_NATIVE", "1")
    backend = FakeBackend()
    return MacOSAxDriver(backend=backend), backend


def test_macos_driver_requires_native_opt_in(monkeypatch) -> None:
    """Without AGX_LIVE_CUA_NATIVE=1 capture and execute make zero calls."""
    monkeypatch.delenv("AGX_LIVE_CUA_NATIVE", raising=False)
    backend = FakeBackend()
    driver = MacOSAxDriver(backend=backend)

    with pytest.raises(PermissionError, match="native execution disabled"):
        driver.capture_frame()
    assert backend.events == []

    with pytest.raises(PermissionError, match="native execution disabled"):
        driver.execute_action({"action": "click", "x": 10, "y": 20})
    assert backend.events == []
    assert driver.execution_count == 0
    assert driver.capture_count == 0


def test_macos_driver_click_uses_bbox_center(monkeypatch) -> None:
    """Click without x/y warps to the bbox center then downs and ups."""
    driver, backend = _enabled_driver(monkeypatch)

    result = driver.execute_action(
        {
            "action": "click",
            "bbox": {"x": 100, "y": 50, "width": 40, "height": 20},
        }
    )

    assert result["executed"] is True
    assert result["action"] == "click"
    assert result["driver_name"] == "MacOSAxDriver"
    assert result["execution_count"] == 1
    assert result["frame"]["width"] == 16
    assert result["frame"]["height"] == 16
    assert len(result["frame"]["gray_thumb"]) == 256

    inputs = backend.input_events()
    assert inputs[0] == ("warp", 120, 60)
    assert inputs[1] == ("mouse", "down", 120, 60, "left")
    assert inputs[2] == ("mouse", "up", 120, 60, "left")
    assert len(inputs) == 3


def test_macos_driver_maps_type_press_scroll_and_drag(monkeypatch) -> None:
    """Type, press with modifiers, scroll, and drag map to backend events."""
    driver, backend = _enabled_driver(monkeypatch)

    typed = driver.execute_action({"action": "type", "text": "hi"})
    assert typed["executed"] is True
    key_events = [e for e in backend.input_events() if e[0] == "key"]
    down_texts = [e[3] for e in key_events if e[2] is True]
    up_texts = [e[3] for e in key_events if e[2] is False]
    assert down_texts == ["h", "i"]
    assert up_texts == ["h", "i"]

    marker = len(backend.events)
    pressed = driver.execute_action({"action": "press", "key": "cmd+c"})
    assert pressed["executed"] is True
    press_events = [
        e for e in backend.events[marker:] if e[0] == "key"
    ]
    assert len(press_events) == 2
    assert press_events[0][2] is True
    assert press_events[1][2] is False
    assert "command" in press_events[0][4]
    assert "command" in press_events[1][4]

    marker = len(backend.events)
    scrolled = driver.execute_action({"action": "scroll", "dy": 5})
    assert scrolled["executed"] is True
    scroll_events = [e for e in backend.events[marker:] if e[0] == "scroll"]
    assert scroll_events == [("scroll", 0, 5)]

    marker = len(backend.events)
    dragged = driver.execute_action(
        {"action": "drag", "x": 10, "y": 10, "end_x": 30, "end_y": 40}
    )
    assert dragged["executed"] is True
    drag_inputs = [
        e for e in backend.events[marker:] if e[0] != "capture"
    ]
    assert drag_inputs[0] == ("warp", 10, 10)
    assert drag_inputs[1] == ("mouse", "down", 10, 10, "left")
    assert ("warp", 30, 40) in drag_inputs
    end_warp_index = drag_inputs.index(("warp", 30, 40))
    assert drag_inputs[-1] == ("mouse", "up", 30, 40, "left")
    assert end_warp_index < len(drag_inputs) - 1


def test_macos_driver_rejects_unknown_action(monkeypatch) -> None:
    """Unknown actions raise ValueError with zero backend calls."""
    driver, backend = _enabled_driver(monkeypatch)

    with pytest.raises(ValueError):
        driver.execute_action({"action": "teleport", "x": 1, "y": 2})
    assert backend.events == []
    assert driver.execution_count == 0


def test_macos_driver_capture_samples_grayscale_thumbnail(monkeypatch) -> None:
    """Capture samples the fake RGBA source down to a 16x16 gray frame."""
    driver, backend = _enabled_driver(monkeypatch)

    frame = driver.capture_frame()

    assert frame.width == 16
    assert frame.height == 16
    assert len(frame.gray_thumb) == 256
    assert all(isinstance(v, int) for v in frame.gray_thumb)
    assert all(0 <= v <= 255 for v in frame.gray_thumb)
    assert frame.frame_id == "macos-1"
    assert backend.events == [("capture",)]


def test_macos_driver_capabilities_reflect_opt_in_state(monkeypatch) -> None:
    """Missing permissions carry screen recording and accessibility gated off."""
    backend = FakeBackend()
    driver = MacOSAxDriver(backend=backend)

    monkeypatch.delenv("AGX_LIVE_CUA_NATIVE", raising=False)
    disabled = driver.capabilities()
    assert disabled.driver_name == "MacOSAxDriver"
    assert disabled.platform == "darwin"
    if sys.platform == "darwin":
        assert disabled.available is True
        assert disabled.supports_capture is True
        assert disabled.supports_click is True
        assert "screen_recording" in disabled.missing_permissions
        assert "accessibility" in disabled.missing_permissions
    else:
        assert disabled.available is False

    monkeypatch.setenv("AGX_LIVE_CUA_NATIVE", "1")
    enabled = driver.capabilities()
    if sys.platform == "darwin":
        assert enabled.available is True
        assert "screen_recording" not in enabled.missing_permissions
        assert "accessibility" not in enabled.missing_permissions

    # Capability probes must never touch the injected backend.
    assert backend.events == []
    # Ensure the env gate is read from the process environment each call.
    assert os.environ.get("AGX_LIVE_CUA_NATIVE") == "1"
