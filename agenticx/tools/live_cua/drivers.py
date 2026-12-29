#!/usr/bin/env python3
"""Cross-platform driver abstraction and in-memory dry-run driver for CUA.

Author: Damon Li
"""

from __future__ import annotations

import sys
import time
from dataclasses import dataclass
from typing import Any, Optional, Protocol, runtime_checkable


@dataclass(frozen=True)
class DriverCapabilities:
    """Capability probe result exposed by every platform driver."""

    platform: str
    driver_name: str
    available: bool
    missing_permissions: tuple[str, ...] = ()
    supports_click: bool = True
    supports_type: bool = True
    supports_press: bool = True
    supports_scroll: bool = True
    supports_drag: bool = True
    supports_capture: bool = True
    supports_highlight: bool = False

    @property
    def name(self) -> str:
        """Return the driver name as a short alias."""
        return self.driver_name

    def to_dict(self) -> dict[str, Any]:
        """Serialize capabilities to a plain dictionary."""
        return {
            "platform": self.platform,
            "driver_name": self.driver_name,
            "available": bool(self.available),
            "missing_permissions": list(self.missing_permissions),
            "supports_click": bool(self.supports_click),
            "supports_type": bool(self.supports_type),
            "supports_press": bool(self.supports_press),
            "supports_scroll": bool(self.supports_scroll),
            "supports_drag": bool(self.supports_drag),
            "supports_capture": bool(self.supports_capture),
            "supports_highlight": bool(self.supports_highlight),
        }


@dataclass(frozen=True)
class DriverFrame:
    """One captured frame produced by a driver."""

    frame_id: str
    captured_at_ms: int
    generation_id: int
    gray_thumb: tuple[int, ...] = ()
    width: int = 4
    height: int = 4
    payload_ref: str = ""

    @property
    def pixels(self) -> tuple[int, ...]:
        """Return the gray thumbnail samples as the pixel source."""
        return self.gray_thumb

    def to_dict(self) -> dict[str, Any]:
        """Serialize the frame metadata to a plain dictionary."""
        return {
            "frame_id": self.frame_id,
            "captured_at_ms": self.captured_at_ms,
            "generation_id": self.generation_id,
            "gray_thumb": list(self.gray_thumb),
            "width": self.width,
            "height": self.height,
            "payload_ref": self.payload_ref,
        }


@runtime_checkable
class CuaPlatformDriver(Protocol):
    """Protocol every platform driver must satisfy."""

    def capabilities(self) -> DriverCapabilities:
        """Return the capability probe for this driver."""
        ...

    def capture_frame(self) -> DriverFrame:
        """Capture one frame from the desktop surface."""
        ...

    def execute_action(self, params: dict[str, Any]) -> dict[str, Any]:
        """Execute one action described by params and return a result dict."""
        ...


def _now_ms() -> int:
    """Return the current wall-clock time in milliseconds."""
    return int(time.time() * 1000)


class DryRunMemoryDriver:
    """In-memory driver that records actions without touching the real desktop."""

    def __init__(self) -> None:
        self._value = 0
        self._capture_count = 0
        self._execution_count = 0
        self.executed_actions: list[dict[str, Any]] = []

    @property
    def execution_count(self) -> int:
        """Return how many actions have been executed."""
        return self._execution_count

    @property
    def call_count(self) -> int:
        """Return how many actions have been executed (alias)."""
        return self._execution_count

    @property
    def capture_count(self) -> int:
        """Return how many frames have been captured."""
        return self._capture_count

    def capabilities(self) -> DriverCapabilities:
        """Report full availability for the dry-run driver."""
        return DriverCapabilities(
            platform="dry_run",
            driver_name="DryRunMemoryDriver",
            available=True,
            missing_permissions=(),
            supports_click=True,
            supports_type=True,
            supports_press=True,
            supports_scroll=True,
            supports_drag=True,
            supports_capture=True,
            supports_highlight=True,
        )

    def capture_frame(self) -> DriverFrame:
        """Capture the current in-memory pixel state."""
        self._capture_count += 1
        pixels = tuple(self._value for _ in range(16))
        return DriverFrame(
            frame_id=f"dry-{self._capture_count}",
            captured_at_ms=_now_ms(),
            generation_id=self._execution_count,
            gray_thumb=pixels,
            width=4,
            height=4,
        )

    # Short aliases used by generic callers.
    def capture(self) -> DriverFrame:
        """Alias for capture_frame()."""
        return self.capture_frame()

    def screenshot(self) -> DriverFrame:
        """Alias for capture_frame()."""
        return self.capture_frame()

    def execute_action(self, params: dict[str, Any]) -> dict[str, Any]:
        """Record an action and mutate in-memory pixels so verify can confirm."""
        action_params = dict(params or {})
        self._execution_count += 1
        self.executed_actions.append(action_params)
        self._value = (self._value + 64) % 256
        frame = self.capture_frame()
        return {
            "executed": True,
            "action": str(action_params.get("action") or ""),
            "driver_name": "DryRunMemoryDriver",
            "frame": frame.to_dict(),
            "execution_count": self._execution_count,
        }

    def click(self, x: int = 0, y: int = 0, **kwargs: Any) -> dict[str, Any]:
        """Record a click action in memory."""
        merged = {"action": "click", "x": x, "y": y}
        merged.update(kwargs)
        return self.execute_action(merged)

    def type_text(self, text: str = "", **kwargs: Any) -> dict[str, Any]:
        """Record a type action in memory."""
        merged = {"action": "type", "text": text, "typed_text": text}
        merged.update(kwargs)
        return self.execute_action(merged)

    # Common short alias for typing.
    def type(self, text: str = "", **kwargs: Any) -> dict[str, Any]:  # noqa: A003
        """Alias for type_text()."""
        return self.type_text(text, **kwargs)

    def press(self, key: str = "", **kwargs: Any) -> dict[str, Any]:
        """Record a press action in memory."""
        merged = {"action": "press", "key": key}
        merged.update(kwargs)
        return self.execute_action(merged)

    def scroll(self, **kwargs: Any) -> dict[str, Any]:
        """Record a scroll action in memory."""
        merged = {"action": "scroll"}
        merged.update(kwargs)
        return self.execute_action(merged)

    def drag(self, **kwargs: Any) -> dict[str, Any]:
        """Record a drag action in memory."""
        merged = {"action": "drag"}
        merged.update(kwargs)
        return self.execute_action(merged)

    def highlight(self, **kwargs: Any) -> dict[str, Any]:
        """Record a highlight action in memory."""
        merged = {"action": "highlight"}
        merged.update(kwargs)
        return self.execute_action(merged)


