# SP-01: 实时桌面操控核心协议（统一时钟、代际栅栏、动作后校验、变化门控推帧与行级命令流）

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Grok 4.7
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@e685d02ab`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 `agenticx/tools/live_cua/` 下落地实时桌面操控的核心协议底座，提供统一 6 段时钟、画面代际栅栏、动作后回看校验、不可逆动作安全与抢占门禁、变化门控推帧、行级命令流防重放解析、本地无模型旁路以及滚动上下文预算与磁盘按时段召回。

## 2. 根因与证据

对应主规划 `G-01` 与 `G-02`（`research/near-live-prv/brief.md`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 现有桌面工具仅为回合制截屏、点击与键入，无时钟与代际防护 | `agenticx/cli/agent_tools.py` (`COMPUTER_USE_TOOLS`) | 3366-3450 |
| 通用视觉兜底器仅循环 `take_screenshot -> analyze -> _execute_action`，无动作后回看校验 | `agenticx/tools/resolvers/computer_use_resolver.py` (`ComputerUseResolver.resolve`) | 67-105 |
| 已有 `near_browser` 独立子包范式可参照分层组织 | `agenticx/tools/near_browser/url_guard.py` | 1-30 |

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/tools/live_cua/__init__.py`
- 新增 `agenticx/tools/live_cua/protocol.py`（`ClockAnchor`、`ActionTiming`、`GenerationFence`、`ActionRiskGate`、`RiskDecision`、`RiskEvaluation`）
- 新增 `agenticx/tools/live_cua/verifier.py`（`VerifyStatus`、`PostActionVerifyResult`、`PostActionVerifier`）
- 新增 `agenticx/tools/live_cua/frame_gate.py`（`ChangeGate`、`ChangeGateDecision`、`BufferedFrame`）
- 新增 `agenticx/tools/live_cua/stream_parser.py`（`ParsedAction`、`LineActionStreamParser`、`StreamGuard`、`try_local_bypass`）
- 新增 `agenticx/tools/live_cua/context_budget.py`（`ContextEvent`、`RollingContextBudget`）
- 新增单元测试 `tests/test_live_cua_protocol.py` 与 `tests/test_live_cua_stream.py`

### Out of scope

- 不修改 `agenticx/cli/agent_tools.py`、`agenticx/studio/server.py`、`agenticx/tools/resolvers/computer_use_resolver.py`（接线留至 Wave 2）。
- 不实现操作系统原生键鼠注入驱动或 H.264/WebRTC 视频编码（主规划第 3.2 节非目标）。
- 不新增任何第三方 Python 依赖，全部使用 Python 标准库（`dataclasses`, `json`, `pathlib`, `collections`, `re`, `os`, `time`, `typing`）。

## 4. 契约引用

完整实现主规划 `C-01` 与 `C-02`：

- `C-01`：
  - `ClockAnchor(frame_id: str, captured_at_ms: int, generation_id: int)`
  - `ActionTiming(capture_ms: int, encode_ms: int, first_token_ms: int, gate_ms: int, inject_ms: int, verify_ms: int)` + `total_ms` 属性
  - `GenerationFence`: `current() -> int`, `advance() -> int`, `validate(expected_generation: int) -> tuple[bool, str]`（不匹配返回 `(False, "stale_generation")`）
  - `VerifyStatus = Literal["confirmed", "mismatch", "retry_suggested", "no_change"]`
  - `PostActionVerifyResult(status, reason, confidence, suggested_recovery, latency_ms, generation_id)`
  - `ActionRiskGate`: `RiskDecision = Literal["allow", "confirm", "deny"]`；密码框/危险 shell/ANSI/系统弹窗返回 `deny`；不可逆关键词（`delete`/`remove`/`删除`/`pay`/`支付`/`send`/`发送`/`submit`/`提交`/`publish`/`发布`）返回 `confirm`；抢占态一律返回 `decision="deny", code="human_preempted"`；环境变量 `AGX_LIVE_CUA_VERIFY=0` 关闭后置校验时 `PostActionVerifier` 返回 `status="confirmed", reason="verify_disabled"`。
