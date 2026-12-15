"""ED-019 offline verification of ED-018 artifacts.

Layered checks per artifact kind:
1. path layer   -- ``path_ref`` must be exactly the fixed relative filename
   for its kind inside the source directory (opened only after this passes);
2. classify     -- ``classify_taskspace_file`` preview_kind (suffix-based,
   reused read-only from the Studio session manager);
3. content sniff -- magic/zip entries, rejecting renamed fakes;
4. offline copy -- simulate the byte copy into this run's exclusive new
   directory and re-read structured content from the copy, compared against
   the acceptance expectation (offline regression only, never presented as
   an actual application download; ``app_download`` stays ``blocked``);
5. offline parse -- library parsing of the copy (the desktop render-library
   reproduction lives in the vitest suite; ``app_render`` stays ``blocked``).

The source directory is treated as read-only throughout.
"""

import hashlib
import importlib
import io
import json
import re
import shutil
import tempfile
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

from agenticx.studio.session_manager import classify_taskspace_file

KIND_ORDER = ("docx", "xlsx", "pptx", "pdf", "image")
FIXED_PATHS = {
    "docx": "report.docx",
    "xlsx": "report.xlsx",
    "pptx": "report.pptx",
    "pdf": "report.pdf",
    "image": "image.png",
}
EXPECTED_PREVIEW_KIND = {
    "docx": "office",
    "xlsx": "office",
    "pptx": "office",
    "pdf": "pdf",
    "image": "image",
}
MANIFEST_FIELDS = {"artifact_ref", "kind", "path_ref", "sha256", "size", "marker", "library"}
_ZIP_REQUIRED_ENTRY = {
    "docx": "word/document.xml",
    "xlsx": "xl/workbook.xml",
    "pptx": "ppt/presentation.xml",
}
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_REQUIRED_EXPECTATION_KEYS = {
    "docx": ("paragraphs",),
    "xlsx": ("matrix",),
    "pptx": ("titles",),
    "pdf": ("lines",),
    "image": ("image_size", "image_color"),
}


class LibraryBlocked(Exception):
    """A read-back library is unavailable in this environment."""


def sniff_format(kind, data: bytes) -> bool:
    if kind == "pdf":
        return data[:5] == b"%PDF-"
    if kind == "image":
        return data[:8] == b"\x89PNG\r\n\x1a\n"
    if kind not in _ZIP_REQUIRED_ENTRY:
        return False
    if not data.startswith(b"PK\x03\x04"):
        return False
    try:
        names = zipfile.ZipFile(io.BytesIO(data)).namelist()
    except Exception:
        return False
    return _ZIP_REQUIRED_ENTRY[kind] in names


