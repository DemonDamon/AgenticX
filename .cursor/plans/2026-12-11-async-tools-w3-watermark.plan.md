# W3 上下文水位自适应（占位三档降级：结构化占位、轻量卡片、一行状态）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-10-async-tools

**起草时核对过的仓库状态：** feat/async-tools-w1 @ d4dc51e91（W1+W2 全部提交在分支上），2026-12-11。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

长周期 pending 任务不再持续占用上下文 token：每轮回填扫描时按上下文水位把未终态占位行从完整形态降级为轻量卡片、再降级为一行状态；终态回填仍能按 call_id 在降级形态上匹配改写。

## 2. 根因与证据

对应主规划差距：G-03（上下文丢失补偿的预防侧：占位越小，被裁剪/摘要吞掉的概率与成本越低）。W1/W2 的占位、回填扫描是输入，不重写其判定逻辑。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 模型上下文窗口上限有现成解析（按 session 声明与默认值），水位分母不用新造 | `agenticx/runtime/model_context_window.py` 的 `declared_window_for_session`、`resolve_effective_context_window`（被 `compactor.py` 引用） | 19-20 import 处 |
| token 估算有现成模块 | `agenticx/core/token_counter.py`（全仓 `estimate_tokens`/`count_tokens` 命中文件之一，实施时核对其确切函数名后调用） | 全文件 |
| 回填扫描每轮都跑（`_collect_async_results` 在工具循环头），是降级改写的天然挂点，无需新增扫描点 | `agenticx/runtime/agent_runtime.py` 的 `_collect_async_results` 与 `_refill_async_result`、`_is_async_placeholder` | 3763 区 |
| 占位当前只有两种文本形态（直通/模拟），均为单行短文本——降级的对象是 messages 里这批占位行的信息量，而非长度本身；卡片/一行的价值在于水位高时统一缩减形态并标记「已降级」 | `agenticx/cli/agent_tools.py` 的 `_maybe_start_async_dispatch` 占位生成段 | 13411 区 |

## 3. In scope / Out of scope

### In scope

- `agenticx/runtime/async_tasks.py`：水位配置解析 `_resolve_watermark_config()`（enabled 默认 true、warn 0.7、downgrade 0.85，异常回落默认并记 warning，仿 `_coerce_timeout_seconds` 惯例防御布尔/字符串）。
- `agenticx/runtime/agent_runtime.py`：`_collect_async_results` 内计算水位并对未终态占位行执行降级改写；占位识别扩展到降级形态（卡片/一行），回填匹配兼容全部四种形态。
- 新增测试 `tests/test_async_tools_w3.py` 中水位相关用例（与 S-04 用例同文件按类分节）。

### Out of scope

- 不改压缩本身（ContextCompactor 的既有阈值与行为不动）；本波只决定占位形态，不决定何时压缩。
- 不做终态历史结果的降级（结果行由回填写入后按既有卫生/压缩机制处理）。
- 不改占位生成形态（分发层直通/模拟二形态保持 W2 冻结值）；降级只发生在回填扫描侧。
- 不动真值层记录结构（降级是视图层行为，不写回真值层）。

## 4. 契约引用

实现主规划：C-06（水位三档投影）。字段、阈值名、配置名原样照抄主规划第 5 节 C-06。

W3 冻结细节（主规划未写、本子规划补全并受主规划约束）：

- 水位口径冻结：`ratio = estimate_tokens(messages) / window`，其中 messages 为当轮组装前的上下文列表（与 `_collect_async_results` 拿到的同一份），window 为 `resolve_effective_context_window(session 相关参数)` 的返回值（实施时按该函数签名传参，核对锚点见第 2 节）。
- 三档形态冻结：
  - 档一（ratio < warn，原样）：两种原始占位形态不变。
  - 档二（warn ≤ ratio < downgrade，轻量卡片）：`[async-tool-card id=<call_id> tool=<name> status=running]`
  - 档三（ratio ≥ downgrade，一行状态）：`[async-tool-pending id=<call_id> status=running]`
- 降级只进不退：同一占位行只允许档一→档二→档三单向改写；水位回落后不回升形态（终态回填改写为结果即终点）。降级识别在 `_is_async_placeholder` 现有两前缀上追加这两前缀，改写幂等（已是目标档形态的行跳过）。
- `watermark.enabled=false` 时跳过整段降级（扫描其余行为不变）。

## 5. 改动清单

### 5.1 `agenticx/runtime/async_tasks.py`：水位配置解析

