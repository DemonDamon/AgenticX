#!/usr/bin/env python3
"""Studio API tests for /api/flows* routes and the AGX_TEAM_SPACE switch.

Covers the API side of FR-5, FR-7, FR-8, FR-11, FR-13 and FR-14 of the flow runner
plan. Every run replaces ``app.state.flow_runner.executor`` with a fake executor
before it starts, so no test reaches a real model.

Author: Damon Li
"""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import pytest
from fastapi.testclient import TestClient

from agenticx.flow.executor import NodeExecutionRequest
from agenticx.studio.server import create_studio_app

FLOW_KEYS = [
    "flow_id",
    "team_id",
    "name",
    "description",
    "definition",
    "created_by",
    "created_at",
    "updated_at",
]
RUN_KEYS = [
    "run_id",
    "team_id",
    "flow_id",
    "flow_version",
    "status",
    "current_node_id",
    "definition",
    "node_runs",
    "artifact_refs",
    "returns",
    "error",
    "created_by",
    "created_at",
    "updated_at",
    "trigger_type",
]
FLOW_THREAD_PREFIXES = ("flow-run-", "flow-node-")
WAIT_TIMEOUT = 5.0


# ---- 构造函数（与 tests/test_flow_runner.py 一致） ----


def prompt(node_id: str, instruction: str = "做点事") -> Dict[str, Any]:
    return {"id": node_id, "type": "prompt", "config": {"instruction": instruction}}


