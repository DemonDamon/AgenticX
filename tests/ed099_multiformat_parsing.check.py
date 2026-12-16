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


_PDF_SENTENCE = (
    "ED099 PDF MARKER sentence with enough length to exceed the ocr threshold words here"
)


def _write_pdf(path: Path) -> Path:
    fitz = pytest.importorskip("fitz")
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), _PDF_SENTENCE, fontsize=11)
    doc.save(str(path))
    doc.close()
    return path


def _write_docx(path: Path, marker: str) -> Path:
    docx = pytest.importorskip("docx")
    document = docx.Document()
    document.add_paragraph(marker)
    document.save(str(path))
    return path


def _write_pptx(path: Path, marker: str) -> Path:
    pptx = pytest.importorskip("pptx")
    prs = pptx.Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    tx_box = slide.shapes.add_textbox(
        pptx.util.Inches(1),
        pptx.util.Inches(1),
        pptx.util.Inches(6),
        pptx.util.Inches(1),
    )
    tx_box.text_frame.text = marker
    prs.save(str(path))
    return path


def _write_xlsx(path: Path, a1: str, a2: str | None = None) -> Path:
    openpyxl = pytest.importorskip("openpyxl")
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.column_dimensions["A"].width = 40
    ws.column_dimensions["B"].width = 40
    ws["A1"] = a1
    ws["B1"] = "cellbee"
    if a2 is not None:
        ws["A2"] = a2
    wb.save(str(path))
    return path


def test_pdf_native_parse(tmp_path: Path) -> None:
    path = _write_pdf(tmp_path / "sample.pdf")
    joined = _joined(_runtime(tmp_path), path)
    assert "--- Page 1 ---" in joined
    assert "ED099" in joined
    assert "PDF" in joined
    assert "MARKER" in joined


def test_docx_native_parse(tmp_path: Path) -> None:
    path = _write_docx(tmp_path / "sample.docx", "ED099-DOCX-MARKER")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099-DOCX-MARKER" in joined


def test_pptx_native_parse(tmp_path: Path) -> None:
    path = _write_pptx(tmp_path / "sample.pptx", "ED099-PPTX-MARKER")
    joined = _joined(_runtime(tmp_path), path)
    assert "=== 幻灯片 1 ===" in joined
    assert "ED099-PPTX-MARKER" in joined


def test_md_direct_parse(tmp_path: Path) -> None:
    path = tmp_path / "sample.md"
    path.write_text("# ED099-MD-MARKER\n\nbody text here\n", encoding="utf-8")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099-MD-MARKER" in joined


def test_txt_direct_parse(tmp_path: Path) -> None:
    path = tmp_path / "sample.txt"
    path.write_text("ED099-TXT-MARKER\nsecond line\n", encoding="utf-8")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099-TXT-MARKER" in joined


def test_html_raw_text_parse(tmp_path: Path) -> None:
    path = tmp_path / "sample.html"
    path.write_text(
        "<html><body><p>ED099-HTML-MARKER</p></body></html>\n", encoding="utf-8"
    )
    joined = _joined(_runtime(tmp_path), path)
    # Pin current behaviour as-is: TextReader returns raw tagged text unstripped.
    assert "ED099-HTML-MARKER" in joined
    assert "<p>" in joined


def test_csv_parse(tmp_path: Path) -> None:
    path = tmp_path / "sample.csv"
    path.write_text("name,value\nalpha,ED099-CSV-MARKER\n", encoding="utf-8")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099-CSV-MARKER" in joined


def test_json_parse(tmp_path: Path) -> None:
    path = tmp_path / "sample.json"
    path.write_text('{"k": "ED099-JSON-MARKER"}\n', encoding="utf-8")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099-JSON-MARKER" in joined


def test_text_family_parse(tmp_path: Path) -> None:
    contents = {
        ".xml": "<root><v>ED099-TEXT-MARKER</v></root>\n",
        ".yaml": "k: ED099-TEXT-MARKER\n",
        ".yml": "k: ED099-TEXT-MARKER\n",
        ".tsv": "name\tvalue\nalpha\tED099-TEXT-MARKER\n",
        ".log": "ED099-TEXT-MARKER\n",
        ".rst": "ED099-TEXT-MARKER\n",
        ".markdown": "ED099-TEXT-MARKER\n",
        ".htm": "<p>ED099-TEXT-MARKER</p>\n",
    }
    runtime = _runtime(tmp_path)
    for ext, content in contents.items():
        path = tmp_path / f"family{ext}"
        path.write_text(content, encoding="utf-8")
        joined = _joined(runtime, path)
        assert "ED099-TEXT-MARKER" in joined, ext


