# ed-017-office-runtime

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，2026-12-15（本文 2026-12-15 独立验收返工修订）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

分两阶段在实际任务执行环境（不是开发机）确认表格、文档、演示稿、PDF 四类处理库已安装且可最小往返：阶段 A 复验缺库即退出码 2 并保持本项未完成；阶段 B 仅在证据定位到实际镜像/任务依赖定义后，对该定义做最小补齐、重建镜像并以同一判定命令复测通过。

## 2. 根因与证据

对应主规划 G-04（`2026-12-15-enterprise-delivery-master.plan.md:31`）：目标环境依赖待实证，能配置不代表能产出。验收复核 `../wave0/05-review.md` 第 3 行对 017 的结论是：先在实际任务环境核验四类能力，不预设引入新封装。2026-12-15 独立验收指出原稿两处错误并已在本版纠正：把缺库推给 ED-031（ED-031 只管任务实例生命周期，不管依赖供给），以及 §7.1 的 shell 行内赋值不影响同一命令的变量展开、且默认了开发机 python3。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 托管运行时镜像已在构建时 `COPY enterprise/apps/agent-runtime/requirements.txt` 并 `pip install -r` 安装它（另装 `[mcp]` extra），清单中无任一办公处理库；每个普通 Python 依赖的既有安装通道就是该 requirements，Dockerfile 不需改、`pip` 行只读 | `enterprise/apps/agent-runtime/Dockerfile` 的 COPY 与 pip 行；`enterprise/apps/agent-runtime/requirements.txt` 全文 | Dockerfile 20–23；requirements 1–9 |
| HA 校验镜像文件头明确自述 `dev/validation only, not the production packaging path`，只装核心依赖；它不是交付镜像，不得作为补齐落点，命中它按定义未知处理 | `deploy/ha-docker-compose/Dockerfile` 文件头与 `RUN pip install` 行 | 1–9 |
| 命令沙箱只负责子进程启动计划与权限后端（实例生命周期面），不安装任何依赖、也不定义镜像依赖清单 | `agenticx/runtime/command_sandbox.py` 的 `build_command_sandbox_plan` | 187–210 |
| `desktop-runtime` 声明 PyMuPDF、pypdf、python-docx、python-pptx、Pillow、docx2txt；这是 Near 打包服务端（PyInstaller）的定义，不是任务容器定义，不得默认被验环境等于它 | `pyproject.toml` 的 `desktop-runtime` 列表；`packaging/build_backend.sh` 的安装行 | pyproject 87–94；build_backend 60 |
| 表格库 `openpyxl` 在 `pyproject.toml`、`requirements.txt`、`packaging/pyinstaller/agx_serve.spec` 中均无声明（起草时 `rg openpyxl` 对三文件退出码 1）；`requirements.lock:479` 只有 `xlsxwriter==3.2.9`（经 python-pptx 传递） | `pyproject.toml`、`requirements.lock` | lock 479 |
| 仓库现有表格解析路径不是原生 reader：`.xls/.xlsx` 与旧版 Office、图片同列，走 LiteParse 并要求 LibreOffice；本项探针不调用该路径，只验证库本身往返 | `agenticx/studio/kb/contracts.py` 两条解析路径说明；`agenticx/studio/kb/runtime.py` 的 `_LITEPARSE_ONLY_EXTS` | contracts 48–76；runtime 1308–1319 |
| 打包校验只做 import 检查且只覆盖「fitz 或 pypdf 二选一」，不查 docx/pptx/表格往返 | `packaging/build_backend.sh` 嵌入脚本 | 62–89 |
| 既有兼容测试用 `pytest.importorskip`，缺库时静默跳过，无法作为「环境已具备」的证据；本项单测不复制此模式 | `tests/tools/test_document_dependency_compatibility.py` 顶部 | 7–11 |
| PDF 库选择顺序为 fitz 优先、pypdf 次之，全缺时 `read` 抛 `ImportError`；Word 在 python-docx 可用时读段落；PPTX 只有 python-pptx 一条路径 | `agenticx/knowledge/readers/pdf_reader.py` 的 `_get_pdf_library`；`agenticx/knowledge/readers/word_reader.py` 的 `_read_with_python_docx`；`agenticx/knowledge/readers/powerpoint_reader.py` 的 `_get_ppt_library` | pdf 55–82；word 184–234；ppt 40–48 |
| 本机与声明集不一致（起草时实测，禁止用本机结果代替任务环境）：本机有 fitz 1.26.5、docx 1.2.0、openpyxl 3.1.5（未声明却存在），缺 pypdf、pptx、xlsxwriter、docx2txt | 2026-12-15 起草时运行的 import 探查命令，输出记于起草对话 | 2026-12-15 起草时 |

