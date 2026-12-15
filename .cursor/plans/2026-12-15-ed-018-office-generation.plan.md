# ed-018-office-generation

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15（本文 2026-12-15 独立复核退修）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

用户在产品对话里调用新工具即可按其给定的标题、段落、表格、幻灯片与行内容生成五类真实办公文件（清单哈希供 ED-019 核验）；验收以每次唯一标记与真实中文内容回读为准，不把固定字样写进用户文件。

## 2. 根因与证据

对应主规划 G-04（`2026-12-15-enterprise-delivery-master.plan.md:31`）。验收复核 `../wave0/05-review.md` 第 4 行优先于 `05.md` 同行：018、019 逐类生成真实文件并核内容、预览、下载一致性。主规划第 8 节定串行依赖：017 后 018、019。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 产品工具入口的既有范式完整可复用：`STUDIO_TOOLS` 中 `codegen` 的 schema 条目、`dispatch_tool_async` 中同名分发分支、`_tool_codegen` 的确认与落盘流程，新增工具只需照此三处同型登记，不需要新架构 | `agenticx/cli/agent_tools.py` 的 STUDIO_TOOLS `codegen` 条目、`_tool_codegen`、分发分支、`_resolve_workspace_path`、`_confirm`、`_cancelled` | 1304、7426、14191、5355、4392、4196 |
| 工作区写入约束已有实现：`_resolve_workspace_path(for_write=True)` 限定会话写根并拒绝越界/受保护路径；未给落盘路径时 codegen 先推断再经 `_confirm`/`confirm_gate` 确认，被拒走 `_cancelled` | `agenticx/cli/agent_tools.py` 的 `_resolve_workspace_path`、`_tool_codegen` 落盘段 | 5355、7453–7485 |
| 仓库内 docx/pptx 只有读取实现，无写出函数；PDF 无文本生成实现 | `agenticx/knowledge/readers/word_reader.py` 的 `_read_with_python_docx`；`powerpoint_reader.py` 的 `_read_with_python_pptx` | word 184；pptx 119 |
| ED-017 探针已验证五类库的写读往返口径（本机离线已实施于 WT05 树，探针与测试为未提交新增文件） | `.cursor/plans/2026-12-15-ed-017-office-runtime.plan.md` 第 5.1 节；WT05 树 `scripts/ed017_office_runtime_probe.py` | 65–118 |
| C-03 的 `environment.json` 只有 `runtime_ref,version,platform,capabilities,sample_ref`，没有 status 字段；017 是否通过只能读 C-01 `result.json` 的 `status` | 主规划 C-01、C-03 | master 72、80 |

## 3. In scope / Out of scope

### In scope

- 生成器模块 `agenticx/tools/office_generation.py`：按结构化规格（第 4 节）生成 docx、xlsx、pptx、pdf、png 五类真实文件并写共享清单；标记只取规格给出的唯一标记字段，模块内不出现本编号固定字样。
- 产品入口最小接入 `agenticx/cli/agent_tools.py`（仅三处同型改动，见 5.4）：`STUDIO_TOOLS` 新增 `office_generate` schema、`dispatch_tool_async` 新增同名分支、`_tool_office_generate` 处理函数（沿用 `_resolve_workspace_path(for_write=True)` 工作区约束与 `_confirm`/`_cancelled` 写前确认，不重构分发体系）。用户在对话中给出标题/段落/表格/幻灯片/行与输出目录即可真实调用，不经脚本中转。
- 验收命令行 `scripts/ed018_generate_artifacts.py`（调用同一生成器，供目标环境无人值守复验；与产品入口共用模块，不另写生成逻辑）。
- 测试：全假模块逻辑单测（`tests/tools/test_ed018_office_generation.py`，含工具分发/确认/越界用例）与可用真实库离线往返测试（`tests/tools/test_ed018_office_generation_real.py`，逐库 importorskip、断言真实中文正文/表格/幻灯片/中文 PDF 文本/图片内容）。
- 目标环境依赖：ED-017 的 C-01 `result.json` 为 `passed` 且与本次候选版本、同一 `runtime_ref` 对应（核法见第 4 节）后，在被验环境以真库生成验收样本五文件与清单。

### Out of scope

