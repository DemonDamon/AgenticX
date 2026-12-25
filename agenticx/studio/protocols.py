#!/usr/bin/env python3
"""HTTP/SSE protocol models for Studio service adapter.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field


class ChatImageInput(BaseModel):
    name: str
    data_url: str = Field(..., min_length=1)
    mime_type: Optional[str] = None
    size: Optional[int] = None


class ChatRequest(BaseModel):
    session_id: str
    user_input: str = Field(..., min_length=1)
    group_id: Optional[str] = None
    provider: Optional[str] = None
    model: Optional[str] = None
    agent_id: Optional[str] = None
    mode: Optional[str] = "interactive"
    context_files: Optional[Dict[str, str]] = None
    image_inputs: Optional[List[ChatImageInput]] = None
    mentioned_avatar_ids: Optional[List[str]] = None
    quoted_message_id: Optional[str] = None
    quoted_content: Optional[str] = None
    # Visible user bubble text with inline quote placeholders; model still uses user_input.
    user_display_content: Optional[str] = None
    # Meta-Agent display name when acting as group leader (UI bubble title, not system role text).
    meta_leader_display_name: Optional[str] = None
    # Human user's display name in group chat (shown in dialogue context; optional).
    user_display_name: Optional[str] = None
    # Group-room speaker. Empty/omitted => sender_id "user" (desktop owner).
    speaker_user_id: Optional[str] = None
    # Global user nickname (applies to all chats, not just group). Overrides user_display_name when set.
    user_nickname: Optional[str] = None
    # Free-text user preferences/style injected into agent system prompts. Max 500 chars.
    user_preference: Optional[str] = None
    # Desktop workspace panel: which taskspace tab is active (matches taskspace id from list_taskspaces).
    active_taskspace_id: Optional[str] = None
    # Internal: when true, this user_input drives generation but is not persisted into chat history.
    skip_user_history: Optional[bool] = False
    # Internal: allow runtime to continue even if SSE client disconnects (IM confirm flow).
    keep_runtime_after_disconnect: Optional[bool] = False
    # Internal: automatic/supervised turn with no human available to answer a
    # protected confirmation. Low-risk work may proceed; protected work fails closed.
    unattended_run: Optional[bool] = False
    # Skill slugs referenced via @skill:// tokens in the user message; content injected into context.
    skill_slugs: Optional[List[str]] = None
    # Per-session KB retrieval mode override ("auto" | "always"). When set, this
    # supersedes the global retrieval.mode config for this session's prompt build.
    retrieval_mode: Optional[str] = None
    # Idempotency key from desktop: a duplicate POST with the same id within a
    # short window is short-circuited so no second user row is persisted.
    client_turn_id: Optional[str] = None
    # Composer command chip. Persisted on the user row metadata for history reload.
    command_name: Optional[str] = None
    # Kimi K3 / K2.8 / GLM-5.3: "low" | "high" | "max". GLM-5.2: "high" | "max".
    reasoning_effort: Optional[str] = None
    # DeepSeek V4 thinking switch; None leaves session unset (runtime defaults on).
    thinking_enabled: Optional[bool] = None
    # Client-declared context budget (tokens). Capped by the model catalog.
    context_window: Optional[int] = None
    # Desktop + menu turn intent: plan first, wait for confirm before acting.
    plan_mode: Optional[bool] = False
    # Desktop + menu Multitask: write in an isolated git worktree this turn.
    isolate_run: Optional[bool] = False
    # Per-turn tool round cap override (clamped 10-120); wins over env/config.
    max_tool_rounds: Optional[int] = None
    # Group chat only: when true, persist the user message, submit the run
    # asynchronously, and return HTTP 200 JSON immediately instead of SSE.
    async_dispatch: Optional[bool] = False


class ContinueRequest(BaseModel):
    """Unified session continuation (manual / auto-nudge / supervisor)."""

    reason: str = "manual"
    suppress_user_echo: bool = True
    source: str = "desktop_manual"


class ConfirmResponse(BaseModel):
    session_id: str
    request_id: str
    approved: bool
    agent_id: str = "meta"
    remember: Optional[Literal["session"]] = None


class ClarifyResponse(BaseModel):
    session_id: str
    request_id: str
    agent_id: str = "meta"
    answer_text: str = ""
    selected_options: List[str] = Field(default_factory=list)
    # Optional versioned choice-panel fields (present_choices). When set,
    # /api/clarify validates candidate_set_version before resolving the gate.
    panel_id: Optional[str] = None
    candidate_set_version: Optional[int] = None
    option_id: Optional[str] = None
    # Masked form fields (input_type=secret, e.g. connector credentials). Passed
    # to the waiting tool only; never persisted, logged, or shown to the model.
    secret_values: Dict[str, str] = Field(default_factory=dict)


class SessionState(BaseModel):
    session_id: str
    provider: Optional[str] = None
    model: Optional[str] = None
    artifact_paths: List[str] = Field(default_factory=list)
    context_files: List[str] = Field(default_factory=list)
    avatar_id: Optional[str] = None
    avatar_name: Optional[str] = None
    # Harness binding (harness-control-surface SP3): None = builtin runtime.
    harness_id: Optional[str] = None
    harness_thread_id: Optional[str] = None


class SseEvent(BaseModel):
    type: str
    data: Dict[str, Any]