class _NativePlatformDriver:
    """Shared probe logic for native platform drivers.

    Native injection is intentionally not performed by this Python layer in
    automated tests; the probe reports availability only on its own platform
    and every operation fails closed elsewhere.
    """

    platform_name = ""
    driver_name = ""
    expected_sys_platform = ""

    def capabilities(self) -> DriverCapabilities:
        """Probe availability for this driver on the current platform."""
        matches = sys.platform == self.expected_sys_platform or (
            self.expected_sys_platform == "linux" and sys.platform.startswith("linux")
        )
        if matches:
            return DriverCapabilities(
                platform=self.platform_name,
                driver_name=self.driver_name,
                available=True,
                missing_permissions=(),
                supports_click=True,
                supports_type=True,
                supports_press=True,
                supports_scroll=True,
                supports_drag=True,
                supports_capture=True,
                supports_highlight=True,
            )
        return DriverCapabilities(
            platform=self.platform_name,
            driver_name=self.driver_name,
            available=False,
            missing_permissions=("unsupported_platform",),
            supports_click=False,
            supports_type=False,
            supports_press=False,
            supports_scroll=False,
            supports_drag=False,
            supports_capture=False,
            supports_highlight=False,
        )

    def _require_available(self) -> None:
        """Raise RuntimeError when this driver cannot run on this platform."""
        if not self.capabilities().available:
            raise RuntimeError(
                f"{self.driver_name} is not available on platform {sys.platform}"
            )

    def capture_frame(self) -> DriverFrame:
        """Capture is unavailable in the stdlib-only probe layer."""
        self._require_available()
        raise RuntimeError(f"{self.driver_name} capture is not implemented")

    def capture(self) -> DriverFrame:
        """Alias for capture_frame()."""
        return self.capture_frame()

    def screenshot(self) -> DriverFrame:
        """Alias for capture_frame()."""
        return self.capture_frame()

    def execute_action(self, params: dict[str, Any]) -> dict[str, Any]:
        """Native injection is unavailable in the stdlib-only probe layer."""
        self._require_available()
        raise RuntimeError(f"{self.driver_name} execute_action is not implemented")


class MacOSAxDriver(_NativePlatformDriver):
    """macOS Accessibility (AX) driver probe."""

    platform_name = "darwin"
    driver_name = "MacOSAxDriver"
    expected_sys_platform = "darwin"


class WindowsUiaDriver(_NativePlatformDriver):
    """Windows UI Automation (UIA) driver probe."""

    platform_name = "win32"
    driver_name = "WindowsUiaDriver"
    expected_sys_platform = "win32"


class LinuxAtSpiDriver(_NativePlatformDriver):
    """Linux AT-SPI driver probe."""

    platform_name = "linux"
    driver_name = "LinuxAtSpiDriver"
    expected_sys_platform = "linux"


def select_platform_driver(platform: Optional[str] = None) -> CuaPlatformDriver:
    """Select a driver for the current or an explicitly requested platform."""
    requested = (platform or "").strip().lower()
    if requested in ("dry_run", "dryrun", "dry-run", "memory", "test"):
        return DryRunMemoryDriver()
    if requested in ("darwin", "macos", "mac"):
        return MacOSAxDriver()
    if requested in ("win32", "windows", "win"):
        return WindowsUiaDriver()
    if requested in ("linux",):
        return LinuxAtSpiDriver()
    if requested:
        return DryRunMemoryDriver()
    if sys.platform == "darwin":
        return MacOSAxDriver()
    if sys.platform == "win32":
        return WindowsUiaDriver()
    if sys.platform.startswith("linux"):
        return LinuxAtSpiDriver()
    return DryRunMemoryDriver()


__all__ = [
    "CuaPlatformDriver",
    "DriverCapabilities",
    "DriverFrame",
    "DryRunMemoryDriver",
    "LinuxAtSpiDriver",
    "MacOSAxDriver",
    "WindowsUiaDriver",
    "select_platform_driver",
]
