# ED-014 并行子智能体自动创建、并行执行与结果汇总（运行时跟进）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，提交 `8d34b2901d1bc1e46fdcff11ab980b4be14fd969`；源码树 `01-runtime` 分支 `feat/ed-runtime`，提交 `83ef89811a056dfaccfb8cdef1c93047755cd077`（起草前已在该树执行 `git merge --ff-only integration/enterprise-delivery`，结果 Already up to date，工作树干净），2026-12-16。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要整段按旧行号替换。01 树另一暂停任务的 `session_manager`/`server` 面本条只读不碰（见第 9 节）。

本计划是已激活的 `2026-12-15-ed-014-parallel-merge.plan.md` 的跟进面：旧计划的零生产改动范围与分账口径全部继承，只按起草探针真值修正两处断言（同路径的 `output_files`、轮询等待对象，见第 2 节末两行与 5.3 节），并补真实同文件并发写、生产 sink 汇总形状、ED-054 并行继承三项证据面。旧计划文件本身不修改。

---

## 1. Goal

用进程内假 LLM 与屏障替身钉死现有并行 spawn 的四件事：自动创建后子体真并行执行、每个子体的结果经 sink/scratchpad/待注入列表逐体汇总进父会话、一个子体失败不传染另一个且走完重试熔断终态、同文件并发写的现状是静默后写者胜出且无冲突报错。预期零生产改动；跨智能体聚合结果对象与同文件冲突检测继续记为未实现缺口，不冒充已实现。清单原文「子智能体自动创建、并行执行、结果合并」保持黄色，直至用户按第 4 节 D1 改判口径。

## 2. 根因与证据

对应主规划 G-02（WT01 队列 W2，与 009–015 同组，旧计划口径）。复核文件 `wave0/01-review.md` 第 10 行优先于 `wave0/01.md` 第 18 行：原文「014 验自动创建、并行及结果汇总，不强加跨节点文件冲突处理」；01.md 的「两子智能体并行改同一文件、校验合并结果与冲突报错」建议被 review 明示不强加，本条按 review 收口。ED-054 提示继承（`b86fc0ea5`，集成提交 `fc0c29487`）已在 HEAD 祖先内，本条重新核对其与并行 spawn 的交互（见下表第 5 行）。

起草时在 01 树做了一次进程内探针（假 LLM 按任务标记回话、屏障替身替换 `dispatch_tool_async`、临时 HOME 与临时工作区、不连模型与网络，探针脚本未写入仓库）。探针结论先写在这里，实施时以第 5 节测试复现同一结论，不一致先停工回报：

- 真并行成立：2 子体屏障 `barrier_ok=True`、分发最大并发 2；扩到 3 子体时分发最大并发 3、屏障放行。spawn 调用在子体运行中即返回（0.002s/0.203s/0.231s），不是等待型 API。
- 结果汇总形状成立：sink 每体恰一次，父 `scratchpad` 的 `subagent_result::<agent_id>` 两键互不相同，待注入列表恰 2 条，运行存储索引 3 条记录全部 `completed` 无丢失。
- 部分失败成立：失败体两次尝试后 `failed`，错误文本同时含合成标记与 `Circuit-breaker`；成功体不受传染；失败摘要不含熔断字样（构建时机现状）。
- 同路径报告层成立但 `output_files` 为空：两体 `completed` 且错误为空、摘要与 scratchpad 经正文含共享路径，`get_status` 的 `output_files` 两体均为 `[]`（旧计划 5.3(a) 的「output_files 含共享路径」断言与真值不符，本条修正）。
- 同文件真实并发写成立：两体经屏障同时真派发 `file_write` 写同一路径，两体均 `completed`、错误为空、双方 `output_files` 同列该路径的 resolved 形式，终文件恰等于其中一方的全文（8KB 内容，未观察到撕裂），无任何冲突信号。胜出方随调度变化，测试只断言终文件属于二者全文之一。
- 轮询时机陷阱（探针发现）：子体状态在收尾尾巴之前已翻终态。只按 `status == completed` 轮询后立即断言 sink/scratchpad 会丢后到体（探针第一轮出现假阴性：BETA 状态已 completed 但 sink 尚未到达）。测试必须轮询 sink 计数并等任务排空，禁止只看状态。

