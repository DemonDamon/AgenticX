"""ED-095 presentation output: offline task-brief -> office tool -> readback.

Plan: 2026-12-15-ed-095-presentation-output (sections 5/6/7/9, B2 D1-D5).
Anchored entry (no dedicated presentation skill exists; none is created):
synthetic brief -> ``dispatch_tool("office_generate", ...)``
(agenticx/cli/agent_tools.py ``_tool_office_generate``) ->
``office_generation.generate_artifacts`` -> ``generate_pptx`` (python-pptx,
``slide_layouts[5]``) -> manifest.json pptx row -> python-pptx structural
readback. OfficeCLI is not tested (D5: built-in path only).

Exact title rule (plan section 6 AC-2.1, production contract in
``generate_pptx``): page count >= 5; first slide title is exactly
``"<outline[0]> <marker>"``; every later slide title equals its outline item
verbatim; the marker appears only on the first slide. No other tolerance.
Layout/chart correctness is NOT judged (D4).

Classification (FR-4): this is the offline slice only -- the tool surface is
driven with a synthetic brief in a temp workspace. It is NOT real desktop
Studio session evidence; the real D2 segment remains blocked offline, so a
green run here does not claim FR-1 passed in a real session (plan 7.1).
"""

import hashlib
import importlib
import importlib.util
import json
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
_spec_loader = importlib.util.spec_from_file_location(
    "ed095_office_generation", REPO_ROOT / "agenticx" / "tools" / "office_generation.py"
)
gen = importlib.util.module_from_spec(_spec_loader)
_spec_loader.loader.exec_module(gen)

MARKER = "ACC9f41-ed095-example-marker"
TASK_REF = "task-ed095-001"
# Synthetic brief outline: 6 items (>= 5 required), none contains the marker.
OUTLINE = [
    "Synthetic Overview",
    "Synthetic Background",
    "Synthetic Approach",
    "Synthetic Findings",
    "Synthetic Recommendations",
    "Synthetic Closing",
]
BRIEF = {
    "task_ref": TASK_REF,
    "title": "Synthetic Quarterly Brief",
    "marker": MARKER,
    "paragraphs": ["Synthetic opening paragraph."],
    "rows": [["Item", "Value"], ["Synthetic Alpha", "1"], ["Synthetic Beta", "2"]],
    "slides": list(OUTLINE),
    "lines": ["Synthetic first line."],
    "image_size": [320, 200],
    "image_color": [200, 30, 30],
}
PPTX_FIELDS = ["artifact_ref", "kind", "path_ref", "sha256", "size", "marker", "library"]


class _FakeGate:
    def __init__(self, approved):
        self._approved = approved

    def is_service_mode(self):
        return True


def _drive_office_generate(tmp_path, monkeypatch):
    """Drive the anchored office_generate tool entry with the synthetic brief.

    Real libraries only (no fake importer, no generation patch): ED-018's
    tool-entry pattern for the confirm gate / session, but generation runs
    through the unpatched ``generate_artifacts`` -> ``generate_pptx`` path.
    """
    for libname in ("docx", "pptx", "fitz", "PIL.Image"):
        pytest.importorskip(libname)
    try:
        importlib.import_module("openpyxl")
    except ImportError:
        pytest.importorskip("xlsxwriter")
    if gen._find_cjk_fontfile() is None:
        pytest.skip("no CJK fontfile on this host; target-env re-verification required")

    from agenticx.cli import agent_tools
    from agenticx.studio.session_manager import StudioSession

    workspace = tmp_path / "workspace"
    workspace.mkdir(exist_ok=True)
    monkeypatch.chdir(workspace)
    calls = []

    async def fake_confirm(question, *, confirm_gate=None, context=None, emit_event=None, session=None):
        calls.append({"question": question, "context": context})
        return True

    monkeypatch.setattr(agent_tools, "_confirm", fake_confirm)
    session = StudioSession()
    session.workspace_dir = str(workspace)
    session._session_id = "session-ed095-must-not-become-task-ref"
    args = dict(BRIEF)
    args["slides"] = list(OUTLINE)
    args["output_dir"] = "outbase"
    result = agent_tools.dispatch_tool(
        "office_generate", args, session, confirm_gate=_FakeGate(True)
    )
    assert result.startswith("OK:"), result
    target = workspace / "outbase" / "office-001"
    assert (target / "report.pptx").is_file()
    return result, calls, target


def test_task_driven_pptx_manifest_row(tmp_path, monkeypatch):
    """AC-1.1: brief -> tool call -> manifest pptx row (seven fields + hash)."""
    assert len(OUTLINE) >= 5
    result, calls, target = _drive_office_generate(tmp_path, monkeypatch)

    # Tool-call record segment: the office_generate entry was invoked once.
    assert len(calls) == 1
    assert calls[0]["context"]["tool"] == "office_generate"
    assert result.endswith("office-001/manifest.json")

    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    # Brief segment: manifest task_ref is the brief's, never the session id.
    assert manifest["task_ref"] == TASK_REF
    assert manifest["task_ref"] != "session-ed095-must-not-become-task-ref"
    assert [entry["kind"] for entry in manifest["artifacts"]] == [
        "docx",
        "xlsx",
        "pptx",
        "pdf",
        "image",
    ]

    pptx_entry = next(e for e in manifest["artifacts"] if e["kind"] == "pptx")
    assert list(pptx_entry.keys()) == PPTX_FIELDS
    assert pptx_entry["artifact_ref"] == "art-pptx-1"
    assert pptx_entry["path_ref"] == "report.pptx"
    assert pptx_entry["marker"] == MARKER
    assert pptx_entry["library"] == "python-pptx"
    data = (target / "report.pptx").read_bytes()
    assert pptx_entry["sha256"] == hashlib.sha256(data).hexdigest()
    assert pptx_entry["size"] == len(data) > 0


def test_pptx_structure_matches_outline(tmp_path, monkeypatch):
    """AC-2.1: python-pptx readback -- >=5 pages, titles equal the outline."""
    pptx_lib = pytest.importorskip("pptx")
    _result, _calls, target = _drive_office_generate(tmp_path, monkeypatch)

    prs = pptx_lib.Presentation(str(target / "report.pptx"))
    titles = [slide.shapes.title.text for slide in prs.slides]
    assert len(prs.slides) >= 5
    assert len(titles) == len(OUTLINE)
    # Exact production rule: only slide 0 carries " <marker>" after outline[0].
    assert titles[0] == f"{OUTLINE[0]} {MARKER}"
    assert titles[1:] == OUTLINE[1:]
    assert titles[0].count(MARKER) == 1
    assert all(MARKER not in title for title in titles[1:])
    # The ED-018 structural readback agrees with the python-pptx titles.
    content = gen.readback_content(
        "pptx", target / "report.pptx", importlib.import_module
    )
    assert content["titles"] == titles
