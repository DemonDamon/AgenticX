"""ED-017 office runtime probe: all cases inject fake modules (no real libraries, no skip)."""

import importlib.util
import json
import os
import re
import sys
import types
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
PROBE_PATH = REPO_ROOT / "scripts" / "ed017_office_runtime_probe.py"
SHA = "cb6470cbeb5b18e0a12b88bb4426c420a6430a28"
DIGEST = "agent-runtime@sha256:" + "a" * 64
PDF_SENTINEL = "ED017-PDF-SENTINEL"
DOCX_SENTINEL = "ED017-DOCX-SENTINEL"
PPTX_SENTINEL = "ED017-PPTX-SENTINEL"
XLSX_SENTINEL = "ED017-XLSX-SENTINEL"
FORBIDDEN_REAL = {"fitz", "pypdf", "PyPDF2", "docx", "pptx", "openpyxl", "xlsxwriter"}


def _load_probe():
    spec = importlib.util.spec_from_file_location("ed017_probe", PROBE_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


probe = _load_probe()


# --- fake modules -----------------------------------------------------------


class _FakeFitzPage:
    def __init__(self, text):
        self._text = text

    def get_text(self):
        return self._text


class _FakeFitzDoc:
    def __init__(self, path):
        self._text = Path(path).read_bytes().decode("latin-1")
        self.page_count = 1
        self.metadata = {}

    def __getitem__(self, index):
        return _FakeFitzPage(self._text)

    def close(self):
        pass


def _fake_fitz_module():
    mod = types.ModuleType("fitz")
    mod.open = lambda path: _FakeFitzDoc(path)
    return mod


class _FakePypdfPage:
    def __init__(self, text):
        self._text = text

    def extract_text(self):
        return self._text


class _FakePypdfReader:
    def __init__(self, path):
        self.pages = [_FakePypdfPage(Path(path).read_bytes().decode("latin-1"))]
        self.metadata = {}
        self.is_encrypted = False


def _fake_pypdf_module():
    mod = types.ModuleType("pypdf")
    mod.PdfReader = _FakePypdfReader
    return mod


class _FakeParagraph:
    def __init__(self, text):
        self.text = text


class _FakeDocxDocument:
    corrupt = False

    def __init__(self, path=None):
        self._paras = []
        self.tables = []
        self.core_properties = types.SimpleNamespace(
            title="", author="", subject="", created=None, modified=None
        )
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
        texts = [] if type(self).corrupt else [p.text for p in self._paras]
        xml = "<doc>" + "".join(f"<p>{t}</p>" for t in texts) + "</doc>"
        with zipfile.ZipFile(path, "w") as zf:
            zf.writestr("word/document.xml", xml)


def _fake_docx_module(corrupt=False):
    doc_cls = type("FakeDocxDocument", (_FakeDocxDocument,), {"corrupt": corrupt})
    mod = types.ModuleType("docx")
    mod.Document = doc_cls
    return mod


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
    def add_slide(self, layout):
        slide = _FakeSlide()
        self.append(slide)
        return slide


class _FakePresentation:
    def __init__(self, path=None):
        self.slides = _FakeSlides()
        self.slide_layouts = [object() for _ in range(6)]
        self.core_properties = types.SimpleNamespace(
            title="", author="", subject="", created=None, modified=None
        )
        if path is not None:
            with zipfile.ZipFile(path) as zf:
                xml = zf.read("ppt/slides/slide1.xml").decode("utf-8")
            for text in re.findall(r"<t>(.*?)</t>", xml):
                self.slides.append(_FakeSlide(text))

    def save(self, path):
        titles = []
        for slide in self.slides:
            title = getattr(getattr(slide, "shapes", None), "title", None)
            if title is not None and getattr(title, "text", ""):
                titles.append(title.text)
        xml = "<slides>" + "".join(f"<t>{t}</t>" for t in titles) + "</slides>"
        with zipfile.ZipFile(path, "w") as zf:
            zf.writestr("ppt/slides/slide1.xml", xml)


def _fake_pptx_module():
    mod = types.ModuleType("pptx")
    mod.Presentation = _FakePresentation
    return mod


class _FakeSheet:
    def __init__(self):
        self.cells = {}

    def __setitem__(self, coord, value):
        self.cells[coord] = value

    def write(self, row, col, value):
        self.cells[f"{row},{col}"] = value


def _write_xlsx_zip(path, values):
    sheet_xml = "<worksheet>" + "".join(f"<v>{v}</v>" for v in values) + "</worksheet>"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)
        zf.writestr(
            "xl/sharedStrings.xml",
            "<sst>" + "".join(f"<t>{v}</t>" for v in values) + "</sst>",
        )