```mermaid
flowchart LR
  spawn["spawn_subagent 注册并起任务即返回"] --> task["每体 _run_subagent 独立任务与隔离 session"]
  task --> fin["finally: scratchpad 写 subagent_result 条目"]
  fin --> sink["summary_sink 逐体恰一次"]
  sink --> pending["生产 sink: 待注入列表与汇总聊天条目"]
  pending --> next["父会话下一轮次回合边界以 system 消息注入"]
  task --> store["运行存储逐条落盘"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 自动创建入口是单次 spawn 而非批量等待：`spawn_subagent` 在锁内做并发、深度、子数、资源四道守卫（超限返回 `ok=False` 字典、不抛异常），随后 `asyncio.create_task(_run_subagent(...))` 起独立任务并立即返回 `ok` 与 `agent_id`。meta 工具侧 `spawn_subagent` 分支只回传该 JSON。父轮次内多个工具调用走串行分发循环逐个 await（`_parallel_mode` 只打日志），但每次 spawn 只做注册即返回，故串行分发不串行化子体执行；`tool_orchestrator.execute_batches` 无生产调用方。并行工具开关 `AGX_PARALLEL_TOOLS`/`runtime.parallel_tools` 默认关 | `agenticx/runtime/team_manager.py` 的 `spawn_subagent`；`agenticx/runtime/meta_tools.py` 的 spawn 分发；`agenticx/runtime/agent_runtime.py` 的 `_parallel_tools_enabled`、主循环串行分发；`agenticx/runtime/tool_orchestrator.py` 的 `execute_batches` | team_manager.py 651、669 至 770；meta_tools.py 2919、2991 至 3010；agent_runtime.py 546 至 561、7522、7529、8301 至 8340；tool_orchestrator.py 75 |
| 并行上限真实生效：`SpawnConfig` 默认深度 2、每父活跃子数 5、并发 8；manager 未传 `spawn_config` 时以构造参数 `max_concurrent_subagents=4` 建配置。探针以并发上限 2 起两体后第三个 spawn 被拒（`ok=False`、`error=max_concurrency_reached`） | `agenticx/runtime/team_manager.py` 类 `SpawnConfig`、`AgentTeamManager.__init__`、`spawn_subagent` 守卫段 | 101 至 108、193 至 218、672 至 701 |
| 真并行执行靠每体独立任务与隔离 session：`_run_subagent` 建隔离 session 跑完整回合；状态派生为「有错误且无最终文本才 FAILED，余为 COMPLETED」（该派生在 try 内、收尾尾巴在其后的 finally 内，见轮询陷阱行） | 同上，`_run_subagent` | 1650、1662、1846 至 1849 |
| 结果汇总的现状形状就是本条验收的「结果汇总」：收尾写 `base_session.scratchpad["subagent_result::<agent_id>"]`（含状态、摘要前 500 字、产出文件段）；调 `summary_sink(result_summary, context)` 发终态汇总；生产 sink 追加 `__pending_subagent_summaries__`（上限 50 条）并写「子智能体汇总:」聊天条目、覆写同名 scratchpad 键（覆写值无产出文件段）；父会话下一轮次在回合边界弹出前 20 条以 system 消息注入（避开 tool 配对）。整个 `team_manager` 无跨体聚合结果对象、无等待收集 API；唯一的 `asyncio.gather` 在 `shutdown` 里 cancel 后收拢异常。`FAILED` 且自动升级重试时提前 return，不调 sink、不发终态事件 | 同上 `_run_subagent` 收尾段、`shutdown`；`agenticx/studio/server.py` 的 `_on_subagent_summary` 与回合边界注入 | team_manager.py 1939、1952 至 1981、1341 至 1344；server.py 4887 至 4906、4253 至 4260 |
| ED-054 与并行 spawn 交互成立：隔离 session 构造时复制父的 `bound_avatar_id`、同路径 taskspaces 列表（dict 拷贝）、scratchpad 拷贝、todo 载荷拷贝；系统提示注入 context_files 正文、taskspaces 段与父主体记忆召回（召回经临时种子化子 session 历史后恢复，各子体是不同 session 对象）。探针中两子体 invoke 入参与三项标记均命中，路径级共享（同一 taskspace 路径被多体同时引用）不产生串扰 | `agenticx/runtime/team_manager.py` 的 `_build_isolated_session`、`_build_subagent_system_prompt` | 341 至 379（继承段 358 至 373）、400、487 至 550 |
| 冲突语义现状是没有检测：各子体默认共用父工作区（`workspace_dir` 未给时取 base 会话目录）与同 taskspace 路径；`file_write` 直写无文件锁无版本检测（`agenticx/cli/agent_tools.py` 的 `_tool_file_write`）。同一路径被两体写时双方各自 `completed` 且 `output_files` 同列该路径，终文件只有一个胜出者，无冲突错误（探针实测） | `agenticx/runtime/team_manager.py` 的 `_build_isolated_session` 工作区解析；`agenticx/cli/agent_tools.py` 的 `_tool_file_write` | team_manager.py 342 至 349；agent_tools.py 7333 |
| 报告层同路径与真实同路径是两种形状：终文本提及既存文件时，该路径进收尾局部 `produced_files`（`_extract_paths_from_text` 要求路径在磁盘存在）从而进 scratchpad 的产出文件段与摘要正文，但不进 `context.output_files`（`_finalize_output_files` 按 mtime 与可信来源过滤，收尾前已定格）。真实经工具写出的路径则进 `output_files`（可信路径集含 `OK: wrote` 提取行） | `agenticx/runtime/team_manager.py` 的 `_run_subagent` 收尾段、`_finalize_output_files`、`_extract_paths_from_text`、`_merge_output_files` | 1878 至 1905、2216 至 2240、2491 至 2511、2476 至 2490 |
| 首次失败不是终态：`_resolve_max_escalation` 默认 1；首次失败重置 RUNNING 并起重试任务，再次失败超限进入熔断并把说明追加进 `error_text`。`result_summary` 在升级判定前已构建，熔断后不重建（探针实测失败摘要含合成错误、不含 `Circuit-breaker` 字样）。另有磁盘产物捷径：任务期望文件产出且磁盘已有产物可把 FAILED 翻回 COMPLETED，合成任务须避开 `_task_expects_file_output` 关键词表 | `agenticx/runtime/team_manager.py` 的 `_resolve_max_escalation`、`_auto_escalate`、`_task_expects_file_output`、`_build_result_summary` | 110 至 120、2009、2049 至 2058、2092、1984 至 2007、2186 |
| 唯一真实的跨体去重在状态层：`get_status()` 的 archived 与 active 字典合并（active 覆盖 archived 同 id）；`collect_global_statuses` 跨 manager 按 `agent_id` 去重裁决（running/pending 压过非活跃；两者都活跃取 `updated_at` 较新者，`>=` 取后者；都非活跃保留先遇到者），默认按 `owner_session_id` 限域；归档快照以 `replace` 清空重载荷字段、保留摘要与产出清单且是副本对象（探针实测快照非原对象） | `agenticx/runtime/team_manager.py` 的 `get_status`、`collect_global_statuses`、`_archive_context` | 1218、1236 至 1241、230、268 至 278、1411 至 1433 |
| 运行存储在并发写下一致：`SubAgentRunStore` 按存储根取 `threading.RLock`，`open_run`/`update_status`/`close_run` 全程持锁做索引读改写；探针 3 子体并行完成后索引三条均 `completed`。结果文件与运行记录写 `~/.agenticx`（`Path.home()` 基），离线测试必须隔离 HOME | `agenticx/runtime/subagent_runs/store.py` 类 `SubAgentRunStore`；`agenticx/runtime/team_manager.py` 的 `_persist_result_file` | store.py 48 至 69、102、151；team_manager.py 2159 至 2184 |
| `delegate_to_avatar` 是顺序面而非并行面：父轮次内 inline await 分身真实 session 全程，写 `delegation_result::<id>` 并兼容写 `subagent_result::<id>`、追加待注入列表；同一分身已有运行中委派时直接回 `already_running` 不重起。本条只引用其边界不改行为：真并行只在 spawn 面，delegate 调用会整段阻塞父轮次后续工具 | `agenticx/runtime/meta_tools.py` 的 delegate 分支、委派收尾写键段 | 3687、3729 至 3743、2530 至 2540 |
| 现有测试无 ≥2 子体并行收集用例，旧计划目标文件至今不存在：`tests/test_team_manager.py` 8 例覆盖单体收集、并发上限拒绝、跨会话不泄漏、超时钳制；`tests/test_enhanced_spawn.py` 4 例覆盖深度守卫、session 模式与续跑；`tests/test_smoke_subagent_completion.py` 覆盖路径提取与升级纯函数；`tests/ed054_context_inheritance.check.py` 覆盖继承专项。起草时基线复跑（三文件，python3.12，临时 HOME）：22 用例收集，20 passed、2 skipped（skip 为该文件缺 numpy 的两例，在 `tests/ed054_context_inheritance.check.py:436`） | 上列各测试文件 | test_team_manager.py 60、115、204；test_enhanced_spawn.py 31、55；ed054 文件 436 |

结论：自动创建、真并行执行、逐体结果汇总进父会话三件事在现有实现上真实成立且可离线钉死；旧计划未落地的部分就是从未写入的离线测试文件。本条按探针真值补齐该测试文件并修正旧计划两处断言，不新增产品语义。跨智能体聚合结果对象、同文件冲突检测维持缺口登记（第 4 节待决面），落地前禁止在本条内发明聚合 API 或冲突策略冒充「结果合并已实现」。

## 3. In scope / Out of scope

### In scope

- 在 01-runtime 新增 `tests/test_ed014_parallel_merge.py`（文件名沿用旧计划其第 9 节允许面，不另起新名），共 5 个用例（见 5.1 至 5.5）：真并行与逐体收集、部分失败隔离、报告层同路径与状态合并、真实同文件并发写、ED-054 并行继承断言（并入第 1 用例）。
- 修正旧计划两处与真值不符的口径并写进测试：同路径时 `get_status` 的 `output_files` 为空（路径只进 scratchpad 产出段与摘要正文）；等待条件用 sink 计数加任务排空，不用状态轮询终态单条件。
- 交付记录分段记账：五项钉死分项与两项未实现缺口分开写（见第 4 节）。

### Out of scope

- 跨智能体聚合结果对象、等待收集 API（wait/collect 类）、失败总态合成规则（待决面，决策后另立实施条）。
- 同文件冲突检测、文件锁、版本合并、隔离目录策略（wave0 复核明示不强加；本条只钉静默后写者胜出的现状）。
- 父轮次工具串行分发接线 `execute_batches`、并行工具开关默认值变更、`delegate_to_avatar` 顺序语义变更。
- 终态失败摘要的构建时机修正（熔断字样缺失问题，待决面保留）。
- 跨节点并行、真实 LLM 调用、真实 `~/.agenticx` 写入（全程假 LLM 与临时 HOME）。
- ED-054 继承逻辑变更（本条只断言并行下三项继承在每子体成立）；`collect_global_statuses` 都非活跃时「保留先遇到者」不做顺序断言（注册表迭代序依赖插入序，脆弱，见 5.3）。
- 01 树另一暂停任务面（`session_manager`/`server`）与 desktop、enterprise 任何文件。

## 4. 契约引用

实现 C-01（交付记录），字段原样照抄；本条离线合成、无跨端联验，C-02 不触发（现状与验收分账、待决面清单继承旧计划本节，不重复抄录旧计划的 C-02 全文，需要时回看 `2026-12-15-ed-014-parallel-merge.plan.md` 第 4 节）：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-014/<commit>/result.json`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。
- 本条 `reason` 固定六段，分号连接，顺序不变：`parallel_collect=<passed|failed|blocked>`；`partial_failure=<...>`；`same_path_report=<...>`；`same_file_write=<...>`；`aggregate_merge=blocked`；`conflict_detection=blocked`。后两段在本条永远是这两个值。`status` 取值：任一钉死分段为 `failed` 时 `status=failed`；钉死分段全 `passed` 但缺口分段未闭合时 `status` 上限 `blocked`（旧计划口径，本条默认保持，不自行放宽）。
- 现状与验收分账：现状只记录代码事实——spawn 立即返回、并行靠多任务、汇总靠逐体 sink 与 scratchpad 与待注入列表、无聚合对象、无冲突检测。验收只证明上述语义被钉死且可复现；不得把「双体摘要都存在」表述为「已实现结果合并策略」，不得把单体测试绿或委派路径记录挪作并行证据。
- 待决面（不在本条实施）：① 是否立项跨智能体聚合结果面；② 同文件并发写的冲突政策与归属线；③ 全局状态「都非活跃保留先遇到者」裁决是否符合产品预期；④ 终态失败摘要在熔断追加错误前已构建是否修正。
- **D1（划线口径，实施验收时由用户裁决，本条不预设）**：wave0 复核把 014 验收写为「验自动创建、并行及结果汇总，不强加跨节点文件冲突处理」，与旧计划「整条上限 blocked」存在口径差。选项 (a)：用户接受现有逐体汇总语义即满足「结果汇总」，聚合与冲突作为明示缺口另立条目，关账记录改判后 `status` 可记 `passed` 且清单划线（改判须落在主规划关账记录，不是本条自行放宽 C-01）；选项 (b)：维持旧口径，整条保持 `blocked` 直至待决面 ①② 立项落地。本条完成判定只决定钉死分段取值，不决定 D1。

