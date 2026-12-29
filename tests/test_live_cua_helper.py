#!/usr/bin/env python3
"""End-to-end tests for the local CUA helper daemon, trust gate, and drivers.

Author: Damon Li
"""

from __future__ import annotations

import secrets
import stat
import sys
import threading
from pathlib import Path as _Path

# Prefer this worktree's package over an editable install of another checkout.
_ROOT = _Path(__file__).resolve().parents[1]
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from pathlib import Path

import pytest

from agenticx.tools.live_cua.drivers import (
    DryRunMemoryDriver,
    LinuxAtSpiDriver,
    MacOSAxDriver,
    WindowsUiaDriver,
    select_platform_driver,
)
from agenticx.tools.live_cua.helper_client import CuaHelperClient
from agenticx.tools.live_cua.helper_protocol import (
    endpoint_path,
    read_token_file,
    token_path,
)
from agenticx.tools.live_cua.helper_server import CuaHelperServer


def _start_server(tmp_path: Path) -> tuple[CuaHelperServer, DryRunMemoryDriver, str]:
    """Start a TCP helper server in tmp_path with a dry-run driver."""
    token = secrets.token_hex(16)
    driver = DryRunMemoryDriver()
    server = CuaHelperServer(
        helper_dir=tmp_path,
        transport="tcp",
        host="127.0.0.1",
        port=0,
        token=token,
        driver=driver,
    )
    server.start()
    return server, driver, token


def _live_helper_threads() -> list[str]:
    """Return names of still-alive helper threads."""
    return [
        thread.name
        for thread in threading.enumerate()
        if thread.name.startswith("cua-helper") and thread.is_alive()
    ]


def test_helper_server_enforces_token_handshake(tmp_path: Path) -> None:
    """Wrong token is rejected; correct token completes ping and capabilities."""
    server, driver, token = _start_server(tmp_path)
    try:
        # Discovery files exist with owner-only permissions while running.
        assert endpoint_path(tmp_path).exists()
        assert token_path(tmp_path).exists()
        assert stat.S_IMODE(token_path(tmp_path).stat().st_mode) == 0o600
        assert stat.S_IMODE(endpoint_path(tmp_path).stat().st_mode) == 0o600
        assert read_token_file(tmp_path) == token
        assert server.endpoint["transport"] == "tcp"
        assert server.endpoint["host"] == "127.0.0.1"
        assert int(server.endpoint["port"]) > 0

        wrong_token = secrets.token_hex(16)
        bad_client = CuaHelperClient(endpoint=server.endpoint, token=wrong_token)
        rejected = bad_client.ping()
        assert rejected["ok"] is False
        assert rejected["error"] == "auth_failed"

        client = CuaHelperClient(helper_dir=tmp_path)
        ping = client.ping()
        assert ping["ok"] is True
        assert ping["result"]["status"] == "ok"

        caps = client.capabilities()
        assert caps["ok"] is True
        assert caps["result"]["available"] is True
        assert caps["result"]["driver_name"] == "DryRunMemoryDriver"
        assert caps["result"]["driver"]["available"] is True
        assert driver.execution_count == 0
    finally:
        server.stop()
    # No dangling threads or discovery socket artifacts remain after stop.
    assert _live_helper_threads() == []
    assert not endpoint_path(tmp_path).exists()
    assert not list(tmp_path.glob("*.sock"))


def test_helper_enforces_per_app_trust_policy(tmp_path: Path) -> None:
    """Credential apps are denied, untrusted apps need consent, trusted apps run."""
    server, driver, _token = _start_server(tmp_path)
    try:
        client = CuaHelperClient(helper_dir=tmp_path)

        denied = client.execute_action(
            {"action": "click", "active_app": "1Password", "target_text": "Open vault"}
        )
        assert denied["ok"] is False
        assert denied["error"] == "app_denied"
        assert driver.execution_count == 0

        consent = client.execute_action(
            {"action": "click", "active_app": "Notes", "target_text": "New note"}
        )
        assert consent["ok"] is False
        assert consent["error"] == "app_consent_required"
        assert driver.execution_count == 0

        trusted = client.trust_app("Notes")
        assert trusted["ok"] is True
        listed = client.list_trusted_apps()
        assert listed["ok"] is True
        assert "Notes" in listed["result"]["trusted_apps"]

        executed = client.execute_action(
            {"action": "click", "active_app": "Notes", "target_text": "Save note"}
        )
        assert executed["ok"] is True
        assert executed["result"]["executed"] is True
        assert executed["result"]["verify"]["status"] == "confirmed"
        assert executed["result"]["verify_status"] == "confirmed"
        assert driver.execution_count == 1
    finally:
        server.stop()
    assert _live_helper_threads() == []


