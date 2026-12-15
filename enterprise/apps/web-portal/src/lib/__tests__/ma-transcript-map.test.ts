import { describe, expect, it } from "vitest";
import { mapMaPublicRowsToDisplay } from "../ma-transcript-map";
import type { MaPublicEventRow } from "../ma-public-dto";

describe("mapMaPublicRowsToDisplay", () => {
  it("sorts by seq, merges tool result into its call line across pages, skips ignored rows", () => {
    const rows: MaPublicEventRow[] = [
      { seq: 5, kind: "assistant", createdAt: "2026-12-15T00:00:05.000Z", text: "回答" },
      { seq: 1, kind: "user", createdAt: "2026-12-15T00:00:01.000Z", text: "问题" },
      { seq: 2, kind: "tool", createdAt: "2026-12-15T00:00:02.000Z", toolUseId: "01TOOL000000000000000001", toolName: "bash_exec", toolStatus: "running" },
      { seq: 3, kind: "ignored", createdAt: "2026-12-15T00:00:03.000Z" },
      { seq: 4, kind: "tool", createdAt: "2026-12-15T00:00:04.000Z", toolUseId: "01TOOL000000000000000001", toolStatus: "done", resultSummary: "状态：完成" },
      { seq: 6, kind: "tool", createdAt: "2026-12-15T00:00:06.000Z", toolUseId: "01TOOL000000000000000099", toolStatus: "error", resultSummary: "状态：失败" },
      { seq: 7, kind: "status", createdAt: "2026-12-15T00:00:07.000Z", text: "session.status_idle" },
    ];
    const display = mapMaPublicRowsToDisplay(rows);
    expect(display.map((row) => row.kind)).toEqual(["user", "tool", "assistant", "tool", "status"]);
    expect(display[1]).toMatchObject({ name: "bash_exec", status: "done", resultSummary: "状态：完成" });
    expect(display[3]).toMatchObject({ status: "error" });
    expect(display.some((row) => row.seq === 3)).toBe(false);
  });

  it("returns empty array for empty input without placeholder rows", () => {
    expect(mapMaPublicRowsToDisplay([])).toEqual([]);
  });
});
