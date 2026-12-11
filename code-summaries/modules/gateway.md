---
module_id: gateway
module_name: 网关与 IM 桥
roots:
  - agenticx/gateway
  - agenticx/cc_bridge
summary_schema: code-module-summaries/v1
---

# 网关与 IM 桥

## Responsibility
- 外部 IM 接入：飞书长连接、微信 iLink（sidecar）、移动端流式转发。
- 本地 CC Bridge 服务（CLI 侧）：headless/PTY 两种执行形态。
- 明确不负责：桌面端 UI（属 `desktop`）、会话核心逻辑（属 `runtime`/`studio`）、企业网关（属 `enterprise` 的独立工作区）。

## Entry points and public interfaces
- `agenticx/gateway/feishu_longconn.py` — 飞书长连接；绑定文件 `~/.agenticx/feishu_binding.json`，端口/令牌从 `serve.port`/`serve.token` 发现；localhost 绕过系统代理（`httpx.AsyncHTTPTransport`）。
- `agenticx/gateway/adapters/wechat_ilink.py` — 微信适配（sidecar Go 模块在 `packaging/wechat-sidecar/`，不提交编译产物）；探测本地端口用 `--noproxy '*'`。
- `agenticx/cc_bridge/` — `agx cc-bridge serve`，工具 `cc_bridge_*` 注册在 `STUDIO_TOOLS`；桌面 UI 形态判定在 `desktop/src/utils/cc-bridge-ui.ts`（headless 不自动附 PTY，仅 visible_tui 附带）。

## Core execution path
1. 外部消息经长连接/side-by-side 进入，映射到绑定会话后经 runtime 应答。
2. 回复以 IM 适配格式回写（基础 Markdown 渲染）。

## Data and configuration
- 绑定关系文件在 `~/.agenticx/` 下；飞书/微信绑定以历史会话右键菜单为主入口（桌面侧约定）。

## Dependencies
- 上游：studio 会话。
- 下游：飞书/微信平台 API、本地 sidecar 进程。

## Tests and operations
- 网关与桥以 `tests/` 相关文件为准；sidecar 构建用 `packaging/wechat-sidecar` 的 `make build`，二进制不入库。
