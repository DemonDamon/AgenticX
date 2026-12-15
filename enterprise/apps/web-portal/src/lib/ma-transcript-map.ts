import type { MaPublicEventRow } from "./ma-public-dto";

/** Map a raw MA status value (bare or `session.status_*` wire name) to a public label. Unknown values never leak through. */
export function maStatusLabel(value: string): string {
  const bare = value.startsWith("session.status_") ? value.slice("session.status_".length) : value;
  switch (bare) {
    case "running":
      return "运行中";
    case "rescheduling":
      return "重新安排中";
    case "idle":
      return "已完成";
    case "terminated":
      return "已终止";
    case "requires_action":
      return "待处理";
    case "archived":
      return "已归档";
    default:
      return "未知状态";
  }
}

/** Map tool execution status to its single public label (never duplicated with a result summary). */
export function maToolStatusLabel(status: "running" | "done" | "error"): string {
  switch (status) {
    case "running":
      return "运行中";
    case "done":
      return "已完成";
    case "error":
      return "失败";
  }
}

export type MaTranscriptRow =
  | { kind: "user" | "assistant"; seq: number; text: string }
  | {
      kind: "tool";
      seq: number;
      toolUseId: string;
      name: string;
      status: "running" | "done" | "error";
      resultSummary?: string;
    }
  | { kind: "status"; seq: number; text: string };

/**
 * Group server-whitelisted DTO rows into display rows. Tool results merge
 * into their call line by toolUseId (results may arrive on a later page);
 * ignored rows advance nothing here because the server cursor already moved.
 */
export function mapMaPublicRowsToDisplay(rows: readonly MaPublicEventRow[]): MaTranscriptRow[] {
  const sorted = [...rows].sort((a, b) => a.seq - b.seq);
  const display: MaTranscriptRow[] = [];
  const openTools = new Map<string, Extract<MaTranscriptRow, { kind: "tool" }>>();

  for (const row of sorted) {
    if (row.kind === "ignored") continue;
    if (row.kind === "tool") {
      if (row.toolStatus === "done" || row.toolStatus === "error") {
        const open = openTools.get(row.toolUseId);
        if (open) {
          open.status = row.toolStatus;
          if (row.resultSummary) open.resultSummary = row.resultSummary;
        } else {
          display.push({
            kind: "tool",
            seq: row.seq,
            toolUseId: row.toolUseId,
            name: row.toolName ?? "",
            status: row.toolStatus,
            ...(row.resultSummary ? { resultSummary: row.resultSummary } : {}),
          });
        }
      } else {
        const line: Extract<MaTranscriptRow, { kind: "tool" }> = {
          kind: "tool",
          seq: row.seq,
          toolUseId: row.toolUseId,
          name: row.toolName ?? "",
          status: "running",
        };
        openTools.set(row.toolUseId, line);
        display.push(line);
      }
      continue;
    }
    display.push({ kind: row.kind, seq: row.seq, text: row.text });
  }
  return display;
}
