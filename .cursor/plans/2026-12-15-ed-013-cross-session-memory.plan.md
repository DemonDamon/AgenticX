# ED-013 跨会话记忆管理与作用域核对

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 实施树 `01-runtime` 分支 `feat/ed-runtime`，提交 `0a3d317ae`（ED-012 已合入），2026-12-15；本文件位于 07-integration 的 `pending/`。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在不触碰任何真实记忆与会话前提下，以临时目录合成记忆逐项钉住四件互不冒充的事：长期记忆的**管理**（`MEMORY.md`/`USER.md`/每日文件的写入、清洗、分节与条目编辑，断言落在文件与条目结构本身）、**作用域划分**（全局/分身/群聊主体的解析与召回过滤）、**跨会话召回**（新会话凭共享工作区文件块与主体过滤命中旧笔记）、轮次归档的同会话作用域，并与 ED-012 的单会话压缩（`[session_memory]` 前缀、不写任何记忆存储）严格分开——召回成功不证明管理成立，管理断言不借召回通过，云端托管记忆一致性无服务证据前只记 blocked。

## 2. 根因与证据

对应主规划 G-02，波次 W2（WT01 009–015）。口径以 `wave0/01-review.md` 第 12 行优先：**012、013 分别核对层级定义和跨会话记忆管理、作用域隔离；召回成功不代表管理与隔离通过**。`01.md` 第 18 行（ED-013 行）把本地长期记忆实现与云端托管链路并列登记；本规划只处理本地正常离线路径，云端挂载一致性维持 blocked（D1）。

四概念先划清，后文断言不跨界冒充：

