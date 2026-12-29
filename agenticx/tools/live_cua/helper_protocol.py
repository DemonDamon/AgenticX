#!/usr/bin/env python3
"""NDJSON helper protocol, per-app trust policy, and discovery files for CUA.

Author: Damon Li
"""

from __future__ import annotations

import json
import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

AUTH_FAILED = "auth_failed"
APP_CONSENT_REQUIRED = "app_consent_required"
APP_DENIED = "app_denied"
STALE_GENERATION = "stale_generation"
HUMAN_PREEMPTED = "human_preempted"
RISK_DENIED = "risk_denied"
RISK_CONFIRM_REQUIRED = "risk_confirm_required"
HELPER_UNAVAILABLE = "helper_unavailable"
UNKNOWN_METHOD = "unknown_method"

ERROR_CODES = (
    AUTH_FAILED,
    APP_CONSENT_REQUIRED,
    APP_DENIED,
    STALE_GENERATION,
    HUMAN_PREEMPTED,
    RISK_DENIED,
    RISK_CONFIRM_REQUIRED,
    HELPER_UNAVAILABLE,
    UNKNOWN_METHOD,
)

DEFAULT_DENIED_APPS = ("keychain access", "1password", "bitwarden", "keepassxc")

ENDPOINT_FILENAME = "cua_helper.endpoint"
TOKEN_FILENAME = "cua_helper.token"
HELPER_ENV_DIR = "AGX_CUA_HELPER_DIR"
HELPER_ENABLED_ENV = "AGX_CUA_HELPER_ENABLED"


def default_helper_dir() -> Path:
    """Return the discovery directory, honoring AGX_CUA_HELPER_DIR."""
    override = os.environ.get(HELPER_ENV_DIR)
    if override:
        return Path(override).expanduser()
    return Path.home() / ".agenticx"


def resolve_helper_dir(directory: Optional[Path | str] = None) -> Path:
    """Resolve an explicit helper directory or fall back to the default."""
    if directory is not None:
        return Path(directory)
    return default_helper_dir()


def endpoint_path(directory: Optional[Path | str] = None) -> Path:
    """Return the path of the endpoint discovery file."""
    return resolve_helper_dir(directory) / ENDPOINT_FILENAME


def token_path(directory: Optional[Path | str] = None) -> Path:
    """Return the path of the token discovery file."""
    return resolve_helper_dir(directory) / TOKEN_FILENAME


