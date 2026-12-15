# ED-012 会话上下文压缩与记忆抽取核对

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `95f71cf829f6989d96a18b27a097d551152aa534`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

长会话中既有三段压缩操作（工具结果微压缩、全量压缩、会话记忆抽取）各自按代码语义触发且互不破坏消息配对，抽取产物进入后续上下文的路径可核；框架记忆分类（hierarchical）与运行时压缩是两套不同机制、不混为产品层级，云端一致性无定义前只记 blocked。

## 2. 根因与证据

对应主规划 G-02，波次 W2。口径以 `../wave0/01-review.md` 第 12 行优先：**012、013 分别核对层级定义和跨会话记忆管理、作用域隔离；召回成功不代表管理与隔离通过**。退修纠正（独立复核）：`01.md` 第 16 行把 compactor 自述的“三层”直接当成产品层级定义是内部建议的误读——产品层级若有定义，只能来自框架记忆分类（`hierarchical.py`）与运行时压缩两套机制的实际接线事实，两者不得混同。本规划只处理 012 的运行时压缩三段操作与框架分类的区分核对；跨会话记忆的写入/召回/作用域管理归 ED-013，不以本规划的抽取证据冒充其结论；层级命名仍待 D1 裁决，本规划只以代码操作名指称。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 操作一 微压缩已实现且有豁免清单：超过预算（默认 4000 字符，环境变量可调）的工具结果截头留尾并加 `[micro-compact tool=… original_chars=…]` 元信息行；`show_widget`/`tool_result_recall` 原样放行，时序数据源走更大专用预算，知识检索走 hits 投影 | `agenticx/runtime/compactor.py` `micro_compact_tool_result` | 494-526 |
| 操作二 全量压缩已实现：以模型上下文窗口 token 用量为主触发（消息数/字符数仅逃逸口），保留最近 N 条（默认 8），切分时避免把 tool 结果留在孤儿边界，摘要注入待答问题置顶与 `[session_memory]` 前缀 | `agenticx/runtime/compactor.py` `maybe_compact`、`_split_for_compaction`、`_maybe_compact_locked` | 461-492、785-900 区段 |
| 操作三 会话记忆抽取是确定性结构化提取（非模型自由生成）：从待压缩消息抽取修改文件、错误、决策句、工具使用汇总与待答问题；执行顺序在代码中固定为先抽取（865 区段）再摘要（895 区段），抽取 JSON 以 `[session_memory]` 前缀截断上限 1800 字符嵌入压缩消息、随摘要进入同一会话上下文——它是会话内压缩工件，不写跨会话长期记忆存储 | `agenticx/runtime/compactor.py` `_extract_session_memory`、`_extract_pending_user_question`、`_maybe_compact_locked` 的抽取/摘要/拼装段 | 574-640、851-925 区段 |
| 抽取产物的实际去向与裁切已核：`memory_json` 截 1800 字符、前一摘要截 1200 字符后拼入压缩消息内容（待答行置顶在前），摘要 prompt 含该前缀与逐条字符串化的待压缩消息，摘要输出上限 400 tokens 并经标签消毒与硬约束回退——裁切可能截断 JSON 中段，结构完整性须离线钉住而非假设 | `agenticx/runtime/compactor.py` `_maybe_compact_locked` 拼装段、`_build_compaction_prompt`、`_summarize` | 885-925、643-669、744-784 区段 |
| 框架记忆分类是独立机制且未接线生产：`MemoryType` 六类（core/episodic/semantic/procedural/resource/knowledge）与 `HierarchicalMemoryManager` 路由规则存在，但全仓仅测试实例化并手动 register_layer，运行时与服务端无调用方——不得把该分类当作压缩三段操作的产品层级定义 | `agenticx/memory/hierarchical.py` `MemoryType`、`HierarchicalMemoryManager`；引用方仅 `tests/test_hierarchical_memory.py` 等测试文件 | hierarchical.py 33-44、277-340 区段 |
| 运行时自动顺序**未验**：微压缩的调用点在工具结果回填时（3426）、全量压缩调用点在轮次/阶段边界（4818、6204、6587），两者的相对先后取决于触发时机，代码静态阅读不能证明端到端必然顺序；手动拼装输入只能证明组件组合兼容 | `agenticx/runtime/agent_runtime.py` compactor 构造与调用点 | 3666、3426、4818、6204、6587 区段 |
| 既有覆盖的边界：token 触发/窗口一致/缓冲环境变量、滚动冷却、防重复触发、切分避孤儿工具已有用例；**微压缩本身、抽取字段的完整性、三层贯通顺序、压缩后工具配对的端到端保持均无用例** | `tests/test_compactor_token_window_trigger.py`、`tests/test_smoke_compactor_rolling.py` 全部用例 | 见左 |
| 摘要生成经注入的 llm 调用（温度 0、限长），硬约束缺失时还有一次带补充要求的重试与片段回退——离线可用假 llm 固定摘要文本钉住结构（抽取前缀是代码确定性产物，不依赖假摘要质量） | `agenticx/runtime/compactor.py` `_summarize`、`_extract_hard_constraints` | 744-784 区段 |
| 跨会话长期记忆是独立链路（ED-013 面）：本地 `MEMORY.md`+记忆库写入与召回注入、云端托管记忆挂载为另一套路径；本规划会话记忆抽取的 `[session_memory]` 前缀不写该存储、召回命中亦不证明该操作成立 | `agenticx/workspace/loader.py` `append_long_term_memory`；`agenticx/memory/recall.py` `search_memory_for_chat`；`agenticx/managed/memory_mount.py`（ED-013 锚点，本规划只读引用） | loader.py 164；recall.py 177 区段 |

