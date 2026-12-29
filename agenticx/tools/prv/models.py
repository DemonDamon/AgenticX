"""Data models for the PRV and acceptance recording engine.

Author: Damon Li
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Optional

PRV_KINDS = ("prv", "acceptance")
PRV_STATUSES = ("recording", "stopped", "composed", "degraded")
COMPARE_STATUSES = ("matched", "drifted", "failed", "missing", "extra")
OVERALL_STATUSES = ("passed", "failed")

PrvKind = Literal["prv", "acceptance"]
PrvStatus = Literal["recording", "stopped", "composed", "degraded"]
CompareStatus = Literal["matched", "drifted", "failed", "missing", "extra"]
OverallStatus = Literal["passed", "failed"]


def _require_int(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer")
    return value


@dataclass
class BBox:
    """Axis-aligned bounding box in frame pixel coordinates."""

    x: int
    y: int
    width: int
    height: int

    def __post_init__(self) -> None:
        _require_int(self.x, "x")
        _require_int(self.y, "y")
        _require_int(self.width, "width")
        _require_int(self.height, "height")
        if self.width < 0 or self.height < 0:
            raise ValueError("bbox width and height must be >= 0")

    def to_dict(self) -> dict[str, int]:
        return {"x": self.x, "y": self.y, "width": self.width, "height": self.height}

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "BBox":
        return cls(
            x=_require_int(data["x"], "x"),
            y=_require_int(data["y"], "y"),
            width=_require_int(data["width"], "width"),
            height=_require_int(data["height"], "height"),
        )


@dataclass
class PrvStep:
    """One recorded step in a PRV or acceptance run."""

    step_index: int
    timestamp_ms: int
    action: str
    target_label: str = ""
    selector_hint: Optional[str] = None
    bbox: Optional[BBox] = None
    narration: str = ""
    caption: str = ""
    frame_relpath: Optional[str] = None
    verify_status: str = "confirmed"
    generation_id: int = 0
    duration_ms: int = 2000

    def __post_init__(self) -> None:
        _require_int(self.step_index, "step_index")
        _require_int(self.timestamp_ms, "timestamp_ms")
        _require_int(self.generation_id, "generation_id")
        _require_int(self.duration_ms, "duration_ms")
        if self.bbox is not None and isinstance(self.bbox, dict):
            self.bbox = BBox.from_dict(self.bbox)  # type: ignore[arg-type]

    def to_dict(self) -> dict[str, Any]:
        return {
            "step_index": self.step_index,
            "timestamp_ms": self.timestamp_ms,
            "action": self.action,
            "target_label": self.target_label,
            "selector_hint": self.selector_hint,
            "bbox": self.bbox.to_dict() if self.bbox is not None else None,
            "narration": self.narration,
            "caption": self.caption,
            "frame_relpath": self.frame_relpath,
            "verify_status": self.verify_status,
            "generation_id": self.generation_id,
            "duration_ms": self.duration_ms,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PrvStep":
        bbox_data = data.get("bbox")
        bbox = BBox.from_dict(bbox_data) if isinstance(bbox_data, dict) else None
        return cls(
            step_index=_require_int(data["step_index"], "step_index"),
            timestamp_ms=_require_int(data["timestamp_ms"], "timestamp_ms"),
            action=str(data.get("action", "")),
            target_label=str(data.get("target_label", "") or ""),
            selector_hint=data.get("selector_hint"),
            bbox=bbox,
            narration=str(data.get("narration", "") or ""),
            caption=str(data.get("caption", "") or ""),
            frame_relpath=data.get("frame_relpath"),
            verify_status=str(data.get("verify_status", "confirmed") or "confirmed"),
            generation_id=_require_int(data.get("generation_id", 0), "generation_id"),
            duration_ms=_require_int(data.get("duration_ms", 2000), "duration_ms"),
        )


@dataclass
class PrvManifest:
    """Run-level metadata persisted as manifest.json."""

    run_id: str
    session_id: str
    kind: str
    title: str = ""
    schema_version: str = "1.0"
    baseline_run_id: Optional[str] = None
    created_at_ms: int = 0
    completed_at_ms: Optional[int] = None
    status: str = "recording"
    step_count: int = 0
    video_relpath: Optional[str] = None
    replay_html_relpath: Optional[str] = None

    def __post_init__(self) -> None:
        if self.kind not in PRV_KINDS:
            raise ValueError(f"kind must be one of {PRV_KINDS}")
        if self.status not in PRV_STATUSES:
            raise ValueError(f"status must be one of {PRV_STATUSES}")
        _require_int(self.step_count, "step_count")
        _require_int(self.created_at_ms, "created_at_ms")
        if self.completed_at_ms is not None:
            _require_int(self.completed_at_ms, "completed_at_ms")

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "run_id": self.run_id,
            "session_id": self.session_id,
            "kind": self.kind,
            "title": self.title,
            "baseline_run_id": self.baseline_run_id,
            "created_at_ms": self.created_at_ms,
            "completed_at_ms": self.completed_at_ms,
            "status": self.status,
            "step_count": self.step_count,
            "video_relpath": self.video_relpath,
            "replay_html_relpath": self.replay_html_relpath,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PrvManifest":
        return cls(
            schema_version=str(data.get("schema_version", "1.0")),
            run_id=str(data["run_id"]),
            session_id=str(data["session_id"]),
            kind=str(data["kind"]),
            title=str(data.get("title", "") or ""),
            baseline_run_id=data.get("baseline_run_id"),
            created_at_ms=_require_int(data.get("created_at_ms", 0), "created_at_ms"),
            completed_at_ms=data.get("completed_at_ms"),
            status=str(data.get("status", "recording")),
            step_count=_require_int(data.get("step_count", 0), "step_count"),
            video_relpath=data.get("video_relpath"),
            replay_html_relpath=data.get("replay_html_relpath"),
        )


@dataclass
class ComposeResult:
    """Result of a PrvComposer.compose call."""

    ok: bool
    degraded: bool = False
    degrade_reason: Optional[str] = None
    video_path: Optional[Path] = None
    replay_html_path: Optional[Path] = None
    error: Optional[str] = None
    run_dir: Optional[Path] = None
    step_count: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "degraded": self.degraded,
            "degrade_reason": self.degrade_reason,
            "video_path": str(self.video_path) if self.video_path else None,
            "replay_html_path": str(self.replay_html_path) if self.replay_html_path else None,
            "error": self.error,
            "run_dir": str(self.run_dir) if self.run_dir else None,
            "step_count": self.step_count,
        }


@dataclass
class StepCompareItem:
    """Per-step comparison result between baseline and acceptance runs."""

    step_index: int
    status: str
    reason: str = ""
    baseline_action: Optional[str] = None
    acceptance_action: Optional[str] = None
    baseline_target_label: Optional[str] = None
    acceptance_target_label: Optional[str] = None
    baseline_verify_status: Optional[str] = None
    acceptance_verify_status: Optional[str] = None
    visual_diff: Optional[float] = None

    def __post_init__(self) -> None:
        if self.status not in COMPARE_STATUSES:
            raise ValueError(f"status must be one of {COMPARE_STATUSES}")

    def to_dict(self) -> dict[str, Any]:
        return {
            "step_index": self.step_index,
            "status": self.status,
            "reason": self.reason,
            "baseline_action": self.baseline_action,
            "acceptance_action": self.acceptance_action,
            "baseline_target_label": self.baseline_target_label,
            "acceptance_target_label": self.acceptance_target_label,
            "baseline_verify_status": self.baseline_verify_status,
            "acceptance_verify_status": self.acceptance_verify_status,
            "visual_diff": self.visual_diff,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "StepCompareItem":
        return cls(
            step_index=_require_int(data["step_index"], "step_index"),
            status=str(data["status"]),
            reason=str(data.get("reason", "") or ""),
            baseline_action=data.get("baseline_action"),
            acceptance_action=data.get("acceptance_action"),
            baseline_target_label=data.get("baseline_target_label"),
            acceptance_target_label=data.get("acceptance_target_label"),
            baseline_verify_status=data.get("baseline_verify_status"),
            acceptance_verify_status=data.get("acceptance_verify_status"),
            visual_diff=data.get("visual_diff"),
        )


@dataclass
class CompareReport:
    """Aggregate PRV vs acceptance comparison report."""

    baseline_run_id: str
    acceptance_run_id: str
    baseline_step_count: int
    acceptance_step_count: int
    matched_count: int
    pass_rate: float
    overall_status: str
    items: list[StepCompareItem] = field(default_factory=list)
    visual_diff_threshold: float = 0.15
    report_path: Optional[Path] = None
    html_path: Optional[Path] = None
    output_dir: Optional[Path] = None

    def __post_init__(self) -> None:
        if self.overall_status not in OVERALL_STATUSES:
            raise ValueError(f"overall_status must be one of {OVERALL_STATUSES}")

    def to_dict(self) -> dict[str, Any]:
        return {
            "baseline_run_id": self.baseline_run_id,
            "acceptance_run_id": self.acceptance_run_id,
            "prv_run_id": self.baseline_run_id,
            "baseline_step_count": self.baseline_step_count,
            "acceptance_step_count": self.acceptance_step_count,
            "matched_count": self.matched_count,
            "pass_rate": self.pass_rate,
            "overall_status": self.overall_status,
            "visual_diff_threshold": self.visual_diff_threshold,
            "items": [item.to_dict() for item in self.items],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CompareReport":
        return cls(
            baseline_run_id=str(data.get("baseline_run_id") or data.get("prv_run_id", "")),
            acceptance_run_id=str(data.get("acceptance_run_id", "")),
            baseline_step_count=_require_int(data.get("baseline_step_count", 0), "baseline_step_count"),
            acceptance_step_count=_require_int(data.get("acceptance_step_count", 0), "acceptance_step_count"),
            matched_count=_require_int(data.get("matched_count", 0), "matched_count"),
            pass_rate=float(data.get("pass_rate", 0.0)),
            overall_status=str(data.get("overall_status", "failed")),
            items=[StepCompareItem.from_dict(item) for item in data.get("items", [])],
            visual_diff_threshold=float(data.get("visual_diff_threshold", 0.15)),
        )