## 5. 改动清单

预期零生产改动。下列代码块是完整测试文件，实施时原样写入 `tests/test_ed014_parallel_merge.py`；若写入后与探针真值冲突（收集数、错误文本、产出形状任一不符），停工回报，禁止改生产代码或放宽断言去对齐。

### 5.0 测试文件基建（假 LLM、等待纪律、两种 sink）

- 位置：新文件 `tests/test_ed014_parallel_merge.py`。导入全部放文件顶部；文件头写明 `Author: Damon Li`。
- 假 LLM 只实现 `invoke`（既有 `tests/test_enhanced_spawn.py` 的 `_LLM` 同形状，证明该面可跑通）；靠消息内容中的任务标记区分个体（并发下工厂调用次序不确定），不靠调用次序。标记全为合成字面量：任务文本只用无空格短句，避开 `_task_expects_file_output` 关键词表全部词条（含后缀类与保存类中文词），且合成失败任务不含绝对路径，防磁盘产物捷径误翻状态。
- 等待纪律（探针教训，必须遵守）：轮询 sink 调用计数到达期望数，再等 `manager._tasks` 排空；禁止以 `get_status` 状态终态作为唯一等待条件（状态先于收尾尾巴翻转）。
- 两种 sink：`_server_sink` 是生产 sink（`server.py:4887` 的 `_on_subagent_summary`）的逐字替身，用于钉死进父会话的待注入列表与聊天条目形状；`_recording_sink` 只记录不写父会话，用于钉死 manager 自身的 scratchpad 产出段（生产 sink 会覆写同名键，故两形状分开钉，不混在一个用例里）。
- 屏障两形态：无工具副作用的用例替换 `dispatch_tool_async` 为 asyncio 屏障（既有 `tests/test_team_manager.py:119` 同锚点，全部在测试进程内 `monkeypatch`）；真实同名写用例用屏障门住后调用原分发执行真写。

