# AgenticX LLM 模块（agenticx/llms）完整结构分析

> 结论更新时间：2026-12-02（覆盖至 `4fa520ccfafc8e3ffdee051bb96b5b270e91014c`）

## 目录路径
`d:\myWorks\AgenticX\agenticx\llms`

## 完整目录结构和文件摘要
```
├── __init__.py
├── ark_provider.py          [火山引擎 Ark / Doubao 模型 Provider；usage 提取改用 runtime.usage_metadata 共享助手]
├── auth_profile.py          [新增：Auth Profile 轮换与冷却持久化（参考 OpenClaw）]
├── bailian_provider.py      [阿里云百炼 Provider；stream usage 归一化复用共享助手；Qwen3 混合思考 enable_thinking 解析 + reasoning 流式转 <think>]
├── base.py                  [增强：invoke_with_profile / supports_auth_profile_rotation；astream 契约修正]
├── deepseek_provider.py     [新增：DeepSeek 官方 OpenAI 兼容 Provider（openai/ 前缀 + api.deepseek.com）]
├── failover.py              [新增：LLM 主备故障转移与冷却（内化自 IronClaw）]
├── http_status.py           [新增：异常链结构化 HTTP status 提取；供故障分类与重试策略共享，无 SDK/Studio 依赖]
├── kimi_provider.py
├── known_base_urls.py       [新增：内置厂商官方默认 API 根地址；与 Desktop KNOWN_BASE_URLS 对齐，冲突时以 Python Provider 默认值为准]
├── litellm_provider.py
├── llm_factory.py           [Provider 工厂 / 路由；create 前 `resolve_model_alias`；deepseek / mimo 分支，与 knowledge.graphers 解耦]
├── mimo_provider.py         [新增：小米 MiMo 官方 OpenAI 兼容 Provider（openai/ 前缀 + api.xiaomimimo.com）]
├── minimax_provider.py      [MiniMax OpenAI 兼容 Provider]
├── provider_display.py      [Provider/模型用户可见展示名与目录块；DeepSeek / 小米 MiMo 展示名]
├── provider_fault.py        [Provider 故障分类与会话级熔断；基于 http_status 结构化 status 优先于消息文本]
├── provider_resolver.py     [增强：deepseek / mimo 路由与会话模型兜底 / 默认模型回退助手]
├── qianfan_provider.py      [百度千帆 Provider]
├── response.py              [TokenUsage 新增 cached/reasoning tokens；LLMResponse 新增 reasoning_content]
├── response_cache.py        [新增：in-memory TTL+LRU 响应缓存（内化自 IronClaw）]
├── sampling_params.py       [新增：采样参数共享助手（gpt-5 强制 temperature=1、MiniMax 省略该参数等）]
├── transcript_sanitizer.py  [新增：Provider 感知的 Transcript 卫生管线（参考 OpenClaw）]
├── typesafe_client.py       [新增：TypeSafe System One 内部 HTTP 客户端（非聊天 Provider、非 MCP）]
├── typesafe_config.py       [新增：TypeSafe（Jev）运行时配置与 API Key 解析]
├── vision.py                [视觉能力推断：按模型 slug 判定（provider 无关），GLM-5.3 系视为原生多模态；MiMo 纯文本/语音 SKU；DeepSeek/embedding 等通用纯文本正则]
├── vision_cases.json        [与 Desktop 共享的视觉能力用例表（provider/model/vision 三元组契约）]
├── vision_fallback.py       [新增：为 analyze_image 解析可用的视觉回退模型（企业路由策略优先）]
└── zhipu_provider.py        [智谱 GLM Provider]
```

### __init__.py
**文件功能**：作为 LLM 子模块的入口，统一导出核心基类、数据结构与多种 Provider 适配类，方便外部按模型名称快速实例化。  
**技术实现**：通过 `from .xxx import xxx` 聚合导入，随后在 `__all__` 中显式暴露公开 API；**保留对 LiteLLM 等依赖的 lazy import 支持，增强在受限沙箱环境下的加载兼容性**；**`LlmFactory` 改为模块级 `__getattr__` 惰性导入**——其依赖 `knowledge.graphers`（Neo4j 为可选依赖），避免拖慢 Desktop / `agx serve` 冷启动路径。  
**关键组件**：`OpenAIProvider`、`AnthropicProvider`、`OllamaProvider`、`GeminiProvider`、`MoonshotProvider` 五个快捷类；**导出 `DeepSeekProvider`、`MimoProvider`**（与其他 Provider 同在 try 块内，导入失败时置 `None`）。`typesafe_client` / `typesafe_config` 不经 `__init__` 导出，调用方直接按子模块导入。  
**业务逻辑**：为上层业务提供“按名称即用”的 LLM Provider，隐藏底层实现差异。  
**依赖关系**：依赖本目录内 `base.py`、`response.py`、`litellm_provider.py`、`kimi_provider.py`、`deepseek_provider.py`、`mimo_provider.py`。

