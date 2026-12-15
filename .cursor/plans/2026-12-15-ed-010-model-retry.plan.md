# ED-010 模型调用重试与失败分类

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `91f1b81d0d237df9445e63540114f3a67f074e6e`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

模型调用层的瞬态失败（429/5xx/超时）按既定分类与预算真实重试且耗尽后原样抛出，工具已执行后的错误绝不经此层重放；ED-010 只补齐合成离线证据，不新增切换需求、不改任何预算。

## 2. 根因与证据

对应主规划 G-02，波次 W2，与 ED-009 联验 TC-04。口径以 `../wave0/01-review.md` 对 009、010 的修正为准：**手动规划模式和 HTTP 重试不足以证明自主执行**——本规划只证明重试层自身的分类/预算/调用点行为，TC-04 的自主完成结论归 ED-009，不以本规划的重试绿测冒充。`../wave0/01.md` 第 14 行 ED-010 原文的实际要求是：结构化 HTTP 状态优先于文本模式的证据判定、429/5xx/timeout 分预算，且工具副作用类错误的可重试性不在此层判定（归 ED-005）。下表缺口均为与该原文逐条对齐后仍缺离线证据的面，不把 provider 切换擅增为需求。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 分类器已按原文实现：结构化状态码优先（429→rate_limit、5xx→server_error、其余状态→unknown 且压过文本词），无状态码时才查超时异常链与文本模式；被抑制的上下文异常不参与分类 | `agenticx/runtime/llm_retry.py` `_classify_error`；`agenticx/llms/http_status.py` `http_status_code`/`exception_chain` | llm_retry.py 36-54 区段 |
| 预算由环境变量解析（`AGX_LLM_RETRY_RATE_LIMIT/SERVER_ERROR/TIMEOUT`，默认 3/2/1，非法值回默认、负值钳 0），按分类独立计数，耗尽时原样重抛当前异常；sync 与 async 两变体逻辑同构 | `agenticx/runtime/llm_retry.py` `_resolve_retry_config`、`LLMRetryPolicy.call_with_retry`、`call_sync_with_retry` | 57-73、104-210 区段 |
| 既有离线覆盖的边界：分类（状态矩阵/非重试状态压过文本词/文本语义保留/cause 与 suppressed context/请求元数据污染不触发）与 sync 预算（限流 2 次后成功、污染错误只调 1 次）已钉；**async 变体零用例、混合分类预算独立计数零用例、耗尽时异常身份与 sleep 次数、环境变量非法/钳零解析均无用例** | `tests/test_llm_retry.py` 全部用例（15-80 区段） | 见左 |
| 唯一生产调用点在运行时 invoke 前后：`LLMRetryPolicy` 只包住 `self.llm.invoke`（sync 变体经 `to_thread`），工具分发在重试圈**之外**——工具错误回到模型消息流由模型决策（ED-009 路径面），从不经此层重放（ED-005 的不重执行边界由此成立，但无回合级用例钉住“LLM 重试时工具恰分发一次”） | `agenticx/runtime/agent_runtime.py` `_invoke_once_with_fallback` 外层重试包装与 `call_sync_with_retry` 调用 | 6008-6071 区段 |
| 切换面现状（不立项）：`ProviderFailoverManager`（读 `llm.failover_chain` 配置、重试耗尽后依次试替代提供商）与 `FailoverProvider` 均有类与单测，但全仓无生产调用方；ED-010 原文未要求接线，TC-04 的“切换策略”是 ED-009 的路径策略切换而非提供商切换 | `agenticx/runtime/provider_failover.py` `ProviderFailoverManager`；`agenticx/llms/failover.py` `FailoverProvider`；`tests/test_llm_failover.py` 三例 | provider_failover.py 41-130 区段 |
| ED-009 已落地的动态假模型范式可复用至回合级：脚本化假 LLM 按序失败/成功、真实工具分发、tmp 工作区——本规划的回合级用例沿用该范式，不复制其 TC-04 链路断言 | `tests/test_ed009_goal_autonomy.py` 动态假模型与 `_collect(run_turn)`（已合入本基线） | 全文件 |

## 3. In scope / Out of scope

### In scope

- 离线合成补验（唯一实施面）：新增 `tests/test_ed010_model_retry.py`，在不改任何预算值的前提下补齐第 6 节所列全部分类/预算/调用点断言（async 变体、混合分类、耗尽身份与退避次数、环境解析、回合级工具恰分发一次），全部以假函数/假模型在内存合成，不连网、不碰真实配置。
- 若补验红测证明 `llm_retry.py` 本身有与既有注释语义不符的缺陷，只允许在该文件内做最小修复（条件范围，见第 9 节），且必须先停报红测证据。

### Out of scope