class _FakeOpenpyxlWorkbook:
    def __init__(self):
        self.active = _FakeSheet()

    def save(self, path):
        _write_xlsx_zip(path, list(self.active.cells.values()))


def _fake_openpyxl_module():
    mod = types.ModuleType("openpyxl")
    mod.Workbook = _FakeOpenpyxlWorkbook
    return mod


class _FakeXlsxWriterWorkbook:
    def __init__(self, path):
        self._path = path
        self._sheet = _FakeSheet()

    def add_worksheet(self):
        return self._sheet

    def close(self):
        _write_xlsx_zip(self._path, list(self._sheet.cells.values()))


def _fake_xlsxwriter_module():
    mod = types.ModuleType("xlsxwriter")
    mod.Workbook = _FakeXlsxWriterWorkbook
    return mod


def all_fake_modules(docx_corrupt=False):
    return {
        "fitz": _fake_fitz_module(),
        "pypdf": _fake_pypdf_module(),
        "docx": _fake_docx_module(corrupt=docx_corrupt),
        "pptx": _fake_pptx_module(),
        "openpyxl": _fake_openpyxl_module(),
        "xlsxwriter": _fake_xlsxwriter_module(),
    }


def make_importer(modules=None, missing=(), calls=None):
    modules = modules or {}
    missing = set(missing)

    def _import(name):
        if calls is not None:
            calls.append(name)
        if name in missing or (name in FORBIDDEN_REAL and name not in modules):
            raise ModuleNotFoundError(name)
        if name in modules:
            return modules[name]
        raise ModuleNotFoundError(name)

    return _import


# --- helpers ----------------------------------------------------------------


class FakeClock:
    def __init__(self, values):
        self._values = list(values)
        self._index = 0

    def __call__(self):
        value = self._values[min(self._index, len(self._values) - 1)]
        self._index += 1
        return value


def valid_env(**overrides):
    env = {
        "ED017_PYTHON": sys.executable,
        "ED017_RUNTIME_REF": "task-env-test",
        "ED017_COMMIT_SHA": SHA,
        "ED017_SOURCE_REF": DIGEST,
    }
    env.update(overrides)
    return env


def out_dir(tmp_path, name="out"):
    return tmp_path / name / SHA


def fixed_now(*stamps):
    moments = [datetime.fromisoformat(s) for s in stamps]
    state = {"index": 0}

    def _now():
        moment = moments[min(state["index"], len(moments) - 1)]
        state["index"] += 1
        return moment

    return _now


def read_log(directory):
    return (Path(directory) / "probe-stdout.txt").read_text(encoding="utf-8")


def read_record(directory):
    return json.loads((Path(directory) / "environment.json").read_text(encoding="utf-8"))


def run_main(tmp_path, modules=None, missing=(), env=None, name="out", clock=None, now=None, calls=None, file_checks=None):
    directory = out_dir(tmp_path, name)
    kwargs = {}
    if file_checks is not None:
        kwargs["file_checks"] = file_checks
    code = probe.main(
        ["--output-dir", str(directory)],
        env=valid_env() if env is None else env,
        import_module=make_importer(
            all_fake_modules() if modules is None else modules, missing, calls
        ),
        monotonic=FakeClock([0.0]) if clock is None else clock,
        now=now,
        **kwargs,
    )
    return code, directory


# --- FR-1 identity ----------------------------------------------------------


@pytest.mark.parametrize("missing_var", ["ED017_PYTHON", "ED017_RUNTIME_REF", "ED017_COMMIT_SHA", "ED017_SOURCE_REF"])
def test_missing_any_identity_var_blocks(tmp_path, missing_var):
    env = valid_env()
    del env[missing_var]
    calls = []
    code, directory = run_main(tmp_path, env=env, calls=calls)
    assert code == 2
    assert calls == []
    assert read_record(directory)["capabilities"] == []
    assert "blocked:identity" in read_log(directory)


