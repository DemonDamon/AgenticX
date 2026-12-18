#!/usr/bin/env python3
"""Tests for the flow store, the executor adapter and the FlowRun state machine.

Covers the store-level checks of FR-2 and FR-4 to FR-13 of the flow runner plan.
Every run uses a fake executor: no test reaches a real model or the network.

Author: Damon Li
"""

from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable, Dict, List, Optional, Tuple

import pytest
import yaml

from agenticx.flow.executor import (
    STEP_SYSTEM_PROMPT,
    AvatarStepExecutor,
    NodeExecutionError,
    NodeExecutionRequest,
)
from agenticx.flow.runner import FlowRunner
from agenticx.flow.store import (
    FlowNotFoundError,
    FlowPermissionDeniedError,
    FlowRunLimitError,
    FlowRunNotActiveError,
    FlowRunNotWaitingError,
    FlowStore,
    FlowValidationError,
)
from agenticx.team.artifacts import ArtifactRegistry
from agenticx.team.registry import TeamNotFoundError, TeamRegistry

FLOW_THREAD_PREFIXES = ("flow-run-", "flow-node-")
WAIT_TIMEOUT = 5.0


# ---- 构造函数（与 tests/test_flow_definition.py 一致） ----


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
    path_template: str = "reports/{{run_id}}.md",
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
            artifact_out("save", "write", {"path_template": path_template}),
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


