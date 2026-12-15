"""ED-018 real-library offline round-trip (per-library importorskip).

Local results here are NOT delivery sign-off; target-environment re-verification
is the plan's section 7.1 gate.
"""

import importlib
import importlib.util
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
spec_loader = importlib.util.spec_from_file_location(
    "ed018_gen_real", REPO_ROOT / "agenticx" / "tools" / "office_generation.py"
)
gen = importlib.util.module_from_spec(spec_loader)
spec_loader.loader.exec_module(gen)

MARKER = "ACC9f41-example-marker"
BASE_SPEC = {
    "task_ref": "task-ed018-real",
    "title": "中文季度报告标题",
    "marker": MARKER,
    "paragraphs": ["第一段中文正文内容。", "第二段中文正文内容。"],
    "rows": [["项目", "金额"], ["办公采购", "1234"]],
    "slides": ["中文绪言页", "中文数据页"],
    "lines": ["中文报告第一行。", "中文报告第二行。"],
    "image_size": [320, 200],
    "image_color": [200, 30, 30],
}


def test_generator_module_has_no_hardcoded_marker():
    source = (REPO_ROOT / "agenticx" / "tools" / "office_generation.py").read_text(encoding="utf-8")
    assert "ED018-" not in source
    assert "ED-018" not in source.split("class SpecError")[0] or "ACC9f41" not in source


def test_real_docx_roundtrip_chinese(tmp_path):
    docx_lib = pytest.importorskip("docx")
    spec = gen.normalize_spec(dict(BASE_SPEC))
    library = gen.generate_docx(spec, tmp_path / "r.docx", importlib.import_module)
    assert library == "python-docx"
    doc = docx_lib.Document(str(tmp_path / "r.docx"))
    texts = [p.text for p in doc.paragraphs]
    assert texts[0] == BASE_SPEC["title"]
    assert BASE_SPEC["paragraphs"] == texts[1:-1]
    assert texts[-1] == MARKER


def test_real_xlsx_roundtrip_chinese(tmp_path):
    try:
        openpyxl = importlib.import_module("openpyxl")
    except ImportError:
        pytest.importorskip("xlsxwriter")
        openpyxl = None
    spec = gen.normalize_spec(dict(BASE_SPEC))
    gen.generate_xlsx(spec, tmp_path / "r.xlsx", importlib.import_module)
    if openpyxl is not None:
        wb = openpyxl.load_workbook(str(tmp_path / "r.xlsx"))
        ws = wb.active
        assert ws.cell(row=1, column=1).value == "项目"
        assert ws.cell(row=2, column=1).value == "办公采购"
        assert ws.cell(row=3, column=1).value == MARKER


def test_real_pptx_roundtrip_chinese(tmp_path):
    pptx_lib = pytest.importorskip("pptx")
    spec = gen.normalize_spec(dict(BASE_SPEC))
    gen.generate_pptx(spec, tmp_path / "r.pptx", importlib.import_module)
    prs = pptx_lib.Presentation(str(tmp_path / "r.pptx"))
    titles = [slide.shapes.title.text for slide in prs.slides]
    assert len(titles) == 2
    assert BASE_SPEC["slides"][0] in titles[0]
    assert MARKER in titles[0]
    assert titles[1] == BASE_SPEC["slides"][1]


def test_real_pdf_roundtrip_chinese(tmp_path):
    fitz = pytest.importorskip("fitz")
    fontfile = gen._find_cjk_fontfile()
    if fontfile is None:
        pytest.skip("no CJK fontfile on this host; target-env re-verification required")
    spec = gen.normalize_spec(dict(BASE_SPEC))
    gen.generate_pdf(spec, tmp_path / "r.pdf", importlib.import_module)
    doc = fitz.open(str(tmp_path / "r.pdf"))
    text = "".join(page.get_text() for page in doc)
    doc.close()
    assert BASE_SPEC["lines"][0] in text
    assert MARKER in text


def test_real_generate_artifacts_whole_batch(tmp_path):
    for libname in ("docx", "pptx", "fitz", "PIL.Image"):
        pytest.importorskip(libname)
    try:
        importlib.import_module("openpyxl")
    except ImportError:
        pytest.importorskip("xlsxwriter")
    spec_in = {
        "task_ref": "task-ed018-batch",
        "title": "A & B 中文标题 <x>",
        "marker": MARKER,
        "paragraphs": ["第一段 A & B 内容。", "第二段 <tag> 与中文研发。"],
        "rows": [["项目", "金额"], ["研发 <一>", "  spaced  "], ["研发 <一>", "A & B"]],
        "slides": [f"中文第{i}页" for i in range(1, 11)],
        "lines": ["中文第一行 A & B。", "中文第二行 <y>。"],
        "image_size": [320, 200],
        "image_color": [200, 30, 30],
    }
    manifest = gen.generate_artifacts(spec_in, tmp_path / "batch", importlib.import_module)
    assert manifest["task_ref"] == "task-ed018-batch"
    assert [e["kind"] for e in manifest["artifacts"]] == ["docx", "xlsx", "pptx", "pdf", "image"]
    out = tmp_path / "batch"
    assert gen.readback_content("docx", out / "report.docx", importlib.import_module)["paragraphs"] == [
        "A & B 中文标题 <x>",
        "第一段 A & B 内容。",
        "第二段 <tag> 与中文研发。",
        MARKER,
    ]
    xlsx_content = gen.readback_content("xlsx", out / "report.xlsx", importlib.import_module)
    assert xlsx_content["matrix"] == [
        ["项目", "金额"],
        ["研发 <一>", "  spaced  "],
        ["研发 <一>", "A & B"],
        [MARKER, ""],
    ]
    pptx_content = gen.readback_content("pptx", out / "report.pptx", importlib.import_module)
    assert len(pptx_content["titles"]) == 10
    assert MARKER in pptx_content["titles"][0]
    assert pptx_content["titles"][1:] == [f"中文第{i}页" for i in range(2, 11)]
    pdf_text = gen.readback_content("pdf", out / "report.pdf", importlib.import_module)["text"]
    assert "中文第一行 A & B。" in pdf_text
    assert MARKER in pdf_text


def test_real_xlsxwriter_only_matrix_readback(tmp_path):
    pytest.importorskip("xlsxwriter")

    def _import_no_openpyxl(name):
        if name == "openpyxl":
            raise ModuleNotFoundError(name)
        return importlib.import_module(name)

    spec = gen.normalize_spec(dict(BASE_SPEC))
    gen.generate_xlsx(spec, tmp_path / "w.xlsx", _import_no_openpyxl)
    content = gen.readback_content("xlsx", tmp_path / "w.xlsx", _import_no_openpyxl)
    assert content["matrix"] == [*BASE_SPEC["rows"], [MARKER, ""]]


def test_real_image_roundtrip(tmp_path):
    PIL = pytest.importorskip("PIL.Image")
    spec = gen.normalize_spec(dict(BASE_SPEC))
    gen.generate_image(spec, tmp_path / "r.png", importlib.import_module)
    img = PIL.open(str(tmp_path / "r.png"))
    img.load()
    assert img.format == "PNG"
    assert list(img.size) == [320, 200]
    text = getattr(img, "text", {}) or {}
    assert text.get("marker") == MARKER or img.info.get("marker") == MARKER
    assert img.getpixel((10, 10))[:3] == (200, 30, 30)
