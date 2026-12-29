#!/usr/bin/env python3
"""Permission-isolated local CUA helper server over UDS or loopback TCP.

Author: Damon Li
"""

from __future__ import annotations

import hmac
import os
import socket
import stat
import threading
from pathlib import Path
from typing import Any, Optional

from agenticx.tools.live_cua.drivers import (
    CuaPlatformDriver,
    DriverFrame,
    DryRunMemoryDriver,
    select_platform_driver,
)
from agenticx.tools.live_cua.helper_protocol import (
    APP_CONSENT_REQUIRED,
    APP_DENIED,
    AUTH_FAILED,
    HELPER_UNAVAILABLE,
    HUMAN_PREEMPTED,
    RISK_CONFIRM_REQUIRED,
    RISK_DENIED,
    STALE_GENERATION,
    UNKNOWN_METHOD,
    AppTrustPolicy,
    HelperRequest,
    HelperResponse,
    decode_ndjson,
    encode_ndjson,
    generate_token,
    remove_discovery_files,
    write_discovery_files,
)
from agenticx.tools.live_cua.protocol import ActionRiskGate, GenerationFence
from agenticx.tools.live_cua.verifier import PostActionVerifier

_KNOWN_METHODS = (
    "ping",
    "capabilities",
    "execute_action",
    "preempt",
    "clear_preempt",
    "trust_app",
    "revoke_app",
    "list_trusted_apps",
)


def _first_str(params: dict[str, Any], *keys: str) -> str:
    """Return the first non-empty string value among params keys."""
    for key in keys:
        value = params.get(key)
        if value is not None and str(value) != "":
            return str(value)
    return ""


def _first_present(params: dict[str, Any], *keys: str) -> Any:
    """Return the first present value among params keys."""
    for key in keys:
        if key in params and params[key] is not None:
            return params[key]
    return None


