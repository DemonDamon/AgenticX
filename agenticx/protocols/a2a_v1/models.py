"""A2A 1.0 JSON models. Serialization uses camelCase aliases."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class A2AModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")


class AgentInterface(A2AModel):
    url: str
    protocol_binding: str = Field(alias="protocolBinding")
    protocol_version: str = Field(alias="protocolVersion")
    tenant: str | None = None


class AgentSkill(A2AModel):
    id: str
    name: str
    description: str
    tags: list[str] = Field(default_factory=list)


class AgentCapabilities(A2AModel):
    streaming: bool | None = None
    push_notifications: bool | None = Field(default=None, alias="pushNotifications")
    extended_agent_card: bool | None = Field(default=None, alias="extendedAgentCard")


class AgentCard(A2AModel):
    name: str
    description: str
    supported_interfaces: list[dict[str, Any]] = Field(alias="supportedInterfaces")
    version: str
    capabilities: dict[str, Any]
    default_input_modes: list[str] = Field(alias="defaultInputModes")
    default_output_modes: list[str] = Field(alias="defaultOutputModes")
    skills: list[dict[str, Any]]
    security_schemes: dict[str, Any] | None = Field(default=None, alias="securitySchemes")
    security: list[dict[str, Any]] | None = None


class Part(A2AModel):
    text: str | None = None
    raw: str | None = None
    url: str | None = None
    data: Any = None
    media_type: str | None = Field(default=None, alias="mediaType")
    filename: str | None = None


class Message(A2AModel):
    message_id: str = Field(alias="messageId")
    role: str
    parts: list[Part]
    context_id: str | None = Field(default=None, alias="contextId")
    task_id: str | None = Field(default=None, alias="taskId")
    metadata: dict[str, Any] | None = None


class TaskStatus(A2AModel):
    state: str
    message: Message | None = None
    timestamp: str | None = None


class Task(A2AModel):
    id: str
    context_id: str | None = Field(default=None, alias="contextId")
    status: dict[str, Any]
    artifacts: list[dict[str, Any]] | None = None
    history: list[dict[str, Any]] | None = None
    metadata: dict[str, Any] | None = None