### 5.1 真并行与逐体收集（新增用例 1，含生产 sink 形状与 ED-054 并行继承断言）

- 位置：同文件 `test_ed014_parallel_spawn_collects_per_agent_summaries`。
- 改之前：无 ≥2 子体并行收集用例。
- 改之后：同一 manager 顺序 spawn ALPHA、BETA 两体（spawn 本身只注册），分发屏障在两体同框时放行并记 `ok` 与最大并发；等 sink 两次与任务排空后逐体断言：屏障成立且最大并发等于 2；sink 按 `agent_id` 每体恰一次、各自含本名、已完成字样与本标记、不含对方标记；父 scratchpad 两键不同且各自含本名；待注入列表恰 2 条且首行分别为两体的 `[subagent_summary] [名字] (ID: agent) 状态=completed`；「子智能体汇总」聊天条目恰 2 条；完成终态事件按 id 各 1 条；两体 invoke 入参均命中上下文正文标记、父摘要标记与 taskspace 标记（ED-054 并行继承，每体同等继承）。每体 `get_status` 为 `completed`。

### 5.2 部分失败隔离与熔断终态（新增用例 2）

- 位置：同文件 `test_ed014_partial_failure_isolated_and_terminal_after_retry`。
- 改之后：测试内删环境变量 `AGX_SUBAGENT_MAX_ESCALATION` 固定默认升级次数 1。FAIL 标记每次 invoke 抛合成错误，OK 标记正常走工具轮回文。两体同时 spawn 后等 sink 两次。断言：两次 spawn 本身均 `ok=True`；成功体 `completed` 且摘要含成功标记；失败体 `failed`、`error_text` 同时含合成错误标记与 `Circuit-breaker`、摘要含执行失败与合成错误但不含 `Circuit-breaker`（构建时机现状）；sink 按 id 每体恰一次（首次失败尝试不调 sink，钉死提前返回语义）；失败标记的 invoke 次数恰 2（初次加一次重试）。

### 5.3 报告层同路径、单上下文去重、归档保留与全局状态裁决（新增用例 3、4）

- 位置：同文件 `test_ed014_same_output_path_reported_by_both_without_conflict` 与 `test_ed014_merge_helpers_dedup_and_archive_and_global_arbitration`。
- 改之后：(a) 报告层：临时目录预建 `shared.txt`，GAMMA、DELTA 两体最终文本都含其绝对路径（子体不真写它）。断言两体 `completed`、错误为空、两份摘要与两条 manager scratchpad 值都含该路径且含产出文件段、两体 `get_status` 的 `output_files` 均为空列表（按探针真值钉死，与旧计划原断言不同，见第 2 节）、结果文件已落盘。此项钉死「跨体重复报告、无冲突报错、文本路径不进 output_files」。
- (b) 单上下文去重直钉：构造 `SubAgentContext`（artifacts 键两条、`output_files` 含一条重复与一个空串），断言 `_merge_output_files` 回精确的首次出现序并集：artifacts 键在前、output_files 在后、丢空串。
- (c) 归档保留：对同上下文调 `_archive_context`，断言快照四字段已清空而 `result_summary` 与 `output_files` 原样保留、快照对象不是原上下文对象。
- (d) 全局裁决：两个同 `owner_session_id` 的 manager 各塞同 `agent_id` 的合成上下文（RUNNING 且旧时间戳对 COMPLETED 且新时间戳、以 `name` 区分来源），断言 `collect_global_statuses(session_id=...)` 只回该 id 一行且是活跃行；异会话查询无该 id 行。两 manager 收尾必须 `shutdown_now` 注销，避免全局注册表污染相邻用例。

### 5.4 真实同文件并发写现状（新增用例 5）

- 位置：同文件 `test_ed014_same_file_concurrent_writes_last_writer_wins`。
- 改之后：两体首轮都回 `file_write` 工具调用写同一绝对路径（内容分别为本标记头行、8000 字符填充、本标记尾行），分发屏障门住两体同框后调原分发执行真写。断言：屏障最大并发 2；两体均 `completed` 且错误为空、终态事件之外无失败字样；两体 `output_files` 都恰等于该路径的 resolved 形式一条；终文件全文恰等于两份预置全文之一（成员断言，胜出方不预设；若出现两份混合则判定失败停工回报）；sink 每体恰一次。此项只钉静默后写者胜出现状，不冒充冲突处理。

### 5.5 完整测试文件（原样写入，期望值全部独立字面量）

