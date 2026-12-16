#!/usr/bin/env python3
"""ED-037 shell command network: policy proxy/inherit; sandbox deny retained.

Author: Damon Li
"""

from __future__ import annotations

import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from agenticx.cli.agent_tools import _managed_command_network
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.runtime.command_sandbox import (
    CommandSandboxError,
    CommandSandboxUnavailable,
    _macos_profile,
    build_command_sandbox_plan,
)

_DOMAIN = "allowed.example"
_ROOT = Path(__file__).resolve().parents[1]
_DENY_LINE = "(deny network-outbound (remote ip))"


def _policy(domains: tuple[str, ...], *, enforce: bool) -> SessionEgressPolicy:
    return SessionEgressPolicy(
        allow_domains=domains,
        bundle=CredentialBundle(),
        placeholders={},
        enforce=enforce,
    )


def test_command_network_is_only_deny_or_inherit() -> None:
    cases = (
        ((), True, "inherit"),
        ((_DOMAIN,), True, "proxy"),
        ((_DOMAIN, "other.example"), True, "proxy"),
        ((_DOMAIN,), False, "inherit"),
        (("",), True, "proxy"),
        ((), False, "inherit"),
    )
    seen = set()
    for domains, enforce, expected in cases:
        got = _policy(domains, enforce=enforce).command_network()
        assert got == expected
        seen.add(got)
    assert seen == {"proxy", "inherit"}


def test_linux_plan_cuts_whole_net_and_omits_domain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    real_which = shutil.which

    def which(cmd: str, *args: object, **kwargs: object) -> str | None:
        if cmd == "bwrap":
            return "/usr/bin/bwrap"
        return real_which(cmd, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(shutil, "which", which)
    # Sandbox-layer "deny" mode is retained (proxy startup-failure fallback);
    # the policy layer now yields "proxy" for the same allow list.
    denied = build_command_sandbox_plan(
        ["/bin/true"],
        writable_roots=[workspace],
        platform_name="linux",
        network="deny",
    )
    inherited = build_command_sandbox_plan(
        ["/bin/true"],
        writable_roots=[workspace],
        platform_name="linux",
        network="inherit",
    )
    assert "--unshare-net" in denied.argv
    assert "--unshare-net" not in inherited.argv
    denied_text = "\n".join(denied.argv)
    assert _DOMAIN not in denied_text
    assert "remote ip" not in denied_text
    assert denied.backend == "linux-bubblewrap"
    assert inherited.backend == "linux-bubblewrap"


def test_macos_profile_denies_all_remote_ip_without_domain(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    denied = _macos_profile([workspace], deny_network=True)
    inherited = _macos_profile([workspace], deny_network=False)
    assert denied.count(_DENY_LINE) == 1
    assert _DENY_LINE not in inherited
    assert _DOMAIN not in denied
    assert "(allow network" not in denied
    assert "--unshare-net" not in denied


def test_domain_shaped_modes_and_unsupported_hosts_refuse(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    for mode in ("allow-domains", _DOMAIN):
        with pytest.raises(CommandSandboxError, match="invalid network mode"):
            build_command_sandbox_plan(["/bin/true"], network=mode)
    with pytest.raises(CommandSandboxUnavailable, match="confined permission tier"):
        build_command_sandbox_plan(
            ["/bin/true"],
            permissions="danger-full-access",
            network="deny",
        )
    for host in ("win32", "freebsd"):
        with pytest.raises(
            CommandSandboxUnavailable,
            match="network isolation is not supported on this platform",
        ):
            build_command_sandbox_plan(
                ["/bin/true"],
                writable_roots=[workspace],
                platform_name=host,
                network="deny",
            )
        with pytest.raises(
            CommandSandboxUnavailable,
            match="network isolation is not supported on this platform",
        ):
            build_command_sandbox_plan(
                ["/bin/true"],
                writable_roots=[workspace],
                platform_name=host,
                network="proxy",
                proxy_port=1234,
            )


def test_managed_command_network_keeps_only_exact_deny() -> None:
    assert _managed_command_network(SimpleNamespace(managed_command_network="deny")) == "deny"
    assert _managed_command_network(SimpleNamespace(managed_command_network="proxy")) == "proxy"
    assert _managed_command_network(SimpleNamespace(managed_command_network="inherit")) == "inherit"
    assert _managed_command_network(SimpleNamespace()) == "inherit"
    assert _managed_command_network(None) == "inherit"
    assert _managed_command_network(SimpleNamespace(managed_command_network="allow-domains")) == "inherit"
    assert _managed_command_network(SimpleNamespace(managed_command_network=_DOMAIN)) == "inherit"


def test_command_sandbox_source_has_no_domain_firewall() -> None:
    text = (_ROOT / "agenticx/runtime/command_sandbox.py").read_text(encoding="utf-8")
    for token in ("allow_domains", "host_matches", "egress_allow_domains"):
        assert token not in text
    assert _DENY_LINE in text
    assert "--unshare-net" in text
