# ED-099 多格式文档上传解析

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与源码树 `05-capabilities` 分支 `feat/ed-capabilities`，两边提交都是 `ae03b4f4b`（05-capabilities 起草前已 `git merge --ff-only integration/enterprise-delivery` 快进成功，无冲突），2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

用真实合成文件把「多格式文档上传解析：Word、PDF、Excel 等」钉死在知识库入库的解析入口上：PDF、DOCX、PPTX 走原生 reader，MD/TXT/HTML/CSV/JSON 等文本族直读走文本 reader，XLSX 以及旧格式 DOC/PPT/XLS 走 LiteParse（内部调用 LibreOffice 的 `soffice` 做转换）；每种格式都断言抽取文本里出现合成标记且能切成至少一个 chunk；加密、损坏文件给出可见的解析失败；不支持的扩展名与超限文件在注册入口被拒。不新增解析器库、不写格式转换器，生产代码保持不动。清单原文「多格式文档上传解析：Word、PDF、Excel 等」保持黄色——网页上传的 HTTP 层与目标环境没有在本条验证，离线钉死不能代替它。

## 2. 根因与证据

对应主规划第 8 节：ED-099 属「中标后」项（主规划 119 行把 099 列入中标后不进入当前开发队列），本条是用户第 3B 批提前准入后的起草，不改变它的中标后属性。本条不对应单一 G 编号沿用 C-01 记账口径（见第 4 节）。

复核文件 `../wave0/05-review.md` 已通读并优先于 `../wave0/05.md`：第 1 行声明复核优先；第 10 行关于本条的裁定原文是「099 核网页上传后解析内容，不以本地解析器存在代替」。本条遵守后半句——用真实文件经解析入口抽取文本并断言内容，不以「解析器存在」或 mock 返回的假文本代替；前半句的网页上传 HTTP 层不在本条范围（见第 3 节 Out of scope 与第 4 节的黄值得出理由），故清单项不能由本条划掉。

`../wave0/05.md` 第 31 行把 ED-099 记为 A 已有待验：`agenticx/tools/document_text.py:23 LITEPARSE_REQUIRED_EXTS`，称多格式解析完整，pdf/docx/pptx 走原生读取，doc/ppt/xls/xlsx 与图片走 LiteParse 且 xls 与 xlsx 需 LibreOffice 外置依赖，建议测试为 `tests/tools/test_document_text.py` 与 `tests/tools/test_liteparse_adapter.py` 并以各一格式样例实测抽取文本。现有两份测试全部用假 reader / 假 LiteParse 适配器钉路由（见下表），没有任何一份用真实二进制文件抽取文本——这正是本条要补的离线合成钉死。

