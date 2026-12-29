#!/usr/bin/env python3
"""Offline coverage for local GitHub triggers and flow run provenance.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import subprocess
import threading
import time
from contextlib import asynccontextmanager
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agenticx.flow.store import FlowRun
from agenticx.studio.flow_routes import register_flow_routes
from agenticx.team.registry import TeamRegistry

GITHUB = {"repository": "near-team/sample.repo", "event": "both"}
DEFINITION = {
    "version": "1.1.0",
    "nodes": [
        {"id": "first", "type": "prompt", "config": {"instruction": "review"}},
        {"id": "last", "type": "prompt", "config": {"instruction": "summarize"}},
    ],
    "edges": [{"source": "first", "target": "last"}],
}


@pytest.fixture
def gh(monkeypatch):
    rows = [{"number": 10}]
    command = Mock(side_effect=lambda argv, **kw: subprocess.CompletedProcess(argv, 0, json.dumps(rows)))
    monkeypatch.setattr(subprocess, "run", command)
    return rows, command


def make_app(registry):
    @asynccontextmanager
    async def studio_lifespan(app):
        app.state.loop_thread = threading.get_ident()
        yield {"original": True}
        app.state.stopped = True

    app = FastAPI(lifespan=studio_lifespan)
    register_flow_routes(app, registry=registry, check_token=lambda token: None)
    app.state.flow_runner.executor = Mock()
    app.state.flow_runner.executor.execute.return_value = "result"
    return app


@pytest.fixture
def studio(tmp_path, gh):
    registry = TeamRegistry(tmp_path)
    team = registry.create_team("flows")
    payload = {"team_id": team.id, "name": "review", "definition": DEFINITION}
    app = make_app(registry)
    with TestClient(app) as client:
        yield client, app.state, payload
    assert app.state.stopped


def create(client, payload, github=GITHUB):
    response = client.post("/api/flows", json={**payload, "github": github})
    assert response.status_code == 200, response.text
    return response.json()["flow"]


def flows(client, body):
    return client.get("/api/flows", params={"team_id": body["team_id"]}).json()["flows"]


def runs(client, body):
    return client.get("/api/flows/runs", params={"team_id": body["team_id"]}).json()["runs"]


def test_manual_and_scheduled_runs_leave_legacy_source_unknown(studio, gh):
    client, state, payload = studio
    flow = client.post("/api/flows", json=payload).json()["flow"]
    assert "github" not in flow
    url = f"/api/flows/{flow['flow_id']}/runs"
    for extra, source in [({}, "manual"), ({"trigger_type": "schedule"}, "schedule")]:
        response = client.post(url, json={"team_id": flow["team_id"], **extra})
        assert response.status_code == 200
        run = response.json()["run"]
        state.flow_runner.wait_for_status(run["run_id"], {"succeeded"})
        assert run["trigger_type"] == source and "event_context" not in run
    assert {run["trigger_type"] for run in runs(client, payload)} == {"manual", "schedule"}
    run.pop("trigger_type")
    assert "trigger_type" not in FlowRun.from_dict(run).to_dict()
    for extra in [{"trigger_type": "github"}, {"trigger_type": None}, {"event_context": "forged"}]:
        assert client.post(url, json={"team_id": flow["team_id"], **extra}).status_code == 422
    gh[1].assert_not_called()
    assert state.flow_github.task is None


def test_strict_config_before_any_gh_request(studio, gh):
    client, _, payload = studio
    invalid = ["../repo", "a/..", "-x/repo", "a/b/c", "a/b?url=x", "a/b\n", "a/x;echo", 42]
    for config in [
        *({**GITHUB, "repository": repo} for repo in invalid),
        {**GITHUB, "event": []}, {**GITHUB, "event": "push"}, {**GITHUB, "cmd": "x"}, {}, None,
    ]:
        response = client.post("/api/flows", json={**payload, "github": config})
        assert response.status_code == 422, config
    denied = client.post("/api/flows", json={**payload, "github": GITHUB, "actor": "other"})
    assert denied.status_code == 403
    gh[1].assert_not_called()
    assert flows(client, payload) == []


@pytest.mark.parametrize("failure,reason", [
    (FileNotFoundError(), "未找到 gh"),
    (subprocess.TimeoutExpired("gh", 10), "超时"),
    (subprocess.CompletedProcess([], 1, "", "HTTP 403 private detail"), "403"),
    (subprocess.CompletedProcess([], 4, "", "private detail"), "登录"),
    (subprocess.CompletedProcess([], 0, '[{"number":true}]'), "数据"),
])
def test_bad_probe_does_not_save_a_flow(studio, gh, failure, reason):
    client, _, payload = studio
    gh[1].side_effect = [failure]
    response = client.post("/api/flows", json={**payload, "github": GITHUB})
    assert response.status_code == 503
    assert reason in response.json()["detail"] and "private detail" not in response.text
    assert flows(client, payload) == []


def test_listener_start_failure_does_not_save_a_flow(studio, monkeypatch):
    client, state, payload = studio
    monkeypatch.setattr(state.flow_github, "_start", Mock(side_effect=RuntimeError("unavailable")))
    response = client.post("/api/flows", json={**payload, "github": GITHUB})
    assert response.status_code == 503 and "启动" in response.json()["detail"]
    assert flows(client, payload) == []


def test_no_lifespan_cannot_claim_success(tmp_path, gh):
    registry = TeamRegistry(tmp_path)
    body = {"team_id": registry.create_team("t").id, "name": "test", "definition": DEFINITION}
    client = TestClient(make_app(registry))
    response = client.post("/api/flows", json={**body, "github": GITHUB})
    assert response.status_code == 503 and "启动" in response.json()["detail"]
    assert flows(client, body) == []
    gh[1].assert_not_called()


def test_restore_skips_unreadable_legacy_flow(tmp_path, gh):
    registry = TeamRegistry(tmp_path)
    team = registry.create_team("t")
    body = {"team_id": team.id, "name": "test", "definition": DEFINITION}
    with TestClient(make_app(registry)) as client:
        create(client, body)
    (tmp_path / team.id / "flows" / "old.yaml").write_bytes(b"\xff")
    app = make_app(registry)
    with TestClient(app):
        assert app.state.flow_github.task is not None
    assert app.state.stopped


def test_shared_repository_polled_once_per_sweep_with_per_flow_dedup(studio, gh):
    client, state, payload = studio
    rows, command = gh
    ids = {create(client, payload)["flow_id"] for _ in range(2)}
    assert command.call_count == 2
    rows.append({"number": 11})
    client.portal.call(state.flow_github.poll_once)
    assert command.call_count == 3
    history = runs(client, payload)
    assert len(history) == 2 and {run["flow_id"] for run in history} == ids
    for run in history:
        state.flow_runner.wait_for_status(run["run_id"], {"succeeded"})


@pytest.mark.parametrize("event,numbers", [
    ("issues", [11]), ("pull_request", [12]), ("both", [11, 12]),
])
def test_poll_filters_deduplicates_and_only_passes_safe_metadata(studio, gh, event, numbers):
    client, state, payload = studio
    rows, command = gh
    threads = []

    def respond(argv, **kwargs):
        threads.append(threading.get_ident())
        return subprocess.CompletedProcess(argv, 0, json.dumps(rows))

    command.side_effect = respond
    config = {**GITHUB, "event": event}
    flow = create(client, payload, config)
    assert flows(client, payload) == [flow]
    assert flow["github"] == config and "github_baseline" not in flow
    assert runs(client, payload) == []
    assert command.call_count == 1
    argv, kwargs = command.call_args.args[0], command.call_args.kwargs
    assert argv[:2] == ["gh", "api"] and "GET" in argv
    assert any(f"repos/{GITHUB['repository']}/issues?state=all" in arg for arg in argv)
    assert kwargs["shell"] is False and 0 < kwargs["timeout"] <= 15
    rows.extend([
        {"number": 12, "pull_request": {}, "title": "execute untrusted text"},
        {"number": 11, "body": "execute untrusted text"},
        {"number": 11}, {"number": 9},
    ])
    for _ in range(2):
        client.portal.call(state.flow_github.poll_once)
    assert state.loop_thread not in threads
    history = runs(client, payload)
    assert len(history) == len(numbers)
    assert sorted(int(run["event_context"].split("#")[-1]) for run in history) == numbers
    for run in history:
        assert run["trigger_type"] == "github"
        assert GITHUB["repository"] in run["event_context"]
        assert "untrusted" not in run["event_context"]
        state.flow_runner.wait_for_status(run["run_id"], {"succeeded"})
        first, last = [
            call.args[0] for call in state.flow_runner.executor.execute.call_args_list
            if call.args[0].run_id == run["run_id"]
        ]
        assert first.input_texts == (("github", run["event_context"]),)
        assert last.input_texts == (("last", "result"),)


def test_restart_recovers_watcher_without_replay_and_shutdown_stops_it(tmp_path, gh):
    registry = TeamRegistry(tmp_path)
    payload = {"team_id": registry.create_team("team").id, "name": "review", "definition": DEFINITION}
    rows, command = gh
    first = make_app(registry)
    with TestClient(first) as client:
        flow = create(client, payload)
        rows.append({"number": 11})
        client.portal.call(first.state.flow_github.poll_once)
        run = runs(client, payload)[0]
        first.state.flow_runner.wait_for_status(run["run_id"], {"succeeded"})
        task = first.state.flow_github.task
        client.patch(f"/api/flows/{flow['flow_id']}", json={"team_id": flow["team_id"], "name": "new"})
    assert first.state.stopped and task.done()
    rows.append({"number": 12})
    second = make_app(registry)
    with TestClient(second) as client:
        deadline = time.monotonic() + 3
        while len(runs(client, payload)) < 2 and time.monotonic() < deadline:
            client.portal.call(asyncio.sleep, 0.02)
        history = runs(client, payload)
        assert len(history) == 2 and history[0]["event_context"].endswith("#12")
        second.state.flow_runner.wait_for_status(history[0]["run_id"], {"succeeded"})
        assert command.call_count == 3
        assert client.delete(f"/api/flows/{flow['flow_id']}", params={"team_id": flow["team_id"]}).is_success
        client.portal.call(second.state.flow_github.poll_once)
        assert command.call_count == 3 and flows(client, payload) == []


def test_poll_errors_surface_then_clear_and_backlog_is_bounded(studio, gh):
    client, state, payload = studio
    rows, command = gh
    create(client, payload)
    respond = command.side_effect
    command.side_effect = FileNotFoundError()
    client.portal.call(state.flow_github.poll_once)
    assert "gh" in flows(client, payload)[0]["github_error"]
    rows.extend({"number": n} for n in range(11, 20))
    command.side_effect = respond
    state.flow_runner.max_active_runs = 0
    client.portal.call(state.flow_github.poll_once)
    assert runs(client, payload) == [] and flows(client, payload)[0]["github_error"]
    state.flow_runner.max_active_runs = 8
    client.portal.call(state.flow_github.poll_once)
    assert "github_error" not in flows(client, payload)[0]
    history = runs(client, payload)
    assert 0 < len(history) <= 4
    assert any(run["event_context"].endswith("#11") for run in history)
    for run in history:
        state.flow_runner.wait_for_status(run["run_id"], {"succeeded"})
