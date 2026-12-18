import { describe, expect, it } from "vitest";
import type { CardDiffChange, RoleCard } from "./api";
import {
  CARD_FIELD_ORDER,
  diffCards,
  formatCardValue,
  formatNameList,
  formatTimestamp,
  parseNameList,
  previewCardDiff,
} from "./card-utils";

const current: RoleCard = { prompt: "v2", tools: ["a", "b"], skills: ["s"], brains: [] };
const target: RoleCard = { prompt: "v1", tools: ["a"], skills: [], brains: [] };

describe("card-utils", () => {
  it("diffCardsMatchesBackendFieldOrderAndShape", () => {
    expect([...CARD_FIELD_ORDER]).toEqual(["prompt", "tools", "skills", "brains"]);
    const expected: CardDiffChange[] = [
      { field: "prompt", before: "v2", after: "v1" },
      { field: "tools", before: ["a", "b"], after: ["a"] },
      { field: "skills", before: ["s"], after: [] },
    ];
    expect(diffCards(current, target)).toEqual(expected);
    expect(Object.keys(diffCards(current, target)[0])).toEqual(["field", "before", "after"]);
    expect(diffCards(current, current)).toEqual([]);
    expect(
      diffCards(
        { prompt: "", tools: ["a", "b"], skills: [], brains: [] },
        { prompt: "", tools: ["b", "a"], skills: [], brains: [] },
      ),
    ).toEqual([{ field: "tools", before: ["a", "b"], after: ["b", "a"] }]);
    expect(diffCards(current, { ...target, brains: ["brain-1"] })).toEqual([
      ...expected,
      { field: "brains", before: [], after: ["brain-1"] },
    ]);
    expect(previewCardDiff(current, 7, target)).toEqual({
      from_version: 7,
      to_version: 8,
      changes: diffCards(current, target),
    });
  });

  it("parsesAndFormatsNameLists", () => {
    expect(parseNameList("a, b，a;;c\nd")).toEqual(["a", "b", "c", "d"]);
    expect(parseNameList("  ")).toEqual([]);
    expect(formatNameList(["a", "b"])).toBe("a, b");
    expect(formatNameList([])).toBe("");
    expect(formatCardValue([])).toBe("");
    expect(formatCardValue(["a", "b"])).toBe("a, b");
    expect(formatCardValue("v1")).toBe("v1");
    expect(formatTimestamp("2026-12-18T12:00:00Z", "zh")).toContain("2026");
    expect(formatTimestamp("not-a-date", "zh")).toBe("not-a-date");
  });
});