- 预览渲染与下载核验（归 ED-019）；由模型自由生成叙事内容（本项规格由调用方/验收人给出，工具不调模型撰写正文）。
- 新增任何工具注册体系、改分发签名、改会话/权限模型；若实施中发现接入必须改动分发签名或会话结构，立即停并把具体原因写回本 plan，不擅自扩改。
- 旧格式 `.doc/.xls/.ppt` 写出；OfficeCLI 外部技能路径（不改 `officecli-install-prompt.ts`）。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。

## 4. 契约引用

实现主规划 C-01、C-02、C-03（`2026-12-15-enterprise-delivery-master.plan.md:72、76、80`）。

- ED-017 通过证据（本项前置，缺一即 blocked，不得以旧证据冒充）：交付目录 `.rdflow/local/enterprise-delivery/ED-017/<commit>/result.json` 中 `id=ED-017`、`status=passed`、`commit` 等于本次候选版本完整 SHA，且该目录 `environment.json`（无 status 字段，仅供环境字段）的 `runtime_ref` 与本次 `ED017_RUNTIME_REF` 一致。任一不符（旧 commit 的 passed、只有 environment.json 无 C-01 记录）→ 退出码 2。
- 共享产物清单 `manifest.json`（018 写、019 只读；每项实际七字段，与 ED-019 逐字一致）：`task_ref`（规格显式传入的脱敏别名，同 C-02）与 `artifacts`（恰五项，固定顺序 docx、xlsx、pptx、pdf、image）。每项七字段：`artifact_ref`（如 `art-docx-1`）、`kind`（`docx|xlsx|pptx|pdf|image`）、`path_ref`（固定相对文件名，与 kind 一一对应：`report.docx`、`report.xlsx`、`report.pptx`、`report.pdf`、`image.png`，不含目录成分）、`sha256`（落盘字节 64 位小写十六进制）、`size`（字节数）、`marker`（规格唯一标记原样回填，见下）、`library`（实际命中库名：`python-docx`、`openpyxl|xlsxwriter`、`python-pptx`、`PyMuPDF`、`Pillow`）。
- 规格字段与类型（`normalize_spec` 统一校验，工具参数与 CLI 规格 JSON 共用同一规则；键缺失用默认、键存在但为 null 或类型不符直接报错，禁止把 None 当列表/字符串遍历）：
  - `task_ref`：必填字符串，须匹配 `^[a-z0-9][a-z0-9_-]{2,63}$`；来源只能是调用方显式传入的脱敏别名（验收时由验收人按 C-02 对齐记录给出），工具不得以 `marker`、`title`、会话标识或任何自动生成值顶替，缺失/不合规即拒绝且零写入。
  - `title`：必填非空字符串；`marker`：必填非空字符串（验收样本输入的唯一标记，写入每类内容，不预置固定标记常量）。
  - `paragraphs`：字符串列表，省略默认 `[]`；`lines`：字符串列表，省略默认 `[]`。
  - `rows`：必填非空的「字符串列表的列表」，每行非空（首行表头）；`slides`：必填非空字符串列表（每项一页标题）。
  - `image_size`：可选整数对 `[宽,高]`（各 1–4096），省略默认 `[640, 360]`；`image_color`：可选整数三元 `[r,g,b]`（各 0–255），省略默认 `[32, 32, 32]`。
  C-02 的 `task.json` 中 `artifact_refs` 必须与清单 `artifact_ref` 同序、`task_ref` 必须与清单及规格三处逐字相等（019 核）。
- 工具参数字段与规格同名（`office_generate` schema，`required` 为 title、marker、task_ref、rows、slides），另加可选 `output_dir`。退出码同 ED-017：`0` 全类成功；`2` 身份/前置不符或任一必测库缺失（该类记 `missing:<库>` 不写文件、不写清单）；`1` 回读断言不符。PDF 中文文本须嵌入 CJK 字体（字体文件发现失败记 `missing:CJK font`，禁止以无字形文本冒充中文已写入）。

## 5. 改动清单

### 5.1 `agenticx/tools/office_generation.py`（新建）

- 位置：新文件，与读取侧 `agenticx/tools/document_text.py` 同包；库导入一律在函数内经注入的 `import_module`，模块顶层只导入标准库；模块文本不含本编号固定标记字样（测试 AC-1.2 断言）。
- 改之前：无此文件（办公文件只能靠外部 OfficeCLI 或文本 codegen）。
- 改之后（伪代码，照此写）：

