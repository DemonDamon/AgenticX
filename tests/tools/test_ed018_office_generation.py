"""ED-018 office generation: fake-module logic tests + product tool entry tests."""

import importlib.util
import json
import re
import types
import zipfile
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SHA = "cb6470cbeb5b18e0a12b88bb4426c420a6430a28"
MARKER = "ACC9f41-example-marker"
TITLE = "中文季度报告标题"
SPEC = {
    "task_ref": "task-ed018-001",
    "title": TITLE,
    "marker": MARKER,
    "paragraphs": ["第一段中文正文内容。", "第二段中文正文内容。"],
    "rows": [["项目", "金额"], ["办公采购", "1234"]],
    "slides": ["中文绪言页", "中文数据页"],
    "lines": ["中文报告第一行。", "中文报告第二行。"],
    "image_size": [320, 200],
    "image_color": [200, 30, 30],
}


def _load(name, relative):
    spec = importlib.util.spec_from_file_location(name, REPO_ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gen = _load("ed018_office_generation", "agenticx/tools/office_generation.py")
script = _load("ed018_script", "scripts/ed018_generate_artifacts.py")


# --- fake modules -----------------------------------------------------------


class _FakeParagraph:
    def __init__(self, text):
        self.text = text


class _FakeDocxDocument:
    def __init__(self, path=None):
        self._paras = []
        if path is not None:
            with zipfile.ZipFile(path) as zf:
                xml = zf.read("word/document.xml").decode("utf-8")
            self._paras = [_FakeParagraph(t) for t in re.findall(r"<p>(.*?)</p>", xml)]

    @property
    def paragraphs(self):
        return self._paras

    def add_paragraph(self, text=""):
        para = _FakeParagraph(text)
        self._paras.append(para)
        return para

    def save(self, path):
        xml = "<doc>" + "".join(f"<p>{p.text}</p>" for p in self._paras) + "</doc>"
        with zipfile.ZipFile(path, "w") as zf:
            zf.writestr("word/document.xml", xml)


class _FakeTitle:
    def __init__(self, text=""):
        self.text = text


class _FakeShapes:
    def __init__(self, title=None):
        self.title = title if title is not None else _FakeTitle()


class _FakeSlide:
    def __init__(self, title_text=""):
        self.shapes = _FakeShapes(_FakeTitle(title_text))


class _FakeSlides(list):
    explode = False

    def add_slide(self, layout):
        if type(self).explode:
            raise RuntimeError("pptx fake explosion")
        slide = _FakeSlide()
        self.append(slide)
        return slide


class _FakePresentation:
    explode = False

    def __init__(self, path=None):
        self.slides = _FakeSlides()
        type(self.slides).explode = type(self).explode
        self.slide_layouts = [object() for _ in range(11)]
        if path is not None:
            with zipfile.ZipFile(path) as zf:
                names = sorted(n for n in zf.namelist() if n.startswith("ppt/slides/slide"))
                for name in names:
                    xml = zf.read(name).decode("utf-8")
                    texts = re.findall(r"<t>(.*?)</t>", xml)
                    self.slides.append(_FakeSlide("".join(texts)))

    def save(self, path):
        with zipfile.ZipFile(path, "w") as zf:
            for index, slide in enumerate(self.slides, start=1):
                title = slide.shapes.title.text
                zf.writestr(f"ppt/slides/slide{index}.xml", f"<s><t>{title}</t></s>")


class _FakeSheet:
    def __init__(self):
        self.cells = {}

    def cell(self, row=None, column=None, value=None):
        self.cells[(row, column)] = value

    def write(self, row, col, value):
        self.cells[(row + 1, col + 1)] = value

    def __setitem__(self, coord, value):
        self.cells[coord] = value


def _write_xlsx_zip(path, values):
    # values: list of strings in row-major order is not enough to rebuild rows;
    # callers pass the ordered cell-value list flattened by (row, col) via _FakeSheet rows below.
    sheet_xml = "<worksheet>" + "".join(f"<v>{v}</v>" for v in values) + "</worksheet>"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("xl/workbook.xml", "<workbook/>")
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)
        zf.writestr("xl/sharedStrings.xml", "<sst>" + "".join(f"<t>{v}</t>" for v in values) + "</sst>")