## 3. In scope / Out of scope

### In scope

- 阶段 A（无条件）：新增 `scripts/ed017_office_runtime_probe.py` 独立探针（标准库入口，四类库在函数内导入做最小合成往返，输出 C-03 `environment.json`、脱敏日志与合成样本）；新增 `tests/tools/test_ed017_office_runtime_probe.py`，全部用例注入假模块确定性执行，断言退出码、记录字段、历史保留与脱敏。
- 阶段 A 复验：在实际任务环境以第 7.1 节判定命令实跑探针。退出码 0 为通过；因缺库的退出码 2（日志含 `detail=missing:`）时本项保持未完成，进阶段 B 定位；身份类退出码 2 只修变量/守卫输入、不进阶段 B；退出码 1 为判定失败，修探针或修被验代码后重跑。
- 阶段 B（条件，仅当阶段 A 因缺库退出码 2、日志 `detail` 含 `missing:`、且验收人已按实际构建/部署记录核实来源身份）：由 WT05 只改 `enterprise/apps/agent-runtime/requirements.txt` 做最小补齐（本项唯一允许的补齐文件），版本区间对齐 `pyproject.toml` 既有声明（`document` extra，145–153 行）；`enterprise/apps/agent-runtime/Dockerfile` 已 COPY 并安装该 requirements，只读不改。重建镜像并回收新实例后，以新提交 SHA 复跑第 7.1 节命令。四类补齐口径：PDF 加 PyMuPDF 与 pypdf，DOCX 加 python-docx，PPTX 加 python-pptx，XLSX 加 openpyxl（探针同时接受 xlsxwriter，但它在 lock 中只是传递依赖、不得作为补齐目标）。`openpyxl` 本仓无既有区间，新增时写 `openpyxl>=3.1.0,<4` 并在 PR 说明依据。补齐的提交与合并须先取得用户授权（第 7.1 节第 5 步），验收树（07-integration）不直接提交。

- 阶段 B 前置门：验收人核对实际构建/部署记录（镜像 digest 对应构建记录、构建上下文中的 requirements 文件）后仍无法定位到上段唯一落点时，明确停在此处——本项保持未完成，先修订本 plan 的 scope（补入新定义文件）、重跑 `check-plan` 通过后才准实施补齐；`ED017_SOURCE_REF` 变量字符串本身不证明实际身份。不得凭空改 `pyproject.toml` 通用依赖、不得改自述为 dev/validation only 的 `deploy/ha-docker-compose/Dockerfile`、不得把补齐推给只管实例生命周期的 ED-031。身份/变量类退出码 2（日志含 `blocked:identity` 或 `blocked:missing-or-invalid-env`，不含任何 `detail=missing:` 行）不得触发本阶段。

### Out of scope

- 生成产品本身：按编号生成 Word/PDF/PPT/Excel 产品文件、在线预览、下载一致性（归 ED-018、ED-019 及主规划 W1b 联验；本项只做库存在与最小往返，不产出业务文件）。
- 在线修改后重开（ED-020）、分享给另一授权用户查看（ED-021）。
- 实例创建、回收、调度（归 ED-031，仅生命周期；探针运行与依赖补齐不属其范围）。
- 引入 OfficeCLI 或新建 Office 统一封装（`../wave0/05-review.md` 已明示不预设）。
- 修改既有 reader（`agenticx/knowledge/readers/`）、`tests/tools/test_document_dependency_compatibility.py` 的 importorskip 行为；阶段 B 之外不改 `pyproject.toml`。
- `.doc/.ppt/.xls` 旧格式解析、OCR（pytesseract、pdf2image）与图片解析；本项不探测 LiteParse、LibreOffice 等可选依赖。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测（单测假模块只测探针逻辑；第 7.1 节线上复验样本必须由被验环境真库生成，假模块结果不得作为环境通过证据）、不预建原生应用。

## 4. 契约引用

实现主规划 C-03（`2026-12-15-enterprise-delivery-master.plan.md:78`），字段原样照抄，不增改线上字段或接口：

