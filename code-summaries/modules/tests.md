---
module_id: tests
module_name: 测试套件
roots:
  - tests
summary_schema: code-module-summaries/v1
---

# 测试套件

## Responsibility
- 仓库级 Python 测试：runtime、cli、studio、技能/MCP、集成与 e2e 分层。
- 明确不负责：企业端 TS 测试（属 `enterprise`）、桌面端组件测试（属 `desktop/src` 内的 `*.test.*`）。

## Entry points and public interfaces
- `tests/conftest.py` — 全局 fixture 与沙箱 HOME（测试隔离用；注意 `ConfigManager.GLOBAL_CONFIG_PATH` 的读取时解析与其配合）。
- `tests/test_agent_runtime.py` — 主循环基线套件（现行基线 43 passed / 2 既有失败，新改动不得新增失败）。
- `tests/test_async_tools_w1.py`、`test_async_tools_w2.py`、`test_async_tools_w3.py`、`test_async_tools_eval.py` — 异步工具链路四波 + 场景门禁。
- `tests/cli/`、`tests/e2e/`、`tests/integration/` 等分层目录按域组织。

## Core execution path
1. `python3.12 -m pytest -o addopts='' <文件> -q`（系统 python3 为 3.9 不可跑评测标注；pyproject 默认 addopts 带 coverage 参数，未装 pytest-cov 时用 `-o addopts=''` 覆盖）。

## Data and configuration
- 基线失败 2 例（`test_skip_user_history_still_persists_display_user`、`test_create_avatar_malformed_final_uses_public_message`）为既有状态，任何工作项收尾时以失败数不新增为准并注明。

## Dependencies
- 被测对象：`runtime`、`cli`、`studio` 等模块；真实 AgentRuntime + fake LLM 是异步链路用例的常用构造。

## Tests and operations
- 四文件同跑偶发 1 例 ERROR（`test_optional_tool_dispatch_requires_valid_streamed_object`），单独跑稳定通过，属既有 flaky，报告时注明即可。