## 3. In scope / Out of scope

### In scope

- 纯合成离线层（见 5.1）：以合成长会话与假 llm 钉住微压缩、全量压缩、结构化抽取三段操作的触发条件、组件组合兼容、结构化字段完整性与配对保持；运行时自动顺序另以透传观察切片验证或记未验；全部合成文本，不读真实记忆或用户数据。
- 定义核对输出：把框架记忆分类（`MemoryType` 六类与管理器路由）与运行时压缩三段操作分别对齐到上表锚点并明确其未接线关系，作为 D1 裁决的事实底座——规划只登记事实，不替产品定义层级名、不把任一侧冒充另一侧的定义。

### Out of scope

- 不定义、不新命名产品层级（“三级上下文”等口径待 D1 裁决，见 5.2）；不以本规划的合成命中宣称任何层级命名成立。
- 不处理跨会话记忆的管理与隔离（ED-013：写入、召回命中、作用域隔离、云端托管一致性）；会话记忆抽取不写 `MEMORY.md`/记忆库、也不写入 hierarchical 框架的任何层，召回成功亦不计入本规划证据。
- 不做断点续跑不丢配对的跨重启证明（ED-005 检查点面）；本规划的配对断言限于同一进程内压缩前后消息序列自洽。
- 不改触发阈值、预算、保留条数等既有数值与语义，不调摘要 prompt 与硬约束回退逻辑；红测命中时只停报、不预授权任何生产修复（见第 9 节）。

## 4. 契约引用

实现主规划 **C-01** 的证据侧要求（字段与状态原样照抄；本规划只有离线层，离线全绿即完成上限，产品层级命名、运行时自动顺序与云端一致性未裁决前记 blocked）：记录 `.rdflow/local/enterprise-delivery/ED-012/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`。

只读引用既有字段与状态名，不新增：微压缩元信息行 `[micro-compact tool=… original_chars=…]`、压缩前缀 `[session_memory]` 与 `[user-pending-question]`、抽取结构键 `files_modified`/`errors_encountered`/`key_decisions`/`tools_used_summary`/`pending_user_question`、环境变量 `AGX_MICRO_COMPACT_BUDGET`/`AGX_COMPACT_THRESHOLD_*`/`AGX_AUTOCOMPACT_PCT`。**C-02、C-03 不在本规划**。

## 5. 改动清单

### 5.1 合成离线层：新增 `tests/test_ed012_memory_layers.py`