def role_step(node_id: str, config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    merged: Dict[str, Any] = {"agent_id": "reviewer", "instruction": "审一遍"}
    merged.update(config or {})
    return {"id": node_id, "type": "role_step", "config": merged}


def human_confirm(node_id: str, config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    merged: Dict[str, Any] = {"approver": "mentor"}
    merged.update(config or {})
    return {"id": node_id, "type": "human_confirm", "config": merged}


def condition(
    node_id: str, true_target: str, false_target: str, predicate: str = "ok"
) -> Dict[str, Any]:
    return {
        "id": node_id,
        "type": "condition",
        "config": {
            "predicate": predicate,
            "true_target": true_target,
            "false_target": false_target,
        },
    }


def artifact_out(
    node_id: str, source_node: str, config: Optional[Dict[str, Any]] = None
) -> Dict[str, Any]:
    merged: Dict[str, Any] = {"title_template": "报告", "path_template": "reports/out.md"}
    merged.update(config or {})
    merged["source_node"] = source_node
    return {"id": node_id, "type": "artifact_out", "config": merged}


def edge(source: str, target: str, branch: Optional[str] = None) -> Dict[str, Any]:
    result: Dict[str, Any] = {"source": source, "target": target}
    if branch is not None:
        result["branch"] = branch
    return result


def v11(nodes: List[Any], edges: List[Any]) -> Dict[str, Any]:
    return {"version": "1.1.0", "nodes": nodes, "edges": edges}


def flow_a(
    member_id: str,
    *,
    predicate: str = 'last.output contains "ready"',
    agent_id: Optional[str] = None,
) -> Dict[str, Any]:
    write = role_step(
        "write",
        {
            "agent_id": agent_id if agent_id is not None else member_id,
            "instruction": "撰写",
            "input_refs": ["collect"],
            "output_contract": "markdown",
        },
    )
    return v11(
        [
            prompt("collect", "收集资料"),
            condition("check", "write", "collect", predicate),
            write,
            human_confirm("gate", {"summary": "请确认"}),
            artifact_out("save", "write", {"path_template": "reports/{{run_id}}.md"}),
        ],
        [
            edge("collect", "check"),
            edge("check", "write", "true"),
            edge("check", "collect", "false"),
            edge("write", "gate"),
            edge("gate", "save"),
            edge("gate", "write", "return"),
        ],
    )


def flow_b() -> Dict[str, Any]:
    return v11(
        [prompt("draft"), human_confirm("gate"), prompt("save")],
        [edge("draft", "gate"), edge("gate", "save"), edge("gate", "draft", "return")],
    )


def flow_c() -> Dict[str, Any]:
    return v11([prompt("draft"), human_confirm("gate")], [edge("draft", "gate")])


def flow_f() -> Dict[str, Any]:
    return v11([prompt("slow"), prompt("end")], [edge("slow", "end")])


class ScriptedExecutor:
    """Returns the scripted output per node; a callable receives the 1-based call count."""

    def __init__(self, outputs: Optional[Dict[str, Any]] = None) -> None:
        self.outputs = outputs or {}
        self.calls: List[NodeExecutionRequest] = []
        self._counts: Dict[str, int] = {}

    def execute(self, request: NodeExecutionRequest) -> str:
        self.calls.append(request)
        output = self.outputs.get(request.node_id)
        if callable(output):
            count = self._counts.get(request.node_id, 0) + 1
            self._counts[request.node_id] = count
            return str(output(count))
        if output is not None:
            return str(output)
        return f"<{request.node_id} done>"


# ---- 夹具与辅助函数 ----


def flow_threads() -> List[threading.Thread]:
    return [
        thread
        for thread in threading.enumerate()
        if thread.name.startswith(FLOW_THREAD_PREFIXES)
    ]


def join_flow_threads(timeout: float = WAIT_TIMEOUT) -> None:
    deadline = time.monotonic() + timeout
    for thread in flow_threads():
        thread.join(max(0.0, deadline - time.monotonic()))


@pytest.fixture()
def flow_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home" / "teams"
    join_flow_threads()
    assert [thread.name for thread in flow_threads() if thread.is_alive()] == []


def create_team(client: TestClient) -> Tuple[str, str]:
    team = client.post("/api/teams", json={"name": "流程队"}).json()["team"]
    member = client.post(
        f"/api/teams/{team['id']}/members",
        json={
            "member_kind": "agent",
            "avatar_id": "av-reviewer",
            "role_key": "reviewer",
            "card": {"prompt": "你是评审"},
        },
    ).json()["member"]
    return team["id"], member["member_id"]


def save_flow(
    client: TestClient, team_id: str, definition: Dict[str, Any], name: str = "周报流程"
) -> Dict[str, Any]:
    resp = client.post("/api/flows", json={"team_id": team_id, "name": name, "definition": definition})
    assert resp.status_code == 200, resp.text
    return resp.json()["flow"]


def start_run(client: TestClient, team_id: str, flow_id: str) -> Dict[str, Any]:
    resp = client.post(f"/api/flows/{flow_id}/runs", json={"team_id": team_id})
    assert resp.status_code == 200, resp.text
    assert resp.json()["run"]["trigger_type"] == "manual"
    return resp.json()["run"]


def use_executor(app, executor: Any) -> None:
    app.state.flow_runner.executor = executor


def wait_status(
    client: TestClient, run_id: str, statuses: Set[str], timeout: float = WAIT_TIMEOUT
) -> Dict[str, Any]:
    deadline = time.monotonic() + timeout
    while True:
        run = client.get(f"/api/flows/runs/{run_id}").json()["run"]
        if run["status"] in statuses:
            return run
        if time.monotonic() > deadline:
            raise AssertionError(f"run {run_id} never reached {sorted(statuses)}: {run['status']}")
        time.sleep(0.05)


def without_at(record: Dict[str, Any]) -> Dict[str, Any]:
    assert isinstance(record["at"], str) and record["at"], record
    return {key: value for key, value in record.items() if key != "at"}


# ---- FR-14：接口、开关与令牌 ----


def test_compose_is_a_draft_and_checks_team_access(flow_client, monkeypatch) -> None:
    client, _, _root = flow_client
    team_id, member_id = create_team(client)
    monkeypatch.setattr("agenticx.flow.compose._ask_model", lambda *args: None)
    body = {"team_id": team_id, "description": "@reviewer review", "agent_ids": [member_id]}
    response = client.post("/api/flows/compose", json=body)
    assert response.status_code == 200, response.text
    draft = response.json()
    assert draft["mode"] == "rules"
    assert draft["definition"]["nodes"][0]["config"]["agent_id"] == member_id
    assert client.get("/api/flows", params={"team_id": team_id}).json() == {"flows": []}
    assert client.post("/api/flows/compose", json={**body, "actor": "alice"}).status_code == 403
    assert client.post("/api/flows/compose", json={**body, "agent_ids": ["unknown"]}).status_code == 422
    assert client.post("/api/flows/compose", json={**body, "extra": "bad"}).status_code == 422


def test_flow_crud_via_api(flow_client) -> None:
    client, _app, _root = flow_client
    team_id, member_id = create_team(client)

    created = client.post(
        "/api/flows",
        json={"team_id": team_id, "name": "周报流程", "definition": flow_a(member_id)},
    )
    assert created.status_code == 200, created.text
    assert set(created.json().keys()) == {"flow"}
    flow = created.json()["flow"]
    assert list(flow.keys()) == FLOW_KEYS
    assert flow["definition"]["nodes"][0]["id"] == "collect"
    flow_id = flow["flow_id"]

    listed = client.get("/api/flows", params={"team_id": team_id})
    assert listed.status_code == 200
    assert listed.json() == {"flows": [flow]}
    detail = client.get(f"/api/flows/{flow_id}", params={"team_id": team_id})
    assert detail.status_code == 200
    assert detail.json() == {"flow": flow}

    patched = client.patch(f"/api/flows/{flow_id}", json={"team_id": team_id, "name": "新名字"})
    assert patched.status_code == 200
    assert patched.json()["flow"]["name"] == "新名字"
    assert patched.json()["flow"]["definition"] == flow["definition"]

    forbidden = client.patch(
        f"/api/flows/{flow_id}", json={"team_id": team_id, "actor": "alice", "name": "x"}
    )
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"
    forbidden = client.delete(f"/api/flows/{flow_id}", params={"team_id": team_id, "actor": "alice"})
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"

    deleted = client.delete(f"/api/flows/{flow_id}", params={"team_id": team_id})
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True}
    missing = client.get(f"/api/flows/{flow_id}", params={"team_id": team_id})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "flow_not_found"


def test_flow_validation_errors_via_api(flow_client) -> None:
    client, _app, _root = flow_client
    team_id, member_id = create_team(client)

    for resp in (
        client.get("/api/flows", params={"team_id": "missing"}),
        client.get("/api/flows/abc", params={"team_id": "missing"}),
        client.delete("/api/flows/abc", params={"team_id": "missing"}),
    ):
        assert resp.status_code == 404
        assert resp.json()["detail"] == "team_not_found"

    empty = {"version": "1.1.0", "nodes": [], "edges": []}
    cases = [
        ({"team_id": team_id, "name": "x", "definition": empty}, "invalid_flow_definition"),
        ({"team_id": team_id, "name": "x", "bogus": 1}, "invalid_flow_payload"),
        ({"team_id": team_id, "name": "x"}, "invalid_flow_payload"),
        ({"team_id": team_id, "name": "x", "definition": flow_a(member_id, predicate="ok")}, "invalid_flow_predicate"),
        ({"team_id": team_id, "name": "x", "definition": flow_a(member_id, agent_id="ghost")}, "flow_agent_member_not_found"),
    ]
    for body, code in cases:
        resp = client.post("/api/flows", json=body)
        assert resp.status_code == 422, body
        assert resp.json()["detail"]["code"] == code, body
        assert client.get("/api/flows", params={"team_id": team_id}).json()["flows"] == []
    assert client.post(
        "/api/flows", json={"team_id": team_id, "name": "x", "definition": empty}
    ).json()["detail"] == {
        "code": "invalid_flow_definition",
        "errors": ["工作流节点数量须为 1 至 20 个，实际 0 个"],
    }


def test_flow_routes_require_switch_and_token(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    for value in ("0", "false", " FALSE "):
        monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_off"))
        monkeypatch.setenv("AGX_TEAM_SPACE", value)
        app = create_studio_app()
        client = TestClient(app)
        assert client.get("/api/flows").status_code == 404
        assert client.post("/api/flows", json={}).status_code == 404
        assert client.post("/api/flows/runs/abc/decision", json={"approved": True}).status_code == 404
        assert getattr(app.state, "flow_runner", None) is None
        assert client.get("/api/teams").status_code == 404
        assert client.get("/api/groups").status_code == 200

    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", "secret-token")
    app = create_studio_app()
    client = TestClient(app)
    routes = [
        ("get", "/api/flows?team_id=x", None),
        ("post", "/api/flows", {"team_id": "x", "name": "n", "definition": {}}),
        ("get", "/api/flows/abc?team_id=x", None),
        ("patch", "/api/flows/abc", {"team_id": "x", "name": "n"}),
        ("delete", "/api/flows/abc?team_id=x", None),
        ("post", "/api/flows/abc/runs", {"team_id": "x"}),
        ("get", "/api/flows/abc/runs?team_id=x", None),
        ("get", "/api/flows/runs?team_id=x", None),
        ("get", "/api/flows/runs/abc", None),
        ("post", "/api/flows/runs/abc/decision", {"approved": True}),
        ("post", "/api/flows/runs/abc/cancel", {}),
    ]
    for method, url, body in routes:
        kwargs = {"json": body} if body is not None else {}
        assert getattr(client, method)(url, **kwargs).status_code == 401, (method, url)
        headers = {"X-AGX-Desktop-Token": "wrong"}
        assert getattr(client, method)(url, headers=headers, **kwargs).status_code == 401, (method, url)

    allowed = client.get("/api/flows?team_id=x", headers={"X-AGX-Desktop-Token": "secret-token"})
    assert allowed.status_code == 404
    assert allowed.json()["detail"] == "team_not_found"


def test_run_lists_and_get_via_api(flow_client) -> None:
    client, app, _root = flow_client
    team_id, _member_id = create_team(client)
    flow = save_flow(client, team_id, flow_f(), name="f")
    use_executor(app, ScriptedExecutor())
    first = start_run(client, team_id, flow["flow_id"])
    second = start_run(client, team_id, flow["flow_id"])
    wait_status(client, first["run_id"], {"succeeded"})
    wait_status(client, second["run_id"], {"succeeded"})

    listed = client.get("/api/flows/runs", params={"team_id": team_id})
    assert listed.status_code == 200
    assert set(listed.json().keys()) == {"runs"}
    runs = listed.json()["runs"]
    assert len(runs) == 2
    assert runs[0]["created_at"] >= runs[1]["created_at"]
    # 按 created_at 倒序：后启动的在前。
    assert [run["run_id"] for run in runs] == [second["run_id"], first["run_id"]]
    assert all(list(run.keys()) == RUN_KEYS for run in runs)

    by_flow = client.get(f"/api/flows/{flow['flow_id']}/runs", params={"team_id": team_id})
    assert by_flow.status_code == 200
    assert by_flow.json() == {"runs": runs}

    missing_team = client.get("/api/flows/runs", params={"team_id": "missing"})
    assert missing_team.status_code == 404
    assert missing_team.json()["detail"] == "team_not_found"
    missing_run = client.get("/api/flows/runs/missing")
    assert missing_run.status_code == 404
    assert missing_run.json()["detail"] == "flow_run_not_found"

    detail = client.get(f"/api/flows/runs/{first['run_id']}")
    assert detail.status_code == 200
    assert detail.json() == {"run": runs[1]}
    assert runs[1]["current_node_id"] is None
    assert runs[1]["node_runs"]["end"]["status"] == "succeeded"


def test_routes_do_not_shadow_each_other(flow_client) -> None:
    client, _app, _root = flow_client
    team_id, member_id = create_team(client)
    flow = save_flow(client, team_id, flow_a(member_id))

    listed = client.get("/api/flows/runs", params={"team_id": team_id})
    assert listed.status_code == 200
    assert listed.json() == {"runs": []}
    missing_team = client.get("/api/flows/runs", params={"team_id": "missing"})
    assert missing_team.status_code == 404
    assert missing_team.json()["detail"] == "team_not_found"
    missing_flow_team = client.get(f"/api/flows/{flow['flow_id']}", params={"team_id": "missing"})
    assert missing_flow_team.status_code == 404
    assert missing_flow_team.json()["detail"] == "team_not_found"


# ---- FR-5：启动 ----


def test_start_run_returns_full_record_and_runs_in_background(flow_client) -> None:
    client, app, _root = flow_client
    team_id, member_id = create_team(client)
    flow = save_flow(client, team_id, flow_a(member_id))
    use_executor(app, ScriptedExecutor({"collect": "draft ready"}))

    resp = client.post(f"/api/flows/{flow['flow_id']}/runs", json={"team_id": team_id})
    assert resp.status_code == 200, resp.text
    assert set(resp.json().keys()) == {"run"}
    run = resp.json()["run"]
    assert list(run.keys()) == RUN_KEYS
    assert run["status"] == "running"
    assert run["flow_version"] == "1.1.0"
    assert run["current_node_id"] == "collect"
    assert run["node_runs"] == {}
    assert run["created_by"] == "local-owner"
    assert run["definition"] == flow["definition"]
    assert run["created_at"] and run["updated_at"]
    assert run["flow_id"] == flow["flow_id"] and run["team_id"] == team_id

    run = wait_status(client, run["run_id"], {"waiting_human"})
    assert run["current_node_id"] == "gate"
    assert "save" not in run["node_runs"]

    missing_team_id = client.post(f"/api/flows/{flow['flow_id']}/runs", json={})
    assert missing_team_id.status_code == 422
    assert missing_team_id.json()["detail"] == {
        "code": "invalid_flow_payload",
        "errors": ["team_id is required"],
    }
    unknown_team = client.post(f"/api/flows/{flow['flow_id']}/runs", json={"team_id": "missing"})
    assert unknown_team.status_code == 404
    assert unknown_team.json()["detail"] == "team_not_found"
    unknown_field = client.post(f"/api/flows/{flow['flow_id']}/runs", json={"team_id": team_id, "bogus": 1})
    assert unknown_field.status_code == 422
    assert unknown_field.json()["detail"] == {
        "code": "invalid_flow_payload",
        "errors": ["unknown field: bogus"],
    }


# ---- FR-7：人工确认门 ----


def test_gate_decision_api_approve_continue_and_errors(flow_client) -> None:
    client, app, _root = flow_client
    team_id, _member_id = create_team(client)
    flow = save_flow(client, team_id, flow_b())
    use_executor(app, ScriptedExecutor())
    run = wait_status(client, start_run(client, team_id, flow["flow_id"])["run_id"], {"waiting_human"})
    run_id = run["run_id"]
    decision_url = f"/api/flows/runs/{run_id}/decision"

    forbidden = client.post(decision_url, json={"approved": True, "actor": "alice"})
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"
    assert client.get(f"/api/flows/runs/{run_id}").json()["run"]["status"] == "waiting_human"

    not_boolean = client.post(decision_url, json={"approved": "yes", "actor": "mentor"})
    assert not_boolean.status_code == 422
    assert not_boolean.json()["detail"] == {
        "code": "invalid_flow_payload",
        "errors": ["approved must be a boolean"],
    }
    unknown_field = client.post(decision_url, json={"approved": True, "bogus": 1, "actor": "mentor"})
    assert unknown_field.status_code == 422
    assert unknown_field.json()["detail"]["code"] == "invalid_flow_payload"
    long_comment = client.post(decision_url, json={"approved": True, "comment": "x" * 2001, "actor": "mentor"})
    assert long_comment.status_code == 422
    assert long_comment.json()["detail"]["errors"] == ["comment must be a string of at most 2000 characters"]

    approved = client.post(decision_url, json={"approved": True, "comment": "可以", "actor": "mentor"})
    assert approved.status_code == 200, approved.text
    assert set(approved.json().keys()) == {"run"}
    assert approved.json()["run"]["status"] == "running"
    finished = wait_status(client, run_id, {"succeeded"})
    decision = finished["node_runs"]["gate"]["decision"]
    assert without_at(decision) == {"approved": True, "comment": "可以", "actor": "mentor"}
    assert decision["at"]

    repeated = client.post(decision_url, json={"approved": True, "actor": "mentor"})
    assert repeated.status_code == 409
    assert repeated.json()["detail"] == "flow_run_not_waiting"
    missing = client.post("/api/flows/runs/missing/decision", json={"approved": True})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "flow_run_not_found"

    other = wait_status(client, start_run(client, team_id, flow["flow_id"])["run_id"], {"waiting_human"})
    creator = client.post(
        f"/api/flows/runs/{other['run_id']}/decision", json={"approved": True, "actor": "local-owner"}
    )
    assert creator.status_code == 200, creator.text


def test_gate_waits_without_decision_via_api(flow_client) -> None:
    client, app, _root = flow_client
    team_id, _member_id = create_team(client)
    flow = save_flow(client, team_id, flow_b())
    use_executor(app, ScriptedExecutor())
    run_id = start_run(client, team_id, flow["flow_id"])["run_id"]
    wait_status(client, run_id, {"waiting_human"})

    # 没有决策时运行不前进：执行线程都已退出，再读一次状态不变。
    join_flow_threads()
    run = client.get(f"/api/flows/runs/{run_id}").json()["run"]
    assert run["status"] == "waiting_human"
    assert "save" not in run["node_runs"]
    assert run["artifact_refs"] == []


# ---- FR-8：拒绝 ----


def test_reject_via_api_returns_or_goes_back(flow_client) -> None:
    client, app, _root = flow_client
    team_id, member_id = create_team(client)
    use_executor(app, ScriptedExecutor())
    ended_flow = save_flow(client, team_id, flow_c(), name="c")
    run_id = wait_status(
        client, start_run(client, team_id, ended_flow["flow_id"])["run_id"], {"waiting_human"}
    )["run_id"]
    returned = client.post(
        f"/api/flows/runs/{run_id}/decision",
        json={"approved": False, "comment": "不要了", "actor": "mentor"},
    )
    assert returned.status_code == 200, returned.text
    run = returned.json()["run"]
    assert run["status"] == "returned"
    assert run["returns"][0]["to_node_id"] is None
    assert run["returns"][0]["reason"] == "rejected"
    assert run["current_node_id"] is None

    loop_flow = save_flow(client, team_id, flow_a(member_id), name="a")
    use_executor(app, ScriptedExecutor({"collect": "draft ready", "write": lambda n: f"报告 v{n}"}))
    run_id = wait_status(
        client, start_run(client, team_id, loop_flow["flow_id"])["run_id"], {"waiting_human"}
    )["run_id"]
    rejected = client.post(
        f"/api/flows/runs/{run_id}/decision",
        json={"approved": False, "comment": "补证据", "actor": "mentor"},
    )
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["run"]["status"] == "running"
    run = wait_status(client, run_id, {"waiting_human"})
    assert run["returns"][-1]["to_node_id"] == "write"
    assert run["node_runs"]["write"]["attempts"] == 2
    assert run["node_runs"]["collect"]["attempts"] == 1


# ---- FR-11：取消 ----


def test_cancel_api(flow_client) -> None:
    client, app, _root = flow_client
    team_id, _member_id = create_team(client)
    flow = save_flow(client, team_id, flow_b())
    use_executor(app, ScriptedExecutor())
    run_id = wait_status(client, start_run(client, team_id, flow["flow_id"])["run_id"], {"waiting_human"})["run_id"]
    cancel_url = f"/api/flows/runs/{run_id}/cancel"

    forbidden = client.post(cancel_url, json={"actor": "alice"})
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "mentor_permission_denied"
    cancelled = client.post(cancel_url, json={})
    assert cancelled.status_code == 200, cancelled.text
    assert set(cancelled.json().keys()) == {"run"}
    assert cancelled.json()["run"]["status"] == "cancelled"
    assert cancelled.json()["run"]["current_node_id"] == "gate"
    repeated = client.post(cancel_url, json={})
    assert repeated.status_code == 409
    assert repeated.json()["detail"] == "flow_run_not_active"
    missing = client.post("/api/flows/runs/missing/cancel", json={})
    assert missing.status_code == 404
    assert missing.json()["detail"] == "flow_run_not_found"


# ---- FR-13：进程中断后的处理 ----


def test_restart_marks_old_runs_failed_on_route_registration(flow_client, tmp_path: Path) -> None:
    client, app, _root = flow_client
    team_id, _member_id = create_team(client)
    flow = save_flow(client, team_id, flow_b())
    use_executor(app, ScriptedExecutor())
    waiting_id = wait_status(
        client, start_run(client, team_id, flow["flow_id"])["run_id"], {"waiting_human"}
    )["run_id"]
    never_started = app.state.flow_store.create_run(team_id, flow["flow_id"])

    app2 = create_studio_app()
    client2 = TestClient(app2)
    for run_id in (waiting_id, never_started.run_id):
        run = client2.get(f"/api/flows/runs/{run_id}").json()["run"]
        assert run["status"] == "failed"
        assert run["error"]["code"] == "flow_run_interrupted"
    assert app.state.flow_runner is not app2.state.flow_runner
