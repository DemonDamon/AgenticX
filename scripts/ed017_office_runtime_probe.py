#!/usr/bin/env python3
"""ED-017 office runtime probe (WT05 capabilities, enterprise delivery).

Verifies, inside the actual task execution environment, that spreadsheet,
document, presentation and PDF libraries are installed and can round-trip a
minimal synthetic file each. Library choice mirrors the existing readers:
PDF fitz-first then pypdf (agenticx/knowledge/readers/pdf_reader.py
``PDFReader._get_pdf_library``), DOCX via python-docx
(agenticx/knowledge/readers/word_reader.py ``_read_with_python_docx``),
PPTX via python-pptx (agenticx/knowledge/readers/powerpoint_reader.py
``_get_ppt_library``).

Exit codes: 0 = all four capabilities passed; 2 = blocked (identity invalid
or a required library missing); 1 = failed (round-trip assertion or timeout).
The probe only echoes ED017_SOURCE_REF (desensitized image name+digest); it
never infers an environment definition or a qualification from that string.
Stage-B eligibility is decided by a verifier checking build records outside
this probe.
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
import platform
import re
import sys
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

REQUIRED_ORDER = ["spreadsheet_xlsx", "document_docx", "presentation_pptx", "pdf"]
SENTINELS = {
    "spreadsheet_xlsx": "ED017-XLSX-SENTINEL",
    "document_docx": "ED017-DOCX-SENTINEL",
    "presentation_pptx": "ED017-PPTX-SENTINEL",
    "pdf": "ED017-PDF-SENTINEL",
}
TIME_LIMIT_SECONDS = 60
_SHA_RE = re.compile(r"^[0-9a-f]{40}$")
_IDENTITY_VARS = ("ED017_PYTHON", "ED017_RUNTIME_REF", "ED017_COMMIT_SHA", "ED017_SOURCE_REF")


class ProbeFailed(Exception):
    """A library imported but the synthetic round-trip assertion failed (-> 1)."""


def _default_file_checks():
    return (
        lambda p: Path(p).is_file(),
        lambda p: os.access(p, os.X_OK),
    )


def validate_identity(env, output_dir, file_checks=None):
    """Return a list of identity problems (empty when valid)."""
    problems = []
    for var in _IDENTITY_VARS:
        if not env.get(var):
            problems.append(f"missing:{var}")
    python_path = env.get("ED017_PYTHON", "")
    if python_path:
        path = Path(python_path)
        if not path.is_absolute():
            problems.append("python-not-absolute")
        else:
            is_file, is_executable = file_checks or _default_file_checks()
            if not is_file(python_path):
                problems.append("python-not-a-file")
            elif not is_executable(python_path):
                problems.append("python-not-executable")
    sha = env.get("ED017_COMMIT_SHA", "")
    if sha and not _SHA_RE.match(sha):
        problems.append("sha-not-40-lower-hex")
    if sha and Path(output_dir).name != sha:
        problems.append("output-dir-sha-mismatch")
    return problems


def _minimal_pdf_bytes(sentinel: str) -> bytes:
    content = f"BT /F1 24 Tf 72 720 Td ({sentinel}) Tj ET".encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"
        ),
        b"<< /Length %d >>\nstream\n%s\nendstream" % (len(content), content),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for index, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (index, body)
    xref_start = len(out)
    out += b"xref\n0 %d\n" % (len(objects) + 1)
    out += b"0000000000 65535 f \n"
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objects) + 1,
        xref_start,
    )
    return bytes(out)


def probe_pdf(import_module, workdir):
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    sentinel = SENTINELS["pdf"]
    pdf_path = workdir / "sample.pdf"
    pdf_path.write_bytes(_minimal_pdf_bytes(sentinel))
    try:
        fitz = import_module("fitz")
    except ImportError:
        fitz = None
    if fitz is not None:
        try:
            doc = fitz.open(str(pdf_path))
            try:
                text = "".join(doc[i].get_text() for i in range(doc.page_count))
            finally:
                close = getattr(doc, "close", None)
                if callable(close):
                    close()
        except ProbeFailed:
            raise
        except Exception as exc:  # library present but round-trip failed
            raise ProbeFailed(f"pdf/fitz: {exc}") from exc
        if sentinel not in text:
            raise ProbeFailed("pdf/fitz: sentinel missing in extracted text")
        return True, "fitz"
    try:
        pypdf = import_module("pypdf")
    except ImportError:
        return False, "missing: fitz,pypdf"
    try:
        reader = pypdf.PdfReader(str(pdf_path))
        text = "".join((page.extract_text() or "") for page in reader.pages)
    except Exception as exc:
        raise ProbeFailed(f"pdf/pypdf: {exc}") from exc
    if sentinel not in text:
        raise ProbeFailed("pdf/pypdf: sentinel missing in extracted text")
    return True, "pypdf"


def probe_docx(import_module, workdir):
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    sentinel = SENTINELS["document_docx"]
    try:
        docx = import_module("docx")
    except ImportError:
        return False, "missing: python-docx"
    try:
        document = docx.Document()
        document.add_paragraph(sentinel)
        path = workdir / "sample.docx"
        document.save(str(path))
        reopened = docx.Document(str(path))
        texts = [para.text for para in reopened.paragraphs]
    except Exception as exc:
        raise ProbeFailed(f"docx: {exc}") from exc
    if not any(sentinel in text for text in texts):
        raise ProbeFailed("docx: sentinel missing in reopened paragraphs")
    return True, "python-docx"


def probe_pptx(import_module, workdir):
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    sentinel = SENTINELS["presentation_pptx"]
    try:
        pptx = import_module("pptx")
    except ImportError:
        return False, "missing: python-pptx"
    try:
        presentation = pptx.Presentation()
        slide = presentation.slides.add_slide(presentation.slide_layouts[5])
        slide.shapes.title.text = sentinel
        path = workdir / "sample.pptx"
        presentation.save(str(path))
        reopened = pptx.Presentation(str(path))
        slides = list(reopened.slides)
        titles = []
        for item in slides:
            title = getattr(getattr(item, "shapes", None), "title", None)
            if title is not None:
                titles.append(getattr(title, "text", "") or "")
    except Exception as exc:
        raise ProbeFailed(f"pptx: {exc}") from exc
    if len(slides) != 1:
        raise ProbeFailed(f"pptx: expected 1 slide, got {len(slides)}")
    if not any(sentinel in title for title in titles):
        raise ProbeFailed("pptx: sentinel missing in reopened title")
    return True, "python-pptx"


def probe_xlsx(import_module, workdir):
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    sentinel = SENTINELS["spreadsheet_xlsx"]
    path = workdir / "sample.xlsx"
    try:
        openpyxl = import_module("openpyxl")
    except ImportError:
        openpyxl = None
    if openpyxl is not None:
        library = "openpyxl"
        try:
            workbook = openpyxl.Workbook()
            workbook.active["A1"] = sentinel
            workbook.save(str(path))
        except Exception as exc:
            raise ProbeFailed(f"xlsx/openpyxl: {exc}") from exc
    else:
        try:
            xlsxwriter = import_module("xlsxwriter")
        except ImportError:
            return False, "missing: openpyxl,xlsxwriter"
        library = "xlsxwriter"
        try:
            workbook = xlsxwriter.Workbook(str(path))
            worksheet = workbook.add_worksheet()
            worksheet.write(0, 0, sentinel)
            workbook.close()
        except Exception as exc:
            raise ProbeFailed(f"xlsx/xlsxwriter: {exc}") from exc
    try:
        with zipfile.ZipFile(path) as archive:
            wanted = [
                name
                for name in archive.namelist()
                if name == "xl/worksheets/sheet1.xml" or name == "xl/sharedStrings.xml"
            ]
            blob = b"".join(archive.read(name) for name in wanted)
    except Exception as exc:
        raise ProbeFailed(f"xlsx/readback: {exc}") from exc
    if sentinel.encode("utf-8") not in blob:
        raise ProbeFailed("xlsx: sentinel missing in sheet/sharedStrings bytes")
    return True, library


_PROBES = {
    "spreadsheet_xlsx": probe_xlsx,
    "document_docx": probe_docx,
    "presentation_pptx": probe_pptx,
    "pdf": probe_pdf,
}


def _stamp(moment):
    return moment.strftime("%Y%m%dT%H%M%S%f")


def _unique_path(base: Path) -> Path:
    if not base.exists():
        return base
    counter = 1
    while True:
        candidate = base.with_name(f"{base.name}.{counter}")
        if not candidate.exists():
            return candidate
        counter += 1


def write_record(workdir, record, new_log_lines, now=None):
    """Persist environment.json without overwriting history; append to the log."""
    now = now or (lambda: datetime.now(timezone.utc))
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    existing = workdir / "environment.json"
    if existing.exists():
        previous = _unique_path(workdir / f"environment.prev-{_stamp(now())}.json")
        existing.rename(previous)
    existing.write_text(
        json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    log_path = workdir / "probe-stdout.txt"
    with log_path.open("a", encoding="utf-8") as handle:
        for line in new_log_lines:
            handle.write(line + "\n")


def _run_stamp_dir(workdir: Path, now) -> Path:
    samples = workdir / "samples"
    samples.mkdir(parents=True, exist_ok=True)
    return _unique_path(samples / f"run-{_stamp(now())}")


def _redact(text, home=None):
    home = str(home if home is not None else Path.home())
    if home and home != "/":
        text = text.replace(home, "~")
    return text


def main(argv=None, env=None, import_module=None, monotonic=None, now=None, file_checks=None) -> int:
    env = dict(os.environ if env is None else env)
    import_module = import_module or importlib.import_module
    monotonic = monotonic or time.monotonic
    now = now or (lambda: datetime.now(timezone.utc))

    parser = argparse.ArgumentParser(description="ED-017 office runtime probe")
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args(argv)
    output_dir = Path(args.output_dir)

    python_path = env.get("ED017_PYTHON", "")
    executable_name = Path(python_path).name if python_path else ""
    header = [
        f"source_ref={env.get('ED017_SOURCE_REF', '')}",
        f"runtime_ref={env.get('ED017_RUNTIME_REF', '')}",
        f"executable={executable_name}",
    ]

    def make_record(capabilities):
        return {
            "runtime_ref": env.get("ED017_RUNTIME_REF", ""),
            "version": platform.python_version(),
            "platform": sys.platform,
            "capabilities": capabilities,
            "sample_ref": "samples",
        }

    problems = validate_identity(env, output_dir, file_checks=file_checks)
    if problems:
        lines = header + [f"blocked:identity reasons={','.join(problems)}"]
        lines = [_redact(line) for line in lines]
        _run_stamp_dir(output_dir, now)
        write_record(output_dir, make_record([]), lines, now=now)
        print("\n".join(lines))
        return 2

    start = monotonic()
    lines = list(header)
    passed = []
    failed = False
    run_dir = _run_stamp_dir(output_dir, now)
    for capability in REQUIRED_ORDER:
        if monotonic() - start > TIME_LIMIT_SECONDS:
            lines.append("failed:timeout")
            failed = True
            break
        try:
            ok, detail = _PROBES[capability](import_module, run_dir)
        except ProbeFailed as exc:
            failed = True
            lines.append(f"capability={capability} ok=false detail=failed:{exc}")
            continue
        except Exception as exc:  # unexpected library error counts as failed, not blocked
            failed = True
            lines.append(f"capability={capability} ok=false detail=failed:{exc}")
            continue
        if monotonic() - start > TIME_LIMIT_SECONDS:
            lines.append(f"capability={capability} ok=false detail=failed:timeout")
            lines.append("failed:timeout")
            failed = True
            break
        if ok:
            passed.append(capability)
        lines.append(f"capability={capability} ok={str(ok).lower()} detail={detail}")

    lines = [_redact(line) for line in lines]
    write_record(output_dir, make_record(passed), lines, now=now)
    print("\n".join(lines))
    if failed:
        return 1
    return 0 if len(passed) == len(REQUIRED_ORDER) else 2


if __name__ == "__main__":
    raise SystemExit(main())