### bailian_provider.py
**文件功能**：阿里云百炼（DashScope）Provider `BailianProvider`，OpenAI 兼容客户端 + 部分模型走原生 HTTP（`_needs_native_request`）。  
**enable_thinking 语义**：不再对命中原生请求的模型一律写死 `enable_thinking=False`，改由 `_resolve_enable_thinking(model, params)` 判定——仅当 `agenticx.memory.graph.json_compat.model_supports_enable_thinking_param(model)` 为真（`qwen3-*` / `qwen3.x-*` 混合思考系及 `qvq`）才下发，优先取 `extra_body.enable_thinking`，其次顶层 `enable_thinking`，缺省为 `True`；不支持的模型（如 `qwen-plus` / `qwen-turbo`）不会收到该参数（原生 payload 中会被 `pop`）。OpenAI 客户端路径经 `_apply_enable_thinking_to_openai_params` 嵌入 `extra_body`（OpenAI SDK 不接受顶层该 kwarg），原生 HTTP 路径经 `_apply_enable_thinking_to_native_params` 写顶层字段（同步/异步/流式原生请求均适用）。  
**推理内容透出**：`stream_with_tools` 与 `_stream_with_tools_native` 通过 `_yield_reasoning_and_content_chunks` 把 delta 的 `reasoning_content` / `reasoning` 包成 `<think>…</think>` 内容块输出，遇正文、tool_call delta 或流结束时补 `</think>` 闭合；非流式 `_parse_response` 从 message 的 `reasoning_content` / `reasoning` 填充 `LLMResponse.reasoning_content`（`_convert_native_response` 同步映射该字段）。  
**采样约束**：原生 HTTP（同步/异步/流式）与 OpenAI 客户端路径在 `_prepare_bailian_params` 前经 `_apply_sampling_constraints()` 调用 `sampling_params.sanitize_chat_call_kwargs(..., provider="bailian")`，使经百炼路由的 Kimi K3/K2.7 等 SKU 强制 `temperature=1`，避免 `invalid_parameter_error`。  
**依赖关系**：`openai`、`requests`、`aiohttp`；`agenticx.runtime.usage_metadata`、`agenticx.memory.graph.json_compat`、`agenticx.llms.sampling_params`。

### auth_profile.py (新增，内化自 OpenClaw)
**文件功能**：实现 API Key 轮换管理，支持多 Profile 冷却退避与状态持久化。  
**技术实现**：基于 `dataclass` 定义 Profile 和冷却状态，支持 JSON 文件持久化和原子写入。  
**关键组件**：
- `AuthProfileCooldown` 数据类：冷却状态，包含 `cooldown_until`、`disabled_until`、`error_count`、`failure_type`
- `AuthProfile` 数据类：单个认证配置，包含 `name`、`provider`、`api_key`、`profile_type`、`last_used`、`cooldown`；`is_available` 属性判断当前时间是否超过冷却期
- `AuthProfileManager` 类：核心轮换管理器
  - `get_current()`：返回可用且最久未使用的 Profile
  - `mark_success(profile_name)`：重置错误计数和冷却时间
  - `mark_failure(profile_name, failure_type)`：按指数退避计算冷却时间
  - `advance(exclude_name)`：手动切换到下一个可用 Profile
  - `classify_failure(error)`：从异常消息中识别错误类型（`billing` / `auth` / `rate_limit` / `other`）
  - 冷却策略：rate_limit 基础 60s、上限 1h（5x 退避）；billing 基础 5h、上限 24h（2x 退避）
  - `_persist()` / `_load_persisted_state()`：通过 `tmp + rename` 原子写入实现状态持久化
**业务逻辑**：在多 API Key 场景下，当某个 Key 触发限流或配额耗尽时自动切换到下一个，并按错误类型设置差异化的冷却退避。  
**依赖关系**：被 `agenticx.core.agent_executor.AgentExecutor` 集成使用。

### base.py (增强版)
**文件功能**：定义所有 LLM Provider 的抽象基类 `BaseLLMProvider`，统一同步 / 异步调用与流式接口签名。  
**技术实现**：继承 `ABC` 与 `pydantic.BaseModel`，并使用 `@abstractmethod` 定义 `invoke / ainvoke / stream / astream`; 字段 `model` 通过 `Field` 声明。  
**关键组件**：类 `BaseLLMProvider`、类型 `LLMResponse`（引用）。  
**新增方法（参考 OpenClaw）**：
- `supports_auth_profile_rotation()`：返回 `True`，表明该 Provider 支持接收外部轮换的凭据
- `invoke_with_profile(prompt, api_key, **kwargs)`：使用指定 `api_key` 调用 LLM，默认实现委托给 `invoke()`，子类可覆写以实现更精细的凭据注入

