# ED-014 子智能体并行创建、并行执行与结果合并语义

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `b8c7c8ef0e330ccecf25ff315ebe9cde162c7a63`；源码考证于 01 树（`feat/ed-runtime` 已 `git merge --ff-only integration/enterprise-delivery` 同步至同一提交，工作树干净），2026-12-15。下文路径均相对 01 树根、行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。01 树中另一暂停任务的 `session_manager`/`server` 面本条只读不碰（见第 9 节）。

---

## 1. Goal

不发明任何合并策略，以离线合成测试钉死现有并行 spawn 的自动创建、并行执行、逐智能体摘要收集与部分失败隔离语义（代码实际行为为准），并把「无跨智能体结果聚合、无同文件冲突检测」登记为现状缺口而非冒充已实现。

## 2. 根因与证据

对应主规划 G-02（WT01 队列 W2，与 009–015 同组）。口径以 `../wave0/01-review.md` 第 10 行优先于 `../wave0/01.md` 第 18 行：原文「验自动创建、并行及结果汇总，不强加跨节点文件冲突处理」；01.md 的「两子智能体并行改同一文件、校验合并结果与冲突报错」建议被 review 明示不强加，本条按 review 收口，只钉报告层可复现语义。静态考证结论：并行 spawn 与逐体摘要收集真实存在且可离线钉死；代码层面不存在跨智能体聚合结果、不存在同文件冲突检测——这两点记 blocked，不得以测试绿冒充已实现合并策略。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 自动创建与并行执行的真实入口是单次 spawn 而非批量 gather：`spawn_subagent` 在锁内做并发/深度/子数/资源守卫（不满足返回 `ok=False` 字典、不抛异常），随后 `asyncio.create_task(_run_subagent(...))` 起独立任务并立即返回 `ok` 与 `agent_id`，不等待完成。全文件唯一的 `asyncio.gather(*tasks, return_exceptions=True)` 在 `shutdown` 里（先 cancel 全部任务再收拢异常），不是并行结果收集——wave0/01.md 引该行作「并行收集」不准确，本条以源码为准更正 | `agenticx/runtime/team_manager.py` 的 `AgentTeamManager.spawn_subagent`、`shutdown` | 505 起、620 至 622、659 至 671、1198 |
| 终态是逐智能体独立结算：每个子智能体建隔离 session（消息/工件隔离、MCP 共享）独立跑完整回合；状态按单体派生（有错误且无最终文本才 `FAILED`）；收尾写 `base_session.scratchpad["subagent_result::<agent_id>"]`、按 agent 写结果文件、调用 `summary_sink(result_summary, context)` 并发一条终态事件。`FAILED` 且触发自动升级重试时提前 return，不调 sink、不发终态事件，改由重试任务最终结算 | `agenticx/runtime/team_manager.py` 的 `_run_subagent`（隔离 session 1512 至 1521、状态派生 1698 至 1700、scratchpad 1790 至 1794、升级提前返回 1805 至 1807、sink 与终态事件 1808 至 1830）、`_persist_result_file` | 1501、2010 至 2035 |
| 首次失败不是终态：`_resolve_max_escalation` 默认 1（环境变量未设时），首次失败计数未超限便起重试任务并重置为 `RUNNING`（清空最终文本与错误、保留历史）；再次失败超限进入 circuit-breaker 终态并把熔断说明追加进 `error_text`。另有磁盘产物捷径：任务期望文件产出且磁盘已有产物时可把 `FAILED` 翻回 `COMPLETED` 跳过升级——合成任务须避开文件产出关键词（见 5.2）以免误触 | `agenticx/runtime/team_manager.py` 的 `_resolve_max_escalation`、`_auto_escalate`（捷径 1872 至 1882、熔断 1898 至 1908、重试任务 1942 至 1950）、`_task_expects_file_output` 关键词表 | 106 至 117、1860、1833 至 1859 |
| 代码里真实存在的「合并」只有三处局部合并，没有跨智能体聚合：① 单上下文内文件清单并集去重（`_merge_output_files`：artifacts 键在前、`output_files` 在后，首次出现序、丢空串）；② `get_status()` 的 archived 与 active 字典合并（active 覆盖 archived 同 id）；③ `collect_global_statuses` 跨 manager 按 `agent_id` 去重裁决（running/pending 压过非活跃；两者都活跃时 `updated_at` 较新者胜，`>=` 取后者；都非活跃保留先遇到者），默认按 `owner_session_id` 限域、无命中且显式开 fallback 才跨会话放宽。无批量结果对象；meta 工具侧 spawn 只回传 spawn 结果 JSON 不等待，收集靠 `query_subagent_status`、sink、终态事件与 scratchpad | `agenticx/runtime/team_manager.py` 的 `_merge_output_files`、`get_status`、`collect_global_statuses`、`_build_result_summary`；`agenticx/runtime/meta_tools.py` 的 spawn 分发（2884 至 2900）、`query_subagent_status` 分发 | 2327 至 2339、1087 至 1090、226 至 285、2037 至 2067、3048 |
| 归档快照只瘦身不丢摘要：`_archive_context` 以 `replace` 清空 `agent_messages`/`artifacts`/`context_files`/`attachments`，保留 `result_summary`/`final_text`/`output_files`/`status`；上限 200 条按 `updated_at` 淘汰最旧。完成态默认 `cleanup=keep` 时 `_agents` 原对象仍在，快照是另一份对象 | `agenticx/runtime/team_manager.py` 的 `_archive_context`（`SubAgentContext` 字段表 118 至 160） | 1262 至 1284、118 至 160 |
| 冲突语义现状是没有检测：各子智能体共用同一工作目录（base 会话目录或单体指定目录），工具写入无文件锁、无版本检测；`_merge_output_files` 只在单上下文内去重，跨智能体同路径会在各自摘要/scratchpad/状态中重复出现，无冲突错误。`meta_tools` 的分身委派路径是单分身顺序执行并写 `delegation_result::<id>`，不是并行 spawn 的结果合并，本条只引用其边界不改其行为 | `agenticx/runtime/team_manager.py` 的 `_build_isolated_session`（工作目录解析 338 至 341）；`agenticx/runtime/meta_tools.py` 的 `_run_delegation_in_avatar_session`、委派结果写入段 2428 至 2442 | 338 至 341、2076、2428 至 2442 |
| 现有测试只覆盖单体与守卫，无并行收集用例：单 spawn 摘要与事件、并发上限拒绝、跨会话不泄漏、深度守卫、session 模式续聊均已有；缺同一 manager 两个以上子智能体并行完成收集、部分失败隔离、同路径双体重复报告、归档快照字段保留、`collect_global_statuses` 同 id 双 manager 裁决。另注意 `_run_subagent` 收尾会经 `_persist_result_file` 与 run store 写真实 `~/.agenticx`（`Path.home()` 基），离线测试必须隔离 HOME（沿用同批 009/013 计划口径） | `tests/test_team_manager.py`（单体收集 60、并发与取消 117、跨会话隔离 201）；`tests/test_enhanced_spawn.py`（深度守卫 31、session 模式 54）；`agenticx/runtime/team_manager.py` 的 `_persist_result_file` | 2029 至 2031 |

