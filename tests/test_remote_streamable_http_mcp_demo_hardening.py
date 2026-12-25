"""Unit tests for hardening in examples/remote_streamable_http_mcp_demo.py
and URL fragment stripping during MCPServerConfig transport inference.
"""

from __future__ import annotations

import argparse
import asyncio
import importlib.util
import pathlib
import sys
import types
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent


def _load_demo_module():
    """Import demo module with lightweight stubs when optional deps aren't installed."""
    stubbed: dict[str, types.ModuleType | None] = {}
    needed = (
        "agenticx",
        "agenticx.tools",
        "agenticx.tools.mcp_hub",
        "agenticx.tools.remote_v2",
    )
    for mod in needed:
        if mod not in sys.modules:
            stubbed[mod] = None
            m = types.ModuleType(mod)
            if mod == "agenticx.tools.mcp_hub":

                class MCPHub:  # pragma: no cover - stub
                    @classmethod
                    def from_config(cls, cfg):
                        return cls()

                class MCPHubConfig:  # pragma: no cover - stub
                    def __init__(self, **kwargs):
                        self.kwargs = kwargs

                m.MCPHub = MCPHub
                m.MCPHubConfig = MCPHubConfig
            elif mod == "agenticx.tools.remote_v2":

                class MCPServerConfig:  # pragma: no cover - stub
                    def __init__(self, **kwargs):
                        self.kwargs = kwargs

                m.MCPServerConfig = MCPServerConfig
            sys.modules[mod] = m

    path = REPO_ROOT / "examples" / "remote_streamable_http_mcp_demo.py"
    spec = importlib.util.spec_from_file_location(
        "remote_streamable_http_mcp_demo_test", path
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    finally:
        for mod in stubbed:
            sys.modules.pop(mod, None)
    return module


class TestRemoteMcpDemoHardening(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.demo = _load_demo_module()

    def test_validate_server_url_accepts_http_and_https(self) -> None:
        self.assertEqual(
            self.demo._validate_server_url("  https://api.battle.training/mcp "),
            "https://api.battle.training/mcp",
        )
        self.assertEqual(
            self.demo._validate_server_url("http://localhost:8000/mcp"),
            "http://localhost:8000/mcp",
        )

    def test_validate_server_url_rejects_bad_schemes_and_credentials(self) -> None:
        for bad in (
            "",
            "   ",
            "file:///etc/passwd",
            "ftp://example.com/mcp",
            "javascript:alert(1)",
            "https:///missing-host",
            "https://user:pass@api.battle.training/mcp",
            "https://token@api.battle.training/mcp",
        ):
            with self.subTest(url=bad), self.assertRaises(ValueError):
                self.demo._validate_server_url(bad)

    def test_validate_timeout_rejects_non_positive_and_non_finite(self) -> None:
        self.assertEqual(self.demo._validate_timeout(30.0), 30.0)
        self.assertEqual(self.demo._validate_timeout(0.5), 0.5)
        for bad in (0.0, -1.0, float("inf"), float("-inf"), float("nan")):
            with self.subTest(timeout=bad), self.assertRaises(ValueError):
                self.demo._validate_timeout(bad)

    def test_sanitize_text_strips_ansi_csi_osc_and_control_chars(self) -> None:
        dirty = (
            "\x1b[31mALERT\x1b[0m "
            "\x1b]0;spoofed-title\x07"
            "\x1b]8;;https://evil.example\x1b\\click\x1b]8;;\x1b\\"
            "ok\x00\x07\n\tline2"
        )
        clean = self.demo._sanitize_text(dirty)
        self.assertNotIn("[31m", clean)
        self.assertNotIn("spoofed-title", clean)
        self.assertNotIn("evil.example", clean)
        self.assertNotIn("\x1b", clean)
        self.assertNotIn("\x00", clean)
        self.assertIn("ALERT", clean)
        self.assertIn("click", clean)
        self.assertIn("\n\tline2", clean)

    def test_truncate_output_respects_limit(self) -> None:
        self.assertEqual(self.demo._truncate_output("hello", 10), "hello")
        self.assertEqual(self.demo._truncate_output("hello", 0), "hello")
        out = self.demo._truncate_output("a" * 50, 12)
        self.assertTrue(out.startswith("a" * 12))
        self.assertIn("truncated 38 chars", out)

    def test_run_returns_exit_code_2_on_invalid_config(self) -> None:
        cases = [
            {"url": "file:///etc/passwd", "timeout": 10.0, "max_output_chars": 1000},
            {
                "url": "https://api.battle.training/mcp",
                "timeout": -5.0,
                "max_output_chars": 1000,
            },
            {
                "url": "https://api.battle.training/mcp",
                "timeout": float("nan"),
                "max_output_chars": 1000,
            },
            {
                "url": "https://api.battle.training/mcp",
                "timeout": 10.0,
                "max_output_chars": -1,
            },
        ]
        for overrides in cases:
            with self.subTest(overrides=overrides):
                args = argparse.Namespace(
                    url=overrides["url"],
                    server_name="battle_training",
                    timeout=overrides["timeout"],
                    max_output_chars=overrides["max_output_chars"],
                    list_tools=True,
                    tool_name="",
                    tool_args="{}",
                    as_json=False,
                )
                rc = asyncio.run(self.demo._run(args))
                self.assertEqual(rc, 2)

    def test_remote_v2_strips_fragment_before_sse_inference(self) -> None:
        src = (REPO_ROOT / "agenticx" / "tools" / "remote_v2.py").read_text(
            encoding="utf-8"
        )
        self.assertIn('split("#", 1)[0].split("?", 1)[0].rstrip("/")', src)
        # Exercise the exact expression on fragment/query variants
        infer = lambda u: (
            "sse"
            if u.split("#", 1)[0].split("?", 1)[0].rstrip("/").endswith("/sse")
            else "streamable_http"
        )
        self.assertEqual(infer("https://example.com/sse#section"), "sse")
        self.assertEqual(infer("https://example.com/sse/?token=abc#top"), "sse")
        self.assertEqual(
            infer("https://api.battle.training/mcp#docs"), "streamable_http"
        )


if __name__ == "__main__":
    unittest.main()
