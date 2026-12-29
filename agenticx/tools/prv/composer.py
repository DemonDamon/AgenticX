"""Composer that renders PRV replay HTML and optional MP4 video.

Author: Damon Li
"""

from __future__ import annotations

import base64
import html
import json
import shutil
import struct
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Optional

from agenticx.tools.prv.models import ComposeResult, PrvManifest, PrvStep
from agenticx.tools.prv.store import PrvRunStore


def _png_dimensions(path: Path) -> Optional[tuple[int, int]]:
    """Read PNG width and height from the IHDR chunk without dependencies."""
    try:
        with path.open("rb") as handle:
            header = handle.read(24)
        if len(header) < 24 or header[:8] != b"\x89PNG\r\n\x1a\n":
            return None
        width, height = struct.unpack(">II", header[16:24])
        return int(width), int(height)
    except OSError:
        return None


def _frame_data_uri(run_dir: Path, step: PrvStep) -> Optional[str]:
    if not step.frame_relpath:
        return None
    frame_path = run_dir / step.frame_relpath
    if not frame_path.exists():
        return None
    try:
        encoded = base64.b64encode(frame_path.read_bytes()).decode("ascii")
    except OSError:
        return None
    return f"data:image/png;base64,{encoded}"


def _bbox_overlay_html(step: PrvStep, frame_size: Optional[tuple[int, int]]) -> str:
    if step.bbox is None:
        return ""
    bbox = step.bbox
    if frame_size is not None and frame_size[0] > 0 and frame_size[1] > 0:
        left = bbox.x / frame_size[0] * 100.0
        top = bbox.y / frame_size[1] * 100.0
        width = bbox.width / frame_size[0] * 100.0
        height = bbox.height / frame_size[1] * 100.0
        style = (
            f"left:{left:.4f}%;top:{top:.4f}%;width:{width:.4f}%;height:{height:.4f}%"
        )
    else:
        style = (
            f"left:{bbox.x}px;top:{bbox.y}px;"
            f"width:{bbox.width}px;height:{bbox.height}px"
        )
    label = html.escape(step.target_label or "")
    return (
        f'<div class="bbox" style="{html.escape(style, quote=True)}">'
        f'<span class="bbox-label">{label}</span></div>'
    )


def render_replay_html(manifest: PrvManifest, steps: list[PrvStep], run_dir: Path) -> str:
    """Render a self-contained offline replay page with escaped user strings."""
    title = html.escape(manifest.title or manifest.run_id)
    kind = html.escape(manifest.kind)
    sections: list[str] = []
    buttons: list[str] = []
    for position, step in enumerate(steps):
        size = None
        if step.frame_relpath:
            size = _png_dimensions(run_dir / step.frame_relpath)
        data_uri = _frame_data_uri(run_dir, step)
        if data_uri:
            frame_html = (
                f'<img alt="step {step.step_index}" src="{html.escape(data_uri, quote=True)}">'
            )
        else:
            frame_html = '<div class="no-frame">No frame</div>'
        overlay = _bbox_overlay_html(step, size)
        caption = html.escape(step.caption or "")
        narration = html.escape(step.narration or "")
        target = html.escape(step.target_label or "")
        action = html.escape(step.action or "")
        verify = html.escape(step.verify_status or "")
        display = "block" if position == 0 else "none"
        sections.append(
            f'<section class="step" data-step-index="{step.step_index}" style="display:{display}">'
            f'<div class="frame-wrap">{frame_html}{overlay}</div>'
            f'<p class="caption">{caption}</p>'
            f'<p class="narration">{narration}</p>'
            f'<p class="meta">Step {step.step_index} &middot; {action} &middot; {target} &middot; {verify}</p>'
            f"</section>"
        )
        buttons.append(
            f'<button type="button" data-goto="{position}">'
            f"{html.escape(str(step.step_index))}: {caption}</button>"
        )
    buttons_html = "\n".join(buttons)
    sections_html = "\n".join(sections)
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en"><head><meta charset="utf-8">'
        f"<title>{title}</title>"
        "<style>"
        "body{font-family:system-ui,sans-serif;margin:24px;background:#111;color:#eee}"
        ".step{max-width:960px;margin:0 auto}"
        ".frame-wrap{position:relative;display:inline-block;max-width:100%}"
        ".frame-wrap img{max-width:100%;display:block}"
        ".bbox{position:absolute;border:3px solid #22ff88;border-radius:6px;pointer-events:none}"
        ".bbox-label{position:absolute;top:-22px;left:0;background:#22ff88;color:#111;"
        "padding:1px 6px;border-radius:4px;font-size:12px;white-space:nowrap}"
        ".caption{font-size:18px}.narration{color:#ccc}.meta{color:#888;font-size:13px}"
        ".nav{margin:12px 0}.nav button{margin:2px}"
        ".no-frame{padding:40px;background:#222}"
        "</style></head><body>"
        f"<h1>{title}</h1><p>Kind: {kind}</p>"
        f'<div class="nav">{buttons_html}</div>'
        f"{sections_html}"
        "<script>"
        "var steps=document.querySelectorAll('.step');"
        "function show(i){steps.forEach(function(s,j){s.style.display=(i===j?'block':'none');});}"
        "document.querySelectorAll('[data-goto]').forEach(function(b){"
        "b.addEventListener('click',function(){show(parseInt(b.getAttribute('data-goto'),10));});});"
        "</script></body></html>\n"
    )