结论：本条在现有并行 spawn 之上只补离线钉死，不新增产品语义。待决面（第 4 节）落地前禁止在本条内发明聚合 API 或冲突策略；真正「结果合并」若指跨智能体聚合结果或同文件写入合并，现状无入口可验，整条该分项上限 blocked 并分段记账。

## 3. In scope / Out of scope

### In scope

- 并行收集钉死：同一 manager 并发起两个子智能体，以屏障证明真并行执行，逐体断言 sink 摘要、scratchpad 条目、终态事件（见 5.1）。
- 部分失败隔离钉死：一个子智能体合成失败（走完首次失败→自动重试→熔断终态）、另一个成功，断言两体互不传染、终态 sink 每体恰一次（见 5.2）。
- 报告层合并语义钉死：双体报告同一路径时重复出现且无冲突错误、单上下文文件清单并集去重、归档快照字段保留、全局状态同 id 去重裁决（见 5.3）。

### Out of scope

- 跨节点并行、真实同文件并发写与冲突合并策略（01-review 明示不强加；真实 racing write 本身不可复现断言）。
- 发明批量聚合 API（wait/collect 一类）、改摘要构建时机、改升级/熔断次数、改全局状态裁决（均为待决面，决策后另立实施条）。
- `delegate_to_avatar` 顺序委派路径行为（只引用边界）；meta 工具 spawn/query 分发改动。
- 01 树另一暂停任务面（`session_manager`/`server`）与 desktop、enterprise 任何文件；真实 LLM 调用与真实 `~/.agenticx` 写入（本条离线全程合成、HOME 隔离）。

