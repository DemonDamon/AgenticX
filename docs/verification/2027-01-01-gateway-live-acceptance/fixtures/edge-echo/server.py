#!/usr/bin/env python3
"""Minimal stdio MCP echo server for ACC-03 live acceptance.

Tools:
- echo: returns the given text
- write_echo: returns "wrote:" plus the given text

Each real tools/call appends one line to ACC03_MCP_CALL_LOG when that env is set.
"""

from __future__ import annotations

import os
from datetime import datetime, timezone

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("acc03-edge-echo")


def _log(tool: str, text: str) -> None:
    path = os.environ.get("ACC03_MCP_CALL_LOG", "").strip()
    if not path:
        return
    line = f"{datetime.now(timezone.utc).isoformat()} {tool} {text}\n"
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(line)


@mcp.tool()
def echo(text: str) -> str:
    _log("echo", text)
    return text


@mcp.tool()
def write_echo(text: str) -> str:
    _log("write_echo", text)
    return f"wrote:{text}"


if __name__ == "__main__":
    mcp.run(transport="stdio")
