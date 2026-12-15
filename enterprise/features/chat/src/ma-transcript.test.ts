import { describe, expect, it } from "vitest";
import {
  applyMaPublicRow,
  createMaLiveTranscript,
  isMaTerminalState,
  MA_POLL_MAX_CONSECUTIVE_FAILURES,
  resolveNextMaCursor,
  shouldContinueMaPolling,
  type MaPublicRowInput,
} from "./ma-transcript";

function row(partial: Partial<MaPublicRowInput> & { seq: number; kind: string }): MaPublicRowInput {
  return { createdAt: "2026-12-15T00:00:00.000Z", ...partial };
}

describe("ma live transcript adapter (DTO rows only)", () => {
  it("pairs tool call and result by toolUseId across history/stream batches", () => {
    const state = createMaLiveTranscript();
    applyMaPublicRow(state, row({ seq: 1, kind: "user", text: "第一问" }));
    applyMaPublicRow(
      state,
      row({ seq: 2, kind: "tool", toolUseId: "T1", toolName: "bash_exec", toolStatus: "running" }),
    );
    expect(state.rows).toHaveLength(2);
    applyMaPublicRow(
      state,
      row({ seq: 3, kind: "tool", toolUseId: "T1", toolStatus: "done", resultSummary: "状态：完成" }),
    );
    expect(state.rows).toHaveLength(2);
    expect(state.rows[1]).toMatchObject({ kind: "tool", name: "bash_exec", status: "done", resultSummary: "状态：完成" });
    expect(state.lastSeq).toBe(3);
  });

  it("deduplicates catch-up overlap by monotonic seq", () => {
    const state = createMaLiveTranscript();
    for (const r of [
      row({ seq: 1, kind: "user", text: "一问" }),
      row({ seq: 2, kind: "assistant", text: "一答" }),
      row({ seq: 3, kind: "status", text: "session.status_running" }),
    ]) applyMaPublicRow(state, r);
    // Catch-up batch overlaps history (seq 2,3 again) then continues with 4,5.
    for (const r of [
      row({ seq: 2, kind: "assistant", text: "一答" }),
      row({ seq: 3, kind: "status", text: "session.status_running" }),
      row({ seq: 4, kind: "user", text: "二问" }),
      row({ seq: 5, kind: "assistant", text: "二答" }),
    ]) applyMaPublicRow(state, r);
    expect(state.rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(state.lastSeq).toBe(5);
  });

  it("advances the cursor over ignored rows without producing display rows", () => {
    const state = createMaLiveTranscript();
    applyMaPublicRow(state, row({ seq: 10, kind: "ignored" }));
    expect(state.lastSeq).toBe(10);
    expect(state.rows).toEqual([]);
    applyMaPublicRow(state, row({ seq: 11, kind: "user", text: "后续问题" }));
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({ seq: 11, text: "后续问题" });
  });

  it("never produces thinking or plan rows from tool/text rows", () => {
    const state = createMaLiveTranscript();
    applyMaPublicRow(state, row({ seq: 1, kind: "tool", toolUseId: "T9", toolName: "read_file", toolStatus: "error", resultSummary: "状态：失败" }));
    applyMaPublicRow(state, row({ seq: 2, kind: "assistant", text: "已处理" }));
    const kinds = state.rows.map((r) => r.kind);
    expect(kinds).toEqual(["tool", "assistant"]);
    expect(kinds).not.toContain("thinking");
    expect(kinds).not.toContain("plan");
    expect(state.rows[0]).toMatchObject({ status: "error", resultSummary: "状态：失败" });
  });
});

describe("resolveNextMaCursor (compared against the pre-request cursor)", () => {
  it("treats null as done", () => {
    expect(resolveNextMaCursor(0, null)).toEqual({ status: "done" });
    expect(resolveNextMaCursor(7, null)).toEqual({ status: "done" });
  });

  it("advances over an empty public page and over a normal full page", () => {
    // Empty public page: raw rows existed but none are public; server cursor moves 0 -> 7.
    expect(resolveNextMaCursor(0, 7)).toEqual({ status: "advance", cursor: 7 });
    // Full page whose last raw row is public (seq 9): applyRow already moved a
    // shared cursor to 9 during the page; resolution must compare against the
    // BEFORE value (7), not the mutated one, and must not report a stall.
    expect(resolveNextMaCursor(7, 9)).toEqual({ status: "advance", cursor: 9 });
  });

  it("reports a stall only when the server cursor does not pass the request cursor", () => {
    expect(resolveNextMaCursor(7, 7)).toEqual({ status: "stalled" });
    expect(resolveNextMaCursor(7, 3)).toEqual({ status: "stalled" });
  });
});

describe("isMaTerminalState (latest status wins, history must be fully read first)", () => {
  const status = (seq: number, text: string) => ({ kind: "status", seq, text });
  const user = (seq: number) => ({ kind: "user", seq, text: "问题" });

  it("is true only when the newest status is terminal and nothing follows it", () => {
    expect(isMaTerminalState([])).toBe(false);
    expect(isMaTerminalState([status(5, "session.status_idle")])).toBe(true);
    expect(isMaTerminalState([status(5, "session.status_terminated")])).toBe(true);
    expect(isMaTerminalState([status(5, "session.status_running")])).toBe(false);
    expect(isMaTerminalState([user(1), status(9, "session.status_idle"), { kind: "assistant", seq: 7, text: "答" }])).toBe(true);
  });

  it("is false when a new turn follows an old idle, so a new run still subscribes", () => {
    expect(isMaTerminalState([status(5, "session.status_idle"), user(6)])).toBe(false);
    expect(isMaTerminalState([status(5, "session.status_idle"), status(6, "session.status_running")])).toBe(false);
  });
});

describe("shouldContinueMaPolling (transient failures retry, permanent failure stops)", () => {
  it("continues below the failure cap and stops at it", () => {
    expect(MA_POLL_MAX_CONSECUTIVE_FAILURES).toBe(5);
    expect(shouldContinueMaPolling({ consecutiveFailures: 0, terminal: false, aborted: false })).toBe(true);
    expect(shouldContinueMaPolling({ consecutiveFailures: 4, terminal: false, aborted: false })).toBe(true);
    expect(shouldContinueMaPolling({ consecutiveFailures: 5, terminal: false, aborted: false })).toBe(false);
    expect(shouldContinueMaPolling({ consecutiveFailures: 9, terminal: false, aborted: false })).toBe(false);
  });

  it("stops immediately on terminal state or abort regardless of failures", () => {
    expect(shouldContinueMaPolling({ consecutiveFailures: 0, terminal: true, aborted: false })).toBe(false);
    expect(shouldContinueMaPolling({ consecutiveFailures: 0, terminal: false, aborted: true })).toBe(false);
  });
});