**astream 契约修正（f3ba65001c29 之后）**：抽象方法 `astream` 由 `async def` 改为普通 `def` 返回 `AsyncGenerator`——实现要么本身是异步生成器（内部 `yield`），要么返回一个异步生成器，**禁止** `async def` 再 `return` 生成器（调用方拿到的是协程，`async for` 直接 `TypeError`）。Ark/Bailian/Failover 为前者，Kimi/LiteLLM/Zhipu 等其余实现为后者，两种均满足该签名。  
**业务逻辑**：约束所有具体 Provider 的功能一致性，使框架可在运行时自由切换后端模型；**新增的 Profile 接口使 AgentExecutor 可在不修改 Provider 实例的情况下切换 API Key**。  
**依赖关系**：依赖 `pydantic`, `typing`, 本目录 `response.LLMResponse`。

### deepseek_provider.py (新增)
**文件功能**：实现 DeepSeek 官方 API 的 Provider `DeepSeekProvider`，继承 `LiteLLMProvider`，通过 OpenAI 兼容端点接入。  
**技术实现**：
1. `@model_validator(mode="after")` 自动标准化配置：`base_url` 默认 `https://api.deepseek.com/v1`；
2. `_normalize_litellm_model_for_deepseek()` 把 UI/配置侧的 `deepseek/<id>` 或裸 id 统一映射为 `openai/<id>`，强制走官方网关而非 LiteLLM 原生 `deepseek/` 路由；
3. 默认模型 `deepseek-v4-pro`；`from_config` 支持 `extra_body` 透传。  
**关键组件**：类 `DeepSeekProvider`、函数 `_normalize_litellm_model_for_deepseek`。  
**业务逻辑**：让 DeepSeek 官方模型以 OpenAI 兼容网关方式接入，与 MiniMax/Zhipu 等 LiteLLM 子类同一模式。  
**依赖关系**：继承 `LiteLLMProvider`；被 `provider_resolver.py`（`PROVIDER_MAP["deepseek"]`）、`llm_factory.py`（`deepseek` 分支）与 `__init__.py` 导出使用。

### kimi_provider.py
**文件功能**：实现 Moonshot AI Kimi 模型 Provider `KimiProvider`，封装同步 / 异步 / 流式三种调用及结果解析。  
**技术实现**：
1. 构造函数创建 `openai.OpenAI` 兼容客户端；
2. `invoke/ainvoke` 组装 `messages`、`tools` 调用 `chat.completions.create`；
3. `_parse_response` 将 OpenAI 风格响应转换为内部 `LLMResponse`，包含 token 统计、choice 列表与元数据；
4. `generate` 提供简单 prompt→文本 快捷方法；
5. `from_config` 支持字典化配置实例化。  
**关键组件**：类 `KimiProvider`、私有方法 `_parse_response`。  
**业务逻辑**：让框架能够无缝接入 Moonshot 的 Kimi-K2 系列模型，并保持 OpenAI 兼容接口。  
**依赖关系**：外部库 `openai`; 内部基类 `BaseLLMProvider`、数据结构 `LLMResponse`。  
**本次更新（2026-04-14 之后）**：
- **(NEW) Kimi K2.6 推理与流式适配**：`kimi-k2.5/k2.6` 开启 thinking 时强制 `temperature=1.0`、关闭时回落 `0.6`；将上游 `reasoning_content` 映射为 `redacted_thinking` 供 Desktop ReasoningBlock 渲染；新增 `stream_with_tools` 以支撑 AgentRuntime 流式工具调用路径（commit `95e2adda`）。
- **(NEW) 空 assistant 行清洗**：在请求准备阶段丢弃 content 为空且无 tool_calls 的 assistant 历史行，仅当 tool_calls 需要非空 content 时填入单空格占位，规避 Moonshot 对引用转发等场景返回 HTTP 400（commit `62991535`）。

**本次更新（f3ba65001c29 之后）**：
- `stream_with_tools` 强制 `stream_options.include_usage=True`，usage chunk 提取切换到共享助手 `agenticx.runtime.usage_metadata.normalize_stream_usage`（删除本地 `_safe_int` 重复实现）。
- `_parse_response` 经 `extract_cached_reasoning(usage)` 填充 `TokenUsage.cached_tokens` / `reasoning_tokens`。
- `astream` 签名按 base.py 新契约修正为普通 `def` 直接返回异步生成器。

**温度约束（当前实现）**：`_is_k2_series_model()` 覆盖 `kimi-k2.5` / `kimi-k2.6` / `kimi-k2.7` 前缀；`_requires_fixed_temperature_one()` 对 K3 系与 K2.7 系（含 `kimi-k2.7-code`）返回真，`_resolve_temperature` 此时无视 thinking 模式强制 `1.0`（Moonshot 报 `only 1 is allowed for this model`）；其余 K2.x 仍按 thinking 开启 `1.0` / 关闭 `0.6`。

