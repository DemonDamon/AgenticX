# W5 超时晋升：同步先跑、超耐心窗自动转后台（修订 C-01 标记门）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1（主规划与实施同模型，用户 2026-12-12 拍板方向后直接实施）

## 1. Goal

取消「工具是否长任务」的事前分类依赖：所有工具调用先同步执行，超过用户耐心窗仍未完成时自动晋升为后台异步任务并返回运行中占位，结果完成按既有回填链路送回。工具标记从拦截门降级为先验（标记工具宽限窗为 0）。

## 2. 根因与证据

- 静态标记模型（主规划 C-01）的原罪：长短是单次调用的属性（参数＋环境决定），不是工具属性。用户本机 `~/.agenticx/sessions/*/tool_call_observations.json` 共 3969 次同步调用统计（2026-12-12）：整体 p50=0.15s、p90=3.11s、p95=13.74s；`bash_exec` p50=0.30s 但 p95=120.01s（同名工具横跨 0.01s–300s）；`mcp_call` p95≈11.9s；`file_read` 最大 0.6s。按工具名赌时长必然两头错：快命令误走占位多一轮往返，慢实例漏标全程阻塞。
- 判定不可能前置，只能后置：不需要预判谁长，只需要定「单次调用最多阻塞对话多久」。晋升机制中约 95% 调用在宽限窗内同步完成（零额外成本），长尾自动转后台；W3 水位降级在晋升模型下继续生效（占位行集合有界）。
- 既有基础设施可整段复用：真值层（`async_tasks.py` store）、回填扫描（`agent_runtime._collect_async_results`）、水位降级、生命周期治理（sweep/GC/cancel）全部不动；`_run_async_task`（`agenticx/cli/agent_tools.py:13360`）的重试/消毒/终态提交/事件发射是唯一收尾逻辑，晋升通过给它传已启动的 task 复用。

## 3. In scope / Out of scope

### In scope

- `agenticx/runtime/async_tasks.py`：新增 `_resolve_async_patience_seconds() -> Optional[float]`，读 `async_tools.patience`（enum 字符串，缺省/非法回落 `"15s"`=15.0；`"immediate"`=0.0、`"10s"`=10.0、`"30s"`=30.0、`"never"`=None 表示从不晋升走纯同步）。
- `agenticx/cli/agent_tools.py`：
  - `_run_async_task` 新增 `existing_task` 参数：首轮尝试直接 await 已启动的执行 task，后续重试轮保持原样调 `_dispatch_tool_async_unredacted`。
  - 抽出 `_start_async_background(...)`（建记录（含 call_id 对齐与碰撞回退）＋ emit started ＋建后台 task＋注册句柄），`_maybe_start_async_dispatch` 与晋升路径共用。
  - 新增 `_dispatch_tool_with_promotion(...)`：重复调用复用检查 → 以包装后的 event_callback 启动同步执行 task → 宽限窗等待（确认/澄清门 pending 期间不计入窗）→ 窗内完成返回原始结果（由 `dispatch_tool_async` 走既有同步后处理）；超时创建记录并把已运行 task 交给 `_run_async_task` 收尾，返回占位文本；等待被取消时先完成晋升再上抛 CancelledError，保证结果不丢。
  - `dispatch_tool_async` 接线：标记立即路径保持不变（先验 grace=0）；未标记且开关开、patience 非 never 时走晋升路径；其余纯同步。
- Desktop：Electron `load/save-runtime-config` 增 `async_patience` 读写（归一化 enum，缺省 `"15s"`）；设置页「内置工具 → 运行时参数」异步卡片下加耐心档位选择器（立即后台/等10秒/等15秒/等30秒/从不打断），开关关时禁用；zh/en 文案。
- 测试：新增 `tests/test_async_tools_w5_promotion.py`；W1 配置解析补 patience 用例。

### Out of scope

- 不改真值层记录结构、状态机、回填扫描、水位阈值与治理逻辑。
- 【实施期发现并修复】晋升使「任务在轮次结束后完成」成为常态：完成事件经 async sink 调 `ensure_event_hub` 为已 done 的 hub 另建新 hub，该 hub 无 producer 永不 publish_done，`wait_for_interrupted_runtime` 遂对每轮后续聊天超时回 409（会话永久楔死，GUI 复现会话 5369beba）。修复：`SessionEventHub.has_producer` 标记（聊天生产者入口置位、publish_done 置位），等待逻辑对无 producer 的 hub 直接放行；`tests/test_session_hub_wait.py` 新增回归用例。
- 不做按工具历史分位数动态调窗（本地统计已有观测数据，二期再评估；本波宽限窗为全局常量＋用户档位）。
- 不给任何生产工具新增标记（标记仍只是先验通道，本波不扩大标记面）。
- 不改无人值守语义：晋升对全部会话统一生效（v1 不按 unattended 分流）。