```mermaid
flowchart LR
  upload["POST /api/kb/documents 上传或 path 注册"] --> register["register_document 扩展名与体积门"]
  register --> ingest["ingest_document 解析段"]
  ingest --> read["_read_document_text 同步入口"]
  read -->|"md/txt 等纯文本"| plain["直接读文本"]
  read -->|"pdf/docx/pptx"| native["原生 reader fitz/python-docx/python-pptx"]
  read -->|"doc/ppt/xls/xlsx/图片"| lite["LiteParseAdapter.parse_to_text"]
  lite -->|".doc/.ppt/.xls/.xlsx"| soffice["soffice 做格式转换"]
  native -->|"失败且 LiteParse 可用"| lite
  plain --> text["统一纯文本"]
  native --> text
  soffice --> text
  lite --> text
  text --> chunk["_chunk_text 切块"]
  chunk --> embed["嵌入与写向量库 本条不验"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 清单行 ED-099 为 A 已有待验，建议以 `tests/tools/test_document_text.py`、`tests/tools/test_liteparse_adapter.py` 加各一格式样例实测抽取 | `../wave0/05.md` ED-099 行 | 31 |
| 复核裁定：099 核网页上传后解析内容，不以本地解析器存在代替 | `../wave0/05-review.md` | 10 |
| 知识库允许扩展名共 25 种：`.md/.markdown/.txt/.rst/.log`、`.pdf/.docx/.pptx/.doc/.ppt`、`.xls/.xlsx`、`.png/.jpg/.jpeg/.gif/.bmp`、`.html/.htm/.xml`、`.json/.csv/.tsv/.yaml/.yml` | `agenticx/studio/kb/contracts.py` 常量 `SUPPORTED_EXTENSIONS` | 35 至 67 |
| 默认体积上限 100MB，可由配置改；注册入口对未允许扩展名抛 `Unsupported file extension`，对超限抛 `File too large: {size} bytes (limit {n}MB)` | 同上类 `FileFilterSpec`；`agenticx/studio/kb/runtime.py` 方法 `register_document` | contracts.py 111 至 114；runtime.py 728 至 743 |
| 上传入口只做落盘与注册：multipart 文件流式写到 uploads 目录后调用 `register_document` 并提交 ingest job；本条钉的是它下游的注册门与解析入口，不经 HTTP | `agenticx/studio/kb/routes.py` 函数 `add_kb_document`（`POST /api/kb/documents`） | 204 至 250 |
| 解析状态端点把依赖讲清楚：LiteParse 读旧版 Office/Excel/图片，`soffice` 是 LiteParse 对 `.doc/.ppt/.xls/.xlsx` 的转换依赖，缺失时界面应预先警告 | 同上函数 `read_parser_status`（`GET /api/kb/parser_status`） | 138 至 192 |
| 统一解析入口按扩展名三路分流：纯文本直读；`.doc/.ppt/.xls/.xlsx` 与图片走 LiteParse 且前四者要求 LibreOffice；`.pdf/.docx/.pptx` 先走原生 reader 失败再回退 LiteParse；其余扩展名也走原生 reader | `agenticx/tools/document_text.py` 函数 `read_document_text` | 178 至 215 |
| 三组扩展名集合写死在同一文件：原生 `{".pdf", ".docx", ".pptx"}`、必须 LiteParse `{".doc", ".ppt", ".xls", ".xlsx", ".png", ".jpg", ".jpeg", ".gif", ".bmp"}`、必须 LibreOffice `{".doc", ".ppt", ".xls", ".xlsx"}`、纯文本 `{".md", ".txt", ".markdown", ".rst", ".log"}` | 同上 常量 `NATIVE_READER_EXTS`、`LITEPARSE_REQUIRED_EXTS`、`LIBREOFFICE_REQUIRED_EXTS`、`PLAIN_TEXT_EXTS` | 22 至 35 |
| 结构化失败码：`liteparse_missing`、`libreoffice_missing`、`parse_failed`、`empty_content`、`cancelled`，带 `user_message` 与可选 `install_hint`；LibreOffice 缺失判断是 PATH 上有 `soffice` 或 `libreoffice` | 同上 类 `DocumentTextError`、函数 `libreoffice_available` | 39 至 68 |
| 原生 reader 按扩展名映射分发：`.pdf`→PDFReader、`.docx`/`.doc`→WordReader、`.pptx`/`.ppt`→PowerPointReader、`.html`/`.xml` 等→TextReader、`.json`→JSONReader、`.csv`/`.tsv`→CSVReader；无映射时回落到 TextReader 并打 warning（所以直接调解析入口时 `.rtf` 会按原样文本返回，真正的拒绝只发生在注册门） | `agenticx/knowledge/readers/__init__.py` 常量 `EXTENSION_MAPPING`、函数 `get_reader` 的默认回落 | 32 至 54、107 至 109 |
| PDF 原生路径用 PyMuPDF（`fitz`）优先、pypdf 兜底，逐页拼成 `--- Page N ---` 分隔文本；加密 PDF 无密码时抛 `PDF requires password`；文本少于 50 字且 OCR 库可用时会走 OCR 替换（合成探针里短文本 PDF 的标记被 OCR 弄糊，见探针证据） | `agenticx/knowledge/readers/pdf_reader.py` 类 `PDFReader` 构造参数 `ocr_threshold=50`、方法 `_read_with_fitz` | 14 至 47、193 至 240 |
| DOCX 原生路径用 python-docx 读段落与表格；旧 `.doc` 在原生 WordReader 里靠 antiword/docx2txt，但统一入口根本不让 `.doc` 走原生，它走 LiteParse | `agenticx/knowledge/readers/word_reader.py` 方法 `_read_with_python_docx` | 188 至 230 |
| PPTX 原生路径用 python-pptx 逐页拼 `=== 幻灯片 N ===` 加形状文本与备注；旧 `.ppt` 同理不走原生 | `agenticx/knowledge/readers/powerpoint_reader.py` 方法 `_read_with_python_pptx` | 119 至 170 |
| LiteParse 适配器声明支持 `.pdf/.doc/.docx/.ppt/.pptx/.xls/.xlsx/.png/.jpg/.jpeg/.gif/.bmp`；文本抽取先取顶层 `text` 字段，非空直接返回，否则合并 `pages[*].text`；是否可用只看 PATH 上真有 `liteparse` 可执行文件或本地 `node_modules/.bin/liteparse`，裸 `npx` 不算 | `agenticx/tools/adapters/liteparse.py` 类 `LiteParseAdapter` 常量 `SUPPORTED_FORMATS`、静态方法 `_extract_text_content`、`is_available` | 50 至 95、239 至 260 |
| 知识库侧还有一份兼容旧引用的扩展名集合与同样的 LibreOffice 集合，`_read_document_text` 把 `DocumentTextError` 的 `user_message` 译成 `KBError`，LibreOffice 缺失时追加「安装完成后在资料列表重建该条索引即可」提示 | `agenticx/studio/kb/runtime.py` 常量 `_LITEPARSE_ONLY_EXTS`、`_LIBREOFFICE_REQUIRED_EXTS`，函数 `_read_document_text`、`_read_with_liteparse` | 1308 至 1321、1338 至 1397 |
| 入库链在解析段之后切块：`ingest_document` 调 `_read_document_text`，空文本抛 `Document produced empty text after parsing`，再由 `_chunk_text` 切块 | 同上 方法 `ingest_document` | 880 至 895 |
| 本条的解析入口是调试预览那条：`preview_chunks` 只做「解析 + 切块」、不嵌入不写库，与已有测试的用法一致（`test_preview_chunks_does_not_write_store`） | 同上 方法 `preview_chunks`；`tests/test_kb_runtime.py` 函数 `test_preview_chunks_does_not_write_store`、`_build_runtime` | runtime.py 1267 至 1283；test_kb_runtime.py 82 至 86、571 至 578 |
| 聊天工具面还有单文件 LiteParse 工具强行走 LiteParse（不走这三路分流），不存在或为空分别返回可见 `ERROR:`；本条不把它当知识库上传解析的证据，只登记它不用 | `agenticx/cli/agent_tools.py` 函数 `_tool_liteparse` | 12541 至 12570 |
| 现有解析测试全是假件路由测试：假 reader 返回固定文本、假 LiteParseAdapter 返回固定文本，只钉「哪条路被调用」与失败码；LiteParse 适配器测试在进程内伪造 `_run_liteparse_parse` 的 JSON 钉顶层 `text` 与 `pages` 两种形状 | `tests/tools/test_document_text.py`；`tests/tools/test_liteparse_adapter.py` 函数 `test_parse_maps_to_parsed_artifacts`、`test_parse_extracts_text_from_pages_when_top_text_missing` | test_document_text.py 全文；test_liteparse_adapter.py 44 至 117 |
| 知识库运行时测试同样用猴子补丁钉 LiteParse 路由与 LibreOffice 缺失的提示，不读真实文件 | `tests/test_kb_runtime.py` 函数 `test_read_document_text_routes_liteparse_only_exts`、`test_read_with_liteparse_raises_when_libreoffice_missing` | 887 至 930 左右 |
| 桌面运行时已声明真实解析库：PyMuPDF、pypdf、python-docx、python-pptx 在 `desktop-runtime` 依赖组里，原生三格式的生成与读取都靠它们；项目要求 Python ≥3.10，默认收集文件模式只有 `test_*.py` | `pyproject.toml` | 15、79 至 93、306 |
| 起草时在 05-capabilities 的一次性探针进程里以合成文件实测（解释器 `/opt/miniconda3/bin/python` 3.13.1，`soffice` 在 `/opt/homebrew/bin/soffice`，`liteparse` 在 `/opt/homebrew/bin/liteparse`，均为本条环境事实，不是产品承诺）。结果：长文本 PDF（>50 字）的标记原样回来且带 `--- Page 1 ---`；DOCX 标记原样回来；PPTX 标题标记与 `=== 幻灯片 1 ===` 都在；XLSX 在列宽设为 40 时标记整 token 回来（`'ED099XLSXMARKER    cellbee\nsecondrowtoken'`），用默认窄列时 LiteParse 转出的 PDF 会截断成长 token 的前缀（`ED099XLS`）——这是转换呈现层行为，本条测试生成 XLSX 时必须把列宽设大；XLS/DOC/PPT 三个旧格式由 `soffice --headless --convert-to` 从新格式转出后都能经 LiteParse 抽出标记；MD/TXT 标记直读回来；HTML 经 TextReader 原样返回含标签的原文（不剥标签，见第 10 节待决）；CSV 返回 `name: …\nvalue: …` 形状；JSON 返回 `k: …` 形状；加密 PDF 报 `KBError: 解析 enc.pdf 失败：PDF requires password`；损坏 PDF 报 `KBError: 解析 … 失败：Failed to open file … as type pdf.`；空 PDF 报 `Cannot open empty file`；损坏 DOCX 报 `解析 bad.docx 失败：Package not found at …`；损坏 XLSX 报 `LiteParse 解析 bad.xlsx 失败：liteparse parse failed: … Conversion failed: LibreOffice conversion succeeded but output PDF not found …`；`.rtf` 在 `register_document` 被拒（`Unsupported file extension '.rtf'`）但直接调 `_read_document_text` 会回落 TextReader 原样返回——拒绝只在注册门；超过配置上限的文件在注册门被拒（`File too large: 1048586 bytes (limit 1MB)`，探针用 1MB 配置） | 同上解析入口，进程内观测（探针脚本未入仓库，结论已逐条抄出处） | 见上各行锚点 |

结论：五组格式（Word、PDF、Excel、旧格式 Office、文本族）在知识库解析入口上已经真实发生过抽取，缺的只是离线可重复的合成回归。本条只新增这一份回归，生产代码保持不动；清单项仍要网页上传后解析的留痕，这条测试不能代替它。

## 3. In scope / Out of scope

### In scope

- 在 05-capabilities 仓库根新增 `tests/ed099_multiformat_parsing.check.py`。它用 KB 运行时构造器建一个临时注册目录，生成每格式一份最小真实文件，经 `preview_chunks`（解析 + 切块）断言标记出现、经 `register_document` 断言注册门的拒绝形状（见 5.1、6）。
- 钉死五组结果：原生组 PDF/DOCX/PPTX 各自抽出标记；文本族 MD/TXT/HTML/CSV/JSON 与同路径的 XML/YAML/TSV/LOG/RST/MARKDOWN/HTM 各自抽出标记；LiteParse 组 XLSX/XLS/DOC/PPT 在 `liteparse` 与 `soffice` 都可用时抽出标记、缺任一二进制时整组跳过并写明缺哪个（见 5.1 的环境门）；失败组加密 PDF、损坏 PDF/DOCX/XLSX 给出可见失败；注册门组 `.rtf` 扩展名被拒、超限文件被拒。
- 交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`sheet` 保持 `yellow`，`target_capture` 保持 `blocked`（见第 4 节）。

### Out of scope

- 新的解析器库、格式转换器、新的扩展名。文本抽取的失败码、注册门文案、原生 reader 与 LiteParse 适配器的现有行为都不改。不给 `.rtf`、`.odt`、`.epub` 等加支持。
- 网页上传的 HTTP 层（multipart 收文件、落盘改名、job 提交的端到端）与浏览器界面。`05-review.md` 第 10 行要核的是网页上传后解析内容，本条只钉它下游的注册门与解析 + 切块入口（登记在第 10 节待决，不在本条偷偷扩大）。
- 真正的入库闭环：嵌入、写向量库、检索命中。`preview_chunks` 停在切块之前（runtime.py 1267 至 1283 的注释即「without embedding/writing」）。
- Office 生成侧（ED-018）与执行环境办公库（ED-017）。Excel/Word/PPT 的「写出」能力不在本条，只钉「读入」。
- 图片 OCR（`.png/.jpg/.jpeg/.gif/.bmp`）。它们在允许清单里走 LiteParse，但清单原文是 Word/PDF/Excel 等文档解析，本条不钉图片，也不把它计为缺口。
- HTML 剥标签。TextReader 对 HTML 原样返回含标签文本是现状，本条钉现状；要不要剥标签另立项（见第 10 节）。
- 旧格式的原生 reader 分支（WordReader 的 antiword、`read` 对 `.doc` 的分支，PPTReader 对 `.ppt` 抛错）。统一入口让这些扩展名走 LiteParse，本条不唤醒原生旧格式分支。
- 聊天工具面 `_tool_liteparse` 的行为。本条的解析面是知识库入口。
- 真实用户文档、真实会话、目标机留痕。全部样本由测试代码当场合成（`.doc/.ppt/.xls` 用本机 `soffice` 从合成的新格式文件转出）。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。网页上传留痕仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-099`。`plan` 为 `2026-12-16-ed-099-multiformat-parsing`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「多格式文档上传解析：Word、PDF、Excel 等」，不是离线命令本身。本条这项保持 `blocked`。哪怕离线命令全过且无跳过，也不得把 `status` 写成 `passed`——网页上传 HTTP 层、嵌入入库闭环与目标环境（`liteparse`/`soffice` 是否装齐）都不在本条。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。第一段只有在退出码为 0、输出为第 6 节的全部用例通过且无跳过时才记 `passed`。LiteParse 组因缺二进制跳过（哪怕其余全过）记 `offline_pin=blocked`，此时的跳过原因必须在 `stdout_file` 里能看到写明缺哪个二进制。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有四条：

