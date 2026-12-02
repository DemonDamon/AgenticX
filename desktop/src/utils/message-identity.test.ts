import { describe, expect, it } from "vitest";
import { collapseAssistantRevisions } from "./message-identity";

describe("collapseAssistantRevisions", () => {
  it("keeps the newest attempt and revision for one message id", () => {
    const rows = collapseAssistantRevisions([
      { role: "user", content: "q" },
      { role: "assistant", content: "old", metadata: { message_id: "msg_t", attempt: 1, revision: 1 } },
      { role: "assistant", content: "new", metadata: { message_id: "msg_t", attempt: 1, revision: 2 } },
      { role: "assistant", content: "other", metadata: { message_id: "msg_u", attempt: 1, revision: 1 } },
    ]);
    expect(rows.map((row) => row.content)).toEqual(["q", "new", "other"]);
  });
});
