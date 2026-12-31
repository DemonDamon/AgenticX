import { describe, expect, it } from "vitest";

import {
  detectSourceChanged,
  validateToolsetSave,
  type ToolsetSaveInput,
} from "../mcp-toolsets-shared";

function baseInput(overrides: Partial<ToolsetSaveInput> = {}): ToolsetSaveInput {
  return {
    name: "office",
    displayName: "办公工具集",
    returnMode: "search",
    returnTags: [],
    status: "active",
    items: [
      {
        sourceServerId: "s1",
        sourceServerName: "crm",
        sourceToolName: "search",
        publicName: "crm_search",
        description: "search crm",
        inputSchema: { type: "object" },
        tags: ["crm"],
        enabled: true,
      },
      {
        sourceServerId: "s2",
        sourceServerName: "mail",
        sourceToolName: "send",
        publicName: "mail_send",
        description: "send mail",
        inputSchema: { type: "object" },
        tags: [],
        enabled: true,
      },
    ],
    existingServerNames: ["crm", "mail"],
    existingToolsetNames: [],
    ...overrides,
  };
}

describe("mcp toolset save validation", () => {
  it("test_save_accepts_renamed_public_name", () => {
    expect(() => validateToolsetSave(baseInput())).not.toThrow();
  });

  it("test_save_rejects_duplicate_public_name", () => {
    const input = baseInput();
    const second = input.items[1];
    if (!second) throw new Error("missing item");
    second.publicName = "crm_search";
    expect(() => validateToolsetSave(input)).toThrow(/公开名冲突/);
  });

  it("test_source_changed_when_fingerprint_differs", () => {
    expect(detectSourceChanged("aaa", "bbb", "v1", "v1")).toBe(true);
    expect(detectSourceChanged("aaa", "aaa", "v1", "v2")).toBe(true);
    expect(detectSourceChanged("aaa", "aaa", "v1", "v1")).toBe(false);
  });

  it("defaults missing return mode to search", () => {
    const input = baseInput({ returnMode: "" });
    const saved = validateToolsetSave(input);
    expect(saved.returnMode).toBe("search");
  });

  it("accepts private network source urls", () => {
    const input = baseInput();
    const first = input.items[0];
    if (!first) throw new Error("missing item");
    first.sourceUrl = "http://10.0.0.8/mcp";
    expect(() => validateToolsetSave(input)).not.toThrow();
  });
});
