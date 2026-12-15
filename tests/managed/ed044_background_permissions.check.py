"""ED-044 public-config derivation for one synthetic authorized task."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.events.store import StoredEvent
from agenticx.managed.host.tasks import TaskRecord, fold_task_events, task_created_event
from agenticx.managed.permissions import PermissionEngine
from agenticx.managed.protocol import parse_server_event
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


def _session_stub(*, command_permissions: Any, managed_command_network: Any):
    return SimpleNamespace(
        command_permissions=command_permissions,
        managed_command_network=managed_command_network,
    )


def test_dispatch_snapshot_derives_tier_network_backend_from_initiator():
    from agenticx.managed.host.tasks import _dispatch_permission_snapshot

    prepared = SimpleNamespace(sandbox_backend="fake-backend")
    deny_session = _session_stub(
        command_permissions="read-only", managed_command_network="deny"
    )
    snapshot = _dispatch_permission_snapshot(deny_session, prepared)
    assert snapshot == {
        "command_permissions": "read-only",
        "command_network": "deny",
        "sandbox_backend": "fake-backend",
    }
    # Tier comes from the same normalizer the derivation seam uses; the
    # network value mirrors SessionEgressPolicy.command_network() for a
    # non-empty enforced allow list (the actor freezes it on the session).
    assert snapshot["command_permissions"] == normalize_command_permissions("read-only")
    egress_policy = SessionEgressPolicy(
        allow_domains=("allowed.example",),
        bundle=CredentialBundle(),
        placeholders={},
        enforce=True,
    )
    assert snapshot["command_network"] == egress_policy.command_network()

    fallback = _dispatch_permission_snapshot(
        _session_stub(command_permissions="bogus-tier", managed_command_network="bogus"),
        SimpleNamespace(sandbox_backend="none"),
    )
    assert fallback == {
        "command_permissions": WORKSPACE_WRITE,
        "command_network": "inherit",
        "sandbox_backend": "none",
    }


def _stored_created_row(event: dict[str, Any]) -> StoredEvent:
    payload = {
        key: value
        for key, value in event.items()
        if key not in {"id", "session_id", "seq", "thread_id", "type", "created_at", "processed_at"}
    }
    return StoredEvent(
        id=str(event["id"]),
        tenant_id="dev",
        session_id="sess-ed044",
        seq=1,
        type="session.task_created",
        payload=payload,
        created_at="2026-12-15T00:00:00Z",
    )


def test_task_record_and_created_event_freeze_snapshot_and_fold_back(request):
    snapshot = {
        "command_permissions": "read-only",
        "command_network": "deny",
        "sandbox_backend": "fake-backend",
    }
    event = task_created_event(
        task_id="task-ed044",
        tool_name="bash_exec",
        tool_use_id="tooluse-ed044",
        summary="echo synthetic",
        log_path=".ma/tasks/task-ed044.log",
        **snapshot,
    )
    assert event["command_permissions"] == "read-only"
    assert event["command_network"] == "deny"
    assert event["sandbox_backend"] == "fake-backend"

    # The validating write path (EventLog) must accept the frozen fields.
    parsed = parse_server_event(dict(event))
    assert parsed.command_permissions == "read-only"
    assert parsed.command_network == "deny"
    assert parsed.sandbox_backend == "fake-backend"

    record = TaskRecord(
        task_id="task-ed044",
        session_id="sess-ed044",
        tool_name="bash_exec",
        tool_use_id="tooluse-ed044",
        summary="echo synthetic",
        state="running",
        created_at="2026-12-15T00:00:00Z",
        log_path=".ma/tasks/task-ed044.log",
        **snapshot,
    )
    wire = record.to_wire(include_output=False)
    assert wire["command_permissions"] == "read-only"
    assert wire["command_network"] == "deny"
    assert wire["sandbox_backend"] == "fake-backend"

    folded = fold_task_events([_stored_created_row(event)])
    assert folded["task-ed044"].command_permissions == "read-only"
    assert folded["task-ed044"].command_network == "deny"
    assert folded["task-ed044"].sandbox_backend == "fake-backend"

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED044_PERMISSION_RECORD "
            + json.dumps({"surface": "task_permission_snapshot", **snapshot},
                         sort_keys=True)
        )


def test_legacy_created_event_without_snapshot_folds_to_none():
    event = task_created_event(
        task_id="task-legacy",
        tool_name="bash_exec",
        tool_use_id=None,
        summary="echo synthetic",
        log_path=".ma/tasks/task-legacy.log",
    )
    assert "command_permissions" not in event
    assert "command_network" not in event
    assert "sandbox_backend" not in event
    # Legacy payloads still validate against the event model.
    parsed = parse_server_event(dict(event))
    assert parsed.command_permissions is None
    assert parsed.command_network is None
    assert parsed.sandbox_backend is None

    folded = fold_task_events([_stored_created_row(event)])
    legacy = folded["task-legacy"]
    assert legacy.command_permissions is None
    assert legacy.command_network is None
    assert legacy.sandbox_backend is None
    wire = legacy.to_wire(include_output=False)
    assert wire["command_permissions"] is None
    assert wire["command_network"] is None
    assert wire["sandbox_backend"] is None
