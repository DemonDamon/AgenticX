#!/usr/bin/env python3
"""Loopback filtering proxy for managed command egress (ED-037 follow-up).

Each managed turn binds one proxy on 127.0.0.1 (ephemeral port). Sandboxed
commands receive only HTTP_PROXY/HTTPS_PROXY pointers at it; the sandbox
profile lets the child reach nothing else. Every outbound decision goes
through the session policy check exactly once, before any name resolution
or upstream dial, so a denied host is never resolved. Denial bodies are
the policy reason verbatim; this module never composes reason text itself
and never echoes request bytes or credentials in responses or logs.

Standard library only. CONNECT tunnels are opaque byte pipes after the
decision; absolute-URI HTTP requests are rewritten to origin form.

Author: Damon Li
"""

from __future__ import annotations

import logging
import select
import socket
import socketserver
import threading
from urllib.parse import urlsplit

logger = logging.getLogger(__name__)

_MAX_LINE = 8192
_MAX_HEADERS = 100
_MAX_HEAD = 65536
_IO_TIMEOUT = 30.0


class _BadRequest(Exception):
    """Malformed or oversized request head."""


def _authority_host(authority: str) -> str:
    text = authority.strip()
    if text.startswith("["):
        end = text.find("]")
        return text[1:end] if end > 0 else ""
    if ":" in text:
        return text.rsplit(":", 1)[0]
    return text


def _authority_port(authority: str, default: int) -> int:
    text = authority.strip()
    port_text = ""
    if text.startswith("["):
        end = text.find("]")
        rest = text[end + 1 :] if end > 0 else ""
        if rest.startswith(":"):
            port_text = rest[1:]
    elif ":" in text:
        port_text = text.rsplit(":", 1)[1]
    try:
        port = int(port_text)
    except ValueError:
        return default
    return port if 0 < port < 65536 else default


def _header_value(headers: list[bytes], name: str) -> str:
    wanted = name.lower()
    for raw in headers:
        text = raw.decode("iso-8859-1").strip()
        key, sep, value = text.partition(":")
        if sep and key.strip().lower() == wanted:
            return value.strip()
    return ""


def _dial(host: str, port: int) -> socket.socket:
    """Resolve then connect upstream. Callers decide BEFORE calling this."""
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    last_error: OSError | None = None
    for family, socktype, proto, _canon, address in infos:
        sock = socket.socket(family, socktype, proto)
        sock.settimeout(_IO_TIMEOUT)
        try:
            sock.connect(address)
            return sock
        except OSError as exc:
            last_error = exc
            sock.close()
    raise last_error or OSError("no upstream address available")


class _BufferedReader:
    """Buffered line reader keeping pipelined bytes for the tunnel/body."""

    def __init__(self, sock: socket.socket) -> None:
        self._sock = sock
        self._buf = b""

    def readline(self, limit: int) -> bytes:
        while b"\n" not in self._buf:
            if len(self._buf) > limit:
                raise _BadRequest("request line too large")
            chunk = self._sock.recv(4096)
            if not chunk:
                break
            self._buf += chunk
        line, sep, rest = self._buf.partition(b"\n")
        if sep:
            self._buf = rest
            return line + sep
        self._buf = b""
        return line

    def read_exact(self, count: int) -> bytes:
        while len(self._buf) < count:
            chunk = self._sock.recv(min(65536, count - len(self._buf) + 4096))
            if not chunk:
                break
            self._buf += chunk
        data, self._buf = self._buf[:count], self._buf[count:]
        return data

    def take_buffered(self) -> bytes:
        data, self._buf = self._buf, b""
        return data


def _respond(sock: socket.socket, status: str, body: str) -> None:
    payload = body.encode("utf-8", "replace")
    head = (
        f"HTTP/1.1 {status}\r\n"
        "Content-Type: text/plain\r\n"
        f"Content-Length: {len(payload)}\r\n"
        "Connection: close\r\n\r\n"
    ).encode("ascii")
    try:
        sock.sendall(head + payload)
    except OSError:
        pass


def _tunnel(client: socket.socket, upstream: socket.socket) -> None:
    peers = (client, upstream)
    try:
        while True:
            try:
                readable, _, _ = select.select(peers, [], [], _IO_TIMEOUT)
            except (OSError, ValueError):
                return
            if not readable:
                return
            for source in readable:
                try:
                    data = source.recv(65536)
                except OSError:
                    return
                if not data:
                    return
                target = upstream if source is client else client
                try:
                    target.sendall(data)
                except OSError:
                    return
    finally:
        try:
            upstream.close()
        except OSError:
            pass


def _relay_response(client: socket.socket, upstream: socket.socket) -> None:
    try:
        while True:
            data = upstream.recv(65536)
            if not data:
                return
            client.sendall(data)
    except OSError:
        return


class _ProxyServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, policy: object) -> None:
        self.policy = policy
        super().__init__(("127.0.0.1", 0), _ProxyHandler)


class _ProxyHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        self.request.settimeout(_IO_TIMEOUT)
        _serve(self.request, self.server.policy)  # type: ignore[attr-defined]