### known_base_urls.py (新增)
**文件功能**：集中维护各内置厂商 Provider 的官方默认 API 根 URL，供 Codex 网关解析等非 Provider 调用链复用，避免与 Desktop `KNOWN_BASE_URLS` 各写一份后漂移。  
**技术实现**：`KNOWN_PROVIDER_BASE_URLS` 映射官方 id（含 `ark`/`volcengine`、`xiaomi`/`mimo` 等等价键）到默认根；`_ALIASES` 将 `moonshot` 规范为 `kimi`；`default_provider_base_url(provider_name)` 经 `_canonical_provider_id()` 查表，未知或空 id 返回 `""`。与 Desktop 不一致时以本模块及对应 `*_provider.py` 内 `_DEFAULT_*_BASE_URL` 为准（当前典型为千帆：Desktop 仍可能列旧 RPC 根，`qianfan_provider.py` 实际走 `https://qianfan.baidubce.com/v2`）。  
**Codex 兼容判定**：`CODEX_NON_OPENAI_COMPAT_PROVIDERS` 与 `is_codex_non_openai_compat_provider()` 标记非 OpenAI 兼容官方 API（当前仅 `anthropic`），供 Codex 0.167 自定义 Provider 同步时拒绝 `wire_api=responses` 不支持的厂商。  
**依赖关系**：不经 `__init__.py` 导出；被 `agenticx.harness.codex_settings`（如 `resolve_codex_gateway_base_url`）按子模块直接导入。

### litellm_provider.py
**文件功能**：实现基于第三方库 `litellm` 的通用 Provider `LiteLLMProvider`，可同时支持 OpenAI、Anthropic、Ollama 等多后端。  
**技术实现**：
1. 使用 `litellm.completion / acompletion` 执行请求；
2. 支持同步 / 异步 / 流式接口；
3. `_parse_response` 兼容 `usage` 既可能为对象也可能为 dict 的情况，安全提取 token 使用与 cost；**usage 全为 0 时回退 `_hidden_params` / `model_extra` 中的 raw usage，并经 `extract_cached_reasoning` 提取 `cached_tokens` / `reasoning_tokens`；同时从 message 的 `reasoning_content` / `reasoning` 字段填充 `LLMResponse.reasoning_content`**；
4. `generate` 与 `from_config` 提供辅助方法；
5. **`fallbacks` 字段和支持（P1-3）**：支持主模型失败时自动回退到备选模型列表，提升系统稳健性；
6. **新增 `_apply_sampling_constraints()`**：在 `invoke / ainvoke / stream / stream_with_tools` 四个入口统一调用 `sampling_params.sanitize_chat_call_kwargs`，gpt-5 推理系强制 `temperature=1`（即使调用方传入 Studio 默认 0.2）；
7. **`astream` 签名按 base.py 新契约修正**：普通 `def` 直接返回异步生成器；`stream_with_tools` 的 usage chunk 提取同样切换到共享助手 `normalize_stream_usage`。  
**关键组件**：类 `LiteLLMProvider`、方法 `_parse_response`、`_apply_sampling_constraints`。  
**业务逻辑**：为多云/多模型场景提供统一适配层，大幅降低接入不同 LLM API 的成本。**模型回退机制当主模型失败时自动切换到备选模型，无需上层应用感知，提升可用性**。  
**依赖关系**：外部库 `litellm`; 内部 `BaseLLMProvider`、`LLMResponse`、`sampling_params`、`agenticx.runtime.usage_metadata`。

### minimax_provider.py
**文件功能**：实现 MiniMax 模型 Provider `MiniMaxProvider`，继承 `LiteLLMProvider`，通过 OpenAI 兼容端点接入 MiniMax API。
**技术实现**：
1. 继承 `LiteLLMProvider`，复用 LiteLLM 的完整调用链路；
2. Pydantic `@model_validator(mode="after")` 自动标准化配置：当模型名不含 `/` 时自动补 `openai/` 前缀（如 `MiniMax-M2.5` -> `openai/MiniMax-M2.5`），确保 LiteLLM 正确识别 provider；`base_url` 默认 `https://api.minimax.chat/v1`；
3. `from_config` 默认模型 `MiniMax-M2.5`。
**关键组件**：类 `MiniMaxProvider`、字段 `group_id`（可选，MiniMax account-scoped routes）。
**依赖关系**：继承 `LiteLLMProvider`；被 `provider_resolver.py` 路由使用。

### mimo_provider.py (新增)
**文件功能**：小米 MiMo 官方 API Provider `MimoProvider`，继承 `LiteLLMProvider`，经 OpenAI 兼容端点接入。  
**技术实现**：`@model_validator(mode="after")` 将空 `base_url` 默认为 `https://api.xiaomimimo.com/v1`；`_normalize_litellm_model_for_mimo()` 剥离 `mimo/`、`xiaomi/`、`openai/` 前缀后统一改写为 `openai/<id>`（空值回落默认模型 `mimo-v2.6-pro`），确保走官方网关；`from_config` 透传 `timeout` / `max_retries` / `drop_params` / `extra_body`（仅 dict）。  
**依赖关系**：被 `provider_resolver.py`（`PROVIDER_MAP["mimo"]`）、`llm_factory.py`（`mimo` 分支）与 `__init__.py` 导出使用；视觉能力由 `vision._mimo_text_only` 判定。