def _write_xlsx_zip_from_cells(path, cells):
    rows = {}
    for (row, col), value in cells.items():
        if isinstance(row, int) and isinstance(col, int):
            rows.setdefault(row, []).append((col, value))
    row_xml = ""
    for row_idx in sorted(rows):
        row_xml += f'<row r="{row_idx}">'
        for col_idx, value in sorted(rows[row_idx]):
            letter = ""
            n = col_idx
            while n:
                n, rem = divmod(n - 1, 26)
                letter = chr(65 + rem) + letter
            row_xml += f'<c r="{letter}{row_idx}" t="inlineStr"><is><t>{value}</t></is></c>'
        row_xml += "</row>"
    sheet_xml = f"<worksheet><sheetData>{row_xml}</sheetData></worksheet>"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("xl/workbook.xml", "<workbook/>")
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)
        zf.writestr("xl/sharedStrings.xml", "<sst>" + "".join(f"<t>{v}</t>" for v in cells.values()) + "</sst>")


class _FakeOpenpyxlWorkbook:
    def __init__(self):
        self.active = _FakeSheet()

    def save(self, path):
        _write_xlsx_zip_from_cells(path, self.active.cells)


class _FakeXlsxWriterWorkbook:
    def __init__(self, path):
        self._path = path
        self._sheet = _FakeSheet()

    def add_worksheet(self):
        return self._sheet

    def close(self):
        _write_xlsx_zip_from_cells(self._path, self._sheet.cells)


class _FakeFitzPage:
    def __init__(self, doc):
        self._doc = doc

    def insert_text(self, point, line, fontname=None, fontfile=None):
        self._doc.lines.append(line)
        self._doc.insert_calls.append((line, fontname, fontfile))


class _FakeFitzDoc:
    def __init__(self, lines=None):
        self.lines = list(lines or [])
        self.insert_calls = []
        self.page_count = 1

    def new_page(self):
        return _FakeFitzPage(self)

    def __getitem__(self, index):
        if index < 0 or index >= self.page_count:
            raise IndexError(index)
        doc = self

        class _Page:
            def get_text(self):
                return "\n".join(doc.lines)

        return _Page()

    def save(self, path):
        Path(path).write_bytes(("%PDF-FAKE\n" + "\n".join(self.lines)).encode("utf-8"))

    def close(self):
        pass


def _fake_fitz_module():
    mod = types.ModuleType("fitz")

    def _open(path=None):
        if path is None:
            return _FakeFitzDoc()
        text = Path(path).read_bytes().decode("utf-8", errors="replace")
        lines = [ln for ln in text.splitlines() if ln and ln != "%PDF-FAKE"]
        return _FakeFitzDoc(lines)

    mod.open = _open
    return mod


class _FakeOpenedImage:
    def __init__(self, meta):
        self.format = "PNG"
        self.size = tuple(meta["size"])
        self.text = dict(meta.get("text", {}))
        self.info = dict(self.text)
        self._color = tuple(meta["color"])

    def load(self):
        return None

    def getpixel(self, xy):
        return self._color


class _FakeImage:
    def __init__(self, size, color):
        self.size = size
        self._color = color

    def save(self, path, pnginfo=None):
        meta = {
            "size": list(self.size),
            "color": list(self._color),
            "text": dict(getattr(pnginfo, "text", {}) or {}),
        }
        Path(path).write_bytes(b"\x89PNG\r\n\x1a\n" + json.dumps(meta).encode("utf-8"))


class _FakeImageModule:
    Image = types.SimpleNamespace(
        new=staticmethod(lambda mode, size, color: _FakeImage(size, color)),
        open=staticmethod(
            lambda path: _FakeOpenedImage(
                json.loads(Path(path).read_bytes()[8:].decode("utf-8"))
            )
        ),
    )


class _FakePngInfo:
    def __init__(self):
        self.text = {}

    def add_text(self, key, value):
        self.text[key] = value