## 4. 契约引用

实现 C-01（交付记录），字段原样照抄；本条离线合成、无跨端联验，C-02 不触发（若后续立项做现场双体同文件并行写，再按 C-02 另行记录）：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-014`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明并行收集、部分失败隔离、同路径报告三项结论及「跨智能体聚合合并与冲突检测未实现」缺口；缺口分项未闭合时整条上限 `blocked`。
- C-02（本条不触发，仅照抄口径备查）：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。
- 现状与验收分账口径：现状只记录代码事实——spawn 立即返回、并行靠多任务、摘要逐体经 sink/事件/scratchpad 收集、文件清单仅单上下文去重、无聚合对象、无冲突检测。验收要求另行判定——本条通过只证明上述现有语义被钉死且可复现；不得把「双体摘要都存在」表述为「已实现结果合并策略」，不得把单体测试绿或委派路径记录挪作并行合并证据。任何分项的通过结论必须出现其判定证据本身。
- 待决面（不在本条实施，本条结论不预设答案）：① 是否立项跨智能体聚合结果面（等待/收集接口、条目顺序、部分失败如何呈总态）；② 同文件并发写的冲突政策（报错、隔离目录还是合并）与归属线；③ 全局状态「都非活跃保留先遇到者」裁决是否符合产品预期；④ 终态失败摘要在熔断追加错误前已构建（`_build_result_summary` 先于 `_auto_escalate`），sink 摘要因此可能不含熔断字样而 `error_text` 含——是否修正构建时机。①②落地前本条聚合分项记 blocked。

## 5. 改动清单

### 5.1 并行 spawn 与逐智能体摘要收集（补测试，预期零生产改动）

- 位置：新增 `tests/test_ed014_parallel_merge.py` 的 `test_ed014_parallel_spawn_collects_per_agent_summaries`。测试基建照抄 `tests/test_team_manager.py` 既有假 LLM 形状（`_FakeResponse`/`_ToolLLM`，invoke 首轮回工具调用、次轮回文本，stream  yielding 文本），不新造运行时接口。
- 改之后：假 LLM 不靠工厂调用次序区分个体（并发下次序不确定），靠消息内容区分：`_build_subagent_system_prompt` 的身份段含 `- name:` 与 `- delegated_task:` 两行，假 LLM 在 `invoke`/`stream` 入参中扫描任务标记 `ED014-ALPHA`/`ED014-BETA` 后回各自标记文本；spawn 时 provider/model 留空走 `llm_factory` 路径（`_run_subagent` 1527 至 1530 的解析分支）。并行证明用屏障：`monkeypatch` 替换 `agenticx.runtime.agent_runtime.dispatch_tool_async`（既有用例同锚点，见 `test_team_manager.py:119`），计数进入数、满 2 放行并记 `barrier_ok`，等待设超时、超时只记失败不死等；若探针显示该假形状不经 dispatch，则改在 stream 层以 `threading.Event` 做同等屏障，二选一以探针为准。断言：两体均在轮询期限内 `completed` 且 `barrier_ok` 为真；sink 按 `context.agent_id` 入字典后恰有两键各一次，每份含本名、本标记与「已完成」；`base_session.scratchpad` 的两个 `subagent_result::<agent_id>` 键互不相同且各含本名；`SUBAGENT_COMPLETED` 事件按 agent_id 恰各一条（顺序不作断言）。期望写独立字面量。

### 5.2 部分失败隔离与失败升级终态（补测试，预期零生产改动）

- 位置：同文件 `test_ed014_partial_failure_isolated_and_terminal_after_retry`。
- 改之后：先探针确认假 LLM 的失败注入点（invoke 抛异常或 stream 抛异常）以哪条路径稳定落到 `context.error_text` 且最终文本为空，再固定该点；失败标记 `ED014-FAIL` 每次尝试都失败，成功标记 `ED014-OK` 走 5.1 的正常回文。测试内 `monkeypatch.delenv("AGX_SUBAGENT_MAX_ESCALATION", raising=False)` 固定默认升级次数，两体同时 spawn 后轮询至双终态（期限放宽到 15 秒，覆盖「首次失败→重试→再失败→熔断」串行耗时）。任务文本只用无空格短标记句，避开 `_task_expects_file_output` 关键词表全部词条（含后缀类与「保存到/落盘/report」等），且失败任务不含任何绝对路径，防止磁盘产物捷径把失败翻成完成。断言：spawn 两次调用本身都返回 `ok=True`（失败不抛回调用方）；成功体 `completed` 且摘要含成功标记、scratchpad 与终态事件齐全；失败体 `failed`、`error_text` 同时含合成失败标记与 `Circuit-breaker`；sink 按 agent_id 计数每体恰一次（首次失败那次尝试不调 sink，钉死 1805 至 1807 的提前返回语义）；失败体摘要含本名与「执行失败」，不断言含熔断字样（构建时机现状见待决面④）。

### 5.3 同路径重复报告、单上下文去重与状态合并（补测试，预期零生产改动）

- 位置：同文件 `test_ed014_same_output_path_reported_by_both_without_conflict` 与 `test_ed014_merge_helpers_dedup_and_global_status_arbitration`。
- 改之后：(a) 同路径报告：测试在临时目录预建合成文件 `shared.txt`（仅作已存在路径，子智能体不真正写它——假 LLM 无工具调用只回最终文本，最终文本含该绝对路径；路径提取分支要求路径在磁盘存在才计入产出，见 `_extract_paths_from_text` 2342 起的存在性过滤）。两体最终文本都含该路径，断言两体都 `completed`、`error_text` 为空、两份摘要与两条 scratchpad 都列该路径、两体 `get_status` 的 `output_files` 都含该路径——钉死「跨体重复报告、无冲突报错、无跨体去重」，不做真实并发写，不冒充冲突处理。(b) 单上下文去重直钉：构造 `SubAgentContext`（artifacts 键两条、`output_files` 含一条重复与一个空串），断言 `_merge_output_files` 回精确的首次出现序并集（白盒钉死唯一真实去重合并点，沿用既有测试直触 `_agents` 的风格）。(c) 归档保留：(a) 两体完成后断言 `_archived_agents[id]` 的 `agent_messages`/`artifacts`/`context_files` 已清空而 `result_summary` 非空、`output_files` 仍含共享路径、快照对象不是 `_agents` 原对象；`get_status()` 全量列表中两 id 各恰一次。(d) 全局裁决：建两个同 `owner_session_id` 的 manager，直接往 `_agents` 塞同 `agent_id` 的合成上下文（`RUNNING`/旧时间戳对 `COMPLETED`/新时间戳、以 `name` 区分来源），断言 `collect_global_statuses(session_id=...)` 只回一行且是活跃行；再把两行都改非活跃并以探针确认注册表迭代序后，断言保留先遇到者那行（期望以独立字面量写明来源名，不按运行结果回填）。用例收尾必须 `shutdown_now` 注销两 manager，避免全局注册表污染相邻用例；测试全程只触内存与临时目录。

### 5.4 聚合合并缺口登记（不实施，只写进结论）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-014/<当前完整提交SHA>/`（含 `result.json` 的 reason 分段），不新增仓库文件。
- 改之后：如实记录缺口三项——无跨智能体聚合结果对象、同文件并发写无冲突检测（本条只钉报告层重复）、待决面四项待产品决策。禁止以 5.1–5.3 绿灯表述「结果合并已实现」；待决面①②立项落地后，以聚合接口或冲突策略的实际证据另行验收本条缺口分项。