### provider_display.py
**文件功能**：维护与 Desktop 模型服务设置对齐的 Provider/模型用户可见展示名，并生成系统提示中的模型服务目录块。  
**技术实现**：`BUILTIN_PROVIDER_DISPLAY_NAMES` 内置厂商展示名映射（含 `deepseek: DeepSeek`、`mimo: 小米 MiMo`）；`format_model_option_label()` / `get_provider_display_name()` 生成「厂商展示名/模型短名」；`normalize_bare_model_id()` 剥离 LiteLLM/网关路由前缀。  
**本次更新（f3ba65001c29 之后）**：`build_provider_catalog_block()` 不再在目录块尾部追加「当前会话模型（用户可见）」行——当前会话模型改由 `<session-context>` 承载，保持该稳定块内容不随会话切换而变化（`current_provider` / `current_model` 参数仅为兼容保留）。  
**依赖关系**：读取 `~/.agenticx/config.yaml` 的 providers 配置；被 runtime 系统提示构建与 `vision_fallback.py` 复用。

### http_status.py (新增)
**文件功能**：从异常及其 cause/context 链中提取可信 HTTP 状态码与净化后的异常文本，供 Provider 故障分类与重试策略共享，避免把请求 URL 元数据误当成 status。  
**技术实现**：无 SDK / Studio 依赖的纯函数模块。  
**关键组件**：
- `exception_chain(exc)`：有界遍历（最多 64 个节点）`__cause__`、`__context__` 与 SDK 包装的 `original_exception`；
- `exception_text(exc)`：拼接链上各异常的类名与消息，并用正则剥离 `https?://…` URL 片段；
- `http_status_code(exc)`：优先读取链上对象及其 `response.status_code`（100–599，排除 bool）；否则在去 URL 后的消息中用 `_STATUS` 正则匹配 `status code` / `HTTP 429` 等模式；
- 内部 `_status_value`：规范化 int/str 状态值。  
**业务逻辑**：结构化 status 优先于消息文本中的裸数字，降低 SDK 包装链中无关字符串覆盖真实 HTTP 语义的风险。  
**依赖关系**：被 `provider_fault.py` 的 `classify_provider_fault` 导入使用。

### provider_fault.py
**文件功能**：Provider 故障分类与会话级熔断（denylist）判定，供聊天链路的自动回退使用。  
**技术实现**：`classify_provider_fault(exc)` 经 `http_status.exception_text` / `http_status_code` 取净化文本与结构化 status，再映射为 `billing / auth / rate_limit / tool_unavailable / context_window / transient / unknown`；`AGX_PROVIDER_FAULT_ESCALATION` 环境变量控制是否允许根据 LLM 错误改写会话 provider denylist。  
**分类优先级（当前实现）**：结构化 status 优先——`402→billing`、`401→auth`、`429→rate_limit`、5xx→`transient`；`403` 仅在 status 与消息语义（forbidden/invalid key/auth/sigv4 等）同时命中时区分 billing/auth，不再依赖消息中裸 `401/429/402` 子串；欠费关键词与 `payment_required` 仍走文本路径。`transient` 扩展覆盖连接类文案（`connection refused/reset`、`apiconnectionerror`、`remoteprotocolerror`、`service unavailable` 等）及链上 `ConnectionError` / `TimeoutError`。  
**既有能力**：`is_model_param_compat_error(exc)` 仍基于原始 `type+str` 识别厂商拒绝采样/工具参数（LiteLLM `UnsupportedParamsError`、"only temperature=1"、"invalid chat setting/params" 等），可安全换模型重试，与 `sampling_params.py` 前置规避形成兜底。  
**依赖关系**：依赖 `agenticx.llms.http_status`；被 `vision_fallback.py`（`is_provider_session_blocked`）与 runtime 回退链路调用。

### provider_resolver.py（增强）
**文件功能**：将 `~/.agenticx/config.yaml` 中 Provider 配置解析为具体 Provider 实例，并在解析阶段做兼容路由与模型名归一化。  
**技术实现（既有要点）**：
1. `_is_legacy_custom_openai_provider()`：针对旧版 Desktop 创建、缺少 `extra.interface` 字段的 `custom_openai_*` Provider，若同时具备 `base_url` 与 `api_key`，则按 OpenAI 兼容网关处理；
2. `resolve()` 在 `provider_key` 不在 `PROVIDER_MAP` 时回退：`extra.interface == "openai"` 或命中旧版兼容判定时，统一路由到 `LiteLLMProvider`，并将 `effective_key` 设为 `openai`；否则仍抛出 `Unsupported provider`；
3. `_normalized_model()`：`effective_key == "openai"` 且存在 `base_url` 时，若模型名不含 `/`（如 `deepseek-r1`），自动补 `openai/` 前缀，避免 LiteLLM 在网关场景下因裸模型名路由失败。  
**技术实现（f3ba65001c29 之后新增）**：
1. `PROVIDER_MAP` 新增 `"deepseek": DeepSeekProvider`、`"mimo": MimoProvider` 路由（`LlmFactory.create_llm` 同步提供 `deepseek` / `mimo` 类型分支）；
2. `effective_session_llm_names(provider, model, session_id=)`：会话未持久化 provider/model 时（IM 绑定会话常见），依次从微信桌面绑定（`~/.agenticx/wechat_binding.json` 的 `_desktop`）、`active_provider/active_model`、`config_default_llm_names()` 补齐，避免静默落到被禁用的 `default_provider`（如 gpt-5 SKU 会拒绝 runtime 默认 temperature=0.2）；
3. `config_default_llm_names()`：返回 `default_provider` 及其默认模型（`model` 或首个可见 `models[]` 条目，且该渠道未显式 `enabled: false`），回退到 last-used `active_provider/active_model`；
4. `should_fallback_to_default_model(...)`：判断当前失败后是否值得一次性回退到配置的默认模型重试（默认 provider/model 与当前不同且尚未尝试过）。  
**关键价值**：修复“健康检查可用但聊天时报 Unsupported provider / BadRequestError”的兼容问题，保障旧配置与自定义 OpenAI 网关模型在聊天链路中的可用性；新增助手保证 IM 绑定会话与默认模型回退场景拿到正确的 provider/model。

