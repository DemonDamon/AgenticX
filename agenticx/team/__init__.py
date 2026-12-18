#!/usr/bin/env python3
"""Team object model and local registry for AgenticX.

Author: Damon Li
"""

from agenticx.team.registry import (
    DEFAULT_ACTOR,
    Team,
    TeamMember,
    TeamRegistry,
    TeamRegistryError,
    TeamNotFoundError,
    TeamMemberNotFoundError,
    TeamNameConflictError,
    TeamPermissionDeniedError,
    TeamValidationError,
    CardVersionNotFoundError,
    default_card,
)
from agenticx.team.avatar_sync import (
    AVATAR_SYNC_ENV,
    AvatarSyncError,
    avatar_sync_enabled,
    build_avatar_patch,
    publish_member_card,
    rollback_member_card,
    sync_member_card_to_avatar,
)

__all__ = [
    "DEFAULT_ACTOR",
    "Team",
    "TeamMember",
    "TeamRegistry",
    "TeamRegistryError",
    "TeamNotFoundError",
    "TeamMemberNotFoundError",
    "TeamNameConflictError",
    "TeamPermissionDeniedError",
    "TeamValidationError",
    "CardVersionNotFoundError",
    "default_card",
    "AVATAR_SYNC_ENV",
    "AvatarSyncError",
    "avatar_sync_enabled",
    "build_avatar_patch",
    "publish_member_card",
    "rollback_member_card",
    "sync_member_card_to_avatar",
]