- 输出目录 `.rdflow/local/enterprise-delivery/ED-017/<commit>/`，`<commit>` 为被验提交的完整 40 位 SHA（由验收树预取后经环境变量传入，容器内不跑 git）；同目录文件：`environment.json`、`probe-stdout.txt`、`samples/run-<UTC 时间戳>/` 内的本次合成样本（探针以 `run-<时间戳>` 子目录隔离每次运行，同秒冲突加序号）。重跑同一 SHA 目录不得覆盖任何已有文件：旧 `environment.json` 改名为 `environment.prev-<UTC 时间戳>.json`，旧样本目录与日志只追加不覆盖、旧文件逐字节不动（用例 AC-6.4）。
- `environment.json` 字段（均为字符串，数组字段除外）：`runtime_ref`（任务环境脱敏别名，取 `ED017_RUNTIME_REF`）、`version`（被验解释器 Python 版本，`platform.python_version()`）、`platform`（`sys.platform`）、`capabilities`（只含通过项，固定顺序 `spreadsheet_xlsx`、`document_docx`、`presentation_pptx`、`pdf`）、`sample_ref`（固定 `samples`）。来源记录不进此 JSON（契约字段封顶），记在 `probe-stdout.txt` 首部三行，验证人据此核对被验环境与预期一致性。
- 环境身份四变量（缺一、或解释器非绝对路径/不存在/不可执行、或 SHA 非 40 位小写十六进制，一律退出码 2）：`ED017_PYTHON`（被验环境解释器绝对路径）、`ED017_RUNTIME_REF`（脱敏别名）、`ED017_COMMIT_SHA`（验收树 `git rev-parse HEAD` 全量，40 位）、`ED017_SOURCE_REF`（验收人按实际构建/部署记录核对的来源引用：镜像名加 digest，脱敏；仅凭该字符串本身不判定实际身份，字符串与构建记录不一致时以构建记录为准并记 `blocked`）。禁止默认开发机 python3：四变量不设任何默认值。路径是否相同不作为同环境证明（同路径可指向不同 venv/镜像层），同环境证据 = 验收人核对过的构建/部署记录 + stdout 首部回显的来源引用、解释器版本与库命中明细。
- 退出码与 C-01 状态映射：`0` → `passed`；身份/来源/SHA 不合规或任一必测库缺失 → `2`，记 `blocked`；库导入成功但往返断言失败、或超过 60 秒上限 → `1`，记 `failed`。探针只写上述输出文件，C-01 的 `result.json` 由验证人另行落盘（本项不写台账）。线上样本：判定命令在被验环境以真库现写现读样本，禁止以单测假模块或其样本文件代替。
- 样本哨兵固定：`ED017-XLSX-SENTINEL`、`ED017-DOCX-SENTINEL`、`ED017-PPTX-SENTINEL`、`ED017-PDF-SENTINEL`；日志脱敏：家目录路径以 `~` 替代、解释器只记文件名不记绝对路径、不输出其它环境变量值。

## 5. 改动清单

### 5.1 `scripts/ed017_office_runtime_probe.py`（新建）

- 位置：新文件，无既有锚点。判定口径锚点为 `agenticx/knowledge/readers/pdf_reader.py` 的 `_get_pdf_library`（fitz 在前、pypdf 次之），文件头注释引用该锚点与 `powerpoint_reader.py:40`、`word_reader.py:184`。
- 改之前：无此文件；只有 `packaging/build_backend.sh:62` 的 import 检查（只测 import、不做往返、漏 docx/pptx/表格），且在打包机运行，不能证明实际任务执行环境。
- 改之后（伪代码，照此写）：