```python
#!/usr/bin/env python3
"""ED-014: parallel spawn, per-agent summaries, same-path and same-file semantics.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.runtime import agent_runtime as runtime_module
from agenticx.runtime.events import EventType
from agenticx.runtime.team_manager import (
    AgentTeamManager,
    SpawnConfig,
    SubAgentContext,
    SubAgentStatus,
)

_SUFFIXES = ("ALPHA", "BETA", "GAMMA", "DELTA", "FAIL", "OK")
_CTX = "ED014-CTX-MARKER"
_PARENT = "ED014-PARENT"
_WS = "ED014-WS"
_BOOM = "ED014-BOOM"


class _Resp:
    def __init__(self, content: str, tool_calls=None) -> None:
        self.content = content
        self.tool_calls = tool_calls or []


def _call(call_id: str, name: str, arguments: dict) -> dict:
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": arguments},
    }


def _new_state(mode: str = "tool") -> dict[str, Any]:
    return {
        "lock": threading.Lock(),
        "counts": {},
        "seen": {"ctx": set(), "parent": set(), "ws": set()},
        "mode": mode,
        "shared_path": "",
        "write_path": "",
    }


def _detect(blob: str) -> str:
    for suffix in _SUFFIXES:
        if f"ED014-{suffix}" in blob:
            return suffix
    return "UNKNOWN"


class _MarkerLLM:
    """Invoke-only fake LLM keyed by the task marker in the prompt blob."""

    def __init__(self, state: dict[str, Any]) -> None:
        self.state = state

    def invoke(self, *args: Any, **_kwargs: Any):
        blob = str(args) + str(_kwargs)
        marker = _detect(blob)
        state = self.state
        with state["lock"]:
            for key, needle in (("ctx", _CTX), ("parent", _PARENT), ("ws", _WS)):
                if needle in blob:
                    state["seen"][key].add(marker)
            state["counts"][marker] = state["counts"].get(marker, 0) + 1
            n = state["counts"][marker]
        if marker == "FAIL":
            raise RuntimeError(_BOOM)
        if n == 1 and state["mode"] == "write":
            content = f"ED014-WRITE-{marker}\n" + ("x" * 8000) + f"\nEND-{marker}"
            return _Resp(
                "need write",
                [
                    _call(
                        f"call-{marker}-w1",
                        "file_write",
                        {"path": state["write_path"], "content": content},
                    )
                ],
            )
        if n == 1:
            return _Resp(
                "need tool",
                [_call(f"call-{marker}-1", "list_files", {"path": ".", "limit": 1})],
            )
        final = f"ED014-DONE-{marker}"
        if state.get("shared_path") and marker in ("GAMMA", "DELTA"):
            final += f" produced {state['shared_path']}"
        return _Resp(final)


def _base(tmp_path: Path) -> StudioSession:
    base = StudioSession(workspace_dir=str(tmp_path))
    base.context_files = {"@file:note": _CTX}
    base.chat_history = [{"role": "user", "content": f"parent asks {_PARENT}"}]
    setattr(base, "taskspaces", [{"path": str(tmp_path), "label": _WS}])
    return base


def _manager(base, state, sink, tmp_path: Path) -> AgentTeamManager:
    return AgentTeamManager(
        llm_factory=lambda: _MarkerLLM(state),
        base_session=base,
        summary_sink=sink,
        spawn_config=SpawnConfig(max_concurrent=4, mode="run", cleanup="keep"),
    )


def _server_sink(base: StudioSession, calls: list):
    """Verbatim test double of the production sink in agenticx/studio/server.py."""

    async def sink(summary: str, context) -> None:
        aid = context.agent_id
        name = context.name
        status = context.status.value
        calls.append({"agent_id": aid, "name": name, "status": status, "summary": summary})
        pending = base.scratchpad.get("__pending_subagent_summaries__", [])
        if not isinstance(pending, list):
            pending = []
        pending.append(f"[subagent_summary] [{name}] (ID: {aid}) 状态={status}\n{summary}")
        base.scratchpad["__pending_subagent_summaries__"] = pending[-50:]
        base.chat_history.append(
            {
                "role": "assistant",
                "content": f"子智能体汇总:\n[{name}] (ID: {aid}) 状态={status}\n{summary}",
            }
        )
        base.scratchpad[f"subagent_result::{aid}"] = (
            f"[{name}] 状态={status}, 摘要: {(summary or '(无)')[:500]}"
        )

    return sink


def _recording_sink(calls: list):
    async def sink(summary: str, context) -> None:
        calls.append(
            {
                "agent_id": context.agent_id,
                "name": context.name,
                "status": context.status.value,
                "summary": summary,
            }
        )

    return sink


async def _wait_sink(calls: list, expected: int, timeout: float = 20.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if len(calls) >= expected:
            return True
        await asyncio.sleep(0.05)
    return False


async def _wait_tasks(manager: AgentTeamManager, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while manager._tasks and time.time() < deadline:
        await asyncio.sleep(0.05)


def _barrier_dispatch(rec: dict, parties: int):
    async def dispatch(*_args: Any, **_kwargs: Any) -> str:
        if rec["event"] is None:
            rec["event"] = asyncio.Event()
        rec["entered"] += 1
        rec["current"] += 1
        rec["max"] = max(rec["max"], rec["current"])
        if rec["entered"] >= parties:
            rec["ok"] = True
            rec["event"].set()
        try:
            await asyncio.wait_for(rec["event"].wait(), timeout=4)
        except asyncio.TimeoutError:
            pass
        await asyncio.sleep(0.05)
        rec["current"] -= 1
        return "ok"

    return dispatch


def test_ed014_parallel_spawn_collects_per_agent_summaries(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base = _base(tmp_path)
    state = _new_state()
    calls: list = []
    events: list = []

    async def _emit(event) -> None:
        events.append(event)

    rec: dict[str, Any] = {"entered": 0, "current": 0, "max": 0, "ok": False, "event": None}
    monkeypatch.setattr(runtime_module, "dispatch_tool_async", _barrier_dispatch(rec, 2))

    async def _run() -> None:
        manager = AgentTeamManager(
            llm_factory=lambda: _MarkerLLM(state),
            base_session=base,
            event_emitter=_emit,
            summary_sink=_server_sink(base, calls),
            spawn_config=SpawnConfig(max_concurrent=4, mode="run", cleanup="keep"),
        )
        ra = await manager.spawn_subagent(
            name="PA", role="worker", task="ED014-ALPHA first task"
        )
        rb = await manager.spawn_subagent(
            name="PB", role="worker", task="ED014-BETA second task"
        )
        assert ra["ok"] is True and rb["ok"] is True
        assert await _wait_sink(calls, 2, timeout=20)
        await _wait_tasks(manager)
        assert rec["ok"] is True
        assert rec["max"] == 2
        assert rec["entered"] == 2
        by_id = {c["agent_id"]: c for c in calls}
        assert set(by_id) == {ra["agent_id"], rb["agent_id"]}
        assert Counter(c["agent_id"] for c in calls) == {
            ra["agent_id"]: 1,
            rb["agent_id"]: 1,
        }
        assert "已完成" in by_id[ra["agent_id"]]["summary"]
        assert "ED014-DONE-ALPHA" in by_id[ra["agent_id"]]["summary"]
        assert "ED014-DONE-BETA" not in by_id[ra["agent_id"]]["summary"]
        assert "已完成" in by_id[rb["agent_id"]]["summary"]
        assert "ED014-DONE-BETA" in by_id[rb["agent_id"]]["summary"]
        assert "ED014-DONE-ALPHA" not in by_id[rb["agent_id"]]["summary"]
        key_a = f"subagent_result::{ra['agent_id']}"
        key_b = f"subagent_result::{rb['agent_id']}"
        assert key_a != key_b
        assert "PA" in str(base.scratchpad.get(key_a, ""))
        assert "PB" in str(base.scratchpad.get(key_b, ""))
        pending = base.scratchpad.get("__pending_subagent_summaries__", [])
        assert len(pending) == 2
        first_lines = {str(p).splitlines()[0] for p in pending}
        assert first_lines == {
            f"[subagent_summary] [PA] (ID: {ra['agent_id']}) 状态=completed",
            f"[subagent_summary] [PB] (ID: {rb['agent_id']}) 状态=completed",
        }
        hist = [
            m.get("content", "")
            for m in base.chat_history
            if "子智能体汇总" in str(m.get("content", ""))
        ]
        assert len(hist) == 2
        completed = [
            e.data.get("agent_id")
            for e in events
            if getattr(e, "type", "") == EventType.SUBAGENT_COMPLETED.value
        ]
        assert Counter(completed) == {ra["agent_id"]: 1, rb["agent_id"]: 1}
        assert manager.get_status(ra["agent_id"])["subagent"]["status"] == "completed"
        assert manager.get_status(rb["agent_id"])["subagent"]["status"] == "completed"
        for seen_key in ("ctx", "parent", "ws"):
            assert {"ALPHA", "BETA"} <= state["seen"][seen_key]
        manager.shutdown_now()

    asyncio.run(_run())


def test_ed014_partial_failure_isolated_and_terminal_after_retry(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("AGX_SUBAGENT_MAX_ESCALATION", raising=False)
    base = _base(tmp_path)
    state = _new_state()
    calls: list = []

    async def _run() -> None:
        manager = _manager(base, state, _recording_sink(calls), tmp_path)
        r_fail = await manager.spawn_subagent(
            name="PFail", role="worker", task="ED014-FAIL doomed task"
        )
        r_ok = await manager.spawn_subagent(
            name="POk", role="worker", task="ED014-OK benign task"
        )
        assert r_fail["ok"] is True and r_ok["ok"] is True
        assert await _wait_sink(calls, 2, timeout=30)
        await _wait_tasks(manager)
        st_fail = manager.get_status(r_fail["agent_id"])["subagent"]
        st_ok = manager.get_status(r_ok["agent_id"])["subagent"]
        assert st_fail["status"] == "failed"
        assert _BOOM in (st_fail.get("error_text") or "")
        assert "Circuit-breaker" in (st_fail.get("error_text") or "")
        assert "执行失败" in (st_fail.get("result_summary") or "")
        assert _BOOM in (st_fail.get("result_summary") or "")
        assert "Circuit-breaker" not in (st_fail.get("result_summary") or "")
        assert st_ok["status"] == "completed"
        assert "ED014-DONE-OK" in (st_ok.get("result_summary") or "")
        assert Counter(c["agent_id"] for c in calls) == {
            r_fail["agent_id"]: 1,
            r_ok["agent_id"]: 1,
        }
        assert state["counts"].get("FAIL") == 2
        manager.shutdown_now()

    asyncio.run(_run())


def test_ed014_same_output_path_reported_by_both_without_conflict(tmp_path: Path) -> None:
    shared = tmp_path / "shared.txt"
    shared.write_text("ED014-SHARED\n", encoding="utf-8")
    base = _base(tmp_path)
    state = _new_state()
    state["shared_path"] = str(shared)
    calls: list = []

    async def _run() -> None:
        manager = _manager(base, state, _recording_sink(calls), tmp_path)
        ids = {}
        for suffix in ("GAMMA", "DELTA"):
            result = await manager.spawn_subagent(
                name=f"P{suffix}", role="worker", task=f"ED014-{suffix} mention task"
            )
            assert result["ok"] is True
            ids[suffix] = result["agent_id"]
        assert await _wait_sink(calls, 2, timeout=20)
        await _wait_tasks(manager)
        for suffix, aid in ids.items():
            row = manager.get_status(aid)["subagent"]
            assert row["status"] == "completed"
            assert row.get("error_text", "") == ""
            assert str(shared) in (row.get("result_summary") or "")
            assert row.get("output_files") == []
            scratch = str(base.scratchpad.get(f"subagent_result::{aid}", ""))
            assert str(shared) in scratch
            assert "产出文件" in scratch
            assert row.get("result_file") and Path(row["result_file"]).exists()
        manager.shutdown_now()

    asyncio.run(_run())


def test_ed014_merge_helpers_dedup_and_archive_and_global_arbitration(
    tmp_path: Path,
) -> None:
    manager = AgentTeamManager(
        llm_factory=lambda: _MarkerLLM(_new_state()), base_session=_base(tmp_path)
    )
    ctx = SubAgentContext(
        agent_id="sa-help1",
        name="Helper",
        role="worker",
        task="t",
        status=SubAgentStatus.COMPLETED,
        result_summary="SUMMARY",
        output_files=["/x/b.txt", "", "/x/c.txt"],
        artifacts={Path("/x/a.txt"): "1", Path("/x/b.txt"): "2"},
    )
    try:
        assert manager._merge_output_files(ctx) == ["/x/a.txt", "/x/b.txt", "/x/c.txt"]
        ctx.agent_messages = [{"role": "user", "content": "x"}]
        ctx.context_files = {"k": "v"}
        ctx.attachments = {"a": "b"}
        manager._archive_context(ctx)
        snap = manager._archived_agents["sa-help1"]
        assert snap.agent_messages == []
        assert snap.artifacts == {}
        assert snap.context_files == {}
        assert snap.attachments == {}
        assert snap.result_summary == "SUMMARY"
        assert snap.output_files == ["/x/b.txt", "", "/x/c.txt"]
        assert snap is not ctx
    finally:
        manager.shutdown_now()

    async def _run() -> None:
        m_running = AgentTeamManager(
            llm_factory=lambda: _MarkerLLM(_new_state()),
            base_session=_base(tmp_path),
            owner_session_id="sess-ed014",
        )
        m_done = AgentTeamManager(
            llm_factory=lambda: _MarkerLLM(_new_state()),
            base_session=_base(tmp_path),
            owner_session_id="sess-ed014",
        )
        try:
            running_ctx = SubAgentContext(
                agent_id="sa-dup1",
                name="RunnerOld",
                role="worker",
                task="t",
                status=SubAgentStatus.RUNNING,
                updated_at=1000.0,
            )
            done_ctx = SubAgentContext(
                agent_id="sa-dup1",
                name="DoneNew",
                role="worker",
                task="t",
                status=SubAgentStatus.COMPLETED,
                updated_at=2000.0,
            )
            m_running._agents["sa-dup1"] = running_ctx
            m_done._agents["sa-dup1"] = done_ctx
            rows = [
                r
                for r in AgentTeamManager.collect_global_statuses(session_id="sess-ed014")
                if r.get("agent_id") == "sa-dup1"
            ]
            assert len(rows) == 1
            assert rows[0]["name"] == "RunnerOld"
            assert rows[0]["status"] == "running"
            other = [
                r
                for r in AgentTeamManager.collect_global_statuses(session_id="sess-other")
                if r.get("agent_id") == "sa-dup1"
            ]
            assert other == []
        finally:
            m_running.shutdown_now()
            m_done.shutdown_now()

    asyncio.run(_run())


def test_ed014_same_file_concurrent_writes_last_writer_wins(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    write_path = str(tmp_path / "race.txt")
    state = _new_state(mode="write")
    state["write_path"] = write_path
    base = _base(tmp_path)
    calls: list = []
    original_dispatch = runtime_module.dispatch_tool_async
    rec: dict[str, Any] = {"entered": 0, "current": 0, "max": 0, "event": None}

    async def gated_dispatch(*args: Any, **kwargs: Any):
        if rec["event"] is None:
            rec["event"] = asyncio.Event()
        rec["entered"] += 1
        rec["current"] += 1
        rec["max"] = max(rec["max"], rec["current"])
        if rec["entered"] >= 2:
            rec["event"].set()
        try:
            await asyncio.wait_for(rec["event"].wait(), timeout=5)
        except asyncio.TimeoutError:
            pass
        try:
            return await original_dispatch(*args, **kwargs)
        finally:
            rec["current"] -= 1

    monkeypatch.setattr(runtime_module, "dispatch_tool_async", gated_dispatch)

    async def _run() -> None:
        manager = _manager(base, state, _recording_sink(calls), tmp_path)
        ids = {}
        for suffix in ("ALPHA", "BETA"):
            result = await manager.spawn_subagent(
                name=f"W{suffix}", role="worker", task=f"ED014-{suffix} write task"
            )
            assert result["ok"] is True
            ids[suffix] = result["agent_id"]
        assert await _wait_sink(calls, 2, timeout=30)
        await _wait_tasks(manager)
        assert rec["entered"] == 2
        assert rec["max"] == 2
        expected_path = str(Path(write_path).resolve())
        for aid in ids.values():
            row = manager.get_status(aid)["subagent"]
            assert row["status"] == "completed"
            assert row.get("error_text", "") == ""
            assert row.get("output_files") == [expected_path]
        alpha_full = "ED014-WRITE-ALPHA\n" + ("x" * 8000) + "\nEND-ALPHA"
        beta_full = "ED014-WRITE-BETA\n" + ("x" * 8000) + "\nEND-BETA"
        content = Path(write_path).read_text(encoding="utf-8")
        assert content in (alpha_full, beta_full)
        assert Counter(c["agent_id"] for c in calls) == {
            ids["ALPHA"]: 1,
            ids["BETA"]: 1,
        }
        manager.shutdown_now()

    asyncio.run(_run())
```

