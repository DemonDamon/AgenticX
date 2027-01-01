# ACC-03 stdio echo 夹具

本目录只服务实机验收，不是产品代码。

用带 MCP SDK 的解释器拉起：

```bash
/opt/miniconda3/bin/python docs/verification/2027-01-01-gateway-live-acceptance/fixtures/edge-echo/server.py
```

`mcp.json` 里 `command` 指向上述解释器，`args` 指向本目录的 `server.py`。环境变量 `ACC03_MCP_CALL_LOG` 若设置，每次真实 `tools/call` 追加一行，供写确认步骤核对「confirm 之前没有执行」。