- **长期记忆管理**：`loader.py` 的文件级写入与条目编辑（追加、清洗拒绝、分节插入、条目读/改/删）。成立标准是文件内容与条目结构精确值，与检索无关。
- **作用域划分**：主体解析（meta/avatar/group → 工作区目录）与召回前的行级过滤。过滤有一处不对称：仅全局根下的 `USER.md` 入选，主体根下的 `USER.md` 被剔除（`recall.py` `_filter_workspace_rows_for_subject` 既定行为，本规划只钉现行语义，产品意图归 D3）。
- **跨会话召回**：工作区 Markdown 切块进共享 SQLite 索引后，在**新会话**（不同 `session_id`、同主体）仍可命中——这是文件块路径的性质；轮次表（turns）则不同：生产注入按当前 `session_id` 作用域检索，归档于他会话的轮次在该作用域下不可见（见下表 turn 行），不得以轮次命中宣称跨会话贯通。
- **单会话压缩**：ED-012 的 compaction 抽取前缀只活在同一会话的上下文消息内（`compactor.py` 拼装段），不写 `MEMORY.md`、不写 turns 表；`TurnArchiveHook.on_compaction` 仅置 `_recall_boost_pending` 标志。它与本规划的管理/召回链无写入关系，本规划不重复其断言。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 管理写入已实现：`append_long_term_memory` 先经 `_sanitize_memory_note` 清洗（折叠空白、>400 字符或命中噪音模式返回 None 且不写文件），无文件时以 `MEMORY_TEMPLATE`（首行 `# MEMORY.md - Long-Term Anchors`，含 `## User Anchors`/`## Agent Notes` 两节）建档；无 section 时在文件尾以 `- {note}` 追加，有 section 时插入该 `##` 节末尾（节不存在则新建于文件尾） | `agenticx/workspace/loader.py` `append_long_term_memory`、`_sanitize_memory_note`、`MEMORY_TEMPLATE` | 164-205、148-161、83-93 |
| 全局偏好写入已实现：`append_user_global_preference` 把清洗后的笔记作为缩进子项插入全局 `USER.md` 的 `- Preferences:` 块末尾，块不存在时连块新建；文件缺失时先以 `USER_TEMPLATE` 建档 | `agenticx/workspace/loader.py` `append_user_global_preference`、`USER_TEMPLATE` | 445-481、59-66 |
| 每日记忆不对称：`append_daily_memory` 在当日文件不存在时直接返回不建档（与长期记忆建档不同），存在时以 `\n  - {note}\n` 追加 | `agenticx/workspace/loader.py` `append_daily_memory` | 122-130 |
| 条目管理已实现：`read_memory_entries` 按节返回顶层条目（`section/index/text/line/children`，`index` 为节内 0 基序号，`line` 为 1 基行号），缩进子项归入 `children`；`update_memory_entry`/`delete_memory_entry(_ies)` 按节+序号改写或删除并保留节标题 | `agenticx/workspace/loader.py` `read_memory_entries`、`update_memory_entry`、`delete_memory_entry`、`delete_memory_entries` | 637-683、758 起、783 起、792 起 |
| 主体作用域解析已实现：meta→全局工作区；group→`ensure_group_workspace` 懒建的 `groups/<gid>/workspace`（自带群版 `MEMORY.md` 模板）；avatar→注册表配置的 `workspace_dir` 或默认 `avatars/<aid>/workspace`。`load_subject_workspace_context` 返回全局 `USER.md`（`global_user`）加主体自己的 `identity/soul/memory/daily_memory` 及双根目录与 `is_meta_subject` 标记——真实实现无用例直测（`test_prompt_token_diet.py` 仅 mock 它） | `agenticx/workspace/loader.py` `resolve_subject_workspace_dir`、`ensure_group_workspace`、`load_subject_workspace_context` | 384-404、407-441、565-597 |
| 召回过滤的作用域不对称可直测：`_filter_workspace_rows_for_subject` 保留两根内行、但 `USER.md` 仅全局根入选，主体根 `USER.md` 与两根外路径、空路径行一律剔除；现仅经 `search_memory_for_chat` 间接覆盖异主体泄漏一例，直测无用例 | `agenticx/memory/recall.py` `_filter_workspace_rows_for_subject`、`_path_under_workspace_roots` | 17-57 |
| 跨会话召回的实际入口：`search_memory_for_chat` 先索引全局与当前主体工作区（`index_workspace_sync` 目标固定为 `MEMORY.md/IDENTITY.md/USER.md/SOUL.md` 与 `memory/*.md`，按内容哈希增量），再过滤、再按配置并入 turns 与 graph；无 `session_id` 约束作用于文件块——新会话同主体即可命中旧笔记 | `agenticx/memory/recall.py` `search_memory_for_chat`；`agenticx/memory/workspace_memory.py` `index_workspace_sync`、`_index_file_if_changed` | recall.py 177-277；workspace_memory.py 206-229、396-442 |
| 轮次归档是同会话作用域：`archive_turn_sync` 以 `sha256("{session_id}:{body}")` 前 16 位为 `content_hash`（同会话同文判重、异会话同文不判重）；`search_turns_sync` 传 `session_id` 时只搜该会话、不传搜全表；生产注入 `_build_memory_recall_context` 传入当前会话 id，故他会话轮次在生产路径不可见——以上三点现仅同会话用例覆盖（`test_recall_with_turns.py` 归档与召回同用 `sess-recall`） | `agenticx/memory/workspace_memory.py` `archive_turn_sync`、`search_turns_sync`；`agenticx/runtime/prompts/meta_agent.py` `_build_memory_recall_context`（查询取最近 5 条用户消息、召回行截断与 500 字符总预算） | workspace_memory.py 270-346；meta_agent.py 398-479 |
| 轮次归档的生产写入点与压缩只置标志：`TurnArchiveHook.on_agent_end` 在启用且配置达标时把尾部用户/助手对（`[user] …\n[assistant] …`，最小字符数与最多对数由配置定）异步归档，进程内哈希集防本进程重复；`on_compaction` 仅在会话对象上置 `_recall_boost_pending=True`，不写任何存储 | `agenticx/runtime/hooks/turn_archive_hook.py` `TurnArchiveHook` | 39-144 |
| 工具层入口已实现且有作用域路由：`memory_append` 的 `scope=subject` 写当前主体 `MEMORY.md`、`scope=user_global` 且 `target=long_term` 写全局 `USER.md`，确认门拒绝时不写并返回取消文案，写后对相关工作区增量索引；`memory_search` 经 `search_memory_for_chat` 按会话主体检索、无命中返回固定字面 `No memory matches.` | `agenticx/cli/agent_tools.py` `_tool_memory_append`、`_tool_memory_search` | 9752-9800 区段、10431-10468 区段 |
| 云端托管记忆是独立链路：`memory_mount.py` 以 CAS 同步挂载、只读挂载不回写、冲突保留远端并另存 `.conflict-<session>`——与本地文件加索引的语义不同，本规划无服务、无凭据，记 blocked 不下结论 | `agenticx/managed/memory_mount.py` 模块头与挂载常量 | 1-35 区段 |
| 既有覆盖的边界：分节写入仅在 forget 冒烟中作 setup 用过一次、条目读/改/删在 `test_workspace_memory_entries.py` 以手工文件覆盖、不经 append 路径；清洗拒绝（空/>400/噪音）与全局偏好子项插入位置无直测；主体上下文真实加载与行级过滤直测无用例；轮次跨会话作用域与注入不可见无用例；管理编辑后重索引的新旧词替换无用例（增量索引本身在 `test_workspace_memory.py` 已覆盖） | `tests/test_workspace_memory_entries.py`、`tests/test_smoke_memory_forget.py`、`tests/test_workspace_memory_turns.py`、`tests/test_recall_with_turns.py`、`tests/test_smoke_turn_archive_e2e.py` 全部用例 | 见左 |