### 5.6 生产路径保持原样（零生产改动）

- 不修改 `agenticx/runtime/team_manager.py`、`agenticx/runtime/meta_tools.py`、`agenticx/runtime/agent_runtime.py`、`agenticx/runtime/tool_orchestrator.py`、`agenticx/studio/server.py`、`agenticx/cli/agent_tools.py`、`agenticx/runtime/subagent_runs/store.py` 任何符号。
- 改之后仍是现状：spawn 即返回、汇总逐体、冲突无检测、失败摘要不含熔断字样。本条不增加参数、不接线 `execute_batches`、不改并发上限默认值。
- 断言不符时停工并回报。禁止为了让断言变绿去改上述生产文件，禁止放宽屏障等待（4 秒与 5 秒超时只记失败不死等）、禁止改名、禁止移动到其他目录。

## 6. FR / NFR / AC

- **FR-1**：WHEN 同一 manager 并发 spawn 两个子智能体，THEN 两体真正并行执行（分发屏障同框放行、最大并发等于 2）且逐体 sink、父 scratchpad 条目、待注入列表条目、汇总聊天条目、完成终态事件按 `agent_id` 各恰一次且互不串扰。
  - AC-1.1：`tests/test_ed014_parallel_merge.py::test_ed014_parallel_spawn_collects_per_agent_summaries` 以屏障记录断言 `ok` 为真、最大并发与进入数等于 2，以独立字面量断言双份摘要各含本名、本完成标记与「已完成」且不含对方标记，并断言待注入列表、聊天条目与终态事件的逐体计数。
