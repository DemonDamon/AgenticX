#!/usr/bin/env python3
"""Tests for the team artifact space: payload validation, query helpers and content reads.

Author: Damon Li
"""

from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List, Tuple

import pytest

from agenticx.team.artifacts import (
    ARTIFACT_CONTENT_MAX_BYTES,
    ArtifactContentNotFoundError,
    ArtifactNotFoundError,
    ArtifactPayloadError,
    ArtifactRecord,
    ArtifactRegistry,
    ArtifactStorageCorruptError,
    artifact_view,
    filter_artifacts,
    find_artifact,
    validate_artifact_payload,
)

VIEW_KEYS = [
    "team_id",
    "artifact_id",
    "path",
    "title",
    "mime",
    "digest",
    "version",
    "source_kind",
    "source_run",
    "source_member",
    "created_at",
    "source_session",
    "versions",
]
VERSION_KEYS = [
    "artifact_id",
    "version",
    "digest",
    "source_kind",
    "source_run",
    "source_member",
    "created_at",
    "source_session",
]


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def rec(
    artifact_id: str,
    path: str,
    version: int = 1,
    created_at: str = "2026-01-01T00:00:00+00:00",
    source_kind: str = "upload",
    source_run: str = "",
    source_member: str = "",
    source_session: str = "",
    content: bytes = b"x",
) -> ArtifactRecord:
    return ArtifactRecord(
        team_id="t1",
        artifact_id=artifact_id,
        path=path,
        title=path,
        mime="text/plain",
        digest=sha256(content),
        version=version,
        source_kind=source_kind,
        source_run=source_run,
        source_member=source_member,
        created_at=created_at,
        source_session=source_session,
    )


def write_index(root: Path, team_id: str, records: List[ArtifactRecord]) -> None:
    index_path = root / team_id / "artifacts" / "index.json"
    index_path.parent.mkdir(parents=True, exist_ok=True)
    index_path.write_text(
        json.dumps({"artifacts": [record.to_dict() for record in records]}), encoding="utf-8"
    )


def payload_errors(payload: Any) -> List[str]:
    with pytest.raises(ArtifactPayloadError) as exc_info:
        validate_artifact_payload(payload)
    assert exc_info.value.code == "invalid_artifact_payload"
    return exc_info.value.errors


def ids(records: List[ArtifactRecord]) -> List[str]:
    return [record.artifact_id for record in records]


def test_validate_artifact_payload_accepts_upload_session_and_base64() -> None:
    normalized = validate_artifact_payload(
        {
            "source_kind": "upload",
            "path": "docs/plan.md",
            "title": " 计划 ",
            "mime": "text/markdown",
            "content": "# 计划",
            "source_run": "run-1",
            "source_member": "m-1",
            "actor": "alice",
        }
    )
    assert normalized == {
        "path": "docs/plan.md",
        "title": "计划",
        "mime": "text/markdown",
        "content": "# 计划".encode(),
        "source_kind": "upload",
        "source_run": "run-1",
        "source_member": "m-1",
        "source_session": "",
    }

    binary = validate_artifact_payload(
        {
            "source_kind": "upload",
            "path": "img/a.png",
            "title": "图",
            "content_base64": base64.b64encode(b"\x89PNG\r\n\x1a\n").decode(),
        }
    )
    assert binary["content"] == b"\x89PNG\r\n\x1a\n"
    assert binary["mime"] == ""

    session = validate_artifact_payload(
        {"source_kind": "session", "path": "s.md", "title": "s", "content": "x", "source_session": "sess-1"}
    )
    assert session["source_kind"] == "session"
    assert session["source_run"] == ""
    assert session["source_session"] == "sess-1"
    assert session["source_member"] == ""

    limit = validate_artifact_payload(
        {"source_kind": "upload", "path": "big.bin", "title": "b", "content": "x" * ARTIFACT_CONTENT_MAX_BYTES}
    )
    assert len(limit["content"]) == ARTIFACT_CONTENT_MAX_BYTES


