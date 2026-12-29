#!/usr/bin/env python3
"""Gracefully degrading client for the local CUA helper daemon.

Author: Damon Li
"""

from __future__ import annotations

import os
import socket
import uuid
from pathlib import Path
from typing import Any, Optional

from agenticx.tools.live_cua.helper_protocol import (
    HELPER_ENABLED_ENV,
    HELPER_UNAVAILABLE,
    HelperRequest,
    HelperResponse,
    decode_ndjson,
    encode_ndjson,
    read_endpoint_file,
    read_token_file,
)


class CuaHelperClient:
    """NDJSON client that discovers the helper or degrades without raising."""

    def __init__(
        self,
        endpoint: Optional[dict[str, Any] | Path | str] = None,
        token: Optional[str] = None,
        helper_dir: Optional[Path | str] = None,
        directory: Optional[Path | str] = None,
        timeout: float = 2.0,
        **kwargs: Any,
    ) -> None:
        if helper_dir is None:
            helper_dir = directory or kwargs.pop("discovery_dir", None) or kwargs.pop("base_dir", None)
        if endpoint is None and "socket_path" in kwargs:
            endpoint = {"transport": "unix", "socket_path": str(kwargs.pop("socket_path"))}
        if endpoint is None and "host" in kwargs:
            endpoint = {
                "transport": "tcp",
                "host": str(kwargs.pop("host")),
                "port": int(kwargs.pop("port", 0)),
            }
        self.helper_dir: Optional[Path] = Path(helper_dir) if helper_dir is not None else None
        self.directory = self.helper_dir
        self.timeout = float(timeout)
        self._explicit_endpoint: Optional[dict[str, Any]] = None
        self._explicit_token: Optional[str] = token
        if isinstance(endpoint, dict):
            self._explicit_endpoint = dict(endpoint)
        elif isinstance(endpoint, (Path, str)) and endpoint:
            # A path may point at a discovery directory or an endpoint file.
            candidate = Path(endpoint)
            if candidate.suffix == ".endpoint" or candidate.is_file():
                self._explicit_endpoint = read_endpoint_file(candidate.parent) if candidate.suffix == ".endpoint" else None
                if self.helper_dir is None:
                    self.helper_dir = candidate.parent
            else:
                self.helper_dir = candidate

    # --- discovery ---------------------------------------------------------------

    def _disabled(self) -> bool:
        """Return True when AGX_CUA_HELPER_ENABLED=0 disables the helper."""
        return os.environ.get(HELPER_ENABLED_ENV) == "0"

    def _resolve_endpoint(self) -> Optional[dict[str, Any]]:
        """Resolve the endpoint from explicit value or discovery files."""
        if self._explicit_endpoint is not None:
            return dict(self._explicit_endpoint)
        if self.helper_dir is not None:
            return read_endpoint_file(self.helper_dir)
        # Default discovery location (honors AGX_CUA_HELPER_DIR).
        return read_endpoint_file(None)

    def _resolve_token(self) -> Optional[str]:
        """Resolve the token from explicit value or discovery files."""
        if self._explicit_token:
            return self._explicit_token
        if self.helper_dir is not None:
            return read_token_file(self.helper_dir)
        return read_token_file(None)

    @property
    def endpoint(self) -> Optional[dict[str, Any]]:
        """Return the currently resolvable endpoint, if any."""
        return self._resolve_endpoint()

    # --- transport ---------------------------------------------------------------

    def _connect(self, endpoint: dict[str, Any]) -> socket.socket:
        """Open a socket to the helper endpoint."""
        transport = str(endpoint.get("transport") or "").lower()
        if transport == "unix":
            socket_path = endpoint.get("socket_path")
            if not socket_path:
                raise ValueError("unix endpoint requires socket_path")
            conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            conn.settimeout(self.timeout)
            conn.connect(str(socket_path))
            return conn
        if transport == "tcp":
            host = str(endpoint.get("host") or "127.0.0.1")
            port = int(endpoint.get("port") or 0)
            if not port:
                raise ValueError("tcp endpoint requires port")
            conn = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            conn.settimeout(self.timeout)
            conn.connect((host, port))
            return conn
        raise ValueError(f"unsupported helper transport: {transport!r}")

    def _unavailable(self, request_id: str, detail: str) -> dict[str, Any]:
        """Build the structured degraded response."""
        response = HelperResponse.failure(
            request_id,
            HELPER_UNAVAILABLE,
            detail=detail,
            degraded=True,
        )
        return response.to_dict()

    def call(
        self,
        method: str,
        params: Optional[dict[str, Any]] = None,
        request_id: Optional[str] = None,
    ) -> dict[str, Any]:
        """Call one helper method, degrading to helper_unavailable on failure."""
        req_id = request_id or uuid.uuid4().hex
        if self._disabled():
            return self._unavailable(req_id, "helper disabled via AGX_CUA_HELPER_ENABLED=0")
        endpoint = self._resolve_endpoint()
        if endpoint is None:
            return self._unavailable(req_id, "helper discovery file not found")
        token = self._resolve_token()
        if token is None:
            # A server may still reject a missing token, but discovery without
            # a token means no usable helper session exists.
            return self._unavailable(req_id, "helper token not found")
        request = HelperRequest(
            id=req_id,
            token=str(token),
            method=str(method),
            params=dict(params or {}),
        )
        conn: Optional[socket.socket] = None
        try:
            conn = self._connect(endpoint)
            conn.sendall((encode_ndjson(request.to_dict()) + "\n").encode("utf-8"))
            buffered = conn.makefile("rb")
            try:
                line = buffered.readline()
            finally:
                try:
                    buffered.close()
                except (OSError, ValueError):
                    pass
            if not line:
                return self._unavailable(req_id, "helper closed connection without a response")
            data = decode_ndjson(line)
            return HelperResponse.from_dict(data).to_dict()
        except Exception as exc:
            return self._unavailable(req_id, str(exc))
        finally:
            if conn is not None:
                try:
                    conn.close()
                except OSError:
                    pass

    # Aliases with natural names.
    def request(self, method: str, params: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """Alias for call()."""
        return self.call(method, params)

    def ping(self) -> dict[str, Any]:
        """Call the ping method."""
        return self.call("ping")

    def capabilities(self) -> dict[str, Any]:
        """Call the capabilities method."""
        return self.call("capabilities")

    def execute_action(self, params: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """Call execute_action with the given params."""
        return self.call("execute_action", dict(params or {}))

    def preempt(self, reason: str = "double_esc") -> dict[str, Any]:
        """Tell the helper to enter the human-preempted state."""
        return self.call("preempt", {"reason": reason})

    def clear_preempt(self) -> dict[str, Any]:
        """Tell the helper to leave the human-preempted state."""
        return self.call("clear_preempt")

    def trust_app(self, app: str) -> dict[str, Any]:
        """Trust an application by name."""
        return self.call("trust_app", {"app": app, "app_name": app})

    def revoke_app(self, app: str) -> dict[str, Any]:
        """Revoke trust for an application by name."""
        return self.call("revoke_app", {"app": app, "app_name": app})

    def list_trusted_apps(self) -> dict[str, Any]:
        """List trusted applications."""
        return self.call("list_trusted_apps")


__all__ = ["CuaHelperClient"]
