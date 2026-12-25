"""Exercise the remote demo's CLI output without installing a server."""

import asyncio
import io
import json
import runpy
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

DEMO = (
    Path(__file__).resolve().parents[1] / "examples/remote_streamable_http_mcp_demo.py"
)
TOOL = {
    "routed_name": "battle_training__list_seasons",
    "original_name": "list_seasons",
    "requires_write_enable": False,
    "description": "List seasons",
}


class DemoOutputTest(unittest.TestCase):
    def run_demo(self, *flags, fail=False):
        hub = Mock()
        hub.discover_all_tools = AsyncMock()
        hub.list_tool_snapshots.return_value = [SimpleNamespace(**TOOL)]
        hub.close = AsyncMock()
        hub.call_tool = AsyncMock(side_effect=RuntimeError("offline") if fail else None)
        hub.extract_tool_result.return_value = {"seasons": []}
        modules = {
            "agenticx.tools.mcp_hub": SimpleNamespace(
                MCPHub=SimpleNamespace(from_config=lambda cfg: hub),
                MCPHubConfig=SimpleNamespace,
            ),
            "agenticx.tools.remote_v2": SimpleNamespace(
                MCPServerConfig=SimpleNamespace
            ),
        }
        argv = [str(DEMO), "--url", "https://example.invalid/mcp", *flags]
        output = io.StringIO()
        with patch.dict(sys.modules, modules), patch.object(sys, "argv", argv):
            demo = runpy.run_path(str(DEMO))
            with redirect_stdout(output):
                status = asyncio.run(demo["_run"](demo["_parse_args"]()))
        hub.close.assert_awaited_once()
        self.assertEqual(status, 1 if fail else 0)
        return output.getvalue()

    def test_combined(self):
        out = self.run_demo("--json", "--list-tools", "--call", "list_seasons")
        self.assertEqual(json.loads(out), {"tools": [TOOL], "result": {"seasons": []}})

    def test_failure_leaves_no_partial_json(self):
        with self.assertLogs(level="ERROR"):
            out = self.run_demo(
                "--json", "--list-tools", "--call", "list_seasons", fail=True
            )
        self.assertEqual(out, "")

    def test_single_operations(self):
        self.assertEqual(json.loads(self.run_demo("--json")), [TOOL])
        out = self.run_demo("--json", "--call", "list_seasons")
        self.assertEqual(json.loads(out), {"seasons": []})

    def test_text(self):
        out = self.run_demo("--list-tools", "--call", "list_seasons")
        self.assertIn("Discovered 1 tools", out)
        self.assertIn('"seasons": []', out)