- `C-02`：
  - `ChangeGate(mad_threshold=1.5, heartbeat_ms=2000, ring_capacity=8)`：`evaluate(...) -> ChangeGateDecision(accepted, reason, mad, generation_id)`，`reason` 取值 `"first_frame" | "changed" | "heartbeat" | "dropped_static"`。
  - `LineActionStreamParser`：合法 `verb` 为 `{"click", "type", "press", "scroll", "drag", "highlight", "narrate", "wait", "done"}`；支持跨 chunk 缓冲；`StreamGuard` 拦截重复或乱序 `seq` 并设置 `guard_error = "duplicate_or_out_of_order_chunk"`。
  - `try_local_bypass(utterance: str, app_kind: str = "generic") -> Optional[ParsedAction]`：支持高频低智指令旁路，命中多步连接词（`and`, `then`, `into`, `然后`, `并且`, `再`）返回 `None`。
  - `RollingContextBudget(max_image_frames=16, storage_path=...)`：过滤 `silent_tick`（计数 `filtered_silent_ticks`），超 `max_image_frames` 淘汰最旧 `image_ref` 保留文本，落盘 JSONL 并支持 `recall_history(start_ms, end_ms, kinds=None)`。

### 关键决策与不变量

- Python 编码规范铁律：所有文件顶部带 `Author: Damon Li` 模块 docstring，所有注释与 docstring 全英文，严禁相对导入，严禁代码内 emoji。
- 不变量 1：任何非负时延字段传入负数须抛出 `ValueError`；`GenerationFence.generation_id` 严格单调递增。
- 不变量 2：`PostActionVerifier` 对同一 `(action, target_key)` 连续失败达到 `max_same_failure`（默认 2）时必须给出非空 `suggested_recovery = "use_shortcut_or_reindex"`，杜绝死循环重试。
- 不变量 3：`RollingContextBudget` 活跃窗口内非空 `image_ref` 数量在任意 `append` 后永不超过 `max_image_frames`，但磁盘 JSONL 始终保留完整原始记录供时间段召回。

## 5. 改动清单

### T-1 新增 `agenticx/tools/live_cua/protocol.py`

- 位置：新建文件，定义 `ClockAnchor`、`ActionTiming`、`GenerationFence`、`RiskDecision`、`RiskEvaluation`、`ActionRiskGate`。
- 改之前：无此文件。
- 改之后：实现完整 dataclass、输入校验、单调代际栅栏、四层规则门禁（抢占态 → 硬拒绝黑名单/密码框/危险 shell/ANSI → 不可逆动作确认 → 放行）。

### T-2 新增 `agenticx/tools/live_cua/verifier.py`

- 位置：新建文件，定义 `VerifyStatus`、`PostActionVerifyResult`、`PostActionVerifier`。
- 改之前：无此文件。
- 改之后：支持通过灰度/字节差异或可注入自定义核验函数判断动作是否生效；维护 `(action, target_key)` 连续失败计数，达到 `max_same_failure` 时强制输出 `suggested_recovery = "use_shortcut_or_reindex"`；支持 `AGX_LIVE_CUA_VERIFY=0` 快速旁路开关。

### T-3 新增 `agenticx/tools/live_cua/frame_gate.py`

- 位置：新建文件，定义 `BufferedFrame`、`ChangeGateDecision`、`ChangeGate`。
- 改之前：无此文件。
- 改之后：计算相邻灰度缩略图序列的平均绝对差（MAD），首帧、MAD 超过 `mad_threshold` 或距上次接受超过 `heartbeat_ms` 时接收并推进 `GenerationFence`，同时维护固定容量 `deque(maxlen=ring_capacity)`。

### T-4 新增 `agenticx/tools/live_cua/stream_parser.py`

- 位置：新建文件，定义 `VALID_ACTION_VERBS`、`ParsedAction`、`StreamGuard`、`LineActionStreamParser`、`try_local_bypass`。
- 改之前：无此文件。
- 改之后：流式缓冲按 `\n` 逐行解析 `<verb> <json_args>` 或 `<verb>`，校验合法动词；`StreamGuard` 检测重复 `seq`、乱序 `seq` 及短窗口重复 chunk 并锁死后续输出；`try_local_bypass` 识别中英文高频单步指令并在含多步连接词时返回 `None`。

### T-5 新增 `agenticx/tools/live_cua/context_budget.py`、`agenticx/tools/live_cua/__init__.py` 与全量单元测试

