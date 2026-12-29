"""REST handlers for PRV recording runs.

Author: Damon Li
"""

from __future__ import annotations

import base64
import binascii
import logging
import os
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import Header, HTTPException
from fastapi.responses import FileResponse

from agenticx.tools.prv.comparator import PrvAcceptanceComparator
from agenticx.tools.prv.composer import PrvComposer
from agenticx.tools.prv.models import PrvManifest, PrvStep
from agenticx.tools.prv.store import PrvRunStore, validate_prv_id

logger = logging.getLogger("agenticx.studio.prv_routes")

_ARTIFACTS: dict[str, tuple[str, str]] = {
    "video": ("output.mp4", "video/mp4"),
    "replay": ("replay.html", "text/html"),
    "compare_html": ("compare.html", "text/html"),
    "compare_json": ("compare_report.json", "application/json"),
}


def register_prv_routes(
    app: Any,
    check_token: Callable[[str | None], None],
    store_root: Optional[Path | str] = None,
) -> None:
    """Attach /api/prv/* routes to the Studio FastAPI app."""
    root_value: Optional[Path | str] = store_root
    if root_value is None:
        env_root = os.environ.get("AGX_PRV_ROOT")
        root_value = env_root or None
    store = PrvRunStore(root=Path(root_value) if root_value else None)
    composer = PrvComposer(store=store)
    comparator = PrvAcceptanceComparator(store=store)

    def _resolve_run(
        session_id: Optional[str], run_id: str
    ) -> tuple[Path, PrvManifest]:
        try:
            validate_prv_id(run_id, "run_id")
            if session_id:
                validate_prv_id(session_id, "session_id")
                directory = store.run_dir(session_id, run_id)
                if not (directory / "manifest.json").exists():
                    raise HTTPException(status_code=404, detail="run not found")
                return directory, store.read_manifest(directory)
            for manifest in store.list_runs():
                if manifest.run_id == run_id:
                    directory = store.run_dir(manifest.session_id, manifest.run_id)
                    return directory, manifest
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        raise HTTPException(status_code=404, detail="run not found")

    def _decode_frame(value: Any) -> Optional[bytes]:
        if value is None:
            return None
        text = str(value).strip()
        if not text:
            return None
        if text.startswith("data:"):
            _, _, text = text.partition(",")
        try:
            return base64.b64decode(text, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise HTTPException(
                status_code=400, detail=f"invalid frame_b64: {exc}"
            ) from exc

    def _build_step(payload: dict[str, Any], existing_count: int) -> PrvStep:
        try:
            return PrvStep(
                step_index=int(payload.get("step_index") or existing_count + 1),
                timestamp_ms=int(
                    payload.get("timestamp_ms")
                    if payload.get("timestamp_ms") is not None
                    else int(time.time() * 1000)
                ),
                action=str(payload.get("action", "") or ""),
                target_label=str(payload.get("target_label", "") or ""),
                selector_hint=payload.get("selector_hint"),
                bbox=payload.get("bbox"),
                narration=str(payload.get("narration", "") or ""),
                caption=str(payload.get("caption", "") or ""),
                verify_status=str(
                    payload.get("verify_status", "confirmed") or "confirmed"
                ),
                generation_id=int(payload.get("generation_id") or 0),
                duration_ms=int(payload.get("duration_ms") or 2000),
            )
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/prv/runs")
    async def create_prv_run(
        payload: dict,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        session_id = str(payload.get("session_id") or "")
        run_id = str(payload.get("run_id") or "")
        if not run_id:
            run_id = f"prv_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
        try:
            manifest = store.create_run(
                session_id=session_id,
                run_id=run_id,
                kind=str(payload.get("kind") or "prv"),
                title=str(payload.get("title", "") or ""),
                baseline_run_id=payload.get("baseline_run_id") or None,
            )
        except (ValueError, KeyError, TypeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True, "manifest": manifest.to_dict()}

    @app.get("/api/prv/runs")
    async def list_prv_runs(
        session_id: str | None = None,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            manifests = store.list_runs(session_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        # Compute chronological version numbers (v1, v2, ...) per (kind, series_key).
        chrono = sorted(manifests, key=lambda item: (item.created_at_ms, item.run_id))
        version_counters: dict[tuple[str, str], int] = {}
        version_by_key: dict[tuple[str, str], int] = {}
        for item in chrono:
            series = (item.title or "").strip() or item.kind
            group_key = (item.kind, series)
            next_ver = version_counters.get(group_key, 0) + 1
            version_counters[group_key] = next_ver
            version_by_key[(item.session_id, item.run_id)] = next_ver

        manifests.sort(key=lambda item: item.created_at_ms, reverse=True)
        rows = []
        for manifest in manifests:
            row = manifest.to_dict()
            directory = store.run_dir(manifest.session_id, manifest.run_id)
            row["version"] = version_by_key.get((manifest.session_id, manifest.run_id), 1)
            row["run_dir"] = str(directory)
            video_file = directory / (manifest.video_relpath or "output.mp4")
            replay_file = directory / (manifest.replay_html_relpath or "replay.html")
            row["video_path"] = str(video_file) if video_file.is_file() else None
            row["replay_html_path"] = str(replay_file) if replay_file.is_file() else None
            rows.append(row)
        return {
            "ok": True,
            "runs": rows,
            "count": len(rows),
        }

    @app.patch("/api/prv/runs/{run_id}")
    async def patch_prv_run(
        run_id: str,
        payload: dict,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        session_id = payload.get("session_id")
        directory, manifest = _resolve_run(session_id, run_id)
        if "title" in payload:
            manifest.title = str(payload.get("title") or "").strip()
            store.save_manifest(directory, manifest)
        return {"ok": True, "manifest": manifest.to_dict()}

    @app.delete("/api/prv/runs/{run_id}")
    async def delete_prv_run(
        run_id: str,
        session_id: str | None = None,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        _directory, manifest = _resolve_run(session_id, run_id)
        deleted = store.delete_run(manifest.session_id, manifest.run_id)
        return {"ok": bool(deleted), "deleted": manifest.run_id}

    @app.get("/api/prv/runs/{run_id}")
    async def get_prv_run(
        run_id: str,
        session_id: str | None = None,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        run_dir, manifest = _resolve_run(session_id, run_id)
        steps = store.read_steps(run_dir)
        return {
            "ok": True,
            "manifest": manifest.to_dict(),
            "steps": [step.to_dict() for step in steps],
        }

    @app.post("/api/prv/runs/{run_id}/steps")
    async def append_prv_step(
        run_id: str,
        payload: dict,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        if not str(payload.get("action", "") or ""):
            raise HTTPException(status_code=400, detail="action is required")
        session_id = str(payload.get("session_id") or "") or None
        run_dir, _manifest = _resolve_run(session_id, run_id)
        frame_bytes = _decode_frame(payload.get("frame_b64"))
        steps = store.read_steps(run_dir)
        step = _build_step(payload, len(steps))
        store.append_step_to_dir(run_dir, step, frame_bytes=frame_bytes)
        manifest = store.read_manifest(run_dir)
        return {
            "ok": True,
            "step": step.to_dict(),
            "manifest": manifest.to_dict(),
        }

    @app.post("/api/prv/runs/{run_id}/stop")
    async def stop_prv_run(
        run_id: str,
        payload: dict | None = None,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        body: dict[str, Any] = payload or {}
        session_id = str(body.get("session_id") or "") or None
        run_dir, manifest = _resolve_run(session_id, run_id)
        if manifest.status == "recording":
            manifest.status = "stopped"
            manifest.completed_at_ms = int(time.time() * 1000)
            store.save_manifest(run_dir, manifest)
        return {"ok": True, "manifest": manifest.to_dict()}

    @app.post("/api/prv/runs/{run_id}/compose")
    async def compose_prv_run(
        run_id: str,
        payload: dict | None = None,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        body: dict[str, Any] = payload or {}
        session_id = str(body.get("session_id") or "") or None
        run_dir, _manifest = _resolve_run(session_id, run_id)
        prefer_ffmpeg = body.get("prefer_ffmpeg", True)
        result = composer.compose(run_dir, prefer_ffmpeg=bool(prefer_ffmpeg))
        if not result.ok:
            detail = result.error or "compose_failed"
            raise HTTPException(status_code=400, detail=detail)
        manifest = store.read_manifest(run_dir)
        return {
            "ok": True,
            "result": result.to_dict(),
            "manifest": manifest.to_dict(),
        }

    @app.post("/api/prv/compare")
    async def compare_prv_runs(
        payload: dict,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        prv_run_id = str(
            payload.get("prv_run_id") or payload.get("baseline_run_id") or ""
        )
        acceptance_run_id = str(payload.get("acceptance_run_id") or "")
        if not prv_run_id or not acceptance_run_id:
            raise HTTPException(
                status_code=400,
                detail="prv_run_id and acceptance_run_id are required",
            )
        shared_session = str(payload.get("session_id") or "") or None
        prv_session = str(payload.get("prv_session_id") or "") or shared_session
        acceptance_session = (
            str(payload.get("acceptance_session_id") or "") or shared_session
        )
        prv_dir, _prv_manifest = _resolve_run(prv_session, prv_run_id)
        acceptance_dir, _acc_manifest = _resolve_run(
            acceptance_session, acceptance_run_id
        )
        threshold_raw = payload.get("visual_diff_threshold", 0.15)
        try:
            threshold = (
                float(threshold_raw) if threshold_raw is not None else 0.15
            )
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        report = comparator.compare(
            prv_dir,
            acceptance_dir,
            output_dir=prv_dir,
            visual_diff_threshold=threshold,
        )
        return {
            "ok": True,
            "report": report.to_dict(),
            "compare_json_path": (
                str(report.report_path) if report.report_path else None
            ),
            "compare_html_path": str(report.html_path) if report.html_path else None,
        }

    @app.get("/api/prv/runs/{run_id}/artifact/{kind}")
    async def get_prv_artifact(
        run_id: str,
        kind: str,
        session_id: str | None = None,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> FileResponse:
        check_token(x_agx_desktop_token)
        artifact = _ARTIFACTS.get(kind)
        if artifact is None:
            raise HTTPException(status_code=400, detail=f"unknown artifact kind: {kind}")
        filename, media_type = artifact
        run_dir, _manifest = _resolve_run(session_id, run_id)
        path = run_dir / filename
        if not path.exists():
            raise HTTPException(status_code=404, detail="artifact not found")
        return FileResponse(path, media_type=media_type)
