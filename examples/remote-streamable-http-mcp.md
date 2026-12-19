# Remote Streamable HTTP MCP with AgenticX

AgenticX's `MCPServerConfig` and `MCPHub` (`agenticx/tools/remote_v2.py` + `agenticx/tools/mcp_hub.py`) support remote **Streamable HTTP** MCP servers in addition to local `stdio` servers like `browser-use`.

> **Security note:** Tool descriptions and outputs returned by any third-party remote MCP server are untrusted input to the LLM. Keep `write_tools_enabled=False` unless you have explicitly audited the remote server's tools.

## Prerequisites

- Python 3.11+
- `pip install "agenticx[mcp]"`

## 1. Configure `~/.agenticx/mcp.json`

Add a remote Streamable HTTP server entry with `url` (AgenticX infers `streamable_http` for non-`/sse` URLs, or you can specify `transport` explicitly). For example, you can test against the public [battle.training](https://battle.training) MCP endpoint (`https://api.battle.training/mcp`), which exposes arena tools (seasons, ladders, rules, matches) without authentication at the time of writing:

```json
{
  "battle_training": {
    "url": "https://api.battle.training/mcp",
    "transport": "streamable_http",
    "timeout": 30.0
  }
}
```

## 2. Discover and Call Tools via `MCPHub`

Run `examples/remote_streamable_http_mcp_demo.py` to inspect tools and invoke a read-only call through `MCPHub.from_config()` with `write_tools_enabled=False`:

```bash
# List discovered tools (no LLM API key required)
python examples/remote_streamable_http_mcp_demo.py \
  --url https://api.battle.training/mcp \
  --server-name battle_training \
  --list-tools

# Invoke a tool and print JSON output
python examples/remote_streamable_http_mcp_demo.py \
  --url https://api.battle.training/mcp \
  --server-name battle_training \
  --call list_seasons \
  --json
```

You can also point `--url` (or `MCP_SERVER_URL`) at any other Streamable HTTP MCP server, including a local server such as `http://localhost:8000/mcp`.
