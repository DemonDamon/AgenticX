#!/usr/bin/env python3
"""Tests for the team artifact registry (C-06 persistence part).

Author: Damon Li
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any, Dict, List

import pytest

from agenticx.team.artifacts import (
    ArtifactPathError,
    ArtifactRegistry,
    ArtifactStorageCorruptError,
    guess_mime,
)

ARTIFACT_KEYS = {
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
}


def _index(tmp_path: Path, team_id: str = "team-1") -> Dict[str, Any]:
    index_path = tmp_path / "teams" / team_id / "artifacts" / "index.json"
    return json.loads(index_path.read_text(encoding="utf-8"))


def _register(registry: ArtifactRegistry, content: str, **overrides: Any) -> Any:
    kwargs: Dict[str, Any] = {"path": "reports/out.md", "title": "报告", "content": content, "source_kind": "flow_run"}
    kwargs.update(overrides)
    return registry.register_artifact("team-1", **kwargs)


def test_register_artifact_writes_file_and_index(tmp_path: Path) -> None:
    registry = ArtifactRegistry(tmp_path / "teams")
    record = registry.register_artifact(
        "team-1",
        path="reports/out.md",
        title="报告",
        content="v1",
        source_kind="flow_run",
        source_run="run-1",
        source_member="m-1",
    )

    assert (tmp_path / "teams" / "team-1" / "artifacts" / "reports" / "out.md").read_text(encoding="utf-8") == "v1"
    index = _index(tmp_path)
    assert list(index.keys()) == ["artifacts"]
    assert len(index["artifacts"]) == 1
    entry = index["artifacts"][0]
    assert set(entry.keys()) == ARTIFACT_KEYS
    assert entry["digest"] == hashlib.sha256(b"v1").hexdigest()
    assert entry["version"] == 1
    assert entry["mime"] == "text/markdown"
    assert entry["source_kind"] == "flow_run"
    assert entry["source_run"] == "run-1"
    assert entry["source_member"] == "m-1"
    assert re.match(r"^[0-9a-f]{12}$", entry["artifact_id"])
    assert entry["team_id"] == "team-1"
    assert entry["path"] == "reports/out.md"
    assert entry["title"] == "报告"
    assert entry["created_at"]
    assert record.to_dict() == entry

    assert registry.list_artifacts("team-1") == [record]
    assert registry.list_artifacts("team-2") == []


def test_same_path_same_digest_is_deduped_and_changed_content_bumps_version(tmp_path: Path) -> None:
    registry = ArtifactRegistry(tmp_path / "teams")
    first = _register(registry, "v1")
    second = _register(registry, "v1")
    assert second.artifact_id == first.artifact_id
    assert len(_index(tmp_path)["artifacts"]) == 1
    third = _register(registry, "v2")

    assert third.artifact_id != first.artifact_id
    assert third.version == 2
    assert third.path == "reports/out.md"
    assert third.digest == hashlib.sha256(b"v2").hexdigest()
    assert len(_index(tmp_path)["artifacts"]) == 2
    assert (tmp_path / "teams" / "team-1" / "artifacts" / "reports" / "out.md").read_text(encoding="utf-8") == "v2"

    from_session = _register(registry, "v2", source_kind="session", source_run="", source_member="")
    assert from_session.artifact_id == third.artifact_id
    assert len(_index(tmp_path)["artifacts"]) == 2
    assert [record.version for record in registry.list_artifacts("team-1")] == [1, 2]


def test_unsafe_artifact_path_is_rejected(tmp_path: Path) -> None:
    registry = ArtifactRegistry(tmp_path / "teams")
    for path in ["../x.md", "/abs/x.md", "reports/../../x.md", "reports//x.md", "reports\\x.md", ".", "", None]:
        with pytest.raises(ArtifactPathError):
            registry.register_artifact("team-1", path=path, title="t", content="x", source_kind="flow_run")
        assert not (tmp_path / "teams" / "team-1" / "artifacts").exists(), path

    with pytest.raises(ValueError):
        registry.register_artifact("team-1", path="x.md", title="t", content="x", source_kind="other")
    assert not (tmp_path / "teams" / "team-1" / "artifacts").exists()


def test_registry_reads_back_index_and_rejects_corrupt_index(tmp_path: Path) -> None:
    registry = ArtifactRegistry(tmp_path / "teams")
    first = _register(registry, "v1")
    reloaded = ArtifactRegistry(tmp_path / "teams")
    assert reloaded.list_artifacts("team-1") == [first]
    assert _register(reloaded, "v1").artifact_id == first.artifact_id
    assert reloaded.register_artifact(
        "team-1", path="data/list.json", title="t", content=b'{"a": 1}', source_kind="upload"
    ).mime == "application/json"

    index_path = tmp_path / "teams" / "team-1" / "artifacts" / "index.json"
    original = index_path.read_text(encoding="utf-8")
    for corrupt in ["{", "[]", '{"artifacts": {}}', '{"artifacts": [{}]}']:
        index_path.write_text(corrupt, encoding="utf-8")
        with pytest.raises(ArtifactStorageCorruptError):
            reloaded.list_artifacts("team-1")
    index_path.write_text(original, encoding="utf-8")
    assert len(reloaded.list_artifacts("team-1")) == 2

    records: List[Any] = reloaded.list_artifacts("team-1")
    records.clear()
    assert len(reloaded.list_artifacts("team-1")) == 2


def test_guess_mime_by_suffix() -> None:
    assert guess_mime("a.md") == "text/markdown"
    assert guess_mime("a.TXT") == "text/plain"
    assert guess_mime("a.csv") == "text/csv"
    assert guess_mime("dir.ext/noext") == "text/plain"


def test_artifact_out_cannot_write_to_reserved_index_file_name(tmp_path: Path) -> None:
    from agenticx.flow.runner import FlowRunner
    from agenticx.flow.store import FlowStore
    from agenticx.team.registry import TeamRegistry

    class StaticExecutor:
        def execute(self, request: Any) -> str:
            return "新正文"

    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team("产物队")
    artifacts = ArtifactRegistry(registry.root)
    existing = artifacts.register_artifact(
        team.id, path="reports/old.md", title="旧报告", content="v1", source_kind="upload"
    )
    index_path = tmp_path / "teams" / team.id / "artifacts" / "index.json"
    original_index = index_path.read_bytes()
    flow = FlowStore(registry).create_flow(
        team.id,
        name="reserved-index",
        definition={
            "version": "1.1.0",
            "nodes": [
                {"id": "draft", "type": "prompt", "config": {"instruction": "起草"}},
                {
                    "id": "save",
                    "type": "artifact_out",
                    "config": {
                        "source_node": "draft",
                        "path_template": "index.json",
                        "title_template": "索引",
                    },
                },
            ],
            "edges": [{"source": "draft", "target": "save"}],
        },
    )
    runner = FlowRunner(FlowStore(registry), StaticExecutor(), artifacts)
    run = runner.start(team_id=team.id, flow_id=flow.flow_id, actor="local-owner")
    run = runner.wait_for_status(run.run_id, {"failed", "succeeded"})

    assert run.status == "failed"
    assert run.node_runs["save"].status == "failed"
    assert run.error["code"] == "flow_artifact_path_invalid"
    assert run.error["node_id"] == "save"
    assert "保留文件名" in run.error["message"]
    assert run.artifact_refs == []
    assert index_path.read_bytes() == original_index
    assert artifacts.list_artifacts(team.id) == [existing]

    # 拒绝发生在路径校验函数里：其它来源同样不能用这个名字写正文。
    with pytest.raises(ArtifactPathError) as excinfo:
        artifacts.register_artifact(
            team.id, path="index.json", title="t", content="x", source_kind="upload"
        )
    assert "保留文件名" in str(excinfo.value)
    assert index_path.read_bytes() == original_index