- 不把 provider 切换/故障转移接线立为需求：`ProviderFailoverManager` 与 `FailoverProvider` 维持现状（无调用方、无新接线、无新配置项）；是否接线属另案决策，不在本规划以完成门形式出现。
- 不改任何预算默认值与环境变量名（3/2/1 与 `AGX_LLM_RETRY_*` 原样），不改退避算法与分类正则，不新增分类（不把工具错误、路径错误纳入模型重试分类）。
- 工具副作用的幂等/不重执行语义归 ED-005：本规划只钉“模型重试不重放工具”这一调用点事实，不判定工具本身能否安全重试；TC-04 的路径恢复决策归 ED-009。
- 不做真实故障注入（不向真实上游发 429/503、不改真实网关与配置）、不启应用、不连库；现场层只保留既有日志可观察性结论，不新增脚本。

## 4. 契约引用

实现主规划 **C-01** 的证据侧要求（字段与状态原样照抄）：记录 `.rdflow/local/enterprise-delivery/ED-010/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`；离线全绿即本规划全部范围，不设现场层门槛（真实故障注入不在本规划，见第 3 节）。

只读引用既有分类名 `rate_limit|server_error|timeout|unknown`、环境变量名 `AGX_LLM_RETRY_RATE_LIMIT`/`AGX_LLM_RETRY_SERVER_ERROR`/`AGX_LLM_RETRY_TIMEOUT` 与默认值 3/2/1，不新增分类、不改名。**C-02、C-03 不在本规划**（TC-04 的跨端与环境结论分别归 ED-062/ED-078 与 ED-017/ED-051）。

## 5. 改动清单

### 5.1 合成离线补验：新增 `tests/test_ed010_model_retry.py`（唯一新增文件）

- 位置：新文件。纪律与 ED-009 测同构：模块顶层不写环境（隔离由命令外层临时根 + 各用例 monkeypatch 承担），假函数/假模型全内存，`time.sleep`/`asyncio.sleep` 一律替身计数（禁止真实退避等待）。
- 政策级用例（直接驱动 `LLMRetryPolicy`）：
  - `test_async_variant_budget_parity`：环境设限流预算 2，假异步函数前 2 次抛带 `status_code=429` 的异常、第 3 次成功；断言结果成功、调用恰 3 次、退避 sleep 恰 2 次（asyncio.sleep 替身计数）。钉住 async 变体与 sync 变体的预算语义一致（既有套件只测了 sync）。
  - `test_mixed_category_budgets_are_independent`：限流预算 2、服务端预算 2 的环境下，假函数依次抛 429、429、503 后成功；断言总调用 4 次（后两类计数不互相挤占）。反向钉住：503 预算耗尽后出现 429 时限流预算仍独立可用，以函数的实际抛错序列驱动同一策略对象断言（不预设结论、按 §2 代码语义写期望）。
  - `test_exhaustion_reraises_original_and_sleeps_only_between_attempts`：预算 1，假函数恒抛同一 `RuntimeError("HTTP 503")` 实例；断言 `pytest.raises` 捕获的正是该实例、调用恰 2 次、sleep 恰 1 次（末次失败不退避）、`on_retry` 事件恰 1 条且 `attempt/category/max_retries` 与预算一致。
  - `test_env_budget_parsing_fallback_and_clamp`：环境变量为非法文本时回默认预算（以默认限流 3 驱动成功序列需 3 次重试钉住）；负值钳为 0 时首次 429 即原样抛出且调用恰 1 次（monkeypatch 环境后新建策略，沿用既有套件的环境注入手法）。
- 回合级调用点用例（驱动 `AgentRuntime.run_turn`，范式同 ED-009 测）：
  - `test_llm_retry_never_redispatches_tools`：假 LLM 首次返回一个 `file_write` 工具调用，工具成功后的下一次模型请求抛结构化 503，重试返回最终文本。断言 LLM 调用恰 3 次、两次后续请求均含同一工具结果、真实工具分发按调用 ID 计数恰一次、文件内容正确且回合正常结束。仅凭最终文件内容无法排除重复覆盖。
  - `test_nonretryable_llm_error_dispatches_no_tool`：假 LLM 恒抛 401（unknown 类）；断言：调用恰 1 次、无工具文件产生、事件流以错误终态收尾——不可重试错误不被包装层反复尝试、更不触发工具。
- 条件修复（仅红测证明缺陷时）：若上述任一用例在当前代码上失败且根因在 `llm_retry.py` 本身（如 async 变体预算或重抛语义与注释不符），修复只限该文件内对应分支并保持分类名/预算/环境名不变；改后全套新测转绿且既有 `tests/test_llm_retry.py` 不得变红。禁止以放宽用例期望适配错误行为。

## 6. FR / NFR / AC

