"""A2A 1.0 protocol helpers. Does not import the legacy agent.json stack."""

from __future__ import annotations

import pytest

from agenticx.protocols.a2a_v1 import (
    PROTOCOL_VERSION,
    VersionNotSupportedError,
    parse_a2a_version,
    require_v1,
)
from agenticx.protocols.a2a_v1.errors import (
    TASK_NOT_FOUND,
    VERSION_NOT_SUPPORTED,
)
from agenticx.protocols.a2a_v1.models import AgentCard, Message, Part, Task


def test_empty_version_is_0_3_and_v1_required() -> None:
    assert parse_a2a_version(None, None) == "0.3"
    assert parse_a2a_version("", "") == "0.3"
    assert parse_a2a_version("1.0", None) == "1.0"
    assert parse_a2a_version("1.0.4", None) == "1.0"
    with pytest.raises(VersionNotSupportedError):
        require_v1("0.3")
    require_v1("1.0")
    require_v1(PROTOCOL_VERSION)


def test_error_codes_match_spec() -> None:
    assert TASK_NOT_FOUND == -32001
    assert VERSION_NOT_SUPPORTED == -32009


def test_models_serialize_camel_case() -> None:
    card = AgentCard(
        name="Demo",
        description="Demo agent",
        supported_interfaces=[
            {
                "url": "https://gw.example/a2a/demo",
                "protocolBinding": "JSONRPC",
                "protocolVersion": "1.0",
            }
        ],
        version="1",
        capabilities={"streaming": True, "extendedAgentCard": True},
        default_input_modes=["text/plain"],
        default_output_modes=["text/plain"],
        skills=[{"id": "chat", "name": "chat", "description": "chat", "tags": []}],
    )
    dumped = card.model_dump(by_alias=True)
    assert "supportedInterfaces" in dumped
    assert dumped["supportedInterfaces"][0]["protocolBinding"] == "JSONRPC"

    task = Task(
        id="sess-1",
        context_id="sess-1",
        status={"state": "TASK_STATE_WORKING"},
    )
    assert task.model_dump(by_alias=True)["contextId"] == "sess-1"

    message = Message(
        message_id="m1",
        role="ROLE_USER",
        parts=[Part(text="hello")],
    )
    assert message.model_dump(by_alias=True)["messageId"] == "m1"