def all_fake_modules(pptx_explode=False):
    pptx_mod = types.ModuleType("pptx")
    pptx_mod.Presentation = type("FakePresentation", (_FakePresentation,), {"explode": pptx_explode})
    docx_mod = types.ModuleType("docx")
    docx_mod.Document = _FakeDocxDocument
    openpyxl_mod = types.ModuleType("openpyxl")
    openpyxl_mod.Workbook = _FakeOpenpyxlWorkbook
    xlsxwriter_mod = types.ModuleType("xlsxwriter")
    xlsxwriter_mod.Workbook = _FakeXlsxWriterWorkbook
    pil_mod = types.ModuleType("PIL.Image")
    pil_mod.Image = _FakeImageModule.Image
    pil_mod.new = _FakeImageModule.Image.new
    pil_mod.open = _FakeImageModule.Image.open
    png_mod = types.ModuleType("PIL.PngImagePlugin")
    png_mod.PngInfo = _FakePngInfo
    return {
        "docx": docx_mod,
        "pptx": pptx_mod,
        "openpyxl": openpyxl_mod,
        "xlsxwriter": xlsxwriter_mod,
        "fitz": _fake_fitz_module(),
        "PIL.Image": pil_mod,
        "PIL.PngImagePlugin": png_mod,
    }


FORBIDDEN = {"docx", "pptx", "openpyxl", "xlsxwriter", "fitz", "PIL.Image", "PIL.PngImagePlugin"}


def make_importer(modules=None, missing=()):
    modules = modules or {}
    missing = set(missing)

    def _import(name):
        if name in missing or (name in FORBIDDEN and name not in modules):
            raise ModuleNotFoundError(name)
        if name in modules:
            return modules[name]
        raise ModuleNotFoundError(name)

    return _import


# --- FR-1 generation + normalize --------------------------------------------


def test_generate_all_kinds_roundtrip_with_spec_marker(tmp_path):
    manifest = gen.generate_artifacts(dict(SPEC), tmp_path / "out", import_module=make_importer(all_fake_modules()))
    assert manifest["task_ref"] == SPEC["task_ref"]
    kinds = [entry["kind"] for entry in manifest["artifacts"]]
    assert kinds == ["docx", "xlsx", "pptx", "pdf", "image"]
    docx_text = gen.readback_content("docx", tmp_path / "out" / "report.docx", make_importer(all_fake_modules()))
    assert TITLE in docx_text["paragraphs"]
    assert MARKER in docx_text["paragraphs"]
    pptx_text = gen.readback_content("pptx", tmp_path / "out" / "report.pptx", make_importer(all_fake_modules()))
    assert any(TITLE not in t and SPEC["slides"][0] in t for t in pptx_text["titles"])
    assert any(MARKER in t for t in pptx_text["titles"])
    pdf_text = gen.readback_content("pdf", tmp_path / "out" / "report.pdf", make_importer(all_fake_modules()))
    assert SPEC["lines"][0] in pdf_text["text"]
    assert MARKER in pdf_text["text"]


def test_normalize_spec_defaults_and_rejections(tmp_path):
    normalized = gen.normalize_spec(
        {"title": TITLE, "marker": MARKER, "task_ref": "task-x-1", "rows": [["h"]], "slides": ["s1"]}
    )
    assert normalized["paragraphs"] == []
    assert normalized["lines"] == []
    assert normalized["image_size"] == [640, 360]
    assert normalized["image_color"] == [32, 32, 32]
    bad_specs = [
        {"marker": MARKER, "task_ref": "task-x-1", "rows": [["h"]], "slides": ["s"]},
        {"title": TITLE, "task_ref": "task-x-1", "rows": [["h"]], "slides": ["s"]},
        {"title": TITLE, "marker": MARKER, "rows": [["h"]], "slides": ["s"]},
        {"title": TITLE, "marker": MARKER, "task_ref": "task-x-1", "rows": [["h"]], "slides": ["s"], "paragraphs": None},
        {"title": TITLE, "marker": MARKER, "task_ref": "task-x-1", "rows": "nope", "slides": ["s"]},
        {"title": TITLE, "marker": MARKER, "task_ref": "task-x-1", "rows": [["h"]], "slides": ["s"], "image_size": [0, 10]},
        {"title": TITLE, "marker": MARKER, "task_ref": "Bad Ref!", "rows": [["h"]], "slides": ["s"]},
    ]
    for bad in bad_specs:
        with pytest.raises(gen.SpecError):
            gen.normalize_spec(bad)


# --- FR-3 manifest ------------------------------------------------------------


def test_manifest_seven_fields_and_hashes(tmp_path):
    import hashlib

    manifest = gen.generate_artifacts(dict(SPEC), tmp_path / "out", import_module=make_importer(all_fake_modules()))
    assert manifest["task_ref"] == SPEC["task_ref"]
    for entry in manifest["artifacts"]:
        assert list(entry.keys()) == ["artifact_ref", "kind", "path_ref", "sha256", "size", "marker", "library"]
        data = (tmp_path / "out" / entry["path_ref"]).read_bytes()
        assert entry["sha256"] == hashlib.sha256(data).hexdigest()
        assert entry["size"] == len(data)
        assert entry["marker"] == MARKER