def test_invalid_python_and_sha_block(tmp_path):
    cases = [
        valid_env(ED017_PYTHON="python3"),
        valid_env(ED017_PYTHON=str(tmp_path / "nonexistent-abs" / "python")),
        valid_env(ED017_COMMIT_SHA=SHA[:39]),
        valid_env(ED017_COMMIT_SHA=SHA.upper()),
        valid_env(ED017_COMMIT_SHA=SHA[:39] + "g"),
    ]
    plain = tmp_path / "plain-file"
    plain.write_text("not executable", encoding="utf-8")
    cases.append(valid_env(ED017_PYTHON=str(plain)))
    for env in cases:
        code, directory = run_main(tmp_path, env=env)
        assert code == 2, env


def test_output_dir_sha_mismatch_blocks(tmp_path):
    directory = tmp_path / "out" / ("0" * 40)
    code = probe.main(
        ["--output-dir", str(directory)],
        env=valid_env(),
        import_module=make_importer(all_fake_modules()),
        monotonic=FakeClock([0.0]),
    )
    assert code == 2
    assert "blocked:identity" in read_log(directory)


# --- FR-2/3/4/5 single capabilities ----------------------------------------


def test_pdf_fake_fitz_roundtrip(tmp_path):
    ok, detail = probe.probe_pdf(make_importer(all_fake_modules()), tmp_path)
    assert (ok, detail) == (True, "fitz")
    assert PDF_SENTINEL.encode() in (tmp_path / "sample.pdf").read_bytes()


def test_pdf_fake_pypdf_fallback(tmp_path):
    ok, detail = probe.probe_pdf(
        make_importer(all_fake_modules(), missing={"fitz"}), tmp_path
    )
    assert (ok, detail) == (True, "pypdf")


def test_pdf_both_missing_reported(tmp_path):
    ok, detail = probe.probe_pdf(
        make_importer(all_fake_modules(), missing={"fitz", "pypdf"}), tmp_path
    )
    assert (ok, detail) == (False, "missing: fitz,pypdf")


def test_docx_fake_roundtrip(tmp_path):
    ok, detail = probe.probe_docx(make_importer(all_fake_modules()), tmp_path)
    assert (ok, detail) == (True, "python-docx")


def test_docx_missing_reported(tmp_path):
    ok, detail = probe.probe_docx(
        make_importer(all_fake_modules(), missing={"docx"}), tmp_path
    )
    assert (ok, detail) == (False, "missing: python-docx")


def test_pptx_fake_roundtrip(tmp_path):
    ok, detail = probe.probe_pptx(make_importer(all_fake_modules()), tmp_path)
    assert (ok, detail) == (True, "python-pptx")


def test_pptx_missing_reported(tmp_path):
    ok, detail = probe.probe_pptx(
        make_importer(all_fake_modules(), missing={"pptx"}), tmp_path
    )
    assert (ok, detail) == (False, "missing: python-pptx")


def test_xlsx_fake_openpyxl_first(tmp_path):
    ok, detail = probe.probe_xlsx(make_importer(all_fake_modules()), tmp_path)
    assert ok is True
    assert "openpyxl" in detail


def test_xlsx_fake_xlsxwriter_fallback(tmp_path):
    ok, detail = probe.probe_xlsx(
        make_importer(all_fake_modules(), missing={"openpyxl"}), tmp_path
    )
    assert ok is True
    assert "xlsxwriter" in detail


def test_xlsx_both_missing_reported(tmp_path):
    ok, detail = probe.probe_xlsx(
        make_importer(all_fake_modules(), missing={"openpyxl", "xlsxwriter"}), tmp_path
    )
    assert (ok, detail) == (False, "missing: openpyxl,xlsxwriter")


# --- FR-6 summary / history --------------------------------------------------


def test_all_fake_capable_writes_c03_record(tmp_path):
    code, directory = run_main(tmp_path)
    assert code == 0
    record = read_record(directory)
    assert list(record.keys()) == ["runtime_ref", "version", "platform", "capabilities", "sample_ref"]
    assert record["runtime_ref"] == "task-env-test"
    assert record["version"]
    assert record["platform"]
    assert record["capabilities"] == ["spreadsheet_xlsx", "document_docx", "presentation_pptx", "pdf"]
    assert record["sample_ref"] == "samples"
    log = read_log(directory)
    for capability in record["capabilities"]:
        assert f"capability={capability} ok=true" in log


def test_one_missing_blocks_with_subset(tmp_path):
    code, directory = run_main(tmp_path, missing={"pptx"})
    assert code == 2
    assert read_record(directory)["capabilities"] == ["spreadsheet_xlsx", "document_docx", "pdf"]
    assert "missing: python-pptx" in read_log(directory)


