"""A2A Protocol 1.0 helpers. The legacy agent.json stack stays in parent modules."""

from .errors import VersionNotSupportedError
from .models import AgentCard, Message, Part, Task
from .version import PROTOCOL_VERSION, parse_a2a_version, require_v1

__all__ = [
    "PROTOCOL_VERSION",
    "AgentCard",
    "Message",
    "Part",
    "Task",
    "VersionNotSupportedError",
    "parse_a2a_version",
    "require_v1",
]
