#!/usr/bin/env python3
"""Offline tests for team flow composition.

Author: Damon Li
"""

from __future__ import annotations

import json
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agenticx.flow.compose import compose_flow
from agenticx.flow.definition import check_team_flow, validate_workflow_definition
from agenticx.flow.store import FlowPermissionDeniedError, FlowStore, FlowValidationError
from agenticx.llms.provider_resolver import ProviderResolver
from agenticx.team.registry import TeamRegistry

DESCRIPTION = "@撰稿 收集资料，然后 @审稿 核对出处，最后 @撰稿 补全引文"
TASKS = ["收集资料", "核对出处", "补全引文"]


@pytest.fixture
def team(tmp_path):
    registry = TeamRegistry(root=tmp_path / "teams")
    team_id = registry.create_team("编辑部", actor="owner").id
    writer, editor = [
        registry.create_member(
            team_id, member_kind="agent", avatar_id=avatar, role_name=role,
            actor="owner", card={"prompt": "private-card"},
        ).member_id
        for avatar, role in (("writer", "撰稿"), ("editor", "审稿"))
    ]
    return registry, team_id, [writer, editor, writer]


def _draft(ids):
    return {
        "name": "引文核校",
        "summary": "收集资料并核对出处，补全引文。",
        "steps": [
            {"name": task, "agent_id": agent_id, "instruction": task}
            for agent_id, task in zip(ids, TASKS)
        ],
    }


def _check_chain(result, team):
    registry, team_id, ids = team
    definition = result["definition"]
    assert set(result) == {"mode", "name", "summary", "definition"}
    assert result["name"] and result["summary"]
    assert definition["version"] == "1.1.0"
    assert validate_workflow_definition(definition) == {"ok": True, "definition": definition}
    assert not check_team_flow(definition, registry.list_members(team_id))
    nodes = definition["nodes"]
    assert [node["type"] for node in nodes] == ["role_step"] * len(ids)
    assert [node["config"]["agent_id"] for node in nodes] == ids
    assert [node["config"]["instruction"] for node in nodes] == TASKS
    assert not nodes[0]["config"].get("input_refs")
    assert [node["config"]["input_refs"] for node in nodes[1:]] == [[n["id"]] for n in nodes[:-1]]
    assert definition["edges"] == [
        {"source": a["id"], "target": b["id"]} for a, b in zip(nodes, nodes[1:])
    ]
    assert not FlowStore(registry).list_flows(team_id)
    assert not FlowStore(registry).list_runs(team_id)


def test_team_model_receives_only_the_requested_roles_and_no_tools(team):
    registry, team_id, ids = team
    registry.update_assistant(team_id, {"model": "vendor/model"}, actor="owner")
    draft = _draft(ids)
    resolver = Mock()
    resolver.return_value.invoke.return_value = SimpleNamespace(
        content=json.dumps(draft), tool_calls=None,
    )
    result = compose_flow(registry, team_id, DESCRIPTION, ids, "owner", llm_resolver=resolver)
    assert result["mode"] == "model"
    assert result["name"] == draft["name"] and result["summary"] == draft["summary"]
    _check_chain(result, team)
    assert resolver.call_args.kwargs["model"] == "vendor/model"
    invoke = resolver.return_value.invoke
    invoke.assert_called_once()
    messages = invoke.call_args.args[0]
    assert [m["role"] for m in messages] == ["system", "user"]
    assert DESCRIPTION in messages[1]["content"]
    assert all(agent_id in messages[1]["content"] for agent_id in ids)
    assert "private-card" not in str(messages)
    assert not invoke.call_args.kwargs.get("tools")
    assert 0 < invoke.call_args.kwargs["timeout"] <= 30
    assert invoke.call_args.kwargs["max_retries"] == 0


def test_default_provider_failure_splits_mentions_including_duplicates(team, monkeypatch):
    registry, team_id, ids = team
    resolver = Mock(side_effect=RuntimeError("not configured"))
    monkeypatch.setattr(ProviderResolver, "resolve", resolver)
    result = compose_flow(registry, team_id, DESCRIPTION, ids, "owner")
    resolver.assert_called_once()
    assert not resolver.call_args.kwargs.get("model")
    assert result["mode"] == "rules"
    _check_chain(result, team)


def test_picked_duplicate_label_is_not_part_of_the_instruction(team):
    registry, team_id, ids = team
    twin = registry.create_member(
        team_id, member_kind="agent", avatar_id="other", role_name="撰稿", actor="owner",
    )
    result = compose_flow(
        registry, team_id, f"@撰稿[{twin.member_id}] 收集资料", [twin.member_id], "owner",
        llm_resolver=Mock(side_effect=RuntimeError("offline")),
    )
    node, = result["definition"]["nodes"]
    assert node["config"]["agent_id"] == twin.member_id
    assert node["config"]["instruction"] == "收集资料"
    with pytest.raises(FlowValidationError):
        compose_flow(registry, team_id, f"@撰稿[{twin.member_id}] 收集资料", [ids[0]], "owner")


def test_no_mentions_preserves_full_prompt_at_limit(team):
    registry, team_id, _ = team
    description = "写" * 4000
    resolver = Mock(side_effect=ValueError("no model"))
    result = compose_flow(registry, team_id, description, [], "owner", llm_resolver=resolver)
    assert result["mode"] == "rules"
    assert len(result["name"]) <= 64
    node, = result["definition"]["nodes"]
    assert node["type"] == "prompt"
    assert node["config"] == {"instruction": description}
    assert validate_workflow_definition(result["definition"])["ok"]