- 位置：新文件。纪律与 ED-009/010 测同构：模块顶层不写环境（隔离依赖命令外层临时根 + 各用例 monkeypatch 的 tmp `HOME`/`AGX_HOME`），假 llm 仅在全量压缩的摘要调用点返回固定摘要文本，抽取与切分全走真实代码，合成会话全部虚构文本。
- 切片一 `test_micro_compact_truncates_head_tail_and_preserves_small`：构造超预算工具结果（首行含头标记、末行含尾标记、中段填充）直调 `micro_compact_tool_result`（预算经环境变量压到小值），断言：结果带 `[micro-compact tool=… original_chars=…]` 元信息行、头尾标记在册、中段被省略标记替代、长度显著小于原文；小结果原样返回；豁免工具（`show_widget`）超预算仍原样返回（钉豁免清单语义，不扩展清单）。
- 切片二 `test_full_compact_preserves_pairing_and_recent_tail`：合成长会话（system + 多组 user/assistant(tool_calls)/tool 交替 + 末尾未答用户问），假 llm 摘要返回固定文本，以 `force=True` 驱动 `maybe_compact`。断言：`did_compact=True`；输出首部含 `[session_memory]` 前缀与 `[user-pending-question]` 置顶行（待答问题原文逐字来自合成会话末尾）；保留尾部最近 N 条逐字不变；输出全序列中每个 tool 消息的 `tool_call_id` 都能在先行 assistant 的 `tool_calls` 中找到配对、且无孤儿 tool_call（自写配对检查器断言，不复用被测切分逻辑自我证明——检查器独立实现）当且仅当切分点落在配对组边界外时仍成立。
- 切片三 `test_session_memory_extraction_fields_are_complete`：合成消息含三类可抽取事实——文件写入工具调用与 `OK: wrote …` 结果、含 `ERROR:` 的工具结果、含决策关键词的短助手句。直调 `_extract_session_memory` 并同时从切片二的压缩前缀中读回同一结构，两处断言：`files_modified` 恰含合成文件路径、`errors_encountered` 含该错误摘要、`key_decisions` 含决策句、`tools_used_summary` 计数与合成调用次数一致；并断言该结构未被宣称为跨会话召回（用例注释与断言名均不出现 recall 字样冒充）。
- 切片四 `test_component_composition_micro_feeds_full_compact`（仅组件组合兼容，非运行时顺序）：先以切片一的被微压缩工具结果拼入长会话，再手动驱动全量压缩（假 llm 记录收到的摘要 prompt）。断言组合证据：摘要 prompt 中同时可见微压缩元信息行（手动拼装在先）、`[session_memory]` 前缀由抽取代码生成（抽取产物进入摘要输入）、保留尾部不变；未超阈值的小会话另跑一轮断言 `did_compact=False` 且消息逐字不变（不触发操作不被误报触发）。本切片**不证明运行时自动顺序**。
- 切片四附 `test_runtime_micro_before_first_successful_compact`（运行时顺序观察，条件验收）：以透传 spy 包裹真实运行时 compactor 的 `micro_compact_tool_result` 与 `maybe_compact` 并记录调用序与各自返回（micro 的返回文本、maybe_compact 的 did_compact），驱动一个真实回合（预置恰达保留数的合成历史 + 本回合读入超预算大文件触发微压缩，阈值经既有环境变量压到可触发范围）。断言以 spy 实录为准：首次成功全量压缩（did_compact=True）之前已发生过微压缩调用、且其后抽取结构出现在压缩前缀。若隔离运行时驱动在实施期无法自然触发 did_compact=True，则本切片记自动顺序未验（blocked）并停报，不以切片四的手动拼装顶替。
- 红测停报（不预授权生产改动）：任一切片失败先停报红测证据；本规划不预授权对 `compactor.py` 的任何修复（见第 9 节），修复须另行授权后另案处理。

### 5.2 决策门（语义未定项，先列决策）

- **D1 命名与框架区分**：运行时三段压缩操作（工具结果微压缩 / 窗口全量压缩 / 会话记忆抽取）与框架记忆分类（`MemoryType` 六类 + `HierarchicalMemoryManager` 路由）是两套不同机制——后者在生产代码中无接线（仅测试实例化并手动注册层）。产品层级定义若存在，只能在二者关系裁决后成立；本规划只以代码操作名登记压缩侧事实、只以框架类名登记分类侧事实，不混同、不替产品命名；是否把任一侧立为产品口径待裁决。
- **D2 云端一致性**：托管记忆挂载是独立链路，与本地压缩三段操作是否复用同一切分/抽取逻辑无证据；维持 blocked，不以本地合成结果外推云端。
- **D3 抽取质量标准**：决策句靠关键词正则、错误靠前缀匹配的抽取是确定性启发式，其召回/精度标准未定；本规划只钉结构完整性，不判语义质量合格线。

## 6. FR / NFR / AC

- **FR-1**：WHEN 工具结果超过预算，THEN 微压缩产出带元信息行的头尾保留文本且长度小于原文；WHEN 不超过预算或工具在豁免清单，THEN 结果原样返回。
  - AC-1.1：`tests/test_ed012_memory_layers.py` `test_micro_compact_truncates_head_tail_and_preserves_small`：断言点为元信息行原文形态、头尾标记在册、省略标记存在、小结果与豁免工具逐字不变；构造数据为头尾带标记的超长合成结果 + 小预算环境变量。
- **FR-2**：WHEN 全量压缩被触发，THEN 待压缩段被摘要块取代、最近保留尾逐字不变、待答问题置顶保留、输出序列工具配对完整无孤儿。
  - AC-2.1：`tests/test_ed012_memory_layers.py` `test_full_compact_preserves_pairing_and_recent_tail`：断言点为前缀含 `[session_memory]` 与 `[user-pending-question]`、尾部逐字相等、独立配对检查器全量通过；构造数据为合成多轮会话 + 固定摘要假 llm + force 触发。
