import { describe, expect, it } from "vitest";

import { formatAgentOriginLabel, formatAgentSpaceLabel } from "../agent-directory-display";

describe("agent directory display labels", () => {
  it("labels external origin in Chinese", () => {
    expect(formatAgentOriginLabel("external")).toBe("外部");
  });

  it("labels default space in Chinese", () => {
    expect(formatAgentSpaceLabel(null, "default")).toBe("缺省空间");
    expect(formatAgentSpaceLabel("space-default", "default")).toBe("缺省空间");
  });
});
