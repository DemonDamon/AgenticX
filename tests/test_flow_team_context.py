#!/usr/bin/env python3
"""Tests for team norms and repo bindings injected into flow step context.

Covers project-space P2B: AvatarStepExecutor must append the requesting
team's norms and repo bindings to the system prompt, must never leak
cloud_env values or another team's context, and must keep the original
messages byte-for-byte identical when both are empty.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Tuple

from agenticx.flow.executor import (
    STEP_SYSTEM_PROMPT,
    AvatarStepExecutor,
    NodeExecutionRequest,
    build_step_messages,
)
from agenticx.team.registry import TeamRegistry


class CapturingLLM:
    """Fake LLM that records every messages payload it receives."""

    def __init__(self) -> None:
        self.calls: List[List[Dict[str, str]]] = []

    def invoke(self, messages: List[Dict[str, str]]) -> Any:
        self.calls.append([dict(message) for message in messages])
        return SimpleNamespace(content="OK")


def _keep_given_names(provider: Optional[str], model: Optional[str]) -> Tuple[str, str]:
    return provider or "", model or ""


def _make_executor(registry: TeamRegistry, llm: CapturingLLM) -> AvatarStepExecutor:
    return AvatarStepExecutor(
        registry,
        llm_resolver=lambda **kwargs: llm,
        name_resolver=_keep_given_names,
    )


def _all_text(messages: List[Dict[str, str]]) -> str:
    return "\n".join(message["content"] for message in messages)


def _make_team_with_member(
    registry: TeamRegistry,
    name: str,
    *,
    norms: str = "",
    repo_bindings: Optional[List[Dict[str, str]]] = None,
    cloud_env: Optional[Dict[str, Any]] = None,
):
    team = registry.create_team(
        name,
        norms=norms,
        repo_bindings=repo_bindings or [],
        cloud_env=cloud_env or {},
    )
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-reviewer",
        role_key="reviewer",
        card={"prompt": "You are the reviewer."},
    )
    return team, member


def test_norms_and_repos_injected_for_prompt_and_role_step(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team, member = _make_team_with_member(
        registry,
        "Team A",
        norms="Always write tests first.",
        repo_bindings=[
            {"path": "/workspace/app", "kind": "git"},
            {"path": "/workspace/docs", "kind": "local"},
        ],
        cloud_env={"region": "cn-north", "api_key": "sk-should-never-leak"},
    )
    llm = CapturingLLM()
    executor = _make_executor(registry, llm)

    executor.execute(
        NodeExecutionRequest(
            team_id=team.id,
            run_id="r1",
            flow_id="f1",
            node_id="collect",
            node_type="prompt",
            instruction="Collect data",
            input_texts=(),
        )
    )
    executor.execute(
        NodeExecutionRequest(
            team_id=team.id,
            run_id="r1",
            flow_id="f1",
            node_id="write",
            node_type="role_step",
            instruction="Write the report",
            input_texts=(("collect", "draft"),),
            agent_id=member.member_id,
        )
    )

    assert len(llm.calls) == 2
    for messages in llm.calls:
        text = _all_text(messages)
        assert "Always write tests first." in text
        assert "- [git] /workspace/app" in text
        assert "- [local] /workspace/docs" in text
        # cloud_env values must never reach the model, sensitive or not.
        assert "sk-should-never-leak" not in text
        assert "cn-north" not in text
        assert "api_key" not in text
    # The base prompts stay intact ahead of the appended context block.
    assert llm.calls[0][0]["content"].startswith(STEP_SYSTEM_PROMPT)
    assert llm.calls[1][0]["content"].startswith("You are the reviewer.")


def test_team_context_is_isolated_per_team(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team_a, _ = _make_team_with_member(
        registry,
        "Team A",
        norms="Team A norm: use Python only.",
        repo_bindings=[{"path": "/workspace/a-app", "kind": "git"}],
    )
    team_b, _ = _make_team_with_member(
        registry,
        "Team B",
        norms="Team B norm: use Go only.",
        repo_bindings=[{"path": "/workspace/b-app", "kind": "local"}],
    )
    llm = CapturingLLM()
    executor = _make_executor(registry, llm)

    for team_id in (team_a.id, team_b.id):
        executor.execute(
            NodeExecutionRequest(
                team_id=team_id,
                run_id="r1",
                flow_id="f1",
                node_id="collect",
                node_type="prompt",
                instruction="Collect data",
                input_texts=(),
            )
        )

    text_a = _all_text(llm.calls[0])
    text_b = _all_text(llm.calls[1])
    assert "Team A norm" in text_a and "/workspace/a-app" in text_a
    assert "Team B norm" not in text_a and "/workspace/b-app" not in text_a
    assert "Team B norm" in text_b and "/workspace/b-app" in text_b
    assert "Team A norm" not in text_b and "/workspace/a-app" not in text_b


def test_empty_norms_and_repos_keep_messages_identical(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team, member = _make_team_with_member(registry, "Plain Team")
    llm = CapturingLLM()
    executor = _make_executor(registry, llm)

    prompt_request = NodeExecutionRequest(
        team_id=team.id,
        run_id="r1",
        flow_id="f1",
        node_id="collect",
        node_type="prompt",
        instruction="Collect data",
        input_texts=(),
        output_contract="markdown",
    )
    executor.execute(prompt_request)
    assert llm.calls[0] == build_step_messages(prompt_request, STEP_SYSTEM_PROMPT)

    role_request = NodeExecutionRequest(
        team_id=team.id,
        run_id="r1",
        flow_id="f1",
        node_id="write",
        node_type="role_step",
        instruction="Write the report",
        input_texts=(("collect", "draft"),),
        agent_id=member.member_id,
        output_contract="markdown",
    )
    executor.execute(role_request)
    assert llm.calls[1] == build_step_messages(role_request, "You are the reviewer.")

    # A missing team must behave exactly like an empty one.
    missing_request = NodeExecutionRequest(
        team_id="missing-team",
        run_id="r1",
        flow_id="f1",
        node_id="collect",
        node_type="prompt",
        instruction="Collect data",
        input_texts=(),
    )
    executor.execute(missing_request)
    assert llm.calls[2] == build_step_messages(missing_request, STEP_SYSTEM_PROMPT)
    assert llm.calls[2][0] == {"role": "system", "content": STEP_SYSTEM_PROMPT}
    for messages in llm.calls:
        system = messages[0]["content"]
        assert system == system.strip()
        assert "Project" not in system
