#!/usr/bin/env python3
"""ED-037 domain-selective egress: filtering proxy, proxy sandbox mode, wiring.

Pins the ED-037 follow-up contract: SessionEgressPolicy.command_network()
returns "proxy" for enforced non-empty allow lists, the local EgressProxy
decides solely through policy.check (before any DNS/upstream dial), the
sandbox gains a loopback-only "proxy" mode on Linux/macOS, win32 and
danger-full-access refuse it, proxy startup failure fails closed to deny,
and managed turn plumbing passes "proxy" through exactly.

G-MAC-1 (target-host smoke, this machine): winning seatbelt spelling is
(allow network-outbound (remote tcp "localhost:<port>")) after the remote-ip
deny line; the literal 127.0.0.1 form is rejected by sandbox-exec.
G-LIN-1: NOT RUN here (bwrap absent on this host); A1 argv shape assumed
pending target-host verification -- see test_linux_proxy_plan below.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import shutil
import socket
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from agenticx.cli.agent_tools import (
    _managed_command_environ,
    _managed_command_network,
    _managed_proxy_port,
)
from agenticx.managed.credential_extension import CredentialBrokerExtension
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.extensions import TurnContribution
from agenticx.managed.host.actor import LocalTurnExecutor
from agenticx.managed.host import threads as threads_module
from agenticx.runtime.command_sandbox import (
    CommandSandboxUnavailable,
    _bubblewrap_argv,
    _macos_profile,
    build_command_sandbox_plan,
)
from agenticx.runtime.egress_proxy import EgressProxy

_DOMAIN = "allowed.example"
_DENIED = "denied.example"
_DENY_LINE = "(deny network-outbound (remote ip))"


def _policy(domains: tuple[str, ...], *, enforce: bool = True) -> SessionEgressPolicy:
    return SessionEgressPolicy(
        allow_domains=domains,
        bundle=CredentialBundle(),
        placeholders={},
        enforce=enforce,
    )


class _EchoUpstream:
    """Loopback fake upstream: echoes bytes back (CONNECT tunnel peer)."""

    def __init__(self) -> None:
        self._srv = socket.socket()
        self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind(("127.0.0.1", 0))
        self._srv.listen(5)
        self._srv.settimeout(10)
        self.port = self._srv.getsockname()[1]
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self) -> None:
        try:
            conn, _ = self._srv.accept()
        except OSError:
            return
        with conn:
            try:
                while True:
                    data = conn.recv(4096)
                    if not data:
                        break
                    conn.sendall(data)
            except OSError:
                pass

    def close(self) -> None:
        self._srv.close()


class _HttpUpstream:
    """Loopback fake upstream: captures one request, replies fixed bytes."""

    def __init__(self, response: bytes) -> None:
        self._response = response
        self.request_line = ""
        self.headers: dict[str, str] = {}
        self._srv = socket.socket()
        self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind(("127.0.0.1", 0))
        self._srv.listen(5)
        self._srv.settimeout(10)
        self.port = self._srv.getsockname()[1]
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self) -> None:
        try:
            conn, _ = self._srv.accept()
        except OSError:
            return
        with conn:
            conn.settimeout(5)
            buf = b""
            try:
                while b"\r\n\r\n" not in buf:
                    chunk = conn.recv(4096)
                    if not chunk:
                        break
                    buf += chunk
            except OSError:
                pass
            head, _, _body = buf.partition(b"\r\n\r\n")
            lines = head.decode("iso-8859-1").split("\r\n")
            if lines:
                self.request_line = lines[0]
            for line in lines[1:]:
                if ":" in line:
                    key, _, value = line.partition(":")
                    self.headers[key.strip().lower()] = value.strip()
            try:
                conn.sendall(self._response)
            except OSError:
                pass

    def close(self) -> None:
        self._srv.close()


def _connect_proxy(port: int) -> socket.socket:
    sock = socket.socket()
    sock.settimeout(5)
    sock.connect(("127.0.0.1", port))
    return sock


def _read_all(sock: socket.socket) -> bytes:
    chunks = []
    try:
        while True:
            data = sock.recv(4096)
            if not data:
                break
            chunks.append(data)
    except (socket.timeout, OSError):
        pass
    return b"".join(chunks)


def _read_head(sock: socket.socket) -> tuple[bytes, bytes]:
    """Read until end of HTTP head; return (head, leftover body bytes)."""
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = sock.recv(4096)
        if not chunk:
            break
        buf += chunk
    head, sep, rest = buf.partition(b"\r\n\r\n")
    return head + sep, rest


def _status_line(head: bytes) -> str:
    return head.split(b"\r\n", 1)[0].decode("iso-8859-1")


def test_policy_command_network_proxy_or_inherit() -> None:
    assert _policy((_DOMAIN,), enforce=True).command_network() == "proxy"
    assert _policy((_DOMAIN, "other.example"), enforce=True).command_network() == "proxy"
    assert _policy((), enforce=True).command_network() == "inherit"
    assert _policy((_DOMAIN,), enforce=False).command_network() == "inherit"
    assert _policy((), enforce=False).command_network() == "inherit"
    seen = {
        _policy(domains, enforce=enforce).command_network()
        for domains in ((), (_DOMAIN,))
        for enforce in (True, False)
    }
    assert seen == {"proxy", "inherit"}


def test_proxy_connect_denied_domain_never_resolves(monkeypatch: pytest.MonkeyPatch) -> None:
    policy = _policy((_DOMAIN,))
    proxy = EgressProxy(policy)
    port = proxy.start()
    calls: list[tuple] = []
    real_getaddrinfo = socket.getaddrinfo

    def counting(host: object, port_: object, *args: object, **kwargs: object) -> object:
        calls.append((host, port_))
        return real_getaddrinfo(host, port_, *args, **kwargs)  # type: ignore[arg-type]

    try:
        monkeypatch.setattr(socket, "getaddrinfo", counting)
        with _connect_proxy(port) as sock:
            sock.sendall(b"CONNECT denied.example:443 HTTP/1.1\r\nHost: denied.example\r\n\r\n")
            head, first = _read_head(sock)
            rest = first + _read_all(sock)
        assert _status_line(head) == "HTTP/1.1 403 Forbidden"
        body = head.split(b"\r\n\r\n", 1)[1] + rest
        assert body == b"egress blocked: denied.example is not in the allow list"
        assert calls == []
        assert policy.blocked == [
            ("denied.example", "egress blocked: denied.example is not in the allow list")
        ]
    finally:
        proxy.stop()


def test_proxy_connect_listed_loopback_tunnels() -> None:
    upstream = _EchoUpstream()
    policy = _policy(("127.0.0.1",))
    proxy = EgressProxy(policy)
    port = proxy.start()
    try:
        with _connect_proxy(port) as sock:
            sock.sendall(
                f"CONNECT 127.0.0.1:{upstream.port} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode()
            )
            head, _ = _read_head(sock)
            assert _status_line(head) == "HTTP/1.1 200 Connection Established"
            sock.sendall(b"ping-through-tunnel")
            echoed = b""
            while len(echoed) < len(b"ping-through-tunnel"):
                chunk = sock.recv(4096)
                assert chunk, "tunnel closed before echo"
                echoed += chunk
            assert echoed == b"ping-through-tunnel"
            sock.sendall(b"second-round-trip")
            echoed2 = b""
            while len(echoed2) < len(b"second-round-trip"):
                chunk = sock.recv(4096)
                assert chunk, "tunnel closed before second echo"
                echoed2 += chunk
            assert echoed2 == b"second-round-trip"
        assert policy.blocked == []
    finally:
        proxy.stop()
        upstream.close()


def test_proxy_absolute_uri_listed_loopback_forwards() -> None:
    response = b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello"
    upstream = _HttpUpstream(response)
    policy = _policy(("127.0.0.1",))
    proxy = EgressProxy(policy)
    port = proxy.start()
    try:
        with _connect_proxy(port) as sock:
            sock.sendall(
                (
                    f"GET http://127.0.0.1:{upstream.port}/x?q=1 HTTP/1.1\r\n"
                    f"Host: 127.0.0.1:{upstream.port}\r\n"
                    "Connection: keep-alive\r\n\r\n"
                ).encode()
            )
            raw = _read_all(sock)
        assert raw == response
        assert upstream.request_line == "GET /x?q=1 HTTP/1.1"
        assert upstream.headers.get("connection") == "close"
        assert policy.blocked == []
    finally:
        proxy.stop()
        upstream.close()


def test_proxy_absolute_uri_denied_host_403(monkeypatch: pytest.MonkeyPatch) -> None:
    policy = _policy((_DOMAIN,))
    proxy = EgressProxy(policy)
    port = proxy.start()
    calls: list[tuple] = []
    real_getaddrinfo = socket.getaddrinfo

    def counting(host: object, port_: object, *args: object, **kwargs: object) -> object:
        calls.append((host, port_))
        return real_getaddrinfo(host, port_, *args, **kwargs)  # type: ignore[arg-type]

    try:
        monkeypatch.setattr(socket, "getaddrinfo", counting)
        with _connect_proxy(port) as sock:
            sock.sendall(b"GET http://denied.example/secret HTTP/1.1\r\nHost: denied.example\r\n\r\n")
            head, first = _read_head(sock)
            rest = first + _read_all(sock)
        assert _status_line(head) == "HTTP/1.1 403 Forbidden"
        body = head.split(b"\r\n\r\n", 1)[1] + rest
        assert body == b"egress blocked: denied.example is not in the allow list"
        assert calls == []
        assert policy.blocked == [
            ("denied.example", "egress blocked: denied.example is not in the allow list")
        ]
    finally:
        proxy.stop()


def test_proxy_missing_host_and_origin_form_rejected() -> None:
    policy = _policy(("127.0.0.1",))
    proxy = EgressProxy(policy)
    port = proxy.start()
    try:
        with _connect_proxy(port) as sock:
            sock.sendall(b"CONNECT :443 HTTP/1.1\r\nHost: x\r\n\r\n")
            head, first = _read_head(sock)
            rest = first + _read_all(sock)
        assert _status_line(head) == "HTTP/1.1 403 Forbidden"
        body = head.split(b"\r\n\r\n", 1)[1] + rest
        assert body == b"egress blocked: missing host"
        with _connect_proxy(port) as sock:
            sock.sendall(b"GET /x HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            head, _ = _read_head(sock)
            _read_all(sock)
        assert _status_line(head) == "HTTP/1.1 400 Bad Request"
        with _connect_proxy(port) as sock:
            sock.sendall(
                b"POST http://127.0.0.1:9/x HTTP/1.1\r\n"
                b"Host: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n"
                b"5\r\nhello\r\n0\r\n\r\n"
            )
            head, _ = _read_head(sock)
            _read_all(sock)
        assert _status_line(head) == "HTTP/1.1 501 Not Implemented"
    finally:
        proxy.stop()


def test_proxy_env_overlay_shape() -> None:
    proxy = EgressProxy(_policy((_DOMAIN,)))
    port = proxy.start()
    try:
        overlay = proxy.env_overlay()
        url = f"http://127.0.0.1:{port}"
        assert overlay == {
            "HTTP_PROXY": url,
            "HTTPS_PROXY": url,
            "http_proxy": url,
            "https_proxy": url,
            "NO_PROXY": "127.0.0.1,localhost",
            "no_proxy": "127.0.0.1,localhost",
        }
        assert proxy.port == port
    finally:
        proxy.stop()


def test_linux_proxy_plan_loopback_only_and_domain_absent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # G-LIN-1 NOT RUN on this host (bwrap absent): A1 shape assumed pending
    # target-host verification. A2 (loopback_up wrapper) pinned below via
    # direct _bubblewrap_argv calls so the flip is a one-argument change.
    workspace = tmp_path / "ws"
    workspace.mkdir()
    real_which = shutil.which

    def which(cmd: str, *args: object, **kwargs: object) -> str | None:
        if cmd == "bwrap":
            return "/usr/bin/bwrap"
        return real_which(cmd, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(shutil, "which", which)
    with pytest.raises(
        CommandSandboxUnavailable, match="proxy network mode requires a loopback proxy port"
    ):
        build_command_sandbox_plan(
            ["/bin/true"],
            writable_roots=[workspace],
            platform_name="linux",
            network="proxy",
        )
    plan = build_command_sandbox_plan(
        ["/bin/true"],
        writable_roots=[workspace],
        platform_name="linux",
        network="proxy",
        proxy_port=54321,
        environ={"HTTP_PROXY": "http://127.0.0.1:54321", "HTTPS_PROXY": "http://127.0.0.1:54321"},
    )
    assert "--unshare-net" in plan.argv
    assert plan.backend == "linux-bubblewrap"
    assert _DOMAIN not in "\n".join(plan.argv)
    assert all(_DOMAIN not in str(value) for value in plan.env.values())
    assert plan.env["HTTP_PROXY"] == "http://127.0.0.1:54321"
    assert plan.env["HTTPS_PROXY"] == "http://127.0.0.1:54321"
    # A1: no loopback shaping wrapper in the plan argv today.
    assert "/bin/sh" not in plan.argv
    assert not any("ip link set lo up" in part for part in plan.argv)
    plain = _bubblewrap_argv("/usr/bin/bwrap", ("/bin/true",), [workspace], cwd=None, unshare_net=True)
    assert "--unshare-net" in plain
    assert "/bin/sh" not in plain
    shaped = _bubblewrap_argv(
        "/usr/bin/bwrap", ("/bin/true",), [workspace], cwd=None, unshare_net=True, loopback_up=True
    )
    dashdash = shaped.index("--")
    assert shaped[dashdash + 1 : dashdash + 4] == (
        "/bin/sh",
        "-c",
        'ip link set lo up 2>/dev/null; exec "$@"',
    )
    assert shaped[dashdash + 4] == "_"
    assert shaped[dashdash + 5 :] == ("/bin/true",)


def test_macos_proxy_profile_shape(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    profile = _macos_profile([workspace], deny_network=True, proxy_loopback_port=4321)
    lines = profile.splitlines()
    assert lines.count(_DENY_LINE) == 1
    allow_line = '(allow network-outbound (remote tcp "localhost:4321"))'
    assert allow_line in lines
    assert lines.index(allow_line) > lines.index(_DENY_LINE)
    assert _DOMAIN not in profile
    open_profile = _macos_profile([workspace], deny_network=False)
    assert "network-outbound" not in open_profile


def test_win32_and_danger_proxy_refused(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    for host in ("win32", "freebsd"):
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
    with pytest.raises(
        CommandSandboxUnavailable, match="network isolation requires a confined permission tier"
    ):
        build_command_sandbox_plan(
            ["/bin/true"],
            permissions="danger-full-access",
            network="proxy",
            proxy_port=1234,
        )


def test_managed_network_passthrough_proxy() -> None:
    assert _managed_command_network(SimpleNamespace(managed_command_network="proxy")) == "proxy"
    assert _managed_command_network(SimpleNamespace(managed_command_network="deny")) == "deny"
    assert _managed_command_network(SimpleNamespace(managed_command_network="inherit")) == "inherit"
    assert _managed_command_network(SimpleNamespace(managed_command_network="allow-domains")) == "inherit"
    assert _managed_command_network(SimpleNamespace(managed_command_network=_DOMAIN)) == "inherit"
    assert _managed_command_network(SimpleNamespace()) == "inherit"
    assert _managed_command_network(None) == "inherit"
    session = SimpleNamespace(managed_command_env={"HTTPS_PROXY": "http://127.0.0.1:4567"})
    assert _managed_proxy_port(session) == 4567
    assert _managed_proxy_port(SimpleNamespace(managed_command_env={})) is None
    assert _managed_proxy_port(SimpleNamespace()) is None
    assert _managed_proxy_port(None) is None
    overlay = {
        "HTTP_PROXY": "http://127.0.0.1:4567",
        "HTTPS_PROXY": "http://127.0.0.1:4567",
        "http_proxy": "http://127.0.0.1:4567",
        "https_proxy": "http://127.0.0.1:4567",
        "NO_PROXY": "127.0.0.1,localhost",
        "no_proxy": "127.0.0.1,localhost",
    }
    environ = _managed_command_environ(SimpleNamespace(managed_command_env=dict(overlay)))
    assert environ is not None
    for key, value in overlay.items():
        assert environ[key] == value


def test_extension_proxy_failure_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    ext = CredentialBrokerExtension(SimpleNamespace(), None, egress_enforce=True)
    policy = _policy((_DOMAIN,))

    def boom(self: EgressProxy) -> int:
        raise OSError("bind failed (stub)")

    monkeypatch.setattr(EgressProxy, "start", boom)
    mode, overlay = ext._start_command_proxy(policy)
    assert (mode, overlay) == ("deny", {})
    assert ext._egress_proxy is None
    monkeypatch.undo()
    mode, overlay = ext._start_command_proxy(policy)
    try:
        assert mode == "proxy"
        assert set(overlay) == {
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "http_proxy",
            "https_proxy",
            "NO_PROXY",
            "no_proxy",
        }
        assert ext._egress_proxy is not None
    finally:
        asyncio.run(ext.close())
    assert ext._egress_proxy is None


def test_active_command_overlay_reflects_running_proxy() -> None:
    ext = CredentialBrokerExtension(SimpleNamespace(), None, egress_enforce=True)
    policy = _policy((_DOMAIN,))
    mode, overlay = ext._start_command_proxy(policy)
    assert mode == "proxy"
    assert ext._egress_proxy is not None
    running_port = ext._egress_proxy.port
    try:
        active_mode, active_overlay = ext.active_command_overlay()
        assert active_mode == "proxy"
        assert active_overlay == overlay
        assert active_overlay["HTTPS_PROXY"] == f"http://127.0.0.1:{running_port}"
    finally:
        asyncio.run(ext.close())
    assert ext.active_command_overlay() == ("deny", {})


class _FakeExtension:
    def __init__(self, contribution: TurnContribution) -> None:
        self._contribution = contribution
        self.name = "fake"

    async def before_turn(self, bundle: object) -> TurnContribution:
        del bundle
        return self._contribution


class _FakeDynamic:
    def __init__(self) -> None:
        self.seen: list[object] = []

    def set(self, items: object) -> None:
        self.seen.append(items)


def _make_executor(contributions: list[TurnContribution]) -> tuple[LocalTurnExecutor, SimpleNamespace]:
    executor = LocalTurnExecutor.__new__(LocalTurnExecutor)
    executor.actor = SimpleNamespace(  # type: ignore[attr-defined]
        extensions=[_FakeExtension(item) for item in contributions],
        redactor=None,
    )
    executor._base_tools = []  # type: ignore[attr-defined]
    executor._base_system_prompt = ""  # type: ignore[attr-defined]
    executor._dynamic_resolver = _FakeDynamic()  # type: ignore[attr-defined]
    executor._dynamic_hook = _FakeDynamic()  # type: ignore[attr-defined]
    bundle = SimpleNamespace(tools=[], system_prompt="", session=SimpleNamespace())
    return executor, bundle


def test_merge_proxy_sticky_and_deny_wins() -> None:
    proxy_env = {"HTTPS_PROXY": "http://127.0.0.1:4567", "http_proxy": "http://127.0.0.1:4567"}
    both_proxy = [
        TurnContribution(command_network="proxy", command_env=dict(proxy_env)),
        TurnContribution(command_network="proxy", command_env={}),
    ]
    executor, bundle = _make_executor(both_proxy)
    merged = asyncio.run(executor._before_turn(bundle))
    assert merged.command_network == "proxy"
    assert bundle.session.managed_command_network == "proxy"
    assert bundle.session.managed_command_env["HTTPS_PROXY"] == "http://127.0.0.1:4567"

    deny_and_proxy = [
        TurnContribution(command_network="deny", command_env={}),
        TurnContribution(command_network="proxy", command_env=dict(proxy_env)),
    ]
    executor, bundle = _make_executor(deny_and_proxy)
    merged = asyncio.run(executor._before_turn(bundle))
    assert merged.command_network == "deny"
    assert bundle.session.managed_command_network == "deny"

    executor, bundle = _make_executor(
        [
            TurnContribution(command_network="proxy", command_env=dict(proxy_env)),
            TurnContribution(command_network="deny", command_env={}),
        ]
    )
    merged = asyncio.run(executor._before_turn(bundle))
    assert merged.command_network == "deny"
    assert bundle.session.managed_command_network == "deny"


def test_member_overlay_helper_rules() -> None:
    class _RunningExtension:
        def active_command_overlay(self) -> tuple[str, dict[str, str]]:
            return ("proxy", {"HTTPS_PROXY": "http://127.0.0.1:4567"})

    empty_policy = _policy((), enforce=True)
    assert threads_module._member_command_overlay(empty_policy, None) == ("inherit", {})
    assert threads_module._member_command_overlay(empty_policy, _RunningExtension()) == ("inherit", {})  # type: ignore[arg-type]
    listed_policy = _policy((_DOMAIN,), enforce=True)
    assert threads_module._member_command_overlay(listed_policy, _RunningExtension()) == (  # type: ignore[arg-type]
        "proxy",
        {"HTTPS_PROXY": "http://127.0.0.1:4567"},
    )
    assert threads_module._member_command_overlay(listed_policy, None) == ("deny", {})