## 6. FR / NFR / AC

- **FR-1**：WHEN 同一 manager 并发 spawn 两个子智能体，THEN 两体真正并行执行（屏障放行）且各自摘要、scratchpad、终态事件按 `agent_id` 逐体齐全互不串扰。
  - AC-1.1：`tests/test_ed014_parallel_merge.py::test_ed014_parallel_spawn_collects_per_agent_summaries` 以消息标记区分假 LLM、dispatch 屏障证明并行，断言 `barrier_ok`、sink 双键各一次含本名本标记与「已完成」、双 scratchpad 键不同、完成事件按 id 各一条；命令见第 7 节。
- **FR-2**：WHEN 一个子智能体合成失败、另一个成功，THEN 失败体走完自动重试后熔断终态、成功体不受传染照常完成，且失败不抛回 spawn 调用方。
  - AC-2.1：`test_ed014_partial_failure_isolated_and_terminal_after_retry` 断言失败体 `failed` 且 `error_text` 含合成标记与 `Circuit-breaker`、成功体 `completed` 含成功标记、sink 按 id 每体恰一次、失败摘要含「执行失败」；升级次数环境变量已固定为默认。
- **FR-3**：WHEN 两子智能体报告同一已存在路径，THEN 两体保持完成态且各自摘要/状态都列该路径、无冲突报错；单上下文文件清单按首次出现序去重。
  - AC-3.1：`test_ed014_same_output_path_reported_by_both_without_conflict` 断言双体 `completed`、双摘要双 scratchpad 双 `output_files` 含共享路径、`error_text` 为空；`test_ed014_merge_helpers_dedup_and_global_status_arbitration` 的直钉部分断言 `_merge_output_files` 精确并集与空串丢弃。
