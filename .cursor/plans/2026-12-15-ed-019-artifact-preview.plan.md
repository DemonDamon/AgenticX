# ed-019-artifact-preview

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15（本文 2026-12-15 独立复核退修）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

对 ED-018 同一任务的五类真实产物做可运行的产品路径核验：实际预览渲染结果包含验收正文、独立下载副本的内容与源文件一致、错误格式在内容层被拒；网页下载与桌面真实渲染的跨端联验留给 069、082，不以分类或组件名冒充。

## 2. 根因与证据

对应主规划 G-03、G-04（`2026-12-15-enterprise-delivery-master.plan.md:29、31`）。`../wave0/05-review.md` 第 4 行优先于 `05.md` 同行：分类函数不等于在线预览。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 预览分类只看后缀：`_guess_preview_kind` 按扩展名集合与 `mimetypes.guess_type`（同样由后缀决定）给 `preview_kind`，无任何magic/内容校验；改名即可骗过分类 | `agenticx/studio/session_manager.py` 的 `_guess_preview_kind`、`_guess_preview_mime`、`_OFFICE_EXTS` | 581、570–578、528 |
| 桌面预览的实际渲染路径可复现：组件经 `loadLocalPreviewDataUrl`（Electron `load-local-file-data-url` 按扩展名查 mime 后整文件 base64）取数，再分别用 mammoth（docx 转 HTML）、SheetJS `xlsx`（读表转矩阵）、`@aiden0z/pptx-renderer` 的 `PptxViewer.open`、pdfjs-dist `getDocument` 渲染 | `desktop/src/electron/main.ts` 的 `load-local-file-data-url` 处理；`WorkspaceFilePreview.tsx` 的分发；`DocxPreview.tsx` mammoth 调用；`SpreadsheetPreview.tsx` 的 XLSX.read；`PptxPreview.tsx` 的 PptxViewer.open；`PdfPreview.tsx` 的 pdfjs getDocument | main 14371；preview 181；docx 41–43；sheet 72–80；pptx 86–100；pdf 78–82 |
| 桌面下载的实际字节路径：保存按钮以 `absolutePath` 调 Electron `copy-local-file-as`（`fs.copyFile` 到用户选定路径）；后端 `read_taskspace_file` 对二进制类不返回 `content`，故下载字节只能来自文件系统复制这一路，网页端暂无字节通道 | `WorkspaceFilePreview.tsx` 保存按钮；`desktop/electron/main.ts` 的 `copy-local-file-as`；`session_manager.py` 的 `read_taskspace_file` 二进制分支 | preview 1538–1548；main 12442、12462；manager 2692、2774–2777 |
| 既有测试只验分类与文本类内容（二进制类断言「无 content」），无渲染结果、无独立下载副本、无内容层格式拒绝用例 | `tests/test_studio_taskspace_file_preview.py` 的 `test_read_taskspace_file_*_has_no_content` 系列 | 139–188 |
| ED-017 通过证据在 C-01 `result.json`（`status=passed`），C-03 `environment.json` 无 status 字段 | 主规划 C-01、C-03 | master 72、80 |

## 3. In scope / Out of scope

### In scope

- 核验模块 `agenticx/tools/office_preview_verify.py`：只读消费 ED-018 清单（`path_ref` 只接受目录内固定相对文件名，源目录全程不写）与五类真实文件，做分类层（复用 `classify_taskspace_file`）、内容层格式嗅探（magic/zip 条目，拒绝改名伪造）、离线回归副本层（独立新目录模拟复制后对副本回读结构化内容并与规格期望比对，仅离线回归、不当实际应用下载验收）、渲染证据层（记录各 kind 的渲染路径与结果摘要；库解析与渲染库复现同样只算离线回归，不当应用内预览验收）。
- 可运行产品路径测试（离线）：Python 侧 `tests/tools/test_ed019_artifact_preview.py`（经 `SessionManager.read_taskspace_file` 产品方法取载荷、以其 `absolute_path` 为字节源做独立副本复制并对副本回读内容）；桌面侧 `desktop/src/components/workspace/ed019-preview-render.test.ts`（vitest：以与 Electron 处理同语义的 dataUrl 构造取字节，分别跑 mammoth 转 HTML、SheetJS 读表矩阵、pdfjs 取文本、PptxViewer.open 断言渲染结果含验收正文与唯一标记）。
- 命令行 `scripts/ed019_verify_artifacts.py`：目标环境复跑核验并写结果（身份守卫同 ED-017/018）。
- 目标环境依赖：ED-018 同任务清单+五文件、ED-017 C-01 passed 证据（核法见第 4 节）；桌面真实渲染（打包应用内组件）与网页下载字节通道属 069、082 联验，本项缺失时在结果中记 blocked 分项，不以离线渲染库结果冒充应用内渲染。