```python
class SpecError(ValueError): ...          # 字段缺失/类型不符/null -> 工具层 ERROR 且零写入
class GenerationBlocked(Exception): ...  # 缺库/缺字体 -> 列全缺失类

def normalize_spec(raw: dict) -> dict:
    # 键省略用第4节默认; 键存在且为 None 或类型不符 -> SpecError(field)
    # task_ref 正则校验; title/marker 非空 str; rows/slides 非空列表(list[str] / list[list[str]])
    # paragraphs/lines 默认 []; image_size 默认 [640,360]; image_color 默认 [32,32,32]
    # 不从 session/marker/title 推导 task_ref

def generate_docx(spec, out_path, import_module) -> str:
    docx = import_module("docx")  # 缺库由上层记 missing: python-docx
    doc = docx.Document(); doc.add_paragraph(spec["title"])
    for line in [*spec["paragraphs"], spec["marker"]]:
        doc.add_paragraph(line)
    doc.save(str(out_path)); return "python-docx"

def generate_xlsx(spec, out_path, import_module) -> str:
    # openpyxl 优先: Workbook()/active 写 rows 逐格 + 末行首格 spec["marker"]; 缺失改 xlsxwriter

def generate_pptx(spec, out_path, import_module) -> str:
    # Presentation(); 每页 add_slide(slide_layouts[5]) 标题=页题; 首页标题 = 页题 + " " + spec["marker"]; save

def _find_cjk_fontfile() -> str | None:
    for cand in ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                 "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
                 "/System/Library/Fonts/PingFang.ttc",
                 "/System/Library/Fonts/STHeiti Medium.ttc"]:
        if Path(cand).is_file(): return cand
    return None

def generate_pdf(spec, out_path, import_module) -> str:
    fitz = import_module("fitz")              # 缺失记 missing: PyMuPDF
    fontfile = _find_cjk_fontfile()
    if fontfile is None: raise LibraryMissing("CJK font")   # 不写无中文字形文件
    doc = fitz.open(); page = doc.new_page()
    for i, line in enumerate([spec["title"], *spec["lines"], spec["marker"]]):
        page.insert_text((72, 72 + 24 * i), line, fontname="cjkbody", fontfile=fontfile)
    doc.save(str(out_path)); doc.close(); return "PyMuPDF"

def generate_image(spec, out_path, import_module) -> str:
    # Pillow: Image.new("RGB", size, color); PngInfo().add_text("marker", spec["marker"]); save(pnginfo=...)

def readback_content(kind, path, import_module) -> dict:
    # docx 段落文本列表 / xlsx 行值矩阵(zip 或 openpyxl) / pptx 页标题列表 /
    # pdf fitz 抽取文本 / image Pillow format+size+text chunks; 返回结构化内容供断言

def generate_artifacts(spec, out_dir, import_module=None) -> dict:
    # out_dir 必须不存在(独占新目录语义): 先在同级建 staging 临时目录写五类固定文件名
    # (report.docx/report.xlsx/report.pptx/report.pdf/image.png)+回读断言+manifest.json;
    # 成功才 os.rename(staging, out_dir) (目标已存在 -> FileExistsError 由工具层换下一个序号重试);
    # 任一类缺库/回读失败 -> 只删本次 staging 目录树后抛错, out_dir 不产生, 既有文件逐字节不动;
    # 全过 -> 写 manifest.json 七字段(sha256/size 为落盘实测), 返回清单
```

### 5.2 `agenticx/cli/agent_tools.py`（产品入口最小接入，仅三处）

- 位置：`STUDIO_TOOLS` 中 `codegen` 条目之后新增 `office_generate` 条目（参数同第 4 节规格字段：`required` 为 title、marker、task_ref、rows、slides，其余可选，`additionalProperties=False`）；`dispatch_tool_async` 的 `codegen` 分支后新增分支；`_tool_codegen` 附近新增 `_tool_office_generate`。不改 `_tool_codegen` 本身、不改分发签名。
- 改之前：产品内无办公生成工具，用户只能让智能体调用外部技能或文本工具。
- 改之后（伪代码）：