- 位置：配置区（`_resolve_async_tools_enabled` 附近）新增 `_resolve_watermark_config() -> tuple[bool, float, float]`。
- 改之前：无水位配置解析。
- 改之后：读 `async_tools.watermark.enabled`（bool，默认 true）、`async_tools.watermark.warn_threshold`（默认 0.7）、`async_tools.watermark.downgrade_threshold`（默认 0.85）；数值经强转校验：不在 (0, 1) 或 downgrade ≤ warn 时整组回落默认并记 warning。

### 5.2 `agenticx/runtime/agent_runtime.py`：扫描内水位计算与降级改写

- 位置：`_collect_async_results`（3763 区）与 `_is_async_placeholder`（3789 区附近）。
- 改之前：扫描只处理终态未消费记录；占位识别只有两前缀。
- 改之后：
  - `_collect_async_results` 在处理完终态回填后追加降级段：计算 ratio（token_counter 估算 + 窗口解析，任一失败则跳过降级、记 debug 日志，不中断轮次）；ratio ≥ warn 时遍历 messages + agent_messages + chat_history，把命中存量占位形态（按当前档位应降级者）逐行改写为对应档形态；chat_history 行同步改写 content（tool_status 保持 running 不变）。
  - `_is_async_placeholder` 前缀集合扩为四种（原两形态 + 卡片 + 一行），保证降级后的占位仍被终态回填匹配与改写。
  - 降级段与终态回填同受开关与异常降级约束：整段失败只降级为本轮不降级。

### 5.3 不改动确认

- `agenticx/cli/agent_tools.py`、`agenticx/runtime/async_tasks.py` 的记录结构与状态机：零改动（仅加配置解析函数）。
- `agenticx/runtime/compactor.py`、`agenticx/runtime/model_context_window.py`、`agenticx/core/token_counter.py`：只读调用，零改动。

## 6. FR / NFR / AC

- **FR-1**：WHEN 水位达到 warn 阈值，THEN 未终态占位行改写为轻量卡片形态（call_id、工具名、状态齐全）。
  - AC-1.1：`tests/test_async_tools_w3.py::test_watermark_downgrades_to_card`，构造一次会话使 ratio 落 warn 档（以 monkeypatch 的估算/窗口替身控制比值），跑一轮扫描断言占位行为卡片形态。
- **FR-2**：WHEN 水位达到 downgrade 阈值，THEN 占位行只保留 call_id 与状态一行；水位回落后形态不回升。
  - AC-2.1：`tests/test_async_tools_w3.py::test_watermark_downgrades_to_one_line`（downgrade 档断言一行形态）与 `::test_downgrade_is_one_way`（先高后低两轮扫描，断言仍为一行形态）。
- **FR-3**：WHEN 占位已被降级而后任务终结，THEN 回填仍按 call_id 匹配并改写为结果（四种占位形态全兼容）。
  - AC-3.1：`tests/test_async_tools_w3.py::test_refill_matches_downgraded_placeholder`，降级到一行形态后置任务 succeeded，下一轮扫描断言该行 content 为结果文本。
- **FR-4**：WHEN `watermark.enabled=false`，THEN 任何水位下占位形态不变。
  - AC-4.1：`tests/test_async_tools_w3.py::test_watermark_disabled_keeps_shape`。
- **NFR-1（零回归）**：W1+W2+既有基线不变；冷启动冒烟三路由 200。
  - AC-N1.1：同 S-04 的 NFR 记录口径。

## 7. 测试命令

```bash
python3.12 -m pytest -o addopts='' tests/test_async_tools_w3.py tests/test_async_tools_w2.py tests/test_async_tools_w1.py -q
python3.12 -m pytest -o addopts='' tests/test_agent_runtime.py -q
```

期望：前者全绿；后者 43 passed / 2 failed 与基线一致。冒烟：`agx serve` 冷启动三路由带 token 请求期望均 200。

## 8. 回滚方式

- 配置开关 `async_tools.watermark.enabled=false`：降级整段跳过，占位保持 W2 形态；`async_tools.enabled=false` 时整条 async 链路回同步路径（既有开关）。
- 代码回退：本子规划单个功能点提交，可按提交号回退；降级只是视图改写，回退后占位行保持当时的已降级文本（终态回填仍能靠 call_id 匹配恢复分支兜底）。

## 9. 越界边界（no-scope-creep）

- 不得改 ContextCompactor 的阈值行为与 compress 触发逻辑。
- 不得把降级写回真值层（视图层行为，记录结构冻结）。
- 不得改分发层占位生成（W2 两形态冻结）。
- 不得改 S-04 的治理逻辑（sweep/cancel/retry/GC）；两份子规划同波时，降级识别的前缀集合以 S-04 合入后的代码为准重新核对锚点。
- 清单以外的改动一律先问用户。