## 3. In scope / Out of scope

### In scope

- 纯合成离线层（见 5.1）：在 01-runtime 新增 `tests/test_ed013_cross_session_memory.py`，以每用例独立的临时根合成工作区（全局/分身甲/分身乙/群聊四根，文件与笔记均为虚构字面）钉住：管理写入的建档/清洗拒绝/分节插入/全局偏好插入精确位置（FR-1）；主体上下文加载与行级过滤的作用域精确结果（FR-2）；新会话召回旧笔记的跨会话成立与异主体零命中、轮次同会话作用域三态（FR-3）；管理编辑后重索引的词替换新鲜度（FR-4）。全部断言的期望值由夹具字面独立给出，不调用被测函数反推期望。

### Out of scope

- 不验云端托管记忆（`managed/memory_mount.py` 的挂载/CAS/冲突处置）与本地语义一致性——无服务与凭据，记 blocked（D1）；不以本地合成结果外推云端。
- 不判轮次应否跨会话可见、全局 `MEMORY.md` 对分身主体是否应可见、主体根 `USER.md` 剔除是否合意等产品意图（D2/D3 只登记现行语义并钉住，不宣称合意）；收藏（favorites）的全局注入路径不在本规划。
- 不重复 ED-012 的单会话压缩断言（`[session_memory]` 前缀、配对、抽取计数）；不把 compaction flush、hierarchical 框架分类计入本规划证据。
- 不改清洗阈值、节结构、过滤规则、索引目标清单、轮次作用域等任何既有语义；红测命中时只停报，不预授权生产修复（见第 9 节）。

## 4. 契约引用

实现主规划 **C-01** 的证据侧要求（字段与状态原样照抄；本规划只有离线层，离线全绿即完成上限，云端一致性与 D2/D3 产品意图未裁决前记 blocked）：记录 `.rdflow/local/enterprise-delivery/ED-013/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`。

