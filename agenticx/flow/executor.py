"""Injectable node executor and the default single-step model adapter.

The state machine only depends on :class:`NodeExecutor`; tests inject fakes. The
default :class:`AvatarStepExecutor` performs one tool-less model call per ``prompt``
or ``role_step`` node through ``ProviderResolver.resolve(...).invoke(messages)``.

Author: Damon Li
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Protocol, Tuple

from agenticx.llms.provider_resolver import ProviderResolver, effective_session_llm_names
from agenticx.team.registry import Team, TeamMember, TeamRegistry

STEP_SYSTEM_PROMPT = "你是团队流程中的一个执行步骤，只输出本步骤的结果，不要解释过程。"


@dataclass(frozen=True)
class NodeExecutionRequest:
    team_id: str
    run_id: str
    flow_id: str
    node_id: str
    node_type: str  # "prompt" 或 "role_step"
    instruction: str
    input_texts: Tuple[Tuple[str, str], ...]  # [(标签, 文本)]，标签是节点 id 或 "last"
    agent_id: str = ""
    output_contract: str = ""


class NodeExecutor(Protocol):
    def execute(self, request: NodeExecutionRequest) -> str: ...


class NodeExecutionError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def build_step_messages(request: NodeExecutionRequest, system_prompt: str) -> List[Dict[str, str]]:
    lines = ["指令：", request.instruction]
    if request.input_texts:
        lines += ["", "输入："]
        for label, text in request.input_texts:
            lines += [f"[{label}]", text]
    if request.output_contract:
        lines += ["", "输出要求：", request.output_contract]
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "\n".join(lines)},
    ]


def _append_team_context(system_prompt: str, team: Optional[Team]) -> str:
    """Append the team's norms and repo bindings to the system prompt.

    Only the requesting team's norms and repo ``kind``/``path`` pairs are
    appended. ``cloud_env`` values are never included, so potentially
    sensitive environment configuration cannot leak into model context.
    When the team is missing or both fields are empty, the original
    prompt is returned unchanged.
    """
    if team is None:
        return system_prompt
    norms = team.norms.strip() if isinstance(team.norms, str) else ""
    repo_lines: List[str] = []
    for binding in team.repo_bindings or []:
        if not isinstance(binding, dict):
            continue
        path = binding.get("path")
        if not isinstance(path, str) or not path.strip():
            continue
        kind = binding.get("kind")
        kind_label = kind.strip() if isinstance(kind, str) and kind.strip() else "local"
        repo_lines.append(f"- [{kind_label}] {path.strip()}")
    if not norms and not repo_lines:
        return system_prompt
    sections: List[str] = []
    if norms:
        sections.append(f"项目工作规范：\n{norms}")
    if repo_lines:
        sections.append("关联代码仓库：\n" + "\n".join(repo_lines))
    context = "\n\n".join(sections)
    if not system_prompt:
        return context
    return f"{system_prompt}\n\n{context}"


class AvatarStepExecutor:
    """Default adapter: one tool-less model call per text node."""

    def __init__(
        self,
        registry: TeamRegistry,
        avatar_registry: Any = None,
        llm_resolver: Callable[..., Any] = ProviderResolver.resolve,
        name_resolver: Callable[..., Tuple[str, str]] = effective_session_llm_names,
    ) -> None:
        self.registry = registry
        self.avatar_registry = avatar_registry
        self.llm_resolver = llm_resolver
        self.name_resolver = name_resolver

    def execute(self, request: NodeExecutionRequest) -> str:
        provider_name: Optional[str] = None
        model: Optional[str] = None
        if request.node_type == "role_step":
            member = self._find_agent_member(request.team_id, request.agent_id, request.node_id)
            system_prompt = str(member.card.get("prompt") or "")
            avatar = (
                self.avatar_registry.get_avatar(member.avatar_id)
                if self.avatar_registry is not None
                else None
            )
            if avatar is not None:
                provider_name = avatar.default_provider or None
                model = avatar.default_model or None
        else:
            system_prompt = STEP_SYSTEM_PROMPT
        team = None
        get_team = getattr(self.registry, "get_team", None)
        if callable(get_team):
            try:
                team = get_team(request.team_id)
            except Exception:
                team = None
        system_prompt = _append_team_context(system_prompt, team)
        provider_name, model = self.name_resolver(provider_name, model)
        llm = self.llm_resolver(provider_name=provider_name or None, model=model or None)
        resp = llm.invoke(build_step_messages(request, system_prompt))
        return str(getattr(resp, "content", resp) or "")

    def _find_agent_member(self, team_id: str, agent_id: str, node_id: str = "") -> TeamMember:
        for member in self.registry.list_members(team_id):
            if member.member_id == agent_id and member.member_kind == "agent":
                return member
        raise NodeExecutionError(
            "flow_agent_member_not_found",
            f"节点 {node_id} 的 agent_id 引用了不存在的数字专家成员：{agent_id}",
        )
