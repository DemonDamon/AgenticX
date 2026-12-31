#!/usr/bin/env python3
"""Map A2A 1.0 JSON-RPC onto existing managed sessions. No second state machine.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from agenticx.managed.errors import MAError
from agenticx.managed.host.auth import bearer_token
from agenticx.managed.host.models import CreateSessionRequest
from agenticx.protocols.a2a_v1.errors import (
    CONTENT_TYPE_NOT_SUPPORTED,
    INVALID_PARAMS,
    METHOD_NOT_FOUND,
    PUSH_NOTIFICATION_NOT_SUPPORTED,
    TASK_NOT_CANCELABLE,
    TASK_NOT_FOUND,
    UNSUPPORTED_OPERATION,
    VERSION_NOT_SUPPORTED,
    VersionNotSupportedError,
    error_object,
)
from agenticx.protocols.a2a_v1.version import parse_a2a_version, require_v1

_TERMINAL = {
    "TASK_STATE_COMPLETED",
    "TASK_STATE_FAILED",
    "TASK_STATE_CANCELED",
    "TASK_STATE_REJECTED",
}
_FAILED_STOPS = {"retries_exhausted", "max_tool_rounds", "budget_exceeded"}
_REJECTED_STOPS = {"refusal", "policy_blocked"}
_PUSH_METHODS = {
    "CreateTaskPushNotificationConfig",
    "GetTaskPushNotificationConfig",
    "ListTaskPushNotificationConfigs",
    "DeleteTaskPushNotificationConfig",
}


def map_task_state(
    status: str,
    stop_reason: dict[str, Any] | None,
    *,
    has_user_message: bool = True,
    interrupted: bool = False,
) -> str:
    """Translate ma_sessions status onto A2A TASK_STATE_* names."""
    reason = ""
    if isinstance(stop_reason, dict):
        reason = str(stop_reason.get("type") or "")
    if status in {"running", "rescheduling"}:
        return "TASK_STATE_WORKING"
    if status == "terminated":
        return "TASK_STATE_CANCELED" if interrupted else "TASK_STATE_FAILED"
    if status == "archived":
        if reason == "end_turn" or reason == "":
            return "TASK_STATE_COMPLETED"
        if reason == "requires_action":
            return "TASK_STATE_INPUT_REQUIRED"
        if reason in _REJECTED_STOPS:
            return "TASK_STATE_REJECTED"
        if reason in _FAILED_STOPS:
            return "TASK_STATE_FAILED"
        return "TASK_STATE_COMPLETED"
    if status == "idle":
        if reason == "requires_action":
            return "TASK_STATE_INPUT_REQUIRED"
        if reason == "end_turn":
            return "TASK_STATE_COMPLETED"
        if reason in _FAILED_STOPS:
            return "TASK_STATE_FAILED"
        if reason in _REJECTED_STOPS:
            return "TASK_STATE_REJECTED"
        if not has_user_message:
            return "TASK_STATE_SUBMITTED"
        return "TASK_STATE_WORKING"
    return "TASK_STATE_WORKING"


def _stop_dict(record: Any) -> dict[str, Any] | None:
    raw = getattr(record, "stop_reason", None)
    if raw is None:
        return None
    if isinstance(raw, dict):
        return raw
    dump = getattr(raw, "model_dump", None)
    if callable(dump):
        data = dump()
        return data if isinstance(data, dict) else None
    return None


def _skill_ids(agent: Any) -> set[str]:
    ids = {"chat"}
    for item in getattr(agent, "capability_ids", None) or []:
        text = str(item)
        if text.startswith("skill:") and len(text) > 6:
            ids.add(text[6:])
        elif text:
            ids.add(text)
    return ids


def _text_parts(parts: Any) -> tuple[str, str | None]:
    if not isinstance(parts, list) or not parts:
        return "", "message.parts required"
    chunks: list[str] = []
    for part in parts:
        if not isinstance(part, dict):
            return "", "invalid part"
        if part.get("raw") is not None or part.get("url"):
            return "", "file"
        if "text" in part and part.get("text") is not None:
            chunks.append(str(part.get("text")))
            continue
        if "data" in part:
            data = part.get("data")
            if not isinstance(data, (dict, list)):
                return "", "data part must be object or array"
            chunks.append(json.dumps(data, ensure_ascii=False))
            continue
        return "", "unsupported part"
    return "".join(chunks), None


def _rpc_error(req_id: Any, code: int, message: str, reason: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": error_object(code, message, reason)}


def _rpc_result(req_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


async def _principal(state: Any, request: Request) -> Any:
    token = bearer_token(request.headers.get("authorization"))
    if token is None:
        return None
    return await state.authenticator.authenticate(token)


async def _load_session(state: Any, principal: Any, session_id: str) -> Any | None:
    try:
        record = await state.service.get_session(principal, session_id)
    except Exception:
        return None
    owner = getattr(record, "created_by_user_id", None)
    if owner and owner != principal.user_id and "ma:admin" not in getattr(principal, "scopes", []):
        return None
    return record


async def _history(state: Any, principal: Any, session_id: str) -> tuple[list[dict[str, Any]], bool, bool]:
    rows, _ = await state.service.list_events(
        principal, session_id, after_seq=0, limit=500, types=[]
    )
    history: list[dict[str, Any]] = []
    has_user = False
    interrupted = False
    for row in rows:
        event_type = getattr(row, "type", "")
        payload = row.to_wire() if hasattr(row, "to_wire") else {}
        if event_type == "user.interrupt":
            interrupted = True
        if event_type == "user.message":
            has_user = True
            history.append(_event_message(session_id, "ROLE_USER", payload, getattr(row, "seq", 0)))
        elif event_type == "agent.message":
            history.append(_event_message(session_id, "ROLE_AGENT", payload, getattr(row, "seq", 0)))
    return history, has_user, interrupted


def _event_message(session_id: str, role: str, payload: dict[str, Any], seq: int) -> dict[str, Any]:
    texts: list[str] = []
    content = payload.get("content") if isinstance(payload, dict) else None
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                texts.append(str(block.get("text") or ""))
    return {
        "messageId": f"{session_id}-{seq}",
        "role": role,
        "parts": [{"text": "".join(texts)}],
        "taskId": session_id,
        "contextId": session_id,
    }


async def session_to_task(state: Any, principal: Any, record: Any, *, include_artifacts: bool = True) -> dict[str, Any]:
    history, has_user, interrupted = await _history(state, principal, record.id)
    state_name = map_task_state(
        str(record.status),
        _stop_dict(record),
        has_user_message=has_user,
        interrupted=interrupted,
    )
    task: dict[str, Any] = {
        "id": record.id,
        "contextId": record.id,
        "status": {"state": state_name},
        "history": history,
    }
    if include_artifacts:
        artifacts = []
        for item in history:
            if item.get("role") == "ROLE_AGENT":
                artifacts.append(
                    {
                        "artifactId": record.id,
                        "parts": item.get("parts") or [],
                    }
                )
        task["artifacts"] = artifacts[-1:] if artifacts else []
    return task


def build_a2a_router(state: Any) -> APIRouter:
    router = APIRouter()

    @router.post("/internal/a2a/v1")
    async def handle_a2a(request: Request) -> Any:
        version = parse_a2a_version(
            request.headers.get("a2a-version"),
            request.query_params.get("A2A-Version"),
        )
        try:
            require_v1(version)
        except VersionNotSupportedError:
            return JSONResponse(_rpc_error(None, VERSION_NOT_SUPPORTED, "Version not supported", "VERSION_NOT_SUPPORTED"))

        principal = await _principal(state, request)
        if principal is None:
            return JSONResponse({"error": "unauthorized"}, status_code=401)

        try:
            payload = await request.json()
        except Exception:
            return JSONResponse(_rpc_error(None, INVALID_PARAMS, "Invalid JSON payload", "INVALID_PARAMS"))
        if not isinstance(payload, dict):
            return JSONResponse(_rpc_error(None, INVALID_PARAMS, "Invalid Request", "INVALID_REQUEST"))
        req_id = payload.get("id")
        method = str(payload.get("method") or "")
        params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
        agent_id = request.headers.get("x-agenticx-a2a-agent-id") or ""

        if method in _PUSH_METHODS:
            return JSONResponse(_rpc_error(req_id, PUSH_NOTIFICATION_NOT_SUPPORTED, "Push notifications are not supported", "PUSH_NOTIFICATION_NOT_SUPPORTED"))
        if method == "GetExtendedAgentCard":
            return JSONResponse(_rpc_result(req_id, {"name": "runtime", "description": "hosted"}))
        if method in {"SendStreamingMessage", "SubscribeToTask"}:
            return StreamingResponse(
                _stream_method(state, principal, request, req_id, method, params, agent_id),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )
        result = await _dispatch(state, principal, req_id, method, params, agent_id)
        return JSONResponse(result)

    return router


async def _dispatch(
    state: Any,
    principal: Any,
    req_id: Any,
    method: str,
    params: dict[str, Any],
    agent_id: str,
) -> dict[str, Any]:
    if method == "SendMessage":
        return await _send_message(state, principal, req_id, params, agent_id, wait=True)
    if method == "GetTask":
        return await _get_task(state, principal, req_id, params)
    if method == "ListTasks":
        return await _list_tasks(state, principal, req_id, params, agent_id)
    if method == "CancelTask":
        return await _cancel_task(state, principal, req_id, params)
    return _rpc_error(req_id, METHOD_NOT_FOUND, "Method not found", "METHOD_NOT_FOUND")


async def _send_message(
    state: Any,
    principal: Any,
    req_id: Any,
    params: dict[str, Any],
    agent_id: str,
    *,
    wait: bool,
) -> dict[str, Any]:
    message = params.get("message") if isinstance(params.get("message"), dict) else {}
    text, problem = _text_parts(message.get("parts"))
    if problem == "file":
        return _rpc_error(req_id, CONTENT_TYPE_NOT_SUPPORTED, "Content type not supported", "CONTENT_TYPE_NOT_SUPPORTED")
    if problem:
        return _rpc_error(req_id, INVALID_PARAMS, problem, "INVALID_PARAMS")
    metadata = message.get("metadata") if isinstance(message.get("metadata"), dict) else {}
    skill_id = metadata.get("skillId")
    agent = None
    if agent_id:
        agent = await state.registry.get_agent(principal.tenant_id, agent_id)
    if skill_id:
        allowed = _skill_ids(agent) if agent is not None else {"chat"}
        if str(skill_id) not in allowed:
            return _rpc_error(req_id, INVALID_PARAMS, "unknown skillId", "INVALID_PARAMS")

    task_id = str(message.get("taskId") or params.get("id") or "")
    context_id = str(message.get("contextId") or "")
    record = None
    if task_id:
        record = await _load_session(state, principal, task_id)
        if record is None:
            return _rpc_error(req_id, TASK_NOT_FOUND, "Task not found", "TASK_NOT_FOUND")
        if context_id and context_id != record.id:
            return _rpc_error(req_id, INVALID_PARAMS, "contextId mismatch", "INVALID_PARAMS")
        current = await session_to_task(state, principal, record)
        if current["status"]["state"] in _TERMINAL:
            return _rpc_error(req_id, UNSUPPORTED_OPERATION, "Task is terminal", "UNSUPPORTED_OPERATION")
    else:
        if not agent_id:
            return _rpc_error(req_id, INVALID_PARAMS, "agent id required", "INVALID_PARAMS")
        record = await state.service.create_session(
            principal,
            CreateSessionRequest(agent_id=agent_id, source="api"),
        )

    await state.service.post_events(
        principal,
        record.id,
        [{"type": "user.message", "content": [{"type": "text", "text": text}]}],
    )
    config = params.get("configuration") if isinstance(params.get("configuration"), dict) else {}
    immediate = bool(config.get("returnImmediately"))
    if wait and not immediate:
        record = await _wait_until_settled(state, principal, record.id)
    else:
        record = await state.service.get_session(principal, record.id)
    task = await session_to_task(state, principal, record)
    return _rpc_result(req_id, {"task": task})


async def _wait_until_settled(state: Any, principal: Any, session_id: str) -> Any:
    timeout = 60.0
    raw = os.environ.get("GATEWAY_A2A_BLOCK_TIMEOUT", "").strip()
    if raw:
        try:
            timeout = float(raw.rstrip("s"))
        except ValueError:
            timeout = 60.0
    deadline = asyncio.get_event_loop().time() + timeout
    record = await state.service.get_session(principal, session_id)
    while asyncio.get_event_loop().time() < deadline:
        task = await session_to_task(state, principal, record)
        state_name = task["status"]["state"]
        if state_name in _TERMINAL or state_name == "TASK_STATE_INPUT_REQUIRED":
            return record
        await asyncio.sleep(0.05)
        record = await state.service.get_session(principal, session_id)
    return record


async def _get_task(state: Any, principal: Any, req_id: Any, params: dict[str, Any]) -> dict[str, Any]:
    task_id = str(params.get("id") or "")
    record = await _load_session(state, principal, task_id)
    if record is None:
        return _rpc_error(req_id, TASK_NOT_FOUND, "Task not found", "TASK_NOT_FOUND")
    include = True
    history_length = params.get("historyLength")
    task = await session_to_task(state, principal, record, include_artifacts=include)
    if history_length == 0:
        task.pop("history", None)
    elif isinstance(history_length, int) and history_length > 0:
        task["history"] = list(task.get("history") or [])[-history_length:]
    return _rpc_result(req_id, task)


async def _list_tasks(
    state: Any,
    principal: Any,
    req_id: Any,
    params: dict[str, Any],
    agent_id: str,
) -> dict[str, Any]:
    records = await state.service.list_sessions(
        principal, agent_id=agent_id or None, limit=100, all_users=False
    )
    include_artifacts = bool(params.get("includeArtifacts"))
    status_filter = params.get("status")
    context_id = params.get("contextId")
    tasks = []
    for record in records:
        if getattr(record, "created_by_user_id", principal.user_id) != principal.user_id:
            continue
        if context_id and record.id != context_id:
            continue
        task = await session_to_task(state, principal, record, include_artifacts=include_artifacts)
        if not include_artifacts:
            task.pop("artifacts", None)
        if status_filter and task["status"]["state"] != status_filter:
            continue
        tasks.append(task)
    return _rpc_result(req_id, {"tasks": tasks, "nextPageToken": ""})


async def _cancel_task(state: Any, principal: Any, req_id: Any, params: dict[str, Any]) -> dict[str, Any]:
    task_id = str(params.get("id") or "")
    record = await _load_session(state, principal, task_id)
    if record is None:
        return _rpc_error(req_id, TASK_NOT_FOUND, "Task not found", "TASK_NOT_FOUND")
    current = await session_to_task(state, principal, record)
    if current["status"]["state"] in _TERMINAL:
        return _rpc_error(req_id, TASK_NOT_CANCELABLE, "Task not cancelable", "TASK_NOT_CANCELABLE")
    try:
        await state.service.post_events(principal, record.id, [{"type": "user.interrupt"}])
    except MAError:
        return _rpc_error(req_id, TASK_NOT_CANCELABLE, "Task not cancelable", "TASK_NOT_CANCELABLE")
    record = await state.service.get_session(principal, record.id)
    task = await session_to_task(state, principal, record)
    if task["status"]["state"] not in _TERMINAL:
        task["status"]["state"] = "TASK_STATE_CANCELED"
    return _rpc_result(req_id, task)


async def _stream_method(
    state: Any,
    principal: Any,
    request: Request,
    req_id: Any,
    method: str,
    params: dict[str, Any],
    agent_id: str,
) -> AsyncIterator[str]:
    if method == "SendStreamingMessage":
        sent = await _send_message(state, principal, req_id, params, agent_id, wait=False)
        if "error" in sent:
            yield f"data: {json.dumps(sent, ensure_ascii=False)}\n\n"
            return
        task = sent["result"]["task"]
        session_id = task["id"]
    else:
        session_id = str(params.get("id") or "")
        record = await _load_session(state, principal, session_id)
        if record is None:
            yield f"data: {json.dumps(_rpc_error(req_id, TASK_NOT_FOUND, 'Task not found', 'TASK_NOT_FOUND'))}\n\n"
            return
        task = await session_to_task(state, principal, record)
        if task["status"]["state"] in _TERMINAL:
            yield f"data: {json.dumps(_rpc_error(req_id, UNSUPPORTED_OPERATION, 'Task is terminal', 'UNSUPPORTED_OPERATION'))}\n\n"
            return
    yield f"data: {json.dumps(_rpc_result(req_id, {'task': task}), ensure_ascii=False)}\n\n"

    last_event_id = request.headers.get("last-event-id") or "0"
    try:
        cursor = int(last_event_id) if str(last_event_id).isdigit() else 0
    except ValueError:
        cursor = 0
    seen_state = task["status"]["state"]
    while True:
        if await request.is_disconnected():
            return
        rows, _ = await state.service.list_events(
            principal, session_id, after_seq=cursor, limit=100, types=[]
        )
        for row in rows:
            cursor = getattr(row, "seq", cursor)
            event_type = getattr(row, "type", "")
            payload = row.to_wire() if hasattr(row, "to_wire") else {}
            if event_type == "agent.message":
                artifact = {
                    "taskId": session_id,
                    "contextId": session_id,
                    "artifact": {"artifactId": session_id, "parts": _event_message(session_id, "ROLE_AGENT", payload, cursor)["parts"]},
                    "lastChunk": True,
                }
                frame = _rpc_result(req_id, {"artifactUpdate": artifact})
                yield f"id: {cursor}\ndata: {json.dumps(frame, ensure_ascii=False)}\n\n"
        record = await _load_session(state, principal, session_id)
        if record is None:
            return
        current = await session_to_task(state, principal, record)
        new_state = current["status"]["state"]
        if new_state != seen_state:
            seen_state = new_state
            frame = _rpc_result(
                req_id,
                {"statusUpdate": {"taskId": session_id, "contextId": session_id, "status": {"state": new_state}}},
            )
            yield f"id: {cursor}\ndata: {json.dumps(frame, ensure_ascii=False)}\n\n"
        if new_state in _TERMINAL or new_state == "TASK_STATE_INPUT_REQUIRED":
            return
        await asyncio.sleep(0.05)
