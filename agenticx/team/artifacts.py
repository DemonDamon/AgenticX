"""Team artifact space: registration, deduplication, versioning and index I/O.

Artifacts of a team live under ``<teams root>/<team_id>/artifacts/`` with an
``index.json`` listing every record (C-06). Registering the same path with the
same content returns the existing record; changed content bumps the version.

Author: Damon Li
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import uuid
from dataclasses import asdict, dataclass, fields
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Union

ARTIFACTS_DIR_NAME = "artifacts"
ARTIFACT_INDEX_FILE = "index.json"
SOURCE_KINDS = frozenset({"session", "flow_run", "upload"})
ARTIFACT_MIME_BY_SUFFIX = {
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".json": "application/json",
    ".csv": "text/csv",
}


class ArtifactPathError(ValueError):
    code = "flow_artifact_path_invalid"


class ArtifactStorageCorruptError(ValueError):
    code = "flow_storage_corrupt"


@dataclass
class ArtifactRecord:
    team_id: str
    artifact_id: str
    path: str
    title: str
    mime: str
    digest: str
    version: int
    source_kind: str
    source_run: str
    source_member: str
    created_at: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ArtifactRecord":
        return cls(**{field.name: data[field.name] for field in fields(cls)})


def validate_artifact_path(path: str) -> None:
    """Require a relative path whose segments are all non-empty and neither ``.`` nor ``..``."""
    if (
        not isinstance(path, str)
        or path == ""
        or path.startswith("/")
        or "\\" in path
        or any(segment in ("", ".", "..") for segment in path.split("/"))
    ):
        raise ArtifactPathError(f"非法的产物路径：{str(path)[:200]}")


def guess_mime(path: str) -> str:
    suffix = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    return ARTIFACT_MIME_BY_SUFFIX.get(f".{suffix}", "text/plain")


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    tmp_path = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp_path.write_bytes(data)
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


class ArtifactRegistry:
    """Registers artifacts per team; ``root`` is the teams root (same as ``TeamRegistry.root``)."""

    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        self._lock = threading.Lock()

    def register_artifact(
        self,
        team_id: str,
        *,
        path: str,
        title: str,
        content: Union[str, bytes],
        source_kind: str,
        source_run: str = "",
        source_member: str = "",
    ) -> ArtifactRecord:
        if source_kind not in SOURCE_KINDS:
            raise ValueError("source_kind must be session, flow_run or upload")
        validate_artifact_path(path)
        data = content.encode("utf-8") if isinstance(content, str) else content
        digest = hashlib.sha256(data).hexdigest()
        with self._lock:
            records = self._read_index(team_id)
            same_path = [record for record in records if record.path == path]
            for record in same_path:
                if record.digest == digest:
                    return record
            record = ArtifactRecord(
                team_id=team_id,
                artifact_id=uuid.uuid4().hex[:12],
                path=path,
                title=title,
                mime=guess_mime(path),
                digest=digest,
                version=max([item.version for item in same_path], default=0) + 1,
                source_kind=source_kind,
                source_run=source_run,
                source_member=source_member,
                created_at=datetime.now(timezone.utc).isoformat(),
            )
            target = self._artifacts_dir(team_id).joinpath(*path.split("/"))
            target.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write_bytes(target, data)
            payload = {"artifacts": [item.to_dict() for item in records + [record]]}
            _atomic_write_bytes(self._index_path(team_id), json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"))
        return record

    def list_artifacts(self, team_id: str) -> List[ArtifactRecord]:
        with self._lock:
            return list(self._read_index(team_id))

    def _artifacts_dir(self, team_id: str) -> Path:
        return self.root / team_id / ARTIFACTS_DIR_NAME

    def _index_path(self, team_id: str) -> Path:
        return self._artifacts_dir(team_id) / ARTIFACT_INDEX_FILE

    def _read_index(self, team_id: str) -> List[ArtifactRecord]:
        index_path = self._index_path(team_id)
        if not index_path.exists():
            return []
        try:
            data = json.loads(index_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ArtifactStorageCorruptError(f"产物索引文件无法读取：{index_path}") from exc
        items = data.get("artifacts") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise ArtifactStorageCorruptError(f"产物索引文件无法读取：{index_path}")
        records: List[ArtifactRecord] = []
        for item in items:
            if not isinstance(item, dict) or any(field.name not in item for field in fields(ArtifactRecord)):
                raise ArtifactStorageCorruptError(f"产物索引文件无法读取：{index_path}")
            records.append(ArtifactRecord.from_dict(item))
        return records