- **FR-4**：WHEN 子智能体完成归档后查状态、以及同 `agent_id` 出现在两个 manager，THEN 归档保留摘要与产出清单、全局收集只回一行且裁决符合现有代码（活跃压过非活跃）。
  - AC-4.1：同文件两用例断言快照四字段已清空而摘要/产出保留、`get_status()` 全量无重复 id、`collect_global_statuses` 同 id 只回活跃行且限域不跨会话。
- **NFR-1**：不发明合并面：本条零生产改动、不新增聚合/冲突接口；「结果合并」只能按第 4 节待决面记账，不得越级表述。
  - AC-NFR1.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐一一致且无依赖清单变更；验收逐分项核对证据层级（收集/隔离/报告重复/聚合），越级表述的证据记该分项 blocked。
- **NFR-2**：离线合成隔离：假 LLM 与屏障替身全程离线，HOME 指向临时目录，不连真实 provider、不写真实 `~/.agenticx`、不启服务。
  - AC-NFR2.1：第 7 节命令以临时 HOME 运行全套测试三文件并绿；测试文件内标记均为 `ED014-` 合成字面量，无真实地址与凭据。

## 7. 测试命令

运行前准备：在 01 树根目录执行（即 `feat/ed-runtime` 工作树，实施时该树生产基线须含本计划的考证提交）；解释器用本机既有 conda python，无需装依赖、无需启服务。HOME 隔离是因为子智能体收尾会写 `~/.agenticx` 下结果文件与 run store（见第 2 节末行）。

```bash
TMPHOME=$(mktemp -d) || exit 2; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi' EXIT; test -d "$TMPHOME" || exit 2; HOME="$TMPHOME" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed014_parallel_merge.py tests/test_team_manager.py tests/test_enhanced_spawn.py -q -p no:cacheprovider
```

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi' EXIT; test -d "$TMPHOME" || exit 2; HOME="$TMPHOME" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed014_parallel_merge.py tests/test_team_manager.py tests/test_enhanced_spawn.py -q -p no:cacheprovider`
- 说明：退出码为 0 只证明并行收集、部分失败隔离、同路径报告与状态合并四分项的现有语义被钉死成立；因跨智能体聚合合并与同文件冲突检测两项现状无实现面，整条结论上限 `blocked` 并分段记账（见 5.4），直至待决面①②立项落地并以其实证验收后才可按 C-01 记 `passed`。

## 8. 回滚方式

删除本条新增测试文件 `tests/test_ed014_parallel_merge.py` 即完成回滚；本条预期零生产改动，无接口、默认值与数据面变更可回退。C-01 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符（均在 01 树内）：

```text
tests/test_ed014_parallel_merge.py
```

- 不得碰的文件或函数：全部生产代码——`agenticx/runtime/team_manager.py` 的 `spawn_subagent`、`_run_subagent`、`_auto_escalate`、`_build_result_summary`、`_merge_output_files`、`_archive_context`、`collect_global_statuses` 与警告守卫逻辑，`agenticx/runtime/meta_tools.py` 的 spawn/delegate/query 分发，`agenticx/runtime/agent_runtime.py` 的 LLM 与 dispatch 调用面；01 树另一暂停任务的 `session_manager`/`server` 面；`desktop/` 与 `enterprise/` 全部文件；既有测试 `tests/test_team_manager.py`、`tests/test_enhanced_spawn.py`（只读引用，不改）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