```python
async def _tool_office_generate(arguments, session, *, confirm_gate, emit_event=None) -> str:
    raw_spec = {k: arguments[k] for k in ("title","paragraphs","rows","slides","lines",
                                           "image_size","image_color","marker","task_ref") if k in arguments}
    try:
        spec = office_generation.normalize_spec(raw_spec)   # 省略键用第4节默认; null/类型不符 -> SpecError
    except office_generation.SpecError as exc:
        return f"ERROR: invalid office spec: {exc}"          # 零写入(尚未建任何目录)
    try:
        base_dir = _resolve_workspace_path(str(arguments.get("output_dir") or "artifacts/office"),
                                           session, for_write=True)
    except ValueError as exc:
        return f"ERROR: {exc}"               # 越界/受保护路径: 零写入
    # 两种目录(显式/默认)一律先走现有写前确认策略, 且在创建任何目录之前:
    # 服务模式或交互终端才询问(与 codegen 同一谓词); 门内自动批准(Run Everything)时 _confirm 直接返回 True
    if (confirm_gate.is_service_mode() or sys.stdin.isatty()) and not await _confirm(
            f"将在工作区 {base_dir} 下新建独占子目录生成办公文件（不覆盖已有文件）。是否确认？",
            confirm_gate=confirm_gate, context={"tool": "office_generate", "path": str(base_dir), "risk": "low"},
            emit_event=emit_event):
        return _cancelled("office 生成未获批准", confirm_gate)   # 拒绝 = 零写入(目录都未创建)
    for n in range(1, 1000):                 # 每次调用一个独占新子目录 office-001/002...; 已存在永不覆盖
        target = base_dir / f"office-{n:03d}"
        try:
            manifest = office_generation.generate_artifacts(spec, target)
            break
        except FileExistsError:
            continue                          # 换下一个序号; staging 清理由生成器内部完成
        except office_generation.GenerationBlocked as exc:
            return f"ERROR: office generation blocked: {exc}"   # 本次 staging 已删, 既有目录不动
        except Exception as exc:
            return f"ERROR: office generation failed: {exc}"
    else:
        return "ERROR: no free office output directory"
    return f"OK: generated 5 artifacts -> {target}/manifest.json"   # 同 codegen 的 OK 前缀风格
```
说明：`_resolve_workspace_path` 已覆盖工作区写根、reference 只读挂载与隔离映射；不得另写一套路径校验。若实施时发现 `dispatch_tool_async` 的工具可用性过滤（如 automation 的工具剔除表）需要额外登记才可见，记为范围外并停下报告，不在本项扩改过滤逻辑。

### 5.3 测试文件（两个）

- `tests/tools/test_ed018_office_generation.py`（假模块逻辑）：FakeDocx/FakePptx（zip 写读）、FakeOpenpyxl/FakeXlsxWriter（真 zip）、FakeFitz（记录 insert_text 的 fontname/fontfile kwargs 后 save 写含行文本的字节、重开可抽取）、FakePillow（最小 PNG）；工具入口用例照 `tests/test_agent_tools.py:582` 的 `StudioSession` + `dispatch_tool` 模式（monkeypatch 生成器或假导入器，tmp 工作区）。
- `tests/tools/test_ed018_office_generation_real.py`（真实库往返）：逐库 `pytest.importorskip` 对应真库，规格用中文标题/段落/表头行/幻灯片标题/PDF 行 + 验收唯一标记，生成后以同一真库（或 zip 直读）回读断言逐字相等；PDF 用例缺 CJK 字体文件时 skip 并注明须在目标环境复验（本地结果不作签收）。
- 改之前：两文件均不存在。改之后：测试函数见第 6 节 AC。

### 5.4 `scripts/ed018_generate_artifacts.py`（新建，验收命令行）

- 位置：新文件，身份守卫复制 ED-017 `validate_identity` 口径（注释引用锚点），内部只调 `office_generation.generate_artifacts`（与产品入口共用逻辑）。
- 改之前：无此文件。改之后：`--spec-json` + `--output-dir`（此时 `--output-dir` 即独占目标目录，须不存在，与工具路径的基目录+序号规则区分），stdout 逐类一行，退出码同第 4 节；规格文件走同一 `normalize_spec`（含必填 `task_ref`，验收人按 C-02 记录当次给出；唯一标记与中文正文同理）。

## 6. FR / NFR / AC

