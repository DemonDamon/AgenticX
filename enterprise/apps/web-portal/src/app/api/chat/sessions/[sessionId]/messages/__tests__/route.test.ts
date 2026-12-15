import { describe, expect, it } from "vitest";
import { sanitizeInboundMessages } from "../../../../../../../lib/chat-message-sanitize";

// ED-109: the sanitize whitelist is the server entry for message
// writes; `source` must survive it (including the server-stamped
// "unknown" readback value) and invalid values must be rejected.
const SESSION_ID = "01M00000000000000000000003";
const USER_ID = "01M00000000000000000000004";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "01M00000000000000000000005",
    role: "user",
    content: "hello",
    created_at: "2026-09-10T01:00:00.000Z",
    ...overrides,
  };
}

describe("sanitizeInboundMessages source marker", () => {
  it("sanitize preserves valid source and rejects invalid source", () => {
    for (const source of ["ordinary_chat", "deep_research", "unknown"] as const) {
      const out = sanitizeInboundMessages(SESSION_ID, "t1", USER_ID, [row({ source })]);
      expect(out[0]?.source).toBe(source);
    }

    const unmarked = sanitizeInboundMessages(SESSION_ID, "t1", USER_ID, [row()]);
    expect(unmarked[0]?.source).toBeUndefined();

    expect(() =>
      sanitizeInboundMessages(SESSION_ID, "t1", USER_ID, [row({ source: "managed_task" })]),
    ).toThrow();
    expect(() =>
      sanitizeInboundMessages(SESSION_ID, "t1", USER_ID, [row({ source: 42 })]),
    ).toThrow();
  });
});
