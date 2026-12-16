"""ED-045 policy precedence register: documented order, existing evidence, gaps.

Register-only reconciliation against public documents and already
delivered ED-033 / ED-047 records. This file defines no new
precedence rule, exception ruling or user-facing wording: the
full-matrix gap stays blocked pending D2, the prompt-channel gap
stays blocked pending D3, and whole-item sign-off (FR-5) stays
blocked outside this file. The exception case named in FR-4 is
registered by name only and is never run from here.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]


def _read(rel: str) -> str:
    return (REPO_ROOT / rel).read_text(encoding="utf-8")


def _emit(request: pytest.FixtureRequest, record: dict[str, Any]) -> None:
    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED045_PRECEDENCE_RECORD " + json.dumps(record, sort_keys=True)
        )


def test_documented_precedence_statements_present(request):
    threat = _read("docs/managed-agents/threat-model.md")
    assert "企业 deny 策略优先于 Manifest 的 allow" in threat
    protocol = _read("docs/managed-agents/protocol.md")
    assert "权限来源是 `platform`（企业 deny 与企业 always_ask 仍优先，其余 allow）" in protocol
    assert "evaluated_policy" in protocol
    _emit(
        request,
        {
            "categories": ["documented_precedence"],
            "sources": [
                "docs/managed-agents/protocol.md",
                "docs/managed-agents/threat-model.md",
            ],
            "counts": {
                "evaluated_policy": protocol.count("evaluated_policy"),
                "platform_sentence": protocol.count(
                    "权限来源是 `platform`（企业 deny 与企业 always_ask 仍优先，其余 allow）"
                ),
                "threat_sentence": threat.count(
                    "企业 deny 策略优先于 Manifest 的 allow"
                ),
            },
        },
    )


def test_existing_evidence_records_registered(request):
    plan_033 = _read("../07-integration/.cursor/plans/2026-12-15-ed-033-policy-denial.plan.md") \
        if (REPO_ROOT / "../07-integration/.cursor/plans/2026-12-15-ed-033-policy-denial.plan.md").exists() \
        else _read("tests/managed/ed033_policy_denial.check.py")
    assert "ED033_DENIAL_RECORD" in plan_033 or "ED033_DENIAL_RECORD" in (
        REPO_ROOT / "tests/managed/ed033_policy_denial.check.py"
    ).read_text(encoding="utf-8")
    plan_047 = (REPO_ROOT / "tests/managed/ed047_tool_approval.check.py").read_text(encoding="utf-8")
    assert "ED047_APPROVAL_RECORD" in plan_047

    # FR-3 boundary anchor: the delivered ED-033 record carries the
    # existing refusal substring and zero-count fields. Registering
    # that anchor defines no new wording or channel.
    denial_check = _read("tests/managed/ed033_policy_denial.check.py")
    assert "denied by enterprise policy" in denial_check
    assert "task_created_count" in denial_check
    assert "proc_count" in denial_check
    assert "listed_task_count" in denial_check

    # FR-4 anchor sync only: the former exception case has been closed
    # by the enforcement follow-up plan; this register only syncs the
    # anchor name and does not run or quote it as proof here.
    permissions = _read("tests/managed/test_permissions.py")
    assert "test_custom_tool_respects_enterprise_deny_and_ask" in permissions

    _emit(
        request,
        {
            "categories": ["existing_evidence", "exception_gap"],
            "sources": [
                "tests/managed/ed033_policy_denial.check.py",
                "tests/managed/ed047_tool_approval.check.py",
                "tests/managed/test_permissions.py",
            ],
            "counts": {
                "approval_record": plan_047.count("ED047_APPROVAL_RECORD"),
                "denial_record": denial_check.count("ED033_DENIAL_RECORD"),
                "exception_case": permissions.count(
                    "test_custom_tool_respects_enterprise_deny_and_ask"
                ),
                "refusal_substring": denial_check.count(
                    "denied by enterprise policy"
                ),
                "zero_count_fields": sum(
                    denial_check.count(field)
                    for field in (
                        "task_created_count",
                        "proc_count",
                        "listed_task_count",
                    )
                ),
            },
        },
    )
