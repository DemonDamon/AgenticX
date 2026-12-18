#!/usr/bin/env python3
"""Unit tests for Feishu group channel bindings: persistence, validation and pure helpers.

Author: Damon Li
"""

from __future__ import annotations

import copy
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
import yaml

from agenticx.team.channels import (
    ChannelBindingRegistry,
    ChannelBindingConflictError,
    ChannelBindingNotFoundError,
    ChannelValidationError,
    build_progress_card,
    derive_binding_status,
    latest_run_for_binding,
)
from agenticx.team.registry import (
    TeamNotFoundError,
    TeamRegistry,
    TeamRegistryError,
    TeamPermissionDeniedError,
)

RECORD_KEYS = [
    "binding_id",
    "team_id",
    "chat_id",
    "flow_id",
    "created_by",
    "created_at",
    "updated_at",
]
CARD_KEYS = [
    "team_id",
    "run_id",
    "flow_id",
    "status",
    "current_node_id",
    "artifact_refs",
    "updated_at",
]
BAD_IDS = ["", "   ", "a" * 65, "a b", "a/b", "群1", None, 1]
ID_MESSAGE = "must be a non-empty string of at most 64 characters using letters, digits, '_' or '-'"


@pytest.fixture()
def channel_env(tmp_path: Path) -> SimpleNamespace:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team("频道队")
    channels = ChannelBindingRegistry(registry)
    return SimpleNamespace(registry=registry, team=team, channels=channels)


# ---- FR-1：登记 ----


def test_create_binding_persists_channels_yaml(channel_env) -> None:
    registry, team, channels = channel_env.registry, channel_env.team, channel_env.channels
    binding = channels.create_binding(team.id, chat_id=" oc_chat01 ", binding_id="bind-1")
    assert list(binding.to_dict()) == RECORD_KEYS
    assert binding.chat_id == "oc_chat01"
    assert binding.flow_id == ""
    assert binding.created_by == "local-owner"
    assert binding.team_id == team.id
    assert binding.created_at == binding.updated_at
    assert binding.created_at

    stored = yaml.safe_load(
        (registry.root / team.id / "channels.yaml").read_text(encoding="utf-8")
    )
    assert stored == [binding.to_dict()]

    rebuilt = ChannelBindingRegistry(TeamRegistry(root=registry.root))
    assert rebuilt.get_binding(team.id, "bind-1").to_dict() == binding.to_dict()


def test_binding_validation_rejects_bad_ids_and_unknown_fields(channel_env) -> None:
    registry, team, channels = channel_env.registry, channel_env.team, channel_env.channels
    for bad in BAD_IDS:
        with pytest.raises(ChannelValidationError) as chat_exc:
            channels.create_binding(team.id, chat_id=bad, binding_id="b1")
        assert str(chat_exc.value) == f"chat_id {ID_MESSAGE}"

        with pytest.raises(ChannelValidationError) as binding_exc:
            channels.create_binding(team.id, chat_id="oc_a", binding_id=bad)
        assert str(binding_exc.value) == f"binding_id {ID_MESSAGE}"

    # 两条登记成功的用例落在同一注册表的另一个团队上，这样下面「本团队从未落盘」的断言才成立。
    blank_flow_team = registry.create_team("空流程队")
    assert (
        channels.create_binding(
            blank_flow_team.id, chat_id="oc_a", binding_id="b-none", flow_id=None
        ).flow_id
        == ""
    )
    assert (
        channels.create_binding(
            blank_flow_team.id, chat_id="oc_b", binding_id="b-blank", flow_id="  "
        ).flow_id
        == ""
    )

    with pytest.raises(ChannelValidationError) as flow_exc:
        channels.create_binding(team.id, chat_id="oc_a", binding_id="b1", flow_id="bad id")
    assert str(flow_exc.value).startswith("flow_id must be")

    with pytest.raises(ChannelValidationError) as unknown_exc:
        channels.create_binding(team.id, chat_id="oc_a", binding_id="b1", bogus=1)
    assert str(unknown_exc.value) == "unknown field: bogus"

    assert channels.list_bindings(team.id) == []
    assert (registry.root / team.id / "channels.yaml").exists() is False