- 位置：新建 `context_budget.py` 定义 `ContextEvent`、`RollingContextBudget`；新建 `__init__.py` 统一导出公共符号；各任务按 TDD 先写对应失败测试于 `tests/test_live_cua_protocol.py`（覆盖 `T-1`、`T-2`）与 `tests/test_live_cua_stream.py`（覆盖 `T-3`、`T-4`、`T-5`）。
- 改之前：无此文件。
- 改之后：`append()` 落盘 JSONL、过滤 `silent_tick`、按 `max_image_frames` 剥离最旧活跃条目的 `image_ref`；`recall_history(start_ms, end_ms, kinds=None)` 顺序读取磁盘 JSONL 按闭区间与类型返回完整历史；对应单元测试全量通过。

## 6. FR / NFR / AC

- **FR-1**：WHEN 记录操作各阶段耗时并校验画面代际，THEN `ActionTiming.total_ms` 等于六段之和且负数抛 `ValueError`，`GenerationFence.validate()` 对过期代际返回 `(False, "stale_generation")`。
  - AC-1.1 [normal, error]：验证 `ActionTiming` 汇总与负数校验，以及 `GenerationFence` 推进后旧代际被拦截。
- **FR-2**：WHEN 动作触发安全门禁或用户抢占，THEN 密码框/危险命令/ANSI 转义一律 `deny`，不可逆关键词返回 `confirm`，人工抢占态下全部自动动作返回 `deny` + `human_preempted`。
  - AC-2.1 [normal, security, preempt]：验证 `ActionRiskGate` 四类决策与 `trigger_preempt` / `clear_preempt` 恢复。
- **FR-3**：WHEN 执行动作后调用 `PostActionVerifier` 回看前后画面，THEN 能准确区分 `confirmed` 与 `no_change`/`mismatch`，连续同一目标失败达上限时给出替代恢复建议，且 `AGX_LIVE_CUA_VERIFY=0` 时可旁路。
  - AC-3.1 [normal, retry_limit, env_switch]：验证画面变化确认、无变化重排建议及环境变量关闭开关。
- **FR-4**：WHEN 连续画面帧进入 `ChangeGate`，THEN 仅首帧、MAD 超阈值或心跳到期帧被接受并推进代际，静态帧被丢弃且环形缓冲不超过 `ring_capacity`。
  - AC-4.1 [normal, heartbeat, ring_cap]：验证 `first_frame`、`dropped_static`、`changed`、`heartbeat` 与容量上限。
- **FR-5**：WHEN 流式模型按任意分片输出行级动作命令或用户输入高频单步指令，THEN 完整行即刻产出，重复/乱序分片触发 `StreamGuard` 阻断，高频短语命中本地旁路而多步复合句回落规划模型。
  - AC-5.1 [normal, guard_trip, bypass]：验证跨 chunk 解析、`StreamGuard` 拦截重放与 `try_local_bypass` 正反例。
- **FR-6**：WHEN 长会话事件持续写入 `RollingContextBudget`，THEN `silent_tick` 被过滤，活跃窗口带图条目数不超过 `max_image_frames`，且 `recall_history()` 能从磁盘精准召回被淘汰的早期完整事件。
  - AC-6.1 [normal, eviction, recall]：验证静音过滤计数、图像淘汰不丢文本以及磁盘时间段召回。