def test_unassigned_model_can_split_original_tasks_and_use_team_agents(team):
    registry, team_id, ids = team
    resolver = Mock()
    resolver.return_value.invoke.return_value = json.dumps(_draft(ids))
    result = compose_flow(
        registry, team_id, "收集资料，然后核对出处，最后补全引文", [], "owner",
        llm_resolver=resolver,
    )
    assert result["mode"] == "model"
    _check_chain(result, team)


def test_model_cannot_split_a_prohibition_into_an_action(team):
    registry, team_id, ids = team
    draft = _draft(ids[:2])
    draft["steps"][0]["instruction"] = "禁止"
    draft["steps"][1]["instruction"] = "发送邮件"
    resolver = Mock()
    resolver.return_value.invoke.return_value = json.dumps(draft)
    result = compose_flow(registry, team_id, "禁止发送邮件", [], "owner", llm_resolver=resolver)
    assert result["mode"] == "rules"
    node, = result["definition"]["nodes"]
    assert node["config"]["instruction"] == "禁止发送邮件"


@pytest.mark.parametrize("invalid", [
    "malformed", "empty", "duplicate_dropped", "reordered", "foreign", "trigger",
    "path", "approval", "new_action", "new_path", "tools", "oversize", "summary_path",
    "fake_mention", "invalid_unicode",
])
def test_untrusted_model_output_falls_back_to_original_instructions(team, invalid):
    registry, team_id, ids = team
    draft = _draft(ids)
    steps = draft["steps"]
    if invalid == "empty":
        steps.clear()
    elif invalid == "duplicate_dropped":
        steps.pop()
    elif invalid == "reordered":
        steps[0]["agent_id"], steps[1]["agent_id"] = ids[1], ids[0]
    elif invalid == "foreign":
        steps[0]["agent_id"] = "other"
    elif invalid == "trigger":
        draft["trigger_type"] = "schedule"
    elif invalid == "path":
        steps[1]["path_template"] = "private/report.md"
    elif invalid == "approval":
        steps[1]["type"] = "human_confirm"
    elif invalid == "new_action":
        steps[1]["instruction"] = "向全员发送邮件"
    elif invalid == "new_path":
        steps[1]["instruction"] = "核对出处并写入 /tmp/report"
    elif invalid == "oversize":
        draft["name"] = "a" * 65
    elif invalid == "summary_path":
        draft["summary"] = "另存 /tmp/draft"
    elif invalid == "fake_mention":
        steps[1]["name"] = "@未知成员 校对"
    elif invalid == "invalid_unicode":
        steps[1]["name"] = "\ud800"
    resolver = Mock()
    resolver.return_value.invoke.return_value = SimpleNamespace(
        content="not json" if invalid == "malformed" else json.dumps(draft),
        tool_calls=[{"name": "write"}] if invalid == "tools" else None,
    )
    result = compose_flow(registry, team_id, DESCRIPTION, ids, "owner", llm_resolver=resolver)
    assert result["mode"] == "rules"
    _check_chain(result, team)


def test_timeout_does_not_wait_for_an_unresponsive_provider(team):
    registry, team_id, ids = team
    release = threading.Event()
    finished = threading.Event()

    def slow_model(*args, **kwargs):
        release.wait(2)
        finished.set()
        return json.dumps(_draft(ids))

    resolver = Mock()
    resolver.return_value.invoke.side_effect = slow_model
    try:
        result = compose_flow(
            registry, team_id, DESCRIPTION, ids, "owner", llm_resolver=resolver, timeout_seconds=0.1,
        )
        assert result["mode"] == "rules"
        resolver.return_value.invoke.assert_called_once()
        assert not finished.is_set()
    finally:
        release.set()


def test_non_creator_never_calls_model(team):
    registry, team_id, ids = team
    resolver = Mock()
    with pytest.raises(FlowPermissionDeniedError):
        compose_flow(registry, team_id, DESCRIPTION, ids, "other", llm_resolver=resolver)
    resolver.assert_not_called()


@pytest.mark.parametrize("description", [None, "  \n ", "a" * 4001, "𠀀" * 2001], ids=[
    "not_string", "blank", "too_long", "too_many_utf16_units",
])
def test_invalid_description_never_calls_model(team, description):
    registry, team_id, _ = team
    resolver = Mock()
    with pytest.raises(FlowValidationError):
        compose_flow(registry, team_id, description, [], "owner", llm_resolver=resolver)
    resolver.assert_not_called()


def test_unknown_mention_is_not_assigned_to_an_unrelated_id(team):
    registry, team_id, ids = team
    resolver = Mock()
    with pytest.raises(FlowValidationError):
        compose_flow(registry, team_id, "@外部 审稿", ids[:1], "owner", llm_resolver=resolver)
    resolver.assert_not_called()


def test_invalid_references_never_call_model(team):
    registry, team_id, ids = team
    human = registry.create_member(team_id, member_kind="human", user_id="visitor", actor="owner")
    other = registry.create_team("其他团队").id
    foreign = registry.create_member(other, member_kind="agent", avatar_id="writer")
    resolver = Mock()
    for invalid in (
        [human.member_id], [foreign.member_id], ["writer"], [ids[0]] * 21,
        ids[0], [None], [{}], [ids[1], ids[0], ids[0]],
    ):
        with pytest.raises(FlowValidationError):
            compose_flow(registry, team_id, DESCRIPTION, invalid, "owner", llm_resolver=resolver)
    resolver.assert_not_called()
