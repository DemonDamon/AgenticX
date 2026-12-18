import { describe, expect, it } from "vitest";
import { MAX_ARTIFACT_BYTES } from "../deep-research/artifact-store";
import { parseDesktopShareArtifacts } from "../desktop-share-artifacts";

describe("parseDesktopShareArtifacts", () => {
  it("undefined and empty array yield empty list", () => {
    expect(parseDesktopShareArtifacts(undefined)).toEqual([]);
    expect(parseDesktopShareArtifacts([])).toEqual([]);
  });

  it("non-array input is rejected", () => {
    expect(() => parseDesktopShareArtifacts("x")).toThrow("artifacts must be an array");
    expect(() => parseDesktopShareArtifacts({ path: "a.md" })).toThrow(
      "artifacts must be an array",
    );
  });

  it("defaults title from path basename and mimeType to text/plain", () => {
    const [item] = parseDesktopShareArtifacts([
      { path: "notes/report.md", content: "# hi" },
    ]);
    expect(item).toEqual({
      path: "notes/report.md",
      title: "report.md",
      mimeType: "text/plain",
      content: "# hi",
    });
  });

  it("explicit title and mimeType are kept (trimmed)", () => {
    const [item] = parseDesktopShareArtifacts([
      { path: "a/b.json", title: " 数据 ", mimeType: " application/json ", content: "{}" },
    ]);
    expect(item?.title).toBe("数据");
    expect(item?.mimeType).toBe("application/json");
  });

  it("rejects path traversal, absolute paths and blank paths", () => {
    for (const path of ["../secret.md", "a/../../b.md", "/abs.md", "  ", ""]) {
      expect(() => parseDesktopShareArtifacts([{ path, content: "x" }])).toThrow(
        /invalid artifact path/,
      );
    }
  });

  it("rejects overlong path", () => {
    const path = `${"a".repeat(200)}.md`;
    expect(() => parseDesktopShareArtifacts([{ path, content: "x" }])).toThrow(
      /invalid artifact path/,
    );
  });

  it("rejects missing or non-string content", () => {
    expect(() => parseDesktopShareArtifacts([{ path: "a.md" }])).toThrow(
      /invalid artifact content/,
    );
    expect(() => parseDesktopShareArtifacts([{ path: "a.md", content: 42 }])).toThrow(
      /invalid artifact content/,
    );
  });

  it("rejects content over the artifact byte cap", () => {
    const content = "x".repeat(MAX_ARTIFACT_BYTES + 1);
    expect(() => parseDesktopShareArtifacts([{ path: "big.md", content }])).toThrow(
      /artifact content too large/,
    );
  });

  it("measures the cap in utf-8 bytes, not characters", () => {
    // 4-byte emoji: char count under cap, byte count over it.
    const content = "🚀".repeat(Math.floor(MAX_ARTIFACT_BYTES / 4) + 1);
    expect(content.length).toBeLessThanOrEqual(MAX_ARTIFACT_BYTES);
    expect(() => parseDesktopShareArtifacts([{ path: "big.md", content }])).toThrow(
      /artifact content too large/,
    );
  });

  it("rejects more than 40 artifacts", () => {
    const items = Array.from({ length: 41 }, (_, i) => ({
      path: `f${i}.md`,
      content: "x",
    }));
    expect(() => parseDesktopShareArtifacts(items)).toThrow(/exceeds max 40/);
  });

  it("rejects non-object entries", () => {
    expect(() => parseDesktopShareArtifacts([null])).toThrow(/invalid artifact entry/);
    expect(() => parseDesktopShareArtifacts(["a.md"])).toThrow(/invalid artifact entry/);
  });
});