def test_roundtrip_assertion_failure_is_failed(tmp_path):
    code, directory = run_main(tmp_path, modules=all_fake_modules(docx_corrupt=True))
    assert code == 1
    assert "failed" in read_log(directory)


def test_rerun_preserves_history(tmp_path):
    now = fixed_now("2026-12-15T01:00:00+00:00", "2026-12-15T02:00:00+00:00")
    code1, directory = run_main(tmp_path, missing={"pptx"}, now=now)
    assert code1 == 2
    first_samples = sorted((directory / "samples").rglob("*"))
    first_files = [p for p in first_samples if p.is_file()]
    assert first_files
    first_bytes = {p: p.read_bytes() for p in first_files}
    code2, _ = run_main(tmp_path, now=now)
    assert code2 == 0
    prev_files = list(directory.glob("environment.prev-*.json"))
    assert len(prev_files) == 1
    prev_record = json.loads(prev_files[0].read_text(encoding="utf-8"))
    assert "presentation_pptx" not in prev_record["capabilities"]
    for path, content in first_bytes.items():
        assert path.exists()
        assert path.read_bytes() == content
    assert read_log(directory).count("source_ref=") == 2


# --- FR-7 stage-B trigger gate (external decision) --------------------------


def _log_keys(log_text):
    keys = set()
    for line in log_text.splitlines():
        token = line.split()[0] if line.split() else ""
        if "=" in token:
            keys.add(token.split("=", 1)[0])
        elif token:
            keys.add(token)
    return keys


def test_same_digest_without_build_evidence_probe_stays_neutral(tmp_path):
    code, directory = run_main(tmp_path, missing={"pptx"})
    assert code == 2
    log = read_log(directory)
    assert DIGEST in log
    assert "missing: python-pptx" in log
    assert _log_keys(log) <= {"source_ref", "runtime_ref", "executable", "capability", "blocked", "failed"}
    assert "eligible" not in log
    assert "verified" not in log


def test_same_digest_with_build_evidence_same_probe_result(tmp_path):
    code1, dir1 = run_main(tmp_path, missing={"pptx"}, name="noev")
    evidence = tmp_path / "attestation.json"
    evidence.write_text(
        json.dumps({"digest": DIGEST, "definition": "enterprise/apps/agent-runtime/requirements.txt"}),
        encoding="utf-8",
    )
    code2, dir2 = run_main(tmp_path, missing={"pptx"}, name="withev")
    assert code1 == code2 == 2
    assert read_record(dir1) == read_record(dir2)


def test_identity_block_never_triggers_stage_b(tmp_path):
    for digest in (DIGEST, "other-image@sha256:" + "b" * 64):
        env = valid_env(ED017_SOURCE_REF=digest)
        del env["ED017_PYTHON"]
        code, directory = run_main(tmp_path, env=env, name=f"out-{digest[:5]}")
        assert code == 2
        log = read_log(directory)
        assert "blocked:identity" in log
        assert "detail=missing:" not in log


def test_source_ref_echoed_verbatim_not_upgraded(tmp_path):
    foreign = "foreign-image@sha256:" + "c" * 64
    code, directory = run_main(tmp_path, env=valid_env(ED017_SOURCE_REF=foreign))
    log = read_log(directory)
    assert foreign in log
    assert "verified" not in log
    assert "eligible" not in log


# --- NFR-1/2 ------------------------------------------------------------------


def test_logs_redact_home_dir(tmp_path, monkeypatch):
    fake_home = tmp_path / "sentinel-home"
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: fake_home))
    env = valid_env(ED017_PYTHON=str(fake_home / "bin" / "python"))
    code, directory = run_main(
        tmp_path,
        env=env,
        file_checks=(lambda p: True, lambda p: True),
    )
    assert code == 0
    log = read_log(directory)
    assert "sentinel-home" not in log
    assert "python" in log


def test_timeout_is_failed_not_blocked(tmp_path):
    clock = FakeClock([0.0, 0.0, 61.0])
    code, directory = run_main(tmp_path, clock=clock)
    assert code == 1
    assert "failed:timeout" in read_log(directory)


def test_timeout_after_last_capability_completes_is_failed(tmp_path):
    # Every pre-item check is within budget; only the post-PDF check exceeds 60s.
    clock = FakeClock([0.0, 0.0, 10.0, 20.0, 30.0, 40.0, 50.0, 55.0, 61.0])
    code, directory = run_main(tmp_path, clock=clock)
    assert code == 1
    assert "failed:timeout" in read_log(directory)
    assert "pdf" not in read_record(directory)["capabilities"]
