#!/usr/bin/env python3
"""Agent run checkpointing for crash recovery (HA Plan B).

A checkpoint captures enough of an in-flight turn to resume it after a
process crash: which tool rounds completed, which tool calls were dispatched
but not yet answered, and the confirm-gate state. Checkpoints persist through
the session storage backend's agent-state channel (Plan A), so they are
shareable across replicas when the redis backend is configured.

Resume semantics: interrupted closer rows are synthesized first (unpaired
tool_calls become explicit 「未开始」or 「结果未知」tool results), then the
restored context is passed through ``_sanitize_context_messages`` so
provider-required pairing stays intact. A ``[系统通知]`` resume hint is fed
as the turn input (not persisted to chat_history per the established
system-trigger convention), and the round loop continues at
``checkpoint.round_idx + 1``. Pending tools are NOT re-executed: re-running
side-effecting tools after a crash could duplicate effects.

Author: Damon Li
"""

from __future__ import annotations

import logging
import os
import time
import uuid
from pathlib import Path
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

from agenticx.runtime.coordination.write_fence import FencedWriteError
from agenticx.runtime.harden_flags import resume_from_ledger_enabled
from agenticx.studio.storage.backend import SyncStorageFacade
from agenticx.studio.storage.factory import get_sync_storage

logger = logging.getLogger(__name__)

RESUME_SYSTEM_HINT = (
    "[系统通知] 本会话从运行时崩溃/中断中恢复。此前已完成的工具调用轮次与结果"
    "已保留在上下文中；被中断轮次的工具调用已在上下文中标注为「未开始」或「结果未知」。"
    "对标注为结果未知的写入类操作，先核验外部状态再决定是否重做。"
    "请基于现有上下文继续未完成的任务，不要重复已完成的步骤。"
)


class AgentCheckpoint(BaseModel):
    """Serializable snapshot of an in-flight agent turn."""

    session_id: str
    turn_id: str
    run_id: Optional[str] = None
    round_idx: int = 0
    status: Literal["in_progress", "awaiting_confirm", "completed"] = "in_progress"
    pending_tool_calls: list[dict] = Field(default_factory=list)
    confirm_state: Optional[dict] = None
    created_at: float = 0.0
    updated_at: float = 0.0


class CheckpointStore:
    """Synchronous checkpoint persistence over the session storage facade.

    ``save()`` returns True on success and False on ordinary storage failures,
    which are counted on ``save_failures`` and logged. Ownership loss is
    terminal: ``save()`` and ``clear()`` propagate ``FencedWriteError``.
    A missing/corrupt state still reads as ``None``.
    """

    def __init__(self, storage: SyncStorageFacade | None = None) -> None:
        self._storage = storage or get_sync_storage()
        self.save_failures = 0

    @staticmethod
    def new_turn_id() -> str:
        return uuid.uuid4().hex

    def save(self, checkpoint: AgentCheckpoint) -> bool:
        try:
            now = time.time()
            checkpoint.updated_at = now
            if not checkpoint.created_at:
                checkpoint.created_at = now
            self._storage.save_agent_state(
                checkpoint.session_id,
                {"checkpoint": checkpoint.model_dump()},
            )
            return True
        except FencedWriteError:
            raise
        except Exception as exc:
            self.save_failures += 1
            log = logger.error if self.save_failures == 1 else logger.warning
            log(
                "checkpoint save failed session=%s error=%s",
                checkpoint.session_id,
                type(exc).__name__,
                exc_info=True,
            )
            return False

    def load(self, session_id: str) -> Optional[AgentCheckpoint]:
        try:
            state = self._storage.load_agent_state(session_id)
        except Exception:
            logger.warning("checkpoint load failed session=%s", session_id, exc_info=True)
            return None
        if not isinstance(state, dict):
            return None
        raw = state.get("checkpoint")
        if not isinstance(raw, dict):
            return None
        try:
            return AgentCheckpoint.model_validate(raw)
        except Exception:
            logger.warning("checkpoint corrupt session=%s (ignored)", session_id)
            return None

    def clear(self, session_id: str) -> None:
        """Remove the checkpoint marker while keeping the state document."""
        try:
            self._storage.save_agent_state(session_id, {})
        except FencedWriteError:
            raise
        except Exception:
            logger.warning("checkpoint clear failed session=%s", session_id, exc_info=True)

    def mark_resume_retry(self, session_id: str, failed_checkpoint: Any) -> bool:
        """Tag the still-current checkpoint of a failed resume turn for retry.

        Reads the agent-state document once and only adds the sibling
        ``resume_retry`` key without rewriting or resurrecting the stored
        checkpoint. The marker is written only when the stored checkpoint
        still belongs to ``failed_checkpoint`` (exact ``turn_id`` and
        ``run_id`` match; missing ``run_id`` compares as ``""``) and is not
        completed.
        """
        state = self._storage.load_agent_state(session_id)
        if not isinstance(state, dict):
            return False
        existing = state.get("checkpoint")
        if not isinstance(existing, dict):
            return False
        if str(existing.get("status") or "") == "completed":
            return False
        if str(existing.get("turn_id") or "") != str(
            getattr(failed_checkpoint, "turn_id", "") or ""
        ):
            return False
        if str(existing.get("run_id") or "") != str(
            getattr(failed_checkpoint, "run_id", "") or ""
        ):
            return False
        doc = dict(state)
        doc["resume_retry"] = {
            "turn_id": str(existing.get("turn_id") or ""),
            "run_id": str(existing.get("run_id") or ""),
            "round_idx": existing.get("round_idx"),
        }
        self._storage.save_agent_state(session_id, doc)
        return True