class PrvComposer:
    """Compose a PRV run into replay.html and, when possible, output.mp4."""

    def __init__(self, store: Optional[PrvRunStore] = None) -> None:
        self.store = store or PrvRunStore()

    def compose(
        self,
        run_dir: Path,
        *,
        prefer_ffmpeg: bool = True,
        ffmpeg_bin: Optional[str] = None,
    ) -> ComposeResult:
        run_dir = Path(run_dir)
        manifest_path = run_dir / "manifest.json"
        if not manifest_path.exists():
            return ComposeResult(
                ok=False, error="manifest_not_found", run_dir=run_dir, step_count=0
            )
        try:
            manifest = PrvManifest.from_dict(
                json.loads(manifest_path.read_text(encoding="utf-8"))
            )
        except (ValueError, KeyError, json.JSONDecodeError) as exc:
            return ComposeResult(
                ok=False, error=f"invalid_manifest: {exc}", run_dir=run_dir, step_count=0
            )
        steps = self.store.read_steps(run_dir)
        if not steps:
            return ComposeResult(
                ok=False, error="no_steps", run_dir=run_dir, step_count=0
            )

        # Always produce the offline replay page first.
        replay_html = render_replay_html(manifest, steps, run_dir)
        replay_path = run_dir / "replay.html"
        replay_path.write_text(replay_html, encoding="utf-8")
        manifest.replay_html_relpath = "replay.html"
        manifest.step_count = len(steps)

        resolved_ffmpeg, degrade_reason = self._resolve_ffmpeg(
            prefer_ffmpeg=prefer_ffmpeg, ffmpeg_bin=ffmpeg_bin
        )
        if resolved_ffmpeg is None:
            manifest.status = "degraded"
            manifest.video_relpath = None
            self.store.save_manifest(run_dir, manifest)
            return ComposeResult(
                ok=True,
                degraded=True,
                degrade_reason=degrade_reason or "ffmpeg_not_found",
                video_path=None,
                replay_html_path=replay_path,
                error=None,
                run_dir=run_dir,
                step_count=len(steps),
            )

        video_path = run_dir / "output.mp4"
        success, failure_reason = self._render_mp4(
            resolved_ffmpeg, run_dir, steps, video_path
        )
        if success:
            manifest.status = "composed"
            manifest.video_relpath = "output.mp4"
            if manifest.completed_at_ms is None:
                manifest.completed_at_ms = int(time.time() * 1000)
            self.store.save_manifest(run_dir, manifest)
            return ComposeResult(
                ok=True,
                degraded=False,
                degrade_reason=None,
                video_path=video_path,
                replay_html_path=replay_path,
                error=None,
                run_dir=run_dir,
                step_count=len(steps),
            )

        manifest.status = "degraded"
        manifest.video_relpath = None
        self.store.save_manifest(run_dir, manifest)
        return ComposeResult(
            ok=True,
            degraded=True,
            degrade_reason=failure_reason or "ffmpeg_failed",
            video_path=None,
            replay_html_path=replay_path,
            error=None,
            run_dir=run_dir,
            step_count=len(steps),
        )

    # Compatibility alias.
    compose_run = compose

    @staticmethod
    def _resolve_ffmpeg(
        *, prefer_ffmpeg: bool, ffmpeg_bin: Optional[str]
    ) -> tuple[Optional[str], Optional[str]]:
        if not prefer_ffmpeg:
            return None, "ffmpeg_disabled"
        if ffmpeg_bin is not None:
            candidate = Path(ffmpeg_bin)
            if candidate.is_file() and candidate.exists():
                return str(candidate), None
            found = shutil.which(ffmpeg_bin)
            if found:
                return found, None
            return None, "ffmpeg_not_found"
        found = shutil.which("ffmpeg")
        if found:
            return found, None
        return None, "ffmpeg_not_found"

    @staticmethod
    def _render_mp4(
        ffmpeg_bin: str,
        run_dir: Path,
        steps: list[PrvStep],
        output_path: Path,
    ) -> tuple[bool, Optional[str]]:
        inputs: list[PrvStep] = []
        for step in steps:
            if not step.frame_relpath:
                continue
            frame_path = run_dir / step.frame_relpath
            if frame_path.exists() and frame_path.stat().st_size > 0:
                inputs.append(step)
        if not inputs:
            return False, "no_frames"

        with tempfile.TemporaryDirectory(prefix="prv_ffmpeg_") as tmp:
            tmp_dir = Path(tmp)
            # Copy frames to stable names to avoid odd characters in paths.
            copied: list[Path] = []
            for index, step in enumerate(inputs):
                source = run_dir / str(step.frame_relpath)
                target = tmp_dir / f"frame_{index:04d}.png"
                shutil.copyfile(source, target)
                copied.append(target)

            command: list[str] = [ffmpeg_bin, "-y"]
            for index, step in enumerate(inputs):
                duration_s = max(0.5, float(step.duration_ms or 2000) / 1000.0)
                command.extend(
                    [
                        "-loop",
                        "1",
                        "-t",
                        f"{duration_s:.3f}",
                        "-framerate",
                        "25",
                        "-i",
                        str(copied[index]),
                    ]
                )
            filter_parts: list[str] = []
            labels: list[str] = []
            for index, step in enumerate(inputs):
                label = f"v{index}"
                labels.append(f"[{label}]")
                chain = f"[{index}:v]scale=trunc(iw/2)*2:trunc(ih/2)*2"
                if step.bbox is not None and step.bbox.width > 0 and step.bbox.height > 0:
                    bbox = step.bbox
                    chain += (
                        f",drawbox=x={bbox.x}:y={bbox.y}:w={bbox.width}:h={bbox.height}"
                        f":color=lime@0.9:t=4"
                    )
                chain += f"[{label}]"
                filter_parts.append(chain)
            if len(inputs) == 1:
                filter_parts.append(f"[v0]null[vout]")
            else:
                filter_parts.append(
                    "".join(labels) + f"concat=n={len(inputs)}:v=1:a=0[vout]"
                )
            command.extend(
                [
                    "-filter_complex",
                    ";".join(filter_parts),
                    "-map",
                    "[vout]",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-r",
                    "25",
                    str(output_path),
                ]
            )
            try:
                completed = subprocess.run(
                    command,
                    capture_output=True,
                    text=True,
                    timeout=120,
                    check=False,
                )
            except (OSError, subprocess.TimeoutExpired):
                return False, "ffmpeg_failed"
            if completed.returncode != 0:
                return False, "ffmpeg_failed"
            if not output_path.exists() or output_path.stat().st_size == 0:
                return False, "ffmpeg_failed"
            return True, None