只读引用既有字段与状态名，不新增：节名 `## User Anchors`/`## Agent Notes`/`- Preferences:`、条目键 `section/index/text/line/children`、上下文键 `global_user/identity/soul/memory/daily_memory/workspace_dir/global_workspace_dir/subject_label/is_meta_subject`、工具返回字面 `No memory matches.` 与 `OK: appended to {target} (scope={scope})`、环境变量 `AGX_TURN_ARCHIVE_ENABLED`。**C-02、C-03 不在本规划**。

## 5. 改动清单

### 5.1 合成离线层：新增 `tests/test_ed013_cross_session_memory.py`

- 位置：新文件（01-runtime）。纪律与 ED-012 同构：模块顶层不写环境、不建临时根（隔离靠命令外层临时 `HOME`/`AGX_HOME` + 各用例 `monkeypatch`/`tmp_path`），合成笔记一律虚构字面（唯一词用无语义合成串如 `zxqalpha7`，避免与真实记忆混淆）。所有期望值写成字面常量；禁止导入 `MEMORY_TEMPLATE`/`USER_TEMPLATE` 或调用 `_filter_workspace_rows_for_subject`、`_sanitize_memory_note`、`read_memory_entries` 来计算期望（从文件读回文本后与字面比对允许）。
- 切片一 `test_append_sanitizes_sections_and_rejects_noise`（管理直测，FR-1）：在临时主体根上直调 `append_long_term_memory`——(a) 根内无 `MEMORY.md` 时追加 `"  zxalpha7   note\nsecond line "`，断言建档后首行为字面 `# MEMORY.md - Long-Term Anchors`、含 `## User Anchors` 与 `## Agent Notes` 两节，且恰有一行 `- zxalpha7 note second line`（清洗后单行）；(b) 先以字面文件预置含 `## Notes` 与 `## Plans` 两节的 `MEMORY.md`，分别以 `section="Notes"` 追加两条、再以 `section="Plans"` 追加一条，断言两节下条目文本与顺序逐字等于字面清单（按行过滤 `- ` 条目后精确比对，不经 `read_memory_entries`）；(c) 对同一预置文件字节串分别追加空串、401 字符串与含 `<think>` 的串（均为清洗拒绝类），断言每次后文件字节与追加前逐字不变；(d) 每日文件：无当日文件时 `append_daily_memory` 不创建任何文件；以字面模板行建当日文件后追加一条，断言末行恰为 `  - zxday9 daily note`。构造数据全部为上述字面文件与笔记。
- 切片二 `test_user_global_preference_inserts_under_preferences`（管理直测，FR-1）：以字面预置全局 `USER.md`（含 `- Preferences:` 及两个既有缩进子项），在临时 `HOME`/`AGX_HOME` 下经既有重定向方式（`monkeypatch` 指向 `agenticx.workspace.loader.resolve_workspace_dir` 返回该根，同 `test_smoke_memory_append_routing.py:56` 既有手法）直调 `append_user_global_preference("zxglob3 prefers compact replies")`，断言文件行序列恰为预置序列仅在 Preferences 块末尾多一行 `  - zxglob3 prefers compact replies`；另以空串调用断言文件不变。
- 切片三 `test_subject_context_loads_scoped_files`（作用域直测，FR-2）：按既有冒烟手法（`monkeypatch` 的 `agenticx.avatar.registry.AVATARS_ROOT`、`agenticx.workspace.loader.resolve_workspace_dir`、群根走 `DEFAULT_AGENTICX_HOME` 同 `test_smoke_memory_append_routing.py:125` 手法）在临时根注册分身甲/乙与群聊，各根以互异字面写入 `USER.md`/`IDENTITY.md`/`SOUL.md`/`MEMORY.md` 与当日文件；对 meta（空 avatar_id）、甲、乙、group 四主体分别调用真实 `load_subject_workspace_context`，断言返回字典与字面期望字典逐键相等（`global_user` 四主体同为全局字面；`memory`/`identity`/`soul`/`daily_memory` 仅本主体字面、缺失文件为 `""`；`subject_label` 依次为元智能体口径字面/数字分身/群聊——以代码现行字面为准写进夹具、实施期逐字核对；`is_meta_subject` 仅 meta 为真；双根目录为夹具临时根字面路径）。甲的上下文断言中不得出现乙的任何字面（全等断言天然覆盖）。
- 切片四 `test_recall_filter_keeps_only_scoped_rows`（作用域直测，FR-2）：以字面行列表调用 `_filter_workspace_rows_for_subject`（仅断言，不用其产出算期望）：行置备为 全局根 `USER.md`、甲根 `USER.md`、甲根 `MEMORY.md`、全局根 `MEMORY.md`、乙根 `MEMORY.md`、两根外路径行、空路径行 各一行（`id` 互异字面）；断言保留的 `id` 序列恰为［全局 USER、甲 MEMORY、全局 MEMORY］三行按输入顺序（钉现行不对称语义，意图归 D3）。
- 切片五 `test_new_session_recalls_written_note_other_subject_misses`（跨会话，FR-3）：在临时根注册分身甲/乙、新会话对象甲-2（`session_id` 与写入会话互异、同一 `bound_avatar_id`）与乙会话；以 `sess-1` 甲会话经真实 `_tool_memory_append`（确认门直通 `AsyncMock(return_value=True)`，虚构笔记含唯一词 `zxqbeta7`）写入长期记忆，再以甲-2 会话经真实 `_tool_memory_search` 检索该词：断言恰返回一行、行含甲根 `MEMORY.md` 路径字面（临时根拼接）与笔记字面；以乙会话同一检索断言结果恰为字面 `No memory matches.`。另以直调 `search_memory_for_chat`（`WorkspaceMemoryStore` 工厂与 graph 关闭 config 按 `test_smoke_memory_append_routing.py:110-118` 既有 patch 方式指向临时根）复核命中行的 `text` 恰含该笔记字面。断言不含 score 精确值（分数由排序内部量决定，只验行数与文本/路径），此点在测试注释写明不是放宽。
- 切片六 `test_turn_scope_same_session_only_and_unscoped_all`（跨会话边界，FR-3）：临时库直调 `archive_turn_sync`——以 `sess-1` 归档含唯一词 `zxqgamma9` 的轮次文本一次返 `True`、同会话同文再归档返 `False`、异会话 `sess-2` 同文归档返 `True`；再断言三态检索：`search_turns_sync(词, session_id="sess-1")` 得一行且 `text` 与 `session_id` 逐字等于夹具；`session_id="sess-2"` 作用域检索在归档前阶段得 `[]`（阶段顺序：先在仅 `sess-1` 有行时断言 `sess-2` 作用域为 `[]`、不传 `session_id` 得恰一行；后归档 `sess-2` 同文并断言其作用域恰一行且同文异会话并存）；并以 `sess-2` 会话对象（`chat_history` 末条用户消息含该词、临时空工作区、无文件块）调用真实 `_build_memory_recall_context`，断言返回 `""`（他会话轮次在生产注入作用域下不可见，本规划只钉现行语义，意图归 D2）。本切片**不**借任何 compaction 前缀下结论。
- 切片七 `test_management_edit_reindexes_new_token`（管理→索引新鲜度，FR-4）：临时主体根预置字面 `MEMORY.md`（含唯一词 `zxqold5` 的一条），索引后 `search_sync(词, mode="fts")` 断言命中文本恰为该条字面；经真实 `update_memory_entry` 按节与序号把该条改为含 `zxqnew8` 的新字面，再以 `index_workspace_sync` 增量重索引，断言旧词检索恰为 `[]`、新词检索命中文本恰为新条字面（不经条目 API 读回比较，管理效果以文件外检索新鲜度呈现，但成立标准仍以改后文件行为准——改后文件行一并逐字断言）。