def resume_interrupted_enabled() -> bool:
    """Resolve the resume-on-restart switch.

    Order: env ``AGX_RESUME_INTERRUPTED`` > ``runtime.resume_interrupted`` in
    config > default. Default is True in HA mode (``AGX_HA_MODE=redis`` or a
    redis storage backend), False otherwise.
    """
    env = os.environ.get("AGX_RESUME_INTERRUPTED", "").strip().lower()
    if env in ("1", "true", "yes", "on"):
        return True
    if env in ("0", "false", "no", "off"):
        return False
    try:
        from agenticx.cli.config_manager import ConfigManager

        cfg = ConfigManager.get_value("runtime.resume_interrupted")
        if isinstance(cfg, bool):
            return cfg
    except Exception:
        pass
    return _redis_ha_mode()


def _redis_ha_mode() -> bool:
    """Whether checkpoints are shared across replicas (same rule as ``resume_interrupted_enabled``)."""
    if os.environ.get("AGX_HA_MODE", "").strip().lower() == "redis":
        return True
    return os.environ.get("AGX_STORAGE_BACKEND", "").strip().lower() == "redis"


def load_resume_anchor(
    session_id: str,
    *,
    sessions_root: Any | None = None,
    checkpoint_store: Optional[CheckpointStore] = None,
) -> Optional[AgentCheckpoint]:
    """Load the crash-resume anchor for one session (recovery layering).

    - HA mode: the anchor comes from the checkpoint stored through the storage
      backend, because the ledger only lives on the local disk of the replica
      that hosted the turn.
    - Standalone mode: the anchor is projected from the replay ledger; the
      stored checkpoint is only used when the ledger yields no anchor.
    - ``AGX_RESUME_FROM_LEDGER=0`` restores the checkpoint-only path.
    """
    store = checkpoint_store if checkpoint_store is not None else CheckpointStore()
    if _redis_ha_mode() or not resume_from_ledger_enabled():
        return store.load(session_id)
    try:
        from agenticx.runtime.replay_ledger.resume_anchor import project_resume_anchor
        from agenticx.runtime.replay_ledger.store import ReplayLedgerStore

        ledger = ReplayLedgerStore(Path(sessions_root)) if sessions_root is not None else ReplayLedgerStore()
        projected = project_resume_anchor(ledger, session_id)
    except Exception:
        logger.warning("ledger resume anchor failed session=%s", session_id, exc_info=True)
        projected = None
    if projected is not None:
        return projected
    return store.load(session_id)