### Out of scope

- 重新生成产物（ED-018）；给 `GET /api/taskspace/file` 新增二进制下载端点（069、082 联验拍板，另行立项）；改桌面渲染组件实现（只调用其所用库复现渲染，不改组件源码）。
- 在线修改（ED-020）、分享查看（ED-021）。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测（离线渲染库结果须在结果中标明层级，不得写成应用内预览已验）、不预建原生应用。

## 4. 契约引用

实现主规划 C-01、C-02、C-03（`2026-12-15-enterprise-delivery-master.plan.md:72、76、80`）。清单契约与 ED-018 逐字一致（7 字段）：`manifest.json` 的 `task_ref` 与 `artifacts`（恰五项顺序 docx、xlsx、pptx、pdf、image），每项七字段 `artifact_ref`、`kind`、`path_ref`、`sha256`、`size`、`marker`（验收样本输入的唯一标记原样，由清单携带）、`library`。`path_ref` 只接受该目录内固定相对文件名、与 kind 一一对应：docx=`report.docx`、xlsx=`report.xlsx`、pptx=`report.pptx`、pdf=`report.pdf`、image=`image.png`；绝对路径、含目录成分、改名或多出文件一律失败（记 `failed:bad-path-ref`，不打开路径）。C-02 `task.json` 的 `artifact_refs` 必须与清单同序、`task_ref` 相等。本项只读清单与源目录，不得改写，源目录按只读对待（核验全程不向源目录写任何文件）。

ED-017 通过证据（前置）：`ED-017/<commit>/result.json` 的 `status=passed` 且 `commit` 等于候选版本、同目录 `environment.json` 的 `runtime_ref` 与本次一致；任一不符（旧 commit、仅 environment.json）→ blocked，旧证据不冒充（`environment.json` 无 status 字段）。

分类与内容层期望映射：docx→`preview_kind=office`，内容嗅探要求 zip 且含 `word/document.xml`；xlsx→`office`，zip 且含 `xl/workbook.xml`；pptx→`office`，zip 且含 `ppt/presentation.xml`；pdf→`pdf`，首部 `%PDF-`；image→`image`，PNG 签名 `89 50 4E 47`（magic 不符即内容层拒绝，记 `failed:content-format`，不因后缀通过）。

结果文件 `verify-result.json` 字段：`task_ref`、`commit`、`rows`（每类基字段：`kind`、`preview_route`、`render_ok`、`download_ok`、`content_ok`；image 类另加四子字段 `image_format_ok`、`image_size_ok`、`image_color_ok`、`image_marker_ok`，图片的期望尺寸与颜色由验收规格经 `expected_by_ref` 传入、不在清单内）、`status`（同 C-01 三态）。离线结果的 `render_ok` 与 `download_ok` 只代表离线回归层（第 3 节：渲染库复现与模拟复制），应用内渲染与实际下载单列 `app_render`、`app_download`（各 `verified|blocked`），缺桌面/网页通道时为 `blocked` 且整项不得记 passed；模拟复制产生的副本只存在于本次核验的独立新目录，核验结束后源目录逐字节不变。

退出码：`0` 五类四层全过且 `app_render` 已在目标桌面环境验证；`2` 身份/前置/清单/回读库缺失（含网页下载与应用渲染通道未就绪的分项 blocked）；`1` 分类/嗅探/渲染/副本内容任一断言不符。重跑不覆盖历史：旧结果改名 `verify-result.prev-<UTC 时间戳>.json`。

## 5. 改动清单

### 5.1 `agenticx/tools/office_preview_verify.py`（新建）

- 位置：新文件。分类复用 `agenticx/studio/session_manager.py` 的 `classify_taskspace_file`（608）只调用不修改；产品读路径锚点 `read_taskspace_file`（2692）；回读口径与 ED-018 `readback_content` 同型（本模块独立实现读取，不 import 生成器）。
- 改之前：无此文件；只有分类测试，预览渲染与下载无可运行核验。
- 改之后（伪代码，照此写）：