### 5.2 决策门（语义未定项，先列决策）

- **D1 云端一致性**：托管记忆挂载（CAS/只读/冲突另存）与本地文件块语义是否一致无证据、无服务入口；维持 blocked，不以本地合成结果外推云端，需要时另案立项。
- **D2 轮次归档作用域意图**：生产注入传当前 `session_id` 使他会话轮次不可见，与文件块的跨会话可见形成两套口径；本规划只钉现行三态（同会话可见/他会话作用域不可见/不传作用域全表可见），是否统一为跨会话口径待裁决，不得以切片六结论冒充意图已定。
- **D3 全局根可见性意图**：召回过滤让全局 `MEMORY.md` 对分身主体可见、全局 `USER.md` 为唯一 USER 入选根、主体根 `USER.md` 被剔除；本规划钉现行结果，意图待裁决。
- **D4 轮次归档启用默认**：`memory.turn_archive.enabled` 默认关闭（配置与环境变量口径既有，不在本规划改动或宣称默认开启）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理写入被调用，THEN 建档/清洗拒绝/分节插入/全局偏好子项位置与文件字面精确一致；WHEN 笔记被清洗拒绝，THEN 文件字节不变。管理结论只以文件行为据，不以检索命中替代。
  - AC-1.1：`tests/test_ed013_cross_session_memory.py` `test_append_sanitizes_sections_and_rejects_noise`：断言点为建档首行与两节字面、清洗单行恰一行、分节条目序列逐字、三种拒绝类字节不变、每日文件无建档与追加末行字面；构造数据为字面预置文件与虚构笔记。
  - AC-1.2：同文件 `test_user_global_preference_inserts_under_preferences`：断言点为行序列仅在 Preferences 块末多插一行缩进子项、空串不变；构造数据为字面预置全局 `USER.md`。
