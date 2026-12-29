"""Comparator that aligns a PRV baseline with an acceptance run step by step.

Author: Damon Li
"""

from __future__ import annotations

import base64
import html
import json
import struct
import zlib
from pathlib import Path
from typing import Optional

from agenticx.tools.prv.models import (
    CompareReport,
    PrvManifest,
    PrvStep,
    StepCompareItem,
)
from agenticx.tools.prv.store import PrvRunStore


def _decode_png_rgb(path: Path) -> Optional[tuple[int, int, bytes]]:
    """Decode an 8-bit PNG into RGB bytes using only the standard library.

    Supports color types 2 (RGB) and 6 (RGBA). Returns None on any
    unsupported or malformed input so callers can fall back gracefully.
    """
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if len(data) < 8 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    offset = 8
    width = height = 0
    bit_depth = color_type = 0
    idat = bytearray()
    seen_iend = False
    while offset + 8 <= len(data):
        length = struct.unpack(">I", data[offset : offset + 4])[0]
        chunk_type = data[offset + 4 : offset + 8]
        chunk_data = data[offset + 8 : offset + 8 + length]
        if len(chunk_data) < length:
            return None
        offset += 12 + length
        if chunk_type == b"IHDR":
            if len(chunk_data) < 13:
                return None
            width, height, bit_depth, color_type = struct.unpack(
                ">IIBB", chunk_data[:10]
            )
        elif chunk_type == b"IDAT":
            idat.extend(chunk_data)
        elif chunk_type == b"IEND":
            seen_iend = True
            break
    if width <= 0 or height <= 0 or bit_depth != 8 or color_type not in (2, 6):
        return None
    if not seen_iend and not idat:
        return None
    try:
        raw = zlib.decompress(bytes(idat))
    except zlib.error:
        return None
    channels = 3 if color_type == 2 else 4
    stride = width * channels
    expected = (stride + 1) * height
    if len(raw) < expected:
        return None
    pixels = bytearray(width * height * 3)
    prev_row = bytearray(stride)
    pos = 0
    for y in range(height):
        filter_type = raw[pos]
        pos += 1
        row = bytearray(raw[pos : pos + stride])
        pos += stride
        if filter_type == 0:
            pass
        elif filter_type == 1:
            for i in range(channels, stride):
                row[i] = (row[i] + row[i - channels]) & 0xFF
        elif filter_type == 2:
            for i in range(stride):
                row[i] = (row[i] + prev_row[i]) & 0xFF
        elif filter_type == 3:
            for i in range(stride):
                left = row[i - channels] if i >= channels else 0
                row[i] = (row[i] + ((left + prev_row[i]) // 2)) & 0xFF
        elif filter_type == 4:
            for i in range(stride):
                left = row[i - channels] if i >= channels else 0
                up = prev_row[i]
                up_left = prev_row[i - channels] if i >= channels else 0
                p = left + up - up_left
                pa, pb, pc = abs(p - left), abs(p - up), abs(p - up_left)
                predictor = left if (pa <= pb and pa <= pc) else (up if pb <= pc else up_left)
                row[i] = (row[i] + predictor) & 0xFF
        else:
            return None
        prev_row = row
        out_base = y * width * 3
        if channels == 3:
            pixels[out_base : out_base + stride] = row
        else:
            for x in range(width):
                src = x * 4
                dst = out_base + x * 3
                pixels[dst] = row[src]
                pixels[dst + 1] = row[src + 1]
                pixels[dst + 2] = row[src + 2]
    return int(width), int(height), bytes(pixels)


def _visual_diff_with_pil(first: Path, second: Path) -> Optional[float]:
    try:
        from PIL import Image
    except Exception:
        return None
    try:
        with Image.open(first) as img_a, Image.open(second) as img_b:
            a = img_a.convert("RGB")
            b = img_b.convert("RGB")
            size = (min(a.width, b.width) or 1, min(a.height, b.height) or 1)
            # Resize both to a common small size for a stable comparison.
            target = (64, 64)
            a_small = a.resize(target)
            b_small = b.resize(target)
            data_a = a_small.tobytes()
            data_b = b_small.tobytes()
    except Exception:
        return None
    if not data_a:
        return None
    total = 0
    for left_byte, right_byte in zip(data_a, data_b):
        total += abs(left_byte - right_byte)
    return (total / len(data_a)) / 255.0


def _visual_diff_stdlib(first: Path, second: Path) -> Optional[float]:
    decoded_a = _decode_png_rgb(first)
    decoded_b = _decode_png_rgb(second)
    if decoded_a is None or decoded_b is None:
        return None
    width_a, height_a, pixels_a = decoded_a
    width_b, height_b, pixels_b = decoded_b
    if width_a == width_b and height_a == height_b:
        if not pixels_a:
            return 0.0
        total = sum(abs(x - y) for x, y in zip(pixels_a, pixels_b))
        return (total / len(pixels_a)) / 255.0
    # Different sizes: resample by nearest neighbour onto the first size.
    total = 0
    count = 0
    for y in range(height_a):
        src_y = min(height_b - 1, int(y * height_b / max(1, height_a)))
        for x in range(width_a):
            src_x = min(width_b - 1, int(x * width_b / max(1, width_a)))
            a_idx = (y * width_a + x) * 3
            b_idx = (src_y * width_b + src_x) * 3
            for channel in range(3):
                total += abs(pixels_a[a_idx + channel] - pixels_b[b_idx + channel])
                count += 1
    if count == 0:
        return 0.0
    return (total / count) / 255.0


def compute_visual_diff(first: Path, second: Path) -> Optional[float]:
    """Compute normalized mean absolute pixel difference in [0.0, 1.0]."""
    pil_result = _visual_diff_with_pil(first, second)
    if pil_result is not None:
        return pil_result
    return _visual_diff_stdlib(first, second)


def _frame_data_uri(run_dir: Path, step: Optional[PrvStep]) -> Optional[str]:
    if step is None or not step.frame_relpath:
        return None
    frame_path = run_dir / step.frame_relpath
    if not frame_path.exists():
        return None
    try:
        encoded = base64.b64encode(frame_path.read_bytes()).decode("ascii")
    except OSError:
        return None
    return f"data:image/png;base64,{encoded}"


def _side_html(label: str, step: Optional[PrvStep], run_dir: Path) -> str:
    heading = html.escape(label)
    if step is None:
        return (
            f'<div class="side"><h3>{heading}</h3>'
            '<div class="no-frame">Missing</div></div>'
        )
    data_uri = _frame_data_uri(run_dir, step)
    if data_uri:
        image = f'<img alt="{html.escape(step.target_label or "", quote=True)}" src="{html.escape(data_uri, quote=True)}">'
    else:
        image = '<div class="no-frame">No frame</div>'
    return (
        f'<div class="side"><h3>{heading}</h3>{image}'
        f'<p class="label">{html.escape(step.target_label or "")}</p>'
        f'<p class="narration">{html.escape(step.narration or "")}</p>'
        f'<p class="caption">{html.escape(step.caption or "")}</p></div>'
    )


class PrvAcceptanceComparator:
    """Compare a PRV baseline run against an acceptance run."""

    def __init__(self, store: Optional[PrvRunStore] = None) -> None:
        self.store = store or PrvRunStore()

    def compare(
        self,
        prv_dir: Path,
        acceptance_dir: Path,
        output_dir: Optional[Path] = None,
        visual_diff_threshold: float = 0.15,
    ) -> CompareReport:
        prv_dir = Path(prv_dir)
        acceptance_dir = Path(acceptance_dir)
        out_dir = Path(output_dir) if output_dir is not None else prv_dir
        out_dir.mkdir(parents=True, exist_ok=True)

        baseline_manifest = self._read_manifest(prv_dir)
        acceptance_manifest = self._read_manifest(acceptance_dir)
        baseline_steps = self.store.read_steps(prv_dir)
        acceptance_steps = self.store.read_steps(acceptance_dir)

        baseline_by_index = {step.step_index: step for step in baseline_steps}
        acceptance_by_index = {step.step_index: step for step in acceptance_steps}

        items: list[StepCompareItem] = []
        matched_count = 0
        for step_index in sorted(baseline_by_index):
            baseline_step = baseline_by_index[step_index]
            acceptance_step = acceptance_by_index.get(step_index)
            if acceptance_step is None:
                items.append(
                    StepCompareItem(
                        step_index=step_index,
                        status="missing",
                        reason="acceptance step missing",
                        baseline_action=baseline_step.action,
                        acceptance_action=None,
                        baseline_target_label=baseline_step.target_label,
                        acceptance_target_label=None,
                        baseline_verify_status=baseline_step.verify_status,
                        acceptance_verify_status=None,
                        visual_diff=None,
                    )
                )
                continue

            visual_diff = self._diff_for_pair(
                prv_dir, baseline_step, acceptance_dir, acceptance_step
            )

            if acceptance_step.verify_status in ("mismatch", "retry_suggested"):
                status = "failed"
                reason = f"acceptance verify_status={acceptance_step.verify_status}"
            elif (
                baseline_step.action != acceptance_step.action
                or baseline_step.target_label != acceptance_step.target_label
            ):
                status = "drifted"
                reason = "action or target_label drifted"
            elif baseline_step.verify_status != "confirmed" and acceptance_step.verify_status != "confirmed":
                # Both sides non-confirmed without an explicit failure marker
                # is treated as drift rather than a pass.
                status = "drifted"
                reason = "verify_status not confirmed"
            elif visual_diff is not None and visual_diff > visual_diff_threshold:
                status = "drifted"
                reason = "visual diff exceeds threshold"
            elif acceptance_step.verify_status == "confirmed":
                status = "matched"
                reason = "ok"
            else:
                status = "drifted"
                reason = "verify_status not confirmed"

            if status == "matched":
                matched_count += 1
            items.append(
                StepCompareItem(
                    step_index=step_index,
                    status=status,
                    reason=reason,
                    baseline_action=baseline_step.action,
                    acceptance_action=acceptance_step.action,
                    baseline_target_label=baseline_step.target_label,
                    acceptance_target_label=acceptance_step.target_label,
                    baseline_verify_status=baseline_step.verify_status,
                    acceptance_verify_status=acceptance_step.verify_status,
                    visual_diff=visual_diff,
                )
            )

        for step_index in sorted(acceptance_by_index):
            if step_index in baseline_by_index:
                continue
            extra_step = acceptance_by_index[step_index]
            items.append(
                StepCompareItem(
                    step_index=step_index,
                    status="extra",
                    reason="acceptance step has no baseline counterpart",
                    baseline_action=None,
                    acceptance_action=extra_step.action,
                    baseline_target_label=None,
                    acceptance_target_label=extra_step.target_label,
                    baseline_verify_status=None,
                    acceptance_verify_status=extra_step.verify_status,
                    visual_diff=None,
                )
            )

        items.sort(key=lambda item: item.step_index)
        baseline_count = len(baseline_steps)
        pass_rate = matched_count / max(1, baseline_count)
        has_blocking = any(
            item.status in ("failed", "drifted", "missing") for item in items
        )
        overall_status = (
            "passed"
            if baseline_count > 0 and matched_count == baseline_count and not has_blocking
            else "failed"
        )

        report = CompareReport(
            baseline_run_id=baseline_manifest.run_id if baseline_manifest else prv_dir.name,
            acceptance_run_id=acceptance_manifest.run_id if acceptance_manifest else acceptance_dir.name,
            baseline_step_count=baseline_count,
            acceptance_step_count=len(acceptance_steps),
            matched_count=matched_count,
            pass_rate=pass_rate,
            overall_status=overall_status,
            items=items,
            visual_diff_threshold=visual_diff_threshold,
            output_dir=out_dir,
        )

        report_path = out_dir / "compare_report.json"
        report_path.write_text(
            json.dumps(report.to_dict(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        html_path = out_dir / "compare.html"
        html_path.write_text(
            self._render_compare_html(
                report,
                baseline_manifest,
                acceptance_manifest,
                baseline_by_index,
                acceptance_by_index,
                prv_dir,
                acceptance_dir,
            ),
            encoding="utf-8",
        )
        report.report_path = report_path
        report.html_path = html_path
        return report

    # Compatibility alias.
    compare_runs = compare

    def _read_manifest(self, run_dir: Path) -> Optional[PrvManifest]:
        path = run_dir / "manifest.json"
        if not path.exists():
            return None
        try:
            return PrvManifest.from_dict(
                json.loads(path.read_text(encoding="utf-8"))
            )
        except (ValueError, KeyError, json.JSONDecodeError):
            return None

    @staticmethod
    def _diff_for_pair(
        prv_dir: Path,
        baseline_step: PrvStep,
        acceptance_dir: Path,
        acceptance_step: PrvStep,
    ) -> Optional[float]:
        if not baseline_step.frame_relpath or not acceptance_step.frame_relpath:
            return None
        first = prv_dir / baseline_step.frame_relpath
        second = acceptance_dir / acceptance_step.frame_relpath
        if not first.exists() or not second.exists():
            return None
        return compute_visual_diff(first, second)

    @staticmethod
    def _render_compare_html(
        report: CompareReport,
        baseline_manifest: Optional[PrvManifest],
        acceptance_manifest: Optional[PrvManifest],
        baseline_by_index: dict[int, PrvStep],
        acceptance_by_index: dict[int, PrvStep],
        prv_dir: Path,
        acceptance_dir: Path,
    ) -> str:
        baseline_title = html.escape(
            baseline_manifest.title if baseline_manifest else report.baseline_run_id
        )
        acceptance_title = html.escape(
            acceptance_manifest.title if acceptance_manifest else report.acceptance_run_id
        )
        rows: list[str] = []
        for item in report.items:
            status = html.escape(item.status)
            reason = html.escape(item.reason or "")
            left = _side_html("PRV", baseline_by_index.get(item.step_index), prv_dir)
            right = _side_html(
                "Acceptance", acceptance_by_index.get(item.step_index), acceptance_dir
            )
            rows.append(
                f'<div class="row"><div class="badge badge-{status}">{status}</div>'
                f'<p class="reason">Step {item.step_index}: {reason}</p>'
                f'<div class="pair">{left}{right}</div></div>'
            )
        rows_html = "\n".join(rows)
        overall = html.escape(report.overall_status)
        return (
            "<!DOCTYPE html>\n"
            '<html lang="en"><head><meta charset="utf-8">'
            f"<title>PRV vs Acceptance: {baseline_title}</title>"
            "<style>"
            "body{font-family:system-ui,sans-serif;margin:24px;background:#111;color:#eee}"
            ".row{border-top:1px solid #333;padding:16px 0}"
            ".pair{display:flex;gap:16px;flex-wrap:wrap}.side{flex:1;min-width:280px}"
            ".side img{max-width:100%;display:block}"
            ".badge{display:inline-block;padding:2px 10px;border-radius:10px;background:#333}"
            ".badge-matched{background:#14532d}.badge-failed{background:#7f1d1d}"
            ".badge-drifted{background:#713f12}.badge-missing,.badge-extra{background:#444}"
            ".no-frame{padding:32px;background:#222}"
            "</style></head><body>"
            f"<h1>{baseline_title} vs {acceptance_title}</h1>"
            f"<p>Overall: {overall} &middot; Pass rate: {report.pass_rate:.2%}</p>"
            f"{rows_html}"
            "</body></html>\n"
        )