- **NFR-1**：全部模块零第三方新增依赖，仅用 Python 标准库，单测总耗时低于 5 秒。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | normal | Q-1,Q-2 | T-1 | `tests/test_live_cua_protocol.py::test_timing_and_generation_fence` | 断言六段总和正确、`advance()` 后旧代际返回 `(False, "stale_generation")` |
| AC-1.1 | error | Q-1 | T-1 | `tests/test_live_cua_protocol.py::test_timing_rejects_negative` | 构造负毫秒值断言抛出 `ValueError` |
| AC-2.1 | normal | Q-3 | T-1 | `tests/test_live_cua_protocol.py::test_risk_gate_allow_and_confirm` | 普通点击返回 `allow`，含 `delete`/`支付`/`提交` 返回 `confirm` |
| AC-2.1 | security | Q-3 | T-1 | `tests/test_live_cua_protocol.py::test_risk_gate_denies_password_and_dangerous_input` | `is_password=True` 与 `rm -rf` / ANSI 转义均返回 `deny` |
| AC-2.1 | preempt | Q-3 | T-1 | `tests/test_live_cua_protocol.py::test_risk_gate_human_preempt_override` | `trigger_preempt("double_esc")` 后普通点击返回 `deny` + `human_preempted`，`clear_preempt()` 后恢复 |
| AC-3.1 | normal | Q-1 | T-2 | `tests/test_live_cua_protocol.py::test_post_action_verifier_confirmed_and_no_change` | 画面有显著变化返回 `confirmed`，无变化返回 `no_change` |
| AC-3.1 | retry_limit | Q-1 | T-2 | `tests/test_live_cua_protocol.py::test_post_action_verifier_suggests_recovery_after_repeat_failure` | 同目标连续 2 次失败后断言 `suggested_recovery == "use_shortcut_or_reindex"` |
| AC-3.1 | env_switch | Q-1 | T-2 | `tests/test_live_cua_protocol.py::test_post_action_verifier_env_disable` | 设置 `AGX_LIVE_CUA_VERIFY=0` 后断言返回 `confirmed` + `verify_disabled` |
| AC-4.1 | normal | Q-1 | T-3 | `tests/test_live_cua_stream.py::test_change_gate_first_static_and_changed` | 首帧 `first_frame`、相同帧 `dropped_static`、差异帧 `changed` 且代际递增 |
| AC-4.1 | heartbeat | Q-1 | T-3 | `tests/test_live_cua_stream.py::test_change_gate_heartbeat_accepts_stale_static` | 2000ms 后静态帧返回 `accepted=True, reason="heartbeat"` |
| AC-4.1 | ring_cap | Q-1 | T-3 | `tests/test_live_cua_stream.py::test_change_gate_ring_capacity` | 连续推入 12 帧变化画面后断言缓冲长度恒为 8 且保留最新帧 |
| AC-5.1 | normal | Q-1 | T-4 | `tests/test_live_cua_stream.py::test_line_stream_parser_chunked_actions` | 拆成 3 个分片输入 2 条动作，断言完整行即刻产出且 `flush()` 清空 |
| AC-5.1 | guard_trip | Q-1 | T-4 | `tests/test_live_cua_stream.py::test_stream_guard_blocks_duplicate_and_out_of_order` | 重复或乱序 `seq` 触发 `tripped=True` 与 `guard_error="duplicate_or_out_of_order_chunk"` 且阻断后续行 |
| AC-5.1 | bypass | Q-1 | T-4 | `tests/test_live_cua_stream.py::test_local_bypass_positive_and_compound_rejection` | `向下滚动`、`refresh` 命中 `bypass=True`；`scroll down and click submit` 与 `向下滚动然后点击提交` 返回 `None` |
| AC-6.1 | normal | Q-1 | T-5 | `tests/test_live_cua_stream.py::test_rolling_context_filters_silent_ticks` | 追加 5 条 `silent_tick` 断言不进入活跃列表且 `filtered_silent_ticks == 5` |
| AC-6.1 | eviction | Q-1 | T-5 | `tests/test_live_cua_stream.py::test_rolling_context_evicts_oldest_images` | 追加 20 帧带图事件断言活跃窗口仅保留 16 张图，最早 4 条文本仍在且 `image_ref is None` |
| AC-6.1 | recall | Q-1 | T-5 | `tests/test_live_cua_stream.py::test_rolling_context_recalls_from_disk_by_time_range` | 按时间闭区间召回早期事件，断言被淘汰的原始 `image_ref` 完整恢复 |

## 7. 测试命令

```bash
/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_live_cua_protocol.py tests/test_live_cua_stream.py -v
```

### 7.1 完成判定

- 判定命令：`/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_live_cua_protocol.py tests/test_live_cua_stream.py -q`

## 8. 回滚方式

删除新增的 `agenticx/tools/live_cua/` 与 `tests/test_live_cua_*.py`（或回退对应提交）；运行时可通过 `AGX_LIVE_CUA_VERIFY=0` 关闭动作后校验。

## 9. 越界边界（no-scope-creep）

```text
agenticx/tools/live_cua/*.py
tests/test_live_cua_*.py
```

- 不得碰的文件或函数：`agenticx/studio/server.py`、`agenticx/cli/agent_tools.py`、`agenticx/tools/resolvers/computer_use_resolver.py`、`desktop/**`、`enterprise/**`。
- 清单以外的改动一律先问用户。