def test_binding_conflicts_are_scoped_to_one_team(channel_env) -> None:
    registry, team, channels = channel_env.registry, channel_env.team, channel_env.channels
    channels.create_binding(team.id, chat_id="oc_a", binding_id="b1")
    for chat_id, binding_id in (("oc_b", "b1"), ("oc_a", "b2")):
        with pytest.raises(ChannelBindingConflictError) as exc:
            channels.create_binding(team.id, chat_id=chat_id, binding_id=binding_id)
        assert exc.value.code == "channel_binding_conflict"
    assert len(channels.list_bindings(team.id)) == 1

    other = registry.create_team("二队")
    assert channels.create_binding(other.id, chat_id="oc_a", binding_id="b1").team_id == other.id


def test_binding_permission_and_not_found(channel_env) -> None:
    registry, _team, channels = channel_env.registry, channel_env.team, channel_env.channels
    owned = registry.create_team("归属队", actor="alice")
    with pytest.raises(TeamPermissionDeniedError):
        channels.create_binding(owned.id, chat_id="oc_a", binding_id="b1", actor="bob")
    with pytest.raises(TeamPermissionDeniedError):
        channels.delete_binding(owned.id, "b1", actor="bob")

    with pytest.raises(TeamNotFoundError):
        channels.create_binding("missing", chat_id="oc_a", binding_id="b1")
    with pytest.raises(TeamNotFoundError):
        channels.list_bindings("missing")

    with pytest.raises(ChannelBindingNotFoundError) as get_exc:
        channels.get_binding(owned.id, "ghost")
    assert get_exc.value.code == "channel_binding_not_found"
    with pytest.raises(ChannelBindingNotFoundError) as delete_exc:
        channels.delete_binding(owned.id, "ghost", actor="alice")
    assert delete_exc.value.code == "channel_binding_not_found"

    assert channels.list_bindings(owned.id) == []


def test_binding_requires_existing_flow_when_checker_given(channel_env) -> None:
    registry, team, _channels = channel_env.registry, channel_env.team, channel_env.channels
    checked = ChannelBindingRegistry(
        registry, flow_exists=lambda team_id, flow_id: flow_id == "flow-ok"
    )
    assert (
        checked.create_binding(
            team.id, chat_id="oc_a", binding_id="b1", flow_id="flow-ok"
        ).flow_id
        == "flow-ok"
    )
    with pytest.raises(ChannelValidationError) as exc:
        checked.create_binding(team.id, chat_id="oc_b", binding_id="b2", flow_id="flow-ghost")
    assert str(exc.value) == "flow_id must reference a flow of this team"

    # 重复检查先于流程存在性检查。
    with pytest.raises(ChannelBindingConflictError):
        checked.create_binding(team.id, chat_id="oc_b", binding_id="b1", flow_id="flow-ghost")


# ---- FR-2：解除与文件损坏 ----


def test_delete_binding_removes_only_the_target(channel_env) -> None:
    registry, team, channels = channel_env.registry, channel_env.team, channel_env.channels
    for chat_id, binding_id in (("oc_a", "b1"), ("oc_b", "b2"), ("oc_c", "b3")):
        channels.create_binding(team.id, chat_id=chat_id, binding_id=binding_id)

    channels.delete_binding(team.id, "b2")

    assert [b.binding_id for b in channels.list_bindings(team.id)] == ["b1", "b3"]
    stored = yaml.safe_load(
        (registry.root / team.id / "channels.yaml").read_text(encoding="utf-8")
    )
    assert isinstance(stored, list)
    assert [item["binding_id"] for item in stored] == ["b1", "b3"]