def test_validate_artifact_payload_reports_every_problem() -> None:
    base: Dict[str, Any] = {"source_kind": "upload", "path": "a.md", "title": "t", "content": "x"}
    # 只带 content_base64 的请求体：base64 用例不得再带 content，否则先触发「恰好一个」。
    base64_body = {key: value for key, value in base.items() if key != "content"}
    without_content = dict(base64_body)
    cases: List[Tuple[Dict[str, Any], List[str]]] = [
        ({**base, "source_kind": "flow_run"}, ["source_kind flow_run can only be written by the flow runner"]),
        ({**base, "source_kind": "other"}, ["source_kind must be upload or session"]),
        ({**base, "source_kind": ["upload"]}, ["source_kind must be a string"]),
        ({**base, "content_base64": "eA=="}, ["exactly one of content or content_base64 is required"]),
        (without_content, ["exactly one of content or content_base64 is required"]),
        ({**base, "content": "x" * (ARTIFACT_CONTENT_MAX_BYTES + 1)}, ["content exceeds 524288 bytes"]),
        ({**base64_body, "content_base64": "not base64"}, ["content_base64 must be a valid base64 string"]),
        (
            {
                **base64_body,
                "content_base64": base64.b64encode(b"x" * (ARTIFACT_CONTENT_MAX_BYTES + 1)).decode(),
            },
            ["content exceeds 524288 bytes"],
        ),
        ({**base, "path": "../escape.md"}, ["path must be a relative path without empty, '.' or '..' segments"]),
        ({**base, "bogus": 1}, ["unknown field: bogus"]),
        ({**base, "title": "  "}, ["title must be a non-empty string of at most 200 characters"]),
        ({**base, "mime": "text"}, ["mime must look like type/subtype"]),
        ({**base, "source_kind": "session"}, ["source_session is required when source_kind is session"]),
        (
            {**base, "source_kind": "session", "source_session": "../x"},
            ["source_session must be a string matching ^[A-Za-z0-9_-]{1,200}$"],
        ),
        (
            {**base, "source_kind": "session", "source_session": "s1", "source_run": "r1"},
            ["source_run is not allowed when source_kind is session"],
        ),
        ({**base, "source_session": "s1"}, ["source_session is only allowed when source_kind is session"]),
        (
            {**base, "source_run": "../../x"},
            ["source_run must be a string matching ^[A-Za-z0-9_-]{1,200}$"],
        ),
        ({**base, "source_member": "m y"}, ["source_member must be a string matching ^[A-Za-z0-9_-]{1,200}$"]),
    ]
    for payload, expected in cases:
        assert payload_errors(payload) == expected, payload

    everything = payload_errors(
        {"source_kind": "upload", "path": "/abs/a.md", "title": "", "content": "x", "bogus": 1, "mime": "x"}
    )
    assert everything == [
        "unknown field: bogus",
        "path must be a relative path without empty, '.' or '..' segments",
        "title must be a non-empty string of at most 200 characters",
        "mime must look like type/subtype",
    ]
    assert "abs" not in str(everything)
    assert payload_errors([]) == ["payload must be an object"]


def test_filter_artifacts_filters_and_sorts_newest_first() -> None:
    a1 = rec("a1", "a.md", created_at="2026-01-02T00:00:00+00:00")
    b1 = rec(
        "b1",
        "b.md",
        created_at="2026-01-03T00:00:00+00:00",
        source_kind="flow_run",
        source_run="r1",
        source_member="m1",
    )
    c1 = rec("c1", "c.md", created_at="2026-01-01T00:00:00+00:00", source_kind="session", source_session="s1")
    d1 = rec("d1", "d.md", created_at="2026-01-03T00:00:00+00:00")
    records = [a1, b1, c1, d1]

    assert ids(filter_artifacts(records)) == ["b1", "d1", "a1", "c1"]
    assert ids(filter_artifacts(records, source_kind="flow_run")) == ["b1"]
    assert ids(filter_artifacts(records, source_session="s1")) == ["c1"]
    assert ids(filter_artifacts(records, source_run="s1")) == []
    assert ids(filter_artifacts(records, source_run="r1")) == ["b1"]
    assert ids(filter_artifacts(records, source_member="m1")) == ["b1"]
    assert filter_artifacts(records, source_kind="upload", source_member="m1") == []
    assert records == [a1, b1, c1, d1]


