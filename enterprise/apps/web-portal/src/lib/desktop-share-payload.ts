import type { ChatMessage } from "@agenticx/core-api";
import { ulid } from "ulid";
import { MAX_MESSAGE_CONTENT_CHARS } from "./chat-message-sanitize";

export const DESKTOP_SHARE_MAX_MESSAGES = 2000;

export type DesktopSnapshotMessage = {
  role: "user" | "assistant";
  content: string;
  created_at?: string;
};

/**
 * 桌面快照行 -> 待写 ChatMessage 行（服务端生成 ULID 与归属列）。
 * 严格拒绝不截断；role 只许 user/assistant（tool/system 由桌面采集器先行丢弃，
 * 混入即整次 400）；created_at 缺省或不可解析时由调用方注入的 now 打戳。
 */
export function mapDesktopSnapshotMessages(
  ctx: { tenantId: string; userId: string },
  portalSessionId: string,
  raw: unknown,
  deps: { createId?: () => string; now?: () => Date },
): ChatMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("messages required");
  if (raw.length > DESKTOP_SHARE_MAX_MESSAGES) throw new Error("messages too large");
  const createId = deps.createId ?? (() => ulid());
  const now = deps.now ?? (() => new Date());
  return raw.map((item) => {
    if (!item || typeof item !== "object") throw new Error("invalid message entry");
    const row = item as Record<string, unknown>;
    const role = row.role;
    if (role !== "user" && role !== "assistant") throw new Error(`invalid role: ${String(role)}`);
    const content = typeof row.content === "string" ? row.content : "";
    if (typeof row.content !== "string" || content.length > MAX_MESSAGE_CONTENT_CHARS) {
      throw new Error("message content too large");
    }
    if (role === "user" && !content.trim()) throw new Error("message content required");
    const createdRaw = typeof row.created_at === "string" ? row.created_at : "";
    const createdAt = createdRaw && !Number.isNaN(Date.parse(createdRaw)) ? createdRaw : now().toISOString();
    return {
      id: createId(),
      session_id: portalSessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role,
      content,
      created_at: createdAt,
    };
  });
}