```python
REQUIRED_ORDER = ["spreadsheet_xlsx", "document_docx", "presentation_pptx", "pdf"]
# 来源字符串(脱敏镜像名+digest)只回显: 探针不对它作定义推断, 不输出资格字段;
# 阶段B唯一补齐落点 enterprise/apps/agent-runtime/requirements.txt 由验收人核构建记录决定(Dockerfile 已 COPY 并安装它, 只读)
TIME_LIMIT_SECONDS = 60

class ProbeFailed(Exception): ...  # 往返断言不符/超时 -> 1

def validate_identity(env, output_dir):
    # 四变量任一为空 -> blocked(2)
    # ED017_PYTHON 非绝对路径(Path.is_absolute() 为假) -> 2; 非文件或不可执行 -> 2
    # ED017_COMMIT_SHA 不匹配 ^[0-9a-f]{40}$ -> 2(大写/非十六进制/位数不对皆是)
    # output_dir 的 basename 与 ED017_COMMIT_SHA 不一致 -> 2
    # 不做 sys.executable 路径比对(同路径不证明同 venv), source_ref 只回显不判身份
    # 返回 (runtime_ref, source_ref) 供日志首部记录

def probe_pdf(import_module, workdir):
    # 标准库手写含哨兵的最小 PDF 字节落盘; fitz.open 读文本断言哨兵,
    # fitz 缺失改 pypdf.PdfReader 抽文本; 皆缺 -> (False, "missing: fitz,pypdf")

def probe_docx(import_module, workdir):
    # docx.Document 写哨兵段落 save 后重开断言; 缺库 -> (False, "missing: python-docx")

def probe_pptx(import_module, workdir):
    # pptx.Presentation 版式5写标题哨兵 save 后重开, 断言 1 页且标题含哨兵;
    # 缺库 -> (False, "missing: python-pptx")

def probe_xlsx(import_module, workdir):
    # openpyxl 优先写哨兵单元格, 缺失改 xlsxwriter 写哨兵行,
    # 皆缺 -> (False, "missing: openpyxl,xlsxwriter"))
    # 读回只用 zipfile 扫 xl/worksheets/sheet1.xml 与 xl/sharedStrings.xml 字节

def write_record(workdir, record, new_log_lines):
    # 本次样本写 samples/run-<UTC>/(同秒冲突加序号), 既有 run 目录逐字节不动
    # 旧 environment.json 存在则改名为 environment.prev-<UTC>.json(同秒冲突加序号)
    # probe-stdout.txt 以追加方式写, 每次运行先写运行头(source_ref/runtime_ref/时间)

def main(argv=None, env=None, import_module=None, monotonic=None) -> int:
    # env/monotonic/import_module 可注入(单测用, 默认真实现)
    # 身份不合规 -> 写 blocked 记录并返回 2(不探测库)
    # 按 REQUIRED_ORDER 逐项跑, 项间查 monotonic 超过 60 秒 -> ProbeFailed -> 1
    # 缺库行记 detail=missing:...; source_ref 只在运行头原样回显(镜像名+digest),
    # 探针不按字符串推断定义或资格(阶段B资格由验收人在探针外核构建记录决定)
    # 全过 0 / 有缺库 2 / 有 ProbeFailed 1, 1 优先于 2
```

为什么这样改：身份由四变量与来源记录约束、退出码可区分缺失与失败、重跑保留历史，才能让阶段 A 的 `blocked` 真实反映被验环境、阶段 B 只对被证据命中的定义文件下手。

### 5.2 `tests/tools/test_ed017_office_runtime_probe.py`（新建，全假模块）

- 位置：新文件；探针经 `importlib.util.spec_from_file_location` 载入（`scripts/` 非包，不加 `__init__.py`）。
- 改之前：无此文件。
- 改之后：文件内定义假模块并经注入的 `import_module` 交给探针，禁止导入真库、禁止 `pytest.skip`、禁止 importorskip：`FakeFitz`（`open(path)` 扫描文件字节返回含哨兵文本的页）、`FakePypdf`（`PdfReader` 同理）、`FakeDocxModule`（`Document().add_paragraph/save` 写标准库 zip，含哨兵段落 xml；重开读回段落）、`FakePptxModule`（`Presentation` 写 zip 含标题哨兵；重开计数与标题）、`FakeOpenpyxlModule` 与 `FakeXlsxWriterModule`（写出真 zip 结构的 xlsx，sheet xml 含哨兵）。缺库用例的假导入器对目标模块名抛 `ModuleNotFoundError`。时钟用假 `monotonic` 序列。`Path.home()` 用 monkeypatch 指向假家目录验证脱敏。

### 5.3 阶段 B 补齐（唯一条件文件，由 WT05 改）