### typesafe_config.py (新增)
**文件功能**：TypeSafe（Jev）决策服务的运行时配置——**不是聊天 Provider**，不进入 `PROVIDER_MAP`。  
**技术实现**：
- `resolve_typesafe_api_key(configured=)`：Key 解析顺序为 `config.yaml` 的 `typesafe.api_key` → 环境变量 `TYPESAFE_API_KEY` → 文件 `~/.config/typesafe/key`；Key 不得作为工具参数传递；
- `load_typesafe_settings()` 读取 `config.yaml` 的 `typesafe:` 节生成冻结 dataclass `TypesafeSettings`：`enabled`（默认 False）、`model`（默认 `jev-latest`）、`base_url`（默认 `https://api.typesafe.ai`）、`timeout_sec`（默认 8.0）、`soft_timeout_sec`（默认 2.0，经 `clamp_soft_timeout_sec` 限制不超过硬超时）、`group_routing`（默认 True）、`kb_auto`（默认 False）、`show_decision_card`（默认 True）、`act_above`（0.8）/ `review_above`（0.5）阈值、`has_key`；属性 `ready_for_group_routing` / `ready_for_kb_auto` 要求 enabled + 对应开关 + 有 Key；
- `typesafe_settings_public_dict()`：设置表单载荷，**包含明文 `api_key`** 供 Desktop 显示/揭示。  
**依赖关系**：`agenticx.cli.config_manager.ConfigManager`；被 `typesafe_client.py`、`agenticx/runtime/group_router.py`、`agenticx/runtime/agent_runtime.py`、`agenticx/studio/typesafe_routes.py` 使用。

### typesafe_client.py (新增)
**文件功能**：TypeSafe System One 的内部异步 HTTP 客户端（非聊天 Provider、非 MCP）。  
**技术实现**：`system_one(state=, questions=, model=, api_key=, timeout_sec=, base_url=, transport=)` 以 Bearer 鉴权 `POST {base_url}/v1/systemone`，返回原始 JSON dict；`httpx.AsyncClient(trust_env=True)`，遵循 `HTTPS_PROXY` / `HTTP_PROXY`；**客户端不重试**，由调用方决定回退。  
**错误语义**：`TypesafeError` 基类；超时抛 `TypesafeTimeout`；网络错误抛 `TypesafeHttpError(0, retryable=True)`；HTTP ≥400 抛 `TypesafeHttpError`（429 / 5xx 可重试，401 不可重试，detail 取响应 `error`/`message` 或正文前 240 字符）；响应非 object 亦抛不可重试错误。  
**依赖关系**：`httpx`、`typesafe_config`；被 runtime 群聊路由 / 知识库自动门控与 Studio `typesafe_routes` 调用。