def test_artifact_view_lists_same_path_versions_in_order() -> None:
    a1 = rec("a1", "a.md", version=1, created_at="2026-01-01T00:00:00+00:00")
    a2 = rec(
        "a2",
        "a.md",
        version=2,
        created_at="2026-01-02T00:00:00+00:00",
        source_kind="flow_run",
        source_run="r1",
        source_member="m1",
        content=b"v2",
    )
    b1 = rec("b1", "b.md")
    records = [b1, a2, a1]

    view = artifact_view(a2, records)
    assert list(view.keys()) == VIEW_KEYS
    assert view["artifact_id"] == "a2"
    assert view["versions"] == [
        {
            "artifact_id": "a1",
            "version": 1,
            "digest": sha256(b"x"),
            "source_kind": "upload",
            "source_run": "",
            "source_member": "",
            "created_at": "2026-01-01T00:00:00+00:00",
            "source_session": "",
        },
        {
            "artifact_id": "a2",
            "version": 2,
            "digest": sha256(b"v2"),
            "source_kind": "flow_run",
            "source_run": "r1",
            "source_member": "m1",
            "created_at": "2026-01-02T00:00:00+00:00",
            "source_session": "",
        },
    ]
    assert list(view["versions"][0].keys()) == VERSION_KEYS
    assert artifact_view(a1, records)["versions"] == view["versions"]
    assert len(artifact_view(b1, records)["versions"]) == 1


def test_artifact_view_exposes_source_session_of_session_records() -> None:
    s1 = rec("s1", "s.md", source_kind="session", source_session="sess-1")
    view = artifact_view(s1, [s1])
    assert view["source_kind"] == "session"
    assert view["source_run"] == ""
    assert view["source_session"] == "sess-1"
    assert view["versions"] == [
        {
            "artifact_id": "s1",
            "version": 1,
            "digest": sha256(b"x"),
            "source_kind": "session",
            "source_run": "",
            "source_member": "",
            "created_at": "2026-01-01T00:00:00+00:00",
            "source_session": "sess-1",
        }
    ]


def test_find_artifact_and_invalid_filter_kind() -> None:
    a1 = rec("a1", "a.md", version=1)
    a2 = rec("a2", "a.md", version=2)

    assert find_artifact([a1, a2], "a2") is a2
    with pytest.raises(ArtifactNotFoundError) as exc_info:
        find_artifact([a1], "missing")
    assert exc_info.value.code == "artifact_not_found"
    with pytest.raises(ArtifactPayloadError) as exc_info:
        filter_artifacts([a1], source_kind="bogus")
    assert exc_info.value.errors == ["source_kind must be one of session, flow_run, upload"]


def test_register_artifact_uses_given_mime_and_dedups_without_rewriting(tmp_path: Path) -> None:
    registry = ArtifactRegistry(tmp_path / "teams")
    first = registry.register_artifact(
        "team-1", path="img/a.png", title="p", content=b"\x89PNG", source_kind="upload", mime="image/png"
    )
    assert first.mime == "image/png"
    assert first.version == 1

    second = registry.register_artifact(
        "team-1", path="img/a.png", title="p", content=b"\x89PNG", source_kind="upload", mime="text/plain"
    )
    assert second.artifact_id == first.artifact_id
    assert second.mime == "image/png"
    assert len(registry.list_artifacts("team-1")) == 1

    text = registry.register_artifact("team-1", path="notes/a.txt", title="n", content="n", source_kind="upload")
    assert text.mime == "text/plain"


