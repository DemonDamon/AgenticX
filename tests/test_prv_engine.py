"""Tests for the PRV engine.

Author: Damon Li
"""

from __future__ import annotations

import json
import shutil
import struct
import zlib
from pathlib import Path

import pytest

from agenticx.tools.prv.comparator import PrvAcceptanceComparator
from agenticx.tools.prv.composer import PrvComposer
from agenticx.tools.prv.models import BBox, PrvStep
from agenticx.tools.prv.store import PrvRunStore


def make_png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    """Build a valid solid-color PNG using only the standard library."""
    scanlines = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    compressed = zlib.compress(scanlines)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", compressed)
        + chunk(b"IEND", b"")
    )


def _make_run(
    tmp_path: Path,
    run_id: str,
    kind: str,
    steps: list[tuple[PrvStep, bytes]],
    title: str = "Demo",
    session_id: str = "sess_demo",
) -> tuple[PrvRunStore, Path]:
    store = PrvRunStore(root=tmp_path / "prv")
    store.create_run(session_id=session_id, run_id=run_id, kind=kind, title=title)
    run_dir = store.run_dir(session_id, run_id)
    for step, frame in steps:
        store.append_step(session_id, run_id, step, frame_bytes=frame)
        _ = run_dir
    return store, run_dir


def _step(index: int, **overrides: object) -> PrvStep:
    defaults: dict[str, object] = {
        "step_index": index,
        "timestamp_ms": 1735450000000 + index * 1000,
        "action": "click",
        "target_label": "Submit",
        "selector_hint": "idx:4",
        "bbox": BBox(x=2, y=1, width=4, height=3),
        "narration": "Click submit",
        "caption": f"Step {index}",
        "verify_status": "confirmed",
        "generation_id": 1,
        "duration_ms": 1000,
    }
    defaults.update(overrides)
    return PrvStep(**defaults)  # type: ignore[arg-type]


def test_store_create_append_and_load_roundtrip(tmp_path: Path) -> None:
    frame = make_png(8, 6, (200, 30, 30))
    store, run_dir = _make_run(
        tmp_path,
        "prv_001",
        "prv",
        [
            (_step(1), frame),
            (_step(2, target_label="Approve", action="click"), make_png(8, 6, (30, 200, 30))),
        ],
        title="Approval flow",
    )
    manifest = store.read_manifest(run_dir)
    steps = store.read_steps(run_dir)
    assert manifest.step_count == 2
    assert manifest.kind == "prv"
    assert manifest.title == "Approval flow"
    assert len(steps) == 2
    assert steps[0].step_index == 1
    assert steps[0].target_label == "Submit"
    assert steps[0].bbox == BBox(x=2, y=1, width=4, height=3)
    assert steps[1].target_label == "Approve"
    first_frame = run_dir / "frames" / "step_0001.png"
    second_frame = run_dir / "frames" / "step_0002.png"
    assert first_frame.exists() and first_frame.stat().st_size > 0
    assert second_frame.exists()
    assert (run_dir / "manifest.json").exists()
    assert (run_dir / "steps.jsonl").exists()
    # JSON roundtrip preserves frozen field names.
    manifest_data = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest_data["run_id"] == "prv_001"
    assert manifest_data["schema_version"] == "1.0"
    assert manifest_data["status"] == "recording"
    step_data = json.loads(
        (run_dir / "steps.jsonl").read_text(encoding="utf-8").splitlines()[0]
    )
    assert step_data["bbox"] == {"x": 2, "y": 1, "width": 4, "height": 3}
    assert step_data["frame_relpath"] == "frames/step_0001.png"


def test_store_rejects_path_traversal(tmp_path: Path) -> None:
    store = PrvRunStore(root=tmp_path / "prv")
    with pytest.raises(ValueError):
        store.create_run(session_id="../escape", run_id="run1", kind="prv", title="x")
    with pytest.raises(ValueError):
        store.create_run(session_id="sess", run_id="../escape", kind="prv", title="x")
    with pytest.raises(ValueError):
        store.run_dir("sess", "..\\escape")
    with pytest.raises(ValueError):
        store.create_run(session_id="sess/evil", run_id="run1", kind="prv", title="x")
    assert not (tmp_path / "escape").exists()


def test_store_rejects_symlink_escape(tmp_path: Path) -> None:
    root = tmp_path / "prv"
    outside = tmp_path / "outside"
    root.mkdir()
    outside.mkdir()
    (root / "sess").symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError):
        PrvRunStore(root=root).run_dir("sess", "run1")


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not available")
def test_composer_builds_real_mp4_and_replay_html(tmp_path: Path) -> None:
    store, run_dir = _make_run(
        tmp_path,
        "prv_001",
        "prv",
        [
            (_step(1), make_png(16, 12, (220, 40, 40))),
            (_step(2, target_label="Approve"), make_png(16, 12, (40, 220, 40))),
        ],
        title="Approval flow",
    )
    _ = store
    result = PrvComposer().compose(run_dir)
    assert result.ok is True
    assert result.degraded is False
    assert result.video_path is not None
    assert result.replay_html_path is not None
    video_path = run_dir / "output.mp4"
    replay_path = run_dir / "replay.html"
    assert video_path.exists()
    assert video_path.stat().st_size > 1024
    assert b"ftyp" in video_path.read_bytes()[:64]
    assert replay_path.exists()
    replay_text = replay_path.read_text(encoding="utf-8")
    assert "Step 1" in replay_text
    manifest = PrvRunStore(root=tmp_path / "prv").read_manifest(run_dir)
    assert manifest.status == "composed"
    assert manifest.video_relpath == "output.mp4"
    assert manifest.replay_html_relpath == "replay.html"