```python
def sniff_format(kind, data: bytes) -> bool:
    if kind == "pdf": return data[:5] == b"%PDF-"
    if kind == "image": return data[:8] == b"\x89PNG\r\n\x1a\n"
    if not data.startswith(b"PK\x03\x04"): return False
    names = zipfile.ZipFile(io.BytesIO(data)).namelist()
    return {"docx": "word/document.xml", "xlsx": "xl/workbook.xml",
            "pptx": "ppt/presentation.xml"}[kind] in names

FIXED_PATHS = {"docx": "report.docx", "xlsx": "report.xlsx", "pptx": "report.pptx",
               "pdf": "report.pdf", "image": "image.png"}

def verify_one(entry, base_dir, expected, import_module, download_dir) -> dict:
    # 路径层: entry["path_ref"] 必须 == FIXED_PATHS[kind](无目录成分), 且 (base_dir/path).resolve().parent == base_dir.resolve()
    #   不符 -> failed:bad-path-ref(在打开文件前拒绝); base_dir 全程只读, 不写任何文件
    src = base_dir / entry["path_ref"]
    # 分类层: classify_taskspace_file(src) 的 preview_kind == expected.preview_kind 且 supported
    # 内容层: sniff_format(kind, src.read_bytes()) 为真, 否则 content_ok=False 记 failed:content-format
    # 离线模拟副本(仅离线回归, 非实际应用下载): copy = download_dir(本次独占新目录, 调用方新建) / FIXED_PATHS[kind]
    #   shutil.copyfile(src, copy)  # 仅模拟 Electron fs.copyFile 的字节复制语义(main.ts:12462), 不冒充应用下载已验
    #   对副本回读结构化内容(readback)与 expected 规格逐项比对(不只比哈希); 源目录文件清单与字节在核验前后不变
    # 图片分支单独四核: Pillow open+load() 实际解码 -> format=="PNG"; size==expected["image_size"];
    #   中心像素 == expected["image_color"]; PNG 文本块 marker == entry["marker"] 四子字段分别记录
    # 渲染层(离线复现): docx->mammoth 等价物不在 Python 侧; 本函数只记 route 与字节可读性, 渲染断言在 5.2 的 vitest 与 7.1 桌面层

def verify_artifacts(manifest_path, base_dir, expected_by_ref, task_json=None, import_module=None) -> dict:
    # 清单形状(五项/顺序/marker 对应)与 task.json 同序同 task_ref 校验, 不符 -> failed
    # 逐类 verify_one; 汇总 rows 与 status(任一层 failed -> failed; 库缺失 -> blocked 分项)
```

为什么这样改：分类只认后缀是既有事实，内容层嗅探把「改名文件」挡在渲染之前；独立副本是对下载动作产物的内容比对（副本回读值 vs 规格期望值），不是把源文件读两遍自比哈希。

### 5.2 产品路径测试（两个文件）

- `tests/tools/test_ed019_artifact_preview.py`（Python 离线）：经既有 `preview_manager` 型夹具（照 `tests/test_studio_taskspace_file_preview.py:115` 的 SessionManager 构造）把五类真实文件（由测试内最小写出器按 ED-018 清单契约构造，内容含中文正文与唯一标记，明确仅测核验逻辑）放进工作区，调 `read_taskspace_file` 取载荷，以载荷 `absolute_path` 为源做独立副本复制并对副本回读断言；PDF/图片回读经注入假模块，docx/xlsx/pptx 回读走 zip 直读（库无关）。禁止以合成样本冒充 7.1 交付证据（测试文件头注释声明）。
- `desktop/src/components/workspace/ed019-preview-render.test.ts`（vitest 可运行渲染）：以 `loadLocalPreviewDataUrl` 的同语义构造（按扩展名 mime 表 base64，锚点 `main.ts:14371` 的处理）取 fixture 字节后逐类跑组件同款库：mammoth `convertToHtml` 断言 HTML 含中文正文与标记；SheetJS `XLSX.read`+`sheet_to_json(header:1)` 断言矩阵含表头行与标记行；pdfjs `getDocument`+`getTextContent` 断言文本项含中文与标记；`@aiden0z/pptx-renderer` 的 `PptxViewer.open` 在 jsdom 宿主上断言 `slideCount>=1` 且宿主文本含首页标题与标记（jsdom 缺 canvas 能力时该用例记 blocked 并在注释中指向 7.1 桌面复验，不得写成通过）。
- 改之前：两文件均不存在。改之后：测试函数见第 6 节 AC。