def test_corrupt_channels_yaml_raises_storage_corrupt(channel_env) -> None:
    registry, team, channels = channel_env.registry, channel_env.team, channel_env.channels
    channels.create_binding(team.id, chat_id="oc_a", binding_id="b1")
    channels_yaml = registry.root / team.id / "channels.yaml"
    channels_yaml.write_text("not: [valid: yaml", encoding="utf-8")

    with pytest.raises(TeamRegistryError) as list_exc:
        channels.list_bindings(team.id)
    assert str(list_exc.value) == "team_storage_corrupt"
    with pytest.raises(TeamRegistryError) as create_exc:
        channels.create_binding(team.id, chat_id="oc_b", binding_id="b2")
    assert str(create_exc.value) == "team_storage_corrupt"

    assert channels_yaml.read_text(encoding="utf-8") == "not: [valid: yaml"


# ---- FR-3：绑定状态 ----


def test_derive_binding_status() -> None:
    assert derive_binding_status("flow-1", True) == "active"
    assert derive_binding_status("flow-1", False) == "flow_missing"
    assert derive_binding_status("", True) == "no_flow"
    assert derive_binding_status("", False) == "no_flow"


# ---- FR-4：最近一次关联运行 ----


def test_latest_run_picks_newest_run_of_bound_flow() -> None:
    runs: List[Dict[str, Any]] = [
        {"run_id": "r1", "flow_id": "f1", "created_at": "2026-12-18T01:00:00+00:00"},
        {"run_id": "r2", "flow_id": "f2", "created_at": "2026-12-18T09:00:00+00:00"},
        {"run_id": "r3", "flow_id": "f1", "created_at": "2026-12-18T05:00:00+00:00"},
    ]
    assert latest_run_for_binding("f1", runs)["run_id"] == "r3"
    assert latest_run_for_binding("f1", list(reversed(runs)))["run_id"] == "r3"
    assert latest_run_for_binding("f2", runs)["run_id"] == "r2"
    assert latest_run_for_binding("", runs) is None
    assert latest_run_for_binding("f9", runs) is None
    assert latest_run_for_binding("f1", []) is None

    tied = [
        {"run_id": "r9", "flow_id": "f1", "created_at": "2026-12-18T00:00:00+00:00"},
        {"run_id": "ra", "flow_id": "f1", "created_at": "2026-12-18T00:00:00+00:00"},
    ]
    assert latest_run_for_binding("f1", tied)["run_id"] == "ra"

    assert latest_run_for_binding("f1", runs) is not runs[2]


# ---- FR-5：进展卡数据 ----


def test_build_progress_card_projects_seven_keys() -> None:
    run = {
        "run_id": "r1",
        "team_id": "t1",
        "flow_id": "f1",
        "flow_version": "1.1.0",
        "status": "waiting_human",
        "current_node_id": "gate",
        "definition": {"version": "1.1.0", "nodes": [], "edges": []},
        "node_runs": {},
        "artifact_refs": [
            {"artifact_id": "art1", "node_id": "a", "path": "out/r1.md", "title": "报告"}
        ],
        "returns": [],
        "error": None,
        "created_by": "local-owner",
        "created_at": "2026-12-18T01:00:00+00:00",
        "updated_at": "2026-12-18T02:00:00+00:00",
    }
    snapshot = copy.deepcopy(run)

    card = build_progress_card(run)

    assert list(card) == CARD_KEYS
    assert card == {
        "team_id": "t1",
        "run_id": "r1",
        "flow_id": "f1",
        "status": "waiting_human",
        "current_node_id": "gate",
        "artifact_refs": [
            {"artifact_id": "art1", "node_id": "a", "path": "out/r1.md", "title": "报告"}
        ],
        "updated_at": "2026-12-18T02:00:00+00:00",
    }
    assert card["artifact_refs"] is not run["artifact_refs"]
    assert card["artifact_refs"][0] is not run["artifact_refs"][0]
    assert run == snapshot
    assert build_progress_card(run) == card


def test_build_progress_card_passes_through_nulls() -> None:
    card = build_progress_card(
        {
            "run_id": "r2",
            "team_id": "t1",
            "flow_id": "f1",
            "status": "succeeded",
            "current_node_id": None,
            "artifact_refs": [],
            "updated_at": "2026-12-18T03:00:00+00:00",
        }
    )
    assert card["current_node_id"] is None
    assert card["artifact_refs"] == []
    assert card["status"] == "succeeded"