### vision.py
**文件功能**：集中判断「某 provider/model 组合是否应接受图片（`image_url`）输入」，供 Studio/Desktop 在注入视觉附件前做统一守卫。  
**技术实现**：纯函数模块（无外部依赖），核心 `is_vision_capable(provider_name, model_name) -> bool`。**f3ba65001c29 之后改为 provider 无关判定**：已知纯文本家族按模型 slug 识别，与 provider 无关——`custom_openai_*` 等 OpenAI 兼容网关上跑的 glm-5.x / qwen 文本 SKU 同样会被剥离图片；`provider_name` 仅为 API 兼容与日志保留。内置规则：
- `_minimax_m2_family_no_vision()`：MiniMax M2 chat 系列（`minimax-m2*`、`m2.x` 等，名称不含 `vl`/`vision`）按非视觉处理
- `_zhipu_text_only_family()`：智谱 GLM 文本系（`glm-5`/`glm-4.6`/`glm-4.5`/`glm-4`/`glm-z1`/`glm-zero`，不含 `\dv`/`vision`/`vl` 标记）按非视觉处理；**GLM-5.3 系（`glm-5.3`、`glm-5.3-flash`…）是首个无 v 标记的原生多模态 GLM-5 线，明确保持 vision-capable**。原 `_zhipu_glm5_family_no_vision` 保留为向后兼容别名
- `_bailian_qwen_text_no_vision()`：百炼/DashScope 的 Qwen 文本 SKU（不含 `vl`/`vision`/`omni`）拒绝 OpenAI 风格 image_url 内容块
- `_mimo_text_only()`：`mimo-` 前缀下，含 `-asr` / `-tts` 的语音 SKU 以及 `mimo-v2.5-pro`（含 `mimo-v2.5-pro-*`）按非视觉处理；v2.6 Pro/Flash 与精确 `mimo-v2.5` 为全模态，保持 vision-capable  
`_KNOWN_TEXT_ONLY_RE` 额外覆盖 gpt-3.5、embedding、whisper、DeepSeek chat/coder/reasoner 等通用纯文本 slug。未知模型名保持 vision-permissive，避免误伤未来视觉 SKU。`strip_nonvision_multimodal_messages()` 基于同一判定把 image_url 块扁平化为文本。同目录 `vision_cases.json` 为与 Desktop 对齐的共享用例契约（各 provider/model 的 `vision` 布尔期望）。  
**业务逻辑**：是 `view_image` / 附图链路的前置闸门——对不支持多模态的模型剥离 `image_inputs`，避免上游因 image part 报错；与 Desktop `model-vision.ts` 及 `vision_cases.json` 一一对应。  
**依赖关系**：被 runtime 视觉附件注入、`agent_tools.view_image` 守卫与 `vision_fallback.py` 调用。

### vision_fallback.py (新增)
**文件功能**：为 `analyze_image` 工具解析一个可用的视觉模型——当当前会话模型为纯文本时，选出用于图片理解的回退 provider/model。  
**技术实现**：核心 `resolve_vision_fallback(session)` 按以下优先级选择：
1. **企业附件路由策略优先**：`agenticx.studio.attachment_routing.read_policy()` 启用且配置了 `vision_fallback` 时直接使用（图片不出私有部署，只有描述回云端；企业会话强制走 `enterprise` provider 与全模型 id）；
2. `config.yaml` 的 `vision_fallback: {provider, model}` 显式覆盖（须经 `is_vision_capable` 验证）；
3. 当前会话 provider，再按配置顺序遍历其余 provider，要求已启用、有凭据（api_key 或 base_url 非空）且未被 `provider_fault` 会话熔断，取首个 `is_vision_capable` 的模型。  
返回 `{"available", "provider", "model", "label"}`，label 由 `provider_display.format_model_option_label` 生成。  
**依赖关系**：依赖 `ConfigManager`、`vision.is_vision_capable`、`provider_display`、`provider_fault.is_provider_session_blocked`、`studio.attachment_routing`。

### response.py
**文件功能**：定义 LLM 调用返回值标准数据结构，包括 token 用量、候选结果与元数据。  
**技术实现**：使用 `pydantic` 定义 `TokenUsage`、`LLMChoice`, `LLMResponse` 三个模型；字段含义与 OpenAI API 对齐。  
**关键组件**：`TokenUsage`, `LLMChoice`, `LLMResponse`。  
**本次更新（f3ba65001c29 之后）**：
- `TokenUsage` 新增 `cached_tokens` 与 `reasoning_tokens` 字段（默认 0），由各 Provider 的 `_parse_response` 经 `agenticx.runtime.usage_metadata.extract_cached_reasoning` 填充；
- `LLMResponse` 新增 `reasoning_content` 可选字段：厂商 thinking 模式文本，后续工具轮次需回显（目前由 `LiteLLMProvider._parse_response` 从 message 的 `reasoning_content` / `reasoning` 提取）。  
**业务逻辑**：在框架内部提供统一结果格式，方便后续统计、计费及业务处理。  
**依赖关系**：无外部依赖本目录内其他文件，但被多 Provider 引用。

### sampling_params.py (新增)
**文件功能**：聊天 LLM 调用的采样参数共享助手，集中处理各厂商对 temperature 等参数的差异化约束。  
**技术实现**：
- `model_requires_fixed_temperature_one(model)`：OpenAI gpt-5 推理 SKU（排除 `gpt-5-chat*`）与 Kimi K3 / K2.7 系（`kimi-k3*`、`kimi-k2.7*`，含经 Moonshot 或百炼路由）拒绝非 1 的 temperature；
- `resolve_chat_temperature(model, provider=, default=0.2, fallback_model=)`：MiniMax 返回 `None`（省略该参数）、gpt-5 推理系与 Kimi K3/K2.7 强制 `1.0`、其他返回 `default`；`fallback_model` 用于会话模型名为空但 LLM 实例持有具体模型 id 的场景（如 IM 绑定会话）；
- `sanitize_chat_call_kwargs(kwargs, model, ...)`：按上述规则改写调用 kwargs（删除或强制覆写 `temperature`），被 `LiteLLMProvider._apply_sampling_constraints` 与 `BailianProvider._apply_sampling_constraints` 在调用入口统一使用；
- `provider_raw_enabled_for_fallback(raw)`：仅当配置显式 `enabled: false` 时返回 False，供聊天 LLM 自动回退跳过 config.yaml 中已禁用的条目。  
**依赖关系**：被 `litellm_provider.py`、`bailian_provider.py` 与 `provider_resolver.py` 引用。