1. 表内验收要的是网页上传后解析内容（`05-review.md` 第 10 行）。本条经 `preview_chunks`/`register_document` 复现的是知识库解析入口，没有经 HTTP 上传层，也没有浏览器留痕。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. `05-review.md` 第 1 行写明 `05.md` 里的线索尚未实际验收。新的合成测试仍是线索。
4. Excel 与旧格式依赖目标机装齐 `liteparse` 与 `soffice`；本条明确把目标机环境留在 blocked。是否凭本条划线由验证人/业主裁决（见第 10 节），不在本条自封。

本条沿用的既有字符串与形状，不新造同义名：

- 注册门拒绝：`Unsupported file extension '.rtf'`（含上行允许清单）、`File too large: {size} bytes (limit {n}MB)`，均以 `KBError` 抛出。
- 加密 PDF 失败：`KBError` 文案包含 `PDF requires password`。
- 损坏文件失败：`KBError` 文案以「解析 {文件名} 失败」开头（原生路径）或「LiteParse 解析 {文件名} 失败」开头（LiteParse 路径）。
- 签名标记：`ED099-PDF-MARKER`（空格分隔三段）、`ED099-DOCX-MARKER`、`ED099-PPTX-MARKER`、`ED099XLSXMARKER`、`ED099XLSMARKER`、`ED099DOCMARKER`、`ED099PPTMARKER`、`ED099-MD-MARKER`、`ED099-TXT-MARKER`、`ED099-HTML-MARKER`、`ED099-CSV-MARKER`、`ED099-JSON-MARKER`，以及文本族同路径组的 `ED099-TEXT-MARKER`。
- PDF 分隔：`--- Page 1 ---`；PPTX 页眉：`=== 幻灯片 1 ===`。