- **FR-2**：WHEN 一个子智能体合成失败、另一个成功，THEN 失败体走完一次重试后熔断终态、成功体不受传染照常完成，且失败不抛回 spawn 调用方。
  - AC-2.1：`tests/test_ed014_parallel_merge.py::test_ed014_partial_failure_isolated_and_terminal_after_retry` 断言失败体 `failed` 且错误文本同含 `ED014-BOOM` 与 `Circuit-breaker`、摘要含执行失败但不含熔断字样、失败 invoke 次数恰 2、sink 按 id 每体恰一次。
- **FR-3**：WHEN 两子智能体报告同一既存路径，THEN 两体保持完成态且各自摘要与 scratchpad 产出段列该路径、无冲突报错，但 `output_files` 为空；单上下文文件清单按首次出现序去重并丢空串。
  - AC-3.1：`tests/test_ed014_same_output_path_reported_by_both_without_conflict` 断言双体完成、双摘要双 scratchpad 含共享路径与产出文件段、双 `output_files` 等于空列表。
  - AC-3.2：`tests/test_ed014_merge_helpers_dedup_and_archive_and_global_arbitration` 的直钉部分断言合并结果恰为三条路径的精确列表。
- **FR-4**：WHEN 子智能体完成归档后查状态、以及同 `agent_id` 出现在两个 manager，THEN 归档快照清空重载荷字段而保留摘要与产出清单且为副本对象、全局收集只回一行且活跃行压过完成行、异会话限域不命中。
  - AC-4.1：`tests/test_ed014_parallel_merge.py::test_ed014_merge_helpers_dedup_and_archive_and_global_arbitration` 断言快照四字段为空、摘要与产出清单原样、快照不是原对象，并断言同 id 过滤后恰一行且名字为活跃行来源名。