- 位置：`enterprise/apps/agent-runtime/requirements.txt`（`enterprise/apps/agent-runtime/Dockerfile:22` 已 `COPY` 它并在第 23 行 `pip install -r`，普通 Python 依赖只改此文件；Dockerfile 只读）。
- 改之前：该文件无任一办公处理库（证据见第 2 节第 1 行）。
- 改之后：增四类库行，版本区间对齐 `pyproject.toml` 的 `document` extra（145–153 行），openpyxl 新增 `>=3.1.0,<4`；不改探针、不改 `pyproject.toml`、不改 Dockerfile。由 WT05 修改，提交与合并须先取得用户授权，验收树（07-integration）不直接提交。重建镜像并新起实例后复跑判定命令（新 SHA、新输出目录，旧 blocked 记录原样保留）。

## 6. FR / NFR / AC

- **FR-1 环境身份与来源记录**：WHEN 四变量任一未设置/为空、`ED017_PYTHON` 非绝对路径、或为不存在/非普通文件/不可执行文件、`ED017_COMMIT_SHA` 非 40 位小写十六进制、或 `--output-dir` 末段与 SHA 不一致，THEN 探针不探测任何库、写 `blocked:identity` 日志行后退出码 `2`（与判定命令 shell 守卫同口径，拒绝相对路径解释器防回退到 PATH 中的开发机 python3）；全合规时 stdout 首部三行回显 `source_ref`、`runtime_ref`、解释器文件名（脱敏），不以该字符串或路径等值证明实际身份。
  - AC-1.1：`tests/tools/test_ed017_office_runtime_probe.py::test_missing_any_identity_var_blocks`，参数化缺四个变量各一例（假模块齐备），断言退出码 2 且假模块未被调用（计数为 0）。
  - AC-1.2：`tests/tools/test_ed017_office_runtime_probe.py::test_invalid_python_and_sha_block`，`ED017_PYTHON` 为相对路径一例、指向不存在绝对路径一例、指向存在但不可执行文件一例（`tmp_path` 写普通文件不 chmod +x），SHA 为 39 位、含大写、含非十六进制字符各一例，断言每例退出码 2。
  - AC-1.3：`tests/tools/test_ed017_office_runtime_probe.py::test_output_dir_sha_mismatch_blocks`，`--output-dir` 末段与 `ED017_COMMIT_SHA` 不同，断言退出码 2。
- **FR-2 PDF**：WHEN fitz 或 pypdf 假模块可导入，THEN 探针的哨兵 PDF 经该假模块抽取文本含 `ED017-PDF-SENTINEL`；两者皆缺记 `(False, "missing: fitz,pypdf")` 不中断其它项。
  - AC-2.1：`tests/tools/test_ed017_office_runtime_probe.py::test_pdf_fake_fitz_roundtrip` 与 `tests/tools/test_ed017_office_runtime_probe.py::test_pdf_fake_pypdf_fallback`（fitz 缺失、pypdf 在场），断言返回 `(True, "fitz")`、`(True, "pypdf")`。
  - AC-2.2：`tests/tools/test_ed017_office_runtime_probe.py::test_pdf_both_missing_reported`，断言 `(False, "missing: fitz,pypdf")`。
- **FR-3 文档 DOCX**：WHEN python-docx 假模块在场，THEN 写入哨兵段落保存后重开抽到文本含哨兵；缺库记 `missing: python-docx`。
  - AC-3.1：`tests/tools/test_ed017_office_runtime_probe.py::test_docx_fake_roundtrip` 与 `tests/tools/test_ed017_office_runtime_probe.py::test_docx_missing_reported`。
- **FR-4 演示稿 PPTX**：WHEN python-pptx 假模块在场，THEN 一页标题哨兵保存后重开断言页数与标题；缺库记 `missing: python-pptx`。
  - AC-4.1：`tests/tools/test_ed017_office_runtime_probe.py::test_pptx_fake_roundtrip` 与 `tests/tools/test_ed017_office_runtime_probe.py::test_pptx_missing_reported`。
- **FR-5 表格 XLSX**：WHEN openpyxl 或 xlsxwriter 假模块任一在场，THEN 其写出的 zip 内 sheet/sharedStrings 字节含 `ED017-XLSX-SENTINEL`，detail 写实际命中库名；皆缺记 `missing: openpyxl,xlsxwriter`。
  - AC-5.1：`tests/tools/test_ed017_office_runtime_probe.py::test_xlsx_fake_openpyxl_first`（断言 detail 含 `openpyxl`）与 `tests/tools/test_ed017_office_runtime_probe.py::test_xlsx_fake_xlsxwriter_fallback`（挡 openpyxl，断言 detail 含 `xlsxwriter`）。
  - AC-5.2：`tests/tools/test_ed017_office_runtime_probe.py::test_xlsx_both_missing_reported`。