### transcript_sanitizer.py (新增，内化自 OpenClaw)
**文件功能**：实现 Provider 感知的 Transcript 卫生管线，在 LLM 调用前对 messages 列表做最小必要清洗。  
**技术实现**：基于 `TranscriptPolicy` 按 provider 名称选择策略，支持正则表达式匹配的拒绝触发词剥离。  
**关键组件**：
- `TranscriptPolicy` 数据类：每个 provider 的清洗策略配置
  - `enforce_turn_alternation`：强制 user/assistant 交替（Anthropic、Google 需要）
  - `merge_consecutive_user_turns`：合并连续 user 消息（Anthropic 需要）
  - `sanitize_tool_schema`：清洗工具 schema（Google 需要）
  - `strip_refusal_triggers`：剥离拒绝触发词（Anthropic 需要）
- `PROVIDER_POLICIES` 字典：内置 `anthropic`、`google`、`openai`、`ollama` 四种策略
- `TranscriptSanitizer` 类：核心卫生管线
  - `REFUSAL_PATTERNS`：编译好的正则列表（`do not answer`、`refuse`、`policy violation`）
  - `sanitize(messages, provider)`：按策略顺序执行清洗操作
  - `_resolve_policy(provider)`：根据 provider 名称或模型名称前缀匹配策略
  - `_enforce_alternation(messages)`：插入占位 assistant 消息确保交替
  - `_merge_consecutive_user(messages)`：合并连续 user 消息
  - `_strip_refusal(messages)`：删除匹配拒绝模式的 user 消息
**业务逻辑**：不同 LLM Provider 对消息格式有不同要求（如 Anthropic 严格要求 user/assistant 交替），此管线在调用前自动适配，避免因格式不合规导致的 API 错误。  
**依赖关系**：被 `agenticx.core.agent_executor.AgentExecutor` 集成使用。

---

## 模块整体评价
LLM 子模块通过抽象基类 + 多 Provider 设计，使 AgenticX 能够灵活接入不同云厂商或本地模型，同时保持一致的调用与结果格式。`pydantic` 数据模型确保类型安全，而流式接口支持实时增量输出，满足聊天及生成场景需求。

**VeADK 内化**：
- **Model Fallback 支持（P1-3）**：在 `LiteLLMProvider` 中新增 `fallbacks: Optional[List[str]]` 字段，支持主模型失败时自动回退到备选模型列表。所有调用方法（`invoke`、`ainvoke`、`stream`、`astream`）都会将 `fallbacks` 参数传递给 `litellm.completion` 调用，实现透明的模型回退机制，提升系统可用性

**OpenClaw 内化**：
- **Auth Profile 轮换（P0-2）**：`auth_profile.py` 新增 `AuthProfileManager`，管理多 API Key 的轮换和冷却退避，支持 JSON 持久化；`base.py` 新增 `invoke_with_profile()` 和 `supports_auth_profile_rotation()` 方法，使 Provider 可接收外部注入的凭据
- **Transcript 卫生管线（P0-3）**：`transcript_sanitizer.py` 新增 `TranscriptSanitizer`，按 provider 策略（Anthropic/Google/OpenAI/Ollama）对 messages 执行 turn 交替强制、连续消息合并、拒绝触发词剥离等清洗操作，确保不同 Provider 的消息格式合规

**IronClaw 内化**：
- **LLM 故障转移（`failover.py`）**：新增 `FailoverProvider(BaseLLMProvider)`，通过 Pydantic `PrivateAttr` 管理内部状态（`_primary`、`_fallback`、`_consecutive_failures`、`_cooldown_until`）。`invoke / ainvoke / stream / astream` 四个接口均先尝试 primary；连续失败次数达到 `failure_threshold`（默认 3）后进入 `cooldown_duration`（默认 60s）冷却，冷却期间直接路由到 fallback；primary 成功时重置失败计数。`stream()` failover 不回滚已 yield 的 partial output（已记录为已知行为）。
- **LLM 响应缓存（`response_cache.py`）**：新增 `ResponseCache`，基于 `OrderedDict` 实现 in-memory TTL+LRU 缓存。`_make_key()` 对 prompt 做 SHA-256 取前 32 hex 位作为 key；`get()` 检查时间戳超过 `_ttl` 则删除并计 miss；`put()` 写入后超过 `max_entries`（默认 100）时弹出最旧条目；`stats()` 返回 `hits`、`misses`、`size`、`hit_rate`；`invalidate()` 清空缓存但不重置统计计数。两个类均通过 `agenticx/llms/__init__.py` 导出。