- **FR-1 五类真实内容生成**：WHEN 规格含中文标题/段落/表格行/幻灯片标题/PDF 行与唯一标记且库齐备，THEN 五类文件回读内容逐项等于规格值且含该标记，文件中不含生成器预置的固定标记字样。
  - AC-1.1：`tests/tools/test_ed018_office_generation.py::test_generate_all_kinds_roundtrip_with_spec_marker`，假模块全链路断言五类回读结构化值等于规格、标记等于测试传入的唯一值。
  - AC-1.2：`tests/tools/test_ed018_office_generation_real.py::test_real_libraries_roundtrip_chinese_content`，真库可用时逐类断言中文字符串逐字相等（docx 段落、xlsx 矩阵、pptx 标题、pdf 抽取文本、png 文本块）；同文件 `::test_generator_module_has_no_hardcoded_marker` 断言模块源码不含写死的验收标记常量（以随机标记生成后回读比对）。
  - AC-1.3：`tests/tools/test_ed018_office_generation.py::test_normalize_spec_defaults_and_rejections`，省略 paragraphs/lines/image_size/image_color 时断言取第 4 节默认；缺 title/marker/task_ref、`paragraphs=None`、`rows` 为字符串、`image_size` 越界各一例断言 `SpecError` 经工具层返回 ERROR 且零写入（此时会话已设 session 标识也不被顶替为 task_ref）。
- **FR-2 产品工具入口与写前确认**：WHEN 用户以 `office_generate` 给出合规规格（显式或默认 `output_dir` 两种情形），THEN 工具在创建任何目录前先走现有确认策略（服务模式/交互终端询问，门内自动批准则放行），被拒绝则零写入；批准后每次在工作区基目录下新建独占子目录落五文件与清单，已有文件与目录永不被覆盖。规格不合规（含缺 `task_ref`、字段为 null 或类型不符）在确认前即拒绝、零写入。
  - AC-2.1：`tests/tools/test_ed018_office_generation.py::test_tool_explicit_dir_confirms_and_generates`，服务模式假门断言 `_confirm` 被调用一次（context.tool=`office_generate`）且批准后返回 `OK:`、五文件在独占子目录 `office-001` 下。
  - AC-2.2：`tests/tools/test_ed018_office_generation.py::test_tool_explicit_dir_denied_confirm_writes_nothing`，显式 `output_dir` + 拒绝假门断言返回 cancelled 且基目录下无新文件/目录；`::test_tool_rejects_escape_path` 对 `../outside` 断言 ERROR 且工作区外无文件。
  - AC-2.3：`tests/tools/test_ed018_office_generation.py::test_tool_rerun_creates_exclusive_dirs`，同规格同基目录连跑两次断言生成 `office-001`、`office-002` 两个独占目录且首跑文件字节前后不变、默认目录情形同样走确认（假门计数 >=1）。
- **FR-3 共享清单七字段**：WHEN 五类全过，THEN `manifest.json` 每项恰七字段且 `sha256`/`size` 与落盘字节一致、`marker` 等于规格唯一标记。
  - AC-3.1：`tests/tools/test_ed018_office_generation.py::test_manifest_seven_fields_and_hashes`，逐项断言字段集合与顺序、哈希等式、标记等式，并断言清单 `task_ref` 等于规格显式传入值（假模块链路）。
- **FR-4 缺库与缺字体不冒充、部分失败只清本次**：WHEN 任一类库缺失、PDF 无 CJK 字体、或中途某类生成/回读失败，THEN 该次整体 blocked/failed：已写部分只存在于本次 staging 临时目录并被删除，独占目标目录不产生、既有文件逐字节不动；不以空白 PDF 或空壳文件代替。
  - AC-4.1：`tests/tools/test_ed018_office_generation.py::test_missing_library_and_font_block_without_files`，假导入器挡 pptx 与 fitz、字体发现为空各一例，断言抛 `GenerationBlocked` 且无对应文件。
  - AC-4.2：`tests/tools/test_ed018_office_generation.py::test_partial_failure_cleans_only_staging`，预置基目录既有文件（记录字节）后以中途 pptx 假模块抛错跑生成，断言目标独占目录不存在、父目录无 staging 残留、既有文件字节不变。