- **FR-6 汇总、记录与重跑保留历史**：WHEN 四项全过 THEN 退出码 `0` 且 `capabilities == ["spreadsheet_xlsx", "document_docx", "presentation_pptx", "pdf"]`、五字段合 C-03；任一缺库退出码 `2` 且数组只含通过项（同顺序）；往返断言失败退出码 `1`。同输出目录重跑时旧 `environment.json` 改名保留、日志追加不覆盖。
  - AC-6.1：`tests/tools/test_ed017_office_runtime_probe.py::test_all_fake_capable_writes_c03_record`，四假模块齐备跑 `main`，断言退出码 0、五字段与数组顺序、每能力一行 `capability=` 日志。
  - AC-6.2：`tests/tools/test_ed017_office_runtime_probe.py::test_one_missing_blocks_with_subset`，挡 pptx，断言退出码 2 与子集数组。
  - AC-6.3：`tests/tools/test_ed017_office_runtime_probe.py::test_roundtrip_assertion_failure_is_failed`，FakeDocxModule 重开段落不含哨兵，断言退出码 1。
  - AC-6.4：`tests/tools/test_ed017_office_runtime_probe.py::test_rerun_preserves_history`，同目录先以缺 pptx 跑出 blocked 记录并读出首次样本文件字节，再以齐备假模块重跑，断言退出码 0、存在一份 `environment.prev-*.json` 且其 `capabilities` 不含 `presentation_pptx`、首次 `samples/run-*/` 下样本文件仍存在且字节未变、日志含两段运行头。
- **FR-7 阶段 B 触发门（探针外判定）**：WHEN 阶段 A 因缺库退出码 2 且日志含 `detail=missing:` 行，THEN 探针只记录缺库明细并在运行头原样回显 `ED017_SOURCE_REF`（脱敏镜像名+digest），不输出任何由字符串推断的定义或资格字段；阶段 B 是否触发只由验收人独立核验构建/部署记录决定：记录证明该 digest 镜像由 `enterprise/apps/agent-runtime/requirements.txt`（其 Dockerfile 已 COPY 并安装）构建时，方可由 WT05 在第 9 节范围内补齐该 requirements；记录缺失、指向其他镜像（含 dev/validation only 的 HA 镜像）、或字符串 digest 与记录不一致时，本项保持未完成，禁止改传另一引用迎合核对、禁止手改日志伪造来源，须先修订本 plan scope 并通过 check-plan 才可改定义。身份类退出码 2（缺变量/解释器无效/SHA 不合规，日志只有 `blocked:identity`、无 `detail=missing:` 行）不得触发阶段 B，与 `ED017_SOURCE_REF` 取何值无关。
  - AC-7.1：`tests/tools/test_ed017_office_runtime_probe.py::test_same_digest_without_build_evidence_probe_stays_neutral`，同一 digest 字符串（镜像名+digest 常量）加 pptx 缺失、无任何外部构建证据文件，跑 `main` 断言退出码 2、日志原样回显该 digest、含 `missing: python-pptx`、且日志键集合中无定义推断键与资格键（只允许运行头回显键、能力行键与结果键）。
  - AC-7.2：`tests/tools/test_ed017_office_runtime_probe.py::test_same_digest_with_build_evidence_same_probe_result`，与 AC-7.1 完全相同的 digest 与缺库构造，仅在输出目录外由测试置一份构建证据文件（记录同一 digest 与该 requirements 路径，探针不读取它），再跑 `main` 断言退出码与 `environment.json` 字段与 AC-7.1 逐项相同——证明探针结果不随外部证据变化，资格判定在探针之外。
  - AC-7.3：`tests/tools/test_ed017_office_runtime_probe.py::test_identity_block_never_triggers_stage_b`，缺 `ED017_PYTHON` 且 `ED017_SOURCE_REF` 为任意合法 digest 跑 `main`，断言退出码 2、日志含 `blocked:identity`、无任何 `detail=missing:` 行（换任意 digest 重复一例结果不变）。
  - AC-7.4：`tests/tools/test_ed017_office_runtime_probe.py::test_source_ref_echoed_verbatim_not_upgraded`，传入与测试内置构建记录常量不一致的 digest 跑 `main`，断言日志原样回显该字符串且不含已核实/已授权类字样（`verified`、`eligible`）——探针不得把回显升级为身份结论，伪造判定由验收人在探针外按记录做。阶段 B 的真实补齐、重建与复测在镜像上以第 7.1 节判定命令验收，不在单测内。