def flow_b(gate_config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    return v11(
        [prompt("draft"), human_confirm("gate", gate_config), prompt("save")],
        [edge("draft", "gate"), edge("gate", "save"), edge("gate", "draft", "return")],
    )


def flow_c(gate_config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    return v11([prompt("draft"), human_confirm("gate", gate_config)], [edge("draft", "gate")])


def flow_d() -> Dict[str, Any]:
    return v11(
        [
            prompt("a"),
            condition("q1", "left", "right", 'a.output contains "go-left"'),
            prompt("left"),
            prompt("right"),
            condition("q2", "out", "right", 'last.output contains "ok"'),
            prompt("out"),
        ],
        [
            edge("a", "q1"),
            edge("q1", "left", "true"),
            edge("q1", "right", "false"),
            edge("left", "q2"),
            edge("right", "q2"),
            edge("q2", "out", "true"),
            edge("q2", "right", "false"),
        ],
    )


def flow_e() -> Dict[str, Any]:
    return v11(
        [prompt("a"), condition("c", "b", "a", 'last.output contains "never"'), prompt("b")],
        [edge("a", "c"), edge("c", "b", "true"), edge("c", "a", "false")],
    )


def flow_f() -> Dict[str, Any]:
    return v11([prompt("slow"), prompt("end")], [edge("slow", "end")])


def flow_g() -> Dict[str, Any]:
    return v11(
        [prompt("e"), condition("c", "z", "e", "z.output non_empty"), prompt("z")],
        [edge("e", "c"), edge("c", "z", "true"), edge("c", "e", "false")],
    )


def flow_h(source_first: bool = False) -> Dict[str, Any]:
    save = artifact_out(
        "save", "late", {"title_template": "t", "path_template": "out/{{run_id}}.md"}
    )
    # source_first 让 late 先于 save 执行，这样 save 运行时 source_node 已有输出。
    edges = [edge("start", "late"), edge("late", "save")] if source_first else [
        edge("start", "save"),
        edge("save", "late"),
    ]
    return v11([prompt("start"), save, prompt("late")], edges)


# ---- 假执行器 ----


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


class BlockingExecutor:
    """Blocks on ``gate_event`` for ``node_id`` until the test sets the event."""

    def __init__(self, gate_event: threading.Event, node_id: str = "slow") -> None:
        self.gate_event = gate_event
        self.node_id = node_id

    def execute(self, request: NodeExecutionRequest) -> str:
        if request.node_id == self.node_id:
            self.gate_event.wait()
        return f"<{request.node_id} done>"


class FailingExecutor:
    def __init__(self, node_id: str, error: BaseException) -> None:
        self.node_id = node_id
        self.error = error

    def execute(self, request: NodeExecutionRequest) -> str:
        if request.node_id == self.node_id:
            raise self.error
        return f"<{request.node_id} done>"


# ---- 等待与线程清理 ----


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


def wait_until(check: Callable[[], Any], timeout: float = WAIT_TIMEOUT) -> Any:
    deadline = time.monotonic() + timeout
    while True:
        value = check()
        if value:
            return value
        if time.monotonic() > deadline:
            raise AssertionError("timed out waiting for the expected condition")
        time.sleep(0.05)


def without_at(record: Dict[str, Any]) -> Dict[str, Any]:
    assert isinstance(record["at"], str) and record["at"], record
    return {key: value for key, value in record.items() if key != "at"}


def make_team(registry: TeamRegistry):
    team = registry.create_team("流程队")
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-reviewer",
        role_key="reviewer",
        card={"prompt": "你是评审"},
    )
    return team, member


@pytest.fixture()
def env(tmp_path: Path):
    registry = TeamRegistry(root=tmp_path / "teams")
    team, member = make_team(registry)
    store = FlowStore(registry)
    artifacts = ArtifactRegistry(registry.root)
    gate_event = threading.Event()
    runner = FlowRunner(store, ScriptedExecutor(), artifacts)
    yield SimpleNamespace(
        registry=registry,
        team=team,
        member=member,
        store=store,
        artifacts=artifacts,
        runner=runner,
        gate_event=gate_event,
    )
    join_flow_threads()
    assert [thread.name for thread in flow_threads() if thread.is_alive()] == []


def start(env, flow, runner: Optional[FlowRunner] = None, actor: str = "local-owner"):
    return (runner or env.runner).start(
        team_id=env.team.id, flow_id=flow.flow_id, actor=actor
    )


# ---- FR-2 / FR-4：存储层 ----


def test_store_rejects_invalid_predicate_member_and_placeholder(env) -> None:
    def definition(**overrides: Any) -> Dict[str, Any]:
        return flow_a(env.member.member_id, **overrides)

    invalid = [
        ("p1", {"predicate": "ok"}, "invalid_flow_predicate", "节点 check"),
        ("p2", {"predicate": 'save.output contains "x"'}, "invalid_flow_predicate", None),
        ("m1", {"agent_id": "ghost"}, "flow_agent_member_not_found", "ghost"),
        ("t1", {"path_template": "reports/{{title}}.md"}, "invalid_flow_template", "{{title}}"),
        ("t2", {"path_template": "reports/{{run_id.md"}, "invalid_flow_template", "未闭合"),
    ]
    for name, overrides, code, fragment in invalid:
        with pytest.raises(FlowValidationError) as excinfo:
            env.store.create_flow(env.team.id, name=name, definition=definition(**overrides))
        assert excinfo.value.code == code, name
        if fragment is not None:
            assert fragment in excinfo.value.errors[0], name

    accepted = env.store.create_flow(
        env.team.id,
        name="ok",
        definition=definition(predicate='write.output contains "x"'),
    )
    assert accepted.definition["nodes"][1]["config"]["predicate"] == 'write.output contains "x"'
    assert env.store.list_flows(env.team.id) == [accepted]


def test_store_flow_crud_persists_normalized_yaml(env) -> None:
    flow = env.store.create_flow(env.team.id, name=" 周报流程 ", definition=flow_a(env.member.member_id))
    loaded = env.store.get_flow(env.team.id, flow.flow_id)
    assert loaded.name == "周报流程"
    assert loaded.created_by == "local-owner"
    assert loaded.definition["nodes"][0]["id"] == "collect"
    assert loaded.definition["nodes"][0]["config"]["instruction"] == "收集资料"

    path = env.registry.root / env.team.id / "flows" / f"{flow.flow_id}.yaml"
    assert path.exists()
    assert yaml.safe_load(path.read_text(encoding="utf-8")) == flow.to_dict()
    assert env.store.list_flows(env.team.id) == [flow]

    updated = env.store.update_flow(env.team.id, flow.flow_id, {"name": "新名字"})
    assert updated.name == "新名字"
    assert updated.definition == flow.definition
    assert updated.updated_at != updated.created_at

    env.store.delete_flow(env.team.id, flow.flow_id)
    assert not path.exists()
    with pytest.raises(FlowNotFoundError) as excinfo:
        env.store.get_flow(env.team.id, flow.flow_id)
    assert excinfo.value.code == "flow_not_found"


def test_store_rejects_non_creator_and_unknown_fields(env) -> None:
    definition = flow_a(env.member.member_id)
    flow = env.store.create_flow(env.team.id, name="x", definition=definition)
    with pytest.raises(FlowPermissionDeniedError):
        env.store.create_flow(env.team.id, name="x", definition=definition, actor="alice")
    with pytest.raises(FlowPermissionDeniedError):
        env.store.update_flow(env.team.id, flow.flow_id, {"name": "y"}, actor="alice")
    with pytest.raises(FlowPermissionDeniedError):
        env.store.delete_flow(env.team.id, flow.flow_id, actor="alice")

    with pytest.raises(FlowValidationError) as excinfo:
        env.store.update_flow(env.team.id, flow.flow_id, {"bogus": 1})
    assert excinfo.value.errors == ["unknown field: bogus"]
    with pytest.raises(FlowValidationError) as excinfo:
        env.store.update_flow(env.team.id, flow.flow_id, {})
    assert excinfo.value.errors == ["no fields to update"]
    with pytest.raises(FlowValidationError) as excinfo:
        env.store.create_flow(env.team.id, name="", definition=definition)
    assert excinfo.value.code == "invalid_flow_payload"
    with pytest.raises(TeamNotFoundError):
        env.store.list_flows("missing")


def test_store_rejects_invalid_definition_with_messages(env) -> None:
    empty = {"version": "1.1.0", "nodes": [], "edges": []}
    with pytest.raises(FlowValidationError) as excinfo:
        env.store.create_flow(env.team.id, name="坏定义", definition=empty)
    assert excinfo.value.code == "invalid_flow_definition"
    assert excinfo.value.errors == ["工作流节点数量须为 1 至 20 个，实际 0 个"]
    with pytest.raises(FlowValidationError) as excinfo:
        env.store.create_flow(env.team.id, name="坏定义", definition="x")
    assert excinfo.value.code == "invalid_flow_definition"
    assert excinfo.value.errors == ["工作流定义须为对象"]


# ---- FR-5：启动 ----


def test_start_creates_running_record_and_runs_in_background(env) -> None:
    flow = env.store.create_flow(env.team.id, name="f", definition=flow_f())
    runner = FlowRunner(env.store, BlockingExecutor(env.gate_event), env.artifacts)
    run = start(env, flow, runner)

    assert run.status == "running"
    assert run.current_node_id == "slow"
    assert run.flow_version == "1.1.0"
    assert run.definition == flow.definition
    assert run.created_by == "local-owner"
    assert run.node_runs == {}
    assert run.artifact_refs == []
    assert run.returns == []
    assert run.error is None
    assert re.match(r"^[0-9a-f]{12}$", run.run_id)
    assert env.store.get_run(run.run_id).to_dict() == run.to_dict()
    assert (env.registry.root / env.team.id / "flow_runs" / f"{run.run_id}.json").exists()
    assert runner.active_count() == 1

    env.gate_event.set()
    final = runner.wait_for_status(run.run_id, {"succeeded"})
    assert final.current_node_id is None
    assert final.node_runs["slow"].status == "succeeded"
    assert final.node_runs["end"].status == "succeeded"
    join_flow_threads()
    assert runner.active_count() == 0


def test_start_rechecks_members_and_rejects_non_creator(env) -> None:
    flow = env.store.create_flow(env.team.id, name="a", definition=flow_a(env.member.member_id))
    with pytest.raises(FlowPermissionDeniedError):
        start(env, flow, actor="alice")

    env.registry.delete_member(env.team.id, env.member.member_id)
    with pytest.raises(FlowValidationError) as excinfo:
        start(env, flow)
    assert excinfo.value.code == "flow_agent_member_not_found"

    with pytest.raises(TeamNotFoundError):
        env.runner.start(team_id="missing", flow_id=flow.flow_id, actor="local-owner")
    with pytest.raises(FlowNotFoundError) as excinfo:
        env.runner.start(team_id=env.team.id, flow_id="ghost", actor="local-owner")
    assert excinfo.value.code == "flow_not_found"


def test_active_run_limit_and_single_worker_per_run(env) -> None:
    runner = FlowRunner(
        env.store, BlockingExecutor(env.gate_event), env.artifacts, max_active_runs=1
    )
    first_flow = env.store.create_flow(env.team.id, name="f1", definition=flow_f())
    second_flow = env.store.create_flow(env.team.id, name="f2", definition=flow_f())
    first = start(env, first_flow, runner)
    assert runner.active_count() == 1
    assert runner._spawn(first.run_id) is False

    with pytest.raises(FlowRunLimitError) as excinfo:
        start(env, second_flow, runner)
    assert excinfo.value.code == "flow_run_limit_reached"

    env.gate_event.set()
    runner.wait_for_status(first.run_id, {"succeeded"})
    join_flow_threads()
    second = start(env, second_flow, runner)
    assert runner.active_count() == 1
    runner.wait_for_status(second.run_id, {"succeeded"})
    assert runner.active_count() == 0


# ---- FR-6：文本节点经注入的执行器执行 ----


def test_prompt_and_role_step_execute_through_injected_executor(env) -> None:
    flow = env.store.create_flow(env.team.id, name="a", definition=flow_a(env.member.member_id))
    # 第二次输出须含 "ready" 才能通过流程 A 的条件节点；长度 600 字符用来验证摘要截断。
    second_output = "ready" + "x" * 594
    executor = ScriptedExecutor(
        {"collect": lambda n: "draft v1" if n == 1 else second_output, "write": "# 报告正文"}
    )
    run = start(env, flow, FlowRunner(env.store, executor, env.artifacts))
    run = env.runner.wait_for_status(run.run_id, {"waiting_human"})

    assert [call.node_id for call in executor.calls] == ["collect", "collect", "write"]
    assert [call.node_type for call in executor.calls] == ["prompt", "prompt", "role_step"]
    node_runs = run.node_runs
    assert node_runs["collect"].attempts == 2
    assert node_runs["collect"].output_summary == second_output[:500]
    assert node_runs["collect"].started_at and node_runs["collect"].ended_at
    assert node_runs["collect"].ended_at >= node_runs["collect"].started_at
    write_call = executor.calls[2]
    assert write_call.team_id == env.team.id
    assert write_call.run_id == run.run_id
    assert write_call.flow_id == flow.flow_id
    assert write_call.agent_id == env.member.member_id
    assert write_call.instruction == "撰写"
    assert write_call.output_contract == "markdown"
    assert write_call.input_texts == (("collect", second_output),)
    assert node_runs["write"].output_summary == "# 报告正文"
    assert node_runs["check"].output_summary == "true"


def test_avatar_step_executor_maps_member_and_avatar_to_messages(env) -> None:
    resolver_calls: List[Dict[str, Any]] = []

    class FakeLLM:
        messages = None

        def invoke(self, messages: List[Dict[str, str]]) -> Any:
            self.messages = messages
            return SimpleNamespace(content="模型输出")

    def fake_resolver(**kwargs: Any) -> Any:
        resolver_calls.append(kwargs)
        return llm

    llm = FakeLLM()
    avatar = SimpleNamespace(default_provider="p1", default_model="m1")
    def keep_given_names(provider: Optional[str], model: Optional[str]) -> Tuple[str, str]:
        return provider or "", model or ""

    executor = AvatarStepExecutor(
        env.registry,
        avatar_registry=SimpleNamespace(get_avatar=lambda avatar_id: avatar),
        llm_resolver=fake_resolver,
        name_resolver=keep_given_names,
    )
    role_request = NodeExecutionRequest(
        team_id=env.team.id,
        run_id="r1",
        flow_id="f1",
        node_id="write",
        node_type="role_step",
        instruction="撰写",
        input_texts=(("collect", "资料"),),
        agent_id=env.member.member_id,
        output_contract="markdown",
    )

    assert executor.execute(role_request) == "模型输出"
    assert resolver_calls == [{"provider_name": "p1", "model": "m1"}]
    assert llm.messages == [
        {"role": "system", "content": "你是评审"},
        {"role": "user", "content": "指令：\n撰写\n\n输入：\n[collect]\n资料\n\n输出要求：\nmarkdown"},
    ]

    prompt_request = NodeExecutionRequest(
        team_id=env.team.id,
        run_id="r1",
        flow_id="f1",
        node_id="p",
        node_type="prompt",
        instruction="做点事",
        input_texts=(),
    )
    executor.execute(prompt_request)
    assert resolver_calls[-1] == {"provider_name": None, "model": None}
    assert llm.messages == [
        {"role": "system", "content": STEP_SYSTEM_PROMPT},
        {"role": "user", "content": "指令：\n做点事"},
    ]

    with pytest.raises(NodeExecutionError) as excinfo:
        executor.execute(
            NodeExecutionRequest(
                team_id=env.team.id,
                run_id="r1",
                flow_id="f1",
                node_id="write",
                node_type="role_step",
                instruction="撰写",
                input_texts=(),
                agent_id="ghost",
            )
        )
    assert excinfo.value.code == "flow_agent_member_not_found"

    without_avatar = AvatarStepExecutor(
        env.registry,
        avatar_registry=SimpleNamespace(get_avatar=lambda avatar_id: None),
        llm_resolver=fake_resolver,
        name_resolver=keep_given_names,
    )
    without_avatar.execute(role_request)
    assert resolver_calls[-1] == {"provider_name": None, "model": None}


def test_empty_model_selection_uses_the_active_model(env) -> None:
    resolver_calls: List[Dict[str, Any]] = []

    class FakeLLM:
        def invoke(self, messages: List[Dict[str, str]]) -> Any:
            return SimpleNamespace(content="OK")

    def fake_resolver(**kwargs: Any) -> Any:
        resolver_calls.append(kwargs)
        return FakeLLM()

    executor = AvatarStepExecutor(
        env.registry,
        llm_resolver=fake_resolver,
        name_resolver=lambda provider, model: ("active-provider", "deepseek-v4.1-flash"),
    )
    executor.execute(
        NodeExecutionRequest(
            team_id=env.team.id,
            run_id="r1",
            flow_id="f1",
            node_id="p",
            node_type="prompt",
            instruction="做点事",
            input_texts=(),
        )
    )
    assert resolver_calls == [{"provider_name": "active-provider", "model": "deepseek-v4.1-flash"}]


def test_executor_error_fails_the_node_and_the_run(env) -> None:
    flow = env.store.create_flow(env.team.id, name="f", definition=flow_f())
    executor = FailingExecutor("slow", RuntimeError("boom"))
    run = start(env, flow, FlowRunner(env.store, executor, env.artifacts))
    run = env.runner.wait_for_status(run.run_id, {"failed"})

    assert run.status == "failed"
    assert run.error == {"code": "flow_node_failed", "message": "节点 slow 执行失败：boom", "node_id": "slow"}
    assert run.node_runs["slow"].status == "failed"
    assert run.current_node_id == "slow"
    assert "end" not in run.node_runs


# ---- FR-7：人工确认门 ----


def test_gate_waits_until_decided_and_resumes_on_approve(env) -> None:
    flow = env.store.create_flow(env.team.id, name="b", definition=flow_b())
    executor = ScriptedExecutor()
    runner = FlowRunner(env.store, executor, env.artifacts)
    run = start(env, flow, runner)
    run = runner.wait_for_status(run.run_id, {"waiting_human"})
    assert run.current_node_id == "gate"
    assert run.node_runs["gate"].status == "running"
    assert "save" not in run.node_runs
    assert runner.active_count() == 0

    # 没有决策时运行不前进：执行线程都已退出，再读一次状态不变。
    join_flow_threads()
    run = env.store.get_run(run.run_id)
    assert run.status == "waiting_human"
    assert "save" not in run.node_runs
    assert executor.calls[-1].node_id == "draft"

    resumed = runner.decide(run.run_id, approved=True, comment="", actor="mentor")
    assert resumed.status == "running"
    final = runner.wait_for_status(run.run_id, {"succeeded"})
    assert final.node_runs["gate"].status == "succeeded"
    assert final.node_runs["gate"].output_summary == "approved"
    assert without_at(final.node_runs["gate"].decision) == {
        "approved": True,
        "comment": "",
        "actor": "mentor",
    }
    assert final.node_runs["gate"].attempts == 1
    assert final.node_runs["save"].status == "succeeded"
    save_calls = [call for call in executor.calls if call.node_id == "save"]
    assert len(save_calls) == 1
    assert save_calls[0].input_texts == (("last", "<draft done>"),)
    assert final.current_node_id is None


def test_gate_cannot_be_skipped_by_any_config(env) -> None:
    strict = env.store.create_flow(
        env.team.id,
        name="c2",
        definition=flow_c({"approver": "mentor", "allow_return": False, "on_timeout": "fail"}),
    )
    run = start(env, strict)
    env.runner.wait_for_status(run.run_id, {"waiting_human"})
    join_flow_threads()
    run = env.store.get_run(run.run_id)
    assert run.status == "waiting_human"
    assert run.error is None

    timeout_return = env.store.create_flow(
        env.team.id,
        name="b-return",
        definition=flow_b({"approver": "mentor", "on_timeout": "return"}),
    )
    run = start(env, timeout_return)
    env.runner.wait_for_status(run.run_id, {"waiting_human"})
    join_flow_threads()
    run = env.store.get_run(run.run_id)
    assert run.status == "waiting_human"
    assert run.returns == []


# ---- FR-8：拒绝 ----


def test_reject_with_return_edge_goes_back_to_target_only(env) -> None:
    flow = env.store.create_flow(env.team.id, name="a", definition=flow_a(env.member.member_id))
    executor = ScriptedExecutor({"collect": "draft ready", "write": lambda n: f"报告 v{n}"})
    runner = FlowRunner(env.store, executor, env.artifacts)
    run = start(env, flow, runner)
    runner.wait_for_status(run.run_id, {"waiting_human"})

    rejected = runner.decide(run.run_id, approved=False, comment="补证据", actor="mentor")
    assert rejected.status == "running"
    assert without_at(rejected.returns[-1]) == {
        "from_node_id": "gate",
        "to_node_id": "write",
        "reason": "rejected",
        "comment": "补证据",
    }
    assert rejected.node_runs["gate"].status == "rejected"
    assert rejected.node_runs["gate"].decision["approved"] is False
    assert rejected.node_runs["gate"].attempts == 1
    run = runner.wait_for_status(run.run_id, {"waiting_human"})
    assert run.returns == rejected.returns
    assert run.node_runs["gate"].attempts == 2
    # 第二次等待时上一轮的拒绝记录已被清空。
    assert run.node_runs["gate"].decision is None
    assert run.node_runs["write"].attempts == 2
    assert run.node_runs["write"].output_summary == "报告 v2"
    assert run.node_runs["collect"].attempts == 1
    assert run.node_runs["check"].attempts == 1
    assert [call.node_id for call in executor.calls] == ["collect", "write", "write"]
    assert executor.calls[-1].input_texts == (("collect", "draft ready"), ("last", "报告 v1"))

    runner.decide(run.run_id, approved=True, comment="", actor="mentor")
    final = runner.wait_for_status(run.run_id, {"succeeded"})
    artifact_path = env.registry.root / env.team.id / "artifacts" / "reports" / f"{run.run_id}.md"
    assert artifact_path.read_text(encoding="utf-8") == "报告 v2"
    assert len(final.artifact_refs) == 1


def test_reject_without_return_edge_ends_returned(env) -> None:
    flow = env.store.create_flow(env.team.id, name="c", definition=flow_c())
    runner = env.runner
    run = start(env, flow)
    runner.wait_for_status(run.run_id, {"waiting_human"})

    run = runner.decide(run.run_id, approved=False, comment="不要了", actor="mentor")
    assert run.status == "returned"
    assert run.current_node_id is None
    assert run.error is None
    assert [without_at(record) for record in run.returns] == [
        {"from_node_id": "gate", "to_node_id": None, "reason": "rejected", "comment": "不要了"}
    ]
    assert run.returns[0]["at"]
    assert run.node_runs["gate"].status == "rejected"
    assert run.node_runs["gate"].output_summary == "rejected"
    assert runner.active_count() == 0


def test_decision_requires_approver_or_creator_and_waiting_status(env) -> None:
    runner = env.runner
    first_flow = env.store.create_flow(env.team.id, name="c1", definition=flow_c())
    second_flow = env.store.create_flow(env.team.id, name="c2", definition=flow_c())
    first = start(env, first_flow)
    second = start(env, second_flow)
    runner.wait_for_status(first.run_id, {"waiting_human"})
    runner.wait_for_status(second.run_id, {"waiting_human"})

    with pytest.raises(FlowPermissionDeniedError):
        runner.decide(first.run_id, approved=True, comment="", actor="alice")
    untouched = env.store.get_run(first.run_id)
    assert untouched.status == "waiting_human"
    assert untouched.node_runs["gate"].decision is None

    runner.decide(first.run_id, approved=True, comment="", actor="local-owner")
    runner.wait_for_status(first.run_id, {"succeeded"})
    with pytest.raises(FlowRunNotWaitingError) as excinfo:
        runner.decide(first.run_id, approved=True, comment="", actor="mentor")
    assert excinfo.value.code == "flow_run_not_waiting"

    runner.decide(second.run_id, approved=True, comment="", actor="mentor")
    with pytest.raises(FlowRunNotWaitingError):
        runner.decide(second.run_id, approved=True, comment="", actor="mentor")

    with pytest.raises(FlowNotFoundError) as excinfo:
        runner.decide("missing", approved=True, comment="", actor="mentor")
    assert excinfo.value.code == "flow_run_not_found"


# ---- FR-9：条件判定 ----


def test_condition_true_follows_true_edge_without_return_record(env) -> None:
    flow = env.store.create_flow(env.team.id, name="a", definition=flow_a(env.member.member_id))
    run = start(env, flow, FlowRunner(env.store, ScriptedExecutor({"collect": "draft ready"}), env.artifacts))
    run = env.runner.wait_for_status(run.run_id, {"waiting_human"})
    assert run.node_runs["check"].output_summary == "true"
    assert run.returns == []
    assert run.node_runs["collect"].attempts == 1


def test_condition_false_records_return_and_continues(env) -> None:
    flow = env.store.create_flow(env.team.id, name="a", definition=flow_a(env.member.member_id))
    executor = ScriptedExecutor({"collect": lambda n: "draft v1" if n == 1 else "draft ready"})
    run = start(env, flow, FlowRunner(env.store, executor, env.artifacts))
    run = env.runner.wait_for_status(run.run_id, {"waiting_human"})
    assert len(run.returns) == 1
    assert without_at(run.returns[0]) == {
        "from_node_id": "check",
        "to_node_id": "collect",
        "reason": "condition_false",
        "comment": "",
    }
    assert run.node_runs["check"].output_summary == "true"
    assert run.node_runs["collect"].attempts == 2
    assert run.node_runs["check"].attempts == 2


def test_condition_false_does_not_rerun_other_passed_branches(env) -> None:
    flow = env.store.create_flow(env.team.id, name="d", definition=flow_d())
    executor = ScriptedExecutor(
        {"a": "go-left please", "left": "draft without marker", "right": "fixed ok"}
    )
    run = start(env, flow, FlowRunner(env.store, executor, env.artifacts))
    run = env.runner.wait_for_status(run.run_id, {"succeeded"})

    assert len(run.returns) == 1
    assert without_at(run.returns[0]) == {
        "from_node_id": "q2",
        "to_node_id": "right",
        "reason": "condition_false",
        "comment": "",
    }
    assert {node_id: node_run.attempts for node_id, node_run in run.node_runs.items()} == {
        "a": 1,
        "q1": 1,
        "left": 1,
        "right": 1,
        "q2": 2,
        "out": 1,
    }
    assert run.node_runs["left"].status == "succeeded"
    assert run.node_runs["out"].status == "succeeded"
    assert [call.node_id for call in executor.calls] == ["a", "left", "right", "out"]


def test_condition_with_unresolvable_reference_fails_the_run(env) -> None:
    flow = env.store.create_flow(env.team.id, name="g", definition=flow_g())
    run = start(env, flow)
    run = env.runner.wait_for_status(run.run_id, {"failed"})
    assert run.error == {
        "code": "flow_predicate_reference_unresolved",
        "message": "predicate 引用的输出不存在：z.output",
        "node_id": "c",
    }
    assert run.node_runs["c"].status == "failed"
    assert run.current_node_id == "c"
    assert "z" not in run.node_runs


# ---- FR-10：产物落盘 ----


def test_artifact_out_registers_source_output_and_backfills_artifact_refs(env) -> None:
    flow = env.store.create_flow(env.team.id, name="a", definition=flow_a(env.member.member_id))
    runner = FlowRunner(
        env.store, ScriptedExecutor({"collect": "draft ready", "write": "# 报告正文"}), env.artifacts
    )
    run = start(env, flow, runner)
    runner.wait_for_status(run.run_id, {"waiting_human"})
    runner.decide(run.run_id, approved=True, comment="", actor="mentor")
    run = runner.wait_for_status(run.run_id, {"succeeded"})

    index_path = env.registry.root / env.team.id / "artifacts" / "index.json"
    records = json.loads(index_path.read_text(encoding="utf-8"))["artifacts"]
    assert len(records) == 1
    record = records[0]
    assert run.artifact_refs == [
        {
            "artifact_id": record["artifact_id"],
            "node_id": "save",
            "path": f"reports/{run.run_id}.md",
            "title": "报告",
        }
    ]
    assert run.node_runs["save"].output_summary == record["artifact_id"]
    artifact_path = env.registry.root / env.team.id / "artifacts" / "reports" / f"{run.run_id}.md"
    assert artifact_path.read_text(encoding="utf-8") == "# 报告正文"
    assert record["source_run"] == run.run_id
    assert record["source_member"] == env.member.member_id
    assert record["mime"] == "text/markdown"
    assert record["title"] == "报告"


def test_artifact_out_rejects_path_escaping_artifacts_dir(env, monkeypatch: pytest.MonkeyPatch) -> None:
    # 流程 H 原本的边让 save 先于 late 执行，source_node 必然没有输出，走不到路径校验；
    # 这里让 late 先执行，才能测到展开后的路径逃出产物目录。
    flow = env.store.create_flow(env.team.id, name="h", definition=flow_h(source_first=True))
    monkeypatch.setattr("agenticx.flow.runner.expand_template", lambda value, values: "../escape.md")
    run = start(env, flow)
    run = env.runner.wait_for_status(run.run_id, {"failed"})

    assert run.error["code"] == "flow_artifact_path_invalid"
    assert run.error["node_id"] == "save"
    assert run.error["message"].startswith("非法的产物路径")
    assert not (env.registry.root / env.team.id / "artifacts" / "escape.md").exists()
    assert not (env.registry.root / env.team.id / "escape.md").exists()
    assert run.artifact_refs == []


def test_artifact_out_with_missing_source_output_fails_the_run(env) -> None:
    flow = env.store.create_flow(env.team.id, name="h", definition=flow_h())
    run = start(env, flow)
    run = env.runner.wait_for_status(run.run_id, {"failed"})

    assert run.error == {
        "code": "flow_artifact_source_missing",
        "message": "节点 save 的 source_node 还没有输出：late",
        "node_id": "save",
    }


# ---- FR-11：取消 ----


def test_cancel_running_run_discards_late_result(env) -> None:
    flow = env.store.create_flow(env.team.id, name="f", definition=flow_f())
    runner = FlowRunner(env.store, BlockingExecutor(env.gate_event), env.artifacts)
    run = start(env, flow, runner)

    def slow_is_running() -> bool:
        node_run = env.store.get_run(run.run_id).node_runs.get("slow")
        return node_run is not None and node_run.status == "running"

    wait_until(slow_is_running)
    run = runner.cancel(run.run_id)
    assert run.status == "cancelled"
    assert run.current_node_id == "slow"
    assert run.node_runs["slow"].status == "cancelled"
    assert run.error is None

    # 迟到的结果被丢弃：等执行线程退出后状态不变。
    env.gate_event.set()
    join_flow_threads()
    run = env.store.get_run(run.run_id)
    assert run.status == "cancelled"
    assert "end" not in run.node_runs
    assert runner.active_count() == 0


def test_cancel_waiting_run_and_reject_cancel_on_terminal_run(env) -> None:
    waiting_flow = env.store.create_flow(env.team.id, name="b", definition=flow_b())
    waiting = start(env, waiting_flow)
    env.runner.wait_for_status(waiting.run_id, {"waiting_human"})

    run = env.runner.cancel(waiting.run_id)
    assert run.status == "cancelled"
    assert run.current_node_id == "gate"
    with pytest.raises(FlowRunNotWaitingError):
        env.runner.decide(waiting.run_id, approved=True, comment="", actor="mentor")
    with pytest.raises(FlowRunNotActiveError) as excinfo:
        env.runner.cancel(waiting.run_id)
    assert excinfo.value.code == "flow_run_not_active"

    finished_flow = env.store.create_flow(env.team.id, name="f", definition=flow_f())
    finished = start(env, finished_flow)
    env.runner.wait_for_status(finished.run_id, {"succeeded"})
    with pytest.raises(FlowRunNotActiveError):
        env.runner.cancel(finished.run_id)


# ---- FR-12：超时与尝试次数上限 ----


def test_node_timeout_fails_the_run(env) -> None:
    runner = FlowRunner(
        env.store, BlockingExecutor(env.gate_event), env.artifacts, node_timeout_seconds=0.3
    )
    flow = env.store.create_flow(env.team.id, name="f", definition=flow_f())
    run = start(env, flow, runner)
    run = runner.wait_for_status(run.run_id, {"failed"})
    assert run.error == {"code": "flow_node_timeout", "message": "节点 slow 执行超时（>0s）", "node_id": "slow"}
    assert run.node_runs["slow"].status == "failed"
    assert run.current_node_id == "slow"

    env.gate_event.set()
    join_flow_threads()
    assert env.store.get_run(run.run_id).status == "failed"


def test_node_attempts_exhaustion_fails_the_run(env) -> None:
    flow = env.store.create_flow(env.team.id, name="e", definition=flow_e())
    executor = ScriptedExecutor({"a": "x"})
    run = start(env, flow, FlowRunner(env.store, executor, env.artifacts))
    run = env.runner.wait_for_status(run.run_id, {"failed"})

    assert run.error == {
        "code": "flow_node_attempts_exceeded",
        "message": "节点 a 的尝试次数超过上限 5",
        "node_id": "a",
    }
    assert run.node_runs["a"].attempts == 5
    assert run.node_runs["c"].attempts == 5
    assert len(run.returns) == 5
    assert run.current_node_id == "a"
    assert "b" not in run.node_runs
    assert len(executor.calls) == 5


# ---- FR-13：进程中断后的处理 ----


def test_recover_marks_interrupted_runs_failed(env) -> None:
    flow = env.store.create_flow(env.team.id, name="a", definition=flow_a(env.member.member_id))
    r1 = env.store.create_run(env.team.id, flow.flow_id)
    r2 = env.store.create_run(env.team.id, flow.flow_id)
    r2.status = "waiting_human"
    env.store.save_run(r2)
    r3 = env.store.create_run(env.team.id, flow.flow_id)
    r3.status = "succeeded"
    env.store.save_run(r3)
    bad = env.registry.root / env.team.id / "flow_runs" / "bad.json"
    bad.write_text("{", encoding="utf-8")

    fresh = FlowRunner(env.store, ScriptedExecutor(), env.artifacts)
    assert fresh.recover_interrupted_runs() == 2

    for run_id in (r1.run_id, r2.run_id):
        recovered = env.store.get_run(run_id)
        assert recovered.status == "failed"
        assert recovered.error == {
            "code": "flow_run_interrupted",
            "message": "进程中断，运行未完成",
            "node_id": "collect",
        }
    assert env.store.get_run(r3.run_id).status == "succeeded"
    assert env.store.get_run(r3.run_id).error is None
    assert bad.read_text(encoding="utf-8") == "{"
    assert fresh.recover_interrupted_runs() == 0


# ---- 评审修正：人工确认门被退回后重入 ----


def test_gate_clears_previous_decision_when_reached_again_after_return(env) -> None:
    flow = env.store.create_flow(env.team.id, name="b", definition=flow_b())
    runner = FlowRunner(env.store, ScriptedExecutor(), env.artifacts)
    run = start(env, flow, runner)
    runner.wait_for_status(run.run_id, {"waiting_human"})

    rejected = runner.decide(run.run_id, approved=False, comment="补证据", actor="mentor")
    assert rejected.node_runs["gate"].decision["approved"] is False
    run = runner.wait_for_status(run.run_id, {"waiting_human"})

    # 第二次挂起时当前这一轮还没有决策；上一轮的退回记录保留在 returns 里。
    gate = run.node_runs["gate"]
    assert run.status == "waiting_human"
    assert gate.status == "running"
    assert gate.decision is None
    assert gate.attempts == 2
    assert set(gate.to_dict()) == {
        "status", "attempts", "output_summary", "started_at", "ended_at", "decision"
    }
    assert [without_at(record) for record in run.returns] == [
        {"from_node_id": "gate", "to_node_id": "draft", "reason": "rejected", "comment": "补证据"}
    ]

    runner.decide(run.run_id, approved=True, comment="可以", actor="mentor")
    final = runner.wait_for_status(run.run_id, {"succeeded"})
    assert without_at(final.node_runs["gate"].decision) == {
        "approved": True,
        "comment": "可以",
        "actor": "mentor",
    }
    assert final.node_runs["gate"].attempts == 2
    assert len(final.returns) == 1
