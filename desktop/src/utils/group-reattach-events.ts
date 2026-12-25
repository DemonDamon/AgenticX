/**
 * Group live-reattach event parsing (FR-3 of agc-01).
 * Pure normalization of group SSE payloads replayed via the reattach stream
 * so ChatPane can drive the same typing/progress/stream state as foreground SSE.
 * Author: Damon Li
 */
import { shouldResetGroupStreamOnProgress } from "./group-stream-text";

export type GroupReattachAction =
  | { kind: "typing"; agentId: string; avatarName: string; avatarUrl?: string }
  | {
      kind: "progress";
      agentId: string;
      avatarName: string;
      avatarUrl?: string;
      content: string;
      toolName: string;
      toolPhase: string;
      toolCallId: string;
      toolDetail: string;
      showHint: boolean;
      resetStream: boolean;
    }
  | { kind: "token"; agentId: string; avatarName: string; avatarUrl?: string; text: string }
  | {
      kind: "blocked";
      agentId: string;
      avatarName: string;
      avatarUrl?: string;
      content: string;
      confirmRequestId: string;
      confirmContext?: Record<string, unknown>;
    }
  | {
      kind: "clarification";
      agentId: string;
      avatarName: string;
      avatarUrl?: string;
      content: string;
      confirmRequestId: string;
    }
  | { kind: "reply" | "skipped"; agentId: string; errorText: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function trimmed(value: unknown): string {
  return asString(value).trim();
}

/**
 * Parse one SSE payload (`{ type, data }`, or a hub snapshot
 * `{ event_type, data, agent_id }`) into a reattach action.
 * Returns null for non-group events, malformed payloads, or a missing agent id.
 */
export function parseGroupReattachEvent(payload: unknown): GroupReattachAction | null {
  if (!isRecord(payload)) return null;

  const type = trimmed(payload.type) || trimmed(payload.event_type);
  if (!type.startsWith("group_")) return null;

  const data: Record<string, unknown> = isRecord(payload.data) ? payload.data : payload;

  // agent_id must be a non-empty string (top-level snapshot field wins over data).
  const rawAgentId = payload.agent_id ?? data.agent_id;
  if (typeof rawAgentId !== "string") return null;
  const agentId = rawAgentId.trim();
  if (!agentId) return null;

  const avatarName = trimmed(data.avatar_name) || agentId;
  const avatarUrlRaw = trimmed(data.avatar_url);
  const avatarUrl = avatarUrlRaw || undefined;

  switch (type) {
    case "group_typing":
      return {
        kind: "typing",
        agentId,
        avatarName,
        ...(avatarUrl ? { avatarUrl } : {}),
      };

    case "group_progress": {
      const content = trimmed(data.content);
      const toolPhase = trimmed(data.tool_phase);
      return {
        kind: "progress",
        agentId,
        avatarName,
        ...(avatarUrl ? { avatarUrl } : {}),
        content,
        toolName: trimmed(data.tool_name),
        toolPhase,
        toolCallId: trimmed(data.tool_call_id),
        toolDetail: trimmed(data.tool_detail),
        showHint:
          Boolean(content) && !/^开始处理任务/.test(content) && !/^已接收任务/.test(content),
        resetStream: shouldResetGroupStreamOnProgress(toolPhase) || toolPhase === "stopped",
      };
    }

    case "group_token": {
      const text = asString(data.content ?? data.text).replace(/⏳\s*/g, "");
      if (!text) return null;
      return {
        kind: "token",
        agentId,
        avatarName,
        ...(avatarUrl ? { avatarUrl } : {}),
        text,
      };
    }

    case "group_blocked": {
      const rawContext = data.confirm_context;
      const confirmContext =
        isRecord(rawContext) ? (rawContext as Record<string, unknown>) : undefined;
      return {
        kind: "blocked",
        agentId,
        avatarName,
        ...(avatarUrl ? { avatarUrl } : {}),
        content: trimmed(data.content) || "等待确认后继续执行",
        confirmRequestId: trimmed(data.confirm_request_id),
        ...(confirmContext ? { confirmContext } : {}),
      };
    }

    case "group_clarification":
      return {
        kind: "clarification",
        agentId,
        avatarName,
        ...(avatarUrl ? { avatarUrl } : {}),
        content: trimmed(data.content) || "等待你的输入后继续",
        confirmRequestId: trimmed(data.confirm_request_id),
      };

    case "group_reply":
      return { kind: "reply", agentId, errorText: asString(data.error) };

    case "group_skipped":
      return { kind: "skipped", agentId, errorText: asString(data.error) };

    default:
      return null;
  }
}