- **NFR-1 脱敏日志**：stdout 与 `probe-stdout.txt` 不含假家目录完整路径、不含身份变量之外的环境变量值；解释器只出现文件名。
  - AC-8.1：`tests/tools/test_ed017_office_runtime_probe.py::test_logs_redact_home_dir`，monkeypatch `Path.home()` 为 `/fakehome/sentinel-home` 且 `ED017_PYTHON` 置于该目录下（仍须通过存在性检查，故以假文件系统对象注入执行判定接口），跑 `main` 后断言日志全文不含 `sentinel-home`。
- **NFR-2 时限 60 秒**：探针总预算 60 秒（项间查注入时钟，超限记 `failed:timeout` 退出码 1）；全部单测在无真库环境运行且整文件耗时远低于 60 秒（假时钟推进不真等待）。
  - AC-9.1：`tests/tools/test_ed017_office_runtime_probe.py::test_timeout_is_failed_not_blocked`，假时钟在第二项探测前跳过 60 秒，断言退出码 1 且日志含 `failed:timeout`。

## 7. 测试命令

单测命令（任意机器可跑，全部假模块，无 skip、无真库要求）：

```bash
python3 -m pytest tests/tools/test_ed017_office_runtime_probe.py -q
```

真库往返只在第 7.1 节独立复验中进行；既有 `test_document_dependency_compatibility.py` 不在本项命令内（它依赖真库且 importorskip），其行为不因本项改变。运行前准备：无，假模块与临时目录由测试文件自带构造。

### 7.1 完成判定

- 判定命令：`sh -c 'p="${ED017_PYTHON:-}"; case "$p" in /*) ;; *) echo "blocked:missing-or-invalid-env" >&2; exit 2;; esac; if [ -z "${ED017_RUNTIME_REF:-}" ] || [ -z "${ED017_COMMIT_SHA:-}" ] || [ -z "${ED017_SOURCE_REF:-}" ] || [ ! -f "$p" ] || [ ! -x "$p" ] || [ "${#ED017_COMMIT_SHA}" -ne 40 ]; then echo "blocked:missing-or-invalid-env" >&2; exit 2; fi; case "$ED017_COMMIT_SHA" in *[!0-9a-f]*) echo "blocked:missing-or-invalid-env" >&2; exit 2;; esac; exec "$p" scripts/ed017_office_runtime_probe.py --output-dir ".rdflow/local/enterprise-delivery/ED-017/$ED017_COMMIT_SHA"'`

守卫口径（exit 127 不得出现）：解释器须为绝对路径（`case /*`）、普通文件（`-f`）且可执行（`-x`），SHA 须恰 40 字符（`${#...}`）且全为小写十六进制（`* [!0-9a-f]` 字符类排除大写与非十六进制）；任一不合在 `exec` 前退出码 2。发布前以安全无效输入复核（只读探查，不执行任何脚本）：`ED017_PYTHON` 未设、相对路径 `python3`、不存在绝对路径 `/nonexistent/python`、存在不可执行普通文件、SHA 为 39 位/含大写/含 `g`，共七例逐一运行本命令断言退出码均为 2（预期总耗时增长可接受，禁止以 127 或 `exec` 成功代替）。

证据传递与回收（容器内可无 git，逐项做；判定命令的工作目录 = 环境内可写证据卷根，下述 `.rdflow/...` 输出落该卷）：