- **FR-5**：WHEN 两子智能体经真派发并发写同一文件，THEN 两体均完成无错误、双方 `output_files` 同列 resolved 路径、终文件恰等于两份预置全文之一（后写者胜出现状，无冲突报错）。
  - AC-5.1：`tests/test_ed014_same_file_concurrent_writes_last_writer_wins` 以成员断言钉死终文件属于两份全文、双 completed、双产出列表恰一条 resolved 路径、屏障最大并发等于 2。
- **FR-6**：WHEN 并行spawn多个子智能体，THEN 每个子体的提示入参同等包含父上下文正文、父对话摘要与 taskspace 路径标记（ED-054 继承在并行下对每子体成立）。
  - AC-6.1：`tests/test_ed014_parallel_merge.py::test_ed014_parallel_spawn_collects_per_agent_summaries` 断言三类标记的命中集合均包含 ALPHA 与 BETA 两体。
- **NFR-1**：不发明合并面：本条零生产改动、不新增聚合或冲突接口；「结果合并」只能按第 4 节待决面与 D1 记账，不得越级表述。
  - AC-NFR1.1：在 01-runtime 根目录执行 `git diff --name-only` 与 `git status --short -- tests/test_ed014_parallel_merge.py`，产品改动只有该一个新文件，没有依赖清单变更。
- **NFR-2**：离线合成隔离：假 LLM 与屏障替身全程离线，HOME 指向临时目录，不连真实 provider、不写真实家目录运行记录、不启服务、无必测跳过。
  - AC-NFR2.1：完成判定命令输出含 `17 passed` 且不含 `skipped`；在 01-runtime 根目录执行 `rg -n "socket|urllib|requests\\.|https://" tests/test_ed014_parallel_merge.py` 退出码为 1。

## 7. 测试命令

运行前准备：在 01-runtime 仓库根目录执行（`feat/ed-runtime` 工作树，实施时该树生产基线须含本计划考证提交 `83ef89811a056dfaccfb8cdef1c93047755cd077`）。解释器用本机既有 `python3.12`（起草基线命令同款），无需装依赖、无需启服务。不要在 `07-integration` 里创建这个测试文件。HOME 隔离是因为子智能体收尾写 `~/.agenticx` 下结果文件与运行记录（见第 2 节运行存储行）；ED-054 专项文件不在判定命令内（其两例在 python3.12 下因缺 numpy 跳过，非本条必测），实施后可另跑 `tests/ed054_context_inheritance.check.py` 作回归参考，跳过两例属已知环境项。

```bash
TMPHOME=$(mktemp -d) || exit 2; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi' EXIT; test -d "$TMPHOME" || exit 2; HOME="$TMPHOME" PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PWD" python3.12 -m pytest -o addopts='' tests/test_ed014_parallel_merge.py tests/test_team_manager.py tests/test_enhanced_spawn.py -q -p no:cacheprovider
```

期望退出码 0，输出 `17 passed`（新增 5 例加既有 12 例），无 `skipped`。

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi' EXIT; test -d "$TMPHOME" || exit 2; HOME="$TMPHOME" PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PWD" python3.12 -m pytest -o addopts='' tests/test_ed014_parallel_merge.py tests/test_team_manager.py tests/test_enhanced_spawn.py -q -p no:cacheprovider`
- 说明：在 01-runtime 仓库根目录执行。退出码为 0、输出为 17 通过且无跳过，表示四项钉死分项（并行收集、部分失败、报告层同路径与状态合并、同文件写现状）与 ED-054 并行断言成立，C-01 的 `reason` 前四段记 `passed`；同一份 `reason` 的尾两段必须仍是 `aggregate_merge=blocked;conflict_detection=blocked`，`status` 上限仍是 `blocked`（除非用户在验收时按 D1 选项 (a) 改判，则在关账记录里写清改判依据与缺口保留）。收集数不是 17 或输出含 `skipped`，钉死分段记 `blocked`。断言不符记 `failed` 并按 5.6 节停工。退出码为 0 不表示清单项可自行划掉；划线由 D1 裁决决定。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 01-runtime 的 `tests/test_ed014_parallel_merge.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 01-runtime，路径相对该仓库根：

```text
tests/test_ed014_parallel_merge.py
```

- 不得碰的文件或函数：全部生产代码——`agenticx/runtime/team_manager.py` 的 `spawn_subagent`、`_run_subagent`、`_auto_escalate`、`_build_result_summary`、`_merge_output_files`、`_finalize_output_files`、`_archive_context`、`collect_global_statuses`，`agenticx/runtime/meta_tools.py` 的 spawn/delegate/query 分发，`agenticx/runtime/agent_runtime.py` 的分发主循环与并行开关，`agenticx/runtime/tool_orchestrator.py` 的 `execute_batches`，`agenticx/studio/server.py` 的 `_on_subagent_summary` 与回合边界注入，`agenticx/cli/agent_tools.py` 的 `_tool_file_write`，`agenticx/runtime/subagent_runs/store.py` 全部；01 树另一暂停任务的 `session_manager`/`server` 面；`desktop/` 与 `enterprise/` 全部文件；既有测试 `tests/test_team_manager.py`、`tests/test_enhanced_spawn.py`、`tests/ed054_context_inheritance.check.py`（只读引用，不改）；旧计划文件 `2026-12-15-ed-014-parallel-merge.plan.md`（只读引用）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 协调方裁决（ED-014 跟进，2026-12-16）

- D1 划线口径取选项 (a)：现有逐体汇总语义（收尾写父 scratchpad + summary_sink 逐体恰一次 + 下一轮次回合边界 system 注入）即满足「结果汇总」；不要求跨体聚合对象。依据 wave0 复核「不强加跨节点文件冲突处理」。
- 冲突检测/文件锁、聚合 wait-collect API、父轮次 execute_batches 接线、失败摘要构建时机：全部单列后续缺口，不挡本条划线。
- 同文件并发写静默后写者胜出为现状钉死行为，测试按计划修正后的断言口径（output_files 同路径为 []、sink 计数等待纪律）执行。
