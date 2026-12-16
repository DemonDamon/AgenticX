import type { Message } from "../store";
import { parseReasoningContent } from "../components/messages/reasoning-parser";

// 与门户 seam 同值（出处：enterprise/apps/web-portal/src/lib/chat-message-sanitize.ts
// MAX_MESSAGE_CONTENT_CHARS=128000；lib/desktop-share-payload.ts DESKTOP_SHARE_MAX_MESSAGES=2000）。
// 桌面无法 import 门户包，复制字面量并由单测独立钉死，漂移先在测试变红。
export const DESKTOP_SHARE_MAX_MESSAGES = 2000;
export const DESKTOP_SHARE_MAX_CONTENT_CHARS = 128000;

export type DesktopShareSnapshotRow = {
  role: "user" | "assistant";
  content: string;
  created_at?: string;
};

export class DesktopShareSnapshotError extends Error {}

/**
 * Message[]（须先过 messagesForShareExport 的回合展开与 think-only 过滤）-> seam 快照行。
 * 只留 user/assistant；assistant 剥 <think>（与 messagePlainTextForClipboard 同口径，
 * user 正文逐字保留）；剥后为空的行丢弃；timestamp 有限且 >0 才转 ISO 写入 created_at，
 * 否则省略该键由服务端打戳；上限硬拒不截断，文案中文可行动。
 */
export function collectDesktopShareSnapshot(messages: readonly Message[]): DesktopShareSnapshotRow[] {
  const rows: DesktopShareSnapshotRow[] = [];
  let oversizeCount = 0;
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    let content = message.content || "";
    if (message.role === "assistant") {
      const parsed = parseReasoningContent(content);
      if (parsed.hasReasoningTag) content = parsed.response;
    }
    if (!content.trim()) continue;
    if (content.length > DESKTOP_SHARE_MAX_CONTENT_CHARS) oversizeCount += 1;
    const row: DesktopShareSnapshotRow = { role: message.role, content };
    const ts = message.timestamp;
    if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
      row.created_at = new Date(ts).toISOString();
    }
    rows.push(row);
  }
  if (rows.length === 0) throw new DesktopShareSnapshotError("没有可分享的内容");
  if (rows.length > DESKTOP_SHARE_MAX_MESSAGES) {
    throw new DesktopShareSnapshotError(
      `消息条数超过上限（共 ${rows.length} 条，最多 ${DESKTOP_SHARE_MAX_MESSAGES} 条），请减少选取范围后重试`,
    );
  }
  if (oversizeCount > 0) {
    throw new DesktopShareSnapshotError(
      `有 ${oversizeCount} 条消息超过单条 ${DESKTOP_SHARE_MAX_CONTENT_CHARS} 字符上限，请减少选取范围后重试`,
    );
  }
  return rows;
}
