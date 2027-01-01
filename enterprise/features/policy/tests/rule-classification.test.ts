import { describe, expect, it } from "vitest";
import { normalizeRulePayload as normalizePg } from "../src/services/pg-store";
import { normalizeRulePayload as normalizeMysql } from "../src/services/mysql-store";

describe("normalizeRulePayload classification passthrough", () => {
  it("keyword payload keeps confidential", () => {
    const input = { keywords: ["立项"], classification: "confidential" };
    expect(normalizePg("keyword", input)).toEqual({ keywords: ["立项"], classification: "confidential" });
    expect(normalizeMysql("keyword", input)).toEqual({ keywords: ["立项"], classification: "confidential" });
  });

  it("rejects unknown classification", () => {
    const input = { keywords: ["立项"], classification: "secret" };
    expect(() => normalizePg("keyword", input)).toThrow("密级取值无效");
    expect(() => normalizeMysql("keyword", input)).toThrow("密级取值无效");
  });

  it("empty classification is omitted", () => {
    const input = { keywords: ["立项"], classification: "  " };
    expect(normalizePg("keyword", input)).toEqual({ keywords: ["立项"] });
    expect(normalizeMysql("keyword", input)).toEqual({ keywords: ["立项"] });
  });
});