# --- FR-4 missing / partial cleanup ------------------------------------------


def test_missing_library_and_font_block_without_files(tmp_path):
    with pytest.raises(gen.GenerationBlocked):
        gen.generate_artifacts(
            dict(SPEC), tmp_path / "o1", import_module=make_importer(all_fake_modules(), missing={"pptx"})
        )
    assert not (tmp_path / "o1").exists()
    assert not list(tmp_path.glob("*.staging-*"))


def test_partial_failure_cleans_only_staging(tmp_path):
    base = tmp_path / "base"
    base.mkdir()
    keep = base / "keep.txt"
    keep.write_text("keep-me", encoding="utf-8")
    keep_bytes = keep.read_bytes()
    target = base / "office-001"
    with pytest.raises(gen.GenerationFailed):
        gen.generate_artifacts(
            dict(SPEC), target, import_module=make_importer(all_fake_modules(pptx_explode=True))
        )
    assert not target.exists()
    assert not list(base.glob("*.staging-*"))
    assert keep.read_bytes() == keep_bytes


def test_existing_empty_dir_never_overwritten(tmp_path):
    target = tmp_path / "empty-target"
    target.mkdir()
    sentinel = target / "sentinel.txt"
    sentinel.write_text("do-not-touch", encoding="utf-8")
    with pytest.raises(FileExistsError):
        gen.generate_artifacts(dict(SPEC), target, import_module=make_importer(all_fake_modules()))
    assert sentinel.read_text(encoding="utf-8") == "do-not-touch"
    assert not list(tmp_path.glob("*.staging-*"))


# --- FR-2 tool entry ----------------------------------------------------------


class _FakeGate:
    def __init__(self, approved):
        self._approved = approved

    def is_service_mode(self):
        return True


def _tool_setup(tmp_path, monkeypatch, *, approved):
    from agenticx.cli import agent_tools
    from agenticx.studio.session_manager import StudioSession

    workspace = tmp_path / "workspace"
    workspace.mkdir(exist_ok=True)
    monkeypatch.chdir(workspace)
    calls = []

    async def fake_confirm(question, *, confirm_gate=None, context=None, emit_event=None, session=None):
        calls.append({"question": question, "context": context})
        return approved

    monkeypatch.setattr(agent_tools, "_confirm", fake_confirm)
    # route generation through fake libraries while keeping real staging logic
    real_generate = gen.generate_artifacts

    def patched(spec, out_dir, import_module=None):
        return real_generate(spec, out_dir, import_module=make_importer(all_fake_modules()))

    monkeypatch.setattr(agent_tools.office_generation, "generate_artifacts", patched)
    session = StudioSession()
    session.workspace_dir = str(workspace)
    session._session_id = "session-must-not-become-task-ref"
    return agent_tools, session, workspace, calls, _FakeGate(approved)


def _tool_args(**overrides):
    args = dict(SPEC)
    args.update(overrides)
    return args


def test_tool_explicit_dir_confirms_and_generates(tmp_path, monkeypatch):
    agent_tools, session, workspace, calls, gate = _tool_setup(tmp_path, monkeypatch, approved=True)
    result = agent_tools.dispatch_tool(
        "office_generate", _tool_args(output_dir="outbase"), session, confirm_gate=gate
    )
    assert result.startswith("OK:")
    assert len(calls) == 1
    assert calls[0]["context"]["tool"] == "office_generate"
    target = workspace / "outbase" / "office-001"
    assert (target / "manifest.json").is_file()
    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["task_ref"] == SPEC["task_ref"]


def test_tool_explicit_dir_denied_confirm_writes_nothing(tmp_path, monkeypatch):
    agent_tools, session, workspace, calls, gate = _tool_setup(tmp_path, monkeypatch, approved=False)
    result = agent_tools.dispatch_tool(
        "office_generate", _tool_args(output_dir="outbase"), session, confirm_gate=gate
    )
    assert result.startswith("CANCELLED:")
    assert not (workspace / "outbase").exists()


