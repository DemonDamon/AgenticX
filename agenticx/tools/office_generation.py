"""ED-018 structured multi-format office artifact generation.

Deterministic generation of docx/xlsx/pptx/pdf/png artifacts from a caller
supplied spec, plus a hashed manifest for downstream verification (ED-019).
Optional libraries are imported lazily inside each generator through an
injectable importer; this module's top level imports only the standard
library. Library choice mirrors the existing readers: fitz-first PDF
(agenticx/knowledge/readers/pdf_reader.py ``PDFReader._get_pdf_library``),
python-docx (word_reader.py ``_read_with_python_docx``), python-pptx
(powerpoint_reader.py ``_read_with_python_pptx``).
"""

from __future__ import annotations

import hashlib
import importlib
import json
import os
import re
import shutil
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

__all__ = [
    "GenerationBlocked",
    "GenerationFailed",
    "LibraryMissing",
    "SpecError",
    "generate_artifacts",
    "generate_docx",
    "generate_image",
    "generate_pdf",
    "generate_pptx",
    "generate_xlsx",
    "normalize_spec",
    "readback_content",
]

_TASK_REF_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{2,63}$")

FIXED_FILENAMES = {
    "docx": "report.docx",
    "xlsx": "report.xlsx",
    "pptx": "report.pptx",
    "pdf": "report.pdf",
    "image": "image.png",
}
_KIND_ORDER = ["docx", "xlsx", "pptx", "pdf", "image"]
_LIBRARY_NAMES = {
    "docx": "python-docx",
    "xlsx": "openpyxl",
    "pptx": "python-pptx",
    "pdf": "PyMuPDF",
    "image": "Pillow",
}


class SpecError(ValueError):
    """Spec field missing, null, or wrong type (-> tool-layer ERROR, zero writes)."""


class GenerationBlocked(Exception):
    """A required library (or the CJK font for PDF) is missing in this environment."""


class GenerationFailed(Exception):
    """A library imported but generation or read-back assertion failed."""


class LibraryMissing(Exception):
    """A single generator's prerequisite is unavailable (e.g. CJK fontfile)."""


def _field(raw, name, default=None, required=False):
    if name not in raw:
        if required:
            raise SpecError(f"missing field: {name}")
        return list(default) if isinstance(default, list) else default
    value = raw[name]
    if value is None:
        raise SpecError(f"field must not be null: {name}")
    return value


def _str_value(value, name, allow_empty=False):
    if not isinstance(value, str) or isinstance(value, bool):
        raise SpecError(f"field must be a string: {name}")
    if not allow_empty and not value.strip():
        raise SpecError(f"field must be non-empty: {name}")
    return value


def _str_list(value, name, nonempty=False):
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise SpecError(f"field must be a list of strings: {name}")
    if nonempty and not value:
        raise SpecError(f"field must be non-empty: {name}")
    return list(value)


def _int_list(value, name, length, low, high, default):
    if value is None:
        return list(default)
    if (
        not isinstance(value, (list, tuple))
        or len(value) != length
        or any(isinstance(v, bool) or not isinstance(v, int) for v in value)
        or any(v < low or v > high for v in value)
    ):
        raise SpecError(f"field must be {length} integers in [{low},{high}]: {name}")
    return [int(v) for v in value]


def normalize_spec(raw):
    """Validate a raw spec dict, applying defaults only for omitted keys."""
    if not isinstance(raw, dict):
        raise SpecError("spec must be an object")
    task_ref = _str_value(_field(raw, "task_ref", required=True), "task_ref")
    if not _TASK_REF_RE.match(task_ref):
        raise SpecError("field task_ref has invalid format")
    title = _str_value(_field(raw, "title", required=True), "title")
    marker = _str_value(_field(raw, "marker", required=True), "marker")
    paragraphs = _str_list(_field(raw, "paragraphs", default=[]), "paragraphs")
    lines = _str_list(_field(raw, "lines", default=[]), "lines")
    rows_raw = _field(raw, "rows", required=True)
    if not isinstance(rows_raw, list) or not rows_raw:
        raise SpecError("field must be a non-empty list of rows: rows")
    rows = []
    for row in rows_raw:
        if not isinstance(row, list) or not row or any(not isinstance(v, str) for v in row):
            raise SpecError("field rows must be non-empty lists of strings: rows")
        rows.append(list(row))
    slides = _str_list(_field(raw, "slides", required=True), "slides", nonempty=True)
    image_size = _int_list(
        raw.get("image_size", [640, 360]) if "image_size" in raw else [640, 360],
        "image_size",
        2,
        1,
        4096,
        [640, 360],
    )
    image_color = _int_list(
        raw.get("image_color", [32, 32, 32]) if "image_color" in raw else [32, 32, 32],
        "image_color",
        3,
        0,
        255,
        [32, 32, 32],
    )
    return {
        "task_ref": task_ref,
        "title": title,
        "marker": marker,
        "paragraphs": paragraphs,
        "lines": lines,
        "rows": rows,
        "slides": slides,
        "image_size": image_size,
        "image_color": image_color,
    }