## 4. 契约修订（对主规划 C-01 的修正）

- C-01 原文「只有 long_running=true 且全局开关启用时才走异步路径」修订为：全局开关启用且 patience 非 never 时，所有工具调用在超过耐心窗后晋升异步；`long_running=true` 表示该工具先验宽限窗为 0（立即异步），不再是准入门。patience=never 时标记亦不生效（用户耐心优先于先验）。
- 新配置键冻结：`async_tools.patience` ∈ {"immediate","10s","15s","30s","never"}，缺省 "15s"。
- 语义冻结：宽限窗只计执行时间，确认门/澄清门处于 pending 等待用户期间暂停计时（以门对象 `_pending` 非空为信号，无该属性的门按常态计时）。

## 5. FR / AC

- FR-1：WHEN 未标记工具在耐心窗内完成，THEN 同步返回结果且真值层无记录（快路径零开销、行为逐字不变）。
  - AC-1：`test_fast_tool_stays_sync`（宽限 0.3s、假工具睡 0.05s，断言结果为工具输出且 store 无记录）。
- FR-2：WHEN 未标记工具超过耐心窗，THEN 晋升后台：分发在约宽限时长返回占位、记录 running、完成后 succeeded 且快照为消毒后结果。
  - AC-2：`test_slow_tool_promotes_after_grace`（宽限 0.2s、假工具睡 0.6s，断言占位在 <0.5s 返回、轮询 store 至 succeeded）。
- FR-3：WHEN patience=never，THEN 标记与未标记工具均同步到底、无占位无记录。
  - AC-3：`test_never_patience_disables_promotion_and_marker`。
- FR-4：WHEN patience=immediate，未标记工具立即占位（不等宽限）。
  - AC-4：`test_immediate_patience_promotes_unmarked_tool`。
- FR-5：WHEN 晋升中同一 (tool,args) 再次分发，THEN 复用同一 call_id 占位、执行次数为 1。
  - AC-5：`test_duplicate_dispatch_reuses_promoted_task`。
- FR-6：WHEN 窗内工具抛异常，THEN 行为与纯同步路径一致（异常上抛）；WHEN 等待期间调用被取消，THEN 先晋升保全执行、CancelledError 上抛、记录最终 succeeded。
  - AC-6：`test_exception_within_grace_propagates_like_sync`、`test_cancel_during_grace_promotes_and_preserves_result`。
- FR-7：WHEN 确认门 pending 期间宽限不计时（门等待 0.4s、执行瞬时完成、宽限 0.2s），THEN 结果同步返回、无记录。
  - AC-7：`test_confirm_wait_excluded_from_grace`（假门 `_pending` 以真实 pending 字典形态实现）。
- NFR-1：W1–W4＋eval 既有套件全绿（标记工具路径语义不变）；迁移期开关 `async_tools.enabled=false` 或 patience=never 任一即全量回同步。

## 6. 测试命令

```bash
/Users/damon/.agenticx/.venv/bin/python -m pytest -o addopts='' tests/test_async_tools_w1.py tests/test_async_tools_w2.py tests/test_async_tools_w3.py tests/test_async_tools_eval.py tests/test_async_tools_w5_promotion.py -q
cd desktop && npx tsc --noEmit   # 只看改动行无新增错误（全仓存量错误既有口径）
```

GUI 验收：设置页耐心档位切换落盘核验；真实会话发 `sleep 20 && echo PROMOTE-OK`（宽限 15s）观察占位→对话继续→结果回填，磁盘核对真值层记录与消息视图。

## 7. 回滚方式

- 配置：`async_tools.patience: "never"` 或 `async_tools.enabled: false` 即全量回同步路径，无需回滚代码。
- 代码：本波在 `b83f77f08` 之上单提交，可按提交号回退；`_run_async_task` 的 `existing_task` 为可选参数，回退不影响在途记录（终态记录由扫描照常消费）。

## 8. 越界边界（no-scope-creep）

- 不得改占位文本形态、回填匹配、水位档位、治理 sweep/GC 语义。
- 不得把耐心窗计时计入确认等待时间（FR-7 冻结语义），也不得以工具名硬编码白名单绕开统一晋升（标记只许经既有 `_async` 先验通道表达）。
- 不得在同步快路径引入占位、额外往返或记录写入（FR-1 可测断言兜底）。
- 清单以外的改动先问用户。