- **FR-2**：WHEN 主体上下文加载或召回行过滤执行，THEN 结果恰为该主体作用域内的字面集合（全局 USER 基线恒在、主体文件仅本主体、过滤三行入选序列）。
  - AC-2.1：同文件 `test_subject_context_loads_scoped_files`：四主体字典逐键全等字面期望；构造数据为四根互异字面文件与临时注册表。
  - AC-2.2：同文件 `test_recall_filter_keeps_only_scoped_rows`：断言点为保留 `id` 序列恰为三行字面清单；构造数据为七行字面置备行。
- **FR-3**：WHEN 新会话以同主体检索，THEN 文件块笔记跨会话命中恰一行、异主体恰为固定无命中字面；WHEN 轮次按作用域检索，THEN 同会话得该行、他会话作用域得空、生产注入对他会话轮次返回空串。
  - AC-3.1：同文件 `test_new_session_recalls_written_note_other_subject_misses`：断言点为工具检索行数/路径/文本、异主体字面无命中、直调召回文本字面；构造数据为真实工具写入的虚构笔记与双分身临时注册表。
  - AC-3.2：同文件 `test_turn_scope_same_session_only_and_unscoped_all`：仅在该用例临时启用 `AGX_TURN_ARCHIVE_ENABLED=1`，召回工厂指向同一临时库、关闭图召回。先归档 sess-1，断言重复写入为 False；在 sess-2 写入前，用完全相同查询分别调用真实 `_build_memory_recall_context`，sess-1 须含 `[历史对话]` 和唯一词，sess-2 须为 `""`，排除功能关闭或异常吞掉导致的假通过。再归档 sess-2 同文，断言成功且该会话注入转为命中。各阶段核对作用域检索的行数、文本与 session_id；末次无作用域查询应恰含两条，以会话与文本对比较，不限定同分排序。
- **FR-4**：WHEN 条目被编辑并增量重索引，THEN 旧词恰无命中、新词命中文本恰为新条字面且改后文件行逐字一致。
  - AC-4.1：同文件 `test_management_edit_reindexes_new_token`：断言点为改前命中字面、改后文件行、改后旧词 `[]` 与新词命中字面；构造数据为字面预置 `MEMORY.md`。
