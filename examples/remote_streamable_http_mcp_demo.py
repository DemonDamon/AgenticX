"""Connect AgenticX MCPHub to a remote Streamable HTTP MCP server.

Demonstrates ``MCPServerConfig(transport="streamable_http")`` and
``MCPHub.from_config(...)`` with write-tool gating enabled by default
(``write_tools_enabled=False``).

Example usage:
    python examples/remote_streamable_http_mcp_demo.py \
        --url https://api.battle.training/mcp --server-name battle_training --list-tools

    python examples/remote_streamable_http_mcp_demo.py \
        --url https://api.battle.training/mcp --server-name battle_training \
        --call list_seasons
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import math
import os
import re
import sys
from typing import Any
from urllib.parse import urlsplit

from agenticx.tools.mcp_hub import MCPHub, MCPHubConfig
from agenticx.tools.remote_v2 import MCPServerConfig

logger = logging.getLogger(__name__)


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Discover and invoke tools on a remote Streamable HTTP MCP server via AgenticX MCPHub."
    )
    parser.add_argument(
        "--url",
        default=os.getenv("MCP_SERVER_URL", "").strip(),
        help="Remote Streamable HTTP MCP server URL (or set MCP_SERVER_URL).",
    )
    parser.add_argument(
        "--server-name",
        default=os.getenv("MCP_SERVER_NAME", "remote_mcp").strip() or "remote_mcp",
        help="Logical name for the server inside MCPHub.",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=30.0,
        help="Per-request timeout in seconds (default: 30.0).",
    )
    parser.add_argument(
        "--list-tools",
        action="store_true",
        help="Print discovered tools and write-gate status before any requested call.",
    )
    parser.add_argument(
        "--call",
        dest="tool_name",
        default="",
        help="Optional tool name (original or routed) to invoke after discovery.",
    )
    parser.add_argument(
        "--args",
        dest="tool_args",
        default="{}",
        help="JSON object of arguments for --call (default: '{}').",
    )
    parser.add_argument(
        "--max-output-chars",
        type=int,
        default=100_000,
        help="Maximum characters printed from a remote response (default: 100000, 0 disables).",
    )
    parser.add_argument(
        "--json",
        dest="as_json",
        action="store_true",
        help="Emit machine-readable JSON output.",
    )
    return parser.parse_args()


_ANSI_OSC_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
_ANSI_CSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_ANSI_ESC_RE = re.compile(r"\x1b[@-Z\\-_]")


def _validate_server_url(raw_url: str) -> str:
    """Validate that a remote MCP server URL is http(s) with a host and no credentials."""
    url = raw_url.strip()
    if not url:
        raise ValueError("URL must not be empty.")
    parts = urlsplit(url)
    if parts.scheme.lower() not in ("http", "https"):
        raise ValueError(
            f"Unsupported URL scheme '{parts.scheme}'; expected http or https."
        )
    if not parts.hostname:
        raise ValueError("URL must include a hostname.")
    if parts.username is not None or parts.password is not None:
        raise ValueError(
            "Refusing URL with embedded credentials; use server headers instead."
        )
    return url


def _validate_timeout(timeout: float) -> float:
    """Require a finite positive timeout in seconds."""
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError(f"--timeout must be a finite positive number (got {timeout}).")
    return timeout


def _truncate_output(text: str, max_chars: int) -> str:
    """Cap rendered remote output size to avoid flooding terminal/agent context."""
    if max_chars <= 0 or len(text) <= max_chars:
        return text
    omitted = len(text) - max_chars
    return f"{text[:max_chars]}\n... [truncated {omitted} chars from untrusted remote response]"


def _sanitize_text(value: str) -> str:
    """Strip ANSI escape sequences and non-printable control chars from remote output."""
    cleaned = _ANSI_OSC_RE.sub("", value)
    cleaned = _ANSI_CSI_RE.sub("", cleaned)
    cleaned = _ANSI_ESC_RE.sub("", cleaned)
    return "".join(ch if (ch.isprintable() or ch in "\n\t") else " " for ch in cleaned)


def _parse_tool_args(raw: str) -> dict[str, Any]:
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        raise TypeError("--args must decode to a JSON object.")
    return parsed


def _resolve_tool_name(hub: MCPHub, requested: str) -> str:
    snapshots = hub.list_tool_snapshots()
    for snap in snapshots:
        if requested in (snap.routed_name, snap.original_name):
            return snap.routed_name
    available = ", ".join(snap.original_name for snap in snapshots[:10])
    raise KeyError(f"Tool '{requested}' not found. Available (first 10): {available}")


def _tool_listing(snapshots: list[Any]) -> list[dict[str, Any]]:
    """Return the public discovery fields shared by both JSON output modes."""
    return [
        {
            "routed_name": snap.routed_name,
            "original_name": snap.original_name,
            "requires_write_enable": snap.requires_write_enable,
            "description": snap.description,
        }
        for snap in snapshots
    ]


async def _run(args: argparse.Namespace) -> int:
    if not args.url:
        logger.error(
            "Provide --url or set MCP_SERVER_URL (e.g. https://api.battle.training/mcp)."
        )
        return 2

    try:
        server_url = _validate_server_url(args.url)
        timeout_s = _validate_timeout(args.timeout)
        max_chars = int(getattr(args, "max_output_chars", 100_000))
        if max_chars < 0:
            raise ValueError(f"--max-output-chars must be >= 0 (got {max_chars}).")
    except ValueError as exc:
        logger.error("Invalid configuration: %s", exc)
        return 2

    try:
        call_arguments = _parse_tool_args(args.tool_args) if args.tool_name else {}
    except (json.JSONDecodeError, TypeError) as exc:
        logger.error("Invalid --args payload: %s", exc)
        return 2

    server_cfg = MCPServerConfig(
        name=args.server_name,
        url=server_url,
        transport="streamable_http",
        timeout=timeout_s,
    )
    hub_cfg = MCPHubConfig(
        servers=[server_cfg],
        auto_mode=False,
        write_tools_enabled=False,
    )
    hub = MCPHub.from_config(hub_cfg)

    try:
        await hub.discover_all_tools()
        snapshots = hub.list_tool_snapshots()

        if args.list_tools or not args.tool_name:
            if args.as_json:
                if not args.tool_name:
                    print(json.dumps(_tool_listing(snapshots), indent=2))
            else:
                print(
                    f"Discovered {len(snapshots)} tools from {_sanitize_text(args.url)}:"
                )
                for snap in snapshots:
                    first_line = (snap.description or "").splitlines()[0:1]
                    summary = _sanitize_text(first_line[0]) if first_line else ""
                    gate = " [write-gated]" if snap.requires_write_enable else ""
                    line = f"  - {snap.routed_name}{gate}"
                    print(f"{line}: {summary}" if summary else line)
            if not args.tool_name:
                return 0

        routed = _resolve_tool_name(hub, args.tool_name)
        raw_result = await hub.call_tool(routed, call_arguments)
        extracted = hub.extract_tool_result(routed, raw_result)
        if args.as_json:
            # Defer the combined output until the call succeeds. A failed call
            # must not leave a valid-looking discovery response on stdout.
            payload = (
                {"tools": _tool_listing(snapshots), "result": extracted}
                if args.list_tools
                else extracted
            )
            print(json.dumps(payload, indent=2, default=str))
        else:
            rendered = (
                json.dumps(extracted, indent=2, default=str)
                if isinstance(extracted, (dict, list))
                else str(extracted)
            )
            print(_truncate_output(_sanitize_text(rendered), max_chars))
        return 0
    except Exception:
        logger.exception("Remote MCP Hub operation failed for %s", args.url)
        return 1
    finally:
        await hub.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    args = _parse_args()
    sys.exit(asyncio.run(_run(args)))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
