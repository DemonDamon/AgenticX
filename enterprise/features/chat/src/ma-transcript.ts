/**
 * Live transcript adapter over server-whitelisted MA public DTO rows
 * (ED-078/ED-081). Consumes DTO rows only — never raw wire events — so
 * internal thinking, raw tool input/output and internal metadata cannot
 * reach the browser through this path. Rows apply monotonically by seq:
 * duplicates and late frames are ignored, ignored-kind rows only advance
 * the cursor.
 */

export interface MaPublicRowInput {
  seq: number;
  kind: string;
  createdAt?: string;
  text?: string;
  toolUseId?: string;
  toolName?: string;
  toolStatus?: string;
  resultSummary?: string;
}

export type MaLiveRow =
  | { kind: "user"; seq: number; text: string }
  | { kind: "assistant"; seq: number; text: string }
  | {
      kind: "tool";
      seq: number;
      toolUseId: string;
      name: string;
      status: "running" | "done" | "error";
      resultSummary?: string;
    }
  | { kind: "status"; seq: number; text: string };

export interface MaLiveTranscript {
  rows: MaLiveRow[];
  lastSeq: number;
  openTools: Map<string, Extract<MaLiveRow, { kind: "tool" }>>;
}

export type MaCursorResolution =
  | { status: "done" }
  | { status: "advance"; cursor: number }
  | { status: "stalled" };

/**
 * Resolve a page cursor against the cursor captured BEFORE the request.
 * The server's nextAfterSeq is the last raw seq of the page; comparing it
 * against a cursor already advanced by applying the page's public rows
 * would misreport a normal full page as stalled. A stall is only when the
 * server cursor does not pass the pre-request cursor (empty public pages
 * still advance because raw rows moved the server cursor).
 */
export function resolveNextMaCursor(before: number, next: number | null): MaCursorResolution {
  if (next === null) return { status: "done" };
  return next > before ? { status: "advance", cursor: next } : { status: "stalled" };
}

/**
 * Terminal iff the newest status row is idle/terminated AND no row follows
 * it. An old idle followed by a new user turn or a running status is a new
 * run, not a terminal state, so callers must read the full history first
 * and must not stop subscribing on a stale idle.
 */
export function isMaTerminalState(
  rows: readonly { kind: string; seq: number; text?: string }[],
): boolean {
  let latestStatus: { seq: number; text?: string } | undefined;
  let maxSeq = -Infinity;
  for (const row of rows) {
    if (row.seq > maxSeq) maxSeq = row.seq;
    if (row.kind === "status" && (!latestStatus || row.seq > latestStatus.seq)) {
      latestStatus = row;
    }
  }
  if (!latestStatus) return false;
  if (latestStatus.text !== "session.status_idle" && latestStatus.text !== "session.status_terminated") {
    return false;
  }
  return latestStatus.seq >= maxSeq;
}

/** Consecutive polling failures tolerated before live updates stop with a notice. */
export const MA_POLL_MAX_CONSECUTIVE_FAILURES = 5;

export function shouldContinueMaPolling(opts: {
  consecutiveFailures: number;
  terminal: boolean;
  aborted: boolean;
}): boolean {
  return !opts.terminal && !opts.aborted && opts.consecutiveFailures < MA_POLL_MAX_CONSECUTIVE_FAILURES;
}

export function createMaLiveTranscript(): MaLiveTranscript {
  return { rows: [], lastSeq: 0, openTools: new Map() };
}

export function applyMaPublicRow(state: MaLiveTranscript, row: MaPublicRowInput): MaLiveTranscript {
  if (typeof row.seq !== "number" || !Number.isFinite(row.seq) || row.seq <= state.lastSeq) {
    return state;
  }
  state.lastSeq = row.seq;

  switch (row.kind) {
    case "user":
      state.rows.push({ kind: "user", seq: row.seq, text: row.text ?? "" });
      return state;
    case "assistant":
      state.rows.push({ kind: "assistant", seq: row.seq, text: row.text ?? "" });
      return state;
    case "status":
      state.rows.push({ kind: "status", seq: row.seq, text: row.text ?? "" });
      return state;
    case "tool": {
      const toolUseId = row.toolUseId ?? "";
      if (!toolUseId) return state;
      if (row.toolStatus === "done" || row.toolStatus === "error") {
        const open = state.openTools.get(toolUseId);
        if (open) {
          open.status = row.toolStatus;
          if (row.resultSummary) open.resultSummary = row.resultSummary;
        } else {
          state.rows.push({
            kind: "tool",
            seq: row.seq,
            toolUseId,
            name: row.toolName ?? "",
            status: row.toolStatus,
            ...(row.resultSummary ? { resultSummary: row.resultSummary } : {}),
          });
        }
        return state;
      }
      const line: Extract<MaLiveRow, { kind: "tool" }> = {
        kind: "tool",
        seq: row.seq,
        toolUseId,
        name: row.toolName ?? "",
        status: "running",
      };
      state.openTools.set(toolUseId, line);
      state.rows.push(line);
      return state;
    }
    default:
      // ignored / unknown kinds: cursor already advanced above.
      return state;
  }
}