- **FR-5 前置证据核实**：WHEN ED-017 的 C-01 `result.json` 非 `passed`、其 `commit` 与当前候选不一致、或其目录的 `environment.json` 中 `runtime_ref` 与本次不一致，THEN 验收命令退出码 2 且不生成任何文件（旧证据不冒充）。
  - AC-5.1：`tests/tools/test_ed018_office_generation.py::test_stale_ed017_evidence_blocks`，构造三种证据目录（旧 commit passed、只有 environment.json 无 result.json、runtime_ref 不符）各跑脚本入口断言退出码 2 且输出目录无 manifest。
- **NFR-1 脱敏与只写目标目录**：生成器与日志只写给定输出目录（产品路径在工作区内），清单与 stdout 不含家目录绝对路径及凭据，市场无关的规格文本除外。
  - AC-6.1：`tests/tools/test_ed018_office_generation.py::test_outputs_redacted`，断言 manifest 与工具返回文本不含 `str(Path.home())`。

## 7. 测试命令

本地测试（不构成整项签收，任意机器可跑；真实库用例按库可用性 skip，skip 记录保留）：

```bash
python3.12 -m pytest tests/tools/test_ed018_office_generation.py tests/tools/test_ed018_office_generation_real.py tests/test_agent_tools.py -k "office_generate or codegen" -q
```

运行前准备：无。本地通过仅证明生成逻辑与工具接线成立；整项签收以第 7.1 节目标环境复验为准。

### 7.1 完成判定

- 判定命令：`sh -c 'p="${ED017_PYTHON:-}"; case "$p" in /*) ;; *) echo "blocked:missing-or-invalid-env" >&2; exit 2;; esac; if [ -z "${ED017_RUNTIME_REF:-}" ] || [ -z "${ED017_COMMIT_SHA:-}" ] || [ -z "${ED017_SOURCE_REF:-}" ] || [ -z "${ED018_SPEC_JSON:-}" ] || [ ! -f "$p" ] || [ ! -x "$p" ] || [ "${#ED017_COMMIT_SHA}" -ne 40 ]; then echo "blocked:missing-or-invalid-env" >&2; exit 2; fi; case "$ED017_COMMIT_SHA" in *[!0-9a-f]*) echo "blocked:missing-or-invalid-env" >&2; exit 2;; esac; exec "$p" scripts/ed018_generate_artifacts.py --spec-json "$ED018_SPEC_JSON" --output-dir ".rdflow/local/enterprise-delivery/ED-018/$ED017_COMMIT_SHA"'`

前置（目标环境依赖）：先核 ED-017 C-01 `result.json`（`status=passed`、`commit` 与候选版本一致、同目录 `environment.json` 的 `runtime_ref` 与本次一致；`environment.json` 无 status 不得单独作通过依据）；`ED018_SPEC_JSON` 为验收人当次给定的规格文件（唯一标记 + 中文正文/表格/幻灯片/PDF 行）。四变量任一缺失、证据不符或真库/字体缺失退出码非 0 即 blocked/failed，本项保持未完成。回收：五文件+清单整目录复制回验收树 ED-018/<SHA>/，同 SHA 已存在落 `recoveries/<UTC 时间戳>/` 不覆盖；此目录是 ED-019 的唯一输入。

## 8. 回滚方式

删除新增三文件并回退 `agent_tools.py` 中 `office_generate` 的 schema、分支与处理函数三处改动即回滚（工具随即不可见）；无配置开关。已产生的 ED-018 清单与样本保留不删，回滚不删除证据。

## 9. 越界边界（no-scope-creep）

```text
agenticx/tools/office_generation.py
agenticx/cli/agent_tools.py
scripts/ed018_generate_artifacts.py
tests/tools/test_ed018_office_generation.py
tests/tools/test_ed018_office_generation_real.py
```

- 不得碰的文件或函数：`_tool_codegen` 与分发签名、工具可用性过滤逻辑（automation 工具剔除表等，见 5.2 停报条款）、`agenticx/knowledge/readers/*`、`classify_taskspace_file`/`read_taskspace_file`、`desktop/src/utils/officecli-install-prompt.ts`、`pyproject.toml`、`enterprise/apps/agent-runtime/**`、`scripts/ed017_office_runtime_probe.py`、`desktop/**`、`.rdflow/items/enterprise-delivery.json`（台账）。库缺失只能记 blocked 走 ED-017 阶段 B 门，不得顺手补依赖。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
