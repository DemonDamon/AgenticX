# ED-098 个人知识库与问答对知识库

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与源码树 `05-capabilities` 分支 `feat/ed-capabilities`，两边提交都是 `b763c3ec8`（05-capabilities 起草前已 `git merge --ff-only integration/enterprise-delivery` 快进成功：`b96501017..b763c3ec8`，仅带入 ED-099 计划文件一处，无冲突；探针全程未改该树任何文件，`git status` 干净），2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

把清单原文「个人知识库、问答对知识库」拆成两半分别收口：个人知识库半边用离线合成测试钉死已有能力（单个文档入库后在 vector/bm25/hybrid 三种通道都命中并带来源引用形状，且私有 docs brain 只对属主分身可见、挂载解析挡住他人与元智能体）；问答对半边新增一个最小专用实体——一条问答对作为**恰好一个 chunk**（文本 `Q: {question}\nA: {answer}`）复用现有 `KBRuntime` 的 Chroma + FTS 索引与脑路由，支持单条新增、批量导入、修改、删除，提问命中时返回问答完整的整条文本并带 `kind=qa` 元数据。不建第二套知识库，检索与聊天引用链路保持原样。清单原文保持黄色，目标环境（真实桌面界面操作一遍、真实嵌入模型）不在本条，离线钉死不能代替它。

## 2. 根因与证据

对应主规划第 8 节：ED-098 属「中标后」项（见 ED-099 计划第 2 节引主规划 119 行同批口径），本条是用户第 3B 批提前准入后的起草，不改变它的中标后属性。本条不对应单一 G 编号，沿用 C-01 记账口径（见第 4 节）。

复核文件 `../wave0/05-review.md` 已通读：其第 1 行声明复核优先于 `../wave0/05.md`，但全文没有点名 ED-098（点名的是 085、087、095–097、099 等条），故 ED-098 以 `05.md` 第 31 行的原判为准，不引用复核裁定、不等待其联验项。ED-085（本地知识问答运行验证）与 ED-099（解析入口，本条不重复验解析，见下）是本条的关联条，不是开工条件。

`../wave0/05.md` 第 31 行把 ED-098 记为 B 需补：锚点 `agenticx/brain/types.py:19 BrainScope`，称已有多脑架构与 private 私有范围的 docs 脑可建可检索，但无问答对专用模型与批量导入、命中排序调优证据，建议场景为「新建私有脑导入问答样本后提问，验命中对应答案且其他范围不可见」。起草时逐半核对（下表 + 探针），结论是：原判后半句对问答对仍然成立，前半句（私有脑）已经成立只缺钉死证据。

