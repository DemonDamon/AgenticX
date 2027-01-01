import { describe, expect, it } from "vitest";

import { parseEnterpriseEdgeStatus } from "./enterprise-edge-status";

describe("enterprise edge status", () => {
  it("parses default disabled share state", () => {
    const parsed = parseEnterpriseEdgeStatus({});
    expect(parsed.enabled).toBe(false);
    expect(parsed.shares).toEqual([]);
    expect(parsed.connected).toBe(false);
    expect(parsed.availableTools).toEqual([]);
  });

  it("parses available tool names and write flags without local paths", () => {
    const parsed = parseEnterpriseEdgeStatus({
      available_tools: [
        { name: "echo", write: false, local_name: "echo-fixture", command: "/secret/bin" },
        { name: "write_echo", write: true, local_name: "echo-fixture" },
      ],
    });
    expect(parsed.availableTools).toEqual([
      { name: "echo", write: false, localName: "echo-fixture" },
      { name: "write_echo", write: true, localName: "echo-fixture" },
    ]);
    expect(JSON.stringify(parsed.availableTools)).not.toContain("/secret");
  });
});