- **FR-3**：WHEN 抽取运行于被压缩消息，THEN 结构化字段（文件/错误/决策/工具汇总）完整且与合成事实一一对应，并以同一结构出现在压缩前缀中被后续上下文实际携带。
  - AC-3.1：`tests/test_ed012_memory_layers.py` `test_session_memory_extraction_fields_are_complete`：断言点为四类字段的期望值逐一相等（含 `tools_used_summary` 计数）；构造数据为含三类合成事实的消息序列。
- **FR-4**：WHEN 组件被手动按微压缩→全量压缩顺序拼装，THEN 摘要 prompt 同时含微压缩元信息与抽取前缀（仅组件组合兼容，未触发时消息不变）——不宣称运行时自动顺序。
  - AC-4.1：`tests/test_ed012_memory_layers.py` `test_component_composition_micro_feeds_full_compact`：断言点为假 llm 录得的 prompt 同时含微压缩元信息与 `[session_memory]` 前缀、小会话 `did_compact` 为假且消息不变；构造数据为微压缩结果拼入的合成长会话与小会话对照。
- **FR-8**：WHEN 真实运行时回合驱动中透传观测，THEN 微压缩调用实录在首次成功全量压缩之前（自动顺序成立），或驱动无法触发时显式记未验（blocked），不得以手动拼装顶替。
  - AC-8.1：`tests/test_ed012_memory_layers.py` `test_runtime_micro_before_first_successful_compact`：限定初始历史不触发压缩的合成回合。观察同一工具结果带唯一标记、实际缩短并包含 `[micro-compact`，随后在实际接收该结果的 `maybe_compact` 输入中核对标记与压缩文本、返回 `did_compact=True` 且有抽取前缀。仅调用过微压缩不算通过。允许其他回合因初始历史过长而先压缩；不推断全局固定顺序。无法自然触发则单列未验，不手动拼接或强制触发。
- **NFR-1**：命名纪律——全规划只以代码操作名（微压缩/全量压缩/会话记忆抽取）指称压缩侧三段操作、以框架类名指称 hierarchical 分类，两套机制不得混称互证；产品层级命名在 D1 裁决前一律回避命名与等级排序宣称。
- **NFR-2**：范围纪律——跨会话写入/召回/隔离一律归 ED-013，云端一致性记 blocked（D2），断点续跑配对归 ED-005；离线合成全绿的结论上限为“本地三段操作各自成立、组件组合兼容”，运行时自动顺序未验前不宣称顺序成立（FR-8），不外推云端。
- **NFR-3**：零预算改动——阈值/保留数/预算环境变量原样，本规划不预授权任何生产修复，红测只停报（见第 9 节）。

## 7. 测试命令

离线层（可先行，无需授权；隔离临时根前置 + 本机完整依赖解释器 + 当前树 PYTHONPATH，避免读真实用户记忆；选取文件避开基线既存失败的 store 用例文件，该用例不修改）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed012_memory_layers.py tests/test_compactor_token_window_trigger.py tests/test_smoke_compactor_rolling.py -q -p no:cacheprovider
```

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed012_memory_layers.py tests/test_compactor_token_window_trigger.py tests/test_smoke_compactor_rolling.py -q -p no:cacheprovider`
- 通过标准：离线四例（含运行时顺序观察切片）与既有两套件全绿（失败以原退出码停报；红测指向 `compactor.py` 缺陷时只停报、不预授权修复）。产品层级命名（D1）、运行时自动顺序未单独验证（FR-8 未过）与云端一致性（D2）未裁决前，本规划结论上限为「本地三段操作各自成立、组件组合兼容」，C-01 不得记为层级定义已定、自动顺序已验或云端已验。

## 8. 回滚方式

- 离线层整笔撤销即恢复（新增测试文件删除）；本规划不预授权任何生产改动，无需回退生产代码。

## 9. 越界边界（no-scope-creep）

```text
tests/test_ed012_memory_layers.py
```

- 本规划只允许新增上一个测试文件；`compactor.py`、`hierarchical.py` 与一切生产代码零改动——红测命中时只停报证据，不预授权修复（修复须另行授权后另案立项）。
- 不得碰的文件或函数：`agenticx/runtime/compactor.py`（含阈值/保留数/预算/字段名/豁免清单）、`agenticx/memory/`（含 `hierarchical.py` 的框架分类与管理器）与 `agenticx/workspace/loader.py` 的长期记忆写入与召回（ED-013 面）、`agenticx/managed/memory_mount.py`（云端挂载面）、`agenticx/runtime/agent_runtime.py` 的压缩调用点与轮次语义、`compaction_journal` 的落盘格式、`tests/test_compactor_token_window_trigger.py` 与 `tests/test_smoke_compactor_rolling.py`（只读复用）、`tests/test_harness_handoff.py`（含既存失败用例），以及 `.rdflow/` 台账与 `desktop/`、`enterprise/` 全部文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划起草阶段只改本文件，不激活、不实施、不调用真实模型、不启动应用、不提交。
