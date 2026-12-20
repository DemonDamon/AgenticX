"""Team artifact space: registration, deduplication, versioning and index I/O.

Artifacts of a team live under ``<teams root>/<team_id>/artifacts/`` with an
``index.json`` listing every record (C-06). Registering the same path with the
same content returns the existing record; changed content bumps the version.

Author: Damon Li
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import threading
import uuid
from dataclasses import MISSING, asdict, dataclass, fields
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple, Union

from agenticx.studio.path_guard import safe_join_under

ARTIFACTS_DIR_NAME = "artifacts"
ARTIFACT_INDEX_FILE = "index.json"
# 单个路径段的 UTF-8 字节数上限：macOS APFS 与 Linux ext4 的文件名上限都是 255 字节。
ARTIFACT_SEGMENT_MAX_BYTES = 255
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
    # 会话来源的会话标识，独立于 source_run（source_run 只用于流程运行来源）。
    source_session: str = ""

    def to_dict(self) -> Dict[str, Any]:
        data = asdict(self)
        # source_session 是可选键：空串不落盘，非会话来源的索引条目保持原来的 11 个键。
        if not self.source_session:
            data.pop("source_session")
        return data

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ArtifactRecord":
        return cls(**{field.name: data[field.name] for field in fields(cls) if field.name in data})


def _is_utf8_encodable(text: str) -> bool:
    # 孤立代理字符编码不成 UTF-8：既写不进文件系统，也写不进索引文件。
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def validate_artifact_path(path: str) -> None:
    """Require a relative path whose segments are all non-empty and neither ``.`` nor ``..``.

    The index file name ``index.json`` is reserved: no caller may write content to it or
    below it. The path must also be usable as a file name: no NUL, no lone surrogate and no
    segment longer than ``ARTIFACT_SEGMENT_MAX_BYTES`` bytes.
    """
    if (
        not isinstance(path, str)
        or path == ""
        or path.startswith("/")
        or "\\" in path
        or any(segment in ("", ".", "..") for segment in path.split("/"))
    ):
        raise ArtifactPathError(f"非法的产物路径：{str(path)[:200]}")
    # 保留名看首段：index.json/x.md 会在产物目录里留下名为 index.json 的目录，同样要拒绝。
    # 大小写不敏感的文件系统上 Index.json 与它是同一个名字，所以不区分大小写比较。
    if path.split("/", 1)[0].lower() == ARTIFACT_INDEX_FILE:
        raise ArtifactPathError(
            f"非法的产物路径：{ARTIFACT_INDEX_FILE} 是产物索引的保留文件名，不能写入产物正文"
        )
    if "\x00" in path:
        raise ArtifactPathError("非法的产物路径：路径不能包含 NUL 字符")
    if not _is_utf8_encodable(path):
        raise ArtifactPathError("非法的产物路径：路径不能包含孤立代理字符")
    if max(len(segment.encode("utf-8")) for segment in path.split("/")) > ARTIFACT_SEGMENT_MAX_BYTES:
        raise ArtifactPathError(f"非法的产物路径：单个路径段不能超过 {ARTIFACT_SEGMENT_MAX_BYTES} 字节")


def guess_mime(path: str) -> str:
    suffix = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    return ARTIFACT_MIME_BY_SUFFIX.get(f".{suffix}", "text/plain")


def _contained_join(root: Path, relative: str) -> Path:
    """Join a validated relative path and prove it stays under ``root``.

    ``normpath`` plus the ``startswith(root + sep)`` check is the barrier that
    shows the result cannot escape ``root``. Segment rules stay with
    ``validate_artifact_path`` so a name like ``notes..md`` remains writable.
    """
    root_abs = os.path.abspath(str(root))
    joined = os.path.normpath(os.path.join(root_abs, *relative.split("/")))
    if not joined.startswith(root_abs + os.sep):
        raise ArtifactPathError("非法的产物路径：不能写到产物目录之外")
    return Path(joined)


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
        mime: str = "",
        source_session: str = "",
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
                mime=mime if mime else guess_mime(path),
                digest=digest,
                version=max([item.version for item in same_path], default=0) + 1,
                source_kind=source_kind,
                source_run=source_run,
                source_member=source_member,
                created_at=datetime.now(timezone.utc).isoformat(),
                source_session=source_session,
            )
            base = self._artifacts_dir(team_id)
            target = _contained_join(base, path)
            # 写入侧目录围栏：产物目录里若有指向外部的符号链接，父目录 resolve() 之后会落到产物根目录之外。
            # 先检查再建目录，否则 mkdir 本身就会在目录之外留下空目录。
            try:
                target.parent.resolve().relative_to(base.resolve())
            except ValueError:
                raise ArtifactPathError("非法的产物路径：不能写到产物目录之外") from None
            target.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write_bytes(target, data)
            payload = {"artifacts": [item.to_dict() for item in records + [record]]}
            _atomic_write_bytes(self._index_path(team_id), json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"))
        return record

    def list_artifacts(self, team_id: str) -> List[ArtifactRecord]:
        with self._lock:
            return list(self._read_index(team_id))

    def read_artifact_content(self, team_id: str, artifact_id: str) -> Tuple[ArtifactRecord, bytes]:
        with self._lock:
            record = find_artifact(self._read_index(team_id), artifact_id)
        try:
            validate_artifact_path(record.path)
        except ArtifactPathError as exc:
            raise ArtifactContentNotFoundError("artifact content not found") from exc
        base = self._artifacts_dir(team_id)
        try:
            target = _contained_join(base, record.path).resolve()
        except ArtifactPathError:
            raise ArtifactContentNotFoundError("artifact content not found") from None
        # 符号链接指向目录外时，resolve() 之后不再落在产物目录内。
        if not target.is_relative_to(base.resolve()):
            raise ArtifactContentNotFoundError("artifact content not found")
        try:
            data = target.read_bytes()
        except OSError as exc:
            raise ArtifactContentNotFoundError("artifact content not found") from exc
        if hashlib.sha256(data).hexdigest() != record.digest:
            raise ArtifactContentNotFoundError("artifact content not found")
        return record, data

    def _artifacts_dir(self, team_id: str) -> Path:
        try:
            return safe_join_under(self.root, team_id, ARTIFACTS_DIR_NAME)
        except ValueError as exc:
            raise ArtifactPathError("非法的产物路径：不能写到产物目录之外") from exc

    def _index_path(self, team_id: str) -> Path:
        try:
            return safe_join_under(self._artifacts_dir(team_id), ARTIFACT_INDEX_FILE)
        except ValueError as exc:
            raise ArtifactPathError("非法的产物路径：不能写到产物目录之外") from exc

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
        # 带默认值的字段（source_session）是可选键，旧索引里没有它时按默认值处理。
        required = [field for field in fields(ArtifactRecord) if field.default is MISSING]
        for item in items:
            if not isinstance(item, dict) or any(field.name not in item for field in required):
                raise ArtifactStorageCorruptError(f"产物索引文件无法读取：{index_path}")
            records.append(ArtifactRecord.from_dict(item))
        return records


ARTIFACT_CONTENT_MAX_BYTES = 512 * 1024
ARTIFACT_TITLE_MAX = 200
ARTIFACT_SOURCE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,200}$")
ARTIFACT_MIME_RE = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}$"
)
POST_SOURCE_KINDS = frozenset({"upload", "session"})
POST_PAYLOAD_KEYS = (
    "source_kind",
    "path",
    "title",
    "mime",
    "content",
    "content_base64",
    "source_session",
    "source_run",
    "source_member",
    "actor",
)
_VERSION_KEYS = (
    "artifact_id",
    "version",
    "digest",
    "source_kind",
    "source_run",
    "source_member",
    "created_at",
    "source_session",
)
# 解码前先按编码长度拒绝：超过上限的字节数编码后一定长于它。
_BASE64_MAX_CHARS = 4 * ((ARTIFACT_CONTENT_MAX_BYTES + 2) // 3)
_SOURCE_ID_MESSAGE = "must be a string matching ^[A-Za-z0-9_-]{1,200}$"


class ArtifactNotFoundError(ValueError):
    code = "artifact_not_found"


class ArtifactContentNotFoundError(ValueError):
    code = "artifact_content_not_found"


class ArtifactPayloadError(ValueError):
    code = "invalid_artifact_payload"

    def __init__(self, errors: List[str]) -> None:
        super().__init__("invalid_artifact_payload")
        self.errors = errors


def validate_artifact_payload(payload: Any) -> Dict[str, Any]:
    """Normalize an upload / register request body; collect every problem before raising."""
    if not isinstance(payload, dict):
        raise ArtifactPayloadError(["payload must be an object"])
    errors: List[str] = []
    unknown = sorted((key for key in payload if key not in POST_PAYLOAD_KEYS), key=str)
    if unknown:
        errors.append(f"unknown field: {unknown[0]}")

    source_kind = payload.get("source_kind")
    if not isinstance(source_kind, str):
        errors.append("source_kind must be a string")
    elif source_kind == "flow_run":
        errors.append("source_kind flow_run can only be written by the flow runner")
    elif source_kind not in POST_SOURCE_KINDS:
        errors.append("source_kind must be upload or session")
    # 来源种类不合法时，后面与它有关的检查按 upload 处理。
    kind = source_kind if isinstance(source_kind, str) and source_kind in POST_SOURCE_KINDS else "upload"

    path = payload.get("path")
    try:
        validate_artifact_path(path)
    except ArtifactPathError:
        errors.append("path must be a relative path without empty, '.' or '..' segments")

    title = payload.get("title")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= ARTIFACT_TITLE_MAX:
        errors.append(f"title must be a non-empty string of at most {ARTIFACT_TITLE_MAX} characters")
    elif not _is_utf8_encodable(title):
        errors.append("title must not contain lone surrogates")

    mime = payload.get("mime")
    if mime is None:
        mime = ""
    if mime != "" and not (isinstance(mime, str) and ARTIFACT_MIME_RE.fullmatch(mime)):
        errors.append("mime must look like type/subtype")

    content = b""
    has_content = "content" in payload
    has_base64 = "content_base64" in payload
    too_large = f"content exceeds {ARTIFACT_CONTENT_MAX_BYTES} bytes"
    if has_content == has_base64:
        errors.append("exactly one of content or content_base64 is required")
    elif has_content:
        raw = payload["content"]
        if not isinstance(raw, str):
            errors.append("content must be a string")
        else:
            try:
                content = raw.encode("utf-8")
            except UnicodeEncodeError:
                errors.append("content must be a string")
            else:
                if len(content) > ARTIFACT_CONTENT_MAX_BYTES:
                    errors.append(too_large)
    else:
        raw = payload["content_base64"]
        if not isinstance(raw, str):
            errors.append("content_base64 must be a string")
        elif len(raw) > _BASE64_MAX_CHARS:
            errors.append(too_large)
        else:
            try:
                content = base64.b64decode(raw, validate=True)
            except ValueError:
                errors.append("content_base64 must be a valid base64 string")
            else:
                if len(content) > ARTIFACT_CONTENT_MAX_BYTES:
                    errors.append(too_large)

    source_session = payload.get("source_session")
    if kind == "session":
        if source_session is None or (isinstance(source_session, str) and not source_session.strip()):
            errors.append("source_session is required when source_kind is session")
        elif not (isinstance(source_session, str) and ARTIFACT_SOURCE_ID_RE.fullmatch(source_session)):
            errors.append(f"source_session {_SOURCE_ID_MESSAGE}")
    elif source_session:
        errors.append("source_session is only allowed when source_kind is session")

    source_run = payload.get("source_run")
    if source_run is not None and not (
        isinstance(source_run, str) and ARTIFACT_SOURCE_ID_RE.fullmatch(source_run)
    ):
        errors.append(f"source_run {_SOURCE_ID_MESSAGE}")
    if kind == "session" and source_run:
        errors.append("source_run is not allowed when source_kind is session")

    source_member = payload.get("source_member")
    if source_member is not None and not (
        isinstance(source_member, str) and ARTIFACT_SOURCE_ID_RE.fullmatch(source_member)
    ):
        errors.append(f"source_member {_SOURCE_ID_MESSAGE}")

    if errors:
        raise ArtifactPayloadError(errors)
    return {
        "path": path,
        "title": title.strip(),
        "mime": mime,
        "content": content,
        "source_kind": source_kind,
        "source_session": source_session if kind == "session" else "",
        "source_run": source_run or "",
        "source_member": source_member or "",
    }


def find_artifact(records: List[ArtifactRecord], artifact_id: str) -> ArtifactRecord:
    for record in records:
        if record.artifact_id == artifact_id:
            return record
    raise ArtifactNotFoundError("artifact not found")


def filter_artifacts(
    records: List[ArtifactRecord],
    *,
    source_kind: str = "",
    source_run: str = "",
    source_member: str = "",
    source_session: str = "",
) -> List[ArtifactRecord]:
    if source_kind and source_kind not in SOURCE_KINDS:
        raise ArtifactPayloadError(["source_kind must be one of session, flow_run, upload"])
    selected = [
        record
        for record in records
        if (not source_kind or record.source_kind == source_kind)
        and (not source_run or record.source_run == source_run)
        and (not source_member or record.source_member == source_member)
        and (not source_session or record.source_session == source_session)
    ]
    # 稳定排序：先按 artifact_id 升序，再按 created_at 倒序。
    selected.sort(key=lambda record: record.artifact_id)
    selected.sort(key=lambda record: record.created_at, reverse=True)
    return selected


def artifact_view(record: ArtifactRecord, records: List[ArtifactRecord]) -> Dict[str, Any]:
    view = record.to_dict()
    view["source_session"] = record.source_session
    view["versions"] = []
    same_path = sorted((item for item in records if item.path == record.path), key=lambda item: item.version)
    for item in same_path:
        data = item.to_dict()
        data["source_session"] = item.source_session
        view["versions"].append({key: data[key] for key in _VERSION_KEYS})
    return view