class CuaHelperServer:
    """NDJSON helper daemon integrating trust, fence, risk gate, and verifier.

    The execute_action pipeline order is frozen: token auth, human preempt,
    per-app trust, generation fence, risk gate, then driver plus verifier.
    """

    def __init__(
        self,
        helper_dir: Optional[Path | str] = None,
        directory: Optional[Path | str] = None,
        transport: str = "unix",
        host: str = "127.0.0.1",
        port: int = 0,
        token: Optional[str] = None,
        driver: Optional[CuaPlatformDriver] = None,
        trust_policy: Optional[AppTrustPolicy] = None,
        app_trust_policy: Optional[AppTrustPolicy] = None,
        risk_gate: Optional[ActionRiskGate] = None,
        generation_fence: Optional[GenerationFence] = None,
        fence: Optional[GenerationFence] = None,
        verifier: Optional[PostActionVerifier] = None,
        socket_path: Optional[Path | str] = None,
        **kwargs: Any,
    ) -> None:
        # Accept a few natural alias keyword names without breaking the contract.
        if helper_dir is None:
            helper_dir = directory or kwargs.pop("discovery_dir", None) or kwargs.pop("base_dir", None)
        if "socket_file" in kwargs and socket_path is None:
            socket_path = kwargs.pop("socket_file")
        if kwargs:
            # Ignore unknown options for forward compatibility with callers.
            kwargs.clear()
        from agenticx.tools.live_cua.helper_protocol import resolve_helper_dir

        self.helper_dir = resolve_helper_dir(helper_dir)
        self.directory = self.helper_dir
        self.transport = (transport or "unix").lower()
        if self.transport not in ("unix", "tcp"):
            raise ValueError(f"transport must be 'unix' or 'tcp', got {transport!r}")
        self.host = host
        self.port = int(port)
        self._requested_port = int(port)
        self.token = token or generate_token()
        self.driver: CuaPlatformDriver = driver or DryRunMemoryDriver()
        self.trust_policy = trust_policy or app_trust_policy or AppTrustPolicy()
        self.risk_gate = risk_gate or ActionRiskGate()
        self.generation_fence = generation_fence or fence or GenerationFence()
        self.verifier = verifier or PostActionVerifier()
        self._socket_path_arg = Path(socket_path) if socket_path is not None else None

        self._listener: Optional[socket.socket] = None
        self._accept_thread: Optional[threading.Thread] = None
        self._handler_threads: list[threading.Thread] = []
        self._client_sockets: list[socket.socket] = []
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._running = False
        self._socket_path: Optional[Path] = None
        self._bound_port: Optional[int] = None
        self._request_counter = 0

    # --- compatibility properties -------------------------------------------------

    @property
    def app_trust_policy(self) -> AppTrustPolicy:
        """Return the trust policy under its long alias name."""
        return self.trust_policy

    @property
    def fence(self) -> GenerationFence:
        """Return the generation fence under its short alias name."""
        return self.generation_fence

    @property
    def post_action_verifier(self) -> PostActionVerifier:
        """Return the verifier under its long alias name."""
        return self.verifier

    @property
    def endpoint(self) -> dict[str, Any]:
        """Return the discovery endpoint dictionary for the running server."""
        if self.transport == "unix":
            path = self._socket_path or self._default_socket_path()
            return {
                "transport": "unix",
                "socket_path": str(path),
                "pid": os.getpid(),
            }
        bound = self._bound_port if self._bound_port is not None else self._requested_port
        return {
            "transport": "tcp",
            "host": self.host,
            "port": int(bound),
            "pid": os.getpid(),
        }

    @property
    def socket_path(self) -> Optional[Path]:
        """Return the bound UDS socket path when running over UDS."""
        return self._socket_path

    @property
    def is_running(self) -> bool:
        """Return whether the server listener is running."""
        return self._running

    def _default_socket_path(self) -> Path:
        """Return the default UDS socket path inside the helper directory."""
        if self._socket_path_arg is not None:
            return self._socket_path_arg
        return self.helper_dir / "cua_helper.sock"

    # --- lifecycle ----------------------------------------------------------------

    def start(self) -> "CuaHelperServer":
        """Bind the listener, publish discovery files, and start accepting."""
        if self._running:
            return self
        self.helper_dir.mkdir(parents=True, exist_ok=True)
        self._stop_event.clear()
        if self.transport == "unix":
            socket_path = self._default_socket_path()
            socket_path.parent.mkdir(parents=True, exist_ok=True)
            if socket_path.exists() or socket_path.is_socket():
                try:
                    socket_path.unlink()
                except FileNotFoundError:
                    pass
            listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            listener.bind(str(socket_path))
            try:
                os.chmod(socket_path, 0o600)
            except OSError:
                pass
            self._socket_path = socket_path
            self._bound_port = None
        else:
            listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.bind((self.host, self._requested_port))
            bound = listener.getsockname()
            self._bound_port = int(bound[1]) if isinstance(bound, tuple) else self._requested_port
            self.port = self._bound_port
            self._socket_path = None
        listener.listen(16)
        listener.settimeout(0.1)
        self._listener = listener
        # Publish discovery after bind so the port and socket path are real.
        write_discovery_files(self.helper_dir, self.endpoint, self.token)
        self._running = True
        self._accept_thread = threading.Thread(
            target=self._accept_loop,
            name="cua-helper-accept",
            daemon=True,
        )
        self._accept_thread.start()
        return self

    def stop(self) -> None:
        """Stop accepting, close clients, join threads, and remove socket files."""
        self._stop_event.set()
        listener = self._listener
        self._listener = None
        if listener is not None:
            try:
                listener.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                listener.close()
            except OSError:
                pass
        accept_thread = self._accept_thread
        self._accept_thread = None
        if accept_thread is not None and accept_thread.is_alive():
            accept_thread.join(timeout=2.0)
        with self._lock:
            clients = list(self._client_sockets)
            handlers = list(self._handler_threads)
        for client in clients:
            try:
                client.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                client.close()
            except OSError:
                pass
        for handler in handlers:
            if handler.is_alive():
                handler.join(timeout=2.0)
        with self._lock:
            self._client_sockets.clear()
            self._handler_threads = [
                thread for thread in self._handler_threads if thread.is_alive()
            ]
        self._running = False
        if self._socket_path is not None:
            try:
                self._socket_path.unlink()
            except FileNotFoundError:
                pass
            # Also clean a stale default socket path if the bound path differed.
            try:
                default_path = self._default_socket_path()
                if default_path.exists() or default_path.is_socket():
                    default_path.unlink()
            except (FileNotFoundError, OSError):
                pass
            self._socket_path = None
        remove_discovery_files(self.helper_dir)

    def close(self) -> None:
        """Alias for stop()."""
        self.stop()

    def __enter__(self) -> "CuaHelperServer":
        """Start the server and return it."""
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        """Stop the server on context exit."""
        self.stop()

    # --- socket plumbing ----------------------------------------------------------

    def _accept_loop(self) -> None:
        """Accept connections until the stop event is set."""
        listener = self._listener
        if listener is None:
            return
        while not self._stop_event.is_set():
            try:
                conn, _addr = listener.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            with self._lock:
                self._client_sockets.append(conn)
            handler = threading.Thread(
                target=self._handle_client,
                args=(conn,),
                name="cua-helper-client",
                daemon=True,
            )
            with self._lock:
                self._handler_threads.append(handler)
            handler.start()

    def _handle_client(self, conn: socket.socket) -> None:
        """Serve NDJSON lines on one client connection until EOF."""
        try:
            buffered = conn.makefile("rb")
        except OSError:
            try:
                conn.close()
            except OSError:
                pass
            return
        try:
            while not self._stop_event.is_set():
                line = buffered.readline()
                if not line:
                    break
                if not line.strip():
                    continue
                response = self.handle_line(line)
                conn.sendall(response.encode("utf-8"))
                if not response.endswith("\n"):
                    conn.sendall(b"\n")
        except (OSError, ValueError):
            pass
        finally:
            try:
                buffered.close()
            except (OSError, ValueError):
                pass
            with self._lock:
                if conn in self._client_sockets:
                    self._client_sockets.remove(conn)

    def handle_line(self, line: str | bytes) -> str:
        """Handle one NDJSON line and return the NDJSON response string."""
        try:
            data = decode_ndjson(line)
        except Exception as exc:  # malformed input must never crash the daemon
            response = HelperResponse.failure("", HELPER_UNAVAILABLE, detail=str(exc), degraded=True)
            return encode_ndjson(response.to_dict())
        return encode_ndjson(self.handle_request(data).to_dict())

    # --- request dispatch ---------------------------------------------------------

    def handle_request(self, request: HelperRequest | dict[str, Any]) -> HelperResponse:
        """Dispatch one request through auth and the method pipeline."""
        if isinstance(request, dict):
            req = HelperRequest.from_dict(request)
        else:
            req = request
        # Step 1 (global): constant-time token authentication for every method.
        expected = str(self.token or "")
        provided = str(req.token or "")
        if not expected or not provided or not hmac.compare_digest(provided, expected):
            return HelperResponse.failure(req.id, AUTH_FAILED, detail="invalid helper token")

        method = req.method
        params = dict(req.params or {})
        if method == "ping":
            return HelperResponse.success(req.id, self._ping_result())
        if method == "capabilities":
            return HelperResponse.success(req.id, self._capabilities_result())
        if method == "execute_action":
            return self._execute_action(req.id, params)
        if method == "preempt":
            reason = _first_str(params, "reason", "detail") or "double_esc"
            self.risk_gate.trigger_preempt(reason)
            return HelperResponse.success(
                req.id,
                {"preempted": True, "reason": reason, "preempt_reason": reason},
            )
        if method == "clear_preempt":
            self.risk_gate.clear_preempt()
            return HelperResponse.success(req.id, {"preempted": False})
        if method == "trust_app":
            app = _first_str(params, "app", "app_name", "name", "active_app")
            if not app:
                return HelperResponse.failure(req.id, APP_CONSENT_REQUIRED, detail="app name required")
            self.trust_policy.trust_app(app)
            trusted = self.trust_policy.list_trusted_apps()
            return HelperResponse.success(
                req.id,
                {"trusted": True, "app": app, "app_name": app, "trusted_apps": trusted},
            )
        if method == "revoke_app":
            app = _first_str(params, "app", "app_name", "name", "active_app")
            if not app:
                return HelperResponse.failure(req.id, APP_CONSENT_REQUIRED, detail="app name required")
            self.trust_policy.revoke_app(app)
            trusted = self.trust_policy.list_trusted_apps()
            return HelperResponse.success(
                req.id,
                {"trusted": False, "revoked": True, "app": app, "app_name": app, "trusted_apps": trusted},
            )
        if method == "list_trusted_apps":
            trusted = self.trust_policy.list_trusted_apps()
            return HelperResponse.success(
                req.id,
                {"apps": trusted, "trusted_apps": trusted, "trusted": trusted},
            )
        return HelperResponse.failure(req.id, UNKNOWN_METHOD, detail=f"unknown method: {method}")

    # Callable alias some callers may use.
    def dispatch(self, request: HelperRequest | dict[str, Any]) -> HelperResponse:
        """Alias for handle_request()."""
        return self.handle_request(request)

    def _ping_result(self) -> dict[str, Any]:
        """Build the ping result payload."""
        return {
            "status": "ok",
            "pong": True,
            "pid": os.getpid(),
            "transport": self.transport,
            "generation_id": self.generation_fence.current(),
            "preempted": bool(self.risk_gate.preempted),
            "driver_name": self.driver.capabilities().driver_name,
        }

    def _capabilities_result(self) -> dict[str, Any]:
        """Build the capabilities result payload with flattened driver fields."""
        caps = self.driver.capabilities().to_dict()
        result: dict[str, Any] = dict(caps)
        result.update(
            {
                "driver": caps,
                "capabilities": caps,
                "generation_id": self.generation_fence.current(),
                "preempted": bool(self.risk_gate.preempted),
                "trusted_apps": self.trust_policy.list_trusted_apps(),
                "transport": self.transport,
                "pid": os.getpid(),
            }
        )
        return result

    def _execute_action(self, request_id: str, params: dict[str, Any]) -> HelperResponse:
        """Run the frozen six-step execute_action pipeline."""
        # Step 2: human preempt short-circuits every automatic action.
        if self.risk_gate.preempted:
            return HelperResponse.failure(
                request_id,
                HUMAN_PREEMPTED,
                detail=self.risk_gate.preempt_reason or "human_preempted",
            )

        # Step 3: per-application trust gate when an app is named.
        active_app = _first_str(params, "active_app", "app", "app_name", "target_app")
        if active_app:
            decision, code = self.trust_policy.evaluate(active_app)
            if decision == "deny":
                return HelperResponse.failure(request_id, APP_DENIED, detail=code)
            if decision != "allow":
                return HelperResponse.failure(
                    request_id,
                    APP_CONSENT_REQUIRED,
                    detail=code,
                )

        # Step 4: generation fence when an expected generation is supplied.
        expected_generation = _first_present(
            params, "expected_generation", "expected_generation_id", "generation_id"
        )
        if expected_generation is not None:
            try:
                expected_int = int(expected_generation)  # type: ignore[arg-type]
            except (TypeError, ValueError):
                return HelperResponse.failure(
                    request_id,
                    STALE_GENERATION,
                    detail="expected_generation must be an integer",
                )
            valid, code = self.generation_fence.validate(expected_int)
            if not valid:
                return HelperResponse.failure(request_id, STALE_GENERATION, detail=code)

        # Step 5: risk gate.
        action_name = _first_str(params, "action", "verb", "type") or "click"
        target_text = _first_str(
            params, "target_text", "target_label", "target", "label", "text"
        )
        typed_text = _first_str(params, "typed_text", "input_text")
        evaluation = self.risk_gate.evaluate(
            action=action_name,
            target_text=target_text,
            typed_text=typed_text,
            is_password=bool(params.get("is_password", False)),
            is_system_dialog=bool(params.get("is_system_dialog", False)),
        )
        if evaluation.decision == "deny":
            error = HUMAN_PREEMPTED if evaluation.code == "human_preempted" else RISK_DENIED
            detail = evaluation.code or evaluation.reason
            return HelperResponse.failure(request_id, error, detail=detail)
        if evaluation.decision == "confirm" and not bool(params.get("confirmed", False)):
            return HelperResponse.failure(
                request_id,
                RISK_CONFIRM_REQUIRED,
                detail=evaluation.code or evaluation.reason,
            )

        # Step 6: driver execution plus post-action verification.
        before_pixels: Any = [0] * 16
        after_pixels: Any = [255] * 16
        generation_id = self.generation_fence.current()
        before_frame: Optional[DriverFrame] = None
        try:
            before_frame = self.driver.capture_frame()
            before_pixels = list(before_frame.gray_thumb) or list(before_frame.pixels)
        except Exception:
            before_frame = None
        exec_params = dict(params)
        exec_params.setdefault("action", action_name)
        try:
            driver_result = self.driver.execute_action(exec_params)
        except Exception as exc:
            return HelperResponse.failure(request_id, HELPER_UNAVAILABLE, detail=str(exc), degraded=True)
        try:
            after_frame = self.driver.capture_frame()
            after_pixels = list(after_frame.gray_thumb) or list(after_frame.pixels)
        except Exception:
            after_frame = None
            if isinstance(driver_result, dict):
                frame_payload = driver_result.get("frame")
                if isinstance(frame_payload, dict) and frame_payload.get("gray_thumb"):
                    after_pixels = list(frame_payload["gray_thumb"])

        target_key = _first_str(params, "target_key", "target_text", "target_label") or action_name
        verify_result = self.verifier.verify(
            action=action_name,
            target_key=target_key,
            before=before_pixels,
            after=after_pixels,
            generation_id=generation_id,
        )
        verify_payload = {
            "status": verify_result.status,
            "reason": verify_result.reason,
            "confidence": verify_result.confidence,
            "suggested_recovery": verify_result.suggested_recovery,
            "latency_ms": verify_result.latency_ms,
            "generation_id": verify_result.generation_id,
        }
        result: dict[str, Any] = {
            "executed": True,
            "action": action_name,
            "generation_id": generation_id,
            "verify": verify_payload,
            "verify_status": verify_result.status,
            "driver_result": driver_result if isinstance(driver_result, dict) else {},
            "driver_name": self.driver.capabilities().driver_name,
        }
        if active_app:
            result["active_app"] = active_app
        return HelperResponse.success(request_id, result)


def _socket_file_mode(path: Path) -> int:
    """Return permission bits for a socket path (helper for tests/debugging)."""
    return stat.S_IMODE(path.stat().st_mode)


__all__ = ["CuaHelperServer"]