### 5.3 `scripts/ed019_verify_artifacts.py`（新建）

- 位置：新文件，身份守卫同 ED-017/018（注释引用锚点）。
- 改之前：无此文件。改之后：`--manifest` + `--output-dir`，stdout 逐类一行 `kind=.. preview_kind=.. route=.. render_ok=.. download_ok=.. content_ok=..`；写 `verify-result.json`；退出码同第 4 节（离线跑只到内容/副本层时 `app_render=blocked`，退出码 2）。

## 6. FR / NFR / AC

- **FR-1 内容层格式拒绝**：WHEN 文件后缀与真实格式不符（如文本改名 `.docx`、zip 内无对应条目、PDF 无 `%PDF-` 头），THEN 分类即使给出期望 `preview_kind`，核验在内容层记失败、不进入渲染与通过判定。
  - AC-1.1：`tests/tools/test_ed019_artifact_preview.py::test_misnamed_file_rejected_at_content_layer`，文本字节命名 `.docx`、空 zip 命名 `.pptx` 各一例，断言 `content_ok=false` 且整项 status 非 passed（分类断言同时记录其仍被后缀判为 office，证明拒绝来自内容层）。
- **FR-2 实际预览渲染结果**：WHEN 五类字节经组件同款渲染库处理，THEN 渲染产物（docx HTML、xlsx 矩阵、pptx 宿主文本、pdf 文本项）含清单的中文正文与唯一标记。
  - AC-2.1：`desktop/src/components/workspace/ed019-preview-render.test.ts` 的 `docx mammoth render contains marker and chinese`、`xlsx sheet_to_json contains rows and marker`、`pdf pdfjs text contains chinese and marker` 三例各自断言渲染输出包含（vitest 运行）；`pptx viewer renders slide title and marker` 一例在 jsdom 下断言 `slideCount` 与宿主文本，环境不支持时显式记 blocked 不得标绿。
- **FR-3 独立副本（离线回归层）**：WHEN 以产品读路径载荷的 `absolute_path` 为源、用模拟复制写入本次独占新目录，THEN 对副本回读的结构化值（段落/矩阵/标题/PDF 文本/图片四子项）与验收规格期望逐项相等，且源目录在核验前后逐字节不变；该层只算离线回归，实际应用下载单记 `app_download=blocked`（未在桌面/网页通道实跑前不得记通过）。
  - AC-3.1：`tests/tools/test_ed019_artifact_preview.py::test_independent_copy_matches_expected_content`，复制到独占新目录后对副本回读与规格比对五类断言，并断言源目录文件清单与字节未变、结果行含 `download_layer=offline_replay`；`::test_copy_missing_or_truncated_fails` 删除/截断副本断言失败行定位到该类。
  - AC-3.2：`tests/tools/test_ed019_artifact_preview.py::test_only_fixed_relative_filenames_accepted`，`path_ref` 为绝对路径、含子目录、改名 `other.docx`、指向固定名外文件四例各断言 `failed:bad-path-ref` 且未打开该路径（假文件系统计数为 0）。
- **FR-4 清单与任务绑定**：WHEN 清单项数/顺序/marker 或 `task.json` 的 `task_ref`/`artifact_refs` 与契约不符，THEN 核验失败且不写 passed。
  - AC-4.1：`tests/tools/test_ed019_artifact_preview.py::test_manifest_binding_enforced`，缺项、颠倒、`task_ref` 不符、refs 顺序不符四例各断言失败。
- **FR-5 跨端缺口不冒充**：WHEN 网页下载字节通道或桌面打包应用渲染未就绪，THEN 结果中对应分项记 `blocked`、整项退出码 2，不以离线渲染库结果冒充应用内预览通过；前置 ED-017 证据以 C-01 `result.json` 核验（commit 与 `runtime_ref` 一致），不符即 blocked。
  - AC-5.1：`tests/tools/test_ed019_artifact_preview.py::test_missing_app_render_chain_blocks_signoff`，离线全绿构造断言结果含 `app_render=blocked` 且退出码语义为 2；`::test_stale_ed017_evidence_blocks` 旧 commit 的 passed 证据断言 blocked。
