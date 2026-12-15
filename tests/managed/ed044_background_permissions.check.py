"""ED-044 public-config derivation for one synthetic authorized task."""

from __future__ import annotations

import json
from typing import Any

import pytest

from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.permissions import PermissionEngine
from agenticx.managed.spec import compile_spec
from agenticx.runtime.command_sandbox import WORKSPACE_WRITE, normalize_command_permissions
from agenticx.runtime.enterprise_agent_policy import EnterpriseAgentPolicy


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [
            {
                "type": "agx_builtin",
                "default_policy": "always_allow",
                "configs": [{"name": "bash_exec", "policy": "always_ask"}],
            }
        ],
        "runtime": {"max_tool_rounds": 8},
    }


def _derive_snapshot(*, egress: list[str], tier_raw: Any) -> dict[str, Any]:
    """Derive the three public-config values in memory (no execution)."""
    spec = compile_spec("agent-1", 1, _manifest())
    decision = PermissionEngine(spec, EnterpriseAgentPolicy()).evaluate(
        "bash_exec", {"command": "echo synthetic"}
    )
    policy = SessionEgressPolicy(
        allow_domains=tuple(egress),
        bundle=CredentialBundle(),
        placeholders={},
        enforce=True,
    )
    return {
        "decision": decision.decision,
        "evaluated_policy": decision.evaluated_policy,
        "source": decision.source,
        "command_permissions": normalize_command_permissions(tier_raw),
        "command_network": policy.command_network(),
    }


def test_public_config_derivation_matches_for_same_inputs(request):
    deny_side = _derive_snapshot(egress=["allowed.example"], tier_raw=None)
    deny_again = _derive_snapshot(egress=["allowed.example"], tier_raw=None)
    assert deny_side == deny_again
    assert deny_side["decision"] == "ask"
    assert deny_side["evaluated_policy"] == "always_ask"
    assert deny_side["command_permissions"] == WORKSPACE_WRITE
    assert deny_side["command_network"] == "deny"

    inherit_side = _derive_snapshot(egress=[], tier_raw="workspace-write")
    assert inherit_side["command_network"] == "inherit"
    assert inherit_side["command_permissions"] == WORKSPACE_WRITE

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED044_PERMISSION_RECORD "
            + json.dumps({"surface": "public_config_derivation", **deny_side},
                         sort_keys=True)
        )