1. 在验收树（有 git）：`git rev-parse HEAD` 取完整 SHA，整串 export 为 `ED017_COMMIT_SHA`（40 位小写十六进制自查，位数或字符不合即停、退出码 2，不进入环境）。
2. 核实实际身份：验收人按实际构建/部署记录核对（镜像名加 digest 对应构建记录、构建上下文中 `enterprise/apps/agent-runtime/requirements.txt` 被 COPY 的事实），不一致或无法核对时在环境外直接停并记 `blocked`（不得以 `ED017_SOURCE_REF` 字符串自证，禁止改传另一引用迎合核对、禁止手改日志）；核对通过后把镜像名加 digest 脱敏 export 为 `ED017_SOURCE_REF`（它只供回显，合法值永远是镜像引用、不含文件路径），并 export `ED017_RUNTIME_REF`（脱敏别名）与 `ED017_PYTHON`（被验环境解释器绝对路径，如镜像内 `/usr/local/bin/python`）。阶段 B 资格只认这一步的外部核验结论，不认探针输出中的任何字符串。
3. 传探针入环境（两种方式都以证据卷根为 cwd）：只读挂载验收树时，另单独挂一个可写证据卷到卷根——验收树只读面只供读探针源码，证据卷上建 `scripts/` 并放入探针；仅复制脚本时，把 `scripts/ed017_office_runtime_probe.py` 复制到证据卷根的 `scripts/` 相对路径（不得放卷根平铺），cwd 保持卷根。两路下 `.rdflow/local/enterprise-delivery/ED-017/<SHA>/` 输出都只写证据卷、不写回只读挂载。验证人身处容器内或以实例执行通道运行，变量在同一次执行会话内 export 后运行判定命令（`exec` 直跑被验解释器，无行内赋值、无默认值回退）。
4. 回收证据：任务跑完后把证据卷上输出的整目录复制回验收树对应 `.rdflow/local/enterprise-delivery/ED-017/<SHA>/`；目标目录已存在时落到该 SHA 目录下的 `recoveries/<UTC 时间戳>/` 子目录，禁止覆盖已有 `environment.json`、`environment.prev-*.json`、`samples/run-*/` 与日志。验收人核对五字段与 `probe-stdout.txt` 首部回显的镜像引用后据退出码写 C-01 记录（`passed|blocked|failed`），历史一并回收保留。
5. 触发阶段 B 的充要条件：阶段 A 退出码 2、日志含 `detail=missing:` 行（确属缺库）、且第 2 步构建/部署记录已核实来源为托管运行时镜像（其唯一补齐文件为 `enterprise/apps/agent-runtime/requirements.txt`）。缺变量或身份类退出码 2（`blocked:missing-or-invalid-env`/`blocked:identity`）不满足任一条件，禁止触发补齐。补齐只由 WT05 修改该 requirements，禁止在验收树（07-integration）直接提交，提交与合并须取得用户授权；授权后重建镜像、新起实例，重复步骤 1–4 复测。来源未核实或记录指向其他镜像：停止，修订本 plan scope 并通过 check-plan 后再动定义。退出码 0 才算本 plan 完成，独立验证人复跑同一条命令（变量在当次执行会话内重新 export)。

## 8. 回滚方式

阶段 A：删除 `scripts/ed017_office_runtime_probe.py` 与 `tests/tools/test_ed017_office_runtime_probe.py`。阶段 B：经用户授权后由 WT05 回退其补齐提交（只涉及 `enterprise/apps/agent-runtime/requirements.txt`），重建镜像即回到缺库状态、探针复测应重新退出码 2。已产生的 `.rdflow/local/enterprise-delivery/ED-017/<commit>/` 记录按 C-01 保留不删（含 `environment.prev-*` 与历次 `samples/run-*` 历史），验收树回收副本不覆盖，回滚不删除证据。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。阶段 B 的 requirements 同为附条件范围：仅当第 7.1 节第 5 步触发条件全部成立时，由 WT05 才准修改，验收树不直接提交；触发条件不成立时该文件也不准碰。

```text
scripts/ed017_office_runtime_probe.py
tests/tools/test_ed017_office_runtime_probe.py
enterprise/apps/agent-runtime/requirements.txt
```

- 不得碰的文件或函数：`pyproject.toml`、`requirements.lock`、`packaging/**`、`enterprise/apps/agent-runtime/Dockerfile`（只读，已 COPY 并安装 requirements）、`deploy/ha-docker-compose/Dockerfile`（dev/validation only，非交付落点）、`agenticx/knowledge/readers/pdf_reader.py|word_reader.py|powerpoint_reader.py`、`agenticx/tools/document_text.py`、`agenticx/tools/adapters/liteparse.py`、`tests/tools/test_document_dependency_compatibility.py`、`.rdflow/items/enterprise-delivery.json`（台账）、`desktop/**`、ED-031 的实例生命周期代码（沿用其定义，不另改）。来源未经验收人按构建/部署记录核实、或身份类失败试图触发补齐，都属越界；定义未知时改任何定义文件都属越界，须先修订本节范围并通过 check-plan。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