def _serve(client: socket.socket, policy: object) -> None:
    reader = _BufferedReader(client)
    try:
        request_line = reader.readline(_MAX_LINE)
        if not request_line.strip():
            return
        headers: list[bytes] = []
        total = len(request_line)
        while True:
            line = reader.readline(_MAX_LINE)
            if line in (b"", b"\r\n", b"\n"):
                break
            headers.append(line)
            total += len(line)
            if len(headers) > _MAX_HEADERS or total > _MAX_HEAD:
                raise _BadRequest("request head too large")
    except _BadRequest:
        _respond(client, "400 Bad Request", "Bad Request")
        return
    except OSError:
        return
    parts = request_line.decode("iso-8859-1").strip().split()
    if len(parts) < 2:
        _respond(client, "400 Bad Request", "Bad Request")
        return
    method = parts[0].upper()
    target = parts[1]
    if method == "CONNECT":
        _serve_connect(client, reader, policy, target)
        return
    scheme = urlsplit(target).scheme.lower()
    if scheme == "http":
        _serve_absolute(client, reader, policy, method, target, headers)
    else:
        _respond(client, "400 Bad Request", "Bad Request")


def _serve_connect(
    client: socket.socket, reader: _BufferedReader, policy: object, authority: str
) -> None:
    host = _authority_host(authority)
    reason = policy.check(f"https://{host}/")  # type: ignore[attr-defined]
    if reason is not None:
        _respond(client, "403 Forbidden", reason)
        return
    try:
        upstream = _dial(host, _authority_port(authority, 443))
    except OSError:
        _respond(client, "502 Bad Gateway", "Bad Gateway")
        return
    try:
        client.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
    except OSError:
        upstream.close()
        return
    leftover = reader.take_buffered()
    if leftover:
        try:
            upstream.sendall(leftover)
        except OSError:
            upstream.close()
            return
    _tunnel(client, upstream)


def _serve_absolute(
    client: socket.socket,
    reader: _BufferedReader,
    policy: object,
    method: str,
    target: str,
    headers: list[bytes],
) -> None:
    reason = policy.check(target)  # type: ignore[attr-defined]
    if reason is not None:
        _respond(client, "403 Forbidden", reason)
        return
    if "chunked" in _header_value(headers, "Transfer-Encoding").lower():
        _respond(client, "501 Not Implemented", "Not Implemented")
        return
    parsed = urlsplit(target)
    host = parsed.hostname or ""
    try:
        port = parsed.port or 80
    except ValueError:
        _respond(client, "400 Bad Request", "Bad Request")
        return
    try:
        upstream = _dial(host, port)
    except OSError:
        _respond(client, "502 Bad Gateway", "Bad Gateway")
        return
    with upstream:
        origin = parsed.path or "/"
        if parsed.query:
            origin += "?" + parsed.query
        out = [f"{method} {origin} HTTP/1.1\r\n".encode("iso-8859-1")]
        for raw in headers:
            text = raw.decode("iso-8859-1")
            name = text.split(":", 1)[0].strip().lower()
            if name == "connection":
                continue
            out.append(raw if raw.endswith(b"\n") else raw + b"\r\n")
        out.append(b"Connection: close\r\n\r\n")
        try:
            client_body_len = int(_header_value(headers, "Content-Length") or "0")
        except ValueError:
            client_body_len = 0
        try:
            upstream.sendall(b"".join(out))
            if client_body_len > 0:
                upstream.sendall(reader.read_exact(client_body_len))
        except OSError:
            return
        _relay_response(client, upstream)


class EgressProxy:
    """Per-turn loopback proxy deciding solely via the session policy."""

    def __init__(self, policy: object) -> None:
        self._policy = policy
        self._server: _ProxyServer | None = None
        self._thread: threading.Thread | None = None
        self._port: int | None = None
        self._lock = threading.Lock()

    @property
    def port(self) -> int | None:
        return self._port

    def start(self) -> int:
        """Bind 127.0.0.1 on an ephemeral port and serve in a thread."""
        with self._lock:
            if self._server is not None and self._port is not None:
                return self._port
            server = _ProxyServer(self._policy)
            thread = threading.Thread(
                target=server.serve_forever,
                kwargs={"poll_interval": 0.05},
                name="egress-proxy",
                daemon=True,
            )
            thread.start()
            self._server = server
            self._thread = thread
            self._port = int(server.server_address[1])
            return self._port

    def stop(self) -> None:
        """Stop serving. Idempotent; safe to call repeatedly."""
        with self._lock:
            server, self._server = self._server, None
            thread, self._thread = self._thread, None
            self._port = None
        if server is None:
            return
        server.shutdown()
        server.server_close()
        if thread is not None:
            thread.join(timeout=5)

    def env_overlay(self) -> dict[str, str]:
        """Six-key proxy environment pointing at this running proxy."""
        if self._port is None:
            raise RuntimeError("egress proxy is not started")
        url = f"http://127.0.0.1:{self._port}"
        return {
            "HTTP_PROXY": url,
            "HTTPS_PROXY": url,
            "http_proxy": url,
            "https_proxy": url,
            "NO_PROXY": "127.0.0.1,localhost",
            "no_proxy": "127.0.0.1,localhost",
        }


__all__ = ["EgressProxy"]
