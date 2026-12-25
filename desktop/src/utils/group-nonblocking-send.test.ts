import { describe, expect, it } from "vitest";
import {
  extractGroupRunningAgentCount,
  formatGroupRunningStatusLabel,
  shouldUseGroupAsyncDispatch,
} from "./group-nonblocking-send";

describe("shouldUseGroupAsyncDispatch", () => {
  const base = {
    isGroupPane: true,
    sessionId: "sess-1",
    isStreamRunActive: true,
    isContinuation: false,
    suppressUserEcho: false,
    skipUserHistory: false,
    forceSend: false,
    queueDrain: false,
  };

  it("returns true only for a regular group send while a run is active", () => {
    expect(shouldUseGroupAsyncDispatch(base)).toBe(true);
    // Surrounding whitespace on the session id is tolerated.
    expect(shouldUseGroupAsyncDispatch({ ...base, sessionId: "  sess-1  " })).toBe(true);
  });

  it("returns false for non-group panes", () => {
    expect(shouldUseGroupAsyncDispatch({ ...base, isGroupPane: false })).toBe(false);
  });

  it("returns false without a session id", () => {
    expect(shouldUseGroupAsyncDispatch({ ...base, sessionId: "" })).toBe(false);
    expect(shouldUseGroupAsyncDispatch({ ...base, sessionId: "   " })).toBe(false);
  });

  it("returns false when no run is active", () => {
    expect(shouldUseGroupAsyncDispatch({ ...base, isStreamRunActive: false })).toBe(false);
  });

  it("returns false for continuation / system-style sends", () => {
    expect(shouldUseGroupAsyncDispatch({ ...base, isContinuation: true })).toBe(false);
    expect(shouldUseGroupAsyncDispatch({ ...base, suppressUserEcho: true })).toBe(false);
    expect(shouldUseGroupAsyncDispatch({ ...base, skipUserHistory: true })).toBe(false);
  });

  it("returns false for forceSend and queueDrain", () => {
    expect(shouldUseGroupAsyncDispatch({ ...base, forceSend: true })).toBe(false);
    expect(shouldUseGroupAsyncDispatch({ ...base, queueDrain: true })).toBe(false);
  });
});

describe("extractGroupRunningAgentCount", () => {
  it("counts the union of typing and active expert activities, de-duplicated", () => {
    expect(
      extractGroupRunningAgentCount({
        groupTyping: { a1: "专家甲", a2: "专家乙" },
        groupExpertActivities: {
          a2: { phase: "calling" },
          a3: { phase: "thinking" },
        },
      }),
    ).toBe(3);
  });

  it("excludes waiting activities but keeps agents still typing", () => {
    expect(
      extractGroupRunningAgentCount({
        groupTyping: {},
        groupExpertActivities: { a1: { phase: "waiting" } },
      }),
    ).toBe(0);
    // An agent present in groupTyping counts even if its activity is waiting.
    expect(
      extractGroupRunningAgentCount({
        groupTyping: { a1: "专家甲" },
        groupExpertActivities: { a1: { phase: "waiting" } },
      }),
    ).toBe(1);
  });

  it("counts activities without a phase and non-waiting phases", () => {
    expect(
      extractGroupRunningAgentCount({
        groupTyping: {},
        groupExpertActivities: { a1: {}, a2: { phase: undefined }, a3: { phase: "done" } },
      }),
    ).toBe(3);
  });

  it("returns 0 for empty state", () => {
    expect(extractGroupRunningAgentCount({ groupTyping: {}, groupExpertActivities: {} })).toBe(0);
  });
});

describe("formatGroupRunningStatusLabel", () => {
  it("includes the active member count when positive, regardless of live SSE", () => {
    expect(formatGroupRunningStatusLabel({ activeAgentCount: 1, hasLiveLocalSse: true })).toBe(
      "1 位成员处理中 · 可随时继续发言",
    );
    expect(formatGroupRunningStatusLabel({ activeAgentCount: 3, hasLiveLocalSse: false })).toBe(
      "3 位成员处理中 · 可随时继续发言",
    );
  });

  it("falls back to the generic label when no member count is known", () => {
    expect(formatGroupRunningStatusLabel({ activeAgentCount: 0, hasLiveLocalSse: true })).toBe(
      "群成员处理中 · 可随时继续发言",
    );
    expect(formatGroupRunningStatusLabel({ activeAgentCount: 0, hasLiveLocalSse: false })).toBe(
      "群成员处理中 · 可随时继续发言",
    );
    expect(formatGroupRunningStatusLabel({ activeAgentCount: -1, hasLiveLocalSse: false })).toBe(
      "群成员处理中 · 可随时继续发言",
    );
  });
});
