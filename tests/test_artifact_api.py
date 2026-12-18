#!/usr/bin/env python3
"""Studio API tests for the team artifact space (``/api/teams/{team_id}/artifacts*``).

The only test that runs a flow replaces ``app.state.flow_runner.executor`` with a fake
executor before the run starts, so no test reaches a real model.

Author: Damon Li
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest
from fastapi.testclient import TestClient

from agenticx.flow.executor import NodeExecutionRequest
from agenticx.studio.server import create_studio_app

ARTIFACT_KEYS = [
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
FLOW_THREAD_PREFIXES = ("flow-run-", "flow-node-")


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def flow_threads() -> List[threading.Thread]:
    return [
        thread
        for thread in threading.enumerate()
        if thread.name.startswith(FLOW_THREAD_PREFIXES)
    ]


def join_flow_threads(timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    for thread in flow_threads():
        thread.join(max(0.0, deadline - time.monotonic()))


@pytest.fixture()
def artifact_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home" / "teams"
    join_flow_threads()
    assert [thread.name for thread in flow_threads() if thread.is_alive()] == []


def create_team(
    client: TestClient, name: str = "产物队", actor: Optional[str] = None
) -> Tuple[str, str]:
    team_body: Dict[str, Any] = {"name": name}
    member_body: Dict[str, Any] = {"member_kind": "agent", "avatar_id": "av-1"}
    if actor is not None:
        team_body["actor"] = actor
        member_body["actor"] = actor
    team = client.post("/api/teams", json=team_body)
    assert team.status_code == 200, team.text
    team_id = team.json()["team"]["id"]
    member = client.post(f"/api/teams/{team_id}/members", json=member_body)
    assert member.status_code == 200, member.text
    return team_id, member.json()["member"]["member_id"]


def upload(client: TestClient, team_id: str, **body: Any):
    return client.post(f"/api/teams/{team_id}/artifacts", json=body)


def write_run_file(root: Path, team_id: str, run_id: str) -> None:
    run_file = root / team_id / "flow_runs" / f"{run_id}.json"
    run_file.parent.mkdir(parents=True, exist_ok=True)
    run_file.write_text(
        json.dumps(
            {
                "run_id": run_id,
                "team_id": team_id,
                "flow_id": "f1",
                "flow_version": "1.1.0",
                "status": "succeeded",
                "current_node_id": None,
                "definition": {},
                "node_runs": {},
                "artifact_refs": [],
                "returns": [],
                "error": None,
                "created_by": "local-owner",
                "created_at": "2026-12-18T00:00:00+00:00",
                "updated_at": "2026-12-18T00:00:00+00:00",
            }
        ),
        encoding="utf-8",
    )


class ScriptedExecutor:
    def __init__(self, outputs: Optional[Dict[str, Any]] = None) -> None:
        self.outputs = outputs or {}

    def execute(self, request: NodeExecutionRequest) -> str:
        return str(self.outputs.get(request.node_id, f"{request.node_id} done"))


def flow_j(member_id: str) -> Dict[str, Any]:
    return {
        "version": "1.1.0",
        "nodes": [
            {
                "id": "write",
                "type": "role_step",
                "config": {"agent_id": member_id, "instruction": "撰写", "output_contract": "markdown"},
            },
            {
                "id": "save",
                "type": "artifact_out",
                "config": {
                    "title_template": "报告",
                    "path_template": "reports/{{run_id}}.md",
                    "source_node": "write",
                },
            },
        ],
        "edges": [{"source": "write", "target": "save"}],
    }


# ---- FR-3：上传、去重、新版本与下载 ----


def test_upload_text_dedup_new_version_and_download_via_api(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    resp = upload(
        client,
        team_id,
        source_kind="upload",
        path="docs/plan.md",
        title="计划",
        mime="text/markdown",
        content="# 计划",
    )
    assert resp.status_code == 200, resp.text
    assert set(resp.json().keys()) == {"artifact"}
    artifact = resp.json()["artifact"]
    assert list(artifact.keys()) == ARTIFACT_KEYS
    digest = sha256("# 计划".encode())
    assert artifact["team_id"] == team_id
    assert artifact["path"] == "docs/plan.md"
    assert artifact["title"] == "计划"
    assert artifact["mime"] == "text/markdown"
    assert artifact["digest"] == digest
    assert artifact["version"] == 1
    assert artifact["source_kind"] == "upload"
    assert artifact["source_run"] == ""
    assert artifact["source_member"] == ""
    assert artifact["source_session"] == ""
    assert artifact["created_at"]
    assert re.match(r"^[0-9a-f]{12}$", artifact["artifact_id"])
    assert artifact["versions"] == [
        {
            "artifact_id": artifact["artifact_id"],
            "version": 1,
            "digest": digest,
            "source_kind": "upload",
            "source_run": "",
            "source_member": "",
            "source_session": "",
            "created_at": artifact["created_at"],
        }
    ]
    assert (root / team_id / "artifacts" / "docs" / "plan.md").read_bytes() == "# 计划".encode()

    again = upload(
        client,
        team_id,
        source_kind="upload",
        path="docs/plan.md",
        title="计划",
        mime="text/markdown",
        content="# 计划",
    )
    assert again.status_code == 200
    assert again.json()["artifact"]["artifact_id"] == artifact["artifact_id"]

    second = upload(
        client,
        team_id,
        source_kind="upload",
        path="docs/plan.md",
        title="计划",
        mime="text/markdown",
        content="# 计划 v2",
    )
    assert second.status_code == 200
    v2 = second.json()["artifact"]
    assert v2["artifact_id"] != artifact["artifact_id"]
    assert v2["version"] == 2
    assert len(v2["versions"]) == 2
    assert v2["versions"][0]["artifact_id"] == artifact["artifact_id"]

    detail = client.get(f"/api/teams/{team_id}/artifacts/{v2['artifact_id']}")
    assert detail.status_code == 200
    assert detail.json()["artifact"]["version"] == 2

    download = client.get(f"/api/teams/{team_id}/artifacts/{v2['artifact_id']}/content")
    assert download.status_code == 200
    assert download.content == "# 计划 v2".encode()
    assert download.headers["content-type"].startswith("text/markdown")
    assert download.headers["content-disposition"] == "attachment; filename*=UTF-8''plan.md"
    assert download.headers["x-content-type-options"] == "nosniff"


def test_upload_base64_uses_mime_and_defaults_mime_by_suffix(artifact_client) -> None:
    client, _app, _root = artifact_client
    team_id, _ = create_team(client)
    payload = b"\x89PNG\r\n\x1a\n"
    resp = upload(
        client,
        team_id,
        source_kind="upload",
        path="img/a.png",
        title="图",
        mime="image/png",
        content_base64=base64.b64encode(payload).decode(),
    )
    assert resp.status_code == 200, resp.text
    artifact = resp.json()["artifact"]
    assert artifact["mime"] == "image/png"
    assert artifact["digest"] == sha256(payload)

    download = client.get(f"/api/teams/{team_id}/artifacts/{artifact['artifact_id']}/content")
    assert download.status_code == 200
    assert download.content == payload
    assert download.headers["content-type"] == "image/png"
    assert download.headers["content-disposition"] == "attachment; filename*=UTF-8''a.png"

    text = upload(client, team_id, source_kind="upload", path="notes/b.txt", title="b", content="b")
    assert text.status_code == 200
    assert text.json()["artifact"]["mime"] == "text/plain"


# ---- FR-4：会话来源 ----


def test_session_source_is_registered_without_session_lookup(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    session_id = "0b0f5d2e-9c3a-4c1e-8a7f-1d2e3f4a5b6c"
    resp = upload(
        client,
        team_id,
        source_kind="session",
        path="sessions/report.md",
        title="会话报告",
        content="正文",
        source_session=session_id,
    )
    assert resp.status_code == 200, resp.text
    artifact = resp.json()["artifact"]
    assert artifact["source_kind"] == "session"
    assert artifact["source_run"] == ""
    assert artifact["source_session"] == session_id
    assert artifact["source_member"] == ""
    assert artifact["mime"] == "text/markdown"
    assert (root / team_id / "artifacts" / "sessions" / "report.md").read_bytes() == "正文".encode()

    by_session = client.get(f"/api/teams/{team_id}/artifacts?source_session={session_id}")
    assert by_session.status_code == 200
    assert [item["artifact_id"] for item in by_session.json()["artifacts"]] == [artifact["artifact_id"]]
    by_run = client.get(f"/api/teams/{team_id}/artifacts?source_run={session_id}")
    assert by_run.json()["artifacts"] == []

    # 后端不校验会话是否存在。
    other = upload(
        client,
        team_id,
        source_kind="session",
        path="sessions/other.md",
        title="t",
        content="x",
        source_session="not-a-registered-session",
    )
    assert other.status_code == 200

    missing = upload(client, team_id, source_kind="session", path="s.md", title="t", content="x")
    assert missing.status_code == 422
    assert missing.json()["detail"] == {
        "code": "invalid_artifact_payload",
        "errors": ["source_session is required when source_kind is session"],
    }
    with_run = upload(
        client,
        team_id,
        source_kind="session",
        path="s.md",
        title="t",
        content="x",
        source_session="s1",
        source_run="r1",
    )
    assert with_run.status_code == 422
    assert with_run.json()["detail"]["errors"] == ["source_run is not allowed when source_kind is session"]
    upload_with_session = upload(
        client, team_id, source_kind="upload", path="s.md", title="t", content="x", source_session="s1"
    )
    assert upload_with_session.status_code == 422
    assert upload_with_session.json()["detail"]["errors"] == [
        "source_session is only allowed when source_kind is session"
    ]


# ---- FR-5：来源种类、请求体、团队与权限 ----


def test_post_rejects_flow_run_source_and_invalid_payloads(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    fake = upload(
        client, team_id, source_kind="flow_run", path="reports/fake.md", title="伪造", content="x", source_run="run-1"
    )
    assert fake.status_code == 422
    assert fake.json()["detail"] == {
        "code": "invalid_artifact_payload",
        "errors": ["source_kind flow_run can only be written by the flow runner"],
    }

    valid = {"source_kind": "upload", "title": "t", "content": "x"}
    escape = upload(client, team_id, **valid, path="../escape.md")
    assert escape.status_code == 422
    assert escape.json()["detail"] == {
        "code": "invalid_artifact_payload",
        "errors": ["path must be a relative path without empty, '.' or '..' segments"],
    }
    assert "escape" not in escape.text
    absolute = upload(client, team_id, **valid, path="/etc/hosts")
    assert absolute.status_code == 422
    assert absolute.json()["detail"]["errors"] == escape.json()["detail"]["errors"]
    assert "etc" not in absolute.text

    for body in (
        {**valid, "path": "a.md", "content_base64": "eA=="},
        {"source_kind": "upload", "path": "a.md", "title": "t"},
        {**valid, "path": "a.md", "content": "x" * 524289},
        {**valid, "path": "a.md", "content_base64": "not base64"},
        {**valid, "path": "a.md", "title": ""},
        {**valid, "path": "a.md", "mime": "text"},
    ):
        resp = upload(client, team_id, **body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"]["code"] == "invalid_artifact_payload", body

    unknown = upload(client, team_id, **valid, path="a.md", bogus=1)
    assert unknown.status_code == 422
    assert unknown.json()["detail"]["errors"] == ["unknown field: bogus"]

    listed = client.get(f"/api/teams/{team_id}/artifacts")
    assert listed.status_code == 200
    assert listed.json() == {"artifacts": []}
    assert not (root / team_id / "artifacts").exists()
    assert not (root / team_id / "escape.md").exists()
    assert not (root / "escape.md").exists()


def test_post_requires_existing_team_and_team_creator(artifact_client) -> None:
    client, _app, _root = artifact_client
    body = {"source_kind": "upload", "path": "a.md", "title": "t", "content": "x"}
    missing_team = client.post("/api/teams/missing/artifacts", json=body)
    assert missing_team.status_code == 404
    assert missing_team.json()["detail"] == "team_not_found"

    team_id, _ = create_team(client, name="权限队", actor="alice")
    for payload in ({**body, "actor": "bob"}, body):
        resp = client.post(f"/api/teams/{team_id}/artifacts", json=payload)
        assert resp.status_code == 403, payload
        assert resp.json()["detail"] == "mentor_permission_denied"

    by_query = client.post(f"/api/teams/{team_id}/artifacts?actor=bob", json=body)
    assert by_query.status_code == 403
    assert by_query.json()["detail"] == "mentor_permission_denied"
    assert client.get(f"/api/teams/{team_id}/artifacts").json()["artifacts"] == []

    allowed = client.post(f"/api/teams/{team_id}/artifacts", json={**body, "actor": "alice"})
    assert allowed.status_code == 200, allowed.text


# ---- FR-6：来源追溯 ----


def test_source_run_and_member_must_exist_to_register(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, member_id = create_team(client)
    write_run_file(root, team_id, "run-1")
    resp = upload(
        client,
        team_id,
        source_kind="upload",
        path="docs/with-source.md",
        title="带来源",
        content="x",
        source_run="run-1",
        source_member=member_id,
    )
    assert resp.status_code == 200, resp.text
    artifact = resp.json()["artifact"]
    assert artifact["source_kind"] == "upload"
    assert artifact["source_run"] == "run-1"
    assert artifact["source_member"] == member_id

    missing_run = upload(client, team_id, source_kind="upload", path="a.md", title="t", content="x", source_run="run-missing")
    assert missing_run.status_code == 422
    assert missing_run.json()["detail"]["errors"] == ["source_run not found"]

    ghost_member = upload(client, team_id, source_kind="upload", path="a.md", title="t", content="x", source_member="ghost")
    assert ghost_member.status_code == 422
    assert ghost_member.json()["detail"]["errors"] == ["source_member not found"]

    both = upload(
        client, team_id, source_kind="upload", path="a.md", title="t", content="x", source_run="run-missing", source_member="ghost"
    )
    assert both.status_code == 422
    assert both.json()["detail"]["errors"] == ["source_run not found", "source_member not found"]

    # 运行记录在别的团队目录下，不算数。
    other_id, _ = create_team(client, name="另一队")
    cross_team = upload(client, other_id, source_kind="upload", path="a.md", title="t", content="x", source_run="run-1")
    assert cross_team.status_code == 422
    assert cross_team.json()["detail"]["errors"] == ["source_run not found"]

    listed = client.get(f"/api/teams/{team_id}/artifacts")
    assert [item["artifact_id"] for item in listed.json()["artifacts"]] == [artifact["artifact_id"]]


def test_run_artifact_is_traceable_to_run_and_member_via_api(artifact_client) -> None:
    client, app, _root = artifact_client
    team_id, member_id = create_team(client)
    flow_id = client.post(
        "/api/flows", json={"team_id": team_id, "name": "产出流程", "definition": flow_j(member_id)}
    ).json()["flow"]["flow_id"]
    app.state.flow_runner.executor = ScriptedExecutor({"write": "# 报告正文"})
    run = client.post(f"/api/flows/{flow_id}/runs", json={"team_id": team_id}).json()["run"]
    app.state.flow_runner.wait_for_status(run["run_id"], {"succeeded"})
    ref = client.get(f"/api/flows/runs/{run['run_id']}").json()["run"]["artifact_refs"][0]
    assert ref["path"] == f"reports/{run['run_id']}.md"
    assert ref["title"] == "报告"

    by_run = client.get(f"/api/teams/{team_id}/artifacts?source_run={run['run_id']}")
    assert by_run.status_code == 200
    artifacts = by_run.json()["artifacts"]
    assert len(artifacts) == 1
    artifact = artifacts[0]
    assert artifact["artifact_id"] == ref["artifact_id"]
    assert artifact["source_kind"] == "flow_run"
    assert artifact["source_run"] == run["run_id"]
    assert artifact["source_session"] == ""
    assert artifact["source_member"] == member_id
    assert artifact["path"] == ref["path"]
    assert artifact["title"] == "报告"
    assert artifact["mime"] == "text/markdown"
    assert artifact["version"] == 1
    assert len(artifact["versions"]) == 1

    by_member = client.get(f"/api/teams/{team_id}/artifacts?source_member={member_id}")
    assert [item["artifact_id"] for item in by_member.json()["artifacts"]] == [ref["artifact_id"]]
    other_run = client.get(f"/api/teams/{team_id}/artifacts?source_run=other-run")
    assert other_run.json()["artifacts"] == []

    detail = client.get(f"/api/teams/{team_id}/artifacts/{ref['artifact_id']}")
    assert detail.status_code == 200
    assert detail.json()["artifact"]["source_run"] == run["run_id"]

    content = client.get(f"/api/teams/{team_id}/artifacts/{ref['artifact_id']}/content")
    assert content.status_code == 200
    assert content.content == "# 报告正文".encode()


# ---- FR-7：正文下载的目录围栏 ----


def test_content_download_rejects_path_traversal_and_symlink(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    v1 = upload(client, team_id, source_kind="upload", path="reports/out.md", title="r", content="v1").json()["artifact"]
    v2 = upload(client, team_id, source_kind="upload", path="reports/out.md", title="r", content="v2").json()["artifact"]

    current = client.get(f"/api/teams/{team_id}/artifacts/{v2['artifact_id']}/content")
    assert current.status_code == 200
    assert current.content == b"v2"
    assert current.headers["content-disposition"] == "attachment; filename*=UTF-8''out.md"
    superseded = client.get(f"/api/teams/{team_id}/artifacts/{v1['artifact_id']}/content")
    assert superseded.status_code == 404
    assert superseded.json()["detail"] == "artifact_content_not_found"

    team_yaml = root / team_id / "team.yaml"
    index_path = root / team_id / "artifacts" / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    evil = {
        "artifact_id": "evil1escape1",
        "path": "../team.yaml",
        "title": "e",
        "mime": "text/yaml",
        "digest": sha256(team_yaml.read_bytes()),
        "version": 1,
        "source_kind": "upload",
        "source_run": "",
        "source_member": "",
        "team_id": team_id,
        "created_at": "2026-12-18T00:00:00+00:00",
    }
    link = {**evil, "artifact_id": "link1escape1", "path": "link.md"}
    bad = {
        "artifact_id": "bad1escape11",
        "path": "bad.md",
        "title": "b",
        "mime": "text/plain\r\nX-Injected: yes",
        "digest": sha256(b"bad"),
        "version": 1,
        "source_kind": "upload",
        "source_run": "",
        "source_member": "",
        "team_id": team_id,
        "created_at": "2026-12-18T00:00:00+00:00",
    }
    index["artifacts"].extend([evil, link, bad])
    index_path.write_text(json.dumps(index, ensure_ascii=False), encoding="utf-8")
    (root / team_id / "artifacts" / "link.md").symlink_to(team_yaml)
    (root / team_id / "artifacts" / "bad.md").write_bytes(b"bad")

    for artifact_id in ("evil1escape1", "link1escape1"):
        resp = client.get(f"/api/teams/{team_id}/artifacts/{artifact_id}/content")
        assert resp.status_code == 404, artifact_id
        assert resp.json()["detail"] == "artifact_content_not_found"
        assert "产物队" not in resp.text

    injected = client.get(f"/api/teams/{team_id}/artifacts/bad1escape11/content")
    assert injected.status_code == 200
    assert injected.content == b"bad"
    assert injected.headers["content-type"] == "application/octet-stream"
    assert "x-injected" not in injected.headers

    (root / team_id / "artifacts" / "reports" / "out.md").unlink()
    gone = client.get(f"/api/teams/{team_id}/artifacts/{v2['artifact_id']}/content")
    assert gone.status_code == 404
    assert gone.json()["detail"] == "artifact_content_not_found"
    for path in (
        f"/api/teams/{team_id}/artifacts/missing/content",
        f"/api/teams/{team_id}/artifacts/missing",
    ):
        resp = client.get(path)
        assert resp.status_code == 404
        assert resp.json()["detail"] == "artifact_not_found"
    missing_team = client.get("/api/teams/missing/artifacts/x/content")
    assert missing_team.status_code == 404
    assert missing_team.json()["detail"] == "team_not_found"


# ---- FR-8：开关、令牌与损坏的索引 ----


def test_artifact_routes_require_switch_and_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    for value in ("0", "false", " FALSE "):
        monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_off"))
        monkeypatch.setenv("AGX_TEAM_SPACE", value)
        app = create_studio_app()
        client = TestClient(app)
        assert client.get("/api/teams/abc/artifacts").status_code == 404
        assert client.get("/api/teams/abc/artifacts/x").status_code == 404
        assert client.get("/api/teams/abc/artifacts/x/content").status_code == 404
        assert client.post("/api/teams/abc/artifacts", json={}).status_code == 404
        assert getattr(app.state, "artifact_registry", None) is None
        assert client.get("/api/groups").status_code == 200

    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "secret-token")
    app = create_studio_app()
    client = TestClient(app)
    assert client.get("/api/teams/abc/artifacts").status_code == 401
    assert client.post("/api/teams/abc/artifacts", json={}).status_code == 401
    wrong = {"X-AGX-Desktop-Token": "wrong"}
    assert client.get("/api/teams/abc/artifacts", headers=wrong).status_code == 401
    assert client.post("/api/teams/abc/artifacts", json={}, headers=wrong).status_code == 401
    allowed = client.get("/api/teams/abc/artifacts", headers={"X-AGX-Desktop-Token": "secret-token"})
    assert allowed.status_code == 404
    assert allowed.json()["detail"] == "team_not_found"


def test_corrupt_artifact_index_returns_500(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    registered = upload(client, team_id, source_kind="upload", path="a.md", title="t", content="x")
    assert registered.status_code == 200
    artifact_id = registered.json()["artifact"]["artifact_id"]
    (root / team_id / "artifacts" / "index.json").write_text(
        json.dumps({"artifacts": [{"team_id": "x"}]}), encoding="utf-8"
    )

    listed = client.get(f"/api/teams/{team_id}/artifacts")
    assert listed.status_code == 500
    assert listed.json()["detail"] == "flow_storage_corrupt"
    posted = upload(client, team_id, source_kind="upload", path="a.md", title="t", content="x")
    assert posted.status_code == 500
    assert posted.json()["detail"] == "flow_storage_corrupt"
    content = client.get(f"/api/teams/{team_id}/artifacts/{artifact_id}/content")
    assert content.status_code == 500
    assert content.json()["detail"] == "flow_storage_corrupt"


# ---- 评审修复：保留名、不可落盘的输入、写入侧目录围栏与请求体形状 ----


def test_upload_under_reserved_index_name_is_rejected_and_team_stays_usable(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    valid = {"source_kind": "upload", "title": "t", "content": "x"}
    for path in ("index.json", "index.json/x.md", "index.json/a/b.md"):
        resp = upload(client, team_id, **valid, path=path)
        assert resp.status_code == 422, path
        assert resp.json()["detail"] == {
            "code": "invalid_artifact_payload",
            "errors": ["path must be a relative path without empty, '.' or '..' segments"],
        }
    # 不能在产物目录里留下名为 index.json 的目录。
    assert not (root / team_id / "artifacts").exists()

    ok = upload(client, team_id, **valid, path="a.md")
    assert ok.status_code == 200, ok.text
    listed = client.get(f"/api/teams/{team_id}/artifacts")
    assert listed.status_code == 200
    assert [item["path"] for item in listed.json()["artifacts"]] == ["a.md"]


def test_upload_rejects_unwritable_path_or_title_with_422(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    base = {"source_kind": "upload", "title": "t", "content": "x"}
    for body in ({**base, "path": "a\x00.md"}, {**base, "path": "a" * 256 + ".md"}):
        resp = upload(client, team_id, **body)
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == "invalid_artifact_payload"

    # 孤立代理字符无法经 httpx 的 json= 发送，这里直接发原始 JSON 文本。
    url = f"/api/teams/{team_id}/artifacts"
    for raw in (
        '{"source_kind": "upload", "path": "\\ud800.md", "title": "t", "content": "x"}',
        '{"source_kind": "upload", "path": "a.md", "title": "\\udfff", "content": "x"}',
    ):
        resp = client.post(url, content=raw, headers={"content-type": "application/json"})
        assert resp.status_code == 422, raw
        assert resp.json()["detail"]["code"] == "invalid_artifact_payload"
        assert "\\ud" not in resp.text

    assert client.get(url).json() == {"artifacts": []}
    assert not (root / team_id / "artifacts").exists()


def test_upload_does_not_write_through_symlink_escaping_artifacts_dir(artifact_client) -> None:
    client, _app, root = artifact_client
    team_id, _ = create_team(client)
    url = f"/api/teams/{team_id}/artifacts"
    artifacts_dir = root / team_id / "artifacts"
    artifacts_dir.mkdir(parents=True)
    outside = root.parent.parent / "outside"
    outside.mkdir()
    (artifacts_dir / "link").symlink_to(outside, target_is_directory=True)

    resp = upload(client, team_id, source_kind="upload", path="link/x.md", title="t", content="x")
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"] == {
        "code": "invalid_artifact_payload",
        "errors": ["path must resolve inside the team artifact space"],
    }
    assert list(outside.iterdir()) == []
    assert client.get(url).json() == {"artifacts": []}

    # 围栏只拦产物目录之外：目录内正常上传不受影响。
    ok = upload(client, team_id, source_kind="upload", path="docs/a.md", title="t", content="x")
    assert ok.status_code == 200, ok.text


def test_upload_non_object_body_returns_payload_error_shape(artifact_client) -> None:
    client, _app, _root = artifact_client
    team_id, _ = create_team(client)
    url = f"/api/teams/{team_id}/artifacts"
    for body in ("[]", '"text"', "42", "1.5", "true", "null", ""):
        resp = client.post(url, content=body, headers={"content-type": "application/json"})
        assert resp.status_code == 422, body
        assert resp.json()["detail"] == {
            "code": "invalid_artifact_payload",
            "errors": ["payload must be an object"],
        }
    assert client.get(url).json() == {"artifacts": []}
