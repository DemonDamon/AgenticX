"""Filesystem store for PRV and acceptance runs.

Author: Damon Li
"""

from __future__ import annotations

import json
import re
import shutil
import time
from pathlib import Path
from typing import Optional

from agenticx.studio.path_guard import safe_join_under
from agenticx.tools.prv.models import PrvManifest, PrvStep

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")


def validate_prv_id(value: str, name: str) -> str:
    """Validate a session or run identifier against path traversal."""
    if not isinstance(value, str) or not value:
        raise ValueError(f"{name} must be a non-empty string")
    if ".." in value or "/" in value or "\\" in value or "\x00" in value:
        raise ValueError(f"{name} contains forbidden path characters")
    if not _SAFE_ID_RE.match(value):
        raise ValueError(f"{name} contains forbidden path characters")
    return value


def default_prv_root() -> Path:
    return Path.home() / ".agenticx" / "prv"


class PrvRunStore:
    """Create, append, load and list PRV runs under a root directory."""

    def __init__(self, root: Optional[Path] = None) -> None:
        self.root = Path(root) if root is not None else default_prv_root()

    def run_dir(self, session_id: str, run_id: str) -> Path:
        validate_prv_id(session_id, "session_id")
        validate_prv_id(run_id, "run_id")
        resolved_root = self.root.resolve()
        # safe_join_under is lexical; resolve afterwards to reject symlink escapes.
        candidate = safe_join_under(resolved_root, session_id, run_id).resolve()
        if resolved_root not in candidate.parents:
            raise ValueError("run path escapes prv root")
        return candidate

    # Allow callers to use either name.
    def get_run_dir(self, session_id: str, run_id: str) -> Path:
        return self.run_dir(session_id, run_id)

    def create_run(
        self,
        session_id: str,
        run_id: str,
        kind: str = "prv",
        title: str = "",
        baseline_run_id: Optional[str] = None,
    ) -> PrvManifest:
        validate_prv_id(session_id, "session_id")
        validate_prv_id(run_id, "run_id")
        if baseline_run_id is not None:
            validate_prv_id(baseline_run_id, "baseline_run_id")
        directory = self.run_dir(session_id, run_id)
        (directory / "frames").mkdir(parents=True, exist_ok=True)
        manifest = PrvManifest(
            run_id=run_id,
            session_id=session_id,
            kind=kind,
            title=title,
            baseline_run_id=baseline_run_id,
            created_at_ms=int(time.time() * 1000),
            completed_at_ms=None,
            status="recording",
            step_count=0,
            video_relpath=None,
            replay_html_relpath=None,
        )
        self.save_manifest(directory, manifest)
        # Ensure an (empty) steps log exists for callers that probe it.
        steps_path = directory / "steps.jsonl"
        if not steps_path.exists():
            steps_path.write_text("", encoding="utf-8")
        return manifest

    # Alias matching create-or-reset semantics used by some callers.
    create_or_reset = create_run

    def save_manifest(self, run_dir: Path, manifest: PrvManifest) -> Path:
        run_dir = Path(run_dir)
        run_dir.mkdir(parents=True, exist_ok=True)
        path = run_dir / "manifest.json"
        path.write_text(
            json.dumps(manifest.to_dict(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        return path

    def load_manifest(self, session_id: str, run_id: str) -> PrvManifest:
        return self.read_manifest(self.run_dir(session_id, run_id))

    def read_manifest(self, run_dir: Path) -> PrvManifest:
        path = Path(run_dir) / "manifest.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        return PrvManifest.from_dict(data)

    # Compatibility alias.
    load_run_manifest = read_manifest

    def append_step(
        self,
        session_id: str,
        run_id: str,
        step: PrvStep,
        frame_bytes: Optional[bytes] = None,
    ) -> PrvStep:
        directory = self.run_dir(session_id, run_id)
        return self.append_step_to_dir(directory, step, frame_bytes=frame_bytes)

    def append_step_to_dir(
        self,
        run_dir: Path,
        step: PrvStep,
        frame_bytes: Optional[bytes] = None,
    ) -> PrvStep:
        run_dir = Path(run_dir)
        (run_dir / "frames").mkdir(parents=True, exist_ok=True)
        if frame_bytes is not None:
            relpath = f"frames/step_{step.step_index:04d}.png"
            frame_path = run_dir / relpath
            frame_path.parent.mkdir(parents=True, exist_ok=True)
            frame_path.write_bytes(frame_bytes)
            step.frame_relpath = relpath
        steps_path = run_dir / "steps.jsonl"
        with steps_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(step.to_dict(), ensure_ascii=False) + "\n")
        # Keep manifest step_count in sync with persisted steps.
        try:
            manifest = self.read_manifest(run_dir)
        except (FileNotFoundError, KeyError, ValueError, json.JSONDecodeError):
            manifest = None
        if manifest is not None:
            manifest.step_count = len(self.read_steps(run_dir))
            self.save_manifest(run_dir, manifest)
        return step

    def record_step(
        self,
        session_id: str,
        run_id: str,
        step: PrvStep,
        frame_bytes: Optional[bytes] = None,
    ) -> PrvStep:
        return self.append_step(session_id, run_id, step, frame_bytes=frame_bytes)

    def read_steps(self, run_dir: Path) -> list[PrvStep]:
        path = Path(run_dir) / "steps.jsonl"
        if not path.exists():
            return []
        steps: list[PrvStep] = []
        for line in path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            steps.append(PrvStep.from_dict(json.loads(stripped)))
        steps.sort(key=lambda item: item.step_index)
        return steps

    def load_steps(self, session_id: str, run_id: str) -> list[PrvStep]:
        return self.read_steps(self.run_dir(session_id, run_id))

    # Compatibility alias.
    load_steps_for_dir = read_steps

    def list_runs(self, session_id: Optional[str] = None) -> list[PrvManifest]:
        manifests: list[PrvManifest] = []
        if session_id is not None:
            validate_prv_id(session_id, "session_id")
            bases = [safe_join_under(self.root, session_id)]
        else:
            bases = [self.root]
            if self.root.exists():
                bases = [p for p in sorted(self.root.iterdir()) if p.is_dir()]
        for base in bases:
            if not base.exists():
                continue
            for manifest_path in sorted(base.glob("*" + "/manifest.json")):
                try:
                    manifests.append(
                        PrvManifest.from_dict(
                            json.loads(manifest_path.read_text(encoding="utf-8"))
                        )
                    )
                except (ValueError, KeyError, json.JSONDecodeError, OSError):
                    continue
        manifests.sort(key=lambda m: (m.session_id, m.run_id))
        return manifests

    def list_run_ids(self, session_id: str) -> list[str]:
        return [manifest.run_id for manifest in self.list_runs(session_id)]

    def update_run_title(
        self,
        session_id: str,
        run_id: str,
        title: str,
    ) -> PrvManifest:
        """Update the persisted title of a PRV or acceptance run."""
        directory = self.run_dir(session_id, run_id)
        if not (directory / "manifest.json").exists():
            raise FileNotFoundError(f"run not found: {run_id}")
        manifest = self.read_manifest(directory)
        manifest.title = str(title or "").strip()
        self.save_manifest(directory, manifest)
        return manifest

    def delete_run(self, session_id: str, run_id: str) -> bool:
        """Delete a run directory safely inside the PRV root."""
        directory = self.run_dir(session_id, run_id)
        if not directory.exists():
            return False
        shutil.rmtree(directory)
        return True
