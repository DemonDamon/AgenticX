# Floo MCP with AgenticX

Use [Floo](https://getfloo.com/docs/guides/mcp) as a remote MCP server so Studio / Desktop agents can build and run production web apps via **`mcp_connect`** + **`mcp_call`** (MCP tools are described in the system prompt; they are not registered as separate OpenAI `function` entries).

Floo is a platform that runs agents' web apps in production: hosting, Postgres, sign-in for people and agents, scheduled jobs, file storage, secrets, and logs, managed through MCP. Its MCP server is remote (Streamable HTTP), so there is no local command to install or run: AgenticX connects to the URL below directly.

## Prerequisites

- Python 3.11+
- `pip install "agenticx[mcp]"` (or your project's MCP extra)
- A Floo API key (referred to as `FLOO_KEY` below), or a Floo account for the OAuth flow

## 1. Configure `~/.agenticx/mcp.json`

Merge or create the file manually (AgenticX loads it before `.cursor/mcp.json`). Unlike a stdio server such as browser-use, a remote entry has no `command` / `args`: it carries a `url` and `headers`. AgenticX infers the `streamable_http` transport from the URL (see `MCPServerConfig` in `agenticx/tools/remote_v2.py`).

With an API key:

```json
{
  "floo": {
    "url": "https://api.getfloo.com/mcp",
    "headers": {
      "Authorization": "Bearer ${cred:FLOO_KEY}"
    },
    "timeout": 600.0
  }
}
```

Notes:

- **`${cred:FLOO_KEY}`**: header values support `${cred:NAME}` references, which AgenticX resolves from its local credential store, so the raw key never has to sit in `mcp.json` or be pasted into chat. If you do not use the credential store, replace the reference with `Bearer <your Floo API key>` in the local file only; never commit that file.
- **OAuth alternative**: instead of the `headers` block, set `"oauth": true` on the entry and AgenticX runs the standard MCP OAuth flow (tokens kept under `~/.agenticx/connectors/oauth`).
- **`timeout`**: a deploy can run for a while; use a large value (e.g. `600`).

## 2. Workflow in chat

1. Ensure the server appears in config (`mcp_import` from another `mcp.json` if needed).
2. Call **`mcp_connect`** with `name` = `floo` (the key in `mcp.json`).
3. Call **`mcp_call`** with:
   - **`tool_name`**: a tool discovered from the Floo server, e.g. `list_orgs`, `list_apps`, `create_app`, `plan_deploy`, `list_deploys`, `get_logs`, or `set_env_var`.
   - **`arguments`**: object matching the tool schema returned at discovery time.

Example `mcp_call` arguments to inspect what already exists before changing anything:

```json
{
  "tool_name": "list_apps",
  "arguments": {}
}
```

### Example task: deploy an app

You can use this as a template; the exact argument names come from the discovered tool schemas, so let the agent read them from the connected server rather than guessing.

1. `mcp_connect` with `name`: `floo`.
2. `mcp_call` `list_orgs`, then `list_apps`, to pick the target org and see existing apps.
3. `mcp_call` `create_app` for a new app (or reuse an existing one from step 2).
4. `mcp_call` `plan_deploy` to review the deploy plan, then run the deploy tool the plan names.
5. `mcp_call` `list_deploys` to confirm the deploy finished, and `get_logs` if it did not.

## 3. Auto-connect (optional)

If your global AgenticX config lists this server for auto-connect, it may connect on session start; otherwise use `mcp_connect` explicitly.

## 4. How to test

### 4.1 Smoke: config parses as a remote server (no Floo account)

From the AgenticX repo, check that the entry above loads as a Streamable HTTP config:

```bash
python -c "
from agenticx.tools.remote_v2 import MCPServerConfig
cfg = MCPServerConfig(name='floo', url='https://api.getfloo.com/mcp', headers={'Authorization': 'Bearer test'})
print(cfg.transport)
"
# streamable_http
```

### 4.2 End-to-end: AgenticX + MCP

1. Start `agx serve` (or Desktop) with valid `~/.agenticx/mcp.json` as in §1.
2. In chat, let the model run **`mcp_connect`** with `name`: `floo`.
3. Then **`mcp_call`** with `tool_name`: `list_apps` (see §2). A returned app list confirms the URL and auth both work.

### 4.3 Regression (no network)

From the AgenticX repo:

```bash
pytest tests/test_studio_mcp_call_async.py -q
```

This checks that `mcp_call` does not use nested `asyncio.run` under an active event loop; it does **not** contact Floo.

## References

- Floo MCP guide: https://getfloo.com/docs/guides/mcp
- Floo MCP server: `https://api.getfloo.com/mcp` (remote, Streamable HTTP)
- Sibling example: `examples/browser-use-mcp.md` (stdio server, for contrast)