def test_tool_rejects_escape_path(tmp_path, monkeypatch):
    agent_tools, session, workspace, calls, gate = _tool_setup(tmp_path, monkeypatch, approved=True)
    result = agent_tools.dispatch_tool(
        "office_generate", _tool_args(output_dir="../outside"), session, confirm_gate=gate
    )
    assert result.startswith("ERROR:")
    assert not (tmp_path / "outside").exists()


def test_tool_rerun_creates_exclusive_dirs(tmp_path, monkeypatch):
    agent_tools, session, workspace, calls, gate = _tool_setup(tmp_path, monkeypatch, approved=True)
    first = agent_tools.dispatch_tool(
        "office_generate", _tool_args(output_dir="outbase"), session, confirm_gate=gate
    )
    assert first.startswith("OK:")
    first_bytes = (workspace / "outbase" / "office-001" / "report.docx").read_bytes()
    second = agent_tools.dispatch_tool(
        "office_generate", _tool_args(output_dir="outbase"), session, confirm_gate=gate
    )
    assert second.startswith("OK:")
    assert (workspace / "outbase" / "office-002" / "manifest.json").is_file()
    assert (workspace / "outbase" / "office-001" / "report.docx").read_bytes() == first_bytes
    assert len(calls) >= 2


def test_tool_invalid_spec_writes_nothing(tmp_path, monkeypatch):
    agent_tools, session, workspace, calls, gate = _tool_setup(tmp_path, monkeypatch, approved=True)
    args = _tool_args(output_dir="outbase")
    del args["task_ref"]
    result = agent_tools.dispatch_tool("office_generate", args, session, confirm_gate=gate)
    assert result.startswith("ERROR:")
    assert not (workspace / "outbase").exists()


# --- FR-5 evidence gate (script) ----------------------------------------------


def _evidence_dir(root, *, commit=SHA, runtime_ref="task-env-test", status="passed", with_result=True):
    directory = Path(root) / commit
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "environment.json").write_text(
        json.dumps(
            {
                "runtime_ref": runtime_ref,
                "version": "3.12.12",
                "platform": "darwin",
                "capabilities": ["pdf"],
                "sample_ref": "samples",
            }
        ),
        encoding="utf-8",
    )
    if with_result:
        (directory / "result.json").write_text(
            json.dumps(
                {
                    "id": "ED-017",
                    "commit": commit,
                    "plan": "2026-12-15-ed-017-office-runtime",
                    "impl": "x",
                    "verifier": "y",
                    "command": "probe",
                    "stdout_file": "probe-stdout.txt",
                    "status": status,
                    "reason": "",
                }
            ),
            encoding="utf-8",
        )
    return directory


def _script_env(tmp_path, evidence_root, **overrides):
    import sys as _sys

    spec_path = tmp_path / "spec.json"
    spec_path.write_text(json.dumps(SPEC, ensure_ascii=False), encoding="utf-8")
    env = {
        "ED017_PYTHON": _sys.executable,
        "ED017_RUNTIME_REF": "task-env-test",
        "ED017_COMMIT_SHA": SHA,
        "ED017_SOURCE_REF": "agent-runtime@sha256:" + "a" * 64,
        "ED018_SPEC_JSON": str(spec_path),
        "ED018_ED017_EVIDENCE_DIR": str(evidence_root),
    }
    env.update(overrides)
    return env


def test_stale_ed017_evidence_blocks(tmp_path, monkeypatch):
    cases = []
    root1 = tmp_path / "ev-old"
    _evidence_dir(root1, commit="0" * 40)
    cases.append(_script_env(tmp_path, root1))
    root2 = tmp_path / "ev-noresult"
    _evidence_dir(root2, with_result=False)
    cases.append(_script_env(tmp_path, root2))
    root3 = tmp_path / "ev-badruntime"
    _evidence_dir(root3, runtime_ref="other-env")
    cases.append(_script_env(tmp_path, root3))
    for index, env in enumerate(cases):
        out = tmp_path / f"out{index}" / SHA
        code = script.main(
            ["--spec-json", env["ED018_SPEC_JSON"], "--output-dir", str(out)],
            env=env,
            import_module=make_importer(all_fake_modules()),
        )
        assert code == 2
        assert not (out / "manifest.json").exists()


