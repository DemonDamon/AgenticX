import type {
  MaSessionDetail,
  MaSessionEventView,
  MaSessionSummary,
} from "@agenticx/iam-core";

/**
 * Server-side whitelist projection for ordinary-user MA session reads.
 * Shared by the history routes (ED-078) and the live stream route (ED-081).
 * Repository/admin DTOs and raw wire events must never reach the browser.
 */
export interface MaPublicSession {
  id: string;
  title: string | null;
  status: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
}

export type MaPublicEventRow =
  | { seq: number; kind: "user" | "assistant"; createdAt: string; text: string }
  | {
      seq: number;
      kind: "tool";
      createdAt: string;
      toolUseId: string;
      toolName?: string;
      toolStatus: "running" | "done" | "error";
      resultSummary?: string;
    }
  | { seq: number; kind: "status"; createdAt: string; text: string }
  | { seq: number; kind: "ignored"; createdAt: string };

export function toPublicMaSession(session: MaSessionSummary | MaSessionDetail): MaPublicSession {
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    source: session.source,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastSeq: session.lastSeq,
  };
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function blocksToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (
      block !== null &&
      typeof block === "object" &&
      !Array.isArray(block) &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.join("\n\n");
}

function toolUseIdOf(wire: Record<string, unknown>): string {
  return (
    stringField(wire.id) ||
    stringField(wire.tool_use_id) ||
    stringField(wire.mcp_tool_use_id) ||
    stringField(wire.custom_tool_use_id)
  );
}

/**
 * Map one stored wire event to a public row, or null when the event has no
 * public representation. The raw sequence cursor is owned by the repository
 * page (nextAfterSeq), so returning null here never loses later records.
 * Tool summaries are derived only from the public is_error status field;
 * raw tool input and raw tool output content are never read into the DTO.
 */
export function toPublicMaEventRow(view: MaSessionEventView): MaPublicEventRow | null {
  const wire = view.event ?? {};
  const type = stringField(wire.type) || view.type;
  const createdAt = view.createdAt;

  switch (type) {
    case "user.message": {
      const text = blocksToText(wire.content);
      return text ? { seq: view.seq, kind: "user", createdAt, text } : null;
    }
    case "agent.message": {
      const text = blocksToText(wire.content);
      return text ? { seq: view.seq, kind: "assistant", createdAt, text } : null;
    }
    case "agent.tool_use": {
      const toolUseId = toolUseIdOf(wire);
      if (!toolUseId) return null;
      const name = stringField(wire.name);
      return {
        seq: view.seq,
        kind: "tool",
        createdAt,
        toolUseId,
        ...(name ? { toolName: name } : {}),
        toolStatus: "running",
      };
    }
    case "agent.mcp_tool_use": {
      const toolUseId = toolUseIdOf(wire);
      if (!toolUseId) return null;
      const server = stringField(wire.mcp_server);
      const name = stringField(wire.name);
      return {
        seq: view.seq,
        kind: "tool",
        createdAt,
        toolUseId,
        ...(server && name ? { toolName: `${server}/${name}` } : name ? { toolName: name } : {}),
        toolStatus: "running",
      };
    }
    case "agent.custom_tool_use": {
      const toolUseId = toolUseIdOf(wire);
      if (!toolUseId) return null;
      const name = stringField(wire.name);
      return {
        seq: view.seq,
        kind: "tool",
        createdAt,
        toolUseId,
        ...(name ? { toolName: name } : {}),
        toolStatus: "running",
      };
    }
    case "agent.tool_result":
    case "agent.mcp_tool_result":
    case "user.custom_tool_result": {
      const toolUseId =
        stringField(wire.tool_use_id) ||
        stringField(wire.mcp_tool_use_id) ||
        stringField(wire.custom_tool_use_id);
      if (!toolUseId) return null;
      const failed = wire.is_error === true;
      return {
        seq: view.seq,
        kind: "tool",
        createdAt,
        toolUseId,
        toolStatus: failed ? "error" : "done",
        resultSummary: failed ? "状态：失败" : "状态：完成",
      };
    }
    default:
      if (type.startsWith("session.status_")) {
        return { seq: view.seq, kind: "status", createdAt, text: type };
      }
      return null;
  }
}
