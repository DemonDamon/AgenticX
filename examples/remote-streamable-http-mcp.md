# Remote Streamable HTTP MCP with AgenticX

AgenticX's `MCPServerConfig` and `MCPHub` (`agenticx/tools/remote_v2.py` + `agenticx/tools/mcp_hub.py`) support remote **Streamable HTTP** MCP servers in addition to local `stdio` servers like `browser-use`.

> **Security note:** Tool descriptions and outputs returned by any third-party remote MCP server are untrusted input to the LLM. Keep `write_tools_enabled=False` unless you have explicitly audited the remote server's tools.

## Prerequisites

- Python 3.11+
- `pip install "agenticx[mcp]"`

Below are **two independent ways** to connect to a Streamable HTTP MCP server. They do not depend on each other: `examples/remote_streamable_http_mcp_demo.py` connects directly via `--url` (or `MCP_SERVER_URL`) and does **not** read `~/.agenticx/mcp.json`.

## Option A: Configure the Desktop / `agx` Loader (`~/.agenticx/mcp.json`)

Use this path when connecting through the AgenticX desktop app or the `agx` CLI loader. Add a remote Streamable HTTP server entry with `url` (AgenticX infers `streamable_http` for non-`/sse` URLs, or you can specify `transport` explicitly).

For example, the snippet below uses the public [battle.training](https://battle.training) MCP endpoint (`https://api.battle.training/mcp`), an example endpoint from the time of writing that exposes read-only arena tools (seasons, ladders, rules, matches) without authentication. Replace `url` with any Streamable HTTP server, including a local one such as `http://localhost:8000/mcp`:

```json
{
  "battle_training": {
    "url": "https://api.battle.training/mcp",
    "transport": "streamable_http",
    "timeout": 30.0
  }
}
```

## Option B: Direct Connection via Python Script (`--url`)

Use this path to test a server directly from Python without modifying `~/.agenticx/mcp.json`. `examples/remote_streamable_http_mcp_demo.py` constructs an `MCPServerConfig` directly from `--url` (or `MCP_SERVER_URL`) and connects through `MCPHub.from_config()` with `write_tools_enabled=False`.

You can point `--url` at any Streamable HTTP MCP server, including a local server such as `http://localhost:8000/mcp`. The commands below use `https://api.battle.training/mcp` as an example endpoint from the time of writing:

```bash
# List discovered tools (no LLM API key required)
python examples/remote_streamable_http_mcp_demo.py   --url https://api.battle.training/mcp   --server-name battle_training   --list-tools

# Invoke a read-only tool and print JSON output
python examples/remote_streamable_http_mcp_demo.py   --url https://api.battle.training/mcp   --server-name battle_training   --call list_seasons   --json

# Or connect to a local Streamable HTTP MCP server
python examples/remote_streamable_http_mcp_demo.py   --url http://localhost:8000/mcp   --server-name local_mcp   --list-tools
```

### Read discovery and the call result as one JSON document

```sh
python examples/remote_streamable_http_mcp_demo.py \
  --url https://api.battle.training/mcp --server-name battle_training \
  --list-tools --call list_seasons --json
```

The combined command returns an object with a `tools` array and a `result`
field. If the call fails, the demo exits with a nonzero status and leaves
stdout empty. With `--json` and only one operation, discovery still returns
an array and a call still returns the extracted result directly.