def test_source_session_is_kept_separate_from_source_run(tmp_path: Path) -> None:
    registry = ArtifactRegistry(tmp_path / "teams")
    from_session = registry.register_artifact(
        "team-1", path="s.md", title="s", content="x", source_kind="session", source_session="sess-1"
    )
    assert from_session.source_kind == "session"
    assert from_session.source_run == ""
    assert from_session.source_session == "sess-1"

    from_run = registry.register_artifact(
        "team-1", path="r.md", title="r", content="x", source_kind="flow_run", source_run="run-1"
    )
    assert from_run.source_run == "run-1"
    assert from_run.source_session == ""

    index = json.loads((tmp_path / "teams" / "team-1" / "artifacts" / "index.json").read_text(encoding="utf-8"))
    assert index["artifacts"][0]["source_session"] == "sess-1"
    assert index["artifacts"][0]["source_run"] == ""
    # source_session 是可选键：非会话来源不落盘，索引条目保持 nat-06 的 11 个键。
    assert "source_session" not in index["artifacts"][1]
    assert len(index["artifacts"][1]) == 11


def test_index_without_source_session_key_reads_back_as_empty(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    legacy_entry = rec("old1", "old.md").to_dict()
    assert "source_session" not in legacy_entry
    index_path = root / "team-1" / "artifacts" / "index.json"
    index_path.parent.mkdir(parents=True, exist_ok=True)
    index_path.write_text(json.dumps({"artifacts": [legacy_entry]}), encoding="utf-8")

    records = ArtifactRegistry(root).list_artifacts("team-1")
    assert [record.source_session for record in records] == [""]

    # 索引里仍然缺少必需字段的条目还是按损坏处理。
    index_path.write_text(json.dumps({"artifacts": [{"team_id": "x"}]}), encoding="utf-8")
    with pytest.raises(ArtifactStorageCorruptError):
        ArtifactRegistry(root).list_artifacts("team-1")


def test_read_artifact_content_rejects_escape_symlink_and_digest_mismatch(tmp_path: Path) -> None:
    root = tmp_path / "teams"
    registry = ArtifactRegistry(root)
    v1 = registry.register_artifact("team-1", path="reports/out.md", title="r", content="v1", source_kind="upload")
    v2 = registry.register_artifact("team-1", path="reports/out.md", title="r", content="v2", source_kind="upload")

    assert registry.read_artifact_content("team-1", v2.artifact_id) == (v2, b"v2")
    with pytest.raises(ArtifactContentNotFoundError) as exc_info:
        registry.read_artifact_content("team-1", v1.artifact_id)
    assert exc_info.value.code == "artifact_content_not_found"
    with pytest.raises(ArtifactNotFoundError) as exc_info:
        registry.read_artifact_content("team-1", "missing")
    assert exc_info.value.code == "artifact_not_found"

    (root / "team-1" / "artifacts" / "reports" / "out.md").unlink()
    with pytest.raises(ArtifactContentNotFoundError):
        registry.read_artifact_content("team-1", v2.artifact_id)

    team_yaml = root / "team-1" / "team.yaml"
    team_yaml.write_text("name: t1\n", encoding="utf-8")
    artifacts_dir = root / "team-1" / "artifacts"
    (artifacts_dir / "link.md").symlink_to(team_yaml)
    (artifacts_dir / "bad.md").write_text("xyz", encoding="utf-8")
    write_index(
        root,
        "team-1",
        [
            rec("link1escape1", "link.md", content=b"name: t1\n"),
            rec("evil1escape1", "../team.yaml", content=b"name: t1\n"),
            rec("bad1escape11", "bad.md", content=b"abc"),
        ],
    )
    for artifact_id in ("link1escape1", "evil1escape1", "bad1escape11"):
        with pytest.raises(ArtifactContentNotFoundError):
            registry.read_artifact_content("team-1", artifact_id)
