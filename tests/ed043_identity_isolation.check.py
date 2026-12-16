#!/usr/bin/env python3
"""ED-043 identity isolation: member engine, spawn/delegate grants, gates.

Offline pins only: no network, no real services, nothing skipped. The
member-turn egress integration lives in
``tests/managed/ed043_member_egress.check.py``.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import pytest

from agenticx.cli.studio import StudioSession
from agenticx.llms.provider_resolver import ProviderResolver
from agenticx.managed.credentials import CredentialBundle, ResolvedCredential
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.host.threads import MemberPermissionEngine
from agenticx.managed.permissions import ManagedConfirmGate, ToolAuthorization
from agenticx.managed.spec import compile_spec
from agenticx.runtime import meta_tools, team_manager as team_manager_module
from agenticx.runtime.confirm import AsyncConfirmGate, RiskAwareAutoConfirmGate
from agenticx.runtime.events import EventType
from agenticx.runtime.meta_tools import (
    META_AGENT_TOOLS,
    _delegate_tool_schemas,
    _run_delegation_followup_turn,
    _run_delegation_in_avatar_session,
)
from agenticx.runtime.team_manager import AgentTeamManager

_SYNTHETIC_VALUE = "ed043-secret-value"
_SYNTHETIC_ENV_VALUE = "ed043-env-secret-value"
_PLACEHOLDER = "__PH_C_ENV__"


class _FakeResponse:
    def __init__(self, content: str, tool_calls: list[Any]):
        self.content = content
        self.tool_calls = tool_calls


class _QuickTextLLM:
    def invoke(self, *_args: Any, **_kwargs: Any) -> _FakeResponse:
        return _FakeResponse("done", [])

    def stream(self, *_args: Any, **_kwargs: Any):
        yield "ok"


def _tool_names(tools: Any) -> set[str]:
    return {
        str(tool.get("function", {}).get("name", ""))
        for tool in tools
        if isinstance(tool, dict)
    }


def test_member_engine_denies_unlisted_custom_and_ask() -> None:
    spec = compile_spec(
        "member-b",
        1,
        {
            "schema": "agx.agent/v1",
            "model": "fake/scripted",
            "tools": [
                {
                    "type": "agx_builtin",
                    "default_policy": "always_allow",
                    "configs": [
                        {"name": "file_read", "policy": "always_allow"},
                        {"name": "bash_exec", "policy": "always_ask"},
                        {"name": "web_fetch", "enabled": False},
                    ],
                },
                {
                    "type": "custom",
                    "name": "my_custom",
                    "description": "test custom tool",
                    "input_schema": {"type": "object", "properties": {}},
                },
            ],
        },
    )
    engine = MemberPermissionEngine(spec)

    allowed = engine.evaluate("file_read", {"path": "x.txt"})
    assert (allowed.decision, allowed.source) == ("allow", "manifest")

    asked = engine.evaluate("bash_exec", {"command": "echo hi"})
    assert (asked.decision, asked.source) == ("deny", "manifest")
    assert "member threads do not support" in asked.reason

    custom = engine.evaluate("my_custom", {})
    assert (custom.decision, custom.source) == ("deny", "manifest")
    assert "not available in member threads" in custom.reason

    unlisted = engine.evaluate("web_fetch", {"url": "https://allowed.example/"})
    assert (unlisted.decision, unlisted.source) == ("deny", "unlisted")
    assert "not enabled for this agent" in unlisted.reason


def test_credential_placeholders_never_cross_hosts() -> None:
    bundle = CredentialBundle(
        credentials=(
            ResolvedCredential(
                credential_id="bearer-ed043",
                vault_id="vault-ed043",
                vault_index=0,
                type="bearer",
                display_name="ED043 bearer",
                secret=_SYNTHETIC_VALUE,
                host="allowed.example",
                allowed_hosts=("allowed.example",),
            ),
            ResolvedCredential(
                credential_id="env-ed043",
                vault_id="vault-ed043",
                vault_index=0,
                type="environment_variable",
                display_name="ED043 env",
                secret=_SYNTHETIC_ENV_VALUE,
                secret_name="ED043_TOKEN",
                networking="limited",
                allowed_hosts=("allowed.example",),
            ),
        )
    )
    policy = SessionEgressPolicy(
        allow_domains=("allowed.example",),
        bundle=bundle,
        placeholders={"env-ed043": _PLACEHOLDER},
    )

    assert policy.headers_for("https://allowed.example/x") == {
        "Authorization": f"Bearer {_SYNTHETIC_VALUE}"
    }
    assert policy.headers_for("https://denied.example/x") == {}

    allowed_url = policy.rewrite_url(f"https://allowed.example/x?token={_PLACEHOLDER}")
    assert _SYNTHETIC_ENV_VALUE in allowed_url
    assert _PLACEHOLDER not in allowed_url

    denied_url = policy.rewrite_url(f"https://denied.example/x?token={_PLACEHOLDER}")
    assert denied_url == f"https://denied.example/x?token={_PLACEHOLDER}"
    assert _SYNTHETIC_ENV_VALUE not in denied_url
    assert _SYNTHETIC_VALUE not in denied_url

    denied_args = policy.substitute_arguments(
        "https://denied.example/x", {"token": _PLACEHOLDER}
    )
    assert denied_args == {"token": _PLACEHOLDER}

    assert policy.command_env() == {"ED043_TOKEN": _PLACEHOLDER}
    assert policy.command_network() == "deny"


def test_spawn_toolset_never_exceeds_grant() -> None:
    manager = AgentTeamManager(
        llm_factory=_QuickTextLLM,
        base_session=StudioSession(),
    )
    grant = {"file_read"}

    assert _tool_names(manager._build_toolset(None, grant_names=grant)) == {
        "file_read"
    }
    assert _tool_names(manager._build_toolset([], grant_names=grant)) == set()
    assert (
        _tool_names(manager._build_toolset(["bash_exec"], grant_names=grant))
        == set()
    )
    assert (
        _tool_names(manager._build_toolset(["no_such_tool_xyz"], grant_names=grant))
        == set()
    )
    assert _tool_names(
        manager._build_toolset(["file_read", "bash_exec"], grant_names=grant)
    ) == {"file_read"}
    assert _tool_names(manager._build_toolset(["file_read"])) == {"file_read"}
    assert _tool_names(manager._build_toolset([])) == set()


def test_spawn_subagent_invalid_tools_yields_empty_surface() -> None:
    async def _run() -> None:
        manager = AgentTeamManager(
            llm_factory=_QuickTextLLM,
            base_session=StudioSession(),
        )
        result = await manager.spawn_subagent(
            name="A",
            role="worker",
            task="task-a",
            tools=["not-exists-tool"],
        )
        assert result["ok"] is True
        ctx = manager._agents[result["agent_id"]]
        assert ctx.allowed_tool_names == []
        await manager.cancel_subagent(result["agent_id"])

    asyncio.run(_run())


def test_spawn_subagent_respects_bound_avatar_and_global_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        team_manager_module,
        "load_global_tools_enabled",
        lambda: {"bash_exec": False},
        raising=False,
    )
    monkeypatch.setattr(
        "agenticx.avatar.registry.AvatarRegistry.get_avatar",
        lambda _self, avatar_id: SimpleNamespace(
            id=avatar_id, tools_enabled={"file_write": False}
        ),
    )

    async def _run() -> None:
        base_session = StudioSession()
        setattr(base_session, "bound_avatar_id", "av-ed043")
        manager = AgentTeamManager(
            llm_factory=_QuickTextLLM,
            base_session=base_session,
        )
        unrestricted = await manager.spawn_subagent(
            name="Wide",
            role="worker",
            task="task-wide",
        )
        assert unrestricted["ok"] is True
        wide_ctx = manager._agents[unrestricted["agent_id"]]
        assert "bash_exec" not in wide_ctx.allowed_tool_names
        assert "file_write" not in wide_ctx.allowed_tool_names
        assert "file_read" in wide_ctx.allowed_tool_names
        await manager.cancel_subagent(unrestricted["agent_id"])

        denied = await manager.spawn_subagent(
            name="Denied",
            role="worker",
            task="task-denied",
            tools=["bash_exec"],
        )
        assert denied["ok"] is True
        denied_ctx = manager._agents[denied["agent_id"]]
        assert denied_ctx.allowed_tool_names == []
        await manager.cancel_subagent(denied["agent_id"])

    asyncio.run(_run())


def test_delegate_tools_respect_avatar_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        meta_tools,
        "load_global_tools_enabled",
        lambda: {},
        raising=False,
    )
    avatar_config = SimpleNamespace(tools_enabled={"bash_exec": False})
    names = _tool_names(_delegate_tool_schemas(avatar_config))
    assert "bash_exec" not in names
    assert "delegate_to_avatar" not in names

    monkeypatch.setattr(
        meta_tools,
        "load_global_tools_enabled",
        lambda: {"file_read": False},
        raising=False,
    )
    global_names = _tool_names(
        _delegate_tool_schemas(SimpleNamespace(tools_enabled={}))
    )
    assert "file_read" not in global_names
    assert "delegate_to_avatar" not in global_names

    monkeypatch.setattr(
        meta_tools,
        "load_global_tools_enabled",
        lambda: {},
        raising=False,
    )
    expected = _tool_names(META_AGENT_TOOLS) - {"delegate_to_avatar"}
    assert _tool_names(_delegate_tool_schemas(SimpleNamespace(tools_enabled={}))) == expected
    assert _tool_names(_delegate_tool_schemas(None)) == expected


class _CaptureRuntime:
    captured: list[dict[str, Any]] = []

    def __init__(self, *_args: Any, **_kwargs: Any) -> None:
        pass

    async def run_turn(self, *_args: Any, **kwargs: Any):
        type(self).captured.append(dict(kwargs))
        yield SimpleNamespace(type=EventType.FINAL.value, data={"text": "done"})


class _FakeManaged:
    def __init__(self, session: StudioSession) -> None:
        self.studio_session = session
        self.session_id = "sess-ed043-av"
        self.avatar_id = "av-ed043"
        self.avatar_name = "Av"
        self._delegation_info: dict[str, Any] | None = None
        self.updated_at = 0.0

    def get_or_create_team(self, **_kwargs: Any) -> object:
        return object()

    def get_confirm_gate(self, _kind: str) -> object:
        return object()


def _patch_delegation_runtime(monkeypatch: pytest.MonkeyPatch) -> None:
    _CaptureRuntime.captured = []
    monkeypatch.setattr(
        ProviderResolver,
        "resolve",
        staticmethod(lambda **_kwargs: object()),
    )
    monkeypatch.setattr(
        "agenticx.runtime.agent_runtime.AgentRuntime",
        _CaptureRuntime,
    )


async def test_delegate_initial_call_uses_avatar_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        meta_tools,
        "load_global_tools_enabled",
        lambda: {},
        raising=False,
    )
    _patch_delegation_runtime(monkeypatch)
    session = StudioSession()
    managed = _FakeManaged(session)
    session_manager = SimpleNamespace(persist=lambda _sid: None)
    avatar_config = SimpleNamespace(
        id="av-ed043",
        name="Av",
        role="worker",
        system_prompt="",
        workspace_dir="",
        default_provider="fake",
        default_model="scripted",
        tools_enabled={"bash_exec": False},
    )

    await _run_delegation_in_avatar_session(
        avatar_managed=managed,
        avatar_config=avatar_config,
        task="text task",
        meta_scratchpad={},
        delegation_id="dlg-ed043-init",
        session_manager=session_manager,
        cancel_event=asyncio.Event(),
    )

    assert len(_CaptureRuntime.captured) == 1
    names = _tool_names(_CaptureRuntime.captured[0]["tools"])
    assert "bash_exec" not in names
    assert "delegate_to_avatar" not in names
    assert "file_read" in names


async def test_delegate_followup_call_uses_avatar_grants(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        meta_tools,
        "load_global_tools_enabled",
        lambda: {"file_read": False},
        raising=False,
    )
    monkeypatch.setattr(
        "agenticx.avatar.registry.AvatarRegistry.get_avatar",
        lambda _self, _avatar_id: SimpleNamespace(tools_enabled={"bash_exec": False}),
    )
    _patch_delegation_runtime(monkeypatch)
    session = StudioSession()
    session.provider_name = "fake"
    session.model_name = "scripted"
    managed = _FakeManaged(session)

    await _run_delegation_followup_turn(
        avatar_managed=managed,
        delegation_id="dlg-ed043-followup",
        user_message="again",
        delegation_system_prompt="prompt",
        session_manager=SimpleNamespace(persist=lambda _sid: None),
        meta_team_manager=None,
        meta_scratchpad={},
    )

    assert len(_CaptureRuntime.captured) == 1
    names = _tool_names(_CaptureRuntime.captured[0]["tools"])
    assert "bash_exec" not in names
    assert "file_read" not in names
    assert "delegate_to_avatar" not in names


async def test_confirm_gates_three_tiers() -> None:
    authorization = ToolAuthorization()
    managed_gate = ManagedConfirmGate(authorization)
    assert (
        await managed_gate.request_confirm("q", {"tool": "bash_exec"}) is False
    )
    authorization.grant("file_read")
    assert (
        await managed_gate.request_confirm("q", {"tool": "bash_exec"}) is False
    )
    assert (
        await managed_gate.request_confirm("q", {"tool": "file_read"}) is True
    )

    unattended = RiskAwareAutoConfirmGate(unattended=True)
    assert (
        await unattended.request_confirm(
            "q", {"tool": "file_read", "risk": "low"}
        )
        is True
    )
    assert (
        await unattended.request_confirm(
            "q", {"tool": "bash_exec", "risk": "high"}
        )
        is False
    )
    assert unattended.last_request is not None
    assert unattended.last_request["decision"] == "blocked_unattended"

    async_gate = AsyncConfirmGate(timeout_seconds=5)
    task = asyncio.create_task(
        async_gate.request_confirm(
            "q", {"tool": "bash_exec", "request_id": "ed043-req"}
        )
    )
    await asyncio.sleep(0.05)
    assert not task.done()
    assert async_gate.resolve("ed043-req", True) is True
    assert await task is True