- **FR-1**：WHEN 异步调用路径遭遇分类内瞬态错误，THEN 与 sync 变体同一预算语义重试（默认 3/2/1、环境可覆盖），成功即返回、耗尽即停。
  - AC-1.1：`tests/test_ed010_model_retry.py` `test_async_variant_budget_parity`：断言点为调用恰 3 次、退避睡恰 2 次、返回成功值；构造数据为环境预算 2 + 前两次 429 的假异步函数。
- **FR-2**：WHEN 同一条调用链先后遭遇不同分类错误，THEN 各分类预算独立计数互不挤占，任一耗尽后原样抛出该次异常实例且末次失败不退避。
  - AC-2.1：`tests/test_ed010_model_retry.py` `test_mixed_category_budgets_are_independent` 与 `test_exhaustion_reraises_original_and_sleeps_only_between_attempts`：断言点为混合序列总调用 4 次、耗尽捕获到原异常实例、sleep 次数等于重试次数、on_retry 事件条数与 attempt 编号；构造数据为分类序列假函数 + 计数型 sleep/on_retry 替身。
- **FR-3**：WHEN 预算环境变量非法或为负，THEN 非法回默认、负值钳 0（首次失败即抛且只调一次）。
  - AC-3.1：`tests/test_ed010_model_retry.py` `test_env_budget_parsing_fallback_and_clamp`：断言点为默认预算驱动的三重试成功序列与钳零后的单次抛错；构造数据为 monkeypatch 注入的环境值 + 假函数计数。
- **FR-4**：WHEN 回合中 LLM 调用瞬态失败后成功并发出工具调用，THEN 工具恰分发一次；WHEN LLM 错误不可重试，THEN 零工具分发、零额外调用（重试圈不跨到工具层，ED-005/ED-009 的边界不在此层被破坏）。
  - AC-4.1：`tests/test_ed010_model_retry.py` `test_llm_retry_never_redispatches_tools` 与 `test_nonretryable_llm_error_dispatches_no_tool`：断言点为 LLM 调用次数（3 与 1）、目标文件恰一次写入及其内容、不可重试支无文件产生；构造数据为按序抛错的假 LLM + tmp 工作区真实分发。
- **NFR-1**：零预算改动——默认 3/2/1 与三个环境变量名原样，既有用例（分类矩阵、预算、污染计数、failover 三例）必须保持全绿，新测不得以改期望值掩盖回归。
- **NFR-2**：不接线切换面——`ProviderFailoverManager`/`FailoverProvider` 维持无调用方现状，本规划不新增其调用点、不改其配置读取；“切换策略”在本规划与 TC-04 中指 ED-009 的路径策略切换，不指提供商切换。
- **NFR-3**：离线纯合成（假函数/假模型 + sleep 替身），不连网、不读真实配置、不启服务、不触真实凭据；退避等待在测试内被替身截获，套件时长不随预算增长。

## 7. 测试命令

离线层（可先行，无需授权；隔离临时根前置 + 本机完整依赖解释器 + 当前树 PYTHONPATH，选取文件避开基线既存失败的 store 用例文件）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed010_model_retry.py tests/test_llm_retry.py tests/test_llm_failover.py -q -p no:cacheprovider
```

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed010_model_retry.py tests/test_llm_retry.py tests/test_llm_failover.py -q -p no:cacheprovider`
- 通过标准：上述三套件全绿（失败以原退出码停报，生产代码条件修复后须复跑本命令全绿才算完成）。现场真实故障注入不在本规划内；无真实环境不构成失败项——但也不得据离线绿宣称真实上游重试已现场验证，C-01 证据口径限离线合成层。

## 8. 回滚方式

- 新增测试整文件删除即恢复；条件修复若已实施，整笔回退 `llm_retry.py` 该提交并复跑既有两套件至基线状态，不保留部分改动。

## 9. 越界边界（no-scope-creep）

```text
tests/test_ed010_model_retry.py
agenticx/runtime/llm_retry.py
```

- `llm_retry.py` 为条件范围：仅当 5.1 红测证明与其自身注释语义不符的缺陷时才允许最小修复，且分类名、预算默认值、环境变量名与退避口径不得变更；全绿则该文件零改动。
- 不得碰的文件或函数：`agenticx/runtime/provider_failover.py` 与 `agenticx/llms/failover.py`（切换面不立项）、`agenticx/runtime/agent_runtime.py` 的 invoke 包装与工具分发点、`agenticx/runtime/plan_mode.py` 与 `plan_artifacts.py`（ED-009 面）、`tests/test_llm_retry.py` 与 `tests/test_llm_failover.py`（只读复用不改期望）、`tests/test_harness_handoff.py`（含既存失败用例），以及 `.rdflow/` 台账、`desktop/` 与 `enterprise/` 全部文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划起草阶段只改本文件，不激活、不实施、不调用真实模型、不启动应用、不提交。
