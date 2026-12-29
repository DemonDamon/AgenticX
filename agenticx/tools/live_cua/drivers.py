#!/usr/bin/env python3
"""Cross-platform driver abstraction and in-memory dry-run driver for CUA.

Author: Damon Li
"""

from __future__ import annotations

import ctypes
import os
import struct
import subprocess
import sys
import tempfile
import time
import zlib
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


_NATIVE_ENV_VAR = "AGX_LIVE_CUA_NATIVE"
_COREGRAPHICS_PATH = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"
_COREFOUNDATION_PATH = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
_SCREEN_CAPTURE_PATH = "/usr/sbin/screencapture"
_CG_LIB_CACHE: Any = None
_CG_LIB_TRIED = False

# macOS virtual key codes for the keys the press/type mapping understands.
_MAC_KEY_CODES: dict[str, int] = {
    "a": 0,
    "s": 1,
    "d": 2,
    "f": 3,
    "g": 4,
    "h": 5,
    "j": 6,
    "k": 7,
    "l": 8,
    "z": 9,
    "x": 10,
    "c": 11,
    "v": 12,
    "b": 13,
    "n": 14,
    "m": 15,
    "1": 18,
    "2": 19,
    "3": 20,
    "4": 21,
    "6": 22,
    "5": 23,
    "9": 25,
    "7": 26,
    "8": 28,
    "0": 29,
    "return": 36,
    "enter": 36,
    "tab": 48,
    "space": 49,
    "delete": 51,
    "backspace": 51,
    "escape": 53,
    "esc": 53,
    "left": 123,
    "right": 124,
    "down": 125,
    "up": 126,
    "home": 115,
    "pageup": 116,
    "forwarddelete": 117,
    "end": 119,
    "pagedown": 121,
}

_MODIFIER_ALIASES: dict[str, str] = {
    "cmd": "command",
    "command": "command",
    "meta": "command",
    "super": "command",
    "ctrl": "control",
    "control": "control",
    "alt": "option",
    "opt": "option",
    "option": "option",
    "shift": "shift",
}

# CoreGraphics event flag bits for the modifiers above (CGEventFlags).
_CG_MODIFIER_FLAGS: dict[str, int] = {
    "command": 1 << 20,
    "shift": 1 << 17,
    "control": 1 << 18,
    "option": 1 << 19,
}

# CoreGraphics mouse event types (CGEventType).
_CG_MOUSE_EVENT_TYPES: dict[tuple[str, bool], int] = {
    ("left", True): 1,
    ("left", False): 2,
    ("right", True): 3,
    ("right", False): 4,
    ("middle", True): 25,
    ("middle", False): 26,
}

_CG_MOUSE_BUTTONS: dict[str, int] = {"left": 0, "right": 1, "middle": 2}


def _native_enabled() -> bool:
    """Return True when the macOS native opt-in env gate is open."""
    return os.environ.get(_NATIVE_ENV_VAR) == "1"


def _load_coregraphics() -> Any:
    """Lazily load the CoreGraphics framework, returning None on failure.

    The library is cached after the first attempt so repeated capability
    probes do not reload it. Loading is safe even when the opt-in gate is
    closed; no input events are posted by loading alone.
    """
    global _CG_LIB_CACHE, _CG_LIB_TRIED
    if _CG_LIB_TRIED:
        return _CG_LIB_CACHE
    _CG_LIB_TRIED = True
    if sys.platform != "darwin":
        return None
    try:
        _CG_LIB_CACHE = ctypes.CDLL(_COREGRAPHICS_PATH)
    except (OSError, AttributeError):
        _CG_LIB_CACHE = None
    return _CG_LIB_CACHE


class _CGPoint(ctypes.Structure):
    """CoreGraphics CGPoint used by mouse event constructors."""

    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


