# W6 自适应调窗：工具时长学习扩展 + 按工具自定义耐心窗口

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1（主规划与实施同模型，用户拍板后直接实施）
Parent-Plan: 2026-12-10-async-tools（W5 晋升机制见 2026-12-12-async-tools-w5-promotion）

## 1. Goal

宽限窗从「全局常量＋全局档位」进化为两层可解释的自适应：(a) 系统按工具实测时长对「擦线完成」的工具短暂延长宽限，避免晋升抖动；(b) 用户可按工具自定义耐心窗口（覆盖全局档位与标记先验）。任何一层都可关：关开关或 patience=never 即回 W5 纯同步行为。

## 2. 根因与证据

- W5 落地后两个残留问题：① 工具典型时长略超耐心窗时每次调用必晋升、紧接着回填，多一次模型往返纯属抖动；② 用户对不同工具的耐心不同（构建类可等、查询类不等），全局单档位表达不了，但用户也不该被要求给每个工具填定义——只有主动想定的工具才需要覆盖项。
- 数据基础现成：全机 3969 次同步调用分布（p50=0.15s/p90=3.11s/p95=13.74s，`bash_exec` p90≈15.2s）说明学习信号应以分位数（p90）而非均值表征长尾；样本量门槛（≥20）保证冷启动期不乱延长。
- 计时口径：同步窗内完成的调用记录执行耗时（确认/澄清门等待剔除，与 W5 宽限计时同口径）；晋升后完成的调用由 finisher 记录总执行耗时（含门等待，v1 接受此近似并在此声明）。

## 3. In scope / Out of scope

### In scope

- `agenticx/runtime/async_tasks.py`：
  - 时长统计：`<store_base>/tool_duration_stats.json`（`{"version":1,"tools":{name:[durations…]}}`，每工具 FIFO 上限 200），模块级缓存按 (path, mtime) 复用；`record_tool_duration(name, seconds)` 原子写（tmp+replace）、失败只记 debug 不影响分发；`_load_tool_durations(name)`、`_percentile90(values)`。
  - 有效宽限解析 `_resolve_effective_grace_seconds(tool_name, *, marked) -> Optional[float]`，优先级冻结：① 按工具覆盖 `async_tools.tool_patience.<tool>`（enum 同 patience；非法值视为无覆盖）→ ② 全局 patience=never → None；标记 → 0.0 → ③ 学习扩展（样本 ≥20 且 patience < p90 ≤ patience×1.5 时取 p90，patience=0 时不扩展）→ ④ 全局 patience。全局开关 enabled 仍由分发层先行把关。
- `agenticx/cli/agent_tools.py`：
  - `_wait_within_grace` 改返回 `(finished, exec_elapsed)`（门等待剔除后的执行秒数）。
  - 晋升路径：窗内完成时记录 exec 时长；`_start_async_background` 增 `stats_started_at`（loop 单调时钟）透传 `_run_async_task`，终态（成功/异常失败/ERROR·CANCELLED 文本失败，不含取消）记录总时长。
  - `_maybe_start_async_dispatch` 改判有效宽限：仅当解析结果 == 0 才立即启动（标记先验须让位于覆盖值>0 与 never）；`_dispatch_tool_with_promotion` 改用同一解析（marked 传工具标记状态）。
- Desktop：Electron `load/save-runtime-config` 增 `async_tool_patience`（对象，键 1–64 字符、值 enum 校验、上限 50 项）；设置页异步卡片下加「自定义窗口（按工具）」区：现有覆盖列表（工具名＋档位下拉＋移除）、新增行（工具名输入＋档位下拉＋添加）；开关关时整区禁用；zh/en 文案。
- 测试：新增 `tests/test_async_tools_w6_adaptive.py`。

### Out of scope

- 不做基于用户 stop/steer 行为的耐心自动学习（信号稀疏且易误读，二期再议）。
- 不按 (tool,args) 细粒度学习（命令文本差异使样本不可比，v1 只按工具名）；不做云端统计。
- 不改晋升/回填/水位/治理任何语义；不改快路径逐字行为（统计记录为只读旁路，失败静默）。

## 4. FR / AC

- FR-1：WHEN 工具历史样本 ≥20 且 p90 落在 (patience, patience×1.5]，THEN 有效宽限=p90（擦线工具不晋升）；样本不足或 p90 超上限时宽限不变。
  - AC-1.1：解析单测三态（扩展/不扩展-样本不足/不扩展-超上限）；AC-1.2：分发集成：种入 30×18s 的 bash_exec 样本、patience=15s，sleep 17 同步完成且无记录，sleep 25 在 ~18s 晋升。
- FR-2：WHEN 工具存在自定义覆盖，THEN 覆盖值优先于全局 never、标记先验与学习扩展；覆盖=never 时该工具恒同步。
  - AC-2.1：解析优先级单测四层；AC-2.2：分发集成：全局 10s＋bash_exec 覆盖 never，sleep 20 同步完成无记录；覆盖 immediate＋全局 30s，sleep 5 立即占位。
- FR-3：WHEN 调用在窗内完成或晋升后终态，THEN 时长入统计（窗内完成剔除门等待不计入；晋升完成记录总时长）；统计写入失败不影响分发结果。
  - AC-3.1：窗内完成记录且门等待 0.45s 不计入（记录值 <0.3s）；AC-3.2：晋升成功后统计含样本 ≥ 工具时长。
- FR-4：标记工具在覆盖值>0 时走晋升路径按覆盖宽限计时，不再立即启动。
  - AC-4.1：标记＋覆盖 10s、假工具睡 0.3s → 同步完成无占位。
- NFR-1：W1–W5＋eval＋hub-wait 既有套件全绿。

## 5. 测试命令

```bash
/Users/damon/.agenticx/.venv/bin/python -m pytest -o addopts='' tests/test_async_tools_w5_promotion.py tests/test_async_tools_w6_adaptive.py tests/test_async_tools_w1.py tests/test_async_tools_w2.py tests/test_async_tools_w3.py tests/test_async_tools_eval.py tests/test_session_hub_wait.py -q
cd desktop && npx tsc --noEmit  # 改动行无新增错误
```

GUI 验收四用例：① 快速命令同步回归；② 学习扩展下 sleep 17 同步完成；③ 学习扩展下 sleep 25 于 ~18s 晋升并回填；④ 按工具 never 覆盖下 sleep 20 同步完成。用例后清除种子统计与测试覆盖配置。

## 6. 回滚方式

- 配置：删 `async_tools.tool_patience` 即回全局档位；删统计文件即清学习样本；patience=never 全量回同步。
- 代码：本波单提交可回退；统计文件为旁路数据，回退后残留文件无害（不被旧代码读取）。

## 7. 越界边界（no-scope-creep）

- 不得改 W5 冻结语义：门等待不计时、取消先晋升、重复复用、四形态占位与回填匹配。
- 学习扩展只许向上延长至 p90 且受 1.5× 与样本门槛约束，不得在无覆盖时缩短用户档位。
- 统计记录不得改变任何分发返回值与时序（同步旁路、失败静默）。
- 清单以外的改动先问用户。