def test_xlsx_liteparse_parse(tmp_path: Path) -> None:
    _require_liteparse_env()
    path = _write_xlsx(
        tmp_path / "sample.xlsx", "ED099XLSXMARKER", a2="secondrowtoken"
    )
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099XLSXMARKER" in joined
    assert "secondrowtoken" in joined


def test_xls_liteparse_parse(tmp_path: Path) -> None:
    _require_liteparse_env()
    src = _write_xlsx(tmp_path / "legacy_xls_src.xlsx", "ED099XLSMARKER")
    path = _soffice_convert(tmp_path, src, "xls")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099XLSMARKER" in joined


def test_doc_legacy_liteparse_parse(tmp_path: Path) -> None:
    _require_liteparse_env()
    src = _write_docx(tmp_path / "legacy_doc_src.docx", "ED099DOCMARKER")
    path = _soffice_convert(tmp_path, src, "doc")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099DOCMARKER" in joined


def test_ppt_legacy_liteparse_parse(tmp_path: Path) -> None:
    _require_liteparse_env()
    src = _write_pptx(tmp_path / "legacy_ppt_src.pptx", "ED099PPTMARKER")
    path = _soffice_convert(tmp_path, src, "ppt")
    joined = _joined(_runtime(tmp_path), path)
    assert "ED099PPTMARKER" in joined


def test_unsupported_extension_rejected_at_register(tmp_path: Path) -> None:
    path = tmp_path / "note.rtf"
    path.write_text("ED099-RTF-MARKER\n", encoding="utf-8")
    runtime = _runtime(tmp_path)
    with pytest.raises(KBError) as excinfo:
        runtime.register_document(str(path))
    assert "Unsupported file extension '.rtf'" in str(excinfo.value)


def test_oversize_rejected_at_register(tmp_path: Path) -> None:
    path = tmp_path / "big.md"
    path.write_bytes(b"a" * (1024 * 1024 + 1))
    runtime = _runtime(tmp_path)
    with pytest.raises(KBError) as excinfo:
        runtime.register_document(str(path))
    assert "File too large:" in str(excinfo.value)
    assert "1MB" in str(excinfo.value)


def test_encrypted_pdf_fails_with_password_error(tmp_path: Path) -> None:
    fitz = pytest.importorskip("fitz")
    path = tmp_path / "enc.pdf"
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), _PDF_SENTENCE, fontsize=11)
    doc.save(
        str(path),
        encryption=fitz.PDF_ENCRYPT_AES_256,
        owner_pw="ed099-owner",
        user_pw="ed099-user",
    )
    doc.close()
    runtime = _runtime(tmp_path)
    with pytest.raises(KBError) as excinfo:
        runtime.preview_chunks(str(path), chunking=_CHUNKING)
    assert "PDF requires password" in str(excinfo.value)


def test_corrupt_pdf_fails_parse_failed(tmp_path: Path) -> None:
    path = tmp_path / "corrupt.pdf"
    path.write_bytes(b"%PDF-1.4 garbage\n")
    runtime = _runtime(tmp_path)
    with pytest.raises(KBError) as excinfo:
        runtime.preview_chunks(str(path), chunking=_CHUNKING)
    assert "corrupt.pdf" in str(excinfo.value)
    assert "解析" in str(excinfo.value)


def test_corrupt_docx_fails_parse_failed(tmp_path: Path) -> None:
    path = tmp_path / "bad.docx"
    path.write_bytes(b"PK\x03\x04 garbage")
    runtime = _runtime(tmp_path)
    with pytest.raises(KBError) as excinfo:
        runtime.preview_chunks(str(path), chunking=_CHUNKING)
    assert "bad.docx" in str(excinfo.value)
    assert "解析" in str(excinfo.value)


def test_corrupt_xlsx_fails_parse_failed(tmp_path: Path) -> None:
    _require_liteparse_env()
    path = tmp_path / "bad.xlsx"
    path.write_bytes(b"PK\x03\x04 garbage")
    runtime = _runtime(tmp_path)
    with pytest.raises(KBError) as excinfo:
        runtime.preview_chunks(str(path), chunking=_CHUNKING)
    assert "bad.xlsx" in str(excinfo.value)
    assert "LiteParse 解析" in str(excinfo.value)