- **NFR-1 历史保留与脱敏**：重跑不覆盖旧结果与源产物；结果与日志不含家目录绝对路径（`absolute_path` 只在核验中间用于定位、落盘时去除，仅保留相对路径与哈希）。
  - AC-6.1：`tests/tools/test_ed019_artifact_preview.py::test_rerun_preserves_history_and_redacts`，两段运行头并存、prev 存在、结果全文不含 tmp 工作区绝对路径前缀。

## 7. 测试命令

本地测试（不构成整项签收）：

```bash
python3.12 -m pytest tests/tools/test_ed019_artifact_preview.py tests/test_studio_taskspace_file_preview.py -q
npm --prefix desktop run test -- src/components/workspace/ed019-preview-render.test.ts
```

运行前准备：无（前端渲染用例需 desktop 依赖已装；缺失时该命令即 blocked，记入结果不用离线 Python 结果代替）。本地通过只证明核验逻辑与渲染库复现，整项签收以第 7.1 节为准。

### 7.1 完成判定

运行前须将 `ED019_SPEC_JSON` 导出为 ED-018 同任务原始生成规格文件路径；不能从待验证副本反推期望。未提供时仅检查路径与格式，缺少期望的行记 `blocked:missing-expectation`，不得作为副本内容通过证据。`--task-json` 可另传独立任务记录核对引用顺序。

- 判定命令：`sh -c 'p="${ED017_PYTHON:-}"; case "$p" in /*) ;; *) echo "blocked:missing-or-invalid-env" >&2; exit 2;; esac; if [ -z "${ED017_RUNTIME_REF:-}" ] || [ -z "${ED017_COMMIT_SHA:-}" ] || [ -z "${ED017_SOURCE_REF:-}" ] || [ -z "${ED019_MANIFEST:-}" ] || [ ! -f "$p" ] || [ ! -x "$p" ] || [ "${#ED017_COMMIT_SHA}" -ne 40 ]; then echo "blocked:missing-or-invalid-env" >&2; exit 2; fi; case "$ED017_COMMIT_SHA" in *[!0-9a-f]*) echo "blocked:missing-or-invalid-env" >&2; exit 2;; esac; exec "$p" scripts/ed019_verify_artifacts.py --manifest "$ED019_MANIFEST" --output-dir ".rdflow/local/enterprise-delivery/ED-019/$ED017_COMMIT_SHA"'`

前置（串行，目标环境依赖）：ED-017 C-01 `result.json` 为 `passed` 且 commit/`runtime_ref` 与本次一致（`environment.json` 无 status 不单独作据）；ED-018 同任务清单与五文件齐备（`ED019_MANIFEST` 指向其绝对路径，清单内 `path_ref` 须为固定相对文件名）。本命令只签收离线回归层与后端核验层（分类/嗅探/独立副本回读/图片四子核，模拟复制不当实际下载）；桌面打包应用内渲染与网页实际下载由 069、082 以同一清单联验复跑，缺失时本项结果 `app_render=blocked`、`app_download=blocked`、退出码 2，不算整项完成。回收：结果整目录复制回验收树 ED-019/<SHA>/；同 SHA 已存在落 `recoveries/<UTC 时间戳>/`。

## 8. 回滚方式

删除 `agenticx/tools/office_preview_verify.py`、`scripts/ed019_verify_artifacts.py`、两个测试文件即回滚；未改任何产品代码（`session_manager.py`/`server.py`/桌面组件只读调用），无配置开关。已产生的 ED-019 结果保留不删。

## 9. 越界边界（no-scope-creep）

```text
agenticx/tools/office_preview_verify.py
scripts/ed019_verify_artifacts.py
tests/tools/test_ed019_artifact_preview.py
desktop/src/components/workspace/ed019-preview-render.test.ts
```

- 不得碰的文件或函数：`agenticx/studio/session_manager.py` 的 `classify_taskspace_file`/`read_taskspace_file`/`_guess_preview_kind`（只调用；分类只看后缀的现状不在本项改，后续若需服务端内容校验另行立项）、`agenticx/studio/server.py` 路由、桌面预览组件源码（`WorkspaceFilePreview.tsx`、`DocxPreview.tsx`、`SpreadsheetPreview.tsx`、`PptxPreview.tsx`、`PdfPreview.tsx`、`preview-data.ts`、`desktop/electron/main.ts` 的 IPC 处理，只读锚点）、ED-018 生成器与清单文件（只读）、`pyproject.toml`、`enterprise/apps/agent-runtime/**`、`.rdflow/items/enterprise-delivery.json`（台账）。网页下载端点不得顺手新增。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
