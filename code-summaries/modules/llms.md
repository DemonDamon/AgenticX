---
module_id: llms
module_name: 模型供应商
roots:
  - agenticx/llms
shared_paths:
  - pyproject.toml
summary_schema: code-module-summaries/v1
---

# 模型供应商

## Responsibility
- 各模型供应商的适配：请求构造、鉴权、响应归一、工具调用参数兼容。
- 明确不负责：Agent 循环与工具执行（属 `runtime`/`cli`）、供应商配置的 UI 展示（属 `desktop`/`studio`）。

## Entry points and public interfaces
- `agenticx/llms/base.py` — provider 基类与统一消息/工具调用模型。
- `agenticx/llms/llm_factory.py`、`provider_resolver.py` — 按配置解析 provider 与模型。
- 按供应商分文件：`ark_provider.py`（火山方舟/豆包）、`bailian_provider.py`（百炼/DashScope）、`deepseek_provider.py`、`kimi_provider.py`、`mimo_provider.py`、`minimax_provider.py`（自动加 `openai/` 前缀，见 AGENTS.md）、`qianfan_provider.py`（千帆）、`litellm_provider.py`（聚合通道）。
- `failover.py` — 故障转移策略。

## Core execution path
1. runtime 以统一消息（含 tool_calls）调用 provider 实现。
2. provider 翻译为上游协议（OpenAI 兼容或厂商原生），流式响应归一为统一 chunk。
3. 不兼容参数（如网关拒绝的 `tool_choice`）抛 `UnsupportedParamsError`，由调用方按兼容模式（drop_params）处理。

## Data and configuration
- 供应商配置（api key、base_url、模型清单与可见性）在 `~/.agenticx/config.yaml` 与桌面设置中维护；单一鉴权输入框 + 测试连通性是桌面侧约定。

## Dependencies
- 上游：runtime 的 LLM 调用点。
- 下游：各厂商 API（网络）。

## Tests and operations
- provider 专项测试以 `tests/` 下 llms 相关文件为准（实施时核对确切文件名）。视觉能力门见 desktop 的 `model-vision` 判定与 studio 的 `image_inputs` 剥离。
