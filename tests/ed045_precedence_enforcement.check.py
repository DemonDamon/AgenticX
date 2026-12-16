#!/usr/bin/env python3
"""ED-045 precedence enforcement pins: strictest side wins per pair.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credentials import CredentialBundle, ResolvedCredential
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.host.threads import MemberPermissionEngine
from agenticx.managed.permissions import (
    ManagedConfirmGate,
    ManagedPermissionHook,
    PermissionEngine,
    ToolAuthorization,
)
from agenticx.managed.protocol import UserToolConfirmation
from agenticx.managed.spec import compile_spec
from agenticx.runtime.command_sandbox import (
    CommandSandboxError,
    CommandSandboxUnavailable,
    build_command_sandbox_plan,
)
from agenticx.runtime.enterprise_agent_policy import (
    EnterpriseAgentPolicy,
    policy_subjects,
)
from agenticx.tools import mcp_hub as _hub_mod
from agenticx.tools.mcp_hub import MCPHub, ToolError
_SYNTHETIC_VALUE_A = "ed045-value-a"
_SYNTHETIC_VALUE_B = "ed045-value-b"

_CUSTOM = {
    "type": "custom",
    "name": "lookup_order",
    "description": "Look up an order",
    "input_schema": {
        "type": "object",
        "properties": {"order_id": {"type": "string"}},
    },
}


def _spec(tools=None, **extra):
    raw = {"schema": "agx.agent/v1", "model": "fake/scripted"}
    if tools is not None:
        raw["tools"] = tools
    raw.update(extra)
    return compile_spec("agent-1", 1, raw)


def _builtin_spec():
    return _spec(
        tools=[
            {
                "type": "agx_builtin",
                "configs": [
                    {"name": "file_read", "policy": "always_allow"},
                    {"name": "bash_exec", "policy": "always_ask"},
                ],
            },
            _CUSTOM,
        ]
    )


def _mcp_spec():
    return _spec(
        mcp_servers=[{"name": "github", "url": "https://example.com/mcp"}],
        tools=[
            {
                "type": "mcp",
                "server": "github",
                "default_policy": "always_ask",
                "configs": [{"name": "get_issue", "policy": "always_allow"}],
            }
        ],
    )


def _tuple(decision):
    return (decision.decision, decision.source)


class _Broker:
    def __init__(self, resolution=None):
        self.announced = []
        self.requested = []
        self.resolution = resolution

    async def announce_tool_use(self, **kwargs):
        self.announced.append(kwargs)
        return "evt-1"

    async def request_action(self, event_id, kind):
        self.requested.append((event_id, kind))
        return self.resolution


class _Gate:
    def __init__(self, answer=True):
        self.answer = answer
        self.calls = []

    async def request_confirm(self, question, context=None):
        self.calls.append((question, context))
        return self.answer

    def should_emit_prompt(self, context=None):
        return False

    def is_service_mode(self):
        return True

    def resolve(self, request_id, approved):
        return False


def _allow_resolution():
    return UserToolConfirmation(
        type="user.tool_confirmation", tool_use_id="evt-1", result="allow"
    )


def _deny_resolution():
    return UserToolConfirmation(
        type="user.tool_confirmation", tool_use_id="evt-1", result="deny"
    )


# FR-4 现状钉子：builtin 清单 allow/ask 与企业 deny/ask、未列工具

def test_builtin_enterprise_deny_and_ask_matrix():
    spec = _builtin_spec()
    denied = PermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("file_*",))
    ).evaluate("file_read", {})
    assert _tuple(denied) == ("deny", "enterprise")
    assert "denied by enterprise policy" in denied.reason
    denied_ask_side = PermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("bash_exec",))
    ).evaluate("bash_exec", {"command": "ls"})
    assert _tuple(denied_ask_side) == ("deny", "enterprise")
    asked = PermissionEngine(
        _spec(tools=[{"type": "agx_builtin", "configs": [{"name": "bash_exec", "policy": "always_allow"}]}]),
        EnterpriseAgentPolicy(always_ask=("git:push",)),
    ).evaluate("bash_exec", {"command": "git push origin main"})
    assert _tuple(asked) == ("ask", "enterprise")
    assert asked.subject == "git:push"
    plain = PermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("git:push",))
    ).evaluate("file_read", {})
    assert _tuple(plain) == ("allow", "manifest")
    unlisted = PermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("task_list",))
    ).evaluate("task_list", {})
    assert _tuple(unlisted) == ("deny", "unlisted")


# FR-1 新接线：自定义工具的企业 deny / ask

def test_custom_tool_enterprise_deny_and_ask_win():
    spec = _builtin_spec()
    denied = PermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("*",))
    ).evaluate("lookup_order", {"order_id": "A-1"})
    assert _tuple(denied) == ("deny", "enterprise")
    asked = PermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("lookup_order",))
    ).evaluate("lookup_order", {"order_id": "A-1"})
    assert _tuple(asked) == ("ask", "enterprise")
    allowed = PermissionEngine(spec).evaluate("lookup_order", {"order_id": "A-1"})
    assert _tuple(allowed) == ("allow", "custom")


async def test_custom_tool_hook_enforces_enterprise_decision():
    spec = _builtin_spec()
    broker = _Broker()
    auth = ToolAuthorization()
    hook = ManagedPermissionHook(
        engine=PermissionEngine(spec, EnterpriseAgentPolicy(denied=("*",))),
        broker=broker,
        authorization=auth,
    )
    blocked = await hook.before_tool_call("lookup_order", {"order_id": "A-1"}, None)
    assert blocked is not None and blocked.blocked is True
    assert blocked.reason == 'ERROR: denied by enterprise policy "lookup_order"'
    assert broker.requested == []
    assert auth.current is None

    broker = _Broker(resolution=_allow_resolution())
    auth = ToolAuthorization()
    hook = ManagedPermissionHook(
        engine=PermissionEngine(
            spec, EnterpriseAgentPolicy(always_ask=("lookup_order",))
        ),
        broker=broker,
        authorization=auth,
    )
    passed = await hook.before_tool_call("lookup_order", {"order_id": "A-1"}, None)
    assert passed is None
    assert broker.requested == [("evt-1", "tool_confirmation")]
    assert auth.current == "lookup_order"


# FR-2 新接线：平台工具的企业 ask

def test_platform_tool_enterprise_ask_wins():
    spec = _spec(
        tools=[{"type": "agx_builtin", "configs": [{"name": "file_read"}]}]
    )
    platform = frozenset({"task_list"})
    asked = PermissionEngine(
        spec,
        EnterpriseAgentPolicy(always_ask=("task_list",)),
        platform_tools=platform,
    ).evaluate("task_list", {})
    assert _tuple(asked) == ("ask", "enterprise")
    denied = PermissionEngine(
        spec,
        EnterpriseAgentPolicy(denied=("task_list",)),
        platform_tools=platform,
    ).evaluate("task_list", {})
    assert _tuple(denied) == ("deny", "enterprise")
    allowed = PermissionEngine(spec, platform_tools=platform).evaluate(
        "task_list", {}
    )
    assert _tuple(allowed) == ("allow", "platform")


# FR-4 现状钉子：MCP 判定与 subject 体系、成员引擎

def test_mcp_evaluate_enterprise_first_and_subjects():
    assert policy_subjects("mcp_call", {"tool_name": "get_issue"}) == [
        "mcp_call",
        "mcp:get_issue",
    ]
    assert policy_subjects("bash_exec", {"command": "git push origin main"}) == [
        "bash_exec",
        "git:push",
    ]
    denied = PermissionEngine(
        _mcp_spec(), EnterpriseAgentPolicy(denied=("mcp:get_issue",))
    ).evaluate_mcp("github", "get_issue", {})
    assert _tuple(denied) == ("deny", "enterprise")
    bare_name = PermissionEngine(
        _mcp_spec(), EnterpriseAgentPolicy(denied=("get_issue",))
    ).evaluate_mcp("github", "get_issue", {})
    assert _tuple(bare_name) == ("allow", "manifest")
    asked = PermissionEngine(
        _mcp_spec(), EnterpriseAgentPolicy(always_ask=("mcp:get_issue",))
    ).evaluate_mcp("github", "get_issue", {})
    assert _tuple(asked) == ("ask", "enterprise")


def test_member_engine_already_strictest():
    spec = _builtin_spec()
    custom = MemberPermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("*",))
    ).evaluate("lookup_order", {})
    assert _tuple(custom) == ("deny", "manifest")
    ent_ask = MemberPermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("file_read",))
    ).evaluate("file_read", {})
    assert _tuple(ent_ask) == ("deny", "enterprise")
    manifest_ask = MemberPermissionEngine(spec).evaluate(
        "bash_exec", {"command": "ls"}
    )
    assert _tuple(manifest_ask) == ("deny", "manifest")
    allowed = MemberPermissionEngine(spec).evaluate("file_read", {})
    assert _tuple(allowed) == ("allow", "manifest")


# FR-4 现状钉子：钩子审批（用户不可推翻企业 deny）

async def test_hook_user_cannot_override_enterprise_deny():
    broker = _Broker(resolution=_allow_resolution())
    hook = ManagedPermissionHook(
        engine=PermissionEngine(
            _builtin_spec(), EnterpriseAgentPolicy(denied=("file_*",))
        ),
        broker=broker,
        authorization=ToolAuthorization(),
    )
    blocked = await hook.before_tool_call("file_read", {}, None)
    assert blocked is not None and blocked.blocked is True
    assert blocked.reason == 'ERROR: denied by enterprise policy "file_read"'
    assert len(broker.announced) == 1
    assert broker.requested == []


async def test_hook_ask_user_decides():
    allow_broker = _Broker(resolution=_allow_resolution())
    allow_auth = ToolAuthorization()
    allow_hook = ManagedPermissionHook(
        engine=PermissionEngine(_builtin_spec()),
        broker=allow_broker,
        authorization=allow_auth,
    )
    passed = await allow_hook.before_tool_call(
        "bash_exec", {"command": "ls"}, None
    )
    assert passed is None
    assert allow_broker.requested == [("evt-1", "tool_confirmation")]
    assert allow_auth.current == "bash_exec"

    deny_broker = _Broker(resolution=_deny_resolution())
    deny_hook = ManagedPermissionHook(
        engine=PermissionEngine(_builtin_spec()),
        broker=deny_broker,
        authorization=ToolAuthorization(),
    )
    blocked = await deny_hook.before_tool_call(
        "bash_exec", {"command": "ls"}, None
    )
    assert blocked is not None and blocked.blocked is True
    assert blocked.reason == "CANCELLED: tool use denied by user"


# FR-4 现状钉子：沙箱档位 × command_network、执行层先行拦截、解析钉子

def test_sandbox_plan_tier_vs_network_deny(tmp_path):
    with pytest.raises(CommandSandboxUnavailable):
        build_command_sandbox_plan(
            ["true"],
            permissions="danger-full-access",
            network="deny",
            scope_id="ed045",
            cwd=tmp_path,
        )
    full = build_command_sandbox_plan(
        ["true"],
        permissions="danger-full-access",
        network="inherit",
        scope_id="ed045",
        cwd=tmp_path,
    )
    assert full.backend == "none"
    assert full.permissions == "danger-full-access"
    workspace = build_command_sandbox_plan(
        ["true"],
        permissions="workspace-write",
        network="deny",
        writable_roots=[tmp_path],
        scope_id="ed045",
        cwd=tmp_path,
    )
    assert workspace.permissions == "workspace-write"
    assert workspace.backend != "none"
    read_only = build_command_sandbox_plan(
        ["true"],
        permissions="read-only",
        network="deny",
        scope_id="ed045",
        cwd=tmp_path,
    )
    assert read_only.permissions == "read-only"
    with pytest.raises(CommandSandboxError):
        build_command_sandbox_plan(
            ["true"],
            permissions="workspace-write",
            network="open",
            writable_roots=[tmp_path],
            scope_id="ed045",
            cwd=tmp_path,
        )


async def test_apply_sandbox_dfa_vs_network_deny_never_asks_user(tmp_path):
    gate = _Gate(True)
    session = SimpleNamespace(
        command_permissions="danger-full-access",
        managed_command_network="deny",
    )
    result = await agent_tools._apply_command_sandbox(
        ["true"],
        session,
        tmp_path,
        confirm_gate=gate,
        emit_event=None,
        tool_name="bash_exec",
        command="true",
    )
    assert result == (
        "ERROR: danger-full-access is not allowed in a network-restricted "
        "environment"
    )
    assert gate.calls == []


def test_managed_command_network_exact_deny_only_pin():
    parse = agent_tools._managed_command_network
    assert parse(SimpleNamespace(managed_command_network="deny")) == "deny"
    assert parse(SimpleNamespace(managed_command_network="inherit")) == "inherit"
    assert parse(SimpleNamespace()) == "inherit"
    assert parse(None) == "inherit"
    assert parse(SimpleNamespace(managed_command_network="DENY")) == "inherit"
    assert parse(SimpleNamespace(managed_command_network="allow-domains")) == "inherit"
    assert parse(SimpleNamespace(managed_command_network=True)) == "inherit"


# FR-4 现状钉子：出网名单 × 凭据主机双维、enforce 语义、bearer 精确主机

def _env_cred(networking, allowed_hosts=()):
    return ResolvedCredential(
        credential_id="c1",
        vault_id="v1",
        vault_index=0,
        type="environment_variable",
        display_name=None,
        secret=_SYNTHETIC_VALUE_A,
        secret_name="API_KEY",
        networking=networking,
        allowed_hosts=allowed_hosts,
    )


def test_egress_allowlist_vs_credential_hosts_dimensions():
    placeholders = {"c1": "PH1"}
    unrestricted = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle((_env_cred("unrestricted"),)),
        placeholders=placeholders,
    )
    assert unrestricted.check("https://evil.com/x") == (
        "egress blocked: evil.com is not in the allow list"
    )
    limited = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle((_env_cred("limited", ("api.example.com",)),)),
        placeholders=placeholders,
    )
    assert limited.check("https://example.com/x") is None
    assert limited.rewrite_url("https://example.com/PH1") == "https://example.com/PH1"
    assert limited.rewrite_url("https://api.example.com/PH1") == (
        "https://api.example.com/" + _SYNTHETIC_VALUE_A
    )
    assert limited.rewrite_url("https://sub.api.example.com/PH1") == (
        "https://sub.api.example.com/PH1"
    )
    empty = SessionEgressPolicy(
        allow_domains=(),
        bundle=CredentialBundle((_env_cred("limited", ("api.example.com",)),)),
        placeholders=placeholders,
    )
    assert empty.check("https://evil.com/x") is None
    assert empty.rewrite_url("https://evil.com/PH1") == "https://evil.com/PH1"
    assert empty.command_network() == "inherit"
    enforced = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle(),
        placeholders={},
    )
    assert enforced.command_network() == "deny"


def test_egress_enforce_false_is_config_semantics_pin():
    policy = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle(),
        placeholders={},
        enforce=False,
    )
    assert policy.check("https://evil.com/x") is None
    assert policy.command_network() == "inherit"


def test_bearer_host_exact_only_pin():
    bearer = ResolvedCredential(
        credential_id="c3",
        vault_id="v1",
        vault_index=0,
        type="bearer",
        display_name=None,
        secret=_SYNTHETIC_VALUE_B,
        host="api.example.com",
    )
    policy = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle((bearer,)),
        placeholders={},
    )
    assert policy.headers_for("https://api.example.com/x") == {
        "Authorization": "Bearer " + _SYNTHETIC_VALUE_B
    }
    assert policy.headers_for("https://sub.api.example.com/x") == {}
    assert policy.check("https://sub.api.example.com/x") is None


# FR-4 现状钉子：企业强制确认不可被已满足标记短路

async def test_enterprise_forced_confirm_not_bypassed_by_satisfied_flag():
    gate = ManagedConfirmGate(ToolAuthorization())
    session = SimpleNamespace(
        _enterprise_ask_satisfied_tool="bash_exec",
        sticky_allowed_tools=set(),
    )
    approved = await agent_tools._confirm(
        "q",
        confirm_gate=gate,
        context={"tool": "bash_exec", "enterprise_policy": True},
        emit_event=None,
        session=session,
    )
    assert approved is False
    assert gate.last_request is not None
    assert gate.last_request["decision"] == "managed_unauthorized"


# FR-3 新接线：Hub 直调企业 deny（模块级 loader 由测试替身注入）

def _fake_route(calls):
    class _Client:
        async def call_tool(self, name, args):
            calls.append((name, args))
            return "CALLED"

    return SimpleNamespace(
        original_name="get_issue",
        tool_info=SimpleNamespace(description="read an issue"),
        client=_Client(),
    )


async def test_mcp_hub_direct_call_enterprise_deny_wins(monkeypatch):
    calls = []
    hub = MCPHub([])
    hub._tool_routing = {"routed_get_issue": _fake_route(calls)}
    monkeypatch.setattr(
        _hub_mod,
        "load_enterprise_agent_policy",
        lambda: EnterpriseAgentPolicy(denied=("mcp:get_issue",)),
    )
    with pytest.raises(ToolError) as caught:
        await hub.call_tool("routed_get_issue", {"id": 1})
    assert 'denied by enterprise policy "mcp:get_issue"' in str(caught.value)
    assert caught.value.details["code"] == "enterprise_policy_denied"
    assert calls == []


async def test_mcp_hub_direct_call_empty_policy_passes(monkeypatch):
    calls = []
    hub = MCPHub([])
    hub._tool_routing = {"routed_get_issue": _fake_route(calls)}
    monkeypatch.setattr(
        _hub_mod,
        "load_enterprise_agent_policy",
        lambda: EnterpriseAgentPolicy(),
    )
    result = await hub.call_tool("routed_get_issue", {"id": 1})
    assert result == "CALLED"
    assert calls == [("get_issue", {"id": 1})]