def _atomic_write_bytes(path: Path, payload: bytes) -> None:
    """Write payload atomically with mode 0o600 using a same-directory temp file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_name = f".{path.name}.{secrets.token_hex(8)}.tmp"
    tmp_path = path.parent / tmp_name
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, path)
    except BaseException:
        if tmp_path.exists():
            tmp_path.unlink()
        raise
    os.chmod(path, 0o600)


def _read_bytes_if_exists(path: Path) -> Optional[bytes]:
    """Return file bytes or None when the file is missing."""
    try:
        return path.read_bytes()
    except (FileNotFoundError, NotADirectoryError, IsADirectoryError):
        return None


def write_endpoint_file(
    directory: Path | str,
    endpoint: dict[str, Any],
) -> Path:
    """Atomically write the endpoint JSON discovery file with mode 0o600."""
    path = endpoint_path(directory)
    payload = (json.dumps(endpoint, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    _atomic_write_bytes(path, payload)
    return path


# Aliases kept for callers that use shorter discovery helper names.
write_endpoint = write_endpoint_file


def read_endpoint_file(directory: Optional[Path | str] = None) -> Optional[dict[str, Any]]:
    """Read and parse the endpoint discovery file, or return None."""
    raw = _read_bytes_if_exists(endpoint_path(directory))
    if raw is None:
        return None
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    return data


read_endpoint = read_endpoint_file


def write_token_file(directory: Path | str, token: str) -> Path:
    """Atomically write the token discovery file with mode 0o600."""
    if not token:
        raise ValueError("token must be non-empty")
    path = token_path(directory)
    _atomic_write_bytes(path, (token.strip() + "\n").encode("utf-8"))
    return path


write_token = write_token_file


def read_token_file(directory: Optional[Path | str] = None) -> Optional[str]:
    """Read the helper token, or return None when unavailable."""
    raw = _read_bytes_if_exists(token_path(directory))
    if raw is None:
        return None
    token = raw.decode("utf-8", errors="ignore").strip()
    return token or None


read_token = read_token_file


def write_discovery_files(
    directory: Path | str,
    endpoint: dict[str, Any],
    token: str,
) -> tuple[Path, Path]:
    """Atomically write both endpoint and token discovery files."""
    endpoint_file = write_endpoint_file(directory, endpoint)
    token_file = write_token_file(directory, token)
    return endpoint_file, token_file


def read_discovery_files(
    directory: Optional[Path | str] = None,
) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """Read endpoint and token from the discovery directory."""
    return read_endpoint_file(directory), read_token_file(directory)


def remove_discovery_files(directory: Optional[Path | str] = None) -> None:
    """Remove endpoint and token discovery files when present."""
    for path in (endpoint_path(directory), token_path(directory)):
        try:
            path.unlink()
        except FileNotFoundError:
            continue


def generate_token() -> str:
    """Generate a fresh random helper token."""
    return secrets.token_hex(16)


class AppTrustPolicy:
    """Per-application trust gate with a default credential-manager deny list.

    Evaluation order is frozen by contract C-06: denied apps first, then
    trusted apps, then every remaining app requires explicit consent.
    """

    def __init__(
        self,
        trusted_apps: Optional[Any] = None,
        denied_apps: Optional[Any] = None,
    ) -> None:
        self._trusted: dict[str, str] = {}
        self._denied: dict[str, str] = {}
        for app in (denied_apps if denied_apps is not None else DEFAULT_DENIED_APPS):
            name = str(app).strip()
            if name:
                self._denied[name.lower()] = name
        if trusted_apps is not None:
            for app in trusted_apps:
                self.trust_app(str(app))

    @property
    def trusted_apps(self) -> set[str]:
        """Return the set of trusted application display names."""
        return set(self._trusted.values())

    @property
    def denied_apps(self) -> set[str]:
        """Return the set of denied application display names."""
        return set(self._denied.values())

    def evaluate(self, app_name: str) -> tuple[str, str]:
        """Return a (decision, code) pair for an application name."""
        key = str(app_name or "").strip().lower()
        if key in self._denied:
            return ("deny", APP_DENIED)
        if key in self._trusted:
            return ("allow", "app_trusted")
        return ("confirm", APP_CONSENT_REQUIRED)

    # Compatibility alias for callers that use check() terminology.
    def check(self, app_name: str) -> tuple[str, str]:
        """Return the same (decision, code) pair as evaluate()."""
        return self.evaluate(app_name)

    def is_trusted(self, app_name: str) -> bool:
        """Return True when the application is explicitly trusted."""
        return str(app_name or "").strip().lower() in self._trusted

    def is_denied(self, app_name: str) -> bool:
        """Return True when the application is on the deny list."""
        return str(app_name or "").strip().lower() in self._denied

    def trust_app(self, app_name: str) -> None:
        """Explicitly trust an application by name (case-insensitive)."""
        name = str(app_name or "").strip()
        if not name:
            raise ValueError("app_name must be non-empty")
        self._trusted[name.lower()] = name

    def revoke_app(self, app_name: str) -> None:
        """Remove an application from the trusted set when present."""
        self._trusted.pop(str(app_name or "").strip().lower(), None)

    def list_trusted_apps(self) -> list[str]:
        """Return trusted application names in a stable sorted order."""
        return sorted(self._trusted.values(), key=lambda value: value.lower())


@dataclass
class HelperRequest:
    """One NDJSON helper request line."""

    id: str
    token: str = ""
    method: str = ""
    params: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        """Serialize the request to its wire dictionary shape."""
        return {
            "id": self.id,
            "token": self.token,
            "method": self.method,
            "params": dict(self.params or {}),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "HelperRequest":
        """Build a request from a decoded JSON dictionary."""
        params = data.get("params") or {}
        if not isinstance(params, dict):
            params = {"value": params}
        return cls(
            id=str(data.get("id") or ""),
            token=str(data.get("token") or ""),
            method=str(data.get("method") or ""),
            params=dict(params),
        )

    def to_ndjson(self) -> str:
        """Encode the request as one NDJSON line without a trailing newline."""
        return encode_ndjson(self.to_dict())

    def encode(self) -> bytes:
        """Encode the request as NDJSON bytes including the newline."""
        return (self.to_ndjson() + "\n").encode("utf-8")


@dataclass
class HelperResponse:
    """One NDJSON helper response line."""

    id: str = ""
    ok: bool = False
    result: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    detail: Optional[str] = None
    degraded: Optional[bool] = None

    def to_dict(self) -> dict[str, Any]:
        """Serialize the response, omitting unset optional fields."""
        payload: dict[str, Any] = {"id": self.id, "ok": bool(self.ok)}
        if self.result is not None:
            payload["result"] = dict(self.result)
        if self.error is not None:
            payload["error"] = self.error
        if self.detail is not None:
            payload["detail"] = self.detail
        if self.degraded is not None:
            payload["degraded"] = bool(self.degraded)
        return payload

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "HelperResponse":
        """Build a response from a decoded JSON dictionary."""
        result = data.get("result")
        return cls(
            id=str(data.get("id") or ""),
            ok=bool(data.get("ok")),
            result=dict(result) if isinstance(result, dict) else result,
            error=str(data["error"]) if data.get("error") is not None else None,
            detail=str(data["detail"]) if data.get("detail") is not None else None,
            degraded=bool(data["degraded"]) if data.get("degraded") is not None else None,
        )

    @classmethod
    def success(cls, request_id: str, result: Optional[dict[str, Any]] = None) -> "HelperResponse":
        """Build a successful response."""
        return cls(id=request_id, ok=True, result=dict(result or {}))

    @classmethod
    def failure(
        cls,
        request_id: str,
        error: str,
        detail: str = "",
        degraded: Optional[bool] = None,
    ) -> "HelperResponse":
        """Build a failed response."""
        return cls(
            id=request_id,
            ok=False,
            error=error,
            detail=detail or None,
            degraded=degraded,
        )

    def to_ndjson(self) -> str:
        """Encode the response as one NDJSON line without a trailing newline."""
        return encode_ndjson(self.to_dict())

    def encode(self) -> bytes:
        """Encode the response as NDJSON bytes including the newline."""
        return (self.to_ndjson() + "\n").encode("utf-8")


def encode_ndjson(payload: dict[str, Any]) -> str:
    """Encode a dictionary as a single-line NDJSON string."""
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def decode_ndjson(line: str | bytes) -> dict[str, Any]:
    """Decode one NDJSON line into a dictionary."""
    if isinstance(line, (bytes, bytearray)):
        text = bytes(line).decode("utf-8")
    else:
        text = str(line)
    text = text.strip()
    if not text:
        raise ValueError("empty NDJSON line")
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("NDJSON payload must be a JSON object")
    return data


def encode_request(request: HelperRequest) -> str:
    """Encode a HelperRequest as an NDJSON line."""
    return request.to_ndjson()


def decode_request(line: str | bytes) -> HelperRequest:
    """Decode an NDJSON line into a HelperRequest."""
    return HelperRequest.from_dict(decode_ndjson(line))


def encode_response(response: HelperResponse) -> str:
    """Encode a HelperResponse as an NDJSON line."""
    return response.to_ndjson()


def decode_response(line: str | bytes) -> HelperResponse:
    """Decode an NDJSON line into a HelperResponse."""
    return HelperResponse.from_dict(decode_ndjson(line))


__all__ = [
    "APP_CONSENT_REQUIRED",
    "APP_DENIED",
    "AUTH_FAILED",
    "AppTrustPolicy",
    "DEFAULT_DENIED_APPS",
    "ENDPOINT_FILENAME",
    "ERROR_CODES",
    "HELPER_ENABLED_ENV",
    "HELPER_ENV_DIR",
    "HELPER_UNAVAILABLE",
    "HUMAN_PREEMPTED",
    "HelperRequest",
    "HelperResponse",
    "RISK_CONFIRM_REQUIRED",
    "RISK_DENIED",
    "STALE_GENERATION",
    "TOKEN_FILENAME",
    "UNKNOWN_METHOD",
    "decode_ndjson",
    "decode_request",
    "decode_response",
    "default_helper_dir",
    "encode_ndjson",
    "encode_request",
    "encode_response",
    "endpoint_path",
    "generate_token",
    "read_discovery_files",
    "read_endpoint",
    "read_endpoint_file",
    "read_token",
    "read_token_file",
    "remove_discovery_files",
    "resolve_helper_dir",
    "token_path",
    "write_discovery_files",
    "write_endpoint",
    "write_endpoint_file",
    "write_token",
    "write_token_file",
]
