#!/usr/bin/env python3
"""Route normalized IM messages to connected devices and collect replies.

Author: Damon Li
"""

from __future__ import annotations

import logging
import time
import uuid
from typing import TYPE_CHECKING, Optional, Protocol, Tuple

from agenticx.gateway.device_manager import DeviceManager

if TYPE_CHECKING:
    from agenticx.gateway.connect_session import ConnectSessionManager
from agenticx.gateway.models import GatewayMessage, GatewayReply
from agenticx.gateway.user_device_map import UserDeviceMap

logger = logging.getLogger(__name__)

_SUMMARY_MAX = 2000


class SupportsSendReply(Protocol):
    platform: str

    async def send_reply(self, reply: GatewayReply) -> bool:
        ...


class MessageRouter:
    """Bridges IM adapters, device WebSockets, and optional binding flow."""

    def __init__(
        self,
        device_manager: DeviceManager,
        user_map: UserDeviceMap,
        device_tokens: dict[str, str],
        binding_codes: dict[str, str],
        reply_timeout_seconds: float = 300.0,
        connect_sessions: Optional["ConnectSessionManager"] = None,
        bind_max_failures: int = 5,
        bind_lockout_seconds: float = 60.0,
    ) -> None:
        self._dm = device_manager
        self._user_map = user_map
        self._device_tokens = device_tokens
        self._binding_codes = binding_codes
        self._reply_timeout = reply_timeout_seconds
        self._connect_sessions = connect_sessions
        self._bind_max_failures = max(1, int(bind_max_failures))
        self._bind_lockout_seconds = max(0.0, float(bind_lockout_seconds))
        # (platform, sender) -> (failure count, locked-until monotonic time)
        self._bind_failures: dict[Tuple[str, str], Tuple[int, float]] = {}

    def _bind_locked(self, key: Tuple[str, str]) -> bool:
        entry = self._bind_failures.get(key)
        if entry is None:
            return False
        count, locked_until = entry
        if count < self._bind_max_failures:
            return False
        if time.monotonic() < locked_until:
            return True
        self._bind_failures.pop(key, None)
        return False

    def _record_bind_failure(self, key: Tuple[str, str]) -> None:
        count, _locked_until = self._bind_failures.get(key, (0, 0.0))
        count += 1
        locked_until = (
            time.monotonic() + self._bind_lockout_seconds
            if count >= self._bind_max_failures
            else 0.0
        )
        self._bind_failures[key] = (count, locked_until)

    def _decorate(self, message: GatewayMessage, reply: GatewayReply) -> GatewayReply:
        raw = message.raw if isinstance(message.raw, dict) else {}
        webhook = str(raw.get("sessionWebhook") or "")
        data = reply.model_dump()
        if not data.get("session_webhook"):
            data["session_webhook"] = webhook
        if not data.get("channel_id"):
            data["channel_id"] = message.chat_id
        if not data.get("chat_id"):
            data["chat_id"] = message.chat_id
        return GatewayReply.model_validate(data)

    async def _send(self, adapter: SupportsSendReply, message: GatewayMessage, reply: GatewayReply) -> bool:
        return await adapter.send_reply(self._decorate(message, reply))

    async def route(
        self,
        message: GatewayMessage,
        adapter: SupportsSendReply,
    ) -> None:
        platform = message.source
        sender = message.sender_id
        text = (message.content or "").strip()

        bind_code = self._user_map.try_parse_bind_command(text)
        if bind_code:
            bind_key = (platform, sender)
            device_id = self._binding_codes.get(bind_code) or self._user_map.resolve_binding_code(
                bind_code
            )
            if self._bind_locked(bind_key):
                device_id = ""
            if not device_id:
                self._record_bind_failure(bind_key)
                await self._send(adapter, message, GatewayReply(
                        message_id=message.message_id,
                        source=platform,
                        reply_to_sender_id=sender,
                        chat_id=message.chat_id,
                        content="绑定码无效或已过期。请在 Near 设置中查看当前绑定码，或在网关配置中登记 binding_code。",
                    )
                )
                return
            self._bind_failures.pop(bind_key, None)
            self._user_map.set_binding(platform, sender, device_id)
            if self._connect_sessions is not None:
                name = (message.sender_name or "").strip() or sender
                self._connect_sessions.try_complete_bind(bind_code, device_id, platform, name)
            await self._send(adapter, message,
                GatewayReply(
                    message_id=message.message_id,
                    source=platform,
                    reply_to_sender_id=sender,
                    chat_id=message.chat_id,
                    content=f"已绑定设备：{device_id}",
                )
            )
            return

        if UserDeviceMap.is_status_command(text):
            device_id = message.device_id or self._user_map.get_device(platform, sender) or ""
            online = self._dm.is_online(device_id) if device_id else False
            pending = self._dm.pending_count(device_id) if device_id else 0
            body = (
                f"设备: {device_id or '未绑定'}\n"
                f"在线: {'是' if online else '否'}\n"
                f"离线队列: {pending} 条"
            )
            await self._send(adapter, message,
                GatewayReply(
                    message_id=message.message_id,
                    source=platform,
                    reply_to_sender_id=sender,
                    chat_id=message.chat_id,
                    content=body,
                )
            )
            return

        if UserDeviceMap.is_cancel_command(text):
            await self._send(adapter, message,
                GatewayReply(
                    message_id=message.message_id,
                    source=platform,
                    reply_to_sender_id=sender,
                    chat_id=message.chat_id,
                    content="当前版本无法通过消息取消进行中的对话；请在 Near 桌面端操作。",
                )
            )
            return

        device_id = (message.device_id or "").strip() or self._user_map.get_device(platform, sender) or ""
        if not device_id:
            await self._send(adapter, message,
                GatewayReply(
                    message_id=message.message_id,
                    source=platform,
                    reply_to_sender_id=sender,
                    chat_id=message.chat_id,
                    content=(
                        "尚未绑定设备。请在本机 Near 设置中查看「远程指令」绑定码，"
                        "然后向机器人发送：绑定 <你的绑定码>"
                    ),
                )
            )
            return

        correlation_id = str(uuid.uuid4())
        payload = {
            "type": "im_message",
            "correlation_id": correlation_id,
            "message": message.model_dump(mode="json"),
        }

        if not self._dm.is_online(device_id):
            self._dm.enqueue_pending(device_id, message)
            await self._send(adapter, message,
                GatewayReply(
                    message_id=message.message_id,
                    source=platform,
                    reply_to_sender_id=sender,
                    chat_id=message.chat_id,
                    content="设备当前离线，指令已加入队列，电脑上线后会自动处理。",
                )
            )
            return

        sent = await self._dm.send_to_device(device_id, payload)
        if not sent:
            self._dm.enqueue_pending(device_id, message)
            await self._send(adapter, message,
                GatewayReply(
                    message_id=message.message_id,
                    source=platform,
                    reply_to_sender_id=sender,
                    chat_id=message.chat_id,
                    content="设备连接异常，指令已排队。",
                )
            )
            return

        reply = await self._dm.wait_for_reply(correlation_id, timeout=self._reply_timeout)
        if reply is None:
            await self._send(adapter, message,
                GatewayReply(
                    message_id=message.message_id,
                    source=platform,
                    reply_to_sender_id=sender,
                    chat_id=message.chat_id,
                    content="执行超时或无回复，请稍后重试或查看 Near 桌面端。",
                )
            )
            return

        content = reply.content
        if len(content) > _SUMMARY_MAX:
            head = content[: _SUMMARY_MAX - 80]
            content = f"{head}\n\n...(全文共 {len(reply.content)} 字，请在 Near 查看完整回复)"
        reply = GatewayReply(
            message_id=reply.message_id or message.message_id,
            source=reply.source or platform,
            reply_to_sender_id=reply.reply_to_sender_id or sender,
            chat_id=reply.chat_id or message.chat_id,
            content=content,
            content_type=reply.content_type,
            attachments=reply.attachments,
        )
        await self._send(adapter, message, reply)
