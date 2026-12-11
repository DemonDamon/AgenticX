---
module_id: studio
module_name: Studio 服务端
roots:
  - agenticx/studio
summary_schema: code-module-summaries/v1
---

# Studio 服务端

## Responsibility
- 本地 REST+SSE 后端（`agx serve`）：会话、聊天流、模型/provider 设置、MCP、知识库、钩子等 API。
- 会话持久化与事件分发：`messages.json` 落盘、跨会话 FTS 索引、会话级事件 hub 与续连 replay。
- 桌面端与后端的连接契约（端口/令牌发现、桌面令牌鉴权）。
- 明确不负责：Agent 推理循环（属 `runtime`）、工具实现（属 `cli`）。

## Entry points and public interfaces
- `agenticx/studio/server.py` — `create_studio_app()`（FastAPI 装配）、`_studio_lifespan`（后台任务拉起/回收：网关客户端、微信适配、MCP autoconnect、异步治理协程）、`_runtime_event_to_sse_lines`（RuntimeEvent→SSE 序列化，含 async 事件规范化）。
- `agenticx/studio/server.py` — `_async_task_governance_loop`：异步任务对账/超时扫描/GC 的长驻协程。
- `agenticx/studio/session_manager.py` — `SessionManager`：会话与任务空间管理；`ensure_event_hub` 注册异步终态 sink（hub.publish 适配）。
- `agenticx/studio/session_event_hub.py` — `SessionEventHub`（单轮事件缓冲与 fanout）、`BufferedEvent`；`session_event_log.py` 的 `SessionEventLog`/`is_committed_event_type`（落盘类型含 `async_tool.` 前缀）。
- `agenticx/studio/kb/` — 本地知识库（入库/向量化/检索 API）。

## Core execution path
1. 桌面端连接（端口读 `~/.agenticx/serve.port`，令牌 `serve.token`，头 `x-agx-desktop-token`）。
2. 聊天请求经 SessionManager 装配 runtime，事件经 hub 缓冲 + SSE 下发；晚到异步终态经注册表 sink 直接 publish（不受单轮 hub 生命周期限制）。
3. 会话消息快照落盘 `~/.agenticx/sessions/<id>/messages.json`；历史检索走 FTS5。

## Data and configuration
- 全局配置 `~/.agenticx/config.yaml`；长驻后台任务在 lifespan 统一拉起与取消。
- `server.py` 是冷启动敏感文件：顶部导入改动后必须 `agx serve` 冒烟三路由（`/api/session`、`/api/avatars`、`/api/sessions` 带令牌均 200）。

## Dependencies
- 上游：Desktop（Electron）、IM 网关回写。
- 下游：runtime（推理）、cli 工具、llms provider、memory/knowledge 检索。

## Tests and operations
- Studio 专项测试在 `tests/` 下 studio 相关文件；异步链路回归见 `tests/test_async_tools_*.py`。
- 改 `server.py` 任一处：冷启动冒烟是硬要求（AGENTS.md 红线），空服务器（无 avatar/历史）先查 `agx serve` 是否存活。

## Unverified or ambiguous
- 多副本部署下 hub/log 的一致性未验证（当前单机单进程语义）。
