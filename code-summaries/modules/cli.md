---
module_id: cli
module_name: CLI 与内置工具
roots:
  - agenticx/cli
summary_schema: code-module-summaries/v1
---

# CLI 与内置工具

## Responsibility
- `agx` 命令行入口与子命令（serve/chat/codegen 等）。
- 全部内置工具的声明（`STUDIO_TOOLS` schema）与实现分发：权限拒绝链、确认门、输出脱敏、结果回填文本。
- 配置管理（`config_manager.py` 的 `ConfigManager`：global/project YAML 合并读取）。
- 明确不负责：Agent 主循环（属 `runtime`）、Studio HTTP 服务（属 `studio`）、技能本体内容（属 `skills-hooks` 的 skills 子包）。

## Entry points and public interfaces
- `agenticx/cli/agent_tools.py` — `STUDIO_TOOLS`（工具 schema 总表）、`dispatch_tool_async(...)`（公开分发入口：输入安全校验→异步标记拦截→输出净化）、`_dispatch_tool_async_unredacted(...)`（拒绝链+真实执行）。
- `agenticx/cli/agent_tools.py` — `_maybe_start_async_dispatch` / `_run_async_task`：`long_running` 标记工具的后台启动、重试循环、终态提交与事件发射。
- `agenticx/cli/config_manager.py` — `ConfigManager`：`GLOBAL_CONFIG_PATH`（读取时经元类解析，测试可 monkeypatch）、`_load_yaml`（带缓存）、`_get_nested`、`_deep_merge`。
- `agenticx/cli/studio.py` — `StudioSession`（会话运行时对象，含 `session_id`、`model_name`、三视图消息列表）。
- CLI 主命令分发见 `agenticx/cli/__main__` 与各子命令模块（以包内文件为准）。

## Core execution path
1. runtime 构造 `dispatch_arguments`（注入 `__tool_call_id`/`__agent_id`）调用 `dispatch_tool_async`。
2. 输入安全校验（studio_safety 六规则）→ 标记拦截（命中 `_async` 且开关开：建任务、返回 running 占位、后台执行）→ `_dispatch_tool_async_unredacted`（权限/预算/路径拒绝链→确认门→工具实现）。
3. 同步路径结果尾部做 `redact_text` + `sanitize_output` 净化；异步路径在回填提交前做同一净化。
4. 工具拒绝/失败惯例是返回 `ERROR:`/`CANCELLED:` 前缀文本而非抛异常（异步终态分类依赖此约定）。

## Data and configuration
- 全局配置 `~/.agenticx/config.yaml`；技能开关 `skills.disabled`、预置路径 `skills.preset_paths`/`skills.custom_paths` 在此节。
- 工具标记声明：`STUDIO_TOOLS` 条目顶层 `_async: {long_running, timeout_seconds, max_retries}`，import 期提取剥离，永不进模型 schema。

## Dependencies
- 上游：runtime 主循环、studio 服务端。
- 下游：runtime 的真值层（`async_tasks`）、llms 的 provider（经 runtime 的 LLM 对象）、memory 的知识检索工具。

## Tests and operations
- 工具分发与异步链路测试在 `tests/test_async_tools_w1.py`、`tests/test_async_tools_w2.py`、`tests/test_async_tools_eval.py`；CLI 命令测试在 `tests/cli/`。
- 改 `agent_tools.py` 后必须跑上述三文件 + `tests/test_agent_runtime.py` 基线（43p/2f）。

## Unverified or ambiguous
- `mcp_call` 的真实长任务轮询未接（标记复用同一异步路径，见 W4 评测集机制用例）。
