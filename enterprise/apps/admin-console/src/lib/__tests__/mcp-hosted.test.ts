import { describe, expect, it } from "vitest";

import { sanitizeHostedResponse } from "../mcp-hosted";

describe("TestHostedCreateResponseOmitsSecrets", () => {
  it("drops env values from runner payloads", () => {
    const out = sanitizeHostedResponse({
      id: "01HZX",
      name: "echo-pack",
      status: "running",
      env: { PACK_VALUE: "fixture-pack-value" },
      auth: "fixture-auth",
    });
    const raw = JSON.stringify(out);
    expect(raw).not.toContain("fixture-pack-value");
    expect(raw).not.toContain("fixture-auth");
    expect(out).toMatchObject({ id: "01HZX", name: "echo-pack", status: "running" });
  });
});