def generate_docx(spec, out_path, import_module) -> str:
    docx = import_module("docx")  # missing -> ImportError handled by caller
    document = docx.Document()
    document.add_paragraph(spec["title"])
    for line in [*spec["paragraphs"], spec["marker"]]:
        document.add_paragraph(line)
    document.save(str(out_path))
    return "python-docx"


def generate_xlsx(spec, out_path, import_module) -> str:
    marker_row = len(spec["rows"]) + 1
    try:
        openpyxl = import_module("openpyxl")
    except ImportError:
        openpyxl = None
    if openpyxl is not None:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        for r, row in enumerate(spec["rows"], start=1):
            for c, value in enumerate(row, start=1):
                sheet.cell(row=r, column=c, value=value)
        sheet.cell(row=marker_row, column=1, value=spec["marker"])
        workbook.save(str(out_path))
        return "openpyxl"
    xlsxwriter = import_module("xlsxwriter")  # ImportError propagates as missing
    workbook = xlsxwriter.Workbook(str(out_path))
    sheet = workbook.add_worksheet()
    for r, row in enumerate(spec["rows"]):
        for c, value in enumerate(row):
            sheet.write(r, c, value)
    sheet.write(len(spec["rows"]), 0, spec["marker"])
    workbook.close()
    return "xlsxwriter"


def generate_pptx(spec, out_path, import_module) -> str:
    pptx = import_module("pptx")
    presentation = pptx.Presentation()
    for index, slide_title in enumerate(spec["slides"]):
        slide = presentation.slides.add_slide(presentation.slide_layouts[5])
        if index == 0:
            slide.shapes.title.text = f"{slide_title} {spec['marker']}"
        else:
            slide.shapes.title.text = slide_title
    presentation.save(str(out_path))
    return "python-pptx"


_CJK_FONT_CANDIDATES = (
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/STHeiti Light.ttc",
)


def _find_cjk_fontfile():
    for candidate in _CJK_FONT_CANDIDATES:
        pool = Path(candidate)
        if pool.is_file():
            return candidate
    return None


def generate_pdf(spec, out_path, import_module) -> str:
    fitz = import_module("fitz")
    fontfile = _find_cjk_fontfile()
    if fontfile is None:
        raise LibraryMissing("CJK font")
    document = fitz.open()
    try:
        page = document.new_page()
        lines = [spec["title"], *spec["lines"], spec["marker"]]
        for index, line in enumerate(lines):
            page.insert_text((72, 72 + 24 * index), line, fontname="cjkbody", fontfile=fontfile)
        document.save(str(out_path))
    finally:
        close = getattr(document, "close", None)
        if callable(close):
            close()
    return "PyMuPDF"


def generate_image(spec, out_path, import_module) -> str:
    pil_image = import_module("PIL.Image")
    image = pil_image.new("RGB", tuple(spec["image_size"]), tuple(spec["image_color"]))
    try:
        png_plugin = import_module("PIL.PngImagePlugin")
    except ImportError:
        png_plugin = None
    if png_plugin is not None:
        info = png_plugin.PngInfo()
        info.add_text("marker", spec["marker"])
        image.save(str(out_path), pnginfo=info)
    else:
        image.save(str(out_path))
    return "Pillow"


def _zip_members(path, member_pred):
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if member_pred(name)]
        return {name: archive.read(name) for name in names}


