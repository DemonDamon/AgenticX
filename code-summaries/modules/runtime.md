---
module_id: runtime
module_name: 运行时核心
roots:
  - agenticx/runtime
summary_schema: code-module-summaries/v1
---

# 运行时核心

## Responsibility
- Agent 主循环：LLM 调用、工具分发编排、事件流、消息卫生与上下文装配。
- 多智能体调度（团队管理、冲突/并发控制）、元工具与子智能体委派。
- 异步工具的任务真值层、回填扫描与上下文水位降级（async_tools 相关）。
- 明确不负责：工具的具体实现（属 `cli` 模块的 `agent_tools`）、Studio 的 HTTP/SSE 服务端（属 `studio`）、模型供应商请求（属 `llms`）、分身注册表（属 `avatar`）。

## Entry points and public interfaces
- `agenticx/runtime/agent_runtime.py` — `AgentRuntime.run_turn(...)`：一轮对话的主入口（async generator，yield `RuntimeEvent`）；`_run_turn_inner` 是工具循环主体。
- `agenticx/runtime/tool_orchestrator.py` — `execute_batches(...)`：批次并行执行编排（信号量限流）。
- `agenticx/runtime/team_manager.py` — `AgentTeamManager`：子智能体并发上限、会话隔离、`avatar_id` 绑定。
- `agenticx/runtime/meta_tools.py` — `spawn_subagent`/`delegate_to_avatar`：语言层子智能体调用拦截与真委派（在分身真实 session 执行）。
- `agenticx/runtime/events.py` — `EventType`、`RuntimeEvent`、`normalize_tool_sse_payload`：事件协议（含五类 `async_tool.*`）。
- `agenticx/runtime/async_tasks.py` — `AsyncTaskStore`、`submit_result`、`get_default_store`：以 call_id 为主键的任务真值层（状态机、五步回填校验、水位配置）。
- `agenticx/runtime/prompts/meta_agent.py` — Meta-Agent 系统提示构建（动态注入活跃子智能体、记忆召回、`context_files`）。

## Core execution path
1. 调用方（Studio/CLI）构造 `AgentRuntime` 并 `run_turn(user_input, session)`。
2. `_run_turn_inner` 循环：轮首 `_collect_async_results` 扫描（异步回填+水位降级）→ 构造 messages → LLM invoke/stream → 解析 tool_calls → 经 `dispatch_tool_async`（cli 模块）执行工具 → 结果回填 messages。
3. 工具事件经 `pending_events` 队列转 `RuntimeEvent` yield 给上层；长工具期间周期发 `TOOL_PROGRESS` 保活。
4. 护栏：`loop_detector` 防循环、`compactor` 上下文压缩、`confirm` 确认门、`hooks` 桥接（`tool:before_call`/`after_call`）。

## Data and configuration
- 运行时参数由构造参数注入（`max_tool_rounds` 等），上层从 `~/.agenticx/config.yaml` 读取（`runtime.max_tool_rounds`）。
- 异步任务真值：`~/.agenticx/async_tasks/<session_id>.json` + `audit.jsonl`；开关 `async_tools.enabled`（未配置默认 true，显式 false 关闭；Desktop 设置页自动化 Tab 可开关，写入 `~/.agenticx/config.yaml`）、耐心窗 `async_tools.patience`（enum immediate/10s/15s/30s/never，缺省 15s，未标记工具同步执行超窗自动晋升后台）、`async_tools.native_models`、`async_tools.watermark.*`、`async_tools.sweep_interval_seconds`、`async_tools.retention_days`。
- 会话轨迹由 studio 侧持久化（`~/.agenticx/sessions/<id>/messages.json`）；runtime 只持内存视图。

## Dependencies
- 上游：studio 服务端、cli 入口构造并驱动。
- 下游：`cli` 的工具分发与实现、`llms` 的模型调用、`avatar` 注册表（经 team_manager）、`memory` 召回注入。

## Tests and operations
- `tests/test_agent_runtime.py`（基线 43 passed / 2 既有失败）；异步链路专测 `tests/test_async_tools_w1.py`、`tests/test_async_tools_w2.py`、`tests/test_async_tools_w3.py`、`tests/test_async_tools_eval.py`。
- 改 `agent_runtime.py` 主循环后必须跑基线确认无新增失败；`server.py` 改动按 AGENTS.md 冷启动冒烟。

## Unverified or ambiguous
- `multi-agent` 托管循环与 provider 原生异步协议直通未落地（框架内适配器接口已预留，见 async_tasks 的 native_models 配置说明）。