def test_helper_blocks_stale_generation_risk_and_preempt(tmp_path: Path) -> None:
    """Stale generation, unconfirmed irreversible, and preempt never reach driver."""
    server, driver, _token = _start_server(tmp_path)
    try:
        client = CuaHelperClient(helper_dir=tmp_path)
        assert client.trust_app("Notes")["ok"] is True

        stale = client.execute_action(
            {
                "action": "click",
                "active_app": "Notes",
                "target_text": "Save note",
                "expected_generation": 999,
            }
        )
        assert stale["ok"] is False
        assert stale["error"] == "stale_generation"
        assert driver.execution_count == 0

        risky = client.execute_action(
            {
                "action": "click",
                "active_app": "Notes",
                "target_text": "delete item",
            }
        )
        assert risky["ok"] is False
        assert risky["error"] == "risk_confirm_required"
        assert driver.execution_count == 0

        preempted = client.preempt("double_esc")
        assert preempted["ok"] is True
        blocked = client.execute_action(
            {
                "action": "click",
                "active_app": "Notes",
                "target_text": "Save note",
            }
        )
        assert blocked["ok"] is False
        assert blocked["error"] == "human_preempted"
        assert driver.execution_count == 0

        cleared = client.clear_preempt()
        assert cleared["ok"] is True
        executed = client.execute_action(
            {
                "action": "click",
                "active_app": "Notes",
                "target_text": "Save note",
                "expected_generation": server.generation_fence.current(),
            }
        )
        assert executed["ok"] is True
        assert executed["result"]["verify"]["status"] == "confirmed"
        assert driver.execution_count == 1
    finally:
        server.stop()
    assert _live_helper_threads() == []


def test_helper_client_degrades_gracefully_when_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Missing helper, unreachable endpoint, and disabled env degrade structured."""
    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    missing_client = CuaHelperClient(helper_dir=empty_dir)
    missing = missing_client.ping()
    assert missing["ok"] is False
    assert missing["error"] == "helper_unavailable"
    assert missing["degraded"] is True

    unreachable = CuaHelperClient(
        endpoint={"transport": "tcp", "host": "127.0.0.1", "port": 1, "pid": 0},
        token=secrets.token_hex(16),
    )
    refused = unreachable.ping()
    assert refused["ok"] is False
    assert refused["error"] == "helper_unavailable"
    assert refused["degraded"] is True

    server, _driver, _token = _start_server(tmp_path / "live")
    try:
        monkeypatch.setenv("AGX_CUA_HELPER_ENABLED", "0")
        disabled_client = CuaHelperClient(helper_dir=tmp_path / "live")
        disabled = disabled_client.ping()
        assert disabled["ok"] is False
        assert disabled["error"] == "helper_unavailable"
        assert disabled["degraded"] is True
    finally:
        server.stop()
        monkeypatch.delenv("AGX_CUA_HELPER_ENABLED", raising=False)
    assert _live_helper_threads() == []


def test_platform_driver_probes_and_selector() -> None:
    """Every platform driver probe is complete and the selector returns a driver."""
    drivers = [
        DryRunMemoryDriver(),
        MacOSAxDriver(),
        WindowsUiaDriver(),
        LinuxAtSpiDriver(),
    ]
    expected_names = {
        "DryRunMemoryDriver",
        "MacOSAxDriver",
        "WindowsUiaDriver",
        "LinuxAtSpiDriver",
    }
    seen: set[str] = set()
    for drv in drivers:
        caps = drv.capabilities()
        seen.add(caps.driver_name)
        assert caps.driver_name in expected_names
        assert isinstance(caps.platform, str) and caps.platform
        assert isinstance(caps.available, bool)
        assert isinstance(caps.missing_permissions, tuple)
        payload = caps.to_dict()
        assert payload["driver_name"] == caps.driver_name
        assert payload["available"] is caps.available
        assert isinstance(payload["missing_permissions"], list)
        for field_name in (
            "supports_click",
            "supports_type",
            "supports_press",
            "supports_scroll",
            "supports_drag",
            "supports_capture",
        ):
            assert isinstance(getattr(caps, field_name), bool)
    assert seen == expected_names

    dry = select_platform_driver("dry_run")
    assert isinstance(dry, DryRunMemoryDriver)
    assert dry.capabilities().available is True

    selected = select_platform_driver()
    assert selected is not None
    selected_caps = selected.capabilities()
    assert selected_caps.driver_name in expected_names
    assert isinstance(selected_caps.available, bool)

    # Dry-run driver records actions and captures changing frames in memory.
    frame_before = dry.capture_frame()
    result = dry.execute_action({"action": "click", "x": 1, "y": 2})
    assert result["executed"] is True
    assert dry.execution_count == 1
    assert dry.call_count == 1
    frame_after = dry.capture_frame()
    assert frame_after.gray_thumb != frame_before.gray_thumb
    assert frame_after.frame_id != frame_before.frame_id