```mermaid
flowchart LR
  create["POST /api/brains 建 docs 脑 scope=global/private"] --> mount["resolve_mounted_brain_ids 按 avatar 可见性与挂载过滤"]
  priv["private 脑存储根 avatars/owner/brains/id"] --> mount
  mount --> tool["_tool_knowledge_search knowledge_search 工具"]
  upload["POST /api/brains/{id}/materials 上传或 path 注册"] --> ingest["KBRuntime.ingest_document 解析切块嵌入"]
  ingest --> store[("Chroma + FTS 同一运行时")]
  pair["新增 POST qa-pairs / import 批量导入"] --> qaindex["每条问答对 = 恰好一个 chunk 直接入同一 store"]
  qaindex --> store
  store --> search["KBRuntime.search vector/bm25/hybrid"]
  search --> hit["RetrievalHit source uri/title/chunk_index + metadata"]
  hit --> tool
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 清单行 ED-098 为 B 需补：多脑 + private docs 脑可建可检索，但无问答对专用模型与批量导入、命中排序证据；场景为建私有脑导问答样本后验命中且他范围不可见 | `../wave0/05.md` ED-098 行 | 31 |
| 复核文件全文未点名 ED-098；第 1 行声明其裁定优先于 05.md | `../wave0/05-review.md` | 1 |
| 脑类型只有 `DOCS` 与 `CODE` 两种，范围只有 `GLOBAL` 与 `PRIVATE`；`Brain` 带 `owner_avatar_id`，docs 脑的配置就是整份 `KBConfig`。没有 QA 脑类型、没有问答对字段 | `agenticx/brain/types.py` 类 `BrainType`、`BrainScope`、`Brain` | 14 至 21、100 至 110 |
| 可见性按**分身**（avatar_id）判定，不按登录用户：`GLOBAL` 对所有人可见；`PRIVATE` 仅 `owner_avatar_id == avatar_id` 时可见，空字符串与 `automation:` 前缀一律归一为无主；默认挂载（`brains_enabled=None`）只挂 GLOBAL 脑，私有脑必须显式列入挂载名单或显式指定脑才会被检索 | `agenticx/brain/mount.py` 函数 `_avatar_id_normalized`、`brain_visible_to`、`resolve_mounted_brain_ids`、`load_avatar_brains_enabled` | 11 至 29、48 至 76、101 至 113 |
| 私有脑存储根在分身目录下（`avatars/{owner}/brains/{brain_id}`），全局脑在 `brains/{brain_id}`；建私有脑缺 owner 直接抛 `BrainError: owner_avatar_id required for private brain`，owner 不存在时抛 `unknown avatar_id` | `agenticx/brain/registry.py` 方法 `_storage_root_for`、`create`、`_validate_private_owner` | 271 至 276、278 至 324、331 至 344 |
| 旧 `/api/kb/*` 路由委托给默认全局 docs 脑（`default_docs`），是全机单店面：`KBManager` 为兼容层，`write_config` 还把配置镜像回 `~/.agenticx/config.yaml` 的 `knowledge_base` 节。个人库的成立形态在脑层，不在旧路由 | `agenticx/studio/kb/manager.py` 类 `KBManager`；`agenticx/studio/kb/routes.py` 函数 `register_kb_routes` | manager.py 28 至 44、70 至 111；routes.py 34 至 46 |
| 知识库路由全集：config 读写、test_embedding、stats、parser_status、documents 列表/上传(path 或 multipart)/单个/删除/重建、jobs 列表/单个/取消、search（`retrieval_mode` 可覆盖）、debug/preview。没有任何 qa 路由 | `agenticx/studio/kb/routes.py` 函数 `register_kb_routes` 内各 handler | 34 至 373 |
| 脑路由全集：brains 增删改查、按脑 config、materials（文档列表/上传/删除/重建）、jobs、stats、test_embedding、parser_status、debug/preview、search、wiki 一组、aggregate search。没有任何 qa 路由；`_require_docs_brain` 对不存在脑抛 404、对非 docs 脑抛 400「not a docs brain」 | `agenticx/brain/routes.py` 函数 `register_brain_routes`、`_require_docs_brain` | 48 至 60；路由装饰器 67 至 420 |
| 运行时契约里没有问答对实体：`KBConfig`（vector_store/embedding/chunking/file_filters/retrieval/wiki_compiler/synthesis）、`KBDocument`（id/source_path/source_name/status/chunks…）、`IngestJob`、`RetrievalHit`（id/score/text/source{kind,uri,title,chunk_index,page}/metadata）。`RetrievalHitSource.kind` 只有 `local/remote`，没有 qa 取值 | `agenticx/studio/kb/contracts.py` 各类 | 81 至 160、287 至 303、354 至 390 |
| 检索触发策略是两态不是三态：`RetrievalSpec.mode` 为 `auto/always`，旧 `manual` 配置在 `from_dict` 里静默折叠为 `auto`（注释明说 manual 与 auto 的区别本来就由模型判断，合并了）。提示词层 `_build_kb_retrieval_policy_block` 同样只认 `auto/always`，并写明「长期文档资料走 knowledge_search；个人偏好走 memory_*，不要混用」 | 同上 类 `RetrievalSpec`、`KBConfig.from_dict` 的 retrieval 分支；`agenticx/runtime/prompts/meta_agent.py` 函数 `_build_kb_retrieval_policy_block` | contracts.py 130 至 149、227 至 249；meta_agent.py 652 至 734 |
| 检索通道有四值：`vector`（默认）、`bm25`、`hybrid`、`hybrid_graph`（wiki 图扩展失败即回落）；hybrid 为向量与 BM25 的 RRF 融合（`rrf_k`、双权重可调），可选 rerank（提供方无 rerank 时原样返回）。`search` 先按通道取数再做图扩展与父块展开 | `agenticx/studio/kb/runtime.py` 方法 `search`、`_search_vector`、`_search_bm25`、`_search_hybrid`、`_apply_graph_expansion`、`_maybe_rerank` | 1041 至 1177 |
| 入库链：`register_document` 做扩展名与体积门（`Unsupported file extension` / `File too large`），`ingest_document` 解析→`_chunk_text` 切块→嵌入（维度不符抛错）→Chroma `upsert(ids={doc_id}::{chunk_index:06d}, texts, embeddings, metadatas)`→FTS `upsert_chunks`→登记状态；chunk 元数据只有 document_id/source_path/source_name/chunk_index/chunk_role 等文档字段，无 kind/qa 字段，删除按 `delete_by_document` 整篇删向量+FTS+缓存+父块文件 | 同上 方法 `register_document`、`ingest_document`、`delete_document` 与 `_chunk_text` | 728 至 758、826 至 1039（关键段 880 至 995）、1465 至 1479 |
| 嵌入提供方工厂只认四路：`ollama/litellm`（走 LiteLLM，本地 ollama）、`openai`、`siliconflow`、`bailian`；其余抛 `Unsupported embedding provider`。**没有离线/假嵌入提供方**——所有离线测试靠把 `_embedding_provider` 换成确定性替身（`tests/test_kb_runtime.py:40-86` 的 `_DeterministicEmbedding` + `_build_runtime`），本条探针与回归照此办，不新增提供方 | 同上 函数 `_build_embedding_provider`；`tests/test_kb_runtime.py` | runtime.py 113 至 172；test_kb_runtime.py 40 至 86 |
| 聊天工具面：`knowledge_search` 默认返回紧凑摘要（L0，280 字摘录 + `knowledge_read(hit_id=...)` 提示），`detail=full` 返回全文，`knowledge_read` 从进程内 LRU 取回单条全文； disabled 短路判定是「会话可见 docs 脑里没有一个 enabled」，不是只看默认库。问答对命中后无需改工具即可被引用，本条不改这两个工具 | `agenticx/cli/agent_tools.py` 函数 `_tool_knowledge_search`、`_tool_knowledge_read`；`agenticx/brain/search.py` 函数 `search_docs_brains`、`_compact_hit`、`read_kb_hit` | agent_tools.py 9810 至 9901；search.py 117 至 240 |
| 桌面侧已有个人库的创建与材料界面：`BrainsSettings` 可建 docs/code 脑并选 `global/private`+owner，选中 docs 脑后有 config/materials/debug 三个页签，materials 页签即 `KnowledgeMaterialsPanel`（按路径/文件加文档）；知识库设置页有全局检索模式两态开关（`auto/always`，`KbGlobalChatRetrievalPanel`）与检索通道下拉（`KnowledgeConfigPanel`）。没有任何 qa/faq 界面 | `desktop/src/components/settings/brains/BrainsSettings.tsx`、`desktop/src/components/settings/knowledge/KnowledgeMaterialsPanel.tsx`、`KbGlobalChatRetrievalPanel.tsx`、`KnowledgeConfigPanel.tsx` | BrainsSettings.tsx 81 至 83、264 至 276、407 至 460；KnowledgeMaterialsPanel.tsx 33 至 44、198 至 238；KbGlobalChatRetrievalPanel.tsx 31 至 37、73 |
| 问答对面全仓无命中（起草时在 05-capabilities 实查）：`agenticx/studio/kb/`、`agenticx/brain/`、桌面 knowledge/brains 设置组件里搜 `qa_pair|qna|faq|question-answer|问答对` 全部零命中；`contracts` 无 `QAPair` 属性、`KBRuntime` 无 qa 方法、`BrainType` 只有 DOCS/CODE（探针逐项打印为证，见下） | 同上三处目录（进程内属性检查 + 文本检索） | 见探针证据行 |
| 已有相关测试：运行时（假嵌入 + tmp chroma，含 ingest/search/删除/预览）、路由（TestClient 经 KBManager）、聊天工具（seeded_manager、compact/full 两阶读取）、元智能体策略块（auto/always/manual 折叠三例）、脑注册与挂载（隔离 fixture 建 global/private、默认只挂 global、显式名单、global↔private 迁移、删分身级联删私有脑）。**没有任何一例把「私有 docs 脑 + 导入问答样本 + 提问命中整条答案 + 他人不可见」串起来**——这正是原判「无证据」的落点 | `tests/test_kb_runtime.py`、`tests/test_kb_routes.py`、`tests/test_kb_agent_tool.py`、`tests/test_meta_agent_kb_policy.py`、`tests/brain/test_registry_mount.py` | test_registry_mount.py 14 至 135；test_meta_agent_kb_policy.py 12 至 80 |
| 起草时在 05-capabilities 的一次性探针进程里以确定性假嵌入实测（解释器 `/opt/miniconda3/bin/python` 3.13.1，`HOME` 与全部存储指向临时目录，`PYTHONDONTWRITEBYTECODE=1`，不连网、不用真实模型）：①个人文档半边——合成 md（含标记 `ED098PERSONALMARKER`）`register+ingest` 返回 `IngestReport(success=1)`、状态 `DONE`、1 chunk；vector/bm25/hybrid 三通道搜索全部命中同 chunk（`id=doc_60e44be77e07bf5f::000000`，source.uri=原文件路径、title=文件名、chunk_index=0、metadata.document_id 对齐、无 kind 字段）。②无结构绕行半边——把一条问答对写进 md（`Q: …\nA: ED098ANSWER …`）入库 1 chunk，hybrid 查询排第一、bm25 唯一命中，文本整条带回；写成 JSON 数组 `[{question, answer}]` 经 JSONReader 扁平化为 `question: …\nanswer: …` 单 chunk，hybrid 亦排第一。说明短问答对靠普通文档能检索，但只是碰巧：chunk 按体积切（配置 800 字/探针 200 字），长答案必然被切开；一文件多对时删除/重建只能整文件；JSON 形状自由、无必填校验；命中元数据里没有 kind/qa 标识，排序无问题侧加权。③缺席确认——`contracts.QAPair` 不存在、`KBRuntime` 无 qa 方法、`BrainType` 成员仅 DOCS/CODE。④隔离半边——隔离注册表内建分身 A/B 与 A 的私有 docs 脑：A 可见且显式挂载得到该脑，B 与 `avatar_id=None/''` 均不可见、显式挂载名单被过滤为空；默认挂载（None 名单）即使对 A 也只含 global 脑；无 owner 建私有脑抛 `BrainError`；私有脑存储落在 `avatars/{A}/brains/{id}`。⑤触发策略——`manual` 配置读出为 `auto`、`always` 原样。⑥探针另撞一坑：Chroma 集合名只有 1 字符（`t`）时 `ingest` 报 `InvalidArgumentError` 并把文档标 FAILED（探针首跑实测），测试造运行时必须用 ≥3 字符的集合名 | 同上 `KBRuntime`、`BrainRegistry`、`brain_visible_to`/`resolve_mounted_brain_ids`，进程内观测（探针脚本未入仓库，结论已逐条抄出处） | 见上各行锚点 |

结论：个人知识库半边（私有脑建、加文档、三通道检索带引用、挂载隔离）在运行时、路由、桌面三层都已存在，只缺一条离线可重复的钉死证据；问答对半边没有专用模型、批量导入与整条命中保证，只有把问答对当普通文档塞进去的无结构绕行。本条补两件事：新增最小 `QAPair` 实体复用同一运行时索引（5.1、5.2），新增脑路由与最小桌面面板（5.3、5.4），并用一份离线回归把两半都钉死（个人半边零生产改动）。

## 3. In scope / Out of scope

### In scope

- 在 05-capabilities 新增 `tests/ed098_personal_qa_kb.check.py`（默认套件不收集，显式路径运行）：钉死个人文档三通道命中与引用形状、私有脑挂载隔离矩阵、`manual` 折叠（见第 6 节 FR-1 至 FR-3）；钉死问答对的单条新增/批量导入/校验/修改/删除与整条命中（FR-4 至 FR-7）；钉死问答对脑路由往返（FR-8）。
- 新增 `QAPair` 契约与每运行时一份 `qa_pairs.json` 登记表；`KBRuntime` 新增 `upsert_qa_pair / import_qa_pairs / list_qa_pairs / get_qa_pair / delete_qa_pair` 五个方法，每条问答对恰好一个 chunk 直接写入现有 Chroma + FTS（见 5.1、5.2）。`stats()` 增加一个附加键 `qa_pair_count`。
- 在脑路由新增四个问答对端点（单条新增、批量导入、列表、删除），全部经 `_require_docs_brain` 只对 docs 脑开放（见 5.3）；旧 `/api/kb/*` 不加问答对路由（决策见第 10 节第 2 条）。
- 桌面最小面板：`QAPairsPanel`（该脑问答对列表、单条新增表单、JSON 粘贴批量导入、删除按钮）挂进所选 docs 脑的详情页签，`api.ts` 增加四个对应方法，zh/en `settings.json` 增加面板文案键（见 5.4）。
- 交付记录把离线钉死与清单项分开写：离线命令通过只更新 `offline_pin`；`sheet` 保持 `yellow`，`target_capture` 保持 `blocked`（见第 4 节）。

### Out of scope

- 第二套知识库、新的向量库、新的数据库表、精确匹配引擎、新的排序算法。问答对复用 `KBRuntime.search` 的 vector/bm25/hybrid 原样；5.md 原判的「命中排序调优证据」收窄为「整条返回 + bm25/hybrid 排第一」的离线断言，调优本身不在本条（见第 10 节第 3 条）。
- 普通文档的切块、解析、嵌入路径行为变更（ED-099 已钉解析入口），以及 `knowledge_search`/`knowledge_read` 工具与提示词策略块的任何文案或形状变更。
- 旧 `/api/kb/*` 的问答对路由与全局库问答对。问答对只挂在显式选中的 docs 脑上；默认全局库要不要问答对由第 10 节第 2 条裁决后另行决定。
- 按自然人用户（企业登录账号）的隔离。现行隔离单位是分身（avatar_id）：「个人知识库」在本条按「私有脑归属单个分身」解释，与桌面本地单用户形态一致；企业多用户隔离是 enterprise 侧的事（见第 10 节第 4 条）。
- 问答对的富字段：标签、生效期、点赞、相似问扩展、答案审核流、冲突检测、重复问答合并。`QAPair` 只留 id/question/answer/created_at/updated_at（见第 10 节第 1 条）。
- 从聊天记录自动提炼问答对（学习闭环）、从文档自动生成问答对。批量导入只收人工给的 `{question, answer}` 列表。
- 真实嵌入模型、真实桌面操作、目标机留痕。验证环境全程用确定性假嵌入替身离线复现（照 `tests/test_kb_runtime.py:40-86` 的既有造法），真实模型命中质量另行在目标机验。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条实现 C-01 的记账口径，并新增一组问答对接口契约（无既有 C 编号可引，字段原样写死在下）。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。网页/桌面真机操作留痕仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-098`。`plan` 为 `2026-12-16-ed-098-personal-qa-kb`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「个人知识库、问答对知识库」，不是离线命令本身。本条这项保持 `blocked`。哪怕离线命令全过且无跳过，也不得直接把 `status` 写成 `passed`——问答对的桌面面板真机操作（建脑→加对→提问命中）与真实嵌入模型命中都没在本条目标环境验过。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。第一段只有退出码为 0、输出为第 6 节全部用例通过且无跳过时才记 `passed`；缺 `chromadb` 时相关用例跳过（原因写明缺失模块）记 `offline_pin=blocked`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试自动划掉，原因有三条：

1. 表内验收场景的问句是使用层面的（导入后提问验命中），本条在进程内用假嵌入复现同一运行时函数，没有桌面界面留痕、没有真实模型。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. `05-review.md` 第 1 行写明 `05.md` 里的线索尚未实际验收。新的合成测试仍是线索。

是否凭本条划线由验证人/业主在交付记录里另行裁决（见第 10 节第 5 条），不在本条自封。

本条新增与沿用的既有字符串和形状，不新造同义名：

- 问答对实体：`QAPair`，字段 `id`（形如 `qa_{12 位 hex}`）、`question`、`answer`、`created_at`、`updated_at`（ISO 字符串，与 `KBDocument.added_at` 同风格）。
- 问答对 chunk：id 为 `qa_{pair_id}::{000000}`（沿用文档 chunk 的 `{document_id}::{chunk_index:06d}` 拼法，document_id 为 `qa_{pair_id}`）；正文恰好为 `Q: {question}\nA: {answer}`；元数据含 `document_id`、`source_path`（形如 `qa://{pair_id}`）、`source_name`（形如 `QA: {question 前 32 字}`）、`chunk_index=0`、`kind=qa`、`qa_id={pair_id}`、`question`（截断至多 512 字）。
- 校验失败（新增）：`KBError: QA pair question is required`、`KBError: QA pair answer is required`。
- 路由（新增，全部在脑路由下）：`POST /api/brains/{brain_id}/qa-pairs`、`POST /api/brains/{brain_id}/qa-pairs/import`、`GET /api/brains/{brain_id}/qa-pairs`、`DELETE /api/brains/{brain_id}/qa-pairs/{pair_id}`。
- 沿用不改：命中引用形状 `RetrievalHit{id,score,text,source{kind,uri,title,chunk_index,page},metadata}`；脑不存在 404「brain {id} not found」；非 docs 脑 400「not a docs brain」；删除不存在对象 404「qa pair {id} not found」；触发策略 `auto/always` 两态与 `manual→auto` 折叠。

## 5. 改动清单

### 5.1 新增 `QAPair` 契约（`agenticx/studio/kb/contracts.py`，仅新增不改既有）

- 位置：`agenticx/studio/kb/contracts.py`，在 `KBDocument`（287 至 303）之后新增 `QAPair` 数据类；`agenticx/studio/kb/__init__.py` 的导入列表与 `__all__` 同步增加 `QAPair`。这两个文件除新增外不改任何既有字段、默认值或校验顺序。
- 改之前：无问答对实体，普通文档是唯一可检索单位，一文件多对只能整文件删改（探针②）。
- 改之后：

```python
@dataclass
class QAPair:
    """One curated question/answer entry, indexed as exactly one chunk."""

    id: str
    question: str
    answer: str
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    updated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)
```

`uuid` 已在该文件顶部导入（第 12 行）可直接用；如需在 contracts 内生成 id，用 `f"qa_{uuid.uuid4().hex[:12]}"` 照 `IngestJob.id` 的拼法（第 326 行）。

### 5.2 `KBRuntime` 问答对方法（`agenticx/studio/kb/runtime.py`，复用现有 store/FTS）

- 位置：`agenticx/studio/kb/runtime.py` 类 `KBRuntime` 内，在 `preview_chunks`（1267 行起）之前新增一节「qa pairs」；同文件类 `_DocumentRegistry`（534 至 601）之后新增同形状的 `_QAPairRegistry`（`qa_pairs.json`，不存在视为空表，`upsert/get/remove/list`，照 `_DocumentRegistry` 的锁与落盘写法，不另造持久化层）；`__init__`（623 至 645）内多一行 `self._qa_registry = _QAPairRegistry(base / "qa_pairs.json")`；`stats()`（1287 至 1300）返回字典加一键 `"qa_pair_count": len(self._qa_registry.list())`，其余键不动。
- 改之前：`KBRuntime` 只有文档进出（register/ingest/delete）与按文档删索引；问答对只能伪装成文档，切块、整文件删改、无校验的问题见探针②。
- 改之后：五个公开方法，全部同步、线程内走现有锁习惯（照 `register_document` 的 `with self._lock` 风格）：

```python
def upsert_qa_pair(self, question: str, answer: str, *, pair_id: Optional[str] = None) -> QAPair:
    q = str(question or "").strip()
    a = str(answer or "").strip()
    if not q:
        raise KBError("QA pair question is required")
    if not a:
        raise KBError("QA pair answer is required")
    existing = self._qa_registry.get(pair_id) if pair_id else None
    pid = existing.id if existing else f"qa_{uuid.uuid4().hex[:12]}"
    now = datetime.now(timezone.utc).isoformat()
    pair = QAPair(
        id=pid, question=q, answer=a,
        created_at=existing.created_at if existing else now,
        updated_at=now,
    )
    self._qa_registry.upsert(pair)
    self._index_qa_pair(pair)
    return pair
```

`_index_qa_pair(pair)` 内部（照 `ingest_document` 写 store/FTS 的两段，`runtime.py` 880 至 995 关键段）：

- `document_id = f"qa_{pair.id}"`，`chunk_id = f"{document_id}::000000"`，`text = f"Q: {pair.question}\nA: {pair.answer}"`。
- 向量嵌入只取问题文本：`_embed_texts(self._embedding(), [pair.question])`（决策理由：查询端是问题，问对问匹配最稳；答案侧词靠 FTS 全文与 hybrid 的 BM25 路召回。维度与文档同一道闸——嵌入回来维度不符时照 `ingest_document` 的口径抛 `KBError`，不得静默写入）。
- `self._store().upsert(ids=[chunk_id], texts=[text], embeddings=[...], metadatas=[{document_id, source_path: f"qa://{pair.id}", source_name: f"QA: {pair.question[:32]}", chunk_index: 0, kind: "qa", qa_id: pair.id, question: pair.question[:512]}])`。元数据值不得为 `None`（Chroma 拒绝，照 ingest 段注释处理：这里给的全是字符串/整数，无 None）。
- FTS：`self._fts().upsert_chunks(document_id=document_id, rows=[{"chunk_id": chunk_id, "source_path": f"qa://{pair.id}", "source_name": ..., "chunk_index": 0, "text": text}])`。`upsert_chunks` 本就先删该 document_id 的旧行再插入（`fts_index.py:65-100`），所以修改答案自动替换，无需先删。
- Chroma 同 id `upsert` 覆盖旧向量与文本，修改路径无需额外删除（`_ChromaBackend.upsert` 即 `collection.upsert`，runtime.py 418 至 440）。
- 父块展开不触发：chunk 无 `parent_id` 元数据，`_expand_parent_hits` 原样放行（1230 至 1264），整条文本不会被改写。

其余方法：

```python
def import_qa_pairs(self, pairs: List[Dict[str, Any]]) -> Dict[str, Any]:
    created: List[QAPair] = []
    failed: List[Dict[str, Any]] = []
    for index, raw in enumerate(pairs or []):
        if not isinstance(raw, dict):
            failed.append({"index": index, "error": "qa pair must be an object"})
            continue
        try:
            created.append(self.upsert_qa_pair(str(raw.get("question") or ""), str(raw.get("answer") or "")))
        except KBError as exc:
            failed.append({"index": index, "error": str(exc)})
    return {"created": len(created), "failed": failed, "pairs": [p.to_dict() for p in created]}
```

- `list_qa_pairs()` 返回 `[p.to_dict() for p in self._qa_registry.list()]`，排序照登记表插入序（不另排序）。
- `get_qa_pair(pair_id)` 返回登记表里的 `QAPair` 或 `None`。
- `delete_qa_pair(pair_id) -> bool`：登记表无此 id 返回 `False`；否则照 `delete_document`（758 至 791）的清理顺序删向量（`self._store().delete_by_document(document_id)`）、删 FTS（`self._fts().delete_document(document_id)`）、删登记行，返回 `True`。清理失败不得把已成功的登记删除翻成异常（照 `delete_document` 的注释口径，吞清理异常只记 warning）。
- 批量导入任何一条失败不回滚已成功条目，但每条失败都出现在 `failed` 列表里（含 index 与 error），禁止静默跳过。

### 5.3 脑路由四个问答对端点（`agenticx/brain/routes.py`，仅新增 handler）

- 位置：`agenticx/brain/routes.py` 的 `register_brain_routes` 内，放在 materials 一节（160 至 228）之后、jobs 一节之前；每条先 `rt = _require_docs_brain(brain_id)` 再调 `rt.runtime.*`（与 materials handler 同形状）。不改 `_require_docs_brain`、不改任何既有 handler。
- 改之前：脑上可加文档、不可加结构化问答对。
- 改之后：

| 端点 | 入参 | 成功返回 | 失败 |
| --- | --- | --- | --- |
| `POST /api/brains/{brain_id}/qa-pairs` | JSON `{question, answer}` | `{"ok": true, "pair": {...}}` | 非 dict 400「expected JSON object」；空问题/空答案 400（KBError 文案）；脑不存在 404；非 docs 脑 400 |
| `POST /api/brains/{brain_id}/qa-pairs/import` | JSON `{pairs: [{question, answer}, ...]}` | `{"ok": true, "created": n, "failed": [{index, error}], "pairs": [...]}` | 非 dict 或 `pairs` 非列表 400 |
| `GET /api/brains/{brain_id}/qa-pairs` | — | `{"ok": true, "count": n, "pairs": [...]}` | 脑不存在 404；非 docs 脑 400 |
| `DELETE /api/brains/{brain_id}/qa-pairs/{pair_id}` | — | `{"ok": true, "pair_id": id}` | 不存在 404「qa pair {pair_id} not found」 |

导入端点永远返回 200（部分成功是正常形状），逐条失败在 `failed` 数组里，不用 HTTP 状态码表达部分失败。

### 5.4 桌面最小面板（`desktop/`，只动下列三处 + 文案）

- 位置：新建 `desktop/src/components/settings/knowledge/QAPairsPanel.tsx`，形状照 `KnowledgeMaterialsPanel.tsx`（同目录，`Panel`/`st()` 模式、props 为 `{ api: KBApi }`）；在 `desktop/src/components/settings/brains/BrainsSettings.tsx` 的详情页签区（现 config/materials/debug 三页签，约 415 至 460 行的 docs 分支渲染处）增加 `qa` 页签——`detailTabs` 数组加一项、debug 分支旁加 `{detailTab === "qa" ? <QAPairsPanel api={kbApi} /> : null}`；`desktop/src/components/settings/knowledge/api.ts` 的 `KBApi` 接口与 `createKbApi` 实现各加四个方法（`listQAPairs/addQAPair/importQAPairs/deleteQAPair`，路径一律走既有 `p("/qa-pairs")` 拼法，照 `listDocuments` 139 至 165 段写法）。
- 改之前：桌面只能往脑里加文档，问答对无处录入（后端先行时只能 curl）。
- 改之后：选中 docs 脑 →「问答对」页签：上方单条表单（问题、答案、添加按钮），下方列表（问题预览 + 删除按钮），再下方批量导入文本框（粘贴 JSON 数组，解析错在面板内就近提示、不静默失败）。文案键加在 `desktop/locales/zh/settings.json` 与 `desktop/locales/en/settings.json` 的 `brains`/`knowledge` 命名空间下（键名自拟但两份文件必须同键，`message-parity` 测试会守）；组件内所有文案走 `st()`，不硬编码中英字符串。
- 面板不做编辑（改一条 = 删后重加，或后端 `upsert` 的 `pair_id` 更新留给后续）、不做分页、不做搜索框——列表量级按个人脑自用规模。

### 5.5 个人知识库半边保持原样（零生产改动）

- 位置：不修改 `agenticx/brain/mount.py`、`registry.py`、`types.py`、`search.py`，不修改 `agenticx/studio/kb/routes.py`、`manager.py`、`runtime.py` 的文档路径（register/ingest/search/delete）、`contracts.py` 的既有类，不修改 `agenticx/cli/agent_tools.py` 的 `knowledge_search/knowledge_read` 与 `meta_agent.py` 的策略块。
- 改之前：私有脑建、加文档、三通道检索、挂载隔离都已在（探针①④实测）。
- 改之后：仍是这样。本条只为这半边新增离线钉死（第 6 节 FR-1 至 FR-3），修任何一处现有行为都算越界，断言不符时停工回报（见 5.6）。

### 5.6 硬性生成要点（探针实测，照做否则会红）

- 造 `KBRuntime` 照 `tests/test_kb_runtime.py:82-86` 的 `_build_runtime`：假嵌入 dim=8、`chunk_size=200/chunk_overlap=20`、扩展名含 `.md/.json`、再把 `runtime._embedding_provider` 换成确定性替身（把 `_DeterministicEmbedding` 类整段抄进回归文件，勿 import 测试模块）。**Chroma 集合名必须 ≥3 字符**（用 `"ed098"`），探针用 `"t"` 时 ingest 直接 `InvalidArgumentError` 并把文档标 FAILED。
- 问答对回归的查询必须用问题原文（或含独特词的问题句），且断言排第一的依据写清是 bm25/hybrid：假嵌入对问题词的向量最优位于问题侧，答案侧独特词（如 `ED098ANSWER`）只该在返回文本里出现，不拿它当查询来赌向量排序。hybrid 假嵌入下分数可能并列（探针里两条同分 0.0325），所以「排第一」只在 bm25 单通道或「top-1 文本整条相等」两种断言下写死，hybrid 只断言集合包含与文本完整，不赌并列次序。
- 路由往返用例（FR-8）照 `tests/brain/test_registry_mount.py:14-37` 的隔离 fixture 造法：把 `agenticx.brain.registry` 模块的 `AGENTICX_HOME/BRAINS_ROOT/REGISTRY_FILE/CONFIG_YAML/AVATARS_ROOT/LEGACY_KB_REGISTRY` 与 `agenticx.avatar.registry.AVATARS_ROOT` 全指到 `tmp_path`，前后 `BrainRegistry.reset_for_tests()` + `KBManager.reset_for_tests()`。建脑走路由本身：`POST /api/brains` 传 `config` 时 `embedding.dim` 必须与假嵌入一致（设 8），`enabled=true`；`registry.create` 会把 `vector_store.path` 改写为脑存储根下的 `chroma`（registry.py 296 至 303），collection 默认 `"default"` 合规。
- 路由用例的嵌入替身挂载点：`monkeypatch.setattr("agenticx.studio.kb.runtime._build_embedding_provider", lambda spec: _DeterministicEmbedding(dim=8))`，必须在建脑之后、首次 search/qa 写入之前生效（提供方懒构建）。若实施时发现脑运行时在别处已缓存提供方实例，照 `_embedding_provider` 的懒加载语义调整挂载时机，但不得为此改运行时代码。
- 隔离用例（FR-2）用 `AvatarRegistry(tmp/avatars)` 建两个真实分身再建私有脑（照 `test_registry_mount.py:49-63`、`132` 的造法），断言矩阵按探针④逐格写：属主可见可显式挂载、他人不可见且显式挂载过滤为空、`None`/空串不可见、默认挂载只含 global、`brain_visible_to` 与 `resolve_mounted_brain_ids` 两面都断言。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/brain/mount.py`、`agenticx/brain/search.py`、`agenticx/studio/kb/routes.py`、`agenticx/studio/kb/manager.py`、`agenticx/studio/kb/fts_index.py`、`agenticx/cli/agent_tools.py` 或 `meta_agent.py`；禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的依赖或 `python_files`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 把含标记句的合成 md 注册并 `ingest_document`，THEN 状态 `DONE`、chunk 数 ≥1；以标记句中的词分别走 vector、bm25、hybrid 三通道 `search`，THEN 三通道 top-1 都是同一 chunk，`source.uri` 为原文件路径、`source.title` 为文件名、`source.chunk_index=0`、`metadata["document_id"]` 等于文档 id、返回文本含标记。这是个人库「加文档→聊天可检索带引用」的运行时钉死面。
  - AC-1.1：`tests/ed098_personal_qa_kb.check.py::test_personal_doc_ingest_and_citation_shape` 按 5.6 的造运行时，断言 `IngestReport.success==1`、状态 DONE、三通道 top-1 的 id 全等、`metadata.get("kind")` 为 `None`（文档 chunk 无 kind，钉现状）。
- **FR-2**：WHEN 隔离注册表内建分身 A、B，A 名下建一个 `scope=private` docs 脑、另建一个 global docs 脑，THEN `brain_visible_to(私有脑, A)` 为真、B 与 `None` 与空串均为假，global 脑对三者均为真；`resolve_mounted_brain_ids(brains_enabled=None)` 对三者都只含 global 脑；显式名单 `[私有脑]` 仅 A 得到 `[私有脑]`、B 与 `None` 得到 `[]`；无 owner 建私有脑抛 `BrainError`。
  - AC-2.1：`::test_private_brain_mount_isolation` 按 5.6 隔离造法逐格断言（两面各一轮），含 `pytest.raises(BrainError)` 一例。
- **FR-3**：WHEN 配置里 `retrieval.mode` 写旧值 `manual`，THEN `KBConfig.from_dict` 读出的 `mode` 为 `auto`；写 `always` 读出 `always`；`retrieval_mode=hybrid` 原样保留。钉死两态现状与 `manual` 已折叠的历史，不恢复三态。
  - AC-3.1：`::test_legacy_manual_mode_folds_to_auto` 三组 `from_dict` 断言。
- **FR-4**：WHEN 调用 `upsert_qa_pair("What is the ED098 refund window?", "ED098ANSWER refunds close thirty days after purchase date.")`，THEN 返回 `QAPair` 且 id 形如 `qa_` 前缀；以问题原文走 bm25 与 vector `search`，THEN top-1 命中文本恰好等于 `Q: What is the ED098 refund window?\nA: ED098ANSWER refunds close thirty days after purchase date.`，hit id 为 `qa_{pair_id}::000000`，`metadata["kind"]=="qa"`、`metadata["qa_id"]==pair_id`、`metadata["question"]` 等于问题，`source.title` 以 `QA: ` 开头；hybrid 只断言该条在结果集合内且文本完整。任何 chunk 都不得把问与答切开（命中集里不存在只含半条的 qa chunk）。
  - AC-4.1：`::test_qa_pair_upsert_search_returns_intact_pair` 按 5.6 查询口径断言三通道（hybrid 为集合断言）；另断言 `stats()["qa_pair_count"]==1`。
- **FR-5**：WHEN `import_qa_pairs` 收到 2 条合法、1 条缺 answer、1 条 question 为空白的列表，THEN 返回 `created==2`、`failed` 恰含 index 2 与 3 两项且各带非空 error、`list_qa_pairs()` 长度为 2；单独 `upsert_qa_pair("", "x")` 与 `upsert_qa_pair("x", " ")` 分别抛 `KBError` 且文案恰为第 4 节两条固定句。
  - AC-5.1：`::test_qa_bulk_import_validation` 与 `::test_qa_pair_requires_question_and_answer` 两例，前者断言计数与 failed 索引，后者用 `pytest.raises(KBError, match=...)` 断言两条校验句。
- **FR-6**：WHEN 对已存在 pair_id 用新 answer 再次 `upsert_qa_pair`，THEN 返回同一 id、`updated_at` 不早于 `created_at`；以问题查 bm25，THEN top-1 文本含新 answer 标记且全部命中文本不含旧 answer 标记；`list_qa_pairs()` 仍只有 1 条。
  - AC-6.1：`::test_qa_pair_update_replaces_answer` 断言 id 不变、新旧标记有无、条数不变。
- **FR-7**：WHEN `delete_qa_pair(pair_id)`，THEN 返回 `True`，`get_qa_pair` 为 `None`，以问题查三通道均无 `qa_id` 等于该 id 的命中，`stats()["qa_pair_count"]` 回到 0；再次删除同一 id 返回 `False`。
  - AC-7.1：`::test_qa_pair_delete_removes_index` 断言删除前后计数与三通道无命中（向量库该条确已删，不只是登记表删）。
- **FR-8**：WHEN 在隔离注册表内经脑路由建 global docs 脑（dim=8 配置）、`POST qa-pairs` 新增一条、`GET qa-pairs` 列表、`POST qa-pairs/import` 再导一条、`POST /api/brains/{id}/search` 以问题查，THEN 新增返回 `pair.question` 对齐、列表 `count` 递增、search top-1 命中文本整条为 `Q: …\nA: …` 且 `metadata.kind=="qa"`；`DELETE qa-pairs/{pair_id}` 后 search 不再命中该条；对新建 code 脑 `POST qa-pairs` 返回 400 且文案为「not a docs brain」。
  - AC-8.1：`::test_qa_routes_roundtrip` 用 `TestClient` 串上述五步（建脑也走路由），`::test_qa_route_rejects_code_brain` 单独钉 400。前置与挂载照 5.6（隔离 fixture 复制进本文件、假嵌入打在 `_build_embedding_provider`）。
- **FR-9**：WHEN 所选 docs 脑在桌面打开「问答对」页签，THEN 面板列出该脑全部问答对（问题可见），单条表单提交后列表多一条，删除按钮移除一条，JSON 文本框粘贴合法数组并导入后条数按成功数增加、解析失败时面板内出现错误提示。本条只规定行为面，桌面无自动化用例纳入完成判定（见第 7 节前置与第 10 节第 6 条）。
  - AC-9.1：桌面侧以 `desktop` 目录 `npm run build` 能通过类型检查（`tsc -p electron/tsconfig.json` 已在 build 内）且无新增类型错误为最低门槛；真机点击流不在离线判定内，交付记录里如实留空待目标机验。
- **NFR-1**：全程离线合成。不跳过必测用例（仅 `chromadb` 缺失时允许整文件 skip 并点名原因，见第 4 节记档口径），不连网、不用真实模型凭据、不起常驻服务。
  - AC-NFR1.1：完成判定命令输出不含 `skipped`（chromadb 在场时）；在 05-capabilities 根目录执行 `rg -n "socket|urllib|requests\.|http://|https://" tests/ed098_personal_qa_kb.check.py`，退出码为 1。
- **NFR-2**：问答对只复用现有 store/FTS 一条索引面，差异不出现第二套检索实现；新增代码限于第 9 节清单。
  - AC-NFR2.1：在 05-capabilities 执行 `git diff --name-only` 与 `git status --porcelain=v1`，改动只落在第 9 节清单内，没有依赖清单与既有测试文件变更。

## 7. 测试命令

运行前准备：在 05-capabilities 仓库根目录执行（实施落在该树，见第 9 节）。需要 Python ≥3.10 且装齐 KB 运行时依赖（chromadb 等，见 `pyproject.toml` 的 `desktop-runtime` 组）——本条实际验证解释器是起草机 `/opt/miniconda3/bin/python`（3.13.1），验证时 `python3` 必须指向它或同等环境；系统自带 3.9 的 `python3` 跑不起来本仓（探针首跑在 3.9 上于 pydantic 类型求值处失败，属环境事实）。不需要网络、嵌入模型凭据、Ollama、Docker 或目标机；`liteparse/soffice` 不需要（本条文档都是 md/json）。桌面面板（FR-9）另需在 `desktop/` 跑 `npm run build` 做类型门槛（不计入 7.1 判定命令，但交付记录须附其结果）。不要在 07-integration 里创建测试文件。

```bash
python3 -m pytest tests/ed098_personal_qa_kb.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib -rs
rg -n "socket|urllib|requests\.|http://|https://" tests/ed098_personal_qa_kb.check.py
```

第一条期望退出码 0。`chromadb` 在场时输出含 `10 passed`（FR-1 至 FR-8 的 10 个用例函数：FR-1 一例、FR-2 一例、FR-3 一例、FR-4 一例、FR-5 两例、FR-6 一例、FR-7 一例、FR-8 两例）且不含 `skipped`；缺 `chromadb` 时整文件 skip，`-rs` 输出须能看到点名缺失模块的原因，passed 数为 0。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3 -m pytest tests/ed098_personal_qa_kb.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib -rs`
- 说明：在 05-capabilities 仓库根目录执行。退出码为 0、输出为 `10 passed` 且无跳过，表示两半的离线钉死与问答对最小实现成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「个人知识库、问答对知识库」已在目标环境演示通过。收集到的用例不是 10 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed` 且 `status=failed`，并按 5.6 节停工，不改清单外生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

后端回滚：删除 `tests/ed098_personal_qa_kb.check.py`，并回退 `contracts.py` 的 `QAPair`、`__init__.py` 的导出、`runtime.py` 的 `_QAPairRegistry` 与五个 qa 方法及 `stats` 的 `qa_pair_count` 键、`brain/routes.py` 的四个 handler（四处均为纯新增，逐处删新增块即回到本条实施前，不动任何既有行为）；存量运行时目录里若已生成 `qa_pairs.json`，该文件随运行时目录留存或删除都不影响文档路径，删除即彻底回退。桌面回滚：删 `QAPairsPanel.tsx`、摘掉页签与 `api.ts` 四个方法、删 `settings.json` 两份新增键。注意：已通过问答对路由写入的 chunk 在回滚代码后成为无主索引行（登记表与清理方法一并消失），回滚说明须登记此残留，清理办法是删掉对应脑的 `kb_data`/chroma 对应 document_id 行或整脑重建——本条不预置自动清理。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。无开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 05-capabilities，路径相对该仓库根：

```text
agenticx/studio/kb/contracts.py
agenticx/studio/kb/__init__.py
agenticx/studio/kb/runtime.py
agenticx/brain/routes.py
tests/ed098_personal_qa_kb.check.py
desktop/src/components/settings/knowledge/QAPairsPanel.tsx
desktop/src/components/settings/knowledge/api.ts
desktop/src/components/settings/brains/BrainsSettings.tsx
desktop/locales/zh/settings.json
desktop/locales/en/settings.json
```

- 不得碰的文件或函数：`agenticx/brain/mount.py` 全部、`agenticx/brain/search.py` 全部（`search_docs_brains`、`read_kb_hit`、`_compact_hit`）、`agenticx/brain/registry.py` 全部、`agenticx/brain/types.py` 的 `BrainType/BrainScope/Brain`、`agenticx/brain/manager.py` 全部；`agenticx/studio/kb/routes.py`、`manager.py`、`jobs.py`、`fts_index.py`、`rrf.py`、`chunk_strategy.py` 全部；`runtime.py` 的 `register_document/ingest_document/delete_document/search/_chunk_text/_read_document_text/_build_embedding_provider`（只许新增 qa 方法与 `stats` 一键、`__init__` 一行）；`contracts.py` 的既有类与 `from_dict`；`agenticx/cli/agent_tools.py` 的 `_tool_knowledge_search/_tool_knowledge_read`；`agenticx/runtime/prompts/meta_agent.py` 的 `_build_kb_retrieval_policy_block`；`agenticx/studio/server.py`（脑路由已在该文件挂载，新增 handler 不需要动它）；既有测试 `tests/test_kb_runtime.py`、`tests/test_kb_routes.py`、`tests/test_kb_agent_tool.py`、`tests/test_meta_agent_kb_policy.py`、`tests/brain/test_registry_mount.py`；`pyproject.toml`；`desktop/package.json`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 开放决策（不阻塞起草，实施或验收时定）

1. **问答对字段集**：本条定为 id/question/answer/created_at/updated_at 五字段，刻意不收 tags/enabled（无消费方时收了也是死字段）。若验收时要「禁用某条对」或「按标签分组」，再各加一字段并补改检索过滤——届时 `search` 侧过滤点在 `KBRuntime.search` 而不是路由层，须另行改本条的 FR 面。
2. **旧 `/api/kb/*` 要不要同步加问答对路由**：本条只加脑路由（`/api/brains/{id}/qa-pairs`），因为个人形态在脑层、多脑共存时旧路由只能落到默认全局库。与 materials 的对称性支持只加脑路由；但若桌面旧知识库面板（`KnowledgeConfigPanel` 那页签体系）也要直接管全局库问答对，需要在 `kb/routes.py` 镜像四个 handler（多一处越界），验收时裁决。
3. **「命中排序调优证据」的收窄**：原判提到排序调优无证据。本条只钉「bm25/vector 排第一、hybrid 集合包含」且带 question 侧嵌入的构造性保证，不做真实模型下的排序评测。若投标演示要承诺排序指标，须另立评测条（真实嵌入 + 问答对样本集 + 命中率口径），不在本条顺手加。
4. **「个人」的解释边界**：本条按现行产品语义把个人知识库实现为「分身私有脑」而非「自然人账号库」。若清单评审口径要求按登录用户隔离（企业门户那套身份），本条不覆盖，须在 enterprise 侧另立条目并与第 9 节的 owner 语义对接。
5. **清单行何时划掉**：本条通过后仍建议保持黄色（理由见第 4 节）。但与 ED-099 不同，本条的问答对路由是随条新增并测过的——若验证人认定「私有脑隔离钉死 + 问答对路由往返 + 三通道整条命中」已构成纸面验收依据，且桌面面板 `npm run build` 通过，可在交付记录里裁决划掉 ED-098 行；裁决权在验证人/业主，本条不自封。若划线，建议在行尾留一字：「离线钉死，目标机演示待补」。
6. **桌面面板深度**：本条定最小面板（列表/单加/JSON 导入/删除）。编辑既有对（走 `upsert(pair_id=…)` 的更新能力后端已备）、搜索过滤、从文件批量导入问答对（复用上传控件收 `.json` 文件）都没做；FR-9 的真机点击流也未纳入完成判定。实施时若发现 `detailTabs` 页签机制与设想不合（如页签类型是硬编码联合类型），在第 9 节允许文件内调整即可，不必扩范围。
7. **实施模型**：`Suggested-Impl-Model` 待用户指定。后端部分（5.1 至 5.3）是「照既有形状加纯新增块」的确定性工作，适合中等实施模型；桌面面板（5.4）是标准设置页增量；两者都不需要顶配推理，但 5.6 的坑（集合名长度、假嵌入挂载点、hybrid 并列）必须照做，不得自行改口径。

## 决策记录（ED-098，协调方 2026-12-16 确认）

- 字段集最小：id/question/answer/created_at/updated_at，不加 tags/enabled。
- 旧 /api/kb/* 不镜像问答对路由，只走脑路由。
- 「个人」按分身私有脑语义，自然人账号级隔离另立。
- 桌面面板最小深度：列表/单加/JSON 粘贴导入/删除，编辑/搜索/文件导入不做。
- 划线口径：隔离钉死 + 路由往返 + 整条命中成立即划线，行尾注离线证据；真实嵌入排序与桌面真机点击流单列缺口。
