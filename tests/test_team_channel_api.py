#!/usr/bin/env python3
"""Studio API tests for /api/teams/{team_id}/channels/feishu* routes.

Run records are written through ``app.state.flow_store`` only; no test starts a
flow run, so nothing here reaches a model or Feishu.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agenticx.flow.store import FlowRun
from agenticx.studio.server import create_studio_app

SINGLE_NODE_DEFINITION = {
    "version": "1.1.0",
    "nodes": [{"id": "a", "type": "prompt", "config": {"instruction": "做点事"}}],
    "edges": [],
}
VIEW_KEYS = [
    "binding_id",
    "team_id",
    "chat_id",
    "flow_id",
    "status",
    "last_run_id",
    "last_run_status",
    "created_by",
    "created_at",
    "updated_at",
]


@pytest.fixture()
def channel_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home" / "teams"


def make_flow(client: TestClient, team_id: str, name: str) -> str:
    resp = client.post(
        "/api/flows",
        json={"team_id": team_id, "name": name, "definition": SINGLE_NODE_DEFINITION},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["flow"]["flow_id"]


def make_run(
    app: Any, team_id: str, flow_id: str, status: str, created_at: str
) -> FlowRun:
    run = app.state.flow_store.create_run(team_id, flow_id)
    run.status = status
    run.created_at = created_at
    app.state.flow_store.save_run(run)
    return run


# ---- FR-6：登记、列出、查询、解除 ----


def test_register_list_get_delete_binding_via_api(channel_client) -> None:
    client, _app, _root = channel_client
    team_id = client.post("/api/teams", json={"name": "群绑定队"}).json()["team"]["id"]
    flow_id = make_flow(client, team_id, "群流程")
    base = f"/api/teams/{team_id}/channels/feishu"

    created = client.post(
        base, json={"chat_id": "oc_chat01", "binding_id": "bind-1", "flow_id": flow_id}
    )
    assert created.status_code == 200, created.text
    assert set(created.json().keys()) == {"binding"}
    binding = created.json()["binding"]
    assert list(binding) == VIEW_KEYS
    assert binding["binding_id"] == "bind-1"
    assert binding["chat_id"] == "oc_chat01"
    assert binding["flow_id"] == flow_id
    assert binding["status"] == "active"
    assert binding["last_run_id"] is None
    assert binding["last_run_status"] is None
    assert binding["created_by"] == "local-owner"

    listed = client.get(base)
    assert listed.status_code == 200
    assert listed.json() == {"bindings": [binding]}

    detail = client.get(f"{base}/bind-1")
    assert detail.status_code == 200
    assert detail.json() == {"binding": binding, "card": None}

    deleted = client.delete(f"{base}/bind-1")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True}

    gone = client.get(f"{base}/bind-1")
    assert gone.status_code == 404
    assert gone.json()["detail"] == "channel_binding_not_found"
    assert client.get(base).json() == {"bindings": []}


# ---- FR-7：冲突与请求体校验 ----


def test_binding_conflicts_and_validation_via_api(channel_client) -> None:
    client, _app, _root = channel_client
    team_id = client.post("/api/teams", json={"name": "校验群"}).json()["team"]["id"]
    base = f"/api/teams/{team_id}/channels/feishu"
    first = client.post(base, json={"chat_id": "oc_a", "binding_id": "b1"})
    assert first.status_code == 200, first.text

    for body in ({"chat_id": "oc_b", "binding_id": "b1"}, {"chat_id": "oc_a", "binding_id": "b2"}):
        resp = client.post(base, json=body)
        assert resp.status_code == 409, body
        assert resp.json()["detail"] == "channel_binding_conflict"

    invalid_bodies = [
        {"chat_id": "", "binding_id": "b9"},
        {"chat_id": "oc_c"},
        {"chat_id": "oc_c", "binding_id": "b9", "bogus": 1},
        {"chat_id": "a" * 65, "binding_id": "b9"},
        {"chat_id": "oc c", "binding_id": "b9"},
        {"chat_id": 1, "binding_id": "b9"},
        {"chat_id": "oc_c", "binding_id": "b9", "flow_id": "ghostflow"},
    ]
    details = {}
    for body in invalid_bodies:
        resp = client.post(base, json=body)
        assert resp.status_code == 422, body
        assert isinstance(resp.json()["detail"], str), body
        details[json.dumps(body, sort_keys=True)] = resp.json()["detail"]

    assert (
        details[json.dumps({"chat_id": "oc_c"}, sort_keys=True)]
        == "binding_id must be a non-empty string of at most 64 characters "
        "using letters, digits, '_' or '-'"
    )
    assert (
        details[json.dumps({"chat_id": "oc_c", "binding_id": "b9", "bogus": 1}, sort_keys=True)]
        == "unknown field: bogus"
    )
    assert (
        details[
            json.dumps(
                {"chat_id": "oc_c", "binding_id": "b9", "flow_id": "ghostflow"},
                sort_keys=True,
            )
        ]
        == "flow_id must reference a flow of this team"
    )

    assert len(client.get(base).json()["bindings"]) == 1


# ---- FR-8：权限与团队不存在 ----


def test_binding_permission_and_team_not_found_via_api(channel_client) -> None:
    client, _app, _root = channel_client
    team_id = client.post("/api/teams", json={"name": "权限群", "actor": "alice"}).json()["team"]["id"]
    base = f"/api/teams/{team_id}/channels/feishu"

    denied = client.post(base, json={"chat_id": "oc_a", "binding_id": "b1", "actor": "bob"})
    assert denied.status_code == 403
    assert denied.json()["detail"] == "mentor_permission_denied"

    body_wins = client.post(
        f"{base}?actor=bob", json={"chat_id": "oc_a", "binding_id": "b1", "actor": "alice"}
    )
    assert body_wins.status_code == 200, body_wins.text

    denied_delete = client.delete(f"{base}/b1?actor=bob")
    assert denied_delete.status_code == 403
    assert denied_delete.json()["detail"] == "mentor_permission_denied"
    allowed_delete = client.delete(f"{base}/b1?actor=alice")
    assert allowed_delete.status_code == 200

    missing = f"/api/teams/missing/channels/feishu"
    for resp in (
        client.get(missing),
        client.post(missing, json={"chat_id": "oc_a", "binding_id": "b1"}),
        client.get(f"{missing}/b1"),
        client.delete(f"{missing}/b1"),
    ):
        assert resp.status_code == 404
        assert resp.json()["detail"] == "team_not_found"


# ---- FR-9：状态与最近运行 ----


def test_binding_status_and_latest_run_card(channel_client) -> None:
    client, app, root = channel_client
    team_id = client.post("/api/teams", json={"name": "状态队"}).json()["team"]["id"]
    f1 = make_flow(client, team_id, "群流程一")
    f2 = make_flow(client, team_id, "群流程二")
    base = f"/api/teams/{team_id}/channels/feishu"
    for body in (
        {"chat_id": "oc_a", "binding_id": "b-flow", "flow_id": f1},
        {"chat_id": "oc_b", "binding_id": "b-noflow"},
        {"chat_id": "oc_c", "binding_id": "b-missing", "flow_id": f2},
    ):
        resp = client.post(base, json=body)
        assert resp.status_code == 200, resp.text

    store = app.state.flow_store
    r1 = make_run(app, team_id, f1, "succeeded", "2026-12-18T01:00:00+00:00")
    r1.artifact_refs.append(
        {"artifact_id": "art1", "node_id": "a", "path": "out/r1.md", "title": "报告"}
    )
    r1.current_node_id = None
    store.save_run(r1)
    r2 = make_run(app, team_id, f1, "running", "2026-12-18T02:00:00+00:00")
    r3 = make_run(app, team_id, f2, "succeeded", "2026-12-18T03:00:00+00:00")

    deleted_flow = client.delete(f"/api/flows/{f2}?team_id={team_id}")
    assert deleted_flow.status_code == 200, deleted_flow.text

    side_team_id = client.post("/api/teams", json={"name": "旁队"}).json()["team"]["id"]
    side_run = dict(
        r1.to_dict(),
        run_id="rx",
        team_id=side_team_id,
        created_at="2026-12-18T09:00:00+00:00",
    )
    side_runs_dir = root / side_team_id / "flow_runs"
    side_runs_dir.mkdir(parents=True, exist_ok=True)
    (side_runs_dir / "rx.json").write_text(json.dumps(side_run), encoding="utf-8")

    listed = client.get(base)
    assert listed.status_code == 200
    bindings = listed.json()["bindings"]
    assert [b["binding_id"] for b in bindings] == ["b-flow", "b-noflow", "b-missing"]
    views = {b["binding_id"]: b for b in bindings}
    assert views["b-flow"]["status"] == "active"
    assert views["b-flow"]["last_run_id"] == r2.run_id
    assert views["b-flow"]["last_run_status"] == "running"
    assert views["b-noflow"]["status"] == "no_flow"
    assert views["b-noflow"]["last_run_id"] is None
    assert views["b-noflow"]["last_run_status"] is None
    assert views["b-missing"]["status"] == "flow_missing"
    assert views["b-missing"]["last_run_id"] == r3.run_id
    assert views["b-missing"]["last_run_status"] == "succeeded"

    flow_detail = client.get(f"{base}/b-flow")
    assert flow_detail.status_code == 200
    assert flow_detail.json()["card"] == {
        "team_id": team_id,
        "run_id": r2.run_id,
        "flow_id": f1,
        "status": "running",
        "current_node_id": "a",
        "artifact_refs": [],
        "updated_at": store.get_run(r2.run_id).updated_at,
    }
    missing_detail = client.get(f"{base}/b-missing")
    assert missing_detail.status_code == 200
    assert missing_detail.json()["card"] == {
        "team_id": team_id,
        "run_id": r3.run_id,
        "flow_id": f2,
        "status": "succeeded",
        "current_node_id": "a",
        "artifact_refs": [],
        "updated_at": store.get_run(r3.run_id).updated_at,
    }
    noflow_detail = client.get(f"{base}/b-noflow")
    assert noflow_detail.status_code == 200
    assert noflow_detail.json()["card"] is None

    side_listed = client.get(f"/api/teams/{side_team_id}/channels/feishu")
    assert side_listed.status_code == 200
    assert side_listed.json() == {"bindings": []}


# ---- FR-10：开关与令牌 ----


def test_channel_routes_require_switch_and_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    requests = [
        ("GET", "/api/teams/x/channels/feishu"),
        ("POST", "/api/teams/x/channels/feishu"),
        ("GET", "/api/teams/x/channels/feishu/b1"),
        ("DELETE", "/api/teams/x/channels/feishu/b1"),
    ]

    def send(client: TestClient, method: str, url: str, headers: dict | None = None):
        body = {"chat_id": "oc_a", "binding_id": "b1"} if method == "POST" else None
        return client.request(method, url, json=body, headers=headers)

    for value in ("0", "false", " FALSE "):
        monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_off"))
        monkeypatch.setenv("AGX_TEAM_SPACE", value)
        app = create_studio_app()
        client = TestClient(app)
        for method, url in requests:
            assert send(client, method, url).status_code == 404, (value, method, url)
        assert getattr(app.state, "channel_registry", None) is None
        assert client.get("/api/groups").status_code == 200

    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "secret-token")
    app = create_studio_app()
    client = TestClient(app)
    for method, url in requests:
        assert send(client, method, url).status_code == 401, (method, url)
        wrong = {"X-AGX-Desktop-Token": "wrong"}
        assert send(client, method, url, wrong).status_code == 401, (method, url)
    allowed = client.get(
        "/api/teams/x/channels/feishu", headers={"X-AGX-Desktop-Token": "secret-token"}
    )
    assert allowed.status_code == 404
    assert allowed.json()["detail"] == "team_not_found"


# ---- FR-11：绑定文件损坏 ----


def test_corrupt_channels_yaml_returns_500(channel_client) -> None:
    client, _app, root = channel_client
    team_id = client.post("/api/teams", json={"name": "损坏群"}).json()["team"]["id"]
    base = f"/api/teams/{team_id}/channels/feishu"
    created = client.post(base, json={"chat_id": "oc_a", "binding_id": "b1"})
    assert created.status_code == 200, created.text
    channels_yaml = root / team_id / "channels.yaml"
    channels_yaml.write_text("not: [valid: yaml", encoding="utf-8")

    listed = client.get(base)
    assert listed.status_code == 500
    assert listed.json()["detail"] == "team_storage_corrupt"
    second = client.post(base, json={"chat_id": "oc_b", "binding_id": "b2"})
    assert second.status_code == 500
    assert second.json()["detail"] == "team_storage_corrupt"

    assert channels_yaml.read_text(encoding="utf-8") == "not: [valid: yaml"


# ---- 评审修复：未知键不能展开成关键字参数 ----


def test_binding_request_with_colliding_unknown_keys_returns_422(channel_client) -> None:
    client, _app, root = channel_client
    team_id = client.post("/api/teams", json={"name": "未知键群"}).json()["team"]["id"]
    base = f"/api/teams/{team_id}/channels/feishu"

    for body, detail in (
        ({"chat_id": "oc_a", "binding_id": "b1", "team_id": "other"}, "unknown field: team_id"),
        ({"chat_id": "oc_a", "binding_id": "b1", "self": 1}, "unknown field: self"),
        ({"chat_id": "oc_a", "binding_id": "b1", "team_id": "x", "self": 1}, "unknown field: self"),
        ({"chat_id": "oc_a", "binding_id": "b1", "flow_id": "", "zzz": 1}, "unknown field: zzz"),
    ):
        resp = client.post(base, json=body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"] == detail, body

    assert client.get(base).json() == {"bindings": []}
    assert not (root / team_id / "channels.yaml").exists()


def test_binding_unknown_key_is_reported_after_team_and_permission(channel_client) -> None:
    client, _app, _root = channel_client
    team_id = client.post("/api/teams", json={"name": "顺序群"}).json()["team"]["id"]
    base = f"/api/teams/{team_id}/channels/feishu"
    body = {"chat_id": "oc_a", "binding_id": "b1", "zzz": 1}

    missing = client.post("/api/teams/missing-team/channels/feishu", json=body)
    assert missing.status_code == 404, missing.text
    assert missing.json()["detail"] == "team_not_found"

    denied = client.post(base, json={**body, "actor": "someone-else"})
    assert denied.status_code == 403, denied.text
    assert denied.json()["detail"] == "mentor_permission_denied"

    invalid = client.post(base, json=body)
    assert invalid.status_code == 422, invalid.text
    assert invalid.json()["detail"] == "unknown field: zzz"


def test_binding_request_key_named_like_registry_parameter_returns_422(channel_client) -> None:
    client, _app, _root = channel_client
    team_id = client.post("/api/teams", json={"name": "同名键群"}).json()["team"]["id"]
    resp = client.post(
        f"/api/teams/{team_id}/channels/feishu",
        json={"chat_id": "oc_a", "binding_id": "b1", "unknown": 1},
    )
    assert resp.status_code == 422, resp.text