def _localname(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _xlsx_matrix(path):
    """Parse sheet1 into an exact cell matrix (shared strings / inline str / literals)."""
    members = _zip_members(
        path,
        lambda n: n == "xl/sharedStrings.xml" or bool(re.match(r"xl/worksheets/sheet\d+\.xml", n)),
    )
    shared = []
    if "xl/sharedStrings.xml" in members:
        root = ET.fromstring(members["xl/sharedStrings.xml"])
        for si in root:
            if _localname(si.tag) == "si":
                shared.append("".join(si.itertext()))
    sheet_names = sorted(
        (n for n in members if n.startswith("xl/worksheets/sheet")),
        key=lambda n: int(re.search(r"sheet(\d+)", n).group(1)),
    )
    if not sheet_names:
        return []
    root = ET.fromstring(members[sheet_names[0]])
    cells = {}
    max_row = 0
    max_col = 0
    sequential_row = 0
    for row_el in root.iter():
        if _localname(row_el.tag) != "row":
            continue
        sequential_row += 1
        row_idx = int(row_el.get("r")) if row_el.get("r") else sequential_row
        sequential_col = 0
        for cell in row_el:
            if _localname(cell.tag) != "c":
                continue
            sequential_col += 1
            ref = cell.get("r", "")
            ref_match = re.match(r"^([A-Z]+)(\d+)$", ref)
            if ref_match:
                col_idx = 0
                for char in ref_match.group(1):
                    col_idx = col_idx * 26 + (ord(char) - ord("A") + 1)
                cell_row = int(ref_match.group(2))
                sequential_col = col_idx
            else:
                col_idx = sequential_col
                cell_row = row_idx
            cell_type = cell.get("t", "")
            value = ""
            if cell_type == "inlineStr":
                value = "".join(cell.itertext())
            else:
                v_text = ""
                for child in cell:
                    if _localname(child.tag) == "v":
                        v_text = child.text or ""
                        break
                if cell_type == "s":
                    value = shared[int(v_text)] if v_text != "" else ""
                else:
                    value = v_text
            cells[(cell_row, col_idx)] = value
            max_row = max(max_row, cell_row)
            max_col = max(max_col, col_idx)
    matrix = [
        [cells.get((r, c), "") for c in range(1, max_col + 1)]
        for r in range(1, max_row + 1)
    ]
    return matrix


def readback_content(kind, path, import_module) -> dict:
    path = Path(path)
    if kind == "docx":
        members = _zip_members(path, lambda n: n == "word/document.xml")
        xml_bytes = next(iter(members.values()), b"")
        paragraphs = []
        if xml_bytes:
            root = ET.fromstring(xml_bytes)
            for node in root.iter():
                if _localname(node.tag) == "p":
                    paragraphs.append("".join(node.itertext()))
        return {"paragraphs": paragraphs}
    if kind == "xlsx":
        matrix = _xlsx_matrix(path)
        flat = [value for row in matrix for value in row]
        return {"matrix": matrix, "values": flat, "text": "\n".join(flat)}
    if kind == "pptx":
        members = _zip_members(path, lambda n: n.startswith("ppt/slides/slide"))

        def _slide_key(name):
            match = re.search(r"slide(\d+)", name)
            return (int(match.group(1)) if match else 0, name)

        titles = []
        for name in sorted(members, key=_slide_key):
            root = ET.fromstring(members[name])
            parts = [
                node.text or ""
                for node in root.iter()
                if _localname(node.tag) == "t"
            ]
            titles.append("".join(parts))
        return {"titles": titles}
    if kind == "pdf":
        fitz = import_module("fitz")
        document = fitz.open(str(path))
        try:
            text = "".join(page.get_text() for page in document)
        finally:
            close = getattr(document, "close", None)
            if callable(close):
                close()
        return {"text": text}
    if kind == "image":
        pil_image = import_module("PIL.Image")
        image = pil_image.open(str(path))
        image.load()
        text_chunks = getattr(image, "text", None) or {}
        marker_value = text_chunks.get("marker", "") if isinstance(text_chunks, dict) else ""
        if not marker_value:
            marker_value = (getattr(image, "info", {}) or {}).get("marker", "")
        return {
            "format": getattr(image, "format", None),
            "size": list(image.size),
            "text": dict(text_chunks) if isinstance(text_chunks, dict) else {},
            "marker": marker_value,
        }
    raise ValueError(f"unknown kind: {kind}")


def _assert_readback(kind, spec, content):
    marker = spec["marker"]
    if kind == "docx":
        expected = [spec["title"], *spec["paragraphs"], marker]
        if content.get("paragraphs") != expected:
            raise GenerationFailed(f"docx readback mismatch: {content.get('paragraphs')!r} != {expected!r}")
    elif kind == "xlsx":
        width = max(1, max(len(row) for row in spec["rows"]))
        expected = [list(row) + [""] * (width - len(row)) for row in spec["rows"]]
        expected.append([marker] + [""] * (width - 1))
        if content.get("matrix") != expected:
            raise GenerationFailed(
                f"xlsx readback matrix mismatch: {content.get('matrix')!r} != {expected!r}"
            )
    elif kind == "pptx":
        titles = content.get("titles", [])
        if len(titles) != len(spec["slides"]):
            raise GenerationFailed(f"pptx readback slide count mismatch: {titles!r}")
        if spec["slides"][0] not in titles[0] or marker not in titles[0]:
            raise GenerationFailed(f"pptx readback first title mismatch: {titles[0]!r}")
        if titles[1:] != spec["slides"][1:]:
            raise GenerationFailed(f"pptx readback titles mismatch: {titles!r}")
    elif kind == "pdf":
        text = content.get("text", "")
        for line in [spec["title"], *spec["lines"], marker]:
            if line not in text:
                raise GenerationFailed(f"pdf readback missing line: {line!r}")
    elif kind == "image":
        if content.get("format") != "PNG":
            raise GenerationFailed(f"image readback format mismatch: {content.get('format')!r}")
        if content.get("size") != list(spec["image_size"]):
            raise GenerationFailed(f"image readback size mismatch: {content.get('size')!r}")
        if content.get("marker") != marker:
            raise GenerationFailed("image readback marker mismatch")


_GENERATORS = {
    "docx": generate_docx,
    "xlsx": generate_xlsx,
    "pptx": generate_pptx,
    "pdf": generate_pdf,
    "image": generate_image,
}


def generate_artifacts(spec, out_dir, import_module=None) -> dict:
    """Generate all five artifacts into a brand-new exclusive directory.

    ``out_dir`` must not exist. Files are written and read back in a staging
    sibling directory first. Publishing then exclusively creates ``out_dir``
    (``os.mkdir`` claim, never overwriting an existing path including an
    empty directory) and moves the staged files in one by one, with
    ``manifest.json`` published last so consumers never observe a manifest
    pointing at a half-moved artifact set. This is per-file publishing, not
    a whole-directory atomic rename. On any failure only this run's staging
    tree (and, if already claimed, the claimed target) is removed; an
    unclaimed target is left untouched and the original exception propagates.
    """
    normalized = normalize_spec(spec)
    import_module = import_module or importlib.import_module
    out_dir = Path(out_dir)
    if out_dir.exists():
        raise FileExistsError(f"output directory already exists: {out_dir}")
    parent = out_dir.parent
    parent.mkdir(parents=True, exist_ok=True)
    if out_dir.exists():
        raise FileExistsError(f"output directory already exists: {out_dir}")
    staging = Path(tempfile.mkdtemp(prefix=f".{out_dir.name}.staging-", dir=str(parent)))
    try:
        missing = []
        entries = []
        libraries = {}
        for kind in _KIND_ORDER:
            filename = FIXED_FILENAMES[kind]
            target = staging / filename
            try:
                libraries[kind] = _GENERATORS[kind](normalized, target, import_module)
            except LibraryMissing as exc:
                missing.append(f"{kind}: missing: {exc}")
                continue
            except ImportError:
                detail = _LIBRARY_NAMES[kind]
                if kind == "xlsx":
                    detail = "openpyxl,xlsxwriter"
                missing.append(f"{kind}: missing: {detail}")
                continue
            except Exception as exc:
                raise GenerationFailed(f"{kind}: {exc}") from exc
            try:
                content = readback_content(kind, target, import_module)
                _assert_readback(kind, normalized, content)
            except GenerationFailed:
                raise
            except Exception as exc:
                raise GenerationFailed(f"{kind} readback: {exc}") from exc
            data = target.read_bytes()
            entries.append(
                {
                    "artifact_ref": f"art-{kind}-1",
                    "kind": kind,
                    "path_ref": filename,
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "size": len(data),
                    "marker": normalized["marker"],
                    "library": libraries[kind],
                }
            )
        if missing:
            raise GenerationBlocked("; ".join(missing))
        manifest = {"task_ref": normalized["task_ref"], "artifacts": entries}
        (staging / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    # Publish: exclusively claim the target with mkdir (fails for any existing
    # path, including an empty directory), then move the staged files in one
    # by one, manifest.json last. A bare os.rename(staging, out_dir) is not
    # used: it could replace an empty competitor directory created after the
    # exists-check above.
    try:
        os.mkdir(out_dir)
    except BaseException:
        # Claim failed (FileExistsError or any other OSError): this run did
        # not claim the target, so only clean staging and propagate as-is.
        shutil.rmtree(staging, ignore_errors=True)
        raise
    moved = []
    try:
        for item in sorted(staging.iterdir(), key=lambda p: (p.name == "manifest.json", p.name)):
            destination = out_dir / item.name
            os.rename(item, destination)
            moved.append(destination)
        staging.rmdir()
    except BaseException:
        for destination in moved:
            destination.unlink(missing_ok=True)
        shutil.rmtree(staging, ignore_errors=True)
        try:
            out_dir.rmdir()
        except OSError:
            pass
        raise
    return manifest