def _localname(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _zip_members(path, member_pred):
    with zipfile.ZipFile(path) as archive:
        names = [name for name in archive.namelist() if member_pred(name)]
        return {name: archive.read(name) for name in names}


def _docx_paragraphs(path):
    members = _zip_members(path, lambda n: n == "word/document.xml")
    xml_bytes = next(iter(members.values()), b"")
    paragraphs = []
    if xml_bytes:
        root = ET.fromstring(xml_bytes)
        for node in root.iter():
            if _localname(node.tag) == "p":
                paragraphs.append("".join(node.itertext()))
    return paragraphs


def _xlsx_matrix(path):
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
            ref_match = re.match(r"^([A-Z]+)(\d+)$", cell.get("r", ""))
            if ref_match:
                col_idx = 0
                for char in ref_match.group(1):
                    col_idx = col_idx * 26 + (ord(char) - ord("A") + 1)
                cell_row = int(ref_match.group(2))
                sequential_col = col_idx
            else:
                col_idx = sequential_col
                cell_row = row_idx
            if cell.get("t", "") == "inlineStr":
                value = "".join(cell.itertext())
            else:
                v_text = ""
                for child in cell:
                    if _localname(child.tag) == "v":
                        v_text = child.text or ""
                        break
                if cell.get("t", "") == "s":
                    value = shared[int(v_text)] if v_text != "" else ""
                else:
                    value = v_text
            cells[(cell_row, col_idx)] = value
            max_row = max(max_row, cell_row)
            max_col = max(max_col, col_idx)
    return [
        [cells.get((r, c), "") for c in range(1, max_col + 1)]
        for r in range(1, max_row + 1)
    ]


def _pptx_titles(path):
    members = _zip_members(path, lambda n: n.startswith("ppt/slides/slide"))

    def _slide_key(name):
        match = re.search(r"slide(\d+)", name)
        return (int(match.group(1)) if match else 0, name)

    titles = []
    for name in sorted(members, key=_slide_key):
        root = ET.fromstring(members[name])
        parts = [node.text or "" for node in root.iter() if _localname(node.tag) == "t"]
        titles.append("".join(parts))
    return titles


def _readback(kind, path, import_module):
    path = Path(path)
    if kind == "docx":
        return {"paragraphs": _docx_paragraphs(path)}
    if kind == "xlsx":
        return {"matrix": _xlsx_matrix(path)}
    if kind == "pptx":
        return {"titles": _pptx_titles(path)}
    if kind == "pdf":
        try:
            fitz = import_module("fitz")
        except ImportError as exc:
            raise LibraryBlocked("fitz") from exc
        document = fitz.open(str(path))
        try:
            text = "".join(page.get_text() for page in document)
        finally:
            close = getattr(document, "close", None)
            if callable(close):
                close()
        return {"text": text}
    if kind == "image":
        try:
            pil_image = import_module("PIL.Image")
        except ImportError as exc:
            raise LibraryBlocked("PIL.Image") from exc
        image = pil_image.open(str(path))
        image.load()
        width, height = image.size
        getpixel = getattr(image, "getpixel", None)
        center = list(getpixel((width // 2, height // 2))) if callable(getpixel) else None
        text_chunks = getattr(image, "text", None) or {}
        marker_value = text_chunks.get("marker", "") if isinstance(text_chunks, dict) else ""
        if not marker_value:
            marker_value = (getattr(image, "info", {}) or {}).get("marker", "")
        return {
            "format": getattr(image, "format", None),
            "size": [width, height],
            "center_pixel": center,
            "marker": marker_value,
        }
    raise ValueError(f"unknown kind: {kind}")


def _matches_expected(kind, content, expected, marker):
    if kind == "docx":
        paragraphs = content.get("paragraphs", [])
        if "paragraphs" in expected:
            return paragraphs == list(expected["paragraphs"])
        return bool(paragraphs) and paragraphs[-1] == marker
    if kind == "xlsx":
        matrix = content.get("matrix", [])
        if "matrix" in expected:
            return matrix == [list(row) for row in expected["matrix"]]
        return bool(matrix) and bool(matrix[-1]) and matrix[-1][0] == marker
    if kind == "pptx":
        titles = content.get("titles", [])
        if "titles" in expected:
            return titles == list(expected["titles"])
        return bool(titles) and marker in titles[0]
    if kind == "pdf":
        text = content.get("text", "")
        lines = expected.get("lines") or [marker]
        return all(line in text for line in lines)
    if kind == "image":
        if content.get("format") != "PNG" or content.get("marker") != marker:
            return False
        if "image_size" in expected and content.get("size") != list(expected["image_size"]):
            return False
        if "image_color" in expected and content.get("center_pixel") != list(expected["image_color"]):
            return False
        return True
    return False


def verify_one(entry, base_dir, expected, import_module, download_dir) -> dict:
    kind = entry.get("kind", "")
    expected = expected or {}
    row = {
        "kind": kind,
        "preview_route": "unknown",
        "render_ok": False,
        "download_ok": False,
        "content_ok": False,
        "download_layer": "offline_replay",
        "errors": [],
    }
    if kind == "image":
        row.update(
            {
                "image_format_ok": False,
                "image_size_ok": None,
                "image_color_ok": None,
                "image_marker_ok": False,
            }
        )
    base_dir = Path(base_dir)
    # Path layer: fixed relative filename only, nothing opened before this.
    path_ref = entry.get("path_ref", "")
    if (
        kind not in FIXED_PATHS
        or path_ref != FIXED_PATHS.get(kind)
        or "\\" in str(path_ref)
    ):
        row["errors"].append("failed:bad-path-ref")
        return row
    src = base_dir / path_ref
    try:
        resolved_parent = src.resolve(strict=False).parent
        base_resolved = base_dir.resolve(strict=False)
    except Exception:
        row["errors"].append("failed:bad-path-ref")
        return row
    if resolved_parent != base_resolved:
        row["errors"].append("failed:bad-path-ref")
        return row
    if not src.is_file():
        row["errors"].append("failed:missing-file")
        return row

    data = src.read_bytes()
    hash_ok = (
        hashlib.sha256(data).hexdigest() == entry.get("sha256")
        and len(data) == entry.get("size")
    )
    if not hash_ok:
        row["errors"].append("failed:hash-mismatch")

    info = classify_taskspace_file(src)
    row["preview_route"] = info.get("preview_kind", "unknown")
    classify_ok = (
        info.get("preview_kind") == EXPECTED_PREVIEW_KIND.get(kind)
        and bool(info.get("preview_supported"))
    )
    if not classify_ok:
        row["errors"].append("failed:preview-kind")

    sniff_ok = sniff_format(kind, data)
    if not sniff_ok:
        row["errors"].append("failed:content-format")
    row["content_ok"] = bool(hash_ok and classify_ok and sniff_ok)

    # Without a complete expectation for this kind nothing may be reported
    # green: a marker-only pass would be an unverified comparison. Format
    # and path layers above still ran (and can still fail the row).
    required = _REQUIRED_EXPECTATION_KEYS.get(kind, ())
    if any(key not in expected or expected[key] in (None, [], "") for key in required):
        row["errors"].append(f"blocked:missing-expectation:{kind}")
        row["blocked"] = True
        row["content_ok"] = False
        return row

    # Offline copy layer: simulate the byte copy into this run's exclusive
    # new directory, then verify structured content from the copy. This is
    # an offline replay of the copy semantics, not an application download.
    download_dir = Path(download_dir)
    download_dir.mkdir(parents=True, exist_ok=True)
    copy_path = download_dir / FIXED_PATHS[kind]
    try:
        shutil.copyfile(src, copy_path)
    except Exception:
        row["errors"].append("failed:copy-error")
        return row
    try:
        content = _readback(kind, copy_path, import_module)
    except LibraryBlocked:
        row["errors"].append(f"blocked:missing-library:{kind}")
        row["blocked"] = True
        return row
    except Exception:
        row["errors"].append("failed:unreadable-content")
        return row

    marker = entry.get("marker", "")
    matched = _matches_expected(kind, content, expected, marker)
    if kind == "image":
        row["image_format_ok"] = content.get("format") == "PNG"
        row["image_marker_ok"] = content.get("marker") == marker
        if "image_size" in expected:
            row["image_size_ok"] = content.get("size") == list(expected["image_size"])
        if "image_color" in expected:
            row["image_color_ok"] = content.get("center_pixel") == list(expected["image_color"])
    if matched:
        row["render_ok"] = True
        row["download_ok"] = True
    else:
        row["errors"].append("failed:content-mismatch")
    return row


def _manifest_shape_problems(manifest):
    problems = []
    if not isinstance(manifest, dict):
        return ["failed:bad-manifest"]
    if not isinstance(manifest.get("task_ref"), str) or not manifest.get("task_ref"):
        problems.append("failed:bad-manifest")
    artifacts = manifest.get("artifacts")
    if not isinstance(artifacts, list) or len(artifacts) != len(KIND_ORDER):
        problems.append("failed:manifest-shape")
        return problems
    refs = []
    markers = set()
    for entry, expected_kind in zip(artifacts, KIND_ORDER):
        if not isinstance(entry, dict) or set(entry.keys()) != MANIFEST_FIELDS:
            problems.append("failed:manifest-shape")
            continue
        if entry.get("kind") != expected_kind:
            problems.append("failed:manifest-shape")
        if not isinstance(entry.get("artifact_ref"), str) or not entry.get("artifact_ref"):
            problems.append("failed:manifest-shape")
        else:
            refs.append(entry["artifact_ref"])
            # Refs are fixed by the ED-018 contract; renaming a ref must not
            # become a way to recombine expectations and artifacts.
            if entry["artifact_ref"] != f"art-{expected_kind}-1":
                problems.append("failed:manifest-shape")
        if not isinstance(entry.get("marker"), str) or not entry.get("marker"):
            problems.append("failed:manifest-shape")
        else:
            markers.add(entry["marker"])
        if not isinstance(entry.get("sha256"), str) or not _SHA256_RE.match(entry["sha256"]):
            problems.append("failed:manifest-shape")
        size = entry.get("size")
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            problems.append("failed:manifest-shape")
        if not isinstance(entry.get("library"), str) or not entry.get("library"):
            problems.append("failed:manifest-shape")
        if not isinstance(entry.get("path_ref"), str) or not entry.get("path_ref"):
            problems.append("failed:manifest-shape")
    if len(refs) != len(set(refs)):
        problems.append("failed:manifest-shape")
    if len(markers) != 1:
        problems.append("failed:manifest-shape")
    return problems


def _aggregate_status(rows, manifest_errors):
    if manifest_errors:
        return "failed"
    all_errors = [error for row in rows for error in row.get("errors", [])]
    if any(error.startswith("failed:") for error in all_errors):
        return "failed"
    # Offline verification can never prove the in-application render or the
    # actual download channel, so a fully green offline run is still blocked.
    return "blocked"


def verify_artifacts(manifest_path, base_dir, expected_by_ref, task_json=None, import_module=None) -> dict:
    import_module = import_module or importlib.import_module
    base_dir = Path(base_dir)
    result = {
        "task_ref": None,
        "status": "failed",
        "app_render": "blocked",
        "app_download": "blocked",
        "rows": [],
        "errors": [],
    }
    try:
        manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    except Exception:
        result["errors"] = ["failed:bad-manifest"]
        return result
    if isinstance(manifest, dict):
        result["task_ref"] = manifest.get("task_ref")
    problems = _manifest_shape_problems(manifest)
    if problems:
        result["errors"] = problems
        return result
    if task_json is not None:
        refs = [entry["artifact_ref"] for entry in manifest["artifacts"]]
        if (
            not isinstance(task_json, dict)
            or task_json.get("task_ref") != manifest.get("task_ref")
            or task_json.get("artifact_refs") != refs
        ):
            result["errors"] = ["failed:task-binding"]
            return result

    expected_by_ref = expected_by_ref or {}
    download_dir = Path(tempfile.mkdtemp(prefix="ed019-download-"))
    try:
        rows = []
        for entry in manifest["artifacts"]:
            expected = expected_by_ref.get(entry["artifact_ref"], {})
            rows.append(verify_one(entry, base_dir, expected, import_module, download_dir))
    finally:
        shutil.rmtree(download_dir, ignore_errors=True)
    result["rows"] = rows
    result["status"] = _aggregate_status(rows, [])
    return result