def test_rename_failure_cleans_staging(tmp_path, monkeypatch):
    def _boom(src, dst):
        raise OSError("rename boom")

    monkeypatch.setattr(gen.os, "rename", _boom)
    target = tmp_path / "office-001"
    with pytest.raises(OSError):
        gen.generate_artifacts(dict(SPEC), target, import_module=make_importer(all_fake_modules()))
    assert not target.exists()
    assert not list(tmp_path.glob("*.staging-*"))


def test_race_empty_dir_created_during_generation_is_not_replaced(tmp_path, monkeypatch):
    base = tmp_path / "racebase"
    base.mkdir()
    target = base / "office-001"
    real_generate_pptx = gen._GENERATORS["pptx"]

    def _racing_pptx(spec, out_path, import_module):
        target.mkdir(exist_ok=True)  # competitor claims the target (empty) mid-generation
        return real_generate_pptx(spec, out_path, import_module)

    monkeypatch.setitem(gen._GENERATORS, "pptx", _racing_pptx)
    with pytest.raises(FileExistsError):
        gen.generate_artifacts(dict(SPEC), target, import_module=make_importer(all_fake_modules()))
    assert target.is_dir()
    assert list(target.iterdir()) == []
    assert not list(base.glob("*.staging-*"))


def test_script_evidence_non_object_blocks(tmp_path):
    for variant, (result_text, env_text) in enumerate(
        [("[1,2]", "{}"), ("{}", '"just-a-string"'), ('"x"', "[]")]
    ):
        root = tmp_path / f"ev{variant}"
        evidence = root / SHA
        evidence.mkdir(parents=True)
        (evidence / "result.json").write_text(result_text, encoding="utf-8")
        (evidence / "environment.json").write_text(env_text, encoding="utf-8")
        env = _script_env(tmp_path, root)
        out = tmp_path / f"outnv{variant}" / SHA
        code = script.main(
            ["--spec-json", env["ED018_SPEC_JSON"], "--output-dir", str(out)],
            env=env,
            import_module=make_importer(all_fake_modules()),
        )
        assert code == 2
        assert not (out / "manifest.json").exists()


def test_mkdir_claim_oserror_cleans_staging_and_keeps_unclaimed_target(tmp_path, monkeypatch):
    target = tmp_path / "office-001"
    real_mkdir = gen.os.mkdir

    def _flaky_mkdir(path, *args, **kwargs):
        if str(path) == str(target):
            raise PermissionError("claim denied")
        return real_mkdir(path, *args, **kwargs)

    monkeypatch.setattr(gen.os, "mkdir", _flaky_mkdir)
    with pytest.raises(PermissionError, match="claim denied"):
        gen.generate_artifacts(dict(SPEC), target, import_module=make_importer(all_fake_modules()))
    assert not target.exists()
    assert not list(tmp_path.glob("*.staging-*"))


def test_move_failure_after_first_file_cleans_claim_and_staging(tmp_path, monkeypatch):
    target = tmp_path / "office-001"
    real_rename = gen.os.rename
    calls = [0]

    def _flaky_rename(src, dst):
        calls[0] += 1
        if calls[0] == 2:
            raise OSError("move boom")
        return real_rename(src, dst)

    monkeypatch.setattr(gen.os, "rename", _flaky_rename)
    with pytest.raises(OSError, match="move boom"):
        gen.generate_artifacts(dict(SPEC), target, import_module=make_importer(all_fake_modules()))
    assert calls[0] == 2
    assert not target.exists()
    assert not list(tmp_path.glob("*.staging-*"))


def test_manifest_is_published_last(tmp_path, monkeypatch):
    real_rename = gen.os.rename
    published = []

    def _recording_rename(src, dst):
        published.append(Path(dst).name)
        return real_rename(src, dst)

    monkeypatch.setattr(gen.os, "rename", _recording_rename)
    gen.generate_artifacts(
        dict(SPEC), tmp_path / "office-001", import_module=make_importer(all_fake_modules())
    )
    assert set(published) == {
        "report.docx",
        "report.xlsx",
        "report.pptx",
        "report.pdf",
        "image.png",
        "manifest.json",
    }
    assert published[-1] == "manifest.json"


def test_outputs_redacted(tmp_path):
    manifest = gen.generate_artifacts(dict(SPEC), tmp_path / "out", import_module=make_importer(all_fake_modules()))
    blob = json.dumps(manifest, ensure_ascii=False)
    assert str(Path.home()) not in blob
    assert not (tmp_path / "out" / "manifest.json").read_text(encoding="utf-8").find(str(Path.home())) >= 0
