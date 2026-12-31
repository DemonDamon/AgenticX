import { describe, expect, it } from "vitest";
import type { AuditEvent } from "@agenticx/core-api";
import { buildTaskTimeline, taskEventSummary } from "../../../lib/task-timeline";

function event(partial: Partial<AuditEvent> & Pick<AuditEvent, "id">): AuditEvent {
  return {
    tenant_id: "t1",
    event_time: "2026-12-31T00:00:00Z",
    event_type: "chat_call",
    user_id: "u1",
    client_type: "web-portal",
    route: "local",
    prev_checksum: "GENESIS",
    checksum: "abc",
    ...partial,
  };
}

describe("task timeline", () => {
  it("shows digest hash only", () => {
    const summary = taskEventSummary(
      event({
        id: "1",
        digest: { prompt_hash: "hash-aaa", response_hash: "hash-bbb", prompt_summary: "hello world secret sentence" },
        model: "gpt",
      }),
    );
    expect(summary).toContain("hash-aaa");
    expect(summary).not.toContain("hello world secret sentence");
  });

  it("marks missing parent as gap", () => {
    const rows = buildTaskTimeline([
      event({ id: "2", call_id: "call_b", parent_call_id: "call_missing", task_id: "S1" }),
    ]);
    expect(rows[0]?.gap).toBe(true);
  });
});
