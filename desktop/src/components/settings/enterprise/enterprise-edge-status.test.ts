import { describe, expect, it } from "vitest";

import { parseEnterpriseEdgeStatus } from "./enterprise-edge-status";

describe("enterprise edge status", () => {
  it("parses default disabled share state", () => {
    const parsed = parseEnterpriseEdgeStatus({});
    expect(parsed.enabled).toBe(false);
    expect(parsed.shares).toEqual([]);
    expect(parsed.connected).toBe(false);
  });
});
