"""A2A 1.0 JSON-RPC error codes from the specification mapping table."""

from __future__ import annotations

JSON_PARSE = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL = -32603

TASK_NOT_FOUND = -32001
TASK_NOT_CANCELABLE = -32002
PUSH_NOTIFICATION_NOT_SUPPORTED = -32003
UNSUPPORTED_OPERATION = -32004
CONTENT_TYPE_NOT_SUPPORTED = -32005
INVALID_AGENT_RESPONSE = -32006
EXTENDED_AGENT_CARD_NOT_CONFIGURED = -32007
EXTENSION_SUPPORT_REQUIRED = -32008
VERSION_NOT_SUPPORTED = -32009

ERROR_DOMAIN = "a2a-protocol.org"
ERROR_INFO_TYPE = "type.googleapis.com/google.rpc.ErrorInfo"


class VersionNotSupportedError(ValueError):
    """Raised when A2A-Version is not 1.0."""


def error_object(code: int, message: str, reason: str, metadata: dict | None = None) -> dict:
    """Build a JSON-RPC error object with ErrorInfo data."""
    info: dict = {
        "@type": ERROR_INFO_TYPE,
        "reason": reason,
        "domain": ERROR_DOMAIN,
    }
    if metadata:
        info["metadata"] = metadata
    return {"code": code, "message": message, "data": [info]}
