import { describe, expect, it } from "vitest";
import { isRequestFailureNotice, stripRequestFailureNotices } from "./request-failure-notice";

describe("request failure notices", () => {
  it("identifies only marked tool rows", () => {
    expect(isRequestFailureNotice({ role: "tool", noticeKind: "request_failed" })).toBe(true);
    expect(isRequestFailureNotice({ role: "tool", noticeKind: "budget_exceeded" })).toBe(false);
    expect(isRequestFailureNotice({ role: "user", noticeKind: "request_failed" })).toBe(false);
    expect(isRequestFailureNotice({ role: "tool" })).toBe(false);
  });

  it("strips marked rows and keeps everything else", () => {
    const rows = [
      { role: "user" as const, content: "hi" },
      { role: "tool" as const, content: "❌ 请求失败: Error: HTTP 409", noticeKind: "request_failed" as const },
      { role: "assistant" as const, content: "ok" },
      { role: "tool" as const, content: "notice", noticeKind: "rounds_exhausted" as const },
    ];
    const stripped = stripRequestFailureNotices(rows);
    expect(stripped.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(stripped).toHaveLength(3);
  });

  it("tolerates empty input", () => {
    expect(stripRequestFailureNotices(undefined)).toEqual([]);
    expect(stripRequestFailureNotices(null)).toEqual([]);
    expect(stripRequestFailureNotices([])).toEqual([]);
  });
});