## 5. 改动清单

### 5.1 新增离线合成回归（预期零生产改动）

- 位置：只在 05-capabilities 仓库根新建 `tests/ed099_multiformat_parsing.check.py`。文件名不是 `test_*.py`，默认套件不会收它。07-integration 不新增这个测试文件。文件头模块说明写明五组钉死，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。`tests/tools/test_document_text.py` 与 `tests/tools/test_liteparse_adapter.py` 用假件钉路由与失败码，`tests/test_kb_runtime.py` 用猴子补丁钉 LiteParse 路由；没有一份用真实二进制文件经知识库入口断言抽取文本。
- 改之后：写入下面这个文件。期望值全部是独立字面量，样本全部当场合成、不读仓库 fixture、不连网。运行时的造法照 `tests/test_kb_runtime.py:82-86` 的 `_build_runtime`：`KBRuntime(config=KBConfig(enabled=True, vector_store=VectorStoreSpec(backend="chroma", path=str(tmp_path/"chroma"), collection="t"), embedding=EmbeddingSpec(provider="ollama", model="bge-m3", dim=8), chunking=ChunkingSpec(strategy="recursive", chunk_size=200, chunk_overlap=20), file_filters=FileFilterSpec(extensions=list(SUPPORTED_EXTENSIONS), max_file_size_mb=1), retrieval=RetrievalSpec(top_k=3)), registry_dir=tmp_path/"kb")`。注意体积上限这里设 1MB 只为超限用例；其余合成文件都远小于 1MB。`preview_chunks` 不调嵌入提供方，不需要确定性嵌入替身（若构造器急切构建嵌入而报错，照 `_build_runtime` 补一行确定性替身，但不得为此改运行时代码）。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/tools/document_text.py`、`agenticx/knowledge/readers/` 任何文件、`agenticx/tools/adapters/liteparse.py`、`agenticx/studio/kb/runtime.py`、`agenticx/studio/kb/contracts.py` 或 `agenticx/studio/kb/routes.py`。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的依赖或 `python_files`。

生成要点（硬性，探针证据已证，不照做会红）：

- PDF 用 PyMuPDF 现场生成：`page.insert_text((72, 72), "ED099 PDF MARKER sentence with enough length to exceed the ocr threshold words here", fontsize=11)`。文本必须远超 50 字，否则 PDFReader 会走 OCR 把连字符与空格弄糊（探针实测短文本被 OCR 改写）。断言 `--- Page 1 ---` 在拼接文本里，三个词 `ED099`/`PDF`/`MARKER` 都在。
- XLSX/XLS 用 openpyxl 现场生成，且必须把列宽设大：`ws.column_dimensions["A"].width = 40`、`ws.column_dimensions["B"].width = 40`，再写 `A1="ED099XLSXMARKER"`、`A2="secondrowtoken"`、`B1="cellbee"`。不设列宽时 LiteParse 经 `soffice` 转出的 PDF 会把长 token 截断成前缀（探针实测 `ED099XLS`），断言会莫名失败——不要靠放宽断言绕过，要按这里设列宽。XLS 由同一 xlsx 经 `soffice --headless --convert-to xls` 转出，标记为 `ED099XLSMARKER`（同法设列宽后用此 token 单独生成一份 xlsx 再转换，不要复用 XLSX 的 token 名混断言）。
- DOC/PPT 旧格式由合成的 docx/pptx 经 `soffice --headless --convert-to doc|ppt` 转出（转换命令超时 120 秒），标记分别为 `ED099DOCMARKER`、`ED099PPTMARKER`。
- 环境门：LiteParse 组每个用例先检查 `shutil.which("liteparse")` 与 `shutil.which("soffice")`（或 `libreoffice`），缺哪个就 `pytest.skip(f"blocked-env: missing {name} ...")`，原因必须写出缺失的二进制名。DOC/PPT/XLS 的生成本身也要 `soffice`，没有它整组跳过、不生成。原生组与文本族不设环境门：它们依赖的库（fitz/python-docx/python-pptx/openpyxl）缺失时该用例跳过并同样写明缺哪个模块——按第 4 节，这类跳过使 `offline_pin=blocked`，不能记 passed。

用例清单（共 19 个，实施时函数名与函数体一一对应，不得增删合并）：

| 用例函数 | 格式与入口 | 断言要点 |
| --- | --- | --- |
| `test_pdf_native_parse` | PDF → `preview_chunks` | 拼接 chunk 文本含 `--- Page 1 ---` 与 `ED099`、`PDF`、`MARKER`；chunk 数 ≥1 |
| `test_docx_native_parse` | DOCX → `preview_chunks` | 含 `ED099-DOCX-MARKER` 整 token；chunk 数 ≥1 |
| `test_pptx_native_parse` | PPTX → `preview_chunks` | 含 `=== 幻灯片 1 ===` 与 `ED099-PPTX-MARKER` |
| `test_md_direct_parse` | MD → `preview_chunks` | 含 `ED099-MD-MARKER` |
| `test_txt_direct_parse` | TXT → `preview_chunks` | 含 `ED099-TXT-MARKER` |
| `test_html_raw_text_parse` | HTML → `preview_chunks` | 含 `ED099-HTML-MARKER`（现状是含标签原文，本条钉现状见 FR-2） |
| `test_csv_parse` | CSV → `preview_chunks` | 含 `ED099-CSV-MARKER` |
| `test_json_parse` | JSON → `preview_chunks` | 含 `ED099-JSON-MARKER` |
| `test_text_family_parse` | `.xml/.yaml/.yml/.tsv/.log/.rst/.markdown/.htm` 逐个 → `preview_chunks` | 每种都含 `ED099-TEXT-MARKER`（与上各路同 reader 路径，合并在一例断言） |
| `test_xlsx_liteparse_parse` | XLSX → `preview_chunks`（环境门） | 含 `ED099XLSXMARKER` 整 token 与 `secondrowtoken` |
| `test_xls_liteparse_parse` | XLS（soffice 转出）→ `preview_chunks`（环境门） | 含 `ED099XLSMARKER` 整 token |
| `test_doc_legacy_liteparse_parse` | DOC（soffice 转出）→ `preview_chunks`（环境门） | 含 `ED099DOCMARKER` |
| `test_ppt_legacy_liteparse_parse` | PPT（soffice 转出）→ `preview_chunks`（环境门） | 含 `ED099PPTMARKER` |
| `test_unsupported_extension_rejected_at_register` | `.rtf` → `register_document` | 抛 `KBError`，文案含 `Unsupported file extension '.rtf'` |
| `test_oversize_rejected_at_register` | >1MB 的 `.md` → `register_document` | 抛 `KBError`，文案含 `File too large:` 与 `1MB` |
| `test_encrypted_pdf_fails_with_password_error` | 加密 PDF（PyMuPDF 以 `encryption=PDF_ENCRYPT_AES_256` 与口令生成）→ `preview_chunks` | 抛 `KBError`，文案含 `PDF requires password` |
| `test_corrupt_pdf_fails_parse_failed` | 仅 `%PDF-1.4 garbage` 的假 PDF → `preview_chunks` | 抛 `KBError`，文案含 `corrupt.pdf` 与「解析」 |
| `test_corrupt_docx_fails_parse_failed` | 仅 `PK\x03\x04 garbage` 的假 DOCX → `preview_chunks` | 抛 `KBError`，文案含 `bad.docx` 与「解析」 |
| `test_corrupt_xlsx_fails_parse_failed` | 仅 `PK\x03\x04 garbage` 的假 XLSX → `preview_chunks`（环境门） | 抛 `KBError`，文案含 `bad.xlsx` 与「LiteParse 解析」 |

`preview_chunks` 的调用统一为 `runtime.preview_chunks(str(path), chunking=ChunkingSpec(strategy="recursive", chunk_size=200, chunk_overlap=20))`，断言时把返回的每个 chunk 的 `text` 字段拼起来再查标记，并断言列表非空（这就是解析到切块的交接面）。注册门两个用例不走 `preview_chunks`，直接调 `register_document(str(path))` 并用 `pytest.raises(KBError)`。

代码骨架（函数体照此写，行文可调但断言字面量与生成要点不变）：

```python
#!/usr/bin/env python3
"""ED-099 KB ingestion: real synthetic files parsed per format.

Author: Damon Li
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from agenticx.studio.kb.contracts import (
    SUPPORTED_EXTENSIONS,
    ChunkingSpec,
    EmbeddingSpec,
    FileFilterSpec,
    KBConfig,
    KBError,
    RetrievalSpec,
    VectorStoreSpec,
)
from agenticx.studio.kb.runtime import KBRuntime

_CHUNKING = ChunkingSpec(strategy="recursive", chunk_size=200, chunk_overlap=20)


def _runtime(tmp_path: Path) -> KBRuntime:
    return KBRuntime(
        config=KBConfig(
            enabled=True,
            vector_store=VectorStoreSpec(
                backend="chroma", path=str(tmp_path / "chroma"), collection="t"
            ),
            embedding=EmbeddingSpec(provider="ollama", model="bge-m3", dim=8),
            chunking=_CHUNKING,
            file_filters=FileFilterSpec(
                extensions=list(SUPPORTED_EXTENSIONS), max_file_size_mb=1
            ),
            retrieval=RetrievalSpec(top_k=3),
        ),
        registry_dir=tmp_path / "kb",
    )


def _joined(runtime: KBRuntime, path: Path) -> str:
    chunks = runtime.preview_chunks(str(path), chunking=_CHUNKING)
    assert chunks
    return "\n".join(str(c["text"]) for c in chunks)


def _require_liteparse_env() -> None:
    for name in ("liteparse",):
        if shutil.which(name) is None:
            pytest.skip(f"blocked-env: missing {name} binary for LiteParse formats")
    if shutil.which("soffice") is None and shutil.which("libreoffice") is None:
        pytest.skip("blocked-env: missing soffice binary for LibreOffice formats")


def _soffice_convert(tmp_path: Path, src: Path, fmt: str) -> Path:
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    assert soffice is not None  # guarded by _require_liteparse_env
    proc = subprocess.run(
        [soffice, "--headless", "--convert-to", fmt, "--outdir", str(tmp_path), str(src)],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    out = tmp_path / f"{src.stem}.{fmt}"
    assert out.exists()
    return out
```

其余每个生成器与用例照用例清单表写满；生成器里 import 相应库时用 `pytest.importorskip("fitz")` 等守卫并在模块名缺失时跳过（原因写明模块名），但正常验证环境（装齐 `desktop-runtime` 依赖）不应触发这些跳过。HTML 用例直接写含标签的字符串断言原材料里的标记，不做任何剥标签期望。文本族同路径组用一个循环写齐八种扩展名的文件、逐个断言同一标记。

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/tools/document_text.py` 的 `read_document_text` 与三组扩展名常量、`agenticx/knowledge/readers/` 的任何 reader、`agenticx/tools/adapters/liteparse.py` 的 `_extract_text_content` 与 `is_available`、`agenticx/studio/kb/runtime.py` 的 `register_document`/`preview_chunks`/`_read_document_text`、`agenticx/studio/kb/contracts.py` 的 `SUPPORTED_EXTENSIONS`、`agenticx/studio/kb/routes.py` 的上传与状态端点。
- 改之前：原生三格式、文本族、LiteParse 四格式的抽取已经发生（探针实测），注册门与体积门已经生效。
- 改之后：仍是这样。本条不增加扩展名、不改 HTML 行为、不跳过 LiteParse 回退、不动任何错误码或文案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 以 PyMuPDF 生成含长句标记的 PDF、以 python-docx 生成含标记段落的 DOCX、以 python-pptx 生成含标记标题的一页 PPTX，THEN 经 `preview_chunks` 得到的拼接 chunk 文本分别含 `--- Page 1 ---` 与 `ED099`/`PDF`/`MARKER`、含 `ED099-DOCX-MARKER` 整 token、含 `=== 幻灯片 1 ===` 与 `ED099-PPTX-MARKER`；每个用例的 chunk 列表非空。这是 Word/PDF/PPT 三类「等」字头里走原生 reader 的那部分。
  - AC-1.1：`tests/ed099_multiformat_parsing.check.py::test_pdf_native_parse`、`::test_docx_native_parse`、`::test_pptx_native_parse` 按 5.1 用例清单断言，三个用例全过且无跳过（依赖 `desktop-runtime` 已声明的四个库，见第 7 节前置）。
- **FR-2**：WHEN 分别写入含标记的 MD、TXT、HTML、CSV、JSON 文件，以及 `.xml/.yaml/.yml/.tsv/.log/.rst/.markdown/.htm` 同路径文本族文件，THEN 经 `preview_chunks` 都能抽出各自标记（HTML 是含标签原文里嵌着标记，与现状一致）。
  - AC-2.1：`::test_md_direct_parse`、`::test_txt_direct_parse`、`::test_html_raw_text_parse`、`::test_csv_parse`、`::test_json_parse`、`::test_text_family_parse` 六个用例按 5.1 断言标记出现，chunk 列表非空。
- **FR-3**：WHEN `liteparse` 与 `soffice` 都在 PATH 上，以 openpyxl 生成列宽 40 的 XLSX（A1 全 token、B1/A2 另一批 token）、以 `soffice` 转出 XLS/DOC/PPT，THEN 经 `preview_chunks` 分别抽出 `ED099XLSXMARKER` 与 `secondrowtoken`、`ED099XLSMARKER`、`ED099DOCMARKER`、`ED099PPTMARKER`；缺任一二进制时整组跳过，每个跳过原因必须点名缺失的二进制。
  - AC-3.1：`::test_xlsx_liteparse_parse`、`::test_xls_liteparse_parse`、`::test_doc_legacy_liteparse_parse`、`::test_ppt_legacy_liteparse_parse` 四个用例按 5.1 的列宽与标记断言。验证环境装齐这两个二进制时四例全过无跳过；缺失时四例全跳过且 `pytest -rs` 输出含 `blocked-env: missing`，并按第 4 节把 `offline_pin` 记 `blocked`。
- **FR-4**：WHEN 解析加密 PDF、内容损坏的 PDF 与 DOCX、内容损坏的 XLSX，THEN 分别抛出 `KBError`，文案依次包含 `PDF requires password`、文件名与「解析」、文件名与「解析」、「LiteParse 解析」与文件名；不返回假文本。
  - AC-4.1：`::test_encrypted_pdf_fails_with_password_error`、`::test_corrupt_pdf_fails_parse_failed`、`::test_corrupt_docx_fails_parse_failed` 三例不断言库版本相关的底层英文原文，只断言上述稳定片段。`::test_corrupt_xlsx_fails_parse_failed` 受同一环境门约束（缺二进制跳过），可用时断言 `bad.xlsx` 与 `LiteParse 解析` 都在文案里。
- **FR-5**：WHEN 向注册入口提交不在允许清单内的 `.rtf` 文件、以及超过配置上限（本条设 1MB）实际字节数的文件，THEN 均抛 `KBError`，文案分别含 `Unsupported file extension '.rtf'` 与 `File too large:` 及 `1MB`。
  - AC-5.1：`::test_unsupported_extension_rejected_at_register` 与 `::test_oversize_rejected_at_register` 按 5.1 用 `pytest.raises(KBError)` 断言文案片段。注意 `.rtf` 的拒绝只发生在注册门——直接调解析入口会回落 TextReader 原样返回，本条不在解析入口对该形状做断言。
- **FR-6**：WHEN 任一成功格式的文本交给切块（即 `preview_chunks` 的返回），THEN chunk 列表非空且每个 chunk 都有字符串 `text` 字段，拼接后包含该格式的标记——抽取结果真的进入了切块交接面，不是停在「解析函数返回非空」。
  - AC-6.1：5.1 的 `_joined` helper 对每个成功用例都先断言列表非空再拼接查标记；FR-1 至 FR-3 的全部成功用例共用这一条断言路径。
- **NFR-1**：全程离线合成。不跳过除环境门以外的任何用例、不连网、不读真实用户文档、不起服务、不调用嵌入提供方。
  - AC-NFR1.1：在 05-capabilities 根目录执行 `rg -n "socket|urllib|requests\.|http://|https://" tests/ed099_multiformat_parsing.check.py`，退出码为 1（`soffice` 子进程调用与本地文件读写不算出网）。完成判定命令的输出在装齐依赖与两个二进制的环境含 `19 passed` 且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 05-capabilities。生产模块、既有解析测试保持不动。
  - AC-NFR2.1：在 05-capabilities 执行 `git diff --name-only` 与 `git status --porcelain=v1`，产品改动只有 `tests/ed099_multiformat_parsing.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 05-capabilities 仓库根目录执行。需要 Python ≥3.10 且装齐 `desktop-runtime` 依赖（PyMuPDF、pypdf、python-docx、python-pptx 见 `pyproject.toml:87-90`）外加 openpyxl（生成 XLSX 用；起草机 miniconda 3.13.1 上四者与 openpyxl 都在）。LiteParse 组额外需要 PATH 上有 `liteparse` 与 `soffice`（或 `libreoffice`）——起草机上分别为 `/opt/homebrew/bin/liteparse` 与 `/opt/homebrew/bin/soffice`，缺哪个该组四个用例跳过并点名。不需要网络、模型凭据、Docker 或目标机。XLS/DOC/PPT 三例含一次 `soffice --headless --convert-to`，整份命令耗时以分钟计属正常。不要在 07-integration 里创建这个测试文件。

```bash
python3 -m pytest tests/ed099_multiformat_parsing.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib -rs
rg -n "socket|urllib|requests\.|http://|https://" tests/ed099_multiformat_parsing.check.py
```

第一条期望退出码 0。装齐依赖与两个二进制时输出含 `19 passed` 且不含 `skipped`；缺 `liteparse` 或 `soffice` 时输出含 `SKIPPED`，`    ./tests/ed099_multiformat_parsing.check.py` 后必须能看到 `blocked-env: missing` 的点名原因，passed 数相应减少（LiteParse 四例与损坏 XLSX 一例共五例跳过）。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3 -m pytest tests/ed099_multiformat_parsing.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib -rs`
- 说明：在 05-capabilities 仓库根目录执行。退出码为 0、用例总数为 19 表示离线钉死成立，C-01 的 `reason` 第一段据跳过情况定档：无跳过记 `offline_pin=passed`，仅环境门跳过记 `offline_pin=blocked`，断言不符记 `offline_pin=failed` 且 `status=failed`（按 5.1 节停工，不改生产代码）。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「多格式文档上传解析：Word、PDF、Excel 等」可以划掉。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 05-capabilities 的 `tests/ed099_multiformat_parsing.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键、依赖或数据变更（测试运行时只在 pytest 的 `tmp_path` 下生成合成文件，`soffice` 转换输出也落在 `tmp_path` 内）。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 05-capabilities，路径相对该仓库根：

```text
tests/ed099_multiformat_parsing.check.py
```

- 不得碰的文件或函数：`agenticx/tools/document_text.py` 的 `read_document_text`、`_read_with_liteparse`、`_read_with_native_reader` 及四组扩展名常量与 `DocumentTextError`；`agenticx/knowledge/readers/__init__.py` 的 `EXTENSION_MAPPING` 与 `get_reader`；`agenticx/knowledge/readers/pdf_reader.py`、`word_reader.py`、`powerpoint_reader.py` 的全部 reader；`agenticx/tools/adapters/liteparse.py` 的 `LiteParseAdapter`（含 `_extract_text_content`、`is_available`、`parse_to_text`）；`agenticx/studio/kb/runtime.py` 的 `register_document`、`preview_chunks`、`ingest_document`、`_read_document_text`、`_read_with_liteparse`；`agenticx/studio/kb/contracts.py` 的 `SUPPORTED_EXTENSIONS` 与 `FileFilterSpec`；`agenticx/studio/kb/routes.py` 的 `add_kb_document` 与 `read_parser_status`；`agenticx/cli/agent_tools.py` 的 `_tool_liteparse`；`tests/tools/test_document_text.py`、`tests/tools/test_liteparse_adapter.py`、`tests/test_kb_runtime.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 开放决策（不阻塞起草，实施或验收时定）

1. **清单行何时划掉**：本条通过后仍建议保持黄色（理由见第 4 节）。若业主/验证人认定「注册门 + 解析 + 切块」即为上传解析的等价证据且目标环境装齐两个二进制，可在交付记录里另行裁决划线；本条不自封。
2. **网页上传 HTTP 层**：`POST /api/kb/documents` 的 multipart 落盘与 job 提交没有经本条验证。若要补这一层，应另起一条或在本条验收后追加（需注意它会触发嵌入入库，范围显著扩大）。
3. **HTML 是否应剥标签**：现状是 TextReader 原样返回，本条钉现状。剥标签是独立产品决策，不在本条顺手做。
4. **旧三格式的生成成本**：DOC/PPT/XLS 在测试内经 `soffice` 子进程转换生成，耗时数十秒量级。若实施环境跑不动，可先把这三例降为环境门里的可选组并在交付记录里写明，但不得静默删除断言——删减须回头改本条的用例数与 FR-3 口径。
5. **实施模型**：`Suggested-Impl-Model` 待用户指定；本条文件是「照 5.1 生成要点与用例清单写满」的确定性工作，适合中等实施模型，但具体人选由用户定。
