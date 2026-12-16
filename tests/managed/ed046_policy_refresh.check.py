#!/usr/bin/env python3
"""ED-046 policy refresh: an existing session re-reads current policy.

Offline synthetic pins only:
- an engine with a getter reflects a flipped policy without rebuild,
  the member-thread engine and the worker loader construction do the
  same, and one without a getter keeps the frozen-object behavior;
- a managed session allowed in turn 1 is denied in turn 2 after the
  host config policy flips to deny bash_exec;
- a brand-new session after the flip is denied the same way;
- the Studio dispatch path denies after config.yaml flips file-side.

The flip stands in for runtime receipt on the managed host; the
cloud delivery path for tool policy does not exist yet and is not
claimed here. No network, no real accounts, no services started.

Run explicitly by path only; not part of default collection.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import inspect
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from agenticx.cli import agent_tools
from agenticx.cli.config_manager import ConfigManager
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.host.threads import MemberPermissionEngine, ThreadRunner
from agenticx.managed.permissions import PermissionEngine
from agenticx.managed.spec import compile_spec
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.managed.worker.runner import WorkItemRunner
from agenticx.runtime.enterprise_agent_policy import (
    EnterpriseAgentPolicy,
    load_enterprise_agent_policy,
)
from tests.managed.conftest import make_config

_TOOL = "bash_exec"
_DENIED_TEXT = 'denied by enterprise policy "bash_exec"'


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def _spec():
    return compile_spec(
        "agent-1",
        1,
        {
            "schema": "agx.agent/v1",
            "model": "fake/scripted",
            "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        },
    )


def test_engine_getter_reflects_flip_without_rebuild() -> None:
    holder = SimpleNamespace(enterprise_policy=EnterpriseAgentPolicy())
    engine = PermissionEngine(
        _spec(),
        holder.enterprise_policy,
        enterprise_policy_getter=lambda: holder.enterprise_policy,
    )
    frozen = PermissionEngine(_spec(), holder.enterprise_policy)
    # Member-thread equivalent: the subclass inherits the getter via
    # super().evaluate, and ThreadRunner passes the same config getter.
    member_engine = MemberPermissionEngine(
        _spec(),
        holder.enterprise_policy,
        enterprise_policy_getter=lambda: holder.enterprise_policy,
    )
    assert "enterprise_policy_getter=lambda: actor.service.config.enterprise_policy" in (
        inspect.getsource(ThreadRunner._ensure_bundle)
    )
    # Worker assignment freshness: the runner passes its policy_loader
    # callable itself, so every call in the assignment re-reads it.
    def loader() -> EnterpriseAgentPolicy:
        return holder.enterprise_policy

    worker_engine = PermissionEngine(
        _spec(), loader(), enterprise_policy_getter=loader
    )
    assert "enterprise_policy_getter=self._policy_loader" in inspect.getsource(
        WorkItemRunner._run_acked
    )
    before = engine.evaluate(_TOOL, {"command": "echo hi"})
    assert (before.decision, before.source) == ("allow", "manifest")
    assert member_engine.evaluate(_TOOL, {"command": "echo hi"}).decision == "allow"
    assert worker_engine.evaluate(_TOOL, {"command": "echo hi"}).decision == "allow"

    holder.enterprise_policy = EnterpriseAgentPolicy(denied=(_TOOL,))
    after = engine.evaluate(_TOOL, {"command": "echo hi"})
    assert (after.decision, after.source, after.subject) == (
        "deny",
        "enterprise",
        _TOOL,
    )
    assert after.reason == f'denied by enterprise policy "{_TOOL}"'
    member_after = member_engine.evaluate(_TOOL, {"command": "echo hi"})
    assert (member_after.decision, member_after.source) == ("deny", "enterprise")
    worker_after = worker_engine.evaluate(_TOOL, {"command": "echo hi"})
    assert (worker_after.decision, worker_after.source) == ("deny", "enterprise")
    # No-getter construction keeps the frozen-object contract.
    assert frozen.evaluate(_TOOL, {"command": "echo hi"}).decision == "allow"


async def _events(client: httpx.AsyncClient, session_id: str) -> list[dict[str, Any]]:
    response = await client.get(
        f"/ma/v1/sessions/{session_id}/events", params={"limit": 500}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _wait_idle(client: httpx.AsyncClient, session_id: str) -> None:
    deadline = time.monotonic() + 15
    last: dict[str, Any] = {}
    while time.monotonic() < deadline:
        response = await client.get(f"/ma/v1/sessions/{session_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        reason = last.get("stop_reason") or {}
        if last.get("status") == "idle" and reason.get("type") == "end_turn":
            return
        await asyncio.sleep(0.05)
    rows = await _events(client, session_id)
    raise AssertionError(
        {
            "status": last.get("status"),
            "events": [row["type"] for row in rows],
        }
    )


async def _post(client: httpx.AsyncClient, session_id: str, text: str) -> None:
    response = await client.post(
        f"/ma/v1/sessions/{session_id}/events",
        json={
            "events": [
                {
                    "type": "user.message",
                    "content": [{"type": "text", "text": text}],
                }
            ]
        },
    )
    assert response.status_code == 200, response.text


def _tool_result_texts(rows: list[dict[str, Any]]) -> list[str]:
    texts: list[str] = []
    for row in rows:
        if row["type"] != "agent.tool_result":
            continue
        for block in row.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                texts.append(block["text"])
    return texts


def _bash_uses(rows: list[dict[str, Any]]) -> int:
    return sum(
        1
        for row in rows
        if row["type"] == "agent.tool_use" and row.get("name") == _TOOL
    )


def _steps() -> list[ScriptStep]:
    return [
        ScriptStep(
            "",
            [tool_call(_TOOL, {"command": "echo ED046-T1"}, "c1")],
        ),
        ScriptStep("turn-done-1"),
        ScriptStep(
            "",
            [tool_call(_TOOL, {"command": "echo ED046-T2"}, "c2")],
        ),
        ScriptStep("turn-done-2"),
    ]


async def _drive(
    tmp_path: Path,
    *,
    flip_before_session: bool,
) -> dict[str, Any]:
    config = make_config(
        tmp_path,
        manifest=_manifest(),
        policy=EnterpriseAgentPolicy(),
    )
    factory = PerSessionScriptFactory(_steps())
    app = create_ma_app(config, llm_factory=factory)
    await app.state.ma.startup()
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            if flip_before_session:
                app.state.ma.service.config.enterprise_policy = (
                    EnterpriseAgentPolicy(denied=(_TOOL,))
                )
                created = await client.post(
                    "/ma/v1/sessions", json={"agent_id": "demo"}
                )
                assert created.status_code == 201, created.text
                session_id = created.json()["id"]
                await _post(client, session_id, "only-turn")
                await _wait_idle(client, session_id)
                rows = await _events(client, session_id)
                return {
                    "uses": _bash_uses(rows),
                    "results": _tool_result_texts(rows),
                    "errors": [r["type"] for r in rows if r["type"] == "session.error"],
                }

            created = await client.post(
                "/ma/v1/sessions", json={"agent_id": "demo"}
            )
            assert created.status_code == 201, created.text
            session_id = created.json()["id"]
            await _post(client, session_id, "turn1")
            await _wait_idle(client, session_id)
            rows1 = await _events(client, session_id)
            first_results = _tool_result_texts(rows1)

            app.state.ma.service.config.enterprise_policy = (
                EnterpriseAgentPolicy(denied=(_TOOL,))
            )
            await _post(client, session_id, "turn2")
            await _wait_idle(client, session_id)
            rows2 = await _events(client, session_id)
            return {
                "uses": _bash_uses(rows2),
                "first_results": first_results,
                "results": _tool_result_texts(rows2),
                "errors": [r["type"] for r in rows2 if r["type"] == "session.error"],
                "session_id": session_id,
            }
    finally:
        await app.state.ma.shutdown()


async def test_existing_session_next_turn_denies_after_flip(tmp_path: Path) -> None:
    got = await _drive(tmp_path, flip_before_session=False)
    assert "ED046-T1" in "\n".join(got["first_results"])
    joined = "\n".join(got["results"])
    assert got["uses"] == 2
    assert _DENIED_TEXT in joined
    assert "ED046-T2" not in joined
    assert got["errors"] == []


async def test_new_session_after_flip_denies(tmp_path: Path) -> None:
    got = await _drive(tmp_path, flip_before_session=True)
    joined = "\n".join(got["results"])
    assert got["uses"] == 1
    assert _DENIED_TEXT in joined
    assert "ED046-T1" not in joined
    assert got["errors"] == []


async def test_studio_dispatch_denies_after_config_flip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    global_cfg = tmp_path / "global-config.yaml"
    monkeypatch.setattr(ConfigManager, "GLOBAL_CONFIG_PATH", global_cfg)
    ConfigManager._invalidate_yaml_cache(None)
    global_cfg.write_text(
        "enterprise:\n"
        "  enabled: true\n"
        "  token: probe-token\n"
        "  agent_action_policy:\n"
        "    denied_tools: []\n",
        encoding="utf-8",
    )
    assert load_enterprise_agent_policy().denied == ()

    global_cfg.write_text(
        "enterprise:\n"
        "  enabled: true\n"
        "  token: probe-token\n"
        "  agent_action_policy:\n"
        "    denied_tools: ['bash_exec']\n",
        encoding="utf-8",
    )
    assert load_enterprise_agent_policy().denied == (_TOOL,)
    result = await agent_tools._dispatch_tool_async_unredacted(
        _TOOL, {"command": "echo should-not-run"}, SimpleNamespace()
    )
    assert result == "ERROR: 企业策略禁止执行「bash_exec」。如需使用请联系管理员。"