def test_composer_rejects_empty_run(tmp_path: Path) -> None:
    store = PrvRunStore(root=tmp_path / "prv")
    store.create_run(session_id="sess_demo", run_id="prv_empty", kind="prv", title="Empty")
    run_dir = store.run_dir("sess_demo", "prv_empty")
    result = PrvComposer().compose(run_dir)
    assert result.ok is False
    assert result.error == "no_steps"
    assert not (run_dir / "output.mp4").exists()


def test_composer_degrades_gracefully_without_ffmpeg(tmp_path: Path) -> None:
    store, run_dir = _make_run(
        tmp_path,
        "prv_001",
        "prv",
        [(_step(1), make_png(8, 6, (10, 20, 30)))],
        title="Degraded flow",
    )
    _ = store
    result = PrvComposer().compose(run_dir, ffmpeg_bin="/nonexistent/path/ffmpeg-missing")
    assert result.ok is True
    assert result.degraded is True
    assert result.degrade_reason == "ffmpeg_not_found"
    assert result.video_path is None
    assert (run_dir / "replay.html").exists()
    manifest = PrvRunStore(root=tmp_path / "prv").read_manifest(run_dir)
    assert manifest.status == "degraded"
    assert manifest.replay_html_relpath == "replay.html"


def test_comparator_all_matched_passes(tmp_path: Path) -> None:
    frame_a = make_png(8, 6, (200, 30, 30))
    frame_b = make_png(8, 6, (30, 200, 30))
    _, prv_dir = _make_run(
        tmp_path / "base",
        "prv_001",
        "prv",
        [(_step(1), frame_a), (_step(2, target_label="Approve"), frame_b)],
        title="Base",
        session_id="sess_demo",
    )
    _, acc_dir = _make_run(
        tmp_path / "acc",
        "acc_001",
        "acceptance",
        [(_step(1), frame_a), (_step(2, target_label="Approve"), frame_b)],
        title="Acceptance",
        session_id="sess_demo",
    )
    output_dir = tmp_path / "out"
    report = PrvAcceptanceComparator().compare(prv_dir, acc_dir, output_dir=output_dir)
    assert report.overall_status == "passed"
    assert report.pass_rate == 1.0
    assert report.matched_count == 2
    assert [item.status for item in report.items] == ["matched", "matched"]
    assert (output_dir / "compare_report.json").exists()
    assert (output_dir / "compare.html").exists()
    report_data = json.loads(
        (output_dir / "compare_report.json").read_text(encoding="utf-8")
    )
    assert report_data["overall_status"] == "passed"
    assert report_data["pass_rate"] == 1.0


def test_comparator_detects_drift_failure_and_missing(tmp_path: Path) -> None:
    _, prv_dir = _make_run(
        tmp_path / "base",
        "prv_001",
        "prv",
        [
            (_step(1, target_label="Submit"), make_png(8, 6, (200, 30, 30))),
            (_step(2, target_label="Approve"), make_png(8, 6, (30, 200, 30))),
            (_step(3, target_label="Done"), make_png(8, 6, (30, 30, 200))),
        ],
        title="Base",
        session_id="sess_demo",
    )
    _, acc_dir = _make_run(
        tmp_path / "acc",
        "acc_001",
        "acceptance",
        [
            # Step 1: drifted label and very different visual frame.
            (_step(1, target_label="Cancel"), make_png(8, 6, (30, 30, 200))),
            # Step 2: failed verification.
            (
                _step(2, target_label="Approve", verify_status="mismatch"),
                make_png(8, 6, (30, 200, 30)),
            ),
            # Step 3 intentionally missing.
        ],
        title="Acceptance",
        session_id="sess_demo",
    )
    report = PrvAcceptanceComparator().compare(prv_dir, acc_dir, output_dir=tmp_path / "out")
    by_index = {item.step_index: item.status for item in report.items}
    assert by_index[1] == "drifted"
    assert by_index[2] == "failed"
    assert by_index[3] == "missing"
    assert report.overall_status == "failed"
    assert report.matched_count == 0
    assert report.pass_rate == 0.0
    assert (tmp_path / "out" / "compare_report.json").exists()
    assert (tmp_path / "out" / "compare.html").exists()


def test_html_outputs_escape_script_tags(tmp_path: Path) -> None:
    evil = "<script>alert(1)</script>"
    frame = make_png(8, 6, (200, 30, 30))
    _, prv_dir = _make_run(
        tmp_path / "base",
        "prv_001",
        "prv",
        [
            (
                _step(
                    1,
                    target_label=evil,
                    narration=evil,
                    caption=evil,
                ),
                frame,
            )
        ],
        title=evil,
        session_id="sess_demo",
    )
    _, acc_dir = _make_run(
        tmp_path / "acc",
        "acc_001",
        "acceptance",
        [
            (
                _step(
                    1,
                    target_label=evil,
                    narration=evil,
                    caption=evil,
                ),
                frame,
            )
        ],
        title=evil,
        session_id="sess_demo",
    )
    compose_result = PrvComposer().compose(prv_dir, prefer_ffmpeg=False)
    assert compose_result.ok is True
    replay_text = (prv_dir / "replay.html").read_text(encoding="utf-8")
    assert evil not in replay_text
    assert "&lt;script&gt;" in replay_text

    report = PrvAcceptanceComparator().compare(
        prv_dir, acc_dir, output_dir=tmp_path / "out"
    )
    assert report is not None
    compare_text = (tmp_path / "out" / "compare.html").read_text(encoding="utf-8")
    assert evil not in compare_text
    assert "&lt;script&gt;" in compare_text