- **NFR-1**：概念纪律——管理、作用域、跨会话召回、单会话压缩四者分别取证，全文件不得以召回命中证明管理成立、不得以压缩前缀证明跨会话贯通、不得以轮次同会话命中冒充跨会话；D2/D3 只钉现行语义不宣称意图。
- **NFR-2**：期望独立——模板正文、节结构、保留行清单、上下文字典均以夹具字面给出，禁止由被测常量或被测函数反推期望；分数等内部排序量不纳入相等断言时须在测试注释声明排除理由。
- **NFR-3**：零语义改动——清洗阈值、过滤规则、索引目标、作用域语义原样；本规划不预授权任何生产修复，红测只停报（见第 9 节）。

## 7. 测试命令

离线层（可先行，无需授权；隔离临时根前置 + 本机完整依赖解释器 + 当前树 PYTHONPATH，避免读真实用户记忆；选取文件避开基线既存失败的无关用例文件，该用例不修改）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed013_cross_session_memory.py tests/test_workspace_memory.py tests/test_workspace_memory_turns.py tests/test_workspace_memory_entries.py tests/test_recall_with_turns.py tests/test_smoke_memory_append_routing.py tests/test_smoke_turn_archive_e2e.py -q -p no:cacheprovider
```

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed013_cross_session_memory.py tests/test_workspace_memory.py tests/test_workspace_memory_turns.py tests/test_workspace_memory_entries.py tests/test_recall_with_turns.py tests/test_smoke_memory_append_routing.py tests/test_smoke_turn_archive_e2e.py -q -p no:cacheprovider`
- 通过标准：离线七切片与既有六套件全绿（失败以原退出码停报；红测指向生产缺陷时只停报、不预授权修复）。结论上限为「本地管理文件面、作用域划分、文件块跨会话召回、轮次作用域三态各自成立」；云端一致性（D1）、轮次/全局可见性意图（D2/D3）未裁决前记 blocked，C-01 不得记为云端已验或意图已定。

## 8. 回滚方式

- 离线层整笔撤销即恢复（新增测试文件删除）；本规划不预授权任何生产改动，无需回退生产代码。

## 9. 越界边界（no-scope-creep）

```text
tests/test_ed013_cross_session_memory.py
```

- 本规划只允许新增上一个测试文件；一切生产代码零改动——红测命中时只停报证据，不预授权修复（修复须另行授权后另案立项）。
- 不得碰的文件或函数：`agenticx/workspace/loader.py`（清洗规则、模板、节结构、主体解析）、`agenticx/memory/recall.py` 与 `workspace_memory.py`（过滤规则、索引目标、turns 作用域与判重哈希）、`agenticx/memory/turn_archive_config.py`（默认值）、`agenticx/runtime/hooks/turn_archive_hook.py`、`agenticx/runtime/prompts/meta_agent.py`（注入预算与前缀）、`agenticx/cli/agent_tools.py`（工具路由与返回字面）、`agenticx/runtime/compactor.py`（ED-012 面）、`agenticx/memory/hierarchical.py`、`agenticx/managed/memory_mount.py`（云端挂载面）、`agenticx/studio/server.py` 记忆路由，以及 `.rdflow/` 台账与 `desktop/`、`enterprise/` 全部文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划起草阶段只改本文件，不激活、不实施、不调用真实模型、不启动应用、不提交。

## 决策记录（第二批）

- 决策记录（2026-12-15 第二批用户确认）：存量污染索引库采用整表 rebuild 后全量重索引一次性清理；实现仅限重建路径与合成污染夹具测试，不触碰真实用户库。

## 决策记录（第三批 B）

- 决策记录（2026-12-15 第三批B用户确认）：存量重建触发：启动时检测并自动执行 rebuild+全量重索引（一次性标记防重复执行，失败不阻断启动）。