def _decode_png_rgba(data: bytes) -> tuple[int, int, int, bytes]:
    """Decode an 8-bit non-interlaced PNG into RGBA rows using only stdlib.

    Supports grayscale, grayscale+alpha, RGB, RGBA, and palette color types.
    Returns ``(width, height, bytes_per_row, rgba_bytes)``.
    """
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("invalid PNG signature")
    pos = 8
    width = 0
    height = 0
    bit_depth = 0
    color_type = 0
    palette: bytes = b""
    idat = bytearray()
    while pos + 12 <= len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        chunk_type = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + length]
        if chunk_type == b"IHDR":
            width, height, bit_depth, color_type = struct.unpack(
                ">IIBB", chunk[:10]
            )
        elif chunk_type == b"PLTE":
            palette = chunk
        elif chunk_type == b"IDAT":
            idat.extend(chunk)
        elif chunk_type == b"IEND":
            break
        pos += 12 + length
    if width <= 0 or height <= 0 or bit_depth != 8:
        raise ValueError("unsupported PNG header")
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color_type)
    if channels is None:
        raise ValueError("unsupported PNG color type")
    raw = zlib.decompress(bytes(idat))
    stride = width * channels
    bpp = channels
    rows: list[bytes] = []
    prev = bytearray(stride)
    offset = 0
    for _row in range(height):
        filter_type = raw[offset]
        offset += 1
        cur = bytearray(raw[offset : offset + stride])
        offset += stride
        if filter_type == 1:
            for i in range(bpp, stride):
                cur[i] = (cur[i] + cur[i - bpp]) & 0xFF
        elif filter_type == 2:
            for i in range(stride):
                cur[i] = (cur[i] + prev[i]) & 0xFF
        elif filter_type == 3:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (cur[i] + ((left + prev[i]) // 2)) & 0xFF
        elif filter_type == 4:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                up = prev[i]
                up_left = prev[i - bpp] if i >= bpp else 0
                p = left + up - up_left
                pa = abs(p - left)
                pb = abs(p - up)
                pc = abs(p - up_left)
                predictor = left if (pa <= pb and pa <= pc) else (up if pb <= pc else up_left)
                cur[i] = (cur[i] + predictor) & 0xFF
        elif filter_type != 0:
            raise ValueError("unsupported PNG filter")
        rows.append(bytes(cur))
        prev = cur
    rgba = bytearray()
    for row in rows:
        for px in range(width):
            base = px * channels
            if color_type == 0:
                gray = row[base]
                rgba.extend((gray, gray, gray, 255))
            elif color_type == 2:
                rgba.extend((row[base], row[base + 1], row[base + 2], 255))
            elif color_type == 3:
                idx = row[base] * 3
                r = palette[idx] if idx < len(palette) else 0
                g = palette[idx + 1] if idx + 1 < len(palette) else 0
                b = palette[idx + 2] if idx + 2 < len(palette) else 0
                rgba.extend((r, g, b, 255))
            elif color_type == 4:
                gray = row[base]
                rgba.extend((gray, gray, gray, row[base + 1]))
            else:
                rgba.extend(
                    (row[base], row[base + 1], row[base + 2], row[base + 3])
                )
    return width, height, width * 4, bytes(rgba)


@runtime_checkable
class MacOSNativeBackend(Protocol):
    """Backend contract used by :class:`MacOSAxDriver`.

    Real backends implement CoreGraphics input injection and capture. Tests
    inject a fake backend implementing the same methods, so no real desktop
    input is ever produced by the test suite.

    Capture contract: ``capture_rgba()`` returns a tuple
    ``(width, height, bytes_per_row, data)`` where ``data`` is tightly
    packed or row-padded RGBA bytes (alpha last). The driver samples that
    surface deterministically down to a 16x16 grayscale thumbnail.
    """

    def warp_mouse(self, x: int, y: int) -> None:
        """Move the mouse cursor to ``(x, y)``."""
        ...

    def post_mouse_event(
        self, event_type: str, x: int, y: int, button: str = "left"
    ) -> None:
        """Post a mouse event; ``event_type`` is ``"down"`` or ``"up"``."""
        ...

    def post_key_event(
        self,
        key_code: int,
        down: bool,
        text: str = "",
        modifiers: tuple[str, ...] = (),
    ) -> None:
        """Post a keyboard event, optionally carrying unicode ``text``."""
        ...

    def post_scroll(self, dx: int, dy: int) -> None:
        """Post a scroll-wheel event with deltas ``dx`` and ``dy``."""
        ...

    def capture_rgba(self) -> tuple[int, int, int, bytes]:
        """Capture the screen as ``(width, height, bytes_per_row, rgba)``."""
        ...


class CoreGraphicsBackend:
    """Real macOS backend built on stdlib ``ctypes`` plus CoreGraphics.

    The framework is loaded lazily on first use. Input methods post
    ``CGEvent`` instances to the HID tap; ``capture_rgba`` reads a
    ``CGWindowListCreateImage`` frame and falls back to the
    ``/usr/sbin/screencapture`` binary (PNG decoded with the stdlib)
    whenever CoreGraphics returns no image.
    """

    def __init__(self) -> None:
        self._lib: Any = None

    def _load(self) -> Any:
        """Return the lazily loaded CoreGraphics library or raise."""
        if self._lib is None:
            lib = _load_coregraphics()
            if lib is None:
                raise RuntimeError("CoreGraphics framework is not loadable")
            self._lib = lib
        return self._lib

    def warp_mouse(self, x: int, y: int) -> None:
        """Warp the cursor through ``CGWarpMouseCursorPosition``."""
        lib = self._load()
        lib.CGWarpMouseCursorPosition.argtypes = [_CGPoint]
        lib.CGWarpMouseCursorPosition.restype = ctypes.c_int32
        lib.CGWarpMouseCursorPosition(_CGPoint(float(x), float(y)))

    def post_mouse_event(
        self, event_type: str, x: int, y: int, button: str = "left"
    ) -> None:
        """Post a mouse button down/up event at ``(x, y)``."""
        lib = self._load()
        normalized = str(button or "left").strip().lower()
        if normalized not in _CG_MOUSE_BUTTONS:
            normalized = "left"
        is_down = str(event_type).strip().lower() in ("down", "mouse_down")
        event_type_code = _CG_MOUSE_EVENT_TYPES.get((normalized, is_down), 1)
        lib.CGEventCreateMouseEvent.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int32,
            _CGPoint,
            ctypes.c_int32,
        ]
        lib.CGEventCreateMouseEvent.restype = ctypes.c_void_p
        lib.CGEventPost.argtypes = [ctypes.c_int32, ctypes.c_void_p]
        event = lib.CGEventCreateMouseEvent(
            None,
            event_type_code,
            _CGPoint(float(x), float(y)),
            _CG_MOUSE_BUTTONS[normalized],
        )
        if not event:
            raise RuntimeError("failed to create mouse event")
        try:
            lib.CGEventPost(0, event)
        finally:
            self._release_event(lib, event)

    def post_key_event(
        self,
        key_code: int,
        down: bool,
        text: str = "",
        modifiers: tuple[str, ...] = (),
    ) -> None:
        """Post a keyboard event with optional modifiers and unicode text."""
        lib = self._load()
        lib.CGEventCreateKeyboardEvent.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint16,
            ctypes.c_bool,
        ]
        lib.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
        lib.CGEventPost.argtypes = [ctypes.c_int32, ctypes.c_void_p]
        event = lib.CGEventCreateKeyboardEvent(None, int(key_code) & 0xFFFF, bool(down))
        if not event:
            raise RuntimeError("failed to create keyboard event")
        try:
            flags = 0
            for modifier in modifiers or ():
                flags |= _CG_MODIFIER_FLAGS.get(str(modifier).strip().lower(), 0)
            if flags:
                lib.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
                lib.CGEventSetFlags(event, flags)
            if text:
                buffer = (ctypes.c_uint16 * len(text))(
                    *[ord(char) & 0xFFFF for char in text]
                )
                lib.CGEventKeyboardSetUnicodeString.argtypes = [
                    ctypes.c_void_p,
                    ctypes.c_size_t,
                    ctypes.POINTER(ctypes.c_uint16),
                ]
                lib.CGEventKeyboardSetUnicodeString(event, len(text), buffer)
            lib.CGEventPost(0, event)
        finally:
            self._release_event(lib, event)

    def post_scroll(self, dx: int, dy: int) -> None:
        """Post a line-based scroll-wheel event with the given deltas."""
        lib = self._load()
        lib.CGEventCreateScrollWheelEvent.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int32,
            ctypes.c_uint32,
            ctypes.c_uint32,
            ctypes.c_uint32,
        ]
        lib.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
        lib.CGEventPost.argtypes = [ctypes.c_int32, ctypes.c_void_p]
        event = lib.CGEventCreateScrollWheelEvent(
            None, 0, int(dy) & 0xFFFFFFFF, int(dx) & 0xFFFFFFFF, 0
        )
        if not event:
            raise RuntimeError("failed to create scroll event")
        try:
            lib.CGEventPost(0, event)
        finally:
            self._release_event(lib, event)

    # Short-name aliases matching the early backend draft naming.
    def mouse_event(
        self, event_type: str, x: int, y: int, button: str = "left"
    ) -> None:
        """Alias for :meth:`post_mouse_event`."""
        self.post_mouse_event(event_type, x, y, button=button)

    def key_event(
        self,
        key_code: int,
        down: bool,
        text: str = "",
        modifiers: tuple[str, ...] = (),
    ) -> None:
        """Alias for :meth:`post_key_event`."""
        self.post_key_event(key_code, down, text=text, modifiers=modifiers)

    def scroll_event(self, dx: int, dy: int) -> None:
        """Alias for :meth:`post_scroll`."""
        self.post_scroll(dx, dy)

    def _release_event(self, lib: Any, event: Any) -> None:
        """Release a CGEvent when the release symbol is available."""
        release = getattr(lib, "CGEventRelease", None)
        if release is not None:
            try:
                release.argtypes = [ctypes.c_void_p]
                release(event)
            except Exception:
                pass

    def capture_rgba(self) -> tuple[int, int, int, bytes]:
        """Capture the main display, falling back to ``screencapture``.

        Returns ``(width, height, bytes_per_row, rgba_bytes)``. Raises
        ``RuntimeError`` when neither CoreGraphics nor the fallback binary
        produces a usable frame.
        """
        captured = self._capture_via_coregraphics()
        if captured is not None:
            width, height, _bytes_per_row, data = captured
            if width > 0 and height > 0 and data:
                return captured
        return self._capture_via_screencapture()

    def _capture_via_coregraphics(self) -> Optional[tuple[int, int, int, bytes]]:
        """Try ``CGWindowListCreateImage`` and return RGBA bytes or None."""
        try:
            lib = self._load()
            create_image = getattr(lib, "CGWindowListCreateImage", None)
            if create_image is None:
                return None
            create_image.argtypes = [
                ctypes.c_void_p,
                ctypes.c_uint32,
                ctypes.c_uint32,
                ctypes.c_uint32,
            ]
            create_image.restype = ctypes.c_void_p
            image = create_image(None, 1, 0, 0)
            if not image:
                return None
            try:
                lib.CGImageGetWidth.argtypes = [ctypes.c_void_p]
                lib.CGImageGetWidth.restype = ctypes.c_size_t
                lib.CGImageGetHeight.argtypes = [ctypes.c_void_p]
                lib.CGImageGetHeight.restype = ctypes.c_size_t
                lib.CGImageGetBytesPerRow.argtypes = [ctypes.c_void_p]
                lib.CGImageGetBytesPerRow.restype = ctypes.c_size_t
                lib.CGImageGetDataProvider.argtypes = [ctypes.c_void_p]
                lib.CGImageGetDataProvider.restype = ctypes.c_void_p
                width = int(lib.CGImageGetWidth(image))
                height = int(lib.CGImageGetHeight(image))
                bytes_per_row = int(lib.CGImageGetBytesPerRow(image))
                if width <= 0 or height <= 0 or bytes_per_row <= 0:
                    return None
                provider = lib.CGImageGetDataProvider(image)
                if not provider:
                    return None
                lib.CGDataProviderCopyData.argtypes = [ctypes.c_void_p]
                lib.CGDataProviderCopyData.restype = ctypes.c_void_p
                data_ref = lib.CGDataProviderCopyData(provider)
                if not data_ref:
                    return None
                foundation = ctypes.CDLL(_COREFOUNDATION_PATH)
                foundation.CFDataGetLength.argtypes = [ctypes.c_void_p]
                foundation.CFDataGetLength.restype = ctypes.c_long
                foundation.CFDataGetBytePtr.argtypes = [ctypes.c_void_p]
                foundation.CFDataGetBytePtr.restype = ctypes.POINTER(ctypes.c_ubyte)
                length = int(foundation.CFDataGetLength(data_ref))
                pointer = foundation.CFDataGetBytePtr(data_ref)
                if length <= 0 or not pointer:
                    return None
                return width, height, bytes_per_row, ctypes.string_at(pointer, length)
            finally:
                release = getattr(lib, "CGImageRelease", None)
                if release is not None:
                    try:
                        release.argtypes = [ctypes.c_void_p]
                        release(image)
                    except Exception:
                        pass
        except Exception:
            return None
        return None

    def _capture_via_screencapture(self) -> tuple[int, int, int, bytes]:
        """Capture with ``/usr/sbin/screencapture`` and decode the PNG."""
        tmp_path: Optional[str] = None
        try:
            fd, tmp_path = tempfile.mkstemp(prefix="agx-cua-", suffix=".png")
            os.close(fd)
            completed = subprocess.run(
                [_SCREEN_CAPTURE_PATH, "-x", "-t", "png", tmp_path],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=15,
                check=False,
            )
            if completed.returncode != 0:
                raise RuntimeError(
                    "screencapture failed with exit code "
                    f"{completed.returncode}: "
                    f"{completed.stderr.decode('utf-8', 'replace').strip()}"
                )
            with open(tmp_path, "rb") as handle:
                png_data = handle.read()
            return _decode_png_rgba(png_data)
        finally:
            if tmp_path is not None:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass


def _to_int(value: Any, default: int) -> int:
    """Coerce a params value to int, falling back to ``default``."""
    if value is None:
        return default
    try:
        return int(round(float(value)))
    except (TypeError, ValueError):
        return default


def _resolve_point(params: dict[str, Any]) -> tuple[int, int]:
    """Resolve a target point from explicit x/y or a validated bbox center."""
    bbox = params.get("bbox")
    bbox_center: Optional[tuple[int, int]] = None
    if bbox is not None:
        if isinstance(bbox, dict):
            bx = _to_int(bbox.get("x"), 0)
            by = _to_int(bbox.get("y"), 0)
            bw = _to_int(bbox.get("width"), 0)
            bh = _to_int(bbox.get("height"), 0)
        elif isinstance(bbox, (list, tuple)) and len(bbox) >= 4:
            bx, by, bw, bh = (_to_int(v, 0) for v in bbox[:4])
        else:
            raise ValueError("bbox must be a mapping with x, y, width, height")
        if bw < 0 or bh < 0:
            raise ValueError("bbox width and height must be non-negative")
        bbox_center = (bx + bw // 2, by + bh // 2)
    if params.get("x") is not None or params.get("y") is not None:
        return (
            _to_int(params.get("x"), bbox_center[0] if bbox_center else 0),
            _to_int(params.get("y"), bbox_center[1] if bbox_center else 0),
        )
    if bbox_center is not None:
        return bbox_center
    return (0, 0)


def _resolve_end_point(params: dict[str, Any], start: tuple[int, int]) -> tuple[int, int]:
    """Resolve a drag end point from end_x/to_x/x2 style params."""
    end_x = params.get("end_x", params.get("to_x", params.get("x2")))
    end_y = params.get("end_y", params.get("to_y", params.get("y2")))
    if end_x is None and end_y is None:
        return start
    return (_to_int(end_x, start[0]), _to_int(end_y, start[1]))


def _parse_press(value: str) -> tuple[str, tuple[str, ...]]:
    """Split a press spec such as ``cmd+c`` into key name and modifiers."""
    parts = [part.strip().lower() for part in str(value).split("+") if part.strip()]
    if not parts:
        return "", ()
    modifiers: list[str] = []
    key = parts[-1]
    for part in parts[:-1]:
        normalized = _MODIFIER_ALIASES.get(part)
        if normalized is None:
            raise ValueError(f"unknown modifier: {part}")
        if normalized not in modifiers:
            modifiers.append(normalized)
    return key, tuple(modifiers)


class MacOSAxDriver(_NativePlatformDriver):
    """Real macOS driver backed by CoreGraphics via ctypes.

    The driver is fail-closed: both :meth:`capture_frame` and
    :meth:`execute_action` require ``AGX_LIVE_CUA_NATIVE=1`` and raise
    ``PermissionError`` with zero backend calls when the gate is closed.
    A backend may be injected through the constructor for tests; the
    production default is :class:`CoreGraphicsBackend`, created lazily
    only after the opt-in gate passes.
    """

    platform_name = "darwin"
    driver_name = "MacOSAxDriver"
    expected_sys_platform = "darwin"

    def __init__(self, backend: Optional[Any] = None) -> None:
        """Store an optional injected backend without touching the desktop."""
        self._backend_override = backend
        self._real_backend: Optional[CoreGraphicsBackend] = None
        self._capture_count = 0
        self._execution_count = 0

    @property
    def backend(self) -> Any:
        """Return the injected backend or lazily build the real backend."""
        if self._backend_override is not None:
            return self._backend_override
        if self._real_backend is None:
            self._real_backend = CoreGraphicsBackend()
        return self._real_backend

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
        """Report darwin availability and opt-in dependent permissions."""
        if sys.platform != "darwin":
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
        if self._backend_override is not None:
            loadable = True
        else:
            loadable = _load_coregraphics() is not None
        if not loadable:
            return DriverCapabilities(
                platform=self.platform_name,
                driver_name=self.driver_name,
                available=False,
                missing_permissions=("screen_recording", "accessibility"),
                supports_click=False,
                supports_type=False,
                supports_press=False,
                supports_scroll=False,
                supports_drag=False,
                supports_capture=False,
                supports_highlight=False,
            )
        missing: tuple[str, ...] = ()
        if not _native_enabled():
            missing = ("screen_recording", "accessibility")
        return DriverCapabilities(
            platform=self.platform_name,
            driver_name=self.driver_name,
            available=True,
            missing_permissions=missing,
            supports_click=True,
            supports_type=True,
            supports_press=True,
            supports_scroll=True,
            supports_drag=True,
            supports_capture=True,
            supports_highlight=True,
        )

    def _require_native_opt_in(self) -> None:
        """Raise ``PermissionError`` before any backend call when gated off."""
        if not _native_enabled():
            raise PermissionError(
                "native execution disabled; set AGX_LIVE_CUA_NATIVE=1"
            )

    def capture_frame(self) -> DriverFrame:
        """Capture the screen and sample it to a 16x16 grayscale thumbnail."""
        self._require_native_opt_in()
        samples = self._capture_samples_from_backend(self.backend)
        self._capture_count += 1
        return DriverFrame(
            frame_id=f"macos-{self._capture_count}",
            captured_at_ms=_now_ms(),
            generation_id=self._execution_count,
            gray_thumb=samples,
            width=16,
            height=16,
        )

    def capture(self) -> DriverFrame:
        """Alias for :meth:`capture_frame`."""
        return self.capture_frame()

    def screenshot(self) -> DriverFrame:
        """Alias for :meth:`capture_frame`."""
        return self.capture_frame()

    def _capture_samples_from_backend(self, backend: Any) -> tuple[int, ...]:
        """Sample backend capture output deterministically to 16x16 gray."""
        gray_source: Optional[tuple[int, int, tuple[int, ...]]] = None
        capture_rgba = getattr(backend, "capture_rgba", None)
        if callable(capture_rgba):
            result = capture_rgba()
            width, height, bytes_per_row, data = result
            src_w = int(width)
            src_h = int(height)
            if src_w <= 0 or src_h <= 0 or not data:
                raise RuntimeError("capture failed: empty frame")
            row_stride = int(bytes_per_row) if bytes_per_row else src_w * 4
            raw = bytes(data)
            gray_values: list[int] = []
            for row in range(src_h):
                base = row * row_stride
                for col in range(src_w):
                    offset = base + col * 4
                    if offset + 2 < len(raw):
                        r = raw[offset]
                        g = raw[offset + 1]
                        b = raw[offset + 2]
                        gray_values.append((r * 299 + g * 587 + b * 114) // 1000)
                    elif offset < len(raw):
                        gray_values.append(raw[offset])
                    else:
                        gray_values.append(0)
            gray_source = (src_w, src_h, tuple(gray_values))
        else:
            capture_samples = getattr(backend, "capture_samples", None)
            if not callable(capture_samples):
                raise RuntimeError("backend does not support screen capture")
            result = capture_samples()
            width, height, samples = result
            src_w = int(width)
            src_h = int(height)
            if src_w <= 0 or src_h <= 0:
                raise RuntimeError("capture failed: empty frame")
            gray_source = (
                src_w,
                src_h,
                tuple(int(v) & 0xFF for v in samples),
            )
        src_w, src_h, values = gray_source
        sampled: list[int] = []
        for dst_y in range(16):
            src_y = dst_y * src_h // 16
            for dst_x in range(16):
                src_x = dst_x * src_w // 16
                index = src_y * src_w + src_x
                value = values[index] if index < len(values) else 0
                sampled.append(max(0, min(255, int(value))))
        return tuple(sampled)

    # Backend dispatch helpers tolerate the short-name alias methods while
    # preferring the documented post_* contract.
    def _warp(self, backend: Any, x: int, y: int) -> None:
        """Warp the mouse through the backend contract."""
        warp_mouse = getattr(backend, "warp_mouse", None)
        if callable(warp_mouse):
            warp_mouse(int(x), int(y))
            return
        raise RuntimeError("backend does not support warp_mouse")

    def _mouse_event(
        self, backend: Any, event_type: str, x: int, y: int, button: str
    ) -> None:
        """Post a mouse event through post_* or its short alias."""
        post = getattr(backend, "post_mouse_event", None)
        if callable(post):
            try:
                post(event_type, int(x), int(y), button)
            except TypeError:
                post(event_type, int(x), int(y))
            return
        alias = getattr(backend, "mouse_event", None)
        if callable(alias):
            try:
                alias(event_type, int(x), int(y), button)
            except TypeError:
                alias(event_type, int(x), int(y))
            return
        raise RuntimeError("backend does not support mouse events")

    def _key_event(
        self,
        backend: Any,
        key_code: int,
        down: bool,
        text: str = "",
        modifiers: tuple[str, ...] = (),
    ) -> None:
        """Post a key event through post_* or its short alias."""
        post = getattr(backend, "post_key_event", None)
        target = post if callable(post) else getattr(backend, "key_event", None)
        if not callable(target):
            raise RuntimeError("backend does not support key events")
        try:
            target(int(key_code), bool(down), text=text, modifiers=tuple(modifiers))
        except TypeError:
            target(int(key_code), bool(down))

    def _scroll_event(self, backend: Any, dx: int, dy: int) -> None:
        """Post a scroll event through post_* or its short alias."""
        post = getattr(backend, "post_scroll", None)
        if callable(post):
            post(int(dx), int(dy))
            return
        alias = getattr(backend, "scroll_event", None)
        if callable(alias):
            alias(int(dx), int(dy))
            return
        raise RuntimeError("backend does not support scroll events")

    def _send_key_press(
        self,
        backend: Any,
        key: str,
        text: str,
        modifiers: tuple[str, ...],
    ) -> None:
        """Send one key down/up pair through the backend."""
        lookup = key.lower() if len(key) == 1 else key.lower()
        key_code = _MAC_KEY_CODES.get(lookup)
        if key_code is None:
            key_code = ord(key[0]) if key else 0
        self._key_event(backend, key_code, True, text=text, modifiers=modifiers)
        self._key_event(backend, key_code, False, text=text, modifiers=modifiers)

    def execute_action(self, params: dict[str, Any]) -> dict[str, Any]:
        """Execute one normalized action and capture a result frame."""
        self._require_native_opt_in()
        action_params = dict(params or {})
        action = str(action_params.get("action") or "").strip().lower()
        if action not in ("click", "type", "press", "scroll", "drag", "highlight"):
            raise ValueError(f"unknown action: {action or '<missing>'}")
        backend = self.backend
        if action == "click":
            self._execute_click(backend, action_params)
        elif action == "type":
            self._execute_type(backend, action_params)
        elif action == "press":
            self._execute_press(backend, action_params)
        elif action == "scroll":
            dy = _to_int(
                action_params.get(
                    "dy",
                    action_params.get(
                        "delta_y",
                        action_params.get(
                            "delta", action_params.get("lines", -3)
                        ),
                    ),
                ),
                -3,
            )
            dx = _to_int(
                action_params.get("dx", action_params.get("delta_x", 0)), 0
            )
            self._scroll_event(backend, dx, dy)
        elif action == "drag":
            start = _resolve_point(action_params)
            end = _resolve_end_point(action_params, start)
            self._warp(backend, start[0], start[1])
            self._mouse_event(backend, "down", start[0], start[1], "left")
            steps = 8
            for step in range(1, steps + 1):
                mx = start[0] + (end[0] - start[0]) * step // steps
                my = start[1] + (end[1] - start[1]) * step // steps
                self._warp(backend, mx, my)
            self._mouse_event(backend, "up", end[0], end[1], "left")
        elif action == "highlight":
            target = _resolve_point(action_params)
            self._warp(backend, target[0], target[1])
        self._execution_count += 1
        frame = self.capture_frame()
        return {
            "executed": True,
            "action": action,
            "driver_name": "MacOSAxDriver",
            "frame": frame.to_dict(),
            "execution_count": self._execution_count,
        }

    def _execute_click(self, backend: Any, params: dict[str, Any]) -> None:
        """Warp then post button down/up ``clicks`` times at the target."""
        x, y = _resolve_point(params)
        button = str(params.get("button") or "left").strip().lower()
        if button not in ("left", "right", "middle"):
            raise ValueError(f"unknown button: {button}")
        clicks = _to_int(params.get("clicks", params.get("count", 1)), 1)
        if clicks < 1:
            clicks = 1
        self._warp(backend, x, y)
        for _click in range(clicks):
            self._mouse_event(backend, "down", x, y, button)
            self._mouse_event(backend, "up", x, y, button)

    def _execute_type(self, backend: Any, params: dict[str, Any]) -> None:
        """Send each character of the resolved text as a key down/up pair."""
        text = str(
            params.get("text")
            or params.get("typed_text")
            or params.get("input_text")
            or ""
        )
        for char in text:
            modifiers = ("shift",) if char.isupper() else ()
            key_code = _MAC_KEY_CODES.get(char.lower(), ord(char))
            self._key_event(
                backend, key_code, True, text=char, modifiers=modifiers
            )
            self._key_event(
                backend, key_code, False, text=char, modifiers=modifiers
            )

    def _execute_press(self, backend: Any, params: dict[str, Any]) -> None:
        """Send a parsed key press, carrying modifiers to the backend."""
        raw = str(
            params.get("key") or params.get("text") or params.get("typed_text") or ""
        )
        key, modifiers = _parse_press(raw)
        if not key:
            raise ValueError("press action requires a key")
        text = key if len(key) == 1 else ""
        self._send_key_press(backend, key, text, modifiers)

    def click(self, x: int = 0, y: int = 0, **kwargs: Any) -> dict[str, Any]:
        """Execute a click action at ``(x, y)`` or ``kwargs`` coordinates."""
        merged = {"action": "click", "x": x, "y": y}
        merged.update(kwargs)
        return self.execute_action(merged)

    def type_text(self, text: str = "", **kwargs: Any) -> dict[str, Any]:
        """Execute a type action with the given text."""
        merged = {"action": "type", "text": text, "typed_text": text}
        merged.update(kwargs)
        return self.execute_action(merged)

    def type(self, text: str = "", **kwargs: Any) -> dict[str, Any]:  # noqa: A003
        """Alias for :meth:`type_text`."""
        return self.type_text(text, **kwargs)

    def press(self, key: str = "", **kwargs: Any) -> dict[str, Any]:
        """Execute a press action for the given key spec."""
        merged = {"action": "press", "key": key}
        merged.update(kwargs)
        return self.execute_action(merged)

    def scroll(self, **kwargs: Any) -> dict[str, Any]:
        """Execute a scroll action from ``kwargs``."""
        merged = {"action": "scroll"}
        merged.update(kwargs)
        return self.execute_action(merged)

    def drag(self, **kwargs: Any) -> dict[str, Any]:
        """Execute a drag action from ``kwargs``."""
        merged = {"action": "drag"}
        merged.update(kwargs)
        return self.execute_action(merged)

    def highlight(self, **kwargs: Any) -> dict[str, Any]:
        """Execute a highlight action (warp only, no button press)."""
        merged = {"action": "highlight"}
        merged.update(kwargs)
        return self.execute_action(merged)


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
    "CoreGraphicsBackend",
    "CuaPlatformDriver",
    "DriverCapabilities",
    "DriverFrame",
    "DryRunMemoryDriver",
    "LinuxAtSpiDriver",
    "MacOSAxDriver",
    "MacOSNativeBackend",
    "WindowsUiaDriver",
    "select_platform_driver",
]